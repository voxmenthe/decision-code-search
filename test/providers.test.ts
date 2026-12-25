import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeUsageCostUsd,
  type Answer,
  type JudgeRequest,
  type ModelPin,
  type Question,
} from "../src/judge.ts";
import { parseEnvFile, resolveApiKey } from "../src/providers/env.ts";
import {
  decodeResponse,
  estimateTokens,
  getCodec,
  prepareRequest,
  requestHash,
  upperBoundTokens,
} from "../src/providers/index.ts";

const yes = { id: "existence", kind: "yes", instructions: "Relevant [u0]?" } as const;
const choice = {
  id: "menu",
  kind: "choice",
  instructions: "Which unit?",
  options: [
    { key: "a", text: "Unit [u0]" },
    { key: "b", text: "None" },
  ],
} as const;
const score = {
  id: "extent",
  kind: "score",
  instructions: "How relevant is [u0]?",
  levels: ["none", "related", "direct"],
} as const;

function request(
  model: ModelPin,
  questions: readonly Question[] = [yes, choice, score],
): JudgeRequest {
  return {
    model,
    state: {
      query: "find foo",
      units: [{ key: "u0", text: "café\nfoo", unitId: "private/path" }],
    },
    questions,
    stage: "route",
    sampleId: 7,
  };
}

describe("key loading", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("parses quotes before comments and preserves embedded # and =", () => {
    expect(parseEnvFile([
      "# settings",
      ' export GEMINI_API_KEY="abc=#123" # my key',
      "TYPESAFE_API_KEY = 'test # key' # 'comment'",
      "export OPENAI_API_KEY=ab#c==   # trailing",
      "EMPTY=  # absent",
    ].join("\r\n"))).toEqual({
      GEMINI_API_KEY: "abc=#123",
      TYPESAFE_API_KEY: "test # key",
      OPENAI_API_KEY: "ab#c==",
      EMPTY: "",
    });
  });

  it("checks the process before touching the file and honors env overrides", () => {
    vi.stubEnv("TYPESAFE_API_KEY", "local");
    const read = vi.spyOn(fs, "readFileSync").mockReturnValue('GEMINI_API_KEY="file" # note');
    expect(resolveApiKey("typesafe")).toBe("local");
    expect(resolveApiKey("openai", { env: { OPENAI_API_KEY: "override" } })).toBe("override");
    expect(read).not.toHaveBeenCalled();
    expect(resolveApiKey("gemini", { env: {}, envFilePath: "settings" })).toBe("file");
    expect(read).toHaveBeenCalledWith("settings", "utf8");
  });

  it("uses the home file on a blank variable, without exposing other settings on error", () => {
    const read = vi.spyOn(fs, "readFileSync")
      .mockReturnValue("TYPESAFE_API_KEY=private\nOPENAI_API_KEY='  '");
    expect(resolveApiKey("typesafe", { env: { TYPESAFE_API_KEY: " " } })).toBe("private");
    expect(read).toHaveBeenCalledWith(path.join(os.homedir(), ".env"), "utf8");
    for (const provider of ["openai", "gemini"] as const) {
      const resolve = () => resolveApiKey(provider, { env: {} });
      expect(resolve).toThrow(/API_KEY/);
      expect(resolve).not.toThrow(/private/);
    }
    const malformed = () => parseEnvFile('KEY="secret');
    expect(malformed).toThrow();
    expect(malformed).not.toThrow(/secret/);
  });

  it("does not propagate file errors or path contents as secrets", () => {
    vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw Object.assign(new Error("private"), { code: "ENOENT" });
    });
    const resolve = () => resolveApiKey("gemini", { env: {}, envFilePath: "private" });
    expect(resolve).toThrow(/GEMINI_API_KEY/);
    expect(resolve).not.toThrow(/private/);
  });
});

