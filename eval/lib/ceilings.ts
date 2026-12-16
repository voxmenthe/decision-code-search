import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { ARTIFACTS } from "../../src/corpus/artifacts.ts";
import { indexFileText } from "../../src/corpus/cards.ts";
import { loadIndex } from "../../src/corpus/index.ts";
import { buildLexicalIndex, retrieve } from "../../src/corpus/retrieve.ts";
import { listFiles, readTextFile } from "../../src/corpus/walk.ts";
import { fileOfChunkId } from "../../src/corpus/types.ts";
import {
  computeUsageCostUsd, type Answer, type JudgePort, type JudgeRequest, type ModelPin,
} from "../../src/judge.ts";
import { presetDesign, runPolicy, startPolicy, type DesignConfig, type LocalEvidence } from "../../src/policy.ts";
import { gemini, unitText } from "../../src/providers/gemini.ts";
import { estimateTokens, prepareRequest, upperBoundTokens } from "../../src/providers/index.ts";
import { luna as lunaWire } from "../../src/providers/luna.ts";
import { prepareIsolatedSgrepCache, runSgrep } from "../../src/sgrep.ts";
import { buildShortlist, looseUnionFiles, type ShortlistChannel } from "../../src/shortlist.ts";
import { aggregateByStratum, aggregateMetrics, scoreRun, spansOverlap } from "./metrics.ts";
import { PROJECT_DIR, WORK_DIR } from "./paths.ts";
import { selectQueries } from "./registry.ts";
import { requireSnapshot } from "./snapshots.ts";
import type {
  AggregateMetrics, GoldRegion, GoldSpec, RankedSpan, Registry, RegistryQuery, ScoredQueryRun, Stratum,
} from "./types.ts";

const CSJ_COST = 0.00075;
const CSJ_BENCH = path.resolve(PROJECT_DIR, "../csj-vs-jevgrep-bench/runs/retrieval/csj");
type Loaded = Awaited<ReturnType<typeof loadIndex>>;
type Positive = Extract<GoldSpec, { kind: "positive" }>;
type Rates = Partial<Record<string, number>>;

function devRepos(registry: Registry, repos?: readonly string[]) {
  const groups = new Map<string, RegistryQuery[]>();
  for (const q of selectQueries(registry, { split: "dev" })) {
    if (repos && !repos.includes(q.repo)) continue;
    if (!groups.has(q.repo)) groups.set(q.repo, []);
    groups.get(q.repo)!.push(q);
  }
  return groups;
}

// Named repos must be clean, pinned snapshots. Absolute roots support local fixture trees.
function root(repo: string) {
  return path.isAbsolute(repo) ? repo : requireSnapshot(repo);
}

async function retrievalFor(loaded: Loaded, query: string, semantic: boolean, cacheDir?: string) {
  const { corpus, index, inbound, fingerprint } = loaded;
  const retrieval = retrieve(index, query);
  const sgrep = semantic ? await runSgrep(corpus, query, { limit: 2048, cacheDir }) : undefined;
  const input = { corpus, index, retrieval, sgrepHits: sgrep?.hits ?? [] };
  function shortlist(channel: ShortlistChannel, k: number) {
    return buildShortlist({ ...input, channel, k });
  }
  function evidence({ channel, k }: DesignConfig["shortlist"]): LocalEvidence {
    const { files, spans } = shortlist(channel, k);
    return {
      corpus, retrieval, inbound, repoCacheKey: `dcs-${fingerprint.slice(0, 16)}`,
      shortlistFiles: files, shortlistSpans: spans,
    };
  }
  return { sgrep, shortlist, evidence };
}

function covers(span: GoldRegion, labels: readonly GoldRegion[]) {
  return labels.some(r => r.path === span.path && spansOverlap(span.start, span.end, r.start, r.end));
}

interface StoredCsj {
  query?: string;
  results: RankedSpan[];
  files?: { path: string }[];
  candidates?: GoldRegion[];
  counts?: { routed?: number };
  absent?: boolean;
}

