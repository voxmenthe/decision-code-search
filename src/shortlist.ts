import { MAX_DEFINERS, MIN_NAME } from "./corpus/inbound.ts";
import type { LexicalIndex, RetrievalOutput } from "./corpus/retrieve.ts";
import { chunkId, fileOfChunkId, type Chunk, type Corpus } from "./corpus/types.ts";
import type { SgrepHit } from "./sgrep.ts";

export type ShortlistChannel = "lexical" | "sgrep" | "union" | "union_refs";
const sources = ["lexical", "sgrep", "ref"] as const;
type Source = (typeof sources)[number];

export interface ShortlistFile {
  path: string;
  rank: number;
  channels: Source[];
  lexicalRank?: number;
  sgrepRank?: number;
  refRank?: number;
  refScore?: number;
  refLine?: number;
  bestSpan?: { start: number; end: number; source: Source };
}

export interface ShortlistSpan {
  path: string;
  start: number;
  end: number;
  rank: number;
  channels: Source[];
  lexicalScore?: number;
  semanticScore?: number;
  fusedScore?: number;
}

export interface Shortlist {
  files: ShortlistFile[];
  spans: ShortlistSpan[];
}

interface Reference {
  path: string;
  score: number;
  line: number;
}

export function expandReferences(corpus: Corpus, retrieval: RetrievalOutput): Reference[] {
  // Only build definition lists for names in the twelve seed chunks.
  const definitions = new Map<string, Map<string, number>>();
  const seeds = retrieval.codeHits.slice(0, 12).map(({ id }) => {
    const path = fileOfChunkId(id);
    const chunk = corpus.byPath.get(path)?.chunks.find((c) => chunkId(c) === id);
    if (!chunk) throw new Error(`Missing lexical chunk: ${id}`);
    const names = new Set(chunk.text.match(/[A-Za-z_]\w*/g));
    for (const name of names)
      if (name.length >= MIN_NAME && !definitions.has(name)) definitions.set(name, new Map());
    return { path, names };
  });
  if (!definitions.size) return [];
  for (const file of corpus.files) {
    for (const { name, line } of file.symbols) {
      const paths = definitions.get(name);
      if (paths && paths.size <= MAX_DEFINERS)
        paths.set(file.path, Math.min(line, paths.get(file.path) ?? line));
    }
  }
  const best = new Map<string, Reference>();
  for (const [rank, seed] of seeds.entries()) {
    const score = 0.7 / (1 + rank / 5);
    for (const name of seed.names) {
      const paths = definitions.get(name);
      if (!paths || paths.size > MAX_DEFINERS) continue;
      for (const [path, line] of paths) {
        if (path === seed.path) continue;
        const prior = best.get(path);
        if (!prior || (score === prior.score && line < prior.line))
          best.set(path, { path, line, score });
      }
    }
  }
  return [...best.values()].sort(
    (a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line,
  );
}

type Pools<T> = Record<Source, Map<string, T>>;

function nextUnseen(keys: Iterator<string>, seen: ReadonlyMap<string, Source>) {
  for (let item = keys.next(); !item.done; item = keys.next())
    if (!seen.has(item.value)) return item.value;
}

function rank<T>(pools: Pools<T>, k: number) {
  const union = new Map<string, Source>();
  const lexical = pools.lexical.keys();
  const sgrep = pools.sgrep.keys();
  while (union.size < k) {
    const l = nextUnseen(lexical, union);
    if (l !== undefined) union.set(l, "lexical");
    if (union.size === k) break;
    const s = nextUnseen(sgrep, union);
    if (s !== undefined) union.set(s, "sgrep");
    if (l === undefined && s === undefined) break;
  }

  // Inserting references into the fixed U order must not change whose turn it is.
  const order = union.keys();
  const refs = pools.ref.keys();
  const selected = new Map<string, Source>();
  for (let slot = 1; slot <= k; slot++) {
    const ref = slot % 8 === 0 ? nextUnseen(refs, selected) : undefined;
    if (ref !== undefined) {
      selected.set(ref, "ref");
    } else {
      const id = nextUnseen(order, selected);
      if (id === undefined) break;
      selected.set(id, union.get(id)!);
    }
  }
  return Array.from(selected, ([id, source], i) => ({
    id,
    winner: pools[source].get(id)!,
    rank: i + 1,
    channels: sources.filter((s) => pools[s].has(id)),
  }));
}

type FileEvidence = Omit<ShortlistFile, "rank" | "channels">;
type SpanEvidence = Omit<ShortlistSpan, "rank" | "channels">;

function location({ start, end }: Chunk, source: Source) {
  return { start, end, source };
}

function checkBudget(k: number) {
  if (!Number.isSafeInteger(k) || k < 0) throw new RangeError("k must be a non-negative integer");
}

export function buildShortlist(input: {
  channel: ShortlistChannel;
  k: number;
  corpus: Corpus;
  index: LexicalIndex;
  retrieval: RetrievalOutput;
  sgrepHits: readonly SgrepHit[];
}): Shortlist {
  const { channel, k, corpus, index, retrieval, sgrepHits } = input;
  checkBudget(k);
  const files: Pools<FileEvidence> = { lexical: new Map(), sgrep: new Map(), ref: new Map() };
  const spans: Pools<SpanEvidence> = { lexical: new Map(), sgrep: new Map(), ref: new Map() };

  if (channel !== "sgrep") {
    for (const { path } of retrieval.files)
      if (!files.lexical.has(path))
        files.lexical.set(path, { path, lexicalRank: files.lexical.size + 1 });
    for (const { id, score } of retrieval.codeHits) {
      if (spans.lexical.has(id)) continue;
      const chunk = index.chunkById.get(id);
      if (!chunk) throw new Error(`Missing lexical chunk: ${id}`);
      const { path, start, end } = chunk;
      spans.lexical.set(id, { path, start, end, lexicalScore: score });
      const file = files.lexical.get(path);
      if (file) file.bestSpan ??= location(chunk, "lexical");
    }
  }
  if (channel !== "lexical") {
    for (const hit of sgrepHits) {
      const { path, start, end, lexicalScore, semanticScore, fusedScore } = hit;
      if (!files.sgrep.has(path))
        files.sgrep.set(path, {
          path,
          sgrepRank: files.sgrep.size + 1,
          bestSpan: location(hit, "sgrep"),
        });
      const id = chunkId(hit);
      if (!spans.sgrep.has(id))
        spans.sgrep.set(id, { path, start, end, lexicalScore, semanticScore, fusedScore });
    }
  }
  if (channel === "union_refs") {
    for (const { path, line, score } of expandReferences(corpus, retrieval)) {
      const chunk = corpus.byPath.get(path)!.chunks.find((c) => c.start <= line && line <= c.end);
      files.ref.set(path, {
        path,
        refRank: files.ref.size + 1,
        refScore: score,
        refLine: line,
        ...(chunk && { bestSpan: location(chunk, "ref") }),
      });
      if (chunk) spans.ref.set(chunkId(chunk), { path, start: chunk.start, end: chunk.end });
    }
  }
  return {
    // Keep the admitting channel's location and the lexical index's BM25 on overlaps.
    files: rank(files, k).map(({ id, rank, channels, winner }) => ({
      ...files.ref.get(id),
      ...files.sgrep.get(id),
      ...files.lexical.get(id),
      ...winner,
      channels,
      rank,
    })),
    spans: rank(spans, k).map(({ id, rank, channels, winner }) => ({
      ...winner,
      ...spans.sgrep.get(id),
      ...spans.lexical.get(id),
      channels,
      rank,
    })),
  };
}

export function looseUnionFiles(
  lFiles: readonly ShortlistFile[],
  sFiles: readonly ShortlistFile[],
  k: number,
) {
  checkBudget(k);
  const byPath = new Map<string, ShortlistFile>();
  for (const file of [...lFiles.slice(0, k), ...sFiles.slice(0, k)]) {
    const prior = byPath.get(file.path);
    byPath.set(file.path, {
      ...file,
      ...prior,
      channels: [...new Set([...(prior?.channels ?? []), ...file.channels])],
      rank: prior?.rank ?? byPath.size + 1,
    });
  }
  return { files: [...byPath.values()], cardinality: byPath.size };
}
