import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { EVAL_DIR } from "./paths.ts";
import { listTrackedFiles, pinnedRepos, requireSnapshot } from "./snapshots.ts";
import type { GoldRegion, GoldSpec, Registry, RegistryQuery, Split, Stratum } from "./types.ts";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : v,
  );
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

// Cache only within one compile or verification, never across runs.
function openSnapshot(repo: string, allowDirty: boolean) {
  const dir = requireSnapshot(repo, { allowDirty });
  const tracked = new Set(listTrackedFiles(dir));
  const regular = (file: string) =>
    tracked.has(file) && lstatSync(path.join(dir, file)).isFile();
  const cache = new Map<string, { hash: string; lines: number }>();
  function source(file: string) {
    const cached = cache.get(file);
    if (cached) return cached;
    if (!regular(file))
      throw new Error(`Not a tracked regular file: ${repo}/${file}`);
    const bytes = readFileSync(path.join(dir, file));
    let lines = bytes.length && bytes.at(-1) !== 10 ? 1 : 0;
    for (const byte of bytes) if (byte === 10) lines++;
    const info = { hash: sha256(bytes), lines };
    cache.set(file, info);
    return info;
  }
  return { tracked, regular, source };
}

type Snapshot = ReturnType<typeof openSnapshot>;

function snapshotReader() {
  const pins = pinnedRepos();
  const snapshots = new Map<string, Snapshot>();
  return ({ repo, commit, split }: Pick<RegistryQuery, "repo" | "commit" | "split">) => {
    if (!Object.hasOwn(pins, repo) || !commit || pins[repo]?.commit !== commit)
      throw new Error(`Repository pin mismatch: ${repo}`);
    const allowDirty = repo === "linux" && split === "stress";
    const key = allowDirty ? "linux:stress" : repo;
    let snapshot = snapshots.get(key);
    if (!snapshot) {
      snapshot = openSnapshot(repo, allowDirty);
      snapshots.set(key, snapshot);
    }
    return snapshot;
  };
}

function checkedHashes(
  snapshot: Snapshot,
  gold: GoldSpec,
  expected: Readonly<Record<string, string>>,
  fillMissing: boolean,
) {
  if (!expected || typeof expected !== "object" || Array.isArray(expected))
    throw new Error("Expected a source hash map");
  const files = new Set(Object.keys(expected));
  if (gold.kind === "negative") {
    if (files.size) throw new Error("Negative query has source hashes");
    return {};
  }
  for (const file of gold.files) files.add(file);
  for (const region of gold.regions) {
    const { path: file, start, end } = region;
    if (!Number.isInteger(start) || !Number.isInteger(end) ||
        start < 1 || end < start || end > snapshot.source(file).lines)
      throw new Error(`Invalid region bounds: ${file}:${start}-${end}`);
    files.add(file);
  }
  return Object.fromEntries(Array.from(files, file => {
    const { hash } = snapshot.source(file);
    if ((!fillMissing || Object.hasOwn(expected, file)) && expected[file] !== hash)
      throw new Error(`Missing or mismatched source hash: ${file}`);
    return [file, hash];
  }));
}

/**
 * Compiles a sealed set kept outside the frozen registry (`{ queries, negatives }`, the
 * `new/confirm-*.json` input shape) against the pinned snapshots, with the registry's checks.
 */
export function compileSealedSet(file: string, split: Split): RegistryQuery[] {
  const data = readJson<{ queries: InputQuery[]; negatives?: InputQuery[] }>(file);
  const pins = pinnedRepos(), snapshot = snapshotReader(), origin = path.relative(EVAL_DIR, file);
  const ids = new Set<string>();
  const sets = [[data.queries, "wording-mismatch"], [data.negatives ?? [], "negative"]] as const;
  return sets.flatMap(([list, stratum]) => list.map((q): RegistryQuery => {
    if (!q.id?.trim() || !q.query?.trim() || !q.repo?.trim()) throw new Error(`Missing id, repo or query in ${origin}`);
    if (ids.has(q.id)) throw new Error(`Duplicate query id: ${q.id}`);
    ids.add(q.id);
    const commit = pins[q.repo]?.commit;
    if (!commit) throw new Error(`Unpinned repository ${q.repo} in ${origin}`);
    const tree = snapshot({ repo: q.repo, split, commit });
    const gold = compileGold(q, stratum, tree);
    return { id: q.id, repo: q.repo, query: q.query, commit, split, stratum, origin, gold,
      sourceHashes: checkedHashes(tree, gold, q.sourceHashes ?? {}, true) };
  }));
}

