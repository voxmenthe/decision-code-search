import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Per-file caps. Source gets the large one: indexing chunks at definition
 * boundaries and every Jev request is packed under a fixed envelope, so a big
 * source file costs index time, not request size. A 616 KB `scheduler.py` that
 * owns an engine loop was invisible under a flat 512 KiB cap. Auxiliary files
 * keep the small one, because above it they are overwhelmingly data (eval
 * sets, corpora, calibration dumps) that would crowd docs out of their budget.
 * In a docs folder (see `isProseCorpus`) Markdown and reST are what the search
 * is for, so they get the source cap and share the source budget: an API
 * reference page runs to megabytes, and a 31 MiB docs mirror lost 314 of its
 * 672 pages to the auxiliary budget without a word.
 */
export const MAX_SOURCE_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_FILE_BYTES = 512 * 1024;
/** Paths reported for files that were not indexed; counts carry the totals. */
const MAX_REPORTED_SKIPS = 50;
/** Bytes read to detect minified or otherwise unreadable large sources. */
const GENERATED_PROBE_BYTES = 64 * 1024;
const MAX_FILES = 50_000;
const MAX_SOURCE_BYTES = 192 * 1024 * 1024;
const CSJ_SOURCE_BYTES = 64 * 1024 * 1024;
const MAX_AUXILIARY_BYTES = 8 * 1024 * 1024;
const STAT_CONCURRENCY = 32;

const CSJ_SOURCE_EXTENSIONS = new Set(
  "py pyi pyx pxd js jsx mjs cjs ts tsx mts cts c cc cpp cxx h hh hpp hxx cu cuh metal m mm rs go java kt kts scala sc cs fs fsx vb swift rb php pl pm r R jl lua sh bash zsh fish ps1 sql nix ex exs erl hrl hs lhs clj cljs cljc edn lisp lsp scm ss racket rkt ml mli elm dart vue svelte astro html htm css scss sass less graphql gql proto thrift sol zig v sv vhd vhdl asm s groovy gradle cmake make mk bazel bzl tf hcl dockerfile jinja jinja2 j2 ejs erb mustache hbs handlebars pug"
    .toLowerCase()
    .split(" "),
);
const SOURCE_EXTENSIONS = new Set([...CSJ_SOURCE_EXTENSIONS, "l", "y"]);
const SOURCE_NAMES = new Set([
  "makefile",
  "gnumakefile",
  "dockerfile",
  "containerfile",
  "cmakelists.txt",
  "build",
  "workspace",
  "justfile",
  "rakefile",
  "gemfile",
  "jenkinsfile",
]);

function matchesSource(file: string, extensions: ReadonlySet<string>): boolean {
  return (
    extensions.has(extensionOf(file)) ||
    SOURCE_NAMES.has(path.basename(file).toLowerCase())
  );
}

export function isSourceFile(file: string): boolean {
  return matchesSource(file, SOURCE_EXTENSIONS);
}

const PROSE = /\.(md|markdown|mdx|rst)$/i;
export const isProse = (relPath: string): boolean => PROSE.test(relPath);

/** A docs folder: at least half of its files are Markdown or reST. */
export function isProseCorpus(paths: readonly string[]): boolean {
  return paths.filter(isProse).length >= 0.5 * paths.length;
}

const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".idea",
  ".vscode",
  ".cache",
  ".turbo",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "node_modules",
  "bower_components",
  "vendor",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".nyc_output",
  "site-packages",
  ".eggs",
  "egg-info",
]);

const SKIP_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "ico",
  "icns",
  "webp",
  "avif",
  "bmp",
  "tiff",
  "svg",
  "mp3",
  "mp4",
  "m4a",
  "wav",
  "ogg",
  "mov",
  "avi",
  "webm",
  "flac",
  "ttf",
  "otf",
  "woff",
  "woff2",
  "eot",
  "zip",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "7z",
  "rar",
  "jar",
  "war",
  "exe",
  "dll",
  "so",
  "dylib",
  "a",
  "o",
  "obj",
  "class",
  "pyc",
  "pyo",
  "wasm",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "db",
  "sqlite",
  "sqlite3",
  "parquet",
  "feather",
  "arrow",
  "npy",
  "npz",
  "safetensors",
  "pt",
  "pth",
  "pkl",
  "pickle",
  "bin",
  "lock",
  "map",
  "min.js",
  "min.css",
  "snap",
  "pem",
  "key",
  "crt",
  "der",
]);

