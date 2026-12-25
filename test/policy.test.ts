import { describe, expect, it } from "vitest";
import { indexFileText } from "../src/corpus/cards.ts";
import { computeInbound } from "../src/corpus/inbound.ts";
import { buildLexicalIndex, retrieve } from "../src/corpus/retrieve.ts";
import type { Corpus } from "../src/corpus/types.ts";
import { providerOf, type Answer, type JudgePort, type JudgeRequest, type JudgeResponse, type Question } from "../src/judge.ts";
import {
  advancePolicy, presetDesign, runPolicy, startPolicy,
  type DesignConfig, type LocalEvidence,
} from "../src/policy.ts";
import { prepareRequest } from "../src/providers/index.ts";
import {
  formatCompactFileCard, formatDefinitionMapCard, formatProseCard, formatStaticFileCard, proseSections,
  selectCandidateRegions,
} from "../src/representations.ts";
import { buildShortlist } from "../src/shortlist.ts";
import type { SgrepHit } from "../src/sgrep.ts";

const query = "where is the retry delay calculated?";
const fixture = {
  "worker.py": "from timers import retry_delay\n\ndef schedule():\n    return retry_delay(3)",
  "timers.py": "def other():\n    return 5\n\ndef retry_delay(attempt):\n    return 2 ** attempt",
  "tests/test_retry.py": "def test_retry():\n    assert retry_delay(1) == 2",
};

function evidence(sources: Record<string, string> = fixture, q = query, sgrepHits: SgrepHit[] = []): LocalEvidence {
  const files = Object.entries(sources).map(([path, text]) => indexFileText(path, text, 0, text.length));
  const corpus: Corpus = {
    root: "/fixture", files, byPath: new Map(files.map((file) => [file.path, file])),
    chunks: files.flatMap((file) => file.chunks),
    skipped: [], skippedSource: 0, skippedProse: 0, skippedBudget: 0, skippedLarge: 0,
  };
  const index = buildLexicalIndex(corpus);
  const retrieval = retrieve(index, q);
  const { files: shortlistFiles, spans: shortlistSpans } = buildShortlist({
    corpus, index, retrieval, sgrepHits, channel: "union", k: 64,
  });
  return {
    corpus, retrieval, inbound: computeInbound(corpus), shortlistFiles, shortlistSpans,
    repoCacheKey: "fixture-map",
  };
}

const design: DesignConfig = {
  id: "fixture", shortlist: { channel: "union", k: 64 }, mode: "two-stage",
  route: {
    model: "jev-1.14.0", questionForm: "yesno", maxFiles: 16, representation: "compact-card",
    includeKind: true,
  },
  verdict: {
    model: "gemini-decision-2", maxRegions: 3, topFiles: 3, questionForm: "score4", includeRole: true,
  },
  scoring: {
    lexicalBlend: 0.2, semanticWeight: 0.1, routeWeight: 0.7, definitionWeight: 0.25,
    absenceBelow: 0.35, absenceSignal: "verdictDirect", top: 1,
  },
};

function choose(q: Extract<Question, { kind: "choice" }>, key: string): Extract<Answer, { kind: "choice" }> {
  return {
    kind: "choice", key, confidence: 1,
    p: Object.fromEntries(q.options.map((o) => [o.key, Number(o.key === key)])),
  };
}

function score(direct: number): Answer {
  return { kind: "score", p: [0, 0, 1 - direct, direct], mean: 2 + direct, confidence: 0.9 };
}

function stub(decide: (q: Question, request: JudgeRequest) => Answer) {
  const requests: JudgeRequest[] = [];
  const judge: JudgePort = async (request) => {
    requests.push(request);
    const answers = new Map(request.questions.map((q) => [q.id, decide(q, request)] as const));
    return { answers, receipts: [] };
  };
  return { judge, requests };
}

