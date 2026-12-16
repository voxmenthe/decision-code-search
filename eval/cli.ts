/**
 * Evaluation harness entry point.
 *
 *   node eval/cli.ts <command> [options]
 *
 * Run with no command for the list.
 */
import { rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadIndex } from "../src/corpus/index.ts";
import { retrieve } from "../src/corpus/retrieve.ts";
import { computeUsageCostUsd, MODEL_PRICING, type ModelPin } from "../src/judge.ts";
import { presetDesign, type DesignConfig, type LocalEvidence } from "../src/policy.ts";
import { resolveApiKey } from "../src/providers/env.ts";
import { getCodec } from "../src/providers/index.ts";
import { prepareIsolatedSgrepCache, runSgrep } from "../src/sgrep.ts";
import { buildShortlist } from "../src/shortlist.ts";
import { analyzeCalibration, buildCalibrationPlan, runCalibrationBatch, selectCalibrationQueries } from "./lib/calibration.ts";
import {
  benchmarkIndexTiming, classifyCsjBenchMisses, computeCostSurface, evaluateOracleCeilings,
  measureShortlistCeilings, renderCeilingsMarkdown,
} from "./lib/ceilings.ts";
import { EVAL_DIR, WORK_DIR } from "./lib/paths.ts";
import { aggregateByStratum, aggregateMetrics, pairedSignTest, scoreRun } from "./lib/metrics.ts";
import {
  buildBatch2bCandidates, buildBatch2bCollectionDesigns, measureLocalTimings, evaluateBatch2b,
  renderBatch2bMarkdown, type Batch2bReplayOptions, type LocalTimingTable,
} from "./lib/batch2b.ts";
import {
  buildBatch2cCollectionDesigns, buildBatch2cDesigns, buildBatch2cLeanCollectionDesigns, buildBatch2cLeanDesigns,
  evaluateBatch2c, parallelLocalTiming, renderBatch2cMarkdown, simulateBatch2cDesigns,
} from "./lib/batch2c.ts";
import { collectJudgmentTable, loadJudgmentTable, type EvidenceByQuery } from "./lib/table.ts";
import { compileRegistry, confirmDigestOf, selectQueries, verifySourceHashes } from "./lib/registry.ts";
import {
  BATCH3_CANDIDATES, baselineModel, compareLiveRuns, evaluateSimulationFidelity, loadParallelTimings,
  measureCliStartup, renderComparison, resolveEvalDesign, runConfirmation, runLiveDesign, withDcsCache, writeJsonAtomic,
} from "./lib/live-eval.ts";
import { runCsj, warmCsjCache, type CsjRun } from "./lib/csj.ts";
import { materializeSnapshot, pinnedRepos, requireSnapshot } from "./lib/snapshots.ts";
import { BudgetGuard, createManagedJudgePort, type CsjModel } from "./lib/spend.ts";
import type { Registry, RegistryQuery, ScoredQueryRun } from "./lib/types.ts";

type Command = (argv: string[]) => Promise<void> | void;

const BENCH_CSJ_DIR = path.resolve(
  EVAL_DIR,
  "../../csj-vs-jevgrep-bench/runs/retrieval/csj",
);

function loadRegistry(): Registry {
  return JSON.parse(
    readFileSync(path.join(EVAL_DIR, "registry.json"), "utf8"),
  ) as Registry;
}

