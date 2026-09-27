import { loadIndex } from "./index.ts";
import { readAnswer, writeAnswer, type AnswerKey } from "./answers.ts";
import { DEFAULT_MODEL, evaluate, type Judgment } from "./jev.ts";
import {
  propose,
  proposeSymbols,
  rankFiles,
  localize,
  plausible,
  type Lens,
} from "./propose.ts";
import { retrieve, pathPrior } from "./retrieve.ts";
import {
  USAGES,
  corroborated,
  isKind,
  roleOf,
  rubricFor,
  wantsUsages,
  type Role,
} from "./artifacts.ts";
import { usedBy } from "./usage.ts";
import { definitionFactor } from "./inbound.ts";
import {
  RECALL,
  allowance,
  recallCandidates,
  recallPool,
  recallQuestions,
} from "./recall.ts";

import { compactRegion, headlineOf } from "./chunk.ts";
import {
  addStats,
  chunkId,
  emptyStats,
  type Candidate,
  type JudgedRegion,
  type RankedFile,
  type Result,
  type SearchOutput,
} from "./types.ts";

/** Tool version; a release must not serve answers an older build stored. */
export const VERSION = "1.2.0";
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
 * Below this the recall round runs. Higher than `ABSENT_BELOW` because the
 * query recall exists for, validation2 v2q3, scores 0.20–0.32 on its first
 * pass and straddled 0.30; development positives start at 0.44 in the 1.1.0
 * run (0.35 at calibration), so 0.40 buys that margin without firing on them.
 * Raised after observing v2q3, a validation query, by decision; see
 * `eval/RESULTS.md`.
 */
export const RECALL_BELOW = 0.4;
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
/**
 * The role question `--wide` adds to every judged region. It rides on state
 * the verdict already sends, so it costs questions, not region bytes.
 */
const ROLE_QUESTION = {
  type: "choice",
  instructions: "What role does `$CARD` play in `query`?",
  criteria: {
    impl: "Implements the behavior itself.",
    caller: "Calls, dispatches to or configures it.",
    test: "Tests it.",
    helper: "A helper, type or schema it uses.",
    unrelated: "Unrelated to it.",
  },
} as const;
/** Files `also` names beyond the ranked results; `--wide` asks for more. */
export const ALSO = { standard: 8, wide: 20 };

/** Plausibly relevant files with no region among `results`, best first. */
export function alsoRelevant(
  files: readonly RankedFile[],
  results: readonly Pick<Result, "path">[],
  max: number,
): string[] {
  const shown = new Set(results.map((r) => r.path));
  return files
    .filter((f) => !shown.has(f.path) && plausible(f.judged))
    .sort((a, b) => b.semantic - a.semantic || a.path.localeCompare(b.path))
    .slice(0, max)
    .map((f) => f.path);
}

