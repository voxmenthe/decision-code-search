import { expect, it } from "vitest";
import { indexFileText } from "../src/cards.ts";
import { buildLexicalIndex, retrieve } from "../src/retrieve.ts";
import { propose, proposeSymbols, localize } from "../src/propose.ts";
import { chunkId, type Corpus } from "../src/types.ts";
import type { Answer } from "../src/jev.ts";

it.each(["run", "worker"])(
  "judges a selected %s with its bounded function context and no duplicate regions",
  (selected) => {
    // Keep a whitespace-only source line to verify exact source preservation.
    const source = `def run(jobs):
    """Run queued jobs concurrently."""
${" ".repeat(4)}
    def worker(job):
        return execute(job)
    return pool.map(worker, jobs)

def unrelated():
    return 3
`;
    const file = indexFileText("runner.py", source, 1, source.length);
    const corpus: Corpus = {
      root: "/repo",
      files: [file],
      byPath: new Map([[file.path, file]]),
      chunks: file.chunks,
      skippedLarge: 0,
      skippedBudget: 0,
      skipped: [],
      skippedSource: 0,
    };
    const retrieval = retrieve(
      buildLexicalIndex(corpus),
      "run queued jobs concurrently",
    );
    const proposal = propose(corpus, retrieval, "run queued jobs concurrently");
    const files = [
      {
        path: file.path,
        score: 1,
        semantic: 1,
        retrieval: 1,
        sources: ["jev-file"],
      },
    ];
    proposeSymbols(corpus, files, "run queued jobs concurrently", proposal);
    const offered = proposal.symbols.get(file.path)!;
    const probabilities = Object.fromEntries([
      ["none", 0],
      ...offered.map((s, i) => [`s${i}`, s.name === selected ? 1 : 0]),
    ]);
    const answers = new Map<string, Answer>([
      [
        `s:${file.path}`,
        { type: "choice", choice: "s0", confidence: 1, probabilities },
      ],
    ]);
    const candidates = localize(
      corpus,
      files,
      proposal,
      answers,
      retrieval,
      "run queued jobs concurrently",
      () => 1,
      10,
    );
    const whole = candidates.find((c) =>
      c.sources.includes("whole-definition"),
    )!;
    expect(whole.chunk.text).toBe(source.split("\n").slice(0, 6).join("\n"));
    expect(whole.chunk.text).toContain("return execute(job)");
    expect(new Set(candidates.map((c) => chunkId(c.chunk))).size).toBe(
      candidates.length,
    );
    expect(
      candidates.filter(
        (c) =>
          c.chunk.start <= whole.chunk.start && c.chunk.end >= whole.chunk.end,
      ),
    ).toHaveLength(1);
  },
);

it("localizes a late owner selected semantically even when lexical nomination had no vocabulary match", () => {
  const file = indexFileText(
    "opaque.py",
    Array.from(
      { length: 80 },
      (_, i) => `def step_${i}():\n    return ${i}\n`,
    ).join("\n"),
    1,
    1,
  );
  const corpus: Corpus = {
    root: "/repo",
    files: [file],
    byPath: new Map([[file.path, file]]),
    chunks: file.chunks,
    skippedLarge: 0,
    skippedBudget: 0,
    skipped: [],
    skippedSource: 0,
  };
  const retrieval = retrieve(buildLexicalIndex(corpus), "unrelated vocabulary");
  const proposal = propose(corpus, retrieval, "unrelated vocabulary");
  const files = [
    {
      path: file.path,
      score: 1,
      semantic: 1,
      retrieval: 0,
      sources: ["jev-file"],
    },
  ];
  proposeSymbols(corpus, files, "unrelated vocabulary", proposal);
  expect(proposal.symbols.get(file.path)!.some((s) => s.line > 150)).toBe(true);
});

it("preserves global lexical escape slots even at the minimum candidate budget", () => {
  const files = Array.from({ length: 12 }, (_, i) =>
    indexFileText(
      `file${i}.py`,
      `def action_${i}():\n    return ${i === 11 ? "search_target()" : i}\n`,
      1,
      1,
    ),
  );
  const corpus: Corpus = {
    root: "/repo",
    files,
    byPath: new Map(files.map((f) => [f.path, f])),
    chunks: files.flatMap((f) => f.chunks),
    skippedLarge: 0,
    skippedBudget: 0,
    skipped: [],
    skippedSource: 0,
  };
  const retrieval = retrieve(buildLexicalIndex(corpus), "search target");
  const proposal = propose(corpus, retrieval, "search target");
  const ranked = files.slice(0, 10).map((f) => ({
    path: f.path,
    score: 1,
    semantic: 1,
    retrieval: 0,
    sources: ["jev-file"],
  }));
  const candidates = localize(
    corpus,
    ranked,
    proposal,
    new Map(),
    retrieval,
    "search target",
    () => 1,
    10,
  );
  expect(candidates.length).toBeLessThanOrEqual(10);
  expect(
    candidates.some(
      (c) =>
        c.chunk.path === "file11.py" && c.sources.includes("lexical-escape"),
    ),
  ).toBe(true);
});
