/**
 * pi port, bead ohmybeads-0lz.7 — runner flows (pi/extension/runner.ts) on the durable ledger.
 *
 *   node --test test/pi/events.test.mjs
 *
 * The runner is a fake `executeTool`; the child is a second ledger on the same file store (and, for the
 * cross-process test, a real node process) acting while the parent tool call is still pending. Nothing here
 * claims a first-model barrier or a live stock-runner run: see the skipped gap marker at the end.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { PermitStore, createCallContext, prepareCall, checkNested } from "../../pi/extension/host.ts";
import { WorkflowLedger, LEDGER_METHODS, createFileStore } from "../../pi/extension/workflow.ts";
import { withLeaseSync } from "../../scripts/workflow-lease.mjs";
import {
  PINNED_RUNNER,
  bindContextGrant,
  normalizeNative,
  createNestedLog,
  startTurnMonitor,
  checkChildDispatch,
  copyResultFile,
  createResultIngest,
  enforceTurnCap,
  expectedSessionFile,
  joinDetachedFile,
  launchDetached,
  launchForeground,
  leaseLock,
  onChildSessionStart,
  onChildShutdown,
  physicalCanon,
  resumeDetached,
  verifyAsyncStart,
  waitForReceipt,
} from "../../pi/extension/runner.ts";

const PROFILE = "pinned-profile";
const MODEL = "prov/model-1";
const THINK = "low";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-events-")));
  const project = join(root, "project");
  const sessions = join(root, "sessions");
  const state = join(root, "state");
  mkdirSync(project);
  mkdirSync(sessions);
  const rootSessionFile = join(sessions, "root.jsonl");
  const store = createFileStore(join(root, "ledger.json"), fs);
  const lock = leaseLock(withLeaseSync, state);
  const mk = () => new WorkflowLedger({ store, lock, canon: physicalCanon });
  const ledger = mk();
  assert.equal(ledger.bindRoot({ projectRoot: project, workflowId: "wf-1", sessionFile: rootSessionFile }).ok, true);
  const made = createCallContext({
    mode: "mr.beads", env: {}, projectRoot: project, workflowId: "wf-1", localSessionId: "wf-1", localCwd: project,
    permits: new PermitStore(),
  });
  assert.equal(made.ok, true);
  assert.equal(bindContextGrant(made.ctx, ledger.currentGrant()).ok, true);
  const f = {
    root, project, sessions, state, rootSessionFile, store, lock, mk, ledger, ctx: made.ctx, grant: ledger.currentGrant(),
    resultsDir: join(root, "results"), copyDir: join(root, "copies"), statusDir: join(root, "status"),
  };
  // A fake, always-installed ingestion: tests copy by hand. The live ingest test swaps in the real one.
  f.ingest = createResultIngest({ ledger }, { resultsDir: f.resultsDir, copyDir: f.copyDir });
  f.ingest = { ...f.ingest, install: () => ({ ok: true }), installed: () => true };
  mkdirSync(f.resultsDir);
  // The fake runner returns bare details; the wrapper gives them the native `{ toolCall, result, isError }` envelope
  // (nested call id `<outer call id>/1`). A fake that already returns a native envelope passes through untouched.
  f.callId = "call-1";
  f.nested = createNestedLog();
  f.deps = (executeTool, extra = {}) => ({
    ledger, ingest: f.ingest, sessionBase: join(root, "private"), profile: PROFILE, model: MODEL, thinking: THINK, turnCap: 3,
    statusDir: f.statusDir, schedule: () => ({ cancel() {} }), nested: f.nested, ...extra,
    executeTool: async (name, params, opts) => {
      const out = await executeTool(name, params, opts);
      // What a real host emits: a `tool_call` and a `tool_result` for the nested call (unless the fake emitted its own).
      const emit = (id, parent = f.callId) => {
        f.nested.record({ kind: "call", id, name: "subagent", parent });
        f.nested.record({ kind: "result", id, name: "subagent", parent });
      };
      if (out && typeof out === "object" && out.toolCall) {
        if (!f.manualNested) emit(out.toolCall.id);
        return out;
      }
      const details = out && typeof out === "object" && "details" in out ? out.details : {};
      if (!f.manualNested) emit(`${f.callId}/1`);
      return { toolCall: { id: `${f.callId}/1`, name: "subagent", arguments: params }, result: { content: [], details }, isError: false };
    },
  });
  f.ctxFor = (grant) => {
    const m = createCallContext({
      mode: "mr.beads", env: {}, projectRoot: project, workflowId: "wf-1", localSessionId: "wf-1", localCwd: project, permits: new PermitStore(),
    });
    assert.equal(m.ok, true);
    if (grant) assert.equal(bindContextGrant(m.ctx, grant).ok, true);
    return m.ctx;
  };
  f.permitOn = (ctx, toolName, input, toolCallId = "call-1") => {
    f.callId = toolCallId;
    const p = prepareCall(ctx, { toolName, input, toolCallId });
    assert.equal(p.ok, true, JSON.stringify(p));
  };
  f.permit = (toolName, input, toolCallId = "call-1") => f.permitOn(f.ctx, toolName, input, toolCallId);
  f.childStart = (childLedger, o) => onChildSessionStart({
    ledger: childLedger, cwd: project, profile: PROFILE, model: MODEL, thinking: THINK, transportFree: true, ...o,
  });
  f.writeStatus = (runId, stateName, sessionFile, turnCount = 0) => {
    mkdirSync(join(f.statusDir, runId), { recursive: true });
    writeFileSync(join(f.statusDir, runId, "status.json"), JSON.stringify({ runId, state: stateName, sessionId: rootSessionFile, steps: [{ sessionFile, turnCount }] }));
  };
  f.ready = (key, runId, file) => {
    f.writeStatus(runId, "running", file);
    const r = verifyAsyncStart({ ledger, ctx: f.ctx }, { key, statusDir: f.statusDir });
    assert.equal(r.ok, true, JSON.stringify(r));
    const a = ledger.attempt(key);
    if (a.kind === "revival") {
      assert.equal(a.state, "bound", "a revival is staged, never ready, before its own join");
      assert.equal(a.corroborated && a.bootstrapped, true);
    } else assert.equal(a.state, "ready", "the corroborated, bootstrapped child is ready");
  };
  f.putResult = (runId, file, over = {}) =>
    writeFileSync(join(f.resultsDir, `${runId}.json`), JSON.stringify({ id: runId, sessionId: rootSessionFile, sessionFile: file, state: "complete", exitCode: 0, ...over }));
  return f;
}

const childEnv = (runId, agent = "worker") => ({
  PI_SUBAGENT_CHILD: "1", PI_SUBAGENT_CHILD_AGENT: agent, PI_SUBAGENT_CHILD_INDEX: "0", PI_SUBAGENT_RUN_ID: runId, PI_SUBAGENT_PARENT_SESSION: "wf-1",
});

const SPAWN = { agent: "worker", task: "do the thing" };
const term = (runId, file, row = {}) => ({ details: { mode: "single", runId, results: [{ exitCode: 0, sessionFile: file, ...row }] } });

/** A foreground launch whose child acknowledges (as a second ledger) while the tool call is pending. */
async function fgLaunch(f, runId, callId = "call-1") {
  f.permit("omb_spawn", SPAWN, callId);
  return launchForeground(f.ctx, f.deps(async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    const started = await f.childStart(f.mk(), { env: childEnv(runId), sessionFile: file, localSessionId: `child-${runId}` });
    assert.equal(started.ok, true, JSON.stringify(started));
    return term(runId, file);
  }), { input: SPAWN, callId });
}

/** A detached attempt that is launched, acknowledged, corroborated and ready. */
async function run(f, { runId, dir, session, callId }) {
  f.permit("omb_spawn", SPAWN, callId);
  const out = await launchDetached(f.ctx, f.deps(() => ({ details: { asyncId: runId } })), { input: SPAWN, callId });
  assert.equal(out.ok, true, JSON.stringify(out));
  const file = join(f.sessions, dir, "run-0", "session.jsonl");
  const started = await f.childStart(f.mk(), { env: childEnv(runId), sessionFile: file, localSessionId: session });
  assert.equal(started.ok, true, JSON.stringify(started));
  f.ready(out.key, runId, file);
  return { key: out.key, file, runId, session };
}

/** Copy the result file and join it. */
function finish(f, r, extra = {}) {
  f.putResult(r.runId, r.file);
  assert.equal(copyResultFile({ ledger: f.ledger }, { id: r.runId, resultsDir: f.resultsDir, copyDir: f.copyDir }).ok, true);
  return joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: r.key, copyDir: f.copyDir, ...extra });
}

