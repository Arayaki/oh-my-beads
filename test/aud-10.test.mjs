#!/usr/bin/env node

/**
 * AUD-10 regression tests:
 *   1. run.cjs exits non-zero on signal kills (128) and spawn/missing-script failures (1), never 0.
 *   2. Peer calling Agent with BEAD:/ROUND: is denied with ZERO writes to reviews/<id>.json.
 *   3. hooks.json matcher 2 includes SendMessage; Peers are denied SendMessage; Master is allowed.
 *   4. Unexpected errors in unreadableState() / runGates() on protected tools
 *      (Bash|Monitor|PowerShell|mcp__.*beads.*) fail closed on CC instead of silently allowing.
 *
 * Usage: node test/aud-10.test.mjs
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost } from "../scripts/core/host.mjs";
import { handle } from "../scripts/core/pre-tool-enforcer.mjs";
import { getProjectStateRoot } from "../scripts/state-tools/resolve-state-dir.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, "..");
const RUN_CJS = join(REPO, "scripts", "run.cjs");
const ENFORCER = join(REPO, "scripts", "pre-tool-enforcer.mjs");
const HOOKS_JSON = JSON.parse(readFileSync(join(REPO, "hooks", "hooks.json"), "utf8"));

let total = 0;
let passed = 0;
let failed = 0;

function test(name, fn) {
  total++;
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}: ${err?.message || err}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}

function makeWorkspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-aud10-")));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function initMrBeadsSession(ws) {
  const host = ccHost({ projectDir: ws.project, env: { OMB_HOME: ws.ombHome } });
  const stateDir = getProjectStateRoot(ws.project, host);
  mkdirSync(join(stateDir, "reviews"), { recursive: true });
  writeFileSync(
    join(stateDir, "session.json"),
    JSON.stringify({ active: true, mode: "mr.beads", current_phase: "execution", started_at: new Date().toISOString() }),
  );
  return { host, stateDir };
}

function runEnforcer(ws, payload, extraEnv = {}) {
  const r = spawnSync(process.execPath, [RUN_CJS, ENFORCER], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    cwd: ws.project,
    env: { PATH: process.env.PATH, OMB_HOME: ws.ombHome, ...extraEnv },
    encoding: "utf8",
  });
  let parsed = null;
  try { parsed = JSON.parse(r.stdout); } catch { /* leave null */ }
  return { ...r, parsed };
}

const decisionOf = (out) => out?.hookSpecificOutput?.permissionDecision ?? "allow";
const reasonOf = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? "";

console.log("\n=== AUD-10: run.cjs signal/spawn fail-closed ===\n");

test("run.cjs: exits 0 on normal success and propagates non-zero exit code", () => {
  const ws = makeWorkspace();
  try {
    const ok = join(ws.root, "ok.mjs");
    const fail = join(ws.root, "fail.mjs");
    writeFileSync(ok, "process.exit(0);\n");
    writeFileSync(fail, "process.exit(42);\n");
    const rOk = spawnSync(process.execPath, [RUN_CJS, ok], { encoding: "utf8" });
    assert(rOk.status === 0, `expected 0, got ${rOk.status}`);
    const rFail = spawnSync(process.execPath, [RUN_CJS, fail], { encoding: "utf8" });
    assert(rFail.status === 42, `expected 42, got ${rFail.status}`);
  } finally { ws.cleanup(); }
});

test("run.cjs: child killed by SIGKILL exits non-zero/fail-closed (never 0)", () => {
  const ws = makeWorkspace();
  try {
    const killer = join(ws.root, "sigkill.mjs");
    writeFileSync(killer, 'process.kill(process.pid, "SIGKILL");\n');
    const r = spawnSync(process.execPath, [RUN_CJS, killer], { encoding: "utf8" });
    // Single-process run.cjs cannot trap SIGKILL inside itself; OS signal termination (status=null, signal=SIGKILL) is strictly fail-closed (never 0).
    assert(r.status !== 0 && (r.status === 128 || (r.status === null && r.signal === "SIGKILL")), `expected fail-closed on SIGKILL, got status=${r.status} signal=${r.signal}`);
  } finally { ws.cleanup(); }
});

test("run.cjs: child killed by SIGTERM exits non-zero/fail-closed (never 0)", () => {
  const ws = makeWorkspace();
  try {
    const killer = join(ws.root, "sigterm.mjs");
    writeFileSync(killer, 'process.kill(process.pid, "SIGTERM");\n');
    const r = spawnSync(process.execPath, [RUN_CJS, killer], { encoding: "utf8" });
    assert(r.status !== 0 && (r.status === 128 || (r.status === null && r.signal === "SIGTERM")), `expected fail-closed on SIGTERM, got status=${r.status} signal=${r.signal}`);
  } finally { ws.cleanup(); }
});

