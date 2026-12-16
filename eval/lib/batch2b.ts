import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { loadIndex } from "../../src/corpus/index.ts";
import { retrieve } from "../../src/corpus/retrieve.ts";
import type { ModelPin, RequestReceipt } from "../../src/judge.ts";
import { runPolicy, type DesignConfig, type PolicyOutput, type PolicyResult } from "../../src/policy.ts";
import { prepareIsolatedSgrepCache, runSgrep } from "../../src/sgrep.ts";
import type { LatencyModel } from "./calibration.ts";
import {
  aggregateByStratum, aggregateMetrics, leaveOneRepoOutSplit, pairedSignTest, scoreRun,
} from "./metrics.ts";
import { PROJECT_DIR } from "./paths.ts";
import { selectQueries } from "./registry.ts";
import { computeParetoFrontier, createTableJudgePort, type FrontierPoint } from "./simulate.ts";
import { requireSnapshot } from "./snapshots.ts";
import { evidenceFor, type EvidenceByQuery, type JudgmentTable } from "./table.ts";
import type { AggregateMetrics, Registry, RegistryQuery, ScoredQueryRun, Stratum } from "./types.ts";

const jev = "jev-1.14.0", gemini = "gemini-decision-2";
const forms = ["yesno", "score4"] as const;
const families = [
  { family: "A", route: undefined, ks: [64], budgets: [[4, 10], [4, 12], [6, 14]], model: gemini, forms },
  { family: "B", route: jev, ks: [32, 48, 64], budgets: [[4, 8], [5, 10], [6, 12]], model: gemini, forms },
  { family: "DG", route: gemini, ks: [24, 32], budgets: [[3, 6], [4, 8]], model: gemini, forms },
  { family: "DJ", route: jev, ks: [32, 48, 64], budgets: [[4, 8], [6, 12], [8, 16], [10, 24]],
    model: jev, forms: ["score4"] },
] as const;

export function buildBatch2bDesigns(): DesignConfig[] {
  const designs: DesignConfig[] = [];
  for (const channel of ["lexical", "union"] as const) {
    const lexical = channel === "lexical";
    for (const { family, route, ks, budgets, model, forms } of families)
      for (const k of ks) for (const [topFiles, maxRegions] of budgets) for (const questionForm of forms) {
        const prefix = family + "-" + (lexical ? "L" : "U") + (route ? k : "");
        designs.push({
          id: `${prefix}-f${topFiles}r${maxRegions}-${model === jev ? "J" : "G"}-${questionForm}`,
          mode: "two-stage", shortlist: { channel, k },
          route: route && { model: route, representation: "compact-card", maxFiles: k,
            questionForm: route === jev ? "choice16" : "yesno", includeKind: false, includeExistence: false },
          verdict: { model, topFiles, maxRegions, questionForm, includeRole: false, includeExistence: false },
          scoring: { definitionWeight: 0.25, lexicalBlend: 0.2, semanticWeight: lexical ? 0 : 0.1,
            routeWeight: lexical ? 0.8 : 0.7, absenceBelow: model === gemini ? 0.15 : 0.30,
            absenceSignal: "verdictDirect", top: 10, maxPerFile: 2 },
        });
      }
  }
  return designs;
}

export const buildBatch2bCollectionDesigns = buildBatch2bDesigns;

export interface SimulatedQueryTrace extends Pick<PolicyOutput, "results" | "candidates" | "verdictDirect" | "absent"> {
  queryId: string;
  repo: string;
  stratum: Stratum;
  designId: string;
  channel: DesignConfig["shortlist"]["channel"];
  verdictModel: ModelPin;
  verdictForm: NonNullable<DesignConfig["verdict"]>["questionForm"];
  receipts: readonly RequestReceipt[];
  routeCostUsd: number;
  routeTokens: number;
  routeApiMs: number;
  routePages: number;
  verdictCostUsd: number;
  verdictTokens: number;
  verdictApiMs: number;
  verdictPages: number;
  totalCostUsd: number;
  totalTokens: number;
  totalApiMs: number;
  totalPages: number;
}

export interface Batch2bReplayOptions {
  bytesPerToken: Partial<Record<string, number>>;
  latencyByModel: Partial<Record<ModelPin, LatencyModel>>;
  stateRegime?: string;
  sampleId?: number;
}

function usage(receipts: readonly RequestReceipt[], stage: "route" | "verdict") {
  const pages = receipts.filter(r => r.stage === stage);
  return { pages: pages.length, tokens: pages.reduce((s, r) => s + r.usage.inputTokens, 0),
    cost: pages.reduce((s, r) => s + r.costUsd, 0), ms: pages.reduce((s, r) => s + r.latencyMs, 0) };
}

