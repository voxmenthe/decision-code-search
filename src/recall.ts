/**
 * One bounded recall round, for searches the first pass could not answer.
 *
 * The first pass only shows the judge files from the lexical top 64. When a
 * query shares no words with its answer, the owner never enters that window,
 * the verdict finds nothing, and the search calls the behavior absent although
 * it exists: `validation2` v2q3 asks for "ending the search cleanly when the
 * process is interrupted from the keyboard", and gepa's `SignalStopper` has no
 * lexical hit for it at all. This round offers the judge files it has not yet
 * seen, as the same file-location question request 1 asks, then judges regions
 * from the files it picks. Each step is packed into a fixed number of
 * envelopes, so the round's cost is bounded by construction.
 */
import { packJudgments, type Judgment } from "./jev.ts";
import { Bm25Index, termFreq, tokenize } from "./lexical.ts";
import {
  ADMITTED,
  PER_QUESTION,
  fileOption,
  locationQuestion,
  type Lens,
  type Proposal,
} from "./propose.ts";
import type { RetrievalOutput } from "./retrieve.ts";
import {
  chunkId,
  type Candidate,
  type Chunk,
  type Corpus,
  type IndexedFile,
  type RankedFile,
  type SearchOutput,
  type Stats,
} from "./types.ts";

export interface RecallBudget {
  /** Envelopes for the file-location question over unseen files. */
  fileRequests: number;
  /** Plausible files whose regions are judged. */
  winners: number;
  /** Envelopes for judging those regions. */
  regionRequests: number;
}

export const RECALL: Record<"standard" | "wide", RecallBudget> = {
  standard: { fileRequests: 1, winners: 2, regionRequests: 1 },
  wide: { fileRequests: 2, winners: 6, regionRequests: 2 },
};

/** The hard ceiling `--wide` promises, over the whole search. */
export const WIDE_CEILING = { requests: 8, inputTokens: 150_000 };
export const ENVELOPE_BYTES = 48_000;
/**
 * Below every stage's measured bytes per input token (1.85 for symbol menus,
 * 2.82 routing, 3.95 regions), so an envelope's token cost is overestimated
 * and the token ceiling holds before the provider reports actual usage.
 */
const BYTES_PER_TOKEN = 1.8;
/** Lexical ranks past request 1's admission window that recall draws from. */
const WINDOW = 256;
/** Regions judged per winner; a file that fits in this many is judged whole. */
const REGIONS_PER_FILE = 6;
/** The size `localize` allows a whole definition, so regions stay comparable. */
const REGION_CHARS = 3600;

/**
 * Envelopes a recall step may still use. Standard searches are bounded by
 * `RECALL` alone; `--wide` also stops short of `WIDE_CEILING`, reserving
 * `reserve` envelopes for the steps after this one.
 */
export function allowance(
  wanted: number,
  spent: Pick<Stats, "requests" | "inputTokens">,
  wide: boolean,
  reserve = 0,
): number {
  if (!wide) return wanted;
  const byRequests = WIDE_CEILING.requests - spent.requests;
  const byTokens = Math.floor(
    (WIDE_CEILING.inputTokens - spent.inputTokens) /
      (ENVELOPE_BYTES / BYTES_PER_TOKEN),
  );
  return Math.max(0, Math.min(wanted, byRequests - reserve, byTokens - reserve));
}

/**
 * Files the first pass never showed the judge: first those in directories
 * routing called `focus`, then the next lexical window interleaved with
 * `explore` directories, whose files may share no word with the query.
 */
export function recallPool(
  corpus: Corpus,
  retrieval: RetrievalOutput,
  proposal: Proposal,
  routing: NonNullable<SearchOutput["routing"]>,
  seen: ReadonlySet<string>,
  prior: (path: string) => number,
): IndexedFile[] {
  const lexical = (p: string) => retrieval.byPath.get(p)?.fused ?? 0;
  const inState = (state: string): string[] =>
    routing
      .filter((r) => r.state === state)
      .flatMap((r) => proposal.directories.get(r.path) ?? [])
      .sort(
        (a, b) =>
          lexical(b) - lexical(a) || prior(b) - prior(a) || a.localeCompare(b),
      );
  const window = retrieval.files
    .slice(ADMITTED, ADMITTED + WINDOW)
    .map((f) => f.path);
  const explore = inState("explore");
  const interleaved = Array.from(
    { length: Math.max(window.length, explore.length) },
    (_, i) => [window[i], explore[i]],
  ).flat();
  const ordered = [...inState("focus"), ...interleaved].filter(
    (p): p is string => p !== undefined && !seen.has(p),
  );
  return [...new Set(ordered)].map((p) => corpus.byPath.get(p)!);
}

