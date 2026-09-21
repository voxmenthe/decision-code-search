import {
  TypeSafeClient,
  type Question,
  type Questions,
} from "@typesafe-ai/sdk";
import { emptyStats, type Stats } from "./types.ts";

export type Answer =
  | {
      type: "choice";
      choice: string;
      probabilities: Record<string, number>;
      confidence: number;
    }
  | {
      type: "score";
      score: number;
      probabilities: Record<string, number>;
      confidence: number;
    }
  | { type: "noul"; noul: number };
export interface Judgment {
  id: string;
  context: string;
  question: Question;
  additional?: Record<string, Question>;
}
export interface Evaluation {
  answers: Map<string, Answer>;
  stats: Stats;
}

/** Pinned so a model release cannot silently move the measurements. */
export const DEFAULT_MODEL = "jev-1.13.0";

/**
 * Judgment groups, named by the id prefix that produces them. Token cost is
 * only actionable when it is attributed to the group that can be cut.
 */
function groupOf(id: string): string {
  if (id.startsWith("m:")) return "m:";
  if (id.startsWith("file:")) return "file:";
  if (id.startsWith("s:")) return "s:";
  if (id === "kind") return "kind";
  return "region";
}

/**
 * Wire bytes each judgment group contributes to one request, excluding the
 * shared envelope (`query`, `model`, object punctuation between entries).
 */
export function stateBytes(
  query: string,
  batch: readonly Judgment[],
): Record<string, number> {
  const { state, questions } = requestBody(query, batch);
  const entry = (key: string, value: unknown): number =>
    Buffer.byteLength(JSON.stringify({ [key]: value })) - 2;
  const out: Record<string, number> = {};
  batch.forEach((item, i) => {
    const group = groupOf(item.id);
    let bytes = 0;
    const card = state.cards[`c${i}`];
    if (card !== undefined) bytes += entry(`c${i}`, card);
    for (const [key, question] of Object.entries(questions))
      if (key === `q${i}` || key.startsWith(`q${i}_`))
        bytes += entry(key, question);
    out[group] = (out[group] ?? 0) + bytes;
  });
  return out;
}

