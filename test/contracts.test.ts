import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  symlink,
  utimes,
  readFile,
  realpath,
  rename,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { loadIndex, cachePath } from "../src/index.ts";
import { retrieve } from "../src/retrieve.ts";
import { indexFileText } from "../src/cards.ts";
import { chunkFile } from "../src/chunk.ts";
import {
  propose,
  localize,
  rankFiles,
  expandReferences,
} from "../src/propose.ts";
import { packJudgments, type Answer } from "../src/jev.ts";
import { run } from "../src/cli.ts";
import { ABSENT_BELOW, VERSION } from "../src/search.ts";
import {
  stubJev,
  levels,
  type Responder,
  type StubRequest,
} from "./stub.ts";
import type { Corpus } from "../src/types.ts";

const temporary: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of temporary.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function directory(): Promise<string> {
  const p = await realpath(await mkdtemp(path.join(os.tmpdir(), "csj-test-")));
  temporary.push(p);
  return p;
}
async function fixture(): Promise<string> {
  const dir = await directory();
  vi.stubEnv("CSJ_CACHE_DIR", await directory());
  await writeFile(
    path.join(dir, "search.py"),
    "def lookup_email(address):\n    return database.find(address)\n",
  );
  return dir;
}
function corpusOf(files: Record<string, string>): Corpus {
  const indexed = Object.entries(files).map(([p, t]) =>
    indexFileText(p, t, 1, t.length),
  );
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

describe("index lifecycle", () => {
  it("restores identical retrieval and invalidates edits, deletions, and additions", async () => {
    const dir = await fixture();
    const cold = await loadIndex(dir);
    const warm = await loadIndex(dir);
    expect(warm.cacheHit).toBe(true);
    expect(retrieve(warm.index, "lookup email")).toEqual(
      retrieve(cold.index, "lookup email"),
    );
    await writeFile(
      path.join(dir, "search.py"),
      "def rank_results(items):\n    return sorted(items)\n",
    );
    const edited = await loadIndex(dir);
    expect(edited.cacheHit).toBe(false);
    expect(retrieve(edited.index, "lookup_email").codeHits).toEqual([]);
    await rm(path.join(dir, "search.py"));
    await writeFile(
      path.join(dir, "new.py"),
      "def print_value(x):\n    print(x)\n",
    );
    expect((await loadIndex(dir)).corpus.files.map((f) => f.path)).toEqual([
      "new.py",
    ]);
  });
  it("uses ctime to detect same-size writes with restored mtime", async () => {
    const dir = await fixture();
    const old = await loadIndex(dir);
    const before = old.corpus.files[0]!;
    await writeFile(
      path.join(dir, "search.py"),
      "def lookup_phone(address):\n    return database.find(address)\n",
    );
    await utimes(
      path.join(dir, "search.py"),
      new Date(),
      new Date(before.mtimeMs),
    );
    expect((await loadIndex(dir)).cacheHit).toBe(false);
  });
  it("rebuilds corrupt cache and supports concurrent cold writers", async () => {
    const dir = await fixture();
    await loadIndex(dir);
    await writeFile(cachePath(dir), "corrupt");
    const warning = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    try {
      const results = await Promise.all([loadIndex(dir), loadIndex(dir)]);
      expect(results.every((r) => r.corpus.files.length === 1)).toBe(true);
      expect((await loadIndex(dir)).cacheHit).toBe(true);
      expect(warning).toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });
  it("no-cache neither reads nor writes cache data", async () => {
    const dir = await fixture();
    await loadIndex(dir);
    const bytes = await readFile(cachePath(dir));
    await writeFile(path.join(dir, "new.py"), "def added():\n    return 1\n");
    expect((await loadIndex(dir, true)).cacheHit).toBe(false);
    expect(await readFile(cachePath(dir))).toEqual(bytes);
  });
  it("honors Git ignore, excludes secret files and external symlinks", async () => {
    const dir = await fixture();
    execFileSync("git", ["init", "-q", dir]);
    await writeFile(path.join(dir, ".gitignore"), "ignored.py\n");
    await writeFile(path.join(dir, "ignored.py"), "hidden");
    await writeFile(path.join(dir, ".env.local"), "secret");
    const external = await directory();
    await writeFile(path.join(external, "outside.py"), "do_not_send");
    await symlink(path.join(external, "outside.py"), path.join(dir, "link.py"));
    const indexed = await loadIndex(dir);
    for (const excluded of ["ignored.py", ".env.local", "link.py"])
      expect(indexed.corpus.files.map((f) => f.path)).not.toContain(excluded);
    expect(indexed.corpus.files.some((f) => f.path === "search.py")).toBe(true);
  });
});

describe("semantic retrieval contracts", () => {
  it("does not treat definitions inside Python docstring examples as executable symbols", () => {
    const text =
      'class Optimizer:\n    """An optimizer.\n    def fake_metric():\n        return 0\n    """\n    def compile(self):\n        return optimize()\n';
    const file = indexFileText("optimizer.py", text, 1, 1);
    expect(file.symbols.map((s) => s.name)).toEqual(["Optimizer", "compile"]);
    expect(file.symbols[1]!.owner).toBe("Optimizer");
  });
  it("retains identically named methods and their enclosing classes", () => {
    const file = indexFileText(
      "layers.py",
      "class First:\n    def forward(self):\n        return 1\nclass Second:\n    def forward(self):\n        return 2\n",
      1,
      1,
    );
    const methods = file.symbols.filter((s) => s.name === "forward");
    expect(methods.map((s) => s.owner)).toEqual(["First", "Second"]);
  });
  it("emits exact source line spans, including deep class methods", () => {
    const text =
      "class A:\n    def one(self):\n        return 1\n\n    def two(self):\n        return 2\n";
    for (const c of chunkFile("a.py", text))
      expect(c.text).toBe(
        text
          .split("\n")
          .slice(c.start - 1, c.end)
          .join("\n"),
      );
  });
  it("proposes directories that share zero query vocabulary", async () => {
    const corpus = corpusOf({
      "opaque/a.py": "def zephyr(x):\n    return x\n",
      "other/b.py": "def run_query(x):\n    return x\n",
    });
    const { buildLexicalIndex } = await import("../src/retrieve.ts");
    const retrieval = retrieve(
      buildLexicalIndex(corpus),
      "an unknown behavior",
    );
    const proposal = propose(corpus, retrieval, "an unknown behavior");
    expect([...proposal.directories.values()].flat()).toContain("opaque/a.py");
    expect(
      proposal.items.some(
        (i) => i.id.startsWith("m:") && i.context.includes("opaque"),
      ),
    ).toBe(true);
  });
  it("follows rare identifiers in retrieved usage to their definition", async () => {
    const corpus = corpusOf({
      "docs/how.md":
        "# refresh the catalog\nUse `commit_records` to refresh the catalog.",
      "core/store.py": "def commit_records(x):\n    return x\n",
    });
    const { buildLexicalIndex } = await import("../src/retrieve.ts");
    const retrieval = retrieve(buildLexicalIndex(corpus), "refresh catalog");
    expect(expandReferences(corpus, retrieval).has("core/store.py")).toBe(true);
  });
  it("keeps file-menu option text inside its byte cap", async () => {
    const files: Record<string, string> = {};
    const doc = "detail ".repeat(20);
    for (let i = 0; i < 80; i++)
      files[`very/deeply/nested/package/module_with_a_long_name_${i}.py`] =
        `def handler_with_a_rather_long_identifier_${i}(payload):\n    '''A summary long enough to be cut: ${doc}'''\n    return payload\n`;
    const corpus = corpusOf(files);
    const { buildLexicalIndex } = await import("../src/retrieve.ts");
    const query = "handler payload";
    const retrieval = retrieve(buildLexicalIndex(corpus), query);
    const proposal = propose(corpus, retrieval, query);
    const options = proposal.items
      .filter((i) => i.id.startsWith("file:"))
      .flatMap((i) =>
        i.question.type === "choice"
          ? Object.entries(i.question.criteria).filter(([k]) => k !== "none")
          : [],
      );
    expect(options.length).toBe(64);
    for (const [, text] of options)
      expect(String(text).length).toBeLessThanOrEqual(230);
    expect([...proposal.choices.values()].flat().length).toBe(64);
  });
  it("scores a file by its odds against `none`, not its share of the winner", async () => {
    const corpus = corpusOf({
      "weak.py": "def handler_weak(payload):\n    return payload\n",
      "strong.py": "def handler_strong(other):\n    return other\n",
    });
    const { buildLexicalIndex } = await import("../src/retrieve.ts");
    const query = "handler payload routing";
    const retrieval = retrieve(buildLexicalIndex(corpus), query);
    const proposal = propose(corpus, retrieval, query);
    const [id, targets] = [...proposal.choices][0]!;
    const p = (target: string): number =>
      target === "f:strong.py" ? 0.55 : target === "f:weak.py" ? 0.3 : 0;
    const answers = new Map<string, Answer>([
      [
        id,
        {
          type: "choice",
          choice: `p${targets.indexOf("f:strong.py")}`,
          confidence: 1,
          probabilities: Object.fromEntries([
            ["none", 0.15],
            ...targets.map((t, i) => [`p${i}`, p(t)]),
          ]),
        },
      ],
    ]);
    const ranked = rankFiles(corpus, retrieval, proposal, answers, () => 1);
    const semantic = (path: string): number =>
      ranked.find((f) => f.path === path)!.semantic;
    // 0.3/(0.3+0.15) and 0.55/(0.55+0.15): absolute confidence, so a file that
    // loses to a stronger one keeps the standing its own evidence earned.
    expect(semantic("weak.py")).toBeCloseTo(0.3 / 0.45, 10);
    expect(semantic("strong.py")).toBeCloseTo(0.55 / 0.7, 10);
    expect(ranked.find((f) => f.path === "strong.py")!.judged).toEqual({
      file: 0.55,
      none: 0.15,
    });
  });

  it("admits a bounded number of files and asks about them in equal groups", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 90; i++)
      files[`mod${i}.py`] = `def handler_${i}(payload):\n    return payload\n`;
    const corpus = corpusOf(files);
    const { buildLexicalIndex } = await import("../src/retrieve.ts");
    const query = "handler payload";
    const retrieval = retrieve(buildLexicalIndex(corpus), query);
    const proposal = propose(corpus, retrieval, query);
    expect([...proposal.choices.values()].flat().length).toBe(64);
    for (const ids of proposal.choices.values())
      expect(ids.length).toBe(16);
  });

  it("none choices do not force a high relevance winner", async () => {
    const corpus = corpusOf({ "a.py": "def frobnicate(x):\n    return x\n" });
    const { buildLexicalIndex } = await import("../src/retrieve.ts");
    const retrieval = retrieve(buildLexicalIndex(corpus), "unrelated");
    const proposal = propose(corpus, retrieval, "unrelated");
    const answers = new Map<string, Answer>();
    for (const [id, targets] of proposal.choices)
      answers.set(id, {
        type: "choice",
        choice: "none",
        confidence: 1,
        probabilities: Object.fromEntries([
          ["none", 1],
          ...targets.map((_, i) => [`p${i}`, 0]),
        ]),
      });
    const files = rankFiles(corpus, retrieval, proposal, answers, () => 1);
    expect(files[0]!.score).toBe(0);
    expect(
      localize(corpus, files, proposal, answers, retrieval, "unrelated", () => 1, 10)
        .length,
    ).toBeLessThanOrEqual(10);
  });
});