describe("physical identity and metering", () => {
  it("hashes an ordered tuple with sorted non-auth headers and the exact body string", () => {
    const model = "jev-1.13.0";
    const endpoint = "https://api.typesafe.ai/v1/systemone";
    const header = "TypeSafe-Danger-Zone-Long-Context";
    const body = '{"input":"é"}';
    const hash = requestHash("typesafe", endpoint, model, {
      [header]: "true", "Content-Type": "application/json",
      AUTHORIZATION: "private", "X-Goog-Api-Key": "private", "x-api-key": "private",
    }, body);
    const tuple = ["typesafe", endpoint, model, [
      ["Content-Type", "application/json"], [header, "true"],
    ], body];
    expect(hash).toBe(createHash("sha256").update(JSON.stringify(tuple)).digest("hex"));
    const publicHeaders = { "Content-Type": "application/json", [header]: "true" };
    expect(requestHash("typesafe", endpoint, model, publicHeaders, body)).toBe(hash);
    expect(requestHash("typesafe", endpoint, model, publicHeaders, body + " ")).not.toBe(hash);
    expect(requestHash("typesafe", endpoint, model, { ...publicHeaders, [header]: "false" }, body))
      .not.toBe(hash);
  });

  it("separates estimates, hard bounds and exact physical request identity", () => {
    const model = "jev-1.14.0";
    const req = request(model, [yes]);
    const base = prepareRequest(req).pages[0]!;
    const calibrated = prepareRequest({
      ...req, stage: "symbols", sampleId: 23,
      state: { ...req.state, units: [{ ...req.state.units[0]!, unitId: "another-id" }] },
      questions: [{ ...yes, id: "rebound" }],
    }, { calibratedBytesPerToken: { symbols: 3, "jev-1.14.0:symbols": 2 } }).pages[0]!;
    expect(calibrated.requestHash).toBe(base.requestHash);
    expect(calibrated.estimatedTokens).toBe(Math.ceil(base.bodyBytes / 2));
    expect(base.estimatedTokens).toBe(Math.ceil(base.bodyBytes / 2.82));
    expect(calibrated.upperBoundTokens).toBe(base.upperBoundTokens);
    expect(calibrated.upperBoundTokens).toBe(Math.ceil(base.bodyBytes / 1.5) + 264);
    const replay = decodeResponse(calibrated, {
      answers: { q0: { type: "noul", noul: 0 } },
      usage: { input_tokens: 1, output_tokens: 0 },
    });
    expect([...replay.answers.keys()]).toEqual(["rebound"]);
  });

  it("uses stage-specific rates with a fallback and rejects nonpositive calibration", () => {
    expect(estimateTokens(2819, "route")).toBe(1000);
    expect(estimateTokens(1849, "symbols")).toBe(1000);
    expect(estimateTokens(3949, "verdict")).toBe(1000);
    expect(estimateTokens(2799)).toBe(1000);
    expect(estimateTokens(2799, "unknown")).toBe(1000);
    expect(estimateTokens(101, "route", "gpt-6-luna", { route: 4 })).toBe(26);
    expect(() => estimateTokens(100, "route", "gpt-6-luna", { route: 0 })).toThrow();
    expect(upperBoundTokens(10, 3)).toBe(287);
  });

  it("rejects ambiguous domain and wire identifiers before encoding", () => {
    const req = request("jev-1.13.0");
    expect(() => prepareRequest({ ...req, questions: [yes, yes] })).toThrow(/duplicate/i);
    const units = [...req.state.units, ...req.state.units];
    expect(() => prepareRequest({ ...req, state: { ...req.state, units } })).toThrow(/duplicate/i);
    const options = [choice.options[0], choice.options[0]];
    expect(() => prepareRequest({ ...req, questions: [{ ...choice, options }] })).toThrow(/duplicate/i);
  });
});

const keyedQuestions = {
  q0: { type: "noul", instructions: yes.instructions },
  q1: { type: "choice", instructions: choice.instructions, criteria: { a: "Unit [u0]", b: "None" } },
  q2: { type: "score", instructions: score.instructions, criteria: score.levels },
};

const keyedAnswers = {
  q0: { type: "noul", noul: 0.6 },
  q1: { type: "choice", choice: "a", probabilities: { a: 0.8, b: 0.2 }, confidence: 0.75 },
  q2: { type: "score", score: 1.2, probabilities: { 0: 0.1, 1: 0.6, 2: 0.3 }, confidence: 0.5 },
};

const expectedAnswers = new Map<string, Answer>([
  [yes.id, { kind: "yes", p: 0.6 }],
  [choice.id, { kind: "choice", key: "a", p: { a: 0.8, b: 0.2 }, confidence: 0.75 }],
  [score.id, { kind: "score", mean: 1.2, p: [0.1, 0.6, 0.3], confidence: 0.5 }],
]);

