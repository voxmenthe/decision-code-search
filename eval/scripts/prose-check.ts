// Free: sanity-check heading sections and cards on a dspy Markdown page and a CPython reST page in .work/repos.
import { readFileSync } from "node:fs";
import { indexFileText } from "../../src/corpus/cards.ts";
import { formatProseCard, proseSections } from "../../src/representations.ts";
for (const [root, rel] of [[".work/repos/dspy", "docs/docs/learn/programming/language_models.md"], [".work/repos/cpython", "Doc/library/asyncio-task.rst"]] as const) {
  const text = readFileSync(`${root}/${rel}`, "utf8");
  const file = indexFileText(rel, text, 0, text.length);
  const secs = proseSections(file);
  console.log(rel, file.lines, "lines", secs.length, "sections");
  for (const s of secs.slice(0, 8)) console.log(`  ${s.start}-${s.end} L${s.level} ${s.trail}`);
  console.log("  card:", formatProseCard(file, "how do I cache language model calls"));
}
