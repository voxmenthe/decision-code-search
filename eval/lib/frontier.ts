/**
 * Four-axis frontier experiments (eval/LEDGER.md, Frontier 1–4).
 *
 * `traceDesign` drives the product's own policy core with a caching judge port,
 * so a design variant pays only for requests no earlier run has sent. Each row
 * keeps per-request stage anatomy and the routed file order, which the live
 * search result does not expose.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { JudgePort, JudgeRequest, ModelPin } from "../../src/judge.ts";
import { presetDesign, runPolicy, type DesignConfig, type LocalEvidence } from "../../src/policy.ts";
import { VERSION } from "../../src/search.ts";
import { aggregateByStratum, aggregateMetrics, pairedSignTest, scoreRun } from "./metrics.ts";
import type { RankedSpan, RegistryQuery, ScoredQueryRun } from "./types.ts";

export interface StageRecord {
  stage: string;
  model: ModelPin;
  inputTokens: number;
  questions: number;
  stateChars: number;
  questionChars: number;
  latencyMs: number;
  cacheHit: boolean;
  costUsd: number;
}

export interface TraceRow {
  queryId: string;
  arm: string;
  digest: string;
  results: RankedSpan[];
  absent: boolean;
  answerExists: number;
  escalated: boolean;
  verdictDirect: number;
  routeMax: number;
  costUsd: number;
  inputTokens: number;
  requests: number;
  apiMs: number;
  routed: string[];
  shortlist: string[];
  candidates: { path: string; start: number; end: number; relevance: number; direct: number; score: number; sources: readonly string[] }[];
  stages: StageRecord[];
}

const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The shortlist size `search()` builds for a design; traces must match it exactly. */
export function shortlistSize(design: DesignConfig): number {
  const extra = design.escalation;
  return extra?.enabled && extra.strategy === "wide-cards"
    ? Math.max(design.shortlist.k, (design.route?.maxFiles ?? 0) + extra.maxFiles)
    : design.shortlist.k;
}

function cachedLatency(workDir: string, requestHash: string, sampleId: number): number {
  const file = path.join(workDir, "cache/requests", `${requestHash}.s${sampleId}.json`);
  const ms = JSON.parse(readFileSync(file, "utf8"))?.latencyMs;
  if (!Number.isFinite(ms) || ms <= 0) throw new Error("Invalid cached latencyMs: " + file);
  return ms;
}

function textChars(request: JudgeRequest) {
  const stateChars = request.state.units.reduce((n, u) => n + u.text.length, 0) + request.state.query.length;
  const questionChars = request.questions.reduce((n, q) => n + q.instructions.length +
    (q.kind === "choice" ? q.options.reduce((m, o) => m + o.text.length + o.key.length, 0)
      : q.kind === "score" ? q.levels.reduce((m, l) => m + l.length, 0) : 0), 0);
  return { stateChars, questionChars };
}

function readTraces(file: string) {
  const rows = new Map<string, TraceRow>();
  if (!existsSync(file)) return rows;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    const row: TraceRow = JSON.parse(line);
    rows.set(row.queryId, row);
  }
  return rows;
}

