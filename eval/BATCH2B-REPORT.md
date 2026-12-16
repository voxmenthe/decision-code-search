# Batch 2b · Gate 2: FAIL

0 of 4296 configurations passed on 157 dev queries.
DCS cost and API latency are projections. Wall times include local retrieval and CLI startup.
Cold csj adds the measured lexical cold–warm difference for each search root.

## Nearest misses

- Miss: **B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05** — region@1 p=0.2517223358154297 (need <0.05); warm p90 over by 296.243 ms; cold median over by 169.717 ms
- Miss: **B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05** — region@1 p=0.33181190490722656 (need <0.05); warm p90 over by 306.526 ms; cold median over by 177.228 ms
- Miss: **B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05** — region@1 p=0.3145294189453125 (need <0.05); warm p90 over by 310.964 ms; cold median over by 174.56 ms
- Miss: **B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05** — region@1 p=0.33181190490722656 (need <0.05); warm p90 over by 287.124 ms; cold median over by 155.183 ms
- Miss: **B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05** — region@1 p=0.5 (need <0.05); warm p90 over by 297.113 ms; cold median over by 155.183 ms

IDs: L = lexical, U = union, J = Jev 1.14, G = Gemini D2; t = escalation threshold, w = definition weight, a = absence threshold.

| Design | Region@1 | File@1 | Flagged | False absence | $/query | Warm p50 ms | Warm p90 ms | Cold p50 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| csj | 68/96 | 118/142 | 14/15 | 6/142 | $0.0008250 | 596.9 | 985.9 | 1032.8 |
| csj-jev-1.14.0 | 66/96 | 117/142 | 15/15 | 4/142 | $0.0008423 | 615.9 | 1021.6 | — |
| sgrep-only | 29/96 | 67/142 | 0/15 | 0/142 | $0.0000000 | 142.4 | 548.0 | — |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | 72/96 | 121/142 | 15/15 | 5/142 | $0.0007349 | 540.8 | 1528.6 | 1202.5 |
| B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | 71/96 | 121/142 | 15/15 | 5/142 | $0.0007747 | 547.5 | 1538.9 | 1210.0 |
| B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | 71/96 | 121/142 | 15/15 | 5/142 | $0.0008098 | 547.8 | 1543.4 | 1207.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | 71/96 | 120/142 | 15/15 | 5/142 | $0.0006557 | 524.9 | 1519.5 | 1188.0 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | 69/96 | 124/142 | 15/15 | 6/142 | $0.0006719 | 524.9 | 1529.5 | 1188.0 |
| LORO pooled | 61/96 | 117/142 | 12/15 | 3/142 | $0.0005915 | 528.4 | 1532.4 | — |

### Paired results vs csj (Jev 1.13)

Region p must be below 0.05. Warm p90 limit: 1232.4 ms. A stratum can lose at most one more query than it wins on either metric.

| Design | Region W/L | Region p | File W/L | File p | Cold p90 ms | Cost saving/query |
| --- | --- | --- | --- | --- | --- | --- |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | 12/8 | 0.2517 | 12/9 | 0.3318 | 10242.1 | $0.0000901 |
| B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | 12/9 | 0.3318 | 12/9 | 0.3318 | 10252.4 | $0.0000502 |
| B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | 10/7 | 0.3145 | 12/9 | 0.3318 | 10256.8 | $0.0000151 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | 12/9 | 0.3318 | 12/10 | 0.4159 | 10233.0 | $0.0001693 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | 11/10 | 0.5000 | 13/7 | 0.1316 | 10243.0 | $0.0001530 |

### By stratum

| Design | Stratum | Region@1 | Recall@10 | File@1 | File@3 | MRR | Flagged | False absence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| csj | regression | 9/10 | 12/12 | 33/40 | 37/40 | 0.881 | — | 0/40 |
| csj | csj-misses | 37/46 | 53/62 | 41/46 | 44/46 | 0.930 | — | 0/46 |
| csj | negative | — | — | — | — | — | 14/15 | — |
| csj | agent-tasks | — | — | 14/16 | 16/16 | 0.927 | — | 0/16 |
| csj | scale | 13/20 | 23/60 | 17/20 | 19/20 | 0.900 | — | 4/20 |
| csj | wording-mismatch | 9/20 | 17/21 | 13/20 | 15/20 | 0.719 | — | 2/20 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | regression | 9/10 | 11/12 | 33/40 | 36/40 | 0.877 | — | 0/40 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | csj-misses | 37/46 | 48/62 | 43/46 | 45/46 | 0.957 | — | 0/46 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | negative | — | — | — | — | — | 15/15 | — |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | agent-tasks | — | — | 13/16 | 15/16 | 0.875 | — | 1/16 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | scale | 16/20 | 22/60 | 19/20 | 20/20 | 0.975 | — | 0/20 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | wording-mismatch | 10/20 | 13/21 | 13/20 | 15/20 | 0.713 | — | 4/20 |
| B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | regression | 9/10 | 11/12 | 33/40 | 36/40 | 0.877 | — | 0/40 |
| B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | csj-misses | 37/46 | 48/62 | 43/46 | 45/46 | 0.957 | — | 0/46 |
| B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | negative | — | — | — | — | — | 15/15 | — |
| B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | agent-tasks | — | — | 13/16 | 15/16 | 0.875 | — | 1/16 |
| B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | scale | 15/20 | 23/60 | 19/20 | 20/20 | 0.975 | — | 0/20 |
| B-lexical-to-union:B-L48-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | wording-mismatch | 10/20 | 13/21 | 13/20 | 15/20 | 0.713 | — | 4/20 |
| B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | regression | 8/10 | 11/12 | 33/40 | 36/40 | 0.876 | — | 0/40 |
| B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | csj-misses | 38/46 | 48/62 | 43/46 | 45/46 | 0.957 | — | 0/46 |
| B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | negative | — | — | — | — | — | 15/15 | — |
| B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | agent-tasks | — | — | 13/16 | 15/16 | 0.875 | — | 1/16 |
| B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | scale | 16/20 | 23/60 | 19/20 | 20/20 | 0.975 | — | 0/20 |
| B-lexical-to-union:B-L32-f6r12-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | wording-mismatch | 9/20 | 13/21 | 13/20 | 15/20 | 0.713 | — | 4/20 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | regression | 9/10 | 11/12 | 33/40 | 36/40 | 0.872 | — | 0/40 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | csj-misses | 37/46 | 48/62 | 43/46 | 45/46 | 0.957 | — | 0/46 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | negative | — | — | — | — | — | 15/15 | — |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | agent-tasks | — | — | 13/16 | 15/16 | 0.875 | — | 1/16 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | scale | 16/20 | 21/60 | 19/20 | 20/20 | 0.975 | — | 0/20 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | wording-mismatch | 9/20 | 12/21 | 12/20 | 14/20 | 0.662 | — | 4/20 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | regression | 9/10 | 11/12 | 35/40 | 36/40 | 0.898 | — | 0/40 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | csj-misses | 37/46 | 49/62 | 44/46 | 45/46 | 0.967 | — | 0/46 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | negative | — | — | — | — | — | 15/15 | — |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | agent-tasks | — | — | 14/16 | 16/16 | 0.938 | — | 0/16 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | scale | 15/20 | 20/60 | 19/20 | 20/20 | 0.975 | — | 1/20 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | wording-mismatch | 8/20 | 11/21 | 12/20 | 14/20 | 0.662 | — | 5/20 |

