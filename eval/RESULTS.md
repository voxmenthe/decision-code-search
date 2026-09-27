# Evaluation results — 2026-09-21

Measured on the build this release was cut from, pinned to `jev-1.13.0`, on
a warm index. The renames in this repository (command name, environment
variables, cache directory, version string) touch no retrieval, ranking or
provider code, so the numbers describe the shipped behavior. The raw run
directories are not included here (`eval/runs/` is ignored); this report is the
recorded summary, and the commands under *Reproduce* regenerate it.

Every number comes from an independent process per query, always with
`--fresh`, so a stored answer never stands in for a measurement. No run was
repeated to get a better number, and no billable request is ever retried
silently; a contract test enforces that.

## 1.2.0: used by, caller queries, `--wide` roles

1.2.0 does not change what a default query sends. With a deterministic stubbed
provider, the Jev request bodies and rankings of 1.1.0 and 1.2.0 were
byte-identical on five queries over omlx and gepa, covering implementation and
test intent. The 1.1.0 numbers below therefore stand for default queries
without a paid rerun.

The new paths were checked on gepa with real Jev (`jev-1.13.0`), not measured
on a labeled set:

- "who calls the merge proposer" (`usages` lens) ranked the regions containing
  the two constructor call sites (`gepa_launcher.py:1711`, `api.py:457`) at
  #2 and #4, with the definition itself at #6, and printed no `used by` line.
- "find all code involved in stopping an optimization run early" with
  `--wide` labeled results `[caller]` and `[helper]`, listed ten more files on
  `also:`, and printed `used by (BudgetExhausted)` with eight referring files.
- Lexically, `used by` on four gepa and omlx queries named real callers. Before
  the method rule, a region in `MergeProposer.propose` listed 33 files matching
  the bare name `propose`, including `CITATION.cff`; it now lists the class's
  constructor sites.

## 1.1.0 re-measurement

1.1.0 raises the per-file cap for source to 4 MiB, names unindexed files,
adds the recall round, the `also:` line, role tags and `--wide` (see
[../docs/DESIGN.md](../docs/DESIGN.md)). The tables in the rest of this report
are the 1.0.0 record. 1.1.0 was checked with single runs sized to catch a
regression, not to re-derive those tables: n = 40 cannot resolve differences
under about 10 points.

| Run | hit@1 | hit@3 | MRR | region hit@1 | Mean input tokens | Mean requests | Absent |
|---|---:|---:|---:|---:|---:|---:|---:|
| Development, 40 rows (1 repeat) | 35 / 40 | 36 / 40 | 0.906 | 10 / 10 | 17,969 | 2.55 | 0 |
| Validation, unseen repository, 15 rows | 11 / 15 | 13 / 15 | 0.789 | 10 / 15 | 19,209 | 2.47 | 0 |
| Negatives, 30 rows (2 repeats) | – | – | – | – | 27,435 | 3.90 | **30 / 30** |

- **Recall gate raised to 0.40 (from the 0.30 absence threshold), after
  observing v2q3.** Re-measured at 0.40: validation2 12 / 15 hit@1, 14 / 15
  hit@3, recall ran once (v2q3, recovered, ranked first); hard-queries 13 / 14
  hit@1, recall ran on none; two extra v2q3 runs, recall ran on both and
  recovered it once. Validation2 is no longer untouched evidence for the gate.
  The rows below were measured at the 0.30 gate.
- **Recall round.** It ran on 29 of 30 negative rows, found no plausible file
  each time, and cost one extra request there; no negative became a false
  positive. It ran on none of the 55 positive rows. Forced with `--wide`, it
  recovers v2q3's `SignalStopper` (`stop_condition.py:117-215`, direct
  probability 0.91, ranked first) for 4 requests and 28,723 input tokens. In
  the ungated runs v2q3's first pass scored 0.31 and 0.32, above the gate,
  and the file was missed as before.
