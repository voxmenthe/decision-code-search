// Free: print the prose file card for each Markdown/reST path given. Usage: node eval/scripts/card-check.ts FILE...
import { readFileSync } from "node:fs";
import { indexFileText } from "../../src/corpus/cards.ts";
import { formatProseCard } from "../../src/representations.ts";
for (const p of process.argv.slice(2)) {
  const text = readFileSync(p, "utf8");
  console.log(formatProseCard(indexFileText(p.split("/").slice(-2).join("/"), text, 0, text.length), "pip install no matching distribution"));
}
