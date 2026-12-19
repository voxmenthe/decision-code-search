import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadIndex } from "../src/corpus/index.ts";
import { retrieve } from "../src/corpus/retrieve.ts";
import { chunkId, type Corpus } from "../src/corpus/types.ts";
import { selectCandidateRegions } from "../src/representations.ts";
import {
  filterSgrepHits, prepareIsolatedSgrepCache, runSgrep, runSgrepRoot, type SgrepHit,
} from "../src/sgrep.ts";
import { buildShortlist, expandReferences, looseUnionFiles } from "../src/shortlist.ts";
import { listFiles, MAX_FILE_BYTES, MAX_SOURCE_FILE_BYTES } from "../src/corpus/walk.ts";
import { main } from "../src/cli.ts";

const roots: string[] = [];
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dcs-shortlist-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

it("admits large readable generated and Flex/Bison sources without relaxing exclusions", async () => {
  const root = await fixture();
  const body = "int value;\n".repeat(50_000);
  for (const [name, text] of Object.entries({
    "guc-file.l": body,
    "grammar.y": body,
    "generated_cases.c.h": "// @generated\n" + body,
    "tables.c": "// auto-generated\n" + body,
    "minified.js": "x".repeat(MAX_FILE_BYTES + 1),
    "script.min.js": "x",
    ".env.local": "secret",
    "private.key": "secret",
    "README.md": "included",
  }))
    await fs.writeFile(path.join(root, name), text);
  await fs.symlink("tables.c", path.join(root, "alias.c"));

  const current = await listFiles(root);
  expect(current.files.map((f) => f.rel)).toEqual([
    "generated_cases.c.h",
    "grammar.y",
    "guc-file.l",
    "README.md",
    "tables.c",
  ]);
  const legacy = await listFiles(root, { csjCompat: true });
  expect(legacy.files.map((f) => f.rel)).toEqual(["README.md"]);
  expect(legacy.skippedLarge).toBe(2);
  expect(legacy.skippedSource).toBe(0);
});

it("uses the expanded aggregate source budget by default and honors a byte override", async () => {
  const root = await fixture();
  // Count distinct paths at the 192 MiB boundary without allocating 192 MiB.
  const file = path.join(root, "0.c");
  await fs.writeFile(file, "\n".repeat(65_536));
  await fs.truncate(file, MAX_SOURCE_FILE_BYTES);
  for (let i = 1; i < 48; i++) await fs.link(file, path.join(root, i + ".c"));
  expect((await listFiles(root)).files).toHaveLength(48);
  await fs.writeFile(path.join(root, "extra.c"), "x");
  await expect(listFiles(root)).rejects.toThrow(/192 MiB/);
  await expect(listFiles(root, { csjCompat: true })).rejects.toThrow(/64 MiB/);
  await expect(listFiles(root, { maxSourceBytes: MAX_SOURCE_FILE_BYTES })).rejects.toThrow(/4 MiB/);
});

