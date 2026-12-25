import {
  KIND_CHOICES, USAGES, corroborated, isKind, roleOf, rubricFor, wantsUsages,
  type ArtifactKind, type Role,
} from "./corpus/artifacts.ts";
import { headlineOf } from "./corpus/chunk.ts";
import { DEFINITION_WEIGHT, definitionFactor } from "./corpus/inbound.ts";
import { pathPrior } from "./corpus/retrieve.ts";
import { chunkId, type Chunk } from "./corpus/types.ts";
import { usedBy, type UsedBy } from "./corpus/usage.ts";
import { isProse, isProseCorpus } from "./corpus/walk.ts";
import type {
  Answer, JudgePort, JudgeRequest, ModelPin, Question, RequestReceipt, StateUnit,
} from "./judge.ts";
import {
  DEFAULT_REGION_SHAPE, definitionMap, formatCompactFileCard, formatPassage, formatDefinitionMapCard, formatProseCard,
  formatRegionCard, formatStaticFileCard, selectCandidateRegions, sourceText, type LocalEvidence, type LocalizedRegion, type RankedFileScore,
} from "./representations.ts";
import type { ShortlistChannel } from "./shortlist.ts";

export type { LocalEvidence, LocalizedRegion, RankedFileScore } from "./representations.ts";

export interface DesignConfig {
  id: string;
  shortlist: { channel: ShortlistChannel; k: number };
  mode: "two-stage" | "one-shot-map";
  route?: {
    model: ModelPin;
    representation: "compact-card" | "static-card" | "def-map";
    questionForm: "yesno" | "choice16";
    maxFiles: number;
    includeKind?: boolean;
    includeExistence?: boolean;
    cacheablePrefix?: boolean;
    /** `full` repeats the whole goal in every yes/no; `shared` states it once in the state. */
    questionText?: "full" | "short" | "shared";
  };
  verdict?: {
    model: ModelPin;
    maxRegions: number;
    topFiles: number;
    questionForm: "score4" | "yesno";
    includeRole?: boolean;
    includeExistence?: boolean;
    regionLines?: number;
    regionChars?: number;
    anchorShortHits?: boolean;
    /** `shared` states the score scale once in the state; each question names only its unit. */
    questionText?: "full" | "shared";
  };
  escalation?: {
    enabled: boolean;
    triggerBelow: number;
    metric: "verdictDirect" | "routeMax";
    model: ModelPin;
    strategy: "wide-cards" | "one-shot-map";
    questionForm?: "yesno" | "choice16";
    maxFiles: number;
    maxRegions?: number;
    cacheablePrefix?: boolean;
    /** Skips the second verdict when no newly routed file reaches this menu probability. */
    verdictFloor?: number;
  };
  /**
   * Second look inside the best files when the best verdict is present but unconvincing: skim passages of
   * their unjudged regions with one comparative question, then judge the picks in full.
   */
  secondLook?: {
    triggerBelow: number; model: ModelPin; topFiles: number; maxSkim: number; maxRegions: number; chars: number;
    /** Judge no pick when the skim's best share is below this: a diffuse menu found nothing. */
    minShare: number;
    /** Judge only picks with at least this share. */
    pickFloor: number;
  };
  /** Prose handling: heading sections as regions and cards; `auto` judges docs as docs when the root is mostly prose. */
  docs?: { sections?: boolean; mode?: "auto" | "off" };
  scoring: {
    definitionWeight: number;
    lexicalBlend: number;
    semanticWeight: number;
    routeWeight: number;
    absenceBelow: number;
    absenceSignal: "verdictDirect" | "yesnoMax" | "existence";
    maxPerFile?: number;
    top: number;
  };
}

interface RankedFile extends RankedFileScore {
  route: number;
  probability: number;
}

interface Candidate extends Pick<Chunk, "path" | "start" | "end"> {
  relevance: number;
  direct: number;
  confidence?: number;
  headline: string;
  role: Role;
  sources: readonly string[];
  score: number;
}

export interface PolicyResult extends Candidate {
  text: string;
}

export interface PolicyOutput {
  results: PolicyResult[];
  files: RankedFile[];
  candidates: Candidate[];
  also: string[];
  usedBy?: Omit<UsedBy, "refs"> & { refs: (UsedBy["refs"][number] & { text: string })[] };
  kind?: ArtifactKind;
  kindApplied: ArtifactKind;
  answerExists: number;
  absent: boolean;
  escalated: boolean;
  routeMax: number;
  verdictDirect: number;
  yesnoMax?: number;
  existence?: number;
}

