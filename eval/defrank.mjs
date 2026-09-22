/**
 * Offline replay of a definition-ness ranking signal.
 *
 * Hypothesis: a file that *defines* symbols other files reference is more
 * likely to implement a behavior than a file that merely references symbols
 * defined elsewhere. The two dev losses that motivated it (ml2, vl4) were
 * both "definition loses to consumer".
 *
 * The signal is multiplicative on the file, so it can be applied exactly to a
 * recorded candidate score without re-running anything:
 *
 *     newScore = candidate.score * (1 + w * share(file))
 *
 * where `share` is the file's inbound reference count normalised against the
 * strongest candidate file for that query. Sweeping `w` therefore costs no
 * requests. Sweep on dev only; challenge is diagnostic; validation is not
 * touched here.
 *
 *   node eval/defrank.mjs --reference-root /path/to/your/repos --runs dev --norm log --weights 0,0.15,0.25,0.4
 */
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadIndex } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "dev" },
    weights: { type: "string", default: "0,0.01,0.02,0.05,0.1,0.2" },
    sets: { type: "string", default: "queries,hard-queries,regions" },
    norm: { type: "string", default: "linear" },
    delegation: { type: "string", default: "0" },
    df: { type: "string", default: "1" },
    "reference-root": { type: "string" },
  },
});
if (!values["reference-root"])
  throw new Error("--reference-root PATH is required");
const referenceRoot = path.resolve(values["reference-root"]);

/** Minimum identifier length, matching `expandReferences`. */
const MIN_NAME = 5;
/** A name defined in more files than this is ambiguous and carries no signal. */
const MAX_DEFINERS = 4;
/** Language protocol names name no behavior; see src/inbound.ts. */
const isProtocol = (n) => n.startsWith("__") && n.endsWith("__");

/**
 * Inbound reference count per file: how many *other* files mention a symbol
 * this file defines. Uses only the symbol table the index already builds, at
 * query time, so it reintroduces no cold-index cost.
 */
async function inboundCounts(repo) {
  const { corpus } = await loadIndex(path.join(referenceRoot, repo));
  const definers = new Map();
  for (const file of corpus.files)
    for (const symbol of file.symbols) {
      if (symbol.name.length < MIN_NAME || isProtocol(symbol.name)) continue;
      const set = definers.get(symbol.name) ?? new Set();
      set.add(file.path);
      definers.set(symbol.name, set);
    }
  // Document frequency: a name written in a large share of files is a common
  // word, not a reference. `decoder` is defined as a symbol in exactly one
  // mlx-vlm file yet appears in 116 others, which alone produced 116 of that
  // file's 127 inbound "references".
  const tokensOf = new Map();
  const docFreq = new Map();
  for (const file of corpus.files) {
    const toks = new Set(
      (file.chunks.map((c) => c.text).join("\n").match(/[A-Za-z_]\w*/g) ?? [])
        .filter((t) => t.length >= MIN_NAME && !isProtocol(t)),
    );
    tokensOf.set(file.path, toks);
    for (const t of toks) docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
  }
  const dfLimit = Number(values.df) * corpus.files.length;
  const inbound = new Map();
  for (const file of corpus.files) {
    const seen = new Set();
    for (const token of tokensOf.get(file.path)) {
      if ((docFreq.get(token) ?? 0) > dfLimit) continue;
      const targets = definers.get(token);
      if (!targets || targets.size > MAX_DEFINERS) continue;
      for (const target of targets)
        if (target !== file.path) seen.add(target);
    }
    for (const target of seen)
      inbound.set(target, (inbound.get(target) ?? 0) + 1);
  }
  return { inbound, definers };
}

const queries = values.sets
  .split(",")
  .flatMap(
    (set) =>
      JSON.parse(readFileSync(path.join(here, `${set}.json`), "utf8")).queries,
  );
const byId = new Map(queries.map((q) => [q.id, q]));

const matches = (p, gt) =>
  gt.some((g) =>
    g.startsWith("re:")
      ? new RegExp(g.slice(3)).test(p)
      : g.endsWith("/")
        ? p.startsWith(g)
        : p === g,
  );

const repos = [...new Set(queries.map((q) => q.repo))];
const inbound = new Map();
for (const repo of repos) inbound.set(repo, await inboundCounts(repo));

