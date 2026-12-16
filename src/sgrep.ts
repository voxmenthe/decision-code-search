import { execFile } from "node:child_process";
import { promises as fs, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Chunk, Corpus } from "./corpus/types.ts";

const execFileAsync = promisify(execFile);
const DEFAULT_LIMIT = 2048;

function directoryExists(dir: string) {
  return statSync(dir, { throwIfNoEntry: false })?.isDirectory();
}

export interface SgrepOptions {
  limit?: number;
  cacheDir?: string;
  noCache?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SgrepHit extends Chunk {
  lexicalScore: number;
  semanticScore: number;
  fusedScore: number;
}

export interface SgrepResult {
  hits: SgrepHit[];
  distinctFiles: number;
  rawCount: number;
  outOfScopeCount: number;
  elapsedMs: number;
  /** The CLI reached -n; its internal candidate pools can run out earlier. */
  saturated: boolean;
}

/** Use a fresh directory for cold runs. Only assets, never index/, are shared. */
export async function prepareIsolatedSgrepCache(
  workCacheDir: string,
  warmAssetDir = process.env.SGREP_CACHE_DIR,
): Promise<string> {
  const cacheDir = path.resolve(workCacheDir);
  await fs.mkdir(cacheDir, { recursive: true });
  const home = os.homedir();
  const cache = path.join(home, ".cache");
  const xdg = process.env.XDG_CACHE_HOME || cache;
  const roots = [warmAssetDir, path.join(xdg, "sgrep"), path.join(cache, "sgrep")];
  const hubs = [
    process.env.HF_HUB_CACHE,
    process.env.HUGGINGFACE_HUB_CACHE,
    process.env.HF_HOME && path.join(process.env.HF_HOME, "hub"),
    path.join(cache, "huggingface", "hub"),
  ];
  const pack = "tree-sitter-language-pack";
  // HF_HOME can point at a cold hub even with sgrep's code model cached locally.
  const warmHub = hubs.find(
    (dir) => dir && directoryExists(path.join(dir, "models--minishlab--potion-code-16M-v2")),
  );
  const assets = {
    hub: [warmHub, ...hubs],
    [pack]: [path.join(home, "Library", "Caches", pack), path.join(xdg, pack)],
  };
  for (const [name, defaults] of Object.entries(assets)) {
    const candidates = [...roots.map((dir) => dir && path.join(dir, name)), ...defaults];
    const source = candidates.find((dir) => dir && directoryExists(dir));
    if (!source) continue;
    const destination = path.join(cacheDir, name);
    try {
      await fs.symlink(path.resolve(source), destination, "dir");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !directoryExists(destination))
        throw error;
    }
  }
  return cacheDir;
}

export interface RawSgrepHit {
  path: string;
  start: number;
  end: number;
  content: string;
  scores: { bm25: number; semantic: number; fused: number };
}

function parseHits(stdout: string): RawSgrepHit[] {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch (cause) {
    throw new Error("Invalid sgrep JSON", { cause });
  }
  if (!Array.isArray(rows)) throw new Error("Expected an array of sgrep hits");
  for (const [i, row] of rows.entries()) {
    if (
      typeof row?.path !== "string" ||
      !row.path ||
      !Number.isSafeInteger(row.start) ||
      !Number.isSafeInteger(row.end) ||
      typeof row.content !== "string" ||
      !Number.isFinite(row.scores?.bm25) ||
      !Number.isFinite(row.scores.semantic) ||
      !Number.isFinite(row.scores.fused)
    )
      throw new Error(`Invalid sgrep hit at index ${i}`);
  }
  return rows;
}

