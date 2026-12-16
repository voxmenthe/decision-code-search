# Batch 2c · Accuracy, cost and parallel latency

0 of 1250 configurations (0 distinct designs) passed on 157 dev queries.
Reference: live csj 1.2.0 (jev-1.13.0). DCS costs and API times are projected; local time overlaps index loading and sgrep.
Warm p90 compares only matching non-CPython whole-repo queries. Cold csj adds the measured delta for each search root.

Pass: one-sided paired region@1 p < 0.05, no stratum with losses exceeding wins by more than one on region@1 or file@1,
at most one fewer absence flagged and one more false absence, ≥30% cheaper, and all three latency measures ≤1.5× csj.

## Batch 3 finalists

No design passed all seven gates. Showing nearest misses, not finalists.

- Missed absence: **DG-U24-f3r6-G-yesno/a0.1** · region@1 20W/9L, p=0.0307
- Missed cost: **DG-U24-f4r8-G-yesno/a0.05** · region@1 20W/9L, p=0.0307
- Missed cost: **DG-U32-f4r8-G-yesno/a0.05** · region@1 19W/8L, p=0.0261

DG = Gemini route, B = Jev 1.14 route; both use Gemini verdicts. wideG/J = escalation route, t = trigger, a = absence threshold.

| Design | Region@1 | File@1 | Flagged | False absence | $/query | Warm p50 ms | Matched p90 ms | Cold p50 ms | Escalated |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| csj | 68/96 | 118/142 | 14/15 | 6/142 | $0.0008250 | 596.9 | 948.4 | 1032.8 | — |
| csj-jev-1.14.0 | 66/96 | 117/142 | 15/15 | 4/142 | $0.0008423 | 615.9 | 1007.2 | — | — |
| sgrep-only | 29/96 | 67/142 | 0/15 | 0/142 | $0.0000000 | 142.4 | 323.8 | — | — |
| DG-U24-f3r6-G-yesno/a0.1 | 79/96 | 125/142 | 15/15 | 14/142 | $0.0005334 | 726.0 | 952.0 | 1332.2 | 0.0% |
| DG-U24-f4r8-G-yesno/a0.05 | 79/96 | 123/142 | 14/15 | 5/142 | $0.0006252 | 736.9 | 966.9 | 1343.2 | 0.0% |
| DG-U32-f4r8-G-yesno/a0.05 | 79/96 | 123/142 | 14/15 | 4/142 | $0.0007086 | 751.2 | 983.8 | 1357.4 | 0.0% |
| LORO pooled | 73/96 | 129/142 | 15/15 | 4/142 | $0.0005302 | 731.0 | — | — | — |

### By stratum

| Design | Stratum | Region@1 | Recall@10 | File@1 | File@3 | MRR | Flagged | False absence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| csj | regression | 9/10 | 12/12 | 33/40 | 37/40 | 0.881 | — | 0/40 |
| csj | csj-misses | 37/46 | 53/62 | 41/46 | 44/46 | 0.930 | — | 0/46 |
| csj | negative | — | — | — | — | — | 14/15 | — |
| csj | agent-tasks | — | — | 14/16 | 16/16 | 0.927 | — | 0/16 |
| csj | scale | 13/20 | 23/60 | 17/20 | 19/20 | 0.900 | — | 4/20 |
| csj | wording-mismatch | 9/20 | 17/21 | 13/20 | 15/20 | 0.719 | — | 2/20 |
| DG-U24-f3r6-G-yesno/a0.1 | regression | 10/10 | 11/12 | 33/40 | 36/40 | 0.875 | — | 1/40 |
| DG-U24-f3r6-G-yesno/a0.1 | csj-misses | 41/46 | 51/62 | 44/46 | 45/46 | 0.967 | — | 1/46 |
| DG-U24-f3r6-G-yesno/a0.1 | negative | — | — | — | — | — | 15/15 | — |
| DG-U24-f3r6-G-yesno/a0.1 | agent-tasks | — | — | 15/16 | 15/16 | 0.938 | — | 5/16 |
| DG-U24-f3r6-G-yesno/a0.1 | scale | 15/20 | 25/60 | 18/20 | 20/20 | 0.950 | — | 3/20 |
| DG-U24-f3r6-G-yesno/a0.1 | wording-mismatch | 13/20 | 15/21 | 15/20 | 16/20 | 0.775 | — | 4/20 |
| DG-U24-f4r8-G-yesno/a0.05 | regression | 10/10 | 11/12 | 32/40 | 37/40 | 0.865 | — | 0/40 |
| DG-U24-f4r8-G-yesno/a0.05 | csj-misses | 41/46 | 53/62 | 45/46 | 45/46 | 0.978 | — | 1/46 |
| DG-U24-f4r8-G-yesno/a0.05 | negative | — | — | — | — | — | 14/15 | — |
| DG-U24-f4r8-G-yesno/a0.05 | agent-tasks | — | — | 14/16 | 15/16 | 0.906 | — | 1/16 |
| DG-U24-f4r8-G-yesno/a0.05 | scale | 15/20 | 27/60 | 17/20 | 20/20 | 0.925 | — | 0/20 |
| DG-U24-f4r8-G-yesno/a0.05 | wording-mismatch | 13/20 | 15/21 | 15/20 | 16/20 | 0.775 | — | 3/20 |
| DG-U32-f4r8-G-yesno/a0.05 | regression | 10/10 | 11/12 | 32/40 | 37/40 | 0.869 | — | 0/40 |
| DG-U32-f4r8-G-yesno/a0.05 | csj-misses | 40/46 | 51/62 | 45/46 | 45/46 | 0.978 | — | 0/46 |
| DG-U32-f4r8-G-yesno/a0.05 | negative | — | — | — | — | — | 14/15 | — |
| DG-U32-f4r8-G-yesno/a0.05 | agent-tasks | — | — | 13/16 | 15/16 | 0.865 | — | 2/16 |
| DG-U32-f4r8-G-yesno/a0.05 | scale | 15/20 | 27/60 | 17/20 | 20/20 | 0.925 | — | 0/20 |
| DG-U32-f4r8-G-yesno/a0.05 | wording-mismatch | 14/20 | 16/21 | 16/20 | 17/20 | 0.825 | — | 2/20 |

