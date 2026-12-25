import { createHash } from "node:crypto";
import {
  providerOf,
  type Answer,
  type JudgeRequest,
  type JudgeState,
  type ModelPin,
  type PreparedPhysicalRequest,
  type PreparedRequest,
  type ProviderCodec,
  type ProviderId,
  type Question,
  type TokenUsage,
} from "../judge.ts";
import { jev } from "./jev.ts";
import { gemini } from "./gemini.ts";
import { luna } from "./luna.ts";
import { nace } from "./nace.ts";

type Fields = Record<string, unknown>;
type Rates = Partial<Record<string, number>>;
type PrepareOptions = { calibratedBytesPerToken?: Rates };

export interface WireFormat {
  provider: ProviderId;
  models: readonly ModelPin[];
  endpoint: string;
  contextLimit: number;
  maxQuestions?: number;
  named?: boolean;
  encodeState(state: JudgeState): object;
  encodeQuestion(question: Question, name: string): object;
  headers?(combined: number, longest: number): Record<string, string>;
  checkResponse?(raw: Fields): void;
  normalizeAnswer?(answer: Fields): Fields;
  usage(fields: Fields): { [K in keyof TokenUsage]: unknown };
}

export function requestHash(
  provider: ProviderId,
  endpoint: string,
  model: ModelPin,
  headers: Readonly<Record<string, string>>,
  bodyJson: string,
): string {
  const sortedHeaders = Object.keys(headers)
    .filter(name => !/auth|api[-_]?key|token|cookie|secret|credential/i.test(name))
    .sort()
    .map(name => [name, headers[name]]);
  return createHash("sha256")
    .update(JSON.stringify([provider, endpoint, model, sortedHeaders, bodyJson]))
    .digest("hex");
}

const defaultRates = new Map([["route", 2.82], ["symbols", 1.85], ["verdict", 3.95]]);

export function estimateTokens(
  bodyBytes: number,
  stage?: string,
  model?: ModelPin,
  calibratedBytesPerToken: Rates = {},
): number {
  const keys = [model && stage && model + ":" + stage, stage, model, "default"];
  const key = keys.find(k => k !== undefined && Object.hasOwn(calibratedBytesPerToken, k));
  const bytesPerToken = key === undefined
    ? defaultRates.get(stage ?? "") ?? 2.8
    : calibratedBytesPerToken[key];
  if (bytesPerToken === undefined || !Number.isFinite(bytesPerToken) || bytesPerToken <= 0) {
    throw new Error("Invalid calibrated bytes per token");
  }
  return Math.ceil(bodyBytes / bytesPerToken);
}

export function upperBoundTokens(bodyBytes: number, questionCount: number): number {
  return Math.ceil(bodyBytes / 1.5) + 256 + questionCount * 8;
}

function requireUnique(keys: string[], label: string) {
  if (new Set(keys).size !== keys.length) throw new Error("Duplicate " + label);
}

function prepare(
  format: WireFormat,
  request: JudgeRequest,
  opts?: PrepareOptions,
): PreparedRequest {
  const { model, state, questions, stage } = request;
  const { provider, endpoint, contextLimit } = format;
  if (!format.models.includes(model)) throw new Error("Unexpected model for " + provider);
  requireUnique(state.units.map(u => u.key), "unit key");
  requireUnique(questions.map(q => q.id), "question ID");
  for (const q of questions) {
    if (q.kind === "choice") requireUnique(q.options.map(o => o.key), "choice key");
  }

  // Meter the escaped fragments we actually send, without re-encoding a large state per question.
  const envelope = JSON.stringify({ model, ...format.encodeState(state) });
  const prefix = envelope.slice(0, -1) + ',"questions":' + (format.named ? "[" : "{");
  const suffix = format.named ? "]}" : "}}";
  const baseBytes = Buffer.byteLength(prefix) + suffix.length;
  const maxQuestions = format.maxQuestions ?? questions.length;
  const pages: PreparedPhysicalRequest[] = [];
  let start = 0;
  while (start < questions.length) {
    const parts: string[] = [];
    const wireToDomain = new Map<string, string>();
    let bodyBytes = baseBytes;
    let bound = 0;
    let longest = 0;
    const end = Math.min(start + maxQuestions, questions.length);
    for (let i = start; i < end; i++) {
      const q = questions[i]!;
      const name = "q" + parts.length;
      const encoded = JSON.stringify(format.encodeQuestion(q, name));
      const part = format.named ? encoded : '"' + name + '":' + encoded;
      const bytes = Buffer.byteLength(part);
      const nextBytes = bodyBytes + bytes + (parts.length ? 1 : 0);
      const nextBound = upperBoundTokens(nextBytes, parts.length + 1);
      // Split only a feasible page: repeating an oversized state cannot make it fit.
      if (parts.length && bound <= contextLimit && nextBound > contextLimit) break;
      parts.push(part);
      wireToDomain.set(name, q.id);
      bodyBytes = nextBytes;
      bound = nextBound;
      longest = Math.max(longest, bytes);
    }

    const bodyJson = prefix + parts.join(",") + suffix;
    const headers = format.headers?.(bound, upperBoundTokens(baseBytes + longest, 1)) ?? {};
    const page: PreparedPhysicalRequest = {
      provider, endpoint, model, headers, bodyJson, bodyBytes, wireToDomain,
      questions: questions.slice(start, start + parts.length),
      estimatedTokens: estimateTokens(bodyBytes, stage, model, opts?.calibratedBytesPerToken),
      upperBoundTokens: bound,
      requestHash: requestHash(provider, endpoint, model, headers, bodyJson),
    };
    if (bound > contextLimit) {
      page.infeasibleReason = model + " exceeds " + contextLimit + " input tokens";
    }
    pages.push(page);
    start += parts.length;
  }

  const infeasibleReason = pages.find(page => page.infeasibleReason)?.infeasibleReason;
  return {
    model, provider, pages,
    totalBytes: pages.reduce((n, page) => n + page.bodyBytes, 0),
    totalEstimatedTokens: pages.reduce((n, page) => n + page.estimatedTokens, 0),
    totalUpperBoundTokens: pages.reduce((n, page) => n + page.upperBoundTokens, 0),
    ...(infeasibleReason && { infeasibleReason }),
  };
}

