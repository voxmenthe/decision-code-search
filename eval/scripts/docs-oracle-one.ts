// Free: show heading sections, sgrep hits and judged candidates in the gold file for docs-dev query ids. Usage: node eval/scripts/docs-oracle-one.ts dd12 md06
import path from "node:path";
import { loadDocsQueries, docsEvidenceSource } from "../lib/docs.ts";
import { prepareIsolatedSgrepCache } from "../../src/sgrep.ts";
import { selectCandidateRegions, DEFAULT_REGION_SHAPE, proseSections } from "../../src/representations.ts";
import { withDcsCache } from "../lib/live-eval.ts";
const work = path.resolve(".work");
const ids = process.argv.slice(2);
const qs = loadDocsQueries(path.resolve("eval/sets/docs"), work, "dev").filter((q) => ids.includes(q.id));
const src = docsEvidenceSource(await prepareIsolatedSgrepCache(path.join(work, "sgrep")));
await withDcsCache(work, async () => {
  for (const q of qs) {
    if (q.gold.kind !== "positive") continue;
    const ev = await src.evidence(q, "union", 20);
    const f = q.gold.files[0]!;
    const file = ev.corpus.byPath.get(f)!;
    console.log(`\n== ${q.id}: ${q.query}\n gold ${JSON.stringify(q.gold.regions)}`);
    console.log(" sections:", proseSections(file).map((s) => `${s.start}-${s.end} ${s.trail}`).join(" | ").slice(0, 900));
    console.log(" sgrep hits in file:", ev.allSgrepSpans!.filter((s) => s.path === f).map((s) => `${s.start}-${s.end}`).join(","));
    for (const prose of [false, true]) console.log(` ${prose ? "prose" : "code "}:`, selectCandidateRegions(ev.corpus, [{ path: f, score: 1 }] as never, ev,
      { topFiles: 1, maxRegions: 3, shape: DEFAULT_REGION_SHAPE, prose }).map((r) => `${r.start}-${r.end}[${r.sources}]`).join("  "));
  }
});
