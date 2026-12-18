import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { indexFileText } from "../src/corpus/cards.ts";
import type { Corpus } from "../src/corpus/types.ts";
import {
  computeUsageCostUsd, type Answer, type JudgePort, type JudgeRequest, type Question,
} from "../src/judge.ts";
import { presetDesign, runPolicy, type LocalEvidence } from "../src/policy.ts";
import { prepareRequest } from "../src/providers/index.ts";
import {
  appendJudgments, collectJudgmentTable, evidenceFor, JudgmentTable, loadJudgmentTable, observations,
  type CollectionOptions,
} from "../eval/lib/table.ts";
import {
  computeParetoFrontier, createTableJudgePort, MissingJudgmentError, simulateDesigns, sweepPolicyGridLoroCv,
} from "../eval/lib/simulate.ts";
import {
  analyzeCalibration, buildCalibrationPlan, runCalibrationBatch, selectCalibrationQueries,
} from "../eval/lib/calibration.ts";
import type { Registry, RegistryQuery } from "../eval/lib/types.ts";

const dirs: string[] = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "table-sim-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function local(count = 20): LocalEvidence {
  const files = Array.from({ length: count }, (_, i) => {
    const path = ["wrapper.py", "caller.py", "docs.md", "tests/test_api.py"][i] ?? `part${i}.py`;
    const source = `def retry_${i}():\n    return ${i}`;
    return indexFileText(path, source, 0, source.length);
  });
  const corpus: Corpus = { root: "/synthetic", files, byPath: new Map(files.map(f => [f.path, f])),
    chunks: files.flatMap(f => f.chunks), skipped: [], skippedSource: 0, skippedProse: 0, skippedLarge: 0, skippedBudget: 0 };
  return { corpus, inbound: {}, shortlistSpans: [], repoCacheKey: "static",
    retrieval: { byPath: new Map(), queryTokens: ["retry"], files: [], codeHits: [] },
    shortlistFiles: files.map(({ path }, i) => ({ path, rank: i + 1, channels: ["lexical"] })) };
}

function query(id = "r1", repo = "verifiers", path = "part7.py"): RegistryQuery {
  return { id, repo, commit: "abc", query: "find retry " + id, stratum: "regression", split: "dev",
    origin: "fixture", sourceHashes: {}, gold: { kind: "positive", files: [path],
      regions: [{ path, start: 1, end: 2 }] } };
}

function decide(q: Question, req: JudgeRequest): Answer {
  const target = req.state.query.includes("negative") ? undefined : req.state.units.find(u => u.unitId?.startsWith("part7.py"));
  const hit = target && q.instructions.split(/\W+/).includes(target.key);
  const p = hit || (q.id === "existence" && target) ? 0.9 : 0.1;
  if (q.kind === "yes") return { kind: "yes", p };
  if (q.kind === "score") return { kind: "score", mean: p * 3, p: [1 - p, 0, 0, p], confidence: 1 };
  const key = q.id === "kind" ? "implementation" : q.id.startsWith("role:") ? "impl" :
    q.options.find(o => o.key === target?.key)?.key ?? "none";
  return { kind: "choice", key, p: Object.fromEntries(q.options.map(o => [o.key, Number(o.key === key)])),
    confidence: 1 };
}

function stub(answer = decide) {
  const requests: JudgeRequest[] = [];
  const judge: JudgePort = async req => {
    requests.push(req);
    return { answers: new Map(req.questions.map(q => [q.id, answer(q, req)])),
      receipts: prepareRequest(req).pages.map(page => {
        const usage = { inputTokens: Math.floor(page.bodyBytes / 2), outputTokens: 0,
          ...(req.state.cacheablePrefix && { cachedTokens: 100, cacheWriteTokens: 10 }) };
        return { requestHash: page.requestHash, provider: page.provider, endpoint: page.endpoint,
          requestedModel: req.model, reportedModel: req.model + "-resolved", stage: req.stage,
          sampleId: req.sampleId ?? 0, cacheHit: false, bodyBytes: page.bodyBytes,
          estimatedTokens: page.estimatedTokens, upperBoundTokens: page.upperBoundTokens,
          questionCount: page.questions.length, usage, costUsd: computeUsageCostUsd(req.model, usage),
          latencyMs: 100 + usage.inputTokens * 0.01 + page.questions.length, longContext: false };
      }) };
  };
  return { judge, requests };
}

