import path from "node:path";
import { tokenize, Bm25Index, termFreq } from "./lexical.ts";
import { KIND_CHOICES } from "./artifacts.ts";
import { type RetrievalOutput } from "./retrieve.ts";
import type {
  Corpus,
  IndexedFile,
  RankedFile,
  Candidate,
  SymbolDef,
  Chunk,
} from "./types.ts";
import { chunkId } from "./types.ts";
import type { Judgment, Answer } from "./jev.ts";

export interface Proposal {
  items: Judgment[];
  selected: IndexedFile[];
  directories: Map<string, string[]>;
  symbols: Map<string, SymbolDef[]>;
  expanded: Map<string, number>;
  choices: Map<string, string[]>;
  macro: Map<string, { represented: number; total: number }>;
  lens: Lens;
}

export function expandReferences(
  corpus: Corpus,
  retrieval: RetrievalOutput,
): Map<string, number> {
  const definitions = new Map<string, Set<string>>();
  for (const file of corpus.files)
    for (const symbol of file.symbols) {
      if (symbol.name.length < 5) continue;
      const paths = definitions.get(symbol.name) ?? new Set<string>();
      paths.add(file.path);
      definitions.set(symbol.name, paths);
    }
  const expanded = new Map<string, number>();
  for (const [rank, hit] of retrieval.codeHits.slice(0, 12).entries()) {
    const file = corpus.byPath.get(hit.id.slice(0, hit.id.lastIndexOf(":")))!;
    const chunk = file.chunks.find((c) => chunkId(c) === hit.id)!;
    for (const token of new Set(chunk.text.match(/[A-Za-z_]\w*/g) ?? [])) {
      const targets = definitions.get(token);
      if (!targets || targets.size > 4) continue;
      for (const target of targets)
        if (target !== file.path)
          expanded.set(
            target,
            Math.max(expanded.get(target) ?? 0, 0.7 / (1 + rank / 5)),
          );
    }
  }
  return expanded;
}

function directoryGroups(corpus: Corpus): Map<string, IndexedFile[]> {
  let groups = [{ key: ".", depth: 0, files: corpus.files, done: false }];
  for (let iteration = 0; iteration < 100; iteration++) {
    const current = groups
      .filter((g) => !g.done && g.files.length > 16)
      .sort((a, b) => b.files.length - a.files.length)[0];
    if (!current) break;
    const children = new Map<string, IndexedFile[]>();
    for (const f of current.files) {
      const dir = path.posix.dirname(f.path);
      const key =
        dir === "."
          ? "."
          : dir
              .split("/")
              .slice(0, current.depth + 1)
              .join("/");
      const members = children.get(key) ?? [];
      members.push(f);
      children.set(key, members);
    }
    if (
      children.size + groups.length - 1 > 12 ||
      (children.size === 1 && children.has(current.key))
    ) {
      current.done = true;
      continue;
    }
    groups = groups
      .filter((g) => g !== current)
      .concat(
        [...children].map(([key, files]) => ({
          key,
          files,
          depth: current.depth + 1,
          done: files.every((f) => path.posix.dirname(f.path) === key),
        })),
      );
  }
  return new Map(groups.map((g) => [g.key, g.files]));
}

/** Files offered to the file-location question. */
export const ADMITTED = 64;
/**
 * Files compared in one question. Sixteen looks arbitrary next to the 64-option
 * symbol menus, and a split does mean the two halves are never weighed against
 * each other. Measured anyway: one question over all 64 scored 96 of 120 dev
 * runs against 99 for four questions of 16, so the narrower comparison is what
 * the judgment is actually better at.
 */
export const PER_QUESTION = 16;
/**
 * Bytes of option text each of those files gets. The cap rarely binds: gold
 * file options average 132 characters. Cutting the summary that fills them
 * does bind, and costs query terms the judgment needs, so the saving here came
 * from admitting fewer files rather than from describing each one less.
 */
const OPTION_CHARS = 230;

function symbolLabel(file: IndexedFile, s: SymbolDef, chars = 85): string {
  const label = `${s.owner ? s.owner + "." : ""}${s.name}`;
  return `${label}${s.doc ? ": " + s.doc : ""}`.slice(0, chars);
}

