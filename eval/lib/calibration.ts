import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { roleOf } from "../../src/corpus/artifacts.ts";
import { chunkId, fileOfChunkId, type Chunk } from "../../src/corpus/types.ts";
import type {
  Answer, JudgePort, JudgeRequest, ModelPin, PreparedRequest, RequestReceipt, StateUnit,
} from "../../src/judge.ts";
import { prepareRequest } from "../../src/providers/index.ts";
import {
  formatCompactFileCard, formatRegionCard, formatStaticFileCard, selectCandidateRegions, type LocalEvidence,
} from "../../src/representations.ts";
import { spansOverlap } from "./metrics.ts";
import { selectQueries } from "./registry.ts";
import { evidenceFor, suiteQuestions, type EvidenceByQuery } from "./table.ts";
import type { Registry, RegistryQuery, Stratum } from "./types.ts";

export interface LatencyModel {
  interceptMs: number;
  msPerToken: number;
  msPerQuestion: number;
}

function mean(values: readonly number[]) {
  return values.length ? values.reduce((s, n) => s + n, 0) / values.length : null;
}

// Fit centered least squares. If the predictors are collinear, fit tokens alone.
export function fitLatency(receipts: readonly RequestReceipt[]): LatencyModel | null {
  const live = receipts.filter(r => !r.cacheHit);
  if (!live.length) return null;
  const t = mean(live.map(r => r.usage.inputTokens))!;
  const q = mean(live.map(r => r.questionCount))!;
  const y = mean(live.map(r => r.latencyMs))!;
  let tt = 0, tq = 0, qq = 0, ty = 0, qy = 0;
  for (const r of live) {
    const dt = r.usage.inputTokens - t, dq = r.questionCount - q, dy = r.latencyMs - y;
    tt += dt * dt;
    tq += dt * dq;
    qq += dq * dq;
    ty += dt * dy;
    qy += dq * dy;
  }
  const det = tt * qq - tq * tq;
  const msPerQuestion = det > tt * qq * 1e-12 ? (tt * qy - tq * ty) / det : !tt && qq ? qy / qq : 0;
  const msPerToken = tt ? (ty - msPerQuestion * tq) / tt : 0;
  return { interceptMs: y - t * msPerToken - q * msPerQuestion, msPerToken, msPerQuestion };
}

const repeats: Partial<Record<Stratum, number>> = { "csj-misses": 2, regression: 2, negative: 1, scale: 1 };

export function selectCalibrationQueries(registry: Registry): readonly RegistryQuery[] {
  const dev = selectQueries(registry, { split: "dev" });
  const eligible = dev.filter(q => q.stratum === "negative" ? q.gold.kind === "negative" :
    q.gold.kind === "positive" && q.gold.regions.length);
  const preferred = ["v2q3", "c2", "c9", "new16"];
  const priority = (id: string) => preferred.includes(id) ? preferred.indexOf(id) : preferred.length;
  const misses = eligible.filter(q => q.stratum === "csj-misses")
    .sort((a, b) => priority(a.id) - priority(b.id));
  const easy = eligible.filter(q => q.stratum === "regression");
  const negatives = eligible.filter(q => q.stratum === "negative");
  const scale = ["postgres", "cpython"].map(repo => eligible.find(q => q.stratum === "scale" && q.repo === repo));
  const selected = [...misses.slice(0, 4), ...easy.slice(0, 4), ...negatives.slice(0, 2),
    ...scale.filter(q => q !== undefined)];
  if (new Set(selected.map(q => q.id)).size !== 12 || selected.some(q => q.split !== "dev"))
    throw new Error("Insufficient distinct dev queries for calibration");
  return selected;
}

interface CalibrationState {
  queryId: string;
  repo: string;
  commit: string;
  split: "dev";
  model: ModelPin;
  stage: "route" | "verdict";
  representation: "compact-card" | "region" | "static-card";
  stateRegime: string;
  stateSize: number;
  sampleId: number;
  positive: boolean;
  goldInjected: boolean;
  goldKeys: string[];
  judgedKeys: string[];
  cacheProbe?: "first" | "repeat";
}

export interface CalibrationRequest extends CalibrationState {
  request: JudgeRequest;
  prepared: PreparedRequest;
}

