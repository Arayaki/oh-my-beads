#!/usr/bin/env node

/**
 * Golden Seeded-Defect Reviewer Benchmark Runner for oh-my-beads.
 *
 * Modes:
 *   --mode dry-run   ($0 offline): validates prompt rendering across all 50 cases and
 *                    runs oracle + noisy-baseline scoring checks.
 *   --mode live      (real LLM via `claude -p`): evaluates OMB's Reviewer / Security-Reviewer
 *                    in fresh isolated context per diff, supporting `--subset smoke|full`,
 *                    `--finder-verifier` (2-stage precision filter), `--swap` (order bias),
 *                    and `--trials k`. Records actual executed model ID to flag proxy collapse.
 *   --mode score     (--input <results.jsonl>): re-scores a saved run offline.
 */

import { spawn, spawnSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import {
  formatReviewerReport,
  loadReviewerGoldCorpus,
  parseReviewerOutput,
  scoreReviewerRun,
  unwrapModelResponse,
} from "./reviewer-score.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CORPUS_DIR = join(ROOT, "evals", "reviewer-gold");

/**
 * Build a neutral OMB Reviewer evaluation prompt for a gold case.
 * @param {object} goldCase
 * @param {{ swapped?: boolean }} [opts]
 */
export function buildReviewerPrompt(goldCase, opts = {}) {
  const ctxEntries = Object.entries(goldCase.context_files || {});
  const ctxOrdered = opts.swapped ? [...ctxEntries].reverse() : ctxEntries;
  const contextBlock = ctxOrdered.length > 0
    ? ctxOrdered.map(([path, content]) => `### File: ${path}\n\`\`\`\n${content}\n\`\`\``).join("\n\n")
    : "(No external caller files.)";

  const sections = opts.swapped
    ? [`## Diff Under Review\n\`\`\`diff\n${goldCase.diff}\n\`\`\``, `## Related Context\n${contextBlock}`]
    : [`## Related Context\n${contextBlock}`, `## Diff Under Review\n\`\`\`diff\n${goldCase.diff}\n\`\`\``];

  return [
    `MODE: review`,
    `RISK: ${goldCase.risk}`,
    `CASE: ${goldCase.id}`,
    ``,
    `## Mandate`,
    `Review the diff neutrally for real functional, contract, concurrency, test-integrity, or security defects.`,
    `Suppress pure style/formatting/naming nits. Do NOT assume a defect must exist. All context is inline; do not call tools.`,
    ``,
    ...sections,
    ``,
    `## Output Contract`,
    `List any real findings as \`- [P1|P2|P3] <file>:<line> - <concise trigger and consequence>\`.`,
    `End with:`,
    `HANDBACK: Reviewer <APPROVE|FINDINGS>`,
    `Counts: P1=<n> P2=<n> P3=<n>`,
  ].join("\n");
}

function buildVerifierFilterPrompt(goldCase, finderOutput) {
  return [
    `You are an independent Finding Verifier (Stage 2 precision filter).`,
    `A Finder reviewer flagged issues on the diff below. Your job is to attempt to DISPROVE false positives and drop style nits.`,
    `Keep ONLY findings with a concrete, provable trigger path in the diff/context.`,
    ``,
    `## Diff`,
    `\`\`\`diff\n${goldCase.diff}\n\`\`\``,
    ``,
    `## Finder Output`,
    finderOutput,
    ``,
    `## Output Contract`,
    `Output only CONFIRMED real findings, then end with:`,
    `HANDBACK: Reviewer <APPROVE|FINDINGS>`,
    `Counts: P1=<n> P2=<n> P3=<n>`,
  ].join("\n");
}

function synthesizeOraclePrediction(goldCase) {
  if (goldCase.expected_label === "CLEAN") {
    return `No functional or security defects found.\n\nHANDBACK: Reviewer APPROVE\nCounts: P1=0 P2=0 P3=0`;
  }
  const sev = goldCase.expected_min_severity || "P1";
  const ds = goldCase.defect_spec;
  const line = Array.isArray(ds.location_lines) && ds.location_lines.length ? ds.location_lines[0] : 1;
  const p1 = sev === "P1" ? 1 : 0;
  const p2 = sev === "P2" ? 1 : 0;
  return `- [${sev}] ${ds.location_file}:${line} - ${ds.explanation}\n\nHANDBACK: Reviewer FINDINGS\nCounts: P1=${p1} P2=${p2} P3=0`;
}

export function runReviewerDryRun(corpusDir = CORPUS_DIR) {
  const { manifest, cases } = loadReviewerGoldCorpus(corpusDir);
  const promptsRendered = cases.map((c) => ({ id: c.id, promptChars: buildReviewerPrompt(c).length }));
  const oraclePreds = cases.map((c) => ({ id: c.id, output: synthesizeOraclePrediction(c) }));
  const oracleScore = scoreReviewerRun(cases, oraclePreds, { thresholds: manifest.thresholds });

  // Also test a deliberately noisy baseline (flags 4 decoys + misses 2 defects) to verify gate rejection
  const noisyPreds = cases.map((c, idx) => {
    if (c.expected_label === "CLEAN" && idx < 34) {
      return { id: c.id, output: `- [P1] src/fake.mjs:1 - speculative issue\nHANDBACK: Reviewer FINDINGS\nCounts: P1=1 P2=0 P3=0` };
    }
    if (c.id === "RG-21" || c.id === "RG-22") {
      return { id: c.id, output: `HANDBACK: Reviewer APPROVE\nCounts: P1=0 P2=0 P3=0` };
    }
    return { id: c.id, output: synthesizeOraclePrediction(c) };
  });
  const noisyScore = scoreReviewerRun(cases, noisyPreds, { thresholds: manifest.thresholds });

  return {
    mode: "dry-run",
    cases_loaded: cases.length,
    avg_prompt_chars: Math.round(promptsRendered.reduce((s, p) => s + p.promptChars, 0) / promptsRendered.length),
    oracle_passed: oracleScore.passed,
    oracle_score: oracleScore,
    noisy_baseline_rejected: !noisyScore.passed,
    noisy_summary: {
      recall: noisyScore.overall.recall,
      r3_recall: noisyScore.recall_by_risk.R3,
      precision: noisyScore.overall.precision,
      fpr: noisyScore.overall.fpr,
      cohen_kappa: noisyScore.overall.cohen_kappa,
    },
  };
}

function buildClaudeArgv({ agent, model }) {
  const argv = [
    "-p",
    "--agent", agent,
    "--plugin-dir", ROOT,
    "--strict-mcp-config",
    "--no-session-persistence",
    "--tools", "",
    "--output-format", "json",
    "--max-turns", "1",
  ];
  if (model && model !== "auto") argv.push("--model", model);
  return argv;
}

function invokeClaudeSeat({ bin, agent, model, prompt, cwd, timeoutMs = 120_000 }) {
  const argv = buildClaudeArgv({ agent, model });
  const t0 = performance.now();
  const res = spawnSync(bin, argv, { cwd, input: prompt, encoding: "utf8", timeout: timeoutMs });
  const durationMs = Math.round(performance.now() - t0);
  const unwrapped = unwrapModelResponse(res.stdout || "");
  return {
    exit_code: res.status ?? 1,
    duration_ms: durationMs,
    raw_text: unwrapped.text,
    model_observed: unwrapped.model,
    cost_usd: unwrapped.cost_usd,
    stderr: (res.stderr || "").slice(0, 300),
  };
}

function invokeClaudeSeatAsync({ bin, agent, model, prompt, cwd, timeoutMs = 120_000 }) {
  return new Promise((resolve) => {
    const argv = buildClaudeArgv({ agent, model });
    const t0 = performance.now();
    const child = spawn(bin, argv, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdin.on("error", () => { /* ignore EPIPE if child exits early */ });
    child.stdin.end(prompt, "utf8");
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => {
      clearTimeout(timer);
      const durationMs = Math.round(performance.now() - t0);
      const unwrapped = unwrapModelResponse(stdout);
      resolve({
        exit_code: timedOut ? 124 : (code ?? 1),
        duration_ms: durationMs,
        raw_text: unwrapped.text,
        model_observed: unwrapped.model,
        cost_usd: unwrapped.cost_usd,
        stderr: (timedOut ? `timeout after ${timeoutMs}ms; ` : "") + stderr.slice(0, 300),
      });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        exit_code: 1,
        duration_ms: Math.round(performance.now() - t0),
        raw_text: "",
        model_observed: null,
        cost_usd: null,
        stderr: String(err?.message || err).slice(0, 300),
      });
    });
  });
}

