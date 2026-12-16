import {
  computeUsageCostUsd,
  MODEL_PRICING,
  providerOf,
  type Answer,
  type JudgePort,
  type JudgeResponse,
  type ModelPin,
  type PreparedPhysicalRequest,
  type PreparedRequest,
  type ProviderCodec,
  type ProviderId,
  type RequestReceipt,
} from "./judge.ts";

export type GetCodec = (model: ModelPin) => ProviderCodec;
export type ResolveKey = (provider: ProviderId) => string;

type PhysicalResult = ReturnType<ProviderCodec["decode"]> & {
  rawBody: unknown;
  latencyMs: number;
  cacheHit: boolean;
  costUsd: number;
};

/** Replays decode against this caller's bindings, even for shared in-flight draws. */
export type PhysicalExchange = (
  page: PreparedPhysicalRequest,
  exchange: {
    sampleId: number;
    send: (beforeFetch?: () => void) => Promise<PhysicalResult>;
    replay: (rawBody: unknown) => PhysicalResult;
  },
) => Promise<PhysicalResult>;

export interface TransportOptions {
  timeoutMs?: number;
  maxConcurrency?: number;
  fetchImpl?: typeof fetch;
  exchange?: PhysicalExchange;
}

type ExecuteOptions = TransportOptions & {
  apiKey: string;
  signal?: AbortSignal;
  stage?: string;
  sampleId?: number;
};

async function executePage(
  page: PreparedPhysicalRequest,
  codec: ProviderCodec,
  opts: ExecuteOptions,
  sampleId: number,
) {
  const decode = (rawBody: unknown, latencyMs: number, cacheHit: boolean) => {
    const decoded = codec.decode(page, rawBody);
    const costUsd = computeUsageCostUsd(page.model, decoded.usage);
    return { ...decoded, rawBody, latencyMs, cacheHit, costUsd };
  };
  const send = async (beforeFetch?: () => void) => {
    const key = opts.apiKey;
    if (!key?.trim()) throw new Error(`Missing API key for ${page.provider}`);
    const headers = new Headers(page.headers);
    if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    if (page.provider === "gemini") headers.set("x-goog-api-key", key);
    else headers.set("Authorization", `Bearer ${key}`);

    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    signal.throwIfAborted();
    beforeFetch?.();
    const start = performance.now();
    const response = await (opts.fetchImpl ?? fetch)(page.endpoint, {
      method: "POST",
      headers,
      body: page.bodyJson,
      redirect: "error",
      signal,
    });
    const text = await response.text();
    const latencyMs = performance.now() - start;
    if (!response.ok) {
      const detail = text.replaceAll(key, "[redacted]").slice(0, 512);
      throw new Error(`${page.provider} HTTP ${response.status}: ${detail}`);
    }
    const body = JSON.parse(text, (_, value) => {
      if (typeof value === "string" && value.includes(key))
        throw new Error("Provider response echoed a credential");
      return value;
    });
    return decode(body, latencyMs, false);
  };

  opts.signal?.throwIfAborted();
  const result = opts.exchange
    ? await opts.exchange(page, {
        sampleId,
        send,
        replay: (rawBody) => decode(rawBody, 0, true),
      })
    : await send();
  opts.signal?.throwIfAborted();
  const threshold = MODEL_PRICING[page.model].longContextThresholdTokens;
  const receipt: RequestReceipt = {
    requestHash: page.requestHash,
    provider: page.provider,
    endpoint: page.endpoint,
    requestedModel: page.model,
    reportedModel: result.reportedModel,
    stage: opts.stage,
    sampleId,
    cacheHit: result.cacheHit,
    bodyBytes: page.bodyBytes,
    estimatedTokens: page.estimatedTokens,
    upperBoundTokens: page.upperBoundTokens,
    questionCount: page.questions.length,
    usage: result.usage,
    costUsd: result.costUsd,
    latencyMs: result.latencyMs,
    longContext:
      new Headers(page.headers).get("TypeSafe-Danger-Zone-Long-Context") === "true" ||
      (threshold !== undefined && result.usage.inputTokens > threshold),
  };
  return { answers: result.answers, receipt };
}

export async function executePrepared(
  prepared: PreparedRequest,
  codec: ProviderCodec,
  opts: ExecuteOptions,
): Promise<JudgeResponse> {
  const { pages } = prepared;
  const reason = prepared.infeasibleReason ??
    pages.find((p) => p.infeasibleReason !== undefined)?.infeasibleReason;
  if (reason !== undefined) throw new Error(`Infeasible request: ${reason}`);
  const { maxConcurrency = 1, sampleId = 0 } = opts;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 4)
    throw new RangeError("maxConcurrency must be an integer from 1 to 4");
  if (!Number.isSafeInteger(sampleId) || sampleId < 0)
    throw new RangeError("Invalid sampleId");
  if (codec.provider !== prepared.provider || providerOf(prepared.model) !== prepared.provider ||
      pages.some((p) => p.provider !== prepared.provider || p.model !== prepared.model))
    throw new Error("Inconsistent prepared model/provider");

  const answers = new Map<string, Answer>();
  const receipts: RequestReceipt[] = [];
  for (let i = 0; i < pages.length; i += maxConcurrency) {
    // Drain already-paid siblings before failing; don't start another batch.
    const batch = await Promise.allSettled(
      pages.slice(i, i + maxConcurrency).map((p) => executePage(p, codec, opts, sampleId)),
    );
    for (const entry of batch) {
      if (entry.status === "rejected") throw entry.reason;
      receipts.push(entry.value.receipt);
      for (const [id, answer] of entry.value.answers) {
        if (answers.has(id)) throw new Error(`Duplicate answer for ${id}`);
        answers.set(id, answer);
      }
    }
  }
  return { answers, receipts };
}

export function createLiveJudgePort(
  getCodec: GetCodec,
  resolveKey: ResolveKey,
  opts: TransportOptions = {},
): JudgePort {
  return async (request, signal) => {
    const codec = getCodec(request.model);
    const plan = codec.prepare(request);
    if (plan.model !== request.model) throw new Error("Prepared model differs from requested pin");
    return executePrepared(plan, codec, {
      ...opts,
      signal,
      sampleId: request.sampleId,
      stage: request.stage,
      get apiKey() {
        return resolveKey(codec.provider);
      },
    });
  };
}
