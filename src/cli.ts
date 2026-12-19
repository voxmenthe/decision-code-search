/**
 * Command-line interface for `dcs` (decision code search).
 * Preserves csj's compact agent output contract while adding round-2's two
 * recommendations: matching line on each `used by` entry and printing one body
 * by default when the top result is high-confidence.
 */
import { parseArgs } from "node:util";
import { PRESET_DESIGNS } from "./policy.ts";
import { search, VERSION, type SearchResult } from "./search.ts";

const HELP = `Usage: dcs <query> [options]

Options:
  -d, --dir <path>      Search root directory (default: .)
  -n, --top <count>     Maximum ranked results (default: 10)
  --mode <mode>         smart | lexical (default: smart)
  --design <id>         Design preset (${Object.keys(PRESET_DESIGNS).join(", ")})
  --bodies <count>      Number of top result bodies to print (default: 1 when high-confidence)
  --compact             One line per result without bodies
  --bare                Minimal unstyled listing
  --json                Emit full structured JSON
  --fresh               Bypass answer cache
  --no-cache            Bypass index and answer caches
  -V, --version         Print version
  -h, --help            Show help
`;

/** Lexical mode has no confidence signal, so it never counts as confident. */
function confidentTop(result: SearchResult): boolean {
  return (
    result.mode === "smart" &&
    !result.absent &&
    (result.results[0]?.direct ?? 0) >= 0.70
  );
}

/** Skipped docs matter only when the answer may be in them, so a confident answer stays quiet. */
export function skippedDocsWarning(result: SearchResult): string {
  if (result.counts.skippedProse === 0 || confidentTop(result)) return "";
  return `dcs: ${result.counts.skippedProse} Markdown/reST file(s) exceeded size caps and were not indexed; aim -d at a docs folder to index up to 192 MiB of docs, 4 MiB per file\n`;
}

export function formatTextOutput(
  result: SearchResult,
  opts: { compact?: boolean; bare?: boolean; bodies?: number } = {},
): string {
  const lines: string[] = [];
  const bodiesCount =
    opts.bodies !== undefined
      ? opts.bodies
      : opts.compact || opts.bare
        ? 0
        : confidentTop(result)
          ? 1
          : 0;

  for (const [i, r] of result.results.entries()) {
    const roleTag = r.role !== "impl" ? ` [${r.role}]` : "";
    if (opts.bare) {
      lines.push(`${r.path}:${r.start}-${r.end}${roleTag}`);
      continue;
    }
    const loc = `${r.path}:${r.start}-${r.end}${roleTag}`;
    const head = r.headline ? `  ${r.headline}` : "";
    lines.push(`${loc}${head}`);
    if (i < bodiesCount && r.text) {
      const bodyLines = r.text.split("\n").slice(0, 60);
      for (const [offset, text] of bodyLines.entries()) {
        lines.push(`  ${String(r.start + offset).padStart(4)} | ${text}`);
      }
    }
  }
  if (result.also.length && !opts.bare) {
    lines.push(`also: ${result.also.join(", ")}`);
  }
  if (result.usedBy && result.usedBy.refs.length && !opts.bare) {
    lines.push(`used by (${result.usedBy.symbol}):`);
    for (const ref of result.usedBy.refs) {
      const matchLine = ref.text ? `  ${ref.text.trim()}` : "";
      lines.push(`  ${ref.path}:${ref.line}${matchLine}`);
    }
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: "string", short: "d", default: "." },
      top: { type: "string", short: "n", default: "10" },
      mode: { type: "string", default: "smart" },
      design: { type: "string" },
      bodies: { type: "string" },
      compact: { type: "boolean", default: false },
      bare: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      fresh: { type: "boolean", default: false },
      "no-cache": { type: "boolean", default: false },
      version: { type: "boolean", short: "V", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (values.help || !positionals.length) {
    process.stdout.write(HELP);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  const query = positionals.join(" ");
  const mode = values.mode === "lexical" ? "lexical" : values.mode === "smart" ? "smart" : undefined;
  if (!mode) throw new Error(`Invalid --mode: ${values.mode}`);
  const designKey = values.design as keyof typeof PRESET_DESIGNS | undefined;
  if (designKey !== undefined && !(designKey in PRESET_DESIGNS))
    throw new Error(`Unknown --design: ${designKey}`);
  const bodies = values.bodies !== undefined ? Number(values.bodies) : undefined;
  if (bodies !== undefined && (!Number.isInteger(bodies) || bodies < 0))
    throw new Error(`Invalid --bodies: ${values.bodies}`);

  const result = await search(query, {
    root: values.dir,
    mode,
    design: designKey,
    top: Number(values.top),
    fresh: values.fresh,
    noCache: values["no-cache"],
  });
  if (values.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (result.counts.skippedSource > 0) {
    process.stderr.write(
      `dcs: ${result.counts.skippedSource} source file(s) exceeded size caps and were not indexed\n`,
    );
  }
  process.stderr.write(skippedDocsWarning(result));
  if (result.absent && result.counts.skippedSource === 0) {
    process.stderr.write(
      `dcs: no examined region directly answered the query (answerExists=${result.answerExists.toFixed(2)}); behavior may be absent\n`,
    );
  }
  process.stdout.write(
    formatTextOutput(result, {
      compact: values.compact,
      bare: values.bare,
      bodies,
    }),
  );
}
