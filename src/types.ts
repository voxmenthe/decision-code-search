import type { ArtifactKind, Role } from "./artifacts.ts";
import type { SkippedFile } from "./walk.ts";
import type { Lens } from "./propose.ts";
import type { UsedBy } from "./usage.ts";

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
/** Two stages' usage as one, for a stage that asks more than once. */
export function addStats(a: Stats, b: Stats): Stats {
  const stateBytes = { ...a.stateBytes };
  for (const [group, bytes] of Object.entries(b.stateBytes))
    stateBytes[group] = (stateBytes[group] ?? 0) + bytes;
  const models = [...new Set([...(a.models ?? []), ...(b.models ?? [])])];
  return {
    ms: a.ms + b.ms,
    requests: a.requests + b.requests,
    questions: a.questions + b.questions,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    stateBytes,
    ...(models.length ? { models } : {}),
  };
}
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
  role: Role;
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
    skippedSource: number;
  };
  /** Paths of the largest unindexed files, source first, at most 50. */
  skipped: string[];
  /**
   * Files the judge found plausible that have no region in `results`. Costs no
   * request: it reads file judgments the search already paid for.
   */
  also: string[];
  timing: {
    indexMs: number;
    retrieveMs: number;
    routeMs: number;
    outlineMs: number;
    verdictMs: number;
    recallMs: number;
    totalMs: number;
  };
  stats: { route: Stats; outline: Stats; verdict: Stats; recall: Stats };
  /** Present when `--wide` asked for recall over budget. */
  wide?: boolean;
  /** What the questions looked for; see `Lens` in `propose.ts`. */
  lens?: Lens;
  /** Where the top implementation result is used; see `usage.ts`. */
  usedBy?: UsedBy;
  /** Present when the recall round ran; see `recall.ts`. */
  recall?: {
    /** Unseen files offered to the file question. */
    offered: number;
    /** Files whose regions were judged. */
    winners: string[];
    regions: number;
  };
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
