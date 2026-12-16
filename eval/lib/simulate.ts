import {
  MODEL_PRICING, computeUsageCostUsd, type Answer, type JudgePort, type ModelPin, type RequestReceipt,
} from "../../src/judge.ts";
import { prepareRequest } from "../../src/providers/index.ts";
import { fitLatency, type LatencyModel } from "./calibration.ts";
import { runPolicy, type DesignConfig } from "../../src/policy.ts";
import { evidenceFor, requestCells, type EvidenceByQuery, type JudgmentTable } from "./table.ts";
import { aggregateByStratum, aggregateMetrics, leaveOneRepoOutSplit, scoreRun } from "./metrics.ts";
import { selectQueries } from "./registry.ts";
import type { AggregateMetrics, Registry, ScoredQueryRun, Stratum } from "./types.ts";

export interface ReplayOptions {
  mode: "exact" | "projected";
  stateRegime?: string;
  sampleId?: number;
  latencyModel?: LatencyModel;
  latencyByModel?: Partial<Record<ModelPin, LatencyModel>>;
  bytesPerToken?: Partial<Record<string, number>>;
}

export interface MissingCell {
  queryId: string;
  model: ModelPin;
  stage: string;
  stateRegime: string;
  sampleId: number;
  requestHash: string;
  questionId: string;
}

export class MissingJudgmentError extends Error {
  override name = "MissingJudgmentError";
  readonly cells: readonly MissingCell[];

  constructor(cells: readonly MissingCell[]) {
    super(`Missing ${cells.length} judgment(s): ${JSON.stringify(cells[0])}`);
    this.cells = cells;
  }
}

function tableLatencies(table: JudgmentTable) {
  const byModel = new Map<ModelPin, RequestReceipt[]>();
  for (const r of table.receipts()) {
    const group = byModel.get(r.requestedModel) ?? [];
    group.push(r);
    byModel.set(r.requestedModel, group);
  }
  const curves: ReplayOptions["latencyByModel"] = {};
  for (const [model, group] of byModel) {
    const fit = fitLatency(group);
    if (fit) curves[model] = fit;
  }
  return curves;
}