const regionKey = (r: { path: string; start: number; end: number }): string =>
  `${r.path}:${r.start}-${r.end}`;

async function smartFixture(): Promise<string> {
  const dir = await directory();
  vi.stubEnv("CSJ_CACHE_DIR", await directory());
  for (const [name, body] of [
    ["alpha", "records.find(address)"],
    ["beta", "index.find(address)"],
    ["gamma", "cache.find(address)"],
    ["delta", "store.find(address)"],
  ] as const)
    await writeFile(
      path.join(dir, `${name}.py`),
      `def ${name}_lookup_email(address):\n    return ${body}\n`,
    );
  return dir;
}

describe("judged regions", () => {
  it("reports every judged region in localize order as a superset of the ranked results", async () => {
    const dir = await smartFixture();
    // Score regions in reverse localize order, so ranking must reorder them.
    let judged = 0;
    stubJev((question) => {
      if (question.type !== "score") return undefined;
      const score = Math.min(3, 0.2 * judged++);
      return {
        type: "score",
        score,
        confidence: 0.9,
        probabilities: levels(question.criteria.length, score / 3),
      };
    });
    const outcome = await run(["lookup email address", "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    const data = JSON.parse(outcome.stdout);
    expect(data.candidates.length).toBe(data.counts.candidates);
    expect(data.candidates.length).toBeGreaterThan(data.results.length - 1);
    const judgedKeys = new Set(data.candidates.map(regionKey));
    for (const r of data.results) expect(judgedKeys.has(regionKey(r))).toBe(true);
    const ranked = [...data.candidates].sort(
      (a: { score: number; path: string; start: number }, b: typeof a) =>
        b.score - a.score || a.path.localeCompare(b.path) || a.start - b.start,
    );
    expect(data.results.map(regionKey)).toEqual(
      ranked.slice(0, data.results.length).map(regionKey),
    );
    // Localize order is the judging order, not the ranked order.
    expect(data.candidates.map(regionKey)).not.toEqual(ranked.map(regionKey));
    expect(data.candidates.map((c: { relevance: number }) => c.relevance)).toEqual(
      [...data.candidates]
        .map((c: { relevance: number }) => c.relevance)
        .sort((a: number, b: number) => a - b),
    );
  });
});

/** Answers the artifact-kind question only; everything else stays confident. */
const answersKind =
  (choice: string): Responder =>
  (question) => {
    if (
      question.type !== "choice" ||
      !Object.hasOwn(question.criteria, "implementation")
    )
      return undefined;
    const keys = Object.keys(question.criteria);
    return {
      type: "choice",
      choice,
      confidence: 0.9,
      probabilities: Object.fromEntries(
        keys.map((k) => [k, k === choice ? 0.9 : 0.1 / (keys.length - 1)]),
      ),
    };
  };

describe("artifact kind in the pipeline", () => {
  /** The same behavior twice: once as source, once as the test that calls it. */
  async function pairFixture(): Promise<string> {
    const dir = await directory();
    vi.stubEnv("CSJ_CACHE_DIR", await directory());
    await mkdir(path.join(dir, "src"));
    await mkdir(path.join(dir, "tests"));
    await writeFile(
      path.join(dir, "src", "lookup.py"),
      "def lookup_email(address):\n    return records.find(address)\n",
    );
    await writeFile(
      path.join(dir, "tests", "test_lookup.py"),
      "def test_lookup_email(address):\n    '''lookup email address'''\n    assert lookup_email(address) == records.find(address)\n",
    );
    return dir;
  }
  const CODE = "lookup email address";
  const TEST = "the test for looking up an email address";
  async function searchAs(dir: string, kind: string, query = CODE) {
    stubJev(answersKind(kind));
    const outcome = await run([query, "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    return JSON.parse(outcome.stdout);
  }

  it("lets the answered kind decide between a definition and its test", async () => {
    const dir = await pairFixture();
    const asCode = await searchAs(dir, "implementation");
    expect(asCode.kind).toBe("implementation");
    expect(asCode.results[0].path).toBe("src/lookup.py");
    const asTest = await searchAs(dir, "tests", TEST);
    expect(asTest.kind).toBe("tests");
    expect(asTest.kindApplied).toBe("tests");
    expect(asTest.results[0].path).toBe("tests/test_lookup.py");
  });

  it("ignores a kind the query never asked for", async () => {
    const dir = await pairFixture();
    const answered = await searchAs(dir, "tests", CODE);
    expect(answered.kind).toBe("tests");
    expect(answered.kindApplied).toBe("implementation");
    expect(answered.results[0].path).toBe("src/lookup.py");
  });

  it("states the rubric of the answered kind in the verdict question", async () => {
    const dir = await pairFixture();
    const { requests } = stubJev(answersKind("tests"));
    const outcome = await run([TEST, "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    const criteria = requests
      .flatMap((r) => Object.values(r.questions))
      .flatMap((q) => (q.type === "score" ? q.criteria.map(String) : []));
    expect(criteria.length).toBeGreaterThan(0);
    expect(
      criteria.some((c) => c.includes("is the specific test requested")),
    ).toBe(true);
    expect(
      criteria.some((c) =>
        c.includes("defines the specific requested behavior"),
      ),
    ).toBe(false);
  });
});

describe("absence signal", () => {
  it("reports answerExists as the best single region's probability of direct evidence", async () => {
    const dir = await smartFixture();
    let n = 0;
    stubJev((question) =>
      question.type === "score"
        ? {
            type: "score",
            score: 3,
            confidence: 0.9,
            probabilities: levels(question.criteria.length, 0.05 * ++n),
          }
        : undefined,
    );
    const outcome = await run(["lookup email address", "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    const data = JSON.parse(outcome.stdout);
    const direct = data.candidates.map((c: { direct: number }) => c.direct);
    expect(direct.length).toBeGreaterThan(1);
    expect(data.answerExists).toBeCloseTo(Math.max(...direct), 10);
    expect(data.answerExists).toBeCloseTo(0.05 * direct.length, 10);
  });

  it("calls the behavior absent exactly below the calibrated threshold", async () => {
    const dir = await smartFixture();
    const at = async (top: number) => {
      stubJev((question) =>
        question.type === "score"
          ? {
              type: "score",
              score: 3,
              confidence: 0.9,
              probabilities: levels(question.criteria.length, top),
            }
          : undefined,
      );
      const outcome = await run([
        "lookup email address",
        "-d",
        dir,
        "--json",
        "--fresh",
      ]);
      expect(outcome.code, outcome.stderr).toBe(0);
      return { data: JSON.parse(outcome.stdout), stderr: outcome.stderr };
    };
    const below = await at(ABSENT_BELOW - 0.01);
    expect(below.data.answerExists).toBeCloseTo(ABSENT_BELOW - 0.01, 10);
    expect(below.data.absent).toBe(true);
    expect(below.stderr).toContain("may not be in this tree");
    const above = await at(ABSENT_BELOW);
    expect(above.data.absent).toBe(false);
    expect(above.stderr).not.toContain("may not be in this tree");
  });

  it("fails loudly when a verdict omits the level probabilities it is read from", async () => {
    const dir = await smartFixture();
    stubJev((question) =>
      question.type === "score"
        ? { type: "score", score: 3, confidence: 0.9, probabilities: {} }
        : undefined,
    );
    const outcome = await run(["lookup email address", "-d", dir, "--json", "--fresh"]);
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(/probabilit/i);
  });
});

/** The file paths request `r` offered a symbol menu for. */
function menusOf(r: StubRequest): string[] {
  return Object.entries(r.questions)
    .filter(
      ([, q]) => q.type === "choice" && q.criteria.none === "None implements it.",
    )
    .map(([key]) => r.cards["c" + key.slice(1)] ?? "");
}
/** Answers every symbol menu `none` at p 0.9, as an unlocalizable file would. */
const menusAnswerNone: Responder = (question) => {
  if (question.type !== "choice" || question.criteria.none !== "None implements it.")
    return undefined;
  const keys = Object.keys(question.criteria);
  return {
    type: "choice",
    choice: "none",
    confidence: 0.9,
    probabilities: Object.fromEntries(
      keys.map((k) => [k, k === "none" ? 0.9 : 0.1 / (keys.length - 1)]),
    ),
  };
};

describe("request budget", () => {
  /** More files than request 1 will offer menus for. */
  async function wideFixture(): Promise<string> {
    const dir = await directory();
    vi.stubEnv("CSJ_CACHE_DIR", await directory());
    for (let i = 0; i < 12; i++)
      await writeFile(
        path.join(dir, `mod${i}.py`),
        `def lookup_email_${i}(address):\n    return store${i}.find(address)\n`,
      );
    return dir;
  }

  it("asks twice when request 1 localized the leaders", async () => {
    const dir = await smartFixture();
    const { requests } = stubJev();
    const outcome = await run(["lookup email address", "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(requests.length).toBe(2);
    expect(JSON.parse(outcome.stdout).counts.conditionalMenus).toBe(0);
  });

  it("adds exactly one follow-up when the leaders answered none", async () => {
    const dir = await smartFixture();
    const { requests } = stubJev(menusAnswerNone);
    const outcome = await run(["lookup email address", "-d", dir, "--json", "--fresh"]);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(requests.length).toBe(3);
    const data = JSON.parse(outcome.stdout);
    expect(data.counts.conditionalMenus).toBeGreaterThan(0);
    // One request, however many leaders it covers.
    expect(menusOf(requests[1]!).length).toBe(data.counts.conditionalMenus);
  });

  it("speculates on only a few menus in request 1, whatever the corpus size", async () => {
    const dir = await wideFixture();
    const { requests } = stubJev();
    const outcome = await run([
      "lookup email address",
      "-d",
      dir,
      "--json",
      "--fresh",
    ]);
    expect(outcome.code, outcome.stderr).toBe(0);
    const menus = menusOf(requests[0]!);
    expect(menus.length).toBe(3);
    expect(new Set(menus).size).toBe(3);
    expect(JSON.parse(outcome.stdout).counts.files).toBe(12);
  });

  it("sends the follow-up to ranked leaders request 1 did not offer a menu", async () => {
    const dir = await wideFixture();
    const { requests } = stubJev(menusAnswerNone);
    const outcome = await run([
      "lookup email address",
      "-d",
      dir,
      "--json",
      "--fresh",
    ]);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(requests.length).toBe(3);
    const first = new Set(menusOf(requests[0]!));
    const follow = menusOf(requests[1]!);
    expect(follow.length).toBeGreaterThan(0);
    // The follow-up never repeats a menu request 1 already paid for.
    for (const p of follow) expect(first.has(p)).toBe(false);
    const data = JSON.parse(outcome.stdout);
    expect(data.counts.conditionalMenus).toBe(follow.length);
    expect(data.counts.menus).toBe(first.size + follow.length);
  });
});

describe("answer cache", () => {
  const ask = (dir: string, ...extra: string[]) =>
    run(["lookup email address", "-d", dir, "--json", ...extra]);

  // The cache key carries VERSION, so a release that forgets to bump one of the
  // two version strings would serve answers an older build stored.
  it("keys on a version the package agrees with", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(manifest.version).toBe(VERSION);
  });

  it("answers a repeated question without asking again", async () => {
    const dir = await smartFixture();
    const { requests } = stubJev();
    const first = await ask(dir);
    expect(first.code, first.stderr).toBe(0);
    expect(requests.length).toBe(2);
    const second = await ask(dir);
    expect(second.code, second.stderr).toBe(0);
    expect(requests.length).toBe(2);
    const [a, b] = [JSON.parse(first.stdout), JSON.parse(second.stdout)];
    expect(b.answerCacheHit).toBe(true);
    expect(a.answerCacheHit).toBeUndefined();
    expect(b.results).toEqual(a.results);
    // A cached answer cost nothing now, so it reports nothing.
    expect(second.stderr).toContain("0 requests · 0 input / 0 output tokens");
  });

  it("forgets the answer when any indexed file changes", async () => {
    const dir = await smartFixture();
    const { requests } = stubJev();
    await ask(dir);
    expect(requests.length).toBe(2);
    await ask(dir);
    expect(requests.length).toBe(2);
    await writeFile(
      path.join(dir, "epsilon.py"),
      "def epsilon_lookup_email(address):\n    return ledger.find(address)\n",
    );
    const after = await ask(dir);
    expect(after.code, after.stderr).toBe(0);
    expect(requests.length).toBe(4);
  });

  it("recomputes on --fresh and stores the new answer", async () => {
    const dir = await smartFixture();
    const { requests } = stubJev();
    await ask(dir);
    const fresh = await ask(dir, "--fresh");
    expect(fresh.code, fresh.stderr).toBe(0);
    expect(requests.length).toBe(4);
    expect(JSON.parse(fresh.stdout).answerCacheHit).toBeUndefined();
  });

  it("keeps answers to different questions apart", async () => {
    const dir = await smartFixture();
    const { requests } = stubJev();
    await ask(dir);
    const afterFirst = requests.length;
    await ask(dir);
    expect(requests.length).toBe(afterFirst);
    // A different budget is a different question, and so is a different query.
    await ask(dir, "--candidates", "12");
    expect(requests.length).toBeGreaterThan(afterFirst);
    const afterBudget = requests.length;
    await run(["a different question", "-d", dir, "--json"]);
    expect(requests.length).toBeGreaterThan(afterBudget);
  });
});

describe("output for agents", () => {
  it("prints one line per result in compact mode and does not page", async () => {
    const dir = await smartFixture();
    stubJev();
    const outcome = await run([
      "lookup email address",
      "-d",
      dir,
      "--compact",
      "--fresh",
    ]);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(outcome.blocks).toBeUndefined();
    const lines = outcome.stdout.trimEnd().split("\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const [i, line] of lines.entries())
      expect(line).toMatch(
        new RegExp(`^${i + 1} -?\\d+\\.\\d\\d [\\w./]+:\\d+-\\d+( |$)`),
      );
  });

  it("prints a bare listing with a header and no source, styling or paging", async () => {
    const dir = await smartFixture();
    stubJev();
    const outcome = await run([
      "lookup email address",
      "-d",
      dir,
      "--bare",
      "--fresh",
    ]);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(outcome.blocks).toBeUndefined();
    expect(outcome.stdout).not.toContain("\u001b");
    expect(outcome.stdout).not.toContain(" |");
    const [header, blank, ...lines] = outcome.stdout.trimEnd().split("\n");
    expect(header).toBe(
      `query: "lookup email address"   root: ${dir}   mode: smart`,
    );
    expect(blank).toBe("");
    let rank = 0;
    for (const line of lines) {
      if (line.startsWith("    ")) continue;
      rank += 1;
      expect(line).toMatch(
        new RegExp(`^ ?${rank}  -?\\d+\\.\\d\\d  [\\w./]+:\\d+-\\d+$`),
      );
    }
    expect(rank).toBeGreaterThan(1);
    expect((await run(["q", "-d", dir, "--bare", "--compact"])).code).toBe(2);
  });

  it("prints exactly the judged region for --bodies N and nothing beyond it", async () => {
    const dir = await smartFixture();
    stubJev();
    const outcome = await run([
      "lookup email address",
      "-d",
      dir,
      "--bodies",
      "1",
      "--fresh",
      "--json",
    ]);
    const data = JSON.parse(outcome.stdout);
    const [first, second] = data.results;
    stubJev();
    const printed = await run([
      "lookup email address",
      "-d",
      dir,
      "--bodies",
      "1",
      "--fresh",
    ]);
    expect(printed.code, printed.stderr).toBe(0);
    const source = (
      await readFile(path.join(dir, first.path), "utf8")
    ).split("\n");
    const body = source.slice(first.start - 1, first.end);
    const blocks = printed.stdout.split("\n\n");
    for (const line of body) expect(blocks[0]).toContain(line);
    expect(blocks[0]).toContain("---");
    expect(blocks[1]).not.toContain("---");
    expect(blocks[1]!.split("\n").length).toBeLessThan(
      blocks[0]!.split("\n").length,
    );
    expect(second.path).toBeDefined();
  });

  it("rejects a body count larger than the result limit", async () => {
    const outcome = await run(["q", "--bodies", "11"]);
    expect(outcome.code).toBe(2);
    expect(outcome.stderr).toContain("--bodies");
  });
});

describe("CLI and request boundaries", () => {
  it("trims blank preview edges without shifting source line numbers", async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, "search.py"),
      "\n \t\ndef lookup_email(address):\n    return database.find(address)\n\n",
    );
    const output = await run(["lookup_email", "-d", root, "--mode", "lexical"]);
    expect(output.code).toBe(0);
    expect(output.stdout).toMatch(/> 3 \| def lookup_email/);
    expect(output.stdout).toMatch(/4 \|     return database.find/);
    expect(output.stdout).not.toMatch(/^\s*\d+ \|[ \t]*$/m);
  });
  it("prints invocation-relative locations and spaced source previews without changing JSON paths", async () => {
    const root = await directory();
    vi.stubEnv("CSJ_CACHE_DIR", await directory());
    const target = path.join(root, "REFERENCE-REPOS", "demo");
    await mkdir(target, { recursive: true });
    await writeFile(
      path.join(target, "search.py"),
      [
        "class Directory:",
        '    """Contact storage.',
        "",
        "    Keeps existing entries.",
        "    Does not create contacts.",
        '    """',
        "    # Resolve an address.",
        "    # Use the existing storage.",
        "    def lookup_email(self, address):",
        '        """Find a stored contact.',
        "        Return the existing entry.",
        '        """',
        "        entry = database.find(address)",
        "        return entry",
        "",
      ].join("\n"),
    );
    await writeFile(
      path.join(target, "fallback.py"),
      "def lookup_email_fallback(address):\n    return backup.find(address)\n",
    );
    const cli = fileURLToPath(new URL("../bin/csj.mjs", import.meta.url));
    const invoke = (cwd: string, args: string[]) =>
      execFileSync(
        process.execPath,
        [cli, "lookup_email", "--mode", "lexical", ...args],
        {
          cwd,
          encoding: "utf8",
          stdio: "pipe",
          env: { ...process.env, TYPESAFE_API_KEY: "" },
        },
      );
    const args = ["-d", "REFERENCE-REPOS/demo"];
    const json = JSON.parse(invoke(root, [...args, "--json"]));
    const text = invoke(root, args);
    expect(json.results.map((r: { path: string }) => r.path)).toContain(
      "search.py",
    );
    expect(text).toMatch(/\s\.\/REFERENCE-REPOS\/demo\/search\.py:9\s/);
    expect(text).not.toContain("\u001b");
    expect(text).toMatch(/7\s+\|\s+# Resolve an address\./);
    expect(text).toMatch(/10\s+\|\s+"""Find a stored contact\./);
    expect(text).toMatch(/11\s+\|\s+Return the existing entry\./);
    expect(text.split(/\n\n(?=\s*\d+  )/)).toHaveLength(json.results.length);
    expect(invoke(target, [])).toMatch(/\s\.\/search\.py:9\s/);
  });
  it("searches an artifact-heavy checkout within a small heap and fails clearly for excessive source", async () => {
    const root = await fixture();
    const artifacts = path.join(root, "artifacts");
    await mkdir(artifacts);
    const text = "rollout metrics training experiment output\n".repeat(6000);
    for (let i = 0; i < 360; i++)
      await writeFile(path.join(artifacts, `${i}.txt`), text);
    await writeFile(
      path.join(root, "z_scheduler.py"),
      "def manage_rollout_parallelism(jobs):\n    return semaphore_limit(jobs)\n",
    );
    const cli = fileURLToPath(new URL("../bin/csj.mjs", import.meta.url));
    const outcome = spawnSync(
      process.execPath,
      [
        "--max-old-space-size=192",
        cli,
        "manage_rollout_parallelism",
        "--mode",
        "lexical",
        "--no-cache",
        "--json",
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 20_000,
        env: { ...process.env, TYPESAFE_API_KEY: "" },
      },
    );
    expect(outcome.status, outcome.stderr).toBe(0);
    const output = JSON.parse(outcome.stdout);
    expect(output.results[0].path).toBe("z_scheduler.py");
    expect(output.counts.skippedBudget).toBeGreaterThan(0);
    // Unindexed data is reported in JSON only, not on every search's stderr.
    expect(outcome.stderr).not.toContain("not indexed");
    for (let i = 0; i < 360; i++)
      await rename(
        path.join(artifacts, `${i}.txt`),
        path.join(artifacts, `${i}.py`),
      );
    const oversized = await run([
      "manage_rollout_parallelism",
      "-d",
      root,
      "--mode",
      "lexical",
    ]);
    expect(oversized.code).toBe(2);
    expect(oversized.stdout).toBe("");
    expect(oversized.stderr).toContain("Source exceeds the search budget");
    expect(oversized.stderr).toContain("-d <subdirectory>");
  }, 25_000);
  it("defaults to the invocation directory and allows explicit directory overrides", async () => {
    const root = await fixture();
    const nested = path.join(root, "nested");
    await mkdir(nested);
    await writeFile(
      path.join(nested, "local.py"),
      "def lookup_email(address):\n    return local_database.find(address)\n",
    );
    execFileSync("git", ["init", "-q", root]);
    const cli = fileURLToPath(new URL("../bin/csj.mjs", import.meta.url));
    const invoke = (args: string[]) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [cli, "lookup email", "--mode", "lexical", "--json", ...args],
          {
            cwd: nested,
            encoding: "utf8",
            stdio: "pipe",
            env: { ...process.env, TYPESAFE_API_KEY: "" },
          },
        ),
      );

    const implicit = invoke([]);
    expect(implicit.root).toBe(nested);
    expect(implicit.results.map((r: { path: string }) => r.path)).toEqual([
      "local.py",
    ]);
    for (const flag of ["-d", "--dir"]) {
      const overridden = invoke([flag, ".."]);
      expect(overridden.root).toBe(root);
      expect(overridden.results.map((r: { path: string }) => r.path)).toEqual(
        expect.arrayContaining(["search.py", "nested/local.py"]),
      );
    }
  });
  it("prints five results at once by default and pages only on request", async () => {
    const dir = await directory();
    vi.stubEnv("CSJ_CACHE_DIR", await directory());
    for (let i = 0; i < 8; i++)
      await writeFile(
        path.join(dir, `module${i}.py`),
        `def lookup_email_${i}(address):\n    return database.find(address)\n`,
      );
    vi.stubEnv("TYPESAFE_API_KEY", "");
    const args = ["lookup email", "-d", dir, "--mode", "lexical"];
    const byDefault = await run(args);
    expect(byDefault.code, byDefault.stderr).toBe(0);
    expect(byDefault.blocks).toBeUndefined();
    expect(byDefault.stdout.split(/\n\n(?=\s*\d+  )/)).toHaveLength(5);
    const paged = await run([...args, "-n", "8", "--pager"]);
    expect(paged.blocks).toHaveLength(8);
    expect(paged.stdout).toBe(paged.blocks!.join("\n\n") + "\n");
    for (const flag of ["--bare", "--compact"])
      expect((await run([...args, "--pager", flag])).blocks).toBeUndefined();
  });

  it("searches offline with no key and rejects malformed flags", async () => {
    const dir = await fixture();
    vi.stubEnv("TYPESAFE_API_KEY", "");
    const outcome = await run([
      "lookup email",
      "-d",
      dir,
      "--mode",
      "lexical",
      "--json",
    ]);
    expect(outcome.code).toBe(0);
    expect(JSON.parse(outcome.stdout).results[0].path).toBe("search.py");
    for (const value of ["-1", "0", "1.5", "NaN"])
      expect((await run(["x", "-d", dir, "--top", value])).code).toBe(2);
    expect((await run([" ", "-d", dir])).code).toBe(2);
  });
  it("returns no results for an empty root and fails clearly without credentials", async () => {
    const empty = await directory();
    expect((await run(["query", "-d", empty, "--json"])).code).toBe(1);
    const dir = await fixture();
    vi.stubEnv("TYPESAFE_API_KEY", "");
    expect((await run(["email lookup", "-d", dir])).stderr).toContain(
      "TYPESAFE_API_KEY",
    );
  });
  it("bounds complete requests, including multibyte text, and rejects oversized items", () => {
    const item = {
      id: "a",
      context: "界".repeat(30),
      question: { type: "noul" as const, instructions: "Match?" },
    };
    expect(packJudgments([item, { ...item, id: "b" }], 210)).toHaveLength(2);
    expect(() => packJudgments([item], 10)).toThrow("exceeds");
  });
});
