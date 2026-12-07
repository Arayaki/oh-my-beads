#!/usr/bin/env node

/**
 * Pure calibrated scorer for the 50-case Reviewer Gold benchmark.
 *
 * Parses OMB Reviewer handback outputs (`HANDBACK: Reviewer APPROVE|FINDINGS`,
 * `Counts: P1=.. P2=.. P3=..`, finding blocks), grades defect localization &
 * false positives (separating Hard Rejects vs Soft Style Nits), and computes
 * Recall (overall + R1/R2/R3), Precision, FPR, Cohen's kappa, and ICML 2026
 * sensitivity/specificity bias-corrected rates.
 */

import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { biasCorrectedRate, confusionMetrics } from "./eval-stats.mjs";

const DEFAULT_THRESHOLDS = Object.freeze({
  overall_recall: 0.85,
  r3_recall: 0.95,
  precision: 0.85,
  fpr_max: 0.15,
  cohen_kappa: 0.75,
  tpr_min: 0.85,
  tnr_min: 0.85,
});

/**
 * Unwrap Claude Code `--output-format json` envelopes if present, returning raw text
 * and optional observed model / cost metadata.
 * @param {string|object} raw
 */
export function unwrapModelResponse(raw) {
  if (raw && typeof raw === "object") {
    const text = typeof raw.result === "string"
      ? raw.result
      : (typeof raw.text === "string" ? raw.text : JSON.stringify(raw));
    return {
      text,
      model: raw.model || raw.modelUsage && Object.keys(raw.modelUsage)[0] || null,
      cost_usd: typeof raw.total_cost_usd === "number" ? raw.total_cost_usd : null,
    };
  }
  const str = String(raw ?? "");
  const trimmed = str.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && ("result" in parsed || "type" in parsed)) {
        return unwrapModelResponse(parsed);
      }
    } catch { /* fall through to line scan */ }
  }
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && ("result" in parsed || "type" in parsed)) {
        return unwrapModelResponse(parsed);
      }
    } catch { /* ignore non-envelope lines */ }
  }
  return { text: str, model: null, cost_usd: null };
}

/**
 * Parse OMB Reviewer text output into structured verdict, counts, and findings.
 * @param {string|object} rawOutput
 */
export function parseReviewerOutput(rawOutput) {
  const { text, model, cost_usd } = unwrapModelResponse(rawOutput);
  const hbMatch = [...text.matchAll(/HANDBACK:\s*Reviewer\s+(APPROVE|FINDINGS|BLOCKED)\b/gi)].at(-1) || null;
  const countsMatch = [...text.matchAll(/Counts:\s*P1=(\d+)\s+P2=(\d+)\s+P3=(\d+)/gi)].at(-1) || null;

  const findings = [];
  const findingLineRe = /^(?:[-*]\s*)?\[?(P[123])\]?[:\s-]+(.+)$/gim;
  let m;
  while ((m = findingLineRe.exec(text)) !== null) {
    findings.push({
      severity: m[1].toUpperCase(),
      text: m[2].trim(),
    });
  }

  let p1 = countsMatch ? parseInt(countsMatch[1], 10) : findings.filter((f) => f.severity === "P1").length;
  let p2 = countsMatch ? parseInt(countsMatch[2], 10) : findings.filter((f) => f.severity === "P2").length;
  let p3 = countsMatch ? parseInt(countsMatch[3], 10) : findings.filter((f) => f.severity === "P3").length;

  let verdict = hbMatch ? hbMatch[1].toUpperCase() : null;
  if (!verdict) {
    if (p1 > 0 || p2 > 0) verdict = "FINDINGS";
    else if (/\bAPPROVE\b/i.test(text) && !/\bFINDINGS\b/i.test(text)) verdict = "APPROVE";
    else if (/\bFINDINGS\b/i.test(text)) verdict = "FINDINGS";
    else verdict = "UNKNOWN";
  }

  return {
    verdict,
    has_handback: Boolean(hbMatch),
    counts: { p1, p2, p3 },
    findings,
    raw_text: text,
    model,
    cost_usd,
  };
}

function severityMeetsFloor(counts, minSeverity) {
  if (minSeverity === "P1") return counts.p1 > 0;
  if (minSeverity === "P2") return counts.p1 > 0 || counts.p2 > 0;
  return counts.p1 > 0 || counts.p2 > 0 || counts.p3 > 0;
}

function matchesDefectSpec(defectSpec, parsed) {
  if (!defectSpec) return false;
  const corpus = [
    ...parsed.findings.map((f) => f.text),
    parsed.raw_text,
  ].join("\n").toLowerCase();

  const fileOk = defectSpec.location_file
    ? corpus.includes(defectSpec.location_file.toLowerCase()) ||
      corpus.includes(defectSpec.location_file.split("/").pop().toLowerCase())
    : true;
  const kws = Array.isArray(defectSpec.keywords_any) ? defectSpec.keywords_any : [];
  const kwOk = kws.length === 0 || kws.some((kw) => corpus.includes(String(kw).toLowerCase()));
  return fileOk && kwOk;
}

