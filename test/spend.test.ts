import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  computeUsageCostUsd,
  providerOf,
  type JudgeRequest,
  type PreparedPhysicalRequest,
  type ProviderCodec,
} from "../src/judge.ts";
import { executePrepared } from "../src/requests.ts";
import { runCsj } from "../eval/lib/csj.ts";
import {
  BudgetExceededError,
  BudgetGuard,
  createManagedJudgePort,
  type LedgerCap,
} from "../eval/lib/spend.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const apiKey = "secret-key#=42";
const batchId = "batch-1-calibration";
const request: JudgeRequest = {
  model: "jev-1.13.0",
  state: { query: "β", units: [] },
  questions: [{ id: "domain", kind: "yes", instructions: "is it?" }],
  stage: "route",
};
const usage = { inputTokens: 12, outputTokens: 2 };
const response = () => Response.json({ usage, p: 0.75 });

function codec(bound = 100, model = request.model): ProviderCodec {
  const provider = providerOf(model);
  return {
    provider, models: [model],
    prepare({ state, questions }) {
      const bodyJson = `{  "query": ${JSON.stringify(state.query)} }\n`;
      const bodyBytes = Buffer.byteLength(bodyJson);
      const page: PreparedPhysicalRequest = {
        model, provider, endpoint: "https://example.invalid/decide",
        headers: { "X-Test": "semantic" },
        questions, bodyJson, bodyBytes, estimatedTokens: 14, upperBoundTokens: bound,
        requestHash: createHash("sha256").update(bodyJson).digest("hex"),
        wireToDomain: new Map([["q0", questions[0]!.id]]),
      };
      return {
        model, provider, pages: [page], totalBytes: bodyBytes,
        totalUpperBoundTokens: bound, totalEstimatedTokens: 14,
      };
    },
    decode(page, body) {
      const raw = body as { p: number; usage: typeof usage };
      if (!Number.isFinite(raw.p)) throw new Error("Bad probability");
      return {
        reportedModel: model,
        answers: new Map([[page.wireToDomain.get("q0")!, { kind: "yes", p: raw.p }]]),
        usage: raw.usage,
      };
    },
  };
}

function fixture(caps: Partial<LedgerCap> = {}) {
  const workDir = mkdtempSync(path.join(tmpdir(), "dcs-spend-"));
  dirs.push(workDir);
  const ledgerPath = path.join(workDir, "LEDGER.md");
  const cap: LedgerCap = {
    maxInputTokens: 200, maxRequestTokens: 100, maxCostUsd: 1,
    allowedModels: [request.model], allowedSplits: ["dev"], ...caps,
  };
  writeFileSync(ledgerPath, [
    "Preregistered", "```json ledger-caps", JSON.stringify({ [batchId]: cap }), "```", "",
  ].join("\n"));
  const fetchImpl = vi.fn<typeof fetch>(async () => response());
  return {
    ledgerPath, workDir, batchId, split: "dev" as const,
    getCodec: () => codec(), resolveKey: vi.fn(() => apiKey), fetchImpl,
  };
}

const journal = (dir: string) => readFileSync(path.join(dir, "spend.jsonl"), "utf8");

