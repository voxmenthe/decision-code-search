import { runPolicy, type DesignConfig, type PolicyOutput } from "../../src/policy.ts";
import type { Batch2bInput, Batch2bReplayOptions, LocalTimingTable } from "./batch2b.ts";
import {
  aggregateByStratum, aggregateMetrics, leaveOneRepoOutSplit, pairedSignTest, scoreRun,
} from "./metrics.ts";
import { selectQueries } from "./registry.ts";
import { computeParetoFrontier, createTableJudgePort, type FrontierPoint } from "./simulate.ts";
import { evidenceFor, type EvidenceByQuery, type JudgmentTable } from "./table.ts";
import type { AggregateMetrics, Registry, ScoredQueryRun, Stratum } from "./types.ts";

const gemini = "gemini-decision-2", jev = "jev-1.14.0";
const families = [
  { family: "DG", model: gemini, ks: [16, 24, 32], budgets: [[3, 6], [4, 8], [4, 10]],
    wide: { maxK: 24, models: [gemini, jev], triggers: [0.15, 0.25, 0.35] } },
  { family: "B", model: jev, ks: [32, 48, 64], budgets: [[4, 8], [5, 10], [6, 12]],
    wide: { maxK: 32, models: [gemini], triggers: [0.15, 0.25] } },
] as const;

export function buildBatch2cDesigns(): DesignConfig[] {
  const designs: DesignConfig[] = [];
  const forms = ["yesno", "score4"] as const;
  for (const { family, model, ks, budgets, wide } of families) {
    for (const k of ks) for (const [topFiles, maxRegions] of budgets) for (const questionForm of forms) {
      const base: DesignConfig = {
        id: `${family}-U${k}-f${topFiles}r${maxRegions}-G-${questionForm}`,
        mode: "two-stage", shortlist: { channel: "union", k },
        route: { model, representation: "compact-card", maxFiles: k, questionForm: model === jev ? "choice16" : "yesno",
          includeKind: false, includeExistence: false },
        verdict: { model: gemini, topFiles, maxRegions, questionForm, includeRole: false, includeExistence: false },
        scoring: { definitionWeight: 0, lexicalBlend: 0.2, semanticWeight: 0.1, routeWeight: 0.7,
          absenceSignal: "verdictDirect", absenceBelow: 0.15, top: 10, maxPerFile: 2 },
      };
      designs.push(base);
      if (k > wide.maxK || maxRegions > 8) continue;
      for (const extra of wide.models) for (const triggerBelow of wide.triggers) {
        designs.push({ ...structuredClone(base), id: `${base.id}/wide${extra === jev ? "J" : "G"}/t${triggerBelow}`,
          escalation: { enabled: true, metric: "verdictDirect", triggerBelow, strategy: "wide-cards",
            maxFiles: 64 - k, maxRegions: 8, model: extra, questionForm: extra === jev ? "choice16" : "yesno" } });
      }
    }
  }
  return designs;
}

function evidenceK({ shortlist, route, escalation }: DesignConfig) {
  return escalation?.enabled ? Math.max(shortlist.k, route!.maxFiles + escalation.maxFiles) : shortlist.k;
}

export function buildBatch2cCollectionDesigns(): DesignConfig[] {
  // The collector loads only shortlist.k. Request the full pool; route.maxFiles still limits round one.
  const designs = buildBatch2cDesigns();
  for (const design of designs) design.shortlist.k = evidenceK(design);
  return designs;
}

export function buildBatch2cLeanDesigns(): DesignConfig[] {
  const designs: DesignConfig[] = [];
  for (const k of [16, 20, 24] as const) {
    for (const [topFiles, maxRegions] of [[2, 4], [3, 4], [3, 5]] as const) {
      for (const questionForm of ["score4", "yesno"] as const) {
        const base: DesignConfig = {
          id: `DG-U${k}-f${topFiles}r${maxRegions}-G-${questionForm}`,
          mode: "two-stage", shortlist: { channel: "union", k },
          route: { model: gemini, representation: "compact-card", maxFiles: k, questionForm: "yesno",
            includeKind: false, includeExistence: false },
          verdict: { model: gemini, topFiles, maxRegions, questionForm, includeRole: false, includeExistence: false },
          scoring: { definitionWeight: 0, lexicalBlend: 0.2, semanticWeight: 0.1, routeWeight: 0.7,
            absenceSignal: "verdictDirect", absenceBelow: 0.05, top: 10, maxPerFile: 2 },
        };
        designs.push(base);
        for (const extra of [jev, gemini] as const) {
          for (const escR of [6, 8] as const) {
            for (const triggerBelow of [0.12, 0.15] as const) {
              designs.push({
                ...structuredClone(base),
                id: `${base.id}/wide${extra === jev ? "J" : "G"}r${escR}/t${triggerBelow}`,
                escalation: {
                  enabled: true, metric: "verdictDirect", triggerBelow, strategy: "wide-cards",
                  maxFiles: 64 - k, maxRegions: escR, model: extra,
                  questionForm: extra === jev ? "choice16" : "yesno",
                },
              });
            }
          }
        }
      }
    }
  }
  return designs;
}