it.each(["yesno", "choice16"] as const)("routes by %s and judges actual definitions", async (questionForm) => {
  const { judge, requests } = stub((q, req) => {
    const owner = req.state.units.find((u) => u.unitId?.startsWith("timers.py"))!;
    const target = q.instructions.includes(owner.key);
    if (q.kind === "yes") return { kind: "yes", p: target ? 0.9 : 0.6 };
    if (q.kind === "score") return score(target ? 0.8 : 0.1);
    if (q.id === "kind") return choose(q, "tests"); // No test cue in this query.
    if (req.stage === "verdict") return choose(q, target ? "impl" : "caller");
    const choice = choose(q, owner.key);
    return { ...choice, p: { ...choice.p, [owner.key]: 0.6, none: 0.2,
      [req.state.units.find((u) => u.unitId === "worker.py")!.key]: 0.2 } };
  });
  const config = { ...design, route: { ...design.route!, questionForm } };
  const { output } = await runPolicy(config, query, evidence(), judge);
  expect(requests.map((r) => [r.stage, r.model])).toEqual([
    ["route", "jev-1.14.0"], ["verdict", "gemini-decision-2"],
  ]);
  expect(requests[1]!.state.units[0]!.text).toContain("timers.py:4-5");
  expect(output.files[0]!.route).toBeCloseTo(questionForm === "yesno" ? 0.9 : 0.75);
  expect(output).toMatchObject({
    kind: "tests", kindApplied: "implementation", answerExists: 0.8, absent: false,
    results: [{ path: "timers.py", start: 4, end: 5, role: "impl", relevance: 2.8 }],
    also: ["worker.py", ...(questionForm === "yesno" ? ["tests/test_retry.py"] : [])].sort(),
  });
  expect(output.usedBy?.refs[0]).toEqual({
    path: "worker.py", line: 4, role: "impl", text: "    return retry_delay(3)",
  });
  expect(output.candidates.find((r) => r.path === "worker.py")?.role).toBe("caller");
  expect(output.candidates.find((r) => r.path.startsWith("tests/"))?.role).toBe("test");
});

it("keeps compact cards query-steered and static cards in declaration order", () => {
  const names = ["apple", "birch", "cedar", "dogwood", "elderberry"];
  const source = names.map((name) => `def ${name}():\n    pass`).join("\n");
  const file = indexFileText("trees.py", source, 0, source.length);
  expect(formatCompactFileCard(file, "elderberry")).toMatch(/^trees.py: elderberry apple birch cedar /);
  expect(formatStaticFileCard(file)).toMatch(/^trees.py: apple birch cedar dogwood /);
  expect(formatDefinitionMapCard(file)).toContain("9-10: def elderberry():");
  expect(formatCompactFileCard(file, "cedar", 16)).toHaveLength(16);
  expect(formatStaticFileCard(file, 20)).toHaveLength(20);
  expect(formatDefinitionMapCard(file, 30)).toHaveLength(30);
});

it("judges the enclosing chunk of a short semantic passage in a file with no lexical hit", async () => {
  const backoff = "def backoff(n):\n    if n < 0:\n        return 0\n    if n > 10:\n        n = 10\n    return 1 << n";
  const source = [
    ...Array.from({ length: 24 }, (_, i) => `def filler_${i}():\n    pass`),
    backoff,
  ].join("\n");
  const local = evidence({ "pause.py": source }, query, [{
    path: "pause.py", start: 53, end: 54, text: "stale!",
    semanticScore: 0.7, lexicalScore: 0, fusedScore: 0.5,
  }]);
  expect(local.retrieval.files).toEqual([]);
  expect(local.corpus.chunks.length).toBeGreaterThan(1);
  const config = presetDesign("wide-judging");
  config.verdict!.maxRegions = 1;
  const { judge, requests } = stub((q) => q.kind === "choice" ? choose(q, "implementation")
    : q.kind === "score" ? score(0.95) : { kind: "yes", p: 0.85 });
  const { output } = await runPolicy(config, query, local, judge);
  const card = requests[1]!.state.units[0]!.text;
  expect(card).toContain("Enclosing definition: def backoff(n):");
  expect(card).toContain("return 1 << n");
  expect(card).not.toContain("stale!");
  expect(output.results[0]).toMatchObject({
    path: "pause.py", start: 49, end: 54, sources: ["sgrep"], text: backoff,
  });
});

