// Free: record the first request smart search sends for each eval query of one repo, or diff two recordings.
// A changed index can change an answer only through a changed request or the inbound counts, recorded here too.
// Usage: node eval/scripts/first-request.ts REPO OUT.json [SRC_DIR]
//        node eval/scripts/first-request.ts --diff OLD.json NEW.json
// For an old SRC_DIR: git archive REV src | tar -x -C /tmp/old
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { JudgePort, JudgeRequest } from "../../src/judge.ts";

type Recording = { queries: Record<string, { units: string[]; digest: string }>; inbound: Record<string, number> };
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
const args = process.argv.slice(2);

if (args[0] === "--diff") {
  const [a, b] = args.slice(1, 3).map((f) => JSON.parse(readFileSync(f, "utf8")) as Recording);
  const ids = Object.keys(a!.queries);
  const changed = ids.filter((id) => a!.queries[id]!.digest !== b!.queries[id]?.digest);
  for (const id of changed) {
    const [x, y] = [a!.queries[id]!.units, b!.queries[id]?.units ?? []];
    const sameUnits = [...x].sort().join() === [...y].sort().join();
    console.log(`CHANGED ${id}: ${sameUnits ? "the same units in a different order" : "different units"}`);
  }
  console.log(`first request identical: ${ids.length - changed.length} of ${ids.length}`);
  const files = new Set([...Object.keys(a!.inbound), ...Object.keys(b!.inbound)]);
  console.log(`inbound count changed: ${[...files].filter((f) => a!.inbound[f] !== b!.inbound[f]).length} of ${files.size} files`);
} else {
  const [repo, out, srcDir = "src"] = args;
  const src = path.resolve(srcDir);
  const cache = mkdtempSync(path.join(os.tmpdir(), "dcs-first-request-"));
  process.env.DCS_CACHE_DIR = cache;
  const { search } = (await import(path.join(src, "search.ts"))) as typeof import("../../src/search.ts");
  const { loadIndex } = (await import(path.join(src, "corpus/index.ts"))) as typeof import("../../src/corpus/index.ts");
  const { prepareIsolatedSgrepCache } = (await import(path.join(src, "sgrep.ts"))) as typeof import("../../src/sgrep.ts");
  const root = path.resolve(".work/repos", repo!);
  const sgrepCacheDir = await prepareIsolatedSgrepCache(path.resolve(".work/sgrep"));
  const registry = JSON.parse(readFileSync("eval/registry.json", "utf8")) as { queries: { id: string; repo: string; query: string }[] };
  const stop = "first request recorded";
  const recording: Recording = { queries: {}, inbound: (await loadIndex(root, true)).inbound };
  for (const q of registry.queries.filter((x) => x.repo === repo)) {
    const seen: JudgeRequest[] = [];
    const judge: JudgePort = async (request) => {
      seen.push(request);
      throw new Error(stop);
    };
    await search(q.query, { root, mode: "smart", judge, fresh: true, sgrepCacheDir }).catch((error: Error) => {
      if (error.message !== stop) throw error;
    });
    const first = seen[0]!;
    recording.queries[q.id] = {
      units: first.state.units.map((unit) => sha(unit.text)), // keys are positions, so hash the text alone
      digest: sha([first.model, first.stage, first.state, first.questions]),
    };
  }
  rmSync(cache, { recursive: true, force: true });
  writeFileSync(out!, JSON.stringify(recording));
  console.log(`${Object.keys(recording.queries).length} ${repo} queries recorded from ${src}`);
}
