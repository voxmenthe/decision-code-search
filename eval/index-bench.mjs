/**
 * Cold and warm index timing on the reference repositories, using the
 * installed `csj` command (run `npm run build && npm link` first). Three fresh processes per
 * condition; the median is printed and every sample is written to
 * `eval/index-timings.json`.
 *
 *   node eval/index-bench.mjs --reference-root /path/to/your/repos
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    "reference-root": { type: "string" },
    repos: { type: "string", default: "verifiers,mlx,mlx-lm,dspy,mlx-vlm" },
  },
});
if (!values["reference-root"])
  throw new Error("--reference-root PATH is required");
const rows = [];
for (const repo of values.repos.split(","))
  for (const mode of ["rebuild", "warm"]) {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      const p = spawnSync(
        "csj",
        [
          "cache",
          "-d",
          path.resolve(values["reference-root"], repo),
          "--mode",
          "lexical",
          "--json",
          ...(mode === "rebuild" ? ["--no-cache"] : []),
        ],
        {
          encoding: "utf8",
          timeout: 30000,
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, TYPESAFE_API_KEY: "" },
        },
      );
      if (![0, 1].includes(p.status))
        throw new Error(p.stderr || p.error?.message);
      const d = JSON.parse(p.stdout);
      samples.push({
        wallMs: performance.now() - start,
        indexMs: d.timing.indexMs,
        searchMs: d.timing.totalMs,
        cacheHit: d.cacheHit,
        files: d.counts.files,
      });
    }
    rows.push({ repo, tool: "csj", mode, samples });
    console.log(
      repo,
      mode,
      Math.round(samples.map((s) => s.wallMs).sort((a, b) => a - b)[1]),
    );
  }
fs.writeFileSync(
  path.join(here, "index-timings.json"),
  JSON.stringify(
    {
      note: "Installed CLI, three fresh processes per condition. Rebuild bypasses derived cache, not the OS filesystem cache. Warm uses unchanged derived snapshots. Lexical mode with empty API key.",
      rows,
    },
    null,
    2,
  ) + "\n",
);
