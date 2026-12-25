/**
 * Canonical judge domain types and port shared by the pure policy core,
 * provider codecs, live transport, cost model, and offline simulator.
 */

export type ProviderId = "typesafe" | "gemini" | "openai" | "nace";

export type ModelPin =
  | "jev-1.13.0"
  | "jev-1.14.0"
  | "jev-1.16.0"
  | "gemini-decision-2"
  | "gpt-6-luna"
  | "drex-max-v2.5";

export interface StateUnit {
  /** Short, stable ASCII key referenced inside question instructions (e.g. "u0"). */
  key: string;
  /** Compact serialized text shown to the model for this unit. */
  text: string;
  /** Optional local metadata kept out of paid payloads (e.g. file path or chunkId). */
  unitId?: string;
}

export interface JudgeState {
  query: string;
  /** Instructions shared by every question, billed once instead of per question. */
  task?: string;
  units: readonly StateUnit[];
  /**
   * When true, the serialized unit map is formatted query-independently first so
   * prefix-caching providers (OpenAI `gpt-6-luna`) can reuse it across queries.
   */
  cacheablePrefix?: boolean;
  /** Stable cache partition key (<= 64 chars) when `cacheablePrefix` is enabled. */
  cacheKey?: string;
}

export type Question = {
  /** Domain question identifier (never relied on as visible to the model). */
  id: string;
  /** Full instructions referencing shared state unit keys explicitly. */
  instructions: string;
} & (
  | { kind: "yes" }
  | {
      kind: "choice";
      options: readonly { key: string; text: string }[];
    }
  | {
      kind: "score";
      levels: readonly string[];
    }
);

export interface JudgeRequest {
  model: ModelPin;
  state: JudgeState;
  questions: readonly Question[];
  /** Optional tag for diagnostic attribution (e.g. "route", "verdict", "escalate"). */
  stage?: string;
  /** Optional preregistered repeat draw index (0 = default/cached, >=1 = fresh draw). */
  sampleId?: number;
}

export type Answer =
  | { kind: "yes"; p: number; confidence?: number }
  | {
      kind: "choice";
      key: string;
      p: Readonly<Record<string, number>>;
      confidence: number;
    }
  | {
      kind: "score";
      mean: number;
      p: readonly number[];
      confidence: number;
    };

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
}

export interface PreparedPhysicalRequest {
  provider: ProviderId;
  endpoint: string;
  model: ModelPin;
  /** Semantic non-secret headers (e.g. TypeSafe-Danger-Zone-Long-Context). */
  headers: Readonly<Record<string, string>>;
  /** Exact UTF-8 JSON body serialized once and hashed/metered/sent verbatim. */
  bodyJson: string;
  bodyBytes: number;
  /** Mapping from wire question id/name back to domain Question.id. */
  wireToDomain: ReadonlyMap<string, string>;
  /** Original questions in this physical page, keyed by domain id. */
  questions: readonly Question[];
  /** Estimated input tokens using calibrated bytes-per-token model. */
  estimatedTokens: number;
  /** Conservative upper-bound tokens enforced pre-send against hard caps. */
  upperBoundTokens: number;
  /** Content-addressed SHA-256 hash of (provider, endpoint, model, headers, bodyJson). */
  requestHash: string;
  /** Whether the request exceeds hard model/context limits and cannot be sent. */
  infeasibleReason?: string;
}

export interface PreparedRequest {
  model: ModelPin;
  provider: ProviderId;
  pages: readonly PreparedPhysicalRequest[];
  totalBytes: number;
  totalEstimatedTokens: number;
  totalUpperBoundTokens: number;
  infeasibleReason?: string;
}

export interface RequestReceipt {
  requestHash: string;
  provider: ProviderId;
  endpoint: string;
  requestedModel: ModelPin;
  /** Provider-reported model string, or "unknown" when provider omits it. */
  reportedModel: string;
  stage?: string;
  sampleId: number;
  cacheHit: boolean;
  bodyBytes: number;
  estimatedTokens: number;
  upperBoundTokens: number;
  questionCount: number;
  usage: TokenUsage;
  /** Exact billed USD computed from reported usage and pinned model rates. */
  costUsd: number;
  /** Live HTTP latency in ms (0 when served from local request cache). */
  latencyMs: number;
  /** True when the request used long-context mode/pricing tier. */
  longContext: boolean;
}

export interface JudgeResponse {
  answers: ReadonlyMap<string, Answer>;
  receipts: readonly RequestReceipt[];
}

export type JudgePort = (
  request: JudgeRequest,
  signal?: AbortSignal,
) => Promise<JudgeResponse>;

export interface ProviderCodec {
  readonly provider: ProviderId;
  readonly models: readonly ModelPin[];
  prepare(request: JudgeRequest): PreparedRequest;
  decode(
    page: PreparedPhysicalRequest,
    rawBody: unknown,
  ): {
    answers: Map<string, Answer>;
    usage: TokenUsage;
    reportedModel: string;
  };
}

export function providerOf(model: ModelPin): ProviderId {
  switch (model) {
    case "jev-1.13.0":
    case "jev-1.14.0":
    case "jev-1.16.0":
      return "typesafe";
    case "gemini-decision-2":
      return "gemini";
    case "gpt-6-luna":
      return "openai";
    case "drex-max-v2.5":
      return "nace";
  }
}

export interface ModelPricing {
  inputPerMillionUsd: number;
  cachedReadPerMillionUsd?: number;
  cacheWritePerMillionUsd?: number;
  longContextThresholdTokens?: number;
  longContextMultiplier?: number;
}

export const MODEL_PRICING: Readonly<Record<ModelPin, ModelPricing>> = {
  "jev-1.13.0": { inputPerMillionUsd: 0.042 },
  "jev-1.14.0": { inputPerMillionUsd: 0.042 },
  // Standard rate; the $0.021 launch promotion ends 2026-12-31.
  "jev-1.16.0": { inputPerMillionUsd: 0.042 },
  "gemini-decision-2": { inputPerMillionUsd: 0.1 },
  "drex-max-v2.5": { inputPerMillionUsd: 0.035 },
  "gpt-6-luna": {
    inputPerMillionUsd: 0.1,
    cachedReadPerMillionUsd: 0.01,
    cacheWritePerMillionUsd: 0.125,
    longContextThresholdTokens: 272_000,
    longContextMultiplier: 2,
  },
};

export function computeUsageCostUsd(model: ModelPin, usage: TokenUsage): number {
  const pricing = MODEL_PRICING[model];
  const I = usage.inputTokens;
  const R = usage.cachedTokens ?? 0;
  const W = usage.cacheWriteTokens ?? 0;
  if (!Number.isFinite(I) || I < 0 || R < 0 || W < 0 || R + W > I) {
    throw new Error(
      `Invalid token usage for ${model}: input=${I}, cached=${R}, write=${W}`,
    );
  }
  const mult =
    pricing.longContextThresholdTokens !== undefined &&
    I > pricing.longContextThresholdTokens
      ? (pricing.longContextMultiplier ?? 1)
      : 1;
  const uncached = I - R - W;
  const readRate = pricing.cachedReadPerMillionUsd ?? pricing.inputPerMillionUsd;
  const writeRate = pricing.cacheWritePerMillionUsd ?? pricing.inputPerMillionUsd;
  return (
    (mult *
      (uncached * pricing.inputPerMillionUsd +
        R * readRate +
        W * writeRate)) /
    1_000_000
  );
}
