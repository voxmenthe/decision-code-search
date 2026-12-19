// Free: compare listing rules on real search roots: docs skipped and data files indexed under each walk.ts given.
// Usage: node eval/scripts/listing-rules.ts WALK_A.ts,WALK_B.ts [ROOT...]
// With no ROOT it uses every root in the dcs index cache, the folders agents have searched.
// For an old rule, save it first: git show REV:./src/corpus/walk.ts > /tmp/walk-old.ts
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { deserialize } from "node:v8";
import { cacheDirectory } from "../../src/corpus/index.ts";
import { isProse, isSourceFile } from "../../src/corpus/walk.ts";

const [walks, ...given] = process.argv.slice(2);
const rules = await Promise.all(walks!.split(",").map(async (file) =>
  (await import(path.resolve(file))) as typeof import("../../src/corpus/walk.ts")));
const cached = () => readdirSync(cacheDirectory()).filter((f) => f.endsWith(".bin"))
  .map((f) => (deserialize(readFileSync(path.join(cacheDirectory(), f))) as { root: string }).root);
const roots = [...new Set(given.length ? given.map((r) => path.resolve(r)) : cached())].filter((r) => existsSync(r)).sort();

console.log("docs skipped | data files indexed | file sets | root   (one value per rule, in the order given)");
for (const root of roots) {
  const listings = await Promise.all(rules.map((rule) => rule.listFiles(root)));
  const sets = listings.map((l) => l.files.map((f) => f.rel).join("\n"));
  const data = listings.map((l) => l.files.filter((f) => !isProse(f.rel) && !isSourceFile(f.rel)).length);
  const verdict = sets.every((s) => s === sets[0]) ? "same" : "DIFFER";
  console.log(`${listings.map((l) => l.skippedProse).join("/")} | ${data.join("/")} | ${verdict} | ${root}`);
}
