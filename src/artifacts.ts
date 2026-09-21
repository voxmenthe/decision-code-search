/**
 * What a query asks for, and how each answer changes retrieval and judging.
 *
 * Lexical retrieval over-proposes tests, documentation and template trees, so
 * each is suppressed unless the query wants it. Before Jev answers, the cue
 * column decides that from the query text; afterwards the answered kind does,
 * which is why `"the test that checks rubric scoring"` works without the word
 * "test" appearing as a bare cue.
 */
export type ArtifactKind =
  | "implementation"
  | "tests"
  | "documentation"
  | "examples"
  | "configuration";

export interface ArtifactRow {
  /** Absent for rows that no query asks for by kind. */
  kind?: ArtifactKind;
  path: RegExp;
  cue: RegExp;
  /** Prior multiplier for whichever side of this row the query is not about. */
  factor: number;
  /** Verdict rubric text for the top level when this kind is requested. */
  direct?: string;
  /** Verdict rubric text for level 1 when this kind is requested. */
  adjacent?: string;
}

export const ARTIFACTS: readonly ArtifactRow[] = [
  {
    kind: "tests",
    path: /(^|\/)(tests?|testing|__tests__|spec)(\/|$)|(^|\/)test_[^/]*$|_test\.[^/]+$|\.test\.[^/]+$/i,
    cue: /\btests?\b|spec|fixture/i,
    factor: 0.55,
    direct: "is the specific test requested",
    adjacent:
      "Only mentions the topic, or is the code under test rather than the test",
  },
  {
    kind: "examples",
    path: /(^|\/)(examples?|samples?|demos?|tutorials?|cookbook)(\/|$)/i,
    cue: /example|sample|demo|tutorial/i,
    factor: 0.6,
    direct: "is the example requested",
    adjacent:
      "Only mentions the topic, or is the library the example calls rather than the example",
  },
  {
    kind: "documentation",
    path: /(^|\/)(docs?|documentation|website|site)(\/|$)|\.(md|rst|txt)$/i,
    cue: /\bdocs?\b|documentation|readme/i,
    factor: 0.6,
    direct: "is the documentation requested",
    adjacent:
      "Only mentions the topic, or is the code described rather than the documentation",
  },
  {
    kind: "configuration",
    path: /\.(toml|ya?ml|json|ini|cfg)$|(^|\/)(ci|\.github)(\/|$)/i,
    cue: /config|setting|schema/i,
    factor: 0.75,
    direct: "defines the configuration requested",
    adjacent:
      "Only mentions the topic, or is code that reads the configuration rather than its definition",
  },
  {
    // `vendor` and the `3rdparty`/`thirdparty` spellings belong here with
    // `third_party`: the row exists to demote code the repository vendors
    // rather than implements, and mlx spells its vendored tree `mlx/3rdparty`.
    path: /(^|\/)(assets?|templates?|fixtures?|third_party|thirdparty|3rdparty|vendor|external|extern|contrib|generated|_generated)(\/|$)/i,
    cue: /asset|template|fixture|vendor/i,
    factor: 0.5,
  },
  {
    path: /(^|\/)(benchmarks?|bench|scripts?|tools?)(\/|$)/i,
    cue: /benchmark|script|tooling/i,
    factor: 0.75,
  },
] as const;

const IMPLEMENTATION = {
  direct: "defines the specific requested behavior",
  adjacent:
    "Only mentions the topic, or has the wrong role or backend for this query",
} as const;

export function rubricFor(kind: ArtifactKind): {
  direct: string;
  adjacent: string;
} {
  if (kind === "implementation") return IMPLEMENTATION;
  const row = ARTIFACTS.find((r) => r.kind === kind);
  if (!row?.direct || !row.adjacent)
    throw new Error(`Unknown artifact kind: ${kind}`);
  return { direct: row.direct, adjacent: row.adjacent };
}

export const KIND_CHOICES: Record<ArtifactKind, string> = {
  implementation: "Code that performs the behavior.",
  tests: "A test that checks the behavior.",
  documentation: "Prose documentation describing it.",
  examples: "A runnable example or demo using it.",
  configuration: "Configuration, schema or build settings for it.",
};

/** `Object.hasOwn`, so an inherited name like `toString` is not a kind. */
/**
 * Whether the query's own words back up an answered kind.
 *
 * A wrong non-implementation kind is expensive: it reshapes the verdict rubric
 * so that code cannot be direct evidence, and demotes every path outside the
 * named tree. Measured over 262 runs, every correct non-implementation answer
 * was also named by the query ("tests comparing...", "documentation showing
 * ..."), and every answer the query did not name was wrong. So the judgment
 * only takes effect when the query corroborates it; implementation, the
 * default, needs no corroboration.
 */
export function corroborated(kind: ArtifactKind, query: string): boolean {
  if (kind === "implementation") return true;
  const row = ARTIFACTS.find((r) => r.kind === kind);
  return row?.cue.test(query) ?? false;
}

export const isKind = (value: string): value is ArtifactKind =>
  Object.hasOwn(KIND_CHOICES, value);
