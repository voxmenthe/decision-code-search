# Batch 4 · One-look confirmation

### dcs-u20-f2r4-widej6

54 queries × 2 draw(s) per arm, averaged within query. Matched p90: 44 whole-repo queries.
Reference: csj 1.2.0 (jev-1.13.0). DCS warm time includes CLI startup and original API latency on replays.
Cold p50 uses fresh parallel indexing + API + startup vs csj wall + per-root cold delta. — = not measured/applicable.

| Arm | Region@1 | File@1 | Flagged | False absence | $/query | Warm p50 ms | Matched p90 ms | Cold p50 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| csj | 37.5/44 | 39.5/44 | 10/10 | 0/44 | $0.000806401 | 607.8 | 780.0 | 1099.5 |
| dcs | 37/44 | 43/44 | 10/10 | 0/44 | $0.000506489 | 551.0 | 788.9 | 1224.7 |

Usage cost across draws: dcs $0.054700772 vs csj $0.087091326 (37.19% savings).

- Paired region@1: 3W / 4L / 37T, one-sided p=0.7734
- Paired file@1: 4W / 0L / 40T, one-sided p=0.06250
- Real locations: PASS (0 errors)

#### Checks against csj

- Region@1 p < 0.05: FAIL
- No stratum with more than one net loss on region@1 or file@1: PASS
- Absence and false absence no worse by more than one probe: PASS
- Lower cost: PASS
- At least 30% savings: PASS
- Warm p50 ≤ 1.50×: PASS
- Matched warm p90 ≤ 1.50×: PASS
- Cold p50 ≤ 1.50×: PASS

#### By stratum

| Stratum | Arm | Region@1 | File@1 | Flagged | False absence |
| --- | --- | --- | --- | --- | --- |
| regression | csj | 13/14 | 13/14 | — | 0/14 |
| scale | csj | 7.5/10 | 8.5/10 | — | 0/10 |
| wording-mismatch | csj | 17/20 | 18/20 | — | 0/20 |
| negative | csj | — | — | 10/10 | — |
| regression | dcs | 14/14 | 14/14 | — | 0/14 |
| scale | dcs | 7/10 | 10/10 | — | 0/10 |
| wording-mismatch | dcs | 16/20 | 19/20 | — | 0/20 |
| negative | dcs | — | — | 10/10 | — |

## Linux stress test

Non-gated. Both arms search the labeled top-level subsystem (whole Linux exceeds both source budgets).

### dcs-u20-f2r4-widej6

10 queries × 1 draw(s) per arm, averaged within query. Matched p90: 0 whole-repo queries.
Reference: csj 1.2.0 (jev-1.13.0). DCS warm time includes CLI startup and original API latency on replays.
Cold p50 uses fresh parallel indexing + API + startup vs csj wall + per-root cold delta. — = not measured/applicable.

| Arm | Region@1 | File@1 | Flagged | False absence | $/query | Warm p50 ms | Matched p90 ms | Cold p50 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| csj | 5/10 | 9/10 | — | 0/10 | $0.000650299 | 1226.2 | — | — |
| dcs | 7/10 | 9/10 | — | 1/10 | $0.000502445 | 1319.1 | — | — |

Usage cost across draws: dcs $0.005024452 vs csj $0.006502986 (22.74% savings).

- Paired region@1: 3W / 1L / 6T, one-sided p=0.3125
- Paired file@1: 1W / 1L / 8T, one-sided p=0.7500
- Real locations: PASS (0 errors)

#### By stratum

| Stratum | Arm | Region@1 | File@1 | Flagged | False absence |
| --- | --- | --- | --- | --- | --- |
| scale | csj | 5/10 | 9/10 | — | 0/10 |
| scale | dcs | 7/10 | 9/10 | — | 1/10 |