async function buildDevEvidenceSource(
  queries: readonly RegistryQuery[],
): Promise<{ evidenceByQuery: EvidenceByQuery; sgrepOnlyRuns: ScoredQueryRun[] }> {
  const sgrepCache = await prepareIsolatedSgrepCache(path.join(WORK_DIR, "sgrep"));
  const byRepo = new Map<string, RegistryQuery[]>();
  for (const q of queries) {
    const list = byRepo.get(q.repo);
    if (list) list.push(q);
    else byRepo.set(q.repo, [q]);
  }
  const cache = new Map<string, Awaited<ReturnType<typeof loadIndex>> & {
    retrieval: ReturnType<typeof retrieve>;
    sgrepHits: Awaited<ReturnType<typeof runSgrep>>["hits"];
  }>();
  const sgrepOnlyRuns: ScoredQueryRun[] = [];
  for (const [repo, qs] of byRepo) {
    const loaded = await loadIndex(requireSnapshot(repo), false);
    for (const q of qs) {
      const retrieval = retrieve(loaded.index, q.query);
      const sg = await runSgrep(loaded.corpus, q.query, { cacheDir: sgrepCache });
      cache.set(q.id, { ...loaded, retrieval, sgrepHits: sg.hits });
      sgrepOnlyRuns.push(scoreRun(q, {
        queryId: q.id, repeat: 0, arm: "sgrep-only",
        results: sg.hits.slice(0, 10).map(({ path, start, end, fusedScore }) => ({ path, start, end, score: fusedScore })),
        absent: sg.hits.length === 0, costUsd: 0, inputTokens: 0, requests: 0, wallMs: sg.elapsedMs,
      }));
    }
  }
  const slCache = new Map<string, LocalEvidence>();
  const evidenceByQuery: EvidenceByQuery = (queryId, channel, k) => {
    const key = `${queryId}:${channel}:${k}`;
    const existing = slCache.get(key);
    if (existing) return existing;
    const base = cache.get(queryId);
    if (!base) throw new Error("Missing dev evidence: " + queryId);
    const sl = buildShortlist({ ...base, channel, k });
    const ev: LocalEvidence = {
      corpus: base.corpus,
      retrieval: base.retrieval,
      shortlistFiles: sl.files,
      shortlistSpans: sl.spans,
      allSgrepSpans: base.sgrepHits,
      inbound: base.inbound,
      repoCacheKey: `dcs-${base.fingerprint.slice(0, 16)}`,
    };
    slCache.set(key, ev);
    return ev;
  };
  return { evidenceByQuery, sgrepOnlyRuns };
}

function devInputs() {
  const registry = loadRegistry();
  const queries = selectQueries(registry, { split: "dev" });
  verifySourceHashes(queries);
  return { registry, queries };
}

const models = ["jev-1.14.0", "gemini-decision-2"] as const;
const workJson = <T>(file: string): T => JSON.parse(readFileSync(path.join(WORK_DIR, file), "utf8"));

function simulationInputs(batch: "batch-2b" | "batch-2c") {
  const { registry, queries } = devInputs();
  const table = loadJudgmentTable(path.join(WORK_DIR, batch, "table.jsonl"));
  const cal = workJson<ReturnType<typeof analyzeCalibration>>("batch1-calibration/analysis.json");
  const replay: Batch2bReplayOptions = { bytesPerToken: {}, latencyByModel: {} };
  for (const m of models) {
    const entry = cal[m];
    if (!entry?.latencyModel) throw new Error("Missing Batch 1 latency calibration for " + m);
    Object.assign(replay.bytesPerToken, entry.bytesPerToken);
    replay.latencyByModel[m] = entry.latencyModel;
  }
  const timing = workJson<LocalTimingTable>("batch-2b/local-timing.json");
  const csj = workJson<Record<string, ScoredQueryRun[]>>("batch-2a-csj-baselines/scored.json");
  const csjBaselineRows = csj[baselineModel];
  if (!csjBaselineRows) throw new Error("Missing Batch 2a csj baseline");
  return { registry, queries, table, replay, timing, csjBaselineRows, csj114Rows: csj["jev-1.14.0"] };
}

