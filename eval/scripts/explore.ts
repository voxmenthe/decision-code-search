/**
 * Exploration runs over the widened dev set (code and docs) through the paid-response cache.
 *
 *   node eval/scripts/explore.ts --batch drex-1-models --designs default,drex-all [--sets code,docs] [--free]
 *
 * Designs live in `eval/lib/explore-designs.ts`. Each design's rows go to `.work/explore/runs/<id>.json`.
 * `--free` replaces the network with an error, so a scoring-only variant is proven to cost nothing.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadIndex } from "../../src/corpus/index.ts";
import { retrieve } from "../../src/corpus/retrieve.ts";
import type { Answer, JudgePort } from "../../src/judge.ts";
import { VERSION } from "../../src/search.ts";
import { runPolicy, type DesignConfig, type LocalEvidence } from "../../src/policy.ts";
import { resolveApiKey } from "../../src/providers/env.ts";
import { getCodec } from "../../src/providers/index.ts";
import { filterSgrepHits, prepareIsolatedSgrepCache, runSgrep, runSgrepRoot } from "../../src/sgrep.ts";
import { buildShortlist } from "../../src/shortlist.ts";
import { loadDocsQueries, type DocsQuery } from "../lib/docs.ts";
import { EXPLORE_DESIGNS, EXPLORE_MIXES } from "../lib/explore-designs.ts";
import { shortlistSize } from "../lib/frontier.ts";
import { acquireConfirmLock, completeConfirmLock, withDcsCache } from "../lib/live-eval.ts";
import { aggregateMetrics, pairedSignTest, scoreRun } from "../lib/metrics.ts";
import { EVAL_DIR, WORK_DIR, snapshotDir } from "../lib/paths.ts";
import { compileSealedSet, selectQueries } from "../lib/registry.ts";
import { createManagedJudgePort } from "../lib/spend.ts";
import type { Registry, RegistryQuery, ScoredQueryRun } from "../lib/types.ts";

const { values } = parseArgs({ options: {
  batch: { type: "string" }, designs: { type: "string", default: "default" }, sets: { type: "string", default: "code,docs" },
  free: { type: "boolean", default: false }, concurrency: { type: "string", default: "4" }, "nace-rpm": { type: "string", default: "110" },
  "retry-failed": { type: "string", default: "" }, confirm: { type: "boolean", default: false }, resume: { type: "boolean", default: false },
  warm: { type: "string" },
} });
type Set = "code" | "docs" | "issues" | "issues2";
const isIssues = (set: string): set is "issues" | "issues2" => set.startsWith("issues");
const issuesFile = (set: string) => path.join(EVAL_DIR, `sets/confirm3/${set}.json`);
const OUT = path.join(WORK_DIR, "explore");

export interface Row extends ScoredQueryRun { set: Set; escalated: boolean; direct: number; apiMs: number; topLines: number;
  stages: { stage: string; usd: number; tokens: number }[];
  /** Skimmed regions in local-rank order, with the share the menu gave each. */
  skim?: { id: string; p: number }[];
  top: { path: string; start: number; end: number; relevance: number; direct: number; score: number }[] }

/** Sealed issue sets (`eval/scripts/issue-set.ts`); each instance is its own checkout. */
function issueQueries(set: string): RegistryQuery[] {
  const { queries } = JSON.parse(readFileSync(issuesFile(set), "utf8")) as
    { queries: { id: string; repo: string; commit: string; query: string; regions: { path: string; start: number; end: number }[] }[] };
  return queries.map(({ id, repo, commit, query, regions }) => {
    const root = path.join(WORK_DIR, "issues", id);
    for (const r of regions) {
      const lines = readFileSync(path.join(root, r.path), "utf8").split("\n").length;
      if (r.start < 1 || r.end < r.start || r.end > lines) throw new Error(`Gold out of range: ${id} ${r.path}:${r.start}-${r.end}`);
    }
    return { id, repo, commit, query, root, split: "confirm", stratum: "wording-mismatch", origin: `sets/confirm3/${set}.json`,
      sourceHashes: {}, gold: { kind: "positive", files: [...new Set(regions.map((r) => r.path))], regions } } as RegistryQuery & { root: string };
  });
}