export function createTableJudgePort(table: JudgmentTable, queryId: string, opts: ReplayOptions) {
  let inferred: ReplayOptions["latencyByModel"];
  const missingCells: MissingCell[] = [];
  const modeled: RequestReceipt[] = [];
  const coverage = { pages: 0, exactPages: 0, questions: 0, exactQuestions: 0 };
  const judge: JudgePort = async (request, signal) => {
    signal?.throwIfAborted();
    const sampleId = opts.sampleId ?? request.sampleId ?? 0;
    const stateRegime = opts.stateRegime ?? "default";
    const { stage, model } = request;
    const cells = requestCells(queryId, { ...request, sampleId }, stateRegime);
    const rates = opts.bytesPerToken;
    const representation = stage?.endsWith("verdict") ? "region" :
      stage === "map" || request.questions[0]?.id.startsWith("map:") ? "def-map" :
      request.state.cacheablePrefix ? "static-card" : "compact-card";
    const base = representation === "region" ? "verdict" : "route";
    const rate = rates?.[model + ":" + representation] ?? rates?.[model + ":" + stage] ??
      rates?.[stage ?? ""] ?? rates?.[model + ":" + base] ?? rates?.[base];
    const plan = prepareRequest(request, {
      calibratedBytesPerToken: rate === undefined ? rates : { default: rate },
    });
    if (plan.infeasibleReason) throw new Error(plan.infeasibleReason);
    const receipts: RequestReceipt[] = [];
    const answers = new Map<string, Answer>();
    const missing: MissingCell[] = [];
    for (const page of plan.pages) {
      const exact = table.replay(page, sampleId);
      coverage.pages++;
      coverage.questions += page.questions.length;
      if (exact) {
        coverage.exactPages++;
        coverage.exactQuestions += page.questions.length;
      }
      for (const q of page.questions) {
        const cell = cells.get(q.id)!;
        const row = opts.mode === "projected" ? table.projected(cell) : undefined;
        const answer = opts.mode === "exact" ? exact?.answers.get(q.id) :
          row?.queryDigest === cell.queryDigest ? row.answer : undefined;
        if (answer?.kind === q.kind) answers.set(q.id, answer);
        else missing.push({ queryId, model, stage: cell.stage, stateRegime, sampleId,
          requestHash: page.requestHash, questionId: q.id });
      }
      if (missing.length) continue;
      const usage = { inputTokens: page.estimatedTokens, outputTokens: 0 };
      const curve = opts.latencyByModel?.[model] ?? opts.latencyModel ??
        (inferred ??= tableLatencies(table))[model];
      const latencyMs = curve ? Math.max(0, curve.interceptMs + curve.msPerToken * usage.inputTokens +
        curve.msPerQuestion * page.questions.length) : exact?.receipts[0]?.latencyMs;
      if (latencyMs === undefined || !Number.isFinite(latencyMs)) throw new Error("Missing latency curve: " + model);
      const simulated: RequestReceipt = {
        stage, requestedModel: model, reportedModel: model, sampleId, provider: page.provider,
        requestHash: page.requestHash, endpoint: page.endpoint, questionCount: page.questions.length,
        cacheHit: false, bodyBytes: page.bodyBytes, estimatedTokens: page.estimatedTokens,
        upperBoundTokens: page.upperBoundTokens, usage, costUsd: computeUsageCostUsd(model, usage), latencyMs,
        longContext: page.headers["TypeSafe-Danger-Zone-Long-Context"] === "true" ||
          usage.inputTokens > (MODEL_PRICING[model].longContextThresholdTokens ?? Infinity),
      };
      modeled.push(simulated);
      receipts.push(opts.mode === "exact" ? exact!.receipts[0]! : simulated);
    }
    if (missing.length) {
      missingCells.push(...missing);
      throw new MissingJudgmentError(missing);
    }
    return { answers, receipts };
  };
  return Object.assign(judge, { coverage, missingCells, modeled });
}

interface SimulationOptions extends Partial<ReplayOptions> {
  stateRegimeByDesign?: Readonly<Record<string, string>>;
}

export interface FrontierPoint {
  id: string;
  meanCostUsd: number;
  regionHit1: number;
  fileHit1: number;
  medianWallMs: number;
  hardScores?: Partial<Record<Stratum, number>>;
  baseline?: boolean;
}

function relevance(metrics: AggregateMetrics) {
  const scores = [];
  if (metrics.positiveQueries) scores.push(metrics.fileHit1.rate);
  if (metrics.regionQueries) scores.push(metrics.regionHit1.rate);
  if (metrics.negativeQueries) scores.push(metrics.absenceFlagged.rate);
  if (!scores.length) throw new Error("No scored queries");
  return scores.reduce((n, v) => n + v, 0) / scores.length;
}

function frontierPoint(id: string, metrics: AggregateMetrics, strata: ReturnType<typeof aggregateByStratum>): FrontierPoint {
  const hardScores: FrontierPoint["hardScores"] = {};
  for (const name of ["csj-misses", "wording-mismatch", "scale", "agent-tasks"] as const) {
    const group = strata[name];
    if (group) hardScores[name] = relevance(group);
  }
  return { id, meanCostUsd: metrics.meanCostUsd, medianWallMs: metrics.medianWallMs,
    fileHit1: metrics.fileHit1.rate, regionHit1: metrics.regionHit1.rate, hardScores };
}

