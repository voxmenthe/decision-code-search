// Free: compile a sealed confirmation set against the pinned snapshots. Usage: node eval/scripts/sealed-validate.ts eval/sets/confirm2/code-confirm2.json
import path from "node:path";
import { compileSealedSet } from "../lib/registry.ts";
const qs = compileSealedSet(path.resolve(process.argv[2]!), "confirm");
const by: Record<string, Record<string, number>> = {};
for (const q of qs) (by[q.repo] ??= {})[q.stratum] = (by[q.repo]![q.stratum] ?? 0) + 1;
console.log(qs.length, JSON.stringify(by), qs.filter((q) => q.gold.kind === "positive" && !q.gold.regions?.length).length, "positives without regions");
