/**
 * Print the top region of every query in a set, with the surrounding source,
 * so region hits and misses can be read by hand.
 *
 *   node eval/inspect.mjs --reference-root /path/to/your/repos --run challenge --set heldout
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    run: { type: "string", default: "challenge" },
    set: { type: "string", default: "heldout" },
    "reference-root": { type: "string" },
  },
});
if (!values["reference-root"])
  throw new Error("--reference-root PATH is required");
const set = JSON.parse(
  fs.readFileSync(path.join(here, `${values.set}.json`)),
).queries;
for (const q of set) {
  const p = path.join(here, "runs", values.run, `${q.id}-0-csj.json`);
  if (!fs.existsSync(p)) throw new Error(`Missing result: ${p}`);
  const d = JSON.parse(fs.readFileSync(p)),
    r = d.results[0];
  const lines = fs
    .readFileSync(
      path.resolve(values["reference-root"], q.repo, r.path),
      "utf8",
    )
    .split("\n");
  const target = q.regions?.find(
    (g) => g.path === r.path && r.start <= g.line && r.end >= g.line,
  );
  const mid = target?.line ?? r.start;
  console.log(
    `${q.id}: ${q.query}\nTOP: ${r.path}:${r.start}-${r.end} (${r.relevance}) ${target ? "EXACT REGION HIT" : "REGION MISS"}\n${lines
      .slice(Math.max(r.start - 1, mid - 4), Math.min(r.end, mid + 4))
      .map((s, i) => `${Math.max(r.start, mid - 3) + i}: ${s}`)
      .join("\n")}\n`,
  );
}