export async function traceDesign(input: {
  queries: readonly RegistryQuery[];
  evidence: (query: RegistryQuery, channel: DesignConfig["shortlist"]["channel"], k: number) => LocalEvidence | Promise<LocalEvidence>;
  design: DesignConfig;
  judge: JudgePort;
  workDir: string;
  outPath: string;
  onRow?: (row: TraceRow, done: number) => void;
}): Promise<TraceRow[]> {
  const { queries, design, judge, workDir, outPath } = input;
  mkdirSync(path.dirname(outPath), { recursive: true });
  const prior = readTraces(outPath);
  const k = shortlistSize(design);
  const rows: TraceRow[] = [];
  for (const q of queries) {
    const digest = digestOf([VERSION, design, q.id, q.query]);
    const existing = prior.get(q.id);
    if (existing?.digest === digest) {
      rows.push(existing);
      continue;
    }
    if (existing) throw new Error(`Stale trace for ${q.id} in ${outPath}; use a new batch directory`);
    const evidence = await input.evidence(q, design.shortlist.channel, k);
    const stages: StageRecord[] = [];
    const { output, receipts } = await runPolicy(design, q.query, evidence, async (request, signal) => {
      const response = await judge(request, signal);
      const { stateChars, questionChars } = textChars(request);
      for (const r of response.receipts) stages.push({
        stage: r.stage ?? request.stage ?? "unknown", model: r.requestedModel,
        inputTokens: r.usage.inputTokens, questions: r.questionCount, stateChars, questionChars,
        latencyMs: r.cacheHit ? cachedLatency(workDir, r.requestHash, r.sampleId) : r.latencyMs,
        cacheHit: r.cacheHit, costUsd: r.costUsd,
      });
      return response;
    });
    const row: TraceRow = {
      queryId: q.id, arm: design.id, digest,
      results: output.results.map(({ path: file, start, end, score, role }) => ({ path: file, start, end, score, role })),
      absent: output.absent, answerExists: output.answerExists, escalated: output.escalated,
      verdictDirect: output.verdictDirect, routeMax: output.routeMax,
      costUsd: receipts.reduce((s, r) => s + r.costUsd, 0),
      inputTokens: receipts.reduce((s, r) => s + r.usage.inputTokens, 0),
      requests: receipts.length,
      apiMs: stages.reduce((s, r) => s + r.latencyMs, 0),
      routed: output.files.slice(0, 5).map((f) => f.path),
      shortlist: evidence.shortlistFiles.slice(0, 5).map((f) => f.path),
      candidates: output.candidates.slice(0, 12).map(({ path: file, start, end, relevance, direct, score, sources }) =>
        ({ path: file, start, end, relevance, direct, score, sources })),
      stages,
    };
    appendFileSync(outPath, JSON.stringify(row) + "\n", { flush: true });
    rows.push(row);
    input.onRow?.(row, rows.length);
  }
  return rows;
}

/** Warm wall time as Batch 3 measured it (CLI start + local parallel work + summed API time), with API time from the fitted model. */
export function scoreTraces(
  queries: readonly RegistryQuery[], rows: readonly TraceRow[],
  local: { cliStartupMs: number; warmMsByRepo: Readonly<Record<string, number>> },
  latency: LatencyModel,
): ScoredQueryRun[] {
  const byId = new Map(rows.map((r) => [r.queryId, r]));
  return queries.map((q) => {
    const row = byId.get(q.id);
    const warm = local.warmMsByRepo[q.repo];
    if (!row || warm === undefined) throw new Error("Missing trace or timing for " + q.id);
    return scoreRun(q, {
      queryId: q.id, repeat: 0, arm: row.arm, results: row.results, absent: row.absent,
      costUsd: row.costUsd, inputTokens: row.inputTokens, requests: row.requests,
      wallMs: local.cliStartupMs + warm + modeledApiMs(row, latency),
    });
  });
}

export type LatencyModel = Record<string, { interceptMs: number; msPerToken: number; msPerQuestion: number }>;

/** Least-squares latency per model over every observed request, so arms traced at different times compare fairly. */
export function fitLatency(rows: readonly TraceRow[]): LatencyModel {
  const by = new Map<string, number[][]>();
  for (const s of rows.flatMap((r) => r.stages)) {
    const list = by.get(s.model) ?? [];
    list.push([1, s.inputTokens / 1000, s.questions, s.latencyMs]);
    by.set(s.model, list);
  }
  const fit: LatencyModel = {};
  for (const [model, xs] of by) {
    // Normal equations for 3 coefficients.
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
    for (const x of xs) for (let i = 0; i < 3; i++) {
      b[i]! += x[i]! * x[3]!;
      for (let j = 0; j < 3; j++) A[i]![j]! += x[i]! * x[j]!;
    }
    const det = (m: number[][]) => m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
      m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) + m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
    const D = det(A);
    if (Math.abs(D) < 1e-9) {
      const mean = xs.reduce((s, x) => s + x[3]!, 0) / xs.length;
      fit[model] = { interceptMs: mean, msPerToken: 0, msPerQuestion: 0 };
      continue;
    }
    const solve = (k: number) => det(A.map((row, i) => row.map((v, j) => (j === k ? b[i]! : v))));
    fit[model] = { interceptMs: solve(0) / D, msPerToken: solve(1) / D / 1000, msPerQuestion: solve(2) / D };
  }
  return fit;
}

