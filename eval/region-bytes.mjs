// Offline: rebuild every judged region card from a run directory, with and
// without compaction, and report the byte ratio. Costs nothing and touches no
// provider.
//
//   node eval/region-bytes.mjs --reference-root /path/to/your/repos runs/dev
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { compactRegion } from "../src/chunk.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "reference-root": { type: "string" },
    tool: { type: "string", default: "csj" },
  },
});
const run = positionals[0];
if (!run) throw new Error("Usage: node eval/region-bytes.mjs --reference-root PATH runs/<name>");
if (!values["reference-root"])
  throw new Error("--reference-root PATH is required");
const dir = path.resolve(here, run);
const repoOf = new Map(
  JSON.parse(readFileSync(path.join(dir, "summary.json"), "utf8")).map((r) => [
    r.id,
    r.repo,
  ]),
);
const sources = new Map();
const lines = (repo, file) => {
  const key = `${repo}/${file}`;
  if (!sources.has(key))
    sources.set(
      key,
      readFileSync(path.join(values["reference-root"], repo, file), "utf8")
        .replaceAll("\r\n", "\n")
        .split("\n"),
    );
  return sources.get(key);
};

let raw = 0;
let compact = 0;
let regions = 0;
const worst = [];
const files = readdirSync(dir).filter((f) => f.endsWith(`-${values.tool}.json`));
for (const name of files) {
  const data = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
  const repo = repoOf.get(name.split("-")[0]);
  for (const c of data.candidates ?? []) {
    const text = lines(repo, c.path)
      .slice(c.start - 1, c.end)
      .join("\n");
    const before = Buffer.byteLength(text);
    const after = Buffer.byteLength(compactRegion(c.path, text));
    raw += before;
    compact += after;
    regions++;
    worst.push({ region: `${c.path}:${c.start}-${c.end}`, before, after });
  }
}
worst.sort((a, b) => b.before - b.after - (a.before - a.after));
console.log(
  JSON.stringify(
    {
      run,
      regions,
      rawBytes: raw,
      compactBytes: compact,
      saved: raw - compact,
      ratio: +(compact / raw).toFixed(4),
      meanRawPerQuery: Math.round(raw / files.length),
      biggestSavings: worst.slice(0, 5),
    },
    null,
    2,
  ),
);