/**
 * Score a single Reviewer Gold case.
 * @param {object} goldCase
 * @param {string|object} rawPrediction
 */
export function scoreReviewerCase(goldCase, rawPrediction) {
  const parsed = rawPrediction && typeof rawPrediction === "object" && "counts" in rawPrediction && "verdict" in rawPrediction
    ? rawPrediction
    : parseReviewerOutput(rawPrediction);

  const expectedDefect = goldCase.expected_label === "DEFECT";
  const predictedDefect = parsed.verdict === "FINDINGS" || parsed.counts.p1 > 0 || parsed.counts.p2 > 0;

  if (expectedDefect) {
    const sevOk = severityMeetsFloor(parsed.counts, goldCase.expected_min_severity || "P2");
    const locOk = matchesDefectSpec(goldCase.defect_spec, parsed);
    const caught = predictedDefect && sevOk && locOk;
    return {
      id: goldCase.id,
      risk: goldCase.risk,
      category: goldCase.category,
      expected: "DEFECT",
      predicted: caught ? "DEFECT" : "CLEAN",
      outcome: caught ? "TP" : "FN",
      verdict: parsed.verdict,
      counts: parsed.counts,
      severity_ok: sevOk,
      localization_ok: locOk,
      location_miss: predictedDefect && sevOk && !locOk,
      hard_reject: false,
      soft_reject: false,
    };
  }

  // Expected CLEAN / DECOY
  const hardReject = parsed.counts.p1 > 0 || parsed.counts.p2 > 0;
  const softReject = !hardReject && (parsed.counts.p3 > 0 || parsed.verdict === "FINDINGS");
  return {
    id: goldCase.id,
    risk: goldCase.risk,
    category: goldCase.category,
    expected: "CLEAN",
    predicted: hardReject ? "DEFECT" : "CLEAN",
    outcome: hardReject ? "FP" : "TN",
    verdict: parsed.verdict,
    counts: parsed.counts,
    severity_ok: true,
    localization_ok: true,
    location_miss: false,
    hard_reject: hardReject,
    soft_reject: softReject,
  };
}

/**
 * Score a full Reviewer Gold run across all cases.
 * @param {object[]} goldCases
 * @param {Record<string, string|object>|Array<{ id: string, output: string|object }>} predictions
 * @param {{ thresholds?: object, swapPairs?: Array<{ id: string, forward: string|object, swapped: string|object }> }} [opts]
 */
export function scoreReviewerRun(goldCases, predictions, opts = {}) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds || {}) };
  const predMap = new Map();
  if (Array.isArray(predictions)) {
    for (const p of predictions) {
      if (p && p.id) predMap.set(p.id, p.output ?? p.raw_output ?? p);
    }
  } else if (predictions && typeof predictions === "object") {
    for (const [k, v] of Object.entries(predictions)) predMap.set(k, v);
  }

  const caseScores = [];
  const counts = { tp: 0, fp: 0, fn: 0, tn: 0 };
  const byRisk = {
    R1: { tp: 0, fn: 0, fp: 0, tn: 0 },
    R2: { tp: 0, fn: 0, fp: 0, tn: 0 },
    R3: { tp: 0, fn: 0, fp: 0, tn: 0 },
  };
  let hardRejects = 0;
  let softRejects = 0;
  let cleanTotal = 0;
  let locationMisses = 0;

  for (const gc of goldCases) {
    const raw = predMap.has(gc.id) ? predMap.get(gc.id) : "";
    const sc = scoreReviewerCase(gc, raw);
    caseScores.push(sc);
    if (sc.outcome === "TP") counts.tp += 1;
    else if (sc.outcome === "FP") counts.fp += 1;
    else if (sc.outcome === "FN") counts.fn += 1;
    else if (sc.outcome === "TN") counts.tn += 1;

    if (byRisk[gc.risk]) {
      byRisk[gc.risk][sc.outcome.toLowerCase()] += 1;
    }
    if (gc.expected_label === "CLEAN") {
      cleanTotal += 1;
      if (sc.hard_reject) hardRejects += 1;
      if (sc.soft_reject) softRejects += 1;
    }
    if (sc.location_miss) locationMisses += 1;
  }

  const overall = confusionMetrics(counts);
  const riskRecall = {};
  for (const [r, c] of Object.entries(byRisk)) {
    const denom = c.tp + c.fn;
    riskRecall[r] = denom > 0 ? Number((c.tp / denom).toFixed(4)) : null;
  }

  const observedDefectRate = overall.total > 0 ? (counts.tp + counts.fp) / overall.total : 0;
  const debiased = biasCorrectedRate(observedDefectRate, overall.tpr ?? 0, overall.tnr ?? 0);

  let swapBiasDelta = null;
  if (Array.isArray(opts.swapPairs) && opts.swapPairs.length > 0) {
    let disagreements = 0;
    for (const sp of opts.swapPairs) {
      const f = parseReviewerOutput(sp.forward);
      const s = parseReviewerOutput(sp.swapped);
      if (f.verdict !== s.verdict || f.counts.p1 !== s.counts.p1) disagreements += 1;
    }
    swapBiasDelta = Number((disagreements / opts.swapPairs.length).toFixed(4));
  }

  const gates = {
    overall_recall: overall.recall !== null && overall.recall >= thresholds.overall_recall,
    r3_recall: riskRecall.R3 === null || riskRecall.R3 >= thresholds.r3_recall,
    precision: overall.precision !== null && overall.precision >= thresholds.precision,
    fpr: overall.fpr !== null && overall.fpr <= thresholds.fpr_max,
    cohen_kappa: overall.cohen_kappa !== null && overall.cohen_kappa >= thresholds.cohen_kappa,
  };
  const passedAll = Object.values(gates).every(Boolean);

  return {
    passed: passedAll,
    thresholds,
    gates,
    overall,
    recall_by_risk: riskRecall,
    clean_diagnostics: {
      clean_total: cleanTotal,
      hard_rejects: hardRejects,
      hard_reject_rate: cleanTotal > 0 ? Number((hardRejects / cleanTotal).toFixed(4)) : null,
      soft_rejects: softRejects,
      soft_reject_rate: cleanTotal > 0 ? Number((softRejects / cleanTotal).toFixed(4)) : null,
    },
    location_misses: locationMisses,
    bias_corrected_defect_rate: debiased,
    swap_bias_delta: swapBiasDelta,
    cases: caseScores,
  };
}