/** The one controlled correction: the revival acknowledges the same physical session and is corroborated. */
async function correct(f, first, newRun, callId, executeTool) {
  const resume = { action: "resume", id: first.runId };
  f.permit("omb_resume", resume, callId);
  const rev = await resumeDetached(f.ctx, f.deps(executeTool ?? (() => ({ details: { newRunIds: [newRun] } }))), { input: resume, callId });
  assert.equal(rev.ok, true, JSON.stringify(rev));
  const started = await f.childStart(f.mk(), { env: childEnv(newRun), sessionFile: first.file, localSessionId: first.session });
  assert.equal(started.ok, true, JSON.stringify(started));
  f.ready(rev.key, newRun, first.file);
  return rev;
}

async function revivalReady(f) {
  const first = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  assert.equal(finish(f, first).credit, true);
  const rev = await correct(f, first, "run-B", "call-3");
  return { first, rev };
}

test("foreground: a checked call is permitted while the foreground tool is still pending, then the terminal join credits", async () => {
  const f = fixture();
  f.permit("omb_spawn", SPAWN);
  let seen;
  const executeTool = async (name, params) => {
    assert.equal(name, "subagent");
    assert.deepEqual(Object.keys(params).sort(), ["agent", "async", "context", "sessionDir", "task"]);
    assert.equal(params.async, false);
    assert.equal(params.context, "fresh");
    const file = expectedSessionFile(params.sessionDir);
    const child = f.mk();
    const started = await f.childStart(child, { env: childEnv("run-fg"), sessionFile: file, localSessionId: "child-1" });
    assert.equal(started.ok, true, JSON.stringify(started));
    const call = checkChildDispatch(child, { childSession: "child-1", generation: 0 }, { callId: "t1", tool: "omb_beads_msg" });
    assert.equal(call.ok, true);
    assert.equal(f.mk().attempt(started.key).state, "ready");
    seen = { file, key: started.key };
    return term("run-fg", file);
  };
  const out = await launchForeground(f.ctx, f.deps(executeTool), { input: SPAWN, callId: "call-1" });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.credit, true);
  assert.equal(out.sessionFile, seen.file);
  assert.equal(f.ledger.attempt(seen.key).state, "completed");
  assert.equal(f.ledger.attempt(seen.key).calls.length, 1);
});

test("foreground: no acknowledgement means no credit, and a terminal result never supplies readiness", async () => {
  const f = fixture();
  f.permit("omb_spawn", SPAWN);
  const executeTool = (_n, params) => term("r", expectedSessionFile(params.sessionDir));
  const out = await launchForeground(f.ctx, f.deps(executeTool), { input: SPAWN, callId: "call-1" });
  assert.equal(out.ok, false);
  assert.equal(out.code, "NO_ACK");
});

test("foreground: a child on the wrong profile or the wrong file is refused and gets no credit", async () => {
  const f = fixture();
  f.permit("omb_spawn", SPAWN);
  let wrongFile;
  const executeTool = async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    const child = f.mk();
    wrongFile = await f.childStart(child, { env: childEnv("r"), sessionFile: join(dirname(dirname(file)), "other", "session.jsonl"), localSessionId: "c" });
    const badProfile = await f.childStart(child, { env: childEnv("r"), sessionFile: file, localSessionId: "c", profile: "other-profile" });
    assert.equal(badProfile.code, "WRONG_PROFILE");
    return term("r", file);
  };
  const out = await launchForeground(f.ctx, f.deps(executeTool), { input: SPAWN, callId: "call-1" });
  assert.equal(wrongFile.code, "WRONG_FILE");
  assert.equal(out.ok, false);
  assert.equal(out.credit, undefined);
});

test("foreground: a duplicate acknowledgement of the same session is refused", async () => {
  const f = fixture();
  f.permit("omb_spawn", SPAWN);
  let dup;
  const executeTool = async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    assert.equal((await f.childStart(f.mk(), { env: childEnv("r"), sessionFile: file, localSessionId: "c" })).ok, true);
    dup = await f.childStart(f.mk(), { env: childEnv("r"), sessionFile: file, localSessionId: "c" });
    return term("r", file);
  };
  const out = await launchForeground(f.ctx, f.deps(executeTool), { input: SPAWN, callId: "call-1" });
  assert.equal(dup.code, "DUPLICATE");
  assert.equal(out.ok, true);
});

test("launch refuses a caller-set host field, a missing permit and a non-root caller; nothing runs", async () => {
  const f = fixture();
  let ran = 0;
  const executeTool = () => { ran += 1; return {}; };
  f.permit("omb_spawn", SPAWN);
  assert.equal((await launchForeground(f.ctx, f.deps(executeTool), { input: { ...SPAWN, sessionDir: "/etc" }, callId: "c" })).code, "HOST_FIELD");
  assert.equal((await launchForeground(f.ctx, f.deps(executeTool), { input: { ...SPAWN, model: "x/y" }, callId: "c" })).code, "HOST_FIELD");
  const f2 = fixture();
  assert.equal((await launchForeground(f2.ctx, f2.deps(executeTool), { input: SPAWN, callId: "c" })).code, "NO_PERMIT");
  const child = createCallContext({
    mode: "mr.beads", env: childEnv("r"), projectRoot: f.project, workflowId: "wf-1", localSessionId: "child-x", localCwd: f.project,
    ack: { peerId: "p", generation: 0, localSessionId: "child-x" },
  });
  assert.equal(child.ok, true);
  assert.equal((await launchForeground(child.ctx, f.deps(executeTool), { input: SPAWN, callId: "c" })).code, "ROOT_ONLY");
  assert.equal(ran, 0);
});

test("a runner call that throws leaves a retained quarantine and no credit", async () => {
  const f = fixture();
  f.permit("omb_spawn", SPAWN);
  const out = await launchForeground(f.ctx, f.deps(() => { throw new Error("boom"); }), { input: SPAWN, callId: "call-1" });
  assert.equal(out.code, "EXECUTE_ERROR");
  assert.equal(f.ledger.protectedWorkBlocked(), true);
});

test("child exit never deactivates the root; a stale completion after a same-session rebind gets no credit and the quarantine stays", async () => {
  const f = fixture();
  f.permit("omb_spawn", SPAWN);
  let after;
  const executeTool = async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    const child = f.mk();
    assert.equal((await f.childStart(child, { env: childEnv("r"), sessionFile: file, localSessionId: "c" })).ok, true);
    after = onChildShutdown(child, { childSession: "c", generation: 0 });
    assert.equal(f.mk().bindRoot({ projectRoot: f.project, workflowId: "wf-1", sessionFile: f.rootSessionFile }).rootEpoch, 2);
    return term("r", file);
  };
  const out = await launchForeground(f.ctx, f.deps(executeTool), { input: SPAWN, callId: "call-1" });
  assert.deepEqual([after.ok, after.rootState, after.rootEpoch], [true, "active", 1]);
  assert.equal(out.ok, false);
  assert.equal(out.code, "STALE_EPOCH");
  assert.equal(f.ledger.protectedWorkBlocked(), true);
});

test("two bound pending attempts finish independently; the handle rotates but the child session is the identity", async () => {
  const f = fixture();
  const a = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-A" });
  const b = await run(f, { runId: "run-B", dir: "bbb", session: "child-B", callId: "call-B" });
  assert.notEqual(a.key, b.key);
  // Out of order: B completes first.
  assert.equal(finish(f, b).credit, true);
  assert.equal(f.ledger.attempt(a.key).state, "ready");
  assert.equal(finish(f, a).credit, true);
  assert.equal(joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: a.key, copyDir: f.copyDir }).replayed, true);
  assert.equal(copyResultFile({ ledger: f.ledger }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir }).code, "DUPLICATE_RESULT_FILES");
});

test("detached join refuses a missing, altered or wrongly keyed result file; notify text never closes anything", async () => {
  const f = fixture();
  const r = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  assert.equal(joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: r.key, copyDir: f.copyDir }).code, "MISSING_RESULT_FILE");
  assert.equal(copyResultFile({ ledger: f.ledger }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir }).code, "MISSING_RESULT_FILE");
  assert.equal(f.ledger.observeNotify("Background task completed: worker").code, "NOTIFY_NOT_EVIDENCE");
  assert.equal(f.ledger.attempt(r.key).state, "ready");
  f.putResult("run-A", r.file);
  assert.equal(copyResultFile({ ledger: f.ledger }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir }).ok, true);
  writeFileSync(join(f.copyDir, "run-A.json"), JSON.stringify({ id: "run-A", state: "complete", exitCode: 0 }));
  assert.equal(joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: r.key, copyDir: f.copyDir }).code, "ALTERED_RESULT_FILE");
  assert.equal(f.ledger.attempt(r.key).receipt, null);
});

test("detached join refuses a tampered id and a wrong parent session", async () => {
  for (const tamper of [{ id: "run-X" }, { sessionId: "/elsewhere/root.jsonl" }]) {
    const f = fixture();
    const r = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
    const body = { id: "run-A", ...tamper };
    f.putResult(body.id, r.file, tamper);
    assert.equal(copyResultFile({ ledger: f.ledger }, { id: body.id, resultsDir: f.resultsDir, copyDir: f.copyDir }).ok, true);
    const joined = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: r.key, copyDir: f.copyDir });
    assert.equal(joined.ok, false);
    assert.notEqual(f.ledger.attempt(r.key).state, "completed");
  }
});

