import type { JudgeState } from "../judge.ts";
import type { WireFormat } from "./index.ts";
import { keyedQuestion } from "./jev.ts";

export function unitText({ units }: JudgeState): string {
  return units.map(u => "[" + u.key + "]\n" + u.text + "\n\n").join("");
}

export const gemini: WireFormat = {
  provider: "gemini",
  models: ["gemini-decision-2"],
  endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
  contextLimit: 262_144,
  maxQuestions: 1_000,
  encodeState(state) {
    const task = state.task ? "Task: " + state.task + "\n" : "";
    return { input: "Query: " + state.query + "\n" + task + "\n" + unitText(state) };
  },
  encodeQuestion: keyedQuestion,
  checkResponse({ prompt_feedback }) {
    if (prompt_feedback == null) return;
    if (typeof prompt_feedback !== "object" || Array.isArray(prompt_feedback)) {
      throw new Error("Invalid Gemini prompt_feedback");
    }
    if ("block_reason" in prompt_feedback && prompt_feedback.block_reason != null) {
      throw new Error("Gemini prompt blocked (prompt_feedback.block_reason)");
    }
  },
  normalizeAnswer(answer) {
    if (answer.type === "score" && Array.isArray(answer.probabilities)) {
      return { ...answer, probabilities: { ...answer.probabilities } };
    }
    return answer;
  },
  usage({ total_input_tokens, total_output_tokens }) {
    return { inputTokens: total_input_tokens, outputTokens: total_output_tokens ?? 0 };
  },
};
