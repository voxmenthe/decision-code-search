# Batch 3 · Live development verification

### dcs-u20-f3r6-widej6

157 queries × 1 draw(s) per arm, averaged within query. Matched p90: 147 whole-repo queries.
Reference: csj 1.2.0 (jev-1.13.0). DCS warm time includes CLI startup and original API latency on replays.
Cold p50 uses fresh parallel indexing + API + startup vs csj wall + per-root cold delta. — = not measured/applicable.

| Arm | Region@1 | File@1 | Flagged | False absence | $/query | Warm p50 ms | Matched p90 ms | Cold p50 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| csj | 68/96 | 118/142 | 14/15 | 6/142 | $0.000824959 | 596.9 | 948.4 | 991.7 |
| dcs | 81/96 | 130/142 | 15/15 | 2/142 | $0.000639354 | 565.1 | 976.4 | 1460.1 |
| Batch 2c simulation | 81/96 | 133/142 | 15/15 | 3/142 | $0.000619009 | 741.8 | — | — |

Usage cost across draws: dcs $0.100378574 vs csj $0.129518550 (22.50% savings).

- Paired region@1: 18W / 5L / 73T, one-sided p=0.005311
- Paired file@1: 15W / 3L / 124T, one-sided p=0.003769
- Real locations: PASS (0 errors)

#### Checks against csj

- Region@1 p < 0.05: PASS
- No stratum with more than one net loss on region@1 or file@1: PASS
- Absence and false absence no worse by more than one probe: PASS
- Lower cost: PASS
- At least 30% savings: FAIL
- Warm p50 ≤ 1.50×: PASS
- Matched warm p90 ≤ 1.50×: PASS
- Cold p50 ≤ 1.50×: PASS

#### Simulation fidelity

- Top-1 file agreement: 88.54% (≥90%): FAIL
- Live / simulated cost: 1.0329 (0.90–1.10): PASS
- Live / simulated warm p50: 0.7617 (0.75–1.25): PASS

Top-1 disagreements (18), simulated → live:
- verifiers/vf3: verifiers/v1/mcp/server.py → verifiers/v1/mcp/launch.py
- mlx-vlm/vl3: mlx_vlm/apc_coordinator.py → mlx_vlm/apc.py
- mlx/mx3: mlx/backend/metal/compiled.cpp → mlx/backend/cuda/compiled.cpp
- mlx-lm/hq3: mlx_lm/tuner/lora.py → mlx_lm/tuner/losses.py
- verifiers/hq5: verifiers/v1/serve/server.py → verifiers/v1/serve/pool.py
- verifiers/hq6: verifiers/v1/runtimes/docker/egress.py → verifiers/v1/runtimes/docker/__init__.py
- mlx/hq11: mlx/backend/metal/kernels/steel/conv/kernels/steel_conv_3d.metal → mlx/backend/metal/kernels/steel/conv/kernels/steel_conv_general.metal
- mlx/hq12: mlx/backend/cpu/quantized.cpp → mlx/backend/metal/kernels/quantized.h
- gepa/v2q6: src/gepa/oa/budget.py → src/gepa/oa/eval_server.py
- gepa/v2q15: src/gepa/core/engine.py → src/gepa/strategies/acceptance.py
- mlx/neg1: mlx/backend/metal/custom_kernel.cpp → mlx/backend/metal/device.h
- mlx/neg2: mlx/export.h → mlx/export.cpp
- mlx/neg3: mlx/backend/metal/kernels/steel/attn/kernels/steel_attention_nax.h → mlx/backend/metal/kernels/steel/attn/kernels/steel_attention.h
- verifiers/neg5: verifiers/v1/serve/client.py → verifiers/v1/serve/delta.py
- mlx-lm/neg7: mlx_lm/models/plamo3.py → mlx_lm/models/olmo_hybrid.py
- dspy/neg14: dspy/clients/databricks.py → dspy/clients/lm_local.py
- cpython/cpython:exception_unwinding_traceback: Python/generated_cases.c.h → Python/bytecodes.c
- mlx-vlm/dw12: mlx_vlm/server/anthropic.py → mlx_vlm/prompt_utils.py

#### By stratum

| Stratum | Arm | Region@1 | File@1 | Flagged | False absence |
| --- | --- | --- | --- | --- | --- |
| regression | csj | 9/10 | 33/40 | — | 0/40 |
| csj-misses | csj | 37/46 | 41/46 | — | 0/46 |
| negative | csj | — | — | 14/15 | — |
| agent-tasks | csj | — | 14/16 | — | 0/16 |
| scale | csj | 13/20 | 17/20 | — | 4/20 |
| wording-mismatch | csj | 9/20 | 13/20 | — | 2/20 |
| regression | dcs | 10/10 | 35/40 | — | 0/40 |
| csj-misses | dcs | 42/46 | 44/46 | — | 0/46 |
| negative | dcs | — | — | 15/15 | — |
| agent-tasks | dcs | — | 16/16 | — | 0/16 |
| scale | dcs | 17/20 | 20/20 | — | 0/20 |
| wording-mismatch | dcs | 12/20 | 15/20 | — | 2/20 |


### dcs-u20-f2r4-widej6