// Look up only selected IDs. In particular, never enumerate the benchmark directory.
function storedCsj(q: RegistryQuery, dir: string) {
  if (path.basename(q.id) !== q.id) throw new Error(`Invalid query ID: ${q.id}`);
  const file = path.join(dir, q.id + ".json");
  if (!existsSync(file)) return;
  const data: StoredCsj = JSON.parse(readFileSync(file, "utf8"));
  if ((data.query !== undefined && data.query !== q.query) || !Array.isArray(data.results))
    throw new Error(`Mismatched csj result: ${file}`);
  if (data.files && (!Array.isArray(data.files) || data.files.some(f => !f.path)))
    throw new Error(`Invalid routed files: ${file}`);
  for (const r of [...data.results, ...(data.candidates ?? [])]) {
    if (!r.path || !Number.isInteger(r.start) || r.start < 1 || !Number.isInteger(r.end) || r.end < r.start)
      throw new Error(`Invalid csj span: ${file}`);
  }
  const score = scoreRun(q, {
    queryId: q.id, arm: "csj", repeat: 0, results: data.results, absent: data.absent === true,
    costUsd: 0, inputTokens: 0, requests: 0, wallMs: 0,
  });
  return { data, score };
}

function oracleAnswers(req: JudgeRequest, gold: GoldSpec) {
  const ids = new Set<string>(), keys = new Set<string>();
  let kind = "implementation";
  if (gold.kind === "positive") {
    for (const { key, unitId } of req.state.units) {
      if (!unitId) throw new Error("Oracle requires a policy unit ID");
      const range = /:(\d+)-(\d+)$/.exec(unitId);
      const file = range ? fileOfChunkId(unitId) : unitId;
      const match = range && gold.regions.length
        ? covers({ path: file, start: Number(range[1]), end: Number(range[2]) }, gold.regions)
        : gold.files.includes(file);
      if (!match) continue;
      if (!ids.size) kind = ARTIFACTS.find(r => r.kind && r.path.test(file))?.kind ?? "implementation";
      ids.add(unitId);
      keys.add(key);
    }
  }
  const answers = new Map<string, Answer>();
  for (const q of req.questions) {
    const hit = q.id === "existence" ? ids.size > 0 : ids.has(q.id.slice(q.id.indexOf(":") + 1));
    const p = hit ? 0.99 : 0.01;
    if (q.kind === "yes") answers.set(q.id, { kind: "yes", p });
    else if (q.kind === "score") answers.set(q.id, {
      kind: "score", mean: hit ? 3 : 0, p: [1 - p, 0, 0, p], confidence: 0.99,
    });
    else {
      const key = q.id === "kind" ? kind : q.id.startsWith("role:") ? (hit ? "impl" : "unrelated")
        : q.options.find(o => keys.has(o.key))?.key ?? "none";
      const probabilities = Object.fromEntries(q.options.map(o => [o.key, Number(o.key === key)]));
      answers.set(q.id, { kind: "choice", key, p: probabilities, confidence: 1 });
    }
  }
  return answers;
}

interface Usage {
  bodyBytes: number;
  estimatedTokens: number;
  upperBoundTokens: number;
  pages: number;
  costUsd: number;
  infeasibleReason?: string;
}

function emptyUsage(): Usage {
  return { bodyBytes: 0, estimatedTokens: 0, upperBoundTokens: 0, pages: 0, costUsd: 0 };
}

function addUsage(total: Usage, part: Usage, weight = 1) {
  if (!weight) return;
  total.bodyBytes += part.bodyBytes * weight;
  total.estimatedTokens += part.estimatedTokens * weight;
  total.upperBoundTokens += part.upperBoundTokens * weight;
  total.pages += part.pages * weight;
  total.costUsd += part.costUsd * weight;
  total.infeasibleReason ??= part.infeasibleReason;
}

// CPython's definition map alone exceeds context. The codec then splits only
// at question caps: meter whole groups without retaining gigabytes of repeated JSON.
function* pagesFor(req: JudgeRequest, rates: Rates) {
  const wire = req.model === "gpt-6-luna" ? lunaWire : req.model === "gemini-decision-2" ? gemini : undefined;
  const { questions, state } = req;
  let batch = questions.length;
  if (wire?.maxQuestions && questions.length > wire.maxQuestions) {
    const minimumBytes = state.units.reduce((n, u) => n + u.text.length, 0);
    if (upperBoundTokens(minimumBytes, 1) > wire.contextLimit) batch = wire.maxQuestions * 8;
  }
  for (let i = 0; i < questions.length; i += batch) {
    const request = batch >= questions.length ? req : { ...req, questions: questions.slice(i, i + batch) };
    yield* prepareRequest(request, { calibratedBytesPerToken: rates }).pages;
  }
}