export function modeledApiMs(row: TraceRow, model: LatencyModel): number {
  return row.stages.reduce((sum, s) => {
    const m = model[s.model];
    if (!m) throw new Error("No latency fit for " + s.model);
    return sum + m.interceptMs + m.msPerToken * s.inputTokens + m.msPerQuestion * s.questions;
  }, 0);
}

const spanLines = (rows: readonly TraceRow[]) => {
  const tops = rows.map((r) => r.results[0]).filter((r) => r !== undefined);
  return tops.reduce((s, r) => s + r.end - r.start + 1, 0) / (tops.length || 1);
};

export function stageAnatomy(rows: readonly TraceRow[]) {
  const by = new Map<string, { requests: number; tokens: number; questions: number; stateChars: number;
    questionChars: number; latencyMs: number; costUsd: number }>();
  for (const row of rows) for (const s of row.stages) {
    const key = `${s.stage}:${s.model}`;
    const cur = by.get(key) ?? { requests: 0, tokens: 0, questions: 0, stateChars: 0, questionChars: 0, latencyMs: 0, costUsd: 0 };
    cur.requests++;
    cur.tokens += s.inputTokens;
    cur.questions += s.questions;
    cur.stateChars += s.stateChars;
    cur.questionChars += s.questionChars;
    cur.latencyMs += s.latencyMs;
    cur.costUsd += s.costUsd;
    by.set(key, cur);
  }
  const n = rows.length;
  return Object.fromEntries([...by].map(([key, v]) => [key, {
    requests: v.requests, perQueryUsd: v.costUsd / n, meanTokens: v.tokens / v.requests,
    meanQuestions: v.questions / v.requests, questionShare: v.questionChars / (v.questionChars + v.stateChars),
    meanLatencyMs: v.latencyMs / v.requests,
  }]));
}

export interface ArmSummary {
  arm: string;
  metrics: ReturnType<typeof aggregateMetrics>;
  byStratum: ReturnType<typeof aggregateByStratum>;
  vsBaseline?: { region: ReturnType<typeof pairedSignTest>; file: ReturnType<typeof pairedSignTest> };
  escalated: number;
  meanTopSpanLines: number;
  newSpendUsd: number;
  anatomy: ReturnType<typeof stageAnatomy>;
}

export function summarizeArm(arm: string, rows: readonly TraceRow[], scored: readonly ScoredQueryRun[],
  baseline?: readonly ScoredQueryRun[]): ArmSummary {
  return {
    arm,
    metrics: aggregateMetrics(scored),
    byStratum: aggregateByStratum(scored),
    ...(baseline && { vsBaseline: {
      region: pairedSignTest(baseline, scored, "regionHit1"),
      file: pairedSignTest(baseline, scored, "fileHit1"),
    } }),
    escalated: rows.filter((r) => r.escalated).length,
    meanTopSpanLines: spanLines(rows),
    newSpendUsd: rows.flatMap((r) => r.stages).filter((s) => !s.cacheHit).reduce((s, r) => s + r.costUsd, 0),
    anatomy: stageAnatomy(rows),
  };
}

const pct = (x: { hits: number; total: number }) => `${x.hits}/${x.total}`;

/** Plan §2.2 exchange rates: points of accuracy, or percent cuts in mean cost and median latency. */
export const EXCHANGE = { codePoint: 1, docsPoint: 0.67, costCutPct: 10, latencyCutPct: 15 } as const;