const SKIP_NAMES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "bun.lock",
  "cargo.lock",
  "poetry.lock",
  "uv.lock",
  "gemfile.lock",
  "composer.lock",
  "go.sum",
  ".ds_store",
  ".env",
  ".envrc",
]);

function extensionOf(file: string): string {
  const base = path.basename(file).toLowerCase();
  for (const special of ["min.js", "min.css"])
    if (base.endsWith("." + special)) return special;
  const i = base.lastIndexOf(".");
  return i < 0 ? "" : base.slice(i + 1);
}

export function isSearchableFile(relPath: string): boolean {
  const base = path.basename(relPath).toLowerCase();
  if (SKIP_NAMES.has(base)) return false;
  if (base.startsWith(".env")) return false;
  return !SKIP_EXTENSIONS.has(extensionOf(relPath));
}

export async function findRepoRoot(dir: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", [
      "-C",
      dir,
      "rev-parse",
      "--show-toplevel",
    ]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function gitLsFiles(
  root: string,
): Promise<{ top: string; rels: string[] } | null> {
  try {
    const top = await findRepoRoot(root);
    if (!top) return null;
    const { stdout } = await execFileAsync(
      "git",
      ["-C", top, "ls-files", "-co", "--exclude-standard", "-z"],
      {
        maxBuffer: 128 * 1024 * 1024,
      },
    );
    return { top, rels: stdout.split("\0").filter(Boolean) };
  } catch {
    return null;
  }
}

async function walkDir(root: string): Promise<string[]> {
  const out: string[] = [];
  async function visit(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith("."))
          await visit(full);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        out.push(path.relative(root, full));
      }
    }
  }
  await visit(root);
  return out;
}