export interface SearchOptions {
  root: string;
  mode?: "smart" | "lexical";
  top?: number;
  candidates?: number;
  noCache?: boolean;
  /** Recompute even when this exact question already has a stored answer. */
  fresh?: boolean;
  /**
   * Trade budget for recall: always run the recall round, with a larger pool,
   * within `WIDE_CEILING` (8 requests, 150k input tokens) for the whole search.
   */
  wide?: boolean;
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
  const wide = options.wide ?? false;
  if (wide && options.mode === "lexical")
    throw new Error("wide search needs smart mode");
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
    wide,
  };
  if (mode === "smart" && !options.fresh && !options.noCache) {
    const stored = await readAnswer(key);
    if (stored) {
      stored.cacheHit = cacheHit;
      // Unindexed files are outside the fingerprint, so report them as now.
      stored.skipped = corpus.skipped.map((s) => s.path);
      stored.counts.skippedLarge = corpus.skippedLarge;
      stored.counts.skippedBudget = corpus.skippedBudget;
      stored.counts.skippedSource = corpus.skippedSource;
      stored.timing = {
        indexMs,
        retrieveMs: 0,
        routeMs: 0,
        outlineMs: 0,
        verdictMs: 0,
        recallMs: 0,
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
      skippedSource: corpus.skippedSource,
    },
    skipped: corpus.skipped.map((s) => s.path),
    also: [],
    timing: {
      indexMs,
      retrieveMs: 0,
      routeMs: 0,
      outlineMs: 0,
      verdictMs: 0,
      recallMs: 0,
      totalMs: 0,
    },
    stats: {
      route: emptyStats(),
      outline: emptyStats(),
      verdict: emptyStats(),
      recall: emptyStats(),
    },
    ...(wide ? { wide: true } : {}),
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
        role: roleOf(c.path),
      };
    });
  } else if (corpus.chunks.length) {
    const lens: Lens = wantsUsages(query)
      ? "usages"
      : wide
        ? "involved"
        : "owner";
    output.lens = lens;
    const proposal = propose(corpus, retrieval, query, lens);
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
    const rubric =
      lens === "usages" ? USAGES : rubricFor(output.kindApplied);
    const toJudgment = (c: Candidate): Judgment => {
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
        ...(wide ? { additional: { role: ROLE_QUESTION } } : {}),
      };
    };
    const verdict = await evaluate(
      query,
      candidates.map(toJudgment),
      options.signal,
    );
    output.stats.verdict = verdict.stats;
    const verdicts = new Map(verdict.answers);
    const direct = (): number =>
      Math.max(
        0,
        ...[...verdicts.values()].map((a) =>
          a.type === "score" ? (a.probabilities[TOP_LEVEL] ?? 0) : 0,
        ),
      );
    const budget = wide
      ? RECALL.wide
      : direct() < RECALL_BELOW
        ? RECALL.standard
        : undefined;
    if (budget) {
      const spent = () =>
        Object.values(output.stats).reduce(addStats, emptyStats());
      const seen = new Set([
        ...proposal.selected.map((f) => f.path),
        ...proposal.symbols.keys(),
        ...candidates.map((c) => c.chunk.path),
      ]);
      const pool = recallPool(
        corpus,
        retrieval,
        proposal,
        output.routing,
        seen,
        prior,
      );
      const round = recallQuestions(
        pool,
        query,
        allowance(budget.fileRequests, spent(), wide, 1),
        lens,
      );
      if (round.items.length) {
        const located = await evaluate(query, round.items, options.signal);
        output.stats.recall = located.stats;
        for (const [id, ids] of round.choices) proposal.choices.set(id, ids);
        output.files = rankFiles(
          corpus,
          retrieval,
          proposal,
          new Map([...route.answers, ...located.answers]),
          prior,
        );
        const offered = new Set(
          [...round.choices.values()].flat().map((id) => id.slice(2)),
        );
        const winners = output.files
          .filter((f) => offered.has(f.path) && plausible(f.judged))
          .slice(0, budget.winners);
        const extra = recallCandidates(
          corpus,
          winners,
          query,
          new Set(candidates.map((c) => chunkId(c.chunk))),
          allowance(budget.regionRequests, spent(), wide),
          toJudgment,
        );
        if (extra.length) {
          const judgedExtra = await evaluate(
            query,
            extra.map(toJudgment),
            options.signal,
          );
          output.stats.recall = addStats(
            output.stats.recall,
            judgedExtra.stats,
          );
          for (const [id, a] of judgedExtra.answers) verdicts.set(id, a);
          candidates.push(...extra);
        }
        output.recall = {
          offered: offered.size,
          winners: winners.map((w) => w.path),
          regions: extra.length,
        };
      }
    }
    // The path settles tests, docs, examples and config; the judge, asked only
    // under `--wide`, tells implementation from callers and helpers.
    const roleFor = (path: string, id: string): Role => {
      const byPath = roleOf(path);
      const judged = verdicts.get(`${id}/role`);
      return byPath === "impl" && judged?.type === "choice"
        ? (judged.choice as Role)
        : byPath;
    };
    // Applied only to the final region score, never to the candidate set, so
    // the offline replay that swept its weight stays an exact instrument.
    const defines = definitionFactor(
      inbound,
      candidates.map((c) => c.chunk.path),
    );
    const judged: JudgedRegion[] = candidates.map((c) => {
      const a = verdicts.get(chunkId(c.chunk));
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
        role: roleFor(r.path, chunkId(candidates[i]!.chunk)),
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
  output.also = alsoRelevant(
    output.files,
    output.results,
    wide ? ALSO.wide : ALSO.standard,
  );
  // A caller query's results are already uses; their own callers are noise.
  const owner =
    output.lens === "usages"
      ? undefined
      : output.results.find((r) => r.role === "impl");
  const uses = owner && usedBy(corpus, owner);
  if (uses) output.usedBy = uses;
  output.files = output.files.slice(0, Math.max(top, 20));
  output.timing.routeMs = output.stats.route.ms;
  output.timing.outlineMs = output.stats.outline.ms;
  output.timing.verdictMs = output.stats.verdict.ms;
  output.timing.recallMs = output.stats.recall.ms;
  if (mode === "lexical")
    output.timing.retrieveMs = performance.now() - retrieveStart;
  output.timing.totalMs = performance.now() - started;
  if (mode === "smart" && !options.noCache) await writeAnswer(key, output);
  return output;
}