it.each(["mixed-jev-gemini", "cached-map-luna"] as const)("replays %s by physical draw, including every receipt", async id => {
  const design = presetDesign(id);
  const q = query(), evidence = local(id === "cached-map-luna" ? 410 : 20);
  const file = join(scratch(), "table.jsonl");
  const { judge } = stub();
  const table = new JudgmentTable();
  const live = await runPolicy(design, q.query, evidence, async req => {
    const result = await judge(req);
    appendJudgments(file, table, observations(q, req, result));
    return result;
  });
  const loaded = loadJudgmentTable(file);
  const replay = createTableJudgePort(loaded, q.id, { mode: "exact" });
  expect(await runPolicy(design, q.query, evidence, replay)).toStrictEqual(live);
  expect(replay.coverage.exactPages).toBe(2);
  expect(loaded.exact(live.receipts[0]!.requestHash)?.receipts).toEqual([live.receipts[0]]);
  const fresh = createTableJudgePort(loaded, q.id, { mode: "projected", sampleId: 1 });
  await expect(runPolicy(design, q.query, evidence, fresh)).rejects.toThrow(MissingJudgmentError);
  expect(fresh.missingCells.length).toBeGreaterThan(0);
});

it("collects the natural union, resumes draws and projects only compatible units and menus", async () => {
  const q = query("union", "verifiers", "part19.py");
  const evidence = local();
  const narrow = presetDesign("better-shortlist-jev");
  narrow.route!.maxFiles = 8;
  narrow.verdict!.includeRole = true;
  narrow.verdict!.maxRegions = 4;
  const wide = presetDesign("wide-judging");
  wide.route!.maxFiles = 12;
  wide.verdict!.maxRegions = 6;
  const file = join(scratch(), "table.jsonl");
  const opts = { designs: [narrow, wide], evidenceByQuery: new Map([[q.id, evidence]]),
    regimes: [{ name: "small", routeSize: 12, verdictSize: 4 }] };
  const { judge, requests } = stub();
  const collect = (sampleId: number) => collectJudgmentTable([q], ["jev-1.14.0"], { ...opts, sampleId }, judge, file);
  await collect(0);
  const count = requests.length;
  expect(requests[0]!.state.units).toHaveLength(12);
  expect(requests.every(r => r.state.units.every(u => !u.unitId!.startsWith("part19.py")))).toBe(true);
  expect(requests.filter(r => r.stage === "verdict").every(r => r.state.units.length === 4)).toBe(true);
  expect(requests.find(r => r.stage === "verdict")!.questions.map(item => item.kind)).toEqual(
    expect.arrayContaining(["yes", "choice", "score"]));
  const table = await collect(0);
  expect(requests).toHaveLength(count);
  await collect(1);
  expect(requests).toHaveLength(count * 2);
  const port = createTableJudgePort(table, q.id, { mode: "projected", stateRegime: "small",
    bytesPerToken: { default: 2 }, latencyModel: { interceptMs: 50, msPerToken: 1, msPerQuestion: 0 } });
  const live = await runPolicy(narrow, q.query, evidence, stub().judge);
  const replay = await runPolicy(narrow, q.query, evidence, port);
  expect(replay.output).toStrictEqual(live.output);
  expect(port.coverage.exactPages).toBe(0);
  expect(port.modeled[0]!.latencyMs).toBe(50 + Math.ceil(live.receipts[0]!.bodyBytes / 2));
  expect(port.modeled[0]!.costUsd).toBeCloseTo(Math.ceil(live.receipts[0]!.bodyBytes / 2) * 0.042e-6, 12);
  wide.route!.maxFiles = 13;
  await expect(runPolicy(wide, q.query, evidence, port)).rejects.toThrow(MissingJudgmentError);
  expect(port.missingCells).toMatchObject([{ questionId: "route:part12.py" }]);
  wide.route!.maxFiles = 12;
  evidence.corpus.byPath.get("part7.py")!.summary = "updated file text";
  await expect(runPolicy(wide, q.query, evidence, port)).rejects.toThrow(MissingJudgmentError);
  expect(port.missingCells.at(-1)?.questionId).toBe("route:part7.py");
});

