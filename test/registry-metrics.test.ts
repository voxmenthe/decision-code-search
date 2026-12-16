import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { snapshotDir } from "../eval/lib/paths.ts";
import { listTrackedFiles, pinnedRepos } from "../eval/lib/snapshots.ts";
import { lexicalDifficulty } from "../eval/lib/first-hit.ts";
import {
  aggregateByStratum,
  aggregateMetrics,
  leaveOneRepoOutSplit,
  pairedSignTest,
  scoreRun,
} from "../eval/lib/metrics.ts";
import {
  claimConfirmationRun,
  compileRegistry,
  confirmDigestOf,
  selectQueries,
  verifySourceHashes,
} from "../eval/lib/registry.ts";
import type {
  RankedSpan,
  Registry,
  RegistryQuery,
  SearchRunRecord,
} from "../eval/lib/types.ts";

function temporaryDirectory() {
  const dir = mkdtempSync(path.join(tmpdir(), "dcs-eval-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function isolatedSnapshots() {
  const work = temporaryDirectory();
  vi.stubEnv("DCS_WORK_DIR", work);
  vi.resetModules();
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  return { work, ...await import("../eval/lib/snapshots.ts") };
}

it("does not publish a failed fetch or overwrite a partial snapshot", async () => {
  const { work, materializeSnapshot } = await isolatedSnapshots();
  const mirrors = path.join(work, "mirrors");
  mkdirSync(path.join(mirrors, "gepa"), { recursive: true });
  expect(() => materializeSnapshot("gepa", mirrors)).toThrow();
  const repos = path.join(work, "repos");
  expect(readdirSync(repos)).toEqual([]);

  const partial = path.join(repos, "gepa");
  mkdirSync(partial);
  writeFileSync(path.join(partial, "keep"), "mine");
  expect(() => materializeSnapshot("gepa", mirrors)).toThrow(partial);
  expect(readdirSync(partial)).toEqual(["keep"]);
  execFileSync("git", ["init", "--quiet", partial]);
  expect(() => materializeSnapshot("gepa", mirrors)).toThrow(/partial snapshot/i);
  expect(readFileSync(path.join(partial, "keep"), "utf8")).toBe("mine");
});

const hasGepaSnapshot = existsSync(snapshotDir("gepa"));
const hasAllSnapshots = Object.keys(pinnedRepos()).every((repo) =>
  existsSync(snapshotDir(repo)),
);

it.skipIf(!hasGepaSnapshot)("publishes a pinned checkout once and detects dirty files and unknown repos", async () => {
  const { work, materializeSnapshot, requireSnapshot } = await isolatedSnapshots();
  const mirrors = path.dirname(snapshotDir("gepa"));
  const dir = path.join(work, "repos", "gepa");
  expect(materializeSnapshot("gepa", mirrors)).toEqual({ dir, created: true });
  expect(materializeSnapshot("gepa", mirrors)).toEqual({ dir, created: false });
  expect(() => requireSnapshot("constructor")).toThrow(/not pinned/);
  writeFileSync(path.join(dir, "untracked.ts"), "changed");
  expect(() => requireSnapshot("gepa")).toThrow(/dirty/i);
  expect(requireSnapshot("gepa", { allowDirty: true })).toBe(dir);
  execFileSync("git", ["-C", dir, "add", "untracked.ts"]);
  expect(() => requireSnapshot("gepa")).toThrow(/dirty/i);
  expect(existsSync(path.join(dir, ".git"))).toBe(true);
});

it.skipIf(!hasAllSnapshots)("compiles the frozen inventory and checks every credited source", () => {
  const registry = compileRegistry({ includeNewSets: false });
  expect(registry.counts.bySplit).toEqual({ dev: 137, confirm: 24, stress: 10 });
  expect(registry.counts.total).toBe(171);
  expect(registry.digest).toMatch(/^[a-f0-9]{64}$/);
  verifySourceHashes(registry.queries);

  const dev = selectQueries(registry, {});
  expect(dev.length).toBe(137);
  expect(dev.filter(q => q.origin === "bench/queries.json").map(q => q.id).sort())
    .toEqual(Array.from({ length: 10 }, (_, i) => `c${i + 1}`).sort());
  expect(dev.filter(q => q.stratum === "agent-tasks").length).toBe(16);
  for (const id of ["H2", "H3"]) {
    const matches = dev.filter(q => q.id === id);
    expect(matches.length).toBe(1);
    expect(matches[0]?.origin).toBe("bench/tasks2.json");
    expect(matches[0]?.gold).toMatchObject({
      requiredFiles: expect.any(Array),
      acceptableFiles: expect.any(Array),
    });
  }
  const lookup = (id: string) => dev.find(q => q.id === id)!;
  expect(lookup("hq12").gold).toMatchObject({
    unmatchedSelectors: expect.arrayContaining(["mlx/quantized.cpp"]),
  });
  expect(lookup("hq12").sourceHashes["mlx/quantized.cpp"]).toBeUndefined();
  const regionOnly = "src/gepa/core/state.py";
  const bytes = readFileSync(path.join(snapshotDir("gepa"), regionOnly));
  expect(lookup("c4").sourceHashes[regionOnly]).toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(lookup("c4").gold).toMatchObject({ files: ["src/gepa/core/engine.py"] });
  expect(Object.keys(lookup("ml4").sourceHashes).length).toBeGreaterThan(1);
  expect(lookup("vl4").gold).toMatchObject({
    files: expect.arrayContaining([expect.stringMatching(/^mlx_vlm\/models\/[^/]+\/vision\.py$/)]),
  });
  expect(dev.filter(q => q.gold.kind === "positive" && q.gold.regions.length > 0).length).toBe(76);
  expect(JSON.stringify(dev.filter(q => q.stratum === "scale"))).not.toMatch(/"(keywords|reason)":/);
  expect(() => verifySourceHashes([{ ...lookup("c4"), sourceHashes: {} }])).toThrow(/hash/i);
}, 60_000);

function syntheticSets() {
  const dir = temporaryDirectory();
  function save(file: string, data: unknown) {
    const dest = path.join(dir, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, JSON.stringify(data));
  }
  for (const name of ["queries", "hard-queries", "regions", "heldout", "validation2", "negatives", "validation"])
    save(`csj/${name}.json`, { queries: [] });
  save("bench/queries.json", { queries: [] });
  save("bench/tasks.json", { tasks: [] });
  save("bench/tasks2.json", { tasks: [] });
  const pins = pinnedRepos();
  for (const name of ["postgres", "cpython", "kubernetes", "linux"])
    save(`jegrep/${name}/tag.json`, { hash: pins[name]!.commit });
  return { save, setsDir: dir };
}

it.skipIf(!hasGepaSnapshot)("validates supplied hashes, selectors, labels, and the canonical freeze", () => {
  const { setsDir, save } = syntheticSets();
  const file = "src/gepa/core/state.py";
  const q = { id: "example", repo: "gepa", query: "synthetic", gt: [file] };
  const origin = "new/dev-wording.json";
  const compile = () => compileRegistry({ setsDir });
  save("bench/tasks.json", { tasks: [{
    id: "task", repo: q.repo, task: q.query, file, sourceHashes: { [file]: "stale" },
  }] });
  expect(compile).toThrow(/hash/i);
  save("bench/tasks.json", { tasks: [] });
  save(origin, { queries: [{ ...q, sourceHashes: { [file]: "stale" } }] });
  expect(compile).toThrow(/hash/i);
  save(origin, { queries: [{ ...q, gt: ["missing.py"] }] });
  expect(compile).toThrow(/no matched files/i);
  save(origin, { queries: [{ ...q, gt: [file, "../other"] }] });
  expect(compile).toThrow(/selector/i);
  for (const [start, end] of [[0, 1], [2, 1], [1, 1e9]]) {
    save(origin, { queries: [{ ...q, regions: [{ path: file, start, end }] }] });
    expect(compile).toThrow(/region bounds/i);
  }
  save(origin, { queries: [q, q] });
  expect(compile).toThrow(/duplicate/i);
  save(origin, { queries: [q] });
  const registry = compile();
  const supplied = registry.queries[0]!.sourceHashes;
  save(origin, { queries: [{ sourceHashes: supplied, ...q }] });
  expect(compile().digest).toBe(registry.digest);
  save(origin, { queries: [{ ...q, regions: [{ path: file, line: 1 }] }] });
  expect(compile().digest).not.toBe(registry.digest);
  save("new/confirm-wording.json", { queries: [{ ...q, id: "locked" }] });
  save("new/confirm-negatives.json", { queries: [{
    id: "absent", repo: q.repo, query: "synthetic negative", absence: "synthetic check",
  }] });
  expect(compile().counts.bySplit).toEqual({ dev: 1, confirm: 2, stress: 0 });
  expect(compileRegistry({ setsDir, includeNewSets: false }).counts.total).toBe(0);
}, 30_000);

const example: RegistryQuery = {
  id: "example", repo: "fixture", query: "synthetic", commit: "pin",
  origin: "fixture", split: "dev", stratum: "regression", sourceHashes: {},
  gold: {
    kind: "positive",
    files: ["a.ts", "b.ts"],
    requiredFiles: ["b.ts"],
    regions: [
      { path: "a.ts", start: 10, end: 12 },
      { path: "b.ts", start: 1, end: 1 },
    ],
  },
};

const negative: RegistryQuery = {
  ...example, id: "negative", stratum: "negative", gold: { kind: "negative" },
};

it("locks explicit splits and IDs, and exclusively claims each frozen registry", () => {
  const registry: Registry = {
    version: 1, scoringVersion: "test", digest: "synthetic", frozenAt: "now",
    counts: {
      total: 3,
      bySplit: { dev: 1, confirm: 1, stress: 1 },
      byStratum: {
        regression: 2, "agent-tasks": 0, "csj-misses": 0,
        "wording-mismatch": 0, scale: 1, negative: 0,
      },
    },
    queries: [
      example,
      { ...example, id: "locked", split: "confirm" },
      { ...example, id: "large", split: "stress", stratum: "scale" },
    ],
  };
  expect(selectQueries(registry)).toEqual([example]);
  expect(() => selectQueries(registry, { split: "confirm" })).toThrow(/--confirm/);
  expect(() => selectQueries(registry, { ids: ["example", "locked"] })).toThrow(/--confirm/);
  expect(() => selectQueries(registry, { ids: ["large"], split: "dev" })).toThrow(/--stress/);
  expect(selectQueries(registry, { split: "stress", stress: true })).toHaveLength(1);
  const receiptPath = path.join(temporaryDirectory(), "receipt.json");
  const opts = { confirm: true, ids: ["locked"], receiptPath };
  expect(selectQueries(registry, opts).map(q => q.id)).toEqual(["locked"]);
  const claim = {
    registryDigest: registry.digest, designId: "fixture", models: ["a", "b"],
    repeats: 2, startedAt: new Date().toISOString(),
  };
  claimConfirmationRun(receiptPath, claim);
  expect(() => selectQueries(registry, opts)).toThrow(/claimed/i);
  expect(() => claimConfirmationRun(receiptPath, { ...claim, designId: "other" })).toThrow(/claimed/i);
  const fresh = { ...claim, registryDigest: "fresh" };
  claimConfirmationRun(receiptPath, fresh);
  for (const attempt of [fresh, claim])
    expect(() => claimConfirmationRun(receiptPath, attempt)).toThrow(/claimed/i);
  expect(JSON.parse(readFileSync(receiptPath, "utf8"))).toEqual(claim);
});

function span(file: string, start: number, end = start): RankedSpan {
  return { path: file, start, end, score: 1 };
}

function score(q: RegistryQuery, results: RankedSpan[], opts: Partial<SearchRunRecord> = {}) {
  return scoreRun(q, {
    queryId: q.id, results, absent: false, arm: "fixture", repeat: 0,
    costUsd: 1, wallMs: 10, inputTokens: 25, requests: 1, ...opts,
  });
}

it("scores only the first span at @1 and counts distinct inclusive labels through slot ten", () => {
  const results = [
    span("a.ts", 1, 9), span("a.ts", 9, 10), span("a.ts", 12, 20),
    ...Array.from({ length: 7 }, () => span("other", 1, 20)),
    span("b.ts", 1),
  ];
  expect(score(example, results)).toMatchObject({
    fileHit1: true, fileHit3: true, fileMrr: 1, requiredRecall: 0,
    regionHit1: false, regionHit3: true, regionRecall10: 0.5,
    regionHitsCount: 1, regionTotalCount: 2,
  });
  expect(score(example, results.slice(1))).toMatchObject({
    regionHit1: true, regionRecall10: 1, requiredRecall: 1,
  });
  expect(score(example, [span("x", 10), span("x", 10), span("x", 10), span("a.ts", 12)]))
    .toMatchObject({ fileHit1: false, fileHit3: false, fileMrr: 0.25, regionHit3: false });
});

it("uses eligible denominators, distinguishes false absences, and includes errors and spend", () => {
  const fileOnly: RegistryQuery = {
    ...example, id: "files", gold: { kind: "positive", files: ["a.ts", "b.ts"], regions: [] },
  };
  const rows = [
    score(example, [span("b.ts", 1)]),
    score(fileOnly, [span("x", 1), span("a.ts", 10)], { absent: true, wallMs: 30 }),
    score(negative, [], { absent: true, wallMs: 20 }),
    score({ ...negative, id: "failure" }, [], { error: "failed", costUsd: 3, wallMs: 40 }),
  ];
  expect(rows[1]).toMatchObject({ regionHit1: null, requiredRecall: 0.5 });
  expect(rows[2]).toMatchObject({ fileHit1: null, regionRecall10: null, requiredRecall: null });
  expect(aggregateMetrics(rows)).toMatchObject({
    queries: 4, positiveQueries: 2, negativeQueries: 2, regionQueries: 1, errors: 1,
    fileHit1: { hits: 1, total: 2, rate: 0.5 }, fileHit3: { rate: 1 }, fileMrr: 0.75,
    regionHit1: { rate: 1 }, regionRecall10: { hits: 1, total: 2, rate: 0.5 },
    absenceFlagged: { hits: 1, total: 2 }, falseAbsence: { hits: 1, total: 2 },
    meanCostUsd: 1.5, meanInputTokens: 25, meanRequests: 1, medianWallMs: 25, p90WallMs: 40,
  });
  expect(aggregateByStratum(rows).negative?.errors).toBe(1);
});

it.each([[5, 0.03125], [4, 0.0625]])("computes the exact one-sided tail for %i wins", (n, pValue) => {
  const queries = Array.from({ length: n }, (_, i) => ({ ...example, id: String(i) }));
  const base = queries.map(q => score(q, []));
  const other = queries.map(q => score(q, [span("a.ts", 10)])).reverse();
  expect(pairedSignTest(base, other, "regionHit1")).toMatchObject({
    wins: n, losses: 0, ties: 0, pValue, noRegression: true,
  });
});

it("pairs mean hit rates once per eligible query and applies the loss limit per stratum", () => {
  const hit = [span("a.ts", 12)];
  const a = { ...example, id: "a", stratum: "scale" } as const;
  const b = { ...a, id: "b" };
  const tie = { ...example, id: "tie" };
  const base = [
    score(a, hit), score(b, hit), score(example, []), score(example, [], { repeat: 1 }),
    score(tie, []), score(tie, hit, { repeat: 1 }), score(negative, []),
  ];
  const other = [
    score(example, hit), score(example, [], { repeat: 1 }), score(tie, hit),
    score(tie, [], { repeat: 1 }), score(b, []), score(a, []), score(negative, []),
  ];
  expect(pairedSignTest(base, other, "fileHit1")).toEqual({
    wins: 1, losses: 2, ties: 1, pValue: 0.875, noRegression: false,
    byStratum: {
      regression: { wins: 1, losses: 0, ties: 1 },
      scale: { wins: 0, losses: 2, ties: 0 },
    },
  });
  expect(pairedSignTest(base, base, "regionHit1")).toMatchObject({ ties: 4, pValue: 1 });
});

it("holds out all rows of each repository together", () => {
  const other = { ...example, id: "second", repo: "other" };
  expect([...leaveOneRepoOutSplit([example, other, negative])]).toEqual([
    { heldOutRepo: "fixture", train: [other], test: [example, negative] },
    { heldOutRepo: "other", train: [example, negative], test: [other] },
  ]);
});

it("ranks tracked sources by IDF presence, not frequency, with shared ranks for ties", () => {
  const dir = temporaryDirectory();
  execFileSync("git", ["init", "--quiet", dir]);
  const contents = {
    "rare file.ts": "prefixRouting ROUTING",
    "common.py": "worker worker worker",
    "also.go": "WORKER",
    "empty.rs": "prefixRouting",
    "notes.md": "routing worker",
  };
  for (const [file, text] of Object.entries(contents)) writeFileSync(path.join(dir, file), text);
  execFileSync("git", ["-C", dir, "add", "."]);
  writeFileSync(path.join(dir, "untracked.ts"), "routing worker");
  expect(listTrackedFiles(dir).sort()).toEqual(Object.keys(contents).sort());
  const task = "Find the routing-workers code for workers using missing";
  const required = ["rare file.ts", "common.py", "also.go", "empty.rs"];
  expect(lexicalDifficulty(dir, task, required)).toEqual([
    { file: "rare file.ts", rank: 1, totalFiles: 4, termsHit: ["rout"], totalTerms: 3 },
    { file: "common.py", rank: 2, totalFiles: 4, termsHit: ["worker"], totalTerms: 3 },
    { file: "also.go", rank: 2, totalFiles: 4, termsHit: ["worker"], totalTerms: 3 },
    { file: "empty.rs", rank: 4, totalFiles: 4, termsHit: [], totalTerms: 3 },
  ]);
  expect(() => lexicalDifficulty(dir, task, ["notes.md"])).toThrow(/tracked source/);
});

it("rejects incomplete paired comparisons, averages repeats per query, and locks holdout across dev-only edits", () => {
  const hit = [span("a.ts", 10)];
  const q1 = { ...example, id: "q1" };
  const q2 = { ...example, id: "q2", stratum: "scale" as const };
  // Missing candidate row must throw rather than silently dropping a loss.
  expect(() =>
    pairedSignTest([score(q1, []), score(q2, hit)], [score(q1, hit)], "regionHit1"),
  ).toThrow(/Incomplete paired comparison/);

  // Adaptive repeat of q1 must not change q1's weight relative to q2.
  const agg = aggregateMetrics([
    score(q1, hit, { costUsd: 0.0003, repeat: 0 }),
    score(q1, hit, { costUsd: 0.0003, repeat: 1 }),
    score(q2, [], { costUsd: 0.0013, repeat: 0 }),
  ]);
  expect(agg.queries).toBe(2);
  expect(agg.fileHit1.rate).toBeCloseTo(0.5);
  expect(agg.meanCostUsd).toBeCloseTo(0.0008);

  // Dev-only edit changes registry.digest but keeps confirmDigest identical, so receipt stays locked.
  const dir = temporaryDirectory();
  const receiptPath = path.join(dir, "confirm-receipt.json");
  const holdout = { ...example, id: "holdout-1", split: "confirm" as const };
  const reg1: Registry = {
    version: 1,
    scoringVersion: "1",
    frozenAt: "2026-12-15T00:00:00Z",
    digest: "dev-digest-1",
    counts: {
      total: 2,
      bySplit: { dev: 1, confirm: 1, stress: 0 },
      byStratum: { regression: 2, "csj-misses": 0, "agent-tasks": 0, "wording-mismatch": 0, scale: 0, negative: 0 },
    },
    queries: [q1, holdout],
  };
  const cDigest = confirmDigestOf(reg1);
  claimConfirmationRun(receiptPath, {
    registryDigest: reg1.digest,
    confirmDigest: cDigest,
    designId: "d1",
    models: ["jev-1.13.0"],
    repeats: 2,
    startedAt: "2026-12-15T00:00:00Z",
  });
  const reg2: Registry = {
    ...reg1,
    digest: "dev-digest-2",
    queries: [{ ...q1, query: "edited dev wording" }, holdout],
  };
  expect(confirmDigestOf(reg2)).toBe(cDigest);
  expect(() => selectQueries(reg2, { split: "confirm", confirm: true, receiptPath })).toThrow(/already claimed/i);
});
