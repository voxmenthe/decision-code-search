import { execFile, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { loadIndex } from "../../src/corpus/index.ts";
import type { JudgePort, RequestReceipt } from "../../src/judge.ts";
import { PRESET_DESIGNS, presetDesign, type DesignConfig } from "../../src/policy.ts";
import { resolveApiKey } from "../../src/providers/env.ts";
import { getCodec } from "../../src/providers/index.ts";
import { search, VERSION } from "../../src/search.ts";
import { prepareIsolatedSgrepCache, runSgrepRoot } from "../../src/sgrep.ts";
import type { Batch2cTrace } from "./batch2c.ts";
import { csjBuildHash, runCsj, warmCsjCache } from "./csj.ts";
import { aggregateByStratum, aggregateMetrics, pairedSignTest, scoreRun } from "./metrics.ts";
import { PROJECT_DIR } from "./paths.ts";
import { confirmDigestOf, selectQueries, verifySourceHashes } from "./registry.ts";
import { requireSnapshot } from "./snapshots.ts";
import { BudgetGuard, createManagedJudgePort } from "./spend.ts";
import type { AggregateMetrics, RankedSpan, Registry, RegistryQuery, ScoredQueryRun, SearchRunRecord } from "./types.ts";

function finalist(id: string, topFiles: number, maxRegions: number): DesignConfig {
  return {
    id, mode: "two-stage", shortlist: { channel: "union", k: 20 },
    route: { model: "gemini-decision-2", representation: "compact-card", maxFiles: 20, questionForm: "yesno",
      includeKind: false, includeExistence: false },
    verdict: { model: "gemini-decision-2", topFiles, maxRegions, questionForm: "score4",
      includeRole: false, includeExistence: false },
    scoring: { definitionWeight: 0, lexicalBlend: 0.2, semanticWeight: 0.1, routeWeight: 0.7,
      absenceSignal: "verdictDirect", absenceBelow: 0.05, top: 10, maxPerFile: 2 },
    escalation: { enabled: true, metric: "verdictDirect", triggerBelow: 0.15, strategy: "wide-cards",
      maxFiles: 44, maxRegions: 6, model: "jev-1.14.0", questionForm: "choice16" },
  };
}

export const BATCH3_CANDIDATES: Readonly<Record<string, DesignConfig>> = {
  "dcs-u20-f3r6-widej6": finalist("dcs-u20-f3r6-widej6", 3, 6),
  "dcs-u20-f2r4-widej6": finalist("dcs-u20-f2r4-widej6", 2, 4),
};

export function resolveEvalDesign(id: string): DesignConfig {
  if (Object.hasOwn(BATCH3_CANDIDATES, id)) return structuredClone(BATCH3_CANDIDATES[id]!);
  if (Object.hasOwn(PRESET_DESIGNS, id)) return presetDesign(id as keyof typeof PRESET_DESIGNS);
  throw new Error("Unknown eval design: " + id);
}

const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const nonnegative = (n: number) => Number.isFinite(n) && n >= 0;
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));

function snapshot({ repo, split }: RegistryQuery) {
  return path.isAbsolute(repo) ? repo : requireSnapshot(repo, { allowDirty: repo === "linux" && split === "stress" });
}

function checkSubdir(dir: string) {
  if (path.win32.isAbsolute(dir) || dir.split(/[\\/]/).includes(".."))
    throw new Error("Invalid search subdirectory: " + dir);
}

// All parallel work in a process must share the same scoped index directory.
let cacheInUse = false;
export async function withDcsCache<T>(workDir: string, run: () => Promise<T>) {
  if (cacheInUse) throw new Error("DCS cache already in use");
  const previous = process.env.DCS_CACHE_DIR;
  process.env.DCS_CACHE_DIR = path.join(workDir, "cache/dcs-index");
  cacheInUse = true;
  try {
    return await run();
  } finally {
    cacheInUse = false;
    if (previous === undefined) delete process.env.DCS_CACHE_DIR;
    else process.env.DCS_CACHE_DIR = previous;
  }
}

