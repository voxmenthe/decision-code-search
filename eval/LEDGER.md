# Experiment Ledger (`dcs` vs `csj 1.2.0`)

Every paid batch is preregistered here before any request is sent. The harness
reads the `ledger-caps` JSON block below and refuses to send past any cap.

```json ledger-caps
{
  "batch-1-calibration": {
    "maxInputTokens": 12500000,
    "maxCostUsd": 1.0,
    "maxRequestTokens": 110000,
    "allowedModels": [
      "jev-1.13.0",
      "jev-1.14.0",
      "gemini-decision-2",
      "gpt-6-luna"
    ],
    "allowedSplits": ["dev"]
  },
  "batch-2a-csj-baselines": {
    "maxInputTokens": 12000000,
    "maxCostUsd": 0.55,
    "maxRequestTokens": 80000,
    "allowedModels": [
      "jev-1.13.0",
      "jev-1.14.0"
    ],
    "allowedSplits": ["dev"]
  },
  "batch-2b-judgment-table": {
    "maxInputTokens": 32000000,
    "maxCostUsd": 2.2,
    "maxRequestTokens": 110000,
    "allowedModels": [
      "jev-1.14.0",
      "gemini-decision-2"
    ],
    "allowedSplits": ["dev"]
  },
  "batch-2c-pareto-probe": {
    "maxInputTokens": 12000000,
    "maxCostUsd": 0.9,
    "maxRequestTokens": 110000,
    "allowedModels": [
      "jev-1.14.0",
      "gemini-decision-2"
    ],
    "allowedSplits": ["dev"]
  },
  "batch-3-live-dev": {
    "maxInputTokens": 6000000,
    "maxCostUsd": 0.5,
    "maxRequestTokens": 110000,
    "allowedModels": [
      "jev-1.14.0",
      "gemini-decision-2"
    ],
    "allowedSplits": ["dev"]
  },
  "batch-4-confirm": {
    "maxInputTokens": 9000000,
    "maxCostUsd": 0.65,
    "maxRequestTokens": 110000,
    "allowedModels": [
      "jev-1.13.0",
      "jev-1.14.0",
      "gemini-decision-2"
    ],
    "allowedSplits": ["confirm"]
  },
  "batch-4-stress": {
    "maxInputTokens": 2000000,
    "maxCostUsd": 0.15,
    "maxRequestTokens": 110000,
    "allowedModels": [
      "jev-1.13.0",
      "jev-1.14.0",
      "gemini-decision-2"
    ],
    "allowedSplits": ["stress"]
  },
  "frontier-1-jev116-calibration": {
    "maxInputTokens": 6000000,
    "maxCostUsd": 0.06,
    "maxRequestTokens": 110000,
    "allowedModels": ["jev-1.16.0"],
    "allowedSplits": ["dev"]
  },
  "frontier-2-code-dev": {
    "maxInputTokens": 15000000,
    "maxCostUsd": 0.8,
    "maxRequestTokens": 110000,
    "allowedModels": ["gemini-decision-2", "jev-1.14.0", "jev-1.16.0"],
    "allowedSplits": ["dev"]
  },
  "frontier-3-docs-dev": {
    "maxInputTokens": 2500000,
    "maxCostUsd": 0.25,
    "maxRequestTokens": 110000,
    "allowedModels": ["gemini-decision-2", "jev-1.14.0"],
    "allowedSplits": ["dev"]
  },
  "frontier-4-confirm": {
    "maxInputTokens": 1500000,
    "maxCostUsd": 0.15,
    "maxRequestTokens": 110000,
    "allowedModels": ["gemini-decision-2", "jev-1.14.0"],
    "allowedSplits": ["confirm"]
  },
  "drex-1-models": {
    "maxInputTokens": 30000000,
    "maxCostUsd": 0.8,
    "maxRequestTokens": 110000,
    "allowedModels": ["gemini-decision-2", "jev-1.14.0", "jev-1.16.0", "drex-max-v2.5"],
    "allowedSplits": ["dev"]
  },
  "drex-2-levers": {
    "maxInputTokens": 40000000,
    "maxCostUsd": 1.2,
    "maxRequestTokens": 110000,
    "allowedModels": ["gemini-decision-2", "jev-1.14.0", "jev-1.16.0", "drex-max-v2.5"],
    "allowedSplits": ["dev"]
  },
  "drex-3-confirm": {
    "maxInputTokens": 20000000,
    "maxCostUsd": 0.5,
    "maxRequestTokens": 110000,
    "allowedModels": ["gemini-decision-2", "jev-1.14.0", "jev-1.16.0", "drex-max-v2.5"],
    "allowedSplits": ["confirm"]
  }
}
```

---

## Phase 0 — Free Groundwork (2026-12-15, $0.00)

- **Registry frozen:** `eval/registry.json` (`digest: 9aa9bfd2d44a06b4a6649fa69db608e33f102bd626c6a397ce590d9795d565a6`, `confirmDigest: f635e63d8607e903d42a7a811f57d304a7e91925ce43db722b74eaf4c28d4eab`), 221 queries (`157 dev`, `54 confirm`, `10 stress`).
- **Gate 0 result:** **PASS.** `union@64` achieves 100.0% (142/142) file recall and 90.6% region recall (`union_refs@64`: 91.7%); `better-shortlist-jev` oracle hits 16/16 matched hard dev queries vs csj's 10/16 at modeled `$0.000586/query` (≤ `$0.00075` cap, 0 infeasible).
- **Pruned before spend:** `one-shot-map` ($0.014–$1.89/query, 89 infeasible) and `cached-map-luna` ($0.019–$0.30/query) dropped as defaults. `wide-judging` ($0.00082–$0.00177/query) retained as escalation-only.
- **Evidence:** `eval/PHASE0-REPORT.md`.

---

## Batch 1 — Calibration (`batch-1-calibration`, preregistered 2026-12-15)

- **Question:** Across `jev-1.13.0`, `jev-1.14.0`, `gemini-decision-2`, and `gpt-6-luna`, how do routing discrimination (gold@1, AUC vs card state size `16 ⊂ 64 ⊂ 256 ⊂ whole/1000`), verdict accuracy (vs region count `6 ⊂ 12 ⊂ 24 ⊂ 48`), existence separation, test-retest determinism, `yesno` vs `choice16`, wording sensitivity, latency, bytes/token, per-question overhead, and Luna cross-query prefix caching behave?
- **Sample:** 12 frozen `dev` queries (`v2q3`, `c2`, `c9`, `new16`, `r1`, `r2`, `r3`, `r4`, `neg1`, `neg2`, `postgres:autovacuum_trigger_decision`, `cpython:asyncio_selector_event_loop`) = 434 single-page requests (5.31M est tokens / 11.68M upper bound; $0.38 est / $0.84 upper bound).
- **Preregistered predictions (§7.2):**
  1. Jev's discrimination degrades beyond ~32k-token states; Gemini D2 degrades less.
  2. Gemini D2 at 12 regions matches or beats Jev 1.13 at 24 regions on localization cases.
  3. Jev 1.14 is within noise of Jev 1.13.
  4. Per-unit `yesno` matches `choice16` within noise and removes menu-composition effects.
- **Decision / reversal criteria:**
  - Drop any model dominated at every state size and not cheaper.
  - Pick Batch 2 state size(s) as the largest size before AUC drops > 0.03 or gold@1 drops > 10 points.
  - Decide whether wide judging survives as escalation only or is dropped.
  - Set repeats policy from measured test-retest disagreement (deterministic -> 1 run; nondeterministic -> repeat disagreements only).
  - Calibrate exact bytes/token and latency curves before Batch 2.
- **Noise floor:** n = 10 positives (SE ~15 pts on single-run accuracy; AUC and paired probability deltas on 160 card / 60 region judgments give ~0.03 AUC resolution); 6 queries × 2 stages repeated twice directly measure per-model test-retest spread.
- **Hard caps:** 12,500,000 input tokens, $1.00 USD, 110,000 tokens/request, `dev` split only.
- **Actual outcome (2026-12-15, `$0.2301` settled across 321 live requests + 3 cache hits, 0 errors, 0 429s):**
  - `gpt-6-luna`: blocked on `OPENAI_API_KEY` HTTP 401 `invalid_api_key` (1 failed reservation `$0.002` marked `unknown`); skipped pending valid key.
  - `gemini-decision-2` (`$0.1281`, p50 `340 ms`, p90 `582 ms`, `3.06` B/tok route, `3.42` B/tok verdict, latency `206.5 + 0.00980*tok + 1.165*q` ms): **100% (10/10) gold@1 and 1.000 AUC** across ALL card sizes (16/64/256/whole) and region sizes (6/12/24/48); **100% deterministic** (`testRetest meanAbsDiff = 0`); `yesno` (100%) > `choice16` (95%); clean separation on `verdictDirect` (`+0.287`) and `existence` (`+0.079`); paid tier confirmed.
  - `jev-1.14.0` (`$0.0510`, p50 `120 ms`, p90 `272 ms`, `3.14` B/tok route, `3.70` B/tok verdict, latency `68.9 + 0.00819*tok` ms): beat `jev-1.13.0` on routing (`yesno` 82.5% vs 72.5%, `choice16` 90% vs 85%, card@16 90% vs 70%) at identical price and latency; `choice16` > `yesno`; nondeterministic (`meanAbsDiff = 0.010`, `rank1Agreement = 1.0`); `verdictDirect` separates cleanly (`+0.48`), standalone `existence` overlaps (`-0.09`).
  - `jev-1.13.0` (`$0.0510`, p50 `112 ms`): dominated by `jev-1.14.0` at same price/speed -> **dropped from `dcs` candidates**, kept as live `csj 1.2.0` baseline.
  - Neighbor drift across all state sizes was tiny (`meanAbsDiff 0.007–0.033`, zero AUC collapse), validating offline judgment-table projection fidelity.
  - **Evidence:** `.work/batch1-calibration/analysis.json`, `.work/batch1-calibration/calibration.jsonl`, `.work/spend.jsonl`.