it("reserves each leader, bounds real semantic ranges, and suppresses duplicate overlaps", () => {
  const lines = Array.from({ length: 220 }, (_, i) => `    # ${i} ${"x".repeat(50)}`);
  const local = evidence({ "large.py": lines.join("\n"), ...fixture });
  const ranked = [{ path: "large.py", score: 1 }, { path: "timers.py", score: 0.2 }];
  const regions = selectCandidateRegions(local.corpus, ranked, local, {
    maxRegions: 5, topFiles: 2, semanticSpans: [
      { path: "large.py", start: 60, end: 190 }, { path: "large.py", start: 61, end: 189 },
    ],
  });
  expect(regions.slice(0, 2).map((r) => r.path)).toEqual(["large.py", "timers.py"]);
  expect(regions).toHaveLength(5);
  expect(regions.filter((r) => r.sources.includes("sgrep"))).toHaveLength(1);
  expect(regions[0]!.start).toBeLessThanOrEqual(125);
  expect(regions[0]!.end).toBeGreaterThanOrEqual(125);
  expect(regions.some((r) => r.sources.includes("lexical-escape"))).toBe(true);
  for (const r of regions) {
    expect(r.end - r.start + 1).toBeLessThanOrEqual(95);
    expect(r.text.length).toBeLessThanOrEqual(3600);
    const file = local.corpus.byPath.get(r.path)!;
    expect(r.text).toBe(file.source!.split("\n").slice(r.start - 1, r.end).join("\n"));
  }
});

it("lets a represented file escape once, without spending its slot on an overlap", () => {
  const path = "retry.py";
  const source = ["first", "second", "third"].map(name =>
    `def ${name}():\n${"    pass\n".repeat(4)}    retry_delay()`).join("\n");
  // Eight leaders leave two escape slots, so both later hits could fit.
  const fillers = Array.from({ length: 7 }, (_, i) => [`other${i}.py`, "value = 1"]);
  const local = evidence({ [path]: source, ...Object.fromEntries(fillers) });
  local.retrieval.codeHits = [1, 7, 13].map((start, i) => ({
    id: `${path}:${start}-${start + 5}`, score: 3 - i,
  }));
  const ranked = local.corpus.files.map(file => ({ path: file.path, score: 1 }));
  const regions = selectCandidateRegions(local.corpus, ranked, local, { maxRegions: 10 });
  const hits = regions.filter(r => r.path === path);
  expect(hits.map(r => r.start)).toEqual([1, 7, 13]);
  expect(hits.filter(r => r.sources.includes("lexical-escape")).map(r => r.start)).toEqual([7]);
});

it("compares sixteen files plus none per menu and gives zero support to zero/zero", async () => {
  const local = evidence(Object.fromEntries(Array.from({ length: 17 }, (_, i) => [
    `part${i}.py`, "def delay():\n    pass",
  ])));
  const { judge, requests } = stub((q) => {
    if (q.kind !== "choice") return score(0);
    if (q.id === "kind") return choose(q, "implementation");
    return choose(q, q.options.length === 17 ? "u0" : "none");
  });
  const { output } = await runPolicy(presetDesign("better-shortlist-jev"), query, local, judge);
  const menus = requests[0]!.questions.filter((q) => q.id !== "kind");
  expect(menus.map((q) => q.kind === "choice" && q.options.length)).toEqual([17, 2]);
  expect(output.files.map((f) => f.route)).toEqual([1, ...Array(16).fill(0)]);
  expect(output.absent).toBe(true);
  expect(output.results.length).toBeGreaterThan(0);
});

const widenFixture = {
  "retry.py": "def retry_delay():\n    pass",
  "pause.py": "def backoff(n):\n    return 1 << n",
};

it.each([
  { metric: "verdictDirect", direct: 0.12, route: 0.9, fired: true },
  { metric: "verdictDirect", direct: 0.5, route: 0.2, fired: false },
  { metric: "verdictDirect", direct: 0.8, route: 0.2, fired: false },
  { metric: "routeMax", direct: 0.55, route: 0.1, fired: true },
  { metric: "routeMax", direct: 0.1, route: 0.6, fired: false },
] as const)("widens once on $metric with direct=$direct, route=$route", async ({ metric, direct, route, fired }) => {
  const config = presetDesign("escalation-default");
  config.escalation = { ...config.escalation!, metric, triggerBelow: 0.5, maxRegions: 1 };
  config.route!.questionForm = "yesno";
  config.verdict!.maxRegions = 1;
  const { requests, judge } = stub((q, req) => {
    if (q.kind === "choice") return choose(q, "implementation");
    if (q.kind === "score") return score(req.stage === "verdict" ? direct : 0.99);
    return { kind: "yes", p: req.stage === "route" ? route : 0.95 };
  });
  const { output } = await runPolicy(config, query, evidence(widenFixture), judge);
  expect(output.escalated).toBe(fired);
  expect(requests.map((r) => r.stage)).toEqual(fired
    ? ["route", "verdict", "escalate", "escalate-verdict"] : ["route", "verdict"]);
  expect(output.results[0]!.path).toBe(fired ? "pause.py" : "retry.py");
  if (fired) {
    expect(requests[2]!.state.units.map((u) => u.unitId)).toEqual(["pause.py"]);
    expect(output.candidates).toHaveLength(2);
  }
});

