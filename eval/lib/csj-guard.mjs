import { appendFileSync } from "node:fs";

function cap(name) {
  const text = process.env[name];
  if (!text || !/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)))
    throw new Error(`Missing or invalid ${name}`);
  return Number(text);
}

const requestCap = cap("DCS_CSJ_MAX_REQUEST_TOKENS");
const totalCap = cap("DCS_CSJ_MAX_TOTAL_TOKENS");
const logPath = process.env.DCS_CSJ_LOG_PATH;
if (!logPath) throw new Error("Missing DCS_CSJ_LOG_PATH");
appendFileSync(logPath, "");
const log = (row) => appendFileSync(logPath, JSON.stringify(row) + "\n");
const original = globalThis.fetch;
let charged = 0;
let nextId = 0;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "api.typesafe.ai") return original(input, init);

  const request = new Request(input, { ...init, redirect: "error" });
  const bodyBytes = typeof init?.body === "string"
    ? Buffer.byteLength(init.body)
    : (await request.clone().arrayBuffer()).byteLength;
  const upperBoundTokens = bodyBytes + 256;
  const id = ++nextId;
  const started = Date.now();
  const info = { id, started, bodyBytes, upperBoundTokens };
  // csj can issue four requests concurrently. No await between check and charge.
  if (upperBoundTokens > requestCap || charged + upperBoundTokens > totalCap) {
    log({ ...info, type: "denied" });
    throw new Error(`csj token cap exceeded before fetch (${upperBoundTokens} requested)`);
  }
  charged += upperBoundTokens;
  log({ ...info, type: "reserve" });
  let response, body;
  try {
    response = await original(request);
    body = await response.clone().json();
    const n = body?.usage?.input_tokens;
    if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid csj input usage");
  } catch (error) {
    log({ id, type: "unknown", status: response?.status, latencyMs: Date.now() - started });
    throw error;
  }

  const inputTokens = body.usage.input_tokens;
  charged += inputTokens - upperBoundTokens;
  log({
    id, type: "settle", status: response.status, latencyMs: Date.now() - started,
    inputTokens, outputTokens: body.usage.output_tokens, reportedModel: body.model,
  });
  if (inputTokens > upperBoundTokens) throw new Error("csj input exceeded token reservation");
  return response;
};