// Meter each physical page: repeated state is billable and Luna's tier is per page.
function meter(req: JudgeRequest, rates: Rates) {
  const { model, state } = req;
  const calibrated = req.stage && (Object.hasOwn(rates, req.stage) || Object.hasOwn(rates, model + ":" + req.stage));
  let stage = req.stage;
  if (!calibrated) {
    if (req.questions[0]?.id.startsWith("map:")) stage = "symbols";
    else if (stage === "escalate") stage = "route";
    else if (stage === "escalate-verdict") stage = "verdict";
  }
  // The query and question suffixes are never part of a reusable map.
  const prefix = model === "gpt-6-luna" && state.cacheablePrefix
    ? estimateTokens(Buffer.byteLength(JSON.stringify(unitText(state))) - 2, stage, model, rates) : 0;
  const cacheable = prefix >= 1024 ? prefix : 0;
  const total = emptyUsage();
  let savingsUsd = 0;
  for (const page of pagesFor({ ...req, stage }, rates)) {
    const usage = { inputTokens: page.estimatedTokens, outputTokens: 0 };
    const costUsd = computeUsageCostUsd(model, { ...usage, cacheWriteTokens: cacheable });
    if (cacheable) savingsUsd += costUsd - computeUsageCostUsd(model, { ...usage, cachedTokens: cacheable });
    addUsage(total, { ...page, pages: 1, costUsd });
  }
  return { ...total, savingsUsd };
}

async function simulate(q: RegistryQuery, design: DesignConfig, evidence: LocalEvidence, rates: Rates = {}) {
  const usage = emptyUsage(), extra = emptyUsage();
  const judge: JudgePort = async req => {
    addUsage(req.stage?.startsWith("escalate") ? extra : usage, meter(req, rates));
    return { answers: oracleAnswers(req, q.gold), receipts: [] };
  };
  const { output } = await runPolicy(design, q.query, evidence, judge);
  return { output, usage, extra };
}

interface OracleDesign {
  designId: string;
  rows: ScoredQueryRun[];
  overall: AggregateMetrics;
  byStratum: Partial<Record<Stratum, AggregateMetrics>>;
  hardHits: number;
  passesGate0: boolean;
}

export interface OracleCeilingReport {
  designs: OracleDesign[];
  reference: { queryIds: string[]; csjHits: number; costUsd: number };
  gate0: boolean;
}

/** Gate 0 compares matched historical hard queries (region@1, else file@1)
 * against the mean modeled cost over all selected dev queries, negatives included. */
export async function evaluateOracleCeilings(
  registry: Registry, designs: readonly DesignConfig[],
  opts: { sgrepCacheDir?: string; repos?: readonly string[]; benchCsjDir?: string } = {},
): Promise<OracleCeilingReport> {
  const runs = designs.map((): ScoredQueryRun[] => []);
  const reference = { queryIds: [] as string[], csjHits: 0, costUsd: CSJ_COST };
  const semantic = designs.some(d => d.shortlist.channel !== "lexical" &&
    (d.mode !== "one-shot-map" || (d.escalation?.enabled && d.escalation.strategy === "wide-cards")));
  for (const [repo, queries] of devRepos(registry, opts.repos)) {
    const loaded = await loadIndex(root(repo), true);
    for (const q of queries) {
      if (q.gold.kind === "positive" && q.stratum !== "regression") {
        const baseline = storedCsj(q, opts.benchCsjDir ?? CSJ_BENCH)?.score;
        if (baseline) {
          reference.queryIds.push(q.id);
          if (baseline.regionHit1 ?? baseline.fileHit1) reference.csjHits++;
        }
      }
      const local = await retrievalFor(loaded, q.query, semantic, opts.sgrepCacheDir);
      for (const [i, design] of designs.entries()) {
        const { output, usage, extra } = await simulate(q, design, local.evidence(design.shortlist));
        addUsage(usage, extra);
        runs[i]!.push(scoreRun(q, {
          queryId: q.id, repeat: 0, arm: design.id, results: output.results, absent: output.absent,
          costUsd: usage.costUsd, inputTokens: usage.estimatedTokens, requests: usage.pages,
          wallMs: 0, error: usage.infeasibleReason,
        }));
      }
    }
  }
  const candidates = runs.map((rows, i) => {
    const overall = aggregateMetrics(rows);
    const hardHits = rows.filter(r => reference.queryIds.includes(r.queryId) && (r.regionHit1 ?? r.fileHit1)).length;
    const passesGate0 = !overall.errors && hardHits > reference.csjHits && overall.meanCostUsd <= CSJ_COST;
    return { designId: designs[i]!.id, rows, overall, byStratum: aggregateByStratum(rows), hardHits, passesGate0 };
  });
  return { designs: candidates, reference, gate0: candidates.some(d => d.passesGate0) };
}