export function validateLocations(root: string, results: readonly Pick<RankedSpan, "path" | "start" | "end">[]) {
  const base = realpathSync.native(root);
  const errors: string[] = [];
  for (const { path: file, start, end } of results) {
    const label = `${file}:${start}-${end}`;
    if (path.win32.isAbsolute(file) || file.split(/[\\/]/).includes("..") || file.includes("\0")) {
      errors.push(label + " outside root");
      continue;
    }
    try {
      const target = realpathSync.native(path.resolve(base, file));
      const relative = path.relative(base, target);
      if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
        errors.push(label + " outside root");
      else if (!statSync(target).isFile()) errors.push(label + " not a regular file");
      else {
        const text = readFileSync(target, "utf8");
        const lines = text.length ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > lines)
          errors.push(`${label} invalid span (${lines} lines)`);
      }
    } catch (error) {
      if (!(error as NodeJS.ErrnoException).code) throw error;
      errors.push(label + " " + (error as NodeJS.ErrnoException).code);
    }
  }
  return errors;
}

function effectiveLatency(workDir: string, receipt: RequestReceipt) {
  const { requestHash, sampleId, cacheHit } = receipt;
  const file = path.join(workDir, "cache/requests", `${requestHash}.s${sampleId}.json`);
  const ms = cacheHit ? readJson(file)?.latencyMs : receipt.latencyMs;
  if (!nonnegative(ms) || (cacheHit && ms === 0)) throw new Error("Invalid latencyMs: " + file);
  return ms as number;
}

export interface LiveRunRecord extends SearchRunRecord {
  digest: string;
  rawTotalMs: number;
  localParallelMs: number;
  apiMs: number;
  cliStartupMs: number;
  escalated: boolean;
  locationErrors: string[];
}

interface LiveOptions {
  workDir: string;
  runsPath: string;
  design: DesignConfig;
  repeats: number;
  cliStartupMs: number;
  judge: JudgePort;
}

function previousRuns(runsPath: string) {
  const rows = new Map<string, LiveRunRecord>();
  if (!existsSync(runsPath)) return rows;
  const jsonl = readFileSync(runsPath, "utf8");
  if (jsonl && !jsonl.endsWith("\n")) throw new Error("Incomplete live run record: " + runsPath);
  for (const line of jsonl.split("\n")) {
    if (!line) continue;
    const r: LiveRunRecord = JSON.parse(line);
    if (r.error !== undefined) continue;
    const key = r.queryId + ":" + r.repeat;
    if (rows.has(key) || !Array.isArray(r.results) || !Array.isArray(r.locationErrors) ||
        typeof r.absent !== "boolean" || !Number.isSafeInteger(r.repeat) || r.repeat < 0 ||
        r.wallMs !== r.localParallelMs + r.apiMs + r.cliStartupMs ||
        ![r.costUsd, r.inputTokens, r.requests, r.rawTotalMs, r.localParallelMs, r.apiMs, r.cliStartupMs, r.wallMs].every(nonnegative))
      throw new Error("Invalid or duplicate live run: " + key);
    rows.set(key, r);
  }
  return rows;
}

export async function runLiveDesign(queries: readonly RegistryQuery[], opts: LiveOptions) {
  const { design, workDir, runsPath, repeats, cliStartupMs, judge } = opts;
  if (!Number.isSafeInteger(repeats) || repeats < 1 || !nonnegative(cliStartupMs)) throw new Error("Invalid live settings");
  const prior = previousRuns(runsPath);
  const runs: LiveRunRecord[] = [], scored: ScoredQueryRun[] = [];
  const roots = new Map<string, string>();
  const sgrepCacheDir = await prepareIsolatedSgrepCache(path.join(workDir, "sgrep"));
  mkdirSync(path.dirname(runsPath), { recursive: true });
  return withDcsCache(workDir, async () => {
    for (const q of queries) {
      const root = roots.get(q.repo) ?? snapshot(q);
      roots.set(q.repo, root);
      const digest = digestOf([VERSION, design, q]);
      const prefix = q.split === "stress" ? q.csjSubdir ?? "" : "";
      checkSubdir(prefix);
      for (let repeat = 0; repeat < repeats; repeat++) {
        const key = q.id + ":" + repeat;
        let row = prior.get(key);
        if (row) {
          if (row.digest !== digest || row.arm !== design.id) throw new Error("Mismatched live run: " + key);
          if (!row.locationErrors.length) row.locationErrors = validateLocations(root, row.results);
        } else {
          let judgeWallMs = 0;
          const result = await search(q.query, {
            root: path.resolve(root, prefix), mode: "smart", design, fresh: true, sgrepCacheDir,
            judge: async (request, signal) => {
              const t0 = performance.now();
              try {
                return await judge({ ...request, sampleId: repeat }, signal);
              } finally {
                judgeWallMs += performance.now() - t0;
              }
            },
          });
          const { timing, costUsd, inputTokens, requests, absent, answerExists, escalated } = result;
          const apiMs = result.receipts.reduce((sum, r) => sum + effectiveLatency(workDir, r), 0);
          const rawTotalMs = timing.totalMs, localParallelMs = Math.max(0, rawTotalMs - judgeWallMs);
          const locationErrors = validateLocations(result.root, result.results);
          const results = result.results.map(({ path: file, start, end, score, role }) => ({
            path: prefix ? path.posix.join(prefix, file) : file, start, end, score, role,
          }));
          row = { queryId: q.id, repeat, arm: design.id, digest, results, absent, answerExists, escalated,
            costUsd, inputTokens, requests, rawTotalMs, localParallelMs, apiMs, cliStartupMs,
            wallMs: localParallelMs + apiMs + cliStartupMs, locationErrors };
          appendFileSync(runsPath, JSON.stringify(row) + "\n", { flush: true });
        }
        runs.push(row);
        scored.push(scoreRun(q, row));
      }
    }
    return { runs, scored };
  });
}

