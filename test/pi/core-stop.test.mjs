/**
 * pi port P1.4 — the persistent-mode (Stop) core and its CC shell.
 *
 *   node --test test/pi/core-stop.test.mjs
 *   npm run test:pi
 *
 * What is pinned here:
 *  - the core is pure: `handle(input, host)` writes no stdout and no stderr and
 *    the source names no process global, no exit and no console — the CC shell
 *    owns all of that (plan §P1 static check);
 *  - policy and delivery are separate: `stopDecision()` is the decision (allow
 *    with a code, or block with the continuation) and `handle()` is its CC Stop
 *    serialization, byte-identical to the old CJS output;
 *  - the CJS Stop entrypoint keeps working: same stdin, same stdout, exit 0,
 *    including an already-suppressed Stop (`stop_hook_active`) and error inputs
 *    (unparseable stdin, a JSON `null`);
 *  - the clock, the environment and the paths come from the injected host.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost } from "../../scripts/core/host.mjs";
import { handle, stopDecision } from "../../scripts/core/persistent-mode.mjs";
import { resolveHandoffsDir, resolveStateDir } from "../../scripts/state-tools/resolve-state-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = join(here, "..", "..", "scripts");

/** The exact bytes the old `allowStop()` wrote. */
const ALLOW = '{"continue":true,"suppressOutput":true}';

const FROZEN_NOW = Date.UTC(2026, 0, 2, 3, 4, 5);
const iso = (ms) => new Date(ms).toISOString();

/** One throwaway project + OMB_HOME pair per test. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-core-stop-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome };
}

/**
 * A CC host whose env is the only env the core can see, with the stdout/stderr
 * writes collected so "the core prints nothing" is a real assertion.
 */
function hostFor(ws, overrides = {}) {
  const writes = [];
  const io = {
    stdout: (chunk) => writes.push({ stream: "stdout", chunk }),
    stderr: (chunk) => writes.push({ stream: "stderr", chunk }),
  };
  const host = ccHost({ env: { OMB_HOME: ws.ombHome }, projectDir: ws.project, io, ...overrides });
  return { host, writes };
}

const readJsonFile = (path) => {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
};

/** The state dir the core uses for this project (the payload carries no session id). */
const stateDirFor = (ws, host) => resolveStateDir(ws.project, {}, host).stateDir;

/** A live session in `phase`, two minutes old, with nothing blocking it. */
function liveSessionAt(nowMs, phase, extra = {}) {
  return {
    active: true,
    current_phase: phase,
    mode: "mr.beads",
    started_at: iso(nowMs - 120_000),
    last_checked_at: iso(nowMs - 120_000),
    reinforcement_count: 0,
    ...extra,
  };
}

/** The same session against the frozen clock the core tests use. */
const liveSession = (phase, extra = {}) => liveSessionAt(FROZEN_NOW, phase, extra);

function writeSession(ws, host, session) {
  const dir = stateDirFor(ws, host);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), JSON.stringify(session, null, 2));
  return dir;
}

/** Run the core with a frozen clock and a spy IO. */
async function runCore(ws, payload, session, overrides = {}) {
  const { host, writes } = hostFor(ws, { now: () => FROZEN_NOW, ...overrides });
  const dir = session ? writeSession(ws, host, session) : stateDirFor(ws, host);
  const input = { cwd: ws.project, ...payload };
  // The policy is pure, so the decision is read before handle() applies its writes.
  const decision = stopDecision(input, host);
  const output = await handle(input, host);
  return { output, decision, writes, host, dir };
}

const blockReason = (label, phase, count, workflow, continuation, feature = "", cancelCmd = "cancel omb") =>
  `[${label} — Phase: ${phase} | Reinforcement ${count}/50] ` +
  `${workflow}${feature} ${continuation} ` +
  `Do NOT stop until all phases complete. ` +
  `When finished, run state-bridge.cjs write --active false or say "${cancelCmd}".`;