const channels = ["lexical", "sgrep", "union", "union_refs"] as const;
type Ranks = Record<ShortlistChannel, number | null>;

interface ShortlistQuery {
  queryId: string;
  repo: string;
  stratum: Stratum;
  hasRegions: boolean;
  fileRank: Ranks;
  regionRank: Ranks;
  missingFiles: string[];
  sgrepDistinctFiles: number;
  sgrepSaturated: boolean;
  looseUnionHit: boolean;
  looseUnionCardinality: number;
}

function median(sorted: number[]) {
  const middle = (sorted.length - 1) / 2;
  return sorted.length ? (sorted[Math.floor(middle)]! + sorted[Math.ceil(middle)]!) / 2 : null;
}

function summarize(rows: ShortlistQuery[], ks: readonly number[]) {
  const n = rows.length, labeled = rows.filter(r => r.hasRegions).length;
  const mean = (read: (row: ShortlistQuery) => number) =>
    n ? rows.reduce((sum, r) => sum + read(r), 0) / n : 0;
  const recall = channels.map(channel => {
    // Missing owners affect recall, but don't invent ranks for unretrieved files.
    const ranks = rows.map(r => r.fileRank[channel]).filter(r => r !== null).sort((a, b) => a - b);
    const atK = ks.map(k => {
      const fileHits = ranks.filter(rank => rank <= k).length;
      const regionHits = rows.filter(r => (r.regionRank[channel] ?? Infinity) <= k).length;
      return { k, fileHits, regionHits, fileRecall: n ? fileHits / n : null,
        regionRecall: labeled ? regionHits / labeled : null };
    });
    return { channel, atK, ranked: ranks.length, medianRank: median(ranks),
      p90Rank: ranks[Math.ceil(ranks.length * 0.9) - 1] ?? null };
  });
  return {
    queries: n, regionQueries: labeled, recall,
    discoveryLossCount: rows.reduce((sum, r) => sum + r.missingFiles.length, 0),
    sgrep: { meanDistinctFiles: mean(r => r.sgrepDistinctFiles), saturationRate: mean(r => +r.sgrepSaturated) },
    looseUnion: { k: 64, fileRecall: mean(r => +r.looseUnionHit), meanCardinality: mean(r => r.looseUnionCardinality) },
  };
}

export interface ShortlistCeilingReport {
  overall: ReturnType<typeof summarize>;
  byStratum: Partial<Record<Stratum, ReturnType<typeof summarize>>>;
  rows: ShortlistQuery[];
  diagnostics: ShortlistQuery[];
}

export async function measureShortlistCeilings(
  registry: Registry,
  opts: { ks?: readonly number[]; repos?: readonly string[]; sgrepCacheDir?: string; workDir?: string } = {},
): Promise<ShortlistCeilingReport> {
  const ks = opts.ks ?? [8, 16, 32, 64, 128, 256, 512];
  if (!ks.length || ks.some(k => !Number.isSafeInteger(k) || k < 1)) throw new RangeError("Invalid shortlist K");
  const cacheDir = opts.sgrepCacheDir ?? await prepareIsolatedSgrepCache(path.join(opts.workDir ?? WORK_DIR, "sgrep"));
  const rows: ShortlistQuery[] = [];
  for (const [repo, queries] of devRepos(registry, opts.repos)) {
    if (!queries.some(q => q.gold.kind === "positive")) continue;
    const loaded = await loadIndex(root(repo), true);
    const { corpus } = loaded;
    for (const { id, query, stratum, gold } of queries) {
      if (gold.kind !== "positive") continue;
      const { sgrep, shortlist } = await retrievalFor(loaded, query, true, cacheDir);
      // Fixed-budget lists are prefixes; retain full ranks even beyond the largest K.
      const limit = Math.max(corpus.files.length, corpus.chunks.length + sgrep!.hits.length);
      const fileRank = {} as Ranks, regionRank = {} as Ranks;
      const lexical = shortlist("lexical", limit), semantic = shortlist("sgrep", limit);
      for (const channel of channels) {
        const list = channel === "lexical" ? lexical : channel === "sgrep" ? semantic : shortlist(channel, limit);
        fileRank[channel] = list.files.find(f => gold.files.includes(f.path))?.rank ?? null;
        regionRank[channel] = list.spans.find(s => covers(s, gold.regions))?.rank ?? null;
      }
      const loose = looseUnionFiles(lexical.files, semantic.files, 64);
      rows.push({
        queryId: id, repo, stratum, hasRegions: !!gold.regions.length, fileRank, regionRank,
        missingFiles: gold.files.filter(file => !corpus.byPath.has(file)),
        sgrepDistinctFiles: sgrep!.distinctFiles, sgrepSaturated: sgrep!.saturated,
        looseUnionHit: loose.files.some(f => gold.files.includes(f.path)), looseUnionCardinality: loose.cardinality,
      });
    }
  }
  const byStratum: ShortlistCeilingReport["byStratum"] = {};
  for (const stratum of new Set(rows.map(r => r.stratum)))
    byStratum[stratum] = summarize(rows.filter(r => r.stratum === stratum), ks);
  const diagnostics = rows.filter(r => ["v2q3", "H4", "N4", "vl4", "new16"].includes(r.queryId));
  return { rows, overall: summarize(rows, ks), byStratum, diagnostics };
}