interface Context {
  design: DesignConfig;
  query: string;
  evidence: LocalEvidence;
  files: RankedFile[];
  candidates: Candidate[];
  kind?: ArtifactKind;
  applied?: ArtifactKind;
  existence?: number;
  yesnoMax?: number;
  escalated: boolean;
  /** The second look has started; it runs at most once. */
  looked?: boolean;
  /** The search root is a documentation corpus: judge answers to the question, not implementations. */
  docs: boolean;
}

export type PolicyState = Context & (
  | { phase: "route" }
  | { phase: "verdict"; regions: LocalizedRegion[] }
  | { phase: "skim"; regions: LocalizedRegion[] }
  | { phase: "map"; definitions: (Pick<Chunk, "path" | "start" | "end"> & { signature: string })[] }
);

export type PolicyStep =
  | { kind: "ask"; stage: string; request: JudgeRequest; state: PolicyState }
  | { kind: "done"; result: PolicyOutput };

const ROLES = {
  impl: "Implements the behavior itself.",
  caller: "Calls, dispatches to or configures it.",
  test: "Tests it.",
  helper: "A helper, type or schema it uses.",
  unrelated: "Unrelated to it.",
};

const DOCS_GOAL = "answers the question or documents the requested topic";
const DOCS_RUBRIC = {
  direct: "directly answers the question or explains the requested topic",
  adjacent: "Only mentions the topic without answering the question",
};

/** Labels for the four verdict levels when the shared task spells each one out. */
const SHORT_LEVELS = ["Unrelated", "Adjacent", "Supporting", "Direct"] as const;

const options = (choices: Record<string, string>) =>
  Object.entries(choices).map(([key, text]) => ({ key, text }));

function ask(
  state: PolicyState, model: ModelPin, units: StateUnit[], questions: Question[],
  includeExistence?: boolean, cacheablePrefix?: boolean, task?: string,
): PolicyStep {
  if (includeExistence) questions = [...questions, {
    id: "existence", kind: "yes",
    instructions: "Does any unit shown directly answer the query?",
  }];
  const stage = state.looked ? (state.phase === "skim" ? "skim" : "second-verdict")
    : !state.escalated ? state.phase : state.phase === "verdict" ? "escalate-verdict" : "escalate";
  const prefix = cacheablePrefix ? { cacheablePrefix, cacheKey: state.evidence.repoCacheKey } : {};
  const request = { stage, model, state: { query: state.query, ...(task && { task }), units, ...prefix }, questions };
  return { kind: "ask", stage, request, state };
}

type Route = NonNullable<DesignConfig["route"]>;

function askMap(ctx: Context, route: Route): PolicyStep {
  const definitions = ctx.evidence.corpus.files.slice(0, route.maxFiles)
    .flatMap((file) => [...definitionMap(file)]);
  if (!definitions.length) return finish(ctx);
  const units = definitions.map((span, i) => ({
    key: `u${i}`, unitId: chunkId(span), text: `${chunkId(span)}: ${span.signature}`,
  }));
  const questions: Question[] = units.map(({ key, unitId }) => ({
    id: `map:${unitId}`, kind: "yes", instructions: `Does ${key} directly answer the query?`,
  }));
  if (route.includeKind) questions.push(kindQuestion());
  return ask({ ...ctx, phase: "map", definitions }, route.model, units, questions,
    route.includeExistence, route.cacheablePrefix);
}

function kindQuestion(): Question {
  return {
    id: "kind", kind: "choice", instructions: "What kind of artifact does the query ask for?",
    options: options(KIND_CHOICES),
  };
}

