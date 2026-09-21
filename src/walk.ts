import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 50_000;
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const MAX_AUXILIARY_BYTES = 8 * 1024 * 1024;
const STAT_CONCURRENCY = 32;

const SOURCE_EXTENSIONS = new Set(
  "py pyi pyx pxd js jsx mjs cjs ts tsx mts cts c cc cpp cxx h hh hpp hxx cu cuh metal m mm rs go java kt kts scala sc cs fs fsx vb swift rb php pl pm r R jl lua sh bash zsh fish ps1 sql nix ex exs erl hrl hs lhs clj cljs cljc edn lisp lsp scm ss racket rkt ml mli elm dart vue svelte astro html htm css scss sass less graphql gql proto thrift sol zig v sv vhd vhdl asm s groovy gradle cmake make mk bazel bzl tf hcl dockerfile jinja jinja2 j2 ejs erb mustache hbs handlebars pug"
    .toLowerCase()
    .split(" "),
);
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

function isSourceFile(file: string): boolean {
  return (
    SOURCE_EXTENSIONS.has(extensionOf(file)) ||
    SOURCE_NAMES.has(path.basename(file).toLowerCase())
  );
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

export async function listFiles(root: string): Promise<{
  files: ListedFile[];
  skippedLarge: number;
  skippedBudget: number;
}> {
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
  let skippedLarge = 0;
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
          if (st.size > MAX_FILE_BYTES) {
            skippedLarge++;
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
  files.sort(
    (a, b) =>
      Number(isSourceFile(b.rel)) - Number(isSourceFile(a.rel)) ||
      a.rel.split("/").length - b.rel.split("/").length ||
      a.rel.localeCompare(b.rel),
  );
  const selected: ListedFile[] = [];
  let sourceBytes = 0;
  let auxiliaryBytes = 0;
  let skippedBudget = 0;
  for (const file of files) {
    if (isSourceFile(file.rel)) {
      sourceBytes += file.size;
      if (sourceBytes > MAX_SOURCE_BYTES || selected.length >= MAX_FILES)
        throw new Error(
          "Source exceeds the search budget (64 MiB / 50,000 files). Narrow the search with -d <subdirectory>.",
        );
    } else {
      if (
        auxiliaryBytes + file.size > MAX_AUXILIARY_BYTES ||
        selected.length >= MAX_FILES
      ) {
        skippedBudget++;
        continue;
      }
      auxiliaryBytes += file.size;
    }
    selected.push(file);
  }
  selected.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files: selected, skippedLarge, skippedBudget };
}

export async function readTextFile(abs: string): Promise<string | null> {
  const buf = await fs.readFile(abs);
  if (buf.subarray(0, Math.min(buf.length, 8192)).includes(0)) return null;
  return buf.toString("utf8");
}
