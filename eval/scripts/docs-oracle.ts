// Free: does the gold file reach the shortlist, and would the gold section be a judged candidate if routing were perfect?
// Usage: FR=topFiles,maxRegions node eval/scripts/docs-oracle.ts (default FR=1,3)
import path from "node:path";
import { loadDocsQueries, docsEvidenceSource } from "../lib/docs.ts";
import { prepareIsolatedSgrepCache } from "../../src/sgrep.ts";
import { selectCandidateRegions, DEFAULT_REGION_SHAPE } from "../../src/representations.ts";
import { FRONTIER_DESIGNS } from "../lib/frontier.ts";
import { withDcsCache } from "../lib/live-eval.ts";
const work = path.resolve(".work");
const qs = loadDocsQueries(path.resolve("eval/sets/docs"), work, "dev");
const src = docsEvidenceSource(await prepareIsolatedSgrepCache(path.join(work, "sgrep")));
const L = FRONTIER_DESIGNS["L"]!;
const tally = { n: 0, inShortlist: 0, top2: 0, codeLoc: 0, proseLoc: 0, codeLines: 0, proseLines: 0 };
await withDcsCache(work, async () => {
  for (const q of qs) {
    if (q.gold.kind !== "positive") continue;
    const gold = q.gold.regions!;
    const ev = await src.evidence(q, L.shortlist.channel, 20);
    const files = ev.shortlistFiles.map((f) => f.path);
    const rank = Math.min(...q.gold.files.map((f) => files.indexOf(f)).map((i) => (i < 0 ? 99 : i)));
    const goldFile = q.gold.files[0]!;
    const hit = (rs: { path: string; start: number; end: number }[]) =>
      rs.findIndex((r) => gold.some((g) => g.path === r.path && r.start <= g.end && r.end >= g.start));
    const other = files.find((f) => f !== goldFile)!;
    const [K = 1, R = 3] = (process.env.FR ?? "1,3").split(",").map(Number);
    const loc = (prose: boolean) => selectCandidateRegions(ev.corpus, [{ path: goldFile, score: 1 }, { path: other, score: 0.5 }] as never, ev,
      { topFiles: K, maxRegions: R, shape: DEFAULT_REGION_SHAPE, prose });
    const c = loc(false), p = loc(true);
    const ci = hit(c), pi = hit(p);
    tally.n++; if (rank < 20) tally.inShortlist++; if (rank < 2) tally.top2++;
    if (ci >= 0) { tally.codeLoc++; tally.codeLines += c[ci]!.end - c[ci]!.start + 1; }
    if (pi >= 0) { tally.proseLoc++; tally.proseLines += p[pi]!.end - p[pi]!.start + 1; }
    console.log(`${q.id} ${q.stratum.padEnd(8)} shortlistRank=${rank === 99 ? "-" : rank} code=${ci} prose=${pi} ` +
      `codeN=${c.length} proseN=${p.length}`);
  }
});
console.log(JSON.stringify({ ...tally, codeLines: tally.codeLines / tally.codeLoc, proseLines: tally.proseLines / tally.proseLoc }));