## Leave-one-repository-out validation

Training limits: ≤70% of csj cost, ≤150% of warm p50, absence counts no worse by more than one.
Score: 55% region@1, 30% file@1, 10% flagged minus false absence rates, 5% relative savings.

Most frequent selection: **DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05** (6/9 folds).

| Held out | Chosen configuration | Train score | Test region@1 | Test file@1 | Test $/query |
| --- | --- | --- | --- | --- | --- |
| mlx-lm | DG-U20-f2r4-G-score4/wideJr6/t0.12/a0.05 | 0.8411 | 10/15 | 24/25 | $0.0004913 |
| verifiers | DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05 | 0.8428 | 14/17 | 23/27 | $0.0005268 |
| mlx-vlm | DG-U20-f3r4-G-score4/wideJr6/t0.15/a0.05 | 0.8403 | 3/4 | 9/11 | $0.0006331 |
| mlx | DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05 | 0.8294 | 10/10 | 17/20 | $0.0004781 |
| dspy | DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05 | 0.8390 | 5/6 | 8/9 | $0.0006317 |
| gepa | DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05 | 0.8336 | 17/21 | 23/23 | $0.0005122 |
| omlx | DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05 | 0.8496 | 1/3 | 6/7 | $0.0007915 |
| postgres | DG-U20-f2r4-G-score4/wideJr6/t0.15/a0.05 | 0.8440 | 7/10 | 10/10 | $0.0004634 |
| cpython | DG-U20-f3r4-G-score4/wideJr8/t0.12/a0.05 | 0.8431 | 6/10 | 9/10 | $0.0004288 |

## Pareto frontier

Non-dominated on region@1, file@1, cost and warm median. Frontier membership does not imply a pass.

| Design | Region@1 | File@1 | $/query | Warm p50 ms |
| --- | --- | --- | --- | --- |
| DG-U24-f4r8-G-yesno/wideG/t0.35/a0.1 | 87.5% | 91.5% | $0.0008252 | 761.7 |
| DG-U24-f4r8-G-yesno/wideG/t0.25/a0.1 | 87.5% | 90.8% | $0.0007942 | 759.9 |
| DG-U24-f3r6-G-score4/wideG/t0.15/a0.05 | 86.5% | 94.4% | $0.0007283 | 750.8 |
| DG-U24-f3r6-G-yesno/wideG/t0.25/a0.1 | 86.5% | 91.5% | $0.0007291 | 748.9 |
| DG-U24-f3r6-G-yesno/wideG/t0.15/a0.1 | 86.5% | 90.1% | $0.0006954 | 747.0 |
| sgrep-only | 30.2% | 47.2% | $0.0000000 | 142.4 |
| DG-U16-f2r4-G-yesno/a0.05 | 71.9% | 83.1% | $0.0003644 | 694.7 |
| DG-U16-f3r4-G-score4/a0.05 | 66.7% | 85.2% | $0.0003946 | 698.9 |
| B-U32-f4r8-G-yesno/a0.1 | 74.0% | 81.7% | $0.0004666 | 564.6 |