function routeFiles(ctx: Context, route: Route): PolicyStep {
  const { query, evidence, design } = ctx;
  let files = evidence.shortlistFiles.slice(0, design.shortlist.k).map((f) => f.path);
  if (route.cacheablePrefix) {
    files = evidence.corpus.files.map((f) => f.path);
  } else if (ctx.escalated) {
    const seen = new Set(ctx.files.map((f) => f.path));
    const pool = [...evidence.shortlistFiles, ...evidence.retrieval.files, ...evidence.corpus.files];
    files = [...new Set(pool.map((f) => f.path))].filter((p) => !seen.has(p));
  }
  const units = files.slice(0, route.maxFiles).map((path, i) => {
    const file = evidence.corpus.byPath.get(path);
    if (!file) throw new Error(`Unknown shortlist file: ${path}`);
    const text = route.representation === "def-map" ? formatDefinitionMapCard(file)
      : route.representation === "static-card" || route.cacheablePrefix ? formatStaticFileCard(file)
      : design.docs?.sections && isProse(path) ? formatProseCard(file, query)
      : formatCompactFileCard(file, query);
    return { key: `u${i}`, unitId: path, text };
  });
  if (!units.length) return finish(ctx);
  const questions: Question[] = [];
  if (route.includeKind) questions.push(kindQuestion());
  const goal = ctx.docs ? DOCS_GOAL : wantsUsages(query) ? "calls or uses the requested behavior" :
    "directly implements the query, preferring owners to callers or mentions unless requested";
  if (route.questionForm === "choice16") {
    for (let i = 0; i < units.length; i += 16) {
      const group = units.slice(i, i + 16);
      questions.push({
        id: `choice16:${JSON.stringify(group.map((u) => u.unitId))}`, kind: "choice",
        instructions: `Which of ${group.map((u) => u.key).join(", ")} best ${goal}?`,
        options: [
          { key: "none", text: "None is plausible." },
          ...group.map(({ key }) => ({ key, text: `Unit ${key}` })),
        ],
      });
    }
  } else {
    const text = route.questionText ?? "full";
    const short = wantsUsages(query) ? "call or use the requested behavior" : "implement the query";
    for (const u of units) questions.push({
      id: `route:${u.unitId}`, kind: "yes",
      instructions: text === "full" ? `Is it likely that ${u.key} ${goal}?`
        : text === "short" ? `Does ${u.key} ${short}?` : `Answer the task for ${u.key}.`,
    });
  }
  const task = route.questionForm === "yesno" && route.questionText === "shared"
    ? `For each unit, is it likely that the unit ${goal}?` : undefined;
  return ask({ ...ctx, phase: "route" }, route.model, units, questions,
    route.includeExistence, route.cacheablePrefix, task);
}

function verdict(ctx: Context, files: RankedFile[]): PolicyStep {
  const { design, evidence } = ctx;
  const config = design.verdict;
  if (!config) throw new Error("Two-stage design requires a verdict");
  const maxRegions = (ctx.escalated ? design.escalation?.maxRegions : undefined) ?? config.maxRegions;
  const judged = new Set(ctx.candidates.map(chunkId));
  const topFiles = ctx.escalated ? Math.max(config.topFiles, 6) : config.topFiles;
  const shape = {
    maxLines: config.regionLines ?? DEFAULT_REGION_SHAPE.maxLines,
    maxChars: config.regionChars ?? DEFAULT_REGION_SHAPE.maxChars,
    anchorShortHits: config.anchorShortHits ?? DEFAULT_REGION_SHAPE.anchorShortHits,
  };
  const regions = selectCandidateRegions(evidence.corpus, files, evidence, {
    topFiles, maxRegions: maxRegions + judged.size, shape, prose: design.docs?.sections,
  }).filter((r) => !judged.has(chunkId(r))).slice(0, maxRegions);
  return regions.length ? judgeRegions(ctx, regions) : finish(ctx);
}

/** Skims the unjudged regions of the best-judged files. */
function secondLook(ctx: Context, look: NonNullable<DesignConfig["secondLook"]>): PolicyStep {
  const { evidence, query } = ctx;
  const next: Context = { ...ctx, looked: true };
  const byPath = new Map(ctx.files.map((f) => [f.path, f]));
  const paths = [...new Set([...ctx.candidates].sort((a, b) => b.score - a.score).map((c) => c.path))];
  const files = paths.slice(0, look.topFiles).map((path) => byPath.get(path) ?? { path, score: 0, route: 0, probability: 0 });
  const judged = (r: LocalizedRegion) => ctx.candidates.some((c) =>
    c.path === r.path && Math.min(c.end, r.end) - Math.max(c.start, r.start) + 1 > (r.end - r.start + 1) / 2);
  const regions = selectCandidateRegions(evidence.corpus, files, evidence, {
    topFiles: look.topFiles, maxRegions: look.maxSkim + ctx.candidates.length, prose: ctx.design.docs?.sections,
  }).filter((r) => files.some((f) => f.path === r.path) && !judged(r)).slice(0, look.maxSkim);
  if (regions.length <= look.maxRegions) return regions.length ? judgeRegions(next, regions) : finish(next);
  const named = [...new Set(regions.map((r) => r.path))];
  const tag = (path: string) => String.fromCharCode(65 + named.indexOf(path));
  const units = regions.map((region, i) => ({
    key: `u${i}`, unitId: chunkId(region),
    text: `${tag(region.path)}${region.start}: ${formatPassage(evidence.corpus.byPath.get(region.path)!, query, region, look.chars)}`,
  }));
  return ask({ ...next, phase: "skim", regions }, look.model, units, [{
    id: "skim", kind: "choice", instructions: `Which unit most likely ${ctx.docs ? DOCS_GOAL : "contains the code that answers the query"}?`,
    options: units.map(({ key }) => ({ key, text: key })),
  }], undefined, undefined, `Units are passages led by file letter and line number. ${named.map((p) => `${tag(p)} = ${p}`).join(", ")}.`);
}

