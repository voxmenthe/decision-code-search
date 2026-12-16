import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  benchmarkIndexTiming, classifyCsjBenchMisses, computeCostSurface,
  evaluateOracleCeilings, measureShortlistCeilings, renderCeilingsMarkdown,
} from "../eval/lib/ceilings.ts";
import type { Registry, RegistryQuery } from "../eval/lib/types.ts";
import { presetDesign } from "../src/policy.ts";

function fixture(files: Record<string, string>) {
  const work = mkdtempSync(path.join(tmpdir(), "dcs-ceilings-"));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(work, { recursive: true, force: true });
  });
  const repo = path.join(work, "repo"), bench = path.join(work, "bench");
  mkdirSync(repo);
  mkdirSync(bench);
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(repo, file), text);
  function query(id: string, text: string, file = "owner.ts", line = 1): RegistryQuery {
    return {
      id, repo, query: text, commit: "fixture", origin: "fixture", sourceHashes: {},
      split: "dev", stratum: "csj-misses",
      gold: { kind: "positive", files: [file], regions: [{ path: file, start: line, end: line }] },
    };
  }
  function registry(...dev: RegistryQuery[]): Registry {
    const queries = [...dev];
    for (const split of ["confirm", "stress"] as const) {
      const id = split === "confirm" ? "audit1" : "locked";
      queries.push({ ...query(id, "locked"), split, repo: "unavailable", stratum: "regression" });
      writeFileSync(path.join(bench, id + ".json"), "must never parse");
    }
    const byStratum = { "csj-misses": 0, regression: 0, negative: 0, "agent-tasks": 0,
      "wording-mismatch": 0, scale: 0 };
    for (const q of queries) byStratum[q.stratum]++;
    return {
      version: 1, scoringVersion: "1", frozenAt: "", digest: "fixture", queries,
      counts: { total: queries.length, bySplit: { dev: dev.length, confirm: 1, stress: 1 },
        byStratum },
    };
  }
  return { repo, work, bench, query, registry };
}

it("gives the oracle only admitted units and checks Gate 0 on matched dev results", async () => {
  const { query, registry, bench } = fixture({
    "owner.ts": "export function backoff() { return 1; }",
    "caller.ts": "export function schedule() { return backoff(); }",
  });
  const target = query("case", "schedule caller backoff");
  const negative: RegistryQuery = {
    ...query("neg", "schedule"), stratum: "negative", gold: { kind: "negative" },
  };
  writeFileSync(path.join(bench, "case.json"), JSON.stringify({
    results: [{ path: "caller.ts", start: 1, end: 1 }],
  }));
  const narrow = presetDesign("better-shortlist-jev");
  narrow.shortlist = { channel: "lexical", k: 1 };
  narrow.verdict!.maxRegions = 1;
  narrow.verdict!.includeRole = true;
  const wider = structuredClone(narrow);
  wider.id = "admit-both";
  wider.shortlist.k = 2;
  const map = presetDesign("one-shot-map");
  const report = await evaluateOracleCeilings(registry(target, negative), [narrow, wider, map], { benchCsjDir: bench });
  expect(report.reference).toMatchObject({ queryIds: ["case"], csjHits: 0 });
  const [miss, hit, mapped] = report.designs;
  expect(miss!.rows[0]).toMatchObject({ fileHit1: false, regionHit1: false, absentFlagged: true, requests: 2 });
  expect(miss!.overall.absenceFlagged.hits).toBe(1);
  expect(miss!.passesGate0).toBe(false);
  expect(hit!.byStratum["csj-misses"]!.regionHit1.hits).toBe(1);
  expect(hit!.overall.meanCostUsd).toBeGreaterThan(0);
  expect(hit!.passesGate0).toBe(true);
  expect(mapped!.rows[0]).toMatchObject({ fileHit1: true, regionHit1: true, requests: 1 });
  expect(report.gate0).toBe(true);
  expect(renderCeilingsMarkdown({ oracle: report })).toContain("Gate 0: pass");
});

