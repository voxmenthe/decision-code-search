// Free: on stored eval rows from repos whose root skips docs, how often would the skipped-docs warning print?
// The CLI gates on `direct`; rows store `score` (direct plus a lexical bonus, scaled by path and definition factors),
// so "weak" here is an estimate. Usage: [REPOS=cpython,kubernetes,postgres] node eval/scripts/skipped-docs-gate.ts ROWS.jsonl...
import { readFileSync } from "node:fs";

type Row = { queryId: string; absent: boolean; results: { role?: string; score: number }[] };
const repos = new Set((process.env.REPOS ?? "cpython,kubernetes,postgres").split(","));
const registry = JSON.parse(readFileSync("eval/registry.json", "utf8")) as { queries: { id: string; repo: string }[] };
const repoOf = new Map(registry.queries.map((q) => [q.id, q.repo]));

for (const file of process.argv.slice(2)) {
  const rows = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Row)
    .filter((row) => repos.has(repoOf.get(row.queryId) ?? ""));
  const weak = rows.filter((row) => !row.absent && (row.results[0]?.score ?? 0) < 0.7);
  const absent = rows.filter((row) => row.absent).length;
  const docOnTop = rows.filter((row) => row.results[0]?.role === "doc").length;
  console.log(`${file}: ${rows.length} rows; would print on ${weak.length} weak + ${absent} absent; doc on top ${docOnTop}`);
  for (const row of weak) console.log(`  weak: ${row.queryId} top score ${row.results[0]?.score.toFixed(2) ?? "none"}`);
}