function judgeRegions(ctx: Context, regions: LocalizedRegion[]): PolicyStep {
  const { design, query, evidence } = ctx;
  const config = design.verdict!;
  const rubric = ctx.docs ? DOCS_RUBRIC : wantsUsages(query) ? USAGES : rubricFor(ctx.applied ?? "implementation");
  const levels = [
    "Unrelated behavior.", `${rubric.adjacent}.`,
    "Implements a supporting part, helper, or schema.", `Direct evidence: ${rubric.direct}.`,
  ];
  const shared = config.questionText === "shared";
  const task = !shared ? undefined : config.questionForm === "yesno"
    ? `For each unit, does the unit directly answer the query? A direct match ${rubric.direct}.`
    : "For each unit, score how directly it answers the query. Judge executing behavior and any specified " +
      `backend, not names alone. ${levels.map((l, i) => `${SHORT_LEVELS[i]}: ${l}`).join(" ")}`;
  const questions: Question[] = [];
  const units = regions.map((region, i) => {
    const key = `u${i}`, unitId = chunkId(region);
    questions.push(config.questionForm === "yesno" ? {
      id: `yes:${unitId}`, kind: "yes",
      instructions: shared ? `Answer the task for ${key}.`
        : `Does ${key} directly answer the query? A direct match ${rubric.direct}.`,
    } : {
      id: `score4:${unitId}`, kind: "score",
      instructions: shared ? `Score ${key}.`
        : `How directly does ${key} answer the query? Judge executing behavior and any specified backend, not names alone.`,
      levels: shared ? SHORT_LEVELS.map((l) => `${l}.`) : levels,
    });
    if (config.includeRole) questions.push({
      id: `role:${unitId}`, kind: "choice", options: options(ROLES),
      instructions: `What role does ${key} play in the query?`,
    });
    return { key, unitId, text: formatRegionCard(evidence.corpus, region, design.docs?.sections) };
  });
  return ask({ ...ctx, phase: "verdict", regions }, config.model, units, questions, config.includeExistence,
    undefined, task);
}

type Answers = ReadonlyMap<string, Answer>;

function probability(p: number | undefined, id: string): number {
  if (p === undefined || !Number.isFinite(p) || p < 0 || p > 1)
    throw new Error(`Invalid probability: ${id}`);
  return p;
}