type MissClass = "shortlist" | "routing" | "localization" | "verdict" | "unknown";

export interface CsjMissReport {
  matched: number;
  counts: Record<MissClass, number>;
  misses: {
    queryId: string; repo: string; classification: MissClass; lexicalRank: number | null;
    fileHit1: boolean | null; regionHit1: boolean | null;
  }[];
}

// loadIndex uses DCS's expanded discovery budget, not the historical csj one.
async function csjIndex(dir: string) {
  const listed = await listFiles(dir, { csjCompat: true });
  const files = [];
  for (const { abs, rel, mtimeMs, size } of listed.files) {
    const text = await readTextFile(abs);
    if (text !== null) files.push(indexFileText(rel, text, mtimeMs, size));
  }
  return buildLexicalIndex({
    ...listed, root: dir, files, byPath: new Map(files.map(f => [f.path, f])),
    chunks: files.flatMap(f => f.chunks),
  });
}

function missClass(gold: Positive, rank: number | null, data: StoredCsj): MissClass {
  if (rank === null || rank > 64) return "shortlist";
  if (!data.candidates) return "unknown";
  const owner = (r: { path: string }) => gold.files.includes(r.path);
  const judged = data.candidates.filter(owner);
  if (judged.length)
    return !gold.regions.length || judged.some(r => covers(r, gold.regions)) ? "verdict" : "localization";
  const routed = data.files?.slice(0, data.counts?.routed);
  return routed && !routed.some(owner) ? "routing" : "unknown";
}

export async function classifyCsjBenchMisses(registry: Registry, benchCsjDir: string): Promise<CsjMissReport> {
  const report: CsjMissReport = {
    matched: 0, misses: [], counts: { shortlist: 0, routing: 0, localization: 0, verdict: 0, unknown: 0 },
  };
  for (const [repo, queries] of devRepos(registry)) {
    let index;
    for (const q of queries) {
      const { gold, id } = q;
      if (gold.kind !== "positive") continue;
      const stored = storedCsj(q, benchCsjDir);
      if (!stored) continue;
      report.matched++;
      const { fileHit1, regionHit1 } = stored.score;
      if (fileHit1 && regionHit1 !== false) continue;
      index ??= await csjIndex(root(repo));
      const files = retrieve(index, q.query).files;
      const lexicalRank = files.findIndex(f => gold.files.includes(f.path)) + 1 || null;
      const classification = missClass(gold, lexicalRank, stored.data);
      report.counts[classification]++;
      report.misses.push({ queryId: id, repo, lexicalRank, classification, fileHit1, regionHit1 });
    }
  }
  return report;
}

const jev = "jev-1.14.0", luna = "gpt-6-luna";
const premium = ["gemini-decision-2", luna] as const;

interface Scenario {
  family: "better-shortlist" | "mixed" | "wide-judging" | "one-shot-map" | "cached-map" | "escalation";
  k: number | "all";
  model: ModelPin;
  representation: NonNullable<DesignConfig["route"]>["representation"];
  verdictModel?: ModelPin;
  maxRegions?: number;
  hitRate?: number;
  escalationRate?: number;
  strategy?: "wide-cards" | "one-shot-map";
}