function installSgrep(work: string, hits: unknown[]) {
  const log = path.join(work, "calls");
  const bin = path.join(work, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "sgrep"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
console.log(${JSON.stringify(JSON.stringify(hits))});
`, { mode: 0o755 });
  vi.stubEnv("PATH", bin + path.delimiter + process.env.PATH);
  return () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
}

it("measures independent file and span ranks, including a reference-only rescue at slot eight", async () => {
  const semantic = "export function delay() { return 3; }";
  const { work, query, registry } = fixture({
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`seed${i}.ts`, "needle(); computeTarget();"])),
    "semantic.ts": semantic, "owner.ts": "export function computeTarget() { return 4; }",
  });
  const calls = installSgrep(work, [{
    path: "semantic.ts", start: 1, end: 1, content: semantic, scores: { bm25: 0, semantic: 1, fused: 1 },
  }]);
  const fileOnly: RegistryQuery = {
    ...query("N4", "needle"), stratum: "agent-tasks", gold: { kind: "positive", files: ["missing.ts"], regions: [] },
  };
  const report = await measureShortlistCeilings(registry(
    query("v2q3", "needle"), query("semantic", "needle", "semantic.ts"), fileOnly,
    { ...query("neg", "missing"), gold: { kind: "negative" } },
  ), { workDir: work, ks: [1, 2, 8] });
  expect(calls()).toHaveLength(3);
  expect(calls()[0]).toContain("2048");
  expect(report.diagnostics.map(r => r.queryId)).toEqual(["v2q3", "N4"]);
  expect(report.rows[0]!.fileRank).toEqual({ lexical: null, sgrep: null, union: null, union_refs: 8 });
  expect(report.rows[1]!.regionRank).toEqual({ lexical: null, sgrep: 1, union: 2, union_refs: 2 });
  expect(report.overall).toMatchObject({
    queries: 3, regionQueries: 2, discoveryLossCount: 1,
    sgrep: { meanDistinctFiles: 1, saturationRate: 0 }, looseUnion: { meanCardinality: 9, fileRecall: 1 / 3 },
  });
  const refs = report.overall.recall.find(r => r.channel === "union_refs")!;
  expect(refs).toMatchObject({ medianRank: 5, p90Rank: 8 });
  expect(refs.atK.at(-1)).toMatchObject({ k: 8, regionRecall: 1, fileRecall: 2 / 3 });
  expect(report.byStratum["agent-tasks"]!.recall[0]!.atK[0]!.regionRecall).toBeNull();
});

it("classifies only stored dev misses with legacy discovery, including right file, wrong line", async () => {
  const { query, registry, bench } = fixture({
    "owner.ts": "export function backoff() {\n  return 1;\n}",
    "caller.ts": "export function schedule() { return backoff(); }",
    "generated.h": "// @generated\n" + "int generatedOwner;\n".repeat(30_000),
  });
  const owner = { path: "owner.ts", start: 2, end: 2 };
  const wrong = { ...owner, start: 1, end: 1 };
  const caller = { ...wrong, path: "caller.ts" };
  const rows = [
    ["excluded", [caller], [caller], [caller]],
    ["route", [caller], [caller, owner], [caller]],
    ["local", [wrong], [owner], [wrong]],
    ["verdict", [caller], [owner], [caller, owner]],
    ["won", [owner], [owner], [owner]],
    ["unclear", [caller], [owner], []],
  ] as const;
  for (const [id, results, files, candidates] of rows)
    writeFileSync(path.join(bench, id + ".json"), JSON.stringify({ results, files, candidates, counts: { routed: 1 } }));
  const dev = rows.map(([id]) => id === "excluded"
    ? query(id, "generatedOwner", "generated.h", 2) : query(id, "backoff", "owner.ts", 2));
  const report = await classifyCsjBenchMisses(registry(...dev, query("no-record", "backoff")), bench);
  expect(report.matched).toBe(6);
  expect(report.misses.map(r => [r.queryId, r.classification])).toEqual([
    ["excluded", "shortlist"], ["route", "routing"], ["local", "localization"],
    ["verdict", "verdict"], ["unclear", "unknown"],
  ]);
  expect(report.misses[0]!.lexicalRank).toBeNull();
  expect(report.misses[2]).toMatchObject({ fileHit1: true, regionHit1: false });
});

it("prices physical pages, prefix reads/writes and the Luna tier, not the logical token total", async () => {
  const source = Array.from({ length: 401 }, (_, i) =>
    `export function compute${i}() { return "é"; }`).join("\n");
  const { work, registry, query, bench } = fixture({ "owner.ts": source });
  installSgrep(work, []);
  const data = registry(query("cost", "compute0"));
  const { rows } = await computeCostSurface(data, { bytesPerToken: { symbols: 0.30 } });
  expect(new Set(rows.map(r => r.family))).toEqual(new Set([
    "better-shortlist", "mixed", "wide-judging", "one-shot-map", "cached-map", "escalation",
  ]));
  const curve = rows.filter(r => r.family === "cached-map");
  expect(curve.map(r => r.hitRate)).toEqual([0, 0.5, 0.75, 0.9, 0.95, 0.98]);
  for (const [i, row] of curve.entries()) {
    expect(row.pages).toBe(2);
    if (i) expect(row.costUsd).toBeLessThan(curve[i - 1]!.costUsd);
  }
  const map = rows.find(r => r.model === "gpt-6-luna" && r.family === "one-shot-map")!;
  expect(map.estimatedTokens).toBeGreaterThan(272_000);
  expect(map.costUsd).toBeCloseTo(map.estimatedTokens * 0.1 / 1e6, 10);
  expect(curve[0]!.costUsd).toBeGreaterThan(map.costUsd);
  expect(curve.at(-1)!.costUsd).toBeLessThan(map.costUsd);
  const expensive = await computeCostSurface(data, { bytesPerToken: { "gpt-6-luna:symbols": 0.09 } });
  const long = expensive.rows.find(r => r.model === "gpt-6-luna" && r.family === "one-shot-map")!;
  expect(long.bodyBytes).toBe(map.bodyBytes);
  expect(long.costUsd).toBeCloseTo(long.estimatedTokens * 0.1 * 2 / 1e6, 10);
  expect(long.overBudget).toBe(true);
  const base = rows.find(r => r.strategy === "one-shot-map" && r.escalationRate === 0)!;
  const mapExtra = rows.find(r => r.strategy === "one-shot-map" && r.escalationRate === 0.05)!;
  const jevMap = rows.find(r => r.model === "jev-1.14.0" && r.family === "one-shot-map")!;
  expect(mapExtra.costUsd).toBeCloseTo(base.costUsd + 0.05 * jevMap.costUsd, 10);

  writeFileSync(path.join(bench, "cost.json"), JSON.stringify({ results: [] }));
  const oracle = await evaluateOracleCeilings(data, [presetDesign("one-shot-map")], { benchCsjDir: bench });
  expect(oracle.designs[0]).toMatchObject({ hardHits: 1, passesGate0: false, overall: { errors: 0 } });
  expect(oracle.designs[0]!.overall.meanCostUsd).toBeGreaterThan(oracle.reference.costUsd);
  expect(oracle.gate0).toBe(false);
});

it("isolates cold runs from each other, reuses each cache once and leaves the caller's cache alone", async () => {
  const { work, repo } = fixture({ "module.ts": "export const configuration = 3;" });
  const calls = installSgrep(work, []);
  const original = path.join(work, "original");
  vi.stubEnv("DCS_CACHE_DIR", original);
  const rows = await benchmarkIndexTiming([repo], { workDir: work });
  expect(rows).toHaveLength(1);
  for (const key of ["dcsLexicalColdMs", "dcsLexicalWarmMs", "sgrepColdMs", "sgrepWarmMs",
    "combinedColdMs", "combinedWarmMs"] as const) expect(rows[0]![key]).toBeGreaterThan(0);
  const caches = calls().map(args => args[args.indexOf("--cache-dir") + 1]!);
  expect(caches).toHaveLength(4);
  expect(caches[0]).toBe(caches[1]);
  expect(caches[2]).toBe(caches[3]);
  expect(caches[0]).not.toBe(caches[2]);
  for (const cache of caches) {
    expect(cache.startsWith(work)).toBe(true);
    expect(existsSync(cache)).toBe(false);
  }
  expect(process.env.DCS_CACHE_DIR).toBe(original);
  expect(existsSync(original)).toBe(false);
});

it("does not promote an unshown region of a gold file, even with a perfect choice16 route", async () => {
  const { query, registry } = fixture({
    "owner.ts": ["export function backoff() { return 1; }", ...Array(150).fill("// padding"),
      "export function delay() { return 3; }"].join("\n"),
  });
  const design = presetDesign("better-shortlist-jev");
  design.shortlist.channel = "lexical";
  design.verdict!.maxRegions = 1;
  design.route!.includeExistence = true;
  const data = registry(query("shown", "backoff"), query("unshown", "backoff", "owner.ts", 152));
  const report = await evaluateOracleCeilings(data, [design]);
  expect(report.designs[0]!.rows).toMatchObject([
    { fileHit1: true, regionHit1: true, absentFlagged: false },
    { fileHit1: true, regionHit1: false, absentFlagged: true },
  ]);
  expect(report.gate0).toBe(false);
});

it("reports an oversized shared map as infeasible even when question paging is available", async () => {
  const source = Array.from({ length: 3200 }, (_, i) =>
    `export function action${i}() { return "${"z".repeat(100)}"; }`).join("\n");
  const { query, registry, work } = fixture({ "owner.ts": source });
  installSgrep(work, []);
  const report = await computeCostSurface(registry(query("context", "unmentioned")));
  const gemini = report.rows.find(r => r.family === "one-shot-map" && r.model === "gemini-decision-2")!;
  expect(gemini.pages).toBe(4);
  expect(gemini.infeasible).toBe(true);
  expect(gemini.infeasibleReason).toContain("262144");
  expect(report.rows.find(r => r.strategy === "one-shot-map" && r.escalationRate === 0)!.infeasible).toBe(false);
  expect(report.rows.find(r => r.strategy === "one-shot-map" && r.escalationRate === 0.03)!.infeasible).toBe(true);
});

it("includes lexical rank 64 but not 65 in the historical routing pool", async () => {
  const files = Array.from({ length: 65 }, (_, i) => `item${String(i + 1).padStart(2, "0")}.ts`);
  const { registry, query, bench } = fixture(Object.fromEntries(files.map(f => [f, "rankprobe();"])));
  const dev = files.slice(-2).map(file => {
    const id = path.basename(file, ".ts");
    writeFileSync(path.join(bench, id + ".json"), JSON.stringify({ results: [], files: [], candidates: [] }));
    return query(id, "rankprobe", file);
  });
  const report = await classifyCsjBenchMisses(registry(...dev), bench);
  expect(report.misses).toMatchObject([
    { lexicalRank: 64, classification: "routing" },
    { lexicalRank: 65, classification: "shortlist" },
  ]);
});