function rankFiles(ctx: Context, request: JudgeRequest, answers: Answers): RankedFile[] {
  const { evidence, query, design } = ctx;
  const { routeWeight, lexicalBlend, semanticWeight } = design.scoring;
  const { retrieval } = evidence;
  const shortlist = new Map(evidence.shortlistFiles.map((f) => [f.path, f]));
  const menu = new Map<string, { support: number; p: number }>();
  for (const q of request.questions) {
    if (q.kind !== "choice" || q.id === "kind") continue;
    const answer = answers.get(q.id);
    if (answer?.kind !== "choice") throw new Error(`Missing choice: ${q.id}`);
    const none = probability(answer.p.none, q.id);
    for (const { key } of q.options) {
      if (key === "none") continue;
      const p = probability(answer.p[key], q.id);
      menu.set(key, { support: p + none === 0 ? 0 : p / (p + none), p });
    }
  }
  return request.state.units.map(({ key, unitId }) => {
    const path = unitId!;
    const yes = answers.get(`route:${path}`);
    const choice = menu.get(key);
    const route = yes?.kind === "yes" ? yes.p : choice?.support;
    if (route === undefined) throw new Error(`Unjudged file: ${path}`);
    const lexical = (retrieval.byPath.get(path)?.fused ?? 0) / (retrieval.files[0]?.fused || 1);
    const rank = shortlist.get(path)?.sgrepRank;
    const semantic = rank === undefined ? 0 : 1 / (1 + (rank - 1) / 5);
    const score = (routeWeight * route + lexicalBlend * lexical + semanticWeight * semantic)
      * Math.sqrt(ctx.docs ? 1 : pathPrior(path, query, ctx.applied));
    return { path, score, route, probability: choice?.p ?? route };
  }).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

function mergeFiles(existing: RankedFile[], incoming: RankedFile[]): RankedFile[] {
  const files = new Map(existing.map((f) => [f.path, f]));
  for (const f of incoming) {
    const previous = files.get(f.path);
    if (!previous || previous.score < f.score) files.set(f.path, f);
  }
  return [...files.values()].sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

function finish(ctx: Context): PolicyStep {
  const { design, query, files, evidence, candidates, existence, yesnoMax, escalated } = ctx;
  const { scoring } = design;
  const routeMax = Math.max(0, ...files.map((f) => f.route));
  const verdictDirect = candidates.reduce((peak, r) => Math.max(peak, r.direct), 0);
  const extra = design.escalation;
  if (!escalated && extra?.enabled && { verdictDirect, routeMax }[extra.metric] < extra.triggerBelow) {
    const wide = { ...ctx, escalated: true };
    const route: Route = {
      model: extra.model, questionForm: extra.questionForm ?? "yesno", maxFiles: extra.maxFiles,
      representation: extra.strategy === "one-shot-map" ? "def-map"
        : extra.cacheablePrefix ? "static-card" : "compact-card",
      includeExistence: design.route?.includeExistence || scoring.absenceSignal === "existence",
      cacheablePrefix: extra.cacheablePrefix,
    };
    return extra.strategy === "one-shot-map" ? askMap(wide, route) : routeFiles(wide, route);
  }
  const look = design.secondLook;
  if (look && !ctx.looked && verdictDirect >= scoring.absenceBelow && verdictDirect < look.triggerBelow)
    return secondLook(ctx, look);
  const signal = { verdictDirect, yesnoMax, existence }[scoring.absenceSignal];
  if (signal === undefined && candidates.length)
    throw new Error(`Design lacks ${scoring.absenceSignal} evidence`);
  const answerExists = signal ?? 0;

  // A map may revisit a judged span. Count both direct observations above,
  // but display only the better-ranked observation for each source range.
  const unique = new Map<string, Candidate>();
  for (const r of candidates) {
    const id = chunkId(r);
    const previous = unique.get(id);
    if (!previous || r.score > previous.score) unique.set(id, r);
  }
  // The corpus helper has a fixed weight. Rescale just its normalized bonus.
  const paths = [...new Set(candidates.map((r) => r.path))];
  const factor = definitionFactor(evidence.inbound, paths);
  const ranked = [...unique.values()].map((r) => ({
    ...r, score: r.score * (ctx.docs ? 1 : pathPrior(r.path, query, ctx.applied))
      * (1 + (factor(r.path) - 1) * scoring.definitionWeight / DEFINITION_WEIGHT),
  })).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.start - b.start || a.end - b.end);
  const counts = new Map<string, number>();
  const results: PolicyResult[] = [];
  for (const region of ranked) {
    const n = counts.get(region.path) ?? 0;
    if (n >= (scoring.maxPerFile ?? Infinity)) continue;
    results.push({ ...region, text: sourceText(evidence.corpus, region) });
    counts.set(region.path, n + 1);
    if (results.length === scoring.top) break;
  }
  const also = files.filter((f) => !counts.has(f.path) && f.probability >= 0.2 && f.route >= 0.5)
    .sort((a, b) => b.route - a.route || a.path.localeCompare(b.path)).slice(0, 8).map((f) => f.path);
  const owner = !wantsUsages(query) && results.find((r) => r.role === "impl");
  const uses = owner && usedBy(evidence.corpus, owner);
  const result: PolicyOutput = {
    files, candidates: ranked, results, also, kind: ctx.kind, kindApplied: ctx.applied ?? "implementation",
    routeMax, verdictDirect, yesnoMax, existence, escalated,
    answerExists, absent: answerExists < scoring.absenceBelow,
  };
  if (uses) result.usedBy = {
    ...uses,
    refs: uses.refs.map((ref) => {
      const text = sourceText(evidence.corpus, { path: ref.path, start: ref.line, end: ref.line });
      return { ...ref, text };
    }),
  };
  return { kind: "done", result };
}

function validateDesign({ shortlist, mode, route, verdict, scoring, escalation }: DesignConfig) {
  if (mode === "one-shot-map" && (route?.representation !== "def-map" || route.questionForm !== "yesno"))
    throw new Error("One-shot maps require a def-map yesno route");
  if ((mode === "two-stage" || (escalation?.enabled && escalation.strategy === "wide-cards")) && !verdict)
    throw new Error("Region judging requires a verdict");
  if (scoring.absenceSignal === "existence" && !route?.includeExistence &&
      !(mode === "two-stage" && verdict?.includeExistence))
    throw new Error("Design lacks an existence question");
  if (scoring.absenceSignal === "yesnoMax" && route?.questionForm !== "yesno" && verdict?.questionForm !== "yesno")
    throw new Error("Design lacks a yes/no judgment");
  const budgets = {
    maxFiles: route?.maxFiles, maxRegions: verdict?.maxRegions,
    topFiles: verdict?.topFiles, top: scoring.top, maxPerFile: scoring.maxPerFile,
    ...(escalation?.enabled && { extraFiles: escalation.maxFiles, extraRegions: escalation.maxRegions }),
  };
  if (!Number.isSafeInteger(shortlist.k) || shortlist.k < 0) throw new RangeError("Invalid shortlist k");
  for (const [name, n] of Object.entries(budgets))
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 1))
      throw new RangeError(`Invalid policy budget: ${name}`);
  for (const [name, value] of Object.entries(scoring))
    if (typeof value === "number" && !Number.isFinite(value))
      throw new RangeError(`Invalid scoring value: ${name}`);
}