it("collects only requested models and questions and projects nested route and verdict budgets", async () => {
  const q = query(), base = local(96);
  const evidenceByQuery = (_id: string, channel: string, k: number) => {
    const start = channel === "lexical" ? 0 : 32;
    return { ...base, shortlistFiles: base.shortlistFiles.slice(start, start + k) };
  };
  const designs = (["lexical", "union"] as const).flatMap(channel =>
    [32, 48, 64].flatMap(k => [8, 12, 16, 24].map(maxRegions => {
      const d = presetDesign("mixed-jev-gemini");
      d.id = `${channel}-${k}-${maxRegions}`;
      d.shortlist = { channel, k };
      d.route!.includeKind = false;
      d.verdict = { ...d.verdict!, questionForm: "yesno", topFiles: 24, maxRegions };
      return d;
    })));
  const other = structuredClone(designs[0]!);
  other.id = "lexical-yesno";
  other.route = { ...other.route!, model: "jev-1.13.0", questionForm: "yesno" };
  designs.push(other);
  const { judge, requests } = stub();
  const table = await collectJudgmentTable([q], ["jev-1.14.0", "jev-1.13.0", "gemini-decision-2"],
    { designs, evidenceByQuery, requestedOnly: true }, judge, join(scratch(), "table.jsonl"));
  const routes = requests.filter(r => r.stage === "route");
  expect(routes).toHaveLength(3);
  for (const [i, channel] of ["lexical", "union"].entries()) {
    const req = routes[i]!;
    expect(req.model).toBe("jev-1.14.0");
    expect(req.state.units.map(u => u.unitId)).toEqual(evidenceByQuery(q.id, channel, 64).shortlistFiles.map(f => f.path));
    expect(req.questions.map(item => item.id.split(":")[0])).toEqual(Array(4).fill("choice16"));
  }
  expect(routes[2]!.model).toBe("jev-1.13.0");
  expect(routes[2]!.questions).toHaveLength(32);
  expect(routes[2]!.questions.every(item => item.id.startsWith("route:"))).toBe(true);
  const verdicts = requests.filter(r => r.stage === "verdict");
  expect(verdicts).toHaveLength(2);
  for (const req of verdicts) {
    expect(req.model).toBe("gemini-decision-2");
    expect(req.state.units.map(u => u.key)).toEqual(Array.from({ length: 24 }, (_, i) => "u" + i));
    expect(req.questions.every(item => item.id.startsWith("yes:"))).toBe(true);
  }
  const results = await simulateDesigns(registry([q]), evidenceByQuery, table, designs, {
    mode: "projected", latencyModel: { interceptMs: 1, msPerToken: 1, msPerQuestion: 1 },
  });
  expect(results.flatMap(r => r.missingCells)).toEqual([]);
  expect(results.every(r => r.coverage.complete === 1)).toBe(true);
});

it("does not meter a fallback menu already planned in another channel", async () => {
  const q = query(), file = join(scratch(), "table.jsonl");
  const lexical = presetDesign("better-shortlist-jev");
  lexical.shortlist = { channel: "lexical", k: 24 };
  const wide = presetDesign("better-shortlist-jev");
  const narrow = structuredClone(wide);
  narrow.shortlist.k = 24;
  const opts = { requestedOnly: true, stopAfterRoute: true, evidenceByQuery: new Map([[q.id, local(32)]]),
    designs: [lexical, wide, narrow] };
  const { judge, requests } = stub();
  const planned: string[] = [];
  await collectJudgmentTable([q], ["jev-1.14.0"], { ...opts, dryRun: true,
    onPage: ({ page }) => planned.push(page.requestHash) }, judge, file);
  await collectJudgmentTable([q], ["jev-1.14.0"], opts, judge, file);
  expect(requests).toHaveLength(2);
  expect(planned).toEqual(requests.map(req => prepareRequest(req).pages[0]!.requestHash));
});

