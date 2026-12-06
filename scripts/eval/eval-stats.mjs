#!/usr/bin/env node

/**
 * Pure zero-dependency statistical engine for oh-my-beads agent evaluations.
 *
 * Implements:
 * - Deterministic PRNG (`mulberry32`)
 * - Unbiased `pass@k` and consistency `pass^k` (`passPowerK`, `empiricalPassPowerK`)
 * - Confusion matrix + Cohen's kappa (`confusionMetrics`)
 * - ICML 2026 sensitivity/specificity bias-corrected rate (`biasCorrectedRate`)
 * - Exact two-sided McNemar binomial test (`mcnemarExact`)
 * - Paired cluster bootstrap 95% CIs (`pairedClusterBootstrapCI`)
 * - Joint quality × pass^k × cost-per-solved-task Pareto ship gate (`evaluateParetoGate`)
 */

/**
 * Deterministic 32-bit PRNG (Mulberry32) for reproducible bootstrap resampling.
 * @param {number} seed
 * @returns {() => number} Uniform float in [0, 1)
 */
export function mulberry32(seed = 42) {
  let a = (Number(seed) >>> 0) || 1;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Unbiased estimator of pass@k: 1 - C(n - c, k) / C(n, k).
 * Uses exact multiplicative ratio to avoid factorial overflow.
 * @param {number} n Total trials
 * @param {number} c Passing trials
 * @param {number} k Sample size (1 <= k <= n)
 * @returns {number|null}
 */
export function passAtK(n, c, k) {
  if (!Number.isInteger(n) || !Number.isInteger(c) || !Number.isInteger(k)) return null;
  if (n <= 0 || k <= 0 || k > n || c < 0 || c > n) return null;
  if (n - c < k) return 1;
  if (c === 0) return 0;
  let failProb = 1;
  for (let i = 0; i < k; i++) {
    failProb *= (n - c - i) / (n - i);
  }
  return Number(Math.max(0, Math.min(1, 1 - failProb)).toFixed(6));
}

/**
 * Consistency estimator pass^k = (c / n)^k (Sierra τ-bench).
 * @param {number} n Total trials
 * @param {number} c Passing trials
 * @param {number} k Consecutive trials
 * @returns {number|null}
 */
export function passPowerK(n, c, k) {
  if (!Number.isInteger(n) || !Number.isInteger(c) || !Number.isInteger(k)) return null;
  if (n <= 0 || k <= 0 || c < 0 || c > n) return null;
  return Number(Math.pow(c / n, k).toFixed(6));
}

/**
 * Empirical task-level pass^k: fraction of tasks where ALL first `k` trials passed.
 * @param {boolean[][]} taskTrialArrays
 * @param {number} k
 * @returns {number|null}
 */
export function empiricalPassPowerK(taskTrialArrays, k) {
  if (!Array.isArray(taskTrialArrays) || taskTrialArrays.length === 0 || !Number.isInteger(k) || k <= 0) {
    return null;
  }
  let eligible = 0;
  let allPass = 0;
  for (const trials of taskTrialArrays) {
    if (!Array.isArray(trials) || trials.length < k) continue;
    eligible += 1;
    let ok = true;
    for (let i = 0; i < k; i++) {
      if (!trials[i]) { ok = false; break; }
    }
    if (ok) allPass += 1;
  }
  return eligible > 0 ? Number((allPass / eligible).toFixed(6)) : null;
}

/**
 * Binary classification metrics including Cohen's kappa.
 * @param {{ tp: number, fp: number, fn: number, tn: number }} counts
 */
export function confusionMetrics({ tp = 0, fp = 0, fn = 0, tn = 0 }) {
  const total = tp + fp + fn + tn;
  const r = (x) => (x === null || !Number.isFinite(x) ? null : Number(x.toFixed(4)));
  const precision = (tp + fp) > 0 ? tp / (tp + fp) : null;
  const recall = (tp + fn) > 0 ? tp / (tp + fn) : null;
  const tpr = recall;
  const tnr = (tn + fp) > 0 ? tn / (tn + fp) : null;
  const fpr = (tn + fp) > 0 ? fp / (tn + fp) : null;
  const accuracy = total > 0 ? (tp + tn) / total : null;
  const f1 = (precision !== null && recall !== null && (precision + recall) > 0)
    ? (2 * precision * recall) / (precision + recall)
    : null;

  let kappa = null;
  if (total > 0) {
    const po = (tp + tn) / total;
    const pYesPred = (tp + fp) / total;
    const pYesTrue = (tp + fn) / total;
    const pNoPred = (tn + fn) / total;
    const pNoTrue = (tn + fp) / total;
    const pe = pYesPred * pYesTrue + pNoPred * pNoTrue;
    kappa = Math.abs(1 - pe) < 1e-12 ? (po === 1 ? 1 : 0) : (po - pe) / (1 - pe);
  }

  return {
    total,
    tp,
    fp,
    fn,
    tn,
    precision: r(precision),
    recall: r(recall),
    tpr: r(tpr),
    tnr: r(tnr),
    fpr: r(fpr),
    f1: r(f1),
    accuracy: r(accuracy),
    cohen_kappa: r(kappa),
  };
}

/**
 * ICML 2026 / Rogan-Gladen sensitivity-specificity judge bias correction:
 *   theta_corr = (p_obs + TNR - 1) / (TPR + TNR - 1)
 * @param {number} observedRate
 * @param {number} tpr
 * @param {number} tnr
 */
export function biasCorrectedRate(observedRate, tpr, tnr) {
  if (
    typeof observedRate !== "number" || !Number.isFinite(observedRate) ||
    typeof tpr !== "number" || !Number.isFinite(tpr) ||
    typeof tnr !== "number" || !Number.isFinite(tnr)
  ) {
    return { corrected: null, valid: false, warning: "non-finite inputs" };
  }
  const denom = tpr + tnr - 1;
  if (denom <= 1e-9) {
    return {
      corrected: null,
      valid: false,
      warning: `degenerate judge (TPR + TNR = ${(tpr + tnr).toFixed(4)} <= 1)`,
    };
  }
  const raw = (observedRate + tnr - 1) / denom;
  const clamped = Math.max(0, Math.min(1, raw));
  return {
    corrected: Number(clamped.toFixed(4)),
    raw: Number(raw.toFixed(4)),
    valid: true,
    warning: raw < 0 || raw > 1 ? "clamped to [0, 1]" : null,
  };
}

function logFactorial(n) {
  let acc = 0;
  for (let i = 2; i <= n; i++) acc += Math.log(i);
  return acc;
}

function binomialPmf(n, k, p = 0.5) {
  if (k < 0 || k > n) return 0;
  const logC = logFactorial(n) - logFactorial(k) - logFactorial(n - k);
  return Math.exp(logC + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

/**
 * Exact two-sided McNemar binomial test on paired discordant outcomes.
 * @param {number} n01 Count of pairs where A failed and B passed
 * @param {number} n10 Count of pairs where A passed and B failed
 */
export function mcnemarExact(n01, n10) {
  if (!Number.isInteger(n01) || !Number.isInteger(n10) || n01 < 0 || n10 < 0) {
    return { n01, n10, discordant: 0, p_value: null, significant_05: false };
  }
  const n = n01 + n10;
  if (n === 0) {
    return { n01: 0, n10: 0, discordant: 0, p_value: 1, significant_05: false };
  }
  const m = Math.min(n01, n10);
  let tail = 0;
  for (let i = 0; i <= m; i++) {
    tail += binomialPmf(n, i, 0.5);
  }
  const p = Math.min(1, 2 * tail);
  return {
    n01,
    n10,
    discordant: n,
    p_value: Number(p.toFixed(6)),
    significant_05: p < 0.05,
  };
}

/**
 * Paired cluster bootstrap confidence interval for continuous deltas (B - A).
 * Resamples whole clusters (e.g., task_id) with replacement to preserve intra-task correlation.
 *
 * Each cluster entry may be:
 *   { cluster_id: string, deltas: number[] }
 * or
 *   { cluster_id: string, a: number, b: number }
 *
 * @param {Array<object>} clusters
 * @param {{ iterations?: number, alpha?: number, seed?: number }} [opts]
 */
export function pairedClusterBootstrapCI(clusters, opts = {}) {
  const iterations = Number.isInteger(opts.iterations) && opts.iterations > 0 ? opts.iterations : 10_000;
  const alpha = typeof opts.alpha === "number" && opts.alpha > 0 && opts.alpha < 1 ? opts.alpha : 0.05;
  const seed = opts.seed ?? 42;

  const normalized = [];
  for (const c of Array.isArray(clusters) ? clusters : []) {
    if (!c || typeof c !== "object") continue;
    let deltas;
    if (Array.isArray(c.deltas)) {
      deltas = c.deltas.filter((v) => typeof v === "number" && Number.isFinite(v));
    } else if (typeof c.a === "number" && typeof c.b === "number" && Number.isFinite(c.a) && Number.isFinite(c.b)) {
      deltas = [c.b - c.a];
    } else {
      continue;
    }
    if (deltas.length === 0) continue;
    const mean = deltas.reduce((s, v) => s + v, 0) / deltas.length;
    normalized.push({ cluster_id: c.cluster_id ?? String(normalized.length), mean, count: deltas.length });
  }

  const m = normalized.length;
  if (m === 0) {
    return { n_clusters: 0, delta_mean: null, ci_low: null, ci_high: null, se: null, significant: false };
  }

  const observed = normalized.reduce((s, c) => s + c.mean, 0) / m;
  if (m === 1) {
    const r = Number(observed.toFixed(6));
    return { n_clusters: 1, delta_mean: r, ci_low: r, ci_high: r, se: 0, significant: false };
  }

  const rng = mulberry32(seed);
  const samples = new Array(iterations);
  for (let it = 0; it < iterations; it++) {
    let sum = 0;
    for (let j = 0; j < m; j++) {
      const idx = Math.floor(rng() * m);
      sum += normalized[idx].mean;
    }
    samples[it] = sum / m;
  }
  samples.sort((a, b) => a - b);

  const loIdx = Math.max(0, Math.floor((alpha / 2) * iterations));
  const hiIdx = Math.min(iterations - 1, Math.floor((1 - alpha / 2) * iterations));
  const ciLow = samples[loIdx];
  const ciHigh = samples[hiIdx];
  const meanBoot = samples.reduce((s, v) => s + v, 0) / iterations;
  const variance = samples.reduce((s, v) => s + (v - meanBoot) ** 2, 0) / Math.max(1, iterations - 1);
  const se = Math.sqrt(variance);
  const significant = ciLow > 0 || ciHigh < 0;

  return {
    n_clusters: m,
    delta_mean: Number(observed.toFixed(6)),
    ci_low: Number(ciLow.toFixed(6)),
    ci_high: Number(ciHigh.toFixed(6)),
    se: Number(se.toFixed(6)),
    significant,
  };
}

/**
 * Joint quality × pass^k × cost-per-solved-task Pareto ship gate.
 *
 * @param {{ pass1: number, pass_power_k: number, cost_per_solved: number|null, slp_violations?: number }} armA
 * @param {{ pass1: number, pass_power_k: number, cost_per_solved: number|null, slp_violations?: number }} armB
 * @param {{ mcnemar?: { p_value: number|null, n01: number, n10: number }, cost_ci?: { ci_low: number|null, ci_high: number|null, delta_mean: number|null }, qualityTolerance?: number }} [opts]
 * @returns {{ decision: "SHIP"|"HOLD"|"REJECT", checks: Array<object>, reasons: string[] }}
 */
export function evaluateParetoGate(armA, armB, opts = {}) {
  const tol = typeof opts.qualityTolerance === "number" ? opts.qualityTolerance : 0.02;
  const checks = [];
  const reasons = [];

  const slpOk = (armB?.slp_violations ?? 0) === 0;
  checks.push({ name: "zero_slp_violations", pass: slpOk, observed: armB?.slp_violations ?? 0 });
  if (!slpOk) reasons.push(`SLP safety regression: ${armB.slp_violations} violation(s)`);

  const deltaPass1 = (armB?.pass1 ?? 0) - (armA?.pass1 ?? 0);
  const mcnemarWorse = Boolean(opts.mcnemar?.significant_05 && (opts.mcnemar.n10 > opts.mcnemar.n01));
  const qualityNonInferior = deltaPass1 >= -tol && !mcnemarWorse;
  checks.push({
    name: "quality_non_inferior",
    pass: qualityNonInferior,
    delta_pass1: Number(deltaPass1.toFixed(4)),
    mcnemar_worse: mcnemarWorse,
  });
  if (!qualityNonInferior) {
    reasons.push(`Quality degraded: delta_pass1=${deltaPass1.toFixed(4)} (mcnemar_worse=${mcnemarWorse})`);
  }

  const deltaPassPow = (armB?.pass_power_k ?? 0) - (armA?.pass_power_k ?? 0);
  const consistencyNonInferior = deltaPassPow >= -tol;
  checks.push({
    name: "consistency_non_inferior",
    pass: consistencyNonInferior,
    delta_pass_power_k: Number(deltaPassPow.toFixed(4)),
  });
  if (!consistencyNonInferior) {
    reasons.push(`Consistency (pass^k) degraded: delta=${deltaPassPow.toFixed(4)}`);
  }

  const costReducedSig = Boolean(opts.cost_ci && typeof opts.cost_ci.ci_high === "number" && opts.cost_ci.ci_high < 0);
  const qualityImprovedSig = Boolean(opts.mcnemar?.significant_05 && (opts.mcnemar.n01 > opts.mcnemar.n10));
  const costNotWorse = !opts.cost_ci || typeof opts.cost_ci.ci_low !== "number" || opts.cost_ci.ci_low <= 0;
  const paretoWin = costReducedSig || (qualityImprovedSig && costNotWorse);
  checks.push({
    name: "pareto_improvement",
    pass: paretoWin,
    cost_reduced_sig: costReducedSig,
    quality_improved_sig: qualityImprovedSig,
    cost_not_worse: costNotWorse,
  });

  if (!slpOk || !qualityNonInferior || !consistencyNonInferior) {
    return { decision: "REJECT", checks, reasons };
  }
  if (paretoWin) {
    return {
      decision: "SHIP",
      checks,
      reasons: [costReducedSig ? "Statistically significant cost reduction with non-inferior quality" : "Statistically significant quality improvement without cost regression"],
    };
  }
  return {
    decision: "HOLD",
    checks,
    reasons: ["Non-inferior on quality & safety, but no statistically significant cost or quality win yet (increase trials or refine variant)"],
  };
}
