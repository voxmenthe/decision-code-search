import { parseArgs } from "node:util";
import path from "node:path";
import { ABSENT_BELOW, search, VERSION } from "./search.ts";
import { renderResults, showResults } from "./terminal.ts";

const HELP = `csj — semantic code search with a bounded Jev budget

Usage: csj "behavior to find" [-d REPO] [--json]

  -d, --dir PATH       override search root (default: current directory)
  -n, --top N          result limit (default: 5)
  -f, --files          show unique files with their best judged region
      --bodies N       also print the full source of the top N regions
      --bare           plain listing: rank, score and path:start-end, headline beneath
      --compact        one line per result: rank score path:start-end headline
      --fresh          recompute instead of reusing a stored answer
      --mode MODE      smart (default) or lexical (offline)
      --candidates N   final code regions to judge (10–100; default: 24)
      --no-cache       read source and rebuild indexes without cache I/O
      --pager          reveal results five at a time in an interactive terminal
      --no-color       disable color and syntax highlighting
      --json           structured results, timing, and measured token usage
  -v, --verbose        print stage timing and token usage
  -h, --help           show this help
      --version        print version

Repeating a query reuses a stored answer for free until the tree changes.
For agent wrappers use --compact, or --bodies 2 when the agent will read the
top hit anyway; both avoid a second round trip to open the file.

Smart mode sends source excerpts to Jev and requires TYPESAFE_API_KEY.
CSJ_CACHE_DIR overrides ~/.cache/csj; CSJ_MODEL defaults to jev-1.13.0.
With --pager, Space shows 5 more results; Enter/↓ shows 1; Esc/q/Ctrl-C quits.
Pipes, JSON, --bare and --compact never page. NO_COLOR disables styling.
Exit codes: 0 results; 1 no results; 2 usage, filesystem, or API error.
`;

export async function run(
  argv: readonly string[],
  signal?: AbortSignal,
): Promise<{
  stdout: string;
  stderr: string;
  code: number;
  blocks?: string[];
}> {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        dir: { type: "string", short: "d" },
        top: { type: "string", short: "n" },
        files: { type: "boolean", short: "f" },
        bodies: { type: "string" },
        bare: { type: "boolean" },
        compact: { type: "boolean" },
        fresh: { type: "boolean" },
        mode: { type: "string" },
        candidates: { type: "string" },
        "no-cache": { type: "boolean" },
        pager: { type: "boolean" },
        "no-color": { type: "boolean" },
        json: { type: "boolean" },
        verbose: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
      },
    });
    if (values.help) return { stdout: HELP, stderr: "", code: 0 };
    if (values.version) return { stdout: `${VERSION}\n`, stderr: "", code: 0 };
    if (positionals.length !== 1)
      throw new Error("Pass exactly one quoted query. See csj --help.");
    if (values.bare && values.compact)
      throw new Error("--bare and --compact are mutually exclusive");
    const mode = values.mode ?? "smart";
    if (mode !== "smart" && mode !== "lexical")
      throw new Error("--mode must be smart or lexical");
    const top = values.top === undefined ? 5 : Number(values.top);
    if (!Number.isInteger(top) || top < 1 || top > 100)
      throw new Error("--top must be an integer from 1 to 100");
    const bodies = values.bodies === undefined ? 0 : Number(values.bodies);
    if (!Number.isInteger(bodies) || bodies < 0 || bodies > top)
      throw new Error("--bodies must be an integer from 0 to --top");
    const root = values.dir ? path.resolve(values.dir) : process.cwd();
    const output = await search(positionals[0]!, {
      root,
      mode,
      top: values.files ? Math.max(40, top) : top,
      candidates:
        values.candidates === undefined ? 24 : Number(values.candidates),
      noCache: values["no-cache"],
      fresh: values.fresh,
      signal,
    });
    if (values.files)
      output.results = output.results
        .filter((r, i, all) => all.findIndex((x) => x.path === r.path) === i)
        .slice(0, top);
    const stats = Object.values(output.stats);
    const summary = `${Math.round(output.timing.totalMs)} ms · ${stats.reduce((a, s) => a + s.requests, 0)} requests · ${stats.reduce((a, s) => a + s.inputTokens, 0)} input / ${stats.reduce((a, s) => a + s.outputTokens, 0)} output tokens\n`;
    const terminalOutput =
      Boolean(process.stdout.isTTY) && process.env.TERM !== "dumb";
    const blocks = values.json
      ? undefined
      : await renderResults(output, {
          cwd: process.cwd(),
          hyperlinks: terminalOutput,
          color:
            terminalOutput && !process.env.NO_COLOR && !values["no-color"],
          bodies,
          compact: values.compact,
          bare: values.bare,
        });
    // Plain layouts are for reading or parsing straight through; they never page.
    const plain = Boolean(values.compact || values.bare);
    const header = values.bare
      ? `query: ${JSON.stringify(positionals[0])}   root: ${values.dir ?? "."}   mode: ${mode}\n`
      : "";
    const listing = blocks
      ? blocks.join(plain ? "\n" : "\n\n") + (blocks.length ? "\n" : "")
      : "";
    const stdout = values.json
      ? JSON.stringify(output, null, 2) + "\n"
      : header + (header && listing ? "\n" : "") + listing;
    return {
      stdout,
      blocks: values.pager && !plain ? blocks : undefined,
      stderr:
        (mode === "smart" && output.absent
          ? `csj: nothing examined answers this (answerExists ${(output.answerExists ?? 0).toFixed(2)}, absent below ${ABSENT_BELOW}); the behavior may not be in this tree.\n`
          : output.evidence === "weak" && mode === "smart"
            ? `csj: no strong match among candidates examined (answerExists ${(output.answerExists ?? 0).toFixed(2)}).\n`
            : "") +
        (output.counts.skippedBudget
          ? `csj: omitted ${output.counts.skippedBudget} auxiliary files to bound index size (8 MiB auxiliary / 50,000 total files); use -d to focus on those directories.\n`
          : "") +
        summary +
        (values.verbose ? JSON.stringify(output.timing) + "\n" : ""),
      code: output.results.length ? 0 : 1,
    };
  } catch (error) {
    return {
      stdout: "",
      stderr: `csj: ${error instanceof Error ? error.message : String(error)}\n`,
      code: 2,
    };
  }
}

export async function main(): Promise<void> {
  const controller = new AbortController();
  const cancel = (): void => controller.abort(new Error("Search cancelled"));
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const outcome = await run(process.argv.slice(2), controller.signal);
    process.exitCode = outcome.code;
    if (outcome.blocks) {
      await showResults(outcome.blocks, {
        input: process.stdin,
        output: process.stdout,
        signal: controller.signal,
      });
    } else if (outcome.stdout) {
      await new Promise<void>((resolve, reject) =>
        process.stdout.write(outcome.stdout, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    }
    if (outcome.stderr) process.stderr.write(outcome.stderr);
  } catch (error) {
    process.stderr.write(
      `csj: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}