test("real detached correction: same child session, new generation, rotated handle, matching selection, turn cap", async () => {
  const f = fixture();
  const first = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  assert.equal(finish(f, first).credit, true);
  const other = await run(f, { runId: "run-C", dir: "ccc", session: "child-C", callId: "call-2" });
  const resume = { action: "resume", id: "run-A", message: "fix it" };
  f.permit("omb_resume", resume, "call-3");
  let sent;
  const rev = await resumeDetached(f.ctx, f.deps((_n, params) => { sent = params; return { details: { newRunIds: ["run-B"] } }; }), { input: resume, callId: "call-3" });
  assert.equal(rev.ok, true, JSON.stringify(rev));
  assert.deepEqual(sent, { action: "resume", id: "run-A", message: "fix it" });
  assert.equal(rev.generation, 1);
  assert.equal(rev.runId, "run-B");
  const wrong = await f.childStart(f.mk(), { env: childEnv("run-B"), sessionFile: first.file, localSessionId: "child-A", model: "prov/other" });
  assert.equal(wrong.code, "MODEL_MISMATCH");
  f.ledger.reload();
  assert.equal(f.ledger.attempt(rev.key).state, "quarantined");
  assert.equal(f.ledger.attempt(other.key).state, "ready");
  assert.equal(finish(f, other).credit, true);
});

test("revival that matches: credit within the cap, none above it; the other bound run is untouched", async () => {
  for (const [turns, credit] of [[2, true], [4, false]]) {
    const f = fixture();
    const { first, rev } = await revivalReady(f);
    f.putResult("run-B", first.file);
    f.writeStatus("run-B", "complete", first.file, turns);
    assert.equal(copyResultFile({ ledger: f.ledger }, { id: "run-B", resultsDir: f.resultsDir, copyDir: f.copyDir }).ok, true);
    const joined = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: rev.key, copyDir: f.copyDir, statusDir: f.statusDir });
    assert.equal(joined.ok, true, JSON.stringify(joined));
    assert.equal(joined.credit, credit);
    const again = { action: "resume", id: "run-B" };
    f.permit("omb_resume", again, "call-4");
    assert.equal((await resumeDetached(f.ctx, f.deps(() => ({ details: { newRunIds: ["run-D"] } })), { input: again, callId: "call-4" })).code, "REVIVAL_LIMIT");
  }
});

test("resume refuses a selection that differs from the child's acknowledged model before the runner runs", async () => {
  const f = fixture();
  const first = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  finish(f, first);
  const resume = { action: "resume", id: "run-A" };
  let ran = 0;
  f.permit("omb_resume", resume, "call-3");
  assert.equal((await resumeDetached(f.ctx, f.deps(() => { ran += 1; return {}; }, { model: "prov/other" }), { input: resume, callId: "call-3" })).code, "MODEL_MISMATCH");
  f.permit("omb_resume", resume, "call-4");
  assert.equal((await resumeDetached(f.ctx, f.deps(() => { ran += 1; return {}; }, { turnCap: null }), { input: resume, callId: "call-4" })).code, "TURN_CAP_REQUIRED");
  assert.equal((await resumeDetached(f.ctx, f.deps(() => { ran += 1; return {}; }), { input: { ...resume, model: "x/y" }, callId: "c" })).code, "HOST_FIELD");
  assert.equal(ran, 0);
});