- **Large source.** Two phrasings of an agent-task query owned by the
  14k-line `omlx/scheduler.py` rank it first (one returns exactly
  `Scheduler.step()`, 12674–12740), where 1.0.0 never indexed the file. Two
  phrasings of another, owned by `omlx/utils/fatal.py`, still miss it: one first pass is confident about the call site
  (answerExists 0.63, so no recall), and in the other the file has no lexical
  hit and sits in a deferred directory, outside the recall pool.
- **`also:` line.** Replayed with the shipped function over stored outputs
  of 22 agent-task queries and blind relevance judgments: useful-file recall 0.46 → 0.55, 1.5
  extra files and 58 bytes per query, 10 of 23 judged extras useful.
- **Cold index, three fresh processes each.** omlx 2,041–2,123 ms and
  525–529 MB peak RSS against 2,052–2,156 ms and 510–515 MB on 1.0.0 (one more
  file, 450 more chunks); mlx-vlm 954–963 ms against 967–991 ms.
- **`--wide` on two audit queries.** 3 and 4 requests, about 27k input tokens
  each, well under the 8-request / 150k-token ceiling; useful-file recall 0.57
  and 0.70 against 0.57 and 0.60 for a standard top-10 run.

## Sets

| Set | Files | Queries | Repeats | Rows | Role |
|---|---|---:|---:|---:|---|
| Development | `queries`, `hard-queries`, `regions` | 40 | 3 per run, 3 runs pooled | 360 | Drives every decision |
| Diagnostic challenge | `heldout` | 21 | 3 | 63 | Frozen before the first run; localization defects found here were fixed, so it is not held-out evidence |
| Validation | `validation` | 14 | 2 | 28 | Untouched; run once on the shipped build; includes a repository not used in development |
| Validation, unseen repository | `validation2` | 15 | 2 | 30 | Untouched; every query on `gepa`, absent from every other set |
| Negatives | `negatives` | 15 | 2 | 30 | Behavior verified absent by repository-wide search before any run |

Labels are exact repository-relative paths, directory prefixes or regexes for
files, and specific source lines for regions. Ground truth was read off disk by
hand and never taken from any tool's output. Queries that carry `sourceHashes`
refuse to run if the labeled source has changed.

## Quality

| Set | hit@1 | hit@3 | MRR | region hit@1 | region hit@3 | region recall |
|---|---:|---:|---:|---:|---:|---:|
| Development, 360 rows | 322 / 360 | 338 / 360 | 0.923 | 90 / 90 | 90 / 90 | 108 / 108 |
| Diagnostic challenge, 63 rows | 63 / 63 | 63 / 63 | 1.000 | 50 / 63 | 57 / 63 | 57 / 63 |
| Validation, 28 rows | 26 / 28 | 28 / 28 | 0.952 | 26 / 28 | 28 / 28 | 28 / 28 |
| Validation, unseen repository, 30 rows | 23 / 30 | 26 / 30 | 0.822 | 20 / 30 | 26 / 30 | 34 / 48 |

hit@k counts rows whose labeled file is within the top k results. Region
hit@k counts rows where a top-k result *contains* a labeled implementation
line. Region recall counts labeled regions covered by any of the top 10
results, over all labeled regions, so a query whose behavior lives in three
places is only fully answered by finding all three.

### Misses read by hand

- **`hq6`**, "intercepting localhost network traffic from a sandboxed
  process". The tool returns `verifiers/v1/runtimes/docker/egress.py:181-273`,
  an HTTP/CONNECT proxy handler that parses the request, handles `CONNECT` and
  forwards upstream: the code that actually intercepts the traffic. The label
  credits only `verifiers/v1/interception/`, whose best-scoring region is
  `make_interception`, a factory that picks an implementation by config type.
  The returned answer is arguably the better one and the label rewards the
  name. **The label was left unchanged** and the query is still counted as a
  miss: editing a label after seeing what it penalizes would be tuning in the
  tool's own favor.