it.each(["yesno", "choice16"] as const)("widens with %s and judges eight fresh regions across both routes", async questionForm => {
  const source = Array.from({ length: 6 }, (_, i) =>
    `def retry_delay_${i}():\n${"    pass\n".repeat(5)}`).join("");
  const paths = Array.from({ length: 64 }, (_, i) => `part${63 - i}.py`);
  const local = evidence(Object.fromEntries(paths.map((path, i) =>
    [path, i < 3 ? source : "def retry_delay():\n    pass"]).reverse()));
  local.shortlistFiles = paths.map((path, i) => ({ path, rank: i + 1, channels: ["sgrep"] }));
  local.retrieval.codeHits = []; // Only the merged leaders can contribute regions.
  const config: DesignConfig = {
    ...design, shortlist: { channel: "union", k: 16 },
    route: { ...design.route!, includeKind: false },
    verdict: { ...design.verdict!, maxRegions: 6, includeRole: false },
    scoring: { ...design.scoring, lexicalBlend: 0, semanticWeight: 0 },
    escalation: { enabled: true, strategy: "wide-cards", metric: "verdictDirect", triggerBelow: 0.25,
      model: "jev-1.14.0", questionForm, maxFiles: 48, maxRegions: 8 },
  };
  const { requests, judge } = stub((q, req) => {
    if (q.kind === "score") return score(req.stage === "verdict" ? 0.1 : 0.9);
    if (q.kind === "choice") return choose(q, q.options[1]!.key);
    if (req.stage === "escalate") return { kind: "yes", p: 0.8 };
    return { kind: "yes", p: paths.slice(0, 3).includes(q.id.slice("route:".length)) ? 0.9 : 0 };
  });
  const { output } = await runPolicy(config, query, local, judge);
  const ids = (index: number) => requests[index]!.state.units.map(u => u.unitId!);
  expect(ids(0)).toEqual(paths.slice(0, 16));
  expect(ids(2)).toEqual(paths.slice(16));
  expect(requests[2]!.questions.map(q => q.kind)).toEqual(
    questionForm === "choice16" ? Array(3).fill("choice") : Array(48).fill("yes"));
  expect(ids(1)).toHaveLength(6);
  expect(output.yesnoMax).toBe(0.9);
  expect(ids(3)).toHaveLength(8);
  expect(new Set([...ids(1), ...ids(3)]).size).toBe(14);
  const widened = new Set(ids(3).map(id => id.split(":")[0]));
  expect(paths.slice(0, 3).some(path => widened.has(path))).toBe(true);
  expect(paths.slice(16).filter(path => widened.has(path))).toHaveLength(3);
  expect(output).toMatchObject({ escalated: true, verdictDirect: 0.9, absent: false });
});

it("can escalate directly to a definition map, without a second verdict", async () => {
  const config = presetDesign("escalation-default");
  config.escalation = {
    ...config.escalation!, strategy: "one-shot-map", model: "gpt-6-luna", cacheablePrefix: true,
  };
  const { judge, requests } = stub((q) => {
    if (q.kind === "choice") return choose(q, q.id === "kind" ? "implementation" : "none");
    if (q.kind === "score") return score(0.05);
    return { kind: "yes", p: q.id.includes("pause.py") ? 0.96 : 0.01 };
  });
  const { output } = await runPolicy(config, query, evidence(widenFixture), judge);
  expect(requests).toHaveLength(3);
  expect(requests[2]).toMatchObject({ model: "gpt-6-luna", state: { cacheablePrefix: true } });
  expect(output.results[0]).toMatchObject({ path: "pause.py", start: 1, end: 2 });
  expect(output.candidates).toHaveLength(2);
  expect(output.absent).toBe(false);
});