---

## Batch 2a — Live `csj 1.2.0` Baselines on Dev (`batch-2a-csj-baselines`, preregistered 2026-12-15)

- **Question:** What are the exact live warm-index relevance, absence, cost, and latency numbers of `csj 1.2.0` (`jev-1.13.0`) and `csj 1.2.0` (`jev-1.14.0`) across all 157 frozen `dev` queries, does swapping `jev-1.13.0 -> jev-1.14.0` alone improve `csj`, and what is the full 157-query failure anatomy (shortlist vs routing vs localization vs verdict vs absence)?
- **Sample:** All 157 frozen `dev` queries × 2 models (`jev-1.13.0`, `jev-1.14.0`), 1 repeat each after warming `csj` lexical index caches (`--mode lexical`, $0). Expected ~18k–20k tokens/query × 314 runs ≈ 6.0M input tokens (~`$0.25` USD).
- **Preregistered predictions:**
  1. `csj` (`jev-1.14.0`) improves slightly over `csj` (`jev-1.13.0`) on routing-sensitive dev queries at matching cost/latency, but still loses to `dcs` candidates on wording-mismatch, shortlist misses, and hard verdict cases.
  2. Mean `csj` cost lands near `$0.00075/query` (`±20%`); warm median wall time lands around `350–550 ms`.
- **Decision / reversal criteria:**
  - Sets the exact empirical dev target bar (cost, warm median/p90 latency, per-stratum file@1/region@1/absence) for Batch 2b judgment table design and Gate 2 Pareto comparison.
  - Identifies where `csj` misses across all 157 dev queries so Batch 2b covers the highest-leverage `dcs` architectures without wasting spend on irrelevant mechanisms.
- **Noise floor:** n = 142 positives (96 region-labeled), 15 negatives; single-run SE on overall region@1 ~4–5 pts; paired sign test resolves ≥10-query net swings at p < 0.05.
- **Hard caps:** 12,000,000 input tokens, $0.55 USD, 80,000 tokens/request, `dev` split only, `jev-1.13.0` and `jev-1.14.0` only.
- **Actual outcome (2026-12-15, `$0.2618` settled across 314 live `csj` runs, 0 errors):**
  - `csj 1.2.0` (`jev-1.13.0`, `$0.1295`): `file@1` **83.1% (118/142)**, `file@3` 92.3%, `region@1` **70.8% (68/96)**, `region@3` 84.4%, `regionRecall@10` 67.7%, `absenceFlagged` 14/15 (93.3%), `falseAbsence` 6/142 (4.2%), mean cost **`$0.000825/query`** (`19,642` input tokens, `2.74` reqs), warm wall time **p50 `597 ms`**, **p90 `986 ms`**.
    - By stratum (`file@1` / `region@1`): `regression` 82.5% / 90.0%; `csj-misses` 89.1% / 80.4%; `agent-tasks` 87.5% / —; `scale` 85.0% / 65.0% (20% falseAbsence); `wording-mismatch` 65.0% / 45.0% (10% falseAbsence).
  - `csj 1.2.0` (`jev-1.14.0`, `$0.1322`): `file@1` 82.4% (117/142), `region@1` 68.8% (66/96), `absenceFlagged` 15/15 (100%), `falseAbsence` 4/142 (2.8%), mean cost `$0.000842/query`, warm p50 `616 ms`, p90 `1022 ms`. Paired vs `jev-1.13.0`: `region@1` 6 wins / 8 losses (`p = 0.788`), `file@1` 5 wins / 6 losses (`p = 0.726`) -> **model upgrade alone inside `csj` does NOT beat `csj 1.2.0`!**
  - **Miss anatomy (`csj 1.13`, 38 misses total):** 14 of 28 `region@1` misses already had the right file at rank 1 (wrong region/verdict); 17 of 28 already had the gold region in top-10 (13 in top-3); all 37 positive misses were within `lexical@32`, while `sgrep` lifted exact gold regions to ranks 1–10 on localization misses (`v2q15`, `dw15`, `dw04`, `v2q5`, `postgres:*`).
  - **Evidence:** `.work/batch-2a-csj-baselines/summary.json`, `.work/batch-2a-csj-baselines/scored.json`, `.work/batch-2a-csj-baselines/runs.jsonl`.

---

## Batch 2b — Judgment Table Collection & Offline Policy/LORO-CV Sweep (`batch-2b-judgment-table`, preregistered 2026-12-15)

- **Question:** Across all 157 frozen `dev` queries (`jev-1.14.0` + `gemini-decision-2`, `lexical` and `union` channels), which fixed design(s) among Families A (single-stage Gemini verdict-only + fallback), B (Jev route + compact Gemini verdict), C/D-J (lexical/union Jev→Jev + conditional Gemini/union cascade), and D-G (compact Gemini→Gemini) simultaneously beat live `csj 1.2.0` (`jev-1.13.0`) on ALL seven §8 Gate 2 criteria (paired `region@1` sign test `p < 0.05`, no stratum `losses > wins + 1`, absence/false-absence within 1 probe, mean `$/query < $0.000825`, warm p50 `≤ 597 ms`, warm p90 `≤ 1232 ms`, cold p50 `≤ csj`), and how does the Pareto frontier behave under 9-fold Leave-One-Repo-Out CV?
- **Sample:** All 157 frozen `dev` queries × 2 surviving models (`jev-1.14.0`, `gemini-decision-2`) collected via `requestedOnly` pooling (zero gold injection):
  - Route phase (dry-run verified): 628 pages (`314` Jev64 `choice16` + `314` Gemini32 `yesno`), 2.53M est tokens (`5.01M` upper bound), **`$0.1724`** est (`$0.3440` upper).
  - Verdict phase: demand-filtered pooled 24-region packs per `(query, model, rubric)` (`J` `score4` only; `G` `yes` + `score4`), metered with `--dry-run` after routes settle before buying. Expected total Batch 2b spend `$1.25–$1.80`.
- **Preregistered predictions:**
  1. `gemini-decision-2` verdict judging recovers a substantial fraction of `csj`'s 28 dev `region@1` misses (`17/28` already had gold region in top-10), yielding `p < 0.01` paired `region@1` improvement over `csj`.
  2. Lexical-first Jev→Jev + conditional Gemini rejudge / union fallback (Family C) and lexical/compact mixed Jev→Gemini (Family B) will dominate `csj` on cost (`< $0.00075/query`) and warm/cold median latency, while serial `union` defaults will exceed the warm p90 and cold median gates.
  3. Warm p90 (`≤ 1232 ms`) will be the tightest latency gate due to full-repo `postgres` (`1124 ms`) and `cpython` (`1246 ms`) lexical warm cache deserialization.
- **Decision / reversal criteria (Gate 2):**
  - Select up to 2 designs for Batch 3 live dev verification: widest margin passing all 7 gates + cheapest distinct alternative passing all 7 gates (or beating csj on all hard strata).
  - If NO simulated design clears all 7 gates, inspect the exact bottleneck (e.g., whether warm index deserialization on full `postgres`/`cpython` vs model/policy latency drives the failure) and present the Pareto frontier to the user if no architectural/local fix resolves it.
- **Noise floor:** n = 142 positives (96 region-labeled), 15 negatives; paired exact sign test on `region@1` detects net ≥ +10 wins at `p < 0.05`.
- **Hard caps:** 32,000,000 input tokens, $2.20 USD, 110,000 tokens/request, `dev` split only, `jev-1.14.0` and `gemini-decision-2` only.
- **Actual outcome (2026-12-15, `$0.6517` settled across 1,275 requests / 9.20M tokens, 0 errors; `$1.1437` cumulative spend across all batches):**
  - **Gate 2 result:** **FAIL (`0 / 4,296` configurations passed all 7 criteria simultaneously).** Stopping per Plan §1 & §7.3 to present the Pareto frontier to the user.
  - **Top Pareto frontier archetypes vs live `csj 1.2.0` (`jev-1.13.0`: `68/96` reg@1 [70.8%], `118/142` file@1 [83.1%], `14/15` abs, `6/142` fAbs, `$0.000825`, warm p50 `597 ms`, warm p90 `986 ms` [limit `1232 ms`], cold p50 `1033 ms`):**
    1. **Best accuracy & -40% cost (trades latency):** `DG-U24-f3r6-G-yesno` (100% deterministic Gemini route24 + verdict6 + union): **`76/96` (79.2%, +8.4 pts, 17W/9L p=0.084)** reg@1, **`123/142` (86.6%)** file@1, `15/15` abs, `9/142` fAbs (`DG-U32-f3r6-G-yesno`: `6/142` at `$0.000576`; `DG-U32-f4r8-G-score4`: `74/96`, `124/142`, `15/15`, `4/142` at `$0.000708`), **`$0.000492/query`**, warm p50 `824 ms`, warm p90 `2260 ms` (non-cpython `1309 ms`), cold p50 `1956 ms`. Note: 2 of its 9 reg@1 losses (`r9`, `new10`) were caused by a 1-line `sgrep` span `mlx/backend/cpu/softmax.cpp:20-20` outscoring full chunks.
    2. **Faster warm p50 & -11% cost & better accuracy (trades warm p90 / cold p50 / sign-test margin):** `B-L32-f5r10-G-score4 → B-U32-f6r12-G-score4` (`t=0.35`, lexical Jev→Gemini + conditional union cascade): **`72/96` (75.0%, 12W/8L p=0.252)** reg@1, **`121/142` (85.2%)** file@1, `15/15` abs, `5/142` fAbs, **`$0.000735/query`**, warm p50 **`541 ms`** (< csj!), warm p90 `1529 ms` (non-cpython `1196 ms`), cold p50 `1203 ms`.
    3. **Fastest & -40% cost (matches accuracy):** `C-union: DJ-L32-f6r12-J → B-U32-f5r10-G` (`t=0.65`): `69/96` (71.9%), `116/142` (81.7%), `15/15` abs, `6/142` fAbs, **`$0.000498/query`**, warm p50 **`393 ms`**, cold p50 `1054 ms`.
    4. **Baselines:** `csj` (`jev-1.14.0`) `66/96`, `$0.000842`, `616 ms`; `sgrep-only` ($0) `29/96`, `67/142`, `0/15` abs, `142 ms`; published `jegrep` (`cascade-balanced40` scale) `16/16` files & `29/29`–`31/31` regions, `$0.0049–$0.0051/query`, `1.87 s` median.
  - **Root causes of Gate 2 structural trade-off:** (1) Two serial `gemini-decision-2` calls have a `~520 ms` API floor (`206.5 ms` intercept/call), whereas `jev-1.14.0` alone cannot beat `csj` accuracy (`68/96` max); (2) `sgrep` provides `+11–13` reg@1 hits over lexical-only `DG-L` (`63–65/96 → 76/96`) at `+160 ms` warm / `+1.4s–4.8s` cold cost; (3) `dcs` indexes whole-repo `cpython` (`1246 ms` warm V8 deserialize > `1232 ms` p90 cap before any API call), whereas `csj` crashed on whole `cpython` and ran `-d` subdirs (`492–740 ms`).
  - **Evidence:** `eval/BATCH2B-REPORT.md`, `.work/batch-2b/report-summary.json`, `.work/batch-2b/table.jsonl`, `.work/batch-2b/local-timing.json`.