async function simulateBatch(batch: "batch-2b" | "batch-2c", lean = false) {
  const input = simulationInputs(batch);
  const { registry, queries, table, replay } = input;
  const sgrepOnlyRows = workJson<ScoredQueryRun[]>("batch-2b/sgrep-only.json");
  console.error(`[simulate-${batch}] building evidence and simulating dev designs...`);
  const { evidenceByQuery } = await buildDevEvidenceSource(queries);
  const out = path.join(WORK_DIR, batch, "report-summary.json");
  if (batch === "batch-2b") {
    const candidates = await buildBatch2bCandidates(registry, evidenceByQuery, table, {
      ...replay, absenceThresholds: [0.05, 0.1, 0.15, 0.2, 0.3, 0.4],
    });
    const report = evaluateBatch2b({ ...input, sgrepOnlyRows, candidates });
    const md = renderBatch2bMarkdown(report);
    writeFileSync(path.join(EVAL_DIR, "BATCH2B-REPORT.md"), md);
    const { gate2Pass, passing, csj, csjColdMedianMs, top2, nearMisses, frontier, loroCv } = report;
    writeJsonAtomic(out, { gate2Pass, passing, totalCandidates: report.candidates.length, csj, csjColdMedianMs,
      top2, nearMisses, frontier, loroCv, pricingCheck: Object.keys(MODEL_PRICING) });
    console.log(md);
  } else {
    const designs = [...buildBatch2cDesigns(), ...(lean ? buildBatch2cLeanDesigns() : [])];
    const simulations = await simulateBatch2cDesigns(registry, evidenceByQuery, table, replay, designs);
    const report = evaluateBatch2c({ ...input, sgrepOnlyRows, simulations });
    const md = renderBatch2cMarkdown(report);
    writeFileSync(path.join(EVAL_DIR, "BATCH2C-REPORT.md"), md);
    const { passing, passingDesigns, csj, csjColdMedianMs, csjNonCpythonP90, top2, nearMisses, frontier, loroCv } = report;
    writeJsonAtomic(out, { passing, passingDesigns, totalCandidates: report.candidates.length, csj, csjColdMedianMs,
      csjNonCpythonP90, top2, nearMisses, frontier, loroCv });
    console.log(md);
  }
}

const collectOptions = {
  "dry-run": { type: "boolean", default: false },
  "max-concurrency": { type: "string", default: "2" },
} as const;

async function collectTable(batch: "batch-2b" | "batch-2c", designs: DesignConfig[], options: {
  batch: string; "dry-run": boolean; "max-concurrency": string; stage?: string; "retry-failed"?: string;
}) {
  const { queries } = devInputs();
  const { evidenceByQuery } = await buildDevEvidenceSource(queries);
  const outDir = path.join(WORK_DIR, batch);
  mkdirSync(outDir, { recursive: true });
  const dryRun = options["dry-run"];
  const stats = new Map<string, {
    pages: number; cached: number; estTokens: number; upperTokens: number;
    estCostUsd: number; upperCostUsd: number; maxPageUpper: number;
  }>();
  let seen = 0;
  const port = dryRun ? async () => { throw new Error("Unexpected live send during dry-run"); }
    : createManagedJudgePort({
      getCodec, resolveKey: resolveApiKey, workDir: WORK_DIR, batchId: options.batch, split: "dev",
      retryFailedIds: new Set(options["retry-failed"]?.split(",").filter(Boolean)),
      timeoutMs: 90_000, maxConcurrency: Number(options["max-concurrency"]),
    });
  console.error(`[collect-${batch}] dryRun=${dryRun} designs=${designs.length} queries=${queries.length}...`);
  await collectJudgmentTable(queries, models, {
    evidenceByQuery, designs, regimes: [{ name: "default", routeSize: 64, verdictSize: 24 }],
    requestedOnly: true, stopAfterRoute: options.stage === "route", dryRun,
    onPage({ stage, phase, model, cached, page }) {
      const key = (batch === "batch-2b" ? phase : stage) + ":" + model;
      const cur = stats.get(key) ?? { pages: 0, cached: 0, estTokens: 0, upperTokens: 0,
        estCostUsd: 0, upperCostUsd: 0, maxPageUpper: 0 };
      cur.pages++;
      if (cached) cur.cached++;
      else {
        cur.estTokens += page.estimatedTokens;
        cur.upperTokens += page.upperBoundTokens;
        cur.estCostUsd += computeUsageCostUsd(model, { inputTokens: page.estimatedTokens, outputTokens: 0 });
        cur.upperCostUsd += computeUsageCostUsd(model, { inputTokens: page.upperBoundTokens, outputTokens: 0 });
        cur.maxPageUpper = Math.max(cur.maxPageUpper, page.upperBoundTokens);
      }
      stats.set(key, cur);
      if (!dryRun && ++seen % 100 === 0) console.error(`[collect-${batch}] processed ${seen} pages...`);
    },
  }, port, path.join(outDir, "table.jsonl"));
  const totals = { totalUncachedPages: 0, totalEstTokens: 0, totalUpperTokens: 0, totalEstCostUsd: 0, totalUpperCostUsd: 0 };
  for (const s of stats.values()) {
    totals.totalUncachedPages += s.pages - s.cached;
    totals.totalEstTokens += s.estTokens;
    totals.totalUpperTokens += s.upperTokens;
    totals.totalEstCostUsd += s.estCostUsd;
    totals.totalUpperCostUsd += s.upperCostUsd;
  }
  console.log(JSON.stringify({ stage: options.stage, dryRun, designs: designs.length, ...totals,
    [batch === "batch-2b" ? "byPhaseModel" : "byStageModel"]: Object.fromEntries(stats) }, null, 2));
}

