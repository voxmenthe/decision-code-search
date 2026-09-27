import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { on } from "node:events";
import { emitKeypressEvents, type Key } from "node:readline";
import type { ReadStream, WriteStream } from "node:tty";
import type { SearchOutput } from "./types.ts";

const languages: Record<string, "python" | "cpp" | "javascript"> = {
  ".py": "python",
  ".pyi": "python",
  ".c": "cpp",
  ".h": "cpp",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".cu": "cpp",
  ".cuh": "cpp",
  ".metal": "cpp",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".ts": "javascript",
  ".tsx": "javascript",
};

const paint = (style: string, text: string): string =>
  `\u001b[${style}m${text}\u001b[0m`;

async function highlightSource(
  file: string,
  source: string,
): Promise<string[]> {
  const extension = path.extname(file).toLowerCase();
  const language = languages[extension];
  if (!language) return source.split("\n");
  const loaders = {
    python: () => import("@lezer/python"),
    cpp: () => import("@lezer/cpp"),
    javascript: () => import("@lezer/javascript"),
  };
  const { parser } = await loaders[language]();
  const syntax =
    language === "javascript"
      ? parser.configure({
          dialect: [
            extension === ".ts" || extension === ".tsx" ? "ts" : "",
            extension === ".jsx" || extension === ".tsx" ? "jsx" : "",
          ]
            .filter(Boolean)
            .join(" "),
        })
      : parser;
  const { highlightCode, tagHighlighter, tags } = await import(
    "@lezer/highlight"
  );
  const theme = tagHighlighter([
    { tag: tags.keyword, class: "35" },
    { tag: tags.string, class: "32" },
    { tag: tags.comment, class: "2" },
    { tag: [tags.number, tags.bool, tags.null], class: "33" },
    { tag: [tags.function(tags.variableName), tags.typeName], class: "36" },
  ]);
  let rendered = "";
  highlightCode(
    source,
    syntax.parse(source),
    theme,
    (text, style) => {
      rendered += style ? paint(style.replaceAll(" ", ";"), text) : text;
    },
    () => {
      rendered += "\n";
    },
  );
  return rendered.split("\n");
}

