import type { ArtifactKind } from "./artifacts.ts";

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
export interface Stats {
  ms: number;
  requests: number;
  questions: number;
  inputTokens: number;
  outputTokens: number;
  /** Wire bytes per judgment group; see `stateBytes` in `jev.ts`. */
  stateBytes: Record<string, number>;
  models?: string[];
}
export const emptyStats = (): Stats => ({
  ms: 0,
  requests: 0,
  questions: 0,
  inputTokens: 0,
  outputTokens: 0,
  stateBytes: {},
});
export interface RankedFile {
  path: string;
  score: number;
  semantic: number;
  retrieval: number;
  sources: string[];
  /** Raw judgment behind `semantic`, kept so calibration can be redecided offline. */
  judged?: { file: number; none: number };
}
export interface Candidate {
  chunk: Chunk;
  score: number;
  sources: string[];
}
export interface Result {
  path: string;
  start: number;
  end: number;
  headline: string;
  score: number;
  relevance: number;
  confidence: number;
  sources: string[];
}
/** A judged region in localize order, before result ranking and capping. */
export interface JudgedRegion {
  path: string;
  start: number;
  end: number;
  relevance: number;
  confidence: number;
  /** The judge's probability that this region is direct evidence. */
  direct: number;
  score: number;
  sources: string[];
}
export interface SearchOutput {
  query: string;
  root: string;
  mode: string;
  results: Result[];
  candidates: JudgedRegion[];
  files: RankedFile[];
  counts: {
    files: number;
    chunks: number;
    routed: number;
    menus: number;
    conditionalMenus: number;
    candidates: number;
    skippedLarge: number;
    skippedBudget: number;
  };
  timing: {
    indexMs: number;
    retrieveMs: number;
    routeMs: number;
    outlineMs: number;
    verdictMs: number;
    totalMs: number;
  };
  stats: { route: Stats; outline: Stats; verdict: Stats };
  cacheHit: boolean;
  /** Present only when this answer was served from the local answer cache. */
  answerCacheHit?: boolean;
  evidence?: "strong" | "partial" | "weak" | "lexical";
  /** The kind of artifact Jev read the query as asking for. */
  /** What the routing request judged the query asks for. */
  kind?: ArtifactKind;
  /** The kind the ranking and the verdict rubric acted on. */
  kindApplied?: ArtifactKind;
  /** Highest `direct` probability among judged regions; see `search.ts`. */
  answerExists?: number;
  /** Routing found no plausible owner: every group deferred, no menu peak. */
  absent?: boolean;
  routing?: {
    path: string;
    state: "focus" | "explore" | "defer";
    represented: number;
    total: number;
  }[];
}
