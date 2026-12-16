# Evaluation Results (`dcs` vs `csj 1.2.0`)

Every paid experiment was preregistered in [eval/LEDGER.md](LEDGER.md) with hard pre-send token and USD caps, content-addressed response caching, zero silent paid retries, and public repositories only. Total paid spend across all seven batches (Phase 0 through Batch 4 confirmation and Linux stress): **`$1.7848` USD**.

## Summary comparison (live `dcs-u20-f2r4-widej6` vs live `csj 1.2.0` on `jev-1.13.0`)

| Split | Arm | Region@1 | File@1 | Absence / False Abs | Mean $/query | Warm p50 | Matched p90 | Real Cold p50 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| **Dev** (157q, Batch 2a/3) | `csj 1.2.0` | 68/96 (70.8%) | 118/142 (83.1%) | 14/15 / 6/142 | $0.000825 | 596.9 ms | 948.4 ms | 991.7 ms |
| **Dev** (157q, Batch 3) | `dcs` (`f2r4`, default) | **79/96 (82.3%)** `17W/6L p=0.017` | **128/142 (90.1%)** `13W/3L p=0.011` | **15/15 / 4/142** | **$0.000567 (-31.3%)** | **559.2 ms (0.94×)** | 1,049.1 ms (1.11×) | 1,411.0 ms (1.42×) |
| **Dev** (157q, Batch 3) | `dcs` (`f3r6`, high-accuracy) | **81/96 (84.4%)** `18W/5L p=0.005` | **130/142 (91.5%)** `15W/3L p=0.004` | **15/15 / 2/142** | $0.000639 (-22.5%) | **565.1 ms (0.95×)** | **976.4 ms (1.03×)** | 1,460.1 ms (1.47×) |
| **Confirm** (54q × 2, Batch 4) | `csj 1.2.0` | **37.5/44 (85.2%)** | 39.5/44 (89.8%) | 10/10 / 0/44 | $0.000806 | 607.8 ms | 780.0 ms | 1,099.5 ms |
| **Confirm** (54q × 2, Batch 4) | `dcs` (`f2r4`, default) | 37.0/44 (84.1%) `3W/4L p=0.773` | **43.0/44 (97.7%)** `4W/0L p=0.063` | **10/10 / 0/44** | **$0.000506 (-37.2%)** | **551.0 ms (0.91×)** | **788.9 ms (1.01×)** | **1,224.7 ms (1.11×)** |
| **Linux stress** (10q, non-gated) | `csj 1.2.0` | 5/10 | 9/10 | — / 0/10 | $0.000650 | 1,226.2 ms | — | — |
| **Linux stress** (10q, non-gated) | `dcs` (`f2r4`, default) | **7/10** `3W/1L p=0.313` | 9/10 | — / 1/10 | **$0.000502 (-22.7%)** | 1,319.1 ms | — | — |

Matched p90 includes only queries where both tools searched the full repository (excluding `csjSubdir` queries on CPython and Kubernetes, where `csj 1.2.0` exceeds its 64 MiB source cap while `dcs` indexes the entire repository). `dcs` warm time includes full local CPU/indexing/parallel-`sgrep` work, live API latency, and measured CLI startup (`64.2 ms`); cold p50 adds each arm's measured fresh-snapshot cold-minus-warm delta to its warm wall time.

## Confirmation breakdown by stratum (Batch 4, sealed one-look)

Full report: [CONFIRM-REPORT.md](CONFIRM-REPORT.md). Permanent lock receipt: [confirm-receipt.json](confirm-receipt.json) (`confirmDigest: f635e63d...`).

| Stratum (n) | `csj` Region@1 | `dcs` Region@1 | `csj` File@1 | `dcs` File@1 | `csj` / `dcs` Absence |
|---|---:|---:|---:|---:|---:|
| `regression` (`csj/validation.json`, 14) | 13/14 | **14/14** (`1W/0L`) | 13/14 | **14/14** (`1W/0L`) | 0 / 0 fAbs |
| `scale` (whole-repo Kubernetes vs `csj -d`, 10) | **7.5/10** | 7/10 (`1W/2L`) | 8.5/10 | **10/10** (`2W/0L`) | 0 / 0 fAbs |
| `wording-mismatch` (`caddy`, `celery`, `tokio`, `hono`, 20) | **17/20** | 16/20 (`1W/2L`) | 18/20 | **19/20** (`1W/0L`) | 0 / 0 fAbs |
| `negative` (10) | — | — | — | — | **10/10** / **10/10** |

