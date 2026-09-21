import { chunkFile, codeLineMask } from "./chunk.ts";
import type { IndexedFile, SymbolDef } from "./types.ts";
import { parsePython } from "./structure.ts";

// Large modules routinely declare more than forty things, and the one a query
// is about is as likely to be the sixtieth as the fourth.
const MAX_SYMBOLS = 4096;
const MAX_SUMMARY_CHARS = 200;
const MAX_DOC_CHARS = 6000;

const DEFINITION_PATTERNS: RegExp[] = [
  /^(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^class\s+([A-Za-z_]\w*)/,
  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/,
  /^(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function|\w+\s*=>)/,
  /^(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  /^func\s+(?:\([^)]+\)\s+)?([A-Za-z_]\w*)/,
  /^(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
  /^(?:pub\s+)?(?:struct|enum|trait|impl)\s+([A-Za-z_]\w*)/,
  /^(?:template\s*<[^>]*>\s*)?\[\[kernel\]\][\w\s]*?\s([A-Za-z_]\w*)\s*\(/,
  /^(?:class|struct|namespace)\s+([A-Za-z_]\w*)/,
  /^(?:[\w:<>,\s&*]+?)\s+((?:[A-Za-z_]\w*::)+[A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{/,
  /^(?:[\w:<>,\s&*]+?)\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{/,
];

const NOISE_NAMES =
  /^(self|this|args|kwargs|result|data|tmp|temp|out|ret|val|obj|it|cls)$/i;

function collectSymbols(
  lines: readonly string[],
  codeLines: readonly boolean[],
): SymbolDef[] {
  const out: SymbolDef[] = [];
  const classes: { name: string; indent: number }[] = [];
  for (let i = 0; i < lines.length && out.length < MAX_SYMBOLS; i++) {
    if (!codeLines[i]) continue;
    const line = lines[i]!.trimStart();
    if (!line) continue;
    if (line.startsWith("//") || line.startsWith("*") || line.startsWith("/*"))
      continue;
    if (line.startsWith("#") && !line.startsWith("#[")) continue;
    const indent = lines[i]!.length - line.length;
    if (/^(?:async\s+)?(?:class|def)\s/.test(line)) {
      while (classes.length && classes[classes.length - 1]!.indent >= indent)
        classes.pop();
    }
    for (const re of DEFINITION_PATTERNS) {
      const qualified = line.match(re)?.[1];
      if (!qualified) continue;
      const parts = qualified.split("::");
      const name = parts.pop()!;
      if (name.length < 2 || NOISE_NAMES.test(name)) continue;
      const owner = parts.length
        ? parts.join("::")
        : classes.map((c) => c.name).join(".");
      out.push({
        name,
        line: i + 1,
        signature: lines[i]!.trim().slice(0, 150),
        ...(owner ? { owner } : {}),
      });
      if (/^class\s/.test(line)) classes.push({ name, indent });
      break;
    }
  }
  return out;
}

const LICENSE_NOISE =
  /coding[:=]|copyright|licen[sc]e|eslint|prettier|type:\s*ignore|^-\*-/i;

/**
 * Natural-language text carried by the file: module docstring, docstrings,
 * comment prose, and Markdown body. Indexed separately because an English
 * query shares far more vocabulary with this than with code.
 */
function collectDocText(relPath: string, lines: readonly string[]): string {
  if (/\.(md|markdown|rst|txt)$/i.test(relPath)) {
    return lines.join("\n").slice(0, MAX_DOC_CHARS);
  }
  const parts: string[] = [];
  let inBlockString: string | null = null;
  let budget = MAX_DOC_CHARS;
  for (const raw of lines) {
    if (budget <= 0) break;
    const t = raw.trim();
    if (!t) continue;

    if (inBlockString) {
      const close = t.indexOf(inBlockString);
      const body = close >= 0 ? t.slice(0, close) : t;
      if (body) {
        parts.push(body);
        budget -= body.length;
      }
      if (close >= 0) inBlockString = null;
      continue;
    }

    const tripleMatch = t.match(/^[rRbBuUfF]{0,2}("""|''')/);
    if (tripleMatch) {
      const quote = tripleMatch[1]!;
      const after = t.slice(t.indexOf(quote) + 3);
      const close = after.indexOf(quote);
      const body = close >= 0 ? after.slice(0, close) : after;
      if (body) {
        parts.push(body);
        budget -= body.length;
      }
      if (close < 0) inBlockString = quote;
      continue;
    }

    if (
      t.startsWith("#") ||
      t.startsWith("//") ||
      t.startsWith("/*") ||
      t.startsWith("*")
    ) {
      const body = t
        .replace(/^#+\s?/, "")
        .replace(/^\/\/+\s?/, "")
        .replace(/^\/\*+\s?/, "")
        .replace(/\*+\/\s*$/, "")
        .replace(/^\*+\s?/, "")
        .trim();
      if (body.length > 3 && !LICENSE_NOISE.test(body)) {
        parts.push(body);
        budget -= body.length;
      }
    }
  }
  return parts.join("\n").slice(0, MAX_DOC_CHARS);
}

function summarize(docText: string, symbols: readonly SymbolDef[]): string {
  for (const line of docText.split("\n")) {
    const t = line.trim();
    if (t.length > 12 && !LICENSE_NOISE.test(t))
      return t.replace(/\s+/g, " ").slice(0, MAX_SUMMARY_CHARS);
  }
  if (symbols.length)
    return `defines ${symbols
      .slice(0, 8)
      .map((s) => s.name)
      .join(", ")}`;
  return "";
}

export function indexFileText(
  relPath: string,
  text: string,
  mtimeMs: number,
  size: number,
): IndexedFile {
  const lines = text.split("\n");
  const structure = relPath.endsWith(".py") ? parsePython(text) : undefined;
  const symbols =
    structure?.symbols ?? collectSymbols(lines, codeLineMask(relPath, lines));
  const docText = collectDocText(relPath, lines);
  return {
    path: relPath,
    mtimeMs,
    size,
    lines: lines.length,
    summary: summarize(docText, symbols),
    symbols,
    docText,
    chunks: chunkFile(relPath, text),
    source: text,
  };
}
