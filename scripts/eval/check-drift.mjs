#!/usr/bin/env node

/**
 * Deterministic Doc–Code Drift Detector for oh-my-beads.
 *
 * Scans 4 drift axes in <100ms at $0:
 *   1. agent_model_drift       — agents/*.md frontmatter `model:` vs scripts/config.mjs MODEL_PROFILES.balanced
 *   2. seat_min_doc_drift      — stale R2 `reviewer + verifier` prose vs SEAT_MIN.R2 = ["reviewer"]
 *   3. unmapped_review_facts   — addFact(..., "<literal>") calls not mapped in scripts/supervisor-audit.mjs REVIEW_FACT_META
 *   4. threshold_and_skill_drift — < 5 vs <= 5 bead threshold mismatch, AGENTS.md size advisory, dead skills lacking disable-model-invocation
 *
 * Usage:
 *   node scripts/eval/check-drift.mjs [--report] [--strict] [--json] [--root <dir>]
 */

import { existsSync, readdirSync, readFileSync } from "fs";
import { dirname, join, relative } from "path";
import { fileURLToPath } from "url";
import { MODEL_PROFILES } from "../config.mjs";

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function parseFrontmatter(content) {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const fm = {};
  let curKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      curKey = kv[1];
      fm[curKey] = kv[2].trim();
    } else if (curKey && /^\s+/.test(line)) {
      fm[curKey] = (fm[curKey] ? `${fm[curKey]} ` : "") + line.trim();
    }
  }
  return fm;
}

function checkAgentModelDrift(root) {
  const dir = join(root, "agents");
  const findings = [];
  if (!existsSync(dir)) return findings;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".md")).sort()) {
    const role = f.replace(/\.md$/, "");
    const expected = MODEL_PROFILES.balanced[role];
    if (!expected) continue;
    const txt = readFileSync(join(dir, f), "utf8");
    const fm = parseFrontmatter(txt);
    const actual = fm.model || "(unset)";
    if (actual !== expected) {
      findings.push({
        severity: "error",
        file: `agents/${f}`,
        role,
        actual_model: actual,
        expected_balanced_model: expected,
      });
    }
  }
  return findings;
}

function checkSeatMinDocDrift(root) {
  const targets = [
    "AGENTS.md",
    "skills/master/SKILL.md",
    "skills/master/references/phase-6-review.md",
    "skills/swarming/SKILL.md",
    "agents/verifier.md",
  ];
  const stalePatterns = [
    /R2[^\n]{0,80}reviewer\s*\+\s*verifier/i,
    /reviewer\s*\+\s*verifier[^\n]{0,40}\bR2\b/i,
    /for\s+R2\/R3\s+beads/i,
  ];
  const findings = [];
  for (const rel of targets) {
    const p = join(root, rel);
    if (!existsSync(p)) continue;
    const lines = readFileSync(p, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const re of stalePatterns) {
        if (re.test(line)) {
          findings.push({
            severity: "error",
            file: rel,
            line: idx + 1,
            excerpt: line.trim().slice(0, 140),
          });
          break;
        }
      }
    });
  }
  return findings;
}

function walkScripts(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "eval" || ent.name === "__pycache__") continue;
      walkScripts(p, out);
    } else if (/\.(mjs|cjs)$/.test(ent.name)) {
      out.push(p);
    }
  }
  return out;
}

