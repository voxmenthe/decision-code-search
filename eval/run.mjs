/**
 * Run one or more query sets against the tool and record every answer.
 *
 * Each query is answered by `bin/csj.mjs` in a fresh process against the
 * reference repository named by its `repo`, always with `--fresh` so a stored
 * answer never stands in for a measurement. Rows are saved incrementally under
 * `eval/runs/<out>/`, one JSON file per answer plus `summary.json`.
 *
 *   node eval/run.mjs --reference-root /path/to/your/repos --sets queries,hard-queries,regions --repeats 3 --out runs/dev
 *   node eval/run.mjs --reference-root /path/to/your/repos --sets validation --out runs/validation
 *   node eval/run.mjs --reference-root /path/to/your/repos --tools csj,lexical --sets queries --out runs/ablation
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.dirname(here);
const { values } = parseArgs({
  options: {
    tools: { type: "string", default: "csj" },
    sets: { type: "string", default: "queries,hard-queries" },
    ids: { type: "string", default: "" },
    out: { type: "string", default: "runs/dev" },
    repeats: { type: "string", default: "1" },
    "reference-root": { type: "string" },
  },
});
const tools = values.tools.split(",");
if (tools.some((tool) => !["csj", "lexical"].includes(tool)))
  throw new Error("Unknown evaluation tool; --tools accepts csj and lexical");
if (!Number.isInteger(Number(values.repeats)) || Number(values.repeats) < 1)
  throw new Error("repeats must be a positive integer");
if (!values["reference-root"])
  throw new Error(
    "--reference-root PATH is required: the directory holding the reference repositories named by each query's `repo`",
  );
const referenceRoot = path.resolve(values["reference-root"]);
const out = path.resolve(here, values.out);
mkdirSync(out, { recursive: true });
const queries = values.sets
  .split(",")
  .flatMap(
    (set) =>
      JSON.parse(readFileSync(path.join(here, `${set}.json`), "utf8")).queries,
  );
for (const q of queries)
  for (const [relative, expected] of Object.entries(q.sourceHashes ?? {})) {
    const actual = createHash("sha256")
      .update(readFileSync(path.join(referenceRoot, q.repo, relative)))
      .digest("hex");
    if (actual !== expected)
      throw new Error(`Ground-truth source changed: ${q.repo}/${relative}`);
  }
const sourceHash = (directory) => {
  const hash = createHash("sha256");
  for (const folder of ["src", "bin"])
    for (const name of readdirSync(path.join(directory, folder)).sort()) {
      hash.update(folder + "/" + name);
      hash.update(readFileSync(path.join(directory, folder, name)));
    }
  hash.update(readFileSync(path.join(directory, "package-lock.json")));
  return hash.digest("hex");
};
writeFileSync(
  path.join(out, "metadata.json"),
  JSON.stringify(
    {
      startedAt: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      model: process.env.CSJ_MODEL || "jev-1.13.0",
      sourceHash: sourceHash(project),
      queryHash: createHash("sha256")
        .update(JSON.stringify(queries))
        .digest("hex"),
      repoCommits: Object.fromEntries(
        [...new Set(queries.map((q) => q.repo))].map((repo) => [
          repo,
          spawnSync(
            "git",
            ["-C", path.join(referenceRoot, repo), "rev-parse", "HEAD"],
            { encoding: "utf8" },
          ).stdout?.trim() || null,
        ]),
      ),
    },
    null,
    2,
  ) + "\n",
);
const matches = (file, expected) =>
  expected.startsWith("re:")
    ? new RegExp(expected.slice(3)).test(file)
    : expected.endsWith("/")
      ? file.startsWith(expected)
      : file === expected;
const rows = [];
for (let repeat = 0; repeat < Number(values.repeats); repeat++)
  for (const [qi, q] of queries.entries()) {
    if (values.ids && !values.ids.split(",").includes(q.id)) continue;
    const row = {
      id: q.id,
      repeat,
      query: q.query,
      repo: q.repo,
      gt: q.gt,
      expectedRegions: q.regions,
    };
    // Alternate tool order between rows so neither tool always runs first.
    const order = (qi + repeat) % 2 ? [...tools].reverse() : tools;
    for (const tool of order) {
      const root = path.join(referenceRoot, q.repo);
      const args = [path.join(project, "bin/csj.mjs")];
      if (tool === "lexical") args.push("--mode", "lexical");
      // Never let a stored answer stand in for a measurement.
      if (tool === "csj") args.push("--fresh");
      const start = performance.now();
      const proc = spawnSync(
        process.execPath,
        [...args, q.query, "-d", root, "--json"],
        { encoding: "utf8", timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
      );
      const wallMs = performance.now() - start;
      if (proc.error || ![0, 1].includes(proc.status)) {
        row[tool] = {
          error: proc.error?.message ?? proc.stderr,
          rank: null,
          wallMs,
        };
        console.error(`${q.id} ${tool} ERROR ${row[tool].error}`);
        continue;
      }
      const data = JSON.parse(proc.stdout);
      writeFileSync(
        path.join(out, `${q.id}-${repeat}-${tool}.json`),
        JSON.stringify(data, null, 2) + "\n",
      );
      const rank =
        data.results.findIndex((r) => q.gt.some((gt) => matches(r.path, gt))) +
        1;
      const covers = (r, gt) =>
        r.path === gt.path && r.start <= gt.line && r.end >= gt.line;
      const regionRank = q.regions
        ? data.results.findIndex((r) => q.regions.some((gt) => covers(r, gt))) +
          1
        : undefined;
      // Recall over every labeled region, not just the easiest one: a query
      // whose behavior lives in three places is only answered by finding them.
      const regionsFound = q.regions
        ? q.regions.filter((gt) =>
            data.results.slice(0, 10).some((r) => covers(r, gt)),
          ).length
        : undefined;
      const stats = Object.values(data.stats);
      row[tool] = {
        rank: rank || null,
        regionRank: regionRank === undefined ? undefined : regionRank || null,
        regionsFound,
        regionsTotal: q.regions?.length,
        ms: data.timing.totalMs,
        wallMs,
        cacheHit: data.cacheHit,
        inputTokens: stats.reduce((sum, s) => sum + s.inputTokens, 0),
        outputTokens: stats.reduce((sum, s) => sum + s.outputTokens, 0),
        requests: stats.reduce((sum, s) => sum + s.requests, 0),
        top: data.results[0],
        evidence: data.evidence,
        models: [...new Set(stats.flatMap((s) => s.models ?? []))],
        stageTokens: Object.fromEntries(
          Object.entries(data.stats).map(([k, v]) => [k, v.inputTokens]),
        ),
        stateBytes: Object.fromEntries(
          Object.entries(data.stats).map(([k, v]) => [k, v.stateBytes ?? {}]),
        ),
        answerExists: data.answerExists,
        kind: data.kind,
        candidates: data.counts.candidates,
      };
    }
    rows.push(row);
    writeFileSync(
      path.join(out, "summary.json"),
      JSON.stringify(rows, null, 2) + "\n",
    );
    console.log(
      q.id,
      tools
        .map(
          (t) =>
            `${t}=${row[t].rank ?? "miss"} ${(row[t].ms ?? 0).toFixed(0)}ms ${row[t].inputTokens ?? 0}in`,
        )
        .join(" | "),
    );
  }
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
for (const tool of tools) {
  const positive = rows.filter((r) => r.gt.length);
  const data = positive.map((r) => r[tool]);
  const valid = data.filter((r) => !r.error);
  const regions = positive
    .filter((r) => r.expectedRegions)
    .map((r) => r[tool]);
  const negatives = rows.filter((r) => !r.gt.length).map((r) => r[tool]);
  const bytes = {};
  for (const r of valid)
    for (const [stage, groups] of Object.entries(r.stateBytes ?? {}))
      for (const [group, value] of Object.entries(groups))
        bytes[`${stage}.${group}`] = (bytes[`${stage}.${group}`] ?? 0) + value;
  console.log(
    JSON.stringify({
      tool,
      n: data.length,
      errors: data.length - valid.length,
      hit1: data.filter((r) => r.rank === 1).length,
      hit3: data.filter((r) => r.rank && r.rank <= 3).length,
      hit10: data.filter((r) => r.rank && r.rank <= 10).length,
      mrr: mean(data.map((r) => (r.rank ? 1 / r.rank : 0))),
      regionN: regions.length,
      regionHit1: regions.filter((r) => r?.regionRank === 1).length,
      regionHit3: regions.filter((r) => r?.regionRank && r.regionRank <= 3)
        .length,
      regionRecall:
        regions.reduce((s, r) => s + (r?.regionsFound ?? 0), 0) +
        "/" +
        regions.reduce((s, r) => s + (r?.regionsTotal ?? 0), 0),
      meanMs: mean(valid.map((r) => r.ms)),
      meanWallMs: mean(valid.map((r) => r.wallMs)),
      meanInput: mean(valid.map((r) => r.inputTokens)),
      meanOutput: mean(valid.map((r) => r.outputTokens)),
      meanRequests: mean(valid.map((r) => r.requests)),
      twoRequests: valid.filter((r) => r.requests === 2).length,
      meanStateBytes: Object.fromEntries(
        Object.entries(bytes)
          .map(([k, v]) => [k, Math.round(v / Math.max(1, valid.length))])
          .sort((a, b) => b[1] - a[1]),
      ),
      negatives: negatives.length
        ? {
            n: negatives.length,
            meanAnswerExists: mean(
              negatives.map((r) => r.answerExists ?? 0),
            ),
            weak: negatives.filter((r) => r.evidence === "weak").length,
          }
        : undefined,
    }),
  );
}
if (rows.some((r) => tools.some((t) => r[t].error))) process.exitCode = 1;
