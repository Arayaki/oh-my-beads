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

// --- SLP fixtures shared by test/guard.test.mjs and test/supervisor.test.mjs ---
// Simulated hook stdin only. No network, no billing: supervisor.bin is a stub node script.

export const FIXED_FIXTURE_CANDIDATE = "sha256:73e61d82c8ffa5bc727e596216bc674b3ed14c78770360b9cba9d540f518ac6c";
export const SLP_SESSION = () => ({ active: true, mode: "mr.beads", current_phase: "phase_5_execution", feature_slug: "feat-x", started_at: new Date().toISOString() });
export const MASTER = {};
export const WORKER = { agent_id: "w1", agent_type: "oh-my-beads:worker" };
export const WORKER2 = { agent_id: "w2", agent_type: "oh-my-beads:worker" };
export const SEAT = (role, id = "s1") => ({ agent_id: id, agent_type: `oh-my-beads:${role}` });
export const BVT = (c) => `mcp__beads-village__${c}`;
export const BVP = (c) => `mcp__plugin_oh-my-beads_beads-village__${c}`;
export const NOKEY = { ANTHROPIC_API_KEY: "", CLAUDE_CODE_OAUTH_TOKEN: "" };

// Supervisor stub: stands in for `claude`. Modes: complete | partial | exit1 | sleep.
export const STUB = join(TEMP_DIR, "stub-claude.mjs");
export const STUB_ARGV_OUT = join(TEMP_DIR, "stub-argv.json");
export function writeStub() {
  writeFileSync(STUB, `#!/usr/bin/env node
import { writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";
const a = process.argv.slice(2);
if (a[0] === "auth") process.exit(process.env.STUB_AUTH === "fail" ? 1 : 0);
const mode = process.env.STUB_MODE || "complete";
writeFileSync(${JSON.stringify(STUB_ARGV_OUT)}, JSON.stringify({ argv: a, env: { run: process.env.OMB_SUPERVISOR_RUN, role: process.env.OMB_AGENT_ROLE, n: process.env.OMB_SUPERVISOR_N, feature: process.env.OMB_FEATURE, state: process.env.OMB_STATE_DIR } }));
if (mode === "exit1") process.exit(1);
if (mode === "sleep") { setInterval(() => {}, 1000); } else {
  const path = /^Report path: (.+)$/m.exec(a[1])[1];
  const n = /supervisor-(\\d+)\\.md/.exec(path)[1];
  mkdirSync(dirname(path), { recursive: true });
  const head = ["Supervisor-Report: " + n, "Trigger: x", "Feature: feat-x", "Status: COMPLETE", "P1-Count: " + (process.env.STUB_P1 || "0"), "P2-Count: 0", "P3-Count: 0", "## Facts", "ok", ""].join("\\n");
  writeFileSync(path, mode === "partial" ? head : mode === "partial-end" ? head.replace("Status: COMPLETE", "Status: PARTIAL") + "END-OF-REPORT\\n" : head + "END-OF-REPORT\\n");
}
`, { mode: 0o755 });
}

export function slpReset(config) {
  resetState();
  for (const d of ["reviews", "supervisor"]) rmSync(join(STATE_DIR, d), { recursive: true, force: true });
  for (const f of ["supervisor.json", "hook-health.json", "supervisor.lock", "hook-health.lock"]) rmSync(join(STATE_DIR, f), { recursive: true, force: true });
  rmSync(join(TEMP_DIR, ".oh-my-beads", "history"), { recursive: true, force: true });
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "history"), { recursive: true });
  mkdirSync(join(TEMP_DIR, "src"), { recursive: true });
  rmSync(STUB_ARGV_OUT, { force: true });
  rmSync(join(OMB_HOME, "config.json"), { force: true });
  if (config) writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify(config));
  writeState(SLP_SESSION());
}

export function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return !!fn();
}

export const post = (tool, input, who = {}, response = "ok", env = {}) =>
  runScript("post-tool-verifier.mjs", { cwd: TEMP_DIR, hook_event_name: "PostToolUse", tool_name: tool, tool_input: input, tool_response: response, ...who }, env);
export const sendMsg = (subj, body, who = MASTER, tool = BVT("msg")) =>
  post(tool, { subj, body, to: "all", thread: subj.split(" ")[1] }, who);
export const doReserve = (bead, paths, mode = "exclusive", who = WORKER, response) =>
  post(BVT("reserve"), { paths, mode, region: "", reason: `bead:${bead}`, ttl: 600 }, who, response ?? JSON.stringify({ ok: 1, granted: paths }));
export function doWrite(rel, content, who = WORKER) {
  mkdirSync(dirname(join(TEMP_DIR, rel)), { recursive: true });
  writeFileSync(join(TEMP_DIR, rel), content);
  return post("Write", { file_path: join(TEMP_DIR, rel), content }, who, {});
}
export const planBody = (round, seats, reason = "needs review", risk = "R1") =>
  `Round: ${round}\nBead-Risk: ${risk}\nRisk: ${risk}\nDowngrade-Reason: none\nSeats: ${seats}\nReason: ${reason}`;
export const verdictBody = (seat, round, cand, counts = "P1=0 P2=0 P3=0") => `Seat: ${seat}\nRound: ${round}\nCandidate: ${cand}\nCounts: ${counts}`;
export const acceptBody = (round, cand, seats = "reviewer=APPROVE") =>
  `Verdict: ACCEPT\nRound: ${round}\nCandidate: ${cand}\nSeats-Returned: ${seats}\nFindings-Ruled: none\nEvidence: checked`;
export const rec = (id) => JSON.parse(readFileSync(join(STATE_DIR, "reviews", `${id}.json`), "utf8"));
export const pre = (tool, input, who = {}, env = {}, extra = {}) =>
  parseOutput(runScript("pre-tool-enforcer.mjs", { cwd: TEMP_DIR, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, ...who, ...extra }, env).output);
export const denyText = (p) => (p?.hookSpecificOutput?.permissionDecision === "deny" ? p.hookSpecificOutput.permissionDecisionReason : "");
export const warnText = (p) => p?.hookSpecificOutput?.additionalContext || "";

/** reserve + write + plan + verdict + accept through the real hooks. Returns the candidate. */
export function acceptedBead(id = "bd-1", file = `src/${id}.txt`) {
  doReserve(id, [file]);
  doWrite(file, "v1\n");
  sendMsg(`[REVIEW-PLAN] ${id}`, planBody(1, "reviewer"));
  const cand = rec(id).candidate;
  sendMsg(`[APPROVE] ${id}`, verdictBody("reviewer", 1, cand), SEAT("reviewer"));
  sendMsg(`[ACCEPT] ${id}`, acceptBody(1, cand));
  return cand;
}
export function frozenBead(id = "bd-1", seats = "reviewer", file = `src/${id}.txt`) {
  doReserve(id, [file]);
  doWrite(file, "v1\n");
  sendMsg(`[REVIEW-PLAN] ${id}`, planBody(1, seats));
  return rec(id).candidate;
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
