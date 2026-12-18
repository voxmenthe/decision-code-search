import type { WireFormat } from "./index.ts";
import { unitText } from "./gemini.ts";

function distribution(raw: unknown, type: "score" | "choice"): unknown {
  if (!Array.isArray(raw)) return raw;
  const byValue: Record<string, unknown> = Object.create(null);
  for (const entry of raw) {
    const value: unknown = entry?.value;
    if (type === "choice" ? typeof value !== "string" : !Number.isInteger(value)) {
      throw new Error("Invalid Luna probability value");
    }
    const key = String(value);
    if (Object.hasOwn(byValue, key)) throw new Error("Duplicate Luna probability value");
    byValue[key] = entry.probability;
  }
  return byValue;
}

export const luna: WireFormat = {
  provider: "openai",
  models: ["gpt-6-luna"],
  endpoint: "https://api.openai.com/v1/decisions",
  contextLimit: 922_000,
  maxQuestions: 400,
  named: true,
  encodeState(state) {
    if (state.task) throw new Error("The Luna codec does not send a shared task");
    const query = "Query: " + state.query;
    const units = unitText(state);
    if (state.cacheablePrefix) {
      return {
        input: [
          {
            type: "input_text",
            text: units,
            prompt_cache_breakpoint: { mode: "explicit" },
          },
          { type: "input_text", text: query },
        ],
        prompt_cache_options: { mode: "explicit" },
        ...(state.cacheKey && { prompt_cache_key: state.cacheKey.slice(0, 64) }),
      };
    }
    return {
      input: query + "\n\n" + units,
      ...(state.cacheKey && { prompt_cache_key: state.cacheKey.slice(0, 64) }),
    };
  },
  encodeQuestion(question, name) {
    const { instructions } = question;
    switch (question.kind) {
      case "yes":
        return { type: "predicate", name, instructions };
      case "choice":
        return {
          type: "choice", name, instructions,
          choices: question.options.map(o => ({ value: o.key, description: o.text })),
        };
      case "score":
        if (question.levels.length < 2 || question.levels.length > 10) {
          throw new Error("Luna scores require 2–10 levels");
        }
        return {
          type: "score", name, instructions,
          levels: question.levels.map((description, i) => ({ label: `L${i}`, description })),
        };
    }
  },
  checkResponse({ refusal, answers }) {
    if (refusal != null || (Array.isArray(answers) && answers.some(a => a?.refusal != null))) {
      throw new Error("Luna refusal");
    }
  },
  normalizeAnswer(answer) {
    switch (answer.type) {
      case "predicate":
        return { type: "noul", noul: answer.probability };
      case "choice":
      case "score":
        return {
          ...answer,
          choice: answer.choice ?? answer.selected,
          probabilities: distribution(answer.probabilities, answer.type),
        };
      default:
        throw new Error("Invalid Luna answer type");
    }
  },
  usage(usage) {
    const details = usage.input_tokens_details;
    if (details != null && (typeof details !== "object" || Array.isArray(details))) {
      throw new Error("Invalid Luna input_tokens_details");
    }
    const cache = details as Record<string, unknown> | undefined;
    return {
      inputTokens: usage.input_tokens ?? usage.prompt_tokens,
      outputTokens: usage.output_tokens ?? 0,
      cachedTokens: cache?.cached_tokens ?? usage.cached_tokens,
      cacheWriteTokens: cache?.cache_write_tokens ?? usage.cache_write_tokens,
    };
  },
};
