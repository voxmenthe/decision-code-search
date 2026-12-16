/**
 * Shared evaluation types for the frozen query registry, scoring, and
 * confirmation lock. One-way dependency: `eval -> src`, never `src -> eval`.
 */

export type Split = "dev" | "confirm" | "stress";

export type Stratum =
  | "regression"
  | "csj-misses"
  | "agent-tasks"
  | "wording-mismatch"
  | "scale"
  | "negative";

export interface GoldRegion {
  path: string;
  /** 1-based inclusive start line. */
  start: number;
  /** 1-based inclusive end line. */
  end: number;
  symbol?: string;
}

export type GoldSpec =
  | {
      kind: "positive";
      /** Alternative owner file paths (any matching file counts for file hit@k). */
      files: readonly string[];
      /** Required owner files for multi-file completeness metrics (subset of files). */
      requiredFiles?: readonly string[];
      /** Acceptable extra files (diagnostic precision only, never gold). */
      acceptableFiles?: readonly string[];
      /** Raw original selectors (dir prefixes, `re:` regexes, or unmatched legacy entries) for audit. */
      rawSelectors?: readonly string[];
      /** Unmatched legacy selectors preserved for diagnostics (e.g. hq12 `mlx/quantized.cpp`). */
      unmatchedSelectors?: readonly string[];
      /** Labeled implementation regions; empty means file-only (excluded from region metrics). */
      regions: readonly GoldRegion[];
    }
  | {
      kind: "negative";
      /** Verification metadata showing how absence was checked across the pinned tree. */
      absenceEvidence?: string;
    };

export interface RegistryQuery {
  id: string;
  repo: string;
  commit: string;
  query: string;
  split: Split;
  stratum: Stratum;
  /** Source file / dataset provenance, e.g. "csj/queries.json" or "new/dev-wording.json". */
  origin: string;
  /** Optional fix-commit family tag so correlated phrasings are tracked honestly. */
  family?: string;
  /** Optional preregistered subsystem subdirectory when baseline csj requires `-d`. */
  csjSubdir?: string;
  /** SHA-256 of raw file bytes for every concrete credited positive file (empty `{}` for negatives). */
  sourceHashes: Readonly<Record<string, string>>;
  gold: GoldSpec;
}

export interface Registry {
  version: number;
  scoringVersion: string;
  frozenAt: string;
  /** SHA-256 over canonicalized pins, splits, labels, and scoringVersion. */
  digest: string;
  counts: {
    total: number;
    bySplit: Record<Split, number>;
    byStratum: Record<Stratum, number>;
  };
  queries: readonly RegistryQuery[];
}

export interface RankedSpan {
  path: string;
  start: number;
  end: number;
  score: number;
  role?: string;
}

export interface SearchRunRecord {
  queryId: string;
  repeat: number;
  arm: string;
  results: readonly RankedSpan[];
  absent: boolean;
  answerExists?: number;
  costUsd: number;
  inputTokens: number;
  requests: number;
  wallMs: number;
  error?: string;
}

export interface ScoredQueryRun {
  queryId: string;
  stratum: Stratum;
  repo: string;
  repeat: number;
  isNegative: boolean;
  hasRegions: boolean;
  fileHit1: boolean | null;
  fileHit3: boolean | null;
  fileMrr: number | null;
  requiredRecall: number | null;
  regionHit1: boolean | null;
  regionHit3: boolean | null;
  regionRecall10: number | null;
  regionHitsCount: number;
  regionTotalCount: number;
  absentFlagged: boolean;
  costUsd: number;
  inputTokens: number;
  requests: number;
  wallMs: number;
  error?: string;
}

export interface AggregateMetrics {
  queries: number;
  positiveQueries: number;
  regionQueries: number;
  negativeQueries: number;
  errors: number;
  fileHit1: { hits: number; total: number; rate: number };
  fileHit3: { hits: number; total: number; rate: number };
  fileMrr: number;
  regionHit1: { hits: number; total: number; rate: number };
  regionHit3: { hits: number; total: number; rate: number };
  regionRecall10: { hits: number; total: number; rate: number };
  absenceFlagged: { hits: number; total: number; rate: number };
  falseAbsence: { hits: number; total: number; rate: number };
  meanCostUsd: number;
  meanInputTokens: number;
  meanRequests: number;
  medianWallMs: number;
  p90WallMs: number;
}