**Gate 4 verdict:**
- **Passed (8/9):** `realLocations` (`0` errors), `noStratumRegression`, `absence` (`10/10` flagged, `0/44` false absence), `cheaper`, `savings30` (`-37.19%`), `warmP50_150` (`0.91×`), `matchedP90_150` (`1.01×`), `coldP50_150` (`1.11×`), plus `54/54` (`100%`) repeat determinism and `43/44` (`97.7%`, `4W/0L`) `file@1`.
- **Failed (1/9):** primary `region@1` paired sign test `p < 0.05` (`3W/4L/37T`, `p = 0.7734`). No parameters were re-tuned after observing confirmation.

**Root-cause diagnosis of the `region@1` gap:** Across the 88 positive confirmation draws, 12 of `dcs`'s 14 missed `region@1` draws (6 of 7 queries) already had the right file at rank 1, 10 did not escalate because an adjacent chunk in that file scored `>= 0.15`, and 12 never had the gold region inside `dcs`'s judged top-10—directly reflecting Round 1's tight `f2r4` budget (2 candidate chunks per file vs `csj`'s 24 regions).

## Batch-by-batch experimental log

| Batch | Purpose | Requests | Settled USD | Key finding | Report |
|---|---|---:|---:|---|---|
| **Phase 0** | 16 pinned snapshots, 221-query frozen registry, oracle ceilings | 0 | $0.0000 | `union@64` reaches `100%` file / `90.6%` region recall; pruned `one-shot-map` & `cached-map-luna` on cost | [PHASE0-REPORT.md](PHASE0-REPORT.md) |
| **Batch 1** | Calibration across `jev-1.13`, `jev-1.14`, `gemini-decision-2` (`gpt-6-luna` 401) | 321 | $0.2302 | `gemini-decision-2`: 100% gold@1 / 1.000 AUC, 100% deterministic; `jev-1.14` beats `1.13` on routing; dropped `1.13` from `dcs` | [LEDGER.md](LEDGER.md) |
| **Batch 2a** | Live `csj 1.2.0` (`jev-1.13` & `jev-1.14`) dev baselines | 314 | $0.2618 | `csj 1.13`: `68/96` reg@1, `118/142` file@1, `$0.000825`, `597 ms`; `csj 1.14`: `66/96` (`p=0.79`) — model swap alone fails | [LEDGER.md](LEDGER.md) |
| **Batch 2b** | Initial judgment table (4,296 offline configs + `sgrep`-only `$0` baseline) | 1,275 | $0.6517 | `sgrep`-only hits `29/96`; Gate 2 strict `≤ csj` latency failed (`0/4,296`), exposing tiny `sgrep` spans & serial `loadIndex+sgrep` | [BATCH2B-REPORT.md](BATCH2B-REPORT.md) |
| **Batch 2c** | Full `sgrep` spans + tiny-span expansion + fixed `wide-cards` + parallel local timing (1,250 configs + 9-fold LORO-CV) | 523 | $0.3413 | `DG-U20-f2r4/wideJr6` won 6/9 LORO folds (`78/96`, `-35.5%`); `DG-U20-f3r6/wideJr6` hit `81/96` (`-25.0%`) | [BATCH2C-REPORT.md](BATCH2C-REPORT.md) |
| **Batch 3** | Live dev verification & simulation fidelity for top 2 designs | 549 | $0.1462 | Fidelity passed (`1.03–1.07×` cost, `0.76×` latency, `90.1–91.6%` positive top-1); `f2r4` passed all 8/8 live dev gates | [BATCH3-REPORT.md](BATCH3-REPORT.md) |
| **Batch 4** | One-look confirmation (54q × 2) + Linux stress (10q × 1) | 403 | $0.1537 | `97.7%` file@1 (`4W/0L`), `-37.2%` cost, `0.91×` warm p50, `1.01×` matched p90, `1.11×` cold p50; tied `region@1` (`3W/4L`) | [CONFIRM-REPORT.md](CONFIRM-REPORT.md) |
| **Total** | | **3,385** | **$1.7848** | | |

## Deferred follow-ups

1. **Per-file region localization iteration + fresh confirmation set:** Test wider Round-1 per-file region budgets (`f2r6`/`f2r8` or `f3r6`, plus anchoring `<12`-line `sgrep` hit expansion so long chunks cannot clip the original hit) and validate against a brand-new sealed confirmation set to close the `file@1` (`97.7%`) → `region@1` (`84.1%`) gap while retaining ~25–35% cost savings.
2. **Round-3 coding-agent benchmark (Batch 5):** Measure paired tool calls, input tokens, wall time, and answer accuracy of `dcs` vs `rg`-only and `csj 1.2.0` across 3 agents (including `dswe`) on 10–12 hard tasks (`≥ 1.5×` Round-2 median tool calls) plus a directive-`AGENTS.md` adoption arm.
