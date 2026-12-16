import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildBatch2cLeanDesigns, type Batch2cTrace } from "../eval/lib/batch2c.ts";
import {
  acquireConfirmLock, compareLiveRuns, completeConfirmLock, evaluateSimulationFidelity, loadParallelTimings,
  renderComparison, resolveEvalDesign, runLiveDesign, validateLocations, withDcsCache, type LiveRunRecord,
} from "../eval/lib/live-eval.ts";
import { scoreRun } from "../eval/lib/metrics.ts";
import type { RegistryQuery } from "../eval/lib/types.ts";
import type { Answer, JudgePort } from "../src/judge.ts";
import type { PolicyResult } from "../src/policy.ts";
import { prepareRequest } from "../src/providers/index.ts";

function temporary() {
  const dir = mkdtempSync(path.join(tmpdir(), "dcs-live-"));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

const design = resolveEvalDesign("dcs-u20-f3r6-widej6");
const span = { path: "owner.ts", start: 1, end: 2 };
function query(id: string, repo: string): RegistryQuery {
  return { id, repo, query: "parse options", split: "dev", stratum: "regression",
    origin: "fixture", commit: "fixture", sourceHashes: {},
    gold: { kind: "positive", files: [span.path], regions: [span] } };
}

function fixture() {
  const workDir = temporary(), repo = path.join(workDir, "tree");
  mkdirSync(repo);
  writeFileSync(path.join(repo, span.path), "export function parseOptions() {\r\n  return 1; }\r\n");
  const runsPath = path.join(workDir, "batch", "runs.jsonl");
  const samples: number[] = [];
  const judge: JudgePort = async req => {
    expect(process.env.DCS_CACHE_DIR).toBe(path.join(workDir, "cache/dcs-index"));
    const sampleId = req.sampleId!;
    samples.push(sampleId);
    const answers = new Map<string, Answer>();
    for (const q of req.questions) {
      if (q.kind === "yes") answers.set(q.id, { kind: "yes", p: 1 });
      else if (q.kind === "score") answers.set(q.id, { kind: "score", p: [0, 0, 0, 1], mean: 3, confidence: 1 });
      else throw new Error("unexpected choice");
    }
    const cacheHit = req.stage === "route";
    return { answers, receipts: prepareRequest(req).pages.map(page => ({
      ...page, stage: req.stage, requestedModel: req.model, reportedModel: req.model, sampleId,
      questionCount: page.questions.length, longContext: false, cacheHit, latencyMs: cacheHit ? 0 : 40,
      usage: { inputTokens: 100, outputTokens: 0 }, costUsd: 0.00001,
    })) };
  };
  const cache = path.join(workDir, "cache/requests");
  mkdirSync(cache, { recursive: true });
  const cachedJudge: JudgePort = async (req, signal) => {
    const reply = await judge(req, signal);
    for (const r of reply.receipts) if (r.cacheHit)
      writeFileSync(path.join(cache, r.requestHash + ".s" + r.sampleId + ".json"),
        JSON.stringify({ latencyMs: 80 + r.sampleId }));
    return reply;
  };
  const lexical = { ...design, shortlist: { channel: "lexical" as const, k: 20 } };
  return { repo, samples, judge, options: { workDir, design: lexical, judge: cachedJudge, runsPath,
    repeats: 2, cliStartupMs: 15 } };
}

it("runs production search with independent draws, charges recorded HTTP time and resumes each completed pair", async () => {
  const { repo, samples, options } = fixture();
  vi.stubEnv("DCS_CACHE_DIR", "previous");
  const queries = [query("first", repo), query("second", repo)];
  await runLiveDesign(queries.slice(0, 1), { ...options, repeats: 1 });
  expect(samples).toEqual([0, 0]);
  const result = await runLiveDesign(queries, options);
  expect(samples).toEqual([0, 0, 1, 1, 0, 0, 1, 1]);
  expect(process.env.DCS_CACHE_DIR).toBe("previous");
  expect(result.runs.map(r => r.apiMs)).toEqual([120, 121, 120, 121]);
  for (const r of result.runs) {
    expect(r.wallMs).toBe(r.localParallelMs + r.apiMs + 15);
    expect(r.rawTotalMs).toBeGreaterThanOrEqual(r.localParallelMs);
    expect(r.results[0]).toMatchObject(span);
    expect(r.locationErrors).toEqual([]);
  }
  expect(result.scored.every(row => row.regionHit1 && row.fileHit1)).toBe(true);
  expect(await runLiveDesign(queries, options)).toEqual(result);
  expect(samples).toHaveLength(8);
  expect(readFileSync(options.runsPath, "utf8").trim().split("\n").map(line => JSON.parse(line))).toEqual(result.runs);
  await expect(runLiveDesign([{ ...queries[0]!, query: "changed" }], options)).rejects.toThrow(/mismatched/i);
});

it("refuses overlapping owners of the process-wide cache path", async () => {
  vi.stubEnv("DCS_CACHE_DIR", "original");
  await withDcsCache("one", async () => {
    await expect(withDcsCache("two", async () => {})).rejects.toThrow(/cache.*in use/i);
    expect(process.env.DCS_CACHE_DIR).toBe(path.join("one", "cache/dcs-index"));
  });
  expect(process.env.DCS_CACHE_DIR).toBe("original");
});

it("does not reuse inconsistent checkpoint times or accept locations that vanished between runs", async () => {
  const { repo, options, samples } = fixture();
  const queries = [query("first", repo)];
  const { runs } = await runLiveDesign(queries, options);
  rmSync(path.join(repo, span.path));
  const resumed = await runLiveDesign(queries, options);
  expect(resumed.runs[0]!.locationErrors).toEqual([expect.stringContaining(span.path)]);
  expect(samples).toHaveLength(4);
  writeFileSync(options.runsPath, JSON.stringify({ ...runs[0], wallMs: 0 }) + "\n");
  await expect(runLiveDesign(queries, options)).rejects.toThrow(/invalid.*run/i);
});

it("does not publish a run when replay latency is missing or corrupt, and restores the cache directory", async () => {
  const { repo, judge, options } = fixture();
  vi.stubEnv("DCS_CACHE_DIR", undefined);
  const queries = [query("id", repo)];
  await expect(runLiveDesign(queries, { ...options, judge })).rejects.toThrow(/ENOENT.*\.s0\.json/);
  const corrupt: JudgePort = async req => {
    const reply = await judge(req);
    for (const r of reply.receipts) if (r.cacheHit)
      writeFileSync(path.join(options.workDir, "cache/requests", r.requestHash + ".s0.json"), '{"latencyMs":-1}');
    return reply;
  };
  await expect(runLiveDesign(queries, { ...options, judge: corrupt })).rejects.toThrow(/latencyMs/);
  expect(existsSync(options.runsPath)).toBe(false);
  expect(process.env.DCS_CACHE_DIR).toBeUndefined();
});

it("checks inclusive bounds, regular files and physical containment without counting a trailing newline", () => {
  const { repo, options } = fixture();
  writeFileSync(path.join(options.workDir, "outside"), "outside");
  writeFileSync(path.join(repo, "empty"), "");
  expect(validateLocations(repo, [{ path: "empty", start: 1, end: 1 }])).toHaveLength(1);
  symlinkSync(options.workDir, path.join(repo, "escape"), "dir");
  expect(validateLocations(repo, [span, { ...span, start: 2 }])).toEqual([]);
  for (const invalid of [{ start: 0 }, { end: 3 }, { start: 2, end: 1 }, { start: 1.5 },
    { path: "." }, { path: "missing" }, { path: "../outside" }, { path: "escape/outside" },
    { path: path.resolve(repo, span.path) }]) {
    const result = { ...span, ...invalid };
    expect(validateLocations(repo, [result])).toEqual([expect.stringContaining(result.path)]);
  }
});

it("resolves the exact Batch 2c policy, preserving independent preset and sibling configurations", () => {
  const lean = buildBatch2cLeanDesigns().find(d => d.id === "DG-U20-f2r4-G-score4/wideJr6/t0.15")!;
  const small = resolveEvalDesign("dcs-u20-f2r4-widej6");
  expect(JSON.stringify(small)).toBe(JSON.stringify({ ...lean, id: small.id }));
  expect(design).toEqual({ ...small, id: design.id, verdict: { ...small.verdict, topFiles: 3, maxRegions: 6 } });
  small.route!.maxFiles = 1;
  expect(resolveEvalDesign(small.id).route!.maxFiles).toBe(20);
  expect(resolveEvalDesign("better-shortlist-jev").id).toBe("better-shortlist-jev");
  expect(() => resolveEvalDesign("constructor")).toThrow(/unknown/i);
});

function fidelityInput(misses: number, costUsd: number, wallMs: number) {
  const hit: PolicyResult = { ...span, role: "impl", headline: "", score: 1, direct: 1, relevance: 3, text: "", sources: [] };
  const queries = Array.from({ length: 10 }, (_, i) => query(String(i), "repo"));
  const traces = new Map<string, Batch2cTrace>();
  const runs = queries.map((q, i): LiveRunRecord => {
    traces.set(q.id, { queryId: q.id, repo: q.repo, stratum: q.stratum, costUsd: 100, tokens: 10,
      apiMs: 60, pages: 2, escalated: false, verdictDirect: 0.05, results: [hit] });
    return { queryId: q.id, repeat: 0, arm: design.id, results: i < misses ? [] : [hit], absent: false,
      costUsd, wallMs, requests: 2, inputTokens: 10, digest: "test", apiMs: wallMs - 40, rawTotalMs: 30,
      localParallelMs: 30, cliStartupMs: 10, escalated: false, locationErrors: [] };
  });
  const scored = queries.map((q, i) => scoreRun(q, runs[i]!));
  return { queries, design, runs, scored, traces, parallelLocal: { repo: { warmMs: 40 } } };
}

it.each([
  [1, 90, 75, true, true, true],
  [1, 110, 125, true, true, true],
  [2, 100, 100, false, true, true],
  [0, 89, 100, true, false, true],
  [0, 111, 100, true, false, true],
  [0, 100, 74, true, true, false],
  [0, 100, 126, true, true, false],
] as const)("checks simulation boundaries at %i misses, %i%% cost, %i%% latency",
  (misses, cost, ms, passTop1, passCost, passLatency) => {
    const result = evaluateSimulationFidelity(fidelityInput(misses, cost, ms));
    expect(result).toMatchObject({ passTop1, passCost, passLatency, top1FileAgreement: (10 - misses) / 10,
      costRatio: cost / 100, warmMedianLatencyRatio: ms / 100,
      simMetrics: { medianWallMs: 100, falseAbsence: { hits: 0 }, regionHit1: { hits: 10 } },
      liveMetrics: { medianWallMs: ms, fileHit1: { hits: 10 - misses } } });
    expect(result.disagreements).toHaveLength(misses);
    if (misses) expect(result.disagreements[0]).toEqual({ queryId: "0", repo: "repo", simTop1: "owner.ts",
      liveTop1: null, simHit1: true, liveHit1: false });
  });

it("keeps exact decimal costs at the inclusive lower boundary despite floating point summation", () => {
  const input = fidelityInput(0, 0.0009, 100);
  for (const trace of input.traces.values()) trace.costUsd = 0.001;
  expect(evaluateSimulationFidelity(input)).toMatchObject({ costRatio: 0.9, passCost: true });
});

it("pairs by query and repeat, excluding only subdir probes from p90 and adding their own cold deltas", () => {
  const { queries, runs } = fidelityInput(0, 1, 100);
  const group = [queries[0]!, { ...queries[1]!, csjSubdir: "src" }];
  const draws = group.flatMap((_, i) => [0, 1].map(repeat => ({
    ...runs[i]!, repeat, apiMs: 60 + repeat * 10, wallMs: 100 + i * 900 + repeat * 10,
  })));
  draws[0]!.locationErrors = ["out of bounds"];
  const scored = draws.map(r => scoreRun(group[Number(r.queryId)]!, r));
  const csj = scored.map(r => ({ ...r, regionHit1: false, fileHit1: false, costUsd: 2, wallMs: 80 }));
  const timing = { cliStartupMs: 10, repos: { repo: { dcsParallelColdMs: 400, dcsParallelWarmMs: 30,
    csjColdDeltaBySubdir: { "": 300, src: 40 } } } };
  const live = { runs: draws, scored };
  const report = compareLiveRuns(group, live, csj, timing);
  expect(report).toMatchObject({ matchedQueries: 1, repeats: 2, savingsPct: 50,
    dcs: { totalCostUsd: 4, warmP90MatchedMs: 105, coldMedianMs: 925 },
    csj: { totalCostUsd: 8, warmP90MatchedMs: 80, coldMedianMs: 250 },
    regionHit1: { wins: 2 }, fileHit1: { wins: 2 }, gates: { realLocations: false } });
  expect(renderComparison(report)).toContain("out of bounds");
  expect(() => compareLiveRuns(group, live, csj.slice(1), timing)).toThrow(/incomplete/i);
  expect(compareLiveRuns(group, live, csj).dcs.coldMedianMs).toBeNull();
});

it("requires explicit opt-in, preserves the original claim on resume, then seals every subsequent look", () => {
  const receiptPath = path.join(temporary(), "eval/confirm-receipt.json");
  const opts = { receiptPath, confirmFlag: true, resume: false, confirmDigest: "holdout", registryDigest: "original",
    designId: design.id, designDigest: "policy", repeats: 2, version: "1", models: ["gemini-decision-2"],
    workDir: "/tmp/work", batchId: "batch-4-confirm", csjBuild: "csj-sha" };
  expect(() => acquireConfirmLock({ ...opts, confirmFlag: false })).toThrow(/--confirm/);
  expect(existsSync(receiptPath)).toBe(false);
  acquireConfirmLock(opts);
  const read = () => JSON.parse(readFileSync(receiptPath, "utf8"));
  const first = read();
  expect(first).toMatchObject({ status: "in-progress", designId: design.id, confirmDigest: "holdout",
    registryDigest: "original", workDir: "/tmp/work", batchId: "batch-4-confirm", csjBuild: "csj-sha",
    startedAt: expect.any(String) });
  expect(() => acquireConfirmLock(opts)).toThrow(/--resume/);
  const resume = { ...opts, resume: true, registryDigest: "dev changed" };
  for (const bad of [{ confirmDigest: "different" }, { designDigest: "different" }, { designId: "other" },
    { repeats: 1 }, { workDir: "/tmp/other" }, { batchId: "other" }, { csjBuild: "other-sha" }])
    expect(() => acquireConfirmLock({ ...resume, ...bad })).toThrow(/mismatch/i);
  acquireConfirmLock(resume);
  expect(read()).toEqual(first);
  completeConfirmLock(receiptPath, { regionP: 0.1 });
  const sealed = read();
  expect(sealed).toEqual({ ...first, status: "completed", completedAt: expect.any(String), summary: { regionP: 0.1 } });
  expect(() => acquireConfirmLock(opts)).toThrow(/second look/i);
  expect(() => acquireConfirmLock({ ...resume, confirmDigest: "different" })).toThrow(/second look/i);
  expect(() => completeConfirmLock(receiptPath, {})).toThrow(/completed/i);
  expect(read()).toEqual(sealed);
});

it("measures cold caches separately from warm probes, cleans them and reuses saved timings", async () => {
  const { repo, options: { workDir } } = fixture();
  const outDir = path.join(workDir, "batch");
  const log = path.join(workDir, "log");
  const bin = path.join(workDir, "bin");
  mkdirSync(bin);
  vi.stubEnv("PATH", bin + path.delimiter + process.env.PATH);
  vi.stubEnv("DCS_CACHE_DIR", "untouched");
  vi.stubEnv("DCS_CSJ_BIN", path.join(workDir, "fake.mjs"));
  writeFileSync(path.join(bin, "sgrep"), `#!/usr/bin/env node
const args = process.argv;
const row = [args[args.indexOf("--cache-dir")+1], process.env.DCS_CACHE_DIR, args.at(-2)];
require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(row)+"\\n");
console.log("[]");`, { mode: 0o755 });
  writeFileSync(path.join(workDir, "fake.mjs"), `
import fs from "node:fs";
import assert from "node:assert/strict";
assert.deepEqual(process.argv.slice(2,8), ["--mode", "lexical", "--json", "-n", "1", "-d"]);
const cache = process.env.CSJ_CACHE_DIR;
const cacheHit = fs.existsSync(cache);
fs.mkdirSync(cache, {recursive:true});
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([cache, process.argv.at(-1)])+"\\n");
console.log(JSON.stringify({mode:"lexical", cacheHit}));`);
  const queries = [query("one", repo), { ...query("two", repo), query: "duplicate" },
    { ...query("three", repo), csjSubdir: "src", query: "another" }];
  const opts = { workDir, outDir };
  expect(await loadParallelTimings(queries, opts, true)).toBeUndefined();
  const timing = await loadParallelTimings(queries, opts);
  expect(timing!.cliStartupMs).toBeGreaterThan(0);
  const local = timing!.repos[repo]!;
  expect(local.dcsParallelWarmMs).toBeGreaterThan(0);
  expect(local.dcsParallelColdMs).toBeGreaterThan(0);
  expect(Object.keys(local.csjColdDeltaBySubdir)).toEqual(["", "src"]);
  const logText = readFileSync(log, "utf8");
  const calls = logText.trim().split("\n").map(line => JSON.parse(line) as string[]);
  expect(calls).toHaveLength(9);
  for (const warm of calls.slice(0, 4))
    expect(warm).toEqual([path.join(workDir, "sgrep"), path.join(workDir, "cache/dcs-index"), "parse options"]);
  const [coldSgrep, coldDcs] = calls[4]!;
  expect(existsSync(coldSgrep!)).toBe(false);
  expect(existsSync(coldDcs!)).toBe(false);
  for (const [cache] of calls.slice(5)) expect(existsSync(cache!)).toBe(false);
  expect(calls.slice(5).map(a => a[1])).toEqual(["parse options", "parse options", "another", "another"]);
  expect(process.env.DCS_CACHE_DIR).toBe("untouched");
  expect(await loadParallelTimings(queries, opts)).toEqual(timing);
  expect(readFileSync(log, "utf8")).toBe(logText);
}, 15_000);