export function buildBatch2cLeanCollectionDesigns(): DesignConfig[] {
  const designs = [...buildBatch2cCollectionDesigns(), ...buildBatch2cLeanDesigns()];
  for (const design of designs) design.shortlist.k = evidenceK(design);
  return designs;
}

export interface Batch2cTrace extends Pick<PolicyOutput, "results" | "verdictDirect" | "escalated"> {
  queryId: string;
  repo: string;
  stratum: Stratum;
  costUsd: number;
  tokens: number;
  apiMs: number;
  pages: number;
}

export interface Batch2cSimulation {
  design: DesignConfig;
  traces: ReadonlyMap<string, Batch2cTrace>;
}

export async function simulateBatch2cDesigns(
  registry: Registry, evidenceByQuery: EvidenceByQuery, table: JudgmentTable, opts: Batch2bReplayOptions,
  designs: readonly DesignConfig[] = buildBatch2cDesigns(),
): Promise<Batch2cSimulation[]> {
  const dev = selectQueries(registry, { split: "dev" });
  if (!dev.length) throw new Error("No dev queries");
  for (const q of dev) table.checkQuery(q);
  const latencyByModel: Batch2bReplayOptions["latencyByModel"] = {};
  const simulations: Batch2cSimulation[] = [];
  for (const design of designs) {
    const { id, route, verdict, escalation, shortlist: { channel } } = design;
    if (channel !== "union" || design.mode !== "two-stage" || !route || !verdict ||
        design.scoring.absenceSignal !== "verdictDirect" || simulations.some(s => s.design.id === id))
      throw new Error("Invalid or duplicate Batch 2c design: " + id);
    for (const [stage, model] of [["route", route.model], ["verdict", verdict.model],
      ["route", escalation?.model]] as const) {
      if (!model) continue;
      const curve = opts.latencyByModel[model];
      const representation = stage === "route" ? "compact-card" : "region";
      const rate = [model + ":" + representation, model + ":" + stage, stage, model, "default"]
        .map(key => opts.bytesPerToken[key]).find(value => value !== undefined);
      if (!curve || rate === undefined || !Number.isFinite(rate) || rate <= 0)
        throw new Error(`Missing calibration: ${model} ${stage}`);
      latencyByModel[model] = { ...curve, msPerQuestion: Math.max(0, curve.msPerQuestion) };
    }
    const traces = new Map<string, Batch2cTrace>();
    const k = evidenceK(design);
    for (const q of dev) {
      const evidence = evidenceFor(evidenceByQuery, q, channel, k);
      const judge = createTableJudgePort(table, q.id, { ...opts, mode: "projected", latencyByModel });
      const { output, receipts } = await runPolicy(design, q.query, evidence, judge);
      traces.set(q.id, { queryId: q.id, repo: q.repo, stratum: q.stratum, results: output.results,
        verdictDirect: output.verdictDirect, escalated: output.escalated, pages: receipts.length,
        costUsd: receipts.reduce((sum, r) => sum + r.costUsd, 0),
        tokens: receipts.reduce((sum, r) => sum + r.usage.inputTokens, 0),
        apiMs: receipts.reduce((sum, r) => sum + r.latencyMs, 0) });
    }
    simulations.push({ design, traces });
  }
  return simulations;
}

type ParallelTiming = Record<string, { warmMs: number; coldMs: number }>;