/**
 * Delegation density: distinct symbols a region references that are defined in
 * *other* files, per line of the region. A three-line `encode_image` that calls
 * a vision tower scores high; the tower's own arithmetic scores low.
 */
const srcCache = new Map();
function regionText(repo, rel, start, end) {
  const key = repo + "\u0000" + rel;
  let lines = srcCache.get(key);
  if (!lines) {
    try {
      lines = readFileSync(
        path.join(referenceRoot, repo, rel),
        "utf8",
      ).split("\n");
    } catch {
      lines = [];
    }
    srcCache.set(key, lines);
  }
  return lines.slice(start - 1, end);
}
function delegationRatio(repo, c) {
  const { definers } = inbound.get(repo);
  const lines = regionText(repo, c.path, c.start, c.end);
  if (!lines.length) return 0;
  const external = new Set();
  for (const token of new Set(lines.join("\n").match(/[A-Za-z_]\w*/g) ?? [])) {
    if (token.length < MIN_NAME || isProtocol(token)) continue;
    const targets = definers.get(token);
    if (!targets || targets.size > MAX_DEFINERS) continue;
    if (![...targets].every((t) => t === c.path)) external.add(token);
  }
  return external.size / lines.length;
}

const weights = values.weights.split(",").map(Number);
const runs = values.runs.split(",");
const tallies = weights.map(() => ({ hit1: 0, hit3: 0, n: 0, flips: [] }));

for (const run of runs) {
  const dir = path.join(here, "runs", run);
  if (!existsSync(dir)) throw new Error(`No run directory: ${run}`);
  for (const name of readdirSync(dir)) {
    const m = /^(.+)-(\d+)-csj\.json$/.exec(name);
    if (!m) continue;
    const q = byId.get(m[1]);
    if (!q || !q.gt?.length) continue;
    const d = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
    if (!d.candidates?.length) continue;
    const counts = inbound.get(q.repo).inbound;
    const peak =
      Math.max(0, ...d.candidates.map((c) => counts.get(c.path) ?? 0)) || 1;
    weights.forEach((w, i) => {
      const share = (p) => {
        const v = counts.get(p) ?? 0;
        return values.norm === "log"
          ? Math.log1p(v) / Math.log1p(peak)
          : v / peak;
      };
      const dw = Number(values.delegation);
      const ranked = [...d.candidates]
        .map((c) => ({
          path: c.path,
          score:
            c.score *
            (1 + w * share(c.path)) *
            (dw ? 1 - dw * Math.min(1, delegationRatio(q.repo, c)) : 1),
        }))
        .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
      // Collapse to file rank the way the eval harness scores hit@k.
      const files = [];
      for (const r of ranked) if (!files.includes(r.path)) files.push(r.path);
      const rank = files.findIndex((p) => matches(p, q.gt)) + 1;
      const t = tallies[i];
      t.n++;
      if (rank === 1) t.hit1++;
      if (rank && rank <= 3) t.hit3++;
      if (i === 0) t.flips.push({ id: m[1], rank });
      else {
        const base = tallies[0].flips[t.flips.length];
        t.flips.push({ id: m[1], rank });
        if (base && base.rank !== rank && (base.rank === 1) !== (rank === 1))
          t.changed = (t.changed ?? []).concat({
            id: m[1],
            won: rank === 1,
          });
      }
    });
  }
}

console.log(`runs: ${runs.join(",")}   rows: ${tallies[0].n}\n`);
console.log("weight   hit@1        hit@3        Δhit@1");
weights.forEach((w, i) => {
  const t = tallies[i];
  console.log(
    `${String(w).padEnd(8)} ${String(t.hit1).padStart(3)}/${t.n}     ${String(t.hit3).padStart(3)}/${t.n}     ${i ? (t.hit1 - tallies[0].hit1 > 0 ? "+" : "") + (t.hit1 - tallies[0].hit1) : "—"}`,
  );
});
weights.forEach((w, i) => {
  if (i && tallies[i].changed?.length) {
    const won = {},
      lost = {};
    for (const c of tallies[i].changed) {
      const into = c.won ? won : lost;
      into[c.id] = (into[c.id] ?? 0) + 1;
    }
    const fmt = (o) =>
      Object.entries(o)
        .map(([k, v]) => `${k}×${v}`)
        .join(" ") || "none";
    console.log(
      `\nw=${w}\n  gained rank 1: ${fmt(won)}\n  lost rank 1:   ${fmt(lost)}`,
    );
  }
});