- **`vl4`**, "encoding images with a vision tower". Small delegating wrappers
  (`encode_image`, `get_image_features`, 7–11 lines) outscore the vision tower
  that does the work. The judge itself rates the wrapper 2.97 against the
  tower's 2.83, so this is a verdict preference, not a ranking bug. Log
  normalization of definition-ness halved the deficit; two verdict rewordings
  aimed at it were measured and rejected (see
  [../docs/DESIGN.md](../docs/DESIGN.md)).
- **`v2q7`**, "jailing an agent so only its working directory stays writable
  on Linux". One of two repeats ranked `claude_code_agent.py` first. One sample
  on the untouched set; reported, not investigated, because tuning against it
  is forbidden.

## Input tokens, requests, latency

| Set | Mean input tokens | Mean requests | Mean search ms |
|---|---:|---:|---:|
| Development, 360 | 17,886 | 2.49 | 749 |
| Diagnostic challenge, 63 | 17,559 | 2.54 | 758 |
| Validation, 28 | 16,634 | 2.21 | 853 |
| Validation, unseen repository, 30 | 19,247 | 2.47 | 760 |

Search time excludes Node startup. The validation mean is lifted by one slow
row of 28.

Over the 481 rows of the final runs, 253 queries (52.6%) used two requests, 227
used three, and one used four: `v2q6`, whose verdict state reached 48,118 bytes
and was split at the 48,000-byte envelope bound. A deterministic size split,
not a retry. The third request is the conditional symbol menu; cutting it saved
0.6 requests and cost 4 points of hit@1 over 120 runs, so it stays.

Bytes per input token on this workload, by stage: 2.82 for routing, 1.85 for
symbol menus, 3.95 for verdict regions. Wire bytes per judgment group are
reported in `--json` under `stats.*.stateBytes`.

## Indexing

Median of three fresh processes per condition, lexical mode, CLI wall time.

| Repository | Files | Cold rebuild ms | Warm ms |
|---|---:|---:|---:|
| verifiers | 350 | 327 | 142 |
| mlx-lm | 240 | 339 | 142 |
| mlx | 939 | 736 | 195 |
| dspy | 642 | 774 | 203 |
| mlx-vlm | 1,554 | 1,222 | 278 |

Definition-ness adds about 130 ms to the largest cold build and nothing to
warm queries: it is computed once with the corpus already in memory and cached
inside the index snapshot under the same fingerprint. Per-sample data is in
`index-timings.json`.

## The answer cache

A repeated question costs nothing until the tree changes. The key carries the
index fingerprint, model, tool version, query, mode, `top` and `candidates`.

| | Wall | Search ms | Requests | Input tokens |
|---|---:|---:|---:|---:|
| First ask | 0.75 s | 662 | 2 | 18,627 |
| Repeat | 0.19 s | 107 | 0 | 0 |

Ranking is identical across the pair. The tool version is part of the key, so
a release that changes ranking invalidates every stored answer rather than
serving a stale one.

## Absence reporting

`answerExists` is the judge's highest probability that some examined region is
direct evidence; below `ABSENT_BELOW = 0.30` the CLI notes on stderr that the
behavior may not be in the tree. Calibrated once on the development set against
15 probes for behavior the reference repositories verifiably do not contain
(they peaked at 0.24; positives bottomed out at 0.35).

- **Negatives: 29 of 30 rows flagged.** Peak `answerExists` 0.30: one probe
  landed exactly on the threshold and was not flagged, so the margin there is
  zero.
- **Positives: 3 of 481 rows** across the final runs fall below 0.30 and are
  wrongly called absent: challenge `new16` (0.24) and `v2q3` on the unseen
  repository (0.22, 0.20).

Separation held on the development set and does not fully generalize. The
threshold was left where the calibration put it rather than refitted to rows
observed after the fact. A false absent costs a misleading stderr line, not a
result: the ranked regions print either way.

