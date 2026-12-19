/**
 * End-to-end `dcs` search driver:
 *   loadIndex + optional sgrep -> shortlist -> pure PolicyCore -> answer cache.
 *
 * The exact same `runPolicy` loop runs here (with a live JudgePort) and inside
 * the offline evaluation simulator (with a recorded JudgePort).
 */
import { createHash } from "node:crypto";
import { roleOf } from "./corpus/artifacts.ts";
import { headlineOf } from "./corpus/chunk.ts";
import { loadIndex } from "./corpus/index.ts";
import { retrieve } from "./corpus/retrieve.ts";
import type { JudgePort, RequestReceipt } from "./judge.ts";
import { readCachedAnswer, writeCachedAnswer, type AnswerCacheKey } from "./answers.ts";
import {
  presetDesign,
  runPolicy,
  type DesignConfig,
  type PolicyOutput,
  type PolicyResult,
  type PRESET_DESIGNS,
} from "./policy.ts";
import { resolveApiKey } from "./providers/env.ts";
import { getCodec } from "./providers/index.ts";
import { createLiveJudgePort } from "./requests.ts";
import { filterSgrepHits, runSgrepRoot } from "./sgrep.ts";
import { buildShortlist } from "./shortlist.ts";

export const VERSION = "0.2.2";

export interface SearchTiming {
  indexMs: number;
  shortlistMs: number;
  policyMs: number;
  totalMs: number;
}

export interface SearchResult {
  query: string;
  root: string;
  mode: "smart" | "lexical";
  designId: string;
  results: PolicyResult[];
  also: string[];
  usedBy?: PolicyOutput["usedBy"];
  kind?: PolicyOutput["kind"];
  kindApplied?: PolicyOutput["kindApplied"];
  answerExists: number;
  absent: boolean;
  escalated: boolean;
  indexCacheHit: boolean;
  answerCacheHit: boolean;
  counts: {
    files: number;
    chunks: number;
    skippedLarge: number;
    skippedBudget: number;
    skippedSource: number;
    skippedProse: number;
  };
  skipped: string[];
  receipts: readonly RequestReceipt[];
  costUsd: number;
  inputTokens: number;
  requests: number;
  timing: SearchTiming;
}

export interface SearchOptions {
  root: string;
  mode?: "smart" | "lexical";
  design?: DesignConfig | keyof typeof PRESET_DESIGNS;
  top?: number;
  noCache?: boolean;
  fresh?: boolean;
  sgrepCacheDir?: string;
  judge?: JudgePort;
  signal?: AbortSignal;
}

function resolveDesign(
  design?: DesignConfig | keyof typeof PRESET_DESIGNS,
  top?: number,
): DesignConfig {
  const base =
    typeof design === "string"
      ? presetDesign(design)
      : (design ?? presetDesign("default"));
  if (top === undefined || top === base.scoring.top) return base;
  return { ...base, scoring: { ...base.scoring, top } };
}

function designDigest(design: DesignConfig): string {
  return createHash("sha256").update(JSON.stringify(design)).digest("hex").slice(0, 16);
}

async function loadSearchInputs(
  query: string,
  options: SearchOptions,
  design: DesignConfig,
  top: number,
) {
  const mode = options.mode ?? "smart";
  const needsSgrep = mode === "smart" && design.shortlist.channel !== "lexical";
  const sgrepAbort = needsSgrep ? new AbortController() : undefined;
  const abortSgrep = () => sgrepAbort?.abort();
  if (sgrepAbort) options.signal?.addEventListener("abort", abortSgrep, { once: true });
  const started = performance.now();
  try {
    const sgrepPromise = sgrepAbort
      ? runSgrepRoot(options.root, query, {
          cacheDir: options.sgrepCacheDir,
          noCache: options.noCache,
          signal: sgrepAbort.signal,
        })
      : undefined;
    // It can reject before the index is ready, or after a cache hit skips the await.
    sgrepPromise?.catch(() => {});

    const indexStart = performance.now();
    const loaded = await loadIndex(options.root, options.noCache ?? false);
    const indexMs = performance.now() - indexStart;
    options.signal?.throwIfAborted();
    const cacheKey: AnswerCacheKey = {
      fingerprint: loaded.fingerprint,
      version: VERSION,
      designDigest: designDigest(design),
      query,
      mode,
      top,
    };
    if (mode === "smart" && !options.fresh && !options.noCache) {
      const stored = await readCachedAnswer(cacheKey);
      options.signal?.throwIfAborted();
      if (stored) {
        const { corpus, cacheHit } = loaded;
        stored.indexCacheHit = cacheHit;
        stored.skipped = corpus.skipped.map((s) => s.path);
        stored.counts = {
          files: corpus.files.length,
          chunks: corpus.chunks.length,
          skippedLarge: corpus.skippedLarge,
          skippedBudget: corpus.skippedBudget,
          skippedSource: corpus.skippedSource,
          skippedProse: corpus.skippedProse,
        };
        stored.timing = { indexMs, shortlistMs: 0, policyMs: 0, totalMs: performance.now() - started };
        return { stored };
      }
    }
    const retrieval = retrieve(loaded.index, query);
    const sgrepResult = sgrepPromise
      ? filterSgrepHits(loaded.corpus, await sgrepPromise)
      : undefined;
    return { ...loaded, retrieval, sgrepResult, cacheKey, indexMs, started };
  } finally {
    if (sgrepAbort) {
      options.signal?.removeEventListener("abort", abortSgrep);
      sgrepAbort.abort();
    }
  }
}