## Leave-one-repository-out validation

Consensus: **DJ-U48-f10r24-J-score4/w0/a0.2** (3/9 folds). Training weights repositories equally. Fallback means no design met training cost, median and absence limits.

| Held out | Chosen design | Selection | Train score | Test region@1 | Test file@1 |
| --- | --- | --- | --- | --- | --- |
| mlx-lm | DJ-U48-f10r24-J-score4/w0/a0.3 | Feasible | 0.6953 | 12/15 | 25/25 |
| verifiers | DJ-U48-f10r24-J-score4/w0/a0.15 | Feasible | 0.7074 | 12/17 | 22/27 |
| mlx-vlm | B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.05 | Feasible | 0.7238 | 2/4 | 6/11 |
| mlx | DJ-U48-f10r24-J-score4/w0/a0.2 | Feasible | 0.7328 | 4/10 | 16/20 |
| dspy | DJ-U48-f10r24-J-score4/w0/a0.2 | Feasible | 0.7219 | 4/6 | 6/9 |
| gepa | B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.2/w0/a0.05 | Feasible | 0.7301 | 13/21 | 20/23 |
| omlx | B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.05 | Feasible | 0.7568 | 1/3 | 5/7 |
| postgres | B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | Feasible | 0.7250 | 7/10 | 9/10 |
| cpython | DJ-U48-f10r24-J-score4/w0/a0.2 | Feasible | 0.7328 | 6/10 | 8/10 |

## Pareto frontier · 439 configurations

Non-dominated on cost, region@1, file@1 and warm median. Frontier membership alone does not imply a pass.