export function startPolicy(design: DesignConfig, query: string, evidence: LocalEvidence): PolicyStep {
  validateDesign(design);
  const docs = design.docs?.mode === "auto" && isProseCorpus(evidence.corpus.files.map((f) => f.path));
  const ctx: Context = { design, query, evidence, files: [], candidates: [], escalated: false, docs };
  if (design.mode === "one-shot-map") return askMap(ctx, design.route!);
  if (design.route) return routeFiles(ctx, design.route);
  ctx.files = evidence.shortlistFiles.slice(0, design.shortlist.k).map(({ path, rank }) => ({
    path, score: 1 / rank, probability: 0, route: 0,
  }));
  return verdict(ctx, ctx.files);
}

export function advancePolicy(
  step: Extract<PolicyStep, { kind: "ask" }>, answers: Answers,
): PolicyStep {
  const { state, request } = step;
  for (const q of request.questions) {
    const a = answers.get(q.id);
    if (a?.kind !== q.kind) throw new Error(`Missing or wrong answer: ${q.id}`);
    if (a.kind === "yes") probability(a.p, q.id);
    if (a.kind === "score" && (!Number.isFinite(a.mean) || a.mean < 0 || a.mean > 3 || a.p.length !== 4))
      throw new Error(`Invalid score: ${q.id}`);
    if (a.kind === "choice" && q.kind === "choice") {
      if (!q.options.some((o) => o.key === a.key)) throw new Error(`Invalid choice: ${q.id}`);
      probability(a.p[a.key], q.id);
    }
  }
  if (answers.size !== request.questions.length) throw new Error("Unexpected answer count");
  const existence = answers.get("existence");
  const ctx: Context = { ...state };
  if (existence?.kind === "yes")
    ctx.existence = state.escalated ? Math.max(state.existence ?? 0, existence.p) : existence.p;
  const kind = answers.get("kind");
  if (kind?.kind === "choice" && isKind(kind.key)) {
    ctx.kind = kind.key;
    if (kind.p[kind.key]! >= 0.6 && corroborated(kind.key, ctx.query))
      ctx.applied = kind.key;
  }
  if (state.phase === "route") {
    const files = rankFiles(ctx, request, answers);
    ctx.files = ctx.escalated ? mergeFiles(ctx.files, files) : files;
    if (request.questions.some(q => q.id.startsWith("route:")))
      ctx.yesnoMax = Math.max(ctx.yesnoMax ?? 0, ...files.map((f) => f.route));
    const floor = ctx.escalated ? ctx.design.escalation?.verdictFloor ?? 0 : 0;
    if (files.every((f) => f.probability < floor)) return finish(ctx);
    return verdict(ctx, ctx.files);
  }
  if (state.phase === "map") {
    const mapped = [...ctx.candidates];
    const files: RankedFile[] = [];
    for (const { path, start, end, signature } of state.definitions) {
      const id = chunkId({ path, start, end });
      const answer = answers.get(`map:${id}`);
      if (answer?.kind !== "yes") throw new Error(`Missing map answer: ${id}`);
      const { p, confidence } = answer;
      ctx.yesnoMax = Math.max(ctx.yesnoMax ?? 0, p);
      files.push({ path, score: p, probability: p, route: p });
      mapped.push({
        path, start, end, headline: signature, relevance: p, score: p, direct: p,
        confidence, role: roleOf(path), sources: ["def-map"],
      });
    }
    ctx.files = mergeFiles(ctx.files, files);
    ctx.candidates = mapped;
    return finish(ctx);
  }

  if (state.phase === "skim") {
    const pick = answers.get("skim");
    if (pick?.kind !== "choice") throw new Error("Missing skim answer");
    const look = ctx.design.secondLook!;
    const ranked = state.regions.map((region, i) => ({ region, p: pick.p[`u${i}`]! })).sort((a, b) => b.p - a.p);
    if (ranked[0]!.p < look.minShare) return finish(ctx);
    return judgeRegions(ctx, ranked.slice(0, look.maxRegions).filter(({ p }) => p >= look.pickFloor).map(({ region }) => region));
  }

  const judged = state.regions.map((region) => {
    const id = chunkId(region);
    const answer = answers.get(`score4:${id}`) ?? answers.get(`yes:${id}`);
    if (!answer || answer.kind === "choice") throw new Error(`Missing verdict: ${id}`);
    const role = answers.get(`role:${id}`);
    const { path, start, end, sources, text } = region;
    const pathRole = roleOf(path);
    const relevance = answer.kind === "yes" ? answer.p : answer.mean;
    const direct = answer.kind === "yes" ? answer.p : probability(answer.p[3], id);
    return {
      path, start, end, sources, headline: headlineOf(text), relevance, direct, confidence: answer.confidence,
      score: (answer.kind === "yes" ? relevance : relevance / 3) + 0.08 * region.score,
      role: pathRole === "impl" && role?.kind === "choice" ? role.key as Role : pathRole,
    };
  });
  ctx.candidates = ctx.candidates.concat(judged);
  if (ctx.design.verdict?.questionForm === "yesno")
    ctx.yesnoMax = Math.max(...ctx.candidates.map((r) => r.direct));
  return finish(ctx);
}

