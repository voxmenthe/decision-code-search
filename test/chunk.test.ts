import { expect, it } from "vitest";
import { chunkFile, codeLineMask, compactRegion } from "../src/chunk.ts";

const cases: [string, string, string, string][] = [
  [
    "dedents by the shallowest code line and strips trailing spaces",
    "body.py",
    "    def worker(job):   \n        return run(job)\n",
    "def worker(job):\n    return run(job)",
  ],
  [
    "collapses runs of blank lines and drops blank edges",
    "gaps.py",
    "\n\na = 1\n\n\n\nb = 2\n\n",
    "a = 1\n\nb = 2",
  ],
  [
    "keeps the comment block that introduces the region and drops later ones",
    "notes.py",
    "# why this exists\n# second line\nvalue = compute()\n# an aside\nreturn value\n",
    "# why this exists\n# second line\nvalue = compute()\nreturn value",
  ],
  [
    "drops C-style comment-only lines after the first code line",
    "notes.ts",
    "const a = 1;\n// aside\n/* block */\n * continued\nconst b = 2;\n",
    "const a = 1;\nconst b = 2;",
  ],
  [
    "leaves a Python docstring verbatim, including its hash lines",
    "doc.py",
    'def run():\n    """Summary.\n\n    # not a comment\n    """\n    return 1\n',
    'def run():\n    """Summary.\n\n    # not a comment\n    """\n    return 1',
  ],
  [
    "returns the first line when the region is nothing but comments",
    "all.py",
    "\n   # only a note   \n   # and another\n",
    "# only a note\n# and another",
  ],
  [
    "never returns an empty string",
    "blank.py",
    "\n\n   \n",
    "\n\n   \n",
  ],
];

it.each(cases)("%s", (_name, path, text, expected) => {
  expect(compactRegion(path, text)).toBe(expected);
});

it("preserves every code line, in order, for every chunk of a mixed fixture", () => {
  const fixtures: Record<string, string> = {
    "worker.py": `# module note
import os


class Runner:
    """Run jobs.

    # looks like a comment
    """

    # about the method
    def run(self, jobs):
        # inline note
        results = []

        for job in jobs:
            results.append(job())
        return results


def helper():
    return 1
`,
    "client.ts": `/* header */
export function send(body: string) {
  // encode first
  const payload = encode(body);

  /* then post */
  return post(payload);
}
`,
  };
  for (const [path, text] of Object.entries(fixtures))
    for (const chunk of chunkFile(path, text)) {
      const lines = chunk.text.split("\n");
      const mask = codeLineMask(path, lines);
      const kept = compactRegion(path, chunk.text).split("\n");
      const expected = lines
        .map((line) => line.trimEnd())
        .filter(
          (line, i) =>
            line.trim() && !(mask[i] && /^(?:#|\/\/|\/\*|\*\/|\*(?!\w))/.test(line.trimStart())),
        )
        .map((line) => line.trim());
      expect(kept.filter((line) => line.trim()).map((line) => line.trim())).toEqual(
        expect.arrayContaining(expected),
      );
      // Order is preserved: the kept code lines are a subsequence of the source.
      let cursor = -1;
      for (const line of kept.filter((l) => l.trim()).map((l) => l.trim())) {
        cursor = lines.findIndex(
          (source, i) => i > cursor && source.trim() === line,
        );
        expect(cursor).toBeGreaterThanOrEqual(0);
      }
    }
});