| Design | $/query | Region@1 | File@1 | Warm p50 ms |
| --- | --- | --- | --- | --- |
| sgrep-only | $0.0000000 | 30.2% | 47.2% | 142.4 |
| DJ-L32-f4r8-J-score4/w0/a0.05 | $0.0002290 | 61.5% | 76.1% | 351.1 |
| DJ-L32-f4r8-J-score4/w0/a0.1 | $0.0002290 | 61.5% | 76.1% | 351.1 |
| DJ-L32-f4r8-J-score4/w0/a0.15 | $0.0002290 | 61.5% | 76.1% | 351.1 |
| DJ-L32-f4r8-J-score4/w0/a0.2 | $0.0002290 | 61.5% | 76.1% | 351.1 |
| DJ-L32-f4r8-J-score4/w0/a0.3 | $0.0002290 | 61.5% | 76.1% | 351.1 |
| DJ-L32-f4r8-J-score4/w0/a0.4 | $0.0002290 | 61.5% | 76.1% | 351.1 |
| DJ-U32-f4r8-J-score4/w0.25/a0.05 | $0.0002331 | 62.5% | 76.8% | 504.0 |
| DJ-U32-f4r8-J-score4/w0.25/a0.1 | $0.0002331 | 62.5% | 76.8% | 504.0 |
| DJ-U32-f4r8-J-score4/w0.25/a0.15 | $0.0002331 | 62.5% | 76.8% | 504.0 |
| DJ-U32-f4r8-J-score4/w0.25/a0.2 | $0.0002331 | 62.5% | 76.8% | 504.0 |
| DJ-U32-f4r8-J-score4/w0.25/a0.3 | $0.0002331 | 62.5% | 76.8% | 504.0 |
| DJ-U32-f4r8-J-score4/w0.25/a0.4 | $0.0002331 | 62.5% | 76.8% | 504.0 |
| DJ-U32-f4r8-J-score4/w0/a0.05 | $0.0002331 | 65.6% | 76.1% | 504.0 |
| DJ-U32-f4r8-J-score4/w0/a0.1 | $0.0002331 | 65.6% | 76.1% | 504.0 |
| DJ-U32-f4r8-J-score4/w0/a0.15 | $0.0002331 | 65.6% | 76.1% | 504.0 |
| DJ-U32-f4r8-J-score4/w0/a0.2 | $0.0002331 | 65.6% | 76.1% | 504.0 |
| DJ-U32-f4r8-J-score4/w0/a0.3 | $0.0002331 | 65.6% | 76.1% | 504.0 |
| DJ-U32-f4r8-J-score4/w0/a0.4 | $0.0002331 | 65.6% | 76.1% | 504.0 |
| DJ-U48-f4r8-J-score4/w0/a0.05 | $0.0002753 | 66.7% | 78.9% | 511.3 |
| DJ-U48-f4r8-J-score4/w0/a0.1 | $0.0002753 | 66.7% | 78.9% | 511.3 |
| DJ-U48-f4r8-J-score4/w0/a0.15 | $0.0002753 | 66.7% | 78.9% | 511.3 |
| DJ-U48-f4r8-J-score4/w0/a0.2 | $0.0002753 | 66.7% | 78.9% | 511.3 |
| DJ-U48-f4r8-J-score4/w0/a0.3 | $0.0002753 | 66.7% | 78.9% | 511.3 |
| DJ-U48-f4r8-J-score4/w0/a0.4 | $0.0002753 | 66.7% | 78.9% | 511.3 |
| DJ-L32-f6r12-J-score4/w0/a0.05 | $0.0002967 | 63.5% | 80.3% | 363.9 |
| DJ-L32-f6r12-J-score4/w0/a0.1 | $0.0002967 | 63.5% | 80.3% | 363.9 |
| DJ-L32-f6r12-J-score4/w0/a0.15 | $0.0002967 | 63.5% | 80.3% | 363.9 |
| DJ-L32-f6r12-J-score4/w0/a0.2 | $0.0002967 | 63.5% | 80.3% | 363.9 |
| DJ-L32-f6r12-J-score4/w0/a0.3 | $0.0002967 | 63.5% | 80.3% | 363.9 |
| DJ-L32-f6r12-J-score4/w0/a0.4 | $0.0002967 | 63.5% | 80.3% | 363.9 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.4/w0.25/a0.05 | $0.0003018 | 59.4% | 78.2% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.4/w0.25/a0.1 | $0.0003018 | 59.4% | 78.2% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.4/w0.25/a0.15 | $0.0003018 | 59.4% | 78.2% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.4/w0.25/a0.2 | $0.0003018 | 59.4% | 78.2% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.4/w0.25/a0.3 | $0.0003018 | 59.4% | 78.2% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.4/w0.25/a0.4 | $0.0003018 | 59.4% | 78.2% | 359.8 |
| DJ-U32-f6r12-J-score4/w0/a0.05 | $0.0003024 | 67.7% | 77.5% | 518.8 |
| DJ-U32-f6r12-J-score4/w0/a0.1 | $0.0003024 | 67.7% | 77.5% | 518.8 |
| DJ-U32-f6r12-J-score4/w0/a0.15 | $0.0003024 | 67.7% | 77.5% | 518.8 |
| DJ-U32-f6r12-J-score4/w0/a0.2 | $0.0003024 | 67.7% | 77.5% | 518.8 |
| DJ-U32-f6r12-J-score4/w0/a0.3 | $0.0003024 | 67.7% | 77.5% | 518.8 |
| DJ-U32-f6r12-J-score4/w0/a0.4 | $0.0003024 | 67.7% | 77.5% | 518.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.4/w0/a0.05 | $0.0003158 | 60.4% | 76.8% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.4/w0/a0.1 | $0.0003158 | 60.4% | 76.8% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.4/w0/a0.15 | $0.0003158 | 60.4% | 76.8% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.4/w0/a0.2 | $0.0003158 | 60.4% | 76.8% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.4/w0/a0.3 | $0.0003158 | 60.4% | 76.8% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.4/w0/a0.4 | $0.0003158 | 60.4% | 76.8% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0.25/a0.05 | $0.0003161 | 60.4% | 77.5% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0.25/a0.1 | $0.0003161 | 60.4% | 77.5% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0.25/a0.15 | $0.0003161 | 60.4% | 77.5% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0.25/a0.2 | $0.0003161 | 60.4% | 77.5% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0.25/a0.3 | $0.0003161 | 60.4% | 77.5% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0.25/a0.4 | $0.0003161 | 60.4% | 77.5% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0/a0.05 | $0.0003161 | 61.5% | 76.8% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0/a0.1 | $0.0003161 | 61.5% | 76.8% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0/a0.15 | $0.0003161 | 61.5% | 76.8% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0/a0.2 | $0.0003161 | 61.5% | 76.8% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0/a0.3 | $0.0003161 | 61.5% | 76.8% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-yesno/t0.55/w0/a0.4 | $0.0003161 | 61.5% | 76.8% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0.25/a0.05 | $0.0003313 | 62.5% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0.25/a0.1 | $0.0003313 | 62.5% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0.25/a0.15 | $0.0003313 | 62.5% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0.25/a0.2 | $0.0003313 | 62.5% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0.25/a0.3 | $0.0003313 | 62.5% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0.25/a0.4 | $0.0003313 | 62.5% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0/a0.05 | $0.0003313 | 64.6% | 76.8% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0/a0.1 | $0.0003313 | 64.6% | 76.8% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0/a0.15 | $0.0003313 | 64.6% | 76.8% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0/a0.2 | $0.0003313 | 64.6% | 76.8% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0/a0.3 | $0.0003313 | 64.6% | 76.8% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.4/w0/a0.4 | $0.0003313 | 64.6% | 76.8% | 359.8 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.55/w0/a0.05 | $0.0003329 | 62.5% | 78.9% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.55/w0/a0.1 | $0.0003329 | 62.5% | 78.9% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.55/w0/a0.15 | $0.0003329 | 62.5% | 78.9% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.55/w0/a0.2 | $0.0003329 | 62.5% | 78.9% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.55/w0/a0.3 | $0.0003329 | 62.5% | 78.9% | 362.4 |
| C-rejudge:DJ-L32-f4r8-J-score4->B-L32-f4r8-G-score4/t0.55/w0/a0.4 | $0.0003329 | 62.5% | 78.9% | 362.4 |
| DJ-L48-f6r12-J-score4/w0/a0.05 | $0.0003382 | 64.6% | 79.6% | 371.0 |
| DJ-L48-f6r12-J-score4/w0/a0.1 | $0.0003382 | 64.6% | 79.6% | 371.0 |
| DJ-L48-f6r12-J-score4/w0/a0.15 | $0.0003382 | 64.6% | 79.6% | 371.0 |
| DJ-L48-f6r12-J-score4/w0/a0.2 | $0.0003382 | 64.6% | 79.6% | 371.0 |
| DJ-L48-f6r12-J-score4/w0/a0.3 | $0.0003382 | 64.6% | 79.6% | 371.0 |
| DJ-L48-f6r12-J-score4/w0/a0.4 | $0.0003382 | 64.6% | 79.6% | 371.0 |
| DJ-U48-f6r12-J-score4/w0/a0.05 | $0.0003449 | 68.8% | 82.4% | 522.8 |
| DJ-U48-f6r12-J-score4/w0/a0.1 | $0.0003449 | 68.8% | 82.4% | 522.8 |
| DJ-U48-f6r12-J-score4/w0/a0.15 | $0.0003449 | 68.8% | 82.4% | 522.8 |
| DJ-U48-f6r12-J-score4/w0/a0.2 | $0.0003449 | 68.8% | 82.4% | 522.8 |
| DJ-U48-f6r12-J-score4/w0/a0.3 | $0.0003449 | 68.8% | 82.4% | 522.8 |
| DJ-U48-f6r12-J-score4/w0/a0.4 | $0.0003449 | 68.8% | 82.4% | 522.8 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0.25/a0.05 | $0.0003515 | 63.5% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0.25/a0.1 | $0.0003515 | 63.5% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0.25/a0.15 | $0.0003515 | 63.5% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0.25/a0.2 | $0.0003515 | 63.5% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0.25/a0.3 | $0.0003515 | 63.5% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0.25/a0.4 | $0.0003515 | 63.5% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0/a0.05 | $0.0003515 | 66.7% | 78.2% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0/a0.1 | $0.0003515 | 66.7% | 78.2% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0/a0.15 | $0.0003515 | 66.7% | 78.2% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0/a0.2 | $0.0003515 | 66.7% | 78.2% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0/a0.3 | $0.0003515 | 66.7% | 78.2% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->DJ-U48-f8r16-J-score4/t0.55/w0/a0.4 | $0.0003515 | 66.7% | 78.2% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.05 | $0.0003676 | 66.7% | 79.6% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.1 | $0.0003676 | 66.7% | 79.6% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.15 | $0.0003676 | 66.7% | 79.6% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.2 | $0.0003676 | 66.7% | 79.6% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.3 | $0.0003676 | 66.7% | 79.6% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.4 | $0.0003676 | 66.7% | 79.6% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.05 | $0.0003676 | 67.7% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.1 | $0.0003676 | 67.7% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.15 | $0.0003676 | 67.7% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.2 | $0.0003676 | 67.7% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.3 | $0.0003676 | 67.7% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.4 | $0.0003676 | 67.7% | 78.2% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.05 | $0.0003806 | 65.6% | 81.0% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.1 | $0.0003806 | 65.6% | 81.0% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.15 | $0.0003806 | 65.6% | 81.0% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.2 | $0.0003806 | 65.6% | 81.0% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.3 | $0.0003806 | 65.6% | 81.0% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.4 | $0.0003806 | 65.6% | 81.0% | 359.8 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0.25/a0.05 | $0.0003954 | 67.7% | 80.3% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0.25/a0.1 | $0.0003954 | 67.7% | 80.3% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0.25/a0.15 | $0.0003954 | 67.7% | 80.3% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0.25/a0.2 | $0.0003954 | 67.7% | 80.3% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0.25/a0.3 | $0.0003954 | 67.7% | 80.3% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0.25/a0.4 | $0.0003954 | 67.7% | 80.3% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.05 | $0.0003954 | 68.8% | 79.6% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.1 | $0.0003954 | 68.8% | 79.6% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.15 | $0.0003954 | 68.8% | 79.6% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.2 | $0.0003954 | 68.8% | 79.6% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.3 | $0.0003954 | 68.8% | 79.6% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.4 | $0.0003954 | 68.8% | 79.6% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.05 | $0.0004107 | 66.7% | 81.7% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.1 | $0.0004107 | 66.7% | 81.7% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.15 | $0.0004107 | 66.7% | 81.7% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.2 | $0.0004107 | 66.7% | 81.7% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.3 | $0.0004107 | 66.7% | 81.7% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.4 | $0.0004107 | 66.7% | 81.7% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.05 | $0.0004107 | 67.7% | 81.0% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.1 | $0.0004107 | 67.7% | 81.0% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.15 | $0.0004107 | 67.7% | 81.0% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.2 | $0.0004107 | 67.7% | 81.0% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.3 | $0.0004107 | 67.7% | 81.0% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.4 | $0.0004107 | 67.7% | 81.0% | 362.4 |
| B-U32-f4r8-G-yesno/w0/a0.05 | $0.0004116 | 72.9% | 80.3% | 655.4 |
| B-U32-f4r8-G-yesno/w0/a0.1 | $0.0004116 | 72.9% | 80.3% | 655.4 |
| B-U32-f4r8-G-yesno/w0/a0.15 | $0.0004116 | 72.9% | 80.3% | 655.4 |
| B-U32-f4r8-G-yesno/w0/a0.2 | $0.0004116 | 72.9% | 80.3% | 655.4 |
| B-U32-f4r8-G-yesno/w0/a0.3 | $0.0004116 | 72.9% | 80.3% | 655.4 |
| B-U32-f4r8-G-yesno/w0/a0.4 | $0.0004116 | 72.9% | 80.3% | 655.4 |
| DJ-U48-f8r16-J-score4/w0/a0.05 | $0.0004122 | 69.8% | 80.3% | 540.1 |
| DJ-U48-f8r16-J-score4/w0/a0.1 | $0.0004122 | 69.8% | 80.3% | 540.1 |
| DJ-U48-f8r16-J-score4/w0/a0.15 | $0.0004122 | 69.8% | 80.3% | 540.1 |
| DJ-U48-f8r16-J-score4/w0/a0.2 | $0.0004122 | 69.8% | 80.3% | 540.1 |
| DJ-U48-f8r16-J-score4/w0/a0.3 | $0.0004122 | 69.8% | 80.3% | 540.1 |
| DJ-U48-f8r16-J-score4/w0/a0.4 | $0.0004122 | 69.8% | 80.3% | 540.1 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0/a0.05 | $0.0004217 | 69.8% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0/a0.1 | $0.0004217 | 69.8% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0/a0.15 | $0.0004217 | 69.8% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0/a0.2 | $0.0004217 | 69.8% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0/a0.3 | $0.0004217 | 69.8% | 78.9% | 362.4 |
| C-union:DJ-L32-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0/a0.4 | $0.0004217 | 69.8% | 78.9% | 362.4 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.05 | $0.0004275 | 67.7% | 81.7% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.1 | $0.0004275 | 67.7% | 81.7% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.15 | $0.0004275 | 67.7% | 81.7% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.2 | $0.0004275 | 67.7% | 81.7% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.3 | $0.0004275 | 67.7% | 81.7% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0.25/a0.4 | $0.0004275 | 67.7% | 81.7% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.05 | $0.0004275 | 69.8% | 81.0% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.1 | $0.0004275 | 69.8% | 81.0% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.15 | $0.0004275 | 69.8% | 81.0% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.2 | $0.0004275 | 69.8% | 81.0% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.3 | $0.0004275 | 69.8% | 81.0% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.4 | $0.0004275 | 69.8% | 81.0% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.05 | $0.0004398 | 66.7% | 83.1% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.1 | $0.0004398 | 66.7% | 83.1% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.15 | $0.0004398 | 66.7% | 83.1% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.2 | $0.0004398 | 66.7% | 83.1% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.3 | $0.0004398 | 66.7% | 83.1% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0.25/a0.4 | $0.0004398 | 66.7% | 83.1% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0/a0.05 | $0.0004398 | 68.8% | 82.4% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0/a0.1 | $0.0004398 | 68.8% | 82.4% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0/a0.15 | $0.0004398 | 68.8% | 82.4% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0/a0.2 | $0.0004398 | 68.8% | 82.4% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0/a0.3 | $0.0004398 | 68.8% | 82.4% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.4/w0/a0.4 | $0.0004398 | 68.8% | 82.4% | 373.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.05 | $0.0004494 | 70.8% | 81.0% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.1 | $0.0004494 | 70.8% | 81.0% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.15 | $0.0004494 | 70.8% | 81.0% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.2 | $0.0004494 | 70.8% | 81.0% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.3 | $0.0004494 | 70.8% | 81.0% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.55/w0/a0.4 | $0.0004494 | 70.8% | 81.0% | 378.9 |
| B-L32-f4r8-G-score4/w0/a0.05 | $0.0004524 | 63.5% | 83.8% | 504.1 |
| B-L32-f4r8-G-score4/w0/a0.1 | $0.0004524 | 63.5% | 83.8% | 504.1 |
| B-L32-f4r8-G-score4/w0/a0.15 | $0.0004524 | 63.5% | 83.8% | 504.1 |
| B-L32-f4r8-G-score4/w0/a0.2 | $0.0004524 | 63.5% | 83.8% | 504.1 |
| B-L32-f4r8-G-score4/w0/a0.3 | $0.0004524 | 63.5% | 83.8% | 504.1 |
| B-L32-f4r8-G-score4/w0/a0.4 | $0.0004524 | 63.5% | 83.8% | 504.1 |
| B-U48-f4r8-G-yesno/w0/a0.05 | $0.0004564 | 75.0% | 84.5% | 662.9 |
| B-U48-f4r8-G-yesno/w0/a0.1 | $0.0004564 | 75.0% | 84.5% | 662.9 |
| B-U48-f4r8-G-yesno/w0/a0.15 | $0.0004564 | 75.0% | 84.5% | 662.9 |
| B-U48-f4r8-G-yesno/w0/a0.2 | $0.0004564 | 75.0% | 84.5% | 662.9 |
| B-U48-f4r8-G-yesno/w0/a0.3 | $0.0004564 | 75.0% | 84.5% | 662.9 |
| B-U48-f4r8-G-yesno/w0/a0.4 | $0.0004564 | 75.0% | 84.5% | 662.9 |
| C-union:DJ-L48-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0.25/a0.05 | $0.0004623 | 68.8% | 80.3% | 369.4 |
| C-union:DJ-L48-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0.25/a0.1 | $0.0004623 | 68.8% | 80.3% | 369.4 |
| C-union:DJ-L48-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0.25/a0.15 | $0.0004623 | 68.8% | 80.3% | 369.4 |
| C-union:DJ-L48-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0.25/a0.2 | $0.0004623 | 68.8% | 80.3% | 369.4 |
| C-union:DJ-L48-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0.25/a0.3 | $0.0004623 | 68.8% | 80.3% | 369.4 |
| C-union:DJ-L48-f4r8-J-score4->B-U32-f6r12-G-score4/t0.55/w0.25/a0.4 | $0.0004623 | 68.8% | 80.3% | 369.4 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.05 | $0.0004637 | 67.7% | 83.1% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.1 | $0.0004637 | 67.7% | 83.1% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.15 | $0.0004637 | 67.7% | 83.1% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.2 | $0.0004637 | 67.7% | 83.1% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.3 | $0.0004637 | 67.7% | 83.1% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0.25/a0.4 | $0.0004637 | 67.7% | 83.1% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.05 | $0.0004637 | 69.8% | 82.4% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.1 | $0.0004637 | 69.8% | 82.4% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.15 | $0.0004637 | 69.8% | 82.4% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.2 | $0.0004637 | 69.8% | 82.4% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.3 | $0.0004637 | 69.8% | 82.4% | 378.9 |
| C-union:DJ-L32-f6r12-J-score4->B-U48-f5r10-G-score4/t0.55/w0/a0.4 | $0.0004637 | 69.8% | 82.4% | 378.9 |
| C-union:DJ-L48-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.05 | $0.0004659 | 70.8% | 81.7% | 379.4 |
| C-union:DJ-L48-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.1 | $0.0004659 | 70.8% | 81.7% | 379.4 |
| C-union:DJ-L48-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.15 | $0.0004659 | 70.8% | 81.7% | 379.4 |
| C-union:DJ-L48-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.2 | $0.0004659 | 70.8% | 81.7% | 379.4 |
| C-union:DJ-L48-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.3 | $0.0004659 | 70.8% | 81.7% | 379.4 |
| C-union:DJ-L48-f6r12-J-score4->B-U32-f5r10-G-score4/t0.4/w0/a0.4 | $0.0004659 | 70.8% | 81.7% | 379.4 |
| B-U32-f4r8-G-score4/w0/a0.05 | $0.0004678 | 70.8% | 84.5% | 660.9 |
| B-U32-f4r8-G-score4/w0/a0.1 | $0.0004678 | 70.8% | 84.5% | 660.9 |
| B-U32-f4r8-G-score4/w0/a0.15 | $0.0004678 | 70.8% | 84.5% | 660.9 |
| B-U32-f4r8-G-score4/w0/a0.2 | $0.0004678 | 70.8% | 84.5% | 660.9 |
| B-U32-f4r8-G-score4/w0/a0.3 | $0.0004678 | 70.8% | 84.5% | 660.9 |
| B-U32-f4r8-G-score4/w0/a0.4 | $0.0004678 | 70.8% | 84.5% | 660.9 |
| DG-U24-f3r6-G-yesno/w0/a0.05 | $0.0004921 | 79.2% | 86.6% | 823.6 |
| DG-U24-f3r6-G-yesno/w0/a0.1 | $0.0004921 | 79.2% | 86.6% | 823.6 |
| DG-U24-f3r6-G-yesno/w0/a0.15 | $0.0004921 | 79.2% | 86.6% | 823.6 |
| DG-U24-f3r6-G-yesno/w0/a0.2 | $0.0004921 | 79.2% | 86.6% | 823.6 |
| DG-U24-f3r6-G-yesno/w0/a0.3 | $0.0004921 | 79.2% | 86.6% | 823.6 |
| DG-U24-f3r6-G-yesno/w0/a0.4 | $0.0004921 | 79.2% | 86.6% | 823.6 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.65/w0/a0.05 | $0.0004984 | 71.9% | 81.7% | 393.0 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.65/w0/a0.1 | $0.0004984 | 71.9% | 81.7% | 393.0 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.65/w0/a0.15 | $0.0004984 | 71.9% | 81.7% | 393.0 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.65/w0/a0.2 | $0.0004984 | 71.9% | 81.7% | 393.0 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.65/w0/a0.3 | $0.0004984 | 71.9% | 81.7% | 393.0 |
| C-union:DJ-L32-f6r12-J-score4->B-U32-f5r10-G-score4/t0.65/w0/a0.4 | $0.0004984 | 71.9% | 81.7% | 393.0 |
| B-U48-f4r8-G-score4/w0/a0.05 | $0.0005126 | 71.9% | 86.6% | 668.4 |
| B-U48-f4r8-G-score4/w0/a0.1 | $0.0005126 | 71.9% | 86.6% | 668.4 |
| B-U48-f4r8-G-score4/w0/a0.15 | $0.0005126 | 71.9% | 86.6% | 668.4 |
| B-U48-f4r8-G-score4/w0/a0.2 | $0.0005126 | 71.9% | 86.6% | 668.4 |
| B-U48-f4r8-G-score4/w0/a0.3 | $0.0005126 | 71.9% | 86.6% | 668.4 |
| B-U48-f4r8-G-score4/w0/a0.4 | $0.0005126 | 71.9% | 86.6% | 668.4 |
| DG-U24-f3r6-G-score4/w0/a0.05 | $0.0005343 | 76.0% | 89.4% | 827.7 |
| DG-U24-f3r6-G-score4/w0/a0.1 | $0.0005343 | 76.0% | 89.4% | 827.7 |
| DG-U24-f3r6-G-score4/w0/a0.15 | $0.0005343 | 76.0% | 89.4% | 827.7 |
| DG-U24-f3r6-G-score4/w0/a0.2 | $0.0005343 | 76.0% | 89.4% | 827.7 |
| DG-U24-f3r6-G-score4/w0/a0.3 | $0.0005343 | 76.0% | 89.4% | 827.7 |
| DG-U24-f3r6-G-score4/w0/a0.4 | $0.0005343 | 76.0% | 89.4% | 827.7 |
| B-L32-f5r10-G-score4/w0/a0.05 | $0.0005414 | 63.5% | 85.2% | 515.0 |
| B-L32-f5r10-G-score4/w0/a0.1 | $0.0005414 | 63.5% | 85.2% | 515.0 |
| B-L32-f5r10-G-score4/w0/a0.15 | $0.0005414 | 63.5% | 85.2% | 515.0 |
| B-L32-f5r10-G-score4/w0/a0.2 | $0.0005414 | 63.5% | 85.2% | 515.0 |
| B-L32-f5r10-G-score4/w0/a0.3 | $0.0005414 | 63.5% | 85.2% | 515.0 |
| B-L32-f5r10-G-score4/w0/a0.4 | $0.0005414 | 63.5% | 85.2% | 515.0 |
| DJ-U48-f10r24-J-score4/w0/a0.05 | $0.0005468 | 70.8% | 83.1% | 564.1 |
| DJ-U48-f10r24-J-score4/w0/a0.1 | $0.0005468 | 70.8% | 83.1% | 564.1 |
| DJ-U48-f10r24-J-score4/w0/a0.15 | $0.0005468 | 70.8% | 83.1% | 564.1 |
| DJ-U48-f10r24-J-score4/w0/a0.2 | $0.0005468 | 70.8% | 83.1% | 564.1 |
| DJ-U48-f10r24-J-score4/w0/a0.3 | $0.0005468 | 70.8% | 83.1% | 564.1 |
| DJ-U48-f10r24-J-score4/w0/a0.4 | $0.0005468 | 70.8% | 83.1% | 564.1 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-yesno/t0.2/w0/a0.05 | $0.0005484 | 72.9% | 81.0% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-yesno/t0.2/w0/a0.1 | $0.0005484 | 72.9% | 81.0% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-yesno/t0.2/w0/a0.15 | $0.0005484 | 72.9% | 81.0% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-yesno/t0.2/w0/a0.2 | $0.0005484 | 72.9% | 81.0% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-yesno/t0.2/w0/a0.3 | $0.0005484 | 72.9% | 81.0% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-yesno/t0.2/w0/a0.4 | $0.0005484 | 72.9% | 81.0% | 510.8 |
| B-U32-f5r10-G-score4/w0/a0.05 | $0.0005583 | 72.9% | 85.9% | 672.1 |
| B-U32-f5r10-G-score4/w0/a0.1 | $0.0005583 | 72.9% | 85.9% | 672.1 |
| B-U32-f5r10-G-score4/w0/a0.15 | $0.0005583 | 72.9% | 85.9% | 672.1 |
| B-U32-f5r10-G-score4/w0/a0.2 | $0.0005583 | 72.9% | 85.9% | 672.1 |
| B-U32-f5r10-G-score4/w0/a0.3 | $0.0005583 | 72.9% | 85.9% | 672.1 |
| B-U32-f5r10-G-score4/w0/a0.4 | $0.0005583 | 72.9% | 85.9% | 672.1 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.05 | $0.0005720 | 74.0% | 81.7% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.1 | $0.0005720 | 74.0% | 81.7% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.15 | $0.0005720 | 74.0% | 81.7% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.2 | $0.0005720 | 74.0% | 81.7% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.3 | $0.0005720 | 74.0% | 81.7% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.4 | $0.0005720 | 74.0% | 81.7% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.2/w0/a0.05 | $0.0005831 | 69.8% | 84.5% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.2/w0/a0.1 | $0.0005831 | 69.8% | 84.5% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.2/w0/a0.15 | $0.0005831 | 69.8% | 84.5% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.2/w0/a0.2 | $0.0005831 | 69.8% | 84.5% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.2/w0/a0.3 | $0.0005831 | 69.8% | 84.5% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.2/w0/a0.4 | $0.0005831 | 69.8% | 84.5% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.05 | $0.0005863 | 71.9% | 83.8% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.1 | $0.0005863 | 71.9% | 83.8% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.15 | $0.0005863 | 71.9% | 83.8% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.2 | $0.0005863 | 71.9% | 83.8% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.3 | $0.0005863 | 71.9% | 83.8% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.4 | $0.0005863 | 71.9% | 83.8% | 510.8 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-yesno/t0.2/w0/a0.05 | $0.0005965 | 66.7% | 85.9% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-yesno/t0.2/w0/a0.1 | $0.0005965 | 66.7% | 85.9% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-yesno/t0.2/w0/a0.15 | $0.0005965 | 66.7% | 85.9% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-yesno/t0.2/w0/a0.2 | $0.0005965 | 66.7% | 85.9% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-yesno/t0.2/w0/a0.3 | $0.0005965 | 66.7% | 85.9% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-yesno/t0.2/w0/a0.4 | $0.0005965 | 66.7% | 85.9% | 516.4 |
| B-U48-f5r10-G-score4/w0/a0.05 | $0.0006034 | 72.9% | 88.7% | 676.1 |
| B-U48-f5r10-G-score4/w0/a0.1 | $0.0006034 | 72.9% | 88.7% | 676.1 |
| B-U48-f5r10-G-score4/w0/a0.15 | $0.0006034 | 72.9% | 88.7% | 676.1 |
| B-U48-f5r10-G-score4/w0/a0.2 | $0.0006034 | 72.9% | 88.7% | 676.1 |
| B-U48-f5r10-G-score4/w0/a0.3 | $0.0006034 | 72.9% | 88.7% | 676.1 |
| B-U48-f5r10-G-score4/w0/a0.4 | $0.0006034 | 72.9% | 88.7% | 676.1 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.05 | $0.0006035 | 70.8% | 85.2% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.1 | $0.0006035 | 70.8% | 85.2% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.15 | $0.0006035 | 70.8% | 85.2% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.2 | $0.0006035 | 70.8% | 85.2% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.3 | $0.0006035 | 70.8% | 85.2% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.4 | $0.0006035 | 70.8% | 85.2% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.2/w0/a0.05 | $0.0006169 | 69.8% | 88.0% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.2/w0/a0.1 | $0.0006169 | 69.8% | 88.0% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.2/w0/a0.15 | $0.0006169 | 69.8% | 88.0% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.2/w0/a0.2 | $0.0006169 | 69.8% | 88.0% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.2/w0/a0.3 | $0.0006169 | 69.8% | 88.0% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.2/w0/a0.4 | $0.0006169 | 69.8% | 88.0% | 516.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.05 | $0.0006288 | 74.0% | 83.8% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.1 | $0.0006288 | 74.0% | 83.8% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.15 | $0.0006288 | 74.0% | 83.8% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.2 | $0.0006288 | 74.0% | 83.8% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.3 | $0.0006288 | 74.0% | 83.8% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.4 | $0.0006288 | 74.0% | 83.8% | 524.9 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.05 | $0.0006328 | 74.0% | 82.4% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.1 | $0.0006328 | 74.0% | 82.4% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.15 | $0.0006328 | 74.0% | 82.4% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.2 | $0.0006328 | 74.0% | 82.4% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.3 | $0.0006328 | 74.0% | 82.4% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.4 | $0.0006328 | 74.0% | 82.4% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.05 | $0.0006462 | 71.9% | 84.5% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.1 | $0.0006462 | 71.9% | 84.5% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.15 | $0.0006462 | 71.9% | 84.5% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.2 | $0.0006462 | 71.9% | 84.5% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.3 | $0.0006462 | 71.9% | 84.5% | 521.8 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U48-f6r12-G-score4/t0.2/w0/a0.4 | $0.0006462 | 71.9% | 84.5% | 521.8 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | $0.0006557 | 74.0% | 84.5% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.1 | $0.0006557 | 74.0% | 84.5% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.15 | $0.0006557 | 74.0% | 84.5% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.2 | $0.0006557 | 74.0% | 84.5% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.3 | $0.0006557 | 74.0% | 84.5% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.4 | $0.0006557 | 74.0% | 84.5% | 524.9 |
| A-cascade:A-L-f4r12-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.05 | $0.0006625 | 68.8% | 84.5% | 458.2 |
| A-cascade:A-L-f4r12-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.1 | $0.0006625 | 68.8% | 84.5% | 458.2 |
| A-cascade:A-L-f4r12-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.15 | $0.0006625 | 68.8% | 84.5% | 458.2 |
| A-cascade:A-L-f4r12-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.2 | $0.0006625 | 68.8% | 84.5% | 458.2 |
| A-cascade:A-L-f4r12-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.3 | $0.0006625 | 68.8% | 84.5% | 458.2 |
| A-cascade:A-L-f4r12-G-yesno->B-U32-f6r12-G-score4/t0.2/w0/a0.4 | $0.0006625 | 68.8% | 84.5% | 458.2 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.05 | $0.0006719 | 71.9% | 87.3% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.1 | $0.0006719 | 71.9% | 87.3% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.15 | $0.0006719 | 71.9% | 87.3% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.2 | $0.0006719 | 71.9% | 87.3% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.3 | $0.0006719 | 71.9% | 87.3% | 524.9 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.35/w0/a0.4 | $0.0006719 | 71.9% | 87.3% | 524.9 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.05 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.1 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.15 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.2 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.3 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.4 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.05 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.1 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.15 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.2 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.3 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| A-cascade:A-L-f4r10-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.4 | $0.0006760 | 69.8% | 83.1% | 497.6 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | $0.0006828 | 75.0% | 82.4% | 534.2 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.35/w0/a0.1 | $0.0006828 | 75.0% | 82.4% | 534.2 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.35/w0/a0.15 | $0.0006828 | 75.0% | 82.4% | 534.2 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.35/w0/a0.2 | $0.0006828 | 75.0% | 82.4% | 534.2 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.35/w0/a0.3 | $0.0006828 | 75.0% | 82.4% | 534.2 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.35/w0/a0.4 | $0.0006828 | 75.0% | 82.4% | 534.2 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.5/w0/a0.05 | $0.0007068 | 75.0% | 83.1% | 541.1 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.5/w0/a0.1 | $0.0007068 | 75.0% | 83.1% | 541.1 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.5/w0/a0.15 | $0.0007068 | 75.0% | 83.1% | 541.1 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.5/w0/a0.2 | $0.0007068 | 75.0% | 83.1% | 541.1 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.5/w0/a0.3 | $0.0007068 | 75.0% | 83.1% | 541.1 |
| B-lexical-to-union:B-L32-f5r10-G-yesno->B-U32-f6r12-G-score4/t0.5/w0/a0.4 | $0.0007068 | 75.0% | 83.1% | 541.1 |
| DG-U32-f4r8-G-score4/w0.25/a0.05 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0.25/a0.1 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0.25/a0.15 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0.25/a0.2 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0.25/a0.3 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0.25/a0.4 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0/a0.05 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0/a0.1 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0/a0.15 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0/a0.2 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0/a0.3 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| DG-U32-f4r8-G-score4/w0/a0.4 | $0.0007076 | 77.1% | 87.3% | 850.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.05 | $0.0007091 | 75.0% | 83.8% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.1 | $0.0007091 | 75.0% | 83.8% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.15 | $0.0007091 | 75.0% | 83.8% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.2 | $0.0007091 | 75.0% | 83.8% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.3 | $0.0007091 | 75.0% | 83.8% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-yesno/t0.35/w0/a0.4 | $0.0007091 | 75.0% | 83.8% | 540.8 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.05 | $0.0007287 | 74.0% | 85.2% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.1 | $0.0007287 | 74.0% | 85.2% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.15 | $0.0007287 | 74.0% | 85.2% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.2 | $0.0007287 | 74.0% | 85.2% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.3 | $0.0007287 | 74.0% | 85.2% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.4 | $0.0007287 | 74.0% | 85.2% | 593.4 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.05 | $0.0007349 | 75.0% | 85.2% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.1 | $0.0007349 | 75.0% | 85.2% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.15 | $0.0007349 | 75.0% | 85.2% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.2 | $0.0007349 | 75.0% | 85.2% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.3 | $0.0007349 | 75.0% | 85.2% | 540.8 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.35/w0/a0.4 | $0.0007349 | 75.0% | 85.2% | 540.8 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.05 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.1 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.15 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.2 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.3 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0.25/a0.4 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.05 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.1 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.15 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.2 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.3 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| A-cascade:A-L-f4r12-G-score4->B-U32-f6r12-G-score4/t0.2/w0/a0.4 | $0.0007487 | 70.8% | 83.8% | 504.3 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.5/w0/a0.05 | $0.0007502 | 71.9% | 88.0% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.5/w0/a0.1 | $0.0007502 | 71.9% | 88.0% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.5/w0/a0.15 | $0.0007502 | 71.9% | 88.0% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.5/w0/a0.2 | $0.0007502 | 71.9% | 88.0% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.5/w0/a0.3 | $0.0007502 | 71.9% | 88.0% | 593.4 |
| B-lexical-to-union:B-L32-f4r8-G-score4->B-U48-f6r12-G-score4/t0.5/w0/a0.4 | $0.0007502 | 71.9% | 88.0% | 593.4 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.05 | $0.0008079 | 75.0% | 85.9% | 602.3 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.1 | $0.0008079 | 75.0% | 85.9% | 602.3 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.15 | $0.0008079 | 75.0% | 85.9% | 602.3 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.2 | $0.0008079 | 75.0% | 85.9% | 602.3 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.3 | $0.0008079 | 75.0% | 85.9% | 602.3 |
| B-lexical-to-union:B-L32-f5r10-G-score4->B-U32-f6r12-G-score4/t0.5/w0/a0.4 | $0.0008079 | 75.0% | 85.9% | 602.3 |

