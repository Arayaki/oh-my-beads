#!/usr/bin/env node

/**
 * Deterministic $0 Corpora Validator for oh-my-beads Wave 4 Evals.
 *
 * Verifies:
 *   1. evals/reviewer-gold/ (50 unique IDs, exact 10/10/10/20 splits, unified diffs, defect_spec, gold adjudication)
 *   2. evals/behavioral/    (25 unique IDs, exact 15 Regression + 10 Capability, fixtures exist,
 *                            public base tests PASS, hidden tests FAIL on buggy base)
 */

import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { loadReviewerGoldCorpus } from "./reviewer-score.mjs";
import { loadBehavioralManifest, runBehavioralDryRun } from "./eval-behavioral.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function validateCorpora() {
  const errors = [];

  // 1. Reviewer Gold
  const { manifest: revManifest, cases: revCases } = loadReviewerGoldCorpus(join(ROOT, "evals", "reviewer-gold"));
  const revIds = new Set();
  const counts = { r1_defect: 0, r2_defect: 0, r3_defect: 0, clean_decoy: 0 };

  for (const c of revCases) {
    if (!c.id || revIds.has(c.id)) errors.push(`Duplicate or missing Reviewer Gold ID: ${c.id}`);
    revIds.add(c.id);
    if (!c.diff || !c.diff.includes("--- ") || !c.diff.includes("+++ ")) {
      errors.push(`${c.id}: missing unified diff headers`);
    }
    if (!c.human_gold_adjudication?.label) {
      errors.push(`${c.id}: missing human_gold_adjudication`);
    }
    if (c.expected_label === "DEFECT") {
      if (!c.defect_spec?.location_file || !Array.isArray(c.defect_spec?.keywords_any) || c.defect_spec.keywords_any.length === 0) {
        errors.push(`${c.id}: DEFECT case missing defect_spec.location_file or keywords_any`);
      }
      if (c.risk === "R1") counts.r1_defect += 1;
      else if (c.risk === "R2") counts.r2_defect += 1;
      else if (c.risk === "R3") counts.r3_defect += 1;
    } else if (c.expected_label === "CLEAN") {
      counts.clean_decoy += 1;
    } else {
      errors.push(`${c.id}: invalid expected_label=${c.expected_label}`);
    }
  }
  if (revCases.length !== 50) errors.push(`Expected 50 Reviewer Gold cases, got ${revCases.length}`);
  for (const [k, expected] of Object.entries(revManifest.splits)) {
    if (counts[k] !== expected) errors.push(`Reviewer Gold split ${k}: expected ${expected}, got ${counts[k]}`);
  }

  // 2. Behavioral Suite + Fixture Repos
  const bhManifest = loadBehavioralManifest(join(ROOT, "evals", "behavioral", "manifest.json"));
  const bhIds = new Set();
  for (const t of bhManifest.tasks) {
    if (!t.id || bhIds.has(t.id)) errors.push(`Duplicate or missing Behavioral task ID: ${t.id}`);
    bhIds.add(t.id);
    if (!["regression", "capability"].includes(t.suite)) errors.push(`${t.id}: invalid suite=${t.suite}`);
  }
  const regCount = bhManifest.tasks.filter((t) => t.suite === "regression").length;
  const capCount = bhManifest.tasks.filter((t) => t.suite === "capability").length;
  if (bhManifest.tasks.length !== 25) errors.push(`Expected 25 Behavioral tasks, got ${bhManifest.tasks.length}`);
  if (regCount !== 15) errors.push(`Expected 15 Regression tasks, got ${regCount}`);
  if (capCount !== 10) errors.push(`Expected 10 Capability tasks, got ${capCount}`);

  const dry = runBehavioralDryRun();
  for (const f of dry.fixtures) {
    if (!f.public_base_pass) errors.push(`Fixture ${f.fixture}: public base tests failed`);
    if (!f.hidden_catches_buggy_base) errors.push(`Fixture ${f.fixture}: hidden tests did not fail on buggy base`);
  }

  return {
    ok: errors.length === 0,
    reviewer_gold: { total: revCases.length, splits: counts },
    behavioral: { total: bhManifest.tasks.length, regression: regCount, capability: capCount, fixtures: dry.fixtures },
    errors,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const res = validateCorpora();
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else {
    console.log(`Corpora Validation: ${res.ok ? "PASS" : "FAIL"}`);
    console.log(`- Reviewer Gold: ${res.reviewer_gold.total} cases (${JSON.stringify(res.reviewer_gold.splits)})`);
    console.log(`- Behavioral: ${res.behavioral.total} tasks (${res.behavioral.regression} regression, ${res.behavioral.capability} capability)`);
    for (const f of res.behavioral.fixtures) {
      console.log(`  - Fixture ${f.fixture}: public_pass=${f.public_base_pass}, hidden_catches_bug=${f.hidden_catches_buggy_base}`);
    }
    if (res.errors.length > 0) {
      console.error("\nErrors:");
      for (const e of res.errors) console.error(`  - ${e}`);
    }
  }
  process.exit(res.ok ? 0 : 1);
}