export interface Gain { weighted: number; accuracyPts: number; costPct: number; latencyPct: number; inadmissible: string[] }

/**
 * Weighted gain of `arm` over `base` and the §2.2 admissibility guards. `docsPoint` scores docs
 * accuracy instead of code accuracy (mean of section@1 and file@1 rates).
 */
export function gainOver(base: ArmSummary, arm: ArmSummary, axis: "code" | "docs" = "code"): Gain {
  const b = base.metrics, a = arm.metrics;
  const accuracyPts = 50 * (a.regionHit1.rate - b.regionHit1.rate + a.fileHit1.rate - b.fileHit1.rate);
  const costPct = 100 * (1 - a.meanCostUsd / b.meanCostUsd);
  const latencyPct = 100 * (1 - a.medianWallMs / b.medianWallMs);
  const perPoint = axis === "code" ? EXCHANGE.codePoint : EXCHANGE.docsPoint;
  const inadmissible: string[] = [];
  for (const [stratum, m] of Object.entries(arm.byStratum) as [keyof ArmSummary["byStratum"], ArmSummary["metrics"]][]) {
    const was = base.byStratum[stratum];
    if (!was) throw new Error(`Stratum ${stratum} is missing from the baseline`);
    for (const key of ["regionHit1", "fileHit1"] as const) {
      if (m[key].hits - was[key].hits < -1) inadmissible.push(`${stratum} ${key} ${m[key].hits - was[key].hits}`);
    }
  }
  if (b.absenceFlagged.hits - a.absenceFlagged.hits > 1) inadmissible.push("absence");
  if (a.falseAbsence.hits - b.falseAbsence.hits > 1) inadmissible.push("false absence");
  return {
    weighted: perPoint * accuracyPts + costPct / EXCHANGE.costCutPct + latencyPct / EXCHANGE.latencyCutPct,
    accuracyPts, costPct, latencyPct, inadmissible,
  };
}

export function renderSummaries(summaries: readonly ArmSummary[], axis: "code" | "docs" = "code"): string {
  const lines = [
    "| Arm | region@1 | file@1 | Δreg W/L (p) | Δfile W/L (p) | abs / fAbs | $/query | p50 ms | p90 ms | esc | top span | new $ | gain (acc/cost%/lat%) |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|",
  ];
  const base = summaries[0];
  for (const s of summaries) {
    const m = s.metrics, v = s.vsBaseline;
    const g = base && s !== base ? gainOver(base, s, axis) : undefined;
    lines.push(`| ${s.arm} | ${pct(m.regionHit1)} | ${pct(m.fileHit1)} | ` +
      (v ? `${v.region.wins}/${v.region.losses} (${v.region.pValue.toFixed(3)}) | ${v.file.wins}/${v.file.losses} (${v.file.pValue.toFixed(3)})` : "– | –") +
      ` | ${pct(m.absenceFlagged)} / ${pct(m.falseAbsence)} | $${m.meanCostUsd.toFixed(6)} | ${m.medianWallMs.toFixed(0)} | ` +
      `${m.p90WallMs.toFixed(0)} | ${s.escalated} | ${s.meanTopSpanLines.toFixed(1)} | $${s.newSpendUsd.toFixed(4)} | ` +
      (g ? `${g.weighted >= 0 ? "+" : ""}${g.weighted.toFixed(2)} (${g.accuracyPts.toFixed(2)}/${g.costPct.toFixed(1)}/${g.latencyPct.toFixed(1)})` +
        (g.inadmissible.length ? ` ✗ ${g.inadmissible.join(", ")}` : "") : "–") + " |");
  }
  return lines.join("\n");
}

type Patch = (d: DesignConfig) => void;

function variant(id: string, patch: Patch): DesignConfig {
  const d = presetDesign("dcs-u20-f2r4-widej6"); // v0.1.0: every frontier variant is a patch on it
  patch(d);
  d.id = id;
  return d;
}

