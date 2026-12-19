// Free: record the indexed file set of every eval root plus any extra roots, or diff two recordings.
// Usage: node eval/scripts/listing-snapshot.ts OUT.json [--walk OLD_WALK.ts] [ROOT...]
//        node eval/scripts/listing-snapshot.ts --diff BEFORE.json AFTER.json
// For an old listing, save it first: git show REV:./src/corpus/walk.ts > /tmp/walk-old.ts
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isProse } from "../../src/corpus/walk.ts";

type Listing = { digest: string; skippedProse: number; list: [string, number][] } | { error: string };
const args = process.argv.slice(2);
const mib = (files: [string, number][]) => (files.reduce((n, [, size]) => n + size, 0) / 2 ** 20).toFixed(2) + " MiB";

if (args[0] === "--diff") {
  const [before, after] = args.slice(1, 3).map((f) => JSON.parse(readFileSync(f, "utf8")) as Record<string, Listing>);
  let same = 0;
  for (const [root, a] of Object.entries(before!)) {
    const b = after![root];
    if (!b || "error" in a || "error" in b) { console.log("ERROR", root); continue; }
    if (a.digest === b.digest) { same++; continue; }
    const [had, has] = [new Set(a.list.map(([p]) => p)), new Set(b.list.map(([p]) => p))];
    const entered = b.list.filter(([p]) => !had.has(p)), left = a.list.filter(([p]) => !has.has(p));
    const docs = (files: [string, number][]) => files.filter(([p]) => isProse(p)).length;
    console.log(`CHANGED ${root}: docs skipped ${a.skippedProse} -> ${b.skippedProse}; entered ${entered.length} (${docs(entered)} docs, ${mib(entered)}); left ${left.length} (${docs(left)} docs, ${mib(left)})`);
    if (entered.length + left.length <= 20) console.log("  in: " + entered.map(([p]) => p).join(", ") + "\n  out: " + left.map(([p]) => p).join(", "));
  }
  console.log(`unchanged: ${same} of ${Object.keys(before!).length}`);
} else {
  const out = args.shift()!;
  const walk = args[0] === "--walk" ? path.resolve(args.splice(0, 2)[1]!) : "../../src/corpus/walk.ts";
  const { listFiles } = (await import(walk)) as typeof import("../../src/corpus/walk.ts");
  const evalRoots = [
    "verifiers", "mlx-lm", "mlx", "gepa", "mlx-vlm", "dspy", "postgres", "omlx", "caddy", "celery", "tokio", "hono",
    "dflash-mlx", "cpython", "kubernetes", "linux/fs", "linux/kernel", "linux/mm", "linux/net", // Linux stress queries search a subsystem
    "dspy/docs", "mlx-docs", "typesafe-docs", "celery/docs",
  ].map((r) => path.resolve(".work/repos", r));
  const result: Record<string, Listing> = {};
  for (const root of [...evalRoots, ...args.map((r) => path.resolve(r))]) {
    try {
      const listed = await listFiles(root);
      const list = listed.files.map((f): [string, number] => [f.rel, f.size]);
      const digest = createHash("sha256").update(JSON.stringify(list)).digest("hex").slice(0, 16);
      result[root] = { digest, skippedProse: listed.skippedProse, list };
      console.log(`${digest} files=${list.length} docs-skipped=${listed.skippedProse} ${root}`);
    } catch (error) {
      result[root] = { error: (error as Error).message };
      console.log("ERROR " + root + ": " + (error as Error).message);
    }
  }
  writeFileSync(out, JSON.stringify(result));
}