export async function simulateBaseDesigns(
  registry: Registry, evidenceByQuery: EvidenceByQuery, table: JudgmentTable, opts: Batch2bReplayOptions,
  designs: readonly DesignConfig[] = buildBatch2bDesigns(),
) {
  const dev = selectQueries(registry, { split: "dev" });
  if (!dev.length) throw new Error("No dev queries");
  for (const q of dev) table.checkQuery(q);
  const latencyByModel: Batch2bReplayOptions["latencyByModel"] = {};
  const simulations = new Map<string, Map<string, SimulatedQueryTrace>>();
  for (const design of designs) {
    const { id, route, verdict, shortlist: { channel, k } } = design;
    if (!verdict || design.mode !== "two-stage" || design.escalation?.enabled || simulations.has(id))
      throw new Error("Invalid or duplicate base design: " + id);
    for (const [stage, model] of [["route", route?.model], ["verdict", verdict.model]] as const) {
      if (!model) continue;
      const curve = opts.latencyByModel[model];
      const representation = stage === "route" ? "compact-card" : "region";
      const rates = opts.bytesPerToken;
      if (!curve || ![model + ":" + representation, model + ":" + stage, stage, model, "default"]
        .some(key => rates[key] !== undefined)) throw new Error(`Missing calibration: ${model} ${stage}`);
      latencyByModel[model] = { ...curve, msPerQuestion: Math.max(0, curve.msPerQuestion) };
    }
    const traces = new Map<string, SimulatedQueryTrace>();
    for (const q of dev) {
      const local = evidenceFor(evidenceByQuery, q, channel, k);
      const judge = createTableJudgePort(table, q.id, { ...opts, mode: "projected", latencyByModel });
      const { output, receipts } = await runPolicy(design, q.query, local, judge);
      const r = usage(receipts, "route"), v = usage(receipts, "verdict");
      if (r.pages + v.pages !== receipts.length) throw new Error("Unexpected stage: " + id);
      traces.set(q.id, {
        queryId: q.id, repo: q.repo, stratum: q.stratum, designId: id, channel,
        verdictModel: verdict.model, verdictForm: verdict.questionForm, receipts,
        results: output.results, absent: output.absent, candidates: output.candidates, verdictDirect: output.verdictDirect,
        routeCostUsd: r.cost, routeTokens: r.tokens, routeApiMs: r.ms, routePages: r.pages,
        verdictCostUsd: v.cost, verdictTokens: v.tokens, verdictApiMs: v.ms, verdictPages: v.pages,
        totalCostUsd: r.cost + v.cost, totalTokens: r.tokens + v.tokens, totalApiMs: r.ms + v.ms,
        totalPages: receipts.length,
      });
    }
    simulations.set(id, traces);
  }
  return simulations;
}

export interface CandidateTrace {
  queryId: string;
  repo: string;
  stratum: Stratum;
  results: PolicyResult[];
  verdictDirect: number;
  absent: boolean;
  costUsd: number;
  tokens: number;
  apiMs: number;
  pages: number;
  escalated: boolean;
  usedSgrep: boolean;
}

export interface EvaluatedCandidate {
  id: string;
  /** Shared across the thresholds and ranking weights of one design. */
  designId?: string;
  traces: ReadonlyMap<string, CandidateTrace>;
  features?: number;
  units?: number;
}

type TraceMap = ReadonlyMap<string, SimulatedQueryTrace>;

function rethresholdTrace(t: SimulatedQueryTrace, absenceBelow: number): CandidateTrace {
  return { queryId: t.queryId, repo: t.repo, stratum: t.stratum, results: t.results,
    verdictDirect: t.verdictDirect, absent: t.verdictDirect < absenceBelow,
    costUsd: t.totalCostUsd, tokens: t.totalTokens, apiMs: t.totalApiMs, pages: t.totalPages,
    escalated: false, usedSgrep: t.channel !== "lexical" };
}

export function composeCascade(
  base: TraceMap, fallback: TraceMap, triggerBelow: number, sharedRoute: boolean,
  absenceBelow: number, fallbackAbsenceBelow?: number,
) {
  const fallbackThreshold = fallbackAbsenceBelow ?? absenceBelow;
  if (![triggerBelow, absenceBelow, fallbackThreshold].every(v => v >= 0 && v <= 1))
    throw new RangeError("Invalid cascade threshold");
  const traces = new Map<string, CandidateTrace>();
  for (const [id, a] of base) {
    if (a.verdictDirect >= triggerBelow) {
      traces.set(id, rethresholdTrace(a, absenceBelow));
      continue;
    }
    const b = fallback.get(id);
    if (!b || b.queryId !== a.queryId || b.repo !== a.repo || b.stratum !== a.stratum)
      throw new Error("Missing or mismatched fallback: " + id);
    if (sharedRoute) {
      const first = a.receipts.filter(r => r.stage === "route");
      const second = b.receipts.filter(r => r.stage === "route");
      if (a.channel !== b.channel || first.length !== second.length ||
          first.some((r, i) => r.requestHash !== second[i]!.requestHash || r.sampleId !== second[i]!.sampleId))
        throw new Error("Cannot share different routes: " + id);
    }
    traces.set(id, {
      ...rethresholdTrace(b, fallbackThreshold), escalated: true,
      usedSgrep: a.channel !== "lexical" || b.channel !== "lexical",
      costUsd: a.totalCostUsd + (sharedRoute ? b.verdictCostUsd : b.totalCostUsd),
      tokens: a.totalTokens + (sharedRoute ? b.verdictTokens : b.totalTokens),
      apiMs: a.totalApiMs + (sharedRoute ? b.verdictApiMs : b.totalApiMs),
      pages: a.totalPages + (sharedRoute ? b.verdictPages : b.totalPages),
    });
  }
  return traces;
}