function checkUnmappedReviewFacts(root) {
  const auditPath = join(root, "scripts", "supervisor-audit.mjs");
  const scriptsDir = join(root, "scripts");
  if (!existsSync(auditPath) || !existsSync(scriptsDir)) return [];

  const auditSrc = readFileSync(auditPath, "utf8");
  const metaBlockMatch = auditSrc.match(/const\s+REVIEW_FACT_META\s*=\s*(?:Object\.freeze\()?\{([\s\S]*?)\n\}\)?;/);
  const mapped = new Set();
  if (metaBlockMatch) {
    for (const m of metaBlockMatch[1].matchAll(/["']([a-z0-9_-]+)["']\s*:/gi)) {
      mapped.add(m[1]);
    }
  }

  const emitted = new Map();
  for (const file of walkScripts(scriptsDir)) {
    const src = readFileSync(file, "utf8");
    const rel = relative(root, file);
    for (const m of src.matchAll(/\baddFact\s*\([^,]+,\s*["']([a-z0-9_-]+)["']/g)) {
      const fact = m[1];
      if (!emitted.has(fact)) emitted.set(fact, []);
      emitted.get(fact).push(rel);
    }
  }

  const findings = [];
  for (const [fact, files] of [...emitted.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!mapped.has(fact)) {
      findings.push({
        severity: "error",
        fact,
        emitted_in: [...new Set(files)],
      });
    }
  }
  return findings;
}

function checkThresholdAndSkillDrift(root) {
  const findings = [];
  const p2 = join(root, "skills", "master", "references", "phase-2-planning.md");
  const val = join(root, "skills", "validating", "SKILL.md");
  if (existsSync(p2) && existsSync(val)) {
    const p2Txt = readFileSync(p2, "utf8");
    const valTxt = readFileSync(val, "utf8");
    const p2HasLe5 = /<=\s*5\s+beads/i.test(p2Txt);
    const valHasLt5 = /<\s*5\s+beads/i.test(valTxt);
    if (p2HasLe5 && valHasLt5) {
      findings.push({
        severity: "error",
        kind: "threshold_off_by_one",
        detail: "phase-2-planning.md uses `<= 5 beads` while validating/SKILL.md uses `< 5 beads`",
      });
    }
  }

  const agentsMd = join(root, "AGENTS.md");
  if (existsSync(agentsMd)) {
    const lineCount = readFileSync(agentsMd, "utf8").split(/\r?\n/).length;
    if (lineCount > 200) {
      findings.push({
        severity: "advisory",
        kind: "agents_md_size",
        lines: lineCount,
        sota_target: 200,
        detail: `AGENTS.md is ${lineCount} lines (SOTA target <= 200 lines)`,
      });
    }
  }

  // Check zero-caller agent-backed skills missing disable-model-invocation: true
  const internalSkills = ["worker", "reviewer", "architect", "scout", "fast-scout", "prompt-leverage"];
  for (const sk of internalSkills) {
    const p = join(root, "skills", sk, "SKILL.md");
    if (!existsSync(p)) continue;
    const fm = parseFrontmatter(readFileSync(p, "utf8"));
    if (fm["disable-model-invocation"] !== "true") {
      findings.push({
        severity: "advisory",
        kind: "unscoped_internal_skill",
        file: `skills/${sk}/SKILL.md`,
        detail: `Internal/agent-backed skill lacks disable-model-invocation: true`,
      });
    }
  }

  return findings;
}

/**
 * Run all 4 drift checks against `repoRoot`.
 * @param {string} [repoRoot]
 */
export function runDriftCheck(repoRoot = DEFAULT_ROOT) {
  const agent_model_drift = checkAgentModelDrift(repoRoot);
  const seat_min_doc_drift = checkSeatMinDocDrift(repoRoot);
  const unmapped_review_facts = checkUnmappedReviewFacts(repoRoot);
  const threshold_and_skill_drift = checkThresholdAndSkillDrift(repoRoot);

  const errorCount =
    agent_model_drift.length +
    seat_min_doc_drift.length +
    unmapped_review_facts.length +
    threshold_and_skill_drift.filter((f) => f.severity === "error").length;

  const advisoryCount = threshold_and_skill_drift.filter((f) => f.severity === "advisory").length;

  return {
    root: repoRoot,
    clean: errorCount === 0,
    error_count: errorCount,
    advisory_count: advisoryCount,
    axes: {
      agent_model_drift,
      seat_min_doc_drift,
      unmapped_review_facts,
      threshold_and_skill_drift,
    },
  };
}

function printMarkdown(res) {
  console.log(`# OMB Doc–Code Drift Report`);
  console.log(`Status: ${res.clean ? "CLEAN" : "DRIFT_DETECTED"} | Errors: ${res.error_count} | Advisories: ${res.advisory_count}\n`);
  console.log(`| Axis | Count | Severity |`);
  console.log(`|---|---:|---|`);
  console.log(`| agent_model_drift | ${res.axes.agent_model_drift.length} | error |`);
  console.log(`| seat_min_doc_drift | ${res.axes.seat_min_doc_drift.length} | error |`);
  console.log(`| unmapped_review_facts | ${res.axes.unmapped_review_facts.length} | error |`);
  console.log(`| threshold_and_skill_drift | ${res.axes.threshold_and_skill_drift.length} | error/advisory |\n`);
  for (const [axis, items] of Object.entries(res.axes)) {
    if (items.length === 0) continue;
    console.log(`## ${axis} (${items.length})`);
    for (const item of items) {
      console.log(`- ${JSON.stringify(item)}`);
    }
    console.log("");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const strict = argv.includes("--strict");
  const asJson = argv.includes("--json");
  const rootIdx = argv.indexOf("--root");
  const root = rootIdx >= 0 && argv[rootIdx + 1] ? argv[rootIdx + 1] : DEFAULT_ROOT;

  const res = runDriftCheck(root);
  if (asJson) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else {
    printMarkdown(res);
  }
  if (strict && !res.clean) {
    process.exit(1);
  }
}
