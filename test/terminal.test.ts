import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import type { ReadStream, WriteStream } from "node:tty";
import { stripVTControlCharacters } from "node:util";
import { renderResults, showResults } from "../src/terminal.ts";

const temporary: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of temporary.splice(0))
    await rm(dir, { recursive: true, force: true });
});

it.each([
  ["example.py", 'def run():\n    text = "return 23"\n    return 42\n'],
  [
    "example.cpp",
    'int run() {\n    const char* text = "return 23";\n    return 42;\n}\n',
  ],
  [
    "example.ts",
    'function run(): number {\n    const text = "return 23";\n    return 42;\n}\n',
  ],
])("highlights %s without changing source or path text", async (file, text) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "csj-terminal-"));
  temporary.push(root);
  await writeFile(path.join(root, file), text);
  const output = {
    root,
    results: [
      {
        path: file,
        start: 2,
        end: 3,
        headline: "",
        score: 3,
        relevance: 3,
        confidence: 1,
        sources: [],
        role: "impl" as const,
      },
    ],
  };
  const plain = (await renderResults(output, { cwd: root, color: false }))[0]!;
  const colored = (await renderResults(output, { cwd: root, color: true }))[0]!;
  expect(stripVTControlCharacters(colored)).toBe(plain);
  expect(plain).not.toContain("\u001b");
  expect(colored).toContain(`\u001b[1;36m./${file}:2\u001b[0m`);
  expect(colored).toContain('\u001b[32m"return 23"\u001b[0m');
  expect(colored).toContain("\u001b[35mreturn\u001b[0m");
});

it("links to the same file and line from different working directories, with or without color", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "csj-terminal-"));
  temporary.push(workspace);
  const root = path.join(workspace, "mlx-vlm");
  const packageDir = path.join(root, "mlx_vlm");
  await mkdir(packageDir, { recursive: true });
  await mkdir(path.join(root, "other"));
  const file = path.join(packageDir, "model #1.py");
  await writeFile(file, "def generate():\n    return 42\n");
  const output = {
    root,
    results: [
      {
        path: "mlx_vlm/model #1.py",
        start: 2,
        end: 2,
        headline: "",
        score: 3,
        relevance: 3,
        confidence: 1,
        sources: [],
        role: "impl" as const,
      },
    ],
  };
  for (const [cwd, label] of [
    [root, "./mlx_vlm/model #1.py:2"],
    [workspace, "./mlx-vlm/mlx_vlm/model #1.py:2"],
    [packageDir, "./model #1.py:2"],
    [path.join(root, "other"), "../mlx_vlm/model #1.py:2"],
  ] as const) {
    for (const color of [false, true]) {
      const [block] = await renderResults(output, {
        cwd,
        color,
        hyperlinks: true,
      });
      const segments = block!.split("\u001b]8;;");
      expect(segments).toHaveLength(3);
      const [target, styledLabel] = segments[1]!.split("\u001b\\");
      expect(segments[2]!.startsWith("\u001b\\")).toBe(true);
      const url = new URL(target!);
      expect(fileURLToPath(url)).toBe(file);
      expect(url.hash).toBe("#2");
      expect(url.href).toContain("model%20%231.py#2");
      expect(stripVTControlCharacters(styledLabel!)).toBe(label);
      const [plain] = await renderResults(output, { cwd, color: false });
      expect(stripVTControlCharacters(block!)).toBe(plain);
      expect(plain).not.toContain("\u001b");
    }
  }
});

it("keeps multiline docstring contents as strings and preserves internal blank lines", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "csj-terminal-"));
  temporary.push(root);
  await writeFile(
    path.join(root, "example.py"),
    'def run():\n    """Summary.\n\n    return 23\n    """\n    return 42\n\n',
  );
  const output = {
    root,
    results: [
      {
        path: "example.py",
        start: 4,
        end: 6,
        headline: "",
        score: 3,
        relevance: 3,
        confidence: 1,
        sources: [],
        role: "impl" as const,
      },
    ],
  };
  const colored = (await renderResults(output, { cwd: root, color: true }))[0]!;
  const docLine = colored
    .split("\n")
    .find((line) => stripVTControlCharacters(line).includes("4 |"))!;
  expect(docLine).toContain("\u001b[32m    return 23\u001b[0m");
  expect(docLine).not.toContain("\u001b[35m");
  expect(stripVTControlCharacters(colored)).toMatch(/3 \|[ \t]*\n/);
});

