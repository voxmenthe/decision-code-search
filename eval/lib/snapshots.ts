/**
 * Labels were read at one commit per repository. A snapshot is a real
 * checkout so discovery behaves as it does for a user, without local drift
 * or extra untracked files.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { EVAL_DIR, snapshotDir } from "./paths.ts";

export interface PinnedRepo {
  remote: string;
  commit: string;
}

export function pinnedRepos(
  reposJsonPath = path.join(EVAL_DIR, "repos.json"),
): Record<string, PinnedRepo> {
  return (JSON.parse(readFileSync(reposJsonPath, "utf8")) as {
    repos: Record<string, PinnedRepo>;
  }).repos;
}

function pin(repo: string): PinnedRepo {
  const repos = pinnedRepos();
  if (!Object.hasOwn(repos, repo))
    throw new Error(`Repository is not pinned in repos.json: ${repo}`);
  return repos[repo]!;
}

const git = (cwd: string, args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

export function listTrackedFiles(repoDir: string): string[] {
  return git(repoDir, ["ls-files", "-z"]).split("\0").filter(Boolean);
}

function validateCheckout(dir: string, pinned: PinnedRepo, allowDirty: boolean) {
  if (!existsSync(path.join(dir, ".git")))
    throw new Error(`Partial snapshot at ${dir}: missing .git`);
  let head: string;
  try {
    head = git(dir, ["rev-parse", "--verify", "HEAD"]).trim();
  } catch (cause) {
    throw new Error(`Partial snapshot at ${dir}: cannot resolve HEAD`, { cause });
  }
  if (head !== pinned.commit)
    throw new Error(
      `Snapshot ${dir} is at ${head}, but repos.json pins ${pinned.commit}`,
    );
  if (allowDirty) return;
  if (git(dir, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"]))
    throw new Error(`Dirty snapshot at ${dir}`);
}

export function requireSnapshot(
  repo: string,
  opts: { allowDirty?: boolean } = {},
): string {
  const pinned = pin(repo);
  const dir = snapshotDir(repo);
  if (!existsSync(dir))
    throw new Error(
      `No snapshot for ${repo}. Run: node eval/cli.ts snapshots --repos ${repo}`,
    );
  validateCheckout(dir, pinned, opts.allowDirty === true);
  return dir;
}

/**
 * Create the snapshot if it is missing. `mirrors` is an optional directory of
 * local clones named by repository, fetched from instead of the remote.
 */
export function materializeSnapshot(
  repo: string,
  mirrors?: string,
): { dir: string; created: boolean } {
  const pinned = pin(repo);
  const dir = snapshotDir(repo);
  // Linux is stress-only: its case-colliding names cannot coexist on APFS.
  const allowDirty = repo === "linux";
  if (lstatSync(dir, { throwIfNoEntry: false })) {
    validateCheckout(dir, pinned, allowDirty);
    return { dir, created: false };
  }

  const mirror = mirrors && path.resolve(mirrors, repo);
  const source = mirror && existsSync(mirror) ? mirror : pinned.remote;
  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(path.dirname(dir), { recursive: true });
  mkdirSync(tmp);
  try {
    git(tmp, ["init", "--quiet"]);
    git(tmp, ["fetch", "--quiet", "--depth", "1", source, pinned.commit]);
    git(tmp, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
    validateCheckout(tmp, pinned, allowDirty);
    if (lstatSync(dir, { throwIfNoEntry: false }))
      throw new Error(`Snapshot destination already exists: ${dir}`);
    renameSync(tmp, dir);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
  return { dir, created: true };
}