export function verifySourceHashes(queries: readonly RegistryQuery[]): void {
  const snapshot = snapshotReader();
  for (const q of queries) checkedHashes(snapshot(q), q.gold, q.sourceHashes, false);
}

interface InputQuery {
  id: string;
  repo: string;
  query: string;
  commit?: string;
  family?: string;
  csjSubdir?: string;
  sourceHashes?: Record<string, string>;
  gt?: readonly string[];
  regions?: readonly (GoldRegion | { path: string; line: number })[];
  requiredFiles?: readonly string[];
  acceptableFiles?: readonly string[];
  absence?: string;
  absenceEvidence?: string;
  gold?: GoldSpec;
}

function compileGold(q: InputQuery, stratum: Stratum, snapshot: Snapshot): GoldSpec {
  if (stratum === "negative") {
    if (q.gold?.kind === "positive" || q.gt?.length || q.regions?.length)
      throw new Error(`Positive labels in negative set: ${q.id}`);
    const absenceEvidence = q.gold?.absenceEvidence ?? q.absenceEvidence ?? q.absence;
    return { kind: "negative", absenceEvidence };
  }
  if (q.gold?.kind === "negative") throw new Error(`Negative label in positive set: ${q.id}`);
  const selectors = q.gold?.files ?? q.gt;
  if (!Array.isArray(selectors)) throw new Error(`Missing file selectors: ${q.id}`);
  const files = new Set<string>();
  const unmatchedSelectors: string[] = [];
  for (const selector of selectors) {
    const pattern = selector.startsWith("re:") ? new RegExp(selector.slice(3)) : null;
    if (!pattern && (path.isAbsolute(selector) || selector.split("/").includes("..")))
      throw new Error(`Invalid file selector: ${selector}`);
    const candidates = pattern || selector.endsWith("/")
      ? Array.from(snapshot.tracked).filter(f => pattern ? pattern.test(f) : f.startsWith(selector))
      : [selector];
    const matched = candidates.filter(snapshot.regular);
    if (!matched.length) unmatchedSelectors.push(selector);
    for (const file of matched) files.add(file);
  }
  if (!files.size) throw new Error(`No matched files for positive query: ${q.id}`);
  const requiredFiles = q.gold?.requiredFiles ?? q.requiredFiles;
  if (requiredFiles?.some(file => !files.has(file)))
    throw new Error(`Unmatched required file: ${q.id}`);
  const regions = (q.gold?.regions ?? q.regions ?? []).map(r =>
    "line" in r ? { path: r.path, start: r.line, end: r.line }
      : { path: r.path, start: r.start, end: r.end, symbol: r.symbol },
  );
  return {
    kind: "positive",
    files: [...files],
    rawSelectors: selectors,
    unmatchedSelectors,
    requiredFiles,
    acceptableFiles: q.gold?.acceptableFiles ?? q.acceptableFiles,
    regions,
  };
}

interface Task {
  id: string;
  repo: string;
  task: string;
  file: string;
  required?: string[];
  acceptable?: string[];
  source?: string;
  sourceHashes?: Record<string, string>;
}

interface ScaleQuery {
  query: string;
  matches: { file: string; start_line: number; end_line: number; symbol?: string }[];
  sourceHashes?: Record<string, string>;
}

const sets = [
  ["csj/queries.json", "dev", "regression"],
  ["csj/hard-queries.json", "dev", "regression"],
  ["csj/regions.json", "dev", "regression"],
  ["csj/heldout.json", "dev", "csj-misses"],
  ["csj/validation2.json", "dev", "csj-misses"],
  ["csj/negatives.json", "dev", "negative"],
  ["csj/validation.json", "confirm", "regression"],
] as const;

const newSets = [
  ["new/dev-wording.json", "dev", "wording-mismatch"],
  ["new/confirm-wording.json", "confirm", "wording-mismatch"],
  ["new/confirm-negatives.json", "confirm", "negative"],
] as const;