it("indexes a whole docs folder and its large pages, and keeps the docs budget beside code", async () => {
  const root = await fixture();
  // Twenty 500 KiB pages (about 10 MiB) and one 1 MiB reference page, sparse and hard-linked.
  const page = path.join(root, "page0.md");
  await fs.writeFile(page, "# Page\n");
  await fs.truncate(page, 500 * 1024);
  for (let i = 1; i < 20; i++) await fs.link(page, path.join(root, `page${i}.md`));
  for (const name of ["reference.md", "data.json"]) {
    await fs.writeFile(path.join(root, name), "x");
    await fs.truncate(path.join(root, name), 2 * MAX_FILE_BYTES);
  }

  const docs = await listFiles(root);
  expect(docs.files).toHaveLength(21);
  expect(docs.skippedProse).toBe(0);
  expect(docs.skipped.map((s) => s.path)).toEqual(["data.json"]);
  await expect(listFiles(root, { maxSourceBytes: 4 * 1024 * 1024 })).rejects.toThrow(
    /^Docs and source exceed the search budget \(4 MiB/,
  );
  expect((await listFiles(root, { csjCompat: true })).files).toHaveLength(16);

  // More code files than docs: the 8 MiB docs budget and 512 KiB page cap apply again.
  await fs.mkdir(path.join(root, "src"));
  for (let i = 0; i < 22; i++) await fs.writeFile(path.join(root, "src", `m${i}.py`), "x = 1\n");
  const mixed = await listFiles(root);
  expect(mixed.files.filter((f) => f.rel.endsWith(".md"))).toHaveLength(16);
  expect(mixed.skippedProse).toBe(5);
  expect(mixed.skippedBudget).toBe(4);
});

it("admits docs before data files in a code folder when every doc fits the shared budget", async () => {
  const root = await fixture();
  // Ten 500 KiB data files at the root and ten 500 KiB pages one level down: 9.8 MiB against 8 MiB.
  const data = path.join(root, "data0.json");
  await fs.writeFile(data, "{}\n");
  await fs.truncate(data, 500 * 1024);
  await fs.mkdir(path.join(root, "docs"));
  for (let i = 1; i < 10; i++) await fs.link(data, path.join(root, `data${i}.json`));
  for (let i = 0; i < 10; i++) await fs.link(data, path.join(root, "docs", `page${i}.md`));
  for (let i = 0; i < 22; i++) await fs.writeFile(path.join(root, `m${i}.py`), "x = 1\n");
  const count = (files: { rel: string }[], ext: string) => files.filter((f) => f.rel.endsWith(ext)).length;

  const listed = await listFiles(root);
  expect(count(listed.files, ".md")).toBe(10);
  expect(count(listed.files, ".json")).toBe(6);
  expect(listed.skippedProse).toBe(0);
  expect(listed.skippedBudget).toBe(4);

  // csj-compatible listing keeps csj's order: shallowest first, whatever the file type.
  const legacy = await listFiles(root, { csjCompat: true });
  expect(count(legacy.files, ".json")).toBe(10);
  expect(count(legacy.files, ".md")).toBe(6);

  // Eight more pages put the docs alone over 8 MiB: they no longer displace data files.
  for (let i = 10; i < 18; i++) await fs.link(data, path.join(root, "docs", `page${i}.md`));
  const overfull = await listFiles(root);
  expect(count(overfull.files, ".json")).toBe(10);
  expect(count(overfull.files, ".md")).toBe(6);
  expect(overfull.skippedProse).toBe(12);
});

it("warns on stderr when Markdown or reST is left out of the index", async () => {
  const root = await fixture();
  await fs.writeFile(path.join(root, "app.py"), "def main():\n    return 1\n");
  await fs.writeFile(path.join(root, "lib.py"), "x = 1\n");
  await fs.writeFile(path.join(root, "README.md"), "# Readme\n");
  await fs.truncate(path.join(root, "README.md"), 2 * MAX_FILE_BYTES);
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    await main(["main entry point", "-d", root, "--mode", "lexical", "--no-cache"]);
  } finally {
    vi.restoreAllMocks();
  }
  expect(stderr.mock.calls.flat().join("")).toMatch(
    /^dcs: 1 Markdown\/reST file\(s\) exceeded size caps and were not indexed; aim -d at a docs folder/m,
  );
});