export async function renderResults(
  output: Pick<SearchOutput, "root" | "results">,
  options: {
    cwd: string;
    color: boolean;
    hyperlinks?: boolean;
    /** Print the full judged region for this many leading results. */
    bodies?: number;
    /** One line per result, for a calling agent rather than a reader. */
    compact?: boolean;
    /** Rank, score and location on one line, the headline beneath; no source, no styling. */
    bare?: boolean;
  },
): Promise<string[]> {
  const files = new Map<string, { lines: string[]; highlighted: string[] }>();
  const style = options.color ? paint : (_style: string, text: string) => text;
  const blocks: string[] = [];
  // Implementation is the default reading; only the exceptions are labelled.
  const tag = (r: { role?: string }) =>
    r.role && r.role !== "impl" ? `[${r.role}]` : "";
  if (options.compact)
    return output.results.map((r, i) =>
      [
        i + 1,
        r.score.toFixed(2),
        `${r.path}:${r.start}-${r.end}`,
        tag(r),
        r.headline ?? "",
      ]
        .filter((part) => part !== "")
        .join(" "),
    );
  if (options.bare)
    return output.results.map((r, i) => {
      const line = `${String(i + 1).padStart(2)}  ${r.score.toFixed(2)}  ${r.path}:${r.start}-${r.end}${tag(r) ? "  " + tag(r) : ""}`;
      return r.headline ? `${line}\n    ${r.headline}` : line;
    });
  for (const [i, result] of output.results.entries()) {
    const file = path.resolve(output.root, result.path);
    let source = files.get(file);
    if (!source) {
      const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
      const lines = text.split("\n");
      source = {
        lines,
        highlighted: options.color ? await highlightSource(file, text) : lines,
      };
      files.set(file, source);
    }
    let first = Math.max(1, result.start - 2);
    let last = Math.min(source.lines.length, result.start + 2);
    while (first <= last && !source.lines[first - 1]!.trim()) first++;
    while (last >= first && !source.lines[last - 1]!.trim()) last--;
    const width = String(last).length;
    const preview = source.highlighted
      .slice(first - 1, last)
      .map((line, j) => {
        const number = first + j;
        const selected = number === result.start;
        const gutter = `    ${selected ? ">" : " "} ${String(number).padStart(width)} |`;
        return `${style(selected ? "1;33" : "2", gutter)} ${line}`;
      })
      .join("\n");
    const rank = `${String(i + 1).padStart(2)}  ${result.score.toFixed(2)}`;
    const relative = path.relative(options.cwd, file);
    const displayPath =
      path.isAbsolute(relative) || relative.startsWith(`..${path.sep}`)
        ? relative
        : `.${path.sep}${relative}`;
    const location = style("1;36", `${displayPath}:${result.start}`);
    const linkedLocation = options.hyperlinks
      ? `\u001b]8;;${pathToFileURL(file).href}#${result.start}\u001b\\${location}\u001b]8;;\u001b\\`
      : location;
    const range = `(lines ${result.start}–${result.end})${tag(result) ? " " + tag(result) : ""}`;
    // The judged region itself, not a re-chunking of the file around it.
    const body =
      i < (options.bodies ?? 0)
        ? source.highlighted
            .slice(result.start - 1, result.end)
            .map((line, j) => {
              const number = result.start + j;
              const gutter = `    ${String(number).padStart(String(result.end).length)} |`;
              return `${style("2", gutter)} ${line}`;
            })
            .join("\n")
        : "";
    blocks.push(
      `${style("2", rank)}  ${linkedLocation}  ${style("2", range)}${preview ? "\n" + preview : ""}${body ? "\n" + style("2", "    ---") + "\n" + body : ""}`,
    );
  }
  return blocks;
}

export async function showResults(
  blocks: readonly string[],
  options: { input: ReadStream; output: WriteStream; signal?: AbortSignal },
): Promise<void> {
  const { input, output, signal } = options;
  const write = (text: string) =>
    new Promise<void>((resolve, reject) => {
      output.write(text, (error) => (error ? reject(error) : resolve()));
    });
  if (signal?.aborted || !blocks.length) return;
  if (
    !input.isTTY ||
    !output.isTTY ||
    process.env.TERM === "dumb" ||
    blocks.length <= 5
  ) {
    await write(blocks.join("\n\n") + "\n");
    return;
  }
  const wasRaw = input.isRaw;
  const wasFlowing = input.readableFlowing === true;
  emitKeypressEvents(input);
  const keys = on(input, "keypress", { signal, close: ["end", "close"] });
  let shown = 5;
  const prompt = () =>
    write(
      `-- More (${shown}/${blocks.length}) -- Space: +5 · Enter/↓: +1 · Esc/q/Ctrl-C: quit`,
    );
  try {
    input.setRawMode(true);
    input.resume();
    await write(blocks.slice(0, shown).join("\n\n") + "\n");
    await prompt();
    for await (const [, event] of keys) {
      const key = event as Key;
      if (
        key.name === "escape" ||
        key.name === "q" ||
        (key.ctrl && ["c", "d"].includes(key.name ?? ""))
      )
        break;
      const count =
        key.name === "space" || key.name === "pagedown"
          ? 5
          : ["return", "enter", "down"].includes(key.name ?? "")
            ? 1
            : 0;
      if (!count) continue;
      await write(
        "\r\u001b[2K\n" +
          blocks.slice(shown, shown + count).join("\n\n") +
          "\n",
      );
      shown = Math.min(blocks.length, shown + count);
      if (shown === blocks.length) break;
      await prompt();
    }
  } catch (error) {
    if (!signal?.aborted) throw error;
  } finally {
    await keys.return?.();
    input.setRawMode(wasRaw);
    if (!wasFlowing) input.pause();
    await write("\r\u001b[2K");
  }
}
