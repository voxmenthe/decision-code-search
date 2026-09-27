/**
 * Definition-ness: how widely a file's defined vocabulary is echoed elsewhere.
 *
 * A file whose symbol names appear throughout the tree is more likely to
 * implement a behavior than a file that merely names symbols defined
 * elsewhere. Without this, the region that *configures* or *delegates to* a
 * behavior outranks the region that computes it — measured on the dev set as
 * the dominant remaining failure (a model's attention class beating the module
 * that computes RoPE scaling, a three-line `encode_image` beating the vision
 * tower it calls).
 *
 * Read the name of this file honestly: it counts *token matches*, not resolved
 * references. A common word that happens to be a symbol name inflates the
 * count — `decoder` is defined as a symbol in exactly one mlx-vlm file yet
 * appears in 116 others, supplying 116 of that file's 127. Filtering names by
 * document frequency to remove exactly that effect was measured and made the
 * primary metric *worse* (hit@1 315 to 295-307 over 359 dev rows, for +3 to +6
 * hit@3), because wide vocabulary echo is itself a decent centrality proxy.
 * The unfiltered count is kept because it measures better, not because it
 * measures what the name suggests.
 *
 * This is deliberately not a symbol graph: no import resolution, no
 * PageRank, no call graph, nothing persisted beyond a count per file. It is
 * computed once during the index build, where the corpus is already in memory,
 * and cached in the index snapshot under the same fingerprint, so a warm query
 * pays nothing. Cold cost is ~130 ms on the largest reference repository.
 */
import type { Corpus } from "./types.ts";

/** Minimum identifier length, matching `expandReferences`. */
export const MIN_NAME = 5;
/** A name defined in more files than this is ambiguous and carries no signal. */
export const MAX_DEFINERS = 4;

/**
 * Language protocol names (`__init__`, `__call__`) are defined by nearly every
 * class and name no behavior, so they are never definition evidence. In a large
 * tree `MAX_DEFINERS` already discards them; excluding them by shape keeps the
 * signal honest in small trees and single-package searches too.
 */
export const isProtocol = (name: string): boolean =>
  name.startsWith("__") && name.endsWith("__");

/** File path to the number of other files whose text contains one of its symbol names. */
export function computeInbound(corpus: Corpus): Record<string, number> {
  const definers = new Map<string, Set<string>>();
  for (const file of corpus.files)
    for (const symbol of file.symbols) {
      if (symbol.name.length < MIN_NAME || isProtocol(symbol.name))
        continue;
      const set = definers.get(symbol.name) ?? new Set<string>();
      set.add(file.path);
      definers.set(symbol.name, set);
    }
  const inbound: Record<string, number> = {};
  for (const file of corpus.files) {
    const referenced = new Set<string>();
    for (const chunk of file.chunks)
      for (const token of new Set(chunk.text.match(/[A-Za-z_]\w*/g) ?? [])) {
        if (token.length < MIN_NAME || isProtocol(token)) continue;
        const targets = definers.get(token);
        if (!targets || targets.size > MAX_DEFINERS) continue;
        for (const target of targets)
          if (target !== file.path) referenced.add(target);
      }
    for (const target of referenced)
      inbound[target] = (inbound[target] ?? 0) + 1;
  }
  return inbound;
}

/**
 * Multiplier for a candidate region, normalised against the most-referenced
 * file among the candidates so the signal cannot outvote the judge's verdict.
 *
 * Normalisation is logarithmic because reference counts are heavy-tailed: on
 * one dev query the candidates ranged from 9 to 127 inbound files, and under
 * linear scaling that single outlier consumed the whole boost range and left
 * every other candidate at effectively no boost. Compressing the tail keeps
 * the signal comparative rather than winner-take-all.
 *
 * The weight was swept offline over 359 recorded dev rows, replaying recorded
 * verdicts so the sweep cost no requests. Log normalisation beat linear on
 * both metrics, and hit@1 has a broad flat plateau: +29 at 0.20, +31 at 0.25,
 * +30 at 0.30, falling to +24 at 0.40. 0.25 is the centre of that plateau.
 * It was chosen on hit@1 alone — the primary metric — and not pushed toward
 * 0.40, where hit@3 keeps rising only by trading away more hit@1 than it buys.
 */
export const DEFINITION_WEIGHT = 0.25;

export function definitionFactor(
  inbound: Record<string, number>,
  paths: readonly string[],
): (path: string) => number {
  const peak = Math.max(0, ...paths.map((p) => inbound[p] ?? 0));
  if (peak === 0) return () => 1;
  const scale = Math.log1p(peak);
  return (path) =>
    1 + DEFINITION_WEIGHT * (Math.log1p(inbound[path] ?? 0) / scale);
}