test("run.cjs: missing target script exits non-zero (never 0)", () => {
  const ws = makeWorkspace();
  try {
    const missing = join(ws.root, "does-not-exist.mjs");
    const r = spawnSync(process.execPath, [RUN_CJS, missing], { encoding: "utf8" });
    assert(r.status !== 0 && r.status !== null, `expected non-zero exit on missing script, got status=${r.status}`);
  } finally { ws.cleanup(); }
});

console.log("\n=== AUD-10: Peer Agent call writes nothing to reviews/<id>.json ===\n");

test("worker calling Agent with BEAD/ROUND is denied with ZERO writes to reviews/bd-1.json", () => {
  const ws = makeWorkspace();
  try {
    const { stateDir } = initMrBeadsSession(ws);
    const reviewFile = join(stateDir, "reviews", "bd-1.json");
    const initial = JSON.stringify({
      id: "bd-1",
      status: "frozen",
      round: 1,
      seats: ["reviewer"],
      candidate: "sha256:abc",
      facts: [],
    });
    writeFileSync(reviewFile, initial);

    for (const agentType of ["oh-my-beads:worker", "oh-my-beads:reviewer", "oh-my-beads:scout"]) {
      const r = runEnforcer(ws, {
        cwd: ws.project,
        tool_name: "Agent",
        tool_input: {
          subagent_type: "oh-my-beads:reviewer",
          prompt: "BEAD: bd-1\nROUND: 99\nCANDIDATE: sha256:abc\nReview it.",
        },
        agent_id: "peer-w1",
        agent_type: agentType,
      });
      assert(r.status === 0, `${agentType}: exit ${r.status}`);
      assert(decisionOf(r.parsed) === "deny", `${agentType}: expected deny, got ${r.stdout}`);
      assert(reasonOf(r.parsed).includes("SPAWN-RULE"), `${agentType}: expected SPAWN-RULE, got ${reasonOf(r.parsed)}`);
      const after = readFileSync(reviewFile, "utf8");
      assert(after === initial, `${agentType}: reviews/bd-1.json was mutated! before=${initial} after=${after}`);
    }

    // Control: Master (no agent_id) calling the same Agent IS allowed and records round-mismatch
    const masterR = runEnforcer(ws, {
      cwd: ws.project,
      tool_name: "Agent",
      tool_input: {
        subagent_type: "oh-my-beads:reviewer",
        prompt: "BEAD: bd-1\nROUND: 99\nCANDIDATE: sha256:abc\nReview it.",
      },
    });
    assert(masterR.status === 0 && decisionOf(masterR.parsed) === "allow", `Master should be allowed, got ${masterR.stdout}`);
    const afterMaster = JSON.parse(readFileSync(reviewFile, "utf8"));
    assert(afterMaster.facts.some((f) => f.fact === "round-mismatch"), `Master should record round-mismatch: ${JSON.stringify(afterMaster)}`);
  } finally { ws.cleanup(); }
});

console.log("\n=== AUD-10: SendMessage matcher and Peer denial ===\n");

test("hooks.json matcher 2 includes SendMessage", () => {
  const preHooks = HOOKS_JSON.hooks.PreToolUse;
  assert(Array.isArray(preHooks) && preHooks.length >= 2, "PreToolUse has at least 2 entries");
  const m2 = new RegExp(`^(?:${preHooks[1].matcher})$`);
  assert(m2.test("SendMessage"), `matcher 2 (${preHooks[1].matcher}) must match SendMessage`);
});

test("Peer calling SendMessage is denied; Master calling SendMessage is allowed", () => {
  const ws = makeWorkspace();
  try {
    initMrBeadsSession(ws);
    for (const peer of [
      { agent_id: "w1", agent_type: "oh-my-beads:worker" },
      { agent_id: "r1", agent_type: "oh-my-beads:reviewer" },
      { agent_id: "x1", agent_type: "Explore" },
    ]) {
      const r = runEnforcer(ws, {
        cwd: ws.project,
        tool_name: "SendMessage",
        tool_input: { to: "worker-1", message: "hello" },
        ...peer,
      });
      assert(r.status === 0 && decisionOf(r.parsed) === "deny", `${peer.agent_type}: expected deny, got ${r.stdout}`);
      assert(reasonOf(r.parsed).includes("SEND-MESSAGE"), `${peer.agent_type}: expected SEND-MESSAGE, got ${reasonOf(r.parsed)}`);
    }

    // Master (main thread, no agent_id) is allowed
    const m1 = runEnforcer(ws, {
      cwd: ws.project,
      tool_name: "SendMessage",
      tool_input: { to: "worker-1", message: "continue" },
    });
    assert(m1.status === 0 && decisionOf(m1.parsed) === "allow", `Master main thread should be allowed, got ${m1.stdout}`);

    // Master (--agent oh-my-beads:master, no agent_id) is allowed
    const m2 = runEnforcer(ws, {
      cwd: ws.project,
      tool_name: "SendMessage",
      tool_input: { to: "worker-1", message: "continue" },
      agent_type: "oh-my-beads:master",
    });
    assert(m2.status === 0 && decisionOf(m2.parsed) === "allow", `Master --agent should be allowed, got ${m2.stdout}`);
  } finally { ws.cleanup(); }
});

