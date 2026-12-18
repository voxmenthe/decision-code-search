import type { Question } from "../judge.ts";
import type { WireFormat } from "./index.ts";

export function keyedQuestion(question: Question) {
  const { instructions } = question;
  switch (question.kind) {
    case "yes":
      return { type: "noul", instructions };
    case "choice":
      return {
        type: "choice",
        instructions,
        criteria: Object.fromEntries(question.options.map(o => [o.key, o.text])),
      };
    case "score":
      return { type: "score", instructions, criteria: question.levels };
  }
}

export const jev: WireFormat = {
  provider: "typesafe",
  models: ["jev-1.13.0", "jev-1.14.0", "jev-1.16.0"],
  endpoint: "https://api.typesafe.ai/v1/systemone",
  contextLimit: 262_144,
  encodeState({ query, task, units }) {
    return { state: { query, ...(task && { task }), units: Object.fromEntries(units.map(u => [u.key, u.text])) } };
  },
  encodeQuestion: keyedQuestion,
  headers(combined, longest) {
    const headers: Record<string, string> = {};
    if (combined > 58_000 || longest > 28_000) {
      headers["TypeSafe-Danger-Zone-Long-Context"] = "true";
    }
    return headers;
  },
  usage({ input_tokens, output_tokens }) {
    return { inputTokens: input_tokens, outputTokens: output_tokens };
  },
};