test("omb_wait reads the durable receipt: PENDING yields, COMPLETE credits, a quarantined attempt does not", async () => {
  const f = fixture();
  f.permit("omb_spawn", SPAWN);
  const out = await launchDetached(f.ctx, f.deps(() => ({ details: { asyncId: "run-A" } })), { input: SPAWN, callId: "call-1" });
  let t = 0;
  const clock = { now: () => t, sleep: async (ms) => { t += ms; }, ctx: f.ctx };
  assert.deepEqual(await waitForReceipt({ ledger: f.ledger, ...clock }, { key: out.key, timeoutMs: 100 }), { ok: true, status: "PENDING" });
  f.ledger.quarantine(out.key, "TEST", "x");
  assert.equal((await waitForReceipt({ ledger: f.ledger, ...clock }, { key: out.key, timeoutMs: 100 })).code, "NO_CREDIT");
  assert.equal((await waitForReceipt({ ledger: f.ledger, ...clock }, { key: "nope#0", timeoutMs: 0 })).code, "NO_ATTEMPT");
  const g = fixture();
  const r = await run(g, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  finish(g, r);
  assert.deepEqual(await waitForReceipt({ ledger: g.ledger, ctx: g.ctx }, { key: r.key, timeoutMs: 0 }), { ok: true, status: "COMPLETE", credit: true });
});

test("transport-free and bootstrap readiness: exactly one, and a bad init receipt quarantines", async () => {
  const launch = async () => {
    const f = fixture();
    f.permit("omb_spawn", SPAWN);
    const out = await launchDetached(f.ctx, f.deps(() => ({ details: { asyncId: "run-A" } })), { input: SPAWN, callId: "call-1" });
    return { f, out, file: join(f.sessions, "aaa", "run-0", "session.jsonl") };
  };
  const a = await launch();
  const neither = await a.f.childStart(a.f.mk(), { env: childEnv("run-A"), sessionFile: a.file, localSessionId: "c", transportFree: false });
  assert.equal(neither.code, "BOOTSTRAP_FAILED");
  a.f.ledger.reload();
  assert.equal(a.f.ledger.attempt(a.out.key).state, "quarantined");
  const b = await launch();
  const bad = await b.f.childStart(b.f.mk(), { env: childEnv("run-A"), sessionFile: b.file, localSessionId: "c", transportFree: false, bootstrap: () => ({ ok: true, operation: "init", modelTurn: true, connectionId: "x" }) });
  assert.equal(bad.code, "BOOTSTRAP_FAILED");
  const c = await launch();
  const good = await c.f.childStart(c.f.mk(), {
    env: childEnv("run-A"), sessionFile: c.file, localSessionId: "c", transportFree: false,
    bootstrap: () => ({ ok: true, operation: "init", modelTurn: false, connectionId: "conn-1", workspace: "w", team: "t" }), expectInit: { workspace: "w", team: "t" },
  });
  assert.equal(good.ok, true, JSON.stringify(good));
});

test("a child with no runner marker acknowledges nothing", async () => {
  const f = fixture();
  const r = await f.childStart(f.mk(), { env: {}, sessionFile: join(f.sessions, "x", "run-0", "session.jsonl"), localSessionId: "c" });
  assert.equal(r.code, "NOT_A_CHILD");
});

// ------------------------------------------------------------ review round 2

test("P1-1: the grant is bound to the calling context: a stale context cannot launch even with NO outstanding attempt, and an unbound one has no grant", async () => {
  const f = fixture(); // no attempt exists, so the rebind below leaves no retained quarantine to mask the stale context
  assert.equal(f.mk().bindRoot({ projectRoot: f.project, workflowId: "wf-1", sessionFile: f.rootSessionFile }).rootEpoch, 2);
  f.ledger.reload();
  assert.equal(f.ledger.protectedWorkBlocked(), false, "nothing was outstanding, so nothing blocks");
  let ran = 0;
  const ex = () => { ran += 1; return {}; };
  f.permit("omb_spawn", SPAWN, "call-1");
  assert.equal((await launchForeground(f.ctx, f.deps(ex), { input: SPAWN, callId: "call-1" })).code, "STALE_EPOCH", "the old context cannot borrow the new epoch");
  f.permit("omb_spawn", SPAWN, "call-2");
  assert.equal((await launchDetached(f.ctx, f.deps(ex), { input: SPAWN, callId: "call-2" })).code, "STALE_EPOCH");
  assert.equal(ran, 0, "no runner call was made");
  const unbound = f.ctxFor(null);
  f.permitOn(unbound, "omb_spawn", SPAWN, "call-3");
  assert.equal((await launchForeground(unbound, f.deps(ex), { input: SPAWN, callId: "call-3" })).code, "NO_GRANT");
  assert.equal((await waitForReceipt({ ledger: f.ledger, ctx: unbound }, { key: "x#0", timeoutMs: 0 })).code, "NO_GRANT");
  assert.equal((await waitForReceipt({ ledger: f.ledger, ctx: f.ctx }, { key: "x#0", timeoutMs: 0 })).code, "STALE_EPOCH");
  assert.equal(bindContextGrant(f.ctx, f.mk().currentGrant()).code, "GRANT_BOUND", "a bound context cannot be re-pointed");
  const fresh = f.ctxFor(f.mk().currentGrant());
  f.permitOn(fresh, "omb_spawn", SPAWN, "call-4");
  await launchForeground(fresh, f.deps(ex), { input: SPAWN, callId: "call-4" });
  assert.equal(ran, 1, "a context bound to the new grant does reach the runner");
});

test("P1-1: after a rebind with an outstanding attempt, an old-root launch, a blocked new-root launch and a prior-epoch wait are all refused", async () => {
  const f = fixture();
  const fg = await fgLaunch(f, "run-fg");
  assert.equal(fg.credit, true);
  f.permit("omb_spawn", SPAWN, "call-2");
  assert.equal((await launchDetached(f.ctx, f.deps(() => ({ details: { asyncId: "run-L" } })), { input: SPAWN, callId: "call-2" })).ok, true);
  assert.equal(f.mk().bindRoot({ projectRoot: f.project, workflowId: "wf-1", sessionFile: f.rootSessionFile }).rootEpoch, 2);
  const g2 = f.mk().currentGrant();
  assert.equal(g2.epoch, 2);
  const c2 = f.ctxFor(g2);
  let ran = 0;
  const ex = () => { ran += 1; return {}; };
  f.permit("omb_spawn", SPAWN, "call-3");
  assert.equal((await launchForeground(f.ctx, f.deps(ex), { input: SPAWN, callId: "call-3" })).code, "STALE_EPOCH");
  f.permit("omb_spawn", SPAWN, "call-4");
  assert.equal((await launchDetached(f.ctx, f.deps(ex), { input: SPAWN, callId: "call-4" })).code, "STALE_EPOCH");
  f.permitOn(c2, "omb_spawn", SPAWN, "call-5");
  assert.equal((await launchForeground(c2, f.deps(ex), { input: SPAWN, callId: "call-5" })).code, "PROTECTED_WORK_BLOCKED");
  f.permitOn(c2, "omb_spawn", SPAWN, "call-6");
  assert.equal((await launchDetached(c2, f.deps(ex), { input: SPAWN, callId: "call-6" })).code, "PROTECTED_WORK_BLOCKED");
  assert.equal(ran, 0, "no runner call was made");
  assert.equal((await waitForReceipt({ ledger: f.ledger, ctx: f.ctx }, { key: fg.key, timeoutMs: 0 })).code, "STALE_EPOCH");
  assert.equal((await waitForReceipt({ ledger: f.ledger, ctx: c2 }, { key: fg.key, timeoutMs: 0 })).code, "STALE_EPOCH", "no prior-epoch receipt credit");
});

test("P1-2: a child in another process cannot overwrite a root rebind, and a held lease refuses without writing", async () => {
  const f = fixture();
  const sessionDir = join(f.root, "private", "w1");
  const file = expectedSessionFile(sessionDir);
  const p = f.ledger.registerPending({
    callId: "c", peerId: "worker-w1", generation: 0, role: "worker", agent: "worker", mode: "foreground", index: 0, cwd: f.project,
    profile: PROFILE, sessionDir, sessionFile: file, grant: f.grant,
  });
  assert.equal(p.ok, true, JSON.stringify(p));
  const repo = new URL("../../", import.meta.url);
  const cfg = {
    workflow: new URL("pi/extension/workflow.ts", repo).href, runner: new URL("pi/extension/runner.ts", repo).href,
    lease: new URL("scripts/workflow-lease.mjs", repo).href, ledger: join(f.root, "ledger.json"), state: f.state,
    acked: join(f.root, "acked.flag"), go: join(f.root, "go.flag"),
    ack: { sessionFile: file, localSessionId: "child-x", cwd: f.project, profile: PROFILE, index: 0, role: "worker", agent: "worker", runIdHint: "r1" },
  };
  const script = join(f.root, "child.mjs");
  writeFileSync(script, `
import * as fs from "node:fs";
const cfg = JSON.parse(process.argv[2]);
const { WorkflowLedger, createFileStore } = await import(cfg.workflow);
const { physicalCanon, leaseLock } = await import(cfg.runner);
const { withLeaseSync } = await import(cfg.lease);
const ledger = new WorkflowLedger({ store: createFileStore(cfg.ledger, fs), lock: leaseLock(withLeaseSync, cfg.state), canon: physicalCanon });
const acked = ledger.acknowledge(cfg.ack);
fs.writeFileSync(cfg.acked, "1");
while (!fs.existsSync(cfg.go)) await new Promise((r) => setTimeout(r, 10));
const ready = ledger.commitReadiness(acked.key, { epoch: acked.rootEpoch, generation: acked.generation });
console.log(JSON.stringify({ acked: acked.ok, ready }));
`);
  const child = spawn(process.execPath, [script, JSON.stringify(cfg)], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  const closed = new Promise((res) => child.on("close", res));
  for (let i = 0; i < 500 && !existsSync(cfg.acked); i++) await sleep(20);
  assert.equal(existsSync(cfg.acked), true, `the child never acknowledged: ${err}`);
  // The root rebinds between the child's acknowledgement and its readiness commit.
  assert.equal(f.mk().bindRoot({ projectRoot: f.project, workflowId: "wf-1", sessionFile: f.rootSessionFile }).rootEpoch, 2);
  writeFileSync(cfg.go, "1");
  assert.equal(await closed, 0, err);
  const result = JSON.parse(out.trim().split("\n").pop());
  assert.equal(result.acked, true);
  assert.equal(result.ready.code, "STALE_EPOCH");
  const after = f.mk();
  assert.equal(after.rootState().rootEpoch, 2, "the child's old draft did not erase the new epoch");
  assert.equal(after.attempt(p.key).state, "stale");
  assert.equal(after.quarantineEntries().some((q) => q.code === "EPOCH_ROTATED" && q.retained), true, "the retained quarantine survived");
  // A held lease: the mutation waits out its budget, refuses and writes nothing.
  const quick = new WorkflowLedger({ store: f.store, lock: leaseLock(withLeaseSync, f.state, { budgetMs: 50 }), canon: physicalCanon });
  const held = withLeaseSync(f.state, () => quick.endRoot(), { create: true });
  assert.equal(held.ok, true);
  assert.equal(held.value.code, "LEASE_TIMEOUT");
  assert.equal(f.mk().rootState().rootState, "active");
});

test("P1-4: a paused, detached, interrupted, multi-row, handle-mismatched or aborted foreground return gets no credit", async () => {
  const shapes = [
    ["interrupted", (file) => term("run-fg", file, { interrupted: true }), "NONTERMINAL"],
    ["detached", (file) => term("run-fg", file, { detached: true, detachedReason: "intercom coordination" }), "NONTERMINAL"],
    ["timed out", (file) => term("run-fg", file, { timedOut: true }), "NONTERMINAL"],
    ["not single", (file) => ({ details: { runId: "run-fg", results: [{ exitCode: 0, sessionFile: file }] } }), "NONTERMINAL"],
    ["two rows", (file) => ({ details: { mode: "single", runId: "run-fg", results: [{ exitCode: 0, sessionFile: file }, { exitCode: 0, sessionFile: file }] } }), "NONTERMINAL"],
    ["handle mismatch", (file) => term("other-run", file), "HANDLE_MISMATCH"],
    ["no handle", (file) => ({ details: { mode: "single", results: [{ exitCode: 0, sessionFile: file }] } }), "HANDLE_MISSING"],
  ];
  for (const [name, shape, code] of shapes) {
    const f = fixture();
    f.permit("omb_spawn", SPAWN);
    const out = await launchForeground(f.ctx, f.deps(async (_n, params) => {
      const file = expectedSessionFile(params.sessionDir);
      assert.equal((await f.childStart(f.mk(), { env: childEnv("run-fg"), sessionFile: file, localSessionId: "c" })).ok, true);
      return shape(file);
    }), { input: SPAWN, callId: "call-1" });
    assert.equal(out.code, code, name);
    assert.equal(out.credit, undefined, name);
    const a = Object.values(f.ledger.snapshot().attempts)[0];
    assert.equal(a.state, "quarantined", name);
    assert.equal(a.receipt, null, name);
  }
  // The host signal and the absolute deadline are rechecked on return.
  const f = fixture();
  const ac = new AbortController();
  f.permit("omb_spawn", SPAWN);
  const aborted = await launchForeground(f.ctx, f.deps(async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    await f.childStart(f.mk(), { env: childEnv("run-fg"), sessionFile: file, localSessionId: "c" });
    ac.abort();
    return term("run-fg", file);
  }, { signal: ac.signal }), { input: SPAWN, callId: "call-1" });
  assert.equal(aborted.code, "ABORTED_OR_LATE");
  const g = fixture();
  let now = 0;
  g.permit("omb_spawn", SPAWN);
  const late = await launchForeground(g.ctx, g.deps(async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    await g.childStart(g.mk(), { env: childEnv("run-fg"), sessionFile: file, localSessionId: "c" });
    now = 200;
    return term("run-fg", file);
  }, { deadline: 100, clock: () => now }), { input: SPAWN, callId: "call-1" });
  assert.equal(late.code, "ABORTED_OR_LATE");
});

