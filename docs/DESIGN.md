# Design (`decision-code-search`)

`dcs` replaces `csj`'s lexical-only `jev-1.13.0` pipeline with a measured, data-driven hybrid pipeline: parallel local lexical + `sgrep` candidate generation feeding compact `gemini-decision-2` routing and verdicts, with conditional `jev-1.14.0` wide escalation. Every policy parameter is declared in one `DesignConfig` object executed identically by the live CLI ([src/search.ts](../src/search.ts)) and the offline simulator ([eval/lib/simulate.ts](../eval/lib/simulate.ts)).

## Architecture

```
query + root
  ├─▶ loadIndex(root)          [Git-aware 4-channel BM25 + def chunks + inbound refs, V8 cached]
  └─▶ runSgrepRoot(root, q)    [local sgrep semantic passages; aborted on answer-cache hit]
        │
        ▼
  buildShortlist(union@20, pool=64)   [RRF fusion + allSgrepSpans preserved per file]
        │
        ▼
  PolicyCore (src/policy.ts — pure state machine)
    1. Route:   20 compact file cards ─▶ gemini-decision-2 (yesno, one shared instruction)
    2. Verdict: top 2 files, 6 localized regions ─▶ gemini-decision-2 (score4, one shared scale)
    3. Escalate (only if verdictDirect < 0.15):
         44 remaining union@64 files ─▶ jev-1.14.0 (choice16)
         top 6 unjudged regions      ─▶ gemini-decision-2 (score4)
         (skipped when no wide-search file reaches menu probability 0.3)
    4. Second look (only if 0.05 ≤ verdictDirect < 0.6), inside the 2 best files:
         skim up to 48 unjudged regions ─▶ gemini-decision-2 (one choice)
         judge up to 4 picks with ≥ 5% share, none if the best has < 25% ─▶ gemini-decision-2 (score4)
        │
        ▼
  Ranking, absence (< 0.05), `also:`, `used by` (with matching line), answer cache
```

### Key design choices (grounded in measurements)

1. **Parallel local retrieval (`src/search.ts`, `src/sgrep.ts`).**
   - `sgrep` adds `+11` to `+13` `region@1` hits over lexical-only retrieval on dev (Batch 2b), rescuing wording-mismatch and localization failures. Running `runSgrepRoot` concurrently with `loadIndex` hides most of `sgrep`'s latency behind lexical deserialization (cutting `postgres` warm by ~713 ms and cold by ~7.6 s). On an answer-cache hit, an `AbortController` terminates the speculative `sgrep` process immediately (`SIGKILL` fallback).
   - `src/corpus/walk.ts` raises the aggregate source cap from `csj`'s 64 MiB to **192 MiB** and includes `.l`/`.y` parser sources, enabling whole-repo indexing on CPython (6,344 files) and Kubernetes (13,980 files, 136.6 MiB source, 0 skipped source files) where `csj 1.2.0` fails its budget and requires `-d <subdir>`.
2. **Full `sgrep` span preservation and tiny-hit expansion (`src/representations.ts`).**
   - Truncating `sgrep` spans to the shortlist size (`k=24`) and allowing 1-line `sgrep` hits (e.g., `softmax.cpp:20-20`, which appeared in top-10 on 55/157 dev queries) to compete against full functions cost `3–7` `region@1` hits in Batch 2b. Preserving all `sgrep` spans per routed file (`allSgrepSpans`) and expanding `<12`-line hits to their enclosing indexed chunk recovered those misses across every design.