function sourceLines(corpus: Corpus, rel: string): string[] | null {
  const file = corpus.byPath.get(rel);
  if (!file) return null;
  const abs = path.join(corpus.root, rel);
  // A file or parent directory can become a symlink after discovery.
  try {
    if (realpathSync.native(abs) !== abs) return null;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return null;
    throw error;
  }
  if (file.source === undefined) throw new Error(`No indexed source for ${rel}`);
  const lines = file.source.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export async function runSgrepRoot(
  root: string,
  query: string,
  options: SgrepOptions = {},
) {
  const { limit = DEFAULT_LIMIT, timeoutMs = 60_000, signal, cacheDir, noCache } = options;
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("sgrep limit must be a positive integer");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1)
    throw new RangeError("sgrep timeoutMs must be a positive integer");
  const cacheArgs = cacheDir ? ["--cache-dir", cacheDir] : [];
  if (noCache) cacheArgs.push("--no-cache");
  const args = ["--json", "--explain", "-n", String(limit), ...cacheArgs, "--", query, root];
  const started = performance.now();
  const execution = execFileAsync(
    "sgrep",
    args,
    {
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs,
      signal,
      killSignal: "SIGKILL",
      env: {
        ...process.env,
        SGREP_CACHE_MAX_BYTES: process.env.SGREP_CACHE_MAX_BYTES ?? String(2 * 1024 * 1024 * 1024),
      },
    },
  );
  // Abort can reject execFile before the child closes its descriptors.
  const closed = new Promise<void>((resolve) => execution.child.once("close", () => resolve()));
  let stdout: string;
  try {
    ({ stdout } = await execution);
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    if (failure.code !== 1 || !/^\s*(?:\[\s*\])?\s*$/.test(failure.stdout ?? "")) throw error;
    stdout = "[]";
  } finally {
    // Node can send SIGTERM on abort even with a SIGKILL timeout signal.
    if (signal?.aborted) execution.child.kill("SIGKILL");
    await closed;
  }
  signal?.throwIfAborted();
  const rawHits = parseHits(stdout);
  return { rawHits, elapsedMs: performance.now() - started, command: ["sgrep", ...args], limit };
}

export function filterSgrepHits(
  corpus: Corpus,
  raw: { rawHits: readonly RawSgrepHit[]; elapsedMs: number; command: string[]; limit?: number },
): SgrepResult {
  const started = performance.now();
  const { rawHits, limit = DEFAULT_LIMIT } = raw;
  const hits: SgrepHit[] = [];
  const sources = new Map<string, string[] | null>();
  for (const row of rawHits) {
    const name = row.path.replaceAll("\\", "/");
    if (name.includes("\0") || path.win32.isAbsolute(name) || name.split("/").includes(".."))
      continue;
    const rel = path.posix.normalize(name);
    if (!sources.has(rel)) sources.set(rel, sourceLines(corpus, rel));
    const lines = sources.get(rel);
    if (!lines) continue;
    const { start, end, scores } = row;
    if (start < 1 || end < start || end > lines.length)
      throw new Error(`Invalid sgrep range: ${rel}:${start}-${end}`);
    const text = lines.slice(start - 1, end).join("\n");
    if (text.trim() !== row.content.replaceAll("\r\n", "\n").trim())
      throw new Error(`Stale sgrep content: ${rel}:${start}-${end}`);
    hits.push({
      path: rel,
      start,
      end,
      text,
      lexicalScore: scores.bm25,
      semanticScore: scores.semantic,
      fusedScore: scores.fused,
    });
  }
  return {
    hits,
    distinctFiles: new Set(hits.map((hit) => hit.path)).size,
    rawCount: rawHits.length,
    outOfScopeCount: rawHits.length - hits.length,
    elapsedMs: raw.elapsedMs + (performance.now() - started),
    saturated: rawHits.length >= limit,
  };
}

export async function runSgrep(
  corpus: Corpus,
  query: string,
  options: SgrepOptions = {},
): Promise<SgrepResult> {
  const raw = await runSgrepRoot(corpus.root, query, options);
  options.signal?.throwIfAborted();
  return filterSgrepHits(corpus, raw);
}
