import type { SymbolDef } from "./types.ts";

const MAX_SYMBOLS = 4096;
const MAX_SIGNATURE_CHARS = 200;
const MAX_DOC_CHARS = 220;
const HEADER = /^(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/;
const DOCSTRING = /^\s*(?:[rRuU])?(?:"""|''')([\s\S]*?)(?:"""|''')/;

interface LineScan {
  /** Byte offset where each line starts. */
  starts: number[];
  /** The line begins a statement: outside strings, brackets and continuations. */
  logical: boolean[];
  /** The line carries a token: not blank, not comment-only outside a string. */
  code: boolean[];
}

/**
 * One character pass recording, per line, whether Python would start a new
 * statement there and whether the line carries any token. Python's block
 * structure is indentation, so these two facts plus indentation locate every
 * definition without building a syntax tree.
 */
function scanLines(lines: readonly string[]): LineScan {
  const starts: number[] = [];
  const logical: boolean[] = [];
  const code: boolean[] = [];
  let offset = 0;
  let depth = 0;
  let triple: string | null = null;
  let continued = false;
  for (const line of lines) {
    starts.push(offset);
    const openedOutsideString = triple === null;
    logical.push(triple === null && depth === 0 && !continued);
    let carries = false;
    let comment = -1;
    let quote: string | null = null;
    let i = 0;
    while (i < line.length) {
      const c = line[i]!;
      if (triple !== null) {
        carries = true;
        if (c === "\\") i += 2;
        else if (line.startsWith(triple, i)) {
          triple = null;
          i += 3;
        } else i++;
        continue;
      }
      if (quote !== null) {
        carries = true;
        if (c === "\\") i += 2;
        else {
          if (c === quote) quote = null;
          i++;
        }
        continue;
      }
      if (c === "#") {
        comment = i;
        break;
      }
      if (c === '"' || c === "'") {
        carries = true;
        const opener = line.slice(i, i + 3);
        if (opener === '"""' || opener === "'''") {
          triple = opener;
          i += 3;
        } else {
          quote = c;
          i++;
        }
        continue;
      }
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
      if (c !== " " && c !== "\t" && c !== "\r") carries = true;
      i++;
    }
    const codePart = (comment < 0 ? line : line.slice(0, comment)).trimEnd();
    continued = triple === null && codePart.endsWith("\\");
    // An unterminated short string cannot cross a line break in Python.
    quote = null;
    if (openedOutsideString && comment === 0) carries = false;
    code.push(carries);
    offset += line.length + 1;
  }
  return { starts, logical, code };
}

/** Offset of the `:` that opens a definition body: depth 0, outside strings. */
function bodyColon(text: string, from: number, to: number): number {
  let depth = 0;
  let quote: string | null = null;
  let triple: string | null = null;
  for (let i = from; i < to; i++) {
    const c = text[i]!;
    if (triple !== null) {
      if (c === "\\") i++;
      else if (text.startsWith(triple, i)) {
        triple = null;
        i += 2;
      }
      continue;
    }
    if (quote !== null) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "#") {
      while (i < to && text[i] !== "\n") i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const opener = text.slice(i, i + 3);
      if (opener === '"""' || opener === "'''") {
        triple = opener;
        i += 2;
      } else quote = c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
    else if (c === ":" && depth === 0) return i;
  }
  return -1;
}

interface OpenDefinition {
  symbol: SymbolDef | undefined;
  indent: number;
  colon: number;
}

export function parsePython(text: string): { symbols: SymbolDef[] } {
  const lines = text.split("\n");
  const { starts, logical, code } = scanLines(lines);
  const endOf = (line: number): number =>
    starts[line]! + lines[line]!.trimEnd().length;

  // Statement boundaries: each entry is a line index that opens a statement,
  // paired with the last line index of that statement that carries a token.
  const statements: { line: number; lastCode: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!logical[i]) continue;
    let last = -1;
    for (let j = i; j < lines.length && (j === i || !logical[j]); j++)
      if (code[j]) last = j;
    if (last >= 0) statements.push({ line: i, lastCode: last });
  }

  const symbols: SymbolDef[] = [];
  const open: OpenDefinition[] = [];
  const owners: string[] = [];
  let previousCode = -1;
  const close = (): void => {
    const definition = open.pop()!;
    owners.pop();
    if (!definition.symbol || previousCode < 0) return;
    definition.symbol.end = Math.max(definition.symbol.line, previousCode + 1);
    const body = text.slice(definition.colon + 1, endOf(previousCode));
    const doc = DOCSTRING.exec(body)?.[1]
      ?.trim()
      .replace(/\s+/g, " ")
      .slice(0, MAX_DOC_CHARS);
    if (doc) definition.symbol.doc = doc;
  };

  for (const [index, statement] of statements.entries()) {
    const line = lines[statement.line]!;
    const indent = line.length - line.trimStart().length;
    while (open.length && indent <= open[open.length - 1]!.indent) close();
    const header = HEADER.exec(line.trimStart());
    if (header) {
      const from = starts[statement.line]! + indent;
      const colon = bodyColon(text, from, endOf(statement.lastCode));
      if (colon >= 0) {
        // Decorators belong to the definition they precede.
        let first = statement.line;
        for (let p = index - 1; p >= 0; p--) {
          const previous = lines[statements[p]!.line]!;
          const trimmed = previous.trimStart();
          if (previous.length - trimmed.length !== indent || trimmed[0] !== "@")
            break;
          first = statements[p]!.line;
        }
        const symbol: SymbolDef | undefined =
          symbols.length < MAX_SYMBOLS
            ? {
                name: header[2]!,
                line: first + 1,
                end: statement.lastCode + 1,
                bodyStart: lineOf(starts, colon),
                kind: header[1] === "class" ? "class" : "function",
                signature: text
                  .slice(from, colon + 1)
                  .replace(/\s+/g, " ")
                  .slice(0, MAX_SIGNATURE_CHARS),
                ...(owners.length ? { owner: owners.join(".") } : {}),
              }
            : undefined;
        if (symbol) symbols.push(symbol);
        open.push({ symbol, indent, colon });
        owners.push(header[2]!);
        previousCode = statement.lastCode;
        continue;
      }
    }
    previousCode = statement.lastCode;
  }
  while (open.length) close();
  return { symbols };
}

function lineOf(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid;
  }
  return low + 1;
}
