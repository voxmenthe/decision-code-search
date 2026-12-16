/**
 * Where the top answer is used, read off the index at no request cost.
 *
 * The search ranks the code that implements a behavior, because that is what
 * an agent needs first: in coding-agent trials, listing callers,
 * tests and helpers alongside the owner raised file recall without making
 * agents faster or more accurate. The next thing an agent does with an owner
 * is grep for its name. This does that grep for it, over text already in
 * memory, and prints a handful of locations.
 *
 * Like `inbound.ts` it matches identifier text, not resolved references, and
 * uses the same rules for which names are distinctive enough to be worth it.
 * A method name is stricter: `propose` is defined by every proposer, so a
 * bare `.propose(` says nothing about which one is called. A method counts
 * only when one file defines it; otherwise its class stands in. Only source
 * files count as uses: a name in a citation file or a plan is not a caller.
 */
import { roleOf, type Role } from "./artifacts.ts";
import { MAX_DEFINERS, MIN_NAME, isProtocol } from "./inbound.ts";
import type { Corpus, SymbolDef } from "./types.ts";
import { isSourceFile } from "./walk.ts";

export interface UsedBy {
  /** The definition whose uses are listed, as `Owner.name` when it has one. */
  symbol: string;
  /** First reference in each referring file, implementation before tests. */
  refs: { path: string; line: number; role: Role }[];
  /** Referring files in total; `refs` is capped. */
  files: number;
}

const DEFINITION_LINE =
  /^\s*(?:export\s+)?(?:async\s+)?(?:def|class|function|fn|func|struct|interface|type)\s/;
const IMPORT_LINE =
  /^\s*(?:from\s+\S+\s+import\b|import\b|#include\b|using\b|use\b)|\brequire\(/;

const usable = (name: string): boolean =>
  name.length >= MIN_NAME && !isProtocol(name);

/** Uses of the definition a region starts or sits in, or undefined if none is distinctive. */
export function usedBy(
  corpus: Corpus,
  region: { path: string; start: number; end: number },
  max = 5,
): UsedBy | undefined {
  const file = corpus.byPath.get(region.path);
  if (!file) return undefined;
  const inside = file.symbols.filter(
    (s) => s.line >= region.start && s.line <= region.end,
  );
  const enclosing = file.symbols.findLast(
    (s) => s.line <= region.start && (s.end ?? file.lines) >= region.start,
  );
  const own = [...inside, ...(enclosing ? [enclosing] : [])];
  const classes = own.flatMap((s) =>
    file.symbols.filter((c) => !c.owner && c.name === s.owner),
  );
  const candidates = [...own, ...classes].filter((s) => usable(s.name));
  if (!candidates.length) return undefined;
  const names = new Set(candidates.map((s) => s.name));
  const definers = new Map<string, number>();
  for (const f of corpus.files)
    for (const name of new Set(f.symbols.map((s) => s.name)))
      if (names.has(name)) definers.set(name, (definers.get(name) ?? 0) + 1);
  const chosen: SymbolDef | undefined = candidates.find(
    (s) => (definers.get(s.name) ?? 0) <= (s.owner ? 1 : MAX_DEFINERS),
  );
  if (!chosen) return undefined;
  const pattern = new RegExp(
    `(?<![\\w$])${chosen.name.replaceAll("$", "\\$")}(?![\\w$])`,
  );
  const first = new Map<string, number>();
  for (const chunk of corpus.chunks) {
    if (chunk.path === file.path || first.has(chunk.path)) continue;
    if (!isSourceFile(chunk.path)) continue;
    if (!chunk.text.includes(chosen.name)) continue;
    const lines = chunk.text.split("\n");
    const index = lines.findIndex(
      (line) =>
        pattern.test(line) &&
        !DEFINITION_LINE.test(line) &&
        !IMPORT_LINE.test(line),
    );
    if (index >= 0) first.set(chunk.path, chunk.start + index);
  }
  if (!first.size) return undefined;
  const rank = (role: Role) => (role === "impl" ? 0 : 1);
  const refs = [...first]
    .map(([path, line]) => ({ path, line, role: roleOf(path) }))
    .sort(
      (a, b) =>
        rank(a.role) - rank(b.role) ||
        a.path.localeCompare(b.path) ||
        a.line - b.line,
    );
  return {
    symbol: chosen.owner ? `${chosen.owner}.${chosen.name}` : chosen.name,
    refs: refs.slice(0, max),
    files: refs.length,
  };
}