test("P1-5: a spawn payload that carries runner management or any unknown field is refused before the permit or the runner", async () => {
  const f = fixture();
  let calls = [];
  const ex = (_n, params) => { calls.push(params); return {}; };
  f.permit("omb_spawn", SPAWN, "call-1");
  for (const extra of [{ action: "interrupt", id: "run-9" }, { schedule: "x" }, { profile: "x" }, { control: {} }, { runId: "run-9" }, { prompt: "x" }]) {
    const input = { ...SPAWN, ...extra };
    assert.equal((await launchForeground(f.ctx, f.deps(ex), { input, callId: "call-1" })).code, "SPAWN_FIELD", JSON.stringify(extra));
    assert.equal((await launchDetached(f.ctx, f.deps(ex), { input, callId: "call-1" })).code, "SPAWN_FIELD", JSON.stringify(extra));
  }
  assert.equal((await launchDetached(f.ctx, f.deps(ex), { input: { ...SPAWN, tasks: [] }, callId: "call-1" })).code, "SPAWN_SHAPE");
  assert.equal(calls.length, 0, "the runner was never invoked");
  // The permit was not consumed by any refusal: the exact valid shape still spends it once.
  assert.equal(checkNested(f.ctx, { target: "Agent", args: SPAWN }).ok, true);
});

test("P1-6: results are captured by a live directory watch before the runner unlinks them, for both generations; notify alone never credits", async () => {
  const f = fixture();
  f.resultsDir = join(f.root, "live-results");
  f.copyDir = join(f.root, "live-copies");
  const ingest = createResultIngest({ ledger: f.ledger }, { resultsDir: f.resultsDir, copyDir: f.copyDir });
  f.ingest = ingest;
  try {
    assert.equal(ingest.install().ok, true);
    const captured = async (id) => {
      for (let i = 0; i < 200 && !ingest.captured(id); i++) await sleep(20);
      assert.equal(ingest.captured(id), true, `not captured: ${ingest.errors().join(",")}`);
    };
    const first = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
    f.putResult("run-A", first.file);
    const bodyA = readFileSync(join(f.resultsDir, "run-A.json"), "utf8");
    await captured("run-A");
    unlinkSync(join(f.resultsDir, "run-A.json")); // the runner's own removal
    assert.equal(readFileSync(join(f.copyDir, "run-A.json"), "utf8"), bodyA, "the original bytes were kept");
    assert.equal(joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: first.key, copyDir: f.copyDir }).credit, true);
    const rev = await correct(f, first, "run-B", "call-3");
    f.writeStatus("run-B", "complete", first.file, 1);
    f.putResult("run-B", first.file);
    const bodyB = readFileSync(join(f.resultsDir, "run-B.json"), "utf8");
    await captured("run-B");
    unlinkSync(join(f.resultsDir, "run-B.json"));
    assert.equal(readFileSync(join(f.copyDir, "run-B.json"), "utf8"), bodyB);
    assert.equal(joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: rev.key, copyDir: f.copyDir, statusDir: f.statusDir }).credit, true);
    // A notify with no result file is a wake-up only.
    const third = await run(f, { runId: "run-C", dir: "ccc", session: "child-C", callId: "call-4" });
    assert.equal(f.ledger.observeNotify("Background task completed: worker").code, "NOTIFY_NOT_EVIDENCE");
    assert.equal(ingest.captured("run-C"), false);
    assert.equal(f.ledger.copyDigest("run-C"), null);
    assert.deepEqual(await waitForReceipt({ ledger: f.ledger, ctx: f.ctx }, { key: third.key, timeoutMs: 0 }), { ok: true, status: "PENDING" });
  } finally {
    ingest.stop();
  }
});

test("P1-6: the fixture-init sentinel is acknowledged before the foreground terminal result, and a bad one gets no credit", async () => {
  const f = fixture();
  const order = [];
  f.permit("omb_spawn", SPAWN);
  const out = await launchForeground(f.ctx, f.deps(async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    const started = await f.childStart(f.mk(), {
      env: childEnv("run-fg"), sessionFile: file, localSessionId: "c", transportFree: false,
      bootstrap: () => { order.push("init"); return { ok: true, operation: "init", modelTurn: false, connectionId: "conn-1" }; },
    });
    assert.equal(started.ok, true, JSON.stringify(started));
    order.push("terminal");
    return term("run-fg", file);
  }), { input: SPAWN, callId: "call-1" });
  assert.equal(out.credit, true);
  assert.deepEqual(order, ["init", "terminal"]);
  const g = fixture();
  g.permit("omb_spawn", SPAWN);
  const bad = await launchForeground(g.ctx, g.deps(async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    await g.childStart(g.mk(), { env: childEnv("run-fg"), sessionFile: file, localSessionId: "c", transportFree: false, bootstrap: () => ({ ok: false }) });
    return term("run-fg", file);
  }), { input: SPAWN, callId: "call-1" });
  assert.equal(bad.ok, false);
  assert.equal(bad.credit, undefined);
});

test("P1-7: the monitor wired by resume stops an over-cap revival with no manual helper call; its dispatch stays locked and it gets no credit", async () => {
  const f = fixture();
  const first = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  assert.equal(finish(f, first).credit, true);
  const calls = [];
  const ex = (name, params) => {
    calls.push([name, params]);
    if (params.action === "resume") return { details: { newRunIds: ["run-B"] } };
    if (params.action === "interrupt") f.writeStatus("run-B", "complete", first.file, 4);
    return { details: {} };
  };
  let scheduled = null;
  const resume = { action: "resume", id: "run-A" };
  f.permit("omb_resume", resume, "call-3");
  const rev = await resumeDetached(f.ctx, f.deps(ex, { schedule: (fn) => { scheduled = fn; return { cancel() {} }; } }), { input: resume, callId: "call-3" });
  assert.equal(rev.ok, true, JSON.stringify(rev));
  assert.equal(typeof scheduled, "function", "resume itself starts the root monitor");
  const started = await f.childStart(f.mk(), { env: childEnv("run-B"), sessionFile: first.file, localSessionId: first.session });
  assert.equal(started.ok, true, JSON.stringify(started));
  f.ready(rev.key, "run-B", first.file);
  assert.equal(checkChildDispatch(f.mk(), { childSession: "child-A", generation: 1 }, { callId: "t", tool: "x" }).code, "REVIVAL_LOCKED");
  f.writeStatus("run-B", "running", first.file, 3);
  await rev.monitor.tick();
  assert.deepEqual(calls.map((c) => c[1].action), ["resume"], "at the cap nothing is interrupted");
  f.writeStatus("run-B", "running", first.file, 4);
  await rev.monitor.tick();
  assert.deepEqual(calls.map((c) => c[1].action), ["resume", "interrupt"]);
  assert.deepEqual(calls[1], ["subagent", { action: "interrupt", id: "run-B" }]);
  f.ledger.reload();
  assert.equal(f.ledger.attempt(rev.key).state, "quarantined");
  assert.equal(f.ledger.attempt(rev.key).reasons.includes("TURN_CAP_EXCEEDED"), true);
  assert.equal(checkChildDispatch(f.mk(), { childSession: "child-A", generation: 1 }, { callId: "t", tool: "x" }).code, "REVIVAL_LOCKED");
  f.putResult("run-B", first.file);
  f.writeStatus("run-B", "complete", first.file, 1);
  copyResultFile({ ledger: f.ledger }, { id: "run-B", resultsDir: f.resultsDir, copyDir: f.copyDir });
  const joined = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: rev.key, copyDir: f.copyDir, statusDir: f.statusDir });
  assert.equal(joined.ok, false);
  assert.equal(f.ledger.attempt(rev.key).receipt, null);
});

