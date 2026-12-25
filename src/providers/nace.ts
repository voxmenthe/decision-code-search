import type { WireFormat } from "./index.ts";
import { jev, keyedQuestion } from "./jev.ts";

/** Drex speaks Jev's wire format; it has its own endpoint, price and one whole-request token limit. */
export const nace: WireFormat = {
  provider: "nace",
  models: ["drex-max-v2.5"],
  endpoint: "https://console.nace.ai/v1/systemone",
  contextLimit: 262_144,
  maxQuestions: 512,
  encodeState: jev.encodeState,
  encodeQuestion: keyedQuestion,
  usage: jev.usage,
};