it("renders a bare listing without reading source or styling and omits an empty headline", async () => {
  const output = {
    root: "/nowhere",
    results: [
      {
        path: "pkg/a.py",
        start: 4,
        end: 9,
        headline: "Find a stored contact.",
        score: 2.5,
        relevance: 3,
        confidence: 1,
        sources: [],
        role: "impl" as const,
      },
      {
        path: "pkg/b.py",
        start: 1,
        end: 2,
        headline: "",
        score: 0.75,
        relevance: 1,
        confidence: 1,
        sources: [],
        role: "impl" as const,
      },
    ],
  };
  expect(
    await renderResults(output, { cwd: "/nowhere", color: true, bare: true }),
  ).toEqual([
    " 1  2.50  pkg/a.py:4-9\n    Find a stored contact.",
    " 2  0.75  pkg/b.py:1-2",
  ]);
});

function terminal() {
  vi.stubEnv("TERM", "xterm-256color");
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) {
      this.isRaw = mode;
      return this;
    },
  });
  const output = Object.assign(new PassThrough(), { isTTY: true });
  let text = "";
  let firstPage = "";
  output.on("data", (chunk: Buffer) => {
    text += chunk.toString();
    if (!firstPage && text.includes("-- More")) firstPage = text;
  });
  return {
    input,
    output,
    options: {
      input: input as unknown as ReadStream,
      output: output as unknown as WriteStream,
    },
    text: () => text,
    firstPage: () => firstPage,
  };
}
const blocks = Array.from(
  { length: 12 },
  (_, i) => `Result ${i + 1}\n    code`,
);

it.each(["q", "\u001b", "\u0003"])(
  "quits paging on %j and restores terminal input",
  async (key) => {
    const tty = terminal();
    tty.output.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("-- More"))
        queueMicrotask(() => tty.input.write(key));
    });
    await showResults(blocks, tty.options);
    expect(tty.firstPage()).toContain("Result 5\n");
    expect(tty.text()).not.toContain("Result 6\n");
    expect(tty.input.isRaw).toBe(false);
    expect(tty.input.isPaused()).toBe(true);
    expect(tty.input.listenerCount("keypress")).toBe(0);
  },
);

it("reveals five more on Space and one on Down without rebuilding results", async () => {
  const tty = terminal();
  const keys = [" ", "\u001b[B", "q"];
  tty.output.on("data", (chunk: Buffer) => {
    if (chunk.toString().includes("-- More"))
      queueMicrotask(() => tty.input.write(keys.shift()!));
  });
  await showResults(blocks, tty.options);
  expect(tty.firstPage()).not.toContain("Result 6\n");
  expect(tty.text()).toContain("Result 10\n");
  expect(tty.text()).toContain("Result 11\n");
  expect(tty.text()).not.toContain("Result 12\n");
  expect(tty.input.isRaw).toBe(false);
});

it.each(["abort", "end", "error"])(
  "releases raw mode and listeners on %s",
  async (action) => {
    const tty = terminal();
    const controller = new AbortController();
    tty.output.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("-- More"))
        queueMicrotask(() => {
          if (action === "abort") controller.abort();
          else if (action === "end") tty.input.end();
          else tty.input.emit("error", new Error("input failed"));
        });
    });
    const outcome = showResults(blocks, {
      ...tty.options,
      signal: controller.signal,
    });
    if (action === "error")
      await expect(outcome).rejects.toThrow("input failed");
    else await outcome;
    expect(tty.input.isRaw).toBe(false);
    expect(tty.input.listenerCount("keypress")).toBe(0);
  },
);

it("prints redirected output without a pager or raw-mode changes", async () => {
  const tty = terminal();
  tty.output.isTTY = false;
  await showResults(blocks, tty.options);
  expect(tty.text()).toBe(blocks.join("\n\n") + "\n");
  expect(tty.input.isRaw).toBe(false);
  expect(tty.input.listenerCount("keypress")).toBe(0);
});