export interface CostSurfaceRow extends Usage, Scenario {
  repo: string;
  queryId: string;
  overBudget: boolean;
  infeasible: boolean;
}

export interface CostSurfaceReport {
  baselineUsd: number;
  rows: CostSurfaceRow[];
}

function twoStage(k: number, model: ModelPin, verdictModel: ModelPin, maxRegions: number) {
  const config = presetDesign(k >= 256 ? "wide-judging" : "better-shortlist-jev");
  config.shortlist.k = k;
  config.route = { ...config.route!, model, maxFiles: k };
  config.verdict = { ...config.verdict!, model: verdictModel, maxRegions };
  return config;
}

/** One median-query-byte-length sample per repo. Escalation rows are expectations, not single calls. */
export async function computeCostSurface(
  registry: Registry, opts: { repos?: readonly string[]; bytesPerToken?: Rates } = {},
): Promise<CostSurfaceReport> {
  const rows: CostSurfaceRow[] = [];
  const rates = opts.bytesPerToken ?? {};
  for (const [repo, queries] of devRepos(registry, opts.repos)) {
    queries.sort((a, b) => Buffer.byteLength(a.query) - Buffer.byteLength(b.query));
    const q = queries[Math.floor(queries.length / 2)]!;
    const loaded = await loadIndex(root(repo), true);
    const { evidence } = await retrievalFor(loaded, q.query, true);
    const all = Math.max(1, loaded.corpus.files.length);
    const pools = new Map<number | "all", LocalEvidence>();
    for (const k of [16, 32, 64, 256]) pools.set(k, evidence({ channel: "union", k }));
    pools.set("all", {
      ...pools.get(256)!, shortlistFiles: loaded.corpus.files.map(({ path }, i) => ({ path, rank: i + 1, channels: [] })),
    });
    function record(scenario: Scenario, usage: Usage) {
      rows.push({ repo, queryId: q.id, ...scenario, ...usage,
        overBudget: usage.costUsd > CSJ_COST, infeasible: !!usage.infeasibleReason });
    }
    async function cards(family: Scenario["family"], design: DesignConfig, k: number | "all" = design.shortlist.k) {
      const route = design.route!, verdict = design.verdict!;
      const { usage } = await simulate(q, design, pools.get(k)!, rates);
      record({ family, model: route.model, k,
        representation: route.representation, verdictModel: verdict.model, maxRegions: verdict.maxRegions }, usage);
    }
    for (const model of [jev, ...premium] as const) {
      for (const k of [16, 32, 64])
        await cards("better-shortlist", twoStage(k, model, model, 24));
      await cards("wide-judging", twoStage(256, model, model, 24));
      for (const representation of ["static-card", "def-map"] as const) {
        const design = twoStage(256, model, model, 24);
        design.shortlist.k = all;
        design.route = { ...design.route!, representation, maxFiles: all };
        await cards("wide-judging", design, "all");
      }
      // A one-shot map asks once per definition, not once per truncated file card.
      for (const cached of model === luna ? [false, true] : [false]) {
        const design = presetDesign(cached ? "cached-map-luna" : "one-shot-map");
        design.route = { ...design.route!, model, maxFiles: all };
        const step = startPolicy(design, q.query, pools.get("all")!);
        const { savingsUsd, ...usage } = step.kind === "ask"
          ? meter(step.request, rates) : { ...emptyUsage(), savingsUsd: 0 };
        const scenario = { model, k: "all", representation: "def-map" } as const;
        if (!cached) record({ ...scenario, family: "one-shot-map" }, usage);
        else for (const hitRate of [0, 0.5, 0.75, 0.9, 0.95, 0.98])
          record({ ...scenario, family: "cached-map", hitRate },
            { ...usage, costUsd: usage.costUsd - hitRate * savingsUsd });
      }
    }
    for (const model of premium)
      for (const k of [32, 64])
        for (const regions of [12, 24])
          await cards("mixed", twoStage(k, jev, model, regions));

    for (const strategy of ["wide-cards", "one-shot-map"] as const) {
      const design = twoStage(32, jev, jev, 12);
      // Force the real extra stage, including unseen-file filtering and verdict packing.
      design.escalation = { strategy, model: jev, enabled: true, metric: "verdictDirect",
        triggerBelow: 1, maxFiles: strategy === "wide-cards" ? 256 : all, maxRegions: 12 };
      const { usage, extra } = await simulate(q, design, pools.get(32)!, rates);
      for (const escalationRate of [0, 0.03, 0.05, 0.1]) {
        const expected = { ...usage };
        addUsage(expected, extra, escalationRate);
        record({ family: "escalation", strategy, escalationRate, k: 32, model: jev,
          representation: "compact-card", verdictModel: jev, maxRegions: 12 }, expected);
      }
    }
  }
  return { baselineUsd: CSJ_COST, rows };
}

