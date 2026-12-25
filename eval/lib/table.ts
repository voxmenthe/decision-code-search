import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync } from "node:fs";
import { dirname } from "node:path";
import {
  providerOf, type Answer, type JudgePort, type JudgeRequest, type JudgeResponse, type ModelPin,
  type PreparedPhysicalRequest, type Question, type RequestReceipt, type StateUnit,
} from "../../src/judge.ts";
import { prepareRequest } from "../../src/providers/index.ts";
import {
  advancePolicy, presetDesign, startPolicy, type DesignConfig, type LocalEvidence, type PolicyStep,
} from "../../src/policy.ts";
import {
  KIND_CHOICES, rubricFor, USAGES, wantsUsages, type ArtifactKind,
} from "../../src/corpus/artifacts.ts";
import type { ShortlistChannel } from "../../src/shortlist.ts";
import type { RegistryQuery, Split } from "./types.ts";

export type EvidenceByQuery = ReadonlyMap<string, LocalEvidence> |
  ((queryId: string, channel: ShortlistChannel, k: number) => LocalEvidence);

/** `split` names the only split the caller may touch: dev for tuning; a sealed confirm run names "confirm". */
export function evidenceFor(
  source: EvidenceByQuery, query: RegistryQuery, channel: ShortlistChannel, k: number, split: Split = "dev",
) {
  if (query.split !== split) throw new Error(`Only ${split} queries are allowed`);
  const local = typeof source === "function" ? source(query.id, channel, k) : source.get(query.id);
  if (!local) throw new Error("Missing evidence: " + query.id);
  return local;
}

export interface ProjectionKey {
  queryId: string;
  model: ModelPin;
  stage: string;
  unitId: string;
  unitTextDigest: string;
  questionPurpose: string;
  stateRegime: string;
  sampleId: number;
}

