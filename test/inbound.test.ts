import { describe, expect, it } from "vitest";
import {
  DEFINITION_WEIGHT,
  computeInbound,
  definitionFactor,
} from "../src/inbound.ts";
import { indexFileText } from "../src/cards.ts";
import { chunkId, type Corpus } from "../src/types.ts";

function corpusOf(files: Record<string, string>): Corpus {
  const indexed = Object.entries(files).map(([path, text]) =>
    indexFileText(path, text, 0, text.length),
  );
  return {
    root: "/tmp/repo",
    files: indexed,
    chunks: indexed.flatMap((f) => f.chunks),
    byPath: new Map(indexed.map((f) => [f.path, f])),
    skippedLarge: 0,
    skippedBudget: 0,
    skipped: [],
    skippedSource: 0,
  };
}

describe("definition-ness", () => {
  it("counts the files that reference what a file defines, not the reverse", () => {
    const inbound = computeInbound(
      corpusOf({
        "rope_utils.py": "def compute_yarn_scaling(freqs):\n    return freqs\n",
        "model_a.py":
          "from rope_utils import compute_yarn_scaling\n\nclass A:\n    def __init__(self):\n        self.r = compute_yarn_scaling(1)\n",
        "model_b.py":
          "from rope_utils import compute_yarn_scaling\n\nclass B:\n    def __init__(self):\n        self.r = compute_yarn_scaling(2)\n",
      }),
    );
    // Two consumers reference the definition; the definition references none.
    expect(inbound["rope_utils.py"]).toBe(2);
    expect(inbound["model_a.py"] ?? 0).toBe(0);
    expect(inbound["model_b.py"] ?? 0).toBe(0);
  });

  it("ignores short and ambiguous names", () => {
    const inbound = computeInbound(
      corpusOf({
        // `run` is under the 5-character floor.
        "a.py": "def run():\n    pass\n",
        "b.py": "run()\n",
        // `shared_helper` is defined in five files, so it is ambiguous.
        "d1.py": "def shared_helper():\n    pass\n",
        "d2.py": "def shared_helper():\n    pass\n",
        "d3.py": "def shared_helper():\n    pass\n",
        "d4.py": "def shared_helper():\n    pass\n",
        "d5.py": "def shared_helper():\n    pass\n",
        "user.py": "shared_helper()\n",
      }),
    );
    expect(inbound["a.py"] ?? 0).toBe(0);
    for (const n of [1, 2, 3, 4, 5]) expect(inbound[`d${n}.py`] ?? 0).toBe(0);
  });

  it("deliberately counts common words that are also symbol names", () => {
    // Not an oversight. Filtering these by document frequency was measured and
    // cost 8-20 points of dev hit@1, so the contamination is kept on purpose;
    // see `inbound.ts`. This test exists so the choice cannot be "fixed" by
    // accident without the measurement being revisited.
    const inbound = computeInbound(
      corpusOf({
        "core.py": "def decoder():\n    pass\n",
        "a.py": "decoder = 1\n",
        "b.py": "self.decoder = None\n",
      }),
    );
    expect(inbound["core.py"]).toBe(2);
  });

  it("never lets the signal outvote a verdict", () => {
    const factor = definitionFactor({ "hot.py": 40, "cold.py": 0 }, [
      "hot.py",
      "cold.py",
    ]);
    expect(factor("cold.py")).toBe(1);
    expect(factor("hot.py")).toBeCloseTo(1 + DEFINITION_WEIGHT, 10);
    // A 0.08 ceiling cannot close a full rubric level, so a region the judge
    // scored a level lower can never overtake on definition-ness alone.
    expect(2 * factor("hot.py")).toBeLessThan(3 * factor("cold.py"));
  });

  it("is inert when nothing among the candidates is referenced", () => {
    const factor = definitionFactor({ "other.py": 9 }, ["a.py", "b.py"]);
    expect(factor("a.py")).toBe(1);
    expect(factor("b.py")).toBe(1);
  });

  it("reproduces the ml2 ordering that motivated it", () => {
    // Recorded release run: the attention class that configures YaRN outscored
    // the module that computes it, 2.587 to 2.501.
    const inbound = { "rope_utils.py": 18, "deepseek_v2.py": 1 };
    const factor = definitionFactor(inbound, [
      "rope_utils.py",
      "deepseek_v2.py",
    ]);
    const configures = 2.587 * factor("deepseek_v2.py");
    const computes = 2.501 * factor("rope_utils.py");
    expect(computes).toBeGreaterThan(configures);
  });

  it("keeps chunk ids stable for files it scores", () => {
    const corpus = corpusOf({ "a.py": "def alpha_helper():\n    pass\n" });
    expect(chunkId(corpus.chunks[0]!)).toContain("a.py");
  });
});
