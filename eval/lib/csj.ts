import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { computeUsageCostUsd } from "../../src/judge.ts";
import { requireSnapshot } from "./snapshots.ts";
import { BudgetExceededError, type BudgetGuard, type CsjModel } from "./spend.ts";
import type { RankedSpan, RegistryQuery, SearchRunRecord } from "./types.ts";

const DEFAULT_BIN = "/Volumes/bdrive/repos/code-search-jev/bin/csj.mjs";
const preload = new URL("./csj-guard.mjs", import.meta.url).href;

export interface CsjOptions {
  guard: BudgetGuard;
  bin?: string;
  root?: string;
  model?: CsjModel;
  repeat?: number;
  apiKey?: string;
  signal?: AbortSignal;
}

export interface CsjRun extends SearchRunRecord {
  metadata: { bin: string; sha256: string; model: CsjModel; logPath: string };
}

export function csjBuildHash(bin = process.env.DCS_CSJ_BIN ?? DEFAULT_BIN): string {
  const resolved = path.resolve(bin);
  const root = path.dirname(path.dirname(resolved));
  const dist = path.join(root, "dist");
  const hash = createHash("sha256");
  const files = existsSync(dist)
    ? readdirSync(dist, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name)).sort()
    : [];
  if (resolved === DEFAULT_BIN && !files.length) throw new Error("Missing pinned csj dist");
  for (const file of [resolved, ...files]) {
    const bytes = readFileSync(file);
    hash.update(JSON.stringify([path.relative(root, file), bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}

const buildHash = csjBuildHash;

function runChild(args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    // Wait for the child's close, not just the abort notification, before releasing its slice.
    const child = execFile(process.execPath, args, {
      env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) return reject(signal.reason);
      const code = error ? error.code : 0;
      if (typeof code !== "number") return reject(error);
      resolve({ code, stdout, stderr });
    });
    const abort = () => child.kill();
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function tokens(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid csj count");
  return n;
}

function readHook(logPath: string) {
  const pending = new Set<number>();
  const usage = { inputTokens: 0, outputTokens: 0 };
  let requests = 0;
  let denied = false;
  for (const line of readFileSync(logPath, "utf8").split("\n")) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.type === "denied") denied = true;
    else if (row.type === "reserve") pending.add(row.id);
    else if (row.type === "settle" && pending.delete(row.id)) {
      requests++;
      usage.inputTokens += tokens(row.inputTokens);
      usage.outputTokens += tokens(row.outputTokens);
    } else throw new Error(`Unreconciled csj request: ${logPath}`);
  }
  if (pending.size) throw new Error(`Incomplete csj request: ${logPath}`);
  return { usage, requests, denied };
}

function parseResults(stdout: string, prefix: string, hook: ReturnType<typeof readHook>) {
  const data = JSON.parse(stdout);
  let input = 0, output = 0, requests = 0;
  type Stage = { inputTokens: number; outputTokens: number; requests: number };
  for (const stage of Object.values<Stage>(data.stats)) {
    input += tokens(stage.inputTokens);
    output += tokens(stage.outputTokens);
    requests += tokens(stage.requests);
  }
  if (requests !== hook.requests || input !== hook.usage.inputTokens ||
      output !== hook.usage.outputTokens)
    throw new Error("csj stats disagree with fetch guard usage");
  if (!Array.isArray(data.results) || typeof data.absent !== "boolean" ||
      (data.answerExists !== undefined && !Number.isFinite(data.answerExists)))
    throw new Error("Invalid csj search output");
  const results: RankedSpan[] = data.results.map((r: RankedSpan) => {
    if (!r.path || path.isAbsolute(r.path) || r.path.split("/").includes("..") ||
        !Number.isSafeInteger(r.start) || r.start < 1 ||
        !Number.isSafeInteger(r.end) || r.end < r.start || !Number.isFinite(r.score))
      throw new Error("Invalid csj result span");
    const { start, end, score, role } = r;
    return { path: path.posix.join(prefix, r.path), start, end, score, role };
  });
  return { results, absent: data.absent, answerExists: data.answerExists };
}

export async function runCsj(
  query: Pick<RegistryQuery, "id" | "query" | "split" | "repo" | "csjSubdir">,
  options: CsjOptions,
): Promise<CsjRun> {
  const { guard, repeat = 0, model = "jev-1.13.0", signal } = options;
  signal?.throwIfAborted();
  if (guard.split !== query.split) throw new BudgetExceededError("Wrong csj split");
  const apiKey = options.apiKey ?? process.env.TYPESAFE_API_KEY;
  if (!apiKey?.trim()) throw new Error("Missing TYPESAFE_API_KEY for csj");
  const prefix = query.csjSubdir ?? "";
  if (path.isAbsolute(prefix) || prefix.split("/").includes(".."))
    throw new Error("Invalid csj subdirectory");
  const root = path.resolve(options.root ?? requireSnapshot(query.repo), prefix);
  const bin = path.resolve(options.bin ?? process.env.DCS_CSJ_BIN ?? DEFAULT_BIN);
  const sha256 = buildHash(bin);
  const cache = path.join(guard.workDir, "cache", "csj", sha256, model);
  const runCacheDir = path.join(guard.workDir, "cache", "csj-runs");
  const drawHash = createHash("sha256")
    .update(JSON.stringify([sha256, root, query.id, query.query, model, repeat]))
    .digest("hex");
  const runCacheFile = path.join(runCacheDir, `${drawHash}.json`);
  if (existsSync(runCacheFile)) {
    return JSON.parse(readFileSync(runCacheFile, "utf8")) as CsjRun;
  }
  const logs = path.join(guard.workDir, "csj");
  mkdirSync(logs, { recursive: true });
  const result = await guard.withCsjBudget<CsjRun | Error>(model, query.id, repeat, async (slice) => {
    const logPath = path.join(logs, slice.id + ".jsonl");
    const args = [
      "--import", preload, bin, "--fresh", "--json", "-n", "10", "-d", root, "--", query.query,
    ];
    const start = performance.now();
    const { code, stdout, stderr } = await runChild(args, {
      ...process.env,
      TYPESAFE_API_KEY: apiKey,
      TYPESAFE_BASE_URL: "https://api.typesafe.ai",
      CSJ_CACHE_DIR: cache,
      CSJ_MODEL: model,
      DCS_CSJ_LOG_PATH: logPath,
      DCS_CSJ_MAX_REQUEST_TOKENS: String(slice.maxRequestTokens),
      DCS_CSJ_MAX_TOTAL_TOKENS: String(slice.maxTotalTokens),
    }, signal);
    const wallMs = performance.now() - start;
    const hook = readHook(logPath);
    const { usage, requests } = hook;
    // A clean denial (or csj failure after known calls) still has exact usage.
    if (hook.denied)
      return { usage, value: new BudgetExceededError(`csj token cap denied: ${logPath}`) };
    if (code !== 0 && code !== 1) {
      const detail = stderr.replaceAll(apiKey, "[redacted]").slice(0, 512);
      return { usage, value: new Error(`csj exit ${code}: ${detail}`) };
    }
    const value: CsjRun = {
      queryId: query.id, repeat, arm: model === "jev-1.13.0" ? "csj" : "csj-" + model,
      ...parseResults(stdout, prefix, hook),
      costUsd: computeUsageCostUsd(model, usage),
      inputTokens: usage.inputTokens, requests, wallMs,
      metadata: { bin, sha256, model, logPath },
    };
    return { usage, value };
  }, signal);
  if (result instanceof Error) throw result;
  mkdirSync(runCacheDir, { recursive: true });
  writeFileSync(runCacheFile + ".tmp", JSON.stringify(result, null, 2) + "\n", { flush: true });
  renameSync(runCacheFile + ".tmp", runCacheFile);
  return result;
}

/**
 * Warm csj's local lexical index cache for each unique (repo, csjSubdir) using
 * `--mode lexical` (zero API calls, zero spend) so measured baseline wall times
 * reflect warm-index search rather than one-off first-query index construction.
 */
export async function warmCsjCache(
  queries: readonly Pick<RegistryQuery, "repo" | "csjSubdir">[],
  options: { workDir: string; bin?: string; model?: CsjModel; signal?: AbortSignal },
): Promise<number> {
  const { workDir, model = "jev-1.13.0", signal } = options;
  const bin = path.resolve(options.bin ?? process.env.DCS_CSJ_BIN ?? DEFAULT_BIN);
  const sha256 = buildHash(bin);
  const cache = path.join(path.resolve(workDir), "cache", "csj", sha256, model);
  const roots = new Set<string>();
  for (const q of queries) {
    const prefix = q.csjSubdir ?? "";
    if (path.isAbsolute(prefix) || prefix.split("/").includes(".."))
      throw new Error("Invalid csj subdirectory");
    roots.add(path.resolve(requireSnapshot(q.repo), prefix));
  }
  for (const root of roots) {
    const { code, stderr } = await runChild(
      [bin, "--mode", "lexical", "--json", "-n", "1", "-d", root, "--", "warmup"],
      { ...process.env, CSJ_CACHE_DIR: cache, CSJ_MODEL: model },
      signal,
    );
    if (code !== 0 && code !== 1) {
      throw new Error(`csj lexical warmup failed on ${root} (exit ${code}): ${stderr.slice(0, 300)}`);
    }
  }
  return roots.size;
}