test("P1-7: an interrupt acknowledgement is not a stop; unreadable evidence, a failed stop and a status for another file or parent get no credit", async () => {
  const noop = () => ({ details: {} });
  // "Interrupt requested" while the status still says running: requested, not stopped.
  const f = fixture();
  const { first, rev } = await revivalReady(f);
  f.writeStatus("run-B", "running", first.file, 9);
  const asked = await enforceTurnCap({ ledger: f.ledger, executeTool: noop }, { key: rev.key, statusDir: f.statusDir });
  assert.deepEqual([asked.code, asked.stopped, asked.requested], ["TURN_CAP_EXCEEDED", false, true]);
  // Unreadable evidence quarantines when strict, and when the monitor grace is used up.
  const g = fixture();
  const gr = await revivalReady(g);
  const none = await enforceTurnCap({ ledger: g.ledger, executeTool: noop }, { key: gr.rev.key, statusDir: join(g.root, "no-status") });
  assert.equal(none.code, "TURN_EVIDENCE_UNAVAILABLE");
  assert.equal(g.ledger.attempt(gr.rev.key).state, "quarantined");
  const m = fixture();
  const mr = await revivalReady(m);
  const mon = startTurnMonitor({ ledger: m.ledger, executeTool: noop, schedule: () => ({ cancel() {} }), graceTicks: 0 }, { key: mr.rev.key, statusDir: join(m.root, "no-status") });
  await mon.tick();
  assert.equal(m.ledger.attempt(mr.rev.key).state, "quarantined");
  // A control path that throws is a failed stop.
  const h = fixture();
  const hr = await revivalReady(h);
  h.writeStatus("run-B", "running", hr.first.file, 9);
  const stuck = await enforceTurnCap({ ledger: h.ledger, executeTool: () => { throw new Error("no control path"); } }, { key: hr.rev.key, statusDir: h.statusDir });
  assert.equal(stuck.code, "TURN_STOP_FAILED");
  assert.equal(stuck.stopped, false);
  // The right handle with the wrong child file, then the wrong parent session.
  for (const [name, over] of [["file", { sessionFile: "/elsewhere/x/session.jsonl" }], ["parent", { sessionId: "/s/other/root.jsonl" }]]) {
    const k = fixture();
    const kr = await revivalReady(k);
    mkdirSync(join(k.statusDir, "run-B"), { recursive: true });
    writeFileSync(join(k.statusDir, "run-B", "status.json"), JSON.stringify({
      runId: "run-B", state: "running", sessionId: k.rootSessionFile, steps: [{ sessionFile: over.sessionFile ?? kr.first.file, turnCount: 1 }], ...(over.sessionId ? { sessionId: over.sessionId } : {}),
    }));
    const out = await enforceTurnCap({ ledger: k.ledger, executeTool: noop }, { key: kr.rev.key, statusDir: k.statusDir });
    assert.equal(out.code, "TURN_STATUS_MISMATCH", name);
    assert.equal(k.ledger.attempt(kr.rev.key).state, "quarantined", name);
  }
});

test("P2: an exact replay of a denied over-cap completion stays credit:false and leaves the quarantine unchanged", async () => {
  const f = fixture();
  const { first, rev } = await revivalReady(f);
  f.putResult("run-B", first.file);
  f.writeStatus("run-B", "complete", first.file, 4);
  assert.equal(copyResultFile({ ledger: f.ledger }, { id: "run-B", resultsDir: f.resultsDir, copyDir: f.copyDir }).ok, true);
  const join1 = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: rev.key, copyDir: f.copyDir, statusDir: f.statusDir });
  assert.deepEqual([join1.ok, join1.credit], [true, false]);
  const before = JSON.stringify(f.ledger.quarantineEntries());
  const join2 = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: rev.key, copyDir: f.copyDir, statusDir: f.statusDir });
  assert.deepEqual([join2.ok, join2.credit, join2.replayed], [true, false, true]);
  assert.equal(JSON.stringify(f.ledger.quarantineEntries()), before);
  assert.equal(f.ledger.protectedWorkBlocked(), false);
});

test("P1-3: a different literal agent with the same role is refused; a matching status with no current copy never joins a revival", async () => {
  const f = fixture();
  f.permit("omb_spawn", SPAWN);
  const out = await launchDetached(f.ctx, f.deps(() => ({ details: { asyncId: "run-A" } })), { input: SPAWN, callId: "call-1" });
  const file = join(f.sessions, "aaa", "run-0", "session.jsonl");
  const other = await f.childStart(f.mk(), { env: childEnv("run-A", "oh-my-beads:worker"), sessionFile: file, localSessionId: "c" });
  assert.equal(other.code, "WRONG_AGENT");
  f.ledger.reload();
  assert.equal(f.ledger.attempt(out.key).state, "quarantined");
  const g = fixture();
  const { first, rev } = await revivalReady(g);
  g.writeStatus("run-B", "complete", first.file, 1);
  const noCopy = joinDetachedFile({ ledger: g.ledger, ctx: g.ctx }, { key: rev.key, copyDir: g.copyDir, statusDir: g.statusDir });
  assert.equal(noCopy.code, "MISSING_RESULT_FILE", "the prior generation's copy does not stand in for the revival's own");
  assert.equal(g.ledger.attempt(rev.key).receipt, null);
});

test("P1-4: the native envelope is normalized and pinned to the guarded outer call; a wrong parent, tool or flat shape is refused", async () => {
  const native = (callId, file, runId, over = {}) => ({
    toolCall: { id: `${callId}/1`, name: "subagent", arguments: {} },
    result: { content: [], details: { mode: "single", runId, results: [{ exitCode: 0, sessionFile: file }] } },
    isError: false, ...over,
  });
  const f = fixture();
  f.permit("omb_spawn", SPAWN, "call-1");
  const ok = await launchForeground(f.ctx, f.deps(async (_n, params) => {
    const file = expectedSessionFile(params.sessionDir);
    assert.equal((await f.childStart(f.mk(), { env: childEnv("run-fg"), sessionFile: file, localSessionId: "c" })).ok, true);
    return native("call-1", file, "run-fg");
  }), { input: SPAWN, callId: "call-1" });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.credit, true);
  for (const [name, mkOutcome, code] of [
    ["wrong parent", (file) => native("other-call", file, "run-fg"), "NESTED_PARENT"],
    ["wrong tool", (file) => native("call-1", file, "run-fg", { toolCall: { id: "call-1/1", name: "bash" } }), "NESTED_TOOL"],
  ]) {
    const g = fixture();
    g.permit("omb_spawn", SPAWN, "call-1");
    const bad = await launchForeground(g.ctx, g.deps(async (_n, params) => {
      const file = expectedSessionFile(params.sessionDir);
      await g.childStart(g.mk(), { env: childEnv("run-fg"), sessionFile: file, localSessionId: "c" });
      return mkOutcome(file);
    }), { input: SPAWN, callId: "call-1" });
    assert.equal(bad.code, code, name);
    assert.equal(Object.values(g.ledger.snapshot().attempts)[0].receipt, null, name);
  }
  const proofOf = (events) => {
    const log = createNestedLog();
    for (const e of events) log.record(e);
    return { log, mark: 0 };
  };
  const seen = (id, parent = "call-1") => [{ kind: "call", id, name: "subagent", parent }, { kind: "result", id, name: "subagent", parent }];
  assert.equal(normalizeNative({ details: { mode: "single" } }, "call-1", proofOf([])).code, "NATIVE_OUTCOME");
  assert.equal(normalizeNative(native("call-1", "/f", "r"), "call-1", proofOf(seen("call-1/1"))).ok, true);
  // Exact id, not a prefix: the host emitted call-1/1 but the outcome names a same-parent sibling or a descendant.
  assert.equal(normalizeNative({ ...native("call-1", "/f", "r"), toolCall: { id: "call-1/7", name: "subagent" } }, "call-1", proofOf(seen("call-1/1"))).code, "NESTED_ID");
  assert.equal(normalizeNative({ ...native("call-1", "/f", "r"), toolCall: { id: "call-1/7/1", name: "subagent" } }, "call-1", proofOf(seen("call-1/1"))).code, "NESTED_ID");
  // Two nested subagent calls under one outer call are ambiguous.
  assert.equal(normalizeNative(native("call-1", "/f", "r"), "call-1", proofOf([...seen("call-1/1"), ...seen("call-1/2")])).code, "NESTED_AMBIGUOUS");
  // No observed nested call, or no tool_result for it.
  assert.equal(normalizeNative(native("call-1", "/f", "r"), "call-1", proofOf([])).code, "NESTED_UNOBSERVED");
  assert.equal(normalizeNative(native("call-1", "/f", "r"), "call-1", proofOf(seen("call-1/1").slice(0, 1))).code, "NESTED_UNOBSERVED");
  // A descendant (parent call-1/7) never counts as a call of the outer call.
  assert.equal(normalizeNative({ ...native("call-1", "/f", "r"), toolCall: { id: "call-1/7/1", name: "subagent" } }, "call-1", proofOf(seen("call-1/7/1", "call-1/7"))).code, "NESTED_UNOBSERVED");
});

test("P2: a lease timeout after capture leaves a staged snapshot; registration, digest and join recover after the runner unlinked the source", async () => {
  const f = fixture();
  const r = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  f.putResult("run-A", r.file);
  const source = join(f.resultsDir, "run-A.json");
  const bytes = readFileSync(source, "utf8");
  const quick = new WorkflowLedger({ store: f.store, lock: leaseLock(withLeaseSync, f.state, { budgetMs: 50 }), canon: physicalCanon });
  const held = withLeaseSync(f.state, () => {
    const c = copyResultFile({ ledger: quick }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir });
    unlinkSync(source); // the runner's own removal, before the lease is released
    return c;
  }, { create: true });
  assert.equal(held.ok, true);
  assert.equal(held.value.code, "LEASE_TIMEOUT");
  f.ledger.reload();
  assert.equal(f.ledger.copyDigest("run-A"), null, "not registered while the lease was held");
  assert.equal(existsSync(source), false);
  const again = copyResultFile({ ledger: f.ledger }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(f.ledger.copyDigest("run-A"), createHash("sha256").update(bytes).digest("hex"));
  assert.equal(readFileSync(join(f.copyDir, "run-A.json"), "utf8"), bytes, "the original bytes");
  assert.equal(joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: r.key, copyDir: f.copyDir }).credit, true);
});