describe("Jev", () => {
  it.each([
    { count: 1, bytes: 41_604, threshold: 28_000 },
    { count: 3, bytes: 86_580, threshold: 58_000 },
  ])("enables long context only above the $threshold token threshold", ({ count, bytes, threshold }) => {
    const model = "jev-1.13.0";
    const questions = Array.from({ length: count }, (_, i) => ({ ...yes, id: String(i) }));
    const remaining = bytes - prepareRequest(request(model, questions)).totalBytes;
    const makePage = (extra: number) => {
      const perQuestion = Math.floor(remaining / count);
      const padded = questions.map((q, i) => ({
        ...q,
        instructions: q.instructions + "x".repeat(perQuestion + (i === 0 ? remaining % count + extra : 0)),
      }));
      return prepareRequest(request(model, padded)).pages[0]!;
    };
    const normal = makePage(0);
    const long = makePage(1);
    expect(normal.upperBoundTokens).toBe(threshold);
    expect(normal.headers).toEqual({});
    expect(long.upperBoundTokens).toBe(threshold + 1);
    expect(long.headers).toEqual({ "TypeSafe-Danger-Zone-Long-Context": "true" });
    expect(long.infeasibleReason).toBeUndefined();
  });

  it.each(["jev-1.13.0", "jev-1.14.0", "jev-1.16.0"] as const)("round-trips %s by domain ID", (model) => {
    const req = request(model);
    const prepared = getCodec(model).prepare(req);
    const page = prepared.pages[0]!;
    expect(prepared).toEqual(prepareRequest(req));
    expect(page.provider).toBe("typesafe");
    expect(page.endpoint).toBe("https://api.typesafe.ai/v1/systemone");
    expect(page.headers).toEqual({});
    expect(JSON.parse(page.bodyJson)).toEqual({
      model,
      state: { query: "find foo", units: { u0: "café\nfoo" } },
      questions: keyedQuestions,
    });
    expect(page.bodyBytes).toBe(Buffer.byteLength(page.bodyJson));
    expect(decodeResponse(page, {
      model: "reported",
      answers: keyedAnswers,
      usage: { input_tokens: 12, output_tokens: 3 },
    })).toEqual({
      answers: expectedAnswers,
      usage: { inputTokens: 12, outputTokens: 3 },
      reportedModel: "reported",
    });
  });
});

it("sends Drex the Jev wire format at Nace's endpoint, without Jev's long-context header", () => {
  const page = prepareRequest(request("drex-max-v2.5")).pages[0]!;
  expect(page).toMatchObject({ provider: "nace", endpoint: "https://console.nace.ai/v1/systemone", headers: {} });
  expect(JSON.parse(page.bodyJson)).toEqual({ model: "drex-max-v2.5",
    state: { query: "find foo", units: { u0: "café\nfoo" } }, questions: keyedQuestions });
});

describe("Gemini", () => {
  const page = prepareRequest(request("gemini-decision-2")).pages[0]!;
  const usage = { total_input_tokens: 345 };

  it("labels the same units referenced by the keyed questions", () => {
    expect(page.provider).toBe("gemini");
    expect(page.endpoint).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect(JSON.parse(page.bodyJson)).toEqual({
      model: "gemini-decision-2",
      input: "Query: find foo\n\n[u0]\ncafé\nfoo\n\n",
      questions: keyedQuestions,
    });
  });

  it("accepts indexed score probabilities and missing output usage or model", () => {
    const answers = {
      ...keyedAnswers,
      q2: { ...keyedAnswers.q2, probabilities: [0.1, 0.6, 0.3] },
    };
    expect(decodeResponse(page, { answers, usage })).toEqual({
      answers: expectedAnswers,
      usage: { inputTokens: 345, outputTokens: 0 },
      reportedModel: "unknown",
    });
  });

  it.each([0, 0.001, 0.999, 1])("preserves noul = %s and keyed level probabilities", noul => {
    const result = decodeResponse(page, {
      answers: { ...keyedAnswers, q0: { type: "noul", noul } },
      usage: { ...usage, total_output_tokens: 2 },
    });
    expect(result.answers.get(yes.id)).toEqual({ kind: "yes", p: noul });
    expect(result.answers.get(score.id)).toEqual(expectedAnswers.get(score.id));
    expect(result.usage.outputTokens).toBe(2);
  });

  it("rejects prompt blocks even with otherwise valid answers", () => {
    expect(() => decodeResponse(page, {
      prompt_feedback: { block_reason: "SAFETY" }, answers: keyedAnswers, usage,
    })).toThrow(/block/i);
  });
});

