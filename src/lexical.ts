import type { Scored } from "./types.ts";

const STOPWORDS = new Set(
  (
    "a an and are as at be by for from has have how i in is it its of on or that the this to was what when where which who will with you your do does can should my we our not if any" +
    " into than then there these those they them their been being about after before over under where while" +
    " return const let var function func def void null nil none this self new async await" +
    " import require include using namespace package end true false"
  ).split(" "),
);

export function stem(word: string): string {
  let w = word;
  if (w.length > 5 && w.endsWith("ies")) w = w.slice(0, -3) + "y";
  else if (w.length > 4 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("es")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss"))
    w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith("ly")) w = w.slice(0, -2);
  // Fold the silent -e so a query's "scored"/"caching" reaches the code's
  // "score"/"cache". Without it the -ed/-ing forms strip to a stem the bare
  // verb never produces, and the two never match.
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

export function splitIdentifier(word: string): string[] {
  return word
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-zA-Z])([0-9])/g, "$1 $2")
    .replace(/([0-9])([a-zA-Z])/g, "$1 $2")
    .split(/[_\-./\s]+/);
}

/**
 * Source text repeats the same identifiers thousands of times, and splitting
 * plus stemming one costs several regex passes. Memoizing per distinct raw
 * token is what keeps whole-repo indexing interactive.
 */
const MEMO_LIMIT = 200_000;
const tokenMemo = new Map<string, readonly string[]>();

function tokensOfWord(raw: string): readonly string[] {
  const cached = tokenMemo.get(raw);
  if (cached) return cached;
  const out: string[] = [];
  const whole = raw.toLowerCase();
  if (whole.length > 1 && !STOPWORDS.has(whole)) out.push(stem(whole));
  for (const part of splitIdentifier(raw)) {
    const p = part.toLowerCase();
    if (p.length > 1 && !STOPWORDS.has(p) && p !== whole) out.push(stem(p));
  }
  if (tokenMemo.size < MEMO_LIMIT) tokenMemo.set(raw, out);
  return out;
}

/** Whole tokens plus identifier sub-tokens, stemmed; this is what lets an
 *  English query reach `save_and_load_activations`. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[^A-Za-z0-9_.-]+/)) {
    if (!raw) continue;
    for (const token of tokensOfWord(raw)) out.push(token);
  }
  return out;
}

/** Term frequencies without materializing the intermediate token array. */
export function termFreqOf(text: string): Record<string, number> {
  const tf: Record<string, number> = Object.create(null);
  for (const raw of text.split(/[^A-Za-z0-9_.-]+/)) {
    if (!raw) continue;
    for (const token of tokensOfWord(raw)) tf[token] = (tf[token] ?? 0) + 1;
  }
  return tf;
}

export const termFreq = termFreqOf;

export interface Bm25Options {
  k1?: number;
  b?: number;
}

export interface Bm25Snapshot {
  ids: string[];
  docLengths: number[];
  postings: Map<string, Map<number, number>>;
  avgDocLength: number;
  k1: number;
  b: number;
}

export class Bm25Index {
  private ids: string[] = [];
  private docLengths: number[] = [];
  private postings = new Map<string, Map<number, number>>();
  private avgDocLength: number;
  private k1: number;
  private b: number;

  constructor(
    docs: Iterable<{ id: string; terms: Record<string, number> }>,
    options: Bm25Options = {},
  ) {
    this.k1 = options.k1 ?? 1.2;
    this.b = options.b ?? 0.75;
    let total = 0;
    for (const doc of docs) {
      const index = this.ids.length;
      this.ids.push(doc.id);
      let len = 0;
      for (const [token, tf] of Object.entries(doc.terms)) {
        if (!Number.isFinite(tf)) continue;
        len += tf;
        let posting = this.postings.get(token);
        if (!posting) {
          posting = new Map();
          this.postings.set(token, posting);
        }
        posting.set(index, tf);
      }
      this.docLengths.push(len);
      total += len;
    }
    this.avgDocLength = this.ids.length ? total / this.ids.length : 1;
  }

  get size(): number {
    return this.ids.length;
  }

  snapshot(): Bm25Snapshot {
    return {
      ids: this.ids,
      docLengths: this.docLengths,
      postings: this.postings,
      avgDocLength: this.avgDocLength,
      k1: this.k1,
      b: this.b,
    };
  }

  static restore(data: Bm25Snapshot): Bm25Index {
    const index = new Bm25Index([]);
    Object.assign(index, data);
    return index;
  }

  idf(token: string): number {
    const df = this.postings.get(token)?.size ?? 0;
    return Math.log(1 + (this.ids.length - df + 0.5) / (df + 0.5));
  }

  search(query: string, k = 50): Scored[] {
    return this.searchTokens(tokenize(query), k);
  }

  searchTokens(tokens: readonly string[], k = 50): Scored[] {
    if (!this.ids.length) return [];
    const scores = new Float64Array(this.ids.length);
    const seen = new Set<string>();
    for (const token of tokens) {
      if (seen.has(token)) continue;
      seen.add(token);
      const posting = this.postings.get(token);
      if (!posting) continue;
      const idf = this.idf(token);
      for (const [docIndex, tf] of posting) {
        const norm =
          this.k1 *
          (1 -
            this.b +
            (this.b * this.docLengths[docIndex]!) / this.avgDocLength);
        scores[docIndex]! += (idf * tf * (this.k1 + 1)) / (tf + norm);
      }
    }
    const hits: Scored[] = [];
    for (let i = 0; i < scores.length; i++) {
      if (scores[i]! > 0) hits.push({ id: this.ids[i]!, score: scores[i]! });
    }
    hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return hits.slice(0, k);
  }
}

export const RRF_K = 60;

/**
 * Reciprocal-rank fusion. Ranks, not raw scores, so channels with wildly
 * different score scales (BM25 over 40-token symbol docs vs 4000-char chunks)
 * combine without normalization guesswork.
 */
export function fuseRanks(
  channels: { hits: readonly Scored[]; weight: number }[],
): Map<string, number> {
  const fused = new Map<string, number>();
  for (const { hits, weight } of channels) {
    hits.forEach((hit, index) => {
      fused.set(
        hit.id,
        (fused.get(hit.id) ?? 0) + weight / (RRF_K + index + 1),
      );
    });
  }
  return fused;
}