test("P2-1: an empty or non-string result id never falls back to a matching runId", async () => {
  for (const id of ["", 7]) {
    const f = fixture();
    const r = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
    const body = JSON.stringify({ id, runId: "run-A", sessionId: f.rootSessionFile, sessionFile: r.file, state: "complete", exitCode: 0 });
    writeFileSync(join(f.resultsDir, "run-A.json"), body);
    assert.equal(copyResultFile({ ledger: f.ledger }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir }).ok, true);
    const out = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: r.key, copyDir: f.copyDir });
    assert.equal(out.ok, false, JSON.stringify(id));
    assert.notEqual(f.ledger.attempt(r.key).state, "completed", JSON.stringify(id));
  }
});

// ------------------------------------------------------------ installed runner proof

const installed = process.env.PI_SUBAGENTS_DIR || join(homedir(), ".pi", "agent", "npm", "node_modules", "pi-subagents");
const skipInstalled = existsSync(join(installed, "package.json")) ? false : `pi-subagents is not installed at ${installed}`;

test("installed source check (a source regex, not a live run): the pinned pi-subagents derives the paths and fields the ledger relies on", { skip: skipInstalled }, () => {
  const pkg = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  assert.equal(pkg.name, PINNED_RUNNER.name);
  assert.equal(pkg.version, PINNED_RUNNER.version);
  const read = (p) => readFileSync(join(installed, p), "utf8");
  const executor = read("src/runs/foreground/subagent-executor.ts");
  assert.match(executor, /path\.join\(sessionRoot, `run-\$\{idx \?\? 0\}`\)/);
  assert.match(executor, /path\.join\(sessionDirForIndex\(idx\), "session\.jsonl"\)/);
  assert.match(read("src/extension/schemas.ts"), /sessionDir: Type\.Optional/);
  assert.match(read("src/shared/types.ts"), /RESULTS_DIR = path\.join\(TEMP_ROOT_DIR, "async-subagent-results"\)/);
  assert.equal(expectedSessionFile("/p/dir"), "/p/dir/run-0/session.jsonl");
});

// ------------------------------------------------------------ round 4: structure

const ledgerBytes = (f) => readFileSync(join(f.root, "ledger.json"), "utf8");
const quickLedger = (f) => new WorkflowLedger({ store: f.store, lock: leaseLock(withLeaseSync, f.state, { budgetMs: 40 }), canon: physicalCanon });

test("R4 structural: every WorkflowLedger method is classified, and every write refuses under a held lease and under a stale grant without touching the shared file", async () => {
  const f = fixture();
  const r = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  const g = f.ledger.currentGrant();
  const k = r.key;
  const drivers = {
    bindRoot: (l) => l.bindRoot({ projectRoot: f.project, workflowId: "wf-1", sessionFile: f.rootSessionFile }),
    suspendRoot: (l) => l.suspendRoot(g),
    endRoot: (l) => l.endRoot(g),
    childExited: (l) => l.childExited({ childSession: r.session, generation: 0 }),
    registerPending: (l) => l.registerPending({ callId: "x", peerId: "p-x", generation: 0, role: "worker", agent: "worker", mode: "async", index: 0, cwd: f.project, profile: PROFILE, grant: g }),
    setHandle: (l) => l.setHandle(k, "run-zzz", g),
    acknowledge: (l) => l.acknowledge({ sessionFile: r.file, localSessionId: "z", cwd: f.project, profile: PROFILE, index: 0, role: "worker", agent: "worker" }),
    commitReadiness: (l) => l.commitReadiness(k, { epoch: 1, generation: 0 }),
    corroborate: (l) => l.corroborate(k, { runId: r.runId, sessionFile: r.file }, g),
    checkDispatch: (l) => l.checkDispatch({ childSession: r.session, generation: 0 }, { callId: "c", tool: "t" }),
    observeTurns: (l) => l.observeTurns(k, 1),
    observeStatus: (l) => l.observeStatus(k, { runId: "other", state: "running", sessionId: f.rootSessionFile, sessionFile: r.file, steps: 1 }, g),
    joinForeground: (l) => l.joinForeground(k, { ok: true, exitCode: 0, grant: g }),
    joinDetached: (l) => l.joinDetached(k, { id: r.runId }, { grant: g }),
    registerRevival: (l) => l.registerRevival({ callId: "c", priorKey: k, model: MODEL, thinking: THINK, turnCap: 3, grant: g }),
    recordCopy: (l) => l.recordCopy("zz", "d", "/p", g),
    quarantine: (l) => l.quarantine(k, "X", "y", g),
  };
  // Classification: every prototype method is in exactly one list, and every write has a driver.
  const lists = LEDGER_METHODS;
  const all = [...lists.reads, ...lists.entry, ...lists.internal, ...lists.writes];
  assert.equal(new Set(all).size, all.length, "no method is listed twice");
  const proto = Object.getOwnPropertyNames(WorkflowLedger.prototype).filter((n) => n !== "constructor");
  assert.deepEqual([...proto].sort(), [...all].sort(), "the prototype and the classification agree");
  assert.deepEqual(Object.keys(drivers).sort(), [...lists.writes].sort(), "every write method is driven here");
  // Reads and internal helpers never change the shared file.
  const before0 = ledgerBytes(f);
  for (const name of [...lists.reads, ...lists.internal]) {
    try { f.ledger[name](); } catch { /* an internal helper without its arguments throws */ }
  }
  assert.equal(ledgerBytes(f), before0, "reads and internal helpers (commit outside a transaction throws) write nothing");
  // Held lease: every write refuses with a lease failure.
  const quick = quickLedger(f);
  const held = withLeaseSync(f.state, () => {
    const out = {};
    for (const [name, drive] of Object.entries(drivers)) out[name] = drive(quick);
    return out;
  }, { create: true });
  assert.equal(held.ok, true);
  for (const [name, res] of Object.entries(held.value)) assert.match(String(res.code), /^LEASE/, `${name} under a held lease: ${JSON.stringify(res)}`);
  assert.equal(ledgerBytes(f), before0, "a held lease leaves the file unchanged");
  // Stale grant: an observer loaded at epoch 1, then another process rebinds.
  const stale = f.mk();
  assert.equal(f.mk().bindRoot({ projectRoot: f.project, workflowId: "wf-1", sessionFile: f.rootSessionFile }).rootEpoch, 2);
  const before = ledgerBytes(f);
  for (const [name, drive] of Object.entries(drivers)) {
    if (name === "bindRoot") continue; // the rebind is the one legitimate epoch writer
    const res = drive(stale);
    assert.equal(ledgerBytes(f), before, `${name} with a stale view or grant wrote to the shared file`);
    if (name !== "childExited") assert.notEqual(res.ok, true, name);
  }
});

test("R4 structural: a stale observer's mismatched live status cannot overwrite a newer epoch or its retained boundary", async () => {
  const f = fixture();
  const { first, rev } = await revivalReady(f);
  const mismatched = { runId: "other-run", state: "running", sessionId: f.rootSessionFile, sessionFile: first.file, steps: 1 };
  // Held lease: the mismatch is refused before any quarantine write.
  const quick = quickLedger(f);
  const snap = ledgerBytes(f);
  const held = withLeaseSync(f.state, () => quick.observeStatus(rev.key, mismatched, f.grant), { create: true });
  assert.match(String(held.value.code), /^LEASE/);
  assert.equal(ledgerBytes(f), snap);
  assert.equal(f.mk().attempt(rev.key).state, "bound");
  // Interleave: the observer holds epoch 1 in memory, another process rebinds, then the mismatch arrives.
  const observer = f.mk();
  assert.equal(f.mk().bindRoot({ projectRoot: f.project, workflowId: "wf-1", sessionFile: f.rootSessionFile }).rootEpoch, 2);
  const after = ledgerBytes(f);
  for (const grant of [f.grant, undefined]) {
    const out = observer.observeStatus(rev.key, mismatched, grant);
    assert.equal(out.ok, false);
    assert.match(out.code, /STALE_EPOCH|ROOT_MISMATCH/);
  }
  assert.equal(ledgerBytes(f), after);
  const s = JSON.parse(ledgerBytes(f));
  assert.equal(s.rootEpoch, 2);
  assert.ok(s.quarantine.some((q) => q.code === "EPOCH_ROTATED" && q.retained), "the retained boundary survives");
});