export async function search(
  query: string,
  options: SearchOptions,
): Promise<SearchResult> {
  if (!query.trim() || query.length > 2000)
    throw new Error("Query must contain 1–2000 characters.");
  const top = options.top ?? 10;
  if (!Number.isInteger(top) || top < 1 || top > 100)
    throw new Error("top must be an integer from 1 to 100");
  options.signal?.throwIfAborted();

  const design = resolveDesign(options.design, top);
  const inputs = await loadSearchInputs(query, options, design, top);
  if (inputs.stored) return inputs.stored;
  const { corpus, index, cacheHit, fingerprint, inbound, retrieval, sgrepResult, cacheKey, indexMs, started } = inputs;
  options.signal?.throwIfAborted();

  if (cacheKey.mode === "lexical") {
    const results: PolicyResult[] = retrieval.codeHits.slice(0, top).map((h) => {
      const c = index.chunkById.get(h.id)!;
      return {
        path: c.path,
        start: c.start,
        end: c.end,
        score: h.score,
        relevance: 0,
        direct: 0,
        headline: headlineOf(c.text),
        role: roleOf(c.path),
        sources: ["lexical"],
        text: c.text,
      };
    });
    const shortlistMs = performance.now() - started - indexMs;
    return {
      query,
      root: corpus.root,
      mode: "lexical",
      designId: "lexical",
      results,
      also: [],
      answerExists: 0,
      absent: false,
      escalated: false,
      indexCacheHit: cacheHit,
      answerCacheHit: false,
      counts: {
        files: corpus.files.length,
        chunks: corpus.chunks.length,
        skippedLarge: corpus.skippedLarge,
        skippedBudget: corpus.skippedBudget,
        skippedSource: corpus.skippedSource,
        skippedProse: corpus.skippedProse,
      },
      skipped: corpus.skipped.map((s) => s.path),
      receipts: [],
      costUsd: 0,
      inputTokens: 0,
      requests: 0,
      timing: {
        indexMs,
        shortlistMs,
        policyMs: 0,
        totalMs: performance.now() - started,
      },
    };
  }

  const shortlistK = design.escalation?.enabled && design.escalation.strategy === "wide-cards"
    ? Math.max(design.shortlist.k, (design.route?.maxFiles ?? 0) + design.escalation.maxFiles)
    : design.shortlist.k;
  const shortlist = buildShortlist({
    corpus,
    index,
    retrieval,
    sgrepHits: sgrepResult?.hits ?? [],
    channel: design.shortlist.channel,
    k: shortlistK,
  });
  const policyStart = performance.now();
  const shortlistMs = policyStart - started - indexMs;
  const judge =
    options.judge ??
    createLiveJudgePort(getCodec, (provider) => resolveApiKey(provider));
  const { output, receipts } = await runPolicy(
    design,
    query,
    {
      corpus,
      retrieval,
      shortlistFiles: shortlist.files,
      shortlistSpans: shortlist.spans,
      allSgrepSpans: sgrepResult?.hits,
      inbound,
      repoCacheKey: `dcs-${fingerprint.slice(0, 16)}`,
    },
    judge,
    options.signal,
  );
  const policyMs = performance.now() - policyStart;

  const costUsd = receipts.reduce((sum, r) => sum + r.costUsd, 0);
  const inputTokens = receipts.reduce((sum, r) => sum + r.usage.inputTokens, 0);
  const result: SearchResult = {
    query,
    root: corpus.root,
    mode: "smart",
    designId: design.id,
    results: output.results,
    also: output.also,
    usedBy: output.usedBy,
    kind: output.kind,
    kindApplied: output.kindApplied,
    answerExists: output.answerExists,
    absent: output.absent,
    escalated: output.escalated,
    indexCacheHit: cacheHit,
    answerCacheHit: false,
    counts: {
      files: corpus.files.length,
      chunks: corpus.chunks.length,
      skippedLarge: corpus.skippedLarge,
      skippedBudget: corpus.skippedBudget,
      skippedSource: corpus.skippedSource,
      skippedProse: corpus.skippedProse,
    },
    skipped: corpus.skipped.map((s) => s.path),
    receipts,
    costUsd,
    inputTokens,
    requests: receipts.length,
    timing: {
      indexMs,
      shortlistMs,
      policyMs,
      totalMs: performance.now() - started,
    },
  };
  if (!options.noCache) await writeCachedAnswer(cacheKey, result);
  return result;
}