it("meters route pages, then replays them to plan only the uncached verdicts without sending or writing", async () => {
  const q = query(), file = join(scratch(), "table.jsonl");
  const wide = presetDesign("mixed-jev-gemini");
  wide.verdict = { ...wide.verdict!, maxRegions: 16, topFiles: 16 };
  const narrow = structuredClone(wide);
  narrow.shortlist.k = 24; // The last eight files need their own choice menu.
  narrow.verdict = { ...narrow.verdict!, maxRegions: 8, includeExistence: true };
  const opts = { requestedOnly: true, designs: [wide, narrow], evidenceByQuery: new Map([[q.id, local(32)]]) };
  const { judge, requests } = stub();
  const collect = (options: Partial<CollectionOptions>) => collectJudgmentTable([q],
    ["jev-1.14.0", "gemini-decision-2"], { ...opts, ...options }, judge, file);
  const pages: Parameters<NonNullable<CollectionOptions["onPage"]>>[0][] = [];
  const onPage: CollectionOptions["onPage"] = info => pages.push(info);
  await collect({ stopAfterRoute: true, dryRun: true, onPage });
  expect(requests).toHaveLength(0);
  expect(existsSync(file)).toBe(false);
  await collect({ stopAfterRoute: true });
  expect(requests.map(r => r.stage)).toEqual(["route", "route"]);
  expect(pages.filter(p => !p.cached).map(p => p.page)).toEqual(requests.flatMap(r => prepareRequest(r).pages));
  const recorded = readFileSync(file, "utf8");
  pages.length = 0;
  requests.length = 0;
  await collect({ dryRun: true, onPage });
  expect(requests).toHaveLength(0);
  expect(readFileSync(file, "utf8")).toBe(recorded);
  const route = { stage: "route", phase: "route", model: wide.route!.model, queryId: q.id, cached: true };
  const verdict = { stage: "verdict", phase: "verdict", model: wide.verdict.model, queryId: q.id, cached: false };
  // The short menu already projects from its recorded fallback; only the main route pack is prepared.
  expect(pages).toMatchObject([route, verdict, verdict]);
  expect(pages.at(-1)!.page.questions.map(item => item.id)).toEqual(["existence"]);
  await collect({});
  expect(pages.filter(p => !p.cached).map(p => p.page)).toEqual(requests.flatMap(r => prepareRequest(r).pages));
});

function registry(queries: RegistryQuery[]): Registry {
  return { queries, version: 1, frozenAt: "today", digest: "fixture", scoringVersion: "1",
    counts: { total: queries.length, bySplit: { dev: queries.length, confirm: 0, stress: 0 },
      byStratum: { regression: 0, "csj-misses": 0, "agent-tasks": 0, "wording-mismatch": 0, scale: 0, negative: 0 } } };
}