function queriesFor(set: Set): RegistryQuery[] {
  if (isIssues(set)) return issueQueries(set);
  const setsDir = path.join(EVAL_DIR, "sets/docs");
  if (set === "docs") return [...loadDocsQueries(setsDir, WORK_DIR, "dev"),
    ...loadDocsQueries(setsDir, WORK_DIR, "confirm", ["celery-docs"])];
  const registry = JSON.parse(readFileSync(path.join(EVAL_DIR, "registry.json"), "utf8")) as Registry;
  return [...selectQueries(registry, { split: "dev" }), ...registry.queries.filter((q) => q.split === "confirm"),
    ...compileSealedSet(path.join(EVAL_DIR, "sets/confirm2/code-confirm2.json"), "confirm")];
}

type Loaded = Awaited<ReturnType<typeof loadIndex>>;
const indexes = new Map<string, Promise<Loaded>>();
const rootOf = (q: RegistryQuery) => (q as Partial<DocsQuery>).root ?? snapshotDir(q.repo);

/** Local evidence as `search()` builds it; sgrep hits are kept on disk because sgrep dominates local time. */
async function evidenceFor(q: RegistryQuery, sgrepCache: string, design: DesignConfig): Promise<LocalEvidence> {
  const root = rootOf(q);
  if (!indexes.has(root)) indexes.set(root, loadIndex(root, false));
  const loaded = await indexes.get(root)!;
  const key = createHash("sha256").update(JSON.stringify([loaded.fingerprint, q.query])).digest("hex").slice(0, 24);
  const file = path.join(OUT, "sgrep", key + ".json");
  let hits: LocalEvidence["allSgrepSpans"];
  if (existsSync(file)) hits = JSON.parse(readFileSync(file, "utf8"));
  else {
    hits = (q as Partial<DocsQuery>).root
      ? filterSgrepHits(loaded.corpus, await runSgrepRoot(root, q.query, { cacheDir: sgrepCache })).hits
      : (await runSgrep(loaded.corpus, q.query, { cacheDir: sgrepCache })).hits;
    writeFileSync(file, JSON.stringify(hits));
  }
  const retrieval = retrieve(loaded.index, q.query);
  const sl = buildShortlist({ corpus: loaded.corpus, index: loaded.index, retrieval, sgrepHits: hits!,
    channel: design.shortlist.channel, k: shortlistSize(design) });
  return { corpus: loaded.corpus, retrieval, shortlistFiles: sl.files, shortlistSpans: sl.spans, allSgrepSpans: hits,
    inbound: loaded.inbound, repoCacheKey: `dcs-${loaded.fingerprint.slice(0, 16)}` };
}

/** Spaces Nace request starts under the free tier's requests-per-minute limit. */
function spaced(rpm: number) {
  let next = 0;
  return async () => {
    const at = Math.max(Date.now(), next);
    next = at + 60_000 / rpm;
    if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
  };
}

const mean = (a: number, b: number) => (a + b) / 2;
function average(a: Answer, b: Answer): Answer {
  if (a.kind === "yes" && b.kind === "yes") return { kind: "yes", p: mean(a.p, b.p) };
  if (a.kind === "score" && b.kind === "score")
    return { ...a, mean: mean(a.mean, b.mean), p: a.p.map((p, i) => mean(p, b.p[i]!)) };
  if (a.kind === "choice" && b.kind === "choice") {
    const p = Object.fromEntries(Object.entries(a.p).map(([k, v]) => [k, mean(v, b.p[k]!)]));
    return { ...a, p, key: Object.keys(p).reduce((x, y) => (p[y]! > p[x]! ? y : x)) };
  }
  throw new Error("Mismatched answers");
}

/** Asks a second model the same question on the named stages and averages the two answers. */
function mixed(judge: JudgePort, mix: (typeof EXPLORE_MIXES)[string] | undefined): JudgePort {
  return async (request, signal) => {
    const second = mix?.stages.includes(request.stage ?? "") ? mix.model : undefined;
    if (!second) return judge(request, signal);
    const [a, b] = await Promise.all([judge(request, signal), judge({ ...request, model: second }, signal)]);
    return { answers: new Map([...a.answers].map(([id, x]) => [id, average(x, b.answers.get(id)!)])),
      receipts: [...a.receipts, ...b.receipts] };
  };
}

