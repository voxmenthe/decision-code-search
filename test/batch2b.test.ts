import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  buildBatch2bCandidates, buildBatch2bCascades, buildBatch2bCollectionDesigns, buildBatch2bDesigns,
  composeCascade, evaluateBatch2b, renderBatch2bMarkdown, runBatch2bLoroCv, simulateBaseDesigns, wallMsForTrace,
  type CandidateTrace, type EvaluatedCandidate, type RepoLocalTiming,
} from "../eval/lib/batch2b.ts";
import { scoreRun } from "../eval/lib/metrics.ts";
import { collectJudgmentTable } from "../eval/lib/table.ts";
import type { Registry, RegistryQuery } from "../eval/lib/types.ts";
import { indexFileText } from "../src/corpus/cards.ts";
import type { Answer, JudgePort } from "../src/judge.ts";
import type { LocalEvidence, PolicyResult } from "../src/policy.ts";
import { prepareRequest } from "../src/providers/index.ts";

const hit: PolicyResult = { path: "owner.ts", start: 1, end: 3, headline: "owner", role: "impl",
  direct: 0.9, relevance: 0.9, score: 1, text: "owner", sources: ["lexical"] };

function local(repo: string): RepoLocalTiming {
  return { repo, dcsLexicalWarmMs: 10, dcsLexicalColdMs: 50, dcsSgrepWarmMs: 20, dcsSgrepColdMs: 100,
    dcsUnionWarmSerialMs: 30, dcsUnionColdSerialMs: 150, dcsCliResidualMs: 4,
    csjColdDeltaBySubdir: { "": 40, lib: 10 } };
}

function query(id: string, repo: string, negative = false): RegistryQuery {
  return { id, repo, commit: "abc", split: "dev", query: "find " + id, origin: "fixture", sourceHashes: {},
    stratum: negative ? "negative" : "scale", csjSubdir: "lib",
    gold: negative ? { kind: "negative" } : { kind: "positive", files: [hit.path], regions: [hit] } };
}

function registry(queries: RegistryQuery[]): Registry {
  return { queries, version: 1, digest: "fixture", frozenAt: "today", scoringVersion: "1",
    counts: { total: queries.length, bySplit: { dev: queries.length, confirm: 0, stress: 0 },
      byStratum: { regression: 0, "csj-misses": 0, "agent-tasks": 0, "wording-mismatch": 0, scale: 0, negative: 0 } } };
}

const repos = Array.from({ length: 9 }, (_, i) => "repo-" + i);
const dev = repos.flatMap(repo => [query(repo, repo), query(repo + "-absent", repo, true)]);
const input = {
  registry: registry([...dev, { ...query("locked", "secret"), split: "confirm" }]),
  timing: Object.fromEntries(repos.map(repo => [repo, local(repo)])),
  csjBaselineRows: dev.map(q => scoreRun(q, { queryId: q.id, arm: "csj", results: [], repeat: 0,
    absent: q.gold.kind === "negative", requests: 2, inputTokens: 100, costUsd: 1, wallMs: 100 })),
};

function candidate(id: string, adjust: (q: RegistryQuery) => Partial<CandidateTrace> = () => ({})): EvaluatedCandidate {
  return { id, traces: new Map(dev.map(q => [q.id, {
    queryId: q.id, repo: q.repo, stratum: q.stratum, results: [hit], absent: q.gold.kind === "negative",
    verdictDirect: 0.9, costUsd: 0.5, tokens: 50, pages: 1, apiMs: 60, usedSgrep: false, escalated: false,
    ...adjust(q),
  }])) };
}

it("screens paired dev rows, joining the exact csj subdir and retaining both other baselines", () => {
  const report = evaluateBatch2b({ ...input, candidates: [candidate("winner")],
    csj114Rows: input.csjBaselineRows, sgrepOnlyRows: input.csjBaselineRows.map(r => ({ ...r, costUsd: 0 })) });
  expect(report.gate2Pass).toBe(true);
  expect(report.csjColdMedianMs).toBe(110);
  expect(report.top2).toMatchObject([{ id: "winner", passesAllGates: true, failures: [],
    regionSignTest: { wins: 9, losses: 0, pValue: 1 / 512 }, fileSignTest: { wins: 9 },
    metrics: { medianWallMs: 70, queries: 18 }, coldMedianWallMs: 110, coldP90WallMs: 110,
    byStratum: { scale: { regionHit1: { hits: 9 } } },
    margins: { costUsd: 0.5, warmMedianMs: 30, warmP90Ms: 55, coldMedianMs: 0 } }]);
  expect(report.baselines.map(b => b.id)).toEqual(["csj", "csj-jev-1.14.0", "sgrep-only"]);
  expect(report.frontier.map(p => p.id)).toEqual(["sgrep-only", "winner"]);
  expect(report.loroCv.folds).toHaveLength(9);
  expect(report.loroCv.consensus).toBe("winner");
  expect(renderBatch2bMarkdown(report)).toContain("Gate 2: PASS");
});