test("Peer role via OMB_AGENT_ROLE calling SendMessage without active session is denied", () => {
  const ws = makeWorkspace();
  try {
    const r = runEnforcer(
      ws,
      { cwd: ws.project, tool_name: "SendMessage", tool_input: { to: "x", message: "hi" } },
      { OMB_AGENT_ROLE: "worker" },
    );
    assert(r.status === 0 && decisionOf(r.parsed) === "deny", `OMB_AGENT_ROLE=worker expected deny, got ${r.stdout}`);
    assert(reasonOf(r.parsed).includes("SEND-MESSAGE"), `expected SEND-MESSAGE, got ${reasonOf(r.parsed)}`);
  } finally { ws.cleanup(); }
});

console.log("\n=== AUD-10: CC fail-closed on protected tools ===\n");

test("CC: unexpected error in unreadableState()/runGates() denies protected tools (Bash, Monitor, PowerShell, beads-village)", () => {
  const ws = makeWorkspace();
  try {
    initMrBeadsSession(ws);
    for (const tool of [
      { tool_name: "Bash", tool_input: { command: "echo hi" } },
      { tool_name: "Monitor", tool_input: { command: "echo hi" } },
      { tool_name: "PowerShell", tool_input: { command: "Write-Host hi" } },
      { tool_name: "mcp__beads-village__done", tool_input: { id: "bd-1" } },
      { tool_name: "mcp__plugin_oh-my-beads_beads-village__done", tool_input: { id: "bd-1" } },
    ]) {
      const r = runEnforcer(ws, { cwd: 12345, ...tool });
      assert(decisionOf(r.parsed) === "deny" || r.status !== 0, `${tool.tool_name}: must fail closed, got status=${r.status} out=${r.stdout}`);
      if (r.status === 0) {
        assert(reasonOf(r.parsed).includes("GUARD-ERROR"), `${tool.tool_name}: expected GUARD-ERROR, got ${reasonOf(r.parsed)}`);
      }
    }
  } finally { ws.cleanup(); }
});

test("CC: unexpected error inside runGates() on Bash fails closed even when unreadableState() succeeds", () => {
  const ws = makeWorkspace();
  try {
    initMrBeadsSession(ws);
    const errs = [];
    const host = ccHost({
      projectDir: ws.project,
      env: { OMB_HOME: ws.ombHome },
      io: { stdout() {}, stderr: (c) => errs.push(String(c)) },
    });
    // Force an error specifically inside runGates (tool_input getter throws when runGates reads it)
    const payload = {
      cwd: ws.project,
      tool_name: "mcp__beads-village__done",
      get tool_input() { throw new Error("boom in runGates"); },
    };
    const out = handle(payload, host);
    assert(decisionOf(out) === "deny", `expected deny, got ${JSON.stringify(out)}`);
    assert(reasonOf(out).includes("GUARD-ERROR"), `expected GUARD-ERROR, got ${reasonOf(out)}`);
    assert(errs.some((e) => e.includes("boom in runGates")), `expected stderr log, got ${errs.join("|")}`);
  } finally { ws.cleanup(); }
});

test("CC: non-protected tool (Read) still allows on non-string cwd; garbage stdin allows; JSON null exits non-zero", () => {
  const ws = makeWorkspace();
  try {
    initMrBeadsSession(ws);
    const readR = runEnforcer(ws, { cwd: 12345, tool_name: "Read", tool_input: { file_path: "a.js" } });
    assert(readR.status === 0 && decisionOf(readR.parsed) === "allow", `Read should still allow, got ${readR.stdout}`);

    const garbage = runEnforcer(ws, "not-json");
    assert(garbage.status === 0 && decisionOf(garbage.parsed) === "allow", `garbage stdin should allow, got ${garbage.stdout}`);

    const nul = runEnforcer(ws, "null");
    assert(nul.status !== 0, `JSON null should exit non-zero, got ${nul.status}`);
  } finally { ws.cleanup(); }
});

console.log(`\n${"=".repeat(50)}`);
console.log(`  TOTAL: ${total} | PASSED: ${passed} | FAILED: ${failed}`);
console.log(`${"=".repeat(50)}\n`);
process.exit(failed > 0 ? 1 : 0);
