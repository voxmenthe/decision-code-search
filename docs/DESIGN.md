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
    1. Route:   20 compact file cards ─▶ gemini-decision-2 (yesno)
    2. Verdict: top 2 files, 4 localized regions ─▶ gemini-decision-2 (score4)
    3. Escalate (only if verdictDirect < 0.15):
         44 remaining union@64 files ─▶ jev-1.14.0 (choice16)
         top 6 unjudged regions      ─▶ gemini-decision-2 (score4)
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
4. **Shipped preset (`dcs-u20-f2r4-widej6`, alias `default`) vs `high-accuracy` (`dcs-u20-f3r6-widej6`).**
   - `dcs-u20-f2r4-widej6` won 6/9 folds in Batch 2c leave-one-repo-out CV (9/9 folds selected the `U20-score4/wideJ` family) and was the only candidate clearing all 8 live dev gates in Batch 3 (`79/96` reg@1, `128/142` file@1, `-31.3%` cost, `0.94×` warm p50).
   - `dcs-u20-f3r6-widej6` (`--design high-accuracy`) judges 3 files / 6 regions in Round 1 (`81/96` reg@1, `130/142` file@1, `2/142` false absences on dev at `-22.5%` cost and `0.95×` warm p50).
5. **Output contract and failure discipline (`src/cli.ts`, `src/requests.ts`, `src/answers.ts`).**
   - Keeps `csj`'s compact agent-friendly output while adding Round 2's two unmeasured recommendations: printing the matching source line on each `used by` reference, and printing one region body by default when the top result is high-confidence (`direct >= 0.70`, calibrated on Batch 3 dev where `69/73 = 94.5%` are exact `file@1` hits).
   - Provider calls validate all probabilities, refuse silent retries, enforce per-request token limits before sending, and never fall back silently to lexical results.

## Alternatives considered and pruned

- **One-shot definition maps (`one-shot-map`) and cached-prefix maps (`cached-map-luna`):** Pruned at Phase 0 before paid runs—projected `$0.014–$1.89/query` (17–2,300× `csj`) with 89 infeasible queries over context limits.
- **Lexical-only two-stage (`DG-L`, `DJ-L`, `B-L`) and single-stage verdict-only (`Family A`):** Pruned in Batch 2b—cannot match `union` recall (`63–65/96` vs `79–81/96` reg@1).
- **`jev-1.13.0` as `dcs` judge:** Dominated by `jev-1.14.0` in Batch 1; retained only as the live `csj 1.2.0` baseline.

## Known gaps and future work

### 1. Iterating on per-file region localization (top accuracy opportunity)

On the sealed 54-query confirmation set (`eval/CONFIRM-REPORT.md`), `dcs-u20-f2r4-widej6` reached **`43/44` (`97.7%`, `4W/0L`) `file@1`**—including `10/10` on whole-repo Kubernetes—at `-37.2%` cost and `0.91×` warm p50, yet tied `csj 1.2.0` on **`region@1`** (`37.0/44` vs `37.5/44`, `3W/4L`, `p = 0.7734`). Diagnostic miss anatomy across the 88 positive confirmation draws pinpointed why:
- **12 of 14 missed `region@1` draws (6 of 7 queries)** already had the right file at rank 1.
- **10 of 14** did not escalate because an adjacent/supporting chunk inside that file scored `verdictDirect >= 0.15`, and **12 of 14** never had the gold region inside `dcs`'s judged top-10 at all.

Because Round 1's `f2r4` budget inspects only 2 candidate chunks per top file (vs `csj`'s 24 regions), large Go/Rust/Python files can hide the exact gold function below local rank 2. Concrete next-iteration improvements to test later:
1. **Wider per-file region coverage:** Evaluate `f2r6` / `f2r8` (3–4 regions per top-2 file) or `f3r6` / `f3r8` (`--design high-accuracy`), and/or an intra-file localization pass when file #1 has high route confidence (`route >= 0.8`) but mediocre verdict directness (`0.15 <= verdictDirect < 0.60`).
2. **Anchor tiny-hit clipping to the hit (`src/representations.ts:187–251`):** When expanding a `<12`-line `sgrep` hit to an enclosing chunk longer than 95 lines, anchor the 95-line window around the `sgrep` hit rather than recentering on the earliest lexical query term (which can clip the original hit off the bottom of a long chunk).
3. **Fresh confirmation set required:** Because the v1 confirmation split (`confirmDigest: f635e63d...`) is permanently sealed in `eval/confirm-receipt.json`, any localization iteration must be validated on a **brand-new sealed confirmation set** before shipping as a new default.

### 2. Round-3 coding-agent benchmark (Batch 5, deferred)

Retrieval accuracy and cost are verified, but end-to-end agent efficacy (paired log-ratio of total tool calls, input tokens, wall time, and answer accuracy vs `rg`-only and `csj 1.2.0`, plus directive-`AGENTS.md` adoption rate) has not yet been measured. When resumed, run the preregistered Batch 5 design (Plan §7.5): 10–12 hard symptom-phrased tasks screened to `≥ 1.5×` Round-2 median tool calls across 3 agents (including `dswe`) in isolated `/tmp` snapshots with Stage-1 interim stopping.