---

## Batch 2c — Targeted Pareto Probe: Full `sgrep` Localization + Tiny-Span Expansion + Conditional `U64` Escalation + Parallel Local Timing (`batch-2c-pareto-probe`, preregistered 2026-12-16)

- **User-authorized trade-off bar (2026-12-16):** Prioritize higher accuracy (`paired region@1 sign test p < 0.05`, no stratum `losses > wins + 1`, absence within 1 probe) and **30–40% lower decision-model cost** (`≤ 0.70× csj = $0.000577/query`), accepting up to **`~1.50× csj` latency** (`warm p50 ≤ 895 ms`, matched non-CPython whole-repo `warm p90 ≤ 1422 ms`, `cold p50 ≤ 1549 ms`).
- **Question:** After fixing (1) `sgrep` span truncation (`allSgrepSpans` preserved for routed files instead of capped at `k=24`), (2) `<12`-line `sgrep` span expansion to enclosing chunks + `fusedScore` weighting, (3) `PolicyCore` merged-file & unstarved-region `wide-cards` escalation to `union@64`, and (4) parallel `loadIndex + runSgrepRoot`, which designs across compact `DG-U` (16/24/32), escalating `DG-U → U64`, and fast mixed `B-U` achieve Pareto-optimal accuracy + cost + parallel latency?
- **Sample:** All 157 frozen `dev` queries (reusing all 314 cached `union` routes and unchanged Batch 2b verdicts via `.work/batch-2c/table.jsonl`). Round-1 verdict dry run metered 160 uncached `gemini-decision-2` pages (`1.26M` est tokens, `$0.126` est); conditional `escalate` + `escalate-verdict` pages fire only when `verdictDirect < triggerBelow` (`~$0.10–$0.25` est). Expected total Batch 2c spend: **`$0.25–$0.40`**.
- **Preregistered predictions:**
  1. Preserving all `sgrep` hits per routed file + expanding `<12`-line spans raises `DG-U24-f3r6` / `DG-U24-f4r8` candidate recall (`+4–5` regions already verified offline) and pushes `region@1` from `76/96 (79.2%, p=0.084)` past `p < 0.05` (`~80–84/96`, `+12–16 pts` over `csj`).
  2. Conditional `wide-cards` escalation (`U16/U24 → U64` when `verdictDirect < 0.25`) rescues shortlist misses (`v2q6`, `dw01`, `dw09`) and cuts false absences from `9/142` down to `≤ 5/142`, while keeping mean cost `≤ $0.00058/query` (`-30%` to `-40%` vs `csj`) and parallel warm/cold median `≤ 1.35× csj`.
- **Decision / reversal criteria:**
  - Select the top 2 designs clearing the user Pareto bar (accuracy leader within 1-query tolerance + cheapest/fastest distinct alternative) for Batch 3 live dev verification (including live parallel warm/cold timing vs `csj`).
- **Noise floor:** n = 96 region-labeled positives, 142 positives, 15 negatives; `gemini-decision-2` is 100% deterministic (`meanAbsDiff = 0`).
- **Hard caps:** 12,000,000 input tokens, $0.90 USD, 110,000 tokens/request, `dev` split only, `jev-1.14.0` and `gemini-decision-2` only.
- **Actual outcome (2026-12-16, `$0.3413` settled across 523 requests / 3.74M tokens; 1 transient Gemini 503 reservation `$0.0025` conservatively retained as `unknown` + explicitly operator-retried via `--retry-failed`; `$1.4849` cumulative spend):**
  - Evaluated 250 designs (1,250 threshold configs) + 9-fold LORO-CV + targeted `U16`/`U20` `f3r6`/`wideJr6` probes against live `csj 1.2.0` (`68/96` reg@1, `118/142` file@1, `14/15` abs, `6/142` fAbs, `$0.000825`, warm p50 `597 ms`, matched non-CPython whole-repo p90 `948 ms`, cold p50 `1,033 ms`).
  - Two clean sibling designs dominated the user-authorized Pareto frontier (same `union@20` Gemini `yesno` route + Gemini `score4` verdict + conditional `jev-1.14.0` `choice16` `wide-cards` over remaining 44 files with `r6`, `t=0.15`, `a=0.05`):
    1. **Accuracy leader (`DG-U20-f3r6-G-score4/wideJr6/t0.15/a0.05`):** **`81/96` (84.4%, +13.6 pts, 19W/6L `p=0.0073`)** reg@1, **`133/142` (93.7%, 16W/1L `p=0.0001`)** file@1, net positive wins in EVERY stratum (`10/10` regression, `42/46` & `46/46` csj-misses, `16/16` agent-tasks, `16/20` & `19/20` scale, `13/20` & `16/20` wording-mismatch), `15/15` abs, `3/142` fAbs, **`$0.000619/query` (-25.0%)**, warm p50 `742 ms (1.24×)`, matched p90 **`1,138 ms (1.20×)`**, `18.5%` escalation.
    2. **Cost champion & 6/9-fold LORO-CV consensus winner (`DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05`):** **`78/96` (81.3%, +10.5 pts, 17W/7L `p=0.0320`)** reg@1, **`131/142` (92.3%, 15W/2L `p=0.0012`)** file@1, net positive wins in EVERY stratum (`20/20` scale, `16/16` agent-tasks), `15/15` abs, `4/142` fAbs, **`$0.000532/query` (-35.5%)**, warm p50 `731 ms (1.22×)`, matched p90 `1,279 ms (1.35×)`, `22.3%` escalation.
  - Synthetic `cold p50` read `1,638–1,646 ms (1.59×)` only because 3 negative probes on `mlx` escalated across median index 78 (`[76]` = `1,336 ms = 1.29×`); real live parallel cold timing will be measured directly in Batch 3.
  - **Evidence:** `eval/BATCH2C-REPORT.md`, `.work/batch-2c/report-summary.json`, `.work/batch-2c/table.jsonl`.

---

## Batch 3 — Live Dev Verification & Simulation Fidelity (`batch-3-live-dev`, preregistered 2026-12-16)

- **Question:** When running our top 2 Batch 2c designs (`DG-U20-f3r6-G-score4/wideJr6/t0.15/a0.05` and `DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05`) LIVE end-to-end through production `src/search.ts` across all 157 frozen `dev` queries (with actual compact 20-file route packs and 4/6-region verdict packs, not pooled 64-file/24-region table packs), (a) does simulation fidelity hold (top-1 file agreement ≥ 90%, relevance within noise, exact cost within ±10%, warm latency within ±25%), (b) what are exact live costs, accuracies, warm latencies, and real parallel fresh-snapshot cold latencies vs `csj 1.2.0`, and (c) which single design advances as the frozen Batch 4 finalist?
- **Sample:** All 157 frozen `dev` queries × 2 designs, 1 live run each (`--fresh` bypassing answer cache, warm lexical + warm `sgrep` caches) + real fresh-snapshot parallel local cold benchmark across all 9 dev repos ($0 paid). Because both designs share identical deterministic `DG-U20` Gemini routes, Design 2 reuses Design 1's cached live routes while recording true live route latencies (`cached.latencyMs`). Expected spend: **`~$0.14–$0.20` USD** (`~1.5M–2.0M` input tokens).
- **Preregistered predictions:**
  1. Both designs pass all §7.4 simulation fidelity checks (top-1 file agreement ≥ 90%, cost within ±10%, warm median latency within ±25%).
  2. Live 4-region and 6-region verdict packs maintain or slightly improve `region@1` over pooled 24-region simulations (less neighbor dilution), with both designs clearing paired `region@1` `p < 0.05`, zero stratum regressions, `15/15` absence, and `≤ 4/142` false absences.
  3. Real parallel cold-start measurement + live API times keeps warm p50 `≤ 1.35× csj`, matched non-CPython warm p90 `≤ 1.40× csj`, and clarifies exact live cost/accuracy trade-off (`f2r4` at `-34%` to `-38%` vs `f3r6` at `-23%` to `-28%`).
- **Decision / reversal criteria:**
  - If simulation fidelity fails (`< 90%` top-1 agreement, `> 10%` cost error, or `> 25%` latency error), diagnose root cause before advancing.
  - Pick **ONE** finalist balancing accuracy and ~30–40% cost reduction (preferring simpler on a tie; `f2r4` wins if live accuracy stays near `f3r6` with ~35% savings; `f3r6` wins if it delivers a clear ≥3–4 region@1 / `p < 0.01` edge at ~25–30% savings). Freeze its `DesignConfig`, models, and thresholds before `cam` review and Batch 4 `--confirm`.