3. **Model assignment (`gemini-decision-2` default + `jev-1.14.0` escalation).**
   - Batch 1 calibration established that `gemini-decision-2` (`$0.10/M`) achieves 100% `gold@1` / `1.000` AUC across all tested state sizes with 100% bit-exact determinism, and prefers per-unit `yesno` for routing and `score4` for verdicts. On compact 20-card / 4-region states, live Gemini calls complete in `~160–175 ms` each (`~325 ms` total median API time), making `dcs` faster on warm p50 (`551–559 ms`) than `csj 1.2.0` (`597–608 ms`).
   - `jev-1.14.0` (`$0.042/M`) outperformed `jev-1.13.0` on routing (`choice16` 90% vs 85%) at identical price and latency, and provides fast, cheap wide-pool escalation over the remaining 44 `union@64` files when Round 1 finds no direct match (`verdictDirect < 0.15`). Swapping `jev-1.13.0 → jev-1.14.0` inside `csj` alone did not beat `csj 1.2.0` (`66/96` vs `68/96` reg@1).
   - `gpt-6-luna` was blocked on an invalid `OPENAI_API_KEY` (HTTP 401) during Batch 1 and was not evaluated; its codec remains implemented and tested in `src/providers/luna.ts`.
4. **Second look (`dcs-u20-f2r6-look-widej6`, alias `default`, since v0.3.0).** Most remaining misses had the right large file and never judged the gold function, with a middling best score. On 112 unseen issues the second look raised region@1 from 48 to 60 (two-sided p = 0.002) at +32% cost; on dev code, where it fires on 14% of queries, +3%. Judging the next regions by local rank instead of asking the skim question loses most of the gain. The selectivity is in the look, not the trigger: the first verdict's score, margin and escalation do not separate looks that help from looks that do not, but the skim's own shares do (ledger, Drex 5).
   **v0.2.0 preset (`dcs-u20-f2r6-shared-widej6`), kept for comparison and as the cheaper option.**
   - v0.1.0's `dcs-u20-f2r4-widej6` won 6/9 folds in Batch 2c leave-one-repo-out CV and was the only candidate clearing all 8 live dev gates in Batch 3 (`79/96` reg@1, `128/142` file@1). It is kept as a preset for comparison.
   - v0.2.0 changes two things (`eval/LEDGER.md`, Frontier 2–4). **The verdict judges 6 regions over the top 2 files**, which recovers right-file misses where the gold function sat at local rank 3–6. **Route and verdict instructions are stated once per request** (`questionText: "shared"`): the state carries the task or score scale, and each question says only `Answer the task for u3.` or `Score u3.`. Question text was 41% of route tokens and 18% of verdict tokens; sharing it paid for the wider verdict, so cost is unchanged. Dev: `83/96` reg@1, `131/142` file@1, `0/142` false absences, `$0.000571`/query. A fresh sealed code set (+2 reg@1, `2W/0L`) and two unseen docs corpora (tie on `section@1`, +1 file@1, false absences 4 → 1) confirmed it.
   - `dcs-u20-f3r6-widej6` (`--design high-accuracy`, 3 files / 6 regions, full question text) scored `81/96` / `130/142` on dev at `$0.000639`; the v0.2.0 default dominates it.
5. **Output contract and failure discipline (`src/cli.ts`, `src/requests.ts`, `src/answers.ts`).**
   - Keeps `csj`'s compact agent-friendly output while adding Round 2's two unmeasured recommendations: printing the matching source line on each `used by` reference, and printing one region body by default when the top result is high-confidence (`direct >= 0.70`, calibrated on Batch 3 dev where `69/73 = 94.5%` are exact `file@1` hits).
   - Provider calls validate all probabilities, refuse silent retries, enforce per-request token limits before sending, and never fall back silently to lexical results.

## Alternatives considered and pruned

