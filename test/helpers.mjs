/**
 * Shared test harness for the oh-my-beads test files.
 *
 * Every test file imports this module. Each file gets its OWN workspace and OMB_HOME,
 * named after the file (test/<name>.test.mjs, test/run-tests.mjs), so files can run at the
 * same time without sharing state. Override the name with OMB_TEST_NAME.
 *
 * A test file ends with `finish()`, which prints the totals, removes the workspace and exits.
 */

import { execFileSync } from "child_process";
import { join, dirname, basename } from "path";
import { fileURLToPath } from "url";
import { createHash } from "crypto";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync, utimesSync, rmdirSync } from "fs";

export const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(__dirname, "..");
export const SCRIPTS_DIR = join(ROOT, "scripts");
export const TEST_NAME = process.env.OMB_TEST_NAME || basename(process.argv[1] || "tests").replace(/\.m?js$/, "").replace(/\.test$/, "");
export const TEMP_DIR = join(ROOT, ".test-workspace", TEST_NAME);

// System-level state root for the test workspace.
// OMB_HOME overrides getSystemRoot() so all scripts write here instead of ~/.oh-my-beads/
export const OMB_HOME = join(TEMP_DIR, ".omb-test-home");
export const PROJECT_HASH = createHash("sha256").update(TEMP_DIR).digest("hex").slice(0, 8);
export const STATE_DIR = join(OMB_HOME, "projects", PROJECT_HASH);
export const HANDOFFS_DIR = join(STATE_DIR, "handoffs");

const counts = { passed: 0, failed: 0, total: 0 };

// --- Test infrastructure ---

export function setup() {
  rmSync(TEMP_DIR, { recursive: true, force: true });
  // System-level state dirs (scripts write here via OMB_HOME)
  mkdirSync(STATE_DIR, { recursive: true });
  mkdirSync(HANDOFFS_DIR, { recursive: true });
  // Legacy dirs still needed for scripts/tests that write artifacts (plans, history, handoffs)
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "state"), { recursive: true });
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "plans"), { recursive: true });
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "history"), { recursive: true });
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "handoffs"), { recursive: true });
}

export function teardown() {
  rmSync(TEMP_DIR, { recursive: true, force: true });
}

export function resetState() {
  // Clear system-level state files
  for (const f of ["session.json", "tool-tracking.json", "subagent-tracking.json", "checkpoint.json", "last-tool-error.json", "cancel-signal.json", "injected-skills.json", "skill-feedback.json"]) {
    rmSync(join(STATE_DIR, f), { force: true });
  }
  // Clean system-level handoffs
  if (existsSync(HANDOFFS_DIR)) {
    for (const f of readdirSync(HANDOFFS_DIR)) {
      if (f !== ".gitkeep") rmSync(join(HANDOFFS_DIR, f), { force: true });
    }
  }
  // Also clear legacy state files (keyword-detector and persistent-mode read/write here)
  const legacyStateDir = join(TEMP_DIR, ".oh-my-beads", "state");
  for (const f of ["session.json", "tool-tracking.json", "subagent-tracking.json", "checkpoint.json", "last-tool-error.json", "cancel-signal.json"]) {
    rmSync(join(legacyStateDir, f), { force: true });
  }
  // Clean legacy handoffs
  const legacyHandoffsDir = join(TEMP_DIR, ".oh-my-beads", "handoffs");
  if (existsSync(legacyHandoffsDir)) {
    for (const f of readdirSync(legacyHandoffsDir)) {
      if (f !== ".gitkeep") rmSync(join(legacyHandoffsDir, f), { force: true });
    }
  }
}

export function writeState(data) {
  // Write to system-level path (used by all resolveStateDir-based scripts)
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(join(STATE_DIR, "session.json"), JSON.stringify(data, null, 2));
  // Also write to legacy path (used by keyword-detector, persistent-mode, session-start fallback)
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "state"), { recursive: true });
  writeFileSync(join(TEMP_DIR, ".oh-my-beads", "state", "session.json"), JSON.stringify(data, null, 2));
}

export function readState() {
  // Prefer system-level; fall back to legacy
  const systemPath = join(STATE_DIR, "session.json");
  if (existsSync(systemPath)) return JSON.parse(readFileSync(systemPath, "utf8"));
  const legacyPath = join(TEMP_DIR, ".oh-my-beads", "state", "session.json");
  return existsSync(legacyPath) ? JSON.parse(readFileSync(legacyPath, "utf8")) : null;
}

export function runScript(scriptName, inputJson, env = {}) {
  const scriptPath = join(SCRIPTS_DIR, scriptName);
  const input = typeof inputJson === "string" ? inputJson : JSON.stringify(inputJson);
  try {
    const result = execFileSync(process.execPath, [scriptPath], {
      input,
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, OMB_HOME, ...env },
      cwd: TEMP_DIR,
    });
    return { output: result, exitCode: 0 };
  } catch (err) {
    return { output: err.stdout || "", exitCode: err.status || 1, error: err.stderr || "" };
  }
}

export function runStateBridge(args) {
  const scriptPath = join(SCRIPTS_DIR, "state-tools", "state-bridge.cjs");
  try {
    const result = execFileSync(process.execPath, [scriptPath, ...args], {
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, OMB_HOME },
      cwd: TEMP_DIR,
    });
    return JSON.parse(result);
  } catch (err) {
    try { return JSON.parse(err.stdout || "{}"); } catch { return null; }
  }
}

export function test(name, fn) {
  counts.total++;
  try {
    fn();
    counts.passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    counts.failed++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err.message}`);
  }
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function assertContains(text, substring, label) {
  assert(text.includes(substring), `${label}: expected "${substring}" in "${text.substring(0, 200)}"`);
}

export function assertNotContains(text, substring, label) {
  assert(!text.includes(substring), `${label}: should not contain "${substring}"`);
}

/** Text of a PreToolUse deny (hookSpecificOutput.permissionDecisionReason), "" if not denied. */
export function blockedText(parsed) {
  const h = parsed?.hookSpecificOutput;
  return h?.permissionDecision === "deny" ? `BLOCKED ${h.permissionDecisionReason || ""}` : "";
}

export function parseOutput(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

/** Print the totals, remove the workspace and exit non-zero if any test failed. */
export function finish() {
  console.log(`\n${"=".repeat(50)}`);
  console.log(`  TOTAL: ${counts.total}  |  PASSED: ${counts.passed}  |  FAILED: ${counts.failed}`);
  console.log(`${"=".repeat(50)}\n`);
  teardown();
  try { rmdirSync(join(ROOT, ".test-workspace")); } catch {} // only when no other file is still running
  process.exit(counts.failed > 0 ? 1 : 0);
}