test("R4 grant-before-mutation: a corrupt copy joined by an unbound or a rotated context returns NO_GRANT/STALE_EPOCH and changes nothing", async () => {
  const f = fixture();
  const r = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  f.putResult("run-A", r.file);
  assert.equal(copyResultFile({ ledger: f.ledger }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir }).ok, true);
  writeFileSync(join(f.copyDir, "run-A.json"), "{ corrupt");
  const unbound = f.ctxFor(null);
  let snap = ledgerBytes(f);
  assert.equal(joinDetachedFile({ ledger: f.ledger, ctx: unbound }, { key: r.key, copyDir: f.copyDir }).code, "NO_GRANT");
  assert.equal(joinDetachedFile({ ledger: f.ledger }, { key: r.key, copyDir: f.copyDir }).code, "NO_GRANT");
  assert.equal(ledgerBytes(f), snap);
  assert.equal(f.mk().bindRoot({ projectRoot: f.project, workflowId: "wf-1", sessionFile: f.rootSessionFile }).rootEpoch, 2);
  snap = ledgerBytes(f);
  assert.equal(joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: r.key, copyDir: f.copyDir }).code, "STALE_EPOCH");
  assert.equal(ledgerBytes(f), snap, "no quarantine was written for the old context");
  // A current context still quarantines the altered copy (control).
  const g = fixture();
  const gr = await run(g, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
  g.putResult("run-A", gr.file);
  copyResultFile({ ledger: g.ledger }, { id: "run-A", resultsDir: g.resultsDir, copyDir: g.copyDir });
  writeFileSync(join(g.copyDir, "run-A.json"), "{ corrupt");
  assert.equal(joinDetachedFile({ ledger: g.ledger, ctx: g.ctx }, { key: gr.key, copyDir: g.copyDir }).code, "ALTERED_RESULT_FILE");
});

test("R4 P1-4: the nested call must be the exact one the host emitted: a same-parent sibling, a descendant or an unobserved id is refused", async () => {
  const native = (id, file) => ({ toolCall: { id, name: "subagent", arguments: {} }, result: { content: [], details: { mode: "single", runId: "run-fg", results: [{ exitCode: 0, sessionFile: file }] } }, isError: false });
  const cases = [
    ["two nested subagent calls under the outer call", (f) => { f.nested.record({ kind: "call", id: "call-1/1", name: "subagent", parent: "call-1" }); f.nested.record({ kind: "call", id: "call-1/2", name: "subagent", parent: "call-1" }); }, "call-1/1", "NESTED_AMBIGUOUS"],
    ["a same-parent sibling id carried by the outcome", (f) => { f.nested.record({ kind: "call", id: "call-1/1", name: "subagent", parent: "call-1" }); f.nested.record({ kind: "result", id: "call-1/1", name: "subagent", parent: "call-1" }); }, "call-1/2", "NESTED_ID"],
    ["a nested descendant id", (f) => { f.nested.record({ kind: "call", id: "call-1/1", name: "subagent", parent: "call-1" }); f.nested.record({ kind: "result", id: "call-1/1", name: "subagent", parent: "call-1" }); f.nested.record({ kind: "call", id: "call-1/1/1", name: "subagent", parent: "call-1/1" }); }, "call-1/1/1", "NESTED_ID"],
    ["a descendant with no direct nested call recorded", (f) => { f.nested.record({ kind: "call", id: "call-1/7/1", name: "subagent", parent: "call-1/7" }); }, "call-1/7/1", "NESTED_UNOBSERVED"],
    ["the exact call without a tool_result", (f) => { f.nested.record({ kind: "call", id: "call-1/1", name: "subagent", parent: "call-1" }); }, "call-1/1", "NESTED_UNOBSERVED"],
  ];
  for (const [name, emit, outId, code] of cases) {
    const f = fixture();
    f.manualNested = true;
    f.permit("omb_spawn", SPAWN, "call-1");
    const out = await launchForeground(f.ctx, f.deps(async (_n, params) => {
      const file = expectedSessionFile(params.sessionDir);
      assert.equal((await f.childStart(f.mk(), { env: childEnv("run-fg"), sessionFile: file, localSessionId: "c" })).ok, true);
      emit(f);
      return native(outId, file);
    }), { input: SPAWN, callId: "call-1" });
    assert.equal(out.code, code, name);
    assert.equal(Object.values(f.ledger.snapshot().attempts)[0].receipt, null, name);
  }
});

test("R4 P1-7: a paused status with another binding after the interrupt is not `stopped`; the same binding is", async () => {
  for (const [bindingOk, want] of [[false, false], [true, true]]) {
    const f = fixture();
    const { first, rev } = await revivalReady(f);
    f.writeStatus("run-B", "running", first.file, 9);
    const out = await enforceTurnCap({
      ledger: f.ledger,
      executeTool: () => {
        writeFileSync(join(f.statusDir, "run-B", "status.json"), JSON.stringify({ runId: "run-B", state: "paused", sessionId: bindingOk ? f.rootSessionFile : "/elsewhere", steps: [{ sessionFile: first.file, turnCount: 9 }] }));
        return { result: {} };
      },
    }, { key: rev.key, statusDir: f.statusDir });
    assert.equal(out.code, "TURN_CAP_EXCEEDED");
    assert.equal(out.stopped, want, `binding ${bindingOk}`);
  }
});

test("R4 P1-7: terminal replay compares the whole tuple and a revival replay needs its status", async () => {
  const f = fixture();
  const { first, rev } = await revivalReady(f);
  const r2 = { key: rev.key, file: first.file, runId: "run-B" };
  f.writeStatus("run-B", "complete", first.file, 1);
  assert.equal(finish(f, r2, { statusDir: f.statusDir }).credit, true);
  const exact = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: rev.key, copyDir: f.copyDir, statusDir: f.statusDir });
  assert.equal(exact.replayed, true);
  const noStatus = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: rev.key, copyDir: f.copyDir });
  assert.equal(noStatus.code, "TURN_STATUS_MISSING");
  assert.equal(f.ledger.attempt(rev.key).state, "completed", "a missing status refuses without changing the attempt");
  f.writeStatus("run-B", "failed", first.file, 1);
  const conflict = joinDetachedFile({ ledger: f.ledger, ctx: f.ctx }, { key: rev.key, copyDir: f.copyDir, statusDir: f.statusDir });
  assert.equal(conflict.code, "CONFLICT", "same turn count, different terminal state");
  assert.equal(f.ledger.attempt(rev.key).state, "quarantined");
});

const realIo = { mkdirSync: fs.mkdirSync, existsSync: fs.existsSync, readFileSync: fs.readFileSync, writeFileSync: fs.writeFileSync, renameSync: fs.renameSync, linkSync: fs.linkSync, unlinkSync: fs.unlinkSync };

test("R4 P2: a conflicting same-id payload after a held-lease timeout is detected deterministically", async () => {
  for (const withGrant of [true, false]) {
    const f = fixture();
    const r = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
    f.putResult("run-A", r.file);
    const quick = quickLedger(f);
    const held = withLeaseSync(f.state, () => copyResultFile({ ledger: quick }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir }), { create: true });
    assert.equal(held.value.code, "LEASE_TIMEOUT");
    f.putResult("run-A", r.file, { exitCode: 1, state: "failed" }); // a different, still readable payload
    const out = copyResultFile({ ledger: f.ledger, ...(withGrant ? { grant: f.grant } : {}) }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir });
    assert.equal(out.code, "COPY_CONFLICT");
    assert.equal(f.ledger.copyDigest("run-A"), null, "nothing was registered");
    assert.equal(f.ledger.attempt(r.key).state, withGrant ? "quarantined" : "ready");
  }
});

test("R4 P2: two stage writers never replace each other: identical bytes share the stage, different bytes conflict", async () => {
  for (const identical of [true, false]) {
    const f = fixture();
    const r = await run(f, { runId: "run-A", dir: "aaa", session: "child-A", callId: "call-1" });
    f.putResult("run-A", r.file);
    const source = readFileSync(join(f.resultsDir, "run-A.json"));
    const competing = identical ? source : Buffer.from(JSON.stringify({ id: "run-A", sessionFile: r.file, state: "failed", exitCode: 9 }));
    let raced = false;
    const io = { ...realIo, linkSync: (a, b) => { if (!raced) { raced = true; fs.writeFileSync(b, competing); } return fs.linkSync(a, b); } };
    const out = copyResultFile({ ledger: f.ledger, io, grant: f.grant }, { id: "run-A", resultsDir: f.resultsDir, copyDir: f.copyDir });
    assert.equal(raced, true);
    assert.equal(readFileSync(join(f.copyDir, ".stage", "run-A.json")).equals(competing), true, "the other writer's stage was not replaced");
    if (identical) {
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.equal(f.ledger.copyDigest("run-A"), createHash("sha256").update(source).digest("hex"));
    } else {
      assert.equal(out.code, "COPY_CONFLICT");
      assert.equal(f.ledger.copyDigest("run-A"), null);
      assert.equal(f.ledger.attempt(r.key).state, "quarantined");
    }
  }
});