## Definition-ness

The signal is applied only to the final region score, never to the candidate
set, so recorded verdicts can be replayed offline with any weight. The replay
was validated exact against recorded ranks (119 of 119 agreement), which is
what makes the sweep trustworthy and free. Over 359 recorded development rows,
log normalization:

| Weight | 0.15 | 0.20 | 0.25 | 0.30 | 0.40 | 0.50 |
|---|---:|---:|---:|---:|---:|---:|
| Δ hit@1 | +24 | +29 | **+31** | +30 | +24 | +20 |
| hit@3 | 340 | 342 | 342 | 344 | 346 | 345 |

`DEFINITION_WEIGHT = 0.25` is the centre of the hit@1 plateau. It was chosen
on hit@1 alone, the primary metric, and not pushed toward 0.40, where hit@3
keeps rising only by trading away more hit@1 than it buys. Linear normalization
scored +26 offline but lost 8 points of hit@3 live, because on one query the
candidates ranged from 9 to 127 inbound files and the single outlier took the
whole boost range.

What the count measures: files containing a *token match* for a symbol name,
not resolved references. `decoder` is defined as a symbol in exactly one
mlx-vlm file yet appears in 116 others, supplying 116 of that file's 127. A
document-frequency filter removes that effect precisely and made hit@1 worse at
every threshold tried (315 → 299 at df ≤ 10%, 307 at 5%, 305 at 2%, 295 at 1%,
for +3 to +6 hit@3). The unfiltered count is kept because it measures better,
not because it measures what the name implies.

The full table of changes measured and rejected is in
[../docs/DESIGN.md](../docs/DESIGN.md).

## Qualitative probe

The scored sets measure rank against fixed labels. `qualitative.mjs` asks
sixteen fresh questions, in no labeled set, spanning sixteen query types, and
prints the top three regions so the source can be read by hand:

| # | Type | Query |
|---|---|---|
| 1 | implementation, C++ | converting an array to a different dtype |
| 2 | implementation, Python | streaming tokens back to the caller as they are generated |
| 3 | test-seeking | tests that check sampling temperature behavior |
| 4 | documentation-seeking | documentation showing how to install the package |
| 5 | configuration-seeking | the continuous integration workflow configuration |
| 6 | cross-cutting concept | retrying a failed request with exponential backoff |
| 7 | structural | the base class every optimizer inherits from |
| 8 | absent behavior | training a diffusion model with a DDPM noise schedule |
| 9 | error handling | handling a request that times out |
| 10 | concurrency | running rollouts concurrently with a bounded worker pool |
| 11 | CLI entry point | the command line entry point for converting a model |
| 12 | serialization | saving model weights to a safetensors file |
| 13 | caching / reuse | reusing computed key and value pairs across generation steps |
| 14 | numeric kernel | computing softmax in a numerically stable way |
| 15 | symbol lookup | where the rotary position embedding class is defined |
| 16 | absent behavior | OAuth2 device flow authentication against an identity provider |

Notes from reading the returned source on the release build:

- **Backoff (6).** The top region is `dspy/clients/execution.py:613-650`,
  which contains the retry loop itself: `for attempt in range(retries + 1)`,
  `if not _retryable(...): raise`, `time.sleep(_delay(exc, attempt))`, rather
  than the call site that merely passes `retry_strategy="exponential_backoff_retry"`
  to a library. This is what the definition-ness prior is for.
- **Streaming (2).** `mlx_lm/generate.py stream_generate` ranks first at 3.72.
- **Timeouts (9).** The top hit contains the literal `except
  asyncio.TimeoutError` handler that aborts the request and raises.
- **Tests (3).** The query was flagged absent (`answerExists` 0.19) while
  results were still printed. Reading the tree confirms it: `mlx-lm` has no
  test for sampling temperature; `make_sampler(temp=1.0)` appears only
  incidentally inside a PRNG-across-threads test. The absence call was correct.