export async function runPolicy(
  design: DesignConfig, query: string, evidence: LocalEvidence, judge: JudgePort, signal?: AbortSignal,
): Promise<{ output: PolicyOutput; receipts: readonly RequestReceipt[] }> {
  signal?.throwIfAborted();
  let step = startPolicy(design, query, evidence);
  const receipts: RequestReceipt[] = [];
  while (step.kind === "ask") {
    const response = await judge(step.request, signal);
    signal?.throwIfAborted();
    receipts.push(...response.receipts);
    step = advancePolicy(step, response.answers);
  }
  return { output: step.result, receipts };
}

// v0.1.0 default, kept for comparison (`dcs-u20-f2r4-widej6`: union@20 Gemini yesno route -> Gemini
// score4 top-2/4-region verdict -> conditional Jev 1.14 choice16 wide-cards escalation over the
// remaining 44 files + 6-region verdict).
const v010Design = {
  id: "dcs-u20-f2r4-widej6",
  shortlist: { channel: "union", k: 20 },
  mode: "two-stage",
  route: {
    model: "gemini-decision-2",
    representation: "compact-card",
    questionForm: "yesno",
    maxFiles: 20,
    includeKind: false,
    includeExistence: false,
  },
  verdict: {
    model: "gemini-decision-2",
    topFiles: 2,
    maxRegions: 4,
    questionForm: "score4",
    includeRole: false,
    includeExistence: false,
  },
  escalation: {
    enabled: true,
    triggerBelow: 0.15,
    metric: "verdictDirect",
    model: "jev-1.14.0",
    strategy: "wide-cards",
    questionForm: "choice16",
    maxFiles: 44,
    maxRegions: 6,
  },
  scoring: {
    definitionWeight: 0,
    lexicalBlend: 0.2,
    semanticWeight: 0.1,
    routeWeight: 0.7,
    absenceBelow: 0.05,
    absenceSignal: "verdictDirect",
    maxPerFile: 2,
    top: 10,
  },
} as const satisfies DesignConfig;

