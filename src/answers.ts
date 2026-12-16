/**
 * Product answer cache keyed by index fingerprint, design config digest,
 * model pins, tool version, query, mode, and output options.
 */
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { cacheDirectory } from "./corpus/index.ts";
import type { SearchResult } from "./search.ts";

const KEEP = 512;

export interface AnswerCacheKey {
  fingerprint: string;
  version: string;
  designDigest: string;
  query: string;
  mode: "smart" | "lexical";
  top: number;
}

function answerPath(key: AnswerCacheKey): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        key.fingerprint,
        key.version,
        key.designDigest,
        key.query.replace(/\s+/g, " ").trim(),
        key.mode,
        key.top,
      ]),
    )
    .digest("hex");
  return path.join(cacheDirectory(), "answers", `${digest}.json`);
}

export async function readCachedAnswer(
  key: AnswerCacheKey,
): Promise<SearchResult | undefined> {
  let text: string;
  try {
    text = await fs.readFile(answerPath(key), "utf8");
  } catch {
    return undefined;
  }
  try {
    const output = JSON.parse(text) as SearchResult;
    output.receipts = [];
    output.costUsd = 0;
    output.inputTokens = 0;
    output.requests = 0;
    output.answerCacheHit = true;
    return output;
  } catch (error) {
    process.stderr.write(
      `dcs: unreadable cached answer; recomputing: ${(error as Error).message}\n`,
    );
    return undefined;
  }
}

export async function writeCachedAnswer(
  key: AnswerCacheKey,
  output: SearchResult,
): Promise<void> {
  const file = answerPath(key);
  const { timing: _timing, receipts: _receipts, ...stored } = output;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(temporary, JSON.stringify(stored), { mode: 0o600 });
    await fs.rename(temporary, file);
    await prune(path.dirname(file));
  } catch (error) {
    process.stderr.write(
      `dcs: answer cache write failed: ${(error as Error).message}\n`,
    );
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

async function prune(directory: string): Promise<void> {
  const names = (await fs.readdir(directory)).filter((n) =>
    n.endsWith(".json"),
  );
  if (names.length <= KEEP) return;
  const aged = await Promise.all(
    names.map(async (name) => {
      const full = path.join(directory, name);
      return { full, at: (await fs.stat(full)).mtimeMs };
    }),
  );
  aged.sort((a, b) => a.at - b.at);
  for (const { full } of aged.slice(0, aged.length - KEEP))
    await fs.rm(full, { force: true });
}
