import { afterEach, expect, it, vi } from "vitest";
import {
  evaluate,
  packJudgments,
  requestBody,
  stateBytes,
  type Judgment,
} from "../src/jev.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const item: Judgment = {
  id: "owner",
  context: "def run(): pass",
  question: {
    type: "score",
    instructions: "Does `$CARD` implement `query`?",
    criteria: ["No", "Mentions", "Supports", "Owns"],
  },
};
const response = (answers: Record<string, unknown>): Response =>
  new Response(
    JSON.stringify({
      model: "test",
      answers,
      usage: { input_tokens: 12, output_tokens: 4 },
    }),
    { headers: { "Content-Type": "application/json" } },
  );
const score = {
  type: "score",
  score: 2.7,
  confidence: 0.7,
  probabilities: { 0: 0, 1: 0, 2: 0.3, 3: 0.7 },
};
it("validates provider answers and accounts for measured usage and state bytes", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "test-only");
  const batch = [item, { ...item, id: "m:core", context: "core/ (1 file)" }];
  const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    expect(request.questions.q0.instructions).toContain("cards.c0");
    expect(request.questions.q1.instructions).toContain("cards.c1");
    return response({ q0: score, q1: score });
  });
  vi.stubGlobal("fetch", fetch);
  const result = await evaluate("run code", batch);
  expect(result.stats).toMatchObject({
    requests: 1,
    questions: 2,
    inputTokens: 12,
    outputTokens: 4,
  });
  expect(fetch).toHaveBeenCalledTimes(1);

  // Every card and question byte is attributed to exactly one group, and the
  // groups reconstruct the wire payload apart from its shared envelope.
  const body = requestBody("run code", batch);
  const envelope = Buffer.byteLength(
    JSON.stringify({ ...body, state: { query: "run code", cards: {} }, questions: {} }),
  );
  const separators = 2; // one comma inside `cards`, one inside `questions`
  expect(Object.keys(result.stats.stateBytes).sort()).toEqual(["m:", "region"]);
  expect(
    Object.values(result.stats.stateBytes).reduce((a, b) => a + b, 0),
  ).toBe(Buffer.byteLength(JSON.stringify(body)) - envelope - separators);
  expect(stateBytes("run code", batch)).toEqual(result.stats.stateBytes);
});
it("fails loudly on missing or invalid judgments instead of inventing zero relevance", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "test-only");
  for (const answer of [
    undefined,
    { type: "score", score: 7, confidence: 1, probabilities: {} },
    // A score without its level probabilities cannot support `answerExists`.
    { type: "score", score: 2, confidence: 1, probabilities: { 3: 0.5 } },
  ] as unknown[]) {
    vi.stubGlobal("fetch", async () => response({ q0: answer }));
    await expect(evaluate("run code", [item])).rejects.toThrow();
  }
});
it("does not silently retry billable requests", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "test-only");
  const fetch = vi.fn(
    async () => new Response("service unavailable", { status: 503 }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(evaluate("run code", [item])).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("stops a cancelled request scope before issuing requests", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "test-only");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await expect(evaluate("run code", [item], controller.signal)).rejects.toThrow(
    "cancelled",
  );
  expect(fetch).not.toHaveBeenCalled();
});

it("cancels and settles sibling requests when a batch fails", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "test-only");
  let calls = 0;
  let cancelled = false;
  vi.stubGlobal("fetch", (_url: unknown, init: RequestInit) => {
    if (++calls === 2)
      return Promise.resolve(new Response("unavailable", { status: 503 }));
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener(
        "abort",
        () => {
          cancelled = true;
          reject(init.signal!.reason);
        },
        { once: true },
      );
    });
  });
  const large = { ...item, context: "x".repeat(30_000) };
  await expect(
    evaluate("run", [large, { ...large, id: "sibling" }]),
  ).rejects.toThrow();
  expect(calls).toBe(2);
  expect(cancelled).toBe(true);
});

it("packs the entire UTF-8 wire envelope, including query, model and expanded state references", () => {
  const query = "界".repeat(700);
  const items = Array.from({ length: 12 }, (_, i) => ({
    ...item,
    id: String(i),
    context: "é".repeat(500),
  }));
  const batches = packJudgments(items, 6000, query);
  expect(batches.flat()).toEqual(items);
  expect(batches.length).toBeGreaterThan(1);
  for (const batch of batches)
    expect(
      Buffer.byteLength(JSON.stringify(requestBody(query, batch))),
    ).toBeLessThanOrEqual(6000);
  expect(() => packJudgments(items, 2200, query)).toThrow("exceeds");
});
