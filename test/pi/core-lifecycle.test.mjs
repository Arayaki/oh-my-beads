/**
 * pi port P1.2 — the small-hook cores: subagent-tracker, post-tool-use-failure,
 * pre-compact and session-end.
 *
 *   node --test test/pi/core-lifecycle.test.mjs
 *   npm run test:pi
 *
 * What is pinned here:
 *  - the four cores are pure: no stdin, no stdout, no exit, no process state and
 *    no console — the shell owns all of that (plan §P1 static check);
 *  - the CC shells are byte-for-byte what they were: the same stdout for the same
 *    stdin, including the parse-failure fixtures, and the same state files;
 *  - `handle(input, host)` takes its env, clock and paths from the injected host,
 *    never from the process;
 *  - C1 lifecycle: a peer's SessionEnd does not end the workflow (no
 *    deactivation, no Supervisor kill, no transient-state cleanup); the root's
 *    does, and a CC host with no identity keeps today's behavior.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost, piHost } from "../../scripts/core/host.mjs";
import { handle as trackSubagent } from "../../scripts/core/subagent-tracker.mjs";
import { handle as postToolFail } from "../../scripts/core/post-tool-use-failure.mjs";
import { handle as preCompact } from "../../scripts/core/pre-compact.mjs";
import { handle as sessionStart } from "../../scripts/core/session-start.mjs";
import { handle as sessionEnd, isWorkflowRoot } from "../../scripts/core/session-end.mjs";
import { resolveHandoffsDir, resolveStateDir } from "../../scripts/state-tools/resolve-state-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = join(here, "..", "..", "scripts");

/** One throwaway project + OMB_HOME pair per test. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-core-lifecycle-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome };
}

/** A CC host whose env is the only env the core can see. */
function hostFor(ws, overrides = {}) {
  return ccHost({ env: { OMB_HOME: ws.ombHome }, projectDir: ws.project, ...overrides });
}

const readJsonFile = (path) => {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
};

/** The state dir the core uses for this host (the payload carries no session id). */
const stateDirFor = (ws, host) => resolveStateDir(ws.project, {}, host).stateDir;

function writeSession(ws, host, session) {
  const dir = stateDirFor(ws, host);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), JSON.stringify(session, null, 2));
  return dir;
}