it("asks once per query with the same Luna prefix, one judgment per definition", async () => {
  const config = presetDesign("cached-map-luna");
  const { requests, judge } = stub((q) => ({ kind: "yes", p: q.id.includes("timers.py:4-5") ? 0.9 : 0.1 }));
  const { output } = await runPolicy(config, query, evidence(), judge);
  const other = "schedule";
  await runPolicy(config, other, evidence(fixture, other), judge);
  expect(requests).toHaveLength(2);
  const [first, second] = requests;
  expect(first).toMatchObject({
    model: "gpt-6-luna", stage: "map", state: { query, cacheablePrefix: true, cacheKey: "fixture-map" },
  });
  expect(second!.state.query).toBe(other);
  expect(second!.state.units).toEqual(first!.state.units);
  const prefixes = requests.map((req) => {
    const { pages } = prepareRequest(req);
    expect(pages).toHaveLength(1);
    const body = JSON.parse(pages[0]!.bodyJson);
    expect(body.prompt_cache_key).toBe("fixture-map");
    expect(body.prompt_cache_options).toEqual({ mode: "explicit" });
    expect(Array.isArray(body.input)).toBe(true);
    expect(body.input[0].prompt_cache_breakpoint).toEqual({ mode: "explicit" });
    expect(body.input[1]).toEqual({ type: "input_text", text: `Query: ${req.state.query}` });
    return body.input[0].text as string;
  });
  expect(prefixes[0]).toContain("def retry_delay(attempt):");
  expect(prefixes[1]).toBe(prefixes[0]);
  expect(first!.questions).toHaveLength(4);
  expect(first!.state.units.map((u) => u.text)).toContain("timers.py:4-5: def retry_delay(attempt):");
  expect(output.results[0]).toMatchObject({ path: "timers.py", start: 4, end: 5 });
  expect(output.answerExists).toBe(0.9);
});

it("replays exact requests by question id, including receipts, ranks, scores, and absence", async () => {
  const local = evidence();
  const config = presetDesign("mixed-jev-gemini");
  const { judge } = stub((q) => q.kind === "choice"
    ? choose(q, q.id === "kind" ? "implementation" : "u0") : score(0.1));
  const tape: { request: JudgeRequest; response: JudgeResponse }[] = [];
  const live: JudgePort = async (request) => {
    const { answers } = await judge(request);
    const response: JudgeResponse = { answers, receipts: [{
      stage: request.stage, requestHash: String(tape.length), provider: providerOf(request.model),
      endpoint: "stub", requestedModel: request.model, reportedModel: request.model, sampleId: 0,
      bodyBytes: 20, cacheHit: false, estimatedTokens: 8, upperBoundTokens: 12,
      questionCount: request.questions.length, usage: { inputTokens: 7, outputTokens: 1 },
      costUsd: 0, latencyMs: 0, longContext: false,
    }] };
    tape.push({ request, response });
    return response;
  };
  const original = await runPolicy(config, query, local, live);
  let i = 0;
  const replay = await runPolicy(config, query, evidence(), async (request) => {
    const entry = tape[i++]!;
    expect(request).toStrictEqual(entry.request);
    return { ...entry.response, answers: new Map([...entry.response.answers].reverse()) };
  });
  expect(original.output.absent).toBe(true);
  expect(original.output.results).toHaveLength(3);
  expect(original.receipts.map((r) => r.stage)).toEqual(["route", "verdict"]);
  expect(replay).toStrictEqual(original);
});

it("rejects missing replay cells and stops between stages on cancellation", async () => {
  const local = evidence();
  const step = startPolicy(design, query, local);
  if (step.kind !== "ask") throw new Error("Expected a route");
  expect(() => advancePolicy(step, new Map())).toThrow(/Missing/);
  const controller = new AbortController();
  const { judge, requests } = stub((q) => q.kind === "choice"
    ? choose(q, "implementation") : { kind: "yes", p: 0.8 });
  await expect(runPolicy(design, query, local, async (request, signal) => {
    expect(signal).toBe(controller.signal);
    controller.abort(new Error("cancelled"));
    return judge(request);
  }, controller.signal)).rejects.toThrow("cancelled");
  expect(requests).toHaveLength(1);
});

it("finishes an empty shortlist without a judge and rejects a missing absence question before spending", async () => {
  const { judge, requests } = stub(() => { throw new Error("Unexpected judgment"); });
  const config = presetDesign("better-shortlist-jev");
  const empty = await runPolicy(config, query, evidence({}), judge);
  expect(empty.output).toMatchObject({ absent: true, results: [], answerExists: 0 });
  config.scoring.absenceSignal = "existence";
  await expect(runPolicy(config, query, evidence(), judge)).rejects.toThrow(/existence/);
  expect(requests).toHaveLength(0);
});