157 queries × 1 draw(s) per arm, averaged within query. Matched p90: 147 whole-repo queries.
Reference: csj 1.2.0 (jev-1.13.0). DCS warm time includes CLI startup and original API latency on replays.
Cold p50 uses fresh parallel indexing + API + startup vs csj wall + per-root cold delta. — = not measured/applicable.

| Arm | Region@1 | File@1 | Flagged | False absence | $/query | Warm p50 ms | Matched p90 ms | Cold p50 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| csj | 68/96 | 118/142 | 14/15 | 6/142 | $0.000824959 | 596.9 | 948.4 | 991.7 |
| dcs | 79/96 | 128/142 | 15/15 | 4/142 | $0.000567064 | 559.2 | 1049.1 | 1411.0 |
| Batch 2c simulation | 78/96 | 131/142 | 15/15 | 4/142 | $0.000531986 | 731.1 | — | — |

Usage cost across draws: dcs $0.089029088 vs csj $0.129518550 (31.26% savings).

- Paired region@1: 17W / 6L / 73T, one-sided p=0.01734
- Paired file@1: 13W / 3L / 126T, one-sided p=0.01064
- Real locations: PASS (0 errors)

#### Checks against csj

- Region@1 p < 0.05: PASS
- No stratum with more than one net loss on region@1 or file@1: PASS
- Absence and false absence no worse by more than one probe: PASS
- Lower cost: PASS
- At least 30% savings: PASS
- Warm p50 ≤ 1.50×: PASS
- Matched warm p90 ≤ 1.50×: PASS
- Cold p50 ≤ 1.50×: PASS

#### Simulation fidelity

- Top-1 file agreement: 87.26% (≥90%): FAIL
- Live / simulated cost: 1.0659 (0.90–1.10): PASS
- Live / simulated warm p50: 0.7649 (0.75–1.25): PASS

Top-1 disagreements (20), simulated → live:
- verifiers/vf3: verifiers/v1/mcp/server.py → verifiers/v1/mcp/launch.py
- mlx-vlm/vl3: mlx_vlm/apc_coordinator.py → mlx_vlm/apc.py
- mlx-lm/hq2: mlx_lm/models/cache.py → mlx_lm/models/gemma4_text.py
- mlx/hq9: mlx/backend/metal/kernels/reduction/reduce_col.h → mlx/backend/metal/kernels/reduction/reduce_row.h
- mlx/hq11: mlx/backend/metal/kernels/steel/conv/kernels/steel_conv_general.metal → mlx/backend/metal/kernels/steel/conv/kernels/steel_conv.h
- mlx/hq12: mlx/backend/cpu/quantized.cpp → mlx/backend/metal/quantized.cpp
- verifiers/new04: verifiers/v1/serve/client.py → verifiers/v1/serve/server.py
- gepa/v2q15: src/gepa/core/engine.py → src/gepa/strategies/acceptance.py
- mlx/neg1: mlx/backend/metal/custom_kernel.cpp → mlx/backend/metal/device.h
- mlx/neg2: mlx/export.h → mlx/export.cpp
- mlx/neg3: mlx/backend/metal/kernels/steel/attn/kernels/steel_attention.h → mlx/backend/metal/kernels/steel/attn/kernels/steel_attention_nax.h
- verifiers/neg5: verifiers/v1/serve/server.py → verifiers/v1/serve/delta.py
- mlx-vlm/neg10: mlx_vlm/models/sam3d_body/model.py → mlx_vlm/trainer/orpo_trainer.py
- dspy/neg15: dspy/clients/lm_local.py → dspy/teleprompt/simba.py
- gepa/T1: src/gepa/core/engine.py → src/gepa/core/state.py
- omlx/N1: omlx/utils/sampling.py → omlx/patches/mlx_lm_mtp/batch_generator.py
- omlx/N2: omlx/engine_pool.py → omlx/cluster/routes.py
- cpython/cpython:bytecode_eval_main_loop: Python/generated_cases.c.h → Python/bytecodes.c
- cpython/cpython:string_interning: Objects/unicodeobject.c → Objects/codeobject.c
- dspy/dw15: dspy/_vendor/lm15/providers/openai_chat.py → dspy/clients/engines/litellm_engine.py

#### By stratum

| Stratum | Arm | Region@1 | File@1 | Flagged | False absence |
| --- | --- | --- | --- | --- | --- |
| regression | csj | 9/10 | 33/40 | — | 0/40 |
| csj-misses | csj | 37/46 | 41/46 | — | 0/46 |
| negative | csj | — | — | 14/15 | — |
| agent-tasks | csj | — | 14/16 | — | 0/16 |
| scale | csj | 13/20 | 17/20 | — | 4/20 |
| wording-mismatch | csj | 9/20 | 13/20 | — | 2/20 |
| regression | dcs | 10/10 | 34/40 | — | 0/40 |
| csj-misses | dcs | 41/46 | 45/46 | — | 0/46 |
| negative | dcs | — | — | 15/15 | — |
| agent-tasks | dcs | — | 14/16 | — | 1/16 |
| scale | dcs | 15/20 | 19/20 | — | 0/20 |
| wording-mismatch | dcs | 13/20 | 16/20 | — | 3/20 |