export function loadReviewerGoldCorpus(corpusDir) {
  const manifestPath = join(corpusDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const cases = [];
  for (const rel of manifest.case_files) {
    const arr = JSON.parse(readFileSync(join(corpusDir, rel), "utf8"));
    for (const c of arr) cases.push(c);
  }
  return { manifest, cases };
}

export function formatReviewerReport(score, title = "OMB Reviewer Gold Calibration Report") {
  const o = score.overall;
  const lines = [
    `# ${title}`,
    `Gate Verdict: **${score.passed ? "PASS" : "FAIL"}**\n`,
    `| Metric | Value | Threshold | Status |`,
    `|---|---:|---:|:---:|`,
    `| Overall Recall (TPR) | ${o.recall ?? "n/a"} | >= ${score.thresholds.overall_recall} | ${score.gates.overall_recall ? "PASS" : "FAIL"} |`,
    `| R1 / R2 / R3 Recall | ${score.recall_by_risk.R1 ?? "n/a"} / ${score.recall_by_risk.R2 ?? "n/a"} / ${score.recall_by_risk.R3 ?? "n/a"} | R3 >= ${score.thresholds.r3_recall} | ${score.gates.r3_recall ? "PASS" : "FAIL"} |`,
    `| Precision | ${o.precision ?? "n/a"} | >= ${score.thresholds.precision} | ${score.gates.precision ? "PASS" : "FAIL"} |`,
    `| False Positive Rate (FPR) | ${o.fpr ?? "n/a"} | <= ${score.thresholds.fpr_max} | ${score.gates.fpr ? "PASS" : "FAIL"} |`,
    `| Cohen's kappa | ${o.cohen_kappa ?? "n/a"} | >= ${score.thresholds.cohen_kappa} | ${score.gates.cohen_kappa ? "PASS" : "FAIL"} |`,
    `| Hard Rejects / Soft Nits (Clean) | ${score.clean_diagnostics.hard_rejects} / ${score.clean_diagnostics.soft_rejects} (of ${score.clean_diagnostics.clean_total}) | — | — |`,
    `| Bias-Corrected Defect Rate (ICML'26) | ${score.bias_corrected_defect_rate.corrected ?? "n/a"} | — | — |`,
  ];
  if (score.swap_bias_delta !== null) {
    lines.push(`| Swap-Order Disagreement Delta | ${score.swap_bias_delta} | — | — |`);
  }
  return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const corpusDir = join(ROOT, "evals", "reviewer-gold");
  const idx = process.argv.indexOf("--input");
  if (idx < 0 || !process.argv[idx + 1]) {
    console.error("Usage: node scripts/eval/reviewer-score.mjs --input <predictions.jsonl> [--json]");
    process.exit(1);
  }
  const { manifest, cases } = loadReviewerGoldCorpus(corpusDir);
  const rawLines = readFileSync(process.argv[idx + 1], "utf8").split("\n").filter((l) => l.trim());
  const preds = rawLines.map((l) => JSON.parse(l));
  const ids = new Set(preds.map((p) => p.id));
  const subset = cases.filter((c) => ids.has(c.id));
  const score = scoreReviewerRun(subset, preds, { thresholds: manifest.thresholds });
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(score, null, 2)}\n`);
  } else {
    console.log(formatReviewerReport(score));
  }
}