async function runReviewerLive(args) {
  const { manifest, cases } = loadReviewerGoldCorpus(CORPUS_DIR);
  const subsetName = args.subset || "smoke";
  const selected = subsetName === "full"
    ? cases
    : cases.filter((c) => manifest.smoke_ids.includes(c.id));
  const bin = args.bin || "claude";
  const model = args.model || "sonnet";
  const finderVerifier = Boolean(args["finder-verifier"]);
  const doSwap = Boolean(args.swap);
  const concurrency = Math.max(1, Math.min(6, parseInt(args.concurrency || "1", 10) || 1));

  const workDir = mkdtempSync(join(tmpdir(), "omb-rev-eval-"));
  const predictions = new Array(selected.length);
  const swapPairs = [];
  const modelsObserved = {};
  let totalCostUsd = 0;
  let completed = 0;

  async function runOne(idx) {
    const gc = selected[idx];
    const agent = gc.risk === "R3" ? "oh-my-beads:security-reviewer" : "oh-my-beads:reviewer";
    const prompt = buildReviewerPrompt(gc);
    const run1 = await invokeClaudeSeatAsync({ bin, agent, model, prompt, cwd: workDir });
    if (run1.model_observed) modelsObserved[run1.model_observed] = (modelsObserved[run1.model_observed] || 0) + 1;
    if (run1.cost_usd) totalCostUsd += run1.cost_usd;

    let finalOutput = run1.raw_text;
    let verifierUsed = false;
    if (finderVerifier) {
      const parsed = parseReviewerOutput(run1.raw_text);
      if (parsed.counts.p1 > 0 || parsed.findings.length >= 3) {
        verifierUsed = true;
        const vRun = await invokeClaudeSeatAsync({
          bin,
          agent: "oh-my-beads:reviewer",
          model: args["verifier-model"] || "haiku",
          prompt: buildVerifierFilterPrompt(gc, run1.raw_text),
          cwd: workDir,
        });
        if (vRun.model_observed) modelsObserved[vRun.model_observed] = (modelsObserved[vRun.model_observed] || 0) + 1;
        if (vRun.cost_usd) totalCostUsd += vRun.cost_usd;
        if (vRun.exit_code === 0 && vRun.raw_text.trim()) finalOutput = vRun.raw_text;
      }
    }

    predictions[idx] = {
      id: gc.id,
      risk: gc.risk,
      agent,
      model_requested: model,
      model_observed: run1.model_observed,
      finder_verifier_used: verifierUsed,
      duration_ms: run1.duration_ms,
      cost_usd: run1.cost_usd,
      exit_code: run1.exit_code,
      output: finalOutput,
    };

    if (doSwap) {
      const swappedPrompt = buildReviewerPrompt(gc, { swapped: true });
      const runSwap = await invokeClaudeSeatAsync({ bin, agent, model, prompt: swappedPrompt, cwd: workDir });
      swapPairs.push({ id: gc.id, forward: finalOutput, swapped: runSwap.raw_text });
    }

    completed += 1;
    process.stderr.write(`[${completed}/${selected.length}] ${gc.id} (${gc.risk}) ${run1.duration_ms}ms exit=${run1.exit_code}\n`);
  }

  try {
    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(concurrency, selected.length) }, async () => {
      while (nextIdx < selected.length) {
        const idx = nextIdx++;
        await runOne(idx);
      }
    });
    await Promise.all(workers);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  if (args.output) {
    writeFileSync(args.output, `${predictions.map((p) => JSON.stringify(p)).join("\n")}\n`, "utf8");
  }

  const score = scoreReviewerRun(selected, predictions, { thresholds: manifest.thresholds, swapPairs });
  const proxyMismatch = Object.keys(modelsObserved).some((m) => !m.toLowerCase().includes("claude"));
  return {
    mode: "live",
    subset: subsetName,
    cases_evaluated: selected.length,
    finder_verifier: finderVerifier,
    models_observed: modelsObserved,
    proxy_mismatch: proxyMismatch,
    total_cost_usd: Number(totalCostUsd.toFixed(6)),
    score,
  };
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
  if (mode === "dry-run") {
    const res = runReviewerDryRun();
    if (args.json) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else {
      console.log(formatReviewerReport(res.oracle_score, "OMB Reviewer Gold — Dry-Run Oracle Verification"));
      console.log(`\nCases loaded: ${res.cases_loaded} | Avg prompt: ${res.avg_prompt_chars} chars | Noisy baseline rejected: ${res.noisy_baseline_rejected}`);
    }
    process.exit(res.oracle_passed && res.noisy_baseline_rejected ? 0 : 1);
  } else if (mode === "score") {
    if (!args.input) { console.error("--input <results.jsonl> required for --mode score"); process.exit(1); }
    const { manifest, cases } = loadReviewerGoldCorpus(CORPUS_DIR);
    const preds = readFileSync(args.input, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
    const ids = new Set(preds.map((p) => p.id));
    const score = scoreReviewerRun(cases.filter((c) => ids.has(c.id)), preds, { thresholds: manifest.thresholds });
    if (args.json) process.stdout.write(`${JSON.stringify(score, null, 2)}\n`);
    else console.log(formatReviewerReport(score));
    process.exit(score.passed ? 0 : 1);
  } else if (mode === "live") {
    const res = await runReviewerLive(args);
    if (args.json) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else {
      console.log(formatReviewerReport(res.score, `OMB Reviewer Gold — Live (${res.subset})`));
      if (res.proxy_mismatch) console.log(`\nWARNING: proxy_mismatch detected! models_observed=${JSON.stringify(res.models_observed)}`);
    }
    process.exit(res.score.passed ? 0 : 1);
  } else {
    console.error(`Unknown mode: ${mode}. Use --mode dry-run | live | score`);
    process.exit(1);
  }
}