export async function simulateDesigns(
  registry: Registry, evidenceByQuery: EvidenceByQuery, table: JudgmentTable,
  designs: readonly DesignConfig[], opts: SimulationOptions = {},
) {
  const dev = selectQueries(registry, { split: "dev" });
  if (!dev.length) throw new Error("No dev queries");
  for (const q of dev) table.checkQuery(q);
  const latencyByModel = { ...(opts.latencyModel ? {} : tableLatencies(table)), ...opts.latencyByModel };
  const results = [];
  for (const design of designs) {
    const rows: ScoredQueryRun[] = [];
    const missingCells: MissingCell[] = [];
    const coverage = { queries: dev.length, complete: 0, exactQueries: 0, pages: 0, exactPages: 0,
      questions: 0, exactQuestions: 0 };
    for (const q of dev) {
      const local = evidenceFor(evidenceByQuery, q, design.shortlist.channel, design.shortlist.k);
      const judge = createTableJudgePort(table, q.id, {
        mode: "projected", ...opts, latencyByModel,
        stateRegime: opts.stateRegimeByDesign?.[design.id] ?? opts.stateRegime,
      });
      try {
        const { output } = await runPolicy(design, q.query, local, judge);
        const pages = judge.modeled;
        rows.push(scoreRun(q, {
          queryId: q.id, arm: design.id, repeat: opts.sampleId ?? 0, results: output.results, absent: output.absent,
          inputTokens: pages.reduce((n, r) => n + r.usage.inputTokens, 0),
          costUsd: pages.reduce((n, r) => n + r.costUsd, 0), requests: pages.length,
          wallMs: pages.reduce((n, r) => n + r.latencyMs, 0),
        }));
        coverage.complete++;
        if (judge.coverage.exactPages === judge.coverage.pages) coverage.exactQueries++;
      } catch (error) {
        if (!(error instanceof MissingJudgmentError)) throw error;
        missingCells.push(...error.cells);
      }
      for (const key of ["pages", "exactPages", "questions", "exactQuestions"] as const)
        coverage[key] += judge.coverage[key];
    }
    const metrics = aggregateMetrics(rows);
    const byStratum = aggregateByStratum(rows);
    const point = missingCells.length ? null : frontierPoint(design.id, metrics, byStratum);
    results.push({ design, rows, metrics, byStratum, coverage, missingCells, point });
  }
  return results;
}

interface SweepOptions extends SimulationOptions {
  score?: (metrics: AggregateMetrics) => number;
  tieTolerance?: number;
}

function simpler(a: DesignConfig, b: DesignConfig) {
  const features = (d: DesignConfig) => [
    d.escalation?.enabled, d.route, d.verdict, d.route?.includeKind, d.route?.includeExistence,
    d.verdict?.includeRole, d.verdict?.includeExistence, d.scoring.definitionWeight, d.scoring.semanticWeight,
    d.scoring.lexicalBlend,
  ].filter(Boolean).length;
  const units = (d: DesignConfig) => (d.route?.maxFiles ?? 0) + (d.verdict?.maxRegions ?? 0);
  return features(a) - features(b) || units(a) - units(b) || a.shortlist.k - b.shortlist.k ||
    a.id.localeCompare(b.id);
}