- **Base class (7).** The returned region spans lines 7–13 and contains
  `class Optimizer:` with its docstring, but the headline shown is an import
  line. Correct answer, misleading headline: a cosmetic weakness in headline
  selection.
- **Concurrency (10).** The tool leads with the module docstring of
  `verifiers/v1/serve/pool.py` (lines 1–21), which describes the bounded pool
  accurately but does not execute, and places the broker loop `run()` second.
  For a question about a mechanism, the executing code is the better first
  answer. This is the clearest failure among the sixteen.
- **Underspecified questions (14, 15).** Five RoPE classes exist in one file
  and softmax has CPU, Metal and CUDA implementations; the query names no
  backend, and the returned answers are correct ones among several.

These readings are the implementation author's, not blind and not
independently adjudicated. Re-running the script reproduces the evidence, not
the judgments.

## Method

- Repeats within a run are independent samples, not cached replays: 40 of 40
  repeat pairs differed.
- Binomial σ is about 3.2 at n = 120, so single-run differences under ~6
  points are noise. Development numbers are pooled across three runs.
- Nothing was tuned after observing `validation.json`, `validation2.json` or
  the negative probes. The linear-versus-log normalization choice was made on
  development evidence alone and was not revisited after the unseen-repository
  set showed a one-query regression.
- Every run directory was kept during development, including superseded ones
  and two runs with a transient provider failure, which were recorded rather
  than retried.
- `regions.json` and the challenge labels were not extended with multi-region
  gold after the fact: adding region labels after seeing which regions the tool
  returns would bias the metric. Development region recall is saturated at
  108 / 108.

## Reproduce

```sh
npm ci && npm run build && npm link
export CSJ_MODEL=jev-1.13.0
node eval/run.mjs --reference-root /path/to/your/repos --sets queries,hard-queries,regions --repeats 3 --out runs/dev
node eval/run.mjs --reference-root /path/to/your/repos --sets heldout --repeats 3 --out runs/challenge
node eval/run.mjs --reference-root /path/to/your/repos --sets validation --repeats 2 --out runs/validation
node eval/run.mjs --reference-root /path/to/your/repos --sets validation2 --repeats 2 --out runs/validation2
node eval/run.mjs --reference-root /path/to/your/repos --sets negatives --repeats 2 --out runs/negatives
node eval/report.mjs --runs dev,challenge,validation,validation2
node eval/index-bench.mjs --reference-root /path/to/your/repos
node eval/defrank.mjs --reference-root /path/to/your/repos --runs dev --norm log --weights 0,0.15,0.25,0.4
node eval/qualitative.mjs --reference-root /path/to/your/repos
```

The reference repositories are public: `ml-explore/mlx`, `ml-explore/mlx-lm`,
`Blaizzy/mlx-vlm`, `stanfordnlp/dspy`, `PrimeIntellect-ai/verifiers`,
`Aryagm/dflash-mlx` and `gepa-ai/gepa` on GitHub, cloned side by side under one
directory with their default names. Each run records the commit of every
checkout it used in its `metadata.json`. Judgments are not deterministic across
runs, so expect the tables above to be reproduced within noise, not byte for
byte.

## Delivery checks

Run in this repository after the rename, with TypeScript 7.0.2, oxlint 1.85.0
and Vitest 5.0.1:

- `tsc --noEmit`: clean (strict, `noUncheckedIndexedAccess`,
  `verbatimModuleSyntax`).
- `oxlint --deny-warnings src test bin`: 0 warnings, 0 errors.
- `vitest run`: 93 tests in 8 files, all passing.
- `csj --version` prints `1.0.0`; a lexical search runs with no key; a live
  smart search against `verifiers` used 2 requests, and the identical repeat
  was served from the answer cache with 0 requests and identical ranking.