/** A file as one option of the file-location question. */
export function fileOption(
  file: IndexedFile,
  query: string,
): { id: string; text: string } {
  const terms = new Set(tokenize(query));
  const ordered = [...file.symbols].sort(
    (a, b) =>
      tokenize(symbolLabel(file, b)).filter((t) => terms.has(t)).length -
      tokenize(symbolLabel(file, a)).filter((t) => terms.has(t)).length,
  );
  const summary = ordered.find((s) => s.doc)?.doc ?? file.summary;
  return {
    id: `f:${file.path}`,
    text: `${file.path}: ${ordered
      .slice(0, 4)
      .map((s) => s.name)
      .join(" ")} ${summary.slice(0, 120)}`.slice(0, OPTION_CHARS),
  };
}

/**
 * What the location and symbol questions look for. `owner` is the default and
 * the measured one. `involved` serves `--wide`, where an audit wants callers,
 * tests and configuration as well as the owner. `usages` serves a query that
 * asks for call sites; see `wantsUsages`.
 */
export type Lens = "owner" | "involved" | "usages";
const LOCATION: Record<Lens, string> = {
  owner:
    "Which location most directly implements `query`? Prefer executing owners to callers, tests or mentions, unless those are requested.",
  involved:
    "Which location is most involved in `query`, by implementing, calling, configuring or testing it?",
  usages:
    "Which location calls or uses the behavior in `query`? Prefer call sites to its definition.",
};
const DEFINITION: Record<Lens, string> = {
  owner:
    "Which definition in `$CARD` owns the behavior in `query`? Prefer executing logic. Keep any specified backend or role.",
  involved:
    "Which definition in `$CARD` owns or takes part in the behavior in `query`? Prefer executing logic.",
  usages:
    "Which definition in `$CARD` calls or uses the behavior in `query`? Prefer the call site to the definition.",
};

/** The file-location question over one group of options. */
export function locationQuestion(
  id: string,
  group: readonly { id: string; text: string }[],
  lens: Lens = "owner",
): Judgment {
  return {
    id,
    context: "",
    question: {
      type: "choice",
      instructions: LOCATION[lens],
      criteria: Object.fromEntries([
        ["none", "None plausibly implements it."],
        ...group.map((o, i) => [`p${i}`, o.text]),
      ]),
    },
  };
}

/**
 * Whether a file judgment is worth pointing an agent at. Replayed against
 * blind relevance judgments of 22 agent-task queries, files passing this bar
 * with no ranked region were useful 43% of the time and lifted useful-file
 * recall from 0.46 to 0.55 at about 1.5 extra files per query.
 */
export function plausible(judged: RankedFile["judged"]): boolean {
  return (
    judged !== undefined &&
    judged.file >= 0.2 &&
    judged.file / (judged.file + judged.none || 1) >= 0.5
  );
}