export interface IndexTimingRow {
  repo: string;
  repeat: number;
  dcsLexicalColdMs: number;
  dcsLexicalWarmMs: number;
  sgrepColdMs: number;
  sgrepWarmMs: number;
  combinedColdMs: number;
  combinedWarmMs: number;
}

async function timeIndex(dir: string, tmp: string) {
  async function lexical(warm: boolean) {
    const { corpus, cacheHit } = await loadIndex(dir, false);
    if (cacheHit !== warm) throw new Error(`Expected a ${warm ? "warm" : "cold"} index for ${dir}`);
    return corpus;
  }
  async function elapsed(run: () => Promise<unknown>) {
    const start = performance.now();
    await run();
    return performance.now() - start;
  }
  process.env.DCS_CACHE_DIR = path.join(tmp, "lexical");
  const start = performance.now();
  const corpus = await lexical(false);
  const dcsLexicalColdMs = performance.now() - start;
  const dcsLexicalWarmMs = await elapsed(() => lexical(true));
  const semantic = (cacheDir: string) => runSgrep(corpus, "configuration", { limit: 2048, cacheDir });
  const isolated = await prepareIsolatedSgrepCache(path.join(tmp, "semantic"));
  const sgrepColdMs = await elapsed(() => semantic(isolated));
  const sgrepWarmMs = await elapsed(() => semantic(isolated));

  process.env.DCS_CACHE_DIR = path.join(tmp, "combined-lexical");
  const combined = await prepareIsolatedSgrepCache(path.join(tmp, "combined-semantic"));
  async function overlap(warm: boolean) {
    const jobs = [lexical(warm), semantic(combined)];
    try {
      await Promise.all(jobs);
    } catch (error) {
      await Promise.allSettled(jobs);
      throw error;
    }
  }
  const combinedColdMs = await elapsed(() => overlap(false));
  const combinedWarmMs = await elapsed(() => overlap(true));
  return { dcsLexicalColdMs, dcsLexicalWarmMs, sgrepColdMs, sgrepWarmMs, combinedColdMs, combinedWarmMs };
}

// loadIndex takes its cache directory from process.env. A worker isolates that mutation
// from concurrent callers and releases the whole index before the next cold run.
if (parentPort && workerData?.timingModule === import.meta.url)
  parentPort.postMessage(await timeIndex(workerData.dir, workerData.tmp));

