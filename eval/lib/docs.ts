/**
 * Docs-search evaluation (eval/LEDGER.md, Frontier 3–4).
 *
 * Labelled query sets live in `eval/sets/docs/<corpus>.json`. Each corpus is a
 * frozen directory under the work dir; dev corpora are tuned on, confirm
 * corpora are run once behind `eval/docs-confirm-receipt.json`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadIndex } from "../../src/corpus/index.ts";
import { retrieve } from "../../src/corpus/retrieve.ts";
import type { LocalEvidence } from "../../src/policy.ts";
import { filterSgrepHits, runSgrepRoot } from "../../src/sgrep.ts";
import { buildShortlist, type ShortlistChannel } from "../../src/shortlist.ts";
import { scoreRun } from "./metrics.ts";
import type { RegistryQuery, ScoredQueryRun, Split } from "./types.ts";

export const DOCS_CORPORA = {
  "dspy-docs": { split: "dev", root: "repos/dspy/docs" },
  "mlx-docs": { split: "dev", root: "repos/mlx-docs" },
  "typesafe-docs": { split: "confirm", root: "repos/typesafe-docs" },
  "celery-docs": { split: "confirm", root: "repos/celery/docs" },
} as const satisfies Record<string, { split: Split; root: string }>;

export type DocsCorpus = keyof typeof DOCS_CORPORA;

interface LabelledSet {
  corpus: DocsCorpus;
  queries: ({ id: string; query: string; style: "mismatch" | "natural" } & (
    | { kind: "positive"; gold: { path: string; start: number; end: number; heading?: string }[] }
    | { kind: "negative"; absenceEvidence: string }
  ))[];
}

export interface DocsQuery extends RegistryQuery {
  corpus: DocsCorpus;
  root: string;
}

const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

/**
 * Loads one split's queries as registry-shaped rows: section@1 is `regionHit1`,
 * file@1 is `fileHit1`, and the stratum is the phrasing style or `negative`.
 */
export function loadDocsQueries(setsDir: string, workDir: string, split: Split, only?: readonly DocsCorpus[]): DocsQuery[] {
  const out: DocsQuery[] = [];
  for (const [corpus, { split: corpusSplit, root: rel }] of Object.entries(DOCS_CORPORA)) {
    if (corpusSplit !== split || (only && !only.includes(corpus as DocsCorpus))) continue;
    const file = path.join(setsDir, corpus + ".json");
    if (!existsSync(file)) throw new Error("Missing docs query set: " + file);
    const set: LabelledSet = JSON.parse(readFileSync(file, "utf8"));
    if (set.corpus !== corpus) throw new Error(`Corpus mismatch in ${file}`);
    const root = path.join(workDir, rel);
    const ids = new Set<string>();
    for (const q of set.queries) {
      if (ids.has(q.id) || !q.query?.trim()) throw new Error(`Invalid or duplicate docs query ${q.id} in ${file}`);
      ids.add(q.id);
      const sourceHashes: Record<string, string> = {};
      let gold: RegistryQuery["gold"];
      if (q.kind === "positive") {
        if (!q.gold.length) throw new Error("Positive docs query without gold: " + q.id);
        for (const g of q.gold) {
          const text = readFileSync(path.join(root, g.path), "utf8");
          const lines = text.split("\n").length - Number(text.endsWith("\n"));
          if (!Number.isSafeInteger(g.start) || g.start < 1 || g.end < g.start || g.end > lines)
            throw new Error(`Gold out of range: ${q.id} ${g.path}:${g.start}-${g.end} (${lines} lines)`);
          sourceHashes[g.path] = sha256(text);
        }
        const files = [...new Set(q.gold.map((g) => g.path))];
        gold = { kind: "positive", files, regions: q.gold.map(({ path: p, start, end }) => ({ path: p, start, end })) };
      } else {
        gold = { kind: "negative" };
      }
      out.push({
        id: q.id, repo: corpus, corpus, root, query: q.query, commit: "", split,
        stratum: (q.kind === "negative" ? "negative" : q.style) as RegistryQuery["stratum"],
        origin: `eval/sets/docs/${corpus}.json`, sourceHashes, gold,
      });
    }
  }
  return out;
}

/** Same local evidence `search()` builds: lexical index + sgrep over the corpus root, then the shortlist. */
export function docsEvidenceSource(sgrepCacheDir: string) {
  const loaded = new Map<string, Awaited<ReturnType<typeof loadIndex>>>();
  const sgrep = new Map<string, Awaited<ReturnType<typeof runSgrepRoot>>>();
  return {
    async evidence(q: DocsQuery, channel: ShortlistChannel, k: number): Promise<LocalEvidence> {
      const index = loaded.get(q.root) ?? await loadIndex(q.root, false);
      loaded.set(q.root, index);
      const raw = sgrep.get(q.id) ?? await runSgrepRoot(q.root, q.query, { cacheDir: sgrepCacheDir });
      sgrep.set(q.id, raw);
      const retrieval = retrieve(index.index, q.query);
      const hits = filterSgrepHits(index.corpus, raw).hits;
      const sl = buildShortlist({ corpus: index.corpus, index: index.index, retrieval, sgrepHits: hits, channel, k });
      return { corpus: index.corpus, retrieval, shortlistFiles: sl.files, shortlistSpans: sl.spans,
        allSgrepSpans: hits, inbound: index.inbound, repoCacheKey: `dcs-${index.fingerprint.slice(0, 16)}` };
    },
    /** Free baselines: `sgrep` alone (today's recommended docs tool) and dcs lexical mode. */
    async baselines(q: DocsQuery): Promise<{ sgrep: ScoredQueryRun; lexical: ScoredQueryRun }> {
      const index = loaded.get(q.root) ?? await loadIndex(q.root, false);
      loaded.set(q.root, index);
      const raw = sgrep.get(q.id) ?? await runSgrepRoot(q.root, q.query, { cacheDir: sgrepCacheDir });
      sgrep.set(q.id, raw);
      const hits = filterSgrepHits(index.corpus, raw).hits;
      const retrieval = retrieve(index.index, q.query);
      const base = { queryId: q.id, repeat: 0, costUsd: 0, inputTokens: 0, requests: 0 };
      return {
        sgrep: scoreRun(q, { ...base, arm: "sgrep", absent: hits.length === 0, wallMs: raw.elapsedMs,
          results: hits.slice(0, 10).map(({ path: p, start, end, fusedScore }) => ({ path: p, start, end, score: fusedScore })) }),
        lexical: scoreRun(q, { ...base, arm: "lexical", absent: false, wallMs: 0,
          results: retrieval.codeHits.slice(0, 10).map(({ id, score }) => {
            const c = index.index.chunkById.get(id)!;
            return { path: c.path, start: c.start, end: c.end, score };
          }) }),
      };
    },
  };
}