/** The current leader (f2r6 + shared route task) and single-lever moves from it. */
function leaderVariants(): DesignConfig[] {
  const leader: Patch = (d) => { d.verdict!.maxRegions = 6; d.route!.questionText = "shared"; };
  const from = (id: string, patch: Patch) => variant(id, (d) => { leader(d); patch(d); });
  return [
    from("L", () => {}),
    from("L-noesc", (d) => { d.escalation!.enabled = false; }),
    from("L-esc10", (d) => { d.escalation!.triggerBelow = 0.1; }),
    from("L-esc25", (d) => { d.escalation!.triggerBelow = 0.25; }),
    from("L-escj16", (d) => { d.escalation!.model = "jev-1.16.0"; }),
    from("L-routej16", (d) => { d.route!.model = "jev-1.16.0"; }),
    from("L-routej16c16", (d) => { d.route!.model = "jev-1.16.0"; d.route!.questionForm = "choice16"; }),
    from("L-verdictj16", (d) => { d.verdict!.model = "jev-1.16.0"; }),
    from("L-vshared", (d) => { d.verdict!.questionText = "shared"; }),
    // Docs levers D1–D3 on the code leader: heading sections and prose cards, judged as docs on mostly-prose roots.
    from("L2-docs", (d) => { d.verdict!.questionText = "shared"; d.docs = { sections: true, mode: "auto" }; }),
    from("L2-docsmode", (d) => { d.verdict!.questionText = "shared"; d.docs = { mode: "auto" }; }),
  ];
}

/** Design variants for the frontier sweep; each changes one lever from v0.1.0 unless named as a combination. */
export const FRONTIER_DESIGNS: Readonly<Record<string, DesignConfig>> = Object.fromEntries([
  variant("dcs-u20-f2r4-widej6", () => {}),
  variant("v-f2r6", (d) => { d.verdict!.maxRegions = 6; }),
  variant("v-f2r8", (d) => { d.verdict!.maxRegions = 8; }),
  variant("v-f1r4", (d) => { d.verdict!.topFiles = 1; }),
  variant("v-f1r6", (d) => { d.verdict!.topFiles = 1; d.verdict!.maxRegions = 6; }),
  variant("v-f3r6", (d) => { d.verdict!.topFiles = 3; d.verdict!.maxRegions = 6; }),
  variant("v-esc-j16", (d) => { d.escalation!.model = "jev-1.16.0"; }),
  variant("v-u16", (d) => { d.shortlist.k = 16; d.route!.maxFiles = 16; d.escalation!.maxFiles = 48; }),
  variant("v-u12", (d) => { d.shortlist.k = 12; d.route!.maxFiles = 12; d.escalation!.maxFiles = 52; }),
  variant("v-route-j16", (d) => { d.route!.model = "jev-1.16.0"; }),
  variant("v-route-j16c16", (d) => { d.route!.model = "jev-1.16.0"; d.route!.questionForm = "choice16"; }),
  variant("v-anchor", (d) => { d.verdict!.anchorShortHits = true; }),
  variant("v-f2r6-anchor", (d) => { d.verdict!.maxRegions = 6; d.verdict!.anchorShortHits = true; }),
  variant("v-f2r6-qshort", (d) => { d.verdict!.maxRegions = 6; d.route!.questionText = "short"; }),
  variant("v-f2r6-qshared", (d) => { d.verdict!.maxRegions = 6; d.route!.questionText = "shared"; }),
  variant("v-f2r6-r60", (d) => { d.verdict!.maxRegions = 6; d.verdict!.regionLines = 60; d.verdict!.regionChars = 2400; }),
  variant("v-f2r8-r60", (d) => { d.verdict!.maxRegions = 8; d.verdict!.regionLines = 60; d.verdict!.regionChars = 2400; }),
  ...leaderVariants(),
].map((d) => [d.id, d]));