// --- 1. the core is pure -----------------------------------------------------

test("the core names no process global, no exit and no console (plan §P1 static check)", () => {
  const source = readFileSync(join(scriptsDir, "core", "persistent-mode.mjs"), "utf8");
  for (const forbidden of ["process.", "console.", "require("]) {
    assert.ok(!source.includes(forbidden), `scripts/core/persistent-mode.mjs must not reference ${forbidden}`);
  }
  assert.ok(
    /export async function handle\(input, host\)/.test(source),
    "scripts/core/persistent-mode.mjs exports handle(input, host)",
  );
});

test("the CJS Stop entrypoint at its old path is a thin shell over the core", () => {
  const shell = readFileSync(join(scriptsDir, "persistent-mode.cjs"), "utf8");
  assert.ok(shell.includes("./core/persistent-mode.mjs"), "the shell imports the core");
  assert.ok(shell.includes("./core/host.mjs"), "the shell builds a CC host");
  assert.ok(shell.length < 1600, `scripts/persistent-mode.cjs is a thin shell (${shell.length} bytes)`);
});

// --- 2. direct core outputs --------------------------------------------------

test("no active session allows the stop and writes nothing", async () => {
  const ws = workspace();
  const { output, decision, writes, dir } = await runCore(ws, {}, null);
  assert.deepEqual(output, { continue: true, suppressOutput: true });
  assert.equal(JSON.stringify(output), ALLOW, "the allow output is byte-identical");
  assert.equal(decision.action, "allow");
  assert.equal(decision.code, "no_active_session");
  assert.deepEqual(writes, [], "the core writes no stdout and no stderr");
  assert.ok(!existsSync(join(dir, "session.json")), "no state file is created");
});

test("an active mid-phase session blocks with the byte-exact continuation", async () => {
  const ws = workspace();
  const { output, decision, writes, dir } = await runCore(ws, {}, liveSession("phase_2_planning"));
  assert.deepEqual(output, {
    decision: "block",
    reason: blockReason(
      "OH-MY-BEADS (MR.BEADS)", "phase_2_planning", 1,
      "The 7-step workflow is active.",
      "Continue Phase 2: Architect is drafting the implementation plan. Persist plan after Gate 2 approval.",
    ),
  });
  assert.equal(decision.action, "block");
  assert.equal(decision.code, "active_phase");
  assert.deepEqual(writes, [], "the core writes no stdout and no stderr");
  const state = readJsonFile(join(dir, "session.json"));
  assert.equal(state.reinforcement_count, 1, "the block counts a reinforcement");
  assert.equal(state.last_block_tool_count, 0, "the block records the tool count");
  assert.equal(state.last_checked_at, iso(FROZEN_NOW), "the timestamp comes from the host clock");
  assert.equal(state.active, true, "a blocked stop leaves the session active");
});

test("Mr.Fast gets its own label and continuation", async () => {
  const ws = workspace();
  const { output } = await runCore(ws, {}, liveSession("fast_execution", { mode: "mr.fast", feature_slug: "login-fix" }));
  assert.deepEqual(output, {
    decision: "block",
    reason: blockReason(
      "MR.FAST", "fast_execution", 1,
      "The Mr.Fast workflow is active.",
      "Continue Mr.Fast: Executor is implementing the fix. Wait for completion.",
      " Feature: login-fix.",
      "cancel mrfast",
    ),
  });
});

test("an unknown phase keeps the generic continuation", async () => {
  const ws = workspace();
  const { output } = await runCore(ws, {}, liveSession("phase_9_unknown"));
  assert.match(output.reason, /Continue working on phase: phase_9_unknown\./);
});