// v0.2.0 default, kept for comparison: v0.1.0 with a top-2/6-region verdict, and route and verdict instructions
// stated once per request instead of in every question. Selected on dev and confirmed on fresh
// code and docs sets (eval/LEDGER.md, Frontier 2-4).
const v020Design = {
  ...v010Design,
  id: "dcs-u20-f2r6-shared-widej6",
  route: { ...v010Design.route, questionText: "shared" },
  verdict: { ...v010Design.verdict, maxRegions: 6, questionText: "shared" },
} as const satisfies DesignConfig;

// Default since v0.3.0: v0.2.0 plus a second look inside the best files when the best verdict is
// unconvincing, and no second verdict when a wide search finds no plausible file. Confirmed on 112
// unseen issues (eval/LEDGER.md, Drex 2-6).
const defaultDesign = {
  ...v020Design,
  id: "dcs-u20-f2r6-look-widej6",
  escalation: { ...v020Design.escalation, verdictFloor: 0.3 },
  secondLook: {
    triggerBelow: 0.6, model: "gemini-decision-2", topFiles: 2, maxSkim: 48, maxRegions: 4, chars: 200,
    minShare: 0.25, pickFloor: 0.05,
  },
} as const satisfies DesignConfig;

const highAccuracyDesign = {
  ...v010Design,
  id: "dcs-u20-f3r6-widej6",
  verdict: { ...v010Design.verdict, topFiles: 3, maxRegions: 6 },
} as const satisfies DesignConfig;

// Starting points retained for offline ablations and comparison.
const base = {
  id: "better-shortlist-jev",
  shortlist: { channel: "union", k: 64 },
  mode: "two-stage",
  route: {
    model: "jev-1.14.0", representation: "compact-card", questionForm: "choice16",
    maxFiles: 64, includeKind: true,
  },
  verdict: { model: "jev-1.14.0", maxRegions: 24, topFiles: 10, questionForm: "score4" },
  scoring: {
    definitionWeight: DEFINITION_WEIGHT, lexicalBlend: 0.2, semanticWeight: 0.1, routeWeight: 0.7,
    absenceBelow: 0.35, absenceSignal: "verdictDirect", maxPerFile: 2, top: 10,
  },
} as const satisfies DesignConfig;

const mixed = {
  ...base, id: "mixed-jev-gemini",
  verdict: { ...base.verdict, model: "gemini-decision-2" },
} as const;

const oneShot = {
  id: "one-shot-map", mode: "one-shot-map",
  shortlist: { channel: "union", k: 1000 },
  route: {
    model: "gemini-decision-2", representation: "def-map", questionForm: "yesno", maxFiles: 1000,
  },
  scoring: { ...base.scoring, absenceSignal: "yesnoMax" },
} as const;

export const PRESET_DESIGNS = {
  default: defaultDesign,
  [defaultDesign.id]: defaultDesign,
  [v020Design.id]: v020Design,
  [v010Design.id]: v010Design,
  "high-accuracy": highAccuracyDesign,
  [highAccuracyDesign.id]: highAccuracyDesign,
  [base.id]: base,
  [mixed.id]: mixed,
  "escalation-default": {
    ...mixed, id: "escalation-default",
    escalation: {
      enabled: true, triggerBelow: 0.45, metric: "verdictDirect",
      model: "jev-1.14.0", strategy: "wide-cards", maxFiles: 256, maxRegions: 12,
    },
  },
  "wide-judging": {
    ...base, id: "wide-judging", shortlist: { channel: "union", k: 256 },
    route: { ...base.route, maxFiles: 256, questionForm: "yesno" },
  },
  [oneShot.id]: oneShot,
  "cached-map-luna": {
    ...oneShot, id: "cached-map-luna",
    route: { ...oneShot.route, model: "gpt-6-luna", cacheablePrefix: true },
  },
} as const satisfies Record<string, DesignConfig>;

export function presetDesign(id: keyof typeof PRESET_DESIGNS): DesignConfig {
  return structuredClone(PRESET_DESIGNS[id]);
}