const predicate = { name: "q0", type: "predicate", probability: 0.6 };
const lunaAnswers = [
  {
    name: "q2", type: "score", score: 1.2, confidence: 0.5,
    probabilities: [
      { value: 2, probability: 0.3 },
      { value: 0, probability: 0.1 },
      { value: 1, probability: 0.6 },
    ],
  },
  predicate,
  {
    name: "q1", type: "choice", selected: "a", confidence: 0.75,
    probabilities: [{ value: "b", probability: 0.2 }, { value: "a", probability: 0.8 }],
  },
];

describe("Luna", () => {
  const model = "gpt-6-luna";
  const page = prepareRequest(request(model)).pages[0]!;
  const usage = { input_tokens: 123 };

  it("uses named questions, labeled levels and query-first text by default", () => {
    expect(page.provider).toBe("openai");
    expect(page.endpoint).toBe("https://api.openai.com/v1/decisions");
    expect(JSON.parse(page.bodyJson)).toEqual({
      model,
      input: "Query: find foo\n\n[u0]\ncafé\nfoo\n\n",
      questions: [
        { type: "predicate", name: "q0", instructions: yes.instructions },
        {
          type: "choice", name: "q1", instructions: choice.instructions,
          choices: [{ value: "a", description: "Unit [u0]" }, { value: "b", description: "None" }],
        },
        {
          type: "score", name: "q2", instructions: score.instructions,
          levels: [
            { label: "L0", description: "none" },
            { label: "L1", description: "related" },
            { label: "L2", description: "direct" },
          ],
        },
      ],
    });
  });

  it("keeps the whole map byte-identical with an explicit cache breakpoint across queries and clips the cache key", () => {
    const req = request(model);
    const cacheKey = "partition".repeat(10);
    for (const query of ["first", "second"]) {
      const prepared = prepareRequest({
        ...req,
        state: {
          query, cacheablePrefix: true, cacheKey,
          units: [...req.state.units, { key: "u7", text: "bar" }],
        },
      });
      expect(JSON.parse(prepared.pages[0]!.bodyJson)).toMatchObject({
        input: [
          {
            type: "input_text",
            text: "[u0]\ncafé\nfoo\n\n[u7]\nbar\n\n",
            prompt_cache_breakpoint: { mode: "explicit" },
          },
          { type: "input_text", text: "Query: " + query },
        ],
        prompt_cache_options: { mode: "explicit" },
        prompt_cache_key: cacheKey.slice(0, 64),
      });
    }
  });

  it.each([1, 11])("rejects %i score levels", count => {
    const levels = Array.from({ length: count }, (_, i) => String(i));
    expect(() => prepareRequest(request(model, [{ ...score, levels }]))).toThrow(/levels/);
  });

  it("binds answers by name and probabilities by value, including zero", () => {
    expect(decodeResponse(page, { answers: lunaAnswers, usage })).toEqual({
      answers: expectedAnswers,
      usage: { inputTokens: 123, outputTokens: 0 },
      reportedModel: "unknown",
    });
  });

  it("accepts choice, keyed probabilities and flat cache accounting", () => {
    const answers = [
      predicate,
      { name: "q1", ...keyedAnswers.q1 },
      { name: "q2", ...keyedAnswers.q2 },
    ];
    const result = decodeResponse(page, {
      answers,
      usage: { prompt_tokens: 50, output_tokens: 1, cached_tokens: 12, cache_write_tokens: 8 },
    });
    expect(result.answers).toEqual(expectedAnswers);
    expect(result.usage).toEqual({
      inputTokens: 50, outputTokens: 1, cachedTokens: 12, cacheWriteTokens: 8,
    });
  });

  it.each([
    [272_000, 1],
    [272_001, 2],
  ])("prices all token classes at %i input tokens", (input, multiplier) => {
    const decoded = decodeResponse(page, {
      answers: lunaAnswers,
      usage: {
        input_tokens: input, cached_tokens: 0, cache_write_tokens: 0,
        input_tokens_details: { cached_tokens: 100_000, cache_write_tokens: 20_000 },
      },
    });
    expect(decoded.usage).toMatchObject({ cachedTokens: 100_000, cacheWriteTokens: 20_000 });
    const expected = ((input - 120_000) * 0.1 + 1000 + 2500) * multiplier / 1e6;
    expect(computeUsageCostUsd(model, decoded.usage)).toBeCloseTo(expected, 12);
  });

  it("fails loudly on both top-level and per-answer refusals", () => {
    expect(() => decodeResponse(page, { refusal: "declined" })).toThrow(/refusal/i);
    expect(() => decodeResponse(page, { answers: [{ refusal: "declined" }] })).toThrow(/refusal/i);
    const answers = lunaAnswers.map(a => a.name === "q2" ? { ...a, refusal: "declined" } : a);
    expect(() => decodeResponse(page, { answers, usage })).toThrow(/refusal/i);
  });
});

