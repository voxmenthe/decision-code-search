/**
 * Qualitative probe on fresh, unlabeled queries.
 *
 * The scored sets measure rank against fixed labels. This shows what an agent
 * actually sees: the top regions returned for sixteen varied question types,
 * printed so the source can be read and judged by hand. Queries here are
 * deliberately NOT in any labeled set, so nothing observed can leak into a
 * tuned constant.
 *
 *   node eval/qualitative.mjs --reference-root /path/to/your/repos
 *   node eval/qualitative.mjs --reference-root /path/to/your/repos --only tests,absent
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));

const CASES = [
  {
    id: "cpp",
    kind: "implementation, C++",
    repo: "mlx",
    query: "converting an array to a different dtype",
  },
  {
    id: "stream",
    kind: "implementation, Python",
    repo: "mlx-lm",
    query: "streaming tokens back to the caller as they are generated",
  },
  {
    id: "tests",
    kind: "test-seeking",
    repo: "mlx-lm",
    query: "tests that check sampling temperature behavior",
  },
  {
    id: "docs",
    kind: "documentation-seeking",
    repo: "mlx-lm",
    query: "documentation showing how to install the package",
  },
  {
    id: "config",
    kind: "configuration-seeking",
    repo: "dspy",
    query: "the continuous integration workflow configuration",
  },
  {
    id: "backoff",
    kind: "cross-cutting concept",
    repo: "dspy",
    query: "retrying a failed request with exponential backoff",
  },
  {
    id: "baseclass",
    kind: "structural",
    repo: "mlx",
    query: "the base class every optimizer inherits from",
  },
  {
    id: "absent",
    kind: "absent behavior",
    repo: "mlx-lm",
    query: "training a diffusion model with a DDPM noise schedule",
  },
  {
    id: "errors",
    kind: "error handling",
    repo: "dspy",
    query: "handling a request that times out",
  },
  {
    id: "concurrency",
    kind: "concurrency",
    repo: "verifiers",
    query: "running rollouts concurrently with a bounded worker pool",
  },
  {
    id: "cli",
    kind: "CLI entry point",
    repo: "mlx-lm",
    query: "the command line entry point for converting a model",
  },
  {
    id: "serialize",
    kind: "serialization",
    repo: "mlx-lm",
    query: "saving model weights to a safetensors file",
  },
  {
    id: "kvcache",
    kind: "caching / reuse",
    repo: "mlx-lm",
    query: "reusing computed key and value pairs across generation steps",
  },
  {
    id: "numeric",
    kind: "numeric kernel",
    repo: "mlx",
    query: "computing softmax in a numerically stable way",
  },
  {
    id: "symbol",
    kind: "symbol lookup",
    repo: "mlx-lm",
    query: "where the rotary position embedding class is defined",
  },
  {
    id: "absent2",
    kind: "absent behavior",
    repo: "mlx",
    query: "OAuth2 device flow authentication against an identity provider",
  },
];

const { values } = parseArgs({
  options: { only: { type: "string" }, "reference-root": { type: "string" } },
});
if (!values["reference-root"])
  throw new Error("--reference-root PATH is required");
const REPOS = path.resolve(values["reference-root"]);
const picked = values.only
  ? CASES.filter((c) => values.only.split(",").includes(c.id))
  : CASES;

async function ask(c) {
  const bin = path.resolve(here, "../bin/csj.mjs");
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      [bin, c.query, "-d", path.join(REPOS, c.repo), "--json", "-n", "3"],
      {
        env: { ...process.env, CSJ_MODEL: "jev-1.13.0" },
        maxBuffer: 1 << 24,
      },
    );
    const out = JSON.parse(stdout);
    return {
      lines: out.results
        .slice(0, 3)
        .map(
          (r, i) =>
            `${i + 1} ${r.score.toFixed(2)} ${r.path}:${r.start}-${r.end} ${r.headline ?? ""}`.trim(),
        ),
      note:
        stderr.trim() +
        (out.answerExists !== undefined
          ? `  answerExists=${out.answerExists.toFixed(2)}${out.absent ? " ABSENT" : ""}`
          : ""),
    };
  } catch (error) {
    return { lines: [`ERROR: ${error.message.split("\n")[0]}`], note: "" };
  }
}

for (const c of picked) {
  console.log(`\n${"=".repeat(78)}\n${c.id}  [${c.kind}]  ${c.repo}\n  "${c.query}"`);
  const { lines, note } = await ask(c);
  for (const l of lines) console.log(`    `);
  const flag = note
    .split("\n")
    .filter((n) => !/^\s*\d+ ms/.test(n) && n.trim())
    .join(" | ");
  if (flag) console.log(`    [stderr] `);
}