- **One-shot definition maps (`one-shot-map`) and cached-prefix maps (`cached-map-luna`):** Pruned at Phase 0 before paid runs—projected `$0.014–$1.89/query` (17–2,300× `csj`) with 89 infeasible queries over context limits.
- **Lexical-only two-stage (`DG-L`, `DJ-L`, `B-L`) and single-stage verdict-only (`Family A`):** Pruned in Batch 2b—cannot match `union` recall (`63–65/96` vs `79–81/96` reg@1).
- **`jev-1.13.0` as `dcs` judge:** Dominated by `jev-1.14.0` in Batch 1; retained only as the live `csj 1.2.0` baseline.
- **`jev-1.16.0` (Frontier 1–2):** Routes better than 1.14 on large card states but below Gemini. As the router (`choice16`) it cut cost 18% and latency 12% but lost a `region@1` query, short of the bar for replacing Gemini (no accuracy loss and a weighted gain ≥ 3.0). As escalation judge it was worse than 1.14 at the same price; as verdict judge it lost 5 `file@1`.
- **Other v0.2.0 levers that lost on dev:** `f2r8` (+1 reg@1 and −1 file@1 over `f2r6` at +15% cost), `f1r*` (loses the owner when file #1 is a caller), a 16- or 12-file route state (−3/−5 reg@1), short per-question text instead of a shared task, 60-line regions, anchored short-hit windows, and escalation off or retuned (0.10/0.25).
- **Docs-specific chunking (opt-in `docs: { sections, mode }`):** Heading-aware sections, prose file cards and a docs rubric matched the default on docs dev (33 vs 34/38 `section@1`) with tighter answers (median 31 vs 41 lines) but no accuracy gain: the gold file is always in the shortlist, so routing decides. Left off the default.

## Known gaps and future work

### 1. Per-file region localization (partly addressed in v0.2.0)

v0.2.0's `f2r6` verdict recovered some of the in-file misses described below (+4 `region@1` net on dev, where 11 misses had the right file). The rest are verdict mis-rankings (gold region judged, but an adjacent region scored higher) or gold regions far down the file's local ranking; neither responds to a wider budget. The original v0.1.0 analysis:

On the sealed 54-query confirmation set (`eval/CONFIRM-REPORT.md`), `dcs-u20-f2r4-widej6` reached **`43/44` (`97.7%`, `4W/0L`) `file@1`**—including `10/10` on whole-repo Kubernetes—at `-37.2%` cost and `0.91×` warm p50, yet tied `csj 1.2.0` on **`region@1`** (`37.0/44` vs `37.5/44`, `3W/4L`, `p = 0.7734`). Diagnostic miss anatomy across the 88 positive confirmation draws pinpointed why:
- **12 of 14 missed `region@1` draws (6 of 7 queries)** already had the right file at rank 1.
- **10 of 14** did not escalate because an adjacent/supporting chunk inside that file scored `verdictDirect >= 0.15`, and **12 of 14** never had the gold region inside `dcs`'s judged top-10 at all.

Because Round 1's `f2r4` budget inspects only 2 candidate chunks per top file (vs `csj`'s 24 regions), large Go/Rust/Python files can hide the exact gold function below local rank 2. Concrete next-iteration improvements to test later:
1. **Wider per-file region coverage:** Evaluate `f2r6` / `f2r8` (3–4 regions per top-2 file) or `f3r6` / `f3r8` (`--design high-accuracy`), and/or an intra-file localization pass when file #1 has high route confidence (`route >= 0.8`) but mediocre verdict directness (`0.15 <= verdictDirect < 0.60`).
2. **Anchor tiny-hit clipping to the hit (`src/representations.ts:187–251`):** When expanding a `<12`-line `sgrep` hit to an enclosing chunk longer than 95 lines, anchor the 95-line window around the `sgrep` hit rather than recentering on the earliest lexical query term (which can clip the original hit off the bottom of a long chunk).
3. **Fresh confirmation set required:** Because the v1 confirmation split (`confirmDigest: f635e63d...`) is permanently sealed in `eval/confirm-receipt.json`, any localization iteration must be validated on a **brand-new sealed confirmation set** before shipping as a new default.

### 2. Round-3 coding-agent benchmark (Batch 5, deferred)

Retrieval accuracy and cost are verified, but end-to-end agent efficacy (paired log-ratio of total tool calls, input tokens, wall time, and answer accuracy vs `rg`-only and `csj 1.2.0`, plus directive-`AGENTS.md` adoption rate) has not yet been measured. When resumed, run the preregistered Batch 5 design (Plan §7.5): 10–12 hard symptom-phrased tasks screened to `≥ 1.5×` Round-2 median tool calls across 3 agents (including `dswe`) in isolated `/tmp` snapshots with Stage-1 interim stopping.