/** Run a CC shell the way hooks.json does: node <script> with JSON on stdin. */
function runShell(script, stdin, { cwd, ombHome, env = {} }) {
  const input = typeof stdin === "string" ? stdin : JSON.stringify(stdin);
  const r = spawnSync(process.execPath, [join(scriptsDir, script)], {
    input,
    encoding: "utf8",
    timeout: 10_000,
    cwd,
    env: { ...process.env, OMB_HOME: ombHome, ...env },
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

// --- 1. the cores are pure ---------------------------------------------------

const CORE_FILES = [
  "subagent-tracker.mjs",
  "post-tool-use-failure.mjs",
  "pre-compact.mjs",
  "session-end.mjs",
];

test("the four cores use no process global and no console (plan §P1 static check)", () => {
  for (const name of CORE_FILES) {
    const source = readFileSync(join(scriptsDir, "core", name), "utf8");
    for (const forbidden of ["process.", "console."]) {
      assert.ok(!source.includes(forbidden), `scripts/core/${name} must not reference ${forbidden}`);
    }
    assert.ok(
      /export async function handle\(input, host\)/.test(source),
      `scripts/core/${name} exports handle(input, host)`,
    );
  }
});

test("every hook file at its old path is a thin shell over its core", () => {
  for (const name of CORE_FILES) {
    const shell = readFileSync(join(scriptsDir, name), "utf8");
    assert.ok(shell.includes(`./core/${name}`), `scripts/${name} imports scripts/core/${name}`);
    assert.ok(shell.length < 1600, `scripts/${name} is a thin shell (${shell.length} bytes)`);
  }
});

// --- 2. CC shell parity, including the parse-failure fixtures ----------------

const TRACKER_STARTED =
  '{"continue":true,"hookSpecificOutput":{"hookEventName":"SubagentStart","additionalContext":"[oh-my-beads] Subagent started: worker (w-1). Expected: HANDBACK: Engineer DONE and [DONE] <id> message to Master"}}';
const TRACKER_UNKNOWN =
  '{"continue":true,"hookSpecificOutput":{"hookEventName":"SubagentStart","additionalContext":"[oh-my-beads] Subagent started: unknown (x-1). Expected: unknown"}}';
const TRACKER_EMPTY = '{"continue":true,"hookSpecificOutput":{"hookEventName":"SubagentStart"}}';
const FAIL_EMPTY = '{"continue":true,"hookSpecificOutput":{"hookEventName":"PostToolUseFailure"}}';

test("CC parity: subagent-tracker stdout and entry, including invalid stdin", () => {
  const ws = workspace();
  const host = hostFor(ws);

  const ok = runShell("subagent-tracker.mjs",
    { cwd: ws.project, hook_event: "SubagentStart", agent_id: "w-1", agent_type: "oh-my-beads:worker" },
    { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, TRACKER_STARTED, "the start notice is byte-identical");
  const tracking = readJsonFile(join(stateDirFor(ws, host), "subagent-tracking.json"));
  assert.equal(tracking.agents.length, 1);
  assert.equal(tracking.agents[0].id, "w-1");
  assert.equal(tracking.agents[0].role, "worker");
  assert.equal(tracking.agents[0].status, "running");
  assert.equal(tracking.agents[0].expected_deliverables, "HANDBACK: Engineer DONE and [DONE] <id> message to Master");
  assert.ok(!Object.hasOwn(tracking.agents[0], "workflow"), "a CC entry carries no workflow identity");

  const unknown = runShell("subagent-tracker.mjs",
    { cwd: ws.project, agent_id: "x-1" }, { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(unknown.stdout, TRACKER_UNKNOWN, "an unknown role keeps its notice");

  const bad = runShell("subagent-tracker.mjs", "not json", { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(bad.status, 0, "a parse failure does not crash");
  assert.equal(bad.stdout, TRACKER_EMPTY, "a parse failure prints the empty notice");
});

test("CC parity: post-tool-use-failure stdout and state, including invalid stdin and interrupts", () => {
  const ws = workspace();
  const host = hostFor(ws);

  const first = runShell("post-tool-use-failure.mjs",
    { cwd: ws.project, tool_name: "Bash", error: "Exit code 1\nboom", is_interrupt: false },
    { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(first.status, 0);
  assert.equal(first.stdout, JSON.stringify({
    continue: true,
    hookSpecificOutput: {
      hookEventName: "PostToolUseFailure",
      additionalContext: "[oh-my-beads] Tool \"Bash\" failed (attempt 1/5).\nError: Exit code 1\nboom",
    },
  }));
  const tracked = readJsonFile(join(stateDirFor(ws, host), "last-tool-error.json"));
  assert.equal(tracked.tool_name, "Bash");
  assert.equal(tracked.retry_count, 1);
  assert.equal(tracked.error_snippet, "Exit code 1\nboom");
  assert.equal(tracked.escalated, false);

  // Same tool again, third attempt: the escalation guidance branch.
  writeFileSync(join(stateDirFor(ws, host), "last-tool-error.json"), JSON.stringify({
    tool_name: "Bash", retry_count: 2, last_failure_at: new Date().toISOString(), escalated: false,
  }));
  const third = runShell("post-tool-use-failure.mjs",
    { cwd: ws.project, tool_name: "Bash", error: "boom" }, { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(third.stdout, JSON.stringify({
    continue: true,
    hookSpecificOutput: {
      hookEventName: "PostToolUseFailure",
      additionalContext: "[oh-my-beads] Tool \"Bash\" failed (attempt 3/5).\nInvestigate the root cause before retrying.\nError: boom",
    },
  }));

  const interrupted = runShell("post-tool-use-failure.mjs",
    { cwd: ws.project, tool_name: "Bash", is_interrupt: true }, { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(interrupted.stdout, FAIL_EMPTY, "an interrupt is not a failure");

  const bad = runShell("post-tool-use-failure.mjs", "not json", { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, FAIL_EMPTY, "a parse failure prints the empty notice");
});

test("CC parity: pre-compact text, checkpoint and handoff; silent when inactive or unparseable", () => {
  const ws = workspace();
  const host = hostFor(ws);
  writeSession(ws, host, { active: true, current_phase: "phase_5_execution", mode: "mr.beads", feature_slug: "f" });

  const active = runShell("pre-compact.mjs", { cwd: ws.project }, { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(active.status, 0);
  assert.equal(active.stdout, [
    "[oh-my-beads] When summarizing, preserve these facts verbatim:",
    "Mode: Mr.Beads | Phase: phase_5_execution | Feature: f",
    `A checkpoint and handoff were saved (stateDir: ${stateDirFor(ws, host)}, handoffsDir: ${resolveHandoffsDir(ws.project, host)}); check session state with state-bridge.cjs read.`,
    "Next step after compaction: check beads_village ls(status=\"ready\") for next work.",
  ].join("\n"), "the instructions are byte-identical");
  const checkpoint = readJsonFile(join(stateDirFor(ws, host), "checkpoint.json"));
  assert.equal(checkpoint.reason, "pre_compaction");
  assert.equal(checkpoint.session.feature_slug, "f");
  const session = readJsonFile(join(stateDirFor(ws, host), "session.json"));
  assert.equal(session.last_compaction, checkpoint.checkpointed_at);

  // Inactive session: no output, no checkpoint.
  const other = workspace();
  const otherHost = hostFor(other);
  writeSession(other, otherHost, { active: false, current_phase: "phase_2_planning" });
  const inactive = runShell("pre-compact.mjs", { cwd: other.project }, { cwd: other.project, ombHome: other.ombHome });
  assert.equal(inactive.status, 0);
  assert.equal(inactive.stdout, "", "no output when inactive");
  assert.equal(readJsonFile(join(stateDirFor(other, otherHost), "checkpoint.json")), null);

  const bad = runShell("pre-compact.mjs", "not json", { cwd: other.project, ombHome: other.ombHome });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "", "a parse failure prints nothing");
});

test("CC parity: session-end prints nothing and deactivates outside a critical phase", () => {
  const active = workspace();
  writeSession(active, hostFor(active), { active: true, current_phase: "phase_2_planning", mode: "mr.beads" });
  const run = runShell("session-end.mjs", { cwd: active.project }, { cwd: active.project, ombHome: active.ombHome });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "", "SessionEnd prints nothing");
  const ended = readJsonFile(join(stateDirFor(active, hostFor(active)), "session.json"));
  assert.equal(ended.active, false);
  assert.equal(ended.deactivated_reason, "session_ended");
  assert.ok(ended.session_ended_at, "the end time is recorded");

  const critical = workspace();
  writeSession(critical, hostFor(critical), { active: true, current_phase: "phase_5_execution" });
  runShell("session-end.mjs", { cwd: critical.project }, { cwd: critical.project, ombHome: critical.ombHome });
  const kept = readJsonFile(join(stateDirFor(critical, hostFor(critical)), "session.json"));
  assert.equal(kept.active, true, "a critical phase stays resumable");
  assert.ok(kept.session_ended_at, "the end time is still recorded");

  const none = workspace();
  const noneRun = runShell("session-end.mjs", { cwd: none.project }, { cwd: none.project, ombHome: none.ombHome });
  assert.equal(noneRun.status, 0);
  assert.equal(noneRun.stdout, "");
  const bad = runShell("session-end.mjs", "not json", { cwd: none.project, ombHome: none.ombHome });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "");

  const guarded = workspace();
  writeSession(guarded, hostFor(guarded), { active: true, current_phase: "phase_2_planning" });
  const supRun = runShell("session-end.mjs", { cwd: guarded.project },
    { cwd: guarded.project, ombHome: guarded.ombHome, env: { OMB_SUPERVISOR_RUN: "1" } });
  assert.equal(supRun.status, 0);
  assert.equal(supRun.stdout, "");
  const untouched = readJsonFile(join(stateDirFor(guarded, hostFor(guarded)), "session.json"));
  assert.equal(untouched.active, true, "a Supervisor child never ends the workflow (W13)");
});

// --- 3. the host is the only env and the only clock -------------------------

test("a core takes its env from the host, never from process.env", async () => {
  const ws = workspace();
  const decoy = join(ws.root, "decoy-home");
  const saved = process.env.OMB_HOME;
  process.env.OMB_HOME = decoy;
  try {
    const host = hostFor(ws);
    writeSession(ws, host, { active: true, current_phase: "phase_2_planning" });
    await sessionEnd({ cwd: ws.project }, host);
    const ended = readJsonFile(join(stateDirFor(ws, host), "session.json"));
    assert.equal(ended.active, false, "the host's OMB_HOME is the state root");
    assert.equal(readJsonFile(join(decoy, "projects")), null, "the process env was not read");
  } finally {
    if (saved === undefined) delete process.env.OMB_HOME;
    else process.env.OMB_HOME = saved;
  }
});

test("a core takes its clock from the host", async () => {
  const ws = workspace();
  const host = hostFor(ws, { now: () => 0 });
  writeSession(ws, host, { active: true, current_phase: "phase_5_execution", mode: "mr.beads" });
  const text = await preCompact({ cwd: ws.project }, host);
  assert.ok(text.length > 0);
  const checkpoint = readJsonFile(join(stateDirFor(ws, host), "checkpoint.json"));
  assert.equal(checkpoint.checkpointed_at, "1970-01-01T00:00:00.000Z");
  const handoff = join(resolveHandoffsDir(ws.project, host), "pre-compact-0.md");
  assert.ok(readFileSync(handoff, "utf8").length > 0, "the handoff name comes from the host clock");
});

// --- 4. C1 lifecycle: only the root ends the workflow -----------------------

const PEER = { workflowId: "wf-1", role: "worker", peerId: "peer-1", runId: "run-1", index: 1, generation: 1, rootEpoch: "epoch-1" };
// C1 keys a workflow by canonical checkout + the root session id, so a pi root
// identity carries its project root and `workflowId` IS the root session id.
const ROOT = (ws) => ({ projectRoot: ws.project, workflowId: "wf-1", localSessionId: "wf-1", role: "master", rootEpoch: "epoch-1" });

/** The pi workflow dir: projects/{hash}/sessions/<workflowId>. */
const piWorkflowDir = (ws, host) => join(stateDirFor(ws, host), "sessions", "wf-1");

/** An active workflow with a running Supervisor and an uncleared tool error. */
function activeWorkflow() {
  const ws = workspace();
  const host = hostFor(ws);
  writeSession(ws, host, { active: true, current_phase: "phase_2_planning", mode: "mr.beads" });
  // The same session state, in the workflow's own dir, which is what a pi root selects.
  const dir = piWorkflowDir(ws, host);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), readFileSync(join(stateDirFor(ws, host), "session.json")));
  seedTransientState(dir, ws.project);
  return { ws, host, dir };
}

const workflowState = (dir) => ({
  session: readJsonFile(join(dir, "session.json")),
  supervisor: readJsonFile(join(dir, "supervisor.json")),
  error: readJsonFile(join(dir, "last-tool-error.json")),
});

/** Seed a running Supervisor and an uncleared tool error in a state dir. */
function seedTransientState(dir, project) {
  writeFileSync(join(dir, "supervisor.json"), JSON.stringify({
    next_n: 2,
    runs: [{ n: 1, status: "RUNNING", trigger: "round", report: join(project, ".oh-my-beads", "history", "f", "supervisor-1.md") }],
  }, null, 2));
  writeFileSync(join(dir, "last-tool-error.json"), JSON.stringify({ tool_name: "Bash", retry_count: 4 }));
}

test("isWorkflowRoot: absent identity is the root on CC and a fresh local root on pi", () => {
  assert.equal(isWorkflowRoot({}, ccHost({ env: {} })), true, "CC: no identity keeps today's behavior");
  assert.equal(isWorkflowRoot({}, piHost({ env: {} })), false, "pi: absence of markers is not root authority");
  assert.equal(isWorkflowRoot({}, piHost({ env: { PI_SUBAGENT_CHILD: "1" } })), false,
    "pi: a child with no identity may not end the workflow");
  assert.equal(isWorkflowRoot({ agent_id: "a1" }, piHost({ env: {} })), false, "pi: a payload marker is a peer");
  assert.equal(isWorkflowRoot({ workflow: ROOT({ project: "/p" }) }, piHost({ env: {} })), true, "pi: a declared root may");
  assert.equal(isWorkflowRoot({ workflow: PEER }, piHost({ env: {} })), false, "a declared peer may not");
  assert.equal(isWorkflowRoot({ workflow: { ...ROOT({ project: "/p" }), isRoot: true } }, piHost({ env: {} })), true);
  assert.equal(isWorkflowRoot({ workflow: { role: "lead" } }, piHost({ env: {} })), true, "a lead role is the root");
  assert.equal(isWorkflowRoot({ workflow: { index: 2 } }, piHost({ env: {} })), false, "a non-zero index is a peer");
  assert.equal(isWorkflowRoot({ workflow: { parentId: "p" } }, piHost({ env: {} })), false, "a parent is a peer");
});

test("a peer SessionEnd leaves the workflow, its Supervisor and its state alone", async () => {
  const { ws, host, dir } = activeWorkflow();
  const before = workflowState(dir);
  await sessionEnd({ cwd: ws.project, workflow: PEER }, host);
  assert.deepEqual(workflowState(dir), before, "a peer exit changes nothing");
  assert.equal(before.session.active, true);
  assert.equal(readJsonFile(join(dir, "supervisor.json")).runs[0].status, "RUNNING", "the Supervisor keeps running");
  assert.equal(existsSync(join(ws.project, ".oh-my-beads", "history", "f", "supervisor-1.md")), false,
    "no FAILED stub report is written for a peer exit");
});

test("a peer SessionEnd on a pi host is ignored too; the root's is not", async () => {
  const peer = activeWorkflow();
  await sessionEnd({ cwd: peer.ws.project, workflow: PEER }, piHost({ env: { OMB_HOME: peer.ws.ombHome }, projectDir: peer.ws.project }));
  assert.equal(readJsonFile(join(peer.dir, "session.json")).active, true, "a pi peer does not end the workflow");

  const root = activeWorkflow();
  await sessionEnd({ cwd: root.ws.project, workflow: ROOT(root.ws) }, piHost({ env: { OMB_HOME: root.ws.ombHome }, projectDir: root.ws.project }));
  const after = workflowState(root.dir);
  assert.equal(after.session.active, false, "a pi root ends the workflow");
  assert.equal(after.session.deactivated_reason, "session_ended");
  assert.equal(after.supervisor.runs[0].status, "FAILED", "the root's exit stops its Supervisor");
  assert.equal(after.supervisor.runs[0].reason, "session-end");
  assert.equal(after.error.reason, "session_end", "the root's exit clears transient state");
});

test("a CC host with no identity still ends the workflow (no behavior change)", async () => {
  const ws = workspace();
  const host = hostFor(ws);
  const dir = writeSession(ws, host, { active: true, current_phase: "phase_2_planning", mode: "mr.beads" });
  seedTransientState(dir, ws.project);
  await sessionEnd({ cwd: ws.project }, host);
  const after = workflowState(dir);
  assert.equal(after.session.active, false);
  assert.equal(after.supervisor.runs[0].status, "FAILED");
  assert.equal(after.error.reason, "session_end");
});

// --- 5. C1 identity is recorded by the tracker ------------------------------

test("subagent-tracker records the workflow identity the shell supplies", async () => {
  const ws = workspace();
  const host = hostFor(ws);
  await trackSubagent({ cwd: ws.project, agent_id: "w-1", workflow: PEER }, host);
  const entry = readJsonFile(join(stateDirFor(ws, host), "subagent-tracking.json")).agents[0];
  assert.deepEqual(entry.workflow, {
    workflow_id: "wf-1", peer_id: "peer-1", run_id: "run-1", index: 1, generation: 1, root_epoch: "epoch-1",
  }, "the peer's identity is on the entry");
  assert.equal(entry.role, "worker", "the identity's role fills in for a missing agent_type");
});

// --- 6. the failure core writes under the host's state root -----------------

test("post-tool-use-failure writes under the host's state root", async () => {
  const ws = workspace();
  const host = hostFor(ws, { now: () => 0 });
  const out = await postToolFail({ cwd: ws.project, tool_name: "Bash", error: "boom" }, host);
  assert.equal(out.continue, true);
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUseFailure");
  const tracked = readJsonFile(join(stateDirFor(ws, host), "last-tool-error.json"));
  assert.equal(tracked.last_failure_at, "1970-01-01T00:00:00.000Z");
  assert.equal(tracked.retry_count, 1);
});

// --- 7. AUD-21: worker prompt file, handoffs unification & mode-aware resume -

test("AUD-21: pre-compact falls back to plans scan when activeWorker.id is an opaque agent_id", async () => {
  const ws = workspace();
  const host = hostFor(ws, { now: () => 1000 });
  const dir = writeSession(ws, host, { active: true, mode: "mr.beads", current_phase: "phase_5_execution", feature_slug: "f" });
  writeFileSync(join(dir, "subagent-tracking.json"), JSON.stringify({
    agents: [{ id: "agent-abc123", role: "worker", started_at: "2026-01-01T00:00:00Z", status: "running" }],
  }));
  const plansDir = join(ws.project, ".oh-my-beads", "plans");
  mkdirSync(plansDir, { recursive: true });
  const older = join(plansDir, "worker-bd-2.md");
  const newer = join(plansDir, "worker-bd-7.md");
  writeFileSync(older, "# older");
  writeFileSync(newer, "# newer");
  utimesSync(older, 100, 100);
  utimesSync(newer, 200, 200);

  const out = await preCompact({ cwd: ws.project }, host);
  const checkpoint = readJsonFile(join(dir, "checkpoint.json"));
  assert.equal(checkpoint.worker_prompt_file, ".oh-my-beads/plans/worker-bd-7.md");
  assert.ok(out.includes("Worker prompt file: .oh-my-beads/plans/worker-bd-7.md"));
  assert.ok(!out.includes(".oh-my-beads/state/"));
});

test("AUD-21: pre-compact prefers existing worker-${activeWorker.id}.md and never sets a bogus path", async () => {
  const ws = workspace();
  const host = hostFor(ws, { now: () => 2000 });
  const dir = writeSession(ws, host, { active: true, mode: "mr.beads", current_phase: "phase_5_execution", feature_slug: "f" });
  writeFileSync(join(dir, "subagent-tracking.json"), JSON.stringify({
    agents: [{ id: "bd-3", role: "worker", started_at: "2026-01-01T00:00:00Z", status: "running" }],
  }));
  const plansDir = join(ws.project, ".oh-my-beads", "plans");
  mkdirSync(plansDir, { recursive: true });
  writeFileSync(join(plansDir, "worker-bd-3.md"), "# bd-3");
  writeFileSync(join(plansDir, "worker-bd-9.md"), "# bd-9");
  utimesSync(join(plansDir, "worker-bd-3.md"), 100, 100);
  utimesSync(join(plansDir, "worker-bd-9.md"), 300, 300);

  await preCompact({ cwd: ws.project }, host);
  assert.equal(readJsonFile(join(dir, "checkpoint.json")).worker_prompt_file, ".oh-my-beads/plans/worker-bd-3.md");

  // When no matching file and no plans exist, worker_prompt_file stays unset (never bogus worker-agent-xyz.md).
  const ws2 = workspace();
  const host2 = hostFor(ws2, { now: () => 2001 });
  const dir2 = writeSession(ws2, host2, { active: true, mode: "mr.beads", current_phase: "phase_5_execution", feature_slug: "f" });
  writeFileSync(join(dir2, "subagent-tracking.json"), JSON.stringify({
    agents: [{ id: "agent-xyz", role: "worker", started_at: "2026-01-01T00:00:00Z", status: "running" }],
  }));
  await preCompact({ cwd: ws2.project }, host2);
  assert.equal(readJsonFile(join(dir2, "checkpoint.json")).worker_prompt_file, undefined);
});

test("AUD-21: pre-compact and session-start compact resume are mode-aware for mr.fast", async () => {
  const ws = workspace();
  const host = hostFor(ws, { now: () => 3000 });
  writeSession(ws, host, { active: true, mode: "mr.fast", current_phase: "fast_execution", feature_slug: "quick-fix" });

  const compactOut = await preCompact({ cwd: ws.project }, host);
  assert.ok(!compactOut.includes('beads_village ls(status="ready")'));
  assert.ok(!compactOut.includes(".oh-my-beads/state/"));
  const handoffText = readFileSync(join(resolveHandoffsDir(ws.project, host), "pre-compact-3000.md"), "utf8");
  assert.ok(!handoffText.includes('beads_village ls(status="ready")'));
  assert.ok(handoffText.includes("state-bridge.cjs read"));

  const startOut = await sessionStart({ cwd: ws.project, source: "compact" }, host);
  const ctx = startOut.hookSpecificOutput.additionalContext;
  assert.ok(ctx.includes("RESUME STEPS:"));
  assert.ok(!ctx.includes('beads_village ls(status="ready")'));
});

test("AUD-21: session-start re-injects project-level .oh-my-beads/handoffs/ on compact", async () => {
  const ws = workspace();
  const host = hostFor(ws, { now: () => 4000 });
  writeSession(ws, host, { active: true, mode: "mr.beads", current_phase: "phase_4_validation", feature_slug: "f" });

  // Write an older system-level handoff and a newer project-level skill handoff.
  const sysHandoffs = resolveHandoffsDir(ws.project, host);
  mkdirSync(sysHandoffs, { recursive: true });
  const sysFile = join(sysHandoffs, "pre-compact-1000.md");
  writeFileSync(sysFile, "## Older system handoff\n");
  utimesSync(sysFile, 100, 100);

  const projHandoffs = join(ws.project, ".oh-my-beads", "handoffs");
  mkdirSync(projHandoffs, { recursive: true });
  const projFile = join(projHandoffs, "phase-4.md");
  writeFileSync(projFile, "## Skill Handoff Phase 4\n- Decided: use unified handoffs\n");
  utimesSync(projFile, 200, 200);

  const out = await sessionStart({ cwd: ws.project, source: "compact" }, host);
  const ctx = out.hookSpecificOutput.additionalContext;
  assert.ok(ctx.includes("## Skill Handoff Phase 4"), "project-level handoff should be re-injected");
  assert.ok(ctx.includes("use unified handoffs"));
});

test("OPT-08: subagent-tracker records model from input.model or getModelForRole(role, host)", async () => {
  const ws = workspace();
  const host = hostFor(ws, { now: () => 1_700_000_000_000 });

  await trackSubagent({ cwd: ws.project, agent_id: "w-1", agent_type: "oh-my-beads:worker" }, host);
  await trackSubagent({ cwd: ws.project, agent_id: "a-1", agent_type: "oh-my-beads:architect" }, host);
  await trackSubagent({ cwd: ws.project, agent_id: "w-2", agent_type: "oh-my-beads:worker", model: "haiku" }, host);

  const tracking = readJsonFile(join(stateDirFor(ws, host), "subagent-tracking.json"));
  const byId = Object.fromEntries(tracking.agents.map((a) => [a.id, a]));
  assert.equal(byId["w-1"].model, "sonnet", "worker defaults to sonnet via getModelForRole");
  assert.equal(byId["a-1"].model, "opus", "architect defaults to opus in balanced profile");
  assert.equal(byId["w-2"].model, "haiku", "explicit input.model takes precedence");

  // Respects host-injected OMB_HOME config.json profile
  const ws2 = workspace();
  writeFileSync(join(ws2.ombHome, "config.json"), JSON.stringify({ profile: "economy" }));
  const host2 = hostFor(ws2, { now: () => 1_700_000_000_000 });
  await trackSubagent({ cwd: ws2.project, agent_id: "a-econ", agent_type: "oh-my-beads:architect" }, host2);
  const tracking2 = readJsonFile(join(stateDirFor(ws2, host2), "subagent-tracking.json"));
  assert.equal(tracking2.agents[0].model, "sonnet", "economy profile resolves architect to sonnet via host");
});

test("session-audit: subagent-tracker consumes pending_spawns model for non-review roles like architect", async () => {
  const ws = workspace();
  const t0 = 1_700_000_000_000;
  const host = hostFor(ws, { now: () => t0 });
  const sDir = stateDirFor(ws, host);
  mkdirSync(sDir, { recursive: true });
  writeFileSync(join(sDir, "subagent-tracking.json"), JSON.stringify({
    agents: [],
    pending_spawns: [{ role: "architect", model: "sonnet", at: new Date(t0).toISOString() }],
  }));

  await trackSubagent({ cwd: ws.project, agent_id: "arch-lite", agent_type: "oh-my-beads:architect" }, host);
  const tracking = readJsonFile(join(sDir, "subagent-tracking.json"));
  assert.equal(tracking.agents[0].model, "sonnet", "architect inherits spawned model from pending_spawns");
  assert.equal(tracking.pending_spawns, undefined, "consumed pending_spawns cleaned up");
});