describe("physical pages", () => {
  it.each([
    { model: "gemini-decision-2", cap: 1000 },
    { model: "gpt-6-luna", cap: 400 },
  ] as const)("limits $model to $cap questions and rebinds each page", ({ model, cap }) => {
    const questions = Array.from({ length: cap + 1 }, (_, i) => ({ ...yes, id: "item-" + i }));
    const prepared = prepareRequest(request(model, questions));
    expect(prepared.pages.map(p => p.questions.length)).toEqual([cap, 1]);
    const first = prepared.pages[0]!;
    const last = prepared.pages[1]!;
    const a = JSON.parse(first.bodyJson);
    const b = JSON.parse(last.bodyJson);
    expect(a.input).toBe(b.input);
    expect(Object.keys(a.questions)).toHaveLength(cap);
    expect(Object.keys(b.questions)).toHaveLength(1);
    expect(first.wireToDomain.get("q" + (cap - 1))).toBe("item-" + (cap - 1));
    expect([...last.wireToDomain]).toEqual([["q0", "item-" + cap]]);
    expect(prepared.totalBytes).toBe(Buffer.byteLength(first.bodyJson) + Buffer.byteLength(last.bodyJson));
    expect(prepared.totalEstimatedTokens).toBe(first.estimatedTokens + last.estimatedTokens);
    expect(prepared.totalUpperBoundTokens).toBe(first.upperBoundTokens + last.upperBoundTokens);
    const raw = model === "gpt-6-luna"
      ? { answers: [predicate], usage: { input_tokens: 1 } }
      : { answers: { q0: keyedAnswers.q0 }, usage: { total_input_tokens: 1 } };
    expect([...decodeResponse(last, raw).answers]).toEqual([["item-" + cap, { kind: "yes", p: 0.6 }]]);
  });

  it.each([
    { model: "jev-1.14.0", limit: 262_144 },
    { model: "gemini-decision-2", limit: 262_144 },
    { model: "gpt-6-luna", limit: 922_000 },
  ] as const)("packs $model without splitting questions or losing shared state", ({ model, limit }) => {
    const instructions = "x".repeat(limit);
    const large = { ...yes, instructions };
    const prepared = prepareRequest(request(model, [large, { ...large, id: "other" }]));
    expect(prepared.infeasibleReason).toBeUndefined();
    expect(prepared.pages).toHaveLength(2);
    for (const page of prepared.pages) {
      expect(page.bodyJson).toContain("find foo");
      expect(page.bodyJson).toContain(instructions);
      expect(page.upperBoundTokens).toBeLessThanOrEqual(limit);
      expect(page.bodyBytes).toBe(Buffer.byteLength(page.bodyJson));
    }
    const huge = request(model, [choice]);
    huge.state.query = "é".repeat(limit);
    const rejected = prepareRequest(huge);
    expect(rejected.pages[0]!.upperBoundTokens).toBeGreaterThan(limit);
    expect(rejected.infeasibleReason).toBeTruthy();
    expect(rejected.pages[0]!.infeasibleReason).toBe(rejected.infeasibleReason);
  });
});