function object(value: unknown, label: string): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected " + label + " object");
  }
  return value as Fields;
}

function inRange(value: unknown, label: string, max = 1): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    throw new Error("Invalid " + label);
  }
  return value;
}

function probabilities(raw: unknown, keys: string[], name: string): number[] {
  const values = object(raw, name + " probabilities");
  if (Object.keys(values).length !== keys.length) {
    throw new Error("Wrong probability count for " + name);
  }
  const numbers = keys.map(key => {
    if (!Object.hasOwn(values, key)) throw new Error("Missing probability for " + name);
    return inRange(values[key], name + " probability");
  });
  const sum = numbers.reduce((n, p) => n + p, 0);
  if (sum < 0.95 || sum > 1.05) throw new Error("Invalid probability sum for " + name);
  return numbers;
}

function decodeAnswer(q: Question, name: string, answer: Fields): Answer {
  if (answer.type !== (q.kind === "yes" ? "noul" : q.kind)) {
    throw new Error("Wrong answer type for " + name);
  }
  if (q.kind === "yes") {
    return { kind: "yes", p: inRange(answer.noul, name + " probability") };
  }
  const confidence = inRange(answer.confidence, name + " confidence");
  if (q.kind === "choice") {
    const keys = q.options.map(o => o.key);
    const key = answer.choice;
    if (typeof key !== "string" || !keys.includes(key)) throw new Error("Unknown choice for " + name);
    const values = probabilities(answer.probabilities, keys, name);
    const p = Object.fromEntries(keys.map((option, i) => [option, values[i]!]));
    return { kind: "choice", key, p, confidence };
  }
  const mean = inRange(answer.score, name + " score", q.levels.length - 1);
  const p = probabilities(answer.probabilities, q.levels.map((_, i) => String(i)), name);
  return { kind: "score", mean, p, confidence };
}

function tokens(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Invalid token usage: " + label);
  }
  return value;
}

function namedAnswers(raw: unknown): Fields {
  if (!Array.isArray(raw)) throw new Error("Expected named answers array");
  const byName: Fields = Object.create(null);
  for (const item of raw) {
    const answer = object(item, "answer");
    const { name } = answer;
    if (typeof name !== "string" || Object.hasOwn(byName, name)) {
      throw new Error("Missing or duplicate answer name");
    }
    byName[name] = answer;
  }
  return byName;
}

function decode(format: WireFormat, page: PreparedPhysicalRequest, rawBody: unknown) {
  if (page.provider !== format.provider || !format.models.includes(page.model)) {
    throw new Error("Mismatched provider page");
  }
  const raw = object(rawBody, "response");
  format.checkResponse?.(raw);
  const byName = format.named ? namedAnswers(raw.answers) : object(raw.answers, "answers");
  if (Object.keys(byName).length !== page.questions.length) throw new Error("Wrong answer count");
  const answers = new Map<string, Answer>();
  for (const [i, q] of page.questions.entries()) {
    const name = "q" + i;
    if (!Object.hasOwn(byName, name) || page.wireToDomain.get(name) !== q.id) {
      throw new Error("Missing or mismatched answer for " + name);
    }
    const answer = object(byName[name], name);
    answers.set(q.id, decodeAnswer(q, name, format.normalizeAnswer?.(answer) ?? answer));
  }
  const counts = format.usage(object(raw.usage, "usage"));
  const usage: TokenUsage = {
    inputTokens: tokens(counts.inputTokens, "input"),
    outputTokens: tokens(counts.outputTokens, "output"),
  };
  if (counts.cachedTokens !== undefined) usage.cachedTokens = tokens(counts.cachedTokens, "cached");
  if (counts.cacheWriteTokens !== undefined) {
    usage.cacheWriteTokens = tokens(counts.cacheWriteTokens, "cache write");
  }
  if ((usage.cachedTokens ?? 0) + (usage.cacheWriteTokens ?? 0) > usage.inputTokens) {
    throw new Error("Cache token usage exceeds input tokens");
  }
  return { answers, usage, reportedModel: typeof raw.model === "string" ? raw.model : "unknown" };
}

function codec(format: WireFormat) {
  return {
    provider: format.provider,
    models: format.models,
    prepare: (request, opts?: PrepareOptions) => prepare(format, request, opts),
    decode: (page, rawBody) => decode(format, page, rawBody),
  } satisfies ProviderCodec;
}

const codecs = {
  typesafe: codec(jev),
  gemini: codec(gemini),
  openai: codec(luna),
  nace: codec(nace),
} satisfies Record<ProviderId, ProviderCodec>;

export function getCodec(model: ModelPin) {
  const selected = codecs[providerOf(model)];
  if (!selected) throw new Error("Unsupported decision model");
  return selected;
}

export function prepareRequest(request: JudgeRequest, opts?: PrepareOptions): PreparedRequest {
  return getCodec(request.model).prepare(request, opts);
}

export function decodeResponse(page: PreparedPhysicalRequest, rawBody: unknown) {
  return getCodec(page.model).decode(page, rawBody);
}
