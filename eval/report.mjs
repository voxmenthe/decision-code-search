/**
 * Metrics table for one or more run directories written by `run.mjs`.
 *
 * Rows are restricted to positive queries where every listed tool returned an
 * answer, so cost and rank describe the same work. With two tools (for
 * example `csj,lexical`) a Δ row shows the first minus the second.
 *
 *   node eval/report.mjs --runs dev,challenge
 *   node eval/report.mjs --runs ablation --tools csj,lexical
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "" },
    tools: { type: "string", default: "csj" },
  },
});
if (!values.runs) throw new Error("--runs is required");
const tools = values.tools.split(",");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function metrics(rows, tool) {
  const ok = rows.map((r) => r[tool]);
  const regions = rows.filter((r) => r.expectedRegions).map((r) => r[tool]);
  return {
    n: rows.length,
    hit1: rows.filter((r) => r[tool]?.rank === 1).length,
    hit3: rows.filter((r) => r[tool]?.rank && r[tool].rank <= 3).length,
    mrr: mean(rows.map((r) => (r[tool]?.rank ? 1 / r[tool].rank : 0))),
    regionN: regions.length,
    regionHit1: regions.filter((r) => r?.regionRank === 1).length,
    regionHit3: regions.filter((r) => r?.regionRank && r.regionRank <= 3)
      .length,
    regionsFound: regions.reduce((s, r) => s + (r?.regionsFound ?? 0), 0),
    regionsTotal: regions.reduce((s, r) => s + (r?.regionsTotal ?? 0), 0),
    input: mean(ok.map((r) => r.inputTokens)),
    requests: mean(ok.map((r) => r.requests)),
    ms: mean(ok.map((r) => r.ms)),
  };
}

const COLUMNS = [
  ["hit@1", (m) => `${m.hit1}/${m.n}`, (a, b) => a.hit1 - b.hit1],
  ["hit@3", (m) => `${m.hit3}/${m.n}`, (a, b) => a.hit3 - b.hit3],
  ["mrr", (m) => m.mrr.toFixed(3), (a, b) => (a.mrr - b.mrr).toFixed(3)],
  [
    "rgn@1",
    (m) => `${m.regionHit1}/${m.regionN}`,
    (a, b) => a.regionHit1 - b.regionHit1,
  ],
  [
    "rgn@3",
    (m) => `${m.regionHit3}/${m.regionN}`,
    (a, b) => a.regionHit3 - b.regionHit3,
  ],
  [
    "recall",
    (m) => `${m.regionsFound}/${m.regionsTotal}`,
    (a, b) => a.regionsFound - b.regionsFound,
  ],
  ["input", (m) => Math.round(m.input), (a, b) => Math.round(a.input - b.input)],
  [
    "req",
    (m) => m.requests.toFixed(2),
    (a, b) => (a.requests - b.requests).toFixed(2),
  ],
  ["ms", (m) => Math.round(m.ms), (a, b) => Math.round(a.ms - b.ms)],
];

const table = [["run", "tool", ...COLUMNS.map((c) => c[0])]];
for (const run of values.runs.split(",")) {
  const file = path.join(here, "runs", run, "summary.json");
  if (!existsSync(file)) throw new Error(`No summary for run: ${run}`);
  const all = JSON.parse(readFileSync(file, "utf8"));
  const complete = all.filter(
    (r) => r.gt.length && tools.every((t) => r[t] && !r[t].error),
  );
  const dropped = all.length - complete.length;
  const byTool = tools.map((t) => metrics(complete, t));
  byTool.forEach((m, i) =>
    table.push([
      i ? "" : run + (dropped ? ` (-${dropped})` : ""),
      tools[i],
      ...COLUMNS.map((c) => String(c[1](m))),
    ]),
  );
  if (byTool.length === 2)
    table.push([
      "",
      "Δ",
      ...COLUMNS.map((c) => String(c[2](byTool[0], byTool[1]))),
    ]);
}
const width = table[0].map((_, i) =>
  Math.max(...table.map((row) => row[i].length)),
);
for (const row of table)
  console.log(row.map((cell, i) => cell.padEnd(width[i])).join("  "));
