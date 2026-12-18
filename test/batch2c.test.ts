import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { RepoLocalTiming } from "../eval/lib/batch2b.ts";
import {
  buildBatch2cCollectionDesigns, buildBatch2cDesigns, evaluateBatch2c, parallelLocalTiming,
  renderBatch2cMarkdown, simulateBatch2cDesigns, type Batch2cSimulation, type Batch2cTrace,
} from "../eval/lib/batch2c.ts";
import { scoreRun } from "../eval/lib/metrics.ts";
import { MissingJudgmentError } from "../eval/lib/simulate.ts";
import { collectJudgmentTable, loadJudgmentTable } from "../eval/lib/table.ts";
import type { Registry, RegistryQuery } from "../eval/lib/types.ts";
import { indexFileText } from "../src/corpus/cards.ts";
import type { Answer, JudgePort } from "../src/judge.ts";
import type { LocalEvidence, PolicyResult } from "../src/policy.ts";
import { prepareRequest } from "../src/providers/index.ts";

const gemini = "gemini-decision-2", jev = "jev-1.14.0";
const hit: PolicyResult = { path: "owner.py", start: 1, end: 6, headline: "owner", role: "impl",
  direct: 0.9, relevance: 0.9, score: 1, text: "owner", sources: ["bm25"] };

function query(id: string, repo: string, negative = false): RegistryQuery {
  return { id, repo, commit: "abc", split: "dev", query: "find " + id, origin: "fixture", sourceHashes: {},
    stratum: negative ? "negative" : "scale", csjSubdir: repo === "cpython" ? "Lib" : undefined,
    gold: negative ? { kind: "negative" } : { kind: "positive", files: [hit.path], regions: [hit] } };
}

function registry(queries: RegistryQuery[]): Registry {
  return { queries, version: 1, digest: "fixture", frozenAt: "today", scoringVersion: "1",
    counts: { total: queries.length, bySplit: { dev: queries.length, confirm: 0, stress: 0 },
      byStratum: { regression: 0, "csj-misses": 0, "agent-tasks": 0, "wording-mismatch": 0, scale: 0, negative: 0 } } };
}

function timing(repo: string): RepoLocalTiming {
  return { repo, dcsLexicalWarmMs: 25, dcsLexicalColdMs: 50, dcsSgrepWarmMs: 20, dcsSgrepColdMs: 80,
    dcsUnionWarmSerialMs: 45, dcsUnionColdSerialMs: 130, dcsCliResidualMs: 5,
    csjColdDeltaBySubdir: { "": 40, Lib: 200 } };
}

it("builds the 36 compact and 52 conditional policies with distinct route and evidence budgets", () => {
  const designs = buildBatch2cDesigns();
  const collection = buildBatch2cCollectionDesigns();
  expect(collection.map(d => d.id)).toEqual(designs.map(d => d.id));
  expect(collection.filter(d => d.escalation).every(d => d.shortlist.k === 64)).toBe(true);
  expect(designs).toHaveLength(88);
  expect(new Set(designs.map(d => d.id)).size).toBe(88);
  expect(new Set(designs.map(({ id: _id, ...policy }) => JSON.stringify(policy))).size).toBe(88);
  const counts = { DG: 0, DGwideG: 0, DGwideJ: 0, B: 0, BwideG: 0 };
  for (const d of designs) {
    const k = d.route!.maxFiles, mixed = d.route!.model === jev;
    const { topFiles, maxRegions } = d.verdict!;
    const extra = d.escalation;
    expect(d).toMatchObject({ mode: "two-stage", shortlist: { channel: "union", k },
      route: { model: mixed ? jev : gemini, questionForm: mixed ? "choice16" : "yesno",
        representation: "compact-card", includeKind: false, includeExistence: false },
      verdict: { model: gemini, includeRole: false, includeExistence: false },
      scoring: { definitionWeight: 0, lexicalBlend: 0.2, semanticWeight: 0.1, routeWeight: 0.7,
        absenceSignal: "verdictDirect", top: 10, maxPerFile: 2 } });
    expect(mixed ? [32, 48, 64] : [16, 24, 32]).toContain(k);
    expect(mixed ? [[4, 8], [5, 10], [6, 12]] : [[3, 6], [4, 8], [4, 10]]).toContainEqual([topFiles, maxRegions]);
    if (!extra) {
      counts[mixed ? "B" : "DG"]++;
      continue;
    }
    counts[mixed ? "BwideG" : extra.model === jev ? "DGwideJ" : "DGwideG"]++;
    expect(extra).toMatchObject({ enabled: true, strategy: "wide-cards", metric: "verdictDirect",
      maxFiles: 64 - k, maxRegions: 8, questionForm: extra.model === jev ? "choice16" : "yesno" });
    expect(mixed ? [0.15, 0.25] : [0.15, 0.25, 0.35]).toContain(extra.triggerBelow);
    if (mixed) expect([k, topFiles, maxRegions, extra.model]).toEqual([32, 4, 8, gemini]);
    else expect(k <= 24 && maxRegions <= 8).toBe(true);
  }
  expect(counts).toEqual({ DG: 18, DGwideG: 24, DGwideJ: 24, B: 18, BwideG: 4 });
});

