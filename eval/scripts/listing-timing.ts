// Free: time cold and warm lexical searches for two dcs builds on the given roots, three runs each.
// Each build gets its own cache directory, so the two never invalidate each other's index.
// Usage: node eval/scripts/listing-timing.ts "OLD_COMMAND" "NEW_COMMAND" ROOT...
//   e.g. node eval/scripts/listing-timing.ts dcs "node bin/dcs.mjs" .work/repos/cpython
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const [oldCommand, newCommand, ...roots] = process.argv.slice(2);
const RUNS = 3;

function seconds(command: string, root: string, cache: string, cold: boolean): number {
  const [bin, ...rest] = command.split(" ");
  const args = [...rest, "list append over-allocation", "-d", root, "--mode", "lexical", "--compact", ...(cold ? ["--no-cache"] : [])];
  const started = performance.now();
  const run = spawnSync(bin!, args, { env: { ...process.env, DCS_CACHE_DIR: cache } });
  if (run.status !== 0) throw new Error(`${command} failed on ${root}: ${run.stderr.toString()}`);
  return (performance.now() - started) / 1000;
}

for (const root of roots.map((r) => path.resolve(r))) {
  for (const command of [oldCommand!, newCommand!]) {
    const cache = mkdtempSync(path.join(os.tmpdir(), "dcs-timing-"));
    const cold = Array.from({ length: RUNS }, () => seconds(command, root, cache, true));
    seconds(command, root, cache, false); // builds the index cache
    const warm = Array.from({ length: RUNS }, () => seconds(command, root, cache, false));
    rmSync(cache, { recursive: true, force: true });
    const show = (times: number[]) => times.map((t) => t.toFixed(2)).join(" ");
    console.log(`${root}\n  ${command}: cold ${show(cold)} s; warm ${show(warm)} s`);
  }
}