it("freezes 12 dev cases and prepares nested, label-free states, matched repeats and a static Luna probe", async () => {
  const inputs: RegistryQuery[] = [
    { ...query("held"), split: "confirm" }, { ...query("locked"), split: "stress" },
    ...["fallback", "new16", "c2", "c9", "v2q3"].map(id => ({ ...query(id), stratum: "csj-misses" as const })),
    ...["r1", "r2", "r3", "r4"].map(id => query(id)),
    ...["negative1", "negative2"].map(id => ({ ...query(id), stratum: "negative" as const,
      gold: { kind: "negative" as const } })),
    ...["postgres", "cpython"].map(repo => ({ ...query(repo, repo), stratum: "scale" as const })),
  ];
  const queries = selectCalibrationQueries(registry(inputs));
  expect(queries.map(q => q.id)).toEqual(["v2q3", "c2", "c9", "new16", "r1", "r2", "r3", "r4",
    "negative1", "negative2", "postgres", "cpython"]);
  const normal = local(300), scale = local(1010);
  const natural = buildCalibrationPlan([query()], new Map([["r1", normal]]), ["jev-1.14.0"]);
  expect(natural.filter(p => p.stage === "route").every(p => !p.goldInjected && p.goldKeys[0] === "u7")).toBe(true);
  for (const evidence of [normal, scale]) {
    evidence.shortlistFiles = evidence.shortlistFiles.filter(f => f.path !== "part7.py");
    evidence.corpus.chunks.sort((a, b) => Number(a.path === "part7.py") - Number(b.path === "part7.py"));
  }
  const byId = new Map(queries.map(q => [q.id, q.stratum === "scale" ? scale : normal]));
  const { judge, requests } = stub();
  const plan = buildCalibrationPlan(queries, byId, ["gpt-6-luna"]);
  expect(requests).toHaveLength(0);
  expect(plan).toHaveLength(110);
  expect(plan.every(p => p.prepared.totalUpperBoundTokens >= p.prepared.totalEstimatedTokens)).toBe(true);
  for (const q of queries) {
    const steps = plan.filter(p => p.queryId === q.id && !p.cacheProbe);
    for (const stage of ["route", "verdict"]) {
      const group = steps.filter(p => p.stage === stage && !p.sampleId);
      const route = stage === "route";
      expect(group.map(p => p.stateSize)).toEqual(route ?
        [16, 64, 256, q.stratum === "scale" ? 1000 : 300] : [6, 12, 24, 48]);
      const largest = group.at(-1)!.request.state.units;
      for (const p of group) {
        expect(p.request.state.units).toEqual(largest.slice(0, p.stateSize));
        expect(p.judgedKeys).toEqual(Array.from({ length: route ? 16 : 6 }, (_, i) => (route ? "u" : "r") + i));
        expect(p.request.questions).toEqual(group[0]!.request.questions);
        expect(p.request.questions).toHaveLength(route ? 67 : 26);
        expect(p.goldInjected).toBe(q.gold.kind === "positive");
        expect(p.goldKeys).toHaveLength(q.gold.kind === "positive" ? 1 : 0);
        expect(p.prepared.pages[0]!.bodyJson).not.toMatch(/goldInjected|goldKeys/);
      }
    }
  }
  const judged = plan.find(p => p.stage === "verdict")!.request.state.units;
  expect(judged.map(u => u.unitId!.split(":")[0])).toEqual(expect.arrayContaining([
    "wrapper.py", "caller.py", "docs.md", "tests/test_api.py", "part7.py",
  ]));
  const repeats = plan.filter(p => p.sampleId);
  expect(repeats.map(p => p.stateSize)).toEqual(Array(6).fill([64, 12]).flat());
  expect(new Set(repeats.map(p => p.queryId))).toEqual(new Set(["v2q3", "c2", "r1", "r2", "negative1", "postgres"]));
  const probes = plan.filter(p => p.cacheProbe).map(p => p.request.state);
  expect(probes[0]).toMatchObject({ cacheablePrefix: true, cacheKey: probes[1]!.cacheKey });
  expect(probes[0]!.units).toEqual(probes[1]!.units);
  expect(probes[0]!.query).not.toBe(probes[1]!.query);
  const dir = scratch();
  const changedLast = { ...plan.at(-1)!, request: { ...plan.at(-1)!.request, sampleId: 99 } };
  await expect(runCalibrationBatch([plan[0]!, changedLast], judge, dir)).rejects.toThrow(/changed/);
  expect(requests).toHaveLength(0);
  const records = await runCalibrationBatch(plan, judge, dir);
  expect(readFileSync(join(dir, "calibration.jsonl"), "utf8").trim().split("\n")).toHaveLength(110);
  const metrics = analyzeCalibration(records)["gpt-6-luna"]!;
  expect(metrics.cards["16"]).toMatchObject({ meanGoldRank: 1, auc: 1, goldAt1: 1, queries: 10 });
  expect(metrics.cards.whole!.drift).toMatchObject({ aucDelta: 0, rankDelta: 0 });
  expect(metrics.regions["24"]).toMatchObject({ auc: 1, goldAt1: 1 });
  expect(metrics.existence).toEqual({ positiveMin: 0.9, negativeMax: 0.1, gap: 0.8 });
  expect(metrics.verdictDirect.gap).toBe(0.8);
  expect(metrics.testRetest).toMatchObject({ pairs: 12, meanAbsoluteDiff: 0, rank1Agreement: 1 });
  expect(metrics.yesno.goldAt1).toBe(1);
  expect(metrics.choice16.goldAt1).toBe(1);
  expect(metrics.wording.rankAgreement).toBe(1);
  expect(metrics.bytesPerToken["gpt-6-luna:verdict"]).toBeCloseTo(2, 3);
  expect(metrics.tokensPerQuestion.route).toBeGreaterThan(0);
  expect(metrics.latencyModel!.msPerToken).toBeCloseTo(0.01);
  expect(metrics.latencyModel!.msPerQuestion).toBeCloseTo(1);
  expect(metrics.cache).toEqual({ readHitRate: 1, cacheWriteTokens: 20, cachedTokens: 100 });

  const noisy = records.filter(r => r.stage === "route" && r.queryId === "v2q3" && !r.cacheProbe);
  const first = noisy[0]!, repeat = noisy.find(r => r.sampleId)!;
  first.answers["yes:" + first.goldKeys[0]] = { kind: "yes", p: 0.1 };
  repeat.answers["yes:" + repeat.goldKeys[0]] = { kind: "yes", p: 0 };
  const changed = analyzeCalibration(noisy)["gpt-6-luna"]!;
  expect(changed.cards["16"]!.auc).toBe(0.5);
  expect(changed.cards["64"]!.drift!.aucDelta).toBe(0.5);
  expect(changed.testRetest).toMatchObject({ pairs: 1, rank1Agreement: 0, meanAbsoluteDiff: 0.9 / 16 });
});