const judge: JudgePort = async req => {
  const p = req.stage === "verdict" && req.state.query === "find uncertain" ? 0.1 : 0.9;
  const answers = new Map<string, Answer>();
  for (const q of req.questions) {
    if (q.kind === "yes") answers.set(q.id, { kind: "yes", p });
    if (q.kind === "score") answers.set(q.id, { kind: "score", mean: 3 * p, p: [1 - p, 0, 0, p], confidence: 1 });
    if (q.kind === "choice") answers.set(q.id, { kind: "choice", key: q.options[1]!.key, confidence: 1,
      p: Object.fromEntries(q.options.map((o, i) => [o.key, Number(i === 1)])) });
  }
  return { answers, receipts: prepareRequest(req).pages.map(page => ({
    ...page, questionCount: page.questions.length, stage: req.stage, sampleId: 0, cacheHit: false,
    reportedModel: req.model, requestedModel: req.model, longContext: false,
    usage: { inputTokens: 1, outputTokens: 0 }, costUsd: 0, latencyMs: 1,
  })) };
};

it("collects only fired stages and projects all 88 policies without missing cells", async () => {
  const dev = [query("uncertain", "a"), query("confident", "b")];
  const data = registry([...dev, { ...query("locked", "secret"), split: "confirm" }]);
  const source = Array.from({ length: 4 }, (_, i) => `def find_${i}():\n${"    pass\n".repeat(5)}`).join("");
  const files = Array.from({ length: 64 }, (_, i) => indexFileText(`p${i}.py`, source, 0, source.length));
  const corpus = { root: "/fixture", files: [...files].reverse(), chunks: files.flatMap(f => f.chunks),
    byPath: new Map(files.map(f => [f.path, f])), skipped: [], skippedSource: 0, skippedProse: 0, skippedLarge: 0, skippedBudget: 0 };
  const evidenceByQuery = (_id: string, _channel: string, k: number): LocalEvidence => ({
    corpus, retrieval: { byPath: new Map(), files: [], queryTokens: ["find"], codeHits: [] }, inbound: {},
    shortlistSpans: [], shortlistFiles: files.slice(0, k).map(({ path }, i) => ({ path, rank: i + 1, channels: ["sgrep"] })),
  });
  const dir = await mkdtemp(join(tmpdir(), "batch2c-test-"));
  try {
    const path = join(dir, "judgments.jsonl");
    const stages = new Set<string>();
    const wideMenus = new Set<string>();
    await collectJudgmentTable(dev, [jev, gemini], {
      designs: buildBatch2cCollectionDesigns(), evidenceByQuery, requestedOnly: true,
      onPage: ({ queryId, stage, model, page }) => {
        stages.add([queryId, stage, model].join("/"));
        if (stage === "escalate" && model === jev)
          for (const question of page.questions) wideMenus.add(question.id);
      },
    }, judge, path);
    const initial = [`route/${jev}`, `route/${gemini}`, `verdict/${gemini}`];
    expect(stages).toEqual(new Set([
      ...initial.map(s => "confident/" + s), ...initial.map(s => "uncertain/" + s),
      `uncertain/escalate/${jev}`, `uncertain/escalate/${gemini}`, `uncertain/escalate-verdict/${gemini}`,
    ]));
    // The K=24 menu must start at file 25 in union order, not fall back to reverse corpus order.
    expect(wideMenus).toContain("choice16:" + JSON.stringify(files.slice(24, 40).map(f => f.path)));
    const table = loadJudgmentTable(path);
    const opts = { bytesPerToken: { default: 3 }, latencyByModel: {
      [jev]: { interceptMs: 30, msPerToken: 0, msPerQuestion: -5 },
      [gemini]: { interceptMs: 70, msPerToken: 0, msPerQuestion: 0 },
    } };
    const simulations = await simulateBatch2cDesigns(data, evidenceByQuery, table, opts);
    expect(simulations).toHaveLength(88);
    for (const { design, traces } of simulations) {
      expect(traces.size).toBe(2);
      const firstMs = design.route!.model === jev ? 100 : 140;
      const extra = design.escalation;
      const confident = traces.get("confident")!, uncertain = traces.get("uncertain")!;
      expect(confident).toMatchObject({ escalated: false, pages: 2, verdictDirect: 0.9, apiMs: firstMs });
      expect(uncertain).toMatchObject({ escalated: !!extra, pages: extra ? 4 : 2, verdictDirect: extra ? 0.9 : 0.1,
        apiMs: firstMs + (extra ? extra.model === jev ? 100 : 140 : 0) });
      expect(uncertain.results.length).toBeGreaterThan(0);
      if (extra) {
        expect(uncertain.tokens).toBeGreaterThan(confident.tokens);
        expect(uncertain.costUsd).toBeGreaterThan(confident.costUsd);
      }
    }
    await expect(simulateBatch2cDesigns(data, evidenceByQuery, table, { ...opts, sampleId: 1 }))
      .rejects.toBeInstanceOf(MissingJudgmentError);
    const report = evaluateBatch2c({ registry: data, simulations, timing: { a: timing("a"), b: timing("b") },
      csjBaselineRows: dev.map(q => baseline(q)) });
    expect(report.candidates).toHaveLength(440);
    expect(report.top2).toEqual([]);
    expect(report.candidates.filter(c => c.escalationRate === 0.5)).toHaveLength(52 * 5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("overlaps lexical work with sgrep, counting CLI residual once unless measured directly", () => {
  const table = { a: { ...timing("a"), dcsLexicalWarmMs: 36 }, b: timing("b") };
  expect(parallelLocalTiming(table, { b: { warmMs: 22, coldMs: 88 } })).toEqual({
    a: { warmMs: 36, coldMs: 85 }, b: { warmMs: 22, coldMs: 88 },
  });
});

const repos = [...Array.from({ length: 8 }, (_, i) => "repo" + i), "cpython"];
const dev = repos.flatMap(repo => [query(repo, repo), query(repo + "-absent", repo, true)]);
function baseline(q: RegistryQuery, found = false) {
  return scoreRun(q, { queryId: q.id, arm: "csj", results: found ? [hit] : [], repeat: 0,
    absent: q.gold.kind === "negative", requests: 2, inputTokens: 100, costUsd: 100, wallMs: q.repo === "cpython" ? 400 : 100 });
}
const input = {
  registry: registry(dev),
  timing: Object.fromEntries(repos.map(repo => [repo, timing(repo)])),
  csjBaselineRows: dev.map(q => baseline(q)),
};

function simulation(id: string, adjust: (q: RegistryQuery) => Partial<Batch2cTrace> = () => ({}),
  queries = dev): Batch2cSimulation {
  const base = buildBatch2cDesigns().find(d => d.escalation)!;
  return { design: { ...base, id }, traces: new Map(queries.map(q => [q.id, {
    queryId: q.id, repo: q.repo, stratum: q.stratum, results: [hit],
    verdictDirect: q.gold.kind === "negative" ? 0.1 : 0.2, escalated: q.gold.kind === "negative",
    costUsd: 70, tokens: 50, pages: 2, apiMs: q.repo === "cpython" ? 500 : 125,
    ...adjust(q),
  }])) };
}

it("sweeps absence without changing paid work, matching p90 on whole repos and cold timing by csj root", () => {
  const report = evaluateBatch2c({ ...input, csj114Rows: input.csjBaselineRows,
    sgrepOnlyRows: input.csjBaselineRows.map(r => ({ ...r, costUsd: 0 })), simulations: [simulation("edge")] });
  expect(report.baselines.map(b => b.id)).toEqual(["csj", "csj-jev-1.14.0", "sgrep-only"]);
  expect(report.csj.p90WallMs).toBe(400);
  expect(report.csjNonCpythonP90).toBe(100);
  expect(report.csjColdMedianMs).toBe(140);
  expect(report.candidates.map(c => [c.absenceBelow, c.passesUserBar])).toEqual([
    [0.05, false], [0.10, false], [0.15, true], [0.20, true], [0.25, false],
  ]);
  expect(report.top2).toMatchObject([{ designId: "edge", design: { scoring: { absenceBelow: 0.15 } },
    regionSignTest: { wins: 9, losses: 0, pValue: 1 / 512 }, fileSignTest: { wins: 9 },
    metrics: { meanCostUsd: 70, medianWallMs: 150, p90WallMs: 525 }, escalationRate: 0.5,
    warmP90MatchedMs: 150, coldMedianWallMs: 210, passCostStrict: true, passesUserBar: true }]);
  expect(report.frontier.map(p => p.id)).toEqual(["sgrep-only", "edge/a0.15"]);
  expect(report.candidates.every(c => c.metrics.meanCostUsd === 70 && c.metrics.meanRequests === 2)).toBe(true);
  const md = renderBatch2cMarkdown(report);
  for (const label of ["edge/a0.15", "50.0%", "Matched p90", "9/9", "LORO pooled", "Pareto frontier"])
    expect(md).toContain(label);
});

it("rejects single-gate misses and distinguishes a 30% saving from any strict saving", () => {
  const simulations = [
    simulation("expensive", () => ({ costUsd: 71 })),
    simulation("equal", () => ({ costUsd: 100 })),
    simulation("tail", q => q.repo === "repo0" ? { apiMs: 126 } : {}),
    simulation("few wins", q => repos.indexOf(q.repo) < 4 ? {} : { results: [] }),
    simulation("missed negatives", q => repos.indexOf(q.repo) < 2 ? { verdictDirect: 1 } : {}),
    simulation("false absences", q => repos.indexOf(q.repo) < 2 ? { verdictDirect: 0 } : {}),
  ];
  const report = evaluateBatch2c({ ...input, simulations });
  expect(report.top2).toEqual([]);
  expect(report.candidates.filter(c => c.absenceBelow === 0.15)).toMatchObject([
    { passCost30: false, passCostStrict: true }, { passCost30: false, passCostStrict: false },
    { failures: ["passWarmP90Matched_150"], warmP90MatchedMs: 151 },
    { failures: ["passRegionSign"], regionSignTest: { pValue: 1 / 16 } },
    { failures: ["passAbsence"] }, { failures: ["passAbsence"] },
  ]);
  const measured = (warmMs: number, coldMs: number) => evaluateBatch2c({ ...input, simulations: [simulation("slow")],
    parallelTiming: Object.fromEntries(repos.map(repo => [repo, { warmMs, coldMs }])) });
  expect(measured(25, 86).candidates[2]!.failures).toEqual(["passColdP50_150"]);
  const slow = measured(26, 85);
  expect(slow.candidates[2]!.passWarmP50_150).toBe(false);
  expect(slow.loroCv.folds.every(f => !f.feasible && f.designId === null)).toBe(true);
  expect(slow.loroCv.heldOutMetrics).toBeNull();
  expect(renderBatch2cMarkdown(slow)).toContain("No design passed");
});

it("allows a single absence miss each way but rejects a file-only stratum regression", () => {
  const fileOnly = repos.slice(0, 2).map((repo, i): RegistryQuery => ({
    ...query("extra" + i, repo), stratum: "agent-tasks", gold: { kind: "positive", files: [hit.path], regions: [] },
  }));
  const queries = [...dev, ...fileOnly];
  const report = evaluateBatch2c({ ...input, registry: registry(queries),
    csjBaselineRows: [...input.csjBaselineRows, ...fileOnly.map(q => baseline(q, true))],
    simulations: [simulation("regressed", q => {
      if (q.stratum === "agent-tasks") return { results: [] };
      return q.repo === "repo0" ? { verdictDirect: q.gold.kind === "negative" ? 1 : 0 } : {};
    }, queries)] });
  expect(report.candidates[2]).toMatchObject({ passAbsence: true, passRegionSign: true,
    regionSignTest: { noRegression: true }, fileSignTest: { noRegression: false },
    failures: ["passNoStratumRegression"], passesUserBar: false });
});

it("selects within a one-query tie then picks the cheapest distinct passing policy, not another threshold", () => {
  const simulations = [
    simulation("absolute"),
    simulation("close", q => ({ costUsd: 55, results: q.repo === "repo0" ? [] : [hit] })),
    simulation("cheap", q => ({ costUsd: 20, results: repos.indexOf(q.repo) < 2 ? [] : [hit] })),
    simulation("fails", q => ({ costUsd: 1, results: repos.indexOf(q.repo) < 5 ? [] : [hit] })),
  ];
  const report = evaluateBatch2c({ ...input, simulations });
  expect(report.passing).toBe(6);
  expect(report.top2.map(c => c.designId)).toEqual(["close", "cheap"]);
  expect(report.loroCv.folds).toHaveLength(9);
  expect(report.loroCv.consensus).toBe("absolute/a0.15");
});

it("selects thresholds and policies from training queries only in all nine folds", () => {
  const specialists = repos.map(repo => simulation(repo, q =>
    q.repo === repo ? { results: [], costUsd: 200, verdictDirect: 0.9 } : { costUsd: 50 }));
  const { loroCv } = evaluateBatch2c({ ...input, simulations: [...specialists,
    simulation("costlier", () => ({ costUsd: 60 })), simulation("infeasible", () => ({ costUsd: 71 }))] });
  for (const fold of loroCv.folds) {
    expect(fold.designId).toBe(fold.heldOutRepo + "/a0.15");
    expect(fold.trainScore).toBeCloseTo(0.975);
  }
  expect(loroCv.heldOutMetrics).toMatchObject({ queries: 18, regionHit1: { hits: 0 },
    fileHit1: { hits: 0 }, absenceFlagged: { hits: 0 }, meanCostUsd: 200 });
});

it("does not silently drop a dev trace or use a whole-repo delta for a CPython subdir", () => {
  const complete = simulation("complete");
  const partial = simulation("partial", () => ({}), dev.slice(1));
  expect(() => evaluateBatch2c({ ...input, simulations: [partial] })).toThrow(/partial\/repo0/);
  const wrongRoot = { ...timing("cpython"), csjColdDeltaBySubdir: { "": 40 } };
  expect(() => evaluateBatch2c({ ...input, timing: { ...input.timing, cpython: wrongRoot },
    simulations: [complete] })).toThrow(/cold delta: cpython/);
});