export function propose(
  corpus: Corpus,
  retrieval: RetrievalOutput,
  query: string,
  lens: Lens = "owner",
): Proposal {
  const expanded = expandReferences(corpus, retrieval);
  const groups = directoryGroups(corpus);
  // Admission is measured, not assumed: on the dev set the best gold file sits
  // inside the lexical top 64 for 34 of 40 queries and the top 96 buys one
  // more, while reference expansion admits none that lexical ranking missed.
  // Expansion still scores files; it just no longer pays for a menu option.
  const paths = new Set(retrieval.files.slice(0, ADMITTED).map((f) => f.path));
  const items: Judgment[] = [],
    choices = new Map<string, string[]>(),
    symbols = new Map<string, SymbolDef[]>();
  const directories = new Map<string, string[]>(),
    macro = new Map<string, { represented: number; total: number }>();
  for (const [dir, members] of groups) {
    directories.set(
      dir,
      members.map((f) => f.path),
    );
    const lex = [...members].sort(
      (a, b) =>
        (retrieval.byPath.get(b.path)?.fused ?? 0) -
        (retrieval.byPath.get(a.path)?.fused ?? 0),
    );
    const reps = [...new Set([...lex.slice(0, 2), members.at(-1)!])];
    if (!reps.length) continue;
    macro.set(dir, { represented: reps.length, total: members.length });
    items.push({
      id: `m:${dir}`,
      context:
        `${dir}/ (${reps.length} of ${members.length} files shown)\n` +
        reps
          .map(
            (f) =>
              `${path.posix.relative(dir, f.path)}: ${f.symbols
                .slice(0, 3)
                .map((s) => s.name)
                .join(" ")}`,
          )
          .join("\n")
          .slice(0, 260),
      question: {
        type: "choice",
        instructions:
          "Does the source inventory in `$CARD` suggest where to inspect for `query`? Omitted files are unknown, not negative evidence.",
        criteria: {
          focus: "Likely owns the requested behavior.",
          explore: "Plausible but sparse or ambiguous evidence.",
          defer:
            "Shown files primarily implement a different behavior or backend.",
        },
      },
    });
  }
  items.push({
    id: "kind",
    context: "",
    question: {
      type: "choice",
      instructions: "What kind of artifact does `query` ask for?",
      criteria: KIND_CHOICES,
    },
  });
  const selected = [...paths].map((p) => corpus.byPath.get(p)!);
  const fileOptions = selected.map((file) => fileOption(file, query));
  for (let offset = 0; offset < fileOptions.length; offset += PER_QUESTION) {
    const group = fileOptions.slice(offset, offset + PER_QUESTION),
      id = `file:${offset}`;
    choices.set(
      id,
      group.map((o) => o.id),
    );
    items.push(locationQuestion(id, group, lens));
  }
  return {
    items,
    selected,
    directories,
    symbols,
    expanded,
    choices,
    macro,
    lens,
  };
}

/**
 * Symbol menus for the given files.
 *
 * `labels` is the menu width. Request 1 buys breadth with it: eight narrow
 * menus localize more files than three wide ones, because a file with no menu
 * contributes no symbol evidence at all and falls back to chunk lexical score.
 * The conditional follow-up spends it the other way, on one file that request 1
 * could not localize.
 */
export function proposeSymbols(
  corpus: Corpus,
  files: readonly Pick<RankedFile, "path">[],
  query: string,
  proposal: Proposal,
  labels = 32,
): Judgment[] {
  const items: Judgment[] = [];
  const symbols = proposal.symbols;
  const symbolFiles = files.slice(0, 8).map((f) => f.path);
  for (const p of symbolFiles) {
    const file = corpus.byPath.get(p)!;
    if (!file.symbols.length) continue;
    const local = new Bm25Index(
      file.symbols.map((s, i) => ({
        id: String(i),
        terms: termFreq(symbolLabel(file, s, 240)),
      })),
    );
    const byQuery = Math.round(labels * 0.625);
    const best = new Set(local.search(query, byQuery).map((h) => Number(h.id)));
    if (file.symbols.length <= labels)
      file.symbols.forEach((_, i) => best.add(i));
    else {
      // A stride sample, so a definition no query term reaches is still offered.
      for (
        let i = 0;
        best.size < labels && i < file.symbols.length;
        i += Math.max(1, Math.floor(file.symbols.length / (labels - byQuery)))
      )
        best.add(i);
    }
    const offered = [...best]
      .sort((a, b) => a - b)
      .map((i) => file.symbols[i]!);
    symbols.set(file.path, offered);
    items.push({
      id: `s:${file.path}`,
      context: file.path,
      question: {
        type: "choice",
        instructions: DEFINITION[proposal.lens],
        criteria: Object.fromEntries([
          ["none", "None implements it."],
          ...offered.map((s, i) => [`s${i}`, symbolLabel(file, s)]),
        ]),
      },
    });
  }
  return items;
}