it("balances training repos, breaks ties by simplicity and holds out every repo before selecting", async () => {
  const dev = [query("a1", "big"), query("a2", "big"), query("a3", "big"),
    query("b", "second", "part6.py"), query("c", "third", "part6.py")];
  const data = registry([...dev, { ...query("locked"), split: "confirm" }, { ...query("stress"), split: "stress" }]);
  const evidence = local();
  const lexical = { path: "part6.py", fused: 1, code: 1, doc: 0, symbol: 0, pathScore: 0, prior: 1 };
  evidence.retrieval.files.push(lexical);
  evidence.retrieval.byPath.set(lexical.path, lexical);
  const byId = new Map(dev.map(q => [q.id, evidence]));
  const simple = presetDesign("wide-judging");
  simple.id = "simple";
  simple.scoring = { ...simple.scoring, routeWeight: 0, semanticWeight: 0, lexicalBlend: 1 };
  simple.verdict = { ...simple.verdict!, maxRegions: 1, topFiles: 1 };
  const specific = structuredClone(simple);
  specific.id = "big-only";
  specific.scoring = { ...specific.scoring, routeWeight: 1, semanticWeight: 0.1, lexicalBlend: 0.01 };
  const designs = [specific, simple];
  const { judge, requests } = stub();
  const table = await collectJudgmentTable(dev, ["jev-1.14.0"], { designs, evidenceByQuery: byId },
    judge, join(scratch(), "table.jsonl"));
  const paid = requests.length;
  const report = await sweepPolicyGridLoroCv(data, byId, table, designs);
  expect(requests.length).toBe(paid);
  expect(report.configurationsEvaluated).toBe(2);
  expect(report.fullDevWinner?.id).toBe("big-only");
  expect(report.fullDevScore).toBe(0.6);
  expect(report.heldOutScore).toBe(0.4);
  expect(report.consensus.id).toBe("simple");
  expect(report.folds.map(f => [f.heldOutRepo, f.designId, f.trainScore, f.heldOutScore])).toEqual([
    ["big", "simple", 1, 0], ["second", "simple", 0.5, 1], ["third", "simple", 0.5, 1],
  ]);
  const result = report.results[0]!;
  expect(result.byStratum.regression?.regionHit1.rate).toBe(0.6);
  expect(result.coverage).toMatchObject({ complete: 5, exactQueries: 0 });
  expect(result.metrics.meanCostUsd).toBeLessThan(0.001);
  expect(result.metrics.medianWallMs).toBeGreaterThan(0);
  const incomplete = await simulateDesigns(data, byId, table, [simple], { stateRegime: "unknown" });
  expect(incomplete[0]!.point).toBeNull();
  expect(incomplete[0]!.missingCells.length).toBeGreaterThan(0);
  expect(incomplete[0]!.rows).toEqual([]);
});