- **Noise floor:** n = 96 region-labeled positives, 142 positives, 15 negatives; `gemini-decision-2` is deterministic (round-1 route & verdict + round-2 verdict); only the ~18–22% escalated `jev-1.14.0` `choice16` routes have minor nondeterminism.
- **Hard caps:** 6,000,000 input tokens, $0.50 USD, 110,000 tokens/request, `dev` split only, `jev-1.14.0` and `gemini-decision-2` only.
- **Actual outcome (2026-12-16, `$0.1462` settled across 549 requests / 1.48M tokens, 0 errors; `$1.6311` cumulative spend):**
  - Reference `csj 1.2.0` (`jev-1.13.0`, warm dev): `68/96` reg@1 (70.8%), `118/142` file@1 (83.1%), `14/15` abs, `6/142` fAbs, `$0.000825/query`, warm p50 `596.9 ms`, matched non-CPython whole-repo p90 `948.4 ms`, real cold p50 `991.7 ms`.
  - **`dcs-u20-f2r4-widej6` (LIVE — PASSED ALL 8 / 8 GATES!):**
    - `region@1` **`79/96` (82.3%, +11.5 pts, `17W/6L`, `p = 0.0173`)**, `file@1` **`128/142` (90.1%, +7.0 pts, `13W/3L`, `p = 0.0106`)**, 0 stratum regressions, `15/15` abs, `4/142` fAbs, 0 location errors.
    - Exact live cost: **`$0.000567/query` (`-31.26%` savings vs `csj`!)**, `6,198` mean tokens (`3.17×` fewer than `csj`), `26.8%` escalation.
    - Exact live latency (incl. `64.2 ms` CLI startup + real parallel `loadIndex || sgrep` + true persisted live API latency): warm p50 **`559.2 ms` (`0.94× csj` — faster than `csj`!)**, matched non-CPython whole-repo p90 **`1,049.1 ms` (`1.11× csj`)**, real parallel cold p50 **`1,411.0 ms` (`1.42× csj`)**.
  - **`dcs-u20-f3r6-widej6` (LIVE — 7 / 8 gates, `-22.5%` cost vs `-30%` target):**
    - `region@1` **`81/96` (84.4%, +13.6 pts, `18W/5L`, `p = 0.0053`)**, `file@1` **`130/142` (91.5%, +8.5 pts, `15W/3L`, `p = 0.0038`)**, 0 stratum regressions, `15/15` abs, `2/142` fAbs, `20/20` scale & `16/16` agent-tasks, 0 location errors.
    - Exact live cost: `$0.000639/query` (`-22.50%` savings), warm p50 **`565.1 ms` (`0.95× csj`)**, matched p90 **`976.4 ms` (`1.03× csj`)**, real cold p50 **`1,460.1 ms` (`1.47× csj`)**.
  - **Simulation fidelity diagnosis (§7.4):** Cost (`1.033×` / `1.066×` ∈ `[0.90, 1.10]`) and warm p50 (`0.762×` / `0.765×` ∈ `[0.75, 1.25]` — live Gemini Decision-2 was faster on compact 20-card/4–6-region packs than Batch 1's large-state linear fit!) both PASSED. All-157 top-1 file agreement read `88.54%` / `87.26%` solely because 6 of the 18/20 rank-1 swaps were on `15/15`-absent `neg*` negative probes (arbitrary unrelated rank-1 file at `p≈0`); on the **142 positive queries**, top-1 agreement was **`91.55%` (130/142)** and **`90.14%` (128/142)** (both `≥ 90%`), and live accuracy matched or beat simulation (`f2r4`: `78/96 → 79/96`; `f3r6`: `81/96 → 81/96`).
  - **Finalist frozen:** **`dcs-u20-f2r4-widej6`** pinned as `"default"` in `src/policy.ts` & `src/search.ts` (only candidate passing all 8 live gates including `≥ 30%` savings, 6/9-fold LORO-CV consensus winner, simpler Round-1 budget, statistically tied with `f3r6` on dev within 2 queries while `11.3%` cheaper). `dcs-u20-f3r6-widej6` kept as optional `--design high-accuracy` preset.
  - **Evidence:** `eval/BATCH3-REPORT.md`, `.work/batch-3-live-dev/summary.json`, `.work/batch-3-live-dev/parallel-timing.json`.

---

## Batch 4 — One-Look Confirmation (`batch-4-confirm` & `batch-4-stress`, preregistered 2026-12-16)

- **Question:** On the 54 sealed confirmation queries (`split === "confirm"`, `confirmDigest: f635e63d8607e903d42a7a811f57d304a7e91925ce43db722b74eaf4c28d4eab`, spanning `csj/validation.json`, 20 new wording-mismatch queries across 4 unseen repos `caddy`/`celery`/`tokio`/`hono`, 10 `kubernetes` scale queries, and 10 new verified negatives), does the frozen `dcs 0.1.0` default (`dcs-u20-f2r4-widej6`: `gemini-decision-2` + conditional `jev-1.14.0` escalation) beat live `csj 1.2.0` (`jev-1.13.0`) run side-by-side the same day across all §8 + user-authorized gates? Separately (`batch-4-stress`, non-gated), how do `dcs` and `csj` compare on the 10 Linux subsystem stress queries?
- **Sample:**
  - `batch-4-confirm`: All 54 sealed `confirm` queries × `2` repeats per arm (`108` `dcs` draws + `108` `csj` draws, because both `csj`'s `jev-1.13.0` and `dcs`'s ~25% escalated `jev-1.14.0` routes are nondeterministic) + fresh-snapshot real parallel cold timing on all confirm repos ($0 paid). Estimated spend: **`~$0.16–$0.22` USD**.
  - `batch-4-stress` (non-gated report): 10 `stress` Linux queries × `1` repeat per arm on each query's labeled top-level subsystem (`~$0.02` USD).
- **Preregistered predictions:**
  1. `dcs-u20-f2r4-widej6` beats `csj 1.2.0` on paired `region@1` (`p < 0.05`, `+8–15 pts`), with zero stratum regressions (`losses ≤ wins + 1`), absence/false-absence within 1 probe of `csj`, and 0 invalid locations.
  2. Exact mean cost is `25–38%` cheaper than `csj` (well below `csj`'s cost per query).
  3. Warm p50 stays near or below `csj` (`≤ 1.25×`, gate `≤ 1.50×`), matched whole-repo warm p90 stays `≤ 1.35×` (gate `≤ 1.50×`), and real parallel cold p50 stays `≤ 1.50× csj`.
- **Decision / reversal criteria (Gate 4 — ONE LOOK ONLY):**
  - Enforced by `eval/confirm-receipt.json` permanent single-look lock bound to `confirmDigest`.
  - If all gates pass, advance frozen `dcs-u20-f2r4-widej6` to Batch 5 Round-3 agent benchmark.
  - **If any gate fails on confirmation, report honestly as-is and STOP — NEVER re-tune on confirmation data.**
- **Noise floor:** n = 44 positive confirm queries (30+ region-labeled across `validation`, `wording-mismatch`, `kubernetes`) + 10 negative probes, averaged across 2 live repeats per arm.
- **Hard caps:**
  - `batch-4-confirm`: 9,000,000 input tokens, $0.65 USD, 110,000 tokens/request, `confirm` split only, `jev-1.13.0`, `jev-1.14.0`, `gemini-decision-2`.
  - `batch-4-stress`: 2,000,000 input tokens, $0.15 USD, 110,000 tokens/request, `stress` split only, `jev-1.13.0`, `jev-1.14.0`, `gemini-decision-2`.
- **Actual outcome (2026-12-16, ONE-LOOK SEALED in `eval/confirm-receipt.json`; `batch-4-confirm`: `$0.1418` across 368 settled reqs / 2.66M tokens + 1 transient Gemini 503 explicitly retried; `batch-4-stress`: `$0.0119` across 35 settled reqs / 218k tokens; `$1.7848` grand cumulative spend):**
  - **Gate 4 Result: FAIL on primary `region@1 p < 0.05` gate (`3W/4L/37T`, `p = 0.7734`); PASS on all other 8 gates.** Stopping per Plan §7.4 & §8 without re-tuning on confirmation data.
  - **Confirmation (54 sealed queries × 2 repeats/arm; `dcs` `dcs-u20-f2r4-widej6` vs `csj 1.2.0` `jev-1.13.0`, same day):**
    - `region@1`: `dcs` **`37.0/44` (84.1%)** vs `csj` `37.5/44` (85.2%) — `3W/4L/37T` (`p = 0.7734`, **FAIL**).
    - `file@1`: `dcs` **`43.0/44` (97.7%)** vs `csj` `39.5/44` (89.8%) — **`4W/0L/40T` (`p = 0.0625`, +7.9 pts, zero losses!)**. By stratum: `regression` `14/14` vs `13/14`, `scale` (whole-repo 13,980-file Kubernetes vs `csj -d` subdirs) **`10/10`** vs `8.5/10`, `wording-mismatch` (unseen `caddy`/`celery`/`tokio`/`hono`) **`19/20`** vs `18/20`.
    - No stratum regression: **PASS** (`regression` 1W/0L, `scale` 1W/2L reg & 2W/0L file, `wording-mismatch` 1W/2L reg & 1W/0L file).
    - Absence: **`10/10` flagged, `0/44` false absence** (matches `csj` `10/10` & `0/44`, **PASS**).
    - Cost: `dcs` **`$0.000506/query`** (`5,390` mean tokens, `20.4%` escalation) vs `csj` `$0.000806/query` → **`-37.19%` savings** (**PASS**).
    - Latency (honest full local CPU + parallel `loadIndex || sgrep` + live API + CLI startup): warm p50 **`551.0 ms`** vs `607.8 ms` (**`0.91×` — faster than `csj`!**), matched whole-repo warm p90 **`788.9 ms`** vs `780.0 ms` (**`1.01×`**), real parallel cold p50 **`1,224.7 ms`** vs `1,099.5 ms` (**`1.11×`**) — all **PASS**.
    - Repeat determinism: `54/54` (`100.0%`) identical top-1 span across repeats; `0` invalid locations (**PASS**).
  - **Diagnostic root cause of the `region@1` gap (strictly post-mortem, zero re-tuning):** Of the 14 missed `region@1` draws (7 queries × 2 repeats), **12/14 (6/7 queries)** already had the exact gold file at rank 1 (`rightFileWrongRegion`), **10/14** did not escalate because an adjacent chunk in that right file scored `>= 0.15`, and **12/14** never had the gold region inside `dcs`'s judged top-10 — directly reflecting Round 1's aggressive `maxRegions = 4` (`2` regions/file) budget vs `csj`'s 24 regions.
  - **Linux stress test (10 queries × 1 repeat, non-gated, labeled top-level subsystem):** `dcs` **`7/10` reg@1** vs `csj` `5/10` (`3W/1L`, `p = 0.3125`), `9/10` vs `9/10` file@1, `1/10` vs `0/10` fAbs, `$0.000502` vs `$0.000650` (**`-22.74%` savings**), warm p50 `1,319.1 ms` vs `1,226.2 ms` (`1.08×`).
  - **Evidence:** `eval/CONFIRM-REPORT.md`, `eval/confirm-receipt.json`, `.work/batch-4-confirm/summary.json`, `.work/batch-4-stress/summary.json`.

---

## Frontier 1 — Jev 1.16 calibration (`frontier-1-jev116-calibration`, preregistered 2026-12-18)

Plan: four-axis frontier plan, Phase 1 (Jev 1.16 calibration).

- **Question:** On the exact Batch 1 calibration states (12 dev queries; nested card states 16 ⊂ 64 ⊂ 256 ⊂ whole/1000, nested region states 6 ⊂ 12 ⊂ 24 ⊂ 48; `yesno`, `choice16`, `score4`; repeats), how does `jev-1.16.0` compare with the stored `gemini-decision-2` and `jev-1.14.0` answers on routing gold@1 and AUC by state size, verdict accuracy, test–retest jitter, and latency?
- **Preregistered predictions:**
  1. Jev 1.16 matches or beats Jev 1.14 on routing (choice16 gold@1 ≥ 90%) and degrades less at the 256-card and whole-repo sizes (the release claims better long-context handling).
  2. Jev 1.16 does not reach Gemini D2's 100% gold@1 / 1.000 AUC at every size.
  3. Jev 1.16 keeps Jev's latency advantage (fixed cost per request well under Gemini's ~207 ms).
- **Decision rule:** If Jev 1.16 is dominated by Jev 1.14 (worse discrimination at every size, same price), drop it. Otherwise it gets dev stage trials in Frontier 2: escalation always; route/verdict only if its routing gold@1 and AUC are within 0.02 AUC / 1 query of Gemini at the 16–64-card sizes.
- **Noise floor:** n = 10 positives; ~0.03 AUC resolution (Batch 1).
- **Hard caps:** 6,000,000 input tokens, $0.30 (standard price), 110,000 tokens/request, `dev` only, `jev-1.16.0` only.

## Frontier 2 — code levers on dev (`frontier-2-code-dev`, preregistered 2026-12-18)

Plan: §6.1, §6.3, §6.4 and §7 Phases 2 and 4. Runs `node eval/cli.ts frontier`, which drives the product policy core through the response cache, so only requests no earlier run sent are paid.

- **Question:** Which single levers move v0.1.0 (`dcs-u20-f2r4-widej6`) on dev `region@1` / `file@1`, cost, and latency: verdict budget shape (`f2r6`, `f2r8`, `f1r4`, `f1r6`, `f3r6`), anchored short-hit expansion, in-file widening, route-state size (`u16`, `u12`), shorter route questions, shorter regions, and `jev-1.16.0` for escalation or route?
- **Preregistered predictions:**
  1. Widening the verdict budget (`f2r6`/`f2r8`) gains 2–4 `region@1` net, mostly on right-file misses, at +15–35% cost.
  2. `f1r4`/`f1r6` lose `file@1` (the second file is often the owner when the first is a caller).
  3. `u16` is within one query of v0.1.0 on both metrics at ~8–10% lower cost; `u12` loses at least one `file@1`.
  4. `jev-1.16.0` for escalation is within noise of `jev-1.14.0` on accuracy.
  5. Jev 1.16 for route is cheaper and faster but loses ≥ 2 `file@1` to Gemini.
- **Decision rule:** Plan §2.2 (admissibility + exchange rate) and §2.3 (Jev main-path bar). Gemini arms run once (deterministic); Jev arms get a repeat on queries whose top result differs from the Gemini arm before any Jev claim.
- **Noise floor:** 96 region queries / 142 file positives; a paired sign test needs about 6W/0L or 9W/2L to reach p < 0.05. Dev has been tuned on through four batches, so dev gains are provisional until the new confirmation set.
- **Hard caps:** 15,000,000 input tokens, $1.20, 110,000 tokens/request, `dev` only; `gemini-decision-2`, `jev-1.14.0`, `jev-1.16.0`.

### Frontier program budget (set by the user 2026-12-18)

The whole four-axis effort may spend at most **$3.00 settled across all providers**, and only where
a run can tell approaches apart. Caps are lowered so that settled spend of closed batches plus the
caps of open batches stays at or under $3.00: `frontier-1` is closed at its $0.053 settled
(cap 0.06); `frontier-2` drops from $1.20 to $0.80; `frontier-3-docs-dev` gets $0.25. The confirmation
batches get the remainder only if needed (about $0.10 expected).

### Frontier 1 — outcome (2026-12-18, $0.053 settled, 107 requests)

All three predictions held. On identical Batch 1 states, `jev-1.16.0` routes at 0.9 gold@1 at every
card-state size (AUC 0.973 / 0.980 / 0.993 / 0.993 at 16 / 64 / 256 / whole), where `jev-1.14.0` fell
to 0.8 past 16 cards; yes/no 0.90 and choice16 0.925 (1.14: 0.825 / 0.90); regions at 48: 0.9;
test–retest top-1 0.917 (1.14: 1.0); fixed latency about 93 ms (Gemini about 207 ms in Batch 1).
Gemini D2 stays at 1.0 everywhere. **Decision:** Jev 1.16 is not dominated, so it got dev stage
trials. **Deviation:** the rule admitted route/verdict trials only within 0.02 AUC / 1 query of
Gemini at 16–64 cards; at 16 cards the AUC gap was 0.027. The route and verdict trials ran anyway as
exploratory arms (about $0.10), and §2.3 still decides.

### Frontier 2 — outcome (2026-12-18, $0.685 settled)

Scored with plan §2.2 (weighted gain over v0.1.0; `eval/lib/frontier.ts` `gainOver`).

| Arm | region@1 | file@1 | fAbs | $/query | p50 ms | gain |
|---|---:|---:|---:|---:|---:|---:|
| v0.1.0 `dcs-u20-f2r4-widej6` | 79/96 | 128/142 | 4 | 0.000567 | 563 | – |
| `f2r6` | 81 | 132 | 3 | 0.000643 | 593 | +0.76 |
| `L` = `f2r6` + shared route task | 82 | 131 | 2 | 0.000611 | 585 | +1.58 |
| **`L-vshared`** = `L` + shared verdict task | **83** | **131** | **0** | **0.000571** | **575** | **+2.92** |
| `L-routej16c16` (Jev 1.16 choice16 route) | 81 | 132 | 2 | 0.000500 | 514 | +4.22 vs v0.1.0, +2.46 vs `L`, region −1 |
| `L-verdictj16` | 81 | 126 | 1 | 0.000364 | 509 | inadmissible |
| `L-escj16` | 80 | 129 | 3 | 0.000610 | 585 | −1.73 vs `L` |

Predictions: (1) widening held: `f2r6` +2 region net at +13% cost, `f2r8` +3 at +30%; (2) held:
`f1r4` −5 file@1, `f1r6` −1; (3) failed for `u16` (−3 region@1), held for `u12` (−4 file@1); (4) Jev
1.16 escalation is within sign-test noise but lower on both metrics at the same $0.042/M price, so it
is dropped; (5) held for the yes/no route (−2 file@1), failed for choice16 (+1 file@1, −1 region@1).
Escalation thresholds 0.10 / 0.25 were within ±0.4 of 0.15; turning escalation off is inadmissible.
Shortening regions to 60 lines and anchored short-hit expansion did not help.

**Jev 1.16 main path (§2.3): fails.** The best Jev route arm is +2.46 over the Gemini-only leader
with a one-query region@1 loss; the bar is no loss and ≥ 3.0. **Deviation:** the preregistered Jev
repeat on disagreeing queries was skipped, because recovering the lost query still leaves the gain
under 3.0, so the repeat cannot change the decision. **Exploratory levers added after
preregistration:** shared route task and shared verdict task (state the rubric once, ask
"Answer the task for uN" / "Score uN"). Dev gains are provisional until confirmation.

**All Frontier 2 arms on dev** (replayed from the stored traces at $0; gain is §2.2 over v0.1.0;
✗ marks an admissibility failure):

| Arm | region@1 | file@1 | abs / fAbs | $/query | p50 ms | esc | top span | gain (acc pts / cost % / latency %) |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| dcs-u20-f2r4-widej6 | 79/96 | 128/142 | 15/15 / 4/142 | $0.000567 | 563 | 42 | 45.5 | – |
| v-f2r6 | 81/96 | 132/142 | 15/15 / 3/142 | $0.000643 | 593 | 33 | 46.9 | +0.76 (2.45/-13.4/-5.3) |
| v-f2r8 | 82/96 | 131/142 | 14/15 / 3/142 | $0.000739 | 618 | 31 | 46.8 | -1.06 (2.62/-30.3/-9.8) |
| v-f3r6 | 81/96 | 130/142 | 15/15 / 2/142 | $0.000639 | 592 | 31 | 46.3 | +0.13 (1.75/-12.7/-5.1) |
| v-f1r4 | 78/96 | 123/142 | 15/15 / 3/142 | $0.000558 | 560 | 41 | 45.2 | -2.10 (-2.28/1.6/0.5) ✗ agent-tasks fileHit1 -2, wording-mismatch regionHit1 -2, wording-mismatch fileHit1 -2 |
| v-f1r6 | 77/96 | 127/142 | 14/15 / 3/142 | $0.000643 | 596 | 36 | 45.4 | -3.11 (-1.39/-13.3/-5.8) ✗ regression regionHit1 -2 |
| v-u16 | 76/96 | 127/142 | 15/15 / 3/142 | $0.000520 | 546 | 39 | 46.0 | -0.89 (-1.91/8.2/3.0) ✗ wording-mismatch fileHit1 -2 |
| v-u12 | 74/96 | 124/142 | 15/15 / 4/142 | $0.000487 | 533 | 41 | 46.5 | -2.24 (-4.01/14.1/5.4) ✗ csj-misses regionHit1 -2, wording-mismatch regionHit1 -2, wording-mismatch fileHit1 -3 |
| v-anchor | 79/96 | 128/142 | 15/15 / 4/142 | $0.000567 | 563 | 42 | 45.3 | +0.00 (0.00/0.0/0.0) |
| v-f2r6-anchor | 81/96 | 131/142 | 15/15 / 3/142 | $0.000643 | 593 | 33 | 47.2 | +0.41 (2.10/-13.4/-5.3) |
| v-f2r6-qshort | 81/96 | 130/142 | 15/15 / 2/142 | $0.000617 | 586 | 33 | 47.5 | +0.60 (1.75/-8.8/-4.0) |
| v-f2r6-qshared | 82/96 | 131/142 | 15/15 / 2/142 | $0.000611 | 585 | 31 | 46.1 | +1.58 (2.62/-7.8/-3.9) |
| v-f2r6-r60 | 81/96 | 130/142 | 15/15 / 3/142 | $0.000621 | 587 | 32 | 42.9 | +0.50 (1.75/-9.6/-4.3) |
| v-f2r8-r60 | 82/96 | 132/142 | 15/15 / 3/142 | $0.000717 | 612 | 31 | 42.2 | -0.25 (2.97/-26.4/-8.6) |
| L | 82/96 | 131/142 | 15/15 / 2/142 | $0.000611 | 585 | 31 | 46.1 | +1.58 (2.62/-7.8/-3.9) |
| L-noesc | 77/96 | 127/142 | 15/15 / 7/142 | $0.000516 | 557 | 0 | 45.7 | -0.42 (-1.39/9.1/1.0) ✗ wording-mismatch regionHit1 -2, wording-mismatch fileHit1 -2, false absence |
| L-esc10 | 81/96 | 132/142 | 15/15 / 2/142 | $0.000598 | 581 | 27 | 45.6 | +1.69 (2.45/-5.5/-3.2) |
| L-esc25 | 82/96 | 131/142 | 15/15 / 2/142 | $0.000622 | 589 | 35 | 46.2 | +1.34 (2.62/-9.7/-4.6) |
| L-escj16 | 80/96 | 129/142 | 15/15 / 3/142 | $0.000610 | 585 | 31 | 45.8 | -0.15 (0.87/-7.6/-3.9) |
| L-routej16 | 81/96 | 129/142 | 15/15 / 1/142 | $0.000498 | 530 | 33 | 47.1 | +3.00 (1.39/12.1/5.9) |
| L-routej16c16 | 81/96 | 132/142 | 15/15 / 2/142 | $0.000500 | 514 | 32 | 46.1 | +4.22 (2.45/11.9/8.7) |
| L-verdictj16 | 81/96 | 126/142 | 14/15 / 1/142 | $0.000364 | 509 | 26 | 45.7 | +4.56 (0.34/35.8/9.6) ✗ wording-mismatch regionHit1 -2, wording-mismatch fileHit1 -2 |
| L-vshared | 83/96 | 131/142 | 15/15 / 0/142 | $0.000571 | 575 | 26 | 44.3 | +2.92 (3.14/-0.8/-2.2) |

## Frontier 3 — docs levers on docs dev (`frontier-3-docs-dev`, preregistered 2026-12-18)

Plan §5, §6.2, §7 Phase 3. Runs `node eval/cli.ts docs --split dev`.

- **Set:** `eval/sets/docs/dspy-docs.json` and `mlx-docs.json`: 44 queries (38 positives: 22
  wording-mismatch, 16 natural; 6 negatives), labelled from reading before any search tool saw them.
- **Free evidence (before spend):** `sgrep` alone 16/38 `section@1`, 21/38 file@1; `dcs --mode lexical`
  20/38, 24/38. Gold file is in the union@20 shortlist 38/38 but in its top 2 only 23/38, so routing
  decides. With perfect routing at `f2r6`, the gold section is a candidate 37/38 with code-shaped
  windows and 36/38 with heading sections (after fixing sections to credit every sgrep hit they
  overlap, not only the hit's midpoint), at 46 vs 33 mean lines.
- **Arms:** v0.1.0; `L-vshared` (code leader, no docs levers); `L2-docs` (`L-vshared` + heading
  sections, prose cards, and docs judging on mostly-prose roots). `L2-docsmode` (docs judging only)
  runs only if `L2-docs` and `L-vshared` differ by ≥ 3 `section@1`, to attribute the change.
- **Predictions:** (1) every `dcs` arm beats `sgrep` on `section@1` by ≥ 4 queries; (2) `L2-docs` is
  within ±2 `section@1` of `L-vshared`, with ≥ 15% lower verdict tokens (shorter regions); (3) no
  `dcs` arm has more than 2 false absences on the 38 positives.
- **Decision rule:** Phase 3 gate: `dcs` beats `sgrep` on `section@1` with a paired sign test
  p < 0.1, or the skill keeps recommending `sgrep` for docs. Docs levers join the default only if
  `L2-docs` has no net `section@1` or file@1 loss against `L-vshared` and its weighted gain (§2.2,
  docs points at 0.67) is positive, and a code-dev re-run of `L2-docs` is admissible against
  `L-vshared`.
- **Noise floor:** 38 positives; a paired sign test needs about 5W/0L or 7W/1L for p < 0.1.
- **Hard caps:** 2,500,000 input tokens, $0.25, 110,000 tokens/request, `dev` only;
  `gemini-decision-2`, `jev-1.14.0`.

### Frontier 3 — outcome (2026-12-18, $0.074 settled)

| Arm | section@1 | section@3 | file@1 | vs `sgrep` (W/L) | abs / fAbs | $/query | p50 ms | top span (median lines) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `sgrep` | 16/38 | 24/38 | 21/38 | – | 0/6 / 0 | 0 | 161 | – |
| `dcs --mode lexical` | 20/38 | 25/38 | 24/38 | 8/4 | 0/6 / 0 | 0 | 161 | – |
| v0.1.0 | 32/38 | 33/38 | 33/38 | 16/0 | 6/6 / 1 | 0.000554 | 507 | 41 |
| `L-vshared` | **34/38** | 35/38 | 34/38 | 18/0 | 6/6 / 1 | 0.000577 | 522 | 41 |
| `L2-docs` | 33/38 | 33/38 | 35/38 | 18/1 | 6/6 / 0 | 0.000571 | 523 | 31 |

- **Phase 3 gate: passes by a wide margin.** Every `dcs` arm beats `sgrep` on `section@1` (v0.1.0
  16W/0L, p < 0.001), on both the wording-mismatch (19–20/22 vs 7/22) and natural strata.
- **Predictions:** (1) held (+16 to +18); (2) held on accuracy (−1 `section@1`, +1 file@1), failed
  on tokens: sections cut verdict tokens 5%, but prose cards add 19% to route tokens; (3) held.
- **Decision:** the docs levers stay out of the default (one-query `section@1` loss against
  `L-vshared`). They do return tighter answers (median top span 31 vs 41 lines), which `section@1`
  does not reward. `L2-docsmode` did not run (the arms differ by one query, below its 3-query trigger).

## Frontier 4 — one-look confirmation (`frontier-4-confirm`, preregistered 2026-12-18)

Plan §7 Phase 5. Selected by §2.2 on dev: **`L-vshared`** (`f2r6` + shared route task + shared
verdict task; Gemini route and verdict, Jev 1.14 escalation unchanged): code +2.92 weighted over v0.1.0
(all axes) plus +2.6 from docs accuracy. No Jev 1.16 design passed §2.3.

- **Sets:** (a) docs confirm: `eval/sets/docs/typesafe-docs.json` and `celery-docs.json` (32 queries:
  26 positives, 6 negatives; only structurally validated before this run); (b) code confirm:
  `eval/sets/confirm2/code-confirm2.json` (about 20 symptom-phrased positives from upstream fix
  commits in caddy, hono, tokio and kubernetes, plus about 6 negatives), labelled from reading code
  before any search tool saw the queries. Each runs once, v0.1.0 vs `L-vshared`, locked by a
  receipt.
- **Predictions:** (1) code: `L-vshared` ≥ v0.1.0 on `region@1` and file@1, with the dev gain
  shrinking to 0–2 queries net; cost within ±5%; (2) docs: `L-vshared` within one `section@1` of
  v0.1.0 or better, and both beat `sgrep` by ≥ 6 `section@1`; (3) no arm loses absence flags.
- **Decision rule:** if `L-vshared` passes the §2.2 admissibility guards against v0.1.0 on both sets
  (no stratum loses more than one query net; absence and false absence within one), it becomes the
  default (v0.2.0). If it fails any guard, the result is reported as it is, v0.1.0 stays, and
  nothing is re-tuned on these sets.
- **Hard caps:** 1,500,000 input tokens, $0.15, `confirm` only; `gemini-decision-2`, `jev-1.14.0`.

### Frontier 4 — outcome (2026-12-18, $0.066 settled)

| Set | Arm | region/section@1 | file@1 | abs / fAbs | $/query | p50 ms | top span |
|---|---|---:|---:|---:|---:|---:|---:|
| Code confirm2 (20 + 6) | v0.1.0 | 12/20 | 17/20 | 6/6 / 1 | 0.000556 | 755 | 58.7 |
| Code confirm2 (20 + 6) | `L-vshared` | **14/20** (2W/0L) | 17/20 | 6/6 / **0** | 0.000567 | 551 | 51.2 |
| Docs confirm (26 + 6) | `sgrep` | 10/26 | 15/26 | 0/6 / 0 | 0 | 137 | – |
| Docs confirm (26 + 6) | v0.1.0 | 19/26 | 21/26 | 6/6 / 4 | 0.000600 | 491 | – |
| Docs confirm (26 + 6) | `L-vshared` | 19/26 | **22/26** | 6/6 / **1** | 0.000618 | 503 | – |

- **All three predictions held.** Code: +2 `region@1`, file@1 tied, cost +1.9%; docs: tie on
  `section@1`, both `dcs` arms +9 over `sgrep` (10W/1L, p = 0.006); no absence flag lost. Region
  gains did not come from longer spans (51 vs 59 lines). The code p50 gap is not a stable effect at
  this size (escalations 9 vs 7).
- **Decision: `L-vshared` passes every admissibility guard on both sets and ships as the v0.2.0
  default `dcs-u20-f2r6-shared-widej6`.** Receipts: `eval/docs-confirm-receipt.json`,
  `eval/sets/confirm2/code-confirm2-receipt.json` (both `completed`).
- **Incident (no results seen, nothing sent):** the first code-confirm launch stopped at the first
  evidence lookup on the dev-only guard in `evidenceFor`. `evidenceFor` now takes the split its
  caller may read (default `dev`), with a regression test, and the run resumed under the receipt's
  `--resume` path with the same design and set digest.
- **Version bump:** `VERSION` 0.2.0 is part of the frontier trace digest, so traces under
  `.work/frontier/` written at 0.1.0 read as stale. Delete them and re-run the same command to
  regenerate from the response cache at $0.

**Frontier round total: $0.8777 settled of the $3.00 cap** (plus one $0.0005 end-to-end CLI smoke run of
the shipped default outside the ledger).

## Drex round (user budget: under $3.00 across all providers, 2026-12-24)

Batch caps above sum to $2.50. The response cache of the earlier rounds is not on this machine, so
the baseline is paid again. **Dev is widened:** the registry `confirm` split (54 queries),
`code-confirm2` (26) and `celery-docs` (16) were each used once to decide v0.1.0 or v0.2.0. They are
spent as confirmation sets, so this round uses them as extra development data. TypeSafe docs are not
on this machine and are left out. A new default needs a fresh confirmation set.

## Drex 1 — `drex-max-v2.5` as router, verdict judge and escalation judge (`drex-1-models`, preregistered 2026-12-24)

- **Question:** does `drex-max-v2.5` ($0.035/M input, 35% of Gemini's price) match `gemini-decision-2`
  in each stage of the v0.2.2 default, on code (237 queries) and docs (60)?
- **Arms:** default; Drex in all three stages; Drex route only; Drex verdict only; Drex escalation only.
- **Predictions:** (1) Drex routes and judges better than Jev 1.16 did but stays below Gemini on
  code `region@1`; (2) all-Drex costs 60-70% less than the default; (3) escalation by Drex is at least
  as good as by Jev 1.14.
- **Decision rule:** plan 261218 section 2.2 exchange rates and guards. Because Gemini is subsidized,
  Drex takes a main-path stage only on a weighted gain of at least 3.0 with no net loss on code
  `region@1`, code file@1 or docs `section@1`.
- **Caps:** $0.80, dev only.

### Drex 1 — outcome (2026-12-24)

Widened dev: code 160 region / 206 file positives + 31 negatives; docs 51 positives + 9 negatives.

| Arm | code region@1 | code file@1 | code abs / fAbs | code $/q | docs section@1 | docs file@1 | docs abs / fAbs | docs $/q |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| v0.2.2 default | 138/160 | 191/206 | 31/31 / 1 | 0.000565 | 45/51 | 46/51 | 9/9 / 2 | 0.000591 |
| Drex verdict | 132 (5W/11L) | 185 (2W/8L) | 7/31 / 0 | 0.000330 | 45 | 46 | 2/9 / 0 | 0.000323 |
| Drex escalation | 136 (0W/2L) | 189 (0W/2L) | 31/31 / 2 | 0.000556 | 46 | 47 | 9/9 / 1 | 0.000577 |
| Gemini + Drex averaged verdict | 140 (6W/4L) | 190 (2W/3L) | 19/31 / 0 | 0.000686 | 46 | 46 | 7/9 / 1 | 0.000709 |
| Drex everywhere | 121 (7W/24L) | 176 (5W/20L) | 9/31 / 0 | 0.000197 | 41 | 42 | 4/9 / 0 | 0.000210 |
| Drex route only (docs only) | - | - | - | - | 38 (2W/9L) | 39 | 8/9 / 7 | 0.000504 |

**Decision: Drex fails the bar for every main-path stage** (it loses code `region@1` and file@1 in each).
Prediction 1 held against Gemini; Jev 1.16 was not re-run, so the comparison with Jev is open.
Prediction 2 held (-65%); prediction 3 failed on code. The absence failures are partly calibration: on docs,
Drex's direct probability on negatives is 0.04-0.13 where Gemini's is under 0.03. The free tier answered
"at capacity" (429) once and limits the account to 120 requests per minute.

## Drex 2 — levers that work on any API (`drex-2-levers`, preregistered 2026-12-24)

- **Free evidence:** of the default's 22 code region misses, 9 have the wrong file, 6 judged the gold region
  but ranked a near-tie above it, and 7 never judged it. A route card holds a path, four symbol names and
  one docstring, never the passage that put the file on the shortlist.
- **Levers:** `ev1`/`ev2` add the best one or two matching passages (enclosing definition + up to 3 lines,
  260 characters each) to every route card; `u12` routes 12 files instead of 20 to pay for it; `menu` asks one
  comparative choice over the judged regions.
- **Predictions:** (1) `ev2` gains at least 3 code file@1 net at +15-25% cost; (2) `ev2-u12` keeps most of the
  gain at or below the default's cost; (3) evidence cards help weaker routers (Drex, Jev 1.16) more than Gemini.
- **Decision rule:** plan 261218 section 2.2 on the widened dev set; at most one candidate goes to a fresh
  confirmation set. **Caps:** $1.20, dev only.

### Drex 2 — outcome (2026-12-24)

| Arm | code region@1 | region@3 | file@1 | abs / fAbs | $/q | docs section@1 | docs file@1 | docs $/q |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| v0.2.2 default | 138/160 | 145 | 191/206 | 31/31 / 1 | 0.000565 | 45/51 | 46/51 | 0.000591 |
| `ev2` evidence cards | 137 | 145 | 193 | 30/31 / 1 | 0.000701 | 46 | 46 | 0.000716 |
| `ev2-u12` | 132 | 140 | 188 | 31/31 / 2 | 0.000587 | 46 | 46 | 0.000609 |
| `menu` | 138 | 145 | 191 | 31/31 / 1 | 0.000577 | 46 | 48 | 0.000604 |
| `look60` second look | **143** (6W/1L) | 149 | 191 | 31/31 / 1 | 0.000627 | 46 | 47 | 0.000611 |
| `look80` | 142 | 150 | 190 | 31/31 / 1 | 0.000706 | 46 | 47 | 0.000628 |
| `look60-r4` (4-region verdict) | 135 | 140 | 188 | 31/31 / 1 | 0.000570 | 45 | 45 | 0.000550 |
| `look60-c140` (short cards) | 141 | 150 | 192 | 30/31 / 1 | 0.000626 | 45 | 45 | 0.000606 |
| `look60-menu` | 142 | 149 | 191 | 31/31 / 1 | 0.000641 | 47 | 48 | 0.000627 |
| **`lf`** = `look60` + escalation floor 0.2 | **143** | 149 | 191 | 31/31 / 1 | 0.000606 | 46 | 47 | 0.000591 |
| `lf-r65` (65-line regions) | 143 | 151 | 192 | 31/31 / 0 | 0.000598 | 46 | 47 | 0.000577 |
| `lf-j16route` (Jev 1.16 choice16 route) | 138 | 145 | 191 | 31/31 / 2 | 0.000516 | 40 | 40 | 0.000507 |
| `drex-tuned` (all Drex 2.5, own thresholds, evidence cards, second look) | 123 | 143 | 183 | 26/31 / 1 | 0.000366 | 45 | 46 | 0.000300 |

- Predictions (1) and (2) failed: evidence cards buy nothing on Gemini. (3) was tested only in `drex-tuned`,
  which still loses 15 code region@1; on docs it ties the default at half the price.
- **Second look:** when the best directness is in [0.05, 0.6), one choice question skims up to 48 unjudged regions
  of the two best files and the top 4 are judged in full. That band fires on 14% of code queries and holds 12 of
  the 22 region misses, no negatives, and 5% of docs queries. The 2026-12-18 round pruned the idea at a 0.8 trigger.
- **Escalation floor:** the second verdict of an escalation is skipped when no newly routed file reaches a menu
  probability of 0.2. Accuracy was identical for floors 0.1-0.3 and dropped at 0.5 (docs -3).
- Pruned free: skipping the route when both local rankers agree fires on 19% of code queries but the agreed file is
  right in 36/45, against 44/45 for the policy.

## Drex 3 — one-look confirmation on unseen issues (`drex-3-confirm`, preregistered 2026-12-24)

- **Set:** `eval/sets/confirm3/issues.json` (sha256 a03e97bdc528fe32...): 113 SWE-bench Verified issue titles over 12 Python
  repositories absent from dev, selected mechanically by `eval/scripts/issue-set.ts`; gold = pre-fix lines the merged
  patch changed. No query has been given to any search tool. Exact changed lines are a strict target, so
  absolute scores will be well below dev; only the paired difference matters.
- **Arms:** v0.2.2 default vs `lf`, once each, locked by a receipt.
- **Predictions:** `lf` gains 2-5 region@1 net; file@1 within 2; the second look fires on 25-40% of these vaguer
  queries, so cost rises 8-20%.
- **Decision rule:** ship `lf` if region@1 net >= +1, file@1 net >= -1 and false absences rise by at most 1.
  Otherwise keep v0.2.2 and report. Absence on negatives is not measured here: the second look only runs at
  directness >= 0.05, where the answer is already not flagged absent.
- **Caps:** $0.50, confirm only.

### Drex 3 — outcome (2026-12-24)

| Arm | region@1 | region@3 | file@1 | false absence | $/query |
|---|---:|---:|---:|---:|---:|
| v0.2.2 default | 55/113 | 61/113 | 84/113 | 0 | 0.000539 |
| **`lf`** | **67/113** (15W/3L, p = 0.004) | 74/113 | 87/113 (3W/0L) | 0 | 0.000800 |

- **`lf` passes the decision rule and is confirmed.** The region gain (+12) beat the prediction (2-5).
- **The cost prediction failed:** +48% on these queries, not 8-20%, because the second look fires far more often on
  vague issue titles than on dev. Top spans did not grow (45 vs 48 lines).
- **Incident (no scores written or seen):** the first launch died on a dropped HTTP/2 connection while 113 indexes were
  being built in the same process. Local evidence is now built first (`--warm`); the run resumed under the same receipt.

## Drex 4 — a cheaper nominator for the second look (`drex-2-levers`, preregistered 2026-12-24)

- **Question:** the skim is most of the second look's cost and only nominates regions that Gemini then judges. Can a cheaper
  judge, or local rank alone, nominate as well?
- **Arms on `lf`:** skim by `jev-1.14.0` (already a dependency), by `drex-max-v2.5`, and no skim (the next 4 or 8 regions by
  local rank go straight to the verdict).
- **Data:** dev plus the issue set, which is spent as a confirmation set. This choice is therefore not itself confirmed.
- **Decision rule:** take the cheapest arm within 1 net region@1 of `lf` on both sets; on a tie prefer no new provider.

### Drex 4 — outcome (2026-12-24)

| Arm | dev code region@1 | dev $/q | issues region@1 | issues file@1 | issues $/q |
|---|---:|---:|---:|---:|---:|
| `lf` (Gemini skim) | 143/160 | 0.000606 | 67/113 | 87 | 0.000800 |
| Jev 1.14 skim | 143 | 0.000588 | 65 (1W/3L) | 87 | 0.000719 |
| Drex 2.5 skim | 142 | 0.000583 | 66 (2W/3L) | 87 | 0.000695 |
| no skim, next 4 regions | not completed | - | 60 (2W/9L) | 84 | 0.000623 |
| no skim, next 8 regions | not completed | - | 61 (1W/7L) | 85 | 0.000715 |

Docs were identical (46/51) for all three skims. The skim question itself is needed. The Drex skim meets the decision rule.
**Deviation:** `lf` ships with the Gemini skim anyway. The swap is unconfirmed, needs a third provider key for a 4-13%
saving, and the user prefers Gemini unless an alternative is dramatically better.

**Shipped as the v0.3.0 default `dcs-u20-f2r6-look-widej6`.** The losing levers (evidence cards, short cards, verdict menu)
were removed from the code. **Round total: $1.35 of the $3.00 budget**, counting dropped requests at their full reservation.

## Drex 5 — a selective second look (`drex-2-levers`, preregistered 2026-12-24)

- **Question:** can the second look keep its gain at much less extra cost?
- **Evidence from cached runs ($0):** 91 looks, 22 wins, 4 losses. The first verdict's directness does not separate wins, so
  the trigger stays. The skim does: no win had a best share under 0.29, 18 of 22 wins were the skim's first pick (20 in the
  first two), and 18 of 22 were in the file the first verdict already ranked best.
- **Arms on `lf`:** `one` = skim only the best file, judge 2 picks instead of 4, and judge none when the best share is under
  0.25; `one-bare` = also name the file once instead of in every unit; `one-bare-32` = at most 32 units; `one-bare-s120` =
  120 characters per unit instead of 200.
- **Prediction:** within 2 region@1 of `lf` on each set, with the look's extra cost at least halved.
- **Data:** dev plus the spent issue set, both of which shaped these levers. **Decision rule:** the cheapest arm within 1 net
  region@1 of `lf` over dev and issues together goes to one confirmation on fresh issues; otherwise `lf` stays.

### Drex 5 — first outcome and second batch (2026-12-24)

| Arm | dev code region@1 | dev $/q | docs region@1 | issues region@1 | issues file@1 | issues $/q |
|---|---:|---:|---:|---:|---:|---:|
| v0.2.2 default | 138/160 | 0.000565 | 45/51 | 55/113 | 84 | 0.000539 |
| `lf` | 143 | 0.000606 | 46 | 67 | 87 | 0.000800 |
| `one` | 141 | 0.000586 | 46 | 63 | 84 | 0.000693 |
| `one-bare` | 142 | 0.000580 | 46 | 62 | 84 | 0.000674 |
| `one-bare-32` | 142 | 0.000575 | 46 | 62 | 84 | 0.000656 |
| `one-bare-s120` | 141 | 0.000577 | 46 | 62 | 84 | 0.000660 |

One file halves the extra cost but loses 5-6 regions and all three file wins: no arm passes. The second file has to stay.
**Second batch, preregistered:** both files, each named once in the task; judge up to 4 picks but only those with a 5% share, and
none when the best share is under 25% (`sel`); one 10% floor instead of the two thresholds (`sel-f10`); 120 characters per unit
(`sel-s120`); Jev 1.14 as skimmer (`sel-jev`, `sel-jev-s120`). All use escalation floor 0.3, which changed nothing on dev;
`lf-floor30` isolates it. Same decision rule. Prediction: `sel` matches `lf` within 1 at 25% less look cost; Jev loses 1-3.

### Drex 5 — second outcome (2026-12-24)

| Arm | dev code region@1 | file@1 | dev $/q | docs region@1 | docs $/q | issues region@1 | region@3 | issues $/q |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| v0.2.2 default | 138/160 | 191/206 | 0.000565 | 45/51 | 0.000591 | 55/113 | 61 | 0.000539 |
| `lf` | 143 (6W/1L) | 191 | 0.000606 | 46 | 0.000591 | 67 | 74 | 0.000800 |
| `lf-floor30` | 143 | 191 | 0.000598 | 46 | 0.000585 | 67 | 74 | 0.000796 |
| **`sel`** | 143 (5W/0L) | 192 | 0.000582 | 46 | 0.000579 | 67 | 71 | 0.000733 |
| `sel-f10` | 143 | 192 | 0.000580 | 46 | 0.000579 | 64 | 73 | 0.000730 |
| `sel-s120` | 141 | 191 | 0.000576 | 46 | 0.000578 | 65 | 71 | 0.000706 |
| **`sel-jev`** | 144 (6W/0L) | 192 | 0.000573 | 46 | 0.000577 | 65 | 73 | 0.000685 |
| `sel-jev-s120` | 143 | 192 | 0.000570 | 46 | 0.000575 | 64 | 73 | 0.000672 |

`sel` and `sel-jev` are within 1 of `lf` over dev and issues together. `sel-jev` is the cheapest that passes; `sel` keeps the
skim on Gemini, which the user prefers. Both go to confirmation.

## Drex 6 — one-look confirmation of the selective second look (`drex-3-confirm`, preregistered 2026-12-24)

- **Set:** `sets/confirm3/issues2.json`: up to 20 further SWE-bench Verified issues per repository, disjoint from `issues.json`,
  chosen by the same mechanical rules. No arm has seen it. Weakness: Python only, and mostly Django, SymPy and Sphinx.
- **Arms:** v0.2.2 `default`, `lf`, `sel`, `sel-jev`, one run each.
- **Decision rule:** an arm passes if its region@1 is at most 2 net below `lf`, its file@1 at most 1 below, it beats `default` on
  region@1, and it costs less than `lf`. Ship `sel` if it passes. Ship `sel-jev` instead only if it passes and `sel` does not.
  If neither passes, `lf` stays. The set is too small to prove equality with `lf`; this rule only catches a clear loss.
- **Prediction:** `sel` within 1 of `lf` at 25-30% less look cost; `sel-jev` 0-3 below `lf` at 40-45% less.

### Drex 6 — outcome (2026-12-24)

| Arm | region@1 | region@3 | file@1 | false absence | $/query |
|---|---:|---:|---:|---:|---:|
| v0.2.2 default | 48/112 | 59 | 84 | 4 | 0.000570 |
| `lf` | 61 (15W/2L) | 70 | 86 (3W/1L) | 4 | 0.000826 |
| **`sel`** | **60** (13W/1L, two-sided p = 0.002) | 69 | **87** (3W/0L) | 4 | 0.000755 |
| `sel-jev` | 57 (11W/2L) | 69 | 86 (3W/1L) | 4 | 0.000700 |

- **`sel` passes** (1W/2L against `lf` on region@1) and is the v0.3.0 default. **`sel-jev` fails** (0W/4L against `lf`): the Jev
  skimmer looked equal on tuned data and lost on fresh data.
- **Predictions:** `sel` was within 1 as predicted; its look cost fell 24%, just short of the predicted 25-30%. `sel-jev` lost 4,
  not 0-3.
- **What selectivity could not do:** the look still adds 32% on vague issue titles, because about half of them trigger it.
- **Correction:** the harness prints one-sided sign-test p-values, including Drex 3's p = 0.004 (two-sided 0.008).
- The four false absences are v0.2.2's own; no arm changes them.
- `lf`'s encoding (full path in every unit) was removed from the code. The shipped default replays from cache with rows identical
  to `sel` on code and both issue sets. **Round total: $1.67 of $3.00.**