export function rankFiles(
  corpus: Corpus,
  retrieval: RetrievalOutput,
  proposal: Proposal,
  answers: ReadonlyMap<string, Answer>,
  prior: (path: string) => number,
): RankedFile[] {
  const max = retrieval.files[0]?.fused || 1,
    semanticScores = new Map<string, number>();
  const raw = new Map<string, { file: number; none: number }>();
  for (const [id, ids] of proposal.choices) {
    const a = answers.get(id);
    if (a?.type !== "choice") throw new Error(`Missing location choice: ${id}`);
    // Odds against `none`, not share of the batch peak. Batches are scored
    // independently, so dividing by the peak hands 1.0 to whichever file won a
    // batch of otherwise irrelevant files, and buries a strong owner that
    // happened to share a batch with a stronger one.
    const none = a.probabilities.none ?? 0;
    ids.forEach((target, i) => {
      const p = a.probabilities[`p${i}`] ?? 0;
      semanticScores.set(target, p / (p + none || 1));
      raw.set(target, { file: p, none });
    });
  }
  const macroScores = new Map<string, number>();
  for (const [dir, members] of proposal.directories) {
    const a = answers.get(`m:${dir}`);
    const value =
      a?.type === "choice"
        ? a.probabilities.focus! + 0.35 * a.probabilities.explore!
        : 0;
    for (const p of members) macroScores.set(p, value);
  }
  return corpus.files
    .map((file) => {
      const semantic = semanticScores.get(`f:${file.path}`),
        dir = macroScores.get(file.path) ?? 0;
      const lex = (retrieval.byPath.get(file.path)?.fused ?? 0) / max,
        reference = proposal.expanded.get(file.path) ?? 0;
      const sources = [
        semantic !== undefined ? "jev-file" : "jev-macro",
        ...(lex ? ["lexical"] : []),
        ...(reference ? ["reference"] : []),
      ];
      return {
        path: file.path,
        score:
          (0.62 * (semantic ?? dir * 0.45) +
            0.12 * dir +
            0.25 * lex +
            0.05 * reference) *
          Math.sqrt(prior(file.path)),
        semantic: semantic ?? 0,
        retrieval: lex,
        sources,
        ...(raw.has(`f:${file.path}`)
          ? { judged: raw.get(`f:${file.path}`)! }
          : {}),
      };
    })
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

function sourceLines(file: IndexedFile): Map<number, string> {
  if (file.source !== undefined)
    return new Map(file.source.split("\n").map((s, i) => [i + 1, s]));
  const lines = new Map<number, string>();
  for (const c of file.chunks)
    c.text.split("\n").forEach((s, i) => lines.set(c.start + i, s));
  return lines;
}

function wholeDefinition(
  file: IndexedFile,
  s: SymbolDef,
  lines: ReadonlyMap<number, string>,
): Chunk | undefined {
  if (!s.end || s.kind === "class" || s.end - s.line >= 95) return;
  const text = Array.from(
    { length: s.end - s.line + 1 },
    (_, i) => lines.get(s.line + i) ?? "",
  ).join("\n");
  if (text.length > 3600) return;
  return { path: file.path, start: s.line, end: s.end, text };
}

export function localize(
  corpus: Corpus,
  files: readonly RankedFile[],
  proposal: Proposal,
  answers: ReadonlyMap<string, Answer>,
  retrieval: RetrievalOutput,
  query: string,
  prior: (path: string) => number,
  limit: number,
): Candidate[] {
  const queues: Candidate[][] = [];
  for (const [rank, ranked] of files.slice(0, 10).entries()) {
    const file = corpus.byPath.get(ranked.path)!;
    const local = new Bm25Index(
      file.chunks.map((c) => ({ id: chunkId(c), terms: termFreq(c.text) })),
    );
    const hits = local.searchTokens(tokenize(query), file.chunks.length),
      lexical = new Map(
        hits.map((h) => [h.id, h.score / (hits[0]?.score || 1)]),
      );
    const answer = answers.get(`s:${file.path}`),
      lines = sourceLines(file);
    const hot =
      answer?.type === "choice"
        ? (proposal.symbols.get(file.path) ?? []).map((s, i) => {
            const indent = (n: number) =>
              lines.get(n)?.match(/^\s*/)?.[0].length ?? 0;
            const next = file.symbols.find(
              (o) => o.line > s.line && indent(o.line) <= indent(s.line),
            );
            return {
              s,
              end: s.end ?? (next?.line ?? file.lines + 1) - 1,
              p: answer.probabilities[`s${i}`] ?? 0,
            };
          })
        : [];
    const peak = Math.max(
      0.1,
      answer?.type === "choice" ? (answer.probabilities.none ?? 0) : 0,
      ...hot.map((s) => s.p),
    );
    let chunks = [...file.chunks];
    const winner = [...hot]
      .filter((h) => h.s.kind !== "class" && h.p >= 0.15)
      .sort((a, b) => b.p - a.p)[0];
    const parent =
      winner &&
      file.symbols.findLast(
        (s) =>
          s.kind === "function" &&
          s.line < winner.s.line &&
          (s.end ?? 0) >= (winner.s.end ?? winner.s.line),
      );
    const whole =
      (parent && wholeDefinition(file, parent, lines)) ||
      (winner ? wholeDefinition(file, winner.s, lines) : undefined);
    if (whole)
      chunks = [
        whole,
        ...chunks.filter(
          (c) =>
            !(
              Math.max(
                0,
                Math.min(c.end, whole.end) - Math.max(c.start, whole.start) + 1,
              ) /
                Math.min(c.end - c.start + 1, whole.end - whole.start + 1) >=
              0.85
            ),
        ),
      ];
    const scored = chunks
      .map((chunk) => {
        const semantic = Math.max(
          0,
          ...hot.map((h) =>
            h.s.kind !== "class" &&
            chunk.end >= h.s.line &&
            chunk.start <= h.end
              ? Math.min(1, h.p / peak) * (chunk.start <= h.s.line ? 1 : 0.85)
              : 0,
          ),
        );
        return {
          chunk,
          score:
            ranked.score +
            0.18 * (0.4 * (lexical.get(chunkId(chunk)) ?? 0) + semantic),
          sources: [
            ...ranked.sources,
            ...(semantic > 0.03 ? ["jev-symbol"] : []),
            ...(chunk === whole ? ["whole-definition"] : []),
          ],
        };
      })
      .sort((a, b) => b.score - a.score || a.chunk.start - b.chunk.start);
    const pinned =
      winner &&
      scored.find(
        (c) => c.chunk.start <= winner.s.line && c.chunk.end >= winner.s.line,
      );
    const ordered = pinned
      ? [pinned, ...scored.filter((c) => c !== pinned)]
      : scored;
    queues.push(ordered.slice(0, rank < 2 ? 5 : rank < 5 ? 3 : 2));
  }
  const out: Candidate[] = [],
    seen = new Set<string>();
  const add = (c: Candidate): void => {
    if (!seen.has(chunkId(c.chunk))) {
      seen.add(chunkId(c.chunk));
      out.push(c);
    }
  };
  // Reserve one region for every selected file before letting large owners dominate.
  const reserve = Math.min(4, Math.floor(limit / 5));
  for (const queue of queues)
    if (queue[0] && out.length < limit - reserve) add(queue[0]);
  const remaining = queues
    .flatMap((q) => q.slice(1))
    .sort((a, b) => b.score - a.score);
  for (const c of remaining) if (out.length < limit - reserve) add(c);
  const escapedFiles = new Set<string>();
  for (const hit of retrieval.codeHits) {
    if (out.length >= limit) break;
    const p = hit.id.slice(0, hit.id.lastIndexOf(":"));
    if (escapedFiles.has(p) || seen.has(hit.id) || prior(p) < 0.8)
      continue;
    const chunk = corpus.byPath
      .get(p)!
      .chunks.find((c) => chunkId(c) === hit.id)!;
    if (
      out.some(
        (c) =>
          c.chunk.path === p &&
          Math.max(
            0,
            Math.min(c.chunk.end, chunk.end) -
              Math.max(c.chunk.start, chunk.start) +
              1,
          ) /
            Math.min(
              c.chunk.end - c.chunk.start + 1,
              chunk.end - chunk.start + 1,
            ) >=
            0.85,
      )
    )
      continue;
    add({ chunk, score: 0, sources: ["lexical-escape"] });
    escapedFiles.add(p);
  }
  for (const c of queues.flat().sort((a, b) => b.score - a.score))
    if (out.length < limit) add(c);
  return out.slice(0, limit);
}