it("keeps latency tradeoffs and separates widest strict improvements from cheapest hard wins", () => {
  const csj = { id: "csj", meanCostUsd: 1, medianWallMs: 100, fileHit1: 0.5, regionHit1: 0.4,
    hardScores: { "csj-misses": 0.4, scale: 0.5 } };
  const wide = { ...csj, id: "wide", meanCostUsd: 0.6, medianWallMs: 70, fileHit1: 0.8, regionHit1: 0.6 };
  const cheap = { ...csj, id: "cheap", meanCostUsd: 0.2, medianWallMs: 120,
    hardScores: { "csj-misses": 0.6, scale: 0.51 } };
  const fast = { ...wide, id: "fast", meanCostUsd: 0.5, medianWallMs: 60, fileHit1: 0.55 };
  const dominated = { ...wide, id: "out", medianWallMs: 71 };
  const partial = { ...cheap, id: "partial", meanCostUsd: 0.1, medianWallMs: 140, hardScores: { scale: 0.6 } };
  const result = computeParetoFrontier([dominated, cheap, wide, csj, fast, partial]);
  expect(result.frontier.map(p => p.id)).toEqual(["partial", "cheap", "fast", "wide"]);
  expect(result.widestMargin).toBe(wide);
  expect(result.cheapestHard).toBe(cheap);
  expect(result.candidates).toEqual([wide, cheap]);
  expect(computeParetoFrontier([csj, partial]).candidates).toEqual([]);
});

it.each(["stress", "confirm"] as const)("refuses %s before accessing evidence or sending any request", async split => {
  const q = { ...query(), split };
  const { judge, requests } = stub();
  const queries = [query(), q];
  const evidenceByQuery = () => { throw new Error("Accessed evidence"); };
  expect(() => buildCalibrationPlan(queries, evidenceByQuery, ["gpt-6-luna"])).toThrow(/dev/);
  await expect(collectJudgmentTable(queries, ["gpt-6-luna"], { evidenceByQuery, designs: [] }, judge,
    join(scratch(), "table.jsonl"))).rejects.toThrow(/dev/);
  expect(requests).toEqual([]);
});

it("keeps distinct corroborated verdict rubrics for the same projected unit", async () => {
  const q = { ...query(), query: "which tests check retry?" };
  const byId = new Map([[q.id, local()]]);
  const withKind = presetDesign("wide-judging");
  const without = structuredClone(withKind);
  without.id = "without-kind";
  without.route!.includeKind = false;
  const designs = [withKind, without];
  const { judge } = stub((item, req) => {
    if (item.kind === "choice" && item.id === "kind") return {
      kind: "choice", key: "tests", confidence: 1,
      p: Object.fromEntries(item.options.map(o => [o.key, Number(o.key === "tests")])),
    };
    return decide(item, req);
  });
  const file = join(scratch(), "table.jsonl");
  await collectJudgmentTable([q], ["jev-1.14.0"], { designs, evidenceByQuery: byId }, judge, file);
  const results = await simulateDesigns(registry([q]), byId, loadJudgmentTable(file), designs);
  expect(results.map(r => r.coverage.complete)).toEqual([1, 1]);
  const lines = readFileSync(file, "utf8").trim().split("\n");
  writeFileSync(file, lines.slice(0, -1).join("\n") + "\n");
  expect(() => loadJudgmentTable(file)).toThrow(/Incomplete/);
});

