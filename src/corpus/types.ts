import type { SkippedFile } from "./walk.ts";

export interface Chunk {
  path: string;
  start: number;
  end: number;
  text: string;
}
export const chunkId = (c: Pick<Chunk, "path" | "start" | "end">): string =>
  `${c.path}:${c.start}-${c.end}`;
export const fileOfChunkId = (id: string): string =>
  id.slice(0, id.lastIndexOf(":"));
export interface SymbolDef {
  name: string;
  line: number;
  signature: string;
  owner?: string;
  end?: number;
  bodyStart?: number;
  kind?: "function" | "class";
  doc?: string;
}
export interface IndexedFile {
  path: string;
  mtimeMs: number;
  size: number;
  lines: number;
  summary: string;
  symbols: SymbolDef[];
  docText: string;
  chunks: Chunk[];
  source?: string;
}
export interface Corpus {
  root: string;
  files: IndexedFile[];
  byPath: Map<string, IndexedFile>;
  chunks: Chunk[];
  skippedLarge: number;
  skippedBudget: number;
  /** Largest unindexed files, source first; see `listFiles`. */
  skipped: SkippedFile[];
  skippedSource: number;
  skippedProse: number;
}
export interface Scored {
  id: string;
  score: number;
}
export interface FileRetrieval {
  path: string;
  fused: number;
  code: number;
  doc: number;
  symbol: number;
  pathScore: number;
  prior: number;
}
