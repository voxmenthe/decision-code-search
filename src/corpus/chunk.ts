import type { Chunk } from "./types.ts";

export interface ChunkOptions {
  maxLines?: number;
  maxChars?: number;
  minLines?: number;
}

const MAX_LINES = 120;
const MAX_CHARS = 4000;
const MIN_LINES = 6;
const MAX_LINE_CHARS = 16_000;

const CONTINUATION =
  /^[})\]|;]|^(end|else|elsif|elif|except|finally|catch|until|loop|esac|fi|done|endif|endfor|endwhile|endfunc|enddef|endfunction|endmodule|endclass|endinterface|when)\b/;

/**
 * Indented `def`/`class`/`function` opens its own span. Without this a Python
 * class body collapses into one chunk and its methods can never be selected or
 * judged individually.
 */
function isBoundary(line: string): boolean {
  if (line.length === 0) return false;
  if (line[0] === " " || line[0] === "\t") {
    const t = line.trimStart();
    if (/^(?:async\s+)?(?:def|class)\s+[A-Za-z_]/.test(t)) return true;
    if (/^(?:export\s+)?(?:async\s+)?function\s*[A-Za-z_$]/.test(t))
      return true;
    return false;
  }
  return !CONTINUATION.test(line);
}

interface Span {
  start: number;
  end: number;
}

export function codeLineMask(
  path: string,
  lines: readonly string[],
): boolean[] {
  if (!path.endsWith(".py")) return lines.map(() => true);
  let quote: string | undefined;
  return lines.map((line) => {
    const code = quote === undefined;
    if (!line.trimStart().startsWith("#")) {
      for (const match of line.matchAll(/(?<!\\)("""|''')/g)) {
        if (quote === match[1]) quote = undefined;
        else if (quote === undefined) quote = match[1];
      }
    }
    return code;
  });
}

export function chunkFile(
  path: string,
  text: string,
  options: ChunkOptions = {},
): Chunk[] {
  const maxLines = options.maxLines ?? MAX_LINES;
  const maxChars = options.maxChars ?? MAX_CHARS;
  const minLines = options.minLines ?? MIN_LINES;
  const lines = text.split("\n");
  const codeLines = codeLineMask(path, lines);
  if (lines.some((l) => l.length > MAX_LINE_CHARS)) return [];

  const spans: Span[] = [];
  let spanStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    if (spanStart < 0) {
      spanStart = i;
      continue;
    }
    if (codeLines[i] && isBoundary(line)) {
      spans.push({ start: spanStart, end: i });
      spanStart = i;
    }
  }
  if (spanStart >= 0) spans.push({ start: spanStart, end: lines.length });

  const merged: Span[] = [];
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i]!;
    const next = spans[i + 1];
    const prev = merged[merged.length - 1];
    if (span.end - span.start < minLines) {
      if (next && next.end - span.start <= maxLines) {
        spans[i + 1] = { start: span.start, end: next.end };
        continue;
      }
      if (prev && span.end - prev.start <= maxLines) {
        prev.end = span.end;
        continue;
      }
    }
    merged.push({ ...span });
  }

  const out: Chunk[] = [];
  for (const span of merged) {
    let pieceStart = span.start;
    let pieceChars = 0;
    let lastBlank = -1;
    for (let i = span.start; i < span.end; i++) {
      const line = lines[i]!;
      if (i - pieceStart >= maxLines || pieceChars > maxChars) {
        const cut = lastBlank > pieceStart ? lastBlank : i;
        pushChunk(out, path, lines, pieceStart, cut);
        pieceStart = cut;
        pieceChars = 0;
        for (let j = cut; j < i; j++) pieceChars += lines[j]!.length + 1;
        lastBlank = -1;
      }
      if (line.trim() === "") lastBlank = i;
      pieceChars += line.length + 1;
    }
    pushChunk(out, path, lines, pieceStart, span.end);
  }
  return out;
}

function pushChunk(
  out: Chunk[],
  path: string,
  lines: string[],
  start: number,
  end: number,
): void {
  let a = start;
  let b = end;
  while (a < b && lines[a]!.trim() === "") a++;
  while (b > a && lines[b - 1]!.trim() === "") b--;
  if (a >= b) return;
  out.push({ path, start: a + 1, end: b, text: lines.slice(a, b).join("\n") });
}

const COMMENT_ONLY = /^(?:#|\/\/|\/\*|\*\/|\*(?!\w))/;

/**
 * The judged card for a region, with the bytes that carry no evidence removed:
 * trailing whitespace, shared indentation, blank runs and comment-only lines
 * after the region's first code line. A leading comment block is the region's
 * own explanation, so it stays. Strings and Python docstrings are untouched,
 * and every code line survives in source order.
 */
export function compactRegion(path: string, text: string): string {
  const lines = text.split("\n").map((line) => line.trimEnd());
  const code = codeLineMask(path, lines);
  const indents = lines
    .filter((line) => line)
    .map((line) => line.length - line.trimStart().length);
  const dedent = indents.length ? Math.min(...indents) : 0;
  const out: string[] = [];
  let afterFirstCodeLine = false;
  let pendingBlank = false;
  for (const [i, line] of lines.entries()) {
    if (!line) {
      pendingBlank = true;
      continue;
    }
    const comment = code[i] === true && COMMENT_ONLY.test(line.trimStart());
    if (comment && afterFirstCodeLine) continue;
    if (!comment) afterFirstCodeLine = true;
    if (pendingBlank && out.length) out.push("");
    pendingBlank = false;
    out.push(line.slice(dedent));
  }
  if (out.length) return out.join("\n");
  const first = lines.find((line) => line.trim());
  return first === undefined ? text : first.trim();
}

export function headlineOf(text: string, max = 110): string {
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    return t.length > max ? t.slice(0, max - 3) + "..." : t;
  }
  return "";
}