test("terminal phases, cancel, awaiting confirmation and background work allow the stop", async () => {
  const cases = [
    ["terminal_phase", liveSession("complete")],
    ["terminal_phase", liveSession("fast_complete")],
    ["cancel_requested", liveSession("phase_5_execution", { cancel_requested: true })],
    ["awaiting_confirmation", liveSession("phase_1_exploration", { awaiting_confirmation: true })],
    ["no_active_session", { ...liveSession("phase_5_execution"), active: false }],
  ];
  for (const [code, session] of cases) {
    const ws = workspace();
    const { output, decision, writes } = await runCore(ws, {}, session);
    assert.deepEqual(output, { continue: true, suppressOutput: true }, `${code} allows the stop`);
    assert.equal(decision.code, code);
    assert.deepEqual(writes, [], `${code} prints nothing`);
  }

  // A running OMB subagent means "waiting", not "done".
  const ws = workspace();
  const running = { background_tasks: [{ type: "subagent", status: "running", agent_type: "oh-my-beads:worker" }] };
  const allowed = await runCore(ws, running, liveSession("phase_5_execution"));
  assert.equal(allowed.decision.code, "background_work");
  assert.deepEqual(allowed.output, { continue: true, suppressOutput: true });

  // A subagent of another plugin is not OMB's: the stop is still blocked.
  const other = { background_tasks: [{ type: "subagent", status: "running", agent_type: "other:worker" }] };
  const blocked = await runCore(workspace(), other, liveSession("phase_5_execution"));
  assert.equal(blocked.decision.action, "block");
});

test("a stale session, a live cancel signal and the reinforcement cap allow the stop", async () => {
  // > 2 hours old: a leftover state file must not trap a new session.
  const stale = await runCore(workspace(), {}, liveSession("phase_5_execution", {
    started_at: iso(FROZEN_NOW - 3 * 60 * 60 * 1000),
    last_checked_at: iso(FROZEN_NOW - 3 * 60 * 60 * 1000),
  }));
  assert.equal(stale.decision.code, "stale");
  assert.deepEqual(stale.output, { continue: true, suppressOutput: true });

  // Cancel signal file with a TTL that has not expired.
  const cancelWs = workspace();
  const cancelHost = hostFor(cancelWs, { now: () => FROZEN_NOW });
  const cancelDir = writeSession(cancelWs, cancelHost.host, liveSession("phase_5_execution"));
  writeFileSync(join(cancelDir, "cancel-signal.json"), JSON.stringify({ expires_at: iso(FROZEN_NOW + 30_000) }));
  const cancelled = await runCore(cancelWs, {}, liveSession("phase_5_execution"));
  assert.equal(cancelled.decision.code, "cancel_signal");

  // An expired signal is ignored: the stop is blocked again.
  writeFileSync(join(cancelDir, "cancel-signal.json"), JSON.stringify({ expires_at: iso(FROZEN_NOW - 1_000) }));
  const expired = await runCore(cancelWs, {}, liveSession("phase_5_execution"));
  assert.equal(expired.decision.action, "block");

  // Circuit breaker: the 51st reinforcement deactivates the session.
  const capWs = workspace();
  const capped = await runCore(capWs, {}, liveSession("phase_5_execution", { reinforcement_count: 50 }));
  assert.equal(capped.decision.code, "max_reinforcements");
  assert.deepEqual(capped.output, { continue: true, suppressOutput: true });
  const state = readJsonFile(join(capped.dir, "session.json"));
  assert.equal(state.active, false, "the circuit breaker deactivates the session");
  assert.equal(state.deactivated_reason, "max_reinforcements_reached");
});

