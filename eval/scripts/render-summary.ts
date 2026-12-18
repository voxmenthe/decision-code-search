// Free: re-render a frontier summary JSON with weighted gains. Usage: node eval/scripts/render-summary.ts SUMMARY.json [code|docs] [arm...]
import { readFileSync } from "node:fs";
import { renderSummaries, type ArmSummary } from "../lib/frontier.ts";
const [file, axis = "code", ...pick] = process.argv.slice(2);
let s = JSON.parse(readFileSync(file!, "utf8")) as ArmSummary[];
if (pick.length) s = pick.map((id) => s.find((x) => x.arm === id)!);
console.log(renderSummaries(s, axis as "code" | "docs"));