it("runs real sgrep in an isolated cache and combines its evidence with lexical hits", async () => {
  vi.stubEnv("SGREP_CACHE_MAX_BYTES", String(256 * 1024 * 1024));
  const root = await fixture();
  const cacheDir = await prepareIsolatedSgrepCache(await fixture());
  const text = "export function parseGucFile() {\r\n  return 42;\r\n}\r\n";
  await fs.writeFile(path.join(root, "config.ts"), text);
  const { corpus, index } = await loadIndex(root, true);
  const retrieval = retrieve(index, "parseGucFile");
  const result = await runSgrep(corpus, "parseGucFile", { cacheDir });
  expect(result).toMatchObject({
    distinctFiles: 1,
    rawCount: 1,
    outOfScopeCount: 0,
    saturated: false,
  });
  expect(result.hits[0]).toMatchObject({
    path: "config.ts",
    start: 1,
    end: 3,
    text: text.replaceAll("\r\n", "\n").trimEnd(),
  });
  expect((await fs.readdir(path.join(cacheDir, "index"))).some((f) => f.endsWith(".bin"))).toBe(
    true,
  );
  const shortlist = buildShortlist({
    corpus,
    index,
    retrieval,
    sgrepHits: result.hits,
    channel: "union",
    k: 8,
  });
  expect(shortlist.files).toMatchObject([{ path: "config.ts", channels: ["lexical", "sgrep"] }]);
  expect(shortlist.spans).toMatchObject([
    {
      start: 1,
      end: 3,
      channels: ["lexical", "sgrep"],
      fusedScore: result.hits[0]!.fusedScore,
    },
  ]);
}, 65_000);

it("reuses warm assets but never shares the warm search index", async () => {
  const warm = await fixture();
  for (const dir of ["hub", "tree-sitter-language-pack", "index"])
    await fs.mkdir(path.join(warm, dir));
  const cache = await prepareIsolatedSgrepCache(await fixture(), warm);
  await prepareIsolatedSgrepCache(cache, warm);
  expect((await fs.readdir(cache)).sort()).toEqual(["hub", "tree-sitter-language-pack"]);
  for (const dir of ["hub", "tree-sitter-language-pack"])
    expect(await fs.readlink(path.join(cache, dir))).toBe(path.join(warm, dir));
});

async function fakeSgrep(script: string) {
  const bin = await fixture();
  await fs.writeFile(path.join(bin, "sgrep"), "#!/usr/bin/env node\n" + script, { mode: 0o755 });
  vi.stubEnv("PATH", bin + path.delimiter + process.env.PATH);
}

const rawHit = {
  path: "source.ts",
  start: 1,
  end: 1,
  content: "first",
  scores: { bm25: 3, semantic: 0.4, fused: 0.5 },
};

it("passes literal argv, rejects escapes and symlinks, and slices real inclusive lines", async () => {
  const root = await fixture();
  await fs.mkdir(path.join(root, "sub"));
  const source = path.join(root, "sub/source.ts");
  await fs.writeFile(source, "  first\r\n  second\r\n");
  const alias = path.join(root, "alias.ts");
  await fs.writeFile(alias, "first");
  const { corpus } = await loadIndex(root, true);
  await fs.unlink(alias);
  await fs.symlink(source, alias);
  const rows = [
    { ...rawHit, path: ".\\sub\\source.ts", end: 2, content: "first\n  second\n" },
    { ...rawHit, path: "sub/source.ts" },
    ...["../source.ts", "sub/../sub/source.ts", source, "alias.ts", ".env"].map((path) => ({
      ...rawHit,
      path,
    })),
  ];
  const query = "--help $(not-a-command) '";
  const args = [
    "--json",
    "--explain",
    "-n",
    "7",
    "--cache-dir",
    root,
    "--no-cache",
    "--",
    query,
    corpus.root,
  ];
  await fakeSgrep(`
    require("node:assert/strict").deepEqual(process.argv.slice(2), ${JSON.stringify(args)});
    console.log(JSON.stringify(${JSON.stringify(rows)}));
  `);
  const options = { limit: 7, noCache: true, cacheDir: root };
  const raw = await runSgrepRoot(corpus.root, query, options);
  expect(raw.command).toEqual(["sgrep", ...args]);
  expect(raw.rawHits).toEqual(rows);
  const result = await runSgrep(corpus, query, options);
  expect(filterSgrepHits(corpus, raw)).toEqual({ ...result, elapsedMs: expect.any(Number) });
  expect(result).toMatchObject({
    hits: [
      { path: "sub/source.ts", start: 1, end: 2, text: "  first\n  second", semanticScore: 0.4 },
      { path: "sub/source.ts", start: 1, end: 1, text: "  first" },
    ],
    rawCount: 7,
    distinctFiles: 1,
    outOfScopeCount: 5,
    saturated: true,
  });
});