export function buildBatch2bCascades() {
  const designs = buildBatch2bDesigns();
  const pairs: { family: string; base: DesignConfig; fallback: DesignConfig;
    triggerBelow: number; sharedRoute: boolean }[] = [];
  for (const base of designs.filter(d => d.shortlist.channel === "lexical")) {
    const k = base.shortlist.k, files = base.verdict!.topFiles;
    for (const fallback of designs) {
      const target = fallback.verdict!;
      const unionG = fallback.id.startsWith("B-U") && fallback.shortlist.k <= 48;
      function add(family: string, triggers: number[], sharedRoute = false) {
        for (const triggerBelow of triggers) pairs.push({ family, base, fallback, sharedRoute, triggerBelow });
      }
      if (base.id.startsWith("DJ-") && files <= 6) {
        if (fallback.id.startsWith("B-L") && fallback.shortlist.k === k &&
            target.topFiles === files && target.maxRegions === base.verdict!.maxRegions)
          add("C-rejudge", [0.40, 0.55, 0.65, 0.75], true);
        if (k <= 48 && ((unionG && target.topFiles >= 5 && target.questionForm === "score4") ||
            fallback.id === "DJ-U48-f8r16-J-score4")) add("C-union", [0.40, 0.55, 0.65]);
      }
      if (base.id.startsWith("A-") && fallback.id === "B-U32-f6r12-G-score4")
        add("A-cascade", [0.20, 0.35, 0.50]);
      if (base.id.startsWith("B-") && k <= 48 && unionG && target.topFiles === 6)
        add("B-lexical-to-union", [0.20, 0.35, 0.50]);
    }
  }
  return pairs;
}

/** Re-run the policy for ranking changes; threshold changes never need another judgment. */
export async function buildBatch2bCandidates(
  registry: Registry, evidence: EvidenceByQuery, table: JudgmentTable,
  opts: Batch2bReplayOptions & { absenceThresholds?: readonly number[] },
) {
  const thresholds = opts.absenceThresholds ?? [0.1, 0.15, 0.2, 0.3, 0.4, 0.5];
  if (!thresholds.length || new Set(thresholds).size !== thresholds.length || thresholds.some(t => !(t >= 0 && t <= 1)))
    throw new RangeError("Invalid absence grid");
  const candidates: EvaluatedCandidate[] = [];
  const cascades = buildBatch2bCascades();
  const units = (d: DesignConfig) => (d.route?.maxFiles ?? 0) + d.verdict!.maxRegions;
  for (const weight of [0.25, 0]) {
    const designs = buildBatch2bDesigns();
    for (const d of designs) d.scoring.definitionWeight = weight;
    const simulations = await simulateBaseDesigns(registry, evidence, table, opts, designs);
    for (const threshold of thresholds) {
      const suffix = `/w${weight}/a${threshold}`;
      for (const d of designs) {
        const traces = new Map<string, CandidateTrace>();
        for (const [id, t] of simulations.get(d.id)!) traces.set(id, rethresholdTrace(t, threshold));
        candidates.push({ id: d.id + suffix, designId: d.id, traces, units: units(d),
          features: [weight, d.route, d.scoring.semanticWeight].filter(Boolean).length });
      }
      for (const { family, base, fallback, triggerBelow, sharedRoute } of cascades) {
        const traces = composeCascade(simulations.get(base.id)!, simulations.get(fallback.id)!,
          triggerBelow, sharedRoute, threshold);
        const designId = `${family}:${base.id}->${fallback.id}`;
        candidates.push({ id: `${designId}/t${triggerBelow}${suffix}`, designId, traces,
          units: units(base) + (sharedRoute ? fallback.verdict!.maxRegions : units(fallback)),
          features: 2 + [weight, base.route, !sharedRoute].filter(Boolean).length });
      }
    }
  }
  return candidates;
}

export interface RepoLocalTiming {
  repo: string;
  dcsLexicalWarmMs: number;
  dcsLexicalColdMs: number;
  dcsSgrepWarmMs: number;
  dcsSgrepColdMs: number;
  dcsUnionWarmSerialMs: number;
  dcsUnionColdSerialMs: number;
  dcsCliResidualMs: number;
  csjColdDeltaBySubdir: Record<string, number>;
}

export type LocalTimingTable = Record<string, RepoLocalTiming>;
type CacheMode = "warm" | "cold";

