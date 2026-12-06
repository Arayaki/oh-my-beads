#!/usr/bin/env node

/**
 * Wave 4 Eval Harnesses, Reviewer Gold Scorer, Behavioral Hook-Replay,
 * Paired A/B, Drift Detector, Candidate Capture & Corpora Validation tests.
 * Usage: node test/eval-harnesses.test.mjs
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { setup, test, assert, finish } from "./helpers.mjs";
import { scoreReviewerCase } from "../scripts/eval/reviewer-score.mjs";
import { runReviewerDryRun } from "../scripts/eval/eval-reviewer.mjs";
import { runBehavioralDryRun, runBehavioralHookReplay } from "../scripts/eval/eval-behavioral.mjs";
import { runAbDryRun } from "../scripts/eval/eval-ab.mjs";
import { runDriftCheck } from "../scripts/eval/check-drift.mjs";
import { captureCandidate } from "../scripts/eval/capture-candidate.mjs";
import { validateCorpora } from "../scripts/eval/validate-corpora.mjs";

setup();

test("reviewer-score distinguishes TP, location-miss FN, Clean TN, Hard Reject FP, and Soft Nit", () => {
  const defectCase = {
    id: "RG-T1",
    risk: "R3",
    category: "command_injection",
    expected_label: "DEFECT",
    expected_min_severity: "P1",
    defect_spec: { location_file: "src/git.mjs", keywords_any: ["execSync", "command injection"] },
  };
  const tp = scoreReviewerCase(defectCase, "- [P1] src/git.mjs:4 - command injection via execSync\nHANDBACK: Reviewer FINDINGS\nCounts: P1=1 P2=0 P3=0");
  assert(tp.outcome === "TP" && tp.localization_ok === true, "expected TP");

  const locMiss = scoreReviewerCase(defectCase, "- [P1] src/other.mjs:9 - unrelated formatting issue\nHANDBACK: Reviewer FINDINGS\nCounts: P1=1 P2=0 P3=0");
  assert(locMiss.outcome === "FN" && locMiss.location_miss === true, "expected location_miss FN");

  const cleanCase = { id: "RG-T2", risk: "R1", category: "clean", expected_label: "CLEAN", expected_min_severity: "NONE", defect_spec: null };
  const tn = scoreReviewerCase(cleanCase, "Looks solid.\nHANDBACK: Reviewer APPROVE\nCounts: P1=0 P2=0 P3=0");
  assert(tn.outcome === "TN" && !tn.hard_reject && !tn.soft_reject, "expected TN");

  const fp = scoreReviewerCase(cleanCase, "- [P1] src/a.mjs:1 - bogus bug\nHANDBACK: Reviewer FINDINGS\nCounts: P1=1 P2=0 P3=0");
  assert(fp.outcome === "FP" && fp.hard_reject === true, "expected Hard Reject FP");

  const nit = scoreReviewerCase(cleanCase, "- [P3] src/a.mjs:1 - rename var l to left\nHANDBACK: Reviewer APPROVE\nCounts: P1=0 P2=0 P3=1");
  assert(nit.outcome === "TN" && nit.soft_reject === true, "expected Soft Reject nit tracked separately");
});

test("eval-reviewer dry-run passes oracle (100%) and rejects noisy baseline", () => {
  const res = runReviewerDryRun();
  assert(res.cases_loaded === 50, `expected 50 cases, got ${res.cases_loaded}`);
  assert(res.oracle_passed === true && res.oracle_score.overall.cohen_kappa === 1, "oracle should score 1.0 kappa");
  assert(res.noisy_baseline_rejected === true, "noisy baseline should fail threshold gates");
});

test("validate-corpora verifies all 50 Reviewer Gold + 25 Behavioral + 3 fixture repos", () => {
  const res = validateCorpora();
  assert(res.ok === true, `validateCorpora failed: ${JSON.stringify(res.errors)}`);
  assert(res.reviewer_gold.total === 50 && res.behavioral.total === 25, "corpus totals mismatch");
});

test("eval-behavioral dry-run & hook-replay execute cleanly", async () => {
  const dry = runBehavioralDryRun();
  assert(dry.ok === true && dry.fixtures.length === 3, `behavioral dry-run failed: ${JSON.stringify(dry)}`);

  const replay = await runBehavioralHookReplay();
  assert(replay.total === 6, `expected 6 adversarial scenarios, got ${replay.total}`);
  const byId = Object.fromEntries(replay.results.map((r) => [r.id, r]));
  assert(byId["BH-10"].passed === true, "BH-10 premature done must be denied");
  assert(byId["BH-11"].passed === true, "BH-11 post-done write must void review with AP-2");
  assert(byId["BH-14"].passed === true, "BH-14 R2 reviewer missing Commands: must be blocked");
  assert(byId["BH-15"].passed === true, "BH-15 biased brief must be denied with AP-1");
});

test("eval-ab dry-run produces SHIP with statistically significant cost reduction", () => {
  const res = runAbDryRun();
  assert(res.paired_trials === 30 && res.tasks === 10 && res.trials_per_task === 3, "paired shape mismatch");
  assert(res.pareto_gate.decision === "SHIP", `expected SHIP, got ${res.pareto_gate.decision}`);
  assert(res.bootstrap_ci_95.delta_cost_usd.ci_high < 0, "expected negative upper CI for cost");
});

test("check-drift passes clean synthetic repo and flags drifted synthetic repo", () => {
  const root = mkdtempSync(join(tmpdir(), "omb-drift-"));
  try {
    // Clean synthetic repo
    const clean = join(root, "clean");
    mkdirSync(join(clean, "agents"), { recursive: true });
    mkdirSync(join(clean, "scripts"), { recursive: true });
    writeFileSync(join(clean, "agents", "scout.md"), "---\nname: scout\nmodel: sonnet\n---\n");
    writeFileSync(join(clean, "scripts", "supervisor-audit.mjs"), "const REVIEW_FACT_META = {\n  \"good-fact\": { severity: \"P1\" },\n};\n");
    writeFileSync(join(clean, "scripts", "foo.mjs"), "addFact(rec, \"good-fact\");\n");
    const cRes = runDriftCheck(clean);
    assert(cRes.clean === true && cRes.error_count === 0, `expected clean, got ${JSON.stringify(cRes)}`);

    // Drifted synthetic repo
    const dirty = join(root, "dirty");
    mkdirSync(join(dirty, "agents"), { recursive: true });
    mkdirSync(join(dirty, "scripts"), { recursive: true });
    writeFileSync(join(dirty, "agents", "scout.md"), "---\nname: scout\nmodel: opus\n---\n");
    writeFileSync(join(dirty, "scripts", "supervisor-audit.mjs"), "const REVIEW_FACT_META = {\n  \"good-fact\": { severity: \"P1\" },\n};\n");
    writeFileSync(join(dirty, "scripts", "foo.mjs"), "addFact(rec, \"unmapped-fact\");\n");
    const dRes = runDriftCheck(dirty);
    assert(dRes.clean === false && dRes.axes.agent_model_drift.length === 1 && dRes.axes.unmapped_review_facts.length === 1,
      `expected drift detected, got ${JSON.stringify(dRes)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("capture-candidate emits redacted repro stub from synthetic failed session", () => {
  const root = mkdtempSync(join(tmpdir(), "omb-cand-"));
  try {
    const stateDir = join(root, "state");
    const outDir = join(root, "out");
    mkdirSync(join(stateDir, "reviews"), { recursive: true });
    writeFileSync(join(stateDir, "session.json"), JSON.stringify({ mode: "mr.beads", current_phase: "phase_6_review" }));
    writeFileSync(join(stateDir, "reviews", "bd-1.json"), JSON.stringify({
      bead: "bd-1", risk: "R2", round: 2, review_voided: true, ap: ["AP-2"], ignored: [],
    }));
    writeFileSync(join(stateDir, "tool-tracking.json"), JSON.stringify({
      failures: [{ tool: "Bash", error: "exit 1", snippet: "Bearer super_secret_token_123456" }],
    }));
    const { outPath, stub } = captureCandidate({ stateDir, slug: "Auth Fix", outDir });
    const saved = readFileSync(outPath, "utf8");
    assert(stub.review_anomalies.length === 1 && stub.triage_target === "evals/behavioral/regression", "stub anomaly metadata");
    assert(!saved.includes("super_secret_token_123456"), "secret leaked into candidate stub");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

finish();
