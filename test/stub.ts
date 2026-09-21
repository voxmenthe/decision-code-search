import { vi } from "vitest";
import type { Question } from "@typesafe-ai/sdk";

export interface StubRequest {
  query: string;
  cards: Record<string, string>;
  questions: Record<string, Question>;
}
export type Responder = (
  question: Question,
  key: string,
  request: StubRequest,
) => unknown;

/**
 * A valid level distribution whose top level carries `top`. Scores are only
 * accepted with a probability for every rubric level, so tests that care about
 * one level still have to state the rest.
 */
export function levels(count: number, top: number): Record<string, number> {
  const rest = (1 - top) / Math.max(1, count - 1);
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      String(i),
      i === count - 1 ? top : rest,
    ]),
  );
}

function confident(question: Question): unknown {
  if (question.type === "choice") {
    const keys = Object.keys(question.criteria);
    const choice = keys.find((k) => k !== "none") ?? keys[0]!;
    return {
      type: "choice",
      choice,
      confidence: 0.9,
      probabilities: Object.fromEntries(
        keys.map((k) => [k, k === choice ? 0.8 : 0.01]),
      ),
    };
  }
  if (question.type === "score")
    return {
      type: "score",
      score: question.criteria.length - 1,
      confidence: 0.9,
      probabilities: levels(question.criteria.length, 0.9),
    };
  return { type: "noul", noul: 0.9 };
}

/**
 * A Jev provider double. Every question is answered with its strongest option
 * unless `responder` returns an answer for it, so a pipeline test states only
 * the judgments it is actually about.
 */
export function stubJev(responder?: Responder): {
  requests: StubRequest[];
} {
  const requests: StubRequest[] = [];
  vi.stubEnv("TYPESAFE_API_KEY", "test-only");
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const request: StubRequest = {
      query: body.state.query,
      cards: body.state.cards,
      questions: body.questions,
    };
    requests.push(request);
    const answers: Record<string, unknown> = {};
    for (const [key, question] of Object.entries(request.questions))
      answers[key] =
        responder?.(question, key, request) ?? confident(question);
    return new Response(
      JSON.stringify({
        model: "stub",
        answers,
        usage: { input_tokens: 100, output_tokens: 10 },
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  });
  return { requests };
}