it("changes only final scores with definition weight, normalized over admitted regions; roles only label", async () => {
  const local = evidence({
    "b.py": "def retry_delay():\n    pass",
    "a.py": "def retry_delay():\n    pass",
    "z.py": "def retry_delay():\n    pass",
  });
  local.inbound = { "b.py": 4, "z.py": 500 };
  const config = presetDesign("wide-judging");
  config.verdict = {
    ...config.verdict!, questionForm: "yesno", includeRole: true, topFiles: 2, maxRegions: 2,
  };
  config.scoring = {
    ...config.scoring, definitionWeight: 0, lexicalBlend: 0, absenceSignal: "yesnoMax",
  };
  const { requests, judge } = stub((q, req) => q.kind === "choice"
    ? choose(q, q.id === "kind" ? "implementation" : "helper")
    : { kind: "yes", p: req.stage === "route" ? 0.8 : 0.2 });
  const plain = await runPolicy(config, query, local, judge);
  expect(plain.output.results.map((r) => r.path)).toEqual(["a.py", "b.py"]);
  expect(plain.output).toMatchObject({ answerExists: 0.2, absent: true });
  config.scoring.definitionWeight = 0.5;
  const boosted = await runPolicy(config, query, local, judge);
  expect(requests.slice(2)).toStrictEqual(requests.slice(0, 2));
  expect(boosted.output.results[0]).toMatchObject({ path: "b.py", role: "helper" });
  expect(boosted.output.results[0]!.score).toBeCloseTo(plain.output.results[1]!.score * 1.5);
  config.verdict.includeRole = false;
  const unlabeled = await runPolicy(config, query, local, judge);
  expect(unlabeled.output.results.map((r) => ({ ...r, role: "helper" }))).toStrictEqual(boosted.output.results);
});