export interface CalibrationRecord extends CalibrationState {
  answers: Record<string, Answer>;
  receipts: readonly RequestReceipt[];
  questionBytes: number;
}

function promote<T>(pool: T[], item: T, size: number, seed: string) {
  const index = pool.indexOf(item);
  if (index < 0) throw new Error("Missing calibration gold: " + seed);
  if (index < size) return false;
  // A fixed last slot would leak injection into the experiment.
  const slot = createHash("sha256").update(seed).digest().readUInt32BE() % size;
  pool.splice(index, 1);
  pool.splice(slot, 0, item);
  return true;
}

function calibrationRegions(q: RegistryQuery, local: LocalEvidence, paths: string[]) {
  const { corpus } = local;
  const labels = q.gold.kind === "positive" ? q.gold.regions : [];
  const isGold = (c: Chunk) => labels.some(r => c.path === r.path && spansOverlap(c.start, c.end, r.start, r.end));
  const leaders = selectCandidateRegions(corpus, paths.slice(0, 48).map((path, i) =>
    ({ path, score: 1 / (i + 1) })), local, { topFiles: 48, maxRegions: 48 });
  const ranked = [...leaders, ...local.retrieval.codeHits.map(({ id }) => {
    const chunk = corpus.byPath.get(fileOfChunkId(id))?.chunks.find(c => chunkId(c) === id);
    if (!chunk) throw new Error("Missing lexical region: " + id);
    return chunk;
  })];
  const hard = [
    (c: Chunk) => /wrapper|adapter|proxy|facade/i.test(c.path + "\n" + c.text),
    (c: Chunk) => /caller|dispatch|\breturn\s+\w+\(/i.test(c.path + "\n" + c.text),
    (c: Chunk) => roleOf(c.path) === "doc" || /"""|'''|\/\*\*/.test(c.text),
    (c: Chunk) => roleOf(c.path) === "test",
  ];
  const pool = new Map<string, Chunk>();
  for (const matches of hard) {
    const available = (c: Chunk) => !pool.has(chunkId(c)) && !isGold(c) && matches(c);
    const hit = ranked.find(available) ?? corpus.chunks.find(available);
    if (hit) pool.set(chunkId(hit), hit);
  }
  for (const source of [ranked, corpus.chunks]) {
    for (const c of source) {
      if (pool.size >= 48) break;
      pool.set(chunkId(c), c);
    }
  }
  if (pool.size < 48) throw new Error("Need 48 distinct corpus regions: " + q.id);
  const regions = [...pool.values()];
  let injected = false;
  if (q.gold.kind === "positive") {
    const target = regions.find(isGold) ?? corpus.chunks.find(isGold);
    if (!target) throw new Error("No indexed gold region: " + q.id);
    if (!regions.includes(target)) regions.push(target);
    injected = promote(regions, target, 6, q.id + ":regions");
  }
  return { injected, gold: regions.slice(0, 6).map(isGold), units: regions.slice(0, 48).map((c, i) => ({
    key: "r" + i, unitId: chunkId(c), text: formatRegionCard(corpus, c),
  })) };
}

export function buildCalibrationPlan(
  queries: readonly RegistryQuery[], evidenceByQuery: EvidenceByQuery, models: readonly ModelPin[],
): readonly CalibrationRequest[] {
  if (queries.some(q => q.split !== "dev")) throw new Error("Calibration requires dev queries");
  if (queries.some(q => (q.stratum === "negative") !== (q.gold.kind === "negative")))
    throw new Error("Inconsistent calibration labels");
  if (!models.length || new Set(models).size !== models.length || new Set(queries.map(q => q.id)).size !== queries.length)
    throw new Error("Expected distinct queries and model pins");
  const plan: CalibrationRequest[] = [];
  const seen = new Map<Stratum, number>();
  function add(
    q: RegistryQuery, model: ModelPin, stage: "route" | "verdict", units: StateUnit[],
    stateRegime: string, gold: boolean[], goldInjected: boolean, sampleId: number,
    cacheProbe?: CalibrationState["cacheProbe"],
  ) {
    const judged = units.slice(0, stage === "route" ? 16 : 6);
    const judgedKeys = judged.map(u => u.key);
    const prefix = cacheProbe ? { cacheablePrefix: true, cacheKey: ("verifiers:" + q.commit).slice(0, 64) } : {};
    const request: JudgeRequest = {
      model, stage, sampleId, state: { units, query: q.query, ...prefix },
      questions: suiteQuestions(q.query, judged, stage, { calibration: true, includeChoice16: true,
        includeKind: true, includeExistence: true }),
    };
    plan.push({ queryId: q.id, repo: q.repo, commit: q.commit, split: "dev", model, stage,
      representation: cacheProbe ? "static-card" : stage === "route" ? "compact-card" : "region",
      stateRegime, stateSize: units.length, sampleId, positive: q.gold.kind === "positive", goldInjected,
      goldKeys: judgedKeys.filter((_, i) => gold[i]), judgedKeys, cacheProbe, request,
      prepared: prepareRequest(request) });
  }

  for (const q of queries) {
    const local = evidenceFor(evidenceByQuery, q, "union", 1000);
    const { corpus } = local;
    const paths = [...new Set([...local.shortlistFiles, ...local.retrieval.files, ...corpus.files].map(f => f.path))];
    if (paths.length < 16) throw new Error("Need 16 distinct files: " + q.id);
    const regions = calibrationRegions(q, local, paths);
    const owners = new Set(q.gold.kind === "positive" ? q.gold.files : []);
    const injected = q.gold.kind === "positive" &&
      promote(paths, paths.find(p => owners.has(p)) ?? "", 16, q.id + ":cards");
    const cards = paths.slice(0, q.stratum === "scale" ? 1000 : paths.length).map((path, i) => {
      const file = corpus.byPath.get(path);
      if (!file) throw new Error("Missing card: " + path);
      return { key: "u" + i, unitId: path, text: formatCompactFileCard(file, q.query) };
    });
    const gold = cards.slice(0, 16).map(c => owners.has(c.unitId));
    const count = seen.get(q.stratum) ?? 0;
    seen.set(q.stratum, count + 1);
    const repeat = count < (repeats[q.stratum] ?? 0);
    for (const model of models) {
      for (const size of [16, 64, 256, "whole"] as const) {
        const units = size === "whole" ? cards : cards.slice(0, size);
        add(q, model, "route", units, String(size), gold, injected, 0);
        if (repeat && size === 64) add(q, model, "route", units, "64", gold, injected, 1);
      }
      for (const size of [6, 12, 24, 48]) {
        const units = regions.units.slice(0, size);
        add(q, model, "verdict", units, String(size), regions.gold, regions.injected, 0);
        if (repeat && size === 12) add(q, model, "verdict", units, "12", regions.gold, regions.injected, 1);
      }
    }
  }
  if (models.includes("gpt-6-luna")) {
    const first = queries.find(q => q.repo === "verifiers");
    const second = first && queries.find(q => q.repo === first.repo && q.commit === first.commit && q.query !== first.query);
    if (!first || !second) throw new Error("Luna requires two distinct verifiers dev queries");
    const units = evidenceFor(evidenceByQuery, first, "union", 1000).corpus.files.map((file, i) =>
      ({ key: "u" + i, unitId: file.path, text: formatStaticFileCard(file) }));
    add(first, "gpt-6-luna", "route", units, "cache", [], false, 0, "first");
    add(second, "gpt-6-luna", "route", units, "cache", [], false, 0, "repeat");
  }
  return plan;
}

export async function runCalibrationBatch(
  plan: readonly CalibrationRequest[], judgePort: JudgePort, outDir: string,
): Promise<CalibrationRecord[]> {
  for (const item of plan) {
    if (item.split !== "dev" || item.prepared.infeasibleReason)
      throw new Error(item.prepared.infeasibleReason ?? "Calibration requires dev queries");
    const actual = prepareRequest(item.request);
    if (item.request.sampleId !== item.sampleId || item.request.stage !== item.stage ||
        item.request.model !== item.model || actual.pages.length !== item.prepared.pages.length ||
        actual.pages.some((page, i) => page.requestHash !== item.prepared.pages[i]!.requestHash))
      throw new Error("Calibration request changed after planning: " + item.queryId);
  }
  mkdirSync(outDir, { recursive: true });
  const records: CalibrationRecord[] = [];
  for (const { request, prepared, ...state } of plan) {
    const { answers, receipts } = await judgePort(request);
    if (receipts.length !== prepared.pages.length ||
        receipts.some((r, i) => r.requestHash !== prepared.pages[i]!.requestHash || r.sampleId !== state.sampleId) ||
        request.questions.some(q => answers.get(q.id)?.kind !== q.kind))
      throw new Error("Invalid calibration result: " + state.queryId);
    let questionBytes = 0;
    for (const page of prepared.pages) {
      const body = JSON.parse(page.bodyJson);
      body.questions = Array.isArray(body.questions) ? [] : {};
      questionBytes += page.bodyBytes - Buffer.byteLength(JSON.stringify(body));
    }
    const record = { ...state, answers: Object.fromEntries(answers), receipts, questionBytes };
    appendFileSync(join(outDir, "calibration.jsonl"), JSON.stringify(record) + "\n", { flush: true });
    records.push(record);
  }
  return records;
}

type Signal = "yes" | "yes_v2" | "choice16" | "score";

function yes(record: CalibrationRecord, id: string) {
  const a = record.answers[id];
  if (a?.kind !== "yes" || !Number.isFinite(a.p)) throw new Error("Missing probability: " + id);
  return a.p;
}

function probabilities(r: CalibrationRecord, signal: Signal) {
  return r.judgedKeys.map(key => {
    if (signal === "score") {
      const score = r.answers["score:" + key];
      if (score?.kind !== "score" || score.p[3] === undefined) throw new Error("Missing direct: " + key);
      return score.p[3];
    }
    if (signal === "choice16") {
      const menu = r.answers.choice16;
      if (menu?.kind !== "choice" || menu.p[key] === undefined) throw new Error("Missing menu: " + key);
      return menu.p[key];
    }
    return yes(r, signal + ":" + key);
  });
}

const primary = (r: CalibrationRecord) => probabilities(r, r.stage === "route" ? "yes" : "score");
const top = (p: number[]) => p.indexOf(Math.max(...p));

function discrimination(rows: CalibrationRecord[], signal: Signal) {
  const ranks: number[] = [], wins: number[] = [], auc: number[] = [];
  for (const row of rows) {
    if (!row.positive) continue;
    const p = probabilities(row, signal);
    const gold = new Set(row.goldKeys);
    const order = p.map((score, i) => ({ score, gold: gold.has(row.judgedKeys[i]!) }))
      .sort((a, b) => b.score - a.score);
    const rank = order.findIndex(v => v.gold) + 1;
    if (!rank) throw new Error("No judged gold: " + row.queryId);
    ranks.push(rank);
    const menu = row.answers.choice16;
    wins.push(Number(signal === "choice16" && menu?.kind === "choice" ? gold.has(menu.key) : rank === 1));
    const others = order.filter(v => !v.gold);
    if (others.length) auc.push(mean(order.filter(v => v.gold).flatMap(g => others.map(d =>
      g.score === d.score ? 0.5 : Number(g.score > d.score))))!);
  }
  return { queries: ranks.length, meanGoldRank: mean(ranks), goldAt1: mean(wins), auc: mean(auc) };
}

function agreement(pairs: [number[], number[]][]) {
  const deltas = pairs.flatMap(([a, b]) => a.map((value, i) => Math.abs(value - b[i]!)));
  const topMatches = pairs.map(([a, b]) => Number(top(a) === top(b)));
  const ranks = pairs.flatMap(([a, b]) => a.flatMap((x, i) => a.slice(0, i).map((y, j) =>
    Number(Math.sign(x - y) === Math.sign(b[i]! - b[j]!)))));
  return { pairs: pairs.length, meanAbsoluteDiff: mean(deltas), rank1Agreement: mean(topMatches),
    rankAgreement: mean(ranks) };
}

function separation(rows: CalibrationRecord[], value: (r: CalibrationRecord) => number) {
  const positives = rows.filter(r => r.positive).map(value);
  const negatives = rows.filter(r => !r.positive).map(value);
  const positiveMin = positives.length ? Math.min(...positives) : null;
  const negativeMax = negatives.length ? Math.max(...negatives) : null;
  return { positiveMin, negativeMax, gap: positiveMin !== null && negativeMax !== null ? positiveMin - negativeMax : null };
}

function curve(rows: CalibrationRecord[], regimes: string[], signal: Signal) {
  let previous: CalibrationRecord[] = [];
  return Object.fromEntries(regimes.map(size => {
    const current = rows.filter(r => r.stateRegime === size);
    const metrics = discrimination(current, signal);
    const prior = discrimination(previous, signal);
    const deltas: [number[], number[]][] = [];
    for (const r of current) {
      const before = previous.find(p => p.queryId === r.queryId);
      if (before) deltas.push([primary(before), primary(r)]);
    }
    const drift = previous.length ? {
      ...agreement(deltas),
      aucDelta: metrics.auc === null || prior.auc === null ? null : metrics.auc - prior.auc,
      rankDelta: metrics.meanGoldRank === null || prior.meanGoldRank === null ? null :
        metrics.meanGoldRank - prior.meanGoldRank,
      hit1Delta: metrics.goldAt1 === null || prior.goldAt1 === null ? null : metrics.goldAt1 - prior.goldAt1,
    } : null;
    previous = current;
    return [size, { ...metrics, drift }] as const;
  }));
}

function analyzeModel(model: ModelPin, records: CalibrationRecord[]) {
  const baseline = records.filter(r => !r.cacheProbe && !r.sampleId);
  const cards = baseline.filter(r => r.stage === "route");
  const regions = baseline.filter(r => r.stage === "verdict");
  const repeatPairs = (rows: CalibrationRecord[]) => {
    const pairs: [number[], number[]][] = [];
    for (const r of records.filter(item => item.sampleId === 1)) {
      const first = rows.find(b => b.queryId === r.queryId && b.stage === r.stage && b.stateRegime === r.stateRegime);
      if (first) pairs.push([primary(first), primary(r)]);
    }
    return agreement(pairs);
  };
  const receipts = records.flatMap(r => r.receipts);
  const bytesPerToken: Record<string, number> = {};
  const tokensPerQuestion: Record<string, number> = {};
  for (const label of new Set(records.flatMap(r => [r.stage, r.representation]))) {
    const sample = records.filter(r => r.stage === label || r.representation === label);
    const pages = sample.flatMap(r => r.receipts);
    const tokens = pages.reduce((n, r) => n + r.usage.inputTokens, 0);
    if (!tokens) throw new Error("No input usage: " + label);
    const rate = pages.reduce((n, r) => n + r.bodyBytes, 0) / tokens;
    bytesPerToken[model + ":" + label] = rate;
    // Estimated marginal wire cost, excluding the state repeated on each physical page.
    tokensPerQuestion[label] = sample.reduce((n, r) => n + r.questionBytes, 0) /
      rate / pages.reduce((n, r) => n + r.questionCount, 0);
  }
  const probes = records.filter(r => r.cacheProbe).flatMap(r => r.receipts);
  const repeated = records.filter(r => r.cacheProbe === "repeat").flatMap(r => r.receipts);
  return {
    cards: curve(cards, ["16", "64", "256", "whole"], "yes"),
    regions: curve(regions, ["6", "12", "24", "48"], "score"),
    existence: separation(baseline, r => yes(r, "existence")),
    verdictDirect: separation(regions, r => Math.max(...primary(r))),
    testRetest: { ...repeatPairs(baseline), cards: repeatPairs(cards), regions: repeatPairs(regions) },
    yesno: discrimination(cards, "yes"), choice16: discrimination(cards, "choice16"),
    wording: agreement(baseline.map(r => [probabilities(r, "yes"), probabilities(r, "yes_v2")])),
    latencyModel: fitLatency(receipts), bytesPerToken, tokensPerQuestion,
    cache: {
      readHitRate: mean(repeated.map(r => Number((r.usage.cachedTokens ?? 0) > 0))),
      cachedTokens: repeated.reduce((n, r) => n + (r.usage.cachedTokens ?? 0), 0),
      cacheWriteTokens: probes.reduce((n, r) => n + (r.usage.cacheWriteTokens ?? 0), 0),
    },
  };
}

export function analyzeCalibration(records: readonly CalibrationRecord[]) {
  if (records.some(r => r.split !== "dev")) throw new Error("Expected dev calibration records");
  const byModel: Partial<Record<ModelPin, ReturnType<typeof analyzeModel>>> = {};
  for (const model of new Set(records.map(r => r.model)))
    byModel[model] = analyzeModel(model, records.filter(r => r.model === model));
  return byModel;
}
