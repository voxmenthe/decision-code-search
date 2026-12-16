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