it("rejects just a warm p90 overrun, keeping the frontier and exact shortfall", () => {
  const slow = candidate("slow", q => q.repo === repos[0] ? { apiMs: 116 } : {});
  const report = evaluateBatch2b({ ...input, candidates: [slow] });
  expect(report.gate2Pass).toBe(false);
  expect(report.top2).toEqual([]);
  expect(report.nearMisses).toMatchObject([{ failedGates: 1, passWarmP90: false, margins: { warmP90Ms: -1 } }]);
  expect(report.frontier.map(p => p.id)).toContain("slow");
  expect(renderBatch2bMarkdown(report)).toContain("warm p90 over by 1 ms");
});

it("adds each local stage once, including on escalation", () => {
  for (const [usedSgrep, escalated, warm, cold] of [
    [false, false, 15, 55], [false, true, 15, 55], [true, false, 35, 155], [true, true, 35, 155],
  ] as const) {
    const trace = { usedSgrep, escalated, apiMs: 5 };
    expect(wallMsForTrace(trace, local("a"), "warm")).toBe(warm);
    expect(wallMsForTrace(trace, local("a"), "cold")).toBe(cold);
  }
});

it("builds exactly the collection grid and pairs only matching Jev routes for rejudging", () => {
  const grid = buildBatch2bDesigns();
  expect(grid).toEqual(buildBatch2bCollectionDesigns());
  expect(new Set(grid.map(d => d.id)).size).toBe(88);
  expect(grid).toHaveLength(88);
  for (const channel of ["lexical", "union"]) {
    const half = grid.filter(d => d.shortlist.channel === channel);
    expect(["A", "B", "DG", "DJ"].map(f => half.filter(d => d.id.startsWith(f + "-")).length))
      .toEqual([6, 18, 8, 12]);
    for (const d of half) {
      const g = d.verdict!.model === "gemini-decision-2";
      expect(d).toMatchObject({ mode: "two-stage", verdict: { includeRole: false, includeExistence: false },
        scoring: { definitionWeight: 0.25, lexicalBlend: 0.2, maxPerFile: 2, top: 10,
          routeWeight: channel === "lexical" ? 0.8 : 0.7, semanticWeight: channel === "lexical" ? 0 : 0.1,
          absenceSignal: "verdictDirect", absenceBelow: g ? 0.15 : 0.3 } });
      if (d.id.startsWith("A-")) {
        expect(d.route).toBeUndefined();
        expect(d.shortlist.k).toBe(64);
      } else expect(d.route).toMatchObject({ maxFiles: d.shortlist.k, representation: "compact-card",
        questionForm: d.id.startsWith("DG-") ? "yesno" : "choice16", includeKind: false, includeExistence: false });
    }
  }
  const cascades = buildBatch2bCascades();
  expect(["C-rejudge", "C-union", "A-cascade", "B-lexical-to-union"].map(f =>
    cascades.filter(c => c.family === f).length)).toEqual([48, 60, 18, 144]);
  for (const { base, fallback, sharedRoute } of cascades) {
    expect(base.shortlist.channel).toBe("lexical");
    expect(fallback.shortlist.channel).toBe(sharedRoute ? "lexical" : "union");
    if (!sharedRoute) continue;
    expect(base.route).toEqual(fallback.route);
    expect(base.verdict!.topFiles).toBe(fallback.verdict!.topFiles);
    expect(base.verdict!.maxRegions).toBe(fallback.verdict!.maxRegions);
  }
});

