import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import path from "node:path";
import { listTrackedFiles } from "./snapshots.ts";

const stop = new Set(`the and for that this with from into when then than they their them there were was used use uses using
find code file files function functions every place places involved library performs perform decides decide now such
which whose what also only both before after about above each some other same very would could should must does make makes
made previously new still where while without within itself instead first second later its one`.split(/\s+/));
const sourceFile = /\.(py|pyi|c|cc|cpp|h|hpp|m|mm|metal|cu|js|ts|rs|go)$/;

function taskTerms(task: string) {
  const words = task.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? [];
  return new Set(words.flatMap(word => word.split("-"))
    .filter(word => word.length >= 4 && !stop.has(word))
    .map(word => word.replace(/(ing|ed|es|s)$/, "")));
}

// Explicit paths include tracked files ignored by rg and exclude untracked ones.
// Bound argv size even for large trees.
function sourceBatches(files: Set<string>) {
  const batches: string[][] = [];
  let batch: string[] = [];
  let bytes = 0;
  for (const file of files) {
    const size = Buffer.byteLength(file) + 1;
    if (bytes + size > 64 * 1024) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function lexicalDifficulty(repoDir: string, task: string, requiredFiles: readonly string[]) {
  const files = new Set(listTrackedFiles(repoDir).filter(file =>
    sourceFile.test(file) && lstatSync(path.join(repoDir, file)).isFile(),
  ));
  for (const file of requiredFiles)
    if (!files.has(file)) throw new Error(`Required file is not a tracked source: ${file}`);

  const terms = taskTerms(task);
  const batches = sourceBatches(files);
  const scores = new Map<string, number>();
  const hits = new Map<string, string[]>(requiredFiles.map(file => [file, []]));
  for (const term of terms) {
    const matched = new Set<string>();
    for (const batch of batches) {
      const result = spawnSync("rg", [
        "--no-config", "-il0", "-e", `\\b${term}`, "--", ...batch,
      ], { cwd: repoDir, encoding: "utf8" });
      if (result.error) throw result.error;
      if (result.status === 1) continue;
      if (result.status !== 0) throw new Error(`rg failed for ${term}: ${result.stderr}`);
      for (const file of result.stdout.split("\0")) if (file) matched.add(file);
    }
    const weight = Math.log((files.size + 1) / (matched.size + 1));
    for (const file of matched) {
      scores.set(file, (scores.get(file) ?? 0) + weight);
      hits.get(file)?.push(term);
    }
  }

  return requiredFiles.map(file => {
    const score = scores.get(file) ?? 0;
    let rank = 1;
    for (const other of scores.values()) if (other > score) rank++;
    return { file, rank, totalFiles: files.size, termsHit: hits.get(file)!, totalTerms: terms.size };
  });
}