async function main() {
  if (!values.batch) throw new Error("--batch is required");
  for (const dir of ["sgrep", "runs"]) mkdirSync(path.join(OUT, dir), { recursive: true });
  const sets = values.sets.split(",") as Set[];
  if (values.warm) { // "i/n": build one shard of the local evidence, with no paid call and no scores
    const [shard, of] = values.warm.split("/").map(Number) as [number, number];
    const cache = await prepareIsolatedSgrepCache(path.join(WORK_DIR, "sgrep"));
    await withDcsCache(WORK_DIR, async () => {
      for (const q of sets.flatMap(queriesFor).filter((_, i) => i % of === shard)) {
        await evidenceFor(q, cache, EXPLORE_DESIGNS.default!);
        indexes.clear();
      }
    });
    return;
  }
  // Once its receipt is complete, an issue set is spent and serves as development data.
  const issues = sets.find(isIssues);
  if (issues && sets.length > 1) throw new Error("An issue set runs alone");
  const RECEIPT = issuesFile(issues ?? "issues").replace(/\.json$/, "-receipt.json");
  const sealed = issues !== undefined && !(existsSync(RECEIPT) && JSON.parse(readFileSync(RECEIPT, "utf8")).status === "completed");
  if (sealed) {
    const arms = values.designs.split(","), sha = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
    const digest = sha(issueQueries(issues));
    acquireConfirmLock({ receiptPath: RECEIPT, confirmFlag: values.confirm, resume: values.resume, confirmDigest: digest, registryDigest: digest,
      designId: values.designs, designDigest: sha(arms.map((id) => EXPLORE_DESIGNS[id])), version: VERSION,
      models: ["gemini-decision-2", "jev-1.14.0"], repeats: 1 });
  }
  let throttled = 0;
  const waitNace = spaced(Number(values["nace-rpm"]));
  const pacedFetch: typeof fetch = async (url, init) => {
    if (values.free) throw new Error("--free run needed a paid request");
    if (!String(url).includes("nace.ai")) return fetch(url, init);
    // Nace never bills a 429 (docs: Pricing, "What is billed"), so waiting and re-sending cannot double-pay.
    for (let attempt = 0; ; attempt++) {
      await waitNace();
      const response = await fetch(url, init);
      if (response.status !== 429 || attempt === 6) return response;
      throttled++;
      const wait = Number(response.headers.get("retry-after-ms") ?? 0) || 1000 * Number(response.headers.get("retry-after") ?? 2);
      await response.body?.cancel();
      await new Promise((done) => setTimeout(done, Math.min(wait, 20_000) * (attempt + 1)));
    }
  };
  const judge: JudgePort = createManagedJudgePort({ getCodec, resolveKey: resolveApiKey, workDir: WORK_DIR,
    batchId: values.batch, split: sealed ? "confirm" : "dev", timeoutMs: 90_000, maxConcurrency: 1, fetchImpl: pacedFetch,
    retryFailedIds: new Set(values["retry-failed"].split(",").filter(Boolean)) });
  const queries = sets.flatMap((set) => queriesFor(set).map((q) => ({ set, q })));
  const ids = values.designs.split(",");
  for (const id of ids) if (!Object.hasOwn(EXPLORE_DESIGNS, id)) throw new Error("Unknown design " + id);
  const sgrepCache = await prepareIsolatedSgrepCache(path.join(WORK_DIR, "sgrep"));
  const runFile = (id: string) => path.join(OUT, "runs", (issues ? `${issues}-` : "") + id + ".json");
  const uses = new Map<string, number>();
  const evidences = new Map<string, Promise<LocalEvidence>>();
  await withDcsCache(WORK_DIR, async () => {
    // Index loads block the event loop long enough for providers to drop open connections, so finish them first.
    if (!issues) for (const { q } of queries) for (const design of ids.map((id) => EXPLORE_DESIGNS[id]!)) {
      const key = `${q.id}:${design.shortlist.channel}:${shortlistSize(design)}`;
      if (!evidences.has(key)) evidences.set(key, Promise.resolve(await evidenceFor(q, sgrepCache, design)));
    }
    // Designs run side by side in this one process: the spend guard allows a single paid writer.
    await Promise.all(ids.map(async (id) => {
      const design = EXPLORE_DESIGNS[id]!;
      const rows: Row[] = Array.from({ length: queries.length });
      let at = 0;
      let failure: unknown;
      const worker = async () => {
        while (at < queries.length && !failure) {
          const i = at++;
          const { set, q } = queries[i]!;
          const key = `${q.id}:${design.shortlist.channel}:${shortlistSize(design)}`;
          const evidence = await (evidences.get(key) ?? evidences.set(key, evidenceFor(q, sgrepCache, design)).get(key)!);
          const port = mixed(judge, EXPLORE_MIXES[id]), stages: Row["stages"] = [];
          let skim: Row["skim"];
          const { output, receipts } = await runPolicy(design, q.query, evidence, async (request, signal) => {
            const response = await port(request, signal);
            const usd = response.receipts.reduce((s, r) => s + r.costUsd, 0);
            stages.push({ stage: request.stage ?? "", usd, tokens: response.receipts.reduce((s, r) => s + r.usage.inputTokens, 0) });
            const pick = request.stage === "skim" ? response.answers.get("skim") : undefined;
            if (pick?.kind === "choice") skim = request.state.units.map((u) => ({ id: u.unitId!, p: pick.p[u.key]! }));
            return response;
          });
          const apiMs = receipts.reduce((s, r) => s + r.latencyMs, 0);
          const scored = scoreRun(q, { queryId: q.id, repeat: 0, arm: id, absent: output.absent,
            results: output.results.map(({ path: p, start, end, score }) => ({ path: p, start, end, score })),
            costUsd: receipts.reduce((s, r) => s + r.costUsd, 0), requests: receipts.length, wallMs: apiMs,
            inputTokens: receipts.reduce((s, r) => s + r.usage.inputTokens, 0) });
          uses.set(q.id, (uses.get(q.id) ?? 0) + 1);
          if (isIssues(set) && uses.get(q.id) === ids.length) { // 113 checkouts do not fit in memory together
            evidences.delete(key);
            indexes.delete(rootOf(q));
          }
          const first = output.results[0];
          rows[i] = { ...scored, set, stages, ...(skim && { skim }), escalated: output.escalated, direct: output.verdictDirect, apiMs,
            topLines: first ? first.end - first.start + 1 : 0,
            top: output.candidates.slice(0, 14).map(({ path: p, start, end, relevance, direct, score }) => ({ path: p, start, end, relevance, direct, score })) };
        }
      };
      // Let paid siblings settle before failing, so no reservation is left open.
      await Promise.all(Array.from({ length: Number(values.concurrency) }, () => worker().catch((e) => { failure ??= e; })));
      if (failure) throw failure;
      writeFileSync(runFile(id), JSON.stringify(rows));
      console.error(`[explore] ${id} done; nace 429s so far: ${throttled}`);
    }));
  });
  const load = (id: string): Row[] => JSON.parse(readFileSync(runFile(id), "utf8"));
  for (const set of sets) {
    const base = load(ids[0]!).filter((r) => r.set === set);
    console.log(`\n${set}\n| Arm | reg@1 | reg@3 | reg rec@10 | file@1 | Δreg W/L (p) | Δfile W/L (p) | abs/fAbs | $/q | tokens | esc | top lines |\n|---|---|---|---|---|---|---|---|---|---|---|---|`);
    for (const id of ids) {
      const rows = load(id).filter((r) => r.set === set), m = aggregateMetrics(rows);
      const reg = pairedSignTest(base, rows, "regionHit1"), file = pairedSignTest(base, rows, "fileHit1");
      const f = (x: { hits: number; total: number }) => `${x.hits}/${x.total}`;
      console.log(`| ${id} | ${f(m.regionHit1)} | ${f(m.regionHit3)} | ${(100 * m.regionRecall10.rate).toFixed(0)}% | ${f(m.fileHit1)} | ` +
        `${reg.wins}/${reg.losses} (${reg.pValue.toFixed(2)}) | ${file.wins}/${file.losses} (${file.pValue.toFixed(2)}) | ` +
        `${f(m.absenceFlagged)} / ${f(m.falseAbsence)} | ${m.meanCostUsd.toFixed(6)} | ${m.meanInputTokens.toFixed(0)} | ` +
        `${rows.filter((r) => r.escalated).length} | ${(rows.reduce((s, r) => s + r.topLines, 0) / rows.length).toFixed(0)} |`);
    }
  }
  if (sealed) completeConfirmLock(RECEIPT, Object.fromEntries(ids.map((id) => {
    const { fileHit1, regionHit1, regionHit3, falseAbsence, meanCostUsd } = aggregateMetrics(load(id));
    return [id, { fileHit1, regionHit1, regionHit3, falseAbsence, meanCostUsd }];
  })));
}
await main();
