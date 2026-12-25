/**
 * Designs for `eval/scripts/explore.ts`; each names the levers it moves from the v0.2.0 default (arm `default`).
 * The `shipped*` arms start from the current default instead; `shipped` is the ledger's `sel`. Arms whose levers lost
 * (evidence cards, short cards, verdict menu, `drex-tuned`, `look*`, `lf*`, `one*`) are described in the ledger only.
 */
import type { ModelPin } from "../../src/judge.ts";
import { presetDesign, type DesignConfig } from "../../src/policy.ts";

const arm = (preset: Parameters<typeof presetDesign>[0]) => (id: string, patch: (d: DesignConfig) => void): [string, DesignConfig] => {
  const d = presetDesign(preset);
  patch(d);
  d.id = id;
  return [id, d];
};
const from = arm("dcs-u20-f2r6-shared-widej6"), shipped = arm("default");
const DREX: ModelPin = "drex-max-v2.5";
const allDrex = (d: DesignConfig) => { d.route!.model = DREX; d.verdict!.model = DREX; d.escalation!.model = DREX; };

/** Second judge averaged into the named stages (harness only). */
export const EXPLORE_MIXES: Readonly<Record<string, { model: ModelPin; stages: string[] }>> = {
  "mix-verdict": { model: DREX, stages: ["verdict", "escalate-verdict"] },
};

export const EXPLORE_DESIGNS: Readonly<Record<string, DesignConfig>> = Object.fromEntries([
  from("default", () => {}),
  from("drex-all", allDrex),
  from("drex-route", (d) => { d.route!.model = DREX; }),
  from("drex-verdict", (d) => { d.verdict!.model = DREX; }),
  from("mix-verdict", () => {}),
  shipped("shipped", () => {}),
  shipped("shipped-skim-jev", (d) => { d.secondLook!.model = "jev-1.14.0"; }),
  shipped("shipped-skim-120", (d) => { d.secondLook!.chars = 120; }),
  from("drex-esc", (d) => { d.escalation!.model = DREX; }),
]);