it.each(["", " [ ]\n"])("accepts exit 1 only for empty results (%j)", async (stdout) => {
  const { corpus } = await loadIndex(await fixture(), true);
  await fakeSgrep(`process.stdout.write(${JSON.stringify(stdout)}); process.exitCode = 1;`);
  expect(await runSgrep(corpus, "query")).toMatchObject({ hits: [], rawCount: 0 });
});

it.each([
  [2, "[]", /failed/i],
  [1, JSON.stringify([rawHit]), /failed/i],
  [0, "not JSON", /JSON/],
  [0, "{}", /array/],
  [0, "[null]", /invalid sgrep hit/i],
  [0, JSON.stringify([{ ...rawHit, scores: {} }]), /invalid sgrep hit/i],
] as const)("rejects sgrep exit %i with output %s", async (code, stdout, error) => {
  const { corpus } = await loadIndex(await fixture(), true);
  await fakeSgrep(`process.stdout.write(${JSON.stringify(stdout)}); process.exitCode = ${code};`);
  await expect(runSgrep(corpus, "query")).rejects.toThrow(error);
});

it.each([
  [{ ...rawHit, start: 0 }, /range/],
  [{ ...rawHit, end: 2 }, /range/],
  [{ ...rawHit, content: "stale" }, /stale/i],
] as const)("rejects invalid indexed evidence %j after parsing", async (row, error) => {
  const root = await fixture();
  await fs.writeFile(path.join(root, "source.ts"), "first\n");
  const { corpus } = await loadIndex(root, true);
  await fakeSgrep(`console.log(JSON.stringify(${JSON.stringify([row])}));`);
  const raw = await runSgrepRoot(corpus.root, "query");
  expect(() => filterSgrepHits(corpus, raw)).toThrow(error);
  await expect(runSgrep(corpus, "query")).rejects.toThrow(error);
});