const liveOptions = {
  "max-concurrency": { type: "string", default: "1" }, "retry-failed": { type: "string" },
} as const;

function retryIds(file: string | undefined) {
  if (file === undefined) return undefined;
  const raw = readFileSync(file, "utf8").trim();
  const ids: unknown = raw.startsWith("[") ? JSON.parse(raw) : raw.split(/[\s,]+/);
  if (!Array.isArray(ids) || !ids.length ||
      ids.some(id => typeof id !== "string" || !/^[\w-]+\.s\d+$/.test(id)))
    throw new Error("--retry-failed expects a list of requestHash.sN draw IDs: " + file);
  return new Set<string>(ids);
}

function liveSettings(values: { batch: string; "max-concurrency": string; "retry-failed"?: string }) {
  const maxConcurrency = Number(values["max-concurrency"]);
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 4)
    throw new Error("--max-concurrency must be an integer from 1 to 4");
  return { batchId: values.batch, workDir: WORK_DIR, outDir: path.join(WORK_DIR, values.batch),
    maxConcurrency, retryFailedIds: retryIds(values["retry-failed"]), timeoutMs: 90_000 };
}

const commands: Record<string, { summary: string; run: Command }> = {
  snapshots: {
    summary:
      "materialize pinned repository checkouts [--repos a,b] [--mirrors DIR]",
    run(argv) {
      const { values } = parseArgs({
        args: argv,
        options: { repos: { type: "string" }, mirrors: { type: "string" } },
      });
      const names = values.repos?.split(",") ?? Object.keys(pinnedRepos());
      for (const name of names) {
        const { dir, created } = materializeSnapshot(name, values.mirrors);
        console.log(`${created ? "created" : "present"}  ${name}  ${dir}`);
      }
    },
  },
  "freeze-registry": {
    summary: "compile, verify hashes, and write eval/registry.json",
    run() {
      const reg = compileRegistry({ includeNewSets: true });
      verifySourceHashes(reg.queries);
      writeFileSync(
        path.join(EVAL_DIR, "registry.json"),
        JSON.stringify(reg, null, 2) + "\n",
      );
      console.log(`digest=${reg.digest}`);
      console.log(`confirmDigest=${confirmDigestOf(reg)}`);
      console.log(`counts=${JSON.stringify(reg.counts)}`);
    },
  },
  ceilings: {
    summary:
      "run Phase 0 free groundwork (shortlist, timing, csj misses, cost surface, oracle Gate 0) [--repos a,b] [--timing-repeats N]",
    async run(argv) {
      const { values } = parseArgs({
        args: argv,
        options: {
          repos: { type: "string" },
          "timing-repeats": { type: "string", default: "1" },
          "skip-timing": { type: "boolean", default: false },
        },
      });
      const registry = loadRegistry();
      const repos = values.repos?.split(",");
      const devRepos =
        repos ??
        [...new Set(registry.queries.filter((q) => q.split === "dev").map((q) => q.repo))];

      console.error("[phase0] 1/5 shortlist ceilings...");
      const shortlist = await measureShortlistCeilings(registry, { repos });
      console.error("[phase0] 2/5 csj historical miss classification...");
      const misses = await classifyCsjBenchMisses(registry, BENCH_CSJ_DIR);
      console.error("[phase0] 3/5 free cost surface...");
      const costs = await computeCostSurface(registry, { repos });
      console.error("[phase0] 4/5 free oracle ceilings (Gate 0)...");
      const designs: DesignConfig[] = [
        {
          ...presetDesign("better-shortlist-jev"),
          id: "lexical-only-jev",
          shortlist: { channel: "lexical", k: 64 },
        },
        presetDesign("better-shortlist-jev"),
        presetDesign("mixed-jev-gemini"),
        presetDesign("escalation-default"),
        presetDesign("wide-judging"),
        presetDesign("one-shot-map"),
        presetDesign("cached-map-luna"),
      ];
      const oracle = await evaluateOracleCeilings(registry, designs, {
        repos,
        benchCsjDir: BENCH_CSJ_DIR,
      });
      let timing;
      if (!values["skip-timing"]) {
        console.error("[phase0] 5/5 cold & warm index timing...");
        timing = await benchmarkIndexTiming(devRepos, {
          repeats: Number(values["timing-repeats"]),
        });
      }
      const md = renderCeilingsMarkdown({ shortlist, timing, misses, costs, oracle });
      mkdirSync(WORK_DIR, { recursive: true });
      writeFileSync(
        path.join(WORK_DIR, "phase0-ceilings.json"),
        JSON.stringify({ shortlist, timing, misses, costs, oracle }, null, 2) + "\n",
      );
      writeFileSync(path.join(EVAL_DIR, "PHASE0-REPORT.md"), md + "\n");
      console.log(md);
    },
  },
  calibrate: {
    summary:
      "run Batch 1 calibration [--smoke] [--models a,b] [--max-concurrency N]",
    async run(argv) {
      const { values } = parseArgs({
        args: argv,
        options: {
          smoke: { type: "boolean", default: false },
          models: {
            type: "string",
            default: "jev-1.13.0,jev-1.14.0,gemini-decision-2,gpt-6-luna",
          },
          "max-concurrency": { type: "string", default: "1" },
        },
      });
      const registry = loadRegistry();
      const queries = selectCalibrationQueries(registry);
      verifySourceHashes(queries);
      const models = values.models.split(",") as ModelPin[];
      const sgrepCache = await prepareIsolatedSgrepCache(
        path.join(WORK_DIR, "sgrep"),
      );
      const evMap = new Map();
      const byRepo = new Map<string, RegistryQuery[]>();
      for (const q of queries) {
        const list = byRepo.get(q.repo);
        if (list) list.push(q);
        else byRepo.set(q.repo, [q]);
      }
      for (const [repo, qs] of byRepo) {
        const loaded = await loadIndex(requireSnapshot(repo), false);
        for (const q of qs) {
          const retrieval = retrieve(loaded.index, q.query);
          const sg = await runSgrep(loaded.corpus, q.query, {
            cacheDir: sgrepCache,
          });
          const sl = buildShortlist({
            corpus: loaded.corpus,
            index: loaded.index,
            retrieval,
            sgrepHits: sg.hits,
            channel: "union",
            k: 1000,
          });
          evMap.set(q.id, {
            corpus: loaded.corpus,
            retrieval,
            shortlistFiles: sl.files,
            shortlistSpans: sl.spans,
            inbound: loaded.inbound,
          });
        }
      }
      const fullPlan = buildCalibrationPlan(queries, evMap, models);
      const plan = values.smoke
        ? fullPlan.filter(
            (item) =>
              (item.queryId === "r1" &&
                item.sampleId === 0 &&
                (item.stateRegime === "16" || item.stateRegime === "6")) ||
              item.cacheProbe !== undefined,
          )
        : fullPlan;
      const judgePort = createManagedJudgePort({
        getCodec,
        resolveKey: (p) => resolveApiKey(p),
        ledgerPath: path.join(EVAL_DIR, "LEDGER.md"),
        workDir: WORK_DIR,
        batchId: "batch-1-calibration",
        split: "dev",
        timeoutMs: 60_000,
        maxConcurrency: Number(values["max-concurrency"]),
      });
      const outDir = path.join(
        WORK_DIR,
        values.smoke ? "batch1-smoke" : "batch1-calibration",
      );
      rmSync(path.join(outDir, "calibration.jsonl"), { force: true });
      console.error(
        `[batch1] running ${plan.length} request(s) (${values.smoke ? "smoke" : "full"}) across ${models.join(", ")}...`,
      );
      const records = await runCalibrationBatch(plan, judgePort, outDir);
      const analysis = analyzeCalibration(records);
      writeFileSync(
        path.join(outDir, "analysis.json"),
        JSON.stringify(analysis, null, 2) + "\n",
      );
      console.log(JSON.stringify(analysis, null, 2));
    },
  },
  "baseline-csj": {
    summary:
      "run live csj 1.2.0 baselines on dev [--models jev-1.13.0,jev-1.14.0] [--batch batch-2a-csj-baselines] [--repeat 0]",
    async run(argv) {
      const { values } = parseArgs({
        args: argv,
        options: {
          models: { type: "string", default: "jev-1.13.0,jev-1.14.0" },
          batch: { type: "string", default: "batch-2a-csj-baselines" },
          repeat: { type: "string", default: "0" },
        },
      });
      const registry = loadRegistry();
      const queries = selectQueries(registry, { split: "dev" });
      verifySourceHashes(queries);
      const models = values.models.split(",") as CsjModel[];
      const repeat = Number(values.repeat);
      const apiKey = resolveApiKey("typesafe");
      const guard = new BudgetGuard({
        ledgerPath: path.join(EVAL_DIR, "LEDGER.md"),
        workDir: WORK_DIR,
        batchId: values.batch,
        split: "dev",
      });
      const outDir = path.join(WORK_DIR, values.batch);
      mkdirSync(outDir, { recursive: true });
      const allRuns: CsjRun[] = [];
      const scoredByModel: Record<string, ScoredQueryRun[]> = {};
      for (const model of models) {
        console.error(`[baseline-csj] warming lexical cache for ${model}...`);
        const warmed = await warmCsjCache(queries, { workDir: WORK_DIR, model });
        console.error(`[baseline-csj] warmed ${warmed} roots; running ${queries.length} dev queries on ${model}...`);
        const scored: ScoredQueryRun[] = [];
        for (let i = 0; i < queries.length; i++) {
          const q = queries[i]!;
          const run = await runCsj(q, { guard, model, repeat, apiKey });
          allRuns.push(run);
          scored.push(scoreRun(q, run));
          if ((i + 1) % 25 === 0 || i + 1 === queries.length) {
            const m = aggregateMetrics(scored);
            console.error(
              `[baseline-csj] ${model} ${i + 1}/${queries.length} ` +
                `file@1=${(m.fileHit1.rate * 100).toFixed(1)}% ` +
                `reg@1=${(m.regionHit1.rate * 100).toFixed(1)}% ` +
                `meanCost=$${m.meanCostUsd.toFixed(6)} p50=${m.medianWallMs.toFixed(0)}ms`,
            );
          }
        }
        scoredByModel[model] = scored;
      }
      const summary: Record<string, unknown> = {};
      for (const model of models) {
        const rows = scoredByModel[model]!;
        summary[model] = {
          overall: aggregateMetrics(rows),
          byStratum: aggregateByStratum(rows),
        };
      }
      if (scoredByModel["jev-1.13.0"] && scoredByModel["jev-1.14.0"]) {
        summary.comparison_114_vs_113 = {
          regionHit1: pairedSignTest(scoredByModel["jev-1.13.0"], scoredByModel["jev-1.14.0"], "regionHit1"),
          fileHit1: pairedSignTest(scoredByModel["jev-1.13.0"], scoredByModel["jev-1.14.0"], "fileHit1"),
        };
      }
      writeFileSync(
        path.join(outDir, "runs.jsonl"),
        allRuns.map((r) => JSON.stringify(r)).join("\n") + "\n",
      );
      writeFileSync(
        path.join(outDir, "scored.json"),
        JSON.stringify(scoredByModel, null, 2) + "\n",
      );
      writeFileSync(
        path.join(outDir, "summary.json"),
        JSON.stringify(summary, null, 2) + "\n",
      );
      console.log(JSON.stringify(summary, null, 2));
    },
  },
  "local-timing": {
    summary:
      "measure free warm/cold local timings + sgrep-only baseline on dev [--repeats 1]",
    async run(argv) {
      const { values } = parseArgs({
        args: argv,
        options: { repeats: { type: "string", default: "1" } },
      });
      const registry = loadRegistry();
      const dev = selectQueries(registry, { split: "dev" });
      verifySourceHashes(dev);
      const outDir = path.join(WORK_DIR, "batch-2b");
      mkdirSync(outDir, { recursive: true });
      console.error("[local-timing] measuring warm/cold dcs lexical, sgrep, CLI residual, and csj deltas...");
      const timing = await measureLocalTimings(registry, {
        workDir: path.join(WORK_DIR, "timing-tmp"),
        repeats: Number(values.repeats),
      });
      writeFileSync(
        path.join(outDir, "local-timing.json"),
        JSON.stringify(timing, null, 2) + "\n",
      );
      console.error("[local-timing] scoring free sgrep-only baseline on 157 dev queries...");
      const { sgrepOnlyRuns } = await buildDevEvidenceSource(dev);
      writeFileSync(
        path.join(outDir, "sgrep-only.json"),
        JSON.stringify(sgrepOnlyRuns, null, 2) + "\n",
      );
      console.log(JSON.stringify({ timing, sgrepOnly: aggregateMetrics(sgrepOnlyRuns) }, null, 2));
    },
  },
  "collect-table": {
    summary: "collect or dry-run Batch 2b judgment table on dev [--stage route|all] [--dry-run] [--batch batch-2b-judgment-table] [--max-concurrency 2]",
    async run(argv) {
      const { values } = parseArgs({ args: argv, options: { ...collectOptions,
        batch: { type: "string", default: "batch-2b-judgment-table" }, stage: { type: "string", default: "all" },
      } });
      if (values.stage !== "route" && values.stage !== "all") throw new Error("--stage must be route or all");
      await collectTable("batch-2b", buildBatch2bCollectionDesigns(), values);
    },
  },
  "simulate-batch2b": {
    summary: "run offline Batch 2b simulation, cascade composition, LORO-CV, and Gate 2 Pareto screen",
    run: () => simulateBatch("batch-2b"),
  },
  "collect-batch2c": {
    summary: "collect or dry-run Batch 2c judgment table on dev [--dry-run] [--include-lean] [--batch batch-2c-pareto-probe] [--max-concurrency 2] [--retry-failed id1,id2]",
    async run(argv) {
      const { values } = parseArgs({ args: argv, options: { ...collectOptions,
        batch: { type: "string", default: "batch-2c-pareto-probe" }, "include-lean": { type: "boolean" },
        "retry-failed": { type: "string" },
      } });
      const designs = values["include-lean"] ? buildBatch2cLeanCollectionDesigns() : buildBatch2cCollectionDesigns();
      await collectTable("batch-2c", designs, values);
    },
  },
  "simulate-batch2c": {
    summary: "run Batch 2c simulation [--include-lean] (parallel timing, compact/escalating/mixed designs, LORO-CV, Pareto report)",
    run(argv) {
      const { values } = parseArgs({ args: argv, options: { "include-lean": { type: "boolean" } } });
      return simulateBatch("batch-2c", values["include-lean"]);
    },
  },
  "live-dev": {
    summary: "verify Batch 3 on dev [--designs id,id] [--batch id] [--skip-cold-timing] [--max-concurrency N] [--retry-failed path]",
    async run(argv) {
      const { values } = parseArgs({ args: argv, options: { ...liveOptions,
        designs: { type: "string", default: Object.keys(BATCH3_CANDIDATES).join(",") },
        batch: { type: "string", default: "batch-3-live-dev" }, "skip-cold-timing": { type: "boolean", default: false },
      } });
      const designs = values.designs.split(",").map(id => resolveEvalDesign(id.trim()));
      const opts = liveSettings(values);
      const judge = createManagedJudgePort({ ...opts, getCodec, resolveKey: resolveApiKey, split: "dev" });
      const { registry, queries, table, replay, timing, csjBaselineRows } = simulationInputs("batch-2c");
      if (queries.length !== 157) throw new Error("Expected 157 frozen dev queries");
      const parallelLocal = parallelLocalTiming(timing);
      const measured = await loadParallelTimings(queries, opts, values["skip-cold-timing"]);
      const cliStartupMs = measured?.cliStartupMs ?? await measureCliStartup();
      const simulations = await withDcsCache(WORK_DIR, async () => {
        const { evidenceByQuery } = await buildDevEvidenceSource(queries);
        return simulateBatch2cDesigns(registry, evidenceByQuery, table, replay, designs);
      });
      const reports = [];
      for (const { design, traces } of simulations) {
        console.error(`[live-dev] ${design.id}: ${queries.length} queries`);
        const runsPath = path.join(opts.outDir, design.id + ".jsonl");
        const live = await runLiveDesign(queries, { ...opts, design, runsPath, repeats: 1, cliStartupMs, judge });
        const fidelity = evaluateSimulationFidelity({ queries, design, ...live, traces, parallelLocal });
        reports.push({ ...compareLiveRuns(queries, live, csjBaselineRows, measured), design, fidelity });
      }
      writeJsonAtomic(path.join(opts.outDir, "summary.json"), { registryDigest: registry.digest, cliStartupMs, reports });
      const md = ["# Batch 3 · Live development verification", ...reports.map(r => renderComparison(r, r.fidelity))].join("\n\n");
      writeFileSync(path.join(EVAL_DIR, "BATCH3-REPORT.md"), md);
      console.log(md);
      if (reports.some(r => r.locationErrors.length)) process.exitCode = 1;
    },
  },
  confirm: {
    summary: "one-look paired run --confirm --design id [--resume] [--repeats 2] [--batch id] [--stress] [--stress-batch id] [--max-concurrency N] [--retry-failed path]",
    async run(argv) {
      const { values } = parseArgs({ args: argv, options: { ...liveOptions,
        confirm: { type: "boolean", default: false }, resume: { type: "boolean", default: false },
        design: { type: "string" }, repeats: { type: "string", default: "2" },
        batch: { type: "string", default: "batch-4-confirm" }, stress: { type: "boolean", default: false },
        "stress-batch": { type: "string", default: "batch-4-stress" },
      } });
      if (!values.confirm || !values.design) throw new Error("Confirmation requires --confirm and --design <id>");
      const opts = liveSettings(values);
      const design = resolveEvalDesign(values.design);
      const report = await runConfirmation(loadRegistry(), { ...opts, design, evalDir: EVAL_DIR,
        confirmFlag: values.confirm, resume: values.resume, repeats: Number(values.repeats),
        stressBatch: values.stress ? values["stress-batch"] : undefined });
      console.log(report.markdown);
      if (report.locationErrors.length) process.exitCode = 1;
    },
  },
};

const [name, ...rest] = process.argv.slice(2);
const command = name ? commands[name] : undefined;
if (!command) {
  console.error(
    "Usage: node eval/cli.ts <command> [options]\n\n" +
      Object.entries(commands)
        .map(([key, c]) => `  ${key.padEnd(16)} ${c.summary}`)
        .join("\n"),
  );
  process.exitCode = name ? 2 : 0;
} else await command.run(rest);