test("an already-suppressed Stop with no progress allows the stop and records why", async () => {
  const ws = workspace();
  // First Stop: blocked, and the tool count is recorded.
  const first = await runCore(ws, {}, liveSession("phase_6_review"));
  assert.equal(first.decision.action, "block");

  // Claude Code retries with stop_hook_active; no tool ran since our block.
  const second = await runCore(ws, { stop_hook_active: true }, liveSession("phase_6_review", {
    reinforcement_count: 1,
    last_block_tool_count: 0,
  }));
  assert.equal(second.decision.action, "allow");
  assert.equal(second.decision.code, "stop_hook_active_no_progress");
  assert.deepEqual(second.output, { continue: true, suppressOutput: true });
  const state = readJsonFile(join(second.dir, "session.json"));
  assert.equal(state.stop_allowed_reason, "stop_hook_active_no_progress");
  assert.equal(state.reinforcement_count, 1, "an allowed stop adds no reinforcement");

  // A tool ran in between: progress, so the stop is blocked again.
  writeFileSync(join(second.dir, "tool-tracking.json"), JSON.stringify({ tool_count: 7 }));
  const third = await runCore(ws, { stop_hook_active: true }, liveSession("phase_6_review", {
    reinforcement_count: 1,
    last_block_tool_count: 0,
  }));
  assert.equal(third.decision.action, "block");
});

test("context pressure checkpoints and allows the stop", async () => {
  const ws = workspace();
  const transcript = join(ws.root, "transcript.jsonl");
  writeFileSync(transcript, JSON.stringify({
    type: "assistant",
    message: { usage: { context_window: 200000, input_tokens: 190000 } },
  }));

  const { output, decision, host, dir } = await runCore(
    ws, { transcript_path: transcript }, liveSession("phase_5_execution"),
  );
  assert.equal(decision.code, "context_pressure");
  assert.deepEqual(output, { continue: true, suppressOutput: true });
  const state = readJsonFile(join(dir, "session.json"));
  assert.equal(state.context_limit_stop, true);
  const checkpoint = readJsonFile(join(dir, "checkpoint.json"));
  assert.equal(checkpoint.reason, "context_pressure");
  assert.equal(checkpoint.phase, "phase_5_execution");
  const handoffPath = join(resolveHandoffsDir(ws.project, host), `checkpoint-${FROZEN_NOW}.md`);
  assert.ok(existsSync(handoffPath), "the handoff markdown is written next to the checkpoint");
  const handoffBody = readFileSync(handoffPath, "utf8");
  assert.ok(!handoffBody.includes(".oh-my-beads/state/"), "handoff must not reference obsolete .oh-my-beads/state/");
  assert.ok(handoffBody.includes("state-bridge.cjs read"), "handoff points to state-bridge.cjs read");
  assert.ok(handoffBody.includes('beads_village ls(status="ready")'), "mr.beads handoff includes beads_village ls");

  // Mr.Fast context-pressure handoff omits beads_village ls(status="ready").
  const wsFast = workspace();
  const fastTranscript = join(wsFast.root, "transcript.jsonl");
  writeFileSync(fastTranscript, JSON.stringify({
    type: "assistant",
    message: { usage: { context_window: 200000, input_tokens: 190000 } },
  }));
  const fastRes = await runCore(
    wsFast, { transcript_path: fastTranscript }, liveSession("fast_execution", { mode: "mr.fast" }),
  );
  const fastHandoff = readFileSync(join(resolveHandoffsDir(wsFast.project, fastRes.host), `checkpoint-${FROZEN_NOW}.md`), "utf8");
  assert.ok(!fastHandoff.includes(".oh-my-beads/state/"), "mr.fast handoff has no legacy state path");
  assert.ok(!fastHandoff.includes('beads_village ls(status="ready")'), "mr.fast handoff omits beads_village ls");

  // Below the threshold nothing happens.
  const calm = join(ws.root, "calm.jsonl");
  writeFileSync(calm, JSON.stringify({ usage: { context_window: 200000, input_tokens: 10000 } }));
  const below = await runCore(ws, { transcript_path: calm }, liveSession("phase_5_execution"));
  assert.equal(below.decision.action, "block");
});