export interface ListedFile {
  rel: string;
  abs: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

/** A file left out of the index for its size, so absence claims can say so. */
export interface SkippedFile {
  path: string;
  size: number;
  source: boolean;
}

const CSJ_GENERATED_HEADER =
  /@generated|do not edit|auto-?generated|code generated by/i;

/** Readable generated source is searchable; skip only minified lines. */
export function looksGenerated(head: string): boolean {
  const lines = head.split("\n");
  return head.length / lines.length > 200;
}

async function readHead(abs: string): Promise<string> {
  const handle = await fs.open(abs, "r");
  try {
    const buffer = Buffer.alloc(GENERATED_PROBE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

export async function listFiles(
  root: string,
  options: { maxSourceBytes?: number; csjCompat?: boolean } = {},
): Promise<{
  files: ListedFile[];
  skippedLarge: number;
  skippedBudget: number;
  /** Source files first, then largest first; at most `MAX_REPORTED_SKIPS`. */
  skipped: SkippedFile[];
  skippedSource: number;
  /** Markdown and reST files left out by a per-file cap or the budget. */
  skippedProse: number;
}> {
  const {
    csjCompat = false,
    maxSourceBytes = csjCompat ? CSJ_SOURCE_BYTES : MAX_SOURCE_BYTES,
  } = options;
  if (!Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 0)
    throw new RangeError("maxSourceBytes must be a non-negative integer");
  const sourceFile = csjCompat
    ? (file: string) => matchesSource(file, CSJ_SOURCE_EXTENSIONS)
    : isSourceFile;
  const rootAbs = await fs.realpath(path.resolve(root));
  const git = await gitLsFiles(rootAbs);
  const absolute = git
    ? git.rels.map((r) => path.join(git.top, r))
    : (await walkDir(rootAbs)).map((r) => path.join(rootAbs, r));

  const wanted: { abs: string; rel: string }[] = [];
  for (const abs of absolute) {
    const rel = path.relative(rootAbs, abs);
    if (!rel || rel === ".." || rel.startsWith(".." + path.sep)) continue;
    if (rel.split(path.sep).some((part) => SKIP_DIRS.has(part))) continue;
    if (!isSearchableFile(rel)) continue;
    wanted.push({ abs, rel: rel.split(path.sep).join("/") });
  }

  const files: ListedFile[] = [];
  const skipped: SkippedFile[] = [];
  let cursor = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(STAT_CONCURRENCY, wanted.length) },
      async () => {
        for (;;) {
          const index = cursor++;
          if (index >= wanted.length) return;
          const item = wanted[index]!;
          let st;
          try {
            st = await fs.lstat(item.abs);
          } catch {
            continue;
          }
          if (!st.isFile() || st.size === 0) continue;
          const source = sourceFile(item.rel);
          // Prose keeps the small cap below unless the root is a docs folder.
          const cap = source || isProse(item.rel) ? MAX_SOURCE_FILE_BYTES : MAX_FILE_BYTES;
          if (st.size > cap) {
            skipped.push({ path: item.rel, size: st.size, source });
            continue;
          }
          // Deliberately excluded like `.min.js`, not a coverage gap.
          if (source && st.size > MAX_FILE_BYTES) {
            const head = await readHead(item.abs);
            if (
              looksGenerated(head) ||
              (csjCompat && CSJ_GENERATED_HEADER.test(head.slice(0, 2048)))
            )
              continue;
          }
          files.push({
            rel: item.rel,
            abs: item.abs,
            size: st.size,
            mtimeMs: st.mtimeMs,
            ctimeMs: st.ctimeMs,
          });
        }
      },
    ),
  );
  const proseRoot = !csjCompat && isProseCorpus(files.map((f) => f.rel));
  const primary = (rel: string) => sourceFile(rel) || (proseRoot && isProse(rel));
  const eligible = files.filter((file) => {
    if (primary(file.rel) || file.size <= MAX_FILE_BYTES) return true;
    skipped.push({ path: file.rel, size: file.size, source: false });
    return false;
  });
  // When every doc fits the auxiliary budget, docs claim it before data files,
  // so none is dropped. Docs too large to fit keep the plain order: putting
  // them first would index a fraction more of them and no config files at all.
  const auxiliaryDocs = (rel: string) => !primary(rel) && isProse(rel);
  const docsFit =
    !csjCompat &&
    eligible.reduce((n, f) => n + (auxiliaryDocs(f.rel) ? f.size : 0), 0) <=
      MAX_AUXILIARY_BYTES;
  const rank = (rel: string) =>
    primary(rel) ? 2 : docsFit && auxiliaryDocs(rel) ? 1 : 0;
  eligible.sort(
    (a, b) =>
      rank(b.rel) - rank(a.rel) ||
      a.rel.split("/").length - b.rel.split("/").length ||
      a.rel.localeCompare(b.rel),
  );
  const selected: ListedFile[] = [];
  const skippedLarge = skipped.length;
  let primaryBytes = 0;
  let auxiliaryBytes = 0;
  let skippedBudget = 0;
  for (const file of eligible) {
    if (primary(file.rel)) {
      primaryBytes += file.size;
      if (primaryBytes > maxSourceBytes || selected.length >= MAX_FILES)
        throw new Error(
          `${proseRoot ? "Docs and source exceed" : "Source exceeds"} the search budget (${maxSourceBytes / 1024 / 1024} MiB / 50,000 files). Narrow the search with -d <subdirectory>.`,
        );
    } else {
      if (
        auxiliaryBytes + file.size > MAX_AUXILIARY_BYTES ||
        selected.length >= MAX_FILES
      ) {
        skippedBudget++;
        skipped.push({ path: file.rel, size: file.size, source: false });
        continue;
      }
      auxiliaryBytes += file.size;
    }
    selected.push(file);
  }
  selected.sort((a, b) => a.rel.localeCompare(b.rel));
  skipped.sort(
    (a, b) =>
      Number(b.source) - Number(a.source) ||
      b.size - a.size ||
      a.path.localeCompare(b.path),
  );
  return {
    files: selected,
    skippedLarge,
    skippedBudget,
    skipped: skipped.slice(0, MAX_REPORTED_SKIPS),
    skippedSource: skipped.filter((s) => s.source).length,
    skippedProse: skipped.filter((s) => isProse(s.path)).length,
  };
}

export async function readTextFile(abs: string): Promise<string | null> {
  const buf = await fs.readFile(abs);
  if (buf.subarray(0, Math.min(buf.length, 8192)).includes(0)) return null;
  return buf.toString("utf8");
}