it("rejects cancelled and timed-out subprocesses instead of returning partial hits", async () => {
  const { corpus } = await loadIndex(await fixture(), true);
  await fakeSgrep('console.log("[]"); setInterval(() => {}, 1000);');
  const controller = new AbortController();
  const pending = runSgrep(corpus, "query", { signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(runSgrep(corpus, "query", { timeoutMs: 30 })).rejects.toMatchObject({
    killed: true,
  });
});

function sgrepHit(corpus: Corpus, path: string): SgrepHit {
  return {
    ...corpus.byPath.get(path)!.chunks[0]!,
    lexicalScore: 0,
    semanticScore: 0.6,
    fusedScore: 0.3,
  };
}

it("ranks tiny hits by file-relative score and expands them beyond the shortlist span budget", async () => {
  const root = await fixture();
  const file = "steps.ts";
  const source = ["first", "second"].map((name) =>
    `function ${name}() {\n${"  step();\n".repeat(14)}}`).join("\n");
  await fs.writeFile(path.join(root, file), source);
  const { corpus, index, inbound } = await loadIndex(root, true);
  const retrieval = retrieve(index, "unmatched");
  const hit = { ...sgrepHit(corpus, file), text: "  step();" };
  const sgrepHits = [
    { ...hit, start: 2, end: 2, fusedScore: 0.1 },
    { ...hit, start: 20, end: 20, fusedScore: 0.5 },
  ];
  const { files, spans } = buildShortlist({
    corpus, index, retrieval, sgrepHits, channel: "sgrep", k: 1,
  });
  expect(spans.map(chunkId)).toEqual(["steps.ts:2-2"]);
  const evidence = {
    corpus, retrieval, inbound, shortlistFiles: files, shortlistSpans: spans, allSgrepSpans: sgrepHits,
  };
  const ranked = [{ path: file, score: 1 }];
  const regions = selectCandidateRegions(corpus, ranked, evidence, { maxRegions: 2 });
  expect(regions).toMatchObject([
    { start: 17, end: 32, sources: ["sgrep"], score: expect.closeTo(1.22, 4) },
    { start: 1, end: 16, sources: ["sgrep"], score: expect.closeTo(1.156, 4) },
  ]);
  const override = selectCandidateRegions(corpus, ranked, evidence, {
    maxRegions: 1, semanticSpans: [{ path: file, start: 3, end: 14 }],
  });
  expect(override).toMatchObject([{ start: 3, end: 14, score: 1.18 }]);
});

it("alternates next unseen files and exact spans separately and retains both signals", async () => {
  const root = await fixture();
  for (const letter of "abcdefg")
    await fs.writeFile(
      path.join(root, letter + ".ts"),
      (letter < "f" ? "cobalt" : "other") + "\nsecond\n",
    );
  const { corpus, index } = await loadIndex(root, true);
  const retrieval = retrieve(index, "cobalt");
  const a = sgrepHit(corpus, "a.ts");
  const sgrepHits = [
    a,
    { ...a, fusedScore: 0.99 },
    { ...a, start: 2, text: "second" },
    sgrepHit(corpus, "f.ts"),
    sgrepHit(corpus, "b.ts"),
    sgrepHit(corpus, "g.ts"),
  ];
  const input = { corpus, index, retrieval, sgrepHits, k: 10 };
  const l = buildShortlist({ ...input, channel: "lexical" });
  const s = buildShortlist({ ...input, channel: "sgrep" });
  const u = buildShortlist({ ...input, channel: "union" });
  expect(buildShortlist({ ...input, channel: "union_refs" })).toEqual(u);
  expect(l.files.map((f) => f.path)).toEqual(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]);
  expect(l.spans.map(chunkId)).toEqual(retrieval.codeHits.map((hit) => hit.id));
  expect(s.files.map((f) => f.path)).toEqual(["a.ts", "f.ts", "b.ts", "g.ts"]);
  expect(s.spans.map(chunkId)).toEqual([
    "a.ts:1-2",
    "a.ts:2-2",
    "f.ts:1-2",
    "b.ts:1-2",
    "g.ts:1-2",
  ]);
  expect(u.files.map((f) => f.path)).toEqual([
    "a.ts",
    "f.ts",
    "b.ts",
    "g.ts",
    "c.ts",
    "d.ts",
    "e.ts",
  ]);
  expect(u.spans.map(chunkId)).toEqual([
    "a.ts:1-2",
    "a.ts:2-2",
    "b.ts:1-2",
    "f.ts:1-2",
    "c.ts:1-2",
    "g.ts:1-2",
    "d.ts:1-2",
    "e.ts:1-2",
  ]);
  expect(u.files[2]).toMatchObject({
    rank: 3,
    lexicalRank: 2,
    sgrepRank: 3,
    channels: ["lexical", "sgrep"],
  });
  expect(u.files[1]?.bestSpan).toEqual({ start: 1, end: 2, source: "sgrep" });
  expect(u.spans[0]).toMatchObject({
    channels: ["lexical", "sgrep"],
    lexicalScore: retrieval.codeHits[0]!.score,
    semanticScore: 0.6,
    fusedScore: 0.3,
    rank: 1,
  });
  const prefix = buildShortlist({ ...input, channel: "union", k: 2 });
  expect(prefix.files).toEqual(u.files.slice(0, 2));
  expect(prefix.spans).toEqual(u.spans.slice(0, 2));
  const loose = looseUnionFiles(l.files, s.files, 2);
  expect(loose.cardinality).toBe(3);
  expect(loose.files.map((f) => f.path)).toEqual(["a.ts", "b.ts", "f.ts"]);
  expect(loose.files[0]?.channels).toEqual(["lexical", "sgrep"]);
  expect(l.files[0]?.channels).toEqual(["lexical"]);
});

it("rescues a zero-overlap definition and preempts later U items at the same K", async () => {
  const root = await fixture();
  await fs.writeFile(
    path.join(root, "entry.ts"),
    "// cobalt cobalt cobalt cobalt\nfunction entryPoint() { knownOwner(); futureOwner(); hiddenOwner(); }\n",
  );
  for (let i = 1; i <= 9; i++) {
    await fs.writeFile(path.join(root, `l${i}.ts`), "cobalt\n");
    await fs.writeFile(path.join(root, `s${i}.ts`), "other\n");
  }
  await fs.writeFile(path.join(root, "a.ts"), "function knownOwner() {}\n");
  await fs.writeFile(path.join(root, "b.ts"), "function futureOwner() {}\n");
  await fs.writeFile(
    path.join(root, "c.ts"),
    "function unrelated() {\n  one();\n  two();\n  three();\n  four();\n}\n\n" +
      "function hiddenOwner() {\n  five();\n  six();\n  seven();\n  eight();\n}\n",
  );
  const { corpus, index } = await loadIndex(root, true);
  const retrieval = retrieve(index, "cobalt");
  const sgrepHits = ["a", "s1", "s2", "s3", "s4", "b", "s5", "s6", "s7", "s8", "s9"].map((name) =>
    sgrepHit(corpus, name + ".ts"),
  );
  const input = { corpus, index, retrieval, sgrepHits, k: 17 };
  expect(retrieval.byPath.has("c.ts")).toBe(false);
  const u = buildShortlist({ ...input, channel: "union" });
  expect(u.files.map((f) => f.path)).not.toContain("c.ts");
  const result = buildShortlist({ ...input, channel: "union_refs" });
  const expected = [
    "entry",
    "a",
    "l1",
    "s1",
    "l2",
    "s2",
    "l3",
    "b",
    "s3",
    "l4",
    "s4",
    "l5",
    "l6",
    "s5",
    "l7",
    "c",
    "s6",
  ].map((name) => name + ".ts");
  expect(result.files.map((f) => f.path)).toEqual(expected);
  expect(result.spans.map((s) => s.path)).toEqual(expected);
  expect(result.files[7]).toMatchObject({
    rank: 8,
    channels: ["sgrep", "ref"],
    refRank: 2,
    sgrepRank: 6,
    bestSpan: { source: "ref", start: 1, end: 1 },
  });
  expect(result.files[15]).toMatchObject({
    path: "c.ts",
    rank: 16,
    channels: ["ref"],
    refRank: 3,
    refScore: 0.7,
    refLine: 8,
    bestSpan: { source: "ref", start: 8, end: 13 },
  });
  expect(result.spans[15]).toEqual({
    path: "c.ts",
    rank: 16,
    channels: ["ref"],
    start: 8,
    end: 13,
  });
});

it("limits expansion to the top twelve, counts distinct definers and breaks ties by path and line", async () => {
  const root = await fixture();
  const seeds = [
    "function selfName() { later(); first(); tiny(); common(); }",
    "first(); second();",
    ...Array<string>(10).fill("noop();"),
    "thirteenth();",
  ];
  for (const [i, text] of seeds.entries()) await fs.writeFile(path.join(root, i + ".ts"), text);
  for (const letter of "abcde")
    await fs.writeFile(
      path.join(root, letter + ".ts"),
      [
        "function common() {}",
        ...(letter !== "e" ? ["function first() {}", "function first() {}"] : []),
        ...(letter === "b" ? ["function later() {}"] : []),
      ].join("\n"),
    );
  await fs.writeFile(path.join(root, "rare.ts"), "function tiny() {}\nfunction second() {}\n");
  await fs.writeFile(path.join(root, "tail.ts"), "function thirteenth() {}");
  const { corpus, index } = await loadIndex(root, true);
  const retrieval = retrieve(index, "noop");
  retrieval.codeHits = seeds.map((_, i) => ({
    id: chunkId(corpus.byPath.get(i + ".ts")!.chunks[0]!),
    score: 20 - i,
  }));
  expect(expandReferences(corpus, retrieval)).toEqual([
    ...["a.ts", "b.ts", "c.ts", "d.ts"].map((path) => ({ path, line: 2, score: 0.7 })),
    { path: "rare.ts", line: 2, score: 0.7 / 1.2 },
  ]);
});
