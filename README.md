# code-search-jev

Semantic code search for agents and people. Ask about a behavior in plain
English; get ranked source files with exact line ranges, chosen by a judgment
model that reads your code (jev).

```sh
npm install -g code-search-jev
csj "charging judge usage even when response parsing fails" -d /path/to/repo
```
(the `-d` flag isto optionally specify a directory to search in - 
the default is the current directory)

Requires **Node 22.18+**, Git for Git-aware discovery, and an exported
`TYPESAFE_API_KEY`. Smart search sends selected source excerpts and file
inventories to [Jev](https://docs.typesafe.ai); `--mode lexical` runs entirely
offline. Nothing is generated or rewritten, no `.env` file is read, and no
background process, embedding service, or paid indexing is involved.

## What it does

1. **Discovers** the tree through `git ls-files`, honoring ignore rules and
   excluding dependencies, build output, binaries, symlinks, credential files
   and `.env*`.
2. **Indexes** every file once: definitions with their spans and docstrings,
   prose extracted from comments and docs, chunks cut at definition boundaries,
   and a per-file *definition-ness* count. The snapshot is cached under a
   content fingerprint, so a warm query pays nothing to rebuild it.
3. **Retrieves** candidates lexically over four channels (code, prose, symbol
   names, paths) fused by reciprocal rank, so an English query can reach
   identifiers it never spells out.
4. **Routes** with one Jev request: directory inventories, 16-option file
   menus over the lexical top 64, symbol menus for the leading files, and one
   question about what kind of artifact the query wants.
5. **Localizes** exact regions inside the ranked files, pinning whole
   definitions the symbol menus selected, then **judges** each region against
   a four-level rubric in a second request.
6. **Assembles** the final ranking from the verdict, the lexical score, the
   artifact prior and the definition-ness prior, and prints paths, line ranges
   and previews.

A third request is issued only when the ranked leaders had no symbol menu in
request 1. When nothing examined answers the query, one bounded recall round
(at most two more requests) shows the judge files it has not yet seen and
judges regions from any it finds plausible. Repeating a question on an
unchanged tree costs nothing: the answer is served from a local cache.

## What makes it good

- **It judges instead of generating.** Jev answers structured questions with
  calibrated probabilities: which of these files, which definition in this
  file, how directly this region answers the query. Every result is a real
  location in your tree.
- **Small, bounded requests.** Mean cost on the development set is about
  17,900 input tokens and 2.5 requests per query, with warm search around
  750 ms. Every request is packed under a 48,000-byte envelope before it is
  sent, and cold indexing runs 0.3–1.2 s on repositories of 240–1,550 files.
- **English reaches code.** Lexical rank alone is a poor guide to where an
  answer lives: on the development set the gold file sits in the lexical top 8
  on only 52% of queries. Four fused channels turn that into a candidate set
  wide enough for the judgment to work with, and the judgment does the ranking.
- **A structural prior for one integer per file.** Definition-ness counts how
  many other files mention a symbol a file defines. It keeps the module that
  *computes* a behavior ahead of the class that merely *configures* it, and was
  the single largest measured improvement during development: +31 hit@1 over
  359 development rows in offline replay. It costs about 130 ms at cold index
  time on the largest reference repository and nothing on warm queries, and it
  is capped so it can never outvote a judged verdict by a full rubric level.
- **It knows what kind of thing you asked for.** One question decides whether
  the query wants implementation, tests, examples, documentation or
  configuration. The answer selects the verdict rubric and applies a symmetric
  path prior: asking for a test demotes the code under test, not only the
  reverse. It takes effect only when the model is at least 0.6 confident *and*
  the query's own words corroborate it, because measured over 262 runs every
  wrong non-implementation answer was one the query never asked for.
- **Files compete against "none", not against each other.** File relevance is
  `p / (p + none)` rather than a share of the batch winner, so a strong owner
  that shares a menu with a stronger one keeps the standing its own evidence
  earned.
- **Repeats are free.** A stored answer is keyed on the index fingerprint, the
  model, the tool version, the query and the budget, so no edit to any indexed
  file can serve a stale result and there is no expiry to tune. Measured: 0.19 s
  and 0 requests on a repeat, against 0.75 s and 2 requests for the first ask,
  with identical ranking.
- **It says when it did not find it.** `answerExists` is the judge's own
  highest probability that any examined region is direct evidence. Below 0.40
  the recall round runs first; if the result is still below 0.30 the CLI says
  so on stderr. On the release evidence it flags 29 of 30 verified absent-feature
  probes and wrongly flags 3 of 481 positive rows; the ranked regions are
  printed either way. When source files were left out of the index, the note
  says so instead of calling the behavior absent.
- **Output shaped for agents.** `--compact` prints one line per result,
  `--bodies N` prints the full judged region for the top N results, and
  `--json` includes every judged candidate, routing states and measured token
  usage, so a wrapper needs no second round trip to open the file. Results
  that are tests, docs, examples or configuration are tagged `[test]`, `[doc]`,
  `[example]` or `[config]`, an `also:` line names files the judge found
  plausible that have no listed region, and a `used by` line lists where the
  top implementation result is referenced. Neither line costs a request.
- **Owners by default, callers on request.** A search ranks the code that
  implements a behavior. A query that asks for callers ("who calls X", "call
  sites of X", "where is X used?") ranks call sites instead, and `--wide`
  judges callers, tests and helpers too and labels each result's role.
- **Missed semantic requests fail loudly.** A failed semantic request is a
  failure, never a silent lexical fallback. There are no automatic paid
  retries, malformed provider answers throw, and Ctrl-C cancels and settles
  active requests.
- **Measured.** Development, challenge and two untouched
  validation sets with source-verified labels; labels never read at runtime;
  nothing tuned after observing validation; every rejected change recorded.
  See [eval/RESULTS.md](eval/RESULTS.md) for the numbers and
  [docs/DESIGN.md](docs/DESIGN.md) for why each method was chosen.

Measured on the release build, warm index, pinned to `jev-1.13.0`:

| Set | hit@1 | hit@3 | MRR | region hit@1 | mean input tokens | mean requests | mean search ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| Development, 360 rows | 322 | 338 | 0.923 | 90 / 90 | 17,886 | 2.49 | 749 |
| Diagnostic challenge, 63 rows | 63 | 63 | 1.000 | 50 / 63 | 17,559 | 2.54 | 758 |
| Untouched validation, 28 rows | 26 | 28 | 0.952 | 26 / 28 | 16,634 | 2.21 | 853 |
| Untouched validation on an unseen repository, 30 rows | 23 | 26 | 0.822 | 20 / 30 | 19,247 | 2.47 | 760 |

## Use

```sh
csj "recycling freed Metal buffers" -d /path/to/mlx
csj "how are remote rollouts cancelled" --json
csj "tests for presence penalties" -d /path/to/mlx-lm -f
csj "encoding images with a vision tower" --compact
csj "yarn rope scaling" --bodies 2
csj "attention masks" -n 20 --pager
csj "lookup email" --bare --mode lexical
csj "every place that retries a failed rollout" --wide
csj "who calls the merge proposer"
```

The default root is the current directory, including when invoked inside a
larger Git checkout. Terminal results use paths relative to the invocation
directory, so `-d vendor/dspy` prints `./vendor/dspy/...:line`. Interactive
output adds OSC 8 file hyperlinks with absolute destinations and line fragments
while keeping these relative labels; hyperlinks remain active with
`--no-color`, and pipes, JSON and `TERM=dumb` contain no hyperlink escapes.

Results are separated by a blank line and show the start line (marked `>`) plus
up to two source lines above and below. Blank lines at the preview edges are
removed; internal blank lines and source line numbers are preserved. JSON paths
are relative to the search root. `--bare` drops the previews, styling and
hyperlinks: a header naming the query, root and mode, then one line per result
with rank, score and `path:start-end`, and the headline beneath it.

Every ranked result prints at once. The default limit is 5; use `-n 20` for
more. With `--pager`, interactive terminals show **five results first**.
**Space** reveals five more; **Enter** or **↓** reveals one more; **Esc**, **q**
or **Ctrl-C** quits. Paging only reveals already-ranked results and never calls
Jev again. Pipes, JSON, `--bare`, `--compact` and noninteractive terminals never
wait for keys.

| Option | Meaning |
|---|---|
| `-d, --dir PATH` | Search-root override |
| `-n, --top N` | Result limit, default 5 (10 with `--wide`) |
| `-f, --files` | Unique files with their best judged region |
| `--wide` | For "find all" questions: always run the recall round with a larger pool, judge callers, tests and helpers as well as the owner, and label each result's role; at most 8 requests and 150k input tokens per search |
| `--bodies N` | Also print full source of the top N regions (0 ≤ N ≤ `--top`) |
| `--bare` | Plain listing: header, then `rank score path:start-end` with the headline beneath |
| `--compact` | One line per result: `rank score path:start-end headline` |
| `--fresh` | Recompute instead of reusing a stored answer |
| `--mode smart\|lexical` | Jev-assisted or offline search |
| `--candidates N` | Final region budget, 10–100; default 24 |
| `--no-cache` | Rebuild without cache reads or writes; also bypasses the answer cache |
| `--pager` | Reveal results five at a time in an interactive terminal |
| `--no-color` | Disable styling and syntax highlighting |
| `--json` | Results, timing and provider usage |
| `-v, --verbose` | Additional timing detail |

## Reading the output

JSON `evidence` is a heuristic summary of the best region judgment, **not a
calibrated correctness probability**. `answerExists` and `absent` come from the
judge's own probability that some examined region is direct evidence: a low
value means the examined regions do not answer the query, **not** proof that
the repository lacks the behavior. `files` contains routing candidates, which
need not be final judged matches; use `results` for returned evidence and
`candidates` for every judged region in judging order. Each result carries a
`role` read from its path (`impl`, `test`, `doc`, `example` or `config`); with
`--wide`, an `impl` path is refined by the judge to `impl`, `caller`, `helper`
or `test`. `lens` is `owner`, `usages` for a caller query, or `involved` with
`--wide`. `also` lists plausible files with no region in `results`. `usedBy`,
when present, names the top implementation result's definition and up to five
source files that reference it (`files` gives the total); it matches
identifier text, not resolved references. `recall` is present when the
recall round ran and names the files whose regions it judged. `skipped` lists
up to 50 of the largest files the index left out, source first; `counts` gives
the totals.

Exit codes: 0 results, 1 no results, 2 input, filesystem or provider failure.

## Caches and boundaries

`CSJ_CACHE_DIR` overrides `~/.cache/csj` (or `$XDG_CACHE_HOME/csj`). A
canonical root plus a file-list, size, mtime and ctime fingerprint invalidates
derived data on edits, additions or deletions. Cache writes are atomic, private
(mode 0600) and disposable. `CSJ_MODEL` overrides the pinned `jev-1.13.0`; JSON
usage records the resolved provider model.

The answer cache is keyed on that index fingerprint plus the model, the tool
version, the query, the mode, `top`, `candidates` and `--wide`. There is no expiry, only
a 512-answer bound pruned oldest-first. `--fresh` recomputes one query;
`--no-cache` bypasses all caching.

Discovery limits: 64 MiB of recognized source, 8 MiB of auxiliary text, 50,000
files, 4 MiB per source file and 512 KiB per auxiliary file. Source files over
512 KiB whose head reads as generated (a generator header or minified lines)
are excluded like `.min.js`. Exceeding the source budget fails clearly with a
suggestion to narrow with `-d`; every other omission is listed in JSON
`skipped`, and unindexed source files are also named on stderr.
Without Git, the fallback walker uses built-in exclusions, not custom
ignore-file parsing.

Reference expansion and definition-ness are **not a language server or a call
graph**. Both match identifier text against definition names and ignore any
name defined in more than four files or shorter than five characters; language
protocol names such as `__init__` are excluded outright. External imports,
inheritance, dynamic dispatch and re-exports are not resolved. They are
navigation hints, not proof of runtime dispatch. Source inventories and symbol
menus are bounded; omitted definitions remain reachable through code retrieval,
but recall is not guaranteed.

## Development

```sh
npm ci
npm test            # builds dist/, then 93 tests with the provider stubbed; no network
npm run typecheck   # tsc --noEmit, strict
npm run lint        # oxlint --deny-warnings
npm link            # a global `csj` that runs this checkout's dist/
```

The command runs compiled JavaScript: `npm run build` emits `dist/` from
`src/`, and `bin/csj.mjs` imports it. `npm test` and `npm pack` build first.
After editing `src/`, run `npm run build` so a linked `csj` and the evaluation
scripts see the change.

Runtime dependencies are pinned exactly. The Lezer grammars decide chunk
boundaries, so bumping one changes which regions are judged and invalidates the
recorded evaluation; bump them only when re-running the evaluation is on the
table. `@types/node` is held at 22.x to match the `engines` floor rather than
the installed runtime.

### Evaluation

The labeled query sets in `eval/*.json` name public reference repositories,
such as `mlx`, by their clone directory name. Clone the ones a set names side
by side under one directory, pass it as `--reference-root`, and run a set:

```sh
export CSJ_MODEL=jev-1.13.0
node eval/run.mjs --reference-root /path/to/your/repos --sets queries --repeats 3 --out runs/dev
node eval/report.mjs --runs dev
```

Each run records the commit of every checkout it used in its `metadata.json`,
and queries that carry `sourceHashes` refuse to run if the labeled source has
changed. Runs are saved incrementally under the ignored `eval/runs/`; the other
`eval/*.mjs` scripts describe their usage in their headers. See
[eval/RESULTS.md](eval/RESULTS.md) for every repository and the full procedure
behind the numbers above.

Jev follows the official [Choice](https://docs.typesafe.ai/primitives/choice)
and [multiple-question](https://docs.typesafe.ai/primitives) contracts. Python
syntax is parsed locally with
[Lezer Python](https://github.com/lezer-parser/python).

## License

Apache-2.0; see [LICENSE](LICENSE). The [NOTICE](NOTICE) file carries the
attribution that Section 4(d) of the license requires copies and derivative
works to preserve.