export function parallelLocalTiming(timing: LocalTimingTable, measured: Partial<ParallelTiming> = {}): ParallelTiming {
  return Object.fromEntries(Object.entries(timing).map(([repo, t]) => {
    const residual = t.dcsCliResidualMs;
    const local = measured[repo] ?? {
      warmMs: residual + Math.max(t.dcsLexicalWarmMs - residual, t.dcsSgrepWarmMs),
      coldMs: residual + Math.max(t.dcsLexicalColdMs - residual, t.dcsSgrepColdMs),
    };
    if (t.repo !== repo || ![local.warmMs, local.coldMs].every(ms => Number.isFinite(ms) && ms >= 0))
      throw new Error("Invalid parallel timing: " + repo);
    return [repo, local];
  }));
}

export interface Batch2cInput extends Omit<Batch2bInput, "candidates"> {
  simulations: readonly Batch2cSimulation[];
  parallelTiming?: Partial<ParallelTiming>;
}

type Rows = readonly ScoredQueryRun[];
type ScoredDesign = { design: DesignConfig; rows: Rows };

function trainingGates(m: AggregateMetrics, csj: AggregateMetrics) {
  return {
    passAbsence: m.absenceFlagged.hits >= csj.absenceFlagged.hits - 1 &&
      m.falseAbsence.hits <= csj.falseAbsence.hits + 1,
    passCost30: m.meanCostUsd <= 0.70 * csj.meanCostUsd,
    passWarmP50_150: m.medianWallMs <= 1.50 * csj.medianWallMs,
  };
}

function simpler(a: DesignConfig, b: DesignConfig) {
  const units = (d: DesignConfig) => d.route!.maxFiles + d.verdict!.maxRegions;
  return Number(!!a.escalation?.enabled) - Number(!!b.escalation?.enabled) ||
    units(a) - units(b) || a.id.localeCompare(b.id);
}

function loro(baseline: Rows, candidates: ScoredDesign[]) {
  const splits = leaveOneRepoOutSplit(baseline);
  if (splits.length < 2) throw new Error("LORO requires multiple dev repositories");
  const heldOut: ScoredQueryRun[] = [];
  const votes = new Map<string, number>();
  const folds = splits.map(({ heldOutRepo, train }) => {
    const csj = aggregateMetrics(train);
    if (!(csj.meanCostUsd > 0)) throw new Error("Missing positive training cost for csj");
    const feasible = candidates.flatMap(({ design, rows }) => {
      const m = aggregateMetrics(rows.filter(r => r.repo !== heldOutRepo));
      if (!Object.values(trainingGates(m, csj)).every(Boolean)) return [];
      const score = 0.55 * m.regionHit1.rate + 0.30 * m.fileHit1.rate +
        0.10 * (m.absenceFlagged.rate - m.falseAbsence.rate) + 0.05 * (1 - m.meanCostUsd / csj.meanCostUsd);
      return [{ design, rows, score }];
    });
    const winner = feasible.sort((a, b) => b.score - a.score || simpler(a.design, b.design))[0];
    if (!winner) return { heldOutRepo, feasible: false, designId: null, trainScore: null, heldOutMetrics: null };
    const test = winner.rows.filter(r => r.repo === heldOutRepo);
    heldOut.push(...test);
    const designId = winner.design.id;
    votes.set(designId, (votes.get(designId) ?? 0) + 1);
    return { heldOutRepo, feasible: true, designId, trainScore: winner.score, heldOutMetrics: aggregateMetrics(test) };
  });
  const consensus = [...votes].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0];
  return { folds, consensus: consensus?.[0] ?? null, votes: consensus?.[1] ?? 0,
    heldOutMetrics: folds.every(f => f.feasible) ? aggregateMetrics(heldOut) : null };
}