const judge: JudgePort = async req => {
  const p = req.model === "jev-1.14.0" ? 0.25 : 0.8;
  const answers = new Map<string, Answer>();
  for (const q of req.questions) {
    if (q.kind === "yes") answers.set(q.id, { kind: "yes", p });
    if (q.kind === "score") answers.set(q.id, { kind: "score", mean: 3 * p, p: [1 - p, 0, 0, p], confidence: 1 });
    if (q.kind === "choice") answers.set(q.id, { kind: "choice", key: "none", confidence: 1,
      p: Object.fromEntries(q.options.map(o => [o.key, Number(o.key === "none")])) });
  }
  return { answers, receipts: prepareRequest(req).pages.map(page => ({
    ...page, questionCount: page.questions.length, stage: req.stage, sampleId: 0, cacheHit: false,
    reportedModel: req.model, requestedModel: req.model, longContext: false,
    usage: { inputTokens: 1, outputTokens: 0 }, costUsd: 0, latencyMs: 1,
  })) };
};

it("replays all collected pools offline, clamps latency, and bills just the stages used by each cascade", async () => {
  const q = dev[0]!, data = registry([q, { ...query("stress", "other"), split: "stress" }]);
  const files = Array.from({ length: 80 }, (_, i) => indexFileText(`part${i}.py`, "def find():\n    return 1", 0, 24));
  const evidence = (_id: string, channel: string, k: number): LocalEvidence => {
    const start = channel === "lexical" ? 0 : 16;
    return { corpus: { root: "/fixture", files, chunks: files.flatMap(f => f.chunks),
      byPath: new Map(files.map(f => [f.path, f])), skipped: [], skippedSource: 0, skippedProse: 0, skippedLarge: 0, skippedBudget: 0 },
      retrieval: { byPath: new Map(), files: [], queryTokens: ["find"], codeHits: [] },
      inbound: { "part1.py": 20 }, shortlistSpans: [],
      shortlistFiles: files.slice(start, start + k).map(({ path }, i) => ({ path, rank: i + 1, channels: ["lexical"] })) };
  };
  const dir = await mkdtemp(join(tmpdir(), "batch2b-test-"));
  try {
    const table = await collectJudgmentTable([q], ["jev-1.14.0", "gemini-decision-2"],
      { designs: buildBatch2bCollectionDesigns(), requestedOnly: true, evidenceByQuery: evidence },
      judge, join(dir, "judgments.jsonl"));
    const opts = { bytesPerToken: { default: 2 }, latencyByModel: {
      "jev-1.14.0": { interceptMs: 30, msPerToken: 0, msPerQuestion: -5 },
      "gemini-decision-2": { interceptMs: 70, msPerToken: 0, msPerQuestion: 1 },
    } };
    const simulations = await simulateBaseDesigns(data, evidence, table, opts);
    expect(simulations.size).toBe(88);
    const base = simulations.get("DJ-L32-f4r8-J-score4")!;
    const same = simulations.get("B-L32-f4r8-G-yesno")!;
    const union = simulations.get("B-U32-f6r12-G-score4")!;
    const a = base.get(q.id)!, b = same.get(q.id)!, u = union.get(q.id)!;
    expect(base.size).toBe(1);
    expect(a).toMatchObject({ routeApiMs: 30, verdictApiMs: 30, totalApiMs: 60,
      verdictDirect: 0.25, absent: true, routePages: 1, verdictPages: 1, totalPages: 2 });
    expect(a.receipts.map(r => r.stage)).toEqual(["route", "verdict"]);
    expect(a.routeTokens).toBe(Math.ceil(a.receipts[0]!.bodyBytes / 2));
    expect(a.candidates.length).toBeGreaterThan(0);
    expect(simulations.get("A-L-f4r10-G-yesno")!.get(q.id)!.routePages).toBe(0);

    expect(composeCascade(base, new Map(), 0.25, false, 0.25).get(q.id)).toMatchObject({
      escalated: false, usedSgrep: false, results: a.results, absent: false, costUsd: a.totalCostUsd,
      tokens: a.totalTokens, apiMs: 60, pages: 2 });
    expect(composeCascade(base, same, 0.4, true, 0.3, 0.81).get(q.id)).toMatchObject({
      escalated: true, usedSgrep: false, results: b.results, verdictDirect: 0.8, absent: true,
      costUsd: a.totalCostUsd + b.verdictCostUsd, tokens: a.totalTokens + b.verdictTokens,
      apiMs: 60 + b.verdictApiMs, pages: 3 });
    expect(composeCascade(base, union, 0.4, false, 0.3).get(q.id)).toMatchObject({
      escalated: true, usedSgrep: true, results: u.results, absent: false,
      costUsd: a.totalCostUsd + u.totalCostUsd, tokens: a.totalTokens + u.totalTokens,
      apiMs: 60 + u.totalApiMs, pages: 4 });
    expect(() => composeCascade(base, simulations.get("B-L48-f4r8-G-yesno")!, 0.4, true, 0.3))
      .toThrow(/different routes/);
    expect(() => composeCascade(base, new Map(), 0.4, false, 0.3)).toThrow(/fallback/);

    const grid = await buildBatch2bCandidates(data, evidence, table, { ...opts, absenceThresholds: [0.25, 0.3] });
    expect(new Set(grid.map(c => c.id)).size).toBe((88 + 270) * 2 * 2);
    const variants = grid.filter(c => c.id.startsWith(a.designId + "/")).map(c => c.traces.get(q.id)!);
    expect(variants.map(t => t.absent)).toEqual([false, true, false, true]);
    expect(variants[0]!.results[0]!.path).toBe("part1.py");
    expect(variants[2]!.results[0]!.path).toBe("part0.py");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("keeps strict cost and significance separate from inclusive absence and latency gates", () => {
  const cases = [
    candidate("cost", () => ({ costUsd: 1 })),
    candidate("cold", () => ({ apiMs: 61 })),
    candidate("region", q => repos.indexOf(q.repo) >= 4 ? { results: [] } : {}),
    candidate("negative", q => repos.indexOf(q.repo) < 2 ? { absent: false } : {}),
    candidate("positive", q => repos.indexOf(q.repo) < 2 ? { absent: true } : {}),
  ];
  const { candidates } = evaluateBatch2b({ ...input, candidates: cases });
  expect(candidates).toMatchObject([
    { failedGates: 1, passCost: false, margins: { costUsd: 0 } },
    { failedGates: 1, passColdMedian: false, margins: { coldMedianMs: -1 } },
    { failedGates: 1, passRegionSign: false, regionSignTest: { pValue: 1 / 16 } },
    { failedGates: 1, passAbsence: false, margins: { absenceFlagged: -1 } },
    { failedGates: 1, passAbsence: false, margins: { falseAbsence: -1 } },
  ]);
  const timing = Object.fromEntries(repos.map(repo => [repo, { ...local(repo), dcsLexicalWarmMs: 41 }]));
  expect(evaluateBatch2b({ ...input, timing, candidates: [candidate("warm")] }).candidates)
    .toMatchObject([{ failedGates: 1, passWarmMedian: false, margins: { warmMedianMs: -1 } }]);
});

it("detects a file-only regression despite a significant region win", () => {
  const extra = repos.slice(0, 2).map((repo, i): RegistryQuery => ({
    ...query("extra" + i, repo), stratum: "agent-tasks", gold: { kind: "positive", files: [hit.path], regions: [] },
  }));
  const csjBaselineRows = [...input.csjBaselineRows, ...extra.map(q => scoreRun(q, { queryId: q.id, arm: "csj",
    repeat: 0, results: [hit], absent: false, costUsd: 1, inputTokens: 10, requests: 1, wallMs: 100 }))];
  const traces = new Map(candidate("regressed").traces);
  for (const q of extra) traces.set(q.id, { ...traces.get(q.repo)!, queryId: q.id, stratum: q.stratum, results: [] });
  const report = evaluateBatch2b({ ...input, registry: registry([...dev, ...extra]), csjBaselineRows,
    candidates: [{ id: "regressed", traces }] });
  expect(report.nearMisses).toMatchObject([{ passRegionSign: true, passNoStratumRegression: false, failedGates: 1,
    margins: { fileByStratum: { "agent-tasks": -1 } } }]);
  expect(renderBatch2bMarkdown(report)).toContain("agent-tasks file@1: 2 losses vs 0 wins");
});

it("never uses held-out accuracy or feasibility to choose among the nine specialists", () => {
  const specialists = repos.map(repo => candidate(repo, q => q.repo === repo ? { results: [], costUsd: 20 } : {}));
  const { loroCv } = evaluateBatch2b({ ...input, candidates: [...specialists, candidate("perfect-but-costly",
    () => ({ costUsd: 2 }))] });
  for (const fold of loroCv.folds) {
    expect(fold.designId).toBe(fold.heldOutRepo);
    expect(fold.feasible).toBe(true);
    expect(fold.trainScore).toBe(1);
  }
  expect(loroCv.heldOutMetrics).toMatchObject({ queries: 18, regionHit1: { hits: 0 }, meanCostUsd: 20 });
  const tied = [3, 1].map(features => ({ ...candidate("expensive-" + features, () => ({ costUsd: 2 })), features }));
  const fallback = evaluateBatch2b({ ...input, candidates: tied }).loroCv;
  expect(fallback.folds.every(f => !f.feasible)).toBe(true);
  expect(fallback.consensus).toBe("expensive-1");
});

it("chooses the widest balanced gain, then the cheapest distinct passing design", () => {
  const wide = candidate("wide", () => ({ apiMs: 30, costUsd: 0.4 }));
  const cheap = candidate("cheap", () => ({ costUsd: 0.1 }));
  const hard = candidate("hard", () => ({ costUsd: 0.01, apiMs: 61 }));
  const report = evaluateBatch2b({ ...input, candidates: [hard, cheap, wide, candidate("dominated")] });
  expect(report.top2.map(c => c.id)).toEqual(["wide", "cheap"]);
  expect(report.frontier.map(p => p.id)).toEqual(["hard", "cheap", "wide"]);
  const alternative = evaluateBatch2b({ ...input, candidates: [wide, hard] });
  expect(alternative.top2.map(c => [c.id, c.passesAllGates])).toEqual([["wide", true], ["hard", false]]);
  expect(renderBatch2bMarkdown(alternative)).toContain("Hard-strata alternative (fails Gate 2)");
});

it("uses only training relevance even when every candidate clears feasibility", () => {
  const candidates = repos.map(repo => candidate(repo, q => q.repo === repo ? { results: [] } : {}));
  const { loroCv } = evaluateBatch2b({ ...input, candidates });
  expect(loroCv.folds.map(f => f.designId)).toEqual(repos);
  expect(loroCv.heldOutMetrics.fileHit1.hits).toBe(0);
  expect(loroCv.heldOutMetrics.regionHit1.hits).toBe(0);
});

it("weights small training repos equally and prefers the simpler design within 0.005", () => {
  const queries = Array.from({ length: 60 }, (_, i) => query("big" + i, "big"))
    .concat(["small1", "small2", "test"].map(repo => query(repo, repo)));
  const rows = (id: string, matches: (q: RegistryQuery) => boolean) => queries.map(q =>
    scoreRun(q, { arm: id, queryId: q.id, results: matches(q) ? [hit] : [], repeat: 0, absent: false,
      requests: 1, inputTokens: 10, costUsd: id === "csj" ? 1 : 0.5, wallMs: 10 }));
  const cv = runBatch2bLoroCv(rows("csj", () => false), [
    { id: "big", features: 1, rows: rows("big", q => q.repo === "big") },
    { id: "complex", features: 3, rows: rows("complex", q => q.repo !== "big" || q.id === "big0") },
    { id: "simple", features: 2, rows: rows("simple", q => q.repo !== "big") },
  ]);
  const fold = cv.folds.find(f => f.heldOutRepo === "test")!;
  expect(fold.designId).toBe("simple");
  expect(fold.trainScore).toBeCloseTo(2 * 0.85 / 3);
});

it("does not substitute a root timing for a missing subdir or drop a missing dev trace", () => {
  const timing = { ...input.timing, "repo-0": { ...local("repo-0"), csjColdDeltaBySubdir: { "": 0 } } };
  expect(() => evaluateBatch2b({ ...input, timing, candidates: [candidate("complete")] })).toThrow(/cold delta: repo-0/);
  const traces = new Map(candidate("partial").traces);
  traces.delete("repo-0-absent");
  expect(() => evaluateBatch2b({ ...input, candidates: [{ id: "partial", traces }] })).toThrow(/repo-0-absent/);
});

it("does not crowd out other designs with threshold variants in the nearest misses", () => {
  const variants = Array.from({ length: 6 }, (_, i) => ({
    ...candidate("A/w0/a0." + i, () => ({ apiMs: 62 })), designId: "A",
  }));
  const report = evaluateBatch2b({ ...input, candidates: [...variants, candidate("B", () => ({ apiMs: 65 }))] });
  expect(report.candidates).toHaveLength(7);
  expect(report.nearMisses.map(c => c.id)).toEqual(["A/w0/a0.0", "B"]);
});
