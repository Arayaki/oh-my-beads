#!/usr/bin/env node

/**
 * Paired A/B Statistical Regression Runner for oh-my-beads.
 *
 * Aligns paired `(task_id, trial_idx)` records between Baseline (Arm A) and
 * Candidate (Arm B), runs exact McNemar's test (binary pass/fail), paired
 * cluster bootstrap 95% CIs (cost, latency, cache hit ratio), and evaluates
 * the joint `quality × pass^k × cost-per-solved-task` Pareto ship gate.
 *
 * Modes:
 *   --mode dry-run                                 ($0 deterministic self-check)
 *   --mode compare --arm-a <a.jsonl> --arm-b <b.jsonl> [--seed 42] [--json]
 */

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import {
  empiricalPassPowerK,
  evaluateParetoGate,
  mcnemarExact,
  pairedClusterBootstrapCI,
} from "./eval-stats.mjs";

function keyOf(r) {
  return `${r.task_id}::${r.trial_idx}`;
}

/**
 * Compare two arrays of paired trial records (Arm A vs Arm B).
 * Each record: `{ task_id, trial_idx, pass, cost_usd?, wall_clock_ms?, cache_hit_ratio?, slp_violations? }`
 * @param {object[]} armARecords
 * @param {object[]} armBRecords
 * @param {{ seed?: number, iterations?: number }} [opts]
 */
export function comparePairedArms(armARecords, armBRecords, opts = {}) {
  const seed = opts.seed ?? 42;
  const iterations = opts.iterations ?? 10_000;

  const mapA = new Map(armARecords.map((r) => [keyOf(r), r]));
  const mapB = new Map(armBRecords.map((r) => [keyOf(r), r]));
  const pairedKeys = [...mapA.keys()].filter((k) => mapB.has(k)).sort();

  let n00 = 0, n01 = 0, n10 = 0, n11 = 0;
  let slpA = 0, slpB = 0;
  const byTaskA = new Map();
  const byTaskB = new Map();
  const costClusters = new Map();
  const latencyClusters = new Map();
  const cacheClusters = new Map();

  let costSumA = 0, costSumB = 0;
  let passA = 0, passB = 0;

  for (const k of pairedKeys) {
    const a = mapA.get(k);
    const b = mapB.get(k);
    const okA = Boolean(a.pass);
    const okB = Boolean(b.pass);
    if (okA) passA += 1;
    if (okB) passB += 1;
    if (okA && okB) n11 += 1;
    else if (!okA && okB) n01 += 1;
    else if (okA && !okB) n10 += 1;
    else n00 += 1;

    slpA += Number(a.slp_violations) || 0;
    slpB += Number(b.slp_violations) || 0;

    if (!byTaskA.has(a.task_id)) byTaskA.set(a.task_id, []);
    if (!byTaskB.has(b.task_id)) byTaskB.set(b.task_id, []);
    byTaskA.get(a.task_id).push(okA);
    byTaskB.get(b.task_id).push(okB);

    if (typeof a.cost_usd === "number" && typeof b.cost_usd === "number") {
      costSumA += a.cost_usd;
      costSumB += b.cost_usd;
      if (!costClusters.has(a.task_id)) costClusters.set(a.task_id, []);
      costClusters.get(a.task_id).push(b.cost_usd - a.cost_usd);
    }
    if (typeof a.wall_clock_ms === "number" && typeof b.wall_clock_ms === "number") {
      if (!latencyClusters.has(a.task_id)) latencyClusters.set(a.task_id, []);
      latencyClusters.get(a.task_id).push(b.wall_clock_ms - a.wall_clock_ms);
    }
    if (typeof a.cache_hit_ratio === "number" && typeof b.cache_hit_ratio === "number") {
      if (!cacheClusters.has(a.task_id)) cacheClusters.set(a.task_id, []);
      cacheClusters.get(a.task_id).push(b.cache_hit_ratio - a.cache_hit_ratio);
    }
  }

  const maxK = Math.max(1, ...[...byTaskA.values()].map((arr) => arr.length));
  const nPairs = pairedKeys.length;
  const pass1A = nPairs > 0 ? Number((passA / nPairs).toFixed(4)) : 0;
  const pass1B = nPairs > 0 ? Number((passB / nPairs).toFixed(4)) : 0;
  const passPowA = empiricalPassPowerK([...byTaskA.values()], maxK) ?? pass1A;
  const passPowB = empiricalPassPowerK([...byTaskB.values()], maxK) ?? pass1B;

  const costPerSolvedA = passA > 0 ? Number((costSumA / passA).toFixed(6)) : null;
  const costPerSolvedB = passB > 0 ? Number((costSumB / passB).toFixed(6)) : null;

  const mcnemar = mcnemarExact(n01, n10);
  const toClusterArr = (m) => [...m.entries()].map(([cluster_id, deltas]) => ({ cluster_id, deltas }));
  const costCI = pairedClusterBootstrapCI(toClusterArr(costClusters), { iterations, seed });
  const latencyCI = pairedClusterBootstrapCI(toClusterArr(latencyClusters), { iterations, seed: seed + 1 });
  const cacheCI = pairedClusterBootstrapCI(toClusterArr(cacheClusters), { iterations, seed: seed + 2 });

  const armASummary = { pass1: pass1A, pass_power_k: passPowA, cost_per_solved: costPerSolvedA, slp_violations: slpA };
  const armBSummary = { pass1: pass1B, pass_power_k: passPowB, cost_per_solved: costPerSolvedB, slp_violations: slpB };
  const pareto = evaluateParetoGate(armASummary, armBSummary, { mcnemar, cost_ci: costCI });

  return {
    paired_trials: nPairs,
    tasks: byTaskA.size,
    trials_per_task: maxK,
    contingency: { both_pass: n11, a_fail_b_pass: n01, a_pass_b_fail: n10, both_fail: n00 },
    arm_a: armASummary,
    arm_b: armBSummary,
    mcnemar,
    bootstrap_ci_95: {
      delta_cost_usd: costCI,
      delta_wall_clock_ms: latencyCI,
      delta_cache_hit_ratio: cacheCI,
    },
    pareto_gate: pareto,
  };
}

