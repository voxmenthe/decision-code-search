import { compactRegion } from "./corpus/chunk.ts";
import { Bm25Index, splitIdentifier, stem } from "./corpus/lexical.ts";
import type { RetrievalOutput } from "./corpus/retrieve.ts";
import {
  chunkId, fileOfChunkId,
  type Chunk, type Corpus, type IndexedFile, type SymbolDef,
} from "./corpus/types.ts";
import type { SgrepHit } from "./sgrep.ts";
import type { ShortlistFile, ShortlistSpan } from "./shortlist.ts";

type Span = Pick<Chunk, "path" | "start" | "end">;
type SemanticSpan = Span & { score?: number };

export interface LocalEvidence {
  corpus: Corpus;
  retrieval: RetrievalOutput;
  shortlistFiles: readonly ShortlistFile[];
  shortlistSpans: readonly ShortlistSpan[];
  allSgrepSpans?: readonly SgrepHit[];
  inbound: Readonly<Record<string, number>>;
  repoCacheKey?: string;
}

export interface RankedFileScore {
  path: string;
  score: number;
}

export interface LocalizedRegion extends Chunk {
  score: number;
  sources: readonly string[];
}

// corpus/lexical's tokenizer reads and populates a process-wide token cache.
// Keep its vocabulary but use only the cache-free primitives during replay.
const stop = new Set((
  "a an and are as at be by for from has have how i in is it its of on or that the this to was " +
  "what when where which who will with you your do does can should my we our not if any into than " +
  "then there these those they them their been being about after before over under while return " +
  "const let var function func def void null nil none self new async await import require include " +
  "using namespace package end true false"
).split(" "));

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const raw of text.split(/[^A-Za-z0-9_.-]+/)) {
    if (raw.length < 2) continue;
    const whole = raw.toLowerCase();
    if (!stop.has(whole)) tokens.push(stem(whole));
    for (const part of splitIdentifier(raw)) {
      const word = part.toLowerCase();
      if (word.length > 1 && word !== whole && !stop.has(word)) tokens.push(stem(word));
    }
  }
  return tokens;
}

function fileCard(file: IndexedFile, symbols: readonly SymbolDef[], summary: string, max: number) {
  const names = symbols.slice(0, 4).map((s) => s.name).join(" ");
  return `${file.path}: ${names} ${summary.slice(0, 120)}`.slice(0, max);
}

export function formatCompactFileCard(file: IndexedFile, query: string, maxChars = 230): string {
  const terms = new Set(tokenize(query));
  const ordered = file.symbols.map((symbol) => {
    const name = symbol.owner ? `${symbol.owner}.${symbol.name}` : symbol.name;
    const label = (symbol.doc ? `${name}: ${symbol.doc}` : name).slice(0, 85);
    return { symbol, hits: tokenize(label).filter((token) => terms.has(token)).length };
  }).sort((a, b) => b.hits - a.hits).map(({ symbol }) => symbol);
  return fileCard(file, ordered, ordered.find((s) => s.doc)?.doc ?? file.summary, maxChars);
}

export function formatStaticFileCard(file: IndexedFile, maxChars = 230): string {
  return fileCard(file, file.symbols, file.summary, maxChars);
}

function maxLineOf(file: IndexedFile): number {
  if (file.source !== undefined && file.source.endsWith("\n") && file.lines > 1) {
    return file.lines - 1;
  }
  return file.lines;
}

// Outside Python the index often knows only the declaration, not the body extent.
// Bound unknown extents to the indexed chunk anchored at the symbol so a signature
// cannot silently span thousands of unrelated lines.
function definitionRange(file: IndexedFile, index: number): Span {
  const symbol = file.symbols[index]!;
  const maxLine = maxLineOf(file);
  const start = Math.min(symbol.line, maxLine);
  if (symbol.end !== undefined) {
    return { path: file.path, start, end: Math.max(start, Math.min(symbol.end, maxLine)) };
  }
  const containing = file.chunks.find((c) => c.start <= start && c.end >= start);
  const fallbackEnd = containing ? containing.end : Math.min(maxLine, start + 40);
  const next = file.symbols[index + 1];
  const boundedEnd = next && next.line > start ? Math.min(fallbackEnd, next.line - 1) : fallbackEnd;
  return { path: file.path, start, end: Math.max(start, Math.min(boundedEnd, maxLine)) };
}

export function* definitionMap(file: IndexedFile) {
  for (const [i, symbol] of file.symbols.entries()) {
    const span = definitionRange(file, i);
    yield { ...span, signature: symbol.signature };
  }
  // A file without indexed declarations can only point at real indexed evidence.
  if (!file.symbols.length && file.chunks.length) {
    const { path, start, end } = file.chunks[0]!;
    yield { path, start, end, signature: file.summary };
  }
}

export function formatDefinitionMapCard(file: IndexedFile, maxChars = 320): string {
  if (!file.symbols.length) return formatStaticFileCard(file, maxChars);
  let card = file.path;
  for (const { start, end, signature } of definitionMap(file)) {
    card += `\n${start}-${end}: ${signature}`;
    if (card.length >= maxChars) break;
  }
  return card.slice(0, maxChars);
}

