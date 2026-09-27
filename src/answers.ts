/**
 * Local answer cache.
 *
 * An agent that asks the same question twice in one session should pay for it
 * once. The key carries everything that can change an answer: the index
 * fingerprint (so any edit to any indexed file invalidates it), the model, the
 * tool version, and the request itself. Nothing can go stale without the key
 * changing, so there is no expiry — only a bound on how many answers are kept.
 */
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { cacheDirectory } from "./index.ts";
import { emptyStats, type SearchOutput } from "./types.ts";

/** Answers retained before the least recently written are dropped. */
const KEEP = 512;

export interface AnswerKey {
  fingerprint: string;
  model: string;
  version: string;
  query: string;
  mode: string;
  top: number;
  candidates: number;
  wide: boolean;
}

function answerPath(key: AnswerKey): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        key.fingerprint,
        key.model,
        key.version,
        key.query.replace(/\s+/g, " ").trim(),
        key.mode,
        key.top,
        key.candidates,
        key.wide,
      ]),
    )
    .digest("hex");
  return path.join(cacheDirectory(), "answers", `${digest}.json`);
}

/** The stored answer, or undefined when there is none or it cannot be read. */
export async function readAnswer(
  key: AnswerKey,
): Promise<SearchOutput | undefined> {
  let text: string;
  try {
    text = await fs.readFile(answerPath(key), "utf8");
  } catch {
    return undefined;
  }
  try {
    const output = JSON.parse(text) as SearchOutput;
    // A cached answer cost nothing now, whatever it cost when it was written.
    output.stats = {
      route: emptyStats(),
      outline: emptyStats(),
      verdict: emptyStats(),
      recall: emptyStats(),
    };
    output.answerCacheHit = true;
    return output;
  } catch (error) {
    process.stderr.write(
      `csj: unreadable cached answer; recomputing: ${(error as Error).message}\n`,
    );
    return undefined;
  }
}

export async function writeAnswer(
  key: AnswerKey,
  output: SearchOutput,
): Promise<void> {
  const file = answerPath(key);
  const { timing: _timing, stats: _stats, ...stored } = output;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(temporary, JSON.stringify(stored), { mode: 0o600 });
    await fs.rename(temporary, file);
    await prune(path.dirname(file));
  } catch (error) {
    process.stderr.write(
      `csj: answer cache write failed: ${(error as Error).message}\n`,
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
