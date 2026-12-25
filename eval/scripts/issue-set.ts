/**
 * Builds the sealed issue-localization set from SWE-bench Verified: the query is the issue title and the gold
 * regions are the pre-fix lines the merged patch changed. Selection is mechanical, so no one judged a label
 * or saw a search result: titles of at least 6 words, up to 12 instances per repository in sha256(id) order.
 *
 * `issues2` is the second, disjoint set: up to 20 further instances per repository by the same rules.
 *
 *   node eval/scripts/issue-set.ts <dir with datasets-server rows JSON> [issues2]
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EVAL_DIR } from "../lib/paths.ts";

const dir = process.argv[2]!;
const second = process.argv[3] === "issues2";
const PER_REPO = second ? 20 : 12, MIN_WORDS = 6;
const SETS = path.join(EVAL_DIR, "sets/confirm3");
const used = new Set<string>(second
  ? JSON.parse(readFileSync(path.join(SETS, "issues.json"), "utf8")).queries.map((q: { id: string }) => q.id) : []);
type Instance = { instance_id: string; repo: string; base_commit: string; patch: string; problem_statement: string };
const rows = readdirSync(dir).filter((f) => f.endsWith(".json"))
  .flatMap((f) => (JSON.parse(readFileSync(path.join(dir, f), "utf8")).rows as { row: Instance }[]).map((r) => r.row));

/** Pre-image line ranges a unified diff changes; a pure insertion counts as the line it follows. */
export function changedRanges(patch: string) {
  const out: { path: string; start: number; end: number }[] = [];
  let file = "", at = 0, open: { start: number; end: number } | undefined;
  const close = () => { if (open && file) out.push({ path: file, ...open }); open = undefined; };
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -(\d+)/.exec(line);
    if (line.startsWith("diff --git")) { close(); file = ""; at = 0; }
    else if (line.startsWith("--- ")) { file = line.startsWith("--- a/") ? line.slice(6).trim() : ""; }
    else if (line.startsWith("+++ ") && at === 0) continue;
    else if (hunk) { close(); at = Number(hunk[1]); }
    else if (at === 0) continue;
    else if (line.startsWith("-")) { open = { start: open?.start ?? at, end: at }; at++; }
    else if (line.startsWith("+")) { open ??= { start: Math.max(1, at - 1), end: Math.max(1, at - 1) }; }
    else if (line.startsWith(" ") || line === "") { close(); at++; }
  }
  close();
  return out;
}

const byRepo = new Map<string, Instance[]>();
for (const r of rows) byRepo.set(r.repo, [...(byRepo.get(r.repo) ?? []), r]);
const key = (r: Instance) => createHash("sha256").update(r.instance_id).digest("hex");
const queries = [...byRepo].sort(([a], [b]) => a.localeCompare(b)).flatMap(([repo, list]) => list
  .sort((a, b) => key(a).localeCompare(key(b)))
  .map((r) => ({ r, title: r.problem_statement.split("\n").map((l) => l.trim()).find(Boolean) ?? "", regions: changedRanges(r.patch) }))
  .filter(({ r, title, regions }) => !used.has(r.instance_id) && title.split(/\s+/).length >= MIN_WORDS && regions.length > 0)
  .slice(0, PER_REPO)
  .map(({ r, title, regions }) => ({ id: r.instance_id, repo, commit: r.base_commit, query: title.slice(0, 400), regions })));
writeFileSync(path.join(SETS, second ? "issues2.json" : "issues.json"), JSON.stringify({
  note: "SWE-bench Verified issue titles; gold = pre-fix lines changed by the merged patch. Built by eval/scripts/issue-set.ts.", queries }, null, 1) + "\n");
console.log(rows.length, "rows ->", queries.length, Object.fromEntries([...byRepo.keys()].map((k) => [k, queries.filter((q) => q.repo === k).length])));
