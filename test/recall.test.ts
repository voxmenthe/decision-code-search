import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { run } from "../src/cli.ts";
import { ABSENT_BELOW, RECALL_BELOW } from "../src/search.ts";
import { indexFileText } from "../src/cards.ts";
import { packJudgments, type Judgment } from "../src/jev.ts";
import {
  ENVELOPE_BYTES,
  WIDE_CEILING,
  allowance,
  recallCandidates,
  recallQuestions,
} from "../src/recall.ts";
import { chunkId, type RankedFile } from "../src/types.ts";
import { stubJev, levels, type Responder, type StubRequest } from "./stub.ts";

const temporary: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const dir of temporary.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function directory(): Promise<string> {
  const p = await realpath(await mkdtemp(path.join(os.tmpdir(), "csj-recall-")));
  temporary.push(p);
  return p;
}

/**
 * More lexical matches for "lookup email address" than the first pass
 * localizes, and one owner that shares no word with it, so only recall can
 * show the owner to the judge.
 */
async function hiddenOwnerFixture(): Promise<string> {
  const dir = await directory();
  vi.stubEnv("CSJ_CACHE_DIR", await directory());
  for (let i = 0; i < 12; i++)
    await writeFile(
      path.join(dir, `mod${i}.py`),
      `def lookup_email_${i}(address):\n    return store${i}.find(address)\n`,
    );
  await writeFile(
    path.join(dir, "stop_signal.py"),
    "def handle_interrupt(signum, frame):\n    raise SystemExit(0)\n",
  );
  return dir;
}

const cardOf = (key: string, request: StubRequest) =>
  request.cards[key.replace(/^q/, "c").replace(/_.*$/, "")] ?? "";
/** Regions of `stop_signal.py` are direct evidence; every other region is not. */
const onlyOwnerIsDirect: Responder = (question, key, request) => {
  if (question.type !== "score") return undefined;
  const owner = cardOf(key, request).includes("handle_interrupt");
  return {
    type: "score",
    score: owner ? 2.9 : 0.4,
    confidence: 0.9,
    probabilities: levels(question.criteria.length, owner ? 0.9 : 0.05),
  };
};
const offersFile = (request: StubRequest, file: string) =>
  Object.values(request.questions).some(
    (q) =>
      q.type === "choice" &&
      Object.values(q.criteria).some((text) => String(text).startsWith(file)),
  );

