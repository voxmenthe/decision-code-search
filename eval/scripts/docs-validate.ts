// Free: load and validate the docs query sets for a split. Usage: node eval/scripts/docs-validate.ts dev|confirm
import path from "node:path";
import { loadDocsQueries } from "../lib/docs.ts";
const split = (process.argv[2] ?? "dev") as "dev" | "confirm";
const qs = loadDocsQueries(path.resolve("eval/sets/docs"), path.resolve(".work"), split);
const by: Record<string, Record<string, number>> = {};
for (const q of qs) { (by[q.corpus] ??= {})[q.stratum] = ((by[q.corpus] ??= {})[q.stratum] ?? 0) + 1; }
console.log(qs.length, JSON.stringify(by));
if (split === "dev") for (const q of qs.slice(0, 3)) console.log(JSON.stringify(q).slice(0, 400));
