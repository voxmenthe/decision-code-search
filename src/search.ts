import { loadIndex } from "./index.ts";
import { readAnswer, writeAnswer, type AnswerKey } from "./answers.ts";
import { DEFAULT_MODEL, evaluate, type Judgment } from "./jev.ts";
import { propose, proposeSymbols, rankFiles, localize } from "./propose.ts";
import { retrieve, pathPrior } from "./retrieve.ts";
import { corroborated, isKind, rubricFor } from "./artifacts.ts";
import { definitionFactor } from "./inbound.ts";

import { compactRegion, headlineOf } from "./chunk.ts";
import {
  chunkId,
  emptyStats,
  type JudgedRegion,
  type Result,
  type SearchOutput,
} from "./types.ts";

/** Tool version; a release must not serve answers an older build stored. */
export const VERSION = "1.0.0";
/** Index of the top rubric level in the verdict question. */
const TOP_LEVEL = "3";
/**
 * Below this, no examined region is direct evidence and the search reports the
 * behavior as absent. Calibrated once on the dev set: 15 probes for behavior
 * the reference repositories verifiably do not contain peak at 0.24, and dev
 * positives bottomed out at 0.35.
 *
 * Separation is not perfect off the dev set. Over the release runs the probes
 * peak at 0.30 (29 of 30 probe rows flagged; the last sits exactly on the
 * threshold) and 3 of 481 positive rows fall below 0.30 (challenge new16,
 * validation2 v2q3) and are wrongly called absent. The threshold was left
 * where the dev calibration put it rather than moved to fit those rows.
 * A false absent costs a misleading stderr note, not a result: the ranked
 * regions are still printed either way.
 */
export const ABSENT_BELOW = 0.3;
/**
 * Files request 1 offers a symbol menu to, chosen by lexical rank, and files
 * the follow-up covers, chosen by rank after the file judgment.
 *
 * Measured on the dev set, lexical rank is a poor guide to where the answer
 * is: the gold file is inside the lexical top 8 on only 52% of queries, and
 * the ranked top 3 falls inside it on 1 of 40. Widening request 1 to eight
 * menus and dropping the follow-up therefore cost 4 points of hit@1 over 120
 * runs while saving 0.6 requests. The follow-up is kept: it targets menus by
 * the ranking that decides which files are localized, which speculation
 * cannot do.
 */
const LEXICAL_MENUS = 3;
const CONDITIONAL_LEADERS = 6;

export interface SearchOptions {
  root: string;
  mode?: "smart" | "lexical";
  top?: number;
  candidates?: number;
  noCache?: boolean;
  /** Recompute even when this exact question already has a stored answer. */
  fresh?: boolean;
  signal?: AbortSignal;
}