export async function sweepPolicyGridLoroCv(
  registry: Registry, evidenceByQuery: EvidenceByQuery, table: JudgmentTable,
  grid: readonly DesignConfig[], opts: SweepOptions = {},
) {
  const score = opts.score ?? relevance;
  const tolerance = opts.tieTolerance ?? 0;
  const dev = selectQueries(registry, { split: "dev" });
  const splits = leaveOneRepoOutSplit(dev);
  if (splits.length < 2 || !grid.length || !Number.isFinite(tolerance) || tolerance < 0)
    throw new Error("LORO needs multiple dev repositories, a grid and nonnegative tie tolerance");
  const results = await simulateDesigns(registry, evidenceByQuery, table, grid, opts);

  // Reuse the per-query runs. Neither test scores nor test coverage decide eligibility.
  function choose(train: readonly { id: string }[], balanceRepos: boolean) {
    const ids = new Set(train.map(q => q.id));
    const candidates = results.flatMap(result => {
      const rows = result.rows.filter(r => ids.has(r.queryId));
      if (rows.length !== train.length) return [];
      // One large repository should not outvote every other training repository.
      const repos = new Set(rows.map(r => r.repo));
      const value = balanceRepos ? [...repos].reduce((total, repo) =>
        total + score(aggregateMetrics(rows.filter(r => r.repo === repo))), 0) / repos.size :
        score(aggregateMetrics(rows));
      if (!Number.isFinite(value)) throw new Error("Nonfinite selection score");
      return [{ result, value }];
    });
    const best = candidates.reduce((max, c) => Math.max(max, c.value), -Infinity);
    return candidates.filter(c => c.value >= best - tolerance)
      .sort((a, b) => simpler(a.result.design, b.result.design))[0];
  }

  const heldOut: ScoredQueryRun[] = [];
  const votes = new Map<DesignConfig, number>();
  const folds = splits.map(({ heldOutRepo, train, test }) => {
    const winner = choose(train, true);
    if (!winner) {
      const ids = new Set(train.map(q => q.id));
      throw new MissingJudgmentError(results.flatMap(r => r.missingCells.filter(c => ids.has(c.queryId))));
    }
    const { design, rows, missingCells } = winner.result;
    votes.set(design, (votes.get(design) ?? 0) + 1);
    const evaluated = rows.filter(r => r.repo === heldOutRepo);
    heldOut.push(...evaluated);
    return { heldOutRepo, designId: design.id, trainScore: winner.value,
      heldOutScore: evaluated.length === test.length ? score(aggregateMetrics(evaluated)) : null,
      missingCells: missingCells.filter(c => test.some(q => q.id === c.queryId)) };
  });
  const full = choose(dev, false);
  const consensus = [...votes].sort(([a, x], [b, y]) => y - x || simpler(a, b))[0]![0];
  return {
    configurationsEvaluated: results.length, results, folds, consensus,
    heldOutScore: heldOut.length === dev.length ? score(aggregateMetrics(heldOut)) : null,
    fullDevScore: full?.value ?? null, fullDevWinner: full?.result.design ?? null,
  };
}

function improvements(point: FrontierPoint, baseline: FrontierPoint) {
  return [baseline.meanCostUsd - point.meanCostUsd, point.regionHit1 - baseline.regionHit1,
    point.fileHit1 - baseline.fileHit1, baseline.medianWallMs - point.medianWallMs] as const;
}

export function computeParetoFrontier(points: readonly FrontierPoint[]) {
  for (const p of points) {
    if (![p.meanCostUsd, p.medianWallMs, p.fileHit1, p.regionHit1].every(x => Number.isFinite(x) && x >= 0) ||
        p.fileHit1 > 1 || p.regionHit1 > 1)
      throw new Error("Invalid frontier point: " + p.id);
  }
  const cheaper = (a: FrontierPoint, b: FrontierPoint) =>
    a.meanCostUsd - b.meanCostUsd || a.medianWallMs - b.medianWallMs || a.id.localeCompare(b.id);
  const frontier = points.filter(p => !points.some(other => {
    const gains = improvements(other, p);
    return gains.every(g => g >= 0) && gains.some(g => g > 0);
  })).sort(cheaper);
  const csj = points.find(p => p.id === "csj");
  let widestMargin: FrontierPoint | undefined, cheapestHard: FrontierPoint | undefined;
  if (csj) {
    const eligible = frontier.filter(p => p !== csj && !p.baseline);
    const hard = Object.keys(csj.hardScores ?? {}) as Stratum[];
    let widest = 0;
    for (const p of eligible) {
      // Maximize the weakest gain: relative savings for dollars/ms and absolute hit-rate gains.
      const [cost, region, file, time] = improvements(p, csj);
      const margin = cost > 0 && time > 0 ?
        Math.min(cost / csj.meanCostUsd, region, file, time / csj.medianWallMs) : 0;
      if (margin > widest) {
        widest = margin;
        widestMargin = p;
      }
      if (hard.length && hard.every(s => (p.hardScores?.[s] ?? -Infinity) > csj.hardScores![s]!))
        cheapestHard ??= p;
    }
  }
  const candidates = [...new Set([widestMargin, cheapestHard].filter(p => p !== undefined))];
  return { frontier, widestMargin, cheapestHard, candidates };
}