export interface Observation extends ProjectionKey, Omit<RequestReceipt, "stage" | "sampleId"> {
  version: 1;
  repo: string;
  commit: string;
  queryDigest: string;
  stateSize: number;
  stateDigest: string;
  unitKey: string;
  questionKind: Question["kind"];
  questionId: string;
  questionDigest: string;
  questionIndex: number;
  answer: Answer;
  goldInjected: false;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const draw = (hash: string, sample: number) => hash + "." + sample;
const projection = (k: ProjectionKey) => JSON.stringify([
  k.queryId, k.model, k.stage, k.unitId, k.unitTextDigest, k.questionPurpose, k.stateRegime, k.sampleId,
]);

export function requestCells(queryId: string, request: JudgeRequest, stateRegime: string) {
  const { model, state, stage = "unspecified", sampleId = 0 } = request;
  if (!stage || !stateRegime || !Number.isSafeInteger(sampleId) || sampleId < 0)
    throw new Error("Invalid stage, regime or sample");
  const queryDigest = digest(state.query);
  const units = new Map(state.units.map(u => [u.unitId, u]));
  const byKey = new Map(state.units.map(u => [u.key, u]));
  const stateDigest = digest(JSON.stringify([state.query, state.units.map(u => [u.key, u.text])]));
  const common = { queryId, queryDigest, model, stage, sampleId, stateRegime, stateDigest, stateSize: state.units.length };
  return new Map(request.questions.map(q => {
    const colon = q.id.indexOf(":");
    const purpose = colon < 0 ? q.id : q.id.slice(0, colon);
    const questionPurpose = ["route", "map"].includes(purpose) ? "yes" : purpose;
    let unitId = q.id.slice(colon + 1);
    let unitKey = "";
    let unitTextDigest: string;
    if (q.id === "kind") unitTextDigest = queryDigest;
    else if (q.id === "existence") unitTextDigest = stateDigest;
    else if (purpose === "choice16" && q.kind === "choice") {
      // Menu probabilities are conditional on the other options and their bindings.
      const menu = q.options.filter(o => o.key !== "none").map(o => {
        const u = byKey.get(o.key);
        if (!u) throw new Error("Unknown menu key: " + o.key);
        return [u.key, u.unitId, u.text];
      });
      unitId = JSON.stringify(menu.map(u => u[1]));
      unitTextDigest = digest(JSON.stringify(menu));
    } else {
      const unit = units.get(unitId);
      // Unbound questions are state-specific, never substitutes for per-unit cells.
      unitKey = unit?.key ?? "";
      unitTextDigest = unit ? digest(unit.text) : stateDigest;
    }
    return [q.id, { ...common, questionPurpose, unitId, unitKey, unitTextDigest,
      questionId: q.id, questionKind: q.kind, questionDigest: digest(JSON.stringify([q.kind,
        unitKey ? q.instructions.replace(new RegExp(`\\b${unitKey}\\b`, "g"), "#") : q.instructions,
        q.kind === "score" ? q.levels : q.kind === "choice" ? q.options : null])) }];
  }));
}

export function observations(
  query: RegistryQuery, request: JudgeRequest, response: JudgeResponse, stateRegime = "default",
): Observation[] {
  if (query.split !== "dev" || query.query !== request.state.query)
    throw new Error("Expected matching dev query");
  const { pages } = prepareRequest(request);
  if (pages.length !== response.receipts.length || response.answers.size !== request.questions.length)
    throw new Error("Incomplete response");
  const cells = requestCells(query.id, request, stateRegime);
  return pages.flatMap((page, i) => {
    const receipt = response.receipts[i]!;
    if (receipt.requestHash !== page.requestHash || receipt.sampleId !== (request.sampleId ?? 0) ||
        receipt.questionCount !== page.questions.length || receipt.requestedModel !== request.model)
      throw new Error("Receipt mismatch: " + page.requestHash);
    return page.questions.map((q, questionIndex): Observation => {
      const answer = response.answers.get(q.id);
      if (answer?.kind !== q.kind) throw new Error("Missing or invalid answer: " + q.id);
      return { version: 1, repo: query.repo, commit: query.commit, ...receipt, ...cells.get(q.id)!,
        questionIndex, answer, goldInjected: false };
    });
  });
}

function receiptOf(row: Observation): RequestReceipt {
  const { requestHash, provider, endpoint, requestedModel, reportedModel, stage, sampleId, cacheHit,
    bodyBytes, estimatedTokens, upperBoundTokens, questionCount, usage, costUsd, latencyMs, longContext } = row;
  return { requestHash, provider, endpoint, requestedModel, reportedModel, stage, sampleId, cacheHit,
    bodyBytes, estimatedTokens, upperBoundTokens, questionCount, usage, costUsd, latencyMs, longContext };
}

type RecordedPage = { receipt: RequestReceipt; cells: Observation[] };

export class JudgmentTable {
  readonly #pages = new Map<string, RecordedPage>();
  readonly #projected = new Map<string, Observation[]>();
  readonly #queries = new Map<string, string>();

  checkQuery(query: RegistryQuery) {
    const pin = this.#queries.get(query.id);
    if (query.split !== "dev" || (pin && pin !== JSON.stringify([query.repo, query.commit, digest(query.query)])))
      throw new Error("Not a matching dev query: " + query.id);
  }

