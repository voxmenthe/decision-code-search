import { ARTIFACTS, type ArtifactKind } from "./artifacts.ts";
import { Bm25Index, fuseRanks, termFreq, tokenize } from "./lexical.ts";
import { chunkId, fileOfChunkId } from "./types.ts";
import type { Corpus, FileRetrieval, Scored } from "./types.ts";

/**
 * Four independent lexical views of the same corpus. BM25 over code alone
 * hits a recall ceiling: an English query shares little vocabulary with
 * identifiers. Prose, symbol names and path components each
 * fail differently, so fusing their ranks recovers files no single channel
 * proposes.
 */
export interface LexicalIndex {
  code: Bm25Index;
  doc: Bm25Index;
  symbol: Bm25Index;
  path: Bm25Index;
  chunkById: Map<
    string,
    { path: string; start: number; end: number; text: string }
  >;
}

const CHANNEL_WEIGHTS = {
  code: 1.0,
  doc: 0.9,
  symbol: 1.0,
  path: 0.7,
} as const;

export function buildLexicalIndex(corpus: Corpus): LexicalIndex {
  const docDocs: { id: string; terms: Record<string, number> }[] = [];
  const symbolDocs: { id: string; terms: Record<string, number> }[] = [];
  const pathDocs: { id: string; terms: Record<string, number> }[] = [];
  const chunkById = new Map<
    string,
    { path: string; start: number; end: number; text: string }
  >();

  function* codeDocs() {
    for (const file of corpus.files)
      for (const chunk of file.chunks) {
        const id = chunkId(chunk);
        chunkById.set(id, chunk);
        yield {
          id,
          terms: termFreq(`${chunk.path} ${chunk.path} ${chunk.text}`),
        };
      }
  }

  for (const file of corpus.files) {
    if (file.docText)
      docDocs.push({ id: file.path, terms: termFreq(file.docText) });
    const names = file.symbols.map((s) => s.name).join(" ");
    if (names) symbolDocs.push({ id: file.path, terms: termFreq(names) });
    pathDocs.push({
      id: file.path,
      terms: termFreq(file.path.replace(/\//g, " ")),
    });
  }

  return {
    code: new Bm25Index(codeDocs()),
    doc: new Bm25Index(docDocs),
    symbol: new Bm25Index(symbolDocs, { b: 0.35 }),
    path: new Bm25Index(pathDocs, { b: 0.2 }),
    chunkById,
  };
}

/**
 * Soft path prior: demote whatever the query is not asking for.
 *
 * A confidently answered `kind` cuts both ways, because it says what the
 * answer is, not just what it is not: asking for an implementation demotes the
 * test tree, and asking for a test demotes everything outside it. A query's own
 * vocabulary is weaker evidence — `fixture` and `spec` occur in queries that
 * want neither — so before Jev answers, and for the rows no kind names, a cue
 * only lifts the suppression of its own tree and never demotes the rest.
 */
export function pathPrior(
  relPath: string,
  query: string,
  kind?: ArtifactKind,
): number {
  let factor = 1;
  for (const rule of ARTIFACTS) {
    const here = rule.path.test(relPath);
    if (rule.kind !== undefined && kind !== undefined) {
      if (here !== (rule.kind === kind)) factor *= rule.factor;
    } else if (here && !rule.cue.test(query)) factor *= rule.factor;
  }
  return factor;
}

export interface RetrievalOutput {
  files: FileRetrieval[];
  byPath: Map<string, FileRetrieval>;
  codeHits: Scored[];
  queryTokens: string[];
}

function fileScoresFromChunks(hits: readonly Scored[]): Scored[] {
  const best = new Map<string, number>();
  for (const hit of hits) {
    const path = fileOfChunkId(hit.id);
    const current = best.get(path);
    if (current === undefined || hit.score > current) best.set(path, hit.score);
  }
  return [...best]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

export function retrieve(
  index: LexicalIndex,
  query: string,
  options: { chunkHits?: number } = {},
): RetrievalOutput {
  const queryTokens = tokenize(query);
  const codeHits = index.code.searchTokens(
    queryTokens,
    options.chunkHits ?? 600,
  );
  const codeFiles = fileScoresFromChunks(codeHits);
  const docFiles = index.doc.searchTokens(queryTokens, 400);
  const symbolFiles = index.symbol.searchTokens(queryTokens, 400);
  const pathFiles = index.path.searchTokens(queryTokens, 400);

  const fused = fuseRanks([
    { hits: codeFiles, weight: CHANNEL_WEIGHTS.code },
    { hits: docFiles, weight: CHANNEL_WEIGHTS.doc },
    { hits: symbolFiles, weight: CHANNEL_WEIGHTS.symbol },
    { hits: pathFiles, weight: CHANNEL_WEIGHTS.path },
  ]);

  const rawByChannel = (hits: readonly Scored[]): Map<string, number> =>
    new Map(hits.map((h) => [h.id, h.score]));
  const code = rawByChannel(codeFiles);
  const doc = rawByChannel(docFiles);
  const symbol = rawByChannel(symbolFiles);
  const pathScores = rawByChannel(pathFiles);

  const files: FileRetrieval[] = [];
  for (const [path, base] of fused) {
    const prior = pathPrior(path, query);
    files.push({
      path,
      fused: base * prior,
      code: code.get(path) ?? 0,
      doc: doc.get(path) ?? 0,
      symbol: symbol.get(path) ?? 0,
      pathScore: pathScores.get(path) ?? 0,
      prior,
    });
  }
  files.sort((a, b) => b.fused - a.fused || a.path.localeCompare(b.path));
  return {
    files,
    byPath: new Map(files.map((f) => [f.path, f])),
    codeHits,
    queryTokens,
  };
}
