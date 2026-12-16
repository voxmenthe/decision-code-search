import { randomUUID } from "node:crypto";
import {
  appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  computeUsageCostUsd,
  MODEL_PRICING,
  providerOf,
  type JudgePort,
  type ModelPin,
  type TokenUsage,
} from "../../src/judge.ts";
import {
  createLiveJudgePort,
  type GetCodec,
  type PhysicalExchange,
  type ResolveKey,
  type TransportOptions,
} from "../../src/requests.ts";
import { EVAL_DIR, WORK_DIR } from "./paths.ts";
import type { Split } from "./types.ts";

export interface LedgerCap {
  maxInputTokens: number;
  maxCostUsd: number;
  maxRequestTokens: number;
  allowedModels: ModelPin[];
  allowedSplits: Split[];
}

export class BudgetExceededError extends Error {
  override name = "BudgetExceededError";
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const validModel = (m: string) => typeof m === "string" && Object.hasOwn(MODEL_PRICING, m);
const validSplit = (s: string) => ["dev", "confirm", "stress"].includes(s);

export function parseLedgerCaps(markdown: string): Record<string, LedgerCap> {
  const blocks = [...markdown.matchAll(/^```json ledger-caps[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)];
  if (blocks.length !== 1) throw new Error("Expected one fenced JSON ledger-caps block");
  const caps = JSON.parse(blocks[0]![1]!) as Record<string, LedgerCap>;
  if (!caps || typeof caps !== "object" || Array.isArray(caps))
    throw new Error("Invalid ledger-caps mapping");
  for (const [id, c] of Object.entries(caps)) {
    if (!id || !c || !count(c.maxInputTokens) || !count(c.maxRequestTokens) ||
        !Number.isFinite(c.maxCostUsd) || c.maxCostUsd < 0 ||
        !Array.isArray(c.allowedModels) || !c.allowedModels.every(validModel) ||
        !Array.isArray(c.allowedSplits) || !c.allowedSplits.every(validSplit))
      throw new Error(`Invalid ledger caps for ${id}`);
  }
  return caps;
}

interface BudgetOptions {
  batchId: string;
  split: Split;
  workDir?: string;
  ledgerPath?: string;
  /** Explicit operator-authorized retry IDs for prior failed (`unknown`) draws; never automatic. */
  retryFailedIds?: ReadonlySet<string>;
}

interface Reservation {
  type: "reserve";
  id: string;
  batchId: string;
  split: Split;
  model: ModelPin;
  upperBoundTokens: number;
  costUsd: number;
  sampleId: number;
  requestHash?: string;
  bodyBytes?: number;
  queryId?: string;
}

type Entry = Reservation | {
  type: "settle";
  id: string;
  batchId: string;
  usage: TokenUsage;
  costUsd: number;
  reportedModel?: string;
  latencyMs?: number;
} | {
  type: "unknown";
  id: string;
  batchId: string;
};

type Result = Awaited<ReturnType<PhysicalExchange>>;
type Cached = Pick<Result, "rawBody" | "usage" | "reportedModel" | "latencyMs"> & {
  recordedAt: string;
};
const inFlight = new Map<string, Promise<Result>>();
let childQueue = Promise.resolve();

export type CsjModel = Extract<ModelPin, `jev-${string}`>;
interface ChildSlice {
  id: string;
  maxRequestTokens: number;
  maxTotalTokens: number;
}

// All pinned rates are whole nanodollars per token. Sum without float drift.
const nanos = (usd: number) => Math.round(usd * 1e9);
function boundCost(model: ModelPin, tokens: number): number {
  const price = MODEL_PRICING[model];
  return computeUsageCostUsd(model, {
    inputTokens: tokens,
    outputTokens: 0,
    cacheWriteTokens: (price.cacheWritePerMillionUsd ?? 0) > price.inputPerMillionUsd
      ? tokens : 0,
  });
}

function validUsage(u: TokenUsage) {
  return u && count(u.inputTokens) && count(u.outputTokens) &&
    (u.cachedTokens === undefined || count(u.cachedTokens)) &&
    (u.cacheWriteTokens === undefined || count(u.cacheWriteTokens));
}

const drawId = (hash: string, sample: number) => `${hash}.s${sample}`;

/** One paid writer per work directory. No await between admission and durable append. */
export class BudgetGuard {
  readonly workDir: string;
  readonly split: Split;
  readonly #batchId: string;
  readonly #cap: LedgerCap;
  readonly #journal: string;
  readonly #retryFailedIds: ReadonlySet<string>;
  readonly #claims = new Map<string, Reservation | "settled" | "unknown">();
  readonly #totals = new Map<string, { tokens: number; nanos: number }>();
  #bytes = 0;

  constructor({ ledgerPath, workDir = WORK_DIR, batchId, split, retryFailedIds }: BudgetOptions) {
    const caps = parseLedgerCaps(readFileSync(ledgerPath ?? path.join(EVAL_DIR, "LEDGER.md"), "utf8"));
    if (!Object.hasOwn(caps, batchId))
      throw new BudgetExceededError(`Missing ledger batch: ${batchId}`);
    this.#cap = caps[batchId]!;
    if (!this.#cap.allowedSplits.includes(split))
      throw new BudgetExceededError(`Split ${split} not allowed in ${batchId}`);
    this.#batchId = batchId;
    this.#retryFailedIds = retryFailedIds ?? new Set();
    this.split = split;
    this.workDir = path.resolve(workDir);
    this.#journal = path.join(this.workDir, "spend.jsonl");
    mkdirSync(this.workDir, { recursive: true });
    this.#refresh();
  }

  #apply(row: Entry) {
    const { batchId, id } = row;
    const claim = this.#claims.get(id);
    const total = this.#totals.get(batchId) ?? { tokens: 0, nanos: 0 };
    if (typeof id !== "string" || !id || typeof batchId !== "string" || !batchId)
      throw new Error("Invalid spend journal identity");
    if (row.type === "reserve") {
      const baseId = row.requestHash !== undefined ? drawId(row.requestHash, row.sampleId) : undefined;
      const validRetryId = baseId !== undefined && (id === baseId || new RegExp(`^${baseId}\\.r[1-9]\\d*$`).test(id));
      if (claim || !validModel(row.model) || !validSplit(row.split) ||
          !count(row.upperBoundTokens) || !count(row.sampleId) ||
          row.costUsd !== boundCost(row.model, row.upperBoundTokens) ||
          (baseId !== undefined && !validRetryId))
        throw new Error(`Invalid or duplicate reservation: ${id}`);
      this.#claims.set(id, row);
      total.tokens += row.upperBoundTokens;
      total.nanos += nanos(row.costUsd);
      this.#totals.set(batchId, total);
      return;
    }
    if (!claim || claim === "settled" || claim === "unknown" || claim.batchId !== batchId)
      throw new Error(`Unmatched journal entry: ${id}`);
    if (row.type === "unknown") {
      this.#claims.set(id, "unknown");
      return; // Still charged; never silently settled by a retry's cache replay.
    }
    if (row.type !== "settle" || !validUsage(row.usage) ||
        row.costUsd !== computeUsageCostUsd(claim.model, row.usage))
      throw new Error(`Invalid settlement: ${id}`);
    total.tokens += row.usage.inputTokens - claim.upperBoundTokens;
    total.nanos += nanos(row.costUsd) - nanos(claim.costUsd);
    this.#claims.set(id, "settled");
  }

  // Another port in the coordinator may have advanced the same journal.
  #refresh() {
    const size = statSync(this.#journal, { throwIfNoEntry: false })?.size ?? 0;
    if (size === this.#bytes) return;
    if (size < this.#bytes) throw new Error("Spend journal was truncated");
    const data = readFileSync(this.#journal, "utf8");
    if (!data.endsWith("\n")) throw new Error("Incomplete spend journal record");
    this.#claims.clear();
    this.#totals.clear();
    for (const line of data.trimEnd().split("\n")) {
      const row = JSON.parse(line);
      if (row.version !== 1) throw new Error("Unsupported spend journal version");
      this.#apply(row);
    }
    this.#bytes = size;
  }

  #append(row: Entry) {
    this.#refresh();
    const line = JSON.stringify({ version: 1, at: new Date().toISOString(), ...row }) + "\n";
    appendFileSync(this.#journal, line, { flush: true });
    this.#apply(row);
    this.#bytes += Buffer.byteLength(line);
  }

  #remaining(model: ModelPin) {
    if (!this.#cap.allowedModels.includes(model))
      throw new BudgetExceededError(`Model ${model} not allowed in ${this.#batchId}`);
    this.#refresh();
    const total = this.#totals.get(this.#batchId);
    const limit = this.#cap.maxCostUsd * 1e9;
    return {
      tokens: this.#cap.maxInputTokens - (total?.tokens ?? 0),
      // Scaling an exact decimal cap can land one floating-point step below it.
      nanos: Math.floor(limit + limit * Number.EPSILON) - (total?.nanos ?? 0),
    };
  }

  #reserve(row: Reservation) {
    const left = this.#remaining(row.model);
    if (!count(row.upperBoundTokens) || row.upperBoundTokens === 0 ||
        (row.requestHash && row.upperBoundTokens > this.#cap.maxRequestTokens) ||
        row.upperBoundTokens > left.tokens || nanos(row.costUsd) > left.nanos)
      throw new BudgetExceededError(`Exceeds request or batch cap in ${row.batchId}: ${row.id}`);
    if (this.#claims.has(row.id))
      throw new BudgetExceededError(`Already reserved or paid; refusing resend: ${row.id}`);
    this.#append(row);
  }

  #settle(row: Reservation, usage: TokenUsage, reportedModel?: string, latencyMs?: number) {
    const costUsd = computeUsageCostUsd(row.model, usage);
    this.#append({ type: "settle", batchId: row.batchId, id: row.id,
      usage, costUsd, reportedModel, latencyMs });
    if (usage.inputTokens > row.upperBoundTokens || nanos(costUsd) > nanos(row.costUsd))
      throw new BudgetExceededError(`Actual usage exceeded reservation for ${row.id}`);
  }

  withCsjBudget<T>(
    model: CsjModel,
    queryId: string,
    sampleId: number,
    run: (slice: ChildSlice) => Promise<{ usage: TokenUsage; value: T }>,
    signal?: AbortSignal,
  ): Promise<T> {
    const task = childQueue.then(async () => {
      signal?.throwIfAborted();
      if (!count(sampleId)) throw new Error("Invalid csj repeat");
      if (providerOf(model) !== "typesafe") throw new Error("csj requires a Jev model");
      const left = this.#remaining(model);
      const perToken = nanos(boundCost(model, 1));
      // Bound a single csj child so one transient 503 cannot lock the entire batch budget.
      const MAX_CSJ_CHILD_TOKENS = 250_000;
      const maxTotalTokens = Math.min(left.tokens, Math.floor(left.nanos / perToken), MAX_CSJ_CHILD_TOKENS);
      const { maxRequestTokens } = this.#cap;
      if (maxTotalTokens <= 0 || maxRequestTokens === 0)
        throw new BudgetExceededError(`No csj budget left in ${this.#batchId}`);
      const id = `csj-${randomUUID()}`;
      const row: Reservation = {
        type: "reserve", id, batchId: this.#batchId, split: this.split, model,
        queryId, sampleId, upperBoundTokens: maxTotalTokens, costUsd: boundCost(model, maxTotalTokens),
      };
      this.#reserve(row);
      let outcome;
      try {
        outcome = await run({ id, maxTotalTokens, maxRequestTokens });
        if (!validUsage(outcome.usage)) throw new Error("Invalid csj usage");
      } catch (error) {
        this.#append({ type: "unknown", id, batchId: row.batchId });
        throw error;
      }
      this.#settle(row, outcome.usage);
      return outcome.value;
    });
    childQueue = task.then(() => {}, () => {});
    return task;
  }

  readonly exchange: PhysicalExchange = async (page, { sampleId, send, replay }) => {
    const { requestHash, model, upperBoundTokens, bodyBytes } = page;
    if (!/^[a-zA-Z0-9_-]+$/.test(requestHash)) throw new Error("Invalid request hash");
    const id = drawId(requestHash, sampleId);
    const dir = path.join(this.workDir, "cache", "requests");
    const file = path.join(dir, id + ".json");
    this.#remaining(model);
    const active = inFlight.get(file);
    if (active) return replay((await active).rawBody);
    if (statSync(file, { throwIfNoEntry: false })) {
      const cached = JSON.parse(readFileSync(file, "utf8")) as Cached;
      const hit = replay(cached.rawBody);
      if (!validUsage(cached.usage) || cached.reportedModel !== hit.reportedModel ||
          !Number.isFinite(cached.latencyMs) || !Number.isFinite(Date.parse(cached.recordedAt)) ||
          cached.usage.inputTokens !== hit.usage.inputTokens ||
          cached.usage.outputTokens !== hit.usage.outputTokens ||
          cached.usage.cachedTokens !== hit.usage.cachedTokens ||
          cached.usage.cacheWriteTokens !== hit.usage.cacheWriteTokens)
        throw new Error(`Corrupt request cache: ${id}`);
      const claim = this.#claims.get(id);
      if (claim && claim !== "settled" && claim !== "unknown")
        this.#settle(claim, hit.usage, hit.reportedModel, cached.latencyMs);
      return hit;
    }

    let reserveId = id;
    if (this.#claims.get(id) === "unknown" && this.#retryFailedIds.has(id)) {
      let n = 1;
      while (this.#claims.has(`${id}.r${n}`)) n++;
      reserveId = `${id}.r${n}`;
    }
    const row: Reservation = {
      type: "reserve", id: reserveId, batchId: this.#batchId, split: this.split, model, sampleId,
      requestHash, bodyBytes, upperBoundTokens, costUsd: boundCost(model, upperBoundTokens),
    };
    // FIFO microtasks serialize admission, not the HTTP wait. Publish the flight first.
    const pending = Promise.resolve().then(async () => {
      let reserved = false;
      let result: Result;
      try {
        result = await send(() => {
          this.#reserve(row);
          reserved = true;
        });
        if (!validUsage(result.usage)) throw new Error("Invalid token usage");
      } catch (error) {
        if (reserved) this.#append({ type: "unknown", id: reserveId, batchId: row.batchId });
        throw error;
      }
      const { rawBody, reportedModel, usage, latencyMs } = result;
      // Settle BEFORE caching so a budget overrun is accounted for and throws
      // without being published as a reusable cache hit on restart.
      this.#settle(row, usage, reportedModel, latencyMs);
      const cached: Cached = { rawBody, reportedModel, usage, latencyMs,
        recordedAt: new Date().toISOString() };
      mkdirSync(dir, { recursive: true });
      writeFileSync(file + ".tmp", JSON.stringify(cached), { flush: true });
      renameSync(file + ".tmp", file);
      return result;
    });
    inFlight.set(file, pending);
    try {
      return await pending;
    } finally {
      inFlight.delete(file);
    }
  };
}

export function createManagedJudgePort(
  opts: BudgetOptions & Omit<TransportOptions, "exchange"> & {
    getCodec: GetCodec;
    resolveKey: ResolveKey;
  },
): JudgePort {
  const guard = new BudgetGuard(opts);
  return createLiveJudgePort(opts.getCodec, opts.resolveKey, {
    maxConcurrency: opts.maxConcurrency,
    timeoutMs: opts.timeoutMs,
    fetchImpl: opts.fetchImpl,
    exchange: guard.exchange,
  });
}
