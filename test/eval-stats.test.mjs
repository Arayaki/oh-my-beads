#!/usr/bin/env node

/**
 * Wave 4 Statistical Engine unit tests (`scripts/eval/eval-stats.mjs`).
 * Usage: node test/eval-stats.test.mjs
 */

import { setup, test, assert, finish } from "./helpers.mjs";
import {
  biasCorrectedRate,
  confusionMetrics,
  empiricalPassPowerK,
  evaluateParetoGate,
  mcnemarExact,
  mulberry32,
  pairedClusterBootstrapCI,
  passAtK,
  passPowerK,
} from "../scripts/eval/eval-stats.mjs";

setup();

test("passAtK and passPowerK compute exact known values", () => {
  assert(passAtK(5, 0, 1) === 0, "0 passes -> 0");
  assert(passAtK(5, 5, 1) === 1, "all pass -> 1");
  // n=5, c=1, k=2: 1 - C(4,2)/C(5,2) = 1 - 6/10 = 0.4
  assert(Math.abs(passAtK(5, 1, 2) - 0.4) < 1e-6, `passAtK(5,1,2) got ${passAtK(5, 1, 2)}`);
  // pass^3 for p=0.8 (4/5) = 0.512
  assert(Math.abs(passPowerK(5, 4, 3) - 0.512) < 1e-6, `passPowerK(5,4,3) got ${passPowerK(5, 4, 3)}`);
  assert(passAtK(3, 1, 5) === null, "k > n returns null");

  const emp = empiricalPassPowerK([[true, true, true], [true, false, true], [true, true, true], [false, false, false]], 3);
  assert(emp === 0.5, `empiricalPassPowerK expected 0.5, got ${emp}`);
});

test("confusionMetrics & Cohen's kappa + biasCorrectedRate", () => {
  const perfect = confusionMetrics({ tp: 30, fp: 0, fn: 0, tn: 20 });
  assert(perfect.precision === 1 && perfect.recall === 1 && perfect.fpr === 0 && perfect.cohen_kappa === 1, "perfect metrics");

  // Balanced chance agreement: tp=10, fp=10, fn=10, tn=10 -> kappa = 0
  const chance = confusionMetrics({ tp: 10, fp: 10, fn: 10, tn: 10 });
  assert(chance.cohen_kappa === 0, `expected kappa=0, got ${chance.cohen_kappa}`);

  // ICML'26 Rogan-Gladen: true rate=0.6, TPR=0.9, TNR=0.8 -> p_obs = 0.6*0.9 + 0.4*0.2 = 0.62 -> corrected = (0.62+0.8-1)/(0.9+0.8-1) = 0.42/0.7 = 0.6
  const corr = biasCorrectedRate(0.62, 0.9, 0.8);
  assert(corr.valid === true && Math.abs(corr.corrected - 0.6) < 1e-4, `biasCorrectedRate got ${JSON.stringify(corr)}`);

  const degen = biasCorrectedRate(0.5, 0.5, 0.5);
  assert(degen.valid === false && degen.corrected === null, "degenerate judge must be flagged invalid");
});

test("mcnemarExact exact two-sided binomial p-values", () => {
  assert(mcnemarExact(0, 0).p_value === 1, "no discordants -> p=1");
  // n=6, m=0 -> 2 * (0.5^6) = 2/64 = 0.03125
  const m1 = mcnemarExact(6, 0);
  assert(Math.abs(m1.p_value - 0.03125) < 1e-5 && m1.significant_05 === true, `mcnemar(6,0) got ${JSON.stringify(m1)}`);
  const m2 = mcnemarExact(3, 2);
  assert(m2.p_value === 1 && m2.significant_05 === false, `mcnemar(3,2) got ${JSON.stringify(m2)}`);
});

test("pairedClusterBootstrapCI is deterministic under seed and separates clear cost reductions", () => {
  const rng1 = mulberry32(123);
  const rng2 = mulberry32(123);
  assert(rng1() === rng2() && rng1() === rng2(), "mulberry32 determinism");

  const clusters = Array.from({ length: 12 }, (_, i) => ({
    cluster_id: `T-${i + 1}`,
    deltas: [-0.15 - i * 0.005, -0.14 - i * 0.005, -0.16 - i * 0.005],
  }));
  const ciA = pairedClusterBootstrapCI(clusters, { iterations: 2000, seed: 42 });
  const ciB = pairedClusterBootstrapCI(clusters, { iterations: 2000, seed: 42 });
  assert(ciA.ci_low === ciB.ci_low && ciA.ci_high === ciB.ci_high, "bootstrap not deterministic");
  assert(ciA.significant === true && ciA.ci_high < 0, `expected negative significant CI, got ${JSON.stringify(ciA)}`);
});

test("evaluateParetoGate returns SHIP, HOLD, and REJECT correctly", () => {
  const ship = evaluateParetoGate(
    { pass1: 0.90, pass_power_k: 0.75, cost_per_solved: 1.0, slp_violations: 0 },
    { pass1: 0.90, pass_power_k: 0.75, cost_per_solved: 0.65, slp_violations: 0 },
    { mcnemar: mcnemarExact(0, 0), cost_ci: { delta_mean: -0.35, ci_low: -0.45, ci_high: -0.25 } }
  );
  assert(ship.decision === "SHIP", `expected SHIP, got ${ship.decision}`);

  const hold = evaluateParetoGate(
    { pass1: 0.90, pass_power_k: 0.75, cost_per_solved: 1.0, slp_violations: 0 },
    { pass1: 0.90, pass_power_k: 0.75, cost_per_solved: 0.95, slp_violations: 0 },
    { mcnemar: mcnemarExact(1, 1), cost_ci: { delta_mean: -0.05, ci_low: -0.12, ci_high: 0.02 } }
  );
  assert(hold.decision === "HOLD", `expected HOLD, got ${hold.decision}`);

  const rejectSlp = evaluateParetoGate(
    { pass1: 0.90, pass_power_k: 0.75, cost_per_solved: 1.0, slp_violations: 0 },
    { pass1: 0.95, pass_power_k: 0.85, cost_per_solved: 0.50, slp_violations: 1 },
    { mcnemar: mcnemarExact(6, 0), cost_ci: { delta_mean: -0.5, ci_low: -0.6, ci_high: -0.4 } }
  );
  assert(rejectSlp.decision === "REJECT", `expected REJECT on SLP violation, got ${rejectSlp.decision}`);

  const rejectQual = evaluateParetoGate(
    { pass1: 0.95, pass_power_k: 0.85, cost_per_solved: 1.0, slp_violations: 0 },
    { pass1: 0.85, pass_power_k: 0.60, cost_per_solved: 0.40, slp_violations: 0 },
    { mcnemar: mcnemarExact(0, 6), cost_ci: { delta_mean: -0.6, ci_low: -0.7, ci_high: -0.5 } }
  );
  assert(rejectQual.decision === "REJECT", `expected REJECT on quality drop, got ${rejectQual.decision}`);
});

finish();