export function compileRegistry(opts: {
  setsDir?: string;
  reposJsonPath?: string;
  includeNewSets?: boolean;
} = {}): Registry {
  const root = opts.setsDir ?? path.join(EVAL_DIR, "sets");
  const pins = pinnedRepos(opts.reposJsonPath);
  const snapshot = snapshotReader();
  const queries: RegistryQuery[] = [];
  const ids = new Set<string>();
  const counts: Registry["counts"] = {
    total: 0,
    bySplit: { dev: 0, confirm: 0, stress: 0 },
    byStratum: {
      regression: 0, "csj-misses": 0, "agent-tasks": 0,
      "wording-mismatch": 0, scale: 0, negative: 0,
    },
  };

  function add(q: InputQuery, origin: string, split: Split, stratum: Stratum) {
    const { id, repo, query, family, csjSubdir, sourceHashes: supplied = {} } = q;
    if (!id?.trim() || !query?.trim() || !repo?.trim())
      throw new Error(`Missing id, repo or query in ${origin}`);
    if (ids.has(id)) throw new Error(`Duplicate query id: ${id}`);
    ids.add(id);
    const commit = pins[repo]?.commit;
    if (!commit || (q.commit !== undefined && q.commit !== commit))
      throw new Error(`Invalid pin for ${repo} in ${origin}`);
    const tree = snapshot({ repo, split, commit });
    const gold = compileGold(q, stratum, tree);
    const sourceHashes = checkedHashes(tree, gold, supplied, true);
    queries.push({ id, repo, query, commit, split, stratum, origin, family, csjSubdir, gold, sourceHashes });
    counts.total++;
    counts.bySplit[split]++;
    counts.byStratum[stratum]++;
  }

  function importSet(origin: string, split: Split, stratum: Stratum) {
    const data = readJson<{ queries: InputQuery[] } | InputQuery[]>(path.join(root, origin));
    for (const q of Array.isArray(data) ? data : data.queries) add(q, origin, split, stratum);
  }
  for (const [origin, split, stratum] of sets) importSet(origin, split, stratum);

  // C commits identify the fix family, not the evaluation checkout.
  const bench = "bench/queries.json";
  const cases = readJson<{ queries: (InputQuery & { set: string })[] }>(path.join(root, bench));
  const families = new Map<string, string>();
  for (const q of cases.queries) {
    if (q.set !== "C") continue;
    const { commit, ...input } = q;
    if (commit) families.set(q.id, commit);
    add({ ...input, family: commit }, bench, "dev", "csj-misses");
  }

  const relatedCases: Record<string, string> = { T1: "c4", T2: "c8", T3: "c2" };
  const tasks = new Map<string, { task: Task; origin: string }>();
  for (const origin of ["bench/tasks.json", "bench/tasks2.json"]) {
    for (const task of readJson<{ tasks: Task[] }>(path.join(root, origin)).tasks) {
      const previous = tasks.get(task.id);
      if (previous && (previous.origin === origin || !["H2", "H3"].includes(task.id) ||
          previous.task.repo !== task.repo || previous.task.task !== task.task))
        throw new Error(`Duplicate query id: ${task.id}`);
      tasks.set(task.id, { task, origin });
    }
  }
  for (const { task: t, origin } of tasks.values()) {
    add({
      id: t.id, repo: t.repo, query: t.task,
      gt: [t.file, ...(t.required ?? [])],
      requiredFiles: t.required, acceptableFiles: t.acceptable,
      sourceHashes: t.sourceHashes,
      family: t.source?.split(" ")[1] ?? families.get(relatedCases[t.id] ?? ""),
    }, origin, "dev", "agent-tasks");
  }

  for (const [repo, split] of [
    ["postgres", "dev"], ["cpython", "dev"], ["kubernetes", "confirm"], ["linux", "stress"],
  ] as const) {
    const dir = path.join(root, "jegrep", repo);
    const { hash } = readJson<{ hash: string }>(path.join(dir, "tag.json"));
    if (!hash || hash !== pins[repo]?.commit) throw new Error(`Tag pin mismatch: ${repo}`);
    for (const name of readdirSync(dir).sort()) {
      if (!/^query_.*\.json$/.test(name)) continue;
      const { query, matches, sourceHashes } = readJson<ScaleQuery>(path.join(dir, name));
      const regions = matches.map(m => ({
        path: m.file, start: m.start_line, end: m.end_line, symbol: m.symbol,
      }));
      // Preregister §9 subsystem directory for csj -d on repos that exceed csj's 64 MiB cap.
      let csjSubdir: string | undefined;
      if (repo === "cpython" || repo === "kubernetes") {
        const depth = repo === "kubernetes" ? 2 : 1;
        const dirs = new Set(regions.map(r => r.path.split("/").slice(0, depth).join("/")));
        if (dirs.size === 1) csjSubdir = [...dirs][0];
      }
      add({
        id: `${repo}:${name.slice(6, -5)}`, repo, query, sourceHashes, csjSubdir,
        gt: regions.map(r => r.path), regions,
      }, `jegrep/${repo}/${name}`, split, "scale");
    }
  }
  if (opts.includeNewSets !== false) {
    for (const [origin, split, stratum] of newSets)
      if (existsSync(path.join(root, origin))) importSet(origin, split, stratum);
  }

  const version = 1;
  const scoringVersion = "1";
  const digest = sha256(canonicalJson({ version, scoringVersion, pins, queries }));
  return { version, scoringVersion, frozenAt: new Date().toISOString(), digest, counts, queries };
}

