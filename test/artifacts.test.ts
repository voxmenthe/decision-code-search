import { describe, expect, it } from "vitest";
import {
  ARTIFACTS,
  KIND_CHOICES,
  corroborated,
  isKind,
  rubricFor,
  type ArtifactKind,
} from "../src/artifacts.ts";
import { pathPrior } from "../src/retrieve.ts";

const KINDS = Object.keys(KIND_CHOICES) as ArtifactKind[];

describe("artifact table", () => {
  it("demotes whichever side of a row the answered kind is not about", () => {
    const cases: [string, ArtifactKind, number][] = [
      ["tests/test_scoring.py", "tests", 1],
      ["tests/test_scoring.py", "implementation", 0.55],
      ["examples/chat.py", "examples", 1],
      ["examples/chat.py", "implementation", 0.6],
      ["docs/guide.md", "documentation", 1],
      ["README.md", "implementation", 0.6],
      ["pyproject.toml", "configuration", 1],
      ["pyproject.toml", "implementation", 0.75],
      ["src/engine.py", "implementation", 1],
      // Asking for a test demotes the code under test, not only the reverse.
      ["src/engine.py", "tests", 0.55],
      ["src/engine.py", "examples", 0.6],
      // Two rows disagree with the request: it is neither docs nor a test.
      ["src/scoring_test.py", "documentation", 0.55 * 0.6],
      ["docs/guide.md", "tests", 0.6 * 0.55],
    ];
    for (const [path, kind, expected] of cases)
      expect(
        pathPrior(path, "generate tokens", kind),
        `${path} as ${kind}`,
      ).toBeCloseTo(expected, 10);
  });

  it("never demotes the other side on the query's word alone", () => {
    // `spec` and `fixture` show up in queries that want neither, so a cue may
    // only lift its own tree's suppression.
    expect(pathPrior("src/engine.py", "the test for scoring")).toBeCloseTo(1, 10);
    expect(pathPrior("src/engine.py", "read the config schema")).toBeCloseTo(
      1,
      10,
    );
  });

  it("falls back to the query's own words when no kind is answered", () => {
    expect(pathPrior("tests/test_scoring.py", "generate tokens")).toBeCloseTo(
      0.55,
      10,
    );
    expect(
      pathPrior("tests/test_scoring.py", "the test that checks scoring"),
    ).toBeCloseTo(1, 10);
    expect(pathPrior("docs/guide.md", "readme for the sampler")).toBeCloseTo(
      1,
      10,
    );
  });

  it("reads rows that no kind names from the query alone, even once a kind is answered", () => {
    // `benchmarks/` and `assets/` are not artifact kinds a query can ask for,
    // so an answered kind must not silently un-suppress them.
    expect(pathPrior("benchmarks/run.py", "generate tokens", "implementation")).
      toBeCloseTo(0.75, 10);
    expect(
      pathPrior("benchmarks/run.py", "the throughput benchmark", "implementation"),
    ).toBeCloseTo(1, 10);
    expect(pathPrior("assets/templates/page.py", "render a page", "implementation")).
      toBeCloseTo(0.5, 10);
  });

  it("demotes vendored code under every common spelling", () => {
    // One row, one meaning: code the repository vendors rather than writes.
    // `mlx/3rdparty/pocketfft.h` outranked the repository's own FFT entry
    // points because only `third_party` was matched.
    for (const path of [
      "mlx/3rdparty/pocketfft.h",
      "src/thirdparty/zlib.c",
      "src/third_party/zlib.c",
      "vendor/lib/parse.go",
    ])
      expect(pathPrior(path, "fast fourier transform"), path).toBeCloseTo(
        0.5,
        10,
      );
    // The cue still lifts its own suppression.
    expect(
      pathPrior("mlx/3rdparty/pocketfft.h", "the vendored fft library"),
    ).toBeCloseTo(1, 10);
  });

  it("multiplies the rows a path matches", () => {
    // tests/ (0.55) and fixtures/ (0.5) both apply.
    expect(pathPrior("tests/fixtures/sample.py", "generate tokens")).toBeCloseTo(
      0.55 * 0.5,
      10,
    );
  });

  it("gives every kind a verdict rubric and fails loud on anything else", () => {
    for (const kind of KINDS) {
      const rubric = rubricFor(kind);
      expect(rubric.direct.length).toBeGreaterThan(0);
      expect(rubric.adjacent.length).toBeGreaterThan(0);
    }
    expect(() => rubricFor("wrapper" as ArtifactKind)).toThrow(
      /Unknown artifact kind/,
    );
    expect(isKind("tests")).toBe(true);
    expect(isKind("wrapper")).toBe(false);
    expect(isKind("toString")).toBe(false);
  });

  it("only lets a kind take effect when the query named it", () => {
    expect(corroborated("tests", "tests comparing presence penalties")).toBe(
      true,
    );
    expect(
      corroborated("documentation", "documentation showing how to launch"),
    ).toBe(true);
    // Judged `documentation` for a query about code, and `tests` for a query
    // about a grader: both misfires the query itself contradicts.
    expect(
      corroborated(
        "documentation",
        "the mechanism that stops fine-tuning from destroying what the base model knows",
      ),
    ).toBe(false);
    expect(
      corroborated(
        "tests",
        "deciding whether a model response satisfies each grading criterion",
      ),
    ).toBe(false);
    // Implementation is the default and needs no corroboration.
    expect(corroborated("implementation", "anything at all")).toBe(true);
  });

  it("keeps every row a suppression, never a boost", () => {
    for (const row of ARTIFACTS) {
      expect(row.factor).toBeGreaterThan(0);
      expect(row.factor).toBeLessThan(1);
      // A kinded row needs rubric text; `rubricFor` is what reads it.
      if (row.kind) expect(rubricFor(row.kind).direct).toBeTruthy();
    }
    expect(ARTIFACTS.filter((r) => r.kind).map((r) => r.kind).sort()).toEqual(
      KINDS.filter((k) => k !== "implementation").sort(),
    );
  });
});