export async function search(
  query: string,
  options: SearchOptions,
): Promise<SearchOutput> {
  if (!query.trim() || query.length > 2000)
    throw new Error("Query must contain 1–2000 characters.");
  if (
    options.mode !== undefined &&
    options.mode !== "smart" &&
    options.mode !== "lexical"
  )
    throw new Error("mode must be smart or lexical");
  options.signal?.throwIfAborted();
  const top = options.top ?? 10;
  const limit = options.candidates ?? 24;
  if (!Number.isInteger(top) || top < 1 || top > 100)
    throw new Error("top must be an integer from 1 to 100");
  if (!Number.isInteger(limit) || limit < 10 || limit > 100)
    throw new Error("candidates must be an integer from 10 to 100");
  const started = performance.now();
  const { corpus, index, cacheHit, fingerprint, inbound } = await loadIndex(
    options.root,
    options.noCache,
  );
  const indexMs = performance.now() - started;
  const mode = options.mode ?? "smart";
  const key: AnswerKey = {
    fingerprint,
    model: process.env.CSJ_MODEL || DEFAULT_MODEL,
    version: VERSION,
    query,
    mode,
    top,
    candidates: limit,
  };
  if (mode === "smart" && !options.fresh && !options.noCache) {
    const stored = await readAnswer(key);
    if (stored) {
      stored.cacheHit = cacheHit;
      stored.timing = {
        indexMs,
        retrieveMs: 0,
        routeMs: 0,
        outlineMs: 0,
        verdictMs: 0,
        totalMs: performance.now() - started,
      };
      return stored;
    }
  }
  const retrieveStart = performance.now();
  const retrieval = retrieve(index, query);
  options.signal?.throwIfAborted();
  const output: SearchOutput = {
    query,
    root: corpus.root,
    mode,
    results: [],
    candidates: [],
    files: [],
    cacheHit,
    counts: {
      files: corpus.files.length,
      chunks: corpus.chunks.length,
      routed: 0,
      menus: 0,
      conditionalMenus: 0,
      candidates: 0,
      skippedLarge: corpus.skippedLarge,
      skippedBudget: corpus.skippedBudget,
    },
    timing: {
      indexMs,
      retrieveMs: 0,
      routeMs: 0,
      outlineMs: 0,
      verdictMs: 0,
      totalMs: 0,
    },
    stats: {
      route: emptyStats(),
      outline: emptyStats(),
      verdict: emptyStats(),
    },
  };
  if (mode === "lexical") {
    output.results = retrieval.codeHits.map((h) => {
      const c = index.chunkById.get(h.id)!;
      return {
        ...c,
        text: undefined,
        headline: headlineOf(c.text),
        score: h.score,
        relevance: 0,
        confidence: 0,
        sources: ["lexical"],
      };
    });
  } else if (corpus.chunks.length) {
    const proposal = propose(corpus, retrieval, query);
    proposal.items.push(
      ...proposeSymbols(
        corpus,
        retrieval.files.slice(0, LEXICAL_MENUS),
        query,
        proposal,
        64,
      ),
    );
    output.timing.retrieveMs = performance.now() - retrieveStart;
    const route = await evaluate(query, proposal.items, options.signal);
    output.stats.route = route.stats;
    output.routing = [...proposal.macro].map(([path, counts]) => {
      const a = route.answers.get(`m:${path}`);
      if (a?.type !== "choice")
        throw new Error(`Missing macro judgment: ${path}`);
      return {
        path,
        state: a.choice as "focus" | "explore" | "defer",
        ...counts,
      };
    });
    const answered = route.answers.get("kind");
    if (answered?.type !== "choice" || !isKind(answered.choice))
      throw new Error("Missing artifact-kind judgment");
    output.kind = answered.choice;
    // A low-probability kind, or one the query never asked for, is worse
    // evidence than the query's own words. `kind` reports what was judged;
    // `applied` is what the ranking and the rubric act on.
    const applied =
      (answered.probabilities[answered.choice] ?? 0) >= 0.6 &&
      corroborated(answered.choice, query)
        ? answered.choice
        : undefined;
    output.kindApplied = applied ?? "implementation";
    const prior = (p: string): number => pathPrior(p, query, applied);
    output.files = rankFiles(corpus, retrieval, proposal, route.answers, prior);
    // A file with no menu contributes no symbol evidence and falls back to
    // chunk lexical score, so the leaders the ranking actually localizes need
    // one. Skip the round trip entirely when the leader is already localized.
    const leading = route.answers.get(`s:${output.files[0]?.path}`);
    const alreadyLocalized =
      leading?.type === "choice" &&
      leading.choice !== "none" &&
      (leading.probabilities[leading.choice] ?? 0) >= 0.35;
    const unlocalized = alreadyLocalized
      ? []
      : output.files
          .slice(0, CONDITIONAL_LEADERS)
          .filter((f) => !proposal.symbols.has(f.path));
    const outline = await evaluate(
      query,
      proposeSymbols(corpus, unlocalized, query, proposal, 64),
      options.signal,
    );
    output.stats.outline = outline.stats;
    const symbols = new Map([...route.answers, ...outline.answers]);
    const candidates = localize(
      corpus,
      output.files,
      proposal,
      symbols,
      retrieval,
      query,
      prior,
      limit,
    );
    const rubric = rubricFor(output.kindApplied);
    const judgments: Judgment[] = candidates.map((c) => {
      const file = corpus.byPath.get(c.chunk.path)!;
      const preceding = file.symbols.findLast(
        (s) =>
          s.line <= c.chunk.start && (s.end ?? file.lines) >= c.chunk.start,
      );
      const context = preceding
        ? `${preceding.owner ?? ""} ${preceding.signature}`
        : file.summary;
      return {
        id: chunkId(c.chunk),
        context: `${c.chunk.path}:${c.chunk.start}-${c.chunk.end}\nEnclosing definition: ${context}\n${compactRegion(c.chunk.path, c.chunk.text)}`,
        question: {
          type: "score",
          // Two attempts to steer this away from wrappers and constructors
          // were measured and rejected: "naming, configuring or delegating to
          // the behavior is not performing it" scored 93 of 120 dev runs and
          // the narrower "naming or configuring" 91, against 99 for this
          // wording. Each fixed the query it was aimed at and lost more
          // elsewhere, because dispatchers and constructors are sometimes the
          // answer.
          instructions:
            "How directly does `$CARD` answer `query`? Judge actual executing behavior and any specified backend, not names alone.",
          criteria: [
            "Unrelated behavior.",
            `${rubric.adjacent}.`,
            "Implements a supporting part, helper, or schema.",
            `Direct evidence: ${rubric.direct}.`,
          ],
        },
      };
    });
    const verdict = await evaluate(query, judgments, options.signal);
    output.stats.verdict = verdict.stats;
    // Applied only to the final region score, never to the candidate set, so
    // the offline replay that swept its weight stays an exact instrument.
    const defines = definitionFactor(
      inbound,
      candidates.map((c) => c.chunk.path),
    );
    const judged: JudgedRegion[] = candidates.map((c) => {
      const a = verdict.answers.get(chunkId(c.chunk));
      if (a?.type !== "score")
        throw new Error("Missing implementation judgment");
      return {
        path: c.chunk.path,
        start: c.chunk.start,
        end: c.chunk.end,
        score:
          (a.score + 0.08 * c.score) *
          prior(c.chunk.path) *
          defines(c.chunk.path),
        relevance: a.score,
        confidence: a.confidence,
        direct: a.probabilities[TOP_LEVEL] ?? 0,
        sources: c.sources,
      };
    });
    // The judge's own probability that some examined region is direct
    // evidence. Low means the examined regions do not answer the query; it is
    // not proof the repository lacks the behavior.
    output.answerExists = Math.max(0, ...judged.map((r) => r.direct));
    output.candidates = judged;
    output.results = judged
      .map((r, i) => ({
        ...r,
        headline: headlineOf(candidates[i]!.chunk.text),
      }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.path.localeCompare(b.path) ||
          a.start - b.start,
      );
    output.absent = output.answerExists < ABSENT_BELOW;
    output.counts.routed = proposal.directories.size;
    output.counts.menus = proposal.symbols.size;
    output.counts.conditionalMenus = unlocalized.length;
    output.counts.candidates = candidates.length;
  }
  const counts = new Map<string, number>();
  const kept: Result[] = [],
    deferred: Result[] = [];
  for (const r of output.results) {
    const n = counts.get(r.path) ?? 0;
    if (n < 2) {
      kept.push(r);
      counts.set(r.path, n + 1);
    } else deferred.push(r);
  }
  output.results = [...kept, ...deferred].slice(0, top);
  output.evidence =
    mode === "lexical"
      ? "lexical"
      : (output.results[0]?.relevance ?? 0) >= 2.6
        ? "strong"
        : (output.results[0]?.relevance ?? 0) >= 1.8
          ? "partial"
          : "weak";
  output.files = output.files.slice(0, Math.max(top, 20));
  output.timing.routeMs = output.stats.route.ms;
  output.timing.outlineMs = output.stats.outline.ms;
  output.timing.verdictMs = output.stats.verdict.ms;
  if (mode === "lexical")
    output.timing.retrieveMs = performance.now() - retrieveStart;
  output.timing.totalMs = performance.now() - started;
  if (mode === "smart" && !options.noCache) await writeAnswer(key, output);
  return output;
}