test("verbatim wire, separate resumable draws, no credentials in records", async () => {
  const opts = fixture();
  const port = createManagedJudgePort(opts);
  const live = await port(request);
  const page = codec().prepare(request).pages[0]!;
  const [url, init] = opts.fetchImpl.mock.calls[0]!;
  expect(url).toBe(page.endpoint);
  expect(init).toMatchObject({ method: "POST", body: page.bodyJson, redirect: "error" });
  expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${apiKey}`);
  expect(new Headers(init?.headers).get("X-Test")).toBe("semantic");
  expect(live.receipts[0]).toMatchObject({
    sampleId: 0, cacheHit: false, stage: "route", usage,
    costUsd: computeUsageCostUsd(request.model, usage),
  });
  const hit = await port({ ...request, sampleId: 0 });
  expect(hit.receipts[0]).toEqual({ ...live.receipts[0], cacheHit: true, latencyMs: 0 });
  expect(opts.fetchImpl).toHaveBeenCalledTimes(1);
  const repeat = { ...request, sampleId: 1 };
  expect((await port(repeat)).receipts[0]?.cacheHit).toBe(false);
  expect((await createManagedJudgePort(opts)(repeat)).receipts[0]?.cacheHit).toBe(true);
  expect(opts.fetchImpl).toHaveBeenCalledTimes(2);
  expect(opts.resolveKey).toHaveBeenCalledTimes(2);
  for (const sample of [0, 1]) {
    const file = path.join(opts.workDir, "cache/requests", `${page.requestHash}.s${sample}.json`);
    const cache = readFileSync(file, "utf8");
    expect(JSON.parse(cache)).toMatchObject({ usage, reportedModel: request.model });
    expect(cache + journal(opts.workDir) + JSON.stringify(live.receipts)).not.toContain(apiKey);
  }
});

test("infeasible pages reject the whole plan before the first send", async () => {
  const prepared = codec().prepare(request);
  const fetchImpl = vi.fn<typeof fetch>();
  const invalid = { ...prepared.pages[0]!, infeasibleReason: "too large" };
  await expect(executePrepared({ ...prepared, infeasibleReason: "too large" },
    codec(), { apiKey, fetchImpl })).rejects.toThrow("too large");
  await expect(executePrepared({ ...prepared, pages: [...prepared.pages, invalid] },
    codec(), { apiKey, fetchImpl })).rejects.toThrow("too large");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test.each([99, 100, 101])("per-request cap at 100: %i", async (bound) => {
  const opts = fixture();
  const port = createManagedJudgePort({ ...opts, getCodec: () => codec(bound) });
  if (bound > 100) await expect(port(request)).rejects.toThrow(BudgetExceededError);
  else await port(request);
  expect(opts.fetchImpl).toHaveBeenCalledTimes(bound > 100 ? 0 : 1);
});

const entries = (dir: string) => journal(dir).trimEnd().split("\n").map((s) => JSON.parse(s));

test("concurrent identical bytes pay once and rebind answers even across ports", async () => {
  const opts = fixture();
  const first = createManagedJudgePort(opts);
  const second = createManagedJudgePort(opts);
  const renamed: JudgeRequest = {
    ...request, questions: [{ id: "another", kind: "yes", instructions: "is it?" }],
  };
  const [a, b] = await Promise.all([first(request), second(renamed)]);
  expect(opts.fetchImpl).toHaveBeenCalledTimes(1);
  expect(a.answers.get("domain")).toEqual({ kind: "yes", p: 0.75 });
  expect(b.answers.get("another")).toEqual(a.answers.get("domain"));
  expect(b.receipts[0]).toMatchObject({ cacheHit: true, latencyMs: 0 });
  expect(entries(opts.workDir).map((r) => r.type)).toEqual(["reserve", "settle"]);
});

test("outstanding calls count against both ports, then only actual spend counts", async () => {
  const opts = fixture({ maxInputTokens: 112 });
  let release!: (response: Response) => void;
  opts.fetchImpl.mockImplementationOnce(() => new Promise<Response>((resolve) => {
    expect(entries(opts.workDir)[0]).toMatchObject({ type: "reserve", upperBoundTokens: 100 });
    release = resolve;
  }));
  const a = createManagedJudgePort(opts);
  const b = createManagedJudgePort(opts);
  const active = a(request);
  const other = { ...request, sampleId: 1 };
  await expect(b(other)).rejects.toThrow(BudgetExceededError);
  expect(opts.fetchImpl).toHaveBeenCalledTimes(1);
  release(response());
  await active;
  await b(other);
  await expect(a({ ...other, sampleId: 2 })).rejects.toThrow(BudgetExceededError);
  expect(opts.fetchImpl).toHaveBeenCalledTimes(2);
});

test("unknown batch, split, model and malformed ledger refuse all sends", async () => {
  const opts = fixture();
  expect(() => createManagedJudgePort({ ...opts, batchId: "other" })).toThrow(BudgetExceededError);
  expect(() => createManagedJudgePort({ ...opts, split: "confirm" })).toThrow(BudgetExceededError);
  const port = createManagedJudgePort({ ...opts, getCodec: () => codec(99, "jev-1.14.0") });
  await expect(port({ ...request, model: "jev-1.14.0" })).rejects.toThrow(BudgetExceededError);
  writeFileSync(opts.ledgerPath, "```json ledger-caps\n{\"test\": {}}\n```");
  expect(() => createManagedJudgePort(opts)).toThrow(/ledger/i);
  expect(opts.fetchImpl).not.toHaveBeenCalled();
});

