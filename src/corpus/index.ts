import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { serialize, deserialize } from "node:v8";
import { indexFileText } from "./cards.ts";
import { computeInbound } from "./inbound.ts";
import { Bm25Index, type Bm25Snapshot } from "./lexical.ts";
import { buildLexicalIndex, type LexicalIndex } from "./retrieve.ts";
import { listFiles, readTextFile } from "./walk.ts";
import { chunkId, type Corpus, type IndexedFile } from "./types.ts";

const VERSION = 1;
interface Snapshot {
  version: number;
  root: string;
  fingerprint: string;
  files: IndexedFile[];
  indexes: Record<"code" | "doc" | "symbol" | "path", Bm25Snapshot>;
  /** File path to inbound reference count; see `inbound.ts`. */
  inbound: Record<string, number>;
}

export function cacheDirectory(): string {
  return (
    process.env.DCS_CACHE_DIR ||
    path.join(
      process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"),
      "dcs",
    )
  );
}

export function cachePath(root: string): string {
  return path.join(
    cacheDirectory(),
    `v${VERSION}-` +
      createHash("sha256").update(root).digest("hex").slice(0, 24) +
      ".bin",
  );
}

export async function loadIndex(
  root: string,
  noCache = false,
): Promise<{
  corpus: Corpus;
  index: LexicalIndex;
  cacheHit: boolean;
  fingerprint: string;
  inbound: Record<string, number>;
}> {
  root = await fs.realpath(root);
  if (!(await fs.stat(root)).isDirectory())
    throw new Error(`Search root is not a directory: ${root}`);
  const listed = await listFiles(root);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify(
        listed.files.map((f) => [f.rel, f.size, f.mtimeMs, f.ctimeMs]),
      ),
    )
    .digest("hex");
  let cached: Snapshot | undefined;
  const filePath = cachePath(root);
  if (!noCache) {
    let buffer: Buffer | undefined;
    try {
      buffer = await fs.readFile(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        process.stderr.write(
          `dcs: cache read failed; rebuilding: ${(error as Error).message}\n`,
        );
    }
    if (buffer) {
      try {
        cached = deserialize(buffer) as Snapshot;
      } catch (error) {
        process.stderr.write(
          `dcs: invalid cache; rebuilding: ${(error as Error).message}\n`,
        );
      }
    }
  }
  const cacheHit =
    !!cached &&
    cached.version === VERSION &&
    cached.root === root &&
    cached.fingerprint === fingerprint;
  const files: IndexedFile[] = [];
  if (cacheHit) files.push(...cached!.files);
  else {
    cached = undefined;
    let next = 0;
    const settled = await Promise.allSettled(
      Array.from({ length: Math.min(32, listed.files.length) }, async () => {
        while (next < listed.files.length) {
          const entry = listed.files[next++]!;
          const text = await readTextFile(entry.abs);
          if (text !== null)
            files.push(
              indexFileText(entry.rel, text, entry.mtimeMs, entry.size),
            );
        }
      }),
    );
    const failed = settled.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    files.sort((a, b) => a.path.localeCompare(b.path));
  }
  const chunks = files.flatMap((f) => f.chunks);
  const corpus: Corpus = {
    root,
    files,
    chunks,
    byPath: new Map(files.map((f) => [f.path, f])),
    skippedLarge: listed.skippedLarge,
    skippedBudget: listed.skippedBudget,
    skipped: listed.skipped,
    skippedSource: listed.skippedSource,
    skippedProse: listed.skippedProse,
  };
  const index: LexicalIndex = cacheHit
    ? {
        code: Bm25Index.restore(cached!.indexes.code),
        doc: Bm25Index.restore(cached!.indexes.doc),
        symbol: Bm25Index.restore(cached!.indexes.symbol),
        path: Bm25Index.restore(cached!.indexes.path),
        chunkById: new Map(chunks.map((c) => [chunkId(c), c])),
      }
    : buildLexicalIndex(corpus);
  // Built with the corpus in memory and cached beside it, so a warm query pays
  // nothing for the signal.
  const inbound =
    cacheHit && cached!.inbound ? cached!.inbound : computeInbound(corpus);
  if (!cacheHit && !noCache) {
    const snapshot: Snapshot = {
      version: VERSION,
      root,
      fingerprint,
      files,
      indexes: {
        code: index.code.snapshot(),
        doc: index.doc.snapshot(),
        symbol: index.symbol.snapshot(),
        path: index.path.snapshot(),
      },
      inbound,
    };
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(temporary, serialize(snapshot), { mode: 0o600 });
      await fs.rename(temporary, filePath);
    } catch (error) {
      process.stderr.write(
        `dcs: cache write failed: ${(error as Error).message}\n`,
      );
    } finally {
      try {
        await fs.rm(temporary, { force: true });
      } catch (error) {
        process.stderr.write(
          `dcs: cache cleanup failed: ${(error as Error).message}\n`,
        );
      }
    }
  }
  return { corpus, index, cacheHit, fingerprint, inbound };
}
