import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { run } from "../src/cli.ts";
import { indexFileText } from "../src/cards.ts";
import { wantsUsages } from "../src/artifacts.ts";
import { usedBy } from "../src/usage.ts";
import type { Corpus } from "../src/types.ts";
import { stubJev, type StubRequest } from "./stub.ts";

const temporary: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const dir of temporary.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function directory(): Promise<string> {
  const p = await realpath(await mkdtemp(path.join(os.tmpdir(), "csj-usage-")));
  temporary.push(p);
  return p;
}
function corpusOf(files: Record<string, string>): Corpus {
  const indexed = Object.entries(files).map(([p, t]) => indexFileText(p, t, 1, t.length));
  return {
    root: "/repo",
    files: indexed,
    byPath: new Map(indexed.map((f) => [f.path, f])),
    chunks: indexed.flatMap((f) => f.chunks),
    skippedLarge: 0,
    skippedBudget: 0,
    skipped: [],
    skippedSource: 0,
  };
}

const QUEUE = {
  "queue.py": "import os\n\ndef drain_queue(items):\n    total = 0\n    for item in items:\n        total += item\n    return total\n",
  "tests/test_queue.py": "from queue import drain_queue\n\ndef test_drain():\n    assert drain_queue([1]) == 1\n",
  "worker.py": "from queue import drain_queue\n\ndef work(jobs):\n    return drain_queue(jobs)\n",
  "cli.py": "from queue import drain_queue\n",
  "notes.py": "def unrelated():\n    return 'drain_queue_later'\n",
};

describe("used by", () => {
  it("lists referring files, implementation first, without imports or look-alikes", () => {
    const corpus = corpusOf(QUEUE);
    const uses = usedBy(corpus, { path: "queue.py", start: 3, end: 7 });
    expect(uses).toEqual({
      symbol: "drain_queue",
      refs: [
        { path: "worker.py", line: 4, role: "impl" },
        { path: "tests/test_queue.py", line: 4, role: "test" },
      ],
      files: 2,
    });
    // A region inside the definition resolves to its enclosing definition.
    expect(usedBy(corpus, { path: "queue.py", start: 5, end: 6 })?.symbol).toBe("drain_queue");
    expect(usedBy(corpus, { path: "queue.py", start: 3, end: 7 }, 1)).toMatchObject({ files: 2 });
  });

  it("names a method's class when other files define the same method, and ignores non-source mentions", () => {
    const corpus = corpusOf({
      "merge.py": "class MergeProposer:\n    def propose(self, state):\n        return state\n",
      "mutate.py": "class MutationProposer:\n    def propose(self, state):\n        return None\n",
      "engine.py": "def run(p, state):\n    p.propose(state)\n    return MergeProposer()\n",
      "CITATION.cff": "title: MergeProposer\n",
      "notes.md": "Use MergeProposer for merges.\n",
    });
    expect(usedBy(corpus, { path: "merge.py", start: 2, end: 3 })).toEqual({
      symbol: "MergeProposer",
      refs: [{ path: "engine.py", line: 3, role: "impl" }],
      files: 1,
    });
  });

  it("stays silent for names too short, too common or too widely defined to mean anything", () => {
    expect(
      usedBy(corpusOf({ "a.py": "def step(x):\n    return x\n", "b.py": "step(1)\n" }), { path: "a.py", start: 1, end: 2 }),
    ).toBeUndefined();
    const everywhere = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`m${i}.py`, "def process_item(x):\n    return x\n"]),
    );
    everywhere["user.py"] = "process_item(1)\n";
    expect(usedBy(corpusOf(everywhere), { path: "m0.py", start: 1, end: 2 })).toBeUndefined();
  });

  it("prints a used-by line after the results and reports it in JSON", async () => {
    const dir = await directory();
    vi.stubEnv("CSJ_CACHE_DIR", await directory());
    vi.stubEnv("TYPESAFE_API_KEY", "");
    await mkdir(path.join(dir, "tests"));
    for (const [name, text] of Object.entries(QUEUE)) await writeFile(path.join(dir, name), text);
    const args = ["drain_queue total items", "-d", dir, "--mode", "lexical", "-n", "1"];
    const json = JSON.parse((await run([...args, "--json"])).stdout);
    expect(json.results[0].path).toBe("queue.py");
    expect(json.usedBy.symbol).toBe("drain_queue");
    const compact = (await run([...args, "--compact"])).stdout.trimEnd().split("\n");
    expect(compact.at(-1)).toBe("used by (drain_queue): worker.py:4, tests/test_queue.py:4 [test]");
  });
});