export function packJudgments(
  items: readonly Judgment[],
  maxBytes = 48_000,
  query = "",
): Judgment[][] {
  const batches: Judgment[][] = [];
  let batch: Judgment[] = [];
  const size = (items: Judgment[]): number =>
    Buffer.byteLength(JSON.stringify(requestBody(query, items)));
  for (const item of items) {
    if (size([item]) > maxBytes)
      throw new Error(`Classification item exceeds request budget: ${item.id}`);
    if (size([...batch, item]) > maxBytes && batch.length) {
      batches.push(batch);
      batch = [];
    }
    batch.push(item);
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function requestBody(query: string, batch: readonly Judgment[]) {
  const cards: Record<string, string> = {},
    questions: Questions = {};
  batch.forEach((item, i) => {
    if (item.context) cards[`c${i}`] = item.context;
    questions[`q${i}`] = {
      ...item.question,
      instructions: String(item.question.instructions).replaceAll(
        "$CARD",
        `cards.c${i}`,
      ),
    };
    for (const [name, question] of Object.entries(item.additional ?? {}))
      questions[`q${i}_${name}`] = {
        ...question,
        instructions: String(question.instructions).replaceAll(
          "$CARD",
          `cards.c${i}`,
        ),
      };
  });
  return {
    state: { query, cards },
    questions,
    model: process.env.CSJ_MODEL || DEFAULT_MODEL,
  };
}

function validateAnswer(answer: Answer | undefined, item: Judgment): Answer {
  if (!answer || answer.type !== item.question.type)
    throw new Error(`Invalid Jev answer for ${item.id}: missing or wrong type`);
  if (
    answer.type === "score" &&
    (!Number.isFinite(answer.score) ||
      answer.score < 0 ||
      (item.question.type === "score" &&
        answer.score > item.question.criteria.length - 1))
  )
    throw new Error(`Invalid Jev score for ${item.id}`);
  // The absence signal reads level probabilities, so a score without them is
  // an incomplete answer rather than a usable one.
  if (answer.type === "score" && item.question.type === "score") {
    if (!answer.probabilities || typeof answer.probabilities !== "object")
      throw new Error(`Missing Jev probabilities for ${item.id}`);
    for (let level = 0; level < item.question.criteria.length; level++) {
      const p = answer.probabilities[String(level)];
      if (p === undefined || !Number.isFinite(p) || p < 0 || p > 1)
        throw new Error(`Invalid Jev probability for ${item.id}/${level}`);
    }
  }
  if (
    answer.type === "noul" &&
    (!Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1)
  )
    throw new Error(`Invalid Jev probability for ${item.id}`);
  if (
    answer.type !== "noul" &&
    (!Number.isFinite(answer.confidence) ||
      answer.confidence < 0 ||
      answer.confidence > 1)
  )
    throw new Error(`Invalid Jev confidence for ${item.id}`);
  if (answer.type === "choice") {
    const criteria =
      item.question.type === "choice" ? item.question.criteria : {};
    if (!Object.hasOwn(criteria, answer.choice))
      throw new Error(`Unknown Jev choice for ${item.id}`);
    if (!answer.probabilities || typeof answer.probabilities !== "object")
      throw new Error(`Missing Jev probabilities for ${item.id}`);
    for (const key of Object.keys(criteria)) {
      const p = answer.probabilities[key];
      if (p === undefined || !Number.isFinite(p) || p < 0 || p > 1)
        throw new Error(`Invalid Jev probability for ${item.id}/${key}`);
    }
  }
  return answer;
}

export async function evaluate(
  query: string,
  items: readonly Judgment[],
  signal?: AbortSignal,
): Promise<Evaluation> {
  const stats = emptyStats();
  const started = performance.now();
  if (!items.length) return { answers: new Map(), stats };
  if (!process.env.TYPESAFE_API_KEY)
    throw new Error(
      "TYPESAFE_API_KEY is not set. Use --mode lexical for offline search.",
    );
  const client = new TypeSafeClient({
    timeout: 15_000,
    retry: { maxRetries: 0 },
  });
  const batches = packJudgments(items, 48_000, query);
  const controller = new AbortController();
  const abortSignal = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal;
  const answers = new Map<string, Answer>();
  let next = 0;
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(4, batches.length) }, async () => {
      while (next < batches.length) {
        abortSignal.throwIfAborted();
        const batch = batches[next++]!;
        const body = requestBody(query, batch);
        try {
          stats.requests++;
          const response = await client.systemOne(body, {
            signal: abortSignal,
          });
          if (
            !Number.isInteger(response.usage?.input_tokens) ||
            response.usage.input_tokens < 0 ||
            !Number.isInteger(response.usage?.output_tokens) ||
            response.usage.output_tokens < 0
          )
            throw new Error("Invalid Jev token usage");
          stats.questions += Object.keys(body.questions).length;
          for (const [group, bytes] of Object.entries(
            stateBytes(query, batch),
          ))
            stats.stateBytes[group] = (stats.stateBytes[group] ?? 0) + bytes;
          stats.inputTokens += response.usage.input_tokens;
          stats.outputTokens += response.usage.output_tokens;
          stats.models = [
            ...new Set([...(stats.models ?? []), response.model]),
          ];
          batch.forEach((item, i) => {
            answers.set(
              item.id,
              validateAnswer(response.answers[`q${i}`] as Answer, item),
            );
            for (const [name, question] of Object.entries(
              item.additional ?? {},
            )) {
              const id = `${item.id}/${name}`;
              answers.set(
                id,
                validateAnswer(response.answers[`q${i}_${name}`] as Answer, {
                  ...item,
                  id,
                  question,
                }),
              );
            }
          });
        } catch (error) {
          controller.abort(error);
          throw error;
        }
      }
    }),
  );
  const failed = settled.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
  stats.ms = performance.now() - started;
  return { answers, stats };
}
