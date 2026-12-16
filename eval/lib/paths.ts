import path from "node:path";
import { fileURLToPath } from "node:url";

export const EVAL_DIR = path.dirname(
  path.dirname(fileURLToPath(import.meta.url)),
);
export const PROJECT_DIR = path.dirname(EVAL_DIR);
/** Snapshots, index caches and provider responses; never tracked. */
export const WORK_DIR = process.env.DCS_WORK_DIR
  ? path.resolve(process.env.DCS_WORK_DIR)
  : path.join(PROJECT_DIR, ".work");
export const snapshotDir = (repo: string): string =>
  path.join(WORK_DIR, "repos", repo);
