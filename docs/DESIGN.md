# Design

Why the pipeline is shaped the way it is, what each constant is doing there,
and what was tried and rejected. Measurements are on the labeled sets in
`eval/`; see [../eval/RESULTS.md](../eval/RESULTS.md) for the full tables.

## The problem

An agent working in an unfamiliar repository spends a large share of its turns
reading and searching. The question it asks is behavioral ("where are remote
rollouts cancelled"), not lexical, and the answer it needs is a file and a line
range it can open, not a summary. The lifecycle cost of a search is therefore
dominated, in order, by the tokens the *calling agent* spends reading the
output, by wall-clock latency, and only then by the provider tokens the search
itself spends. Every design choice below is judged against that order.

## Why a judgment model

Jev is a judgment model: it answers structured questions about state it is
given with calibrated probabilities, and it does not generate text. That is the
right primitive for search.

- The output space is closed. A `choice` over sixteen file options cannot
  return a seventeenth file. A `score` on a four-level rubric cannot invent a
  line number. Every result the tool prints was read from the tree.
- Probabilities are usable. `p / (p + none)` file odds, the highest top-level
  probability among judged regions, and a 0.6 confidence gate on the artifact
  kind are all read directly off the model's answer. Nothing has to be parsed
  out of prose.
- State costs tokens; questions are nearly free. One request carries one state
  and any number of questions over it. So the design puts more questions on
  each state (the artifact-kind question rides on the routing request for
  nothing), sends less state (compacted regions, bounded menus), and sends
  state at most twice on the common path.

Embeddings were not adopted: the misses they would address are localization
misses inside the right file, which routing already recovers, and an embedding
index adds an offline model, drift and cost. Generative query rewriting was not
adopted because it puts a second paid model on the hot path for paraphrases
the calling agent can supply itself.

## Principles

1. **State is the bill; questions are free.** Never send a state for one
   question when three would help.
2. **Two round trips on the common path.** Route, then verdict. A third
   request exists only for a measured reason (below).
3. **Filter before Jev, not after.** Smaller, cleaner cards beat bigger menus.
   Drop candidates locally rather than asking the model to ignore them.
4. **Compare with `choice`, rank with `score`.** Thresholds are never carried
   across primitives.
5. **Cards contain what the judge needs to judge literally.** Line numbers are
   labels for the tool, not evidence for the model.
6. **Every ranking signal earns its place on the labeled sets.** Questions can
   be added freely; ranking weights only with a measured win. Several did not
   earn it and are listed under *Rejected*.
7. **Fail loudly.** An invalid provider answer, a missing probability, an
   oversized item or a failed request is an error, not a zero. No paid request
   is retried silently.

## The pipeline

### Discovery (`walk.ts`)

`git ls-files -co --exclude-standard` when the root is inside a checkout,
otherwise a walker with built-in exclusions. Dependency and build directories,
binaries, lockfiles, credential files and anything starting with `.env` are
excluded; symlinks are skipped so nothing outside the root is ever read. A
file is text if its first 8 KiB contain no NUL byte. Budgets: 64 MiB of
recognized source (exceeding it is an error that suggests `-d`), 8 MiB of
auxiliary text (exceeding it drops files and names them), 50,000 files, 4 MiB
per source file and 512 KiB per auxiliary file.

The two per-file caps differ because the files above 512 KiB differ. In the
reference repositories exactly one source file exceeds it, the 616 KB
`omlx/scheduler.py` that owns the engine loop, and a flat 512 KiB cap made it
invisible: the search then called the behavior absent. Everything else above
512 KiB is data (eval sets, text corpora, calibration dumps, notebooks), which
a raised cap would let crowd documentation out of the auxiliary budget. Source
over 512 KiB is still excluded when its first 64 KiB read as generated: a
generator header, or an average line over 200 characters. Size does not grow
request cost, because regions are chunked and requests are packed under a
fixed envelope; indexing the scheduler moved omlx's cold index time by less
than noise and its peak memory by 3%.

Unindexed files are listed in JSON, source first and largest first; only
unindexed *source* is also named on stderr, because most repositories leave
some data out and an agent reads stderr on every search. The absence note
likewise only drops its claim when source files were left out: data files do
not hold behavior, and softening every omlx absence because of its `.jsonl`
eval sets would spend the calibrated signal on noise.

### Indexing (`cards.ts`, `structure.ts`, `chunk.ts`, `index.ts`)

Python is parsed by a single-pass scanner that tracks strings, brackets and
indentation, so it locates every `def` and `class` with its end line,
decorators, owner chain and docstring without building a syntax tree. Other
languages use line-anchored definition patterns. Prose (module docstrings,
comments, Markdown bodies) is collected separately because an English query
shares far more vocabulary with it than with code.

Chunks are cut at definition boundaries, including *indented* `def`, `class`
and `function` lines. Without that rule a Python class body collapses into one
chunk and its methods can never be selected or judged individually. Caps: 120
lines, 4,000 characters, merged up to a 6-line minimum.

The snapshot is serialized with `node:v8` under a fingerprint of every file's
path, size, mtime and ctime (ctime catches same-size writes with a restored
mtime). Writes are atomic renames of a private temporary file; a corrupt or
foreign snapshot is rebuilt with a warning, never trusted.

### Definition-ness (`inbound.ts`)

For every file, the number of *other* files whose text contains a symbol name
that file defines, counting only names of at least five characters, defined in
at most four files, and not language protocol names like `__init__`. It is
computed once during the index build, while the corpus is already in memory,
and cached inside the snapshot, so warm queries pay nothing. Cold cost is about
130 ms on the largest reference repository.

It exists because the dominant remaining failure without it was "the file that
*defines* a behavior loses to a file that *uses* it": a model's attention class
outranking the module that computes RoPE scaling; a three-line `encode_image`
outranking the vision tower it calls. In offline replay over 359 recorded
development rows it moved hit@1 by +31, the largest single improvement measured.

Two properties are deliberate and tested:

- **It is applied only to the final region score**, never to the candidate
  set, so the offline replay that swept its weight stays an exact instrument.
- **It is log-normalized against the most-referenced candidate and capped at
  weight 0.25.** Counts are heavy-tailed (9 to 127 across one query's
  candidates); under linear scaling one outlier consumed the whole boost range.
  Log normalization beat linear on both metrics, and hit@1 has a flat plateau
  from 0.20 to 0.30, so 0.25 is its centre. The cap means a region the judge
  scored a full rubric level lower can never overtake on this signal alone.

Read the name honestly: it counts token matches, not resolved references, so a
common word that is also a symbol name inflates it. Filtering names by document
frequency removes exactly that effect and was measured to make hit@1 *worse* at
every threshold tried, because wide vocabulary echo is itself a serviceable
centrality proxy. The unfiltered count is kept because it measures better, and a
test guards the choice so it cannot be "fixed" by accident.

### Lexical retrieval (`lexical.ts`, `retrieve.ts`)

Four BM25 indexes over the same corpus: code chunks (with the path prepended
twice), extracted prose per file, symbol names per file, and path components.
Tokens are lowercased, stopword-filtered, identifier-split (`camelCase`,
`snake_case`, digit boundaries) and stemmed with a small suffix stripper that
also folds the silent `-e`, so a query's "scored" reaches the code's "score".
Per-token results are memoized because source repeats the same identifiers
thousands of times; that memo is what keeps whole-repository indexing
interactive.

Channels are fused by reciprocal rank (k = 60) with weights 1.0 code, 0.9
prose, 1.0 symbols, 0.7 paths. Ranks rather than raw scores, because BM25 over
40-token symbol documents and over 4,000-character chunks live on different
scales. Lexical retrieval is the candidate generator, not the ranker: on the
development set the gold file sits inside the lexical top 8 on only 52% of
queries.

A soft **path prior** demotes what the query is not asking for: tests (×0.55),
examples (×0.6), documentation (×0.6), configuration (×0.75), vendored and
generated trees (×0.5), benchmarks and scripts (×0.75). Before Jev answers, a
cue in the query's own words (`test`, `example`, `readme`, …) lifts the
suppression of its own tree and never demotes the rest, because words like
`fixture` and `spec` occur in queries that want neither.

### Proposal (`propose.ts`)

Everything the routing request carries:

- **Directory cards.** The tree is split into at most 12 groups of no more
  than 16 files each; every group shows its two best lexical files plus its
  last member, with three symbol names each, in at most 260 characters. The
  question is a `choice` among *focus*, *explore*, *defer*. Groups are offered
  even when they share no vocabulary with the query, which is how a behavior
  named in words the code never uses can still be found.
- **File menus.** The lexical top **64** files, **16** per question, each
  option at most **230** characters: path, up to four query-relevant symbol
  names and a summary. All three numbers were measured. Admission at 64
  covers the best gold file on 34 of 40 development queries and 96 buys one
  more; one question over all 64 scored 96 of 120 runs against 99 for four
  questions of 16, so the narrower comparison is what the judgment is better
  at; and cutting the summary costs query terms the judgment needs, so savings
  came from admitting fewer files rather than describing each one less. The
  question includes a `none` option.
- **Symbol menus** for the lexical top 3 files: up to 64 labels chosen as the
  40 best by query BM25 plus a stride sample across the file, so a definition
  no query term reaches is still offered.
- **Reference expansion.** Identifiers of at least five characters in the top
  12 lexical chunks that resolve to at most four defining files pull those
  files into scoring. It never buys a menu option (measured: it admits none
  that lexical ranking missed) but it does lift files the judgment might
  otherwise not see at all.
- **The artifact-kind question**, on empty context, at no state cost.

### Ranking files

File relevance is the model's odds against `none`, `p / (p + none)`, not the
share of the batch peak. Batches are judged independently, so dividing by the
peak would hand 1.0 to whichever file won a batch of otherwise irrelevant files
and bury a strong owner that shared a batch with a stronger one.

The blend is `0.62 × semantic + 0.12 × directory + 0.25 × lexical + 0.05 ×
reference`, scaled by the square root of the path prior, where a file without a
menu option falls back to 0.45 of its directory score. Directory score is
`focus + 0.35 × explore`.

### The artifact kind

The kind selects the verdict rubric (level 1 and level 3 text differ for tests,
examples, documentation and configuration) and turns the path prior
**symmetric**: a confidently answered kind says what the answer *is*, so asking
for a test demotes everything outside the test tree, and asking for an
implementation demotes the test tree.

It is applied only when its probability is at least 0.6 *and* the query
corroborates it with a cue word. Measured over 262 runs, every correct
non-implementation answer was also named by the query ("tests comparing …",
"documentation showing …"), and every answer the query did not name was wrong.
A wrong kind is expensive: it reshapes the rubric so code cannot be direct
evidence and demotes every path outside the named tree. Implementation is the
default and needs no corroboration. Both the judged kind and the applied kind
are reported in JSON.

### The conditional third request

A file with no symbol menu contributes no symbol evidence and falls back to
chunk lexical score, so the leaders the ranking actually localizes need one.
After ranking, the top 6 files without a menu get one in a single follow-up
request, unless the leader is already localized (its menu picked a definition
at probability ≥ 0.35), in which case the round trip is skipped entirely.

This fires on about half of queries. Speculating instead with eight narrow
menus in request 1 and no follow-up saved 0.6 requests and cost 4 points of
hit@1 over 120 runs, because lexical rank cannot predict which files the
ranking will choose to localize. The follow-up targets menus by the ranking
that decides which files are localized, which speculation cannot do.

### Localization

For each of the top 10 files, chunks are scored by a per-file BM25 and by the
symbol menu's probabilities. The winning symbol (non-class, p ≥ 0.15) pins its
**whole definition** as a candidate when it fits (≤ 95 lines and ≤ 3,600
characters), preferring the enclosing function when the winner is nested, and
overlapping chunks are dropped. Queues are 5 regions for the top two files, 3
for the next three, 2 thereafter; one slot is reserved for every selected file
before large owners fill the rest; and a few global lexical escape slots admit
strong chunks from files the routing never ranked. The default budget is 24
regions.

### The verdict

Each region is sent as a **compacted** card: trailing whitespace and shared
indentation removed, blank runs collapsed, comment-only lines after the first
code line dropped, strings and docstrings untouched, every code line kept in
order. The header names the path, the line range and the enclosing definition.

The question is a `score` on four levels: unrelated; only mentions the topic or
has the wrong role or backend; implements a supporting part; direct evidence.
The wording "judge actual executing behavior and any specified backend, not
names alone" was kept over two stricter variants ("naming, configuring or
delegating to the behavior is not performing it", and a narrower form) that
scored 93 and 91 against 99 of 120 development runs. Each fixed the query it
was aimed at and lost more elsewhere, because dispatchers and constructors are
sometimes the answer.

### Assembly

Region score is `(verdict + 0.08 × candidate score) × path prior ×
definition factor`. Results are sorted by score with a cap of two per file
before the rest, and `evidence` is *strong* at verdict ≥ 2.6, *partial* at
≥ 1.8, else *weak*.

`answerExists` is the highest level-3 probability among judged regions. Below
**0.30** the search is reported as absent on stderr. The threshold was
calibrated once on the development set, where 15 verified absent-feature
probes peaked at 0.24 and positives bottomed out at 0.35, and was not moved
after validation showed one probe landing exactly on it and three of 481
positive rows below it. A false absent costs a misleading stderr line, not a
result.

### The recall round (`recall.ts`)

The first pass only ever shows the judge files from the lexical top 64. When a
query shares no word with its answer, the owner never enters that window: the
verdict finds nothing and the search calls the behavior absent although it
exists. `validation2` v2q3, "ending the search cleanly when the process is
interrupted from the keyboard", is the recorded case; gepa's `SignalStopper`
has no lexical hit for it at all.

So when `answerExists` is below 0.40, one round offers the judge files it has
not seen, as the same sixteen-option location question request 1 asks: first
files in directories routing called `focus`, then the next 256 lexical ranks
interleaved with `explore` directories, as many as fit in one 48,000-byte
envelope (about 250 files). Up to two files that pass the plausibility bar
(below) have their regions judged in a second envelope. With no symbol menu to
localize by, and no lexical signal by construction, regions are consecutive
chunks merged up to the 3,600 characters a whole definition may use, so a small
file is judged whole and a large one by its six best merged regions. Cost is
bounded by construction: at most two more requests, only on low-evidence
queries.

The gate is 0.40, above the 0.30 absence threshold. v2q3's first pass has
been observed at 0.20–0.32, straddling 0.30, so a gate at the absence
threshold ran recall on it only some of the time; development positives start
at 0.44 in the 1.1.0 run (0.35 at calibration), so 0.40 adds margin without
firing on them. This was decided after observing v2q3, a validation query, so
validation2 is no longer untouched evidence for the gate.

Measured on 1.1.0: over 30 negative-probe rows the round ran 29 times, found
no plausible file every time, and all 30 rows stayed absent, for one extra
request each. At the 0.40 gate it ran on none of 14 hard development queries,
and on v2q3 it ran 3 times out of 3, ranking `SignalStopper` first (direct
probability 0.90) in two; in the third the judge found no unseen file
plausible. An owner that shares no word with the query *and* sits in a
directory routing deferred is outside any bounded pool (`omlx/utils/fatal.py`
for one agent-task query).

`--wide` runs the round whatever the evidence, with two envelopes for files,
up to six winners and two envelopes for regions, and stops early rather than
exceed 8 requests or 150k input tokens over the whole search. The token
ceiling is enforced before sending, by charging each envelope at 1.8 bytes per
token, below every stage's measured rate. It widens the pool, not the
question on its own; see the next section for what `--wide` asks instead.

### Owners, callers and lenses

The default location and region questions ask which code *most directly
implements* the query. That is the right default: in headless
coding-agent trials, broad file lists that included callers, tests and helpers
reached about 0.99 recall of useful files without making agents faster or more
accurate, and once an agent has the owner, finding its callers is one grep.
Three mechanisms cover the questions that default under-serves, and none
changes a default request: with the default lens, request bodies are
byte-identical to 1.1.0 on every query compared.

- **`used by`** (`usage.ts`) does that grep in memory. It picks the top
  implementation result's definition, skipping names `inbound.ts` already
  treats as too short, protocol-like or defined in too many files, and a
  method name unless one file defines it (`propose` is defined by every
  proposer); the method's class stands in. It lists the first non-import,
  non-definition reference in up to five source files, implementation before
  tests. It costs no request.
- **Caller queries** are read off the query's words ("who calls", "call sites
  of", "callers of", "usages of", "where is X used?"), the way test intent is.
  A bare "called" or "used" does not count: "the function called when a
  request times out" asks for an owner. The `usages` lens asks which location
  calls or uses the behavior and makes a use direct evidence. Asking the judge
  instead would add a choice to the kind question and move its probabilities
  on every query.
- **`--wide`** uses the `involved` lens: which files are involved in, or would
  change for, the behavior. Each judged region also gets a role question
  (`impl`, `caller`, `test`, `helper`, `unrelated`), added to requests already
  being sent. The answer labels results and never moves a score. That is why
  it differs from the per-region role question under *Rejected after
  measurement*, which fed the ranking and cost a request. Path roles (`test`,
  `doc`, `example`, `config`) win over the judge's label.

### Also, and roles

A file passes the plausibility bar when its location judgment has `p ≥ 0.2`
and `p / (p + none) ≥ 0.5`. Up to eight such files with no region in the
results are printed as one `also:` line (twenty with `--wide`). Replayed over
stored outputs of 22 agent-task queries against blind relevance judgments, the line lifts
useful-file recall from 0.46 to 0.55 at about 1.5 files and 58 bytes per
query, and 10 of the 23 judged extras were useful. It reads judgments the
search already paid for.

Each result's role (`impl`, `test`, `doc`, `example`, `config`) is the first
artifact row whose path pattern matches, the same rows that set the path
prior. Text output tags only the non-implementation roles, so the common
compact line is unchanged.

### The answer cache (`answers.ts`)

The key is the index fingerprint, the model, the tool version, the
whitespace-normalized query, the mode, the `top` and `candidates` budgets and
`--wide`.
Everything that can change an answer is in the key, so there is no expiry,
only a 512-entry bound pruned oldest-first. A hit reports zero requests and
zero tokens, because that is what it cost now.

### The provider boundary (`jev.ts`)

Judgments are packed into requests of at most 48,000 UTF-8 bytes including the
query, the model and every expanded card reference; an item that cannot fit
alone is an error. Up to four requests run concurrently with a 15-second
timeout and **no retries**. Every answer is validated against its question:
type, range, a finite probability for every option or level, and a confidence
in [0, 1]. A failure aborts the sibling requests and settles them before the
error propagates. Wire bytes are attributed per judgment group (directory
cards, file menus, symbol menus, kind, regions) so token cost is actionable.

The model is pinned to `jev-1.13.0` in code so a provider release cannot move
the measurements silently; `CSJ_MODEL` overrides it and JSON records the
resolved model.

### Output (`terminal.ts`, `cli.ts`)

Previews show the judged start line with two lines of context either side,
syntax-highlighted through the same Lezer grammars used for parsing, with OSC 8
hyperlinks to absolute file URLs. `--bodies N` prints the judged region itself,
not a re-chunking around it. `--bare` prints an unstyled listing without
previews; `--compact` prints one line per result for wrappers, with a role
tag after the location when the result is not implementation. An `also:` line
follows the results when there are plausible unlisted files, then a
`used by (Symbol):` line when the top implementation result has distinctive
references elsewhere. Every ranked
result prints at once unless `--pager` is given; paging reveals already-ranked
results and never calls the provider again.

## Rejected after measurement

Each was implemented, run on the labeled sets, and reverted. Development hit@1
out of 120 runs unless noted; the baseline was 99 at the time.

| Change | Result | Why rejected |
|---|---|---|
| Verdict wording "naming, configuring or delegating to the behavior is not performing it" | 93 | Dispatchers and constructors are sometimes the answer |
| Narrower "naming or configuring" | 91 | Same failure, larger |
| Eight speculative symbol menus in request 1, no follow-up | −4 hit@1 | Saved 0.6 requests; gold is in the lexical top 8 on only 52% of queries |
| A per-region role question (two variants) | fixed one query, broke another | Net zero or negative, and cost a request |
| One 64-option file question instead of four of 16 | 96 vs 99 | Larger option sets dilute the judgment |
| Shorter file-menu summaries | worse | Summaries carry the signal the menu needs |
| Definition-ness with linear normalization | +26 offline, hit@3 −8 live | One outlier consumed the whole boost range |
| A region-level delegation penalty | hit@1 315 → 307 → 302 at weights 0.1 / 0.2 | Bought 2–4 hit@3 for 8–13 hit@1; penalizes dispatchers that are the answer |
| Document-frequency filter on definition-ness | hit@1 315 → 295–307 | Removes real contamination and costs 8–20 hit@1 to buy 3–6 hit@3 |

## Considered and not built

- **A persisted import graph with a global centrality score.** Its measured
  ranking contribution was within noise and it dominated cold-index time. The
  per-file definition-ness count captures the signal that mattered for a
  fraction of the cost.
- **Adaptive verdict budget** (12 regions when routing is confident). The
  verdict overturns the routed leader often enough that the offline replay did
  not show it free.
- **Sketch triage** (keyword-ranked line samples judged before full regions).
  At the measured bytes-per-token of this workload it added tokens rather than
  removing them.
- **A single speculative round trip** carrying verdict questions for the
  lexical top 3. The lexical leader alone is gold on about a third of
  development queries, and a wrong guess costs ~10k tokens.
- **Paid retries on transient errors.** No transient failure was observed in
  hundreds of runs, and silent retries hide provider problems from the user.
- **A resident daemon or a native rewrite.** Provider round trips are most of
  warm latency; the saving is bounded and the failure modes (stale index,
  process management) are not.
- **Embeddings or a second model**, and **generative query rewriting**, for
  the reasons above.

## Evaluation discipline

- Labels are read off disk by hand before any run and never read at runtime.
- The development set drives every decision. The challenge set is diagnostic:
  defects found there were fixed. The two validation sets were run once, on the
  shipped build, and nothing was tuned afterward; deficits there are reported,
  not investigated.
- Queries with `sourceHashes` refuse to run if the labeled source changed.
- Repeats are independent samples, not cached replays; runs always pass
  `--fresh`. Binomial noise at n = 120 is about 3.2 points, so single-run
  differences under ~6 points are not called real.
- Failed runs are kept as evidence, never re-run for a better number.
- No measurement here is independent of the tool's author, and the
  hand-read qualitative verdicts are not blind.

## Known limitations

- Definition-ness and reference expansion are text matches, not a language
  server or a call graph.
- Thin delegating wrappers can still outscore the code they call when the
  judge itself prefers them; the rejected changes above are the record of what
  it costs to force the other answer.
- The absence threshold is calibrated, not perfect: expect roughly one false
  absent per 150 positive queries.
- The recall round is gated at 0.40, so a query whose first pass lands above
  it gets no recall however wrong its best region is; an owner with no lexical overlap in a
  deferred directory is out of its reach.
- `used by` matches identifier text: a same-named symbol in another module,
  or a reference through an alias, is miscounted or missed.
- `--wide` finds more callers and tests but is still bounded by its pool and
  ceilings; it is not an exhaustive reference search.
- Symbol menus and inventories are bounded; a definition no query term reaches
  in a file with thousands of symbols may not be offered.
- Only Python gets a structural parser; other languages rely on line-anchored
  definition patterns.