  add(rows: readonly Observation[]) {
    for (let i = 0; i < rows.length;) {
      const row = rows[i]!;
      const receipt = receiptOf(row);
      const { questionCount, requestHash, sampleId } = row;
      if (!Number.isSafeInteger(questionCount) || questionCount <= 0 || i + questionCount > rows.length)
        throw new Error("Incomplete page: " + requestHash);
      const cells = rows.slice(i, i + questionCount);
      const id = draw(requestHash, sampleId);
      const prior = this.#pages.get(id);
      for (const [j, cell] of cells.entries()) {
        validateObservation(cell);
        if (cell.questionIndex !== j || cell.queryId !== row.queryId || cell.stateDigest !== row.stateDigest ||
            cell.stateRegime !== row.stateRegime || JSON.stringify(receiptOf(cell)) !== JSON.stringify(receipt))
          throw new Error("Inconsistent page: " + requestHash);
        const pin = JSON.stringify([cell.repo, cell.commit, cell.queryDigest]);
        if (this.#queries.has(cell.queryId) && this.#queries.get(cell.queryId) !== pin)
          throw new Error("Drifting query: " + cell.queryId);
        this.#queries.set(cell.queryId, pin);
        if (prior && JSON.stringify(prior.cells[j]?.answer) !== JSON.stringify(cell.answer))
          throw new Error("Conflicting draw: " + id);
        const key = projection(cell);
        const versions = this.#projected.get(key);
        if (!versions) this.#projected.set(key, [cell]);
        else if (!versions.some(v => v.requestHash === cell.requestHash)) versions.push(cell);
      }
      if (!prior) this.#pages.set(id, { receipt, cells });
      i += questionCount;
    }
  }

  *receipts() {
    for (const page of this.#pages.values()) yield page.receipt;
  }

  exact(hash: string, sampleId = 0): JudgeResponse | undefined {
    const page = this.#pages.get(draw(hash, sampleId));
    if (page) return {
      answers: new Map(page.cells.map(c => [c.questionId, c.answer])), receipts: [page.receipt],
    };
  }

  replay(page: PreparedPhysicalRequest, sampleId: number): JudgeResponse | undefined {
    const hit = this.#pages.get(draw(page.requestHash, sampleId));
    if (!hit) return;
    // Wire hashes exclude local question IDs. Rebind by wire position.
    return { answers: new Map(page.questions.map((q, i) => [q.id, hit.cells[i]!.answer])),
      receipts: [hit.receipt] };
  }

  projected(key: ProjectionKey & { questionDigest?: string; stateDigest?: string }) {
    const versions = this.#projected.get(projection(key));
    if (!versions) return;
    // Same purpose, different corroborated rubric: never overwrite or cross-project.
    const matches = (row: Observation) => !key.questionDigest || row.questionDigest === key.questionDigest;
    return versions.find(row => row.stateDigest === key.stateDigest && matches(row)) ?? versions.find(matches);
  }
}

function validateObservation(row: Observation) {
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const valid = (p: number) => Number.isFinite(p) && p >= 0 && p <= 1;
  const answer = row.answer;
  const { inputTokens, outputTokens, cachedTokens = 0, cacheWriteTokens = 0 } = row.usage ?? {};
  if (row.version !== 1 || row.goldInjected !== false || !row.queryId || !row.repo || !row.commit ||
      !row.questionId || !row.stage || !row.stateRegime || !row.unitId || !row.questionPurpose ||
      ![row.requestHash, row.unitTextDigest, row.stateDigest, row.queryDigest, row.questionDigest].every(s => /^[a-f0-9]{64}$/.test(s)) ||
      typeof row.unitKey !== "string" || !count(row.stateSize) || !count(row.sampleId) ||
      !count(inputTokens) || !count(outputTokens) || !count(cachedTokens) || !count(cacheWriteTokens) ||
      cachedTokens + cacheWriteTokens > inputTokens || !count(row.bodyBytes) || !count(row.estimatedTokens) ||
      !count(row.upperBoundTokens) || !Number.isFinite(row.latencyMs) || row.latencyMs < 0 ||
      !Number.isFinite(row.costUsd) || row.costUsd < 0 || !row.reportedModel || !row.endpoint ||
      typeof row.cacheHit !== "boolean" || typeof row.longContext !== "boolean" ||
      row.model !== row.requestedModel || !row.provider || row.provider !== providerOf(row.model) ||
      !answer || answer.kind !== row.questionKind ||
      !(answer.kind === "yes" ? valid(answer.p) :
        answer.kind === "score" ? Number.isFinite(answer.mean) && valid(answer.mean / 3) && Array.isArray(answer.p) &&
          answer.p.length === 4 && answer.p.every(valid) && valid(answer.confidence) :
        answer.kind === "choice" && valid(answer.p?.[answer.key] ?? NaN) && Object.values(answer.p).every(valid) &&
          valid(answer.confidence)))
    throw new Error("Invalid judgment observation: " + row.questionId);
}

export function loadJudgmentTable(jsonlPath: string) {
  const table = new JudgmentTable();
  // Flat observations repeat receipt metadata; a full grid can exceed V8's string limit.
  const buffer = Buffer.alloc(256 * 1024);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const page: Observation[] = [];
  let tail = "";
  const fd = openSync(jsonlPath, "r");
  try {
    for (;;) {
      const n = readSync(fd, buffer);
      if (!n) break;
      const lines = (tail + decoder.decode(buffer.subarray(0, n), { stream: true })).split("\n");
      tail = lines.pop()!;
      for (const line of lines) {
        page.push(JSON.parse(line));
        if (page.length === page[0]!.questionCount) {
          table.add(page);
          page.length = 0;
        }
      }
    }
  } finally {
    closeSync(fd);
  }
  if (tail || decoder.decode()) throw new Error("Incomplete judgment table record");
  if (page.length) throw new Error("Incomplete judgment table page");
  return table;
}

export function appendJudgments(path: string, table: JudgmentTable, rows: readonly Observation[]) {
  table.add(rows);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, rows.map(r => JSON.stringify(r) + "\n").join(""), { flush: true });
}

const roleChoices = {
  impl: "Implements the behavior itself.",
  caller: "Calls, dispatches to or configures it.",
  test: "Tests it.",
  helper: "A helper, type or schema it uses.",
  unrelated: "Unrelated to it.",
};

const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([key, text]) => ({ key, text }));

interface SuiteOptions {
  includeChoice16?: boolean;
  includeKind?: boolean;
  includeExistence?: boolean;
  calibration?: boolean;
  applied?: ArtifactKind;
}

export function suiteQuestions(
  query: string, units: readonly StateUnit[], phase: "route" | "verdict" | "map", opts: SuiteOptions,
) {
  const questions: Question[] = [];
  const usages = wantsUsages(query);
  const goal = usages ? "calls or uses the requested behavior" :
    "directly implements the query, preferring owners to callers or mentions unless requested";
  const rubric = usages ? USAGES : rubricFor(opts.applied ?? "implementation");
  for (const { key, unitId } of units) {
    const id = opts.calibration ? key : unitId!;
    const purpose = opts.calibration || phase === "verdict" ? "yes" : phase;
    const instructions = phase === "route" ? `Is it likely that ${key} ${goal}?` :
      phase === "map" ? `Does ${key} directly answer the query?` :
      `Does ${key} directly answer the query? A direct match ${rubric.direct}.`;
    questions.push({ id: purpose + ":" + id, kind: "yes", instructions });
    if (opts.calibration) questions.push({ id: "yes_v2:" + id, kind: "yes",
      instructions: `Would you point to ${key} as direct evidence that ${rubric.direct}?` });
    if (phase === "map") continue;
    questions.push({
      id: (opts.calibration ? "score:" : "score4:") + id, kind: "score",
      instructions: `How directly does ${key} answer the query? Judge executing behavior and any specified backend, not names alone.`,
      levels: ["Unrelated behavior.", rubric.adjacent + ".",
        "Implements a supporting part, helper, or schema.", "Direct evidence: " + rubric.direct + "."],
    }, {
      id: "role:" + id, kind: "choice", options: options(roleChoices),
      instructions: `What role does ${key} play in the query?`,
    });
  }
  if (phase === "route" && opts.includeChoice16) {
    for (let i = 0; i < units.length; i += 16) {
      const group = units.slice(i, i + 16);
      questions.push({
        id: opts.calibration ? "choice16" : "choice16:" + JSON.stringify(group.map(u => u.unitId)),
        kind: "choice", instructions: `Which of ${group.map(u => u.key).join(", ")} best ${goal}?`,
        options: [{ key: "none", text: "None is plausible." },
          ...group.map(({ key }) => ({ key, text: "Unit " + key }))],
      });
    }
  }
  if (opts.includeKind) questions.push({ id: "kind", kind: "choice", options: options(KIND_CHOICES),
    instructions: "What kind of artifact does the query ask for?" });
  if (opts.includeExistence) questions.push({ id: "existence", kind: "yes",
    instructions: "Does any unit shown directly answer the query?" });
  return questions;
}

export interface CollectionOptions {
  evidenceByQuery: EvidenceByQuery;
  designs: readonly DesignConfig[];
  regimes?: readonly { name: string; routeSize: number; verdictSize: number }[];
  sampleId?: number;
  includeWholeMap?: boolean;
  includeChoice16?: boolean;
  includeKind?: boolean;
  includeExistence?: boolean;
  requestedOnly?: boolean;
  stopAfterRoute?: boolean;
  dryRun?: boolean;
  onPage?: (info: {
    stage: string; phase: string; model: ModelPin; queryId: string; page: PreparedPhysicalRequest; cached: boolean;
  }) => void;
}

type Ask = Extract<PolicyStep, { kind: "ask" }>;

function grouping(step: Ask, requestedOnly = false) {
  const { phase, design, escalated, applied } = step.state;
  const representation = phase === "route" && !escalated ? design.route?.representation : phase;
  return JSON.stringify([step.stage, phase, representation, step.request.state.cacheablePrefix, applied,
    requestedOnly && step.request.model, requestedOnly && phase === "route" && design.shortlist.channel]);
}

function* packs(group: Ask[], capacity: number, requestedOnly = false) {
  const pool = new Map<string, StateUnit>();
  for (const step of group) {
    for (const unit of step.request.state.units) {
      if (!unit.unitId) throw new Error("Missing unit ID");
      const previous = pool.get(unit.unitId);
      if (previous && previous.text !== unit.text) throw new Error("Inconsistent unit: " + unit.unitId);
      pool.set(unit.unitId, unit);
    }
  }
  const units = [...pool.values()];
  for (let i = 0; i < units.length; i += capacity) {
    const end = Math.min(units.length, i + capacity);
    // Keep the last pack in realistic company without judging the padding twice.
    const start = Math.max(0, end - capacity);
    const state = units.slice(start, end).map((u, n) => ({ ...u, key: "u" + (requestedOnly ? n : start + n) }));
    yield { state, judged: state.slice(i - start) };
  }
}

export async function collectJudgmentTable(
  queries: readonly RegistryQuery[], survivingModels: readonly ModelPin[], opts: CollectionOptions,
  judgePort: JudgePort, outPath: string,
) {
  if (queries.some(q => q.split !== "dev")) throw new Error("Collection requires dev queries");
  const table = existsSync(outPath) ? loadJudgmentTable(outPath) : new JudgmentTable();
  for (const q of queries) table.checkQuery(q);
  const models = new Set(survivingModels);
  const sampleId = opts.sampleId ?? 0;
  const regimes = opts.regimes ?? [{ name: "default", routeSize: 64, verdictSize: 24 }];
  if (!models.size || !regimes.length || !Number.isSafeInteger(sampleId) || sampleId < 0 ||
      new Set(regimes.map(r => r.name)).size !== regimes.length ||
      regimes.some(r => !r.name || [r.routeSize, r.verdictSize].some(n => !Number.isSafeInteger(n) || n < 1)))
    throw new Error("Invalid collection settings");
  const designs = opts.designs.filter(d => opts.includeWholeMap ||
    (d.mode !== "one-shot-map" && !d.route?.cacheablePrefix));
  for (const design of designs) {
    const pins = [design.route?.model, design.verdict?.model,
      design.escalation?.enabled ? design.escalation.model : undefined];
    if (pins.some(pin => pin && !models.has(pin))) throw new Error("Non-surviving model: " + design.id);
  }

  const plannedPages = new Set<string>();
  const pendingCells = new Set<string>();
  const cellKey = (cell: ProjectionKey & { questionDigest: string }) => projection(cell) + cell.questionDigest;

  async function collect(q: RegistryQuery, req: JudgeRequest, regime: string, phase: Ask["state"]["phase"]) {
    const plan = prepareRequest(req);
    if (plan.infeasibleReason) throw new Error(plan.infeasibleReason);
    const cells = requestCells(q.id, req, regime);
    for (const page of plan.pages) {
      const hit = table.replay(page, sampleId);
      if (!plannedPages.has(page.requestHash)) opts.onPage?.({
        stage: req.stage ?? "unspecified", phase, model: req.model, queryId: q.id, page, cached: !!hit,
      });
      if (opts.dryRun) {
        // A planned cell suppresses duplicate fallbacks across groups, but only a replay can answer it.
        for (const item of page.questions) {
          const key = cellKey(cells.get(item.id)!);
          if (hit) pendingCells.delete(key);
          else pendingCells.add(key);
        }
        if (!hit) {
          plannedPages.add(page.requestHash);
          continue;
        }
      }
      if (hit && page.questions.every(item => table.projected(cells.get(item.id)!))) continue;
      const request = { ...req, questions: page.questions };
      const response = hit ?? await judgePort(request);
      const rows = observations(q, request, response, regime);
      if (opts.dryRun) table.add(rows);
      else appendJudgments(outPath, table, rows);
    }
  }

  for (const q of queries) {
    const candidates = [...designs];
    if (opts.includeWholeMap && !designs.some(d => d.mode === "one-shot-map")) {
      const map = presetDesign("one-shot-map");
      map.route!.model = survivingModels[0]!;
      map.route!.maxFiles = Number.MAX_SAFE_INTEGER;
      candidates.push(map);
    }
    for (const regime of regimes) {
      pendingCells.clear();
      let steps = candidates.map(d => startPolicy(d, q.query,
        evidenceFor(opts.evidenceByQuery, q, d.shortlist.channel, d.shortlist.k)));
      while (steps.length) {
        const groups = new Map<string, Ask[]>();
        const deferred: Ask[] = [];
        const routing = steps.some(s => s.kind === "ask" && s.state.phase === "route");
        for (const step of steps) {
          if (step.kind === "done") continue;
          if (opts.stopAfterRoute && step.state.phase !== "route") continue;
          if (!opts.includeWholeMap && (step.state.phase === "map" || step.request.state.cacheablePrefix)) continue;
          // Include designs without a route in the same verdict union as routed designs.
          if (routing && step.state.phase === "verdict") {
            deferred.push(step);
            continue;
          }
          const key = grouping(step, opts.requestedOnly);
          const group = groups.get(key) ?? [];
          group.push(step);
          groups.set(key, group);
        }
        steps = deferred;
        for (const group of groups.values()) {
          const first = group[0]!;
          const { phase, applied, evidence } = first.state;
          if (phase === "skim") throw new Error("The judgment table does not cover second looks");
          const whole = phase === "map" || first.request.state.cacheablePrefix;
          const capacity = whole ? Number.MAX_SAFE_INTEGER :
            phase === "route" ? regime.routeSize : regime.verdictSize;
          const wanted = opts.requestedOnly
            ? new Set(group.flatMap(s => s.request.questions.map(item => item.id))) : undefined;
          const wants = (id: string) => group.some(step => step.request.questions.some(item =>
            item.id === id || item.id.startsWith(id + ":")));
          const suite = {
            includeKind: phase !== "verdict" && (opts.includeKind || wants("kind")),
            includeChoice16: opts.includeChoice16 || wants("choice16"),
            includeExistence: (!opts.requestedOnly && phase === "verdict") || opts.includeExistence || wants("existence"),
            applied,
          };
          for (const { state, judged } of packs(group, capacity, opts.requestedOnly)) {
            const suiteItems = suiteQuestions(q.query, judged, phase, suite);
            const questions = wanted ? suiteItems.filter(item => wanted.has(item.id)) : suiteItems;
            if (!questions.length) continue;
            for (const model of opts.requestedOnly ? [first.request.model] : models) {
              const prefix = whole && model === "gpt-6-luna" ?
                { cacheablePrefix: true, cacheKey: evidence.repoCacheKey ?? digest(q.repo + ":" + q.commit) } : {};
              await collect(q, { stage: first.stage, model, sampleId, questions,
                state: { query: q.query, units: state, ...prefix } }, regime.name, phase);
            }
          }
          for (const step of group) {
            const request = { ...step.request, sampleId };
            const cells = requestCells(q.id, request, regime.name);
            // A changed menu or existence state cannot borrow a different pack's answer.
            const extra = request.questions.filter(item => {
              const cell = cells.get(item.id)!;
              return !table.projected(cell) && !(opts.dryRun && pendingCells.has(cellKey(cell)));
            });
            if (extra.length) await collect(q, { ...request, questions: extra }, regime.name, phase);
            if (opts.stopAfterRoute) continue;
            if (pendingCells.size && [...cells.values()].some(cell => pendingCells.has(cellKey(cell)))) continue;
            const answers = new Map<string, Answer>();
            for (const [id, cell] of cells) {
              const hit = table.projected(cell);
              if (!hit) throw new Error("Missing collected answer: " + id);
              answers.set(id, hit.answer);
            }
            steps.push(advancePolicy(step, answers));
          }
        }
      }
    }
  }
  return table;
}