it("applies corroborated kind to route and rubric, and keeps global existence separate from direct", async () => {
  const q = "which tests check retry delay?";
  const config = presetDesign("wide-judging");
  config.scoring = { ...config.scoring, lexicalBlend: 0, absenceSignal: "existence" };
  config.verdict!.includeExistence = true;
  const { requests, judge } = stub((question) => {
    if (question.kind === "choice") return choose(question, "tests");
    if (question.kind === "score") return score(0.9);
    return { kind: "yes", p: question.id === "existence" ? 0.1 : 0.8 };
  });
  const { output } = await runPolicy(config, q, evidence(fixture, q), judge);
  expect(output).toMatchObject({
    kindApplied: "tests", answerExists: 0.1, verdictDirect: 0.9, absent: true,
  });
  expect(requests[1]!.state.units[0]!.unitId).toMatch(/^tests\//);
  const rubric = requests[1]!.questions.find((question) => question.kind === "score");
  expect(rubric?.levels[3]).toContain("specific test");
  expect(output.results[0]!.role).toBe("test");
});

it("keeps lexical evidence at the edge of a chunk larger than a verdict window", () => {
  const body = Array.from({ length: 110 }, (_, i) => `    x = ${i}`);
  const local = evidence({ "large.py": ["def schedule():", ...body, "    retry_delay()"].join("\n") });
  const [region] = selectCandidateRegions(local.corpus, [{ path: "large.py", score: 1 }], local, { maxRegions: 1 });
  expect(region!.text).toContain("retry_delay()");
  expect(region!.end - region!.start + 1).toBeLessThanOrEqual(95);
});

it("retains confidence from an escalation judging a previously seen range without listing it twice", async () => {
  const config = presetDesign("escalation-default");
  config.escalation!.strategy = "one-shot-map";
  const { judge } = stub((q) => {
    if (q.kind === "choice") return choose(q, q.id === "kind" ? "implementation" : "u0");
    if (q.kind === "score") return score(0.1);
    return { kind: "yes", p: 0.6 };
  });
  const { output } = await runPolicy(config, query, evidence({ "retry.py": widenFixture["retry.py"] }), judge);
  expect(output.absent).toBe(false);
  expect(output.answerExists).toBe(0.6);
  expect(output.candidates).toHaveLength(1);
  expect(output.results).toHaveLength(1);
});

const markdown = [
  "---", "sidebar_position: 2", "---", "", "# Caching", "", "Intro paragraph about caching responses.", "",
  "```python", "# not a heading", "x = 1", "```", "", "## Disk cache", "", "Disk cache stores entries on disk.",
  "", "## Memory cache", "", "Memory cache keeps entries in process.", "",
].join("\n");

it("splits Markdown at headings outside fences and reST at adornments", () => {
  const md = indexFileText("guide/cache.md", markdown, 0, markdown.length);
  expect(proseSections(md).map((s) => [s.start, s.end, s.trail])).toEqual([
    [1, 3, ""], [5, 12, "Caching"], [14, 16, "Caching > Disk cache"], [18, 20, "Caching > Memory cache"],
  ]);
  const rst = "=====\nTasks\n=====\n\nIntro text for tasks.\n\nCreating\n--------\n\nCreate a task here.\n";
  const doc = indexFileText("tasks.rst", rst, 0, rst.length);
  expect(proseSections(doc).map((s) => [s.start, s.level, s.trail])).toEqual([[1, 1, "Tasks"], [7, 2, "Tasks > Creating"]]);
  expect(formatProseCard(doc, "create")).toBe("tasks.rst: Tasks — Intro text for tasks. | Creating");
});

it("leads a prose card with prose, not front matter or fenced code", () => {
  const md = indexFileText("guide/cache.md", markdown, 0, markdown.length);
  expect(formatProseCard(md, "memory cache")).toBe(
    "guide/cache.md: Caching — Intro paragraph about caching responses. | Memory cache; Disk cache");
});

it("lets section text rank sections inside a coarse sgrep hit instead of the hit's midpoint", () => {
  const doc = ["# Install", "", ...Array.from({ length: 8 }, (_, i) => `Install step ${i} for the package.`), "",
    "## Platforms", "", ...Array.from({ length: 8 }, (_, i) => `Platform note ${i}.`), "",
    "## Troubleshooting", "", "If pip finds no matching distribution, use a native Python."].join("\n");
  const hit = { path: "install.md", start: 1, end: 24, text: doc, lexicalScore: 0, semanticScore: 1, fusedScore: 1 };
  const local = evidence({ "install.md": doc }, "pip says no matching distribution", [hit]);
  const [top] = selectCandidateRegions(local.corpus, [{ path: "install.md", score: 1 }], local, { maxRegions: 1, prose: true });
  // The hit's midpoint (line 12) lies in "Platforms"; the answer is "Troubleshooting".
  expect([top!.start, top!.end, top!.sources]).toEqual([23, 25, ["sgrep", "section"]]);
});

it("states shared route and verdict instructions once and names only the unit per question", async () => {
  const { judge, requests } = stub((q) => q.kind === "yes" ? { kind: "yes", p: 0.7 }
    : q.kind === "score" ? score(0.8) : choose(q, q.options[0]!.key));
  const config: DesignConfig = {
    ...design, route: { ...design.route!, includeKind: false, questionText: "shared" },
    verdict: { ...design.verdict!, includeRole: false, questionText: "shared" },
  };
  await runPolicy(config, query, evidence(), judge);
  const [route, verdict] = requests;
  expect(route!.state.task).toMatch(/^For each unit, is it likely that the unit /);
  expect(route!.questions.map((q) => q.instructions)).toEqual(route!.state.units.map((u) => `Answer the task for ${u.key}.`));
  expect(verdict!.state.task).toContain("Direct: Direct evidence:");
  expect(verdict!.questions[0]).toMatchObject({ instructions: "Score u0.", levels: ["Unrelated.", "Adjacent.", "Supporting.", "Direct."] });
  await runPolicy(design, query, evidence(), judge);
  expect(requests[2]!.state.task).toBeUndefined();
  expect(requests[3]!.state.task).toBeUndefined();
});

it("judges a mostly-prose root as docs: docs rubric and prose cards", async () => {
  const { judge, requests } = stub((q) => q.kind === "yes" ? { kind: "yes", p: 0.7 }
    : q.kind === "score" ? score(0.8) : choose(q, q.options[0]!.key));
  const config: DesignConfig = { ...design, route: { ...design.route!, includeKind: false },
    verdict: { ...design.verdict!, includeRole: false }, docs: { sections: true, mode: "auto" } };
  const docsQuery = "how does the memory cache keep entries?";
  await runPolicy(config, docsQuery, evidence({ "guide/cache.md": markdown }, docsQuery), judge);
  expect(requests[0]!.state.units[0]!.text).toMatch(/^guide\/cache\.md: Caching — /);
  expect(requests[1]!.questions[0]!.kind === "score" && requests[1]!.questions[0]!.levels[3]).toContain("directly answers the question");
  expect(requests[1]!.state.units[0]!.text).toContain("Section: Caching > Memory cache");
});

describe("second look and escalation floor", () => {
  // One long file whose answer shares few query terms, so the first verdict never sees it.
  const body = (line: string) => Array.from({ length: 40 }, (_, i) => `    ${line} + ${i}\n`).join("");
  const filler = Array.from({ length: 14 }, (_, i) => `def retry_delay_case_${i}(attempt):\n${body("retry_delay = attempt")}`).join("\n");
  const sources = { "timers.py": `${filler}\ndef answer(attempt):\n${body("wait = 2 ** attempt  # delay")}` };
  const look: DesignConfig = { ...presetDesign("default"), id: "t", shortlist: { channel: "lexical", k: 20 } };
  // `shares` are the skim's shares for the answer and then for other units.
  const run = async (first: number, config = look, shares = [0.9, 0.06, 0.04]) => {
    const { judge, requests } = stub((q, req) => {
      const at = req.state.units.findIndex((u) => u.text.includes("answer"));
      if (q.kind === "yes") return { kind: "yes", p: 0.9 };
      if (q.kind === "choice") {
        if (q.id !== "skim") return choose(q, "none");
        const ranked = [`u${at}`, ...q.options.map((o) => o.key).filter((key) => key !== `u${at}`)];
        return { ...choose(q, `u${at}`), p: Object.fromEntries(ranked.map((key, i) => [key, shares[i] ?? 0])) };
      }
      return score(req.stage === "second-verdict" && q.id.includes(req.state.units[at]?.unitId ?? "-") ? 0.95 : first);
    });
    const { output } = await runPolicy(config, query, evidence(sources), judge);
    return { output, stages: requests.map((r) => r.stage), requests };
  };

  it("skims unjudged regions of the best file and ranks the pick first when the verdict is unconvincing", async () => {
    const { output, stages, requests } = await run(0.4);
    expect(stages).toEqual(["route", "verdict", "skim", "second-verdict"]);
    expect(output.results[0]!.text).toContain("def answer");
    const judged = new Set(requests[1]!.state.units.map((u) => u.unitId));
    expect(requests[2]!.state.units.some((u) => judged.has(u.unitId))).toBe(false);
    expect(requests[2]!.state.task).toContain("A = timers.py");
    expect(requests[2]!.state.units.every((u) => /^A\d+: /.test(u.text))).toBe(true);
  });

  it("judges only picks above the pick floor, at most four", async () => {
    const judged = async (shares: number[]) => (await run(0.4, look, shares)).requests[3]!.state.units.length;
    expect(await judged([0.9, 0.06, 0.04])).toBe(2);
    expect(await judged([0.3, 0.2, 0.2, 0.2, 0.1])).toBe(4);
  });

  it("judges nothing when the skim is diffuse", async () => {
    expect((await run(0.4, look, [0.24, 0.2, 0.2])).stages).toEqual(["route", "verdict", "skim"]);
    expect((await run(0.4, look, [0.25, 0.2, 0.2])).stages).toEqual(["route", "verdict", "skim", "second-verdict"]);
  });

  it.each([[0.6, "convincing"], [0.049, "absent"]])("does not run at directness %d (%s)", async (direct) => {
    const { stages } = await run(direct, { ...look, escalation: { ...look.escalation!, enabled: false } });
    expect(stages).toEqual(["route", "verdict"]);
  });

  it("skips the escalated verdict only when no wide-search file reaches the floor", async () => {
    const files = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`m${i}.py`, `def retry_delay_${i}(attempt):\n    return attempt\n`]));
    const stagesWhen = async (p: number) => {
      const { judge, requests } = stub((q) => q.kind === "yes" ? { kind: "yes", p: 0.1 } : q.kind === "score" ? score(0.01)
        : { ...choose(q, "none"), p: Object.fromEntries(q.options.map((o, i) => [o.key, i === 1 ? p : i === 0 ? 1 - p : 0])) });
      const { output } = await runPolicy(look, query, { ...evidence(files) }, judge);
      expect(output).toMatchObject({ absent: true, escalated: true });
      return requests.map((r) => r.stage);
    };
    expect(await stagesWhen(0.29)).toEqual(["route", "verdict", "escalate"]);
    expect(await stagesWhen(0.3)).toEqual(["route", "verdict", "escalate", "escalate-verdict"]);
  });
});