describe("strict response contracts", () => {
  const jevPage = prepareRequest(request("jev-1.13.0")).pages[0]!;
  const { q0, q1, q2 } = keyedAnswers;
  const usage = { input_tokens: 10, output_tokens: 0 };

  it.each([
    ["missing ID", { q0, q1 }],
    ["extra ID", { q0, q1, q2, q3: q0 }],
    ["wrong ID", { q0, q1, q3: q2 }],
    ["wrong type", { q0: q1, q1, q2 }],
    ["missing answer", { q0: null, q1, q2 }],
    ["NaN noul", { q0: { ...q0, noul: NaN }, q1, q2 }],
    ["non-numeric noul", { q0: { ...q0, noul: "0" }, q1, q2 }],
    ["out-of-range noul", { q0: { ...q0, noul: 1.01 }, q1, q2 }],
    ["unknown choice", { q0, q1: { ...q1, choice: "toString" }, q2 }],
    ["missing option", { q0, q1: { ...q1, probabilities: { a: 1 } }, q2 }],
    ["substituted option", { q0, q1: { ...q1, probabilities: { a: 1, c: 0 } }, q2 }],
    ["negative mass", { q0, q1: { ...q1, probabilities: { a: 1, b: -0.01 } }, q2 }],
    ["bad sum", { q0, q1: { ...q1, probabilities: { a: 0.2, b: 0.74 } }, q2 }],
    ["confidence > 1", { q0, q1: { ...q1, confidence: 1.01 }, q2 }],
    ["missing confidence", { q0, q1, q2: { ...q2, confidence: undefined } }],
    ["mean > last level", { q0, q1, q2: { ...q2, score: 2.1 } }],
    ["non-finite mean", { q0, q1, q2: { ...q2, score: Infinity } }],
    ["missing distribution", { q0, q1, q2: { ...q2, probabilities: undefined } }],
    ["missing zero", { q0, q1, q2: { ...q2, probabilities: { 1: 0.6, 2: 0.4 } } }],
    ["extra level", { q0, q1, q2: { ...q2, probabilities: { ...q2.probabilities, 3: 0 } } }],
    ["NaN probability", { q0, q1, q2: { ...q2, probabilities: { 0: NaN, 1: 1, 2: 0 } } }],
  ])("rejects %s", (_, answers) => {
    expect(() => decodeResponse(jevPage, { answers, usage })).toThrow();
  });

  it("tolerates rounded mass without renormalizing or dropping zero", () => {
    const probabilities = { a: 0.95, b: 0 };
    const answers = { q0, q1: { ...q1, probabilities }, q2 };
    expect(decodeResponse(jevPage, { answers, usage }).answers.get(choice.id)?.p)
      .toEqual(probabilities);
  });

  it.each([
    undefined, {}, { input_tokens: 1 }, { ...usage, input_tokens: -1 },
    { ...usage, output_tokens: 0.1 }, { ...usage, input_tokens: NaN },
  ])("rejects bad Jev usage %j", invalid => {
    expect(() => decodeResponse(jevPage, { answers: keyedAnswers, usage: invalid })).toThrow(/usage/);
  });

  it("requires Gemini's own usage fields and every array element", () => {
    const page = prepareRequest(request("gemini-decision-2")).pages[0]!;
    expect(() => decodeResponse(page, { answers: keyedAnswers, usage })).toThrow(/usage/);
    expect(() => decodeResponse(page, {
      answers: { q0, q1, q2: { ...q2, probabilities: [0.1, 0.9] } },
      usage: { total_input_tokens: 1 },
    })).toThrow(/probabil/);
  });

  const lunaPage = prepareRequest(request("gpt-6-luna")).pages[0]!;
  it.each([
    ["missing name", [lunaAnswers[0], { type: "predicate", probability: 0 }, lunaAnswers[2]]],
    ["duplicate name", [lunaAnswers[0], predicate, predicate]],
    ["unknown name", [lunaAnswers[0], { ...predicate, name: "q3" }, lunaAnswers[2]]],
    ["wrong type", [lunaAnswers[0], { name: "q0", ...q0 }, lunaAnswers[2]]],
    ["invalid predicate", [lunaAnswers[0], { ...predicate, probability: NaN }, lunaAnswers[2]]],
    ["empty predicate", [lunaAnswers[0], { type: "predicate", name: "q0" }, lunaAnswers[2]]],
    ["invalid choice", [lunaAnswers[0], predicate, { ...lunaAnswers[2], selected: "c" }]],
    ["duplicate probability", [lunaAnswers[0], predicate, {
      ...lunaAnswers[2],
      probabilities: [
        { value: "a", probability: 1 }, { value: "a", probability: 1 }, { value: "b", probability: 0 },
      ],
    }]],
    ["missing level zero", [{
      ...lunaAnswers[0], probabilities: [{ value: 1, probability: 1 }, { value: 2, probability: 0 }],
    }, predicate, lunaAnswers[2]]],
  ])("rejects Luna %s", (_, answers) => {
    expect(() => decodeResponse(lunaPage, { answers, usage })).toThrow();
  });

  it.each([
    { ...usage, input_tokens_details: { cached_tokens: -1 } },
    { ...usage, cache_write_tokens: 0.5 },
    { ...usage, cached_tokens: NaN },
    { ...usage, cached_tokens: 6, cache_write_tokens: 5 },
    { ...usage, input_tokens_details: "wrong" },
  ])("rejects inconsistent cache counts %j", invalid => {
    expect(() => decodeResponse(lunaPage, { answers: lunaAnswers, usage: invalid })).toThrow();
  });
});