test("a headless Supervisor child gets no output at all", async () => {
  const ws = workspace();
  const { host, writes } = hostFor(ws, { now: () => FROZEN_NOW, env: { OMB_HOME: ws.ombHome, OMB_SUPERVISOR_RUN: "1" } });
  writeSession(ws, host, liveSession("phase_5_execution"));
  assert.equal(await handle({ cwd: ws.project }, host), null, "the core returns nothing to print");
  assert.deepEqual(writes, [], "the core prints nothing");
});

// --- 3. CC Stop parity through the CJS shell ---------------------------------

const cleanEnv = (ombHome) => {
  const env = { ...process.env, OMB_HOME: ombHome };
  delete env.CLAUDE_SESSION_ID;
  delete env.OMB_SUPERVISOR_RUN;
  return env;
};

/** Run the CC Stop entrypoint the way hooks.json does: node <script> with JSON on stdin. */
function runStop(ws, stdin, env = {}) {
  const input = typeof stdin === "string" ? stdin : JSON.stringify(stdin);
  const r = spawnSync(process.execPath, [join(scriptsDir, "persistent-mode.cjs")], {
    input,
    encoding: "utf8",
    timeout: 20_000,
    cwd: ws.project,
    env: { ...cleanEnv(ws.ombHome), ...env },
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

test("CC Stop parity: allow, block, already-suppressed and error inputs", () => {
  const ws = workspace();
  const { host } = hostFor(ws, { now: () => FROZEN_NOW });
  const dir = stateDirFor(ws, host);
  // The shell runs on the real clock, so its session is fresh in real time.
  const live = liveSessionAt(Date.now(), "phase_5_execution");

  // No session: the exact bytes the old allowStop() wrote, exit 0.
  const idle = runStop(ws, { cwd: ws.project });
  assert.equal(idle.status, 0);
  assert.equal(idle.stdout, ALLOW);
  assert.equal(idle.stderr, "");

  // Active session: the same block the core returns.
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), JSON.stringify(live, null, 2));
  const blocked = runStop(ws, { cwd: ws.project });
  assert.equal(blocked.status, 0);
  const parsed = JSON.parse(blocked.stdout);
  assert.equal(parsed.decision, "block");
  assert.match(parsed.reason, /^\[OH-MY-BEADS \(MR\.BEADS\) — Phase: phase_5_execution \| Reinforcement 1\/50\] /);
  assert.equal(readJsonFile(join(dir, "session.json")).reinforcement_count, 1);

  // Already suppressed by our own last block and no tool ran: the stop passes.
  const suppressed = runStop(ws, { cwd: ws.project, stop_hook_active: true });
  assert.equal(suppressed.status, 0);
  assert.equal(suppressed.stdout, ALLOW);

  // Error inputs: unparseable stdin and a JSON null (the old code threw on the
  // latter and its catch allowed the stop). Both keep the old bytes and exit 0.
  // A fresh workspace: the shell falls back to its own cwd for the state lookup,
  // so no session is what the old code saw too.
  const empty = workspace();
  for (const bad of ["not json at all", "", "null"]) {
    const out = runStop(empty, bad);
    assert.equal(out.status, 0, `exit 0 for ${JSON.stringify(bad)}`);
    assert.equal(out.stdout, ALLOW, `allow bytes for ${JSON.stringify(bad)}`);
    assert.equal(out.stderr, "", `no stderr for ${JSON.stringify(bad)}`);
  }

  // A headless Supervisor child: no output at all, exit 0.
  const child = runStop(ws, { cwd: ws.project }, { OMB_SUPERVISOR_RUN: "1" });
  assert.equal(child.status, 0);
  assert.equal(child.stdout, "");
});

test("the core takes its clock, env and paths from the injected host", async () => {
  const ws = workspace();
  // A second OMB_HOME: the host env, not process.env, decides where state lives.
  const otherHome = join(ws.root, "other-home");
  mkdirSync(otherHome, { recursive: true });
  const { host } = hostFor(ws, { now: () => FROZEN_NOW, env: { OMB_HOME: otherHome } });
  const dir = resolveStateDir(ws.project, {}, host).stateDir;
  assert.ok(dir.startsWith(otherHome), "the host env selects the state root");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), JSON.stringify(liveSession("phase_3_decomposition"), null, 2));

  const output = await handle({ cwd: ws.project }, host);
  assert.equal(output.decision, "block");
  assert.equal(readJsonFile(join(dir, "session.json")).last_checked_at, iso(FROZEN_NOW));

  // The project dir fallback is the host's, not the cwd of this process.
  const { host: noCwd } = hostFor(ws, { now: () => FROZEN_NOW, env: { OMB_HOME: otherHome } });
  const decision = stopDecision({}, noCwd);
  assert.equal(decision.action, "block", "host.projectDir finds the same session");
  assert.equal(decision.phase, "phase_3_decomposition");
});