it("opts in to static Luna maps and surfaces unsupported questions as missing", async () => {
  const design = presetDesign("cached-map-luna");
  const q = query(), evidence = local();
  const opts = { designs: [design], evidenceByQuery: new Map([[q.id, evidence]]) };
  const file = join(scratch(), "table.jsonl");
  const { judge, requests } = stub();
  await collectJudgmentTable([q], ["gpt-6-luna"], opts, judge, file);
  expect(requests).toHaveLength(0);
  const table = await collectJudgmentTable([q], ["gpt-6-luna"], { ...opts, includeWholeMap: true }, judge, file);
  expect(requests).toHaveLength(1);
  expect(requests[0]!.state).toMatchObject({ cacheablePrefix: true, cacheKey: "static" });
  const port = createTableJudgePort(table, q.id, { mode: "projected" });
  expect((await runPolicy(design, q.query, evidence, port)).output.results[0]!.path).toBe("part7.py");
  await expect(port({ ...requests[0]!, questions: [{ kind: "yes", id: "unknown", instructions: "Different?" }] }))
    .rejects.toThrow(MissingJudgmentError);
  expect(port.missingCells).toMatchObject([{ questionId: "unknown" }]);
});

it("unions channel shortlists at each regime and preserves menu bindings across pack boundaries", async () => {
  const q = query();
  const base = local(40);
  const lexical = presetDesign("better-shortlist-jev");
  lexical.shortlist = { channel: "lexical", k: 32 };
  const semantic = presetDesign("wide-judging");
  semantic.shortlist = { channel: "sgrep", k: 8 };
  const designs = [lexical, semantic];
  const evidenceByQuery = (_id: string, channel: string, k: number) => {
    const pool = channel === "sgrep" ? base.shortlistFiles.slice(32) : base.shortlistFiles;
    return { ...base, shortlistFiles: pool.slice(0, k) };
  };
  const regimes = [{ name: "small", routeSize: 16, verdictSize: 12 },
    { name: "large", routeSize: 32, verdictSize: 24 }];
  const { judge, requests } = stub();
  const table = await collectJudgmentTable([q], ["jev-1.14.0"], { designs, evidenceByQuery, regimes },
    judge, join(scratch(), "table.jsonl"));
  const routes = requests.filter(r => r.stage === "route");
  expect(new Set(routes.flatMap(r => r.state.units.map(u => u.unitId))).size).toBe(40);
  expect(routes.map(r => r.state.units.length)).toEqual([16, 16, 16, 32, 32]);
  const results = await simulateDesigns(registry([q]), evidenceByQuery, table, designs, {
    stateRegimeByDesign: { [lexical.id]: "small", [semantic.id]: "large" },
  });
  expect(results.map(r => r.coverage.complete)).toEqual([1, 1]);
  expect(results.map(r => r.metrics.fileHit1.rate)).toEqual([1, 0]);
});

it("serves evidence only for the split its caller names, so a sealed confirm run can read confirm queries", () => {
  const local = {} as LocalEvidence;
  const source = new Map([["c1", local]]);
  const sealed = { ...query("c1"), split: "confirm" as const };
  expect(() => evidenceFor(source, sealed, "union", 20)).toThrow("Only dev queries are allowed");
  expect(evidenceFor(source, sealed, "union", 20, "confirm")).toBe(local);
  expect(() => evidenceFor(source, query("c1"), "union", 20, "confirm")).toThrow("Only confirm queries are allowed");
});