export function formatRegionCard(corpus: Corpus, span: Chunk): string {
  const file = corpus.byPath.get(span.path);
  if (!file) throw new Error(`Unknown region: ${chunkId(span)}`);
  const enclosing = file.symbols.findLast((s) =>
    s.line <= span.start && (s.end ?? file.lines) >= span.start,
  );
  const context = enclosing
    ? `Enclosing definition: ${[enclosing.owner, enclosing.signature].filter(Boolean).join(" ")}`
    : file.summary;
  return `${chunkId(span)}\n${context}\n${compactRegion(span.path, span.text)}`;
}

const MAX_LINES = 95;
const MAX_CHARS = 3600;

const linesCache = new WeakMap<IndexedFile, (string | undefined)[]>();
const bm25Cache = new WeakMap<IndexedFile, Bm25Index>();

function sourceLines(file: IndexedFile): (string | undefined)[] {
  const cached = linesCache.get(file);
  if (cached) return cached;
  let lines: (string | undefined)[];
  if (file.source !== undefined) lines = file.source.split("\n");
  else {
    lines = Array.from({ length: file.lines });
    for (const chunk of file.chunks)
      chunk.text.split("\n").forEach((line, i) => { lines[chunk.start - 1 + i] = line; });
  }
  linesCache.set(file, lines);
  return lines;
}

function fileBm25(file: IndexedFile): Bm25Index {
  const cached = bm25Cache.get(file);
  if (cached) return cached;
  const index = new Bm25Index(file.chunks.map((c, i) => {
    const terms: Record<string, number> = Object.create(null);
    for (const token of tokenize(c.text)) terms[token] = (terms[token] ?? 0) + 1;
    return { id: String(i), terms };
  }));
  bm25Cache.set(file, index);
  return index;
}

export function sourceText(corpus: Corpus, span: Span): string {
  const file = corpus.byPath.get(span.path);
  if (!file || span.start < 1 || span.end < span.start || span.end > file.lines)
    throw new Error(`Invalid source range: ${chunkId(span)}`);
  const lines = sourceLines(file).slice(span.start - 1, span.end);
  if (lines.length !== span.end - span.start + 1 || lines.includes(undefined))
    throw new Error(`Incomplete source: ${chunkId(span)}`);
  return lines.join("\n");
}

// Keep complete source lines. A line larger than the entire allowance cannot be a region.
function bounded(
  lines: readonly (string | undefined)[],
  span: Span,
  terms?: ReadonlySet<string>,
): Chunk | undefined {
  const { path, start, end } = span;
  if (!Number.isInteger(start) || !Number.isInteger(end) ||
      start < 1 || end < start || end > lines.length)
    throw new Error(`Invalid source range: ${chunkId(span)}`);
  let middle = Math.floor((start + end) / 2);
  if (terms) {
    let best = 0;
    for (let line = start; line <= end; line++) {
      const text = lines[line - 1];
      if (!text || text.length > MAX_CHARS) continue;
      const matches = tokenize(text).filter((t) => terms.has(t)).length;
      if (matches > best) {
        middle = line;
        best = matches;
      }
    }
  }
  let lo = middle, hi = middle;
  let length = lines[middle - 1]?.length;
  if (length === undefined || length > MAX_CHARS) return;
  while (hi - lo + 1 < MAX_LINES && (lo > start || hi < end)) {
    const left = hi === end || (lo > start && middle - lo <= hi - middle);
    const adjacent = lines[left ? lo - 2 : hi];
    if (adjacent === undefined) break;
    length += 1 + adjacent.length;
    if (length > MAX_CHARS) break;
    if (left) lo--;
    else hi++;
  }
  const text = lines.slice(lo - 1, hi).join("\n");
  if (text.trim()) return { path, start: lo, end: hi, text };
}

function lexicalWindow(lines: readonly (string | undefined)[], chunk: Chunk, terms: ReadonlySet<string>) {
  const oversized = chunk.end - chunk.start >= MAX_LINES || chunk.text.length > MAX_CHARS;
  return bounded(lines, chunk, oversized ? terms : undefined);
}

function overlaps(a: Span, b: Span) {
  const shared = Math.min(a.end, b.end) - Math.max(a.start, b.start) + 1;
  return a.path === b.path && shared >= 0.85 * Math.min(a.end - a.start + 1, b.end - b.start + 1);
}