test("cost cap admits exact fractional USD, rejects a further reservation after replay", async () => {
  const opts = fixture({ maxCostUsd: 0.000004032 }); // 96 tokens at $0.042/M
  const config = { ...opts, getCodec: () => codec(96) };
  await createManagedJudgePort(config)(request);
  const port = createManagedJudgePort(config);
  await expect(port({ ...request, sampleId: 1 })).rejects.toThrow(BudgetExceededError);
  expect(opts.fetchImpl).toHaveBeenCalledTimes(1);
});

test("503 fails loudly once; echoed credentials and long error text are not exposed", async () => {
  const opts = fixture();
  opts.fetchImpl.mockResolvedValue(new Response(
    `unavailable ${apiKey} ${"x".repeat(1024)} end`, { status: 503 },
  ));
  const failed = createManagedJudgePort(opts)(request);
  await expect(failed).rejects.toThrow(/503.*unavailable/);
  await expect(failed).rejects.not.toThrow(apiKey);
  await expect(failed).rejects.not.toThrow("end");
  // Another reservation would fit; an unresolved draw still cannot be resent.
  await expect(createManagedJudgePort(opts)(request)).rejects.toThrow(BudgetExceededError);
  expect(opts.fetchImpl).toHaveBeenCalledTimes(1);
  expect(journal(opts.workDir)).not.toContain(apiKey);
});

