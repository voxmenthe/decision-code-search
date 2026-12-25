import { compactRegion } from "./corpus/chunk.ts";
import { Bm25Index, splitIdentifier, stem } from "./corpus/lexical.ts";
import type { RetrievalOutput } from "./corpus/retrieve.ts";
import {
  chunkId, fileOfChunkId,
  type Chunk, type Corpus, type IndexedFile, type SymbolDef,
} from "./corpus/types.ts";
import { isProse } from "./corpus/walk.ts";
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

/** A heading-delimited leaf section of a prose file; `trail` is its heading path. */
export interface ProseSection extends Chunk {
  title: string;
  trail: string;
  level: number;
}

const RST_ADORNMENT = /^([=\-~^"'`#*+:.])\1{2,}\s*$/;
const sectionsCache = new WeakMap<IndexedFile, ProseSection[]>();

function headingsOf(path: string, lines: readonly (string | undefined)[]) {
  const headings: { line: number; level: number; title: string }[] = [];
  if (/\.rst$/i.test(path)) {
    const styles: string[] = [];
    for (let i = 0; i + 1 < lines.length; i++) {
      const title = lines[i]?.trim(), under = lines[i + 1];
      if (!title || RST_ADORNMENT.test(title) || under === undefined || !RST_ADORNMENT.test(under) ||
          under.trim().length < title.length) continue;
      const over = i > 0 && lines[i - 1] !== undefined && RST_ADORNMENT.test(lines[i - 1]!);
      const style = under.trim()[0]! + (over ? "o" : "");
      if (!styles.includes(style)) styles.push(style);
      headings.push({ line: over ? i : i + 1, level: styles.indexOf(style) + 1, title });
    }
    return headings;
  }
  let fence: string | undefined;
  for (const [i, text] of lines.entries()) {
    const fenceMark = text?.match(/^\s*(```|~~~)/)?.[1];
    if (fenceMark) fence = fence === fenceMark ? undefined : fence ?? fenceMark;
    if (fence || !text) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(text);
    if (m) headings.push({ line: i + 1, level: m[1]!.length, title: m[2]! });
  }
  return headings;
}

/** Headings split a prose file into leaf sections; text before the first heading is its own section. */
export function proseSections(file: IndexedFile): ProseSection[] {
  const cached = sectionsCache.get(file);
  if (cached) return cached;
  const lines = sourceLines(file);
  const last = maxLineOf(file);
  const headings = headingsOf(file.path, lines);
  const starts = headings[0]?.line === 1 ? headings : [{ line: 1, level: 0, title: "" }, ...headings];
  const sections: ProseSection[] = [];
  const trail: string[] = [];
  for (const [i, h] of starts.entries()) {
    if (h.level) {
      trail.length = h.level - 1;
      trail[h.level - 1] = h.title;
    }
    let end = (starts[i + 1]?.line ?? last + 1) - 1;
    while (end > h.line && !lines[end - 1]?.trim()) end--;
    const text = lines.slice(h.line - 1, end).join("\n");
    if (!text.trim() || lines.slice(h.line - 1, end).includes(undefined)) continue;
    sections.push({ path: file.path, start: h.line, end, text, title: h.title, level: h.level,
      trail: trail.filter(Boolean).join(" > ") });
  }
  sectionsCache.set(file, sections);
  return sections;
}

/** First prose sentence: skips YAML front matter, headings, fenced code, markup and reST directives. */
function leadLine(file: IndexedFile, sections: readonly ProseSection[]): string {
  const lines = sourceLines(file);
  const frontMatter = lines[0]?.trim() === "---" ? lines.findIndex((l, i) => i > 0 && l?.trim() === "---") + 1 : 0;
  let fenced = false;
  for (const s of sections) {
    for (const [i, raw] of s.text.split("\n").entries()) {
      const line = raw.trim();
      if (line.startsWith("```")) { fenced = !fenced; continue; }
      if (fenced || (s.level && (i === 0 || line === s.title)) || s.start + i <= frontMatter) continue;
      if (line.length > 12 && !/^[#=\-~`*|<>![]|^\.\. |^:[\w-]+:/.test(line)) return line;
    }
  }
  return "";
}

/** Title, first prose line, then the headings that share the most query terms. */
export function formatProseCard(file: IndexedFile, query: string, maxChars = 230): string {
  const sections = proseSections(file);
  const top = sections.find((s) => s.level) ?? sections[0];
  const title = top?.title || file.summary;
  const lead = leadLine(file, sections);
  const terms = new Set(tokenize(query));
  const heads = sections.filter((s) => s.title && s.title !== title && s.title !== "Contents")
    .map((s, i) => ({ title: s.title, i, hits: tokenize(s.title).filter((t) => terms.has(t)).length }))
    .sort((a, b) => b.hits - a.hits || a.i - b.i).map((h) => h.title);
  return `${file.path}: ${title} — ${lead.slice(0, 90)} | ${heads.join("; ")}`.slice(0, maxChars);
}

/** A span's owner and the few lines sharing the most query terms: enough to pick it, not to judge it. */
export function formatPassage(file: IndexedFile, query: string, span: Span, maxChars: number): string {
  const terms = new Set(tokenize(query));
  const lines = sourceLines(file);
  const owner = file.symbols.findLast((s) => s.line <= span.end && (s.end ?? file.lines) >= span.start);
  const scored: { at: number; hits: number }[] = [];
  for (let at = span.start; at <= Math.min(span.end, lines.length); at++) {
    const text = lines[at - 1]!.trim();
    if (text.length < 4 || at === owner?.line) continue;
    scored.push({ at, hits: new Set(tokenize(text).filter((t) => terms.has(t))).size });
  }
  const picked = scored.sort((x, y) => y.hits - x.hits || x.at - y.at).slice(0, 3).sort((x, y) => x.at - y.at);
  const head = owner ? `${owner.owner ? owner.owner + "." : ""}${owner.name}: ` : "";
  return (head + picked.map(({ at }) => lines[at - 1]!.trim().slice(0, 110)).join(" | ")).slice(0, maxChars);
}

export function formatRegionCard(corpus: Corpus, span: Chunk, prose = false): string {
  const file = corpus.byPath.get(span.path);
  if (!file) throw new Error(`Unknown region: ${chunkId(span)}`);
  if (prose && isProse(span.path)) {
    const section = proseSections(file).findLast((s) => s.start <= span.start) ?? proseSections(file)[0];
    const body = span.text.split("\n").map((l) => l.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n");
    return `${chunkId(span)}\nSection: ${section?.trail || file.summary}\n${body}`;
  }
  const enclosing = file.symbols.findLast((s) =>
    s.line <= span.start && (s.end ?? file.lines) >= span.start,
  );
  const context = enclosing
    ? `Enclosing definition: ${[enclosing.owner, enclosing.signature].filter(Boolean).join(" ")}`
    : file.summary;
  return `${chunkId(span)}\n${context}\n${compactRegion(span.path, span.text)}`;
}

/** How a candidate region is cut from source. The defaults are v0.1.0's. */
export interface RegionShape {
  maxLines: number;
  maxChars: number;
  /** Keep a short `sgrep` hit inside the window when it is widened to its enclosing chunk. */
  anchorShortHits: boolean;
}

export const DEFAULT_REGION_SHAPE: RegionShape = { maxLines: 95, maxChars: 3600, anchorShortHits: false };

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
// The window grows around `focus`: a fixed line, the line with most query terms, or the middle.
function bounded(
  lines: readonly (string | undefined)[],
  span: Span,
  focus: ReadonlySet<string> | number | undefined,
  shape: RegionShape,
): Chunk | undefined {
  const { path, start, end } = span;
  if (!Number.isInteger(start) || !Number.isInteger(end) ||
      start < 1 || end < start || end > lines.length)
    throw new Error(`Invalid source range: ${chunkId(span)}`);
  const { maxLines, maxChars } = shape;
  let middle = typeof focus === "number" ? focus : Math.floor((start + end) / 2);
  if (focus !== undefined && typeof focus !== "number") {
    let best = 0;
    for (let line = start; line <= end; line++) {
      const text = lines[line - 1];
      if (!text || text.length > maxChars) continue;
      const matches = tokenize(text).filter((t) => focus.has(t)).length;
      if (matches > best) {
        middle = line;
        best = matches;
      }
    }
  }
  let lo = middle, hi = middle;
  let length = lines[middle - 1]?.length;
  if (length === undefined || length > maxChars) return;
  while (hi - lo + 1 < maxLines && (lo > start || hi < end)) {
    const left = hi === end || (lo > start && middle - lo <= hi - middle);
    const adjacent = lines[left ? lo - 2 : hi];
    if (adjacent === undefined) break;
    length += 1 + adjacent.length;
    if (length > maxChars) break;
    if (left) lo--;
    else hi++;
  }
  const text = lines.slice(lo - 1, hi).join("\n");
  if (text.trim()) return { path, start: lo, end: hi, text };
}

function lexicalWindow(
  lines: readonly (string | undefined)[], chunk: Chunk, terms: ReadonlySet<string>, shape: RegionShape,
) {
  const oversized = chunk.end - chunk.start >= shape.maxLines || chunk.text.length > shape.maxChars;
  return bounded(lines, chunk, oversized ? terms : undefined, shape);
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
  shape: RegionShape,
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
    let focus: ReadonlySet<string> | number = terms;
    if (span.end - span.start + 1 < 12) {
      const enclosing = file.chunks.find((c) => c.start <= span.start && c.end >= span.end)
        ?? file.chunks.find((c) => c.start <= span.end && c.end >= span.start);
      if (enclosing) target = { path: span.path, start: enclosing.start, end: enclosing.end };
      if (enclosing && shape.anchorShortHits)
        focus = Math.min(Math.max(Math.floor((span.start + span.end) / 2), enclosing.start), enclosing.end);
    }
    const chunk = bounded(lines, target, focus, shape);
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
    while (first < file.symbols.length && file.symbols[first]!.line <= chunk.start - shape.maxLines) first++;
    let pinned: Chunk | undefined;
    let best = 0;
    for (let j = first; lexical > 0 && j < file.symbols.length; j++) {
      const symbol = file.symbols[j]!;
      if (symbol.line > chunk.end) break;
      if (symbol.kind === "class") continue;
      const range = definitionRange(file, j);
      if (range.end < chunk.start || range.end - range.start >= shape.maxLines) continue;
      const whole = bounded(lines, range, undefined, shape);
      if (!whole || whole.start !== range.start || whole.end !== range.end) continue;
      const matches = tokenize(whole.text).filter((t) => terms.has(t)).length;
      if (matches > best) {
        best = matches;
        pinned = whole;
      }
    }
    const span = pinned ?? lexicalWindow(lines, chunk, terms, shape);
    if (span) regions.push({
      ...span, score: local, sources: pinned ? ["bm25", "whole-definition"] : ["bm25"],
    });
  }
  return regions.sort((a, b) => b.score - a.score);
}

const proseBm25Cache = new WeakMap<IndexedFile, Bm25Index>();

/** One candidate per section: local BM25 over sections plus the best semantic hit inside each. */
function proseRegions(
  file: IndexedFile,
  score: number,
  tokens: readonly string[],
  semantic: readonly SemanticSpan[],
  shape: RegionShape,
): LocalizedRegion[] {
  const sections = proseSections(file);
  if (!sections.length) return fileRegions(file, score, tokens, semantic, shape);
  let index = proseBm25Cache.get(file);
  if (!index) {
    index = new Bm25Index(sections.map((c, i) => {
      const terms: Record<string, number> = Object.create(null);
      for (const token of tokenize(c.trail + "\n" + c.text)) terms[token] = (terms[token] ?? 0) + 1;
      return { id: String(i), terms };
    }));
    proseBm25Cache.set(file, index);
  }
  const hits = index.searchTokens(tokens, sections.length);
  const weights = new Map(hits.map((hit) => [Number(hit.id), hit.score / hits[0]!.score]));
  const maxSem = Math.max(0, ...semantic.map((s) => s.score ?? 0));
  const lines = sourceLines(file);
  const terms = new Set(tokens);
  const regions: LocalizedRegion[] = [];
  for (const [i, section] of sections.entries()) {
    // sgrep chunks are often coarser than sections, so a hit vouches for every section it overlaps
    // and BM25 ranks the sections within it.
    const inside = semantic.filter((s) => s.start <= section.end && s.end >= section.start);
    const sem = inside.length ? Math.max(...inside.map((s) =>
      s.score !== undefined && maxSem > 0 ? 0.14 + 0.08 * (s.score / maxSem) : 0.18)) : 0;
    const lexical = weights.get(i) ?? 0;
    if (!sem && !lexical) continue;
    const anchor = inside.length
      ? Math.floor((Math.max(inside[0]!.start, section.start) + Math.min(inside[0]!.end, section.end)) / 2) : undefined;
    const oversized = section.end - section.start >= shape.maxLines || section.text.length > shape.maxChars;
    const span = oversized ? bounded(lines, section, anchor ?? terms, shape) : section;
    if (span) regions.push({ path: span.path, start: span.start, end: span.end, text: span.text,
      score: score + sem + 0.072 * lexical, sources: sem ? ["sgrep", "section"] : ["bm25", "section"] });
  }
  return regions.sort((a, b) => b.score - a.score || a.start - b.start);
}

export function selectCandidateRegions(
  corpus: Corpus,
  rankedFiles: readonly RankedFileScore[],
  localEvidence: LocalEvidence,
  opts: {
    maxRegions: number; topFiles?: number; semanticSpans?: readonly SemanticSpan[]; shape?: RegionShape; prose?: boolean;
  },
): LocalizedRegion[] {
  const { maxRegions, topFiles = 10, shape = DEFAULT_REGION_SHAPE, prose = false } = opts;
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
    const regionsOf = prose && isProse(file.path) ? proseRegions : fileRegions;
    const [leader, ...rest] = regionsOf(
      file, ranked.score, retrieval.queryTokens, semantic.filter((s) => s.path === file.path), shape,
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
    const span = lexicalWindow(sourceLines(file), chunk, new Set(retrieval.queryTokens), shape);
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