export async function benchmarkIndexTiming(
  repos: readonly string[], opts: { workDir?: string; repeats?: number } = {},
): Promise<IndexTimingRow[]> {
  const { workDir = WORK_DIR, repeats = 1 } = opts;
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new RangeError("Invalid timing repeats");
  const rows: IndexTimingRow[] = [];
  await mkdir(workDir, { recursive: true });
  for (const repo of repos) {
    const dir = root(repo);
    for (let repeat = 1; repeat <= repeats; repeat++) {
      const tmp = await mkdtemp(path.join(workDir, "timing-"));
      try {
        const timing = await new Promise<Awaited<ReturnType<typeof timeIndex>>>((resolve, reject) => {
          const worker = new Worker(new URL(import.meta.url), {
            workerData: { timingModule: import.meta.url, dir, tmp }, execArgv: [],
          });
          let result: Awaited<ReturnType<typeof timeIndex>> | undefined;
          worker.once("message", value => { result = value; });
          worker.once("error", reject);
          worker.once("exit", code => {
            if (code || !result) reject(new Error(`Timing worker exited without a result: ${code}`));
            else resolve(result);
          });
        });
        rows.push({ repo, repeat, ...timing });
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    }
  }
  return rows;
}

export function renderCeilingsMarkdown({ shortlist, timing, misses, costs, oracle }: {
  shortlist?: ShortlistCeilingReport;
  timing?: readonly IndexTimingRow[];
  misses?: CsjMissReport;
  costs?: CostSurfaceReport;
  oracle?: OracleCeilingReport;
}): string {
  const out = ["# Phase 0 · dev only", ""];
  const pct = (n: number | null) => n === null ? "—" : (100 * n).toFixed(1) + "%";
  const usd = (n: number) => "$" + n.toFixed(6);
  function table(head: string[], rows: (string | number | null)[][]) {
    for (const cells of [head, head.map(() => "---"), ...rows])
      out.push("| " + cells.map(x => String(x ?? "—").replaceAll("|", "\\|")).join(" | ") + " |");
    out.push("");
  }
  if (oracle) {
    const { reference, designs } = oracle, n = reference.queryIds.length;
    out.push("## Gate 0: " + (!n ? "no matched reference" : oracle.gate0 ? "pass" : "fail"), "",
      `csj: ${reference.csjHits}/${n} matched hard dev queries (region@1, otherwise file@1). ` +
      `Cost cap: ${usd(reference.costUsd)}/query. Costs are modeled, not charges.`, "");
    table(["Oracle", "File@1", "Region@1", "Matched hits", "Mean cost", "Infeasible", "Pass"],
      designs.map(({ designId, overall: m, hardHits, passesGate0 }) => [
        designId, pct(m.positiveQueries ? m.fileHit1.rate : null), pct(m.regionQueries ? m.regionHit1.rate : null), hardHits,
        usd(m.meanCostUsd), m.errors, passesGate0 ? "yes" : "no",
      ]));
  }
  if (shortlist) {
    const { overall: s, byStratum, diagnostics } = shortlist;
    out.push("## Shortlist · file / region recall", "",
      `${s.queries} positives; ${s.regionQueries} region-labeled; ${s.discoveryLossCount} undiscovered file labels. ` +
      `sgrep: ${s.sgrep.meanDistinctFiles.toFixed(1)} distinct files on average, ${pct(s.sgrep.saturationRate)} saturated. ` +
      `Loose union@64: ${pct(s.looseUnion.fileRecall)} file recall, ${s.looseUnion.meanCardinality.toFixed(1)} files on average.`, "");
    table(["Stratum", "Channel", "Median / p90 (found)", ...s.recall[0]!.atK.map(r => "@" + r.k)],
      Object.entries({ overall: s, ...byStratum }).flatMap(([name, g]) => g.recall.map(r => [
        name, r.channel, `${r.medianRank ?? "—"} / ${r.p90Rank ?? "—"}`,
        ...r.atK.map(a => pct(a.fileRecall) + " / " + pct(a.regionRecall)),
      ])));
    if (diagnostics.length) table(["Gold file rank", ...channels],
      diagnostics.map(r => [r.queryId, ...channels.map(c => r.fileRank[c])]));
  }
  if (timing?.length) {
    out.push("## Index timing · cold / warm (ms)", "");
    const pair = (cold: number, warm: number) => cold.toFixed(1) + " / " + warm.toFixed(1);
    table(["Repo", "Repeat", "Lexical", "sgrep", "Combined"], timing.map(r => [
      r.repo, r.repeat, pair(r.dcsLexicalColdMs, r.dcsLexicalWarmMs),
      pair(r.sgrepColdMs, r.sgrepWarmMs), pair(r.combinedColdMs, r.combinedWarmMs),
    ]));
  }
  if (misses) {
    out.push(`## Historical csj · ${misses.misses.length} misses / ${misses.matched} matched`, "",
      Object.entries(misses.counts).map(([name, n]) => `${name}: ${n}`).join(", "), "");
    table(["Query", "Repo", "Lexical rank", "Miss"],
      misses.misses.map(r => [r.queryId, r.repo, r.lexicalRank, r.classification]));
  }
  if (costs) {
    out.push("## Modeled cost · one median-length dev query per repo", "",
      `Minimum feasible cost by family; budget ${usd(costs.baselineUsd)}/query. — means no feasible scenario.`, "");
    const families = [...new Set(costs.rows.map(r => r.family))];
    table(["Repo", "Sample", "In budget / total", ...families], [...new Set(costs.rows.map(r => r.repo))].map(repo => {
      const rows = costs.rows.filter(r => r.repo === repo), feasible = rows.filter(r => !r.infeasible);
      return [repo, rows[0]!.queryId, `${feasible.filter(r => !r.overBudget).length} / ${rows.length}`,
        ...families.map(f => {
          const minimum = Math.min(...feasible.filter(r => r.family === f).map(r => r.costUsd));
          return Number.isFinite(minimum) ? usd(minimum) : null;
        })];
    }));
  }
  return out.join("\n");
}