test.each(["network", "timeout"])("%s leaves the full reservation charged on reload", async (fault) => {
  const opts = fixture({ maxInputTokens: 199 });
  opts.fetchImpl.mockImplementation(async (_, init) => {
    if (fault === "network") throw new Error("offline");
    return new Promise((_, reject) => {
      const signal = init!.signal!;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const failed = createManagedJudgePort({ ...opts, timeoutMs: 5 })(request);
  await expect(failed).rejects.toThrow(fault === "network" ? /offline/ : /timeout/i);
  expect(entries(opts.workDir).map((r) => r.type)).toEqual(["reserve", "unknown"]);
  const resumed = createManagedJudgePort(opts);
  await expect(resumed({ ...request, sampleId: 1 })).rejects.toThrow(BudgetExceededError);
  await expect(resumed(request)).rejects.toThrow(BudgetExceededError);
  expect(opts.fetchImpl).toHaveBeenCalledTimes(1);
});

test("caller cancellation before admission makes no reservation or send", async () => {
  const opts = fixture();
  const port = createManagedJudgePort(opts);
  const controller = new AbortController();
  const pending = port(request, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow(/abort/i);
  expect(opts.fetchImpl).not.toHaveBeenCalled();
  await port(request);
  expect(entries(opts.workDir)).toHaveLength(2);
});

test("journal replay refuses damaged evidence instead of resetting totals", async () => {
  const opts = fixture();
  writeFileSync(path.join(opts.workDir, "spend.jsonl"), '{"version":1');
  expect(() => createManagedJudgePort(opts)).toThrow(/journal/);
  expect(opts.fetchImpl).not.toHaveBeenCalled();
});

test.each(["gemini-decision-2", "gpt-6-luna"] as const)("auth and paging for %s", async (model) => {
  const provider = codec(100, model);
  const prepared = provider.prepare({ ...request, model });
  const second = { ...prepared.pages[0]!, wireToDomain: new Map([["q0", "other"]]) };
  const fetchImpl = vi.fn<typeof fetch>(async () => response());
  const result = await executePrepared({ ...prepared, pages: [...prepared.pages, second] },
    provider, { apiKey, fetchImpl, maxConcurrency: 2 });
  expect([...result.answers.keys()]).toEqual(["domain", "other"]);
  expect(result.receipts).toHaveLength(2);
  for (const [, init] of fetchImpl.mock.calls) {
    const headers = new Headers(init?.headers);
    const gemini = model === "gemini-decision-2";
    expect(headers.get("authorization")).toBe(gemini ? null : "Bearer " + apiKey);
    expect(headers.get("x-goog-api-key")).toBe(gemini ? apiKey : null);
  }
});

const fakeFetch = "data:text/javascript;base64," + Buffer.from(`
  globalThis.sends = 0;
  globalThis.fetch = async () => {
    globalThis.sends++;
    return Response.json({ usage: { input_tokens: 10, output_tokens: 1 } });
  };
`).toString("base64");

test("csj preload blocks individual and concurrent overflow before fetch and reconciles usage", () => {
  const { workDir } = fixture();
  const log = path.join(workDir, "hook.jsonl");
  const preload = new URL("../eval/lib/csj-guard.mjs", import.meta.url).href;
  execFileSync(process.execPath, [
    "--import", fakeFetch, "--import", preload, "--input-type=module", "-e", `
      import assert from "node:assert/strict";
      const send = body => fetch("https://api.typesafe.ai/v1/systemone", { method: "POST", body });
      await assert.rejects(send("ββ"), /cap/); // 4 bytes -> 260 tokens
      assert.equal(globalThis.sends, 0);
      const active = send("abc"); // 3 bytes -> 259
      await assert.rejects(send("abc"), /cap/);
      await active;
      assert.equal(globalThis.sends, 1);
      await send("abc"); // 10 actual + 259 bound fits exactly
      await assert.rejects(send("abc"), /cap/);
      assert.equal(globalThis.sends, 2);
    `,
  ], { env: { ...process.env, DCS_CSJ_LOG_PATH: log,
    DCS_CSJ_MAX_REQUEST_TOKENS: "259", DCS_CSJ_MAX_TOTAL_TOKENS: "269" } });
  expect(readFileSync(log, "utf8").match(/"denied"/g)).toHaveLength(3);
});

const query = {
  id: "query", query: "a query", repo: "repo", split: "dev" as const, csjSubdir: "src",
};

function csjFixture() {
  const opts = fixture({
    allowedModels: ["jev-1.14.0"], maxInputTokens: 1000, maxRequestTokens: 300,
    maxCostUsd: 300 * 0.042 / 1e6,
  });
  const root = opts.workDir;
  const bin = path.join(root, "bin/csj.mjs");
  for (const dir of ["src", "bin", "dist"]) mkdirSync(path.join(root, dir));
  writeFileSync(path.join(root, "dist/cli.mjs"), "export {};");
  writeFileSync(bin, `
    import assert from "node:assert/strict";
    import path from "node:path";
    const env = process.env;
    assert.equal(globalThis.sends, 0); // No network if mock preload did not run.
    assert.equal(env.CSJ_MODEL, "jev-1.14.0");
    assert.ok(env.CSJ_CACHE_DIR.includes("cache"));
    assert.deepEqual(process.argv.slice(2, 6), ["--fresh", "--json", "-n", "10"]);
    assert.equal(path.basename(process.argv[process.argv.indexOf("-d") + 1]), "src");
    const mismatch = process.argv.at(-1) === "mismatch";
    await fetch("https://api.typesafe.ai/v1/systemone", { method: "POST", body: "abc" });
    console.log(JSON.stringify({
      stats: { route: { inputTokens: mismatch ? 11 : 10, outputTokens: 1, requests: 1 } },
      results: [{ path: "main.ts", start: 2, end: 4, score: 0.9 }], absent: false, answerExists: 0.7,
    }));
  `);
  vi.stubEnv("NODE_OPTIONS", "--import=" + fakeFetch);
  return { guard: new BudgetGuard(opts), bin, root, apiKey, model: "jev-1.14.0" as const };
}

test("csj serializes children, reserves only affordable tokens and settles hook-verified stats", async () => {
  const opts = csjFixture();
  const [a, b] = await Promise.all([runCsj(query, opts), runCsj(query, { ...opts, repeat: 1 })]);
  expect(a).toMatchObject({
    queryId: "query", repeat: 0, inputTokens: 10, requests: 1,
    results: [{ path: "src/main.ts", start: 2, end: 4, score: 0.9 }],
    costUsd: computeUsageCostUsd(opts.model, { inputTokens: 10, outputTokens: 1 }),
  });
  expect(b.repeat).toBe(1);
  expect(a.metadata.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(b.metadata.logPath).not.toBe(a.metadata.logPath);
  expect(entries(opts.root)).toMatchObject([
    { type: "reserve", upperBoundTokens: 300 }, { type: "settle", usage: { inputTokens: 10 } },
    { type: "reserve", upperBoundTokens: 290 }, { type: "settle", usage: { inputTokens: 10 } },
  ]);
  writeFileSync(path.join(opts.root, "dist/cli.mjs"), "export const version = 2;");
  const c = await runCsj(query, { ...opts, repeat: 2 });
  expect(c.metadata.sha256).not.toBe(b.metadata.sha256);
});

test("csj accounting mismatch fails closed and keeps the slice charged", async () => {
  const opts = csjFixture();
  await expect(runCsj({ ...query, query: "mismatch" }, opts)).rejects.toThrow(/stats/);
  expect(entries(opts.root).map((r) => r.type)).toEqual(["reserve", "unknown"]);
  await expect(runCsj(query, opts)).rejects.toThrow(BudgetExceededError);
});

test("csj child reservation is bounded so one failed child does not lock a large batch", async () => {
  const opts = fixture({
    allowedModels: ["jev-1.14.0"], maxInputTokens: 1_000_000, maxRequestTokens: 80_000, maxCostUsd: 0.5,
  });
  const guard = new BudgetGuard(opts);
  await expect(
    guard.withCsjBudget("jev-1.14.0", "q1", 0, async (slice) => {
      expect(slice.maxTotalTokens).toBe(250_000);
      throw new Error("simulated 503");
    }),
  ).rejects.toThrow(/503/);
  const ok = await guard.withCsjBudget("jev-1.14.0", "q2", 0, async (slice) => {
    expect(slice.maxTotalTokens).toBe(250_000);
    return { usage: { inputTokens: 100, outputTokens: 0 }, value: "ok" };
  });
  expect(ok).toBe("ok");
});

test("replaying a retried cache entry does not silently settle the original unknown attempt", async () => {
  const opts = fixture({ maxInputTokens: 2000, maxCostUsd: 0.01 });
  let attempt = 0;
  opts.fetchImpl = vi.fn<typeof fetch>(async () => {
    attempt++;
    if (attempt === 1) return new Response("service unavailable", { status: 503 });
    return response();
  });
  await expect(createManagedJudgePort(opts)(request)).rejects.toThrow(/503/);
  const [firstReserve] = entries(opts.workDir);
  const retryIds = new Set<string>([String(firstReserve!.id)]);
  await createManagedJudgePort({ ...opts, retryFailedIds: retryIds })(request);
  // A fresh BudgetGuard replaying the cached result must NOT append a settle for the original unknown id.
  await createManagedJudgePort(opts)(request);
  const journal = entries(opts.workDir);
  expect(journal.filter((e) => e.id === firstReserve!.id).map((e) => e.type)).toEqual(["reserve", "unknown"]);
});

test("cancelling a queued csj run cannot charge an unstarted child", async () => {
  const opts = csjFixture();
  const controller = new AbortController();
  const pending = runCsj(query, { ...opts, signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toThrow(/abort/i);
  await runCsj(query, opts);
  expect(entries(opts.root)).toHaveLength(2);
});

test("a successful response echoing live credentials cannot enter the cache", async () => {
  const opts = fixture();
  opts.fetchImpl.mockResolvedValue(Response.json({ usage, p: 1, debug: "Bearer " + apiKey }));
  await expect(createManagedJudgePort(opts)(request)).rejects.toThrow(/credential/i);
  expect(journal(opts.workDir)).not.toContain(apiKey);
});

test("published cache recovers a crash between atomic rename and journal settlement", async () => {
  const opts = fixture({ maxInputTokens: 112 });
  await createManagedJudgePort(opts)(request);
  const [reservation] = entries(opts.workDir);
  writeFileSync(path.join(opts.workDir, "spend.jsonl"), JSON.stringify(reservation) + "\n");
  const resumed = createManagedJudgePort(opts);
  expect((await resumed(request)).receipts[0]?.cacheHit).toBe(true);
  await resumed({ ...request, sampleId: 1 });
  expect(opts.fetchImpl).toHaveBeenCalledTimes(2);
  expect(entries(opts.workDir).map((r) => r.type)).toEqual(["reserve", "settle", "reserve", "settle"]);
});