export function evaluateBatch2c(input: Batch2cInput) {
  const { registry, csjBaselineRows, csj114Rows, sgrepOnlyRows, timing, simulations } = input;
  const dev = selectQueries(registry, { split: "dev" });
  const queries = new Map(dev.map(q => [q.id, q]));
  const matched = new Set(dev.filter(q => q.repo !== "cpython" && !q.csjSubdir).map(q => q.id));
  if (!matched.size || !simulations.length) throw new Error("Expected whole-repo dev queries and simulations");
  const local = parallelLocalTiming(timing, input.parallelTiming);
  function summarize(id: string, rows: Rows, baseline = false) {
    const metrics = aggregateMetrics(rows);
    const point: FrontierPoint = { id, baseline, meanCostUsd: metrics.meanCostUsd, medianWallMs: metrics.medianWallMs,
      regionHit1: metrics.regionHit1.rate, fileHit1: metrics.fileHit1.rate };
    const warmP90MatchedMs = aggregateMetrics(rows.filter(r => matched.has(r.queryId))).p90WallMs;
    return { id, metrics, byStratum: aggregateByStratum(rows), point, warmP90MatchedMs };
  }
  function baseline(id: string, rows: Rows) {
    for (const r of rows) {
      const q = queries.get(r.queryId);
      if (!q || q.repo !== r.repo || q.stratum !== r.stratum || r.error !== undefined ||
          (q.gold.kind === "negative") !== r.isNegative || ![r.costUsd, r.wallMs].every(v => Number.isFinite(v) && v >= 0))
        throw new Error(`Invalid ${id} dev row: ${r.queryId}`);
    }
    const result = summarize(id, rows, true);
    if (result.metrics.queries !== dev.length) throw new Error("Incomplete dev baseline: " + id);
    return result;
  }
  const reference = baseline("csj", csjBaselineRows);
  const baselines = [reference];
  if (csj114Rows) baselines.push(baseline("csj-jev-1.14.0", csj114Rows));
  if (sgrepOnlyRows) baselines.push(baseline("sgrep-only", sgrepOnlyRows));
  const { metrics: csj, warmP90MatchedMs: csjNonCpythonP90 } = reference;
  const csjColdMedianMs = aggregateMetrics(csjBaselineRows.map(r => {
    const q = queries.get(r.queryId)!;
    const delta = timing[q.repo]?.csjColdDeltaBySubdir?.[q.csjSubdir ?? ""];
    if (delta === undefined || !Number.isFinite(delta)) throw new Error("Missing csj cold delta: " + q.id);
    return { ...r, wallMs: r.wallMs + delta };
  })).medianWallMs;

  const ids = new Set(baselines.map(b => b.id));
  const scored: ScoredDesign[] = [];
  const sweeps = simulations.map(({ design, traces }) => {
    const designId = design.id;
    if (ids.has(designId)) throw new Error("Duplicate design: " + designId);
    ids.add(designId);
    const runs = dev.map(q => {
      const t = traces.get(q.id);
      if (!t || t.queryId !== q.id || t.repo !== q.repo || t.stratum !== q.stratum)
        throw new Error(`Missing or mismatched dev trace: ${designId}/${q.id}`);
      if (![t.apiMs, t.costUsd, t.verdictDirect].every(n => Number.isFinite(n) && n >= 0) || t.verdictDirect > 1 ||
          ![t.tokens, t.pages].every(n => Number.isSafeInteger(n) && n >= 0))
        throw new Error(`Invalid projected usage or probability: ${designId}/${q.id}`);
      const { warmMs, coldMs } = local[q.repo]!;
      const row = scoreRun(q, { queryId: q.id, arm: designId, repeat: 0, results: t.results,
        absent: t.verdictDirect < design.scoring.absenceBelow, inputTokens: t.tokens, requests: t.pages,
        costUsd: t.costUsd, wallMs: warmMs + t.apiMs });
      return { ...row, verdictDirect: t.verdictDirect, escalated: t.escalated, coldMs: coldMs + t.apiMs };
    });
    const regionSignTest = pairedSignTest(csjBaselineRows, runs, "regionHit1");
    const fileSignTest = pairedSignTest(csjBaselineRows, runs, "fileHit1");
    const coldMedianWallMs = aggregateMetrics(runs.map(r => ({ ...r, wallMs: r.coldMs }))).medianWallMs;
    const escalationRate = runs.filter(r => r.escalated).length / runs.length;
    return [0.05, 0.10, 0.15, 0.20, 0.25].map(absenceBelow => {
      const id = `${designId}/a${absenceBelow}`;
      const variant = { ...design, id, scoring: { ...design.scoring, absenceBelow } };
      const rows = runs.map(r => ({ ...r, absentFlagged: r.verdictDirect < absenceBelow }));
      scored.push({ design: variant, rows });
      const summary = summarize(id, rows);
      const gates = {
        ...trainingGates(summary.metrics, csj),
        passRegionSign: regionSignTest.pValue < 0.05,
        passNoStratumRegression: regionSignTest.noRegression && fileSignTest.noRegression,
        passWarmP90Matched_150: summary.warmP90MatchedMs <= 1.50 * csjNonCpythonP90,
        passColdP50_150: coldMedianWallMs <= 1.50 * csjColdMedianMs,
      };
      const failures = Object.entries(gates).filter(([, pass]) => !pass).map(([gate]) => gate);
      return { ...summary, designId, design: variant, absenceBelow, coldMedianWallMs, escalationRate,
        regionSignTest, fileSignTest, ...gates, passCostStrict: summary.metrics.meanCostUsd < csj.meanCostUsd,
        failures, passesUserBar: failures.length === 0 };
    });
  });
  const candidates = sweeps.flat();
  type Candidate = typeof candidates[number];
  // Thresholds share all four frontier coordinates. Keep one representative per policy.
  const absence = (c: Candidate) => c.metrics.absenceFlagged.rate - c.metrics.falseAbsence.rate;
  const representatives = sweeps.map(grid => grid.sort((a, b) =>
    Number(b.passAbsence) - Number(a.passAbsence) || absence(b) - absence(a))[0]!);
  const { frontier } = computeParetoFrontier([...baselines, ...representatives].map(r => r.point));
  const passing = representatives.filter(c => c.passesUserBar);
  const cheap = (a: Candidate, b: Candidate) =>
    a.metrics.meanCostUsd - b.metrics.meanCostUsd || simpler(a.design, b.design);
  const top2: Candidate[] = [];
  if (passing.length) {
    // Anchor each one-query tolerance to the best count, not a chain of pairwise ties.
    const regions = Math.max(...passing.map(c => c.metrics.regionHit1.hits));
    const leaders = passing.filter(c => c.metrics.regionHit1.hits >= regions - 1);
    const files = Math.max(...leaders.map(c => c.metrics.fileHit1.hits));
    const best = leaders.filter(c => c.metrics.fileHit1.hits >= files - 1).sort(cheap)[0]!;
    top2.push(best);
    const second = passing.filter(c => c !== best).sort(cheap)[0];
    if (second) top2.push(second);
  }
  const nearMisses = representatives.filter(c => !c.passesUserBar).sort((a, b) =>
    a.failures.length - b.failures.length || b.metrics.regionHit1.hits - a.metrics.regionHit1.hits || cheap(a, b)).slice(0, 3);
  return { csj, csjColdMedianMs, csjNonCpythonP90, baselines, candidates, frontier, top2, nearMisses,
    passing: candidates.filter(c => c.passesUserBar).length, passingDesigns: passing.length,
    loroCv: loro(csjBaselineRows, scored) };
}