function lexicalCli(bin: string, root: string, query: string, warm: boolean, env = process.env) {
  const start = performance.now();
  const child = spawnSync(process.execPath, [bin, "--mode", "lexical", "--json", "-n", "10", "-d", root, "--", query],
    { env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const wallMs = performance.now() - start;
  if (child.error) throw child.error;
  if (child.status !== 0 && child.status !== 1) throw new Error(`${bin} failed on ${root}: ${child.stderr.slice(0, 300)}`);
  const data = JSON.parse(child.stdout);
  if (data.mode !== "lexical" || (data.indexCacheHit ?? data.cacheHit) !== warm ||
      !Number.isFinite(data.timing?.totalMs)) throw new Error(`Invalid lexical timing or cache state: ${bin} ${root}`);
  return { wallMs, residual: wallMs - data.timing.totalMs };
}

interface TimingProbe {
  root: string;
  tmp: string;
  csjBin: string;
  queries: Map<string, string>;
}

async function probe({ root, tmp, csjBin, queries }: TimingProbe) {
  const query = queries.values().next().value!;
  async function lexical(warm: boolean) {
    const start = performance.now();
    const { index, corpus, cacheHit } = await loadIndex(root);
    if (cacheHit !== warm) throw new Error("Unexpected DCS cache state: " + root);
    retrieve(index, query);
    return { ms: performance.now() - start, corpus };
  }
  const lexicalCold = (await lexical(false)).ms;
  const { ms: lexicalWarm, corpus } = await lexical(true);
  const { residual } = lexicalCli(path.join(PROJECT_DIR, "bin/dcs.mjs"), root, query, true);
  const cacheDir = await prepareIsolatedSgrepCache(path.join(tmp, "sgrep"));
  const semantic = async () => (await runSgrep(corpus, query, { cacheDir, limit: 2048 })).elapsedMs;
  const sgrepCold = await semantic(), sgrepWarm = await semantic();
  const deltas = new Map<string, number>();
  for (const [subdir, text] of queries) {
    const dir = path.resolve(root, subdir);
    const env = { ...process.env, CSJ_CACHE_DIR: path.join(tmp, "csj-" + deltas.size) };
    const cold = lexicalCli(csjBin, dir, text, false, env);
    const warm = lexicalCli(csjBin, dir, text, true, env);
    deltas.set(subdir, cold.wallMs - warm.wallMs);
  }
  return { lexicalCold, lexicalWarm, residual, sgrepCold, sgrepWarm, deltas };
}

// loadIndex uses process.env; each repeat owns its cache and releases the index on worker exit.
if (parentPort && workerData?.batch2bTiming === import.meta.url)
  parentPort.postMessage(await probe(workerData));

async function measureRepeat(workDir: string, options: Omit<TimingProbe, "tmp">) {
  const tmp = await mkdtemp(path.join(workDir, "batch2b-"));
  try {
    type Sample = Awaited<ReturnType<typeof probe>>;
    return await new Promise<Sample>((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { batch2bTiming: import.meta.url, tmp, ...options }, execArgv: [],
        env: { ...process.env, DCS_CACHE_DIR: path.join(tmp, "dcs"),
          CSJ_MODEL: "jev-1.13.0", TYPESAFE_API_KEY: "", GEMINI_API_KEY: "", OPENAI_API_KEY: "" },
      });
      let sample: Sample | undefined, failure: Error | undefined;
      worker.once("message", value => { sample = value; });
      worker.once("error", error => { failure = error; });
      worker.once("exit", code => {
        if (failure || code || !sample) reject(failure ?? new Error("Timing worker exited without a result: " + code));
        else resolve(sample);
      });
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export async function measureLocalTimings(
  registry: Registry, opts: { workDir: string; csjBin?: string; repeats?: number },
): Promise<LocalTimingTable> {
  const { workDir, repeats = 1 } = opts;
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new RangeError("Invalid timing repeats");
  const csjBin = path.resolve(opts.csjBin ?? process.env.DCS_CSJ_BIN ?? "/Volumes/bdrive/repos/code-search-jev/bin/csj.mjs");
  const groups = new Map<string, Map<string, string>>();
  for (const q of selectQueries(registry, { split: "dev" })) {
    const subdir = q.csjSubdir ?? "";
    if (path.isAbsolute(subdir) || subdir.split("/").includes("..")) throw new Error("Invalid csj subdirectory");
    const queries = groups.get(q.repo) ?? new Map<string, string>();
    if (!queries.has(subdir)) queries.set(subdir, q.query);
    groups.set(q.repo, queries);
  }
  await mkdir(workDir, { recursive: true });
  const timing: LocalTimingTable = {};
  for (const [repo, queries] of groups) {
    const root = path.isAbsolute(repo) ? repo : requireSnapshot(repo);
    const samples: Awaited<ReturnType<typeof probe>>[] = [];
    for (let i = 0; i < repeats; i++) samples.push(await measureRepeat(workDir, { root, queries, csjBin }));
    const mean = (read: (sample: typeof samples[number]) => number) =>
      samples.reduce((n, sample) => n + read(sample), 0) / samples.length;
    const dcsCliResidualMs = mean(s => s.residual);
    const dcsLexicalWarmMs = mean(s => s.lexicalWarm) + dcsCliResidualMs;
    const dcsLexicalColdMs = mean(s => s.lexicalCold) + dcsCliResidualMs;
    const dcsSgrepWarmMs = mean(s => s.sgrepWarm), dcsSgrepColdMs = mean(s => s.sgrepCold);
    timing[repo] = {
      repo, dcsLexicalWarmMs, dcsLexicalColdMs, dcsSgrepWarmMs, dcsSgrepColdMs, dcsCliResidualMs,
      dcsUnionWarmSerialMs: dcsLexicalWarmMs + dcsSgrepWarmMs,
      dcsUnionColdSerialMs: dcsLexicalColdMs + dcsSgrepColdMs,
      csjColdDeltaBySubdir: Object.fromEntries([...queries.keys()].map(key => [key, mean(s => s.deltas.get(key)!)])),
    };
  }
  return timing;
}

export function wallMsForTrace(
  trace: Pick<CandidateTrace, "usedSgrep" | "escalated" | "apiMs">, timing: RepoLocalTiming, cacheMode: CacheMode,
) {
  const warm = cacheMode === "warm";
  const lexical = warm ? timing.dcsLexicalWarmMs : timing.dcsLexicalColdMs;
  const sgrep = warm ? timing.dcsSgrepWarmMs : timing.dcsSgrepColdMs;
  const serial = warm ? timing.dcsUnionWarmSerialMs : timing.dcsUnionColdSerialMs;
  return trace.apiMs + (!trace.usedSgrep ? lexical : trace.escalated ? lexical + sgrep : serial);
}

export function applyTiming(
  queries: readonly RegistryQuery[], candidate: EvaluatedCandidate, timing: LocalTimingTable, mode: CacheMode,
) {
  return queries.map(q => {
    const t = candidate.traces.get(q.id);
    const local = timing[q.repo];
    if (q.split !== "dev" || !t || t.queryId !== q.id || t.repo !== q.repo || t.stratum !== q.stratum)
      throw new Error(`Missing or mismatched dev trace: ${candidate.id}/${q.id}`);
    if (local?.repo !== q.repo) throw new Error("Missing local timing: " + q.repo);
    const wallMs = wallMsForTrace(t, local, mode);
    if (![wallMs, t.costUsd, t.apiMs].every(v => Number.isFinite(v) && v >= 0) ||
        ![t.tokens, t.pages].every(v => Number.isSafeInteger(v) && v >= 0))
      throw new Error(`Invalid projected usage: ${candidate.id}/${q.id}`);
    return scoreRun(q, { queryId: q.id, repeat: 0, arm: candidate.id, results: t.results, absent: t.absent,
      costUsd: t.costUsd, inputTokens: t.tokens, requests: t.pages, wallMs });
  });
}

type Rows = readonly ScoredQueryRun[];
type ScoredCandidate = Omit<EvaluatedCandidate, "traces"> & { rows: Rows };

function composite(m: AggregateMetrics) {
  return 0.5 * m.regionHit1.rate + 0.35 * m.fileHit1.rate +
    0.15 * (m.absenceFlagged.rate - m.falseAbsence.rate);
}

function absenceMargins(m: AggregateMetrics, csj: AggregateMetrics) {
  return {
    absenceFlagged: m.absenceFlagged.hits - (csj.absenceFlagged.hits - 1),
    falseAbsence: csj.falseAbsence.hits + 1 - m.falseAbsence.hits,
  };
}

function simpler(a: ScoredCandidate, b: ScoredCandidate) {
  return (a.features ?? 0) - (b.features ?? 0) || (a.units ?? 0) - (b.units ?? 0) || a.id.localeCompare(b.id);
}

export function runBatch2bLoroCv(csjBaselineRows: Rows, candidates: readonly ScoredCandidate[]) {
  const splits = leaveOneRepoOutSplit(csjBaselineRows);
  if (splits.length < 2 || !candidates.length) throw new Error("LORO needs multiple repos and candidates");
  const repoById = new Map(csjBaselineRows.map(r => [r.queryId, r.repo]));
  const profiles = candidates.map(candidate => {
    const covered = new Set<string>();
    for (const r of candidate.rows) {
      if (repoById.get(r.queryId) !== r.repo) throw new Error("Mismatched LORO row: " + r.queryId);
      covered.add(r.queryId);
    }
    if (covered.size !== repoById.size) throw new Error("Incomplete LORO coverage: " + candidate.id);
    const relevance = splits.map(({ heldOutRepo }) =>
      composite(aggregateMetrics(candidate.rows.filter(r => r.repo === heldOutRepo))));
    return { candidate, relevance };
  });
  const votes = new Map<ScoredCandidate, number>();
  const heldOut: ScoredQueryRun[] = [];
  const folds = splits.map(({ heldOutRepo, train }, fold) => {
    const csj = aggregateMetrics(train);
    const scores = profiles.map(({ candidate, relevance }) => {
      const rows = candidate.rows.filter(r => r.repo !== heldOutRepo);
      const m = aggregateMetrics(rows);
      const feasible = m.meanCostUsd < csj.meanCostUsd && m.medianWallMs <= csj.medianWallMs &&
        Object.values(absenceMargins(m, csj)).every(v => v >= 0);
      const value = relevance.reduce((n, v, i) => i === fold ? n : n + v, 0) / (splits.length - 1);
      return { candidate, feasible, value };
    });
    const feasible = scores.filter(s => s.feasible);
    const pool = feasible.length ? feasible : scores;
    const best = pool.reduce((n, s) => Math.max(n, s.value), -Infinity);
    const winner = pool.filter(s => s.value >= best - 0.005)
      .sort((a, b) => simpler(a.candidate, b.candidate))[0]!;
    const chosen = winner.candidate;
    votes.set(chosen, (votes.get(chosen) ?? 0) + 1);
    const test = chosen.rows.filter(r => r.repo === heldOutRepo);
    heldOut.push(...test);
    return { heldOutRepo, designId: chosen.id, trainScore: winner.value, feasible: winner.feasible,
      heldOutMetrics: aggregateMetrics(test) };
  });
  const [winner, count] = [...votes].sort(([a, x], [b, y]) => y - x || simpler(a, b))[0]!;
  return { folds, heldOutMetrics: aggregateMetrics(heldOut), consensus: winner.id, votes: count };
}

function summarize(id: string, rows: Rows, baseline = false) {
  const metrics = aggregateMetrics(rows), byStratum = aggregateByStratum(rows);
  const hardScores: FrontierPoint["hardScores"] = {};
  for (const s of ["csj-misses", "agent-tasks", "scale", "wording-mismatch"] as const) {
    const group = byStratum[s];
    if (group) hardScores[s] = group.regionQueries
      ? (group.regionHit1.rate + group.fileHit1.rate) / 2 : group.fileHit1.rate;
  }
  const point: FrontierPoint = { id, baseline, hardScores, meanCostUsd: metrics.meanCostUsd,
    medianWallMs: metrics.medianWallMs, fileHit1: metrics.fileHit1.rate, regionHit1: metrics.regionHit1.rate };
  return { id, metrics, byStratum, point };
}

function screen(
  candidate: ScoredCandidate, cold: AggregateMetrics, baseline: Rows, csj: AggregateMetrics, csjColdMedianMs: number,
) {
  const summary = summarize(candidate.id, candidate.rows);
  const m = summary.metrics;
  const regionSignTest = pairedSignTest(baseline, candidate.rows, "regionHit1");
  const fileSignTest = pairedSignTest(baseline, candidate.rows, "fileHit1");
  const stratumMargins = (test: typeof fileSignTest) => Object.fromEntries(
    Object.entries(test.byStratum).map(([s, { wins, losses }]) => [s, wins + 1 - losses]),
  );
  const margins = {
    regionSign: 0.05 - regionSignTest.pValue,
    regionByStratum: stratumMargins(regionSignTest), fileByStratum: stratumMargins(fileSignTest),
    ...absenceMargins(m, csj), costUsd: csj.meanCostUsd - m.meanCostUsd,
    warmMedianMs: csj.medianWallMs - m.medianWallMs, warmP90Ms: 1.25 * csj.p90WallMs - m.p90WallMs,
    coldMedianMs: csjColdMedianMs - cold.medianWallMs,
  };
  const gates = {
    passRegionSign: margins.regionSign > 0,
    passNoStratumRegression: regionSignTest.noRegression && fileSignTest.noRegression,
    passAbsence: margins.absenceFlagged >= 0 && margins.falseAbsence >= 0,
    passCost: margins.costUsd > 0, passWarmMedian: margins.warmMedianMs >= 0,
    passWarmP90: margins.warmP90Ms >= 0, passColdMedian: margins.coldMedianMs >= 0,
  };
  const failures: string[] = [];
  if (!gates.passRegionSign) failures.push(`region@1 p=${regionSignTest.pValue} (need <0.05)`);
  for (const [name, test] of [["region", regionSignTest], ["file", fileSignTest]] as const)
    for (const [s, { wins, losses }] of Object.entries(test.byStratum))
      if (losses > wins + 1) failures.push(`${s} ${name}@1: ${losses} losses vs ${wins} wins`);
  if (margins.absenceFlagged < 0) failures.push(`absence short by ${-margins.absenceFlagged}`);
  if (margins.falseAbsence < 0) failures.push(`false absences over by ${-margins.falseAbsence}`);
  if (!gates.passCost) failures.push(`cost $${m.meanCostUsd} (need < $${csj.meanCostUsd})`);
  const overrun = (margin: number) => Number((-margin).toPrecision(6)) + " ms";
  if (!gates.passWarmMedian) failures.push("warm median over by " + overrun(margins.warmMedianMs));
  if (!gates.passWarmP90) failures.push("warm p90 over by " + overrun(margins.warmP90Ms));
  if (!gates.passColdMedian) failures.push("cold median over by " + overrun(margins.coldMedianMs));
  const failedGates = Object.values(gates).filter(ok => !ok).length;
  // Same weakest-axis gain as computeParetoFrontier, also defined for ties and near misses.
  const margin = Math.min(m.regionHit1.rate - csj.regionHit1.rate, m.fileHit1.rate - csj.fileHit1.rate,
    margins.costUsd / (csj.meanCostUsd || 1), margins.warmMedianMs / (csj.medianWallMs || 1));
  return { ...summary, designId: candidate.designId ?? candidate.id,
    coldMedianWallMs: cold.medianWallMs, coldP90WallMs: cold.p90WallMs,
    regionSignTest, fileSignTest, margins, ...gates, failedGates, failures, passesAllGates: !failedGates, margin };
}

export interface Batch2bInput {
  registry: Registry;
  csjBaselineRows: Rows;
  csj114Rows?: Rows;
  sgrepOnlyRows?: Rows;
  candidates: readonly EvaluatedCandidate[];
  timing: LocalTimingTable;
}

export function evaluateBatch2b(input: Batch2bInput) {
  const { registry, csjBaselineRows, csj114Rows, sgrepOnlyRows, candidates, timing } = input;
  const dev = selectQueries(registry, { split: "dev" });
  const queries = new Map(dev.map(q => [q.id, q]));
  const baseline = (id: string, rows: Rows) => {
    for (const r of rows) {
      const q = queries.get(r.queryId);
      if (!q || q.repo !== r.repo || q.stratum !== r.stratum || r.error !== undefined ||
          r.isNegative !== (q.gold.kind === "negative") || ![r.costUsd, r.wallMs].every(v => Number.isFinite(v) && v >= 0))
        throw new Error(`Invalid ${id} dev row: ${r.queryId}`);
    }
    const result = summarize(id, rows, true);
    if (result.metrics.queries !== dev.length) throw new Error("Incomplete dev baseline: " + id);
    return result;
  };
  const reference = baseline("csj", csjBaselineRows);
  const csj = reference.metrics;
  const baselines = [reference];
  if (csj114Rows) baselines.push(baseline("csj-jev-1.14.0", csj114Rows));
  if (sgrepOnlyRows) baselines.push(baseline("sgrep-only", sgrepOnlyRows));
  const csjColdMedianMs = aggregateMetrics(csjBaselineRows.map(r => {
    const q = queries.get(r.queryId)!;
    const delta = timing[q.repo]?.csjColdDeltaBySubdir?.[q.csjSubdir ?? ""];
    if (delta === undefined || !Number.isFinite(delta)) throw new Error("Missing csj cold delta: " + q.id);
    return { ...r, wallMs: r.wallMs + delta };
  })).medianWallMs;
  const ids = new Set(baselines.map(b => b.id));
  const warm: ScoredCandidate[] = [];
  const results = candidates.map(c => {
    if (ids.has(c.id)) throw new Error("Duplicate candidate: " + c.id);
    ids.add(c.id);
    const scored = { id: c.id, designId: c.designId, features: c.features, units: c.units,
      rows: applyTiming(dev, c, timing, "warm") };
    warm.push(scored);
    return screen(scored, aggregateMetrics(applyTiming(dev, c, timing, "cold")), csjBaselineRows, csj, csjColdMedianMs);
  });
  const loroCv = runBatch2bLoroCv(csjBaselineRows, warm);
  const { frontier } = computeParetoFrontier([...baselines, ...results].map(r => r.point));
  type Result = typeof results[number];
  const cheap = (a: Result, b: Result) => a.metrics.meanCostUsd - b.metrics.meanCostUsd || a.id.localeCompare(b.id);
  const widest = (a: Result, b: Result) =>
    b.margin - a.margin || composite(b.metrics) - composite(a.metrics) || cheap(a, b);
  const ranked = [...results].sort((a, b) => a.failedGates - b.failedGates || widest(a, b));
  const passing = ranked.filter(r => r.passesAllGates);
  const top2 = passing.slice(0, 1);
  if (passing.length) {
    const hard = Object.keys(reference.point.hardScores!) as Stratum[];
    const different = (r: Result) => r.designId !== passing[0]!.designId;
    const alternatives = passing.slice(1).sort((a, b) => a.metrics.meanCostUsd - b.metrics.meanCostUsd ||
      Number(different(b)) - Number(different(a)) || widest(a, b));
    const next = alternatives[0] ?? results.filter(r => different(r) && hard.length &&
      hard.every(s => r.point.hardScores![s]! > reference.point.hardScores![s]!)).sort(cheap)[0];
    if (next) top2.push(next);
  }
  const nearMisses: Result[] = [];
  const seen = new Set(passing.map(r => r.designId));
  for (const r of ranked) {
    if (seen.has(r.designId)) continue;
    nearMisses.push(r);
    seen.add(r.designId);
    if (nearMisses.length === 5) break;
  }
  return { gate2Pass: passing.length > 0, passing: passing.length, top2, nearMisses, frontier,
    csj, csjColdMedianMs, baselines, candidates: results, loroCv };
}

export type Batch2bReport = ReturnType<typeof evaluateBatch2b>;

export function renderBatch2bMarkdown(report: Batch2bReport) {
  const { loroCv, csj, csjColdMedianMs } = report;
  const focus = report.gate2Pass ? report.top2 : report.nearMisses;
  const out = [`# Batch 2b · Gate 2: ${report.gate2Pass ? "PASS" : "FAIL"}`, "",
    `${report.passing} of ${report.candidates.length} configurations passed on ${report.csj.queries} dev queries.`,
    "DCS cost and API latency are projections. Wall times include local retrieval and CLI startup.",
    "Cold csj adds the measured lexical cold–warm difference for each search root.", "",
    report.gate2Pass ? "## Selected designs" : "## Nearest misses", ""];
  function table(head: string[], rows: string[][]) {
    for (const row of [head, head.map(() => "---"), ...rows])
      out.push("| " + row.map(cell => cell.replaceAll("|", "\\|")).join(" | ") + " |");
    out.push("");
  }
  const pct = (rate: number) => (100 * rate).toFixed(1) + "%";
  const hits = (s: AggregateMetrics["regionHit1"]) => s.total ? `${s.hits}/${s.total}` : "—";
  const usd = (n: number) => "$" + n.toFixed(7);
  const ms = (n: number) => n.toFixed(1);
  for (const [i, r] of focus.entries()) {
    const role = !report.gate2Pass ? "Miss" : !i ? "Widest margin" :
      r.passesAllGates ? "Cheapest alternative" : "Hard-strata alternative (fails Gate 2)";
    out.push(`- ${role}: **${r.id}** — ${r.failures.join("; ") || "passes all seven gates"}`);
  }
  out.push("", "IDs: L = lexical, U = union, J = Jev 1.14, G = Gemini D2; t = escalation threshold, " +
    "w = definition weight, a = absence threshold.", "");
  const row = (id: string, m: AggregateMetrics, cold = "—") =>
    [id, hits(m.regionHit1), hits(m.fileHit1), hits(m.absenceFlagged), hits(m.falseAbsence),
      usd(m.meanCostUsd), ms(m.medianWallMs), ms(m.p90WallMs), cold];
  table(["Design", "Region@1", "File@1", "Flagged", "False absence", "$/query", "Warm p50 ms", "Warm p90 ms", "Cold p50 ms"],
    [...report.baselines.map(b => row(b.id, b.metrics, b.id === "csj" ? ms(csjColdMedianMs) : "—")),
      ...focus.map(r => row(r.id, r.metrics, ms(r.coldMedianWallMs))), row("LORO pooled", loroCv.heldOutMetrics)]);
  out.push("### Paired results vs csj (Jev 1.13)", "",
    `Region p must be below 0.05. Warm p90 limit: ${ms(1.25 * csj.p90WallMs)} ms. ` +
    "A stratum can lose at most one more query than it wins on either metric.", "");
  const signs = (s: typeof focus[number]["fileSignTest"]) => `${s.wins}/${s.losses}`;
  table(["Design", "Region W/L", "Region p", "File W/L", "File p", "Cold p90 ms", "Cost saving/query"],
    focus.map(r => [r.id, signs(r.regionSignTest), r.regionSignTest.pValue.toPrecision(4), signs(r.fileSignTest),
      r.fileSignTest.pValue.toPrecision(4), ms(r.coldP90WallMs), usd(r.margins.costUsd)]));
  out.push("### By stratum", "");
  table(["Design", "Stratum", "Region@1", "Recall@10", "File@1", "File@3", "MRR", "Flagged", "False absence"],
    [report.baselines[0]!, ...focus].flatMap(r => Object.entries(r.byStratum).map(([name, m]) =>
      [r.id, name, hits(m.regionHit1), hits(m.regionRecall10), hits(m.fileHit1), hits(m.fileHit3),
        m.positiveQueries ? m.fileMrr.toFixed(3) : "—", hits(m.absenceFlagged), hits(m.falseAbsence)])));
  out.push("## Leave-one-repository-out validation", "",
    `Consensus: **${loroCv.consensus}** (${loroCv.votes}/${loroCv.folds.length} folds). ` +
    "Training weights repositories equally. Fallback means no design met training cost, median and absence limits.", "");
  table(["Held out", "Chosen design", "Selection", "Train score", "Test region@1", "Test file@1"],
    loroCv.folds.map(f => [f.heldOutRepo, f.designId, f.feasible ? "Feasible" : "Fallback",
      f.trainScore.toFixed(4), hits(f.heldOutMetrics.regionHit1), hits(f.heldOutMetrics.fileHit1)]));
  out.push(`## Pareto frontier · ${report.frontier.length} configurations`, "",
    "Non-dominated on cost, region@1, file@1 and warm median. Frontier membership alone does not imply a pass.", "");
  table(["Design", "$/query", "Region@1", "File@1", "Warm p50 ms"],
    report.frontier.map(p => [p.id, usd(p.meanCostUsd), pct(p.regionHit1), pct(p.fileHit1), ms(p.medianWallMs)]));
  return out.join("\n") + "\n";
}