/**
 * The file-location question over as much of the pool as fits in `requests`
 * envelopes, sixteen files per question as in request 1.
 */
export function recallQuestions(
  pool: readonly IndexedFile[],
  query: string,
  requests: number,
  lens: Lens = "owner",
): { items: Judgment[]; choices: Map<string, string[]> } {
  const items: Judgment[] = [],
    choices = new Map<string, string[]>();
  const fits = (candidate: Judgment[]) =>
    packJudgments(candidate, ENVELOPE_BYTES, query).length <= requests;
  const options = pool.map((file) => fileOption(file, query));
  for (let offset = 0; offset < options.length; offset += PER_QUESTION) {
    let group = options.slice(offset, offset + PER_QUESTION);
    const id = `file:r${offset}`;
    while (
      group.length &&
      !fits([...items, locationQuestion(id, group, lens)])
    )
      group = group.slice(0, -1);
    if (!group.length) break;
    items.push(locationQuestion(id, group, lens));
    choices.set(
      id,
      group.map((o) => o.id),
    );
    if (group.length < PER_QUESTION) break;
  }
  return { items, choices };
}

/**
 * Consecutive chunks merged up to `REGION_CHARS`. Recall has no symbol menu
 * to localize with, and a query that missed lexically gives chunk scores no
 * signal either, so it covers as much of each winner as the budget allows:
 * v2q3's owner is chunk 19 of 26 in its file, past any six chunks by position.
 */
function windows(chunks: readonly Chunk[]): Chunk[] {
  const out: Chunk[] = [];
  for (const chunk of chunks) {
    const last = out.at(-1);
    if (last && last.text.length + 1 + chunk.text.length <= REGION_CHARS)
      out[out.length - 1] = {
        path: last.path,
        start: last.start,
        end: chunk.end,
        text: `${last.text}\n${chunk.text}`,
      };
    else out.push(chunk);
  }
  return out;
}

/**
 * Regions of the recall winners not already judged, interleaved across
 * winners so trimming to the envelope drops each file's weakest region first.
 */
export function recallCandidates(
  corpus: Corpus,
  winners: readonly RankedFile[],
  query: string,
  judged: ReadonlySet<string>,
  requests: number,
  toJudgment: (candidate: Candidate) => Judgment,
): Candidate[] {
  const queues = winners.map((ranked) => {
    const file = corpus.byPath.get(ranked.path)!;
    const local = new Bm25Index(
      file.chunks.map((c) => ({ id: chunkId(c), terms: termFreq(c.text) })),
    );
    const hits = local.searchTokens(tokenize(query), file.chunks.length);
    const lexical = new Map(
      hits.map((h) => [h.id, h.score / (hits[0]?.score || 1)]),
    );
    const regions = windows(
      file.chunks.filter((c) => !judged.has(chunkId(c))),
    ).map((chunk) => ({
      chunk,
      lexical: Math.max(
        0,
        ...file.chunks
          .filter((c) => c.start >= chunk.start && c.end <= chunk.end)
          .map((c) => lexical.get(chunkId(c)) ?? 0),
      ),
    }));
    return regions
      .sort((a, b) => b.lexical - a.lexical || a.chunk.start - b.chunk.start)
      .slice(0, REGIONS_PER_FILE)
      .map(({ chunk, lexical }) => ({
        chunk,
        score: ranked.score + 0.18 * 0.4 * lexical,
        sources: [...ranked.sources, "recall"],
      }));
  });
  const out = Array.from(
    { length: Math.max(0, ...queues.map((q) => q.length)) },
    (_, i) => queues.map((q) => q[i]),
  )
    .flat()
    .filter((c): c is Candidate => c !== undefined);
  while (
    out.length &&
    packJudgments(out.map(toJudgment), ENVELOPE_BYTES, query).length > requests
  )
    out.pop();
  return out;
}