export function runAbDryRun() {
  // Synthetic 10-task × 3-trial paired matrix where Arm B preserves quality & cuts cost by ~32%
  const armA = [];
  const armB = [];
  for (let t = 1; t <= 10; t++) {
    for (let k = 1; k <= 3; k++) {
      const taskId = `BH-${String(t).padStart(2, "0")}`;
      const basePass = !(t === 10 && k === 3);
      armA.push({
        task_id: taskId,
        trial_idx: k,
        pass: basePass,
        cost_usd: 0.42 + t * 0.01 + k * 0.005,
        wall_clock_ms: 48_000 + t * 800,
        cache_hit_ratio: 0.62,
        slp_violations: 0,
      });
      armB.push({
        task_id: taskId,
        trial_idx: k,
        pass: basePass,
        cost_usd: 0.28 + t * 0.007 + k * 0.003,
        wall_clock_ms: 33_000 + t * 600,
        cache_hit_ratio: 0.81,
        slp_violations: 0,
      });
    }
  }
  return comparePairedArms(armA, armB, { seed: 42, iterations: 2000 });
}

function formatAbMarkdown(res) {
  return [
    `# OMB Paired A/B Statistical Report`,
    `Decision: **${res.pareto_gate.decision}** | Tasks: ${res.tasks} × ${res.trials_per_task} trials (${res.paired_trials} pairs)\n`,
    `| Metric | Arm A | Arm B | Delta / CI (95%) |`,
    `|---|---:|---:|---|`,
    `| pass@1 | ${res.arm_a.pass1} | ${res.arm_b.pass1} | McNemar p=${res.mcnemar.p_value} (n01=${res.mcnemar.n01}, n10=${res.mcnemar.n10}) |`,
    `| pass^${res.trials_per_task} | ${res.arm_a.pass_power_k} | ${res.arm_b.pass_power_k} | Δ=${(res.arm_b.pass_power_k - res.arm_a.pass_power_k).toFixed(4)} |`,
    `| Cost / Solved Task (USD) | ${res.arm_a.cost_per_solved ?? "n/a"} | ${res.arm_b.cost_per_solved ?? "n/a"} | Δ=${res.bootstrap_ci_95.delta_cost_usd.delta_mean} [${res.bootstrap_ci_95.delta_cost_usd.ci_low}, ${res.bootstrap_ci_95.delta_cost_usd.ci_high}] |`,
    `| Wall Clock (ms) | — | — | Δ=${res.bootstrap_ci_95.delta_wall_clock_ms.delta_mean} [${res.bootstrap_ci_95.delta_wall_clock_ms.ci_low}, ${res.bootstrap_ci_95.delta_wall_clock_ms.ci_high}] |`,
    `| Cache Hit Ratio | — | — | Δ=${res.bootstrap_ci_95.delta_cache_hit_ratio.delta_mean} [${res.bootstrap_ci_95.delta_cache_hit_ratio.ci_low}, ${res.bootstrap_ci_95.delta_cache_hit_ratio.ci_high}] |`,
    `| SLP Violations | ${res.arm_a.slp_violations} | ${res.arm_b.slp_violations} | Must be 0 |`,
    ``,
    `Reasons: ${res.pareto_gate.reasons.join("; ")}`,
  ].join("\n");
}

function parseCli(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) { out[k] = next; i += 1; }
      else out[k] = true;
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseCli(process.argv.slice(2));
  const mode = args.mode || "dry-run";
  let res;
  if (mode === "dry-run") {
    res = runAbDryRun();
  } else if (mode === "compare") {
    if (!args["arm-a"] || !args["arm-b"]) {
      console.error("Usage: node scripts/eval/eval-ab.mjs --mode compare --arm-a <a.jsonl> --arm-b <b.jsonl>");
      process.exit(1);
    }
    const readJsonl = (p) => readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
    res = comparePairedArms(readJsonl(args["arm-a"]), readJsonl(args["arm-b"]), {
      seed: args.seed ? parseInt(args.seed, 10) : 42,
    });
  } else {
    console.error(`Unknown mode: ${mode}. Use --mode dry-run | compare`);
    process.exit(1);
  }

  if (args.json) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  else console.log(formatAbMarkdown(res));
  process.exit(res.pareto_gate.decision === "REJECT" ? 1 : 0);
}
