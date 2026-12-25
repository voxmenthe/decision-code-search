# decision-code-search (`dcs`)

Semantic code search for agents and developers. Ask about a behavior in plain English; get ranked source files and line spans chosen by decision models reading real excerpts from your tree.

```sh
npm install && npm run build
node bin/dcs.mjs "where are retries aborted on cancellation" -d /path/to/repo
```

Requires **Node 22.18+**, Git for Git-aware discovery, [`sgrep`](https://github.com/context-dot-dev/sgrep) on `PATH` for the default hybrid shortlist, and `GEMINI_API_KEY` + `TYPESAFE_API_KEY` exported in the environment (see [.env.example](.env.example)). `--mode lexical` runs entirely offline with zero external calls.

Install `sgrep` from its main branch with `cargo install --git https://github.com/context-dot-dev/sgrep --locked`. The `v0.3.0` tag lacks the `--explain`, `--cache-dir`, and `--no-cache` flags `dcs` passes, so with a build from that tag smart searches fail with `unexpected argument '--explain'`.

## How it works

1. **Parallel local indexing and semantic shortlist.** On every uncached search, `dcs` runs two local steps concurrently:
   - A Git-aware four-channel lexical index (code, prose/comments, symbols, paths) cached under a content fingerprint, indexing source up to 192 MiB / 50,000 files. Other files share an 8 MiB budget (512 KiB per file), and Markdown and reST are admitted first when all of them fit. In a docs folder (at least half Markdown or reST), Markdown and reST share the source budget and cap instead (4 MiB per file). When `dcs` leaves Markdown or reST out and is not confident in its answer, it warns on stderr.
   - Local `sgrep` semantic search over the same root (cancelled immediately if the answer cache hits).
2. **Compact routing (`union@20`).** Builds compact query-focused file cards for the top 20 lexical + `sgrep` union files and asks `gemini-decision-2` (`yesno`) which files implement the requested behavior. The routing instruction is stated once per request; each question only names its file.
3. **Verdict judging (`f2r6`).** Localizes candidate regions inside the top 2 routed files (combining lexical chunks and expanded `sgrep` spans, capped at 6 regions) and scores each with `gemini-decision-2` (`score4`) against one shared score scale.
4. **Conditional escalation (`wideJr6`).** Only when Round 1 finds no strong direct answer (`verdictDirect < 0.15`, ~20–27% of queries), `dcs` escalates: `jev-1.14.0` (`choice16`) screens the next 44 unseen files in `union@64`, and `gemini-decision-2` judges up to 6 new candidate regions.
5. **Agent-shaped output & free repeats.** Prints ranked `path:start-end` locations, automatically inlines the top region body when high-confidence (`direct >= 0.70`), adds `also:` and `used by` (with matching call-site lines), flags likely absence on stderr when `answerExists < 0.05`, and caches answers keyed by index fingerprint, design digest, version, and query.

Every returned location is a real file and line span in the tree. Provider errors fail loudly with no silent paid retries and no silent lexical fallback.

## Measured performance

**v0.3.0 default (`dcs-u20-f2r6-look-widej6`)** adds a second look inside the best files when the first verdict is unconvincing. On 112 unseen GitHub issues (sealed, one look) it raised region@1 from 48 to 60 (`13W/1L`, two-sided p = 0.002) and file@1 from 84 to 87 over v0.2.0, at $0.00076 instead of $0.00057 per query. Vague issue titles trigger it about half the time; on ordinary development queries cost rises 3% on code and falls 2% on docs. `--design dcs-u20-f2r6-shared-widej6` keeps the cheaper v0.2.0 behavior. Latency of the second look is not yet measured.

**v0.2.0 default (`dcs-u20-f2r6-shared-widej6`) vs v0.1.0 (`dcs-u20-f2r4-widej6`).** Answers are live decision-model calls; warm p50 is modeled as in Batch 3 (CLI start + measured warm local work + API latency fitted from the live calls). The confirmation sets were sealed, built after the design was chosen, and run once ([eval/LEDGER.md](eval/LEDGER.md), Frontier 2–4).

| Set | Version | Region/section@1 | File@1 | Absence / False Abs | $/query | Warm p50 |
|---|---|---:|---:|---:|---:|---:|
| Code dev (157q) | v0.1.0 | 79/96 | 128/142 | 15/15 / 4/142 | $0.000567 | 563 ms |
| Code dev (157q) | **v0.2.0** | **83/96** | **131/142** | 15/15 / **0/142** | $0.000571 | 575 ms |
| Code confirm (26q, fresh) | v0.1.0 | 12/20 | 17/20 | 6/6 / 1/20 | $0.000556 | 755 ms |
| Code confirm (26q, fresh) | **v0.2.0** | **14/20** (`2W/0L`) | 17/20 | 6/6 / **0/20** | $0.000567 | 551 ms |
| Docs dev (44q, dspy + MLX docs) | v0.1.0 | 32/38 | 33/38 | 6/6 / 1/38 | $0.000554 | 507 ms |
| Docs dev (44q, dspy + MLX docs) | **v0.2.0** | **34/38** | **34/38** | 6/6 / 1/38 | $0.000577 | 522 ms |
| Docs confirm (32q, TypeSafe + Celery docs) | v0.1.0 | 19/26 | 21/26 | 6/6 / 4/26 | $0.000600 | 491 ms |
| Docs confirm (32q, TypeSafe + Celery docs) | **v0.2.0** | 19/26 | **22/26** | 6/6 / **1/26** | $0.000618 | 503 ms |

On the same docs sets, `sgrep` alone scored 16/38 and 10/26 `section@1`. The confirmation sets are small, so they show that v0.2.0 holds up out of sample, not the size of its gain; the code-confirm latency gap is not a stable effect (on 26 queries the median moves with a couple of escalations, 9 vs 7; on dev v0.2.0 is 2% slower).

**v0.1.0 vs `csj 1.2.0` (`jev-1.13.0`).** Measured live; see [eval/RESULTS.md](eval/RESULTS.md) for full batch breakdowns and [docs/DESIGN.md](docs/DESIGN.md) for architecture and tradeoffs.

| Split | Arm | Region@1 | File@1 | Absence / False Abs | $/query | Warm p50 | Matched p90 | Cold p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| **Dev** (157q) | `csj 1.2.0` | 68/96 (70.8%) | 118/142 (83.1%) | 14/15 / 6/142 | $0.000825 | 597 ms | 948 ms | 992 ms |
| **Dev** (157q) | `dcs` (default) | **79/96 (82.3%)** | **128/142 (90.1%)** | **15/15 / 4/142** | **$0.000567 (-31%)** | **559 ms (0.94×)** | 1,049 ms (1.11×) | 1,411 ms (1.42×) |
| **Confirm** (54q × 2) | `csj 1.2.0` | **37.5/44 (85.2%)** | 39.5/44 (89.8%) | 10/10 / 0/44 | $0.000806 | 608 ms | 780 ms | 1,100 ms |
| **Confirm** (54q × 2) | `dcs` (default) | 37.0/44 (84.1%) | **43.0/44 (97.7%)** | **10/10 / 0/44** | **$0.000506 (-37%)** | **551 ms (0.91×)** | 789 ms (1.01×) | 1,225 ms (1.11×) |
| **Linux stress** (10q) | `csj 1.2.0` | 5/10 | 9/10 | — / 0/10 | $0.000650 | 1,226 ms | — | — |
| **Linux stress** (10q) | `dcs` (default) | **7/10** | 9/10 | — / 1/10 | **$0.000502 (-23%)** | 1,319 ms | — | — |

**Known limitations & planned follow-ups:**
- **Per-file region localization:** v0.1.0 tied `csj` on `region@1` on its confirmation set, because `f2r4` judged only 2 regions per file. v0.2.0's `f2r6` verdict recovers some of them (+4 `region@1` net on dev, where 11 misses had the right file; +2 on a fresh confirmation set); `f2r8` added little more at +30% cost.
- **Model choice:** `jev-1.16.0` was tested for routing, verdicts and escalation. It is cheaper and faster for routing but did not match `gemini-decision-2` on accuracy, so Gemini stays the main judge and `jev-1.14.0` stays on escalation.
- **Agent benchmark pending:** End-to-end coding-agent evaluation (Batch 5: paired tool calls, input tokens, and accuracy vs `rg` and `csj`) has not yet been run and remains deferred.

## Usage

```sh
dcs "how request timeouts cancel active fetches" -d /path/to/repo
dcs "where are cache keys computed" --compact
dcs "how do I retry a task that failed with a connection error" -d docs
dcs "signal handling" --bodies 2
dcs "token cap enforcement" --json
dcs "parse options" --mode lexical --bare
```

| Option | Meaning |
|---|---|
| `-d, --dir <path>` | Search root directory (default: `.`) |
| `-n, --top <count>` | Maximum ranked results, 1–100 (default: `10`) |
| `--mode <mode>` | `smart` (default) or `lexical` (offline) |
| `--design <id>` | Policy preset: `default` (`dcs-u20-f2r6-shared-widej6`), the v0.1.0 default `dcs-u20-f2r4-widej6`, `high-accuracy` (`dcs-u20-f3r6-widej6`; v0.2.0's default now beats it on dev at lower cost), or ablation presets |
| `--bodies <count>` | Print source body for top `N` results (default: `1` when top result has `direct >= 0.70`) |
| `--compact` | One line per result, no inline bodies |
| `--bare` | Minimal `path:start-end` listing |
| `--json` | Structured JSON including scores, `usedBy`, receipts, token usage, and timing |
| `--fresh` | Bypass answer cache |
| `--no-cache` | Bypass index and answer caches |
| `-V, --version` | Print version |

## Searching documentation

`dcs` also finds the section of a Markdown or reST docs tree that answers a question: point `-d` at the docs folder and ask the question. Like code search, this sends excerpts of the searched files to hosted models, so use `sgrep` for private notes that must stay on the machine.

## Agent integration

- Directive `AGENTS.md` snippet: [docs/AGENTS-SNIPPET.md](docs/AGENTS-SNIPPET.md)
- Agent skill definition: [skill/SKILL.md](skill/SKILL.md)

## Development

```sh
npm install
npm run build
npm run typecheck
npm run lint
npm test
```

See [docs/DESIGN.md](docs/DESIGN.md) for module layout and [eval/RESULTS.md](eval/RESULTS.md) for the evaluation harness and experimental record.