/** Digest over confirmation rows only so dev-only edits cannot reopen a claimed holdout. */
export function confirmDigestOf(registry: Pick<Registry, "version" | "scoringVersion" | "queries">): string {
  const confirmRows = registry.queries.filter(q => q.split === "confirm");
  return sha256(canonicalJson({
    version: registry.version,
    scoringVersion: registry.scoringVersion,
    confirmRows,
  }));
}

interface ConfirmationClaim {
  registryDigest: string;
  confirmDigest?: string;
  designId: string;
  models: string[];
  repeats: number;
  startedAt: string;
}

// Keep the original receipt intact when a genuinely new confirmation set is claimed,
// but never reopen an existing holdout on dev-only registry edits.
function receiptFor(receiptPath: string, claimKey: string): string {
  if (!existsSync(receiptPath)) return receiptPath;
  const prior = readJson<ConfirmationClaim>(receiptPath);
  const priorKey = prior.confirmDigest ?? prior.registryDigest;
  if (!priorKey) throw new Error(`Invalid confirmation receipt: ${receiptPath}`);
  return priorKey === claimKey ? receiptPath : `${receiptPath}.${sha256(claimKey)}`;
}

export function claimConfirmationRun(receiptPath: string, claim: ConfirmationClaim): void {
  if (!claim.registryDigest || !claim.designId || !claim.models.length ||
      !Number.isInteger(claim.repeats) || claim.repeats < 1 || !claim.startedAt)
    throw new Error("Incomplete confirmation claim");
  mkdirSync(path.dirname(receiptPath), { recursive: true });
  const claimKey = claim.confirmDigest ?? claim.registryDigest;
  const file = receiptFor(receiptPath, claimKey);
  try {
    writeFileSync(file, JSON.stringify(claim, null, 2) + "\n", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(`Confirmation already claimed: ${file}`, { cause: error });
    throw error;
  }
}

export function selectQueries(
  registry: Registry,
  opts: {
    split?: Split;
    strata?: readonly Stratum[];
    ids?: readonly string[];
    confirm?: boolean;
    stress?: boolean;
    receiptPath?: string;
  } = {},
): readonly RegistryQuery[] {
  const ids = opts.ids && new Set(opts.ids);
  const split = opts.split ?? (ids ? undefined : "dev");
  const selected = registry.queries.filter(q => ids ? ids.has(q.id) : q.split === split);
  // Check explicit IDs before applying filters, so locked IDs cannot be probed.
  if (split === "confirm" || selected.some(q => q.split === "confirm")) {
    if (opts.confirm !== true) throw new Error("Confirmation queries require --confirm");
    if (opts.receiptPath) {
      const cDigest = confirmDigestOf(registry);
      if (existsSync(receiptFor(opts.receiptPath, cDigest)) ||
          existsSync(receiptFor(opts.receiptPath, registry.digest)))
        throw new Error("Confirmation already claimed");
    }
  }
  if ((split === "stress" || selected.some(q => q.split === "stress")) && opts.stress !== true)
    throw new Error("Stress queries require --stress");
  if (ids && ids.size !== selected.length) throw new Error("Unknown query ID");
  return selected.filter(q =>
    (!split || q.split === split) && (!opts.strata || opts.strata.includes(q.stratum)),
  );
}