function fileRegions(
  file: IndexedFile,
  score: number,
  tokens: readonly string[],
  semantic: readonly SemanticSpan[],
): LocalizedRegion[] {
  const lines = sourceLines(file);
  const regions: LocalizedRegion[] = [];
  const terms = new Set(tokens);
  const maxSem = Math.max(0, ...semantic.map((s) => s.score ?? 0));
  // An unscored bestSpan must not lift a weak hit back to the default bonus.
  const byRange = new Map<string, SemanticSpan>();
  for (const span of semantic) {
    const id = chunkId(span);
    const prior = byRange.get(id);
    if (!prior || (span.score ?? -Infinity) > (prior.score ?? -Infinity)) byRange.set(id, span);
  }
  for (const span of byRange.values()) {
    let target: Span = span;
    if (span.end - span.start + 1 < 12) {
      const enclosing = file.chunks.find((c) => c.start <= span.start && c.end >= span.end)
        ?? file.chunks.find((c) => c.start <= span.end && c.end >= span.start);
      if (enclosing) target = { path: span.path, start: enclosing.start, end: enclosing.end };
    }
    const chunk = bounded(lines, target, terms);
    if (!chunk) continue;
    const bonus = span.score !== undefined && maxSem > 0
      ? 0.14 + 0.08 * (span.score / maxSem)
      : 0.18;
    regions.push({ ...chunk, score: score + bonus, sources: ["sgrep"] });
  }

  const index = fileBm25(file);
  const hits = index.searchTokens(tokens, file.chunks.length);
  const weights = new Map(hits.map((hit) => [Number(hit.id), hit.score / hits[0]!.score]));
  let first = 0;
  for (const [i, chunk] of file.chunks.entries()) {
    const lexical = weights.get(i) ?? 0;
    const local = score + 0.072 * lexical;
    // A merged chunk may contain several short definitions. Pin the matching one,
    // not simply the first declaration in the chunk.
    while (first < file.symbols.length && file.symbols[first]!.line <= chunk.start - MAX_LINES) first++;
    let pinned: Chunk | undefined;
    let best = 0;
    for (let j = first; lexical > 0 && j < file.symbols.length; j++) {
      const symbol = file.symbols[j]!;
      if (symbol.line > chunk.end) break;
      if (symbol.kind === "class") continue;
      const range = definitionRange(file, j);
      if (range.end < chunk.start || range.end - range.start >= MAX_LINES) continue;
      const whole = bounded(lines, range);
      if (!whole || whole.start !== range.start || whole.end !== range.end) continue;
      const matches = tokenize(whole.text).filter((t) => terms.has(t)).length;
      if (matches > best) {
        best = matches;
        pinned = whole;
      }
    }
    const span = pinned ?? lexicalWindow(lines, chunk, terms);
    if (span) regions.push({
      ...span, score: local, sources: pinned ? ["bm25", "whole-definition"] : ["bm25"],
    });
  }
  return regions.sort((a, b) => b.score - a.score);
}

export function selectCandidateRegions(
  corpus: Corpus,
  rankedFiles: readonly RankedFileScore[],
  localEvidence: LocalEvidence,
  opts: { maxRegions: number; topFiles?: number; semanticSpans?: readonly SemanticSpan[] },
): LocalizedRegion[] {
  const { maxRegions, topFiles = 10 } = opts;
  const { retrieval, shortlistFiles, shortlistSpans, allSgrepSpans = [] } = localEvidence;
  const semantic = opts.semanticSpans ?? [
    ...allSgrepSpans.map(({ path, start, end, fusedScore }) => ({ path, start, end, score: fusedScore })),
    ...shortlistSpans.filter((s) => s.channels.includes("sgrep") || s.channels.includes("ref"))
      .map(({ path, start, end, fusedScore }) => ({ path, start, end, score: fusedScore })),
    ...shortlistFiles.flatMap(({ path, bestSpan }) =>
      bestSpan && (bestSpan.source === "sgrep" || bestSpan.source === "ref")
        ? [{ path, ...bestSpan }]
        : []),
  ];
  const selected: LocalizedRegion[] = [];
  const remaining: LocalizedRegion[] = [];
  const add = (region: LocalizedRegion) => {
    if (!selected.some((s) => overlaps(s, region))) selected.push(region);
  };
  for (const ranked of rankedFiles.slice(0, topFiles)) {
    if (selected.length >= maxRegions) break;
    const file = corpus.byPath.get(ranked.path);
    if (!file) throw new Error(`Unknown ranked file: ${ranked.path}`);
    const [leader, ...rest] = fileRegions(
      file, ranked.score, retrieval.queryTokens, semantic.filter((s) => s.path === file.path),
    );
    if (leader) add(leader);
    remaining.push(...rest);
  }

  const reserve = Math.min(4, Math.floor(maxRegions / 5));
  remaining.sort((a, b) => b.score - a.score);
  for (const region of remaining) {
    if (selected.length >= maxRegions - reserve) break;
    add(region);
  }
  const escaped = new Set<string>();
  for (const hit of retrieval.codeHits) {
    if (selected.length >= maxRegions) break;
    const path = fileOfChunkId(hit.id);
    if (escaped.has(path) || (retrieval.byPath.get(path)?.prior ?? 1) < 0.8) continue;
    const file = corpus.byPath.get(path);
    const chunk = file?.chunks.find((c) => chunkId(c) === hit.id);
    if (!file || !chunk) throw new Error(`Unknown lexical hit: ${hit.id}`);
    const span = lexicalWindow(sourceLines(file), chunk, new Set(retrieval.queryTokens));
    if (span) {
      const before = selected.length;
      add({ ...span, score: 0, sources: ["lexical-escape"] });
      if (selected.length > before) escaped.add(path);
    }
  }
  for (const region of remaining) {
    if (selected.length >= maxRegions) break;
    add(region);
  }
  return selected;
}
