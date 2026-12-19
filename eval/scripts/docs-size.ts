// Free: for each Git-tracked search root, how much Markdown/reST it holds against what the index admits.
// Usage: node eval/scripts/docs-size.ts ROOT...
import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import path from "node:path";
import { isProse, isSearchableFile, isSourceFile, listFiles, MAX_FILE_BYTES } from "../../src/corpus/walk.ts";

const mib = (bytes: number) => (bytes / 2 ** 20).toFixed(1) + " MiB";
for (const root of process.argv.slice(2).map((r) => path.resolve(r))) {
  const listed = await listFiles(root);
  const indexed = new Set(listed.files.map((f) => f.rel));
  const tally = { docs: [0, 0], docsIndexed: [0, 0], docsOverCap: [0, 0], data: [0, 0], dataIndexed: [0, 0], source: [0, 0] };
  const add = (key: keyof typeof tally, size: number) => { tally[key][0]!++; tally[key][1]! += size; };
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, maxBuffer: 1 << 28 }).toString().split("\0");
  for (const rel of tracked) {
    // Skip-listed folders such as vendor are not excluded here, so totals can run above what listFiles considers.
    if (!rel || !isSearchableFile(rel)) continue;
    const stat = lstatSync(path.join(root, rel), { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) continue;
    if (isProse(rel)) {
      add("docs", stat.size);
      if (indexed.has(rel)) add("docsIndexed", stat.size);
      if (stat.size > MAX_FILE_BYTES) add("docsOverCap", stat.size);
    } else if (isSourceFile(rel)) add("source", stat.size);
    else {
      add("data", stat.size);
      if (indexed.has(rel)) add("dataIndexed", stat.size);
    }
  }
  const show = ([files, bytes]: number[]) => `${files} files, ${mib(bytes!)}`;
  console.log(`${root}\n  docs: ${show(tally.docs)}; indexed ${show(tally.docsIndexed)}; over the per-file cap ${show(tally.docsOverCap)}; skipped ${listed.skippedProse}`);
  console.log(`  data files: ${show(tally.data)}; indexed ${show(tally.dataIndexed)}\n  source: ${show(tally.source)}`);
}