describe("caller queries", () => {
  it("are read off the query's own words, not any mention of calling", () => {
    for (const q of [
      "who calls the prefill scheduler",
      "call sites of retry_with_backoff",
      "callers of load_model",
      "usages of the token bucket",
      "where is apply_rotary_embedding used?",
    ])
      expect(wantsUsages(q), q).toBe(true);
    for (const q of [
      "the function called when a request times out",
      "code where the KV cache is used to skip recomputation of the prefix",
      "how are remote rollouts cancelled",
    ])
      expect(wantsUsages(q), q).toBe(false);
  });

  const instructions = (requests: StubRequest[]) =>
    requests.flatMap((r) => Object.values(r.questions).map((q) => String(q.instructions)));
  const criteria = (requests: StubRequest[]) =>
    requests.flatMap((r) =>
      Object.values(r.questions).flatMap((q) => (q.type === "score" ? q.criteria.map(String) : [])),
    );

  async function queueRepo(): Promise<string> {
    const dir = await directory();
    vi.stubEnv("CSJ_CACHE_DIR", await directory());
    await mkdir(path.join(dir, "tests"));
    for (const [name, text] of Object.entries(QUEUE)) await writeFile(path.join(dir, name), text);
    return dir;
  }

  it("ask for call sites and judge uses as direct evidence, with no used-by line", async () => {
    const dir = await queueRepo();
    const { requests } = stubJev();
    const data = JSON.parse((await run(["who calls drain_queue", "-d", dir, "--json", "--fresh"])).stdout);
    expect(data.lens).toBe("usages");
    expect(instructions(requests).some((i) => i.startsWith("Which location calls or uses"))).toBe(true);
    expect(criteria(requests).some((c) => c.includes("calls or uses the requested behavior"))).toBe(true);
    expect(data.usedBy).toBeUndefined();
  });

  it("leave ordinary queries asking for the owner", async () => {
    const dir = await queueRepo();
    const { requests } = stubJev();
    const data = JSON.parse((await run(["summing queued items", "-d", dir, "--json", "--fresh"])).stdout);
    expect(data.lens).toBe("owner");
    expect(instructions(requests).some((i) => i.startsWith("Which location most directly implements"))).toBe(true);
    expect(instructions(requests).some((i) => i.startsWith("What role"))).toBe(false);
  });
});

describe("wide roles", () => {
  it("asks what each region is and labels non-implementation results", async () => {
    const dir = await directory();
    vi.stubEnv("CSJ_CACHE_DIR", await directory());
    await mkdir(path.join(dir, "tests"));
    for (const [name, text] of Object.entries(QUEUE)) await writeFile(path.join(dir, name), text);
    const { requests } = stubJev((question, key, request) => {
      if (!String(question.instructions).startsWith("What role")) return undefined;
      const card = request.cards[key.replace(/^q/, "c").replace(/_.*$/, "")] ?? "";
      const choice = card.startsWith("worker.py") ? "caller" : "impl";
      return {
        type: "choice",
        choice,
        confidence: 0.9,
        probabilities: Object.fromEntries(
          Object.keys(question.type === "choice" ? question.criteria : {}).map((k) => [k, k === choice ? 0.9 : 0.02]),
        ),
      };
    });
    const args = ["summing queued items", "-d", dir, "--wide"];
    const data = JSON.parse((await run([...args, "--json", "--fresh"])).stdout);
    expect(data.lens).toBe("involved");
    expect(requests.flatMap((r) => Object.keys(r.questions)).some((k) => k.endsWith("_role"))).toBe(true);
    const roles = Object.fromEntries(data.results.map((r: { path: string; role: string }) => [r.path, r.role]));
    expect(roles["worker.py"]).toBe("caller");
    expect(roles["tests/test_queue.py"]).toBe("test");
    expect(roles["queue.py"]).toBe("impl");
    expect((await run([...args, "--compact"])).stdout).toMatch(/ worker\.py:\d+-\d+ \[caller\]/);
  });
});