test("AUD-02: bv_server_down allows stop", async () => {
  const ws = workspace();
  const { output, decision, writes } = await runCore(ws, {}, liveSession("phase_5_execution", { bv_server_down: true }));
  assert.equal(decision.action, "allow");
  assert.equal(decision.code, "bv_server_down");
  assert.deepEqual(output, { continue: true, suppressOutput: true });
  assert.deepEqual(writes, []);
});

test("AUD-02: keyword-detector bootstrap -> state-bridge advance clears awaiting_confirmation and Stop blocks", () => {
  const ws = workspace();
  const env = cleanEnv(ws.ombHome);
  const run = (script, input) => spawnSync(process.execPath, [join(scriptsDir, script)], {
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 20_000,
    cwd: ws.project,
    env,
  });

  // 1. Bootstrap via keyword-detector with session_id
  const kw = run("keyword-detector.mjs", { prompt: "omb build feature X", cwd: ws.project, session_id: "s1" });
  assert.equal(kw.status, 0);
  const { host } = hostFor(ws, { now: () => FROZEN_NOW });
  const sessionDir = resolveStateDir(ws.project, { session_id: "s1" }, host).stateDir;
  const sessionFile = join(sessionDir, "session.json");
  assert.equal(readJsonFile(sessionFile)?.awaiting_confirmation, true, "bootstrap starts with awaiting_confirmation: true");

  // 2. Advance phase via state-bridge.cjs -> clears awaiting_confirmation
  const bridge = spawnSync(process.execPath, [
    join(scriptsDir, "state-tools", "state-bridge.cjs"),
    "write", "--phase", "phase_1_exploration", "--session-id", "s1",
  ], { encoding: "utf8", timeout: 20_000, cwd: ws.project, env });
  assert.equal(bridge.status, 0);
  const afterBridge = readJsonFile(sessionFile);
  assert.equal(afterBridge?.current_phase, "phase_1_exploration");
  assert.equal(afterBridge?.awaiting_confirmation, false, "advancing past bootstrap clears awaiting_confirmation");

  // 3. Premature Stop is now blocked by persistent-mode
  const stopped = runStop(ws, { cwd: ws.project, session_id: "s1" });
  assert.equal(stopped.status, 0);
  const parsed = JSON.parse(stopped.stdout);
  assert.equal(parsed.decision, "block");
  assert.match(parsed.reason, /state-bridge\.cjs write --active false/);
  assert.match(parsed.reason, /cancel omb/);

  // 4. Explicit --data '{"awaiting_confirmation":true}' overrides the auto-clear
  const override = spawnSync(process.execPath, [
    join(scriptsDir, "state-tools", "state-bridge.cjs"),
    "write", "--phase", "phase_2_planning", "--session-id", "s1", "--data", '{"awaiting_confirmation":true}',
  ], { encoding: "utf8", timeout: 20_000, cwd: ws.project, env });
  assert.equal(override.status, 0);
  assert.equal(readJsonFile(sessionFile)?.awaiting_confirmation, true, "explicit --data awaiting_confirmation:true is respected");
});
