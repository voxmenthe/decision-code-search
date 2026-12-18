// Free: where does the gold region sit among the top routed file's local candidate regions? Usage: node eval/scripts/loc-oracle.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadIndex } from "../../src/corpus/index.ts";
import { retrieve } from "../../src/corpus/retrieve.ts";
import { selectCandidateRegions } from "../../src/representations.ts";
import { runSgrep, prepareIsolatedSgrepCache } from "../../src/sgrep.ts";
import { buildShortlist } from "../../src/shortlist.ts";

const W = path.resolve(import.meta.dirname, "../../.work");
process.env.DCS_CACHE_DIR = path.join(W, "cache/dcs-index");
const reg = JSON.parse(readFileSync(path.join(W, "../eval/registry.json"), "utf8")).queries;
const traces = new Map(readFileSync(path.join(W, "frontier/traces/dcs-u20-f2r4-widej6.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l)).map(r => [r.queryId, r]));
const ov = (a: any, b: any) => a.path === b.path && a.start <= b.end && b.start <= a.end;
const sgCache = await prepareIsolatedSgrepCache(path.join(W, "sgrep"));
const loaded = new Map<string, any>();
for (const q of reg.filter((q: any) => q.split === "dev" && q.gold.kind === "positive" && q.gold.regions.length)) {
  const t: any = traces.get(q.id);
  const top = t.results[0];
  const regionHit = top && q.gold.regions.some((g: any) => ov(top, g));
  if (regionHit || !q.gold.files.includes(t.results[0]?.path)) continue;
  const root = path.join(W, "repos", q.repo);
  const L = loaded.get(q.repo) ?? await loadIndex(root, false);
  loaded.set(q.repo, L);
  const retrieval = retrieve(L.index, q.query);
  const sg = await runSgrep(L.corpus, q.query, { cacheDir: sgCache });
  const sl = buildShortlist({ corpus: L.corpus, index: L.index, retrieval, sgrepHits: sg.hits, channel: "union", k: 64 });
  const ev = { corpus: L.corpus, retrieval, shortlistFiles: sl.files, shortlistSpans: sl.spans, allSgrepSpans: sg.hits, inbound: L.inbound };
  const regions = selectCandidateRegions(L.corpus, [{ path: top.path, score: 1 }], ev, { topFiles: 1, maxRegions: 40 });
  const rank = regions.findIndex(r => q.gold.regions.some((g: any) => ov(r, g)));
  const file = L.corpus.byPath.get(top.path);
  console.log(JSON.stringify({ id: q.id, file: top.path, lines: file.lines, chunks: file.chunks.length, goldLocalRank: rank, candidates: regions.length, gold: q.gold.regions.map((g: any) => `${g.start}-${g.end}`).join(","), top: `${top.start}-${top.end}`, srcs: rank >= 0 ? regions[rank]!.sources : null, escalated: t.escalated, direct: +t.verdictDirect.toFixed(2) }));
}
