#!/usr/bin/env node

/**
 * Deterministic Hook Cold-Start Latency Micro-Benchmark for oh-my-beads.
 *
 * Measures p50 / p95 / p99 / max latency for core hooks via `run.cjs` vs direct
 * single-Node invocation, plus `beads-fence.py --probe` when available.
 *
 * Usage:
 *   node scripts/eval/bench-hooks.mjs [--runs 10] [--warmup 2] [--json]
 */

import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { computePercentiles } from "../telemetry.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function runHookBench({ runs = 10, warmup = 2 } = {}) {
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT };
  const cases = [
    {
      name: "keyword-detector",
      script: "scripts/keyword-detector.mjs",
      input: JSON.stringify({ prompt: "explain how this module works", cwd: ROOT }),
    },
    {
      name: "skill-injector",
      script: "scripts/skill-injector.mjs",
      input: JSON.stringify({ prompt: "explain how this module works", cwd: ROOT }),
    },
    {
      name: "session-start",
      script: "scripts/session-start.mjs",
      input: JSON.stringify({ source: "startup", cwd: ROOT }),
    },
    {
      name: "pre-tool-enforcer",
      script: "scripts/pre-tool-enforcer.mjs",
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "echo hi" }, cwd: ROOT }),
    },
    {
      name: "post-tool-verifier",
      script: "scripts/post-tool-verifier.mjs",
      input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: "README.md" }, cwd: ROOT }),
    },
  ];

  const timeCmd = (bin, args, input) => {
    const samples = [];
    for (let i = 0; i < warmup + runs; i++) {
      const t0 = performance.now();
      spawnSync(bin, args, { input, encoding: "utf8", env, cwd: ROOT });
      const dt = performance.now() - t0;
      if (i >= warmup) samples.push(dt);
    }
    return computePercentiles(samples);
  };

  const results = [];
  for (const c of cases) {
    const viaRunCjs = timeCmd(process.execPath, ["scripts/run.cjs", c.script], c.input);
    const direct = timeCmd(process.execPath, [c.script], c.input);
    const overheadMs = Number((viaRunCjs.p50 - direct.p50).toFixed(2));
    const overheadPct = direct.p50 > 0 ? Number(((overheadMs / direct.p50) * 100).toFixed(1)) : 0;
    results.push({
      hook: c.name,
      run_cjs: viaRunCjs,
      direct,
      run_cjs_overhead_ms: overheadMs,
      run_cjs_overhead_pct: overheadPct,
      sota_p50_lt_10ms: viaRunCjs.p50 < 10,
      sota_p95_lt_50ms: viaRunCjs.p95 < 50,
    });
  }

  let fenceProbe = null;
  const fencePy = join(ROOT, "scripts", "beads-fence.py");
  if (process.platform === "linux" && existsSync(fencePy)) {
    const check = spawnSync("python3", ["--version"], { encoding: "utf8" });
    if (check.status === 0) {
      fenceProbe = timeCmd("python3", [fencePy, "--probe"], undefined);
    }
  }

  return {
    node_version: process.version,
    platform: process.platform,
    runs,
    warmup,
    sota_budget_ms: { p50: 10, p95: 50 },
    hooks: results,
    fence_probe: fenceProbe,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const asJson = argv.includes("--json");
  const runsIdx = argv.indexOf("--runs");
  const runs = runsIdx >= 0 ? Math.max(1, parseInt(argv[runsIdx + 1], 10) || 10) : 10;
  const warmupIdx = argv.indexOf("--warmup");
  const warmup = warmupIdx >= 0 ? Math.max(0, parseInt(argv[warmupIdx + 1], 10) || 2) : 2;

  const report = runHookBench({ runs, warmup });
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(`# OMB Hook Latency Benchmark (Node ${report.node_version}, ${report.platform}, runs=${runs})\n`);
    console.log(`| Hook | run.cjs p50 (ms) | run.cjs p95 (ms) | direct p50 (ms) | run.cjs overhead | SOTA p95 < 50ms |`);
    console.log(`|---|---:|---:|---:|---:|:---:|`);
    for (const h of report.hooks) {
      console.log(`| ${h.hook} | ${h.run_cjs.p50} | ${h.run_cjs.p95} | ${h.direct.p50} | +${h.run_cjs_overhead_ms}ms (+${h.run_cjs_overhead_pct}%) | ${h.sota_p95_lt_50ms ? "PASS" : "FAIL"} |`);
    }
    if (report.fence_probe) {
      console.log(`\n- \`beads-fence.py --probe\`: p50=${report.fence_probe.p50}ms, p95=${report.fence_probe.p95}ms, max=${report.fence_probe.max}ms`);
    }
  }
}