export type Batch2cReport = ReturnType<typeof evaluateBatch2c>;

export function renderBatch2cMarkdown(report: Batch2cReport) {
  const { csj, baselines, top2, nearMisses, loroCv, frontier } = report;
  const out = ["# Batch 2c · Accuracy, cost and parallel latency", "",
    `${report.passing} of ${report.candidates.length} configurations (${report.passingDesigns} distinct designs) passed on ${csj.queries} dev queries.`,
    "Reference: live csj 1.2.0 (jev-1.13.0). DCS costs and API times are projected; local time overlaps index loading and sgrep.",
    "Warm p90 compares only matching non-CPython whole-repo queries. Cold csj adds the measured delta for each search root.", "",
    "Pass: one-sided paired region@1 p < 0.05, no stratum with losses exceeding wins by more than one on region@1 or file@1,",
    "at most one fewer absence flagged and one more false absence, ≥30% cheaper, and all three latency measures ≤1.5× csj.", "",
    "## Batch 3 finalists", ""];
  function table(head: string[], rows: string[][]) {
    for (const row of [head, head.map(() => "---"), ...rows])
      out.push("| " + row.map(cell => cell.replaceAll("|", "\\|")).join(" | ") + " |");
    out.push("");
  }
  const hits = (h: AggregateMetrics["regionHit1"]) => h.total ? `${h.hits}/${h.total}` : "—";
  const ms = (t: number) => t.toFixed(1);
  const usd = (n: number) => "$" + n.toFixed(7);
  const pct = (rate: number) => (100 * rate).toFixed(1) + "%";
  const focus = top2.length ? top2 : nearMisses;
  const gateNames: Record<string, string> = {
    passRegionSign: "region sign test", passNoStratumRegression: "stratum regression", passAbsence: "absence",
    passCost30: "cost", passWarmP50_150: "warm p50", passWarmP90Matched_150: "matched warm p90", passColdP50_150: "cold p50",
  };
  if (!top2.length) out.push("No design passed all seven gates. Showing nearest misses, not finalists.", "");
  for (const [i, c] of focus.entries()) {
    const role = !c.passesUserBar ? "Missed " + c.failures.map(g => gateNames[g]).join(", ")
      : i === 0 ? "Accuracy leader (one-query tolerance)" : "Cheapest distinct alternative";
    const { wins, losses, pValue } = c.regionSignTest;
    out.push(`- ${role}: **${c.id}** · region@1 ${wins}W/${losses}L, p=${pValue.toPrecision(3)}`);
  }
  out.push("", "DG = Gemini route, B = Jev 1.14 route; both use Gemini verdicts. wideG/J = escalation route, t = trigger, a = absence threshold.", "");
  const row = (id: string, m: AggregateMetrics, matched = "—", cold = "—", escalation = "—") =>
    [id, hits(m.regionHit1), hits(m.fileHit1), hits(m.absenceFlagged), hits(m.falseAbsence),
      usd(m.meanCostUsd), ms(m.medianWallMs), matched, cold, escalation];
  table(["Design", "Region@1", "File@1", "Flagged", "False absence", "$/query", "Warm p50 ms",
    "Matched p90 ms", "Cold p50 ms", "Escalated"], [
    ...baselines.map(b => row(b.id, b.metrics, ms(b.warmP90MatchedMs), b.id === "csj" ? ms(report.csjColdMedianMs) : "—")),
    ...focus.map(c => row(c.id, c.metrics, ms(c.warmP90MatchedMs), ms(c.coldMedianWallMs), pct(c.escalationRate))),
    ...(loroCv.heldOutMetrics ? [row("LORO pooled", loroCv.heldOutMetrics)] : []),
  ]);
  out.push("### By stratum", "");
  table(["Design", "Stratum", "Region@1", "Recall@10", "File@1", "File@3", "MRR", "Flagged", "False absence"],
    [baselines[0]!, ...focus].flatMap(c => Object.entries(c.byStratum).map(([s, m]) => [
      c.id, s, hits(m.regionHit1), hits(m.regionRecall10), hits(m.fileHit1), hits(m.fileHit3),
      m.positiveQueries ? m.fileMrr.toFixed(3) : "—", hits(m.absenceFlagged), hits(m.falseAbsence),
    ])));
  out.push("## Leave-one-repository-out validation", "",
    "Training limits: ≤70% of csj cost, ≤150% of warm p50, absence counts no worse by more than one.",
    "Score: 55% region@1, 30% file@1, 10% flagged minus false absence rates, 5% relative savings.", "");
  if (loroCv.consensus)
    out.push(`Most frequent selection: **${loroCv.consensus}** (${loroCv.votes}/${loroCv.folds.length} folds).`, "");
  if (!loroCv.heldOutMetrics) out.push("No pooled score: at least one fold had no feasible configuration.", "");
  table(["Held out", "Chosen configuration", "Train score", "Test region@1", "Test file@1", "Test $/query"],
    loroCv.folds.map(f => [f.heldOutRepo, f.designId ?? "None feasible", f.trainScore?.toFixed(4) ?? "—",
      ...(f.heldOutMetrics ? [hits(f.heldOutMetrics.regionHit1), hits(f.heldOutMetrics.fileHit1),
        usd(f.heldOutMetrics.meanCostUsd)] : ["—", "—", "—"])]));
  out.push("## Pareto frontier", "",
    "Non-dominated on region@1, file@1, cost and warm median. Frontier membership does not imply a pass.", "");
  const best = [...frontier].sort((a, b) => b.regionHit1 - a.regionHit1 || b.fileHit1 - a.fileHit1);
  const points = [...new Set([...best.slice(0, 5), ...frontier.slice(0, 3),
    ...[...frontier].sort((a, b) => a.medianWallMs - b.medianWallMs).slice(0, 2)])];
  table(["Design", "Region@1", "File@1", "$/query", "Warm p50 ms"],
    points.map(p => [p.id, pct(p.regionHit1), pct(p.fileHit1), usd(p.meanCostUsd), ms(p.medianWallMs)]));
  return out.join("\n") + "\n";
}