export interface ParallelLocalTimings {
  cliStartupMs: number;
  repos: Record<string, {
    dcsParallelWarmMs: number;
    dcsParallelColdMs: number;
    csjColdDeltaBySubdir: Record<string, number>;
  }>;
}

async function medianTime(n: number, run: () => Promise<unknown>) {
  const samples: number[] = [];
  for (let i = 0; i < n; i++) {
    const start = performance.now();
    await run();
    samples.push(performance.now() - start);
  }
  return samples.sort((a, b) => a - b)[Math.floor(n / 2)]!;
}

export function measureCliStartup() {
  if (!statSync(path.join(PROJECT_DIR, "dist/cli.js"), { throwIfNoEntry: false })?.isFile())
    throw new Error("Missing dist/cli.js; run npm run build before measuring CLI startup");
  const execute = promisify(execFile);
  return medianTime(5, () => execute(process.execPath, [path.join(PROJECT_DIR, "bin/dcs.mjs"), "--version"]));
}

const csjBin = () => path.resolve(process.env.DCS_CSJ_BIN ?? "/Volumes/bdrive/repos/code-search-jev/bin/csj.mjs");
export const baselineModel = "jev-1.13.0";

function lexicalTime(root: string, query: string, cacheDir: string, warm?: boolean) {
  const env = { ...process.env, CSJ_CACHE_DIR: cacheDir, CSJ_MODEL: baselineModel, TYPESAFE_API_KEY: "" };
  const start = performance.now();
  const child = spawnSync(process.execPath, [csjBin(), "--mode", "lexical", "--json", "-n", "1", "-d", root, "--", query],
    { env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const elapsed = performance.now() - start;
  if (child.error) throw child.error;
  if (child.status !== 0 && child.status !== 1) throw new Error("csj lexical failed: " + child.stderr.slice(0, 300));
  const data = JSON.parse(child.stdout);
  if (data.mode !== "lexical" || (warm !== undefined && (data.indexCacheHit ?? data.cacheHit) !== warm))
    throw new Error("Unexpected csj lexical cache state: " + root);
  return elapsed;
}

async function parallelProbe(root: string, query: string, cacheDir: string, warm?: boolean) {
  const active = [loadIndex(root, false), runSgrepRoot(root, query, { cacheDir })] as const;
  try {
    const [index] = await Promise.all(active);
    if (warm !== undefined && index.cacheHit !== warm) throw new Error("Unexpected dcs cache state: " + root);
  } catch (error) {
    await Promise.allSettled(active);
    throw error;
  }
}

export async function measureParallelLocalTimings(queries: readonly RegistryQuery[], { workDir }: { workDir: string }) {
  const cliStartupMs = await measureCliStartup();
  const repos: ParallelLocalTimings["repos"] = {};
  const cache = await prepareIsolatedSgrepCache(path.join(workDir, "sgrep"));
  for (const repo of new Set(queries.map(q => q.repo))) {
    const group = queries.filter(q => q.repo === repo), probe = group[0]!;
    const root = snapshot(probe);
    const dcsParallelWarmMs = await withDcsCache(workDir, async () => {
      await parallelProbe(root, probe.query, cache);
      return medianTime(3, () => parallelProbe(root, probe.query, cache, true));
    });
    const tmp = mkdtempSync(path.join(workDir, "parallel-"));
    try {
      const fresh = await prepareIsolatedSgrepCache(path.join(tmp, "sgrep"));
      const dcsParallelColdMs = await withDcsCache(tmp, () =>
        medianTime(1, () => parallelProbe(root, probe.query, fresh, false)));
      const deltas = new Map<string, number>();
      for (const q of group) {
        const subdir = q.csjSubdir ?? "";
        if (deltas.has(subdir)) continue;
        checkSubdir(subdir);
        const dir = path.resolve(root, subdir), csjCache = path.join(tmp, "csj-" + deltas.size);
        deltas.set(subdir, lexicalTime(dir, q.query, csjCache, false) - lexicalTime(dir, q.query, csjCache, true));
      }
      repos[repo] = { dcsParallelWarmMs, dcsParallelColdMs, csjColdDeltaBySubdir: Object.fromEntries(deltas) };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return { cliStartupMs, repos };
}

type LiveResults = Awaited<ReturnType<typeof runLiveDesign>>;
type Rows = readonly ScoredQueryRun[];

// Equal-sized paired samples: divide totals in integer nanodollars to preserve inclusive cost boundaries.
const totalNanos = (rows: Rows) => rows.reduce((sum, r) => sum + Math.round(r.costUsd * 1e9), 0);

export function evaluateSimulationFidelity(input: LiveResults & {
  queries: readonly RegistryQuery[];
  design: DesignConfig;
  traces: ReadonlyMap<string, Batch2cTrace>;
  parallelLocal: Record<string, { warmMs: number }>;
}) {
  const { queries, design, runs, scored, traces, parallelLocal } = input;
  const live = new Map(runs.map(r => [r.queryId, r]));
  const scores = new Map(scored.map(r => [r.queryId, r]));
  if (!queries.length || runs.length !== queries.length || scored.length !== queries.length)
    throw new Error("Expected one live draw per dev query");
  const disagreements = [];
  const simulated = [];
  for (const q of queries) {
    const t = traces.get(q.id), run = live.get(q.id), row = scores.get(q.id);
    const local = parallelLocal[q.repo];
    if (!t || t.queryId !== q.id || t.repo !== q.repo || t.stratum !== q.stratum || !run || !row ||
        !local || ![local.warmMs, t.apiMs, t.costUsd, t.verdictDirect].every(nonnegative) || t.verdictDirect > 1)
      throw new Error("Missing or invalid simulation pair: " + q.id);
    const sim = scoreRun(q, { queryId: q.id, repeat: 0, arm: design.id, results: t.results,
      absent: t.verdictDirect < design.scoring.absenceBelow, inputTokens: t.tokens,
      requests: t.pages, costUsd: t.costUsd, wallMs: local.warmMs + t.apiMs });
    simulated.push(sim);
    const simTop1 = t.results[0]?.path ?? null, liveTop1 = run.results[0]?.path ?? null;
    if (simTop1 !== liveTop1) disagreements.push({ queryId: q.id, repo: q.repo, simTop1, liveTop1,
      simHit1: sim.fileHit1, liveHit1: row.fileHit1 });
  }
  const top1FileAgreement = (queries.length - disagreements.length) / queries.length;
  const liveMetrics = aggregateMetrics(scored), simMetrics = aggregateMetrics(simulated);
  const simCost = totalNanos(simulated);
  if (!simCost || !simMetrics.medianWallMs) throw new Error("Missing projected cost or latency");
  const costRatio = totalNanos(scored) / simCost;
  const warmMedianLatencyRatio = liveMetrics.medianWallMs / simMetrics.medianWallMs;
  return { top1FileAgreement, liveMetrics, simMetrics, costRatio, warmMedianLatencyRatio, disagreements,
    passTop1: top1FileAgreement >= 0.9, passCost: costRatio >= 0.9 && costRatio <= 1.1,
    passLatency: warmMedianLatencyRatio >= 0.75 && warmMedianLatencyRatio <= 1.25 };
}

interface ConfirmOptions {
  receiptPath: string;
  confirmFlag: boolean;
  resume: boolean;
  confirmDigest: string;
  registryDigest: string;
  designId: string;
  designDigest: string;
  version: string;
  models: readonly string[];
  repeats: number;
  workDir?: string;
  batchId?: string;
  csjBuild?: string;
}

export function writeJsonAtomic(file: string, value: unknown, exclusive = false) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { flag: "wx", flush: true });
    if (exclusive) linkSync(tmp, file);
    else renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function inProgress(file: string) {
  const receipt = readJson(file);
  if (receipt.status === "completed") throw new Error("Confirmation completed; refusing a second look");
  if (receipt.status !== "in-progress") throw new Error("Invalid confirmation receipt: " + file);
  return receipt;
}

export function acquireConfirmLock({ receiptPath, confirmFlag, resume, ...claim }: ConfirmOptions) {
  if (confirmFlag !== true) throw new Error("Confirmation requires --confirm");
  if (existsSync(receiptPath)) {
    const receipt = inProgress(receiptPath);
    if (resume !== true) throw new Error("Confirmation in progress; use --resume with the same design");
    for (const key of ["confirmDigest", "designId", "designDigest", "repeats", "workDir", "batchId", "csjBuild"] as const)
      if (receipt[key] !== claim[key]) throw new Error("Confirmation --resume mismatch: " + key);
    return;
  }
  if (!claim.confirmDigest || !claim.registryDigest || !claim.designDigest || !claim.designId ||
      !claim.version || !claim.models.length || !Number.isSafeInteger(claim.repeats) || claim.repeats < 1)
    throw new Error("Incomplete confirmation claim");
  writeJsonAtomic(receiptPath, { ...claim, status: "in-progress", startedAt: new Date().toISOString() }, true);
}

export function completeConfirmLock(receiptPath: string, summary: unknown) {
  const claim = inProgress(receiptPath);
  writeJsonAtomic(receiptPath, { ...claim, status: "completed", completedAt: new Date().toISOString(), summary });
}

export function compareLiveRuns(queries: readonly RegistryQuery[], live: LiveResults, baseline: Rows,
  timing?: ParallelLocalTimings) {
  const byId = new Map(queries.map(q => [q.id, q]));
  const matched = new Set(queries.filter(q => !q.csjSubdir).map(q => q.id));
  const byDraw = new Map(live.runs.map(r => [r.queryId + ":" + r.repeat, r]));
  const locationErrors = live.runs.flatMap(r => r.locationErrors.map(e => `${r.queryId} #${r.repeat}: ${e}`));
  function summarize(rows: Rows, candidate: boolean) {
    const seen = new Set<string>();
    const cold = rows.map(r => {
      const q = byId.get(r.queryId), key = r.queryId + ":" + r.repeat, run = byDraw.get(key);
      if (!q || !run || seen.has(key) || r.repo !== q.repo || r.stratum !== q.stratum ||
          r.isNegative !== (q.gold.kind === "negative") || r.error !== undefined || ![r.costUsd, r.wallMs].every(nonnegative))
        throw new Error("Invalid or unmatched row: " + key);
      seen.add(key);
      if (!timing) return r;
      const local = timing.repos[q.repo];
      const delta = local?.csjColdDeltaBySubdir[q.csjSubdir ?? ""];
      if (!local || delta === undefined || !Number.isFinite(delta) || !nonnegative(local.dcsParallelColdMs))
        throw new Error("Missing cold timing: " + q.id);
      return { ...r, wallMs: candidate ? r.wallMs + (local.dcsParallelColdMs - local.dcsParallelWarmMs) : r.wallMs + delta };
    });
    const metrics = aggregateMetrics(rows);
    if (metrics.queries !== queries.length || seen.size !== live.runs.length) throw new Error("Incomplete paired runs");
    return { metrics, byStratum: aggregateByStratum(rows),
      totalCostUsd: totalNanos(rows) / 1e9,
      warmP90MatchedMs: matched.size ? aggregateMetrics(rows.filter(r => matched.has(r.queryId))).p90WallMs : null,
      coldMedianMs: timing ? aggregateMetrics(cold).medianWallMs : null };
  }
  const dcs = summarize(live.scored, true), csj = summarize(baseline, false);
  const regionHit1 = pairedSignTest(baseline, live.scored, "regionHit1");
  const fileHit1 = pairedSignTest(baseline, live.scored, "fileHit1");
  const a = dcs.metrics, b = csj.metrics;
  const cost = totalNanos(live.scored), reference = totalNanos(baseline);
  if (!reference) throw new Error("Missing csj cost");
  const savingsPct = 100 * (1 - cost / reference);
  const gates = queries[0]?.split === "stress" ? undefined : {
    realLocations: !locationErrors.length, regionSign: regionHit1.pValue < 0.05,
    noStratumRegression: regionHit1.noRegression && fileHit1.noRegression,
    absence: a.absenceFlagged.hits >= b.absenceFlagged.hits - 1 && a.falseAbsence.hits <= b.falseAbsence.hits + 1,
    cheaper: cost < reference, savings30: cost * 10 <= 7 * reference,
    warmP50_150: a.medianWallMs <= 1.5 * b.medianWallMs,
    matchedP90_150: matched.size ? dcs.warmP90MatchedMs! <= 1.5 * csj.warmP90MatchedMs! : null,
    coldP50_150: timing ? dcs.coldMedianMs! <= 1.5 * csj.coldMedianMs! : null,
  };
  return { designId: live.runs[0]!.arm, repeats: live.runs.length / queries.length, matchedQueries: matched.size,
    dcs, csj, regionHit1, fileHit1, savingsPct, locationErrors, gates };
}

type Comparison = ReturnType<typeof compareLiveRuns>;
type Fidelity = ReturnType<typeof evaluateSimulationFidelity>;

export function renderComparison(report: Comparison, fidelity?: Fidelity) {
  const { designId, repeats, dcs, csj, gates, matchedQueries, savingsPct, locationErrors } = report;
  const hit = (metric: AggregateMetrics["fileHit1"]) => metric.total ? metric.hits + "/" + metric.total : "—";
  const ms = (n?: number | null) => n == null ? "—" : n.toFixed(1);
  const accuracy = (m: AggregateMetrics) =>
    [m.regionHit1, m.fileHit1, m.absenceFlagged, m.falseAbsence].map(hit).join(" | ");
  const row = (name: string, m: AggregateMetrics, arm?: Comparison["dcs"]) =>
    `| ${name} | ${accuracy(m)} | $${m.meanCostUsd.toFixed(9)} | ${ms(m.medianWallMs)} | ${ms(arm?.warmP90MatchedMs)} | ${ms(arm?.coldMedianMs)} |`;
  const out = [`### ${designId}`, "",
    `${dcs.metrics.queries} queries × ${repeats} draw(s) per arm, averaged within query. Matched p90: ${matchedQueries} whole-repo queries.`,
    "Reference: csj 1.2.0 (jev-1.13.0). DCS warm time includes CLI startup and original API latency on replays.",
    "Cold p50 uses fresh parallel indexing + API + startup vs csj wall + per-root cold delta. — = not measured/applicable.", "",
    "| Arm | Region@1 | File@1 | Flagged | False absence | $/query | Warm p50 ms | Matched p90 ms | Cold p50 ms |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    row("csj", csj.metrics, csj), row("dcs", dcs.metrics, dcs)];
  if (fidelity) out.push(row("Batch 2c simulation", fidelity.simMetrics));
  out.push("", `Usage cost across draws: dcs $${dcs.totalCostUsd.toFixed(9)} vs csj $${csj.totalCostUsd.toFixed(9)} (${savingsPct.toFixed(2)}% savings).`, "");
  for (const [metric, name] of [["regionHit1", "region@1"], ["fileHit1", "file@1"]] as const) {
    const { wins, losses, ties, pValue } = report[metric];
    out.push(`- Paired ${name}: ${wins}W / ${losses}L / ${ties}T, one-sided p=${pValue.toPrecision(4)}`);
  }
  out.push(`- Real locations: ${locationErrors.length ? "FAIL" : "PASS"} (${locationErrors.length} errors)`,
    ...locationErrors.map(e => "  - " + e));
  if (gates) {
    out.push("", "#### Checks against csj", "");
    for (const [label, pass] of [
      ["Region@1 p < 0.05", gates.regionSign],
      ["No stratum with more than one net loss on region@1 or file@1", gates.noStratumRegression],
      ["Absence and false absence no worse by more than one probe", gates.absence],
      ["Lower cost", gates.cheaper], ["At least 30% savings", gates.savings30],
      ["Warm p50 ≤ 1.50×", gates.warmP50_150], ["Matched warm p90 ≤ 1.50×", gates.matchedP90_150],
      ["Cold p50 ≤ 1.50×", gates.coldP50_150],
    ] as const) out.push(`- ${label}: ${pass === null ? "not measured" : pass ? "PASS" : "FAIL"}`);
  }
  if (fidelity) {
    const { passTop1, passCost, passLatency, top1FileAgreement, costRatio, warmMedianLatencyRatio, disagreements } = fidelity;
    out.push("", "#### Simulation fidelity", "",
      `- Top-1 file agreement: ${(100 * top1FileAgreement).toFixed(2)}% (≥90%): ${passTop1 ? "PASS" : "FAIL"}`,
      `- Live / simulated cost: ${costRatio.toFixed(4)} (0.90–1.10): ${passCost ? "PASS" : "FAIL"}`,
      `- Live / simulated warm p50: ${warmMedianLatencyRatio.toFixed(4)} (0.75–1.25): ${passLatency ? "PASS" : "FAIL"}`,
      "", `Top-1 disagreements (${disagreements.length}), simulated → live:`,
      ...disagreements.map(d => `- ${d.repo}/${d.queryId}: ${d.simTop1 ?? "—"} → ${d.liveTop1 ?? "—"}`));
  }
  out.push("", "#### By stratum", "",
    "| Stratum | Arm | Region@1 | File@1 | Flagged | False absence |", "| --- | --- | --- | --- | --- | --- |");
  for (const [name, arm] of [["csj", csj], ["dcs", dcs]] as const)
    for (const [stratum, m] of Object.entries(arm.byStratum))
      out.push(`| ${stratum} | ${name} | ${accuracy(m)} |`);
  return out.join("\n") + "\n";
}

export async function loadParallelTimings(queries: readonly RegistryQuery[],
  opts: { workDir: string; outDir: string }, skip = false): Promise<ParallelLocalTimings | undefined> {
  const file = path.join(opts.outDir, "parallel-timing.json");
  if (!existsSync(file)) {
    if (skip) return undefined;
    const measured = await measureParallelLocalTimings(queries, opts);
    writeJsonAtomic(file, measured);
    return measured;
  }
  const saved: ParallelLocalTimings = readJson(file);
  for (const q of queries) {
    const local = saved.repos?.[q.repo];
    if (!local || ![saved.cliStartupMs, local.dcsParallelColdMs, local.dcsParallelWarmMs].every(nonnegative) ||
        !Number.isFinite(local.csjColdDeltaBySubdir?.[q.csjSubdir ?? ""]))
      throw new Error("Invalid parallel timing for " + q.repo + ": " + file);
  }
  return saved;
}

interface ConfirmationRun {
  workDir: string;
  outDir: string;
  evalDir: string;
  batchId: string;
  stressBatch?: string;
  confirmFlag: boolean;
  resume: boolean;
  design: DesignConfig;
  repeats: number;
  maxConcurrency: number;
  timeoutMs: number;
  retryFailedIds?: ReadonlySet<string>;
}

// Linux exceeds both tools' source caps. §9 permits the labeled subsystem, never a single gold file.
function linuxSubsystem(q: RegistryQuery) {
  if (q.repo !== "linux" || q.gold.kind !== "positive") throw new Error("Expected positive Linux stress probe");
  const prefix = q.gold.files[0]?.split("/")[0];
  if (!prefix || !q.gold.files.every(file => file.startsWith(prefix + "/")))
    throw new Error("No common Linux subsystem: " + q.id);
  checkSubdir(prefix);
  return { ...q, csjSubdir: prefix };
}

// The receipt survives interruption. A second process must not race a still-running --resume.
export async function runConfirmation(registry: Registry, opts: ConfirmationRun) {
  const { evalDir, confirmFlag, resume, design, repeats, workDir, outDir, stressBatch } = opts;
  if (!confirmFlag) throw new Error("Confirmation requires --confirm");
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error("Invalid --repeats");
  const receiptPath = path.join(evalDir, "confirm-receipt.json");
  const marker = ".confirm-running-" + process.pid;
  writeFileSync(path.join(evalDir, marker), "", { flag: "wx" });
  try {
    for (const file of readdirSync(evalDir)) {
      const match = /^\.confirm-running-(\d+)$/.exec(file);
      if (!match || file === marker) continue;
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") continue;
        throw error;
      }
      throw new Error("Another confirmation process is running");
    }
    if (existsSync(receiptPath)) inProgress(receiptPath);
    const models = [...new Set([design.route?.model, design.verdict?.model, design.escalation?.model,
      baselineModel].filter((model): model is NonNullable<typeof model> => !!model))];
    const ledgerPath = path.join(evalDir, "LEDGER.md");
    function ports(split: "confirm" | "stress", batchId: string) {
      const budget = { workDir, ledgerPath, split, batchId, retryFailedIds: opts.retryFailedIds };
      return { guard: new BudgetGuard(budget), judge: createManagedJudgePort({ ...budget, getCodec,
        resolveKey: resolveApiKey, timeoutMs: opts.timeoutMs, maxConcurrency: opts.maxConcurrency }) };
    }
    const confirm = ports("confirm", opts.batchId);
    if (stressBatch === opts.batchId) throw new Error("Stress requires a separate batch");
    const stress = stressBatch === undefined ? undefined : ports("stress", stressBatch);
    const version = await promisify(execFile)(process.execPath, [csjBin(), "--version"]);
    if (version.stdout.trim() !== "1.2.0") throw new Error("Confirmation requires csj 1.2.0");
    const expectedCsjBuild = csjBuildHash(csjBin());
    const apiKey = resolveApiKey("typesafe");
    acquireConfirmLock({ receiptPath, confirmFlag, resume, confirmDigest: confirmDigestOf(registry),
      registryDigest: registry.digest, designId: design.id, designDigest: digestOf(design), version: VERSION, models, repeats,
      workDir: path.resolve(workDir), batchId: opts.batchId, csjBuild: expectedCsjBuild });
    const queries = selectQueries(registry, { split: "confirm", confirm: confirmFlag });
    if (queries.length !== 54) throw new Error("Expected 54 frozen confirmation queries");
    verifySourceHashes(queries);
    const reuseTiming = existsSync(path.join(outDir, "parallel-timing.json"));
    const timing = await loadParallelTimings(queries, opts);
    if (!timing) throw new Error("Missing confirmation timing");
    const { cliStartupMs } = timing;
    if (reuseTiming) {
      const cache = await prepareIsolatedSgrepCache(path.join(workDir, "sgrep"));
      for (const repo of new Set(queries.map(q => q.repo))) {
        const q = queries.find(item => item.repo === repo)!;
        await withDcsCache(workDir, () => parallelProbe(snapshot(q), q.query, cache));
      }
    }
    await warmCsjCache(queries, { workDir, model: baselineModel });
    let csjBuild: string | undefined;
    async function paired(group: readonly RegistryQuery[], { guard, judge }: ReturnType<typeof ports>,
      dir: string, draws: number, measured?: ParallelLocalTimings) {
      const runsPath = path.join(dir, design.id + ".jsonl");
      const live = await runLiveDesign(group, { workDir, design, judge, repeats: draws, runsPath, cliStartupMs });
      const baseline = [];
      const roots = new Map<string, string>();
      for (const q of group) {
        const root = roots.get(q.repo) ?? snapshot(q);
        roots.set(q.repo, root);
        for (let repeat = 0; repeat < draws; repeat++) {
          const run = await runCsj(q, { apiKey, root, model: baselineModel, guard, repeat });
          csjBuild ??= run.metadata.sha256;
          if (csjBuild !== run.metadata.sha256 || run.metadata.model !== baselineModel || run.repeat !== repeat)
            throw new Error("Mismatched csj draw or version");
          baseline.push(scoreRun(q, run));
        }
      }
      const report = compareLiveRuns(group, live, baseline, measured);
      writeJsonAtomic(path.join(dir, "summary.json"), { ...report, design, csjBuild, cliStartupMs });
      return report;
    }
    const report = await paired(queries, confirm, outDir, repeats, timing);
    let markdown = "# Batch 4 · One-look confirmation\n\n" + renderComparison(report);
    if (stress && stressBatch) {
      const linux = selectQueries(registry, { split: "stress", stress: true });
      if (linux.length !== 10) throw new Error("Expected 10 Linux stress queries");
      verifySourceHashes(linux);
      const group = linux.map(linuxSubsystem);
      // warmCsjCache requires clean snapshots; Linux has case collisions on APFS.
      const root = snapshot(group[0]!);
      const cache = await prepareIsolatedSgrepCache(path.join(workDir, "sgrep"));
      for (const prefix of new Set(group.map(q => q.csjSubdir))) {
        const dir = path.join(root, prefix);
        lexicalTime(dir, "warmup", path.join(workDir, "cache/csj", csjBuild!, baselineModel));
        await withDcsCache(workDir, () => parallelProbe(dir, "warmup", cache));
      }
      const extra = await paired(group, stress, path.join(workDir, stressBatch), 1);
      markdown += "\n## Linux stress test\n\nNon-gated. Both arms search the labeled top-level subsystem " +
        "(whole Linux exceeds both source budgets).\n\n" + renderComparison(extra);
    }
    writeFileSync(path.join(evalDir, "CONFIRM-REPORT.md"), markdown, { flush: true });
    const { regionHit1, fileHit1, gates, savingsPct } = report;
    completeConfirmLock(receiptPath, { queries: queries.length, regionHit1: regionHit1.pValue,
      fileHit1: fileHit1.pValue, gates, savingsPct });
    return { markdown, locationErrors: report.locationErrors };
  } finally {
    rmSync(path.join(evalDir, marker), { force: true });
  }
}