describe("recall round", () => {
  it("shows the judge unseen files when nothing examined answers, and keeps what it finds", async () => {
    const dir = await hiddenOwnerFixture();
    const { requests } = stubJev(onlyOwnerIsDirect);
    const outcome = await run(["lookup email address", "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    const data = JSON.parse(outcome.stdout);
    // Route and verdict, then exactly one file question and one verdict.
    expect(requests.length).toBe(4);
    expect(data.stats.recall.requests).toBe(2);
    expect(offersFile(requests[0]!, "stop_signal.py")).toBe(false);
    expect(offersFile(requests[2]!, "stop_signal.py")).toBe(true);
    expect(data.recall).toEqual({ offered: 1, winners: ["stop_signal.py"], regions: 1 });
    expect(data.results[0].path).toBe("stop_signal.py");
    expect(data.results[0].sources).toContain("recall");
    expect(data.absent).toBe(false);
    expect(data.answerExists).toBeCloseTo(0.9, 10);
  });

  it("runs on weak evidence that is not yet called absent", async () => {
    const dir = await hiddenOwnerFixture();
    const between = (ABSENT_BELOW + RECALL_BELOW) / 2;
    const { requests } = stubJev((question) =>
      question.type === "score"
        ? {
            type: "score",
            score: 1,
            confidence: 0.9,
            probabilities: levels(question.criteria.length, between),
          }
        : undefined,
    );
    const outcome = await run(["lookup email address", "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    const data = JSON.parse(outcome.stdout);
    expect(requests.length).toBe(4);
    expect(data.recall).toBeDefined();
    expect(data.absent).toBe(false);
  });

  it("does not run when the first pass found direct evidence", async () => {
    const dir = await hiddenOwnerFixture();
    const { requests } = stubJev();
    const outcome = await run(["lookup email address", "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(requests.length).toBe(2);
    const data = JSON.parse(outcome.stdout);
    expect(data.recall).toBeUndefined();
    expect(data.stats.recall.requests).toBe(0);
  });

  it("fits any pool into its envelope budget", () => {
    const pool = Array.from({ length: 1000 }, (_, i) =>
      indexFileText(
        `pkg/module_${i}/implementation_${i}.py`,
        `"""Module ${i} does a fairly long description of its work to fill the option."""\ndef function_number_${i}_with_a_long_name(argument):\n    return argument\n`,
        1,
        200,
      ),
    );
    for (const requests of [1, 2]) {
      const { items, choices } = recallQuestions(pool, "some query", requests);
      const offered = [...choices.values()].flat().length;
      expect(packJudgments(items, ENVELOPE_BYTES, "some query").length).toBe(requests);
      expect(offered).toBeGreaterThan(16 * requests * 3);
      expect(offered).toBeLessThan(1000);
    }
    expect(recallQuestions([], "q", 1).items).toEqual([]);
  });

  it("covers winners in merged regions, trims them to the envelope and skips judged chunks", () => {
    const file = (name: string, defs: number) =>
      indexFileText(
        name,
        Array.from({ length: defs }, (_, i) => `def ${name.slice(0, 1)}${i}(x):\n${"    x = x + 1\n".repeat(8)}    return x\n`).join("\n"),
        1,
        1,
      );
    const small = file("small.py", 3);
    const big = file("big.py", 200);
    const corpus = {
      root: "/",
      files: [small, big],
      byPath: new Map([
        [small.path, small],
        [big.path, big],
      ]),
      chunks: [...small.chunks, ...big.chunks],
      skippedLarge: 0,
      skippedBudget: 0,
      skipped: [],
      skippedSource: 0,
    };
    const ranked = (p: string): RankedFile => ({
      path: p,
      score: 1,
      semantic: 1,
      retrieval: 0,
      sources: ["jev-file"],
    });
    const judged = new Set([chunkId(small.chunks[0]!)]);
    type Region = { chunk: { path: string; start: number; end: number; text: string } };
    const toJudgment = (c: Region): Judgment => ({
      id: chunkId(c.chunk),
      context: c.chunk.text,
      question: { type: "noul", instructions: "Match?" },
    });
    const winners = [ranked("small.py"), ranked("big.py")];
    const roomy = recallCandidates(corpus, winners, "x", judged, 1, toJudgment);
    const of = (p: string) => roomy.filter((c) => c.chunk.path === p).map((c) => c.chunk);
    // The small file's unjudged remainder is one region spanning all of it.
    expect(of("small.py")).toHaveLength(1);
    expect(of("small.py")[0]).toMatchObject({ start: small.chunks[1]!.start, end: small.chunks.at(-1)!.end });
    expect(of("big.py")).toHaveLength(6);
    for (const region of of("big.py")) expect(region.text.length).toBeLessThanOrEqual(3600);
    expect(of("big.py")[0]!.end - of("big.py")[0]!.start).toBeGreaterThan(big.chunks[0]!.end - big.chunks[0]!.start);
    // Interleaved, so the envelope cut takes each file's weakest region first.
    expect(roomy.slice(0, 2).map((c) => c.chunk.path)).toEqual(["small.py", "big.py"]);
    const bulky = (c: Region) => ({ ...toJudgment(c), context: "x".repeat(15_000) });
    const trimmed = recallCandidates(corpus, winners, "x", judged, 1, bulky);
    expect(trimmed.length).toBe(3);
    expect(packJudgments(trimmed.map(bulky), ENVELOPE_BYTES, "x").length).toBe(1);
  });
});

describe("wide search", () => {
  it("always runs recall, stays under its ceiling and is cached apart", async () => {
    const dir = await hiddenOwnerFixture();
    const { requests } = stubJev();
    const narrow = await run(["lookup email address", "-d", dir, "--json"]);
    expect(narrow.code, narrow.stderr).toBe(0);
    expect(requests.length).toBe(2);
    const wide = await run(["lookup email address", "-d", dir, "--json", "--wide"]);
    expect(wide.code, wide.stderr).toBe(0);
    const data = JSON.parse(wide.stdout);
    expect(data.wide).toBe(true);
    expect(data.answerCacheHit).toBeUndefined();
    expect(data.stats.recall.requests).toBe(2);
    expect(requests.length).toBe(2 + 4);
    const total = Object.values(data.stats as Record<string, { requests: number }>).reduce(
      (sum, s) => sum + s.requests,
      0,
    );
    expect(total).toBeLessThanOrEqual(WIDE_CEILING.requests);
    expect((await run(["q", "-d", dir, "--wide", "--mode", "lexical"])).code).toBe(2);
  });

  it("budgets envelopes against the request and token ceiling, and only when wide", () => {
    expect(allowance(2, { requests: 3, inputTokens: 20_000 }, true, 1)).toBe(2);
    expect(allowance(2, { requests: 7, inputTokens: 20_000 }, true, 1)).toBe(0);
    expect(allowance(2, { requests: 6, inputTokens: 20_000 }, true, 1)).toBe(1);
    // 30k tokens left buys one 48 KB envelope at the conservative estimate.
    expect(allowance(2, { requests: 3, inputTokens: 120_000 }, true, 0)).toBe(1);
    expect(allowance(2, { requests: 3, inputTokens: 140_000 }, true, 0)).toBe(0);
    expect(allowance(1, { requests: 50, inputTokens: 1e9 }, false, 1)).toBe(1);
  });
});

describe("also and roles", () => {
  it("names plausible files that have no listed region, at no extra request", async () => {
    const dir = await hiddenOwnerFixture();
    const { requests } = stubJev((question) => {
      if (question.type !== "choice" || !String(question.instructions).startsWith("Which location"))
        return undefined;
      const keys = Object.keys(question.criteria);
      return {
        type: "choice",
        choice: "p0",
        confidence: 0.9,
        probabilities: Object.fromEntries(
          keys.map((k) => [k, k === "p0" ? 0.6 : k === "p1" ? 0.5 : k === "none" ? 0.05 : 0.01]),
        ),
      };
    });
    const json = JSON.parse((await run(["lookup email address", "-d", dir, "--json", "--fresh", "-n", "1"])).stdout);
    expect(requests.length).toBe(2);
    expect(json.also.length).toBe(1);
    expect(json.results.map((r: { path: string }) => r.path)).not.toContain(json.also[0]);
    const compact = await run(["lookup email address", "-d", dir, "--compact", "-n", "1"]);
    const lines = compact.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe(`also: ${json.also[0]}`);
  });

  it("labels results that are not implementation", async () => {
    const dir = await directory();
    vi.stubEnv("CSJ_CACHE_DIR", await directory());
    vi.stubEnv("TYPESAFE_API_KEY", "");
    await mkdir(path.join(dir, "tests"));
    await writeFile(path.join(dir, "lookup.py"), "def lookup_email(address):\n    return db.find(address)\n");
    await writeFile(
      path.join(dir, "tests", "test_lookup.py"),
      "def test_lookup_email():\n    assert lookup_email('a')\n",
    );
    const args = ["lookup email", "-d", dir, "--mode", "lexical"];
    const roles = Object.fromEntries(
      JSON.parse((await run([...args, "--json"])).stdout).results.map((r: { path: string; role: string }) => [
        r.path,
        r.role,
      ]),
    );
    expect(roles).toEqual({ "lookup.py": "impl", "tests/test_lookup.py": "test" });
    const compact = (await run([...args, "--compact"])).stdout;
    expect(compact).toMatch(/ tests\/test_lookup\.py:\d+-\d+ \[test\]/);
    expect(compact).toMatch(/ lookup\.py:\d+-\d+ (?!\[)/);
  });
});
