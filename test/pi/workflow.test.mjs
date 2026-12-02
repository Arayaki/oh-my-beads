/**
 * pi port, bead ohmybeads-0lz.7 — the workflow ledger (pi/extension/workflow.ts).
 *
 *   node --test test/pi/workflow.test.mjs
 *
 * Child identity is child session + generation; the runner handle (runId) rotates and
 * never selects or authorizes anything. No first-model or preventive-barrier claim.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { WorkflowLedger, createMemoryStore, attemptKey } from "../../pi/extension/workflow.ts";

const PROJECT = "/p/checkout";
const WF = "wf-root";
const ROOT_FILE = "/s/root/wf-root.jsonl";
const PROFILE = "prof-1";
const MODEL = "prov/model";

/** Test harness: the root context's grant is injected unless the call names one (an explicit grant, even a stale one, wins). */
function withGrant(ledger) {
  const cg = () => ledger.currentGrant();
  const wrap = (name, call) => {
    const orig = ledger[name].bind(ledger);
    ledger[name] = (...args) => call(orig, args);
  };
  wrap("registerPending", (o, [p]) => o({ grant: cg(), ...p }));
  wrap("joinForeground", (o, [k, r]) => o(k, { grant: cg(), ...r }));
  wrap("joinDetached", (o, [k, rec, x]) => o(k, rec, { grant: cg(), ...(x ?? {}) }));
  wrap("corroborate", (o, [k, ev, g]) => o(k, ev, g ?? cg()));
  wrap("registerRevival", (o, [i]) => o({ grant: cg(), ...i }));
  return ledger;
}

function mk() {
  const store = createMemoryStore();
  let t = 1000;
  const ledger = withGrant(new WorkflowLedger({ store, now: () => ++t }));
  const bound = ledger.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE });
  assert.equal(bound.ok, true);
  return { ledger, store };
}

const fgPending = (over = {}) => ({
  callId: "call-1", peerId: "worker-a", generation: 0, role: "worker", agent: "worker", mode: "foreground", index: 0,
  cwd: PROJECT, profile: PROFILE, sessionDir: "/priv/worker-a", sessionFile: "/priv/worker-a/run-0/session.jsonl", ...over,
});
const fgAck = (over = {}) => ({
  sessionFile: "/priv/worker-a/run-0/session.jsonl", localSessionId: "child-a", cwd: PROJECT, profile: PROFILE, index: 0, role: "worker", agent: "worker", runIdHint: "r1", ...over,
});
const asyncPending = (peerId, over = {}) => ({
  callId: `call-${peerId}`, peerId, generation: 0, role: "worker", agent: "worker", mode: "async", index: 0,
  cwd: PROJECT, profile: PROFILE, model: MODEL, thinking: "low", ...over,
});
const asyncAck = (dir, runIdHint, over = {}) => ({
  sessionFile: `/s/root/${dir}/run-0/session.jsonl`, localSessionId: `child-${dir}`, cwd: PROJECT, profile: PROFILE, index: 0,
  role: "worker", agent: "worker", model: MODEL, thinking: "low", runIdHint, parentHint: ROOT_FILE, ...over,
});
const resultFile = (id, dir, over = {}) => ({
  id, sessionId: ROOT_FILE, sessionFile: `/s/root/${dir}/run-0/session.jsonl`, state: "complete", exitCode: 0, ...over,
});

function ready(ledger, pending, ack) {
  const p = ledger.registerPending(pending);
  assert.equal(p.ok, true, JSON.stringify(p));
  const a = ledger.acknowledge(ack);
  assert.equal(a.ok, true, JSON.stringify(a));
  const r = ledger.commitReadiness(a.key, { epoch: a.rootEpoch, generation: a.generation });
  assert.equal(r.ok, true, JSON.stringify(r));
  return a.key;
}

/** A detached attempt that is launched, acknowledged and ready. */
function readyAsync(ledger, peerId, dir, runId) {
  const p = ledger.registerPending(asyncPending(peerId));
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(ledger.setHandle(p.key, runId).ok, true);
  const a = ledger.acknowledge(asyncAck(dir, runId));
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(ledger.commitReadiness(a.key, { epoch: a.rootEpoch, generation: a.generation }).ok, true);
  const c = ledger.corroborate(a.key, { runId, sessionFile: `/s/root/${dir}/run-0/session.jsonl` });
  assert.equal(c.ok && c.ready, true, JSON.stringify(c));
  return a.key;
}

// ------------------------------------------------------------------ root

test("bindRoot: first bind is epoch 1, a same-session rebind is a fresh epoch, others are refused", () => {
  const { ledger } = mk();
  assert.deepEqual(ledger.rootState(), { rootEpoch: 1, rootState: "active" });
  const again = ledger.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE });
  assert.equal(again.ok, true);
  assert.equal(again.rootEpoch, 2);
  assert.equal(again.rebound, true);
  assert.equal(ledger.bindRoot({ projectRoot: PROJECT, workflowId: "other", sessionFile: ROOT_FILE }).code, "ROOT_MISMATCH");
  assert.equal(ledger.bindRoot({ projectRoot: "/elsewhere", workflowId: WF, sessionFile: ROOT_FILE }).code, "ROOT_MISMATCH");
  assert.equal(ledger.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: "/s/root/other.jsonl" }).code, "ROOT_MISMATCH");
  assert.equal(ledger.rootState().rootEpoch, 2);
});

test("bindRoot: an ended workflow cannot be revived", () => {
  const { ledger } = mk();
  assert.equal(ledger.endRoot().ok, true);
  assert.equal(ledger.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE }).code, "ROOT_ENDED");
});

// ----------------------------------------------------------- pending / ack

test("registerPending persists the exact pending record before any runner call", () => {
  const { ledger, store } = mk();
  const p = ledger.registerPending(fgPending());
  assert.equal(p.ok, true);
  const persisted = store.load().attempts[p.key];
  assert.equal(persisted.state, "pending");
  assert.equal(persisted.sessionFile, "/priv/worker-a/run-0/session.jsonl");
  assert.equal(persisted.generation, 0);
  assert.equal(persisted.rootEpoch, 1);
  assert.equal(p.key, attemptKey("worker-a", 0));
});

test("registerPending refuses a wrong session file, a duplicate, an inactive root and a stale epoch", () => {
  const { ledger } = mk();
  assert.equal(ledger.registerPending(fgPending({ sessionFile: "/priv/worker-a/run-1/session.jsonl" })).code, "WRONG_FILE");
  assert.equal(ledger.registerPending(fgPending({ sessionDir: undefined })).code, "BAD_INPUT");
  assert.equal(ledger.registerPending(fgPending({ rootEpoch: 7 })).code, "STALE_EPOCH");
  assert.equal(ledger.registerPending(fgPending()).ok, true);
  assert.equal(ledger.registerPending(fgPending()).code, "DUPLICATE");
  assert.equal(ledger.registerPending(fgPending({ peerId: "worker-b" })).code, "DUPLICATE", "the same session file cannot back two live attempts");
  ledger.suspendRoot();
  assert.equal(ledger.registerPending(fgPending({ peerId: "w2", sessionDir: "/priv/w2", sessionFile: "/priv/w2/run-0/session.jsonl" })).code, "ROOT_INACTIVE");
});

test("acknowledge: wrong file is diagnostic only and leaves the pending attempt valid", () => {
  const { ledger } = mk();
  const p = ledger.registerPending(fgPending());
  const wrong = ledger.acknowledge(fgAck({ sessionFile: "/priv/elsewhere/run-0/session.jsonl" }));
  assert.equal(wrong.code, "WRONG_FILE");
  assert.equal(ledger.attempt(p.key).state, "pending");
  assert.equal(ledger.acknowledge(fgAck()).ok, true);
});

test("acknowledge: wrong profile, cwd, index, role quarantine the attempt for good", () => {
  for (const [over, code] of [
    [{ profile: "other" }, "WRONG_PROFILE"],
    [{ cwd: "/other/cwd" }, "WRONG_CWD"],
    [{ index: 2 }, "WRONG_INDEX"],
    [{ role: "reviewer" }, "WRONG_ROLE"],
  ]) {
    const { ledger } = mk();
    const p = ledger.registerPending(fgPending());
    assert.equal(ledger.acknowledge(fgAck(over)).code, code);
    assert.equal(ledger.attempt(p.key).state, "quarantined");
    assert.equal(ledger.acknowledge(fgAck()).ok, false, "a later correct ack cannot rescue a quarantined attempt");
    assert.equal(ledger.joinForeground(p.key, { ok: true, exitCode: 0, sessionFile: "/priv/worker-a/run-0/session.jsonl" }).ok, false);
  }
});

test("acknowledge: a duplicate ack is refused and does not disturb the bound attempt", () => {
  const { ledger } = mk();
  const key = ready(ledger, fgPending(), fgAck());
  const dup = ledger.acknowledge(fgAck({ localSessionId: "intruder" }));
  assert.equal(dup.code, "DUPLICATE");
  assert.equal(ledger.attempt(key).state, "ready");
  assert.equal(ledger.attempt(key).childSession, "child-a");
});

test("missing ack: neither dispatch nor the terminal join supplies readiness", () => {
  const { ledger } = mk();
  const p = ledger.registerPending(fgPending());
  assert.equal(ledger.checkDispatch({ childSession: "child-a", generation: 0 }).code, "NO_ACK");
  const joined = ledger.joinForeground(p.key, { ok: true, exitCode: 0, sessionFile: "/priv/worker-a/run-0/session.jsonl", runId: "r1" });
  assert.equal(joined.code, "NO_ACK");
  assert.equal(ledger.attempt(p.key).receipt, null);
});

test("a bound but not yet ready attempt does not dispatch", () => {
  const { ledger } = mk();
  ledger.registerPending(fgPending());
  const a = ledger.acknowledge(fgAck());
  assert.equal(a.ok, true);
  assert.equal(ledger.checkDispatch({ childSession: "child-a", generation: 0 }).code, "NO_ACK");
  assert.equal(ledger.commitReadiness(a.key, { epoch: 1, generation: 9 }).code, "STALE_GENERATION");
  assert.equal(ledger.commitReadiness(a.key, { epoch: 5, generation: 0 }).code, "STALE_EPOCH");
});

test("a permitted checked call is admitted before the foreground terminal join, using only the ack", () => {
  const { ledger } = mk();
  const key = ready(ledger, fgPending(), fgAck());
  assert.equal(ledger.attempt(key).receipt, null, "no terminal result yet");
  const call = ledger.checkDispatch({ childSession: "child-a", generation: 0 }, { callId: "tc-1", tool: "omb_sentinel" });
  assert.equal(call.ok, true);
  assert.equal(ledger.attempt(key).calls[0].callId, "tc-1");
  const joined = ledger.joinForeground(key, { ok: true, exitCode: 0, sessionFile: "/priv/worker-a/run-0/session.jsonl", runId: "r1" });
  assert.deepEqual({ ok: joined.ok, credit: joined.credit }, { ok: true, credit: true });
  // exact replay is a no-op, a conflicting terminal result is quarantined
  assert.equal(ledger.joinForeground(key, { ok: true, exitCode: 0, sessionFile: "/priv/worker-a/run-0/session.jsonl", runId: "r1" }).replayed, true);
  assert.equal(ledger.joinForeground(key, { ok: false, exitCode: 1, sessionFile: "/priv/worker-a/run-0/session.jsonl", runId: "r1" }).code, "CONFLICT");
  assert.equal(ledger.protectedWorkBlocked(), true);
});

test("foreground join refuses another session file and a failed exit gets no credit", () => {
  const { ledger } = mk();
  const key = ready(ledger, fgPending(), fgAck());
  assert.equal(ledger.joinForeground(key, { ok: true, exitCode: 0, sessionFile: "/priv/other/run-0/session.jsonl" }).code, "WRONG_FILE");
  const b = mk().ledger;
  const k2 = ready(b, fgPending(), fgAck());
  const j = b.joinForeground(k2, { ok: false, exitCode: 1, runId: "r1", sessionFile: "/priv/worker-a/run-0/session.jsonl" });
  assert.equal(j.credit, false);
});

// ------------------------------------------------------------ epochs / exit

test("stale completion after a same-session root rebind gets no credit and quarantine is retained", () => {
  const { ledger } = mk();
  const key = ready(ledger, fgPending(), fgAck());
  const rebound = ledger.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE });
  assert.equal(rebound.rootEpoch, 2);
  assert.equal(ledger.attempt(key).state, "stale");
  assert.equal(ledger.protectedWorkBlocked(), true);
  assert.equal(ledger.quarantineEntries().some((q) => q.code === "EPOCH_ROTATED" && q.retained), true);
  const late = ledger.joinForeground(key, { ok: true, exitCode: 0, sessionFile: "/priv/worker-a/run-0/session.jsonl" });
  assert.equal(late.code, "STALE_EPOCH");
  assert.equal(ledger.attempt(key).receipt, null);
  assert.equal(ledger.checkDispatch({ childSession: "child-a", generation: 0 }).code, "STALE_ACK");
  // a late ack of the old epoch is a stale ack, not a new binding
  assert.equal(ledger.acknowledge(fgAck()).code, "STALE_ACK");
  assert.equal(ledger.protectedWorkBlocked(), true, "rebinding never clears the retained quarantine");
});

test("a child exit leaves the root active and its epoch unchanged", () => {
  const { ledger } = mk();
  const key = ready(ledger, fgPending(), fgAck());
  const out = ledger.childExited({ childSession: "child-a", generation: 0 });
  assert.deepEqual({ rootState: out.rootState, rootEpoch: out.rootEpoch }, { rootState: "active", rootEpoch: 1 });
  assert.equal(ledger.attempt(key).exited, true);
  assert.equal(ledger.rootState().rootState, "active");
  // an unknown child changes nothing either
  assert.equal(ledger.childExited({ childSession: "nobody", generation: 3 }).rootState, "active");
});

// ------------------------------------------------------------- detached

test("detached: stable child session + generation while the runner handle rotates", () => {
  const { ledger } = mk();
  const key = readyAsync(ledger, "worker-a", "aa11", "run1");
  assert.deepEqual(ledger.findAttempt({ childSession: "child-aa11", generation: 0 }).key, key);
  const j = ledger.joinDetached(key, resultFile("run1", "aa11"));
  assert.deepEqual({ ok: j.ok, credit: j.credit }, { ok: true, credit: true });
  const rev = ledger.registerRevival({ callId: "c-rev", priorKey: key, model: MODEL, thinking: "low", turnCap: 4 });
  assert.equal(rev.ok, true);
  assert.equal(rev.generation, 1);
  assert.equal(ledger.setHandle(rev.key, "run1b").ok, true);
  const ack = ledger.acknowledge(asyncAck("aa11", "run1b"));
  assert.equal(ack.ok, true, JSON.stringify(ack));
  // same physical session, new generation, new handle
  assert.equal(ledger.findAttempt({ childSession: "child-aa11", generation: 1 }).key, rev.key);
  assert.equal(ledger.findAttempt({ childSession: "child-aa11", generation: 0 }).key, key);
  assert.equal(ledger.findByHandle("run1").key, key);
  assert.equal(ledger.findByHandle("run1b").key, rev.key);
});

test("detached: a second bound pending run is untouched by the first run's join and correction", () => {
  const { ledger } = mk();
  const a = readyAsync(ledger, "worker-a", "aa11", "run1");
  const b = readyAsync(ledger, "worker-b", "bb22", "run2");
  assert.equal(ledger.joinDetached(a, resultFile("run1", "aa11")).ok, true);
  assert.equal(ledger.attempt(b).state, "ready");
  const rev = ledger.registerRevival({ callId: "c-rev", priorKey: a, model: MODEL, thinking: "low", turnCap: 4 });
  assert.equal(rev.ok, true);
  assert.equal(ledger.attempt(b).state, "ready");
  // b completes on its own slot, in any order
  assert.equal(ledger.joinDetached(b, resultFile("run2", "bb22")).credit, true);
  // a result for run1 cannot close b
  const c = readyAsync(ledger, "worker-c", "cc33", "run3");
  assert.equal(ledger.joinDetached(c, resultFile("run1", "cc33")).code, "WRONG_RUN_ID");
});

test("detached join refuses a wrong parent session, file, root, duplicate result and a missing id", () => {
  const cases = [
    [(d) => resultFile("run1", d, { sessionId: "/s/other/root.jsonl" }), "WRONG_SESSION_ID"],
    [(d) => resultFile("run1", d, { sessionFile: "/s/root/zz99/run-0/session.jsonl" }), "WRONG_FILE"],
    [(d) => resultFile("run1", d, { id: undefined }), "MISSING_RESULT_ID"],
  ];
  for (const [mkRecord, code] of cases) {
    const { ledger } = mk();
    const key = readyAsync(ledger, "worker-a", "aa11", "run1");
    assert.equal(ledger.joinDetached(key, mkRecord("aa11")).code, code);
  }
  const { ledger } = mk();
  const a = readyAsync(ledger, "worker-a", "aa11", "run1");
  assert.equal(ledger.joinDetached(a, resultFile("run1", "aa11")).ok, true);
  assert.equal(ledger.joinDetached(a, resultFile("run1", "aa11")).replayed, true, "an exact replay is a no-op");
  assert.equal(ledger.joinDetached(a, resultFile("run1", "aa11", { exitCode: 2 })).code, "CONFLICT");
});

test("detached join needs the child's own ack: the result file never supplies readiness", () => {
  const { ledger } = mk();
  const p = ledger.registerPending(asyncPending("worker-a"));
  ledger.setHandle(p.key, "run1");
  assert.equal(ledger.joinDetached(p.key, resultFile("run1", "aa11")).code, "NO_ACK");
});

test("notify text is never evidence", () => {
  const { ledger } = mk();
  const key = readyAsync(ledger, "worker-a", "aa11", "run1");
  const before = JSON.stringify(ledger.attempt(key));
  assert.equal(ledger.observeNotify("Background task completed: **worker**\n\nSession file: /s/root/aa11/run-0/session.jsonl").code, "NOTIFY_NOT_EVIDENCE");
  assert.equal(JSON.stringify(ledger.attempt(key)), before);
});

test("detached: a result copy is recorded once", () => {
  const { ledger } = mk();
  assert.equal(ledger.recordCopy("run1", "d1", "/c/run1.json").ok, true);
  assert.equal(ledger.recordCopy("run1", "d1", "/c/run1.json").code, "DUPLICATE_RESULT_FILES");
  assert.equal(ledger.copyDigest("run1"), "d1");
});

test("ack of a fresh detached child outside the parent session root is refused", () => {
  const { ledger } = mk();
  const p = ledger.registerPending(asyncPending("worker-a"));
  assert.equal(ledger.acknowledge(asyncAck("aa11", "run1", { sessionFile: "/tmp/elsewhere/run-0/session.jsonl" })).code, "SESSION_FILE_OUTSIDE_PARENT_ROOT");
  assert.equal(ledger.attempt(p.key).state, "pending");
});

test("two unbound async dispatches are refused; a hint that names another handle is refused", () => {
  const { ledger } = mk();
  assert.equal(ledger.registerPending(asyncPending("worker-a")).ok, true);
  assert.equal(ledger.registerPending(asyncPending("worker-b")).code, "UNBOUND_DISPATCH");
  const k = attemptKey("worker-a", 0);
  ledger.setHandle(k, "run1");
  assert.equal(ledger.registerPending(asyncPending("worker-b")).ok, true);
  ledger.setHandle(attemptKey("worker-b", 0), "run2");
  assert.equal(ledger.setHandle(attemptKey("worker-b", 0), "run1").code, "HANDLE_CONFLICT");
});

// -------------------------------------------------------------- revival

function completedAsync(ledger) {
  const key = readyAsync(ledger, "worker-a", "aa11", "run1");
  assert.equal(ledger.joinDetached(key, resultFile("run1", "aa11")).ok, true);
  return key;
}

test("revival: the current selection must equal the child's acknowledged model and thinking", () => {
  const { ledger } = mk();
  const key = completedAsync(ledger);
  assert.equal(ledger.registerRevival({ callId: "c", priorKey: key, model: "other/model", thinking: "low", turnCap: 3 }).code, "MODEL_MISMATCH");
  assert.equal(ledger.registerRevival({ callId: "c", priorKey: key, model: MODEL, thinking: "high", turnCap: 3 }).code, "MODEL_MISMATCH");
  assert.equal(ledger.registerRevival({ callId: "c", priorKey: key, model: MODEL, thinking: "low", turnCap: 0 }).code, "TURN_CAP_REQUIRED");
  assert.equal(ledger.registerRevival({ callId: "c", priorKey: key, model: MODEL, thinking: "low", turnCap: 3 }).ok, true);
  assert.equal(ledger.registerRevival({ callId: "c2", priorKey: key, model: MODEL, thinking: "low", turnCap: 3 }).code, "REVIVAL_LIMIT");
});

test("revival: only a completed, current-epoch, detached attempt is revived", () => {
  const { ledger } = mk();
  const live = readyAsync(ledger, "worker-a", "aa11", "run1");
  assert.equal(ledger.registerRevival({ callId: "c", priorKey: live, model: MODEL, thinking: "low", turnCap: 3 }).code, "NOT_REVIVABLE");
  assert.equal(ledger.joinDetached(live, resultFile("run1", "aa11")).ok, true);
  ledger.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE });
  assert.equal(ledger.registerRevival({ callId: "c", priorKey: live, model: MODEL, thinking: "low", turnCap: 3 }).code, "STALE_EPOCH");
  const fg = mk().ledger;
  const k = ready(fg, fgPending(), fgAck());
  fg.joinForeground(k, { ok: true, exitCode: 0, sessionFile: "/priv/worker-a/run-0/session.jsonl" });
  assert.equal(fg.registerRevival({ callId: "c", priorKey: k, model: null, thinking: null, turnCap: 3 }).code, "WRONG_MODE");
});

test("revival ack is re-validated like a fresh launch: session, model and thinking", () => {
  const prep = () => {
    const { ledger } = mk();
    const key = completedAsync(ledger);
    const rev = ledger.registerRevival({ callId: "c", priorKey: key, model: MODEL, thinking: "low", turnCap: 3 });
    ledger.setHandle(rev.key, "run1b");
    return { ledger, rev };
  };
  let { ledger, rev } = prep();
  assert.equal(ledger.acknowledge(asyncAck("aa11", "run1b", { localSessionId: "another-session" })).code, "WRONG_SESSION");
  assert.equal(ledger.attempt(rev.key).state, "quarantined");
  ({ ledger, rev } = prep());
  assert.equal(ledger.acknowledge(asyncAck("aa11", "run1b", { model: "prov/ignored-override" })).code, "MODEL_MISMATCH");
  ({ ledger, rev } = prep());
  assert.equal(ledger.acknowledge(asyncAck("aa11", "run1b", { thinking: "high" })).code, "MODEL_MISMATCH");
  ({ ledger, rev } = prep());
  assert.equal(ledger.acknowledge(asyncAck("aa11", "run1b", { sessionFile: "/s/root/aa11/run-0/other.jsonl" })).code, "WRONG_FILE");
  ({ ledger, rev } = prep());
  const ok = ledger.acknowledge(asyncAck("aa11", "run1b"));
  assert.equal(ok.ok, true);
  assert.equal(ok.generation, 1);
});

const SF = "/s/root/aa11/run-0/session.jsonl";
const revStatus = (over = {}) => ({ runId: "run1b", state: "complete", sessionFile: SF, sessionId: ROOT_FILE, steps: 1, turns: 3, ...over });
function revived(ledger) {
  const key = completedAsync(ledger);
  assert.equal(ledger.recordCopy("run1", "d1", "/c/run1.json").ok, true);
  const rev = ledger.registerRevival({ callId: "c", priorKey: key, model: MODEL, thinking: "low", turnCap: 3 });
  ledger.setHandle(rev.key, "run1b");
  const a = ledger.acknowledge(asyncAck("aa11", "run1b"));
  assert.equal(ledger.commitReadiness(a.key, { epoch: a.rootEpoch, generation: a.generation }).ok, true);
  const c = ledger.corroborate(a.key, { runId: "run1b", sessionFile: SF });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.ready, false, "a corroborated revival is staged, never ready: it can be joined but not dispatched");
  assert.equal(ledger.recordCopy("run1b", "d2", "/c/run1b.json").ok, true);
  return rev.key;
}

test("revival: the OMB-side turn cap decides credit, and an unknown turn count gets none", () => {
  const run = (status) => {
    const { ledger } = mk();
    const key = revived(ledger);
    return { ledger, key, out: ledger.joinDetached(key, resultFile("run1b", "aa11"), { status }) };
  };
  assert.equal(run(revStatus({ turns: 3 })).out.credit, true);
  const over = run(revStatus({ turns: 4 }));
  assert.deepEqual({ ok: over.out.ok, credit: over.out.credit }, { ok: true, credit: false });
  assert.equal(over.ledger.attempt(over.key).reasons.includes("TURN_CAP_EXCEEDED"), true);
  assert.equal(run(null).out.code, "TURN_STATUS_MISSING");
});

// ---- ohmybeads-0lz.7 round 2 ----

test("P1-7: the cap is enforced while the child runs, and a malformed or mismatched status gets no credit", () => {
  const { ledger } = mk();
  const key = revived(ledger);
  const id = { childSession: "child-aa11", generation: 1 };
  assert.equal(ledger.checkDispatch(id).code, "REVIVAL_LOCKED", "a revival's protected dispatch stays locked until its own copied result is joined");
  assert.equal(ledger.observeTurns(key, 3).ok, true);
  assert.equal(ledger.observeTurns(key, 4).code, "TURN_CAP_EXCEEDED");
  assert.equal(ledger.checkDispatch(id).code, "REVIVAL_LOCKED", "an over-cap revival can no longer dispatch");
  assert.equal(ledger.joinDetached(key, resultFile("run1b", "aa11"), { status: revStatus({ turns: 1 }) }).ok, false);
  for (const [bad, code] of [
    [{ turns: -1 }, "TURN_STATUS_INVALID"], [{ turns: 1.5 }, "TURN_STATUS_INVALID"], [{ turns: "2" }, "TURN_STATUS_INVALID"],
    [{ runId: "other" }, "TURN_STATUS_MISMATCH"], [{ runId: "run1" }, "TURN_STATUS_MISMATCH"],
    [{ sessionFile: "/s/root/zz/run-0/session.jsonl" }, "TURN_STATUS_MISMATCH"], [{ steps: 2 }, "TURN_STATUS_MISMATCH"], [{ state: "running" }, "TURN_STATUS_MISMATCH"],
  ]) {
    const l = mk().ledger;
    const k = revived(l);
    const out = l.joinDetached(k, resultFile("run1b", "aa11"), { status: revStatus(bad) });
    assert.equal(out.code, code, JSON.stringify(bad));
    assert.equal(l.attempt(k).receipt, null);
  }
  const l2 = mk().ledger;
  const k2 = revived(l2);
  assert.equal(l2.observeTurns(k2, -2).code, "TURN_STATUS_INVALID");
});

test("P1-1: a rebind issues a new grant; an old-root launch, a blocked new-root launch and a prior-epoch wait are refused", () => {
  const { ledger } = mk();
  const g1 = ledger.currentGrant();
  const fg = ready(ledger, fgPending({ grant: g1 }), fgAck());
  assert.equal(ledger.joinForeground(fg, { ok: true, exitCode: 0, runId: "r1", sessionFile: "/priv/worker-a/run-0/session.jsonl", grant: g1 }).credit, true);
  const live = ledger.registerPending(asyncPending("worker-b", { grant: g1 }));
  assert.equal(live.ok, true);
  ledger.setHandle(live.key, "run2");
  ledger.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE });
  const g2 = ledger.currentGrant();
  assert.equal(g2.epoch, 2);
  assert.equal(ledger.protectedWorkBlocked(), true);
  assert.equal(ledger.registerPending(asyncPending("worker-c", { grant: g1 })).code, "STALE_EPOCH");
  assert.equal(ledger.registerPending(asyncPending("worker-c", { grant: g2 })).code, "PROTECTED_WORK_BLOCKED");
  assert.equal(ledger.registerPending(asyncPending("worker-c", { grant: { ...g2, workflowId: "other" } })).code, "ROOT_MISMATCH");
  assert.equal(ledger.registerRevival({ callId: "c", priorKey: live.key, model: null, thinking: null, turnCap: 3, grant: g2 }).code, "STALE_EPOCH");
  assert.equal(ledger.receiptFor(fg, g2).code, "STALE_EPOCH", "no prior-epoch receipt credit");
  assert.equal(ledger.receiptFor(fg, g1).code, "STALE_EPOCH");
  assert.equal(ledger.receiptFor(fg, undefined).code, "NO_GRANT");
  assert.equal(ledger.joinForeground(fg, { ok: true, exitCode: 0, runId: "r1", sessionFile: "/priv/worker-a/run-0/session.jsonl", grant: g2 }).code, "STALE_EPOCH");
  assert.equal(ledger.protectedWorkBlocked(), true);
});

test("P1-1: retained quarantine also blocks readiness and protected dispatch of a current-epoch child", () => {
  const { ledger } = mk();
  const g = ledger.currentGrant();
  const key = ready(ledger, fgPending({ grant: g }), fgAck());
  ledger.quarantine(key, "TEST", "retained");
  const other = mk().ledger;
  const k2 = ready(other, fgPending(), fgAck());
  other.quarantine(k2, "TEST", "x");
  assert.equal(other.checkDispatch({ childSession: "child-a", generation: 0 }).code, "NO_ACK");
  const third = mk().ledger;
  const k3 = third.registerPending(fgPending()).key;
  const a = third.acknowledge(fgAck());
  third.quarantine("nope#9", "TEST", "x");
  third.registerPending(fgPending({ peerId: "w9", sessionDir: "/priv/w9", sessionFile: "/priv/w9/run-0/session.jsonl" }));
  assert.equal(third.commitReadiness(k3, { epoch: a.rootEpoch, generation: 0 }).ok, true);
});

test("P1-3: a detached ack is staged and authorizes nothing until the root corroborates it", () => {
  const stage = () => {
    const { ledger } = mk();
    const p = ledger.registerPending(asyncPending("worker-a"));
    return { ledger, p };
  };
  // pre-handle ack: staged, bootstrapped, still not ready; no protected call
  let { ledger, p } = stage();
  const a = ledger.acknowledge(asyncAck("aa11", "run1"));
  assert.equal(a.ok, true);
  assert.equal(ledger.commitReadiness(a.key, { epoch: 1, generation: 0 }).ready, false);
  assert.equal(ledger.checkDispatch({ childSession: "child-aa11", generation: 0 }).code, "NO_ACK");
  assert.equal(ledger.corroborate(a.key, { runId: "run1", sessionFile: SF }).code, "HANDLE_MISMATCH", "no launch handle is recorded yet");
  ({ ledger, p } = stage());
  const a2 = ledger.acknowledge(asyncAck("aa11", "run1"));
  ledger.setHandle(p.key, "run1");
  assert.equal(ledger.commitReadiness(a2.key, { epoch: 1, generation: 0 }).ready, false);
  assert.equal(ledger.corroborate(a2.key, { runId: "run1", sessionFile: SF }).ready, true);
  assert.equal(ledger.checkDispatch({ childSession: "child-aa11", generation: 0 }).ok, true);
  // a stale generation-0 ack on the same physical file during a revival
  const l = mk().ledger;
  const k = completedAsync(l);
  l.recordCopy("run1", "d", "/c");
  const rev = l.registerRevival({ callId: "c", priorKey: k, model: MODEL, thinking: "low", turnCap: 3 });
  assert.equal(l.acknowledge(asyncAck("aa11", "run1")).code, "STALE_ACK");
  assert.equal(l.attempt(rev.key).state, "pending");
  assert.equal(l.acknowledge(asyncAck("aa11", null)).code, "MISSING_HINT");
  assert.equal(l.acknowledge(asyncAck("aa11", "run1b", { parentHint: undefined })).code, "MISSING_HINT");
  assert.equal(l.attempt(rev.key).state, "pending");
  assert.equal(l.acknowledge(asyncAck("aa11", "run1b", { parentHint: "/s/other/root.jsonl" })).code, "WRONG_PARENT");
  assert.equal(l.attempt(rev.key).state, "quarantined");
  // a revival with an unknown selection is refused before the call
  const u = mk().ledger;
  const pu = u.registerPending(asyncPending("worker-a", { model: null, thinking: null }));
  u.setHandle(pu.key, "run1");
  const au = u.acknowledge(asyncAck("aa11", "run1", { model: null, thinking: null }));
  u.commitReadiness(au.key, { epoch: 1, generation: 0 });
  u.corroborate(au.key, { runId: "run1", sessionFile: SF });
  u.joinDetached(pu.key, resultFile("run1", "aa11"));
  assert.equal(u.registerRevival({ callId: "c", priorKey: pu.key, model: null, thinking: null, turnCap: 3 }).code, "MODEL_UNKNOWN");
  // a revival's copied prior result is required before it can be corroborated
  const m = mk().ledger;
  const km = completedAsync(m);
  const rv = m.registerRevival({ callId: "c", priorKey: km, model: MODEL, thinking: "low", turnCap: 3 });
  m.setHandle(rv.key, "run1b");
  const ar = m.acknowledge(asyncAck("aa11", "run1b"));
  assert.equal(ar.ok, true);
  assert.equal(m.corroborate(ar.key, { runId: "run1b", sessionFile: SF }).code, "PRIOR_JOIN_MISSING");
});

test("P2-1: the detached join needs canonical physical keys and checks them before any replay", () => {
  const { ledger } = mk();
  const key = completedAsync(ledger);
  assert.equal(ledger.joinDetached(key, resultFile("run1", "aa11")).replayed, true);
  assert.equal(ledger.joinDetached(key, resultFile("run1", "aa11", { sessionId: "/s/other/root.jsonl" })).code, "WRONG_SESSION_ID");
  assert.equal(ledger.attempt(key).state, "quarantined");
  // a root bound without a session file cannot admit a detached attempt
  const nf = new WorkflowLedger({ store: createMemoryStore() });
  nf.bindRoot({ projectRoot: PROJECT, workflowId: WF });
  assert.equal(nf.registerPending(asyncPending("worker-a", { grant: nf.currentGrant() })).code, "NO_ROOT_SESSION_FILE");
  // the workflow id is no stand-in for the parent path
  const wf = mk().ledger;
  const k2 = readyAsync(wf, "worker-a", "aa11", "run1");
  assert.equal(wf.joinDetached(k2, resultFile("run1", "aa11", { sessionId: WF })).code, "WRONG_SESSION_ID");
  // a symlink below the parent root that leads outside it is outside when canon is physical
  const real = (p) => p.replace("/s/root/link/", "/elsewhere/");
  const sym = new WorkflowLedger({ store: createMemoryStore(), canon: real });
  sym.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE });
  const ps = sym.registerPending(asyncPending("worker-a", { grant: sym.currentGrant() }));
  assert.equal(sym.acknowledge(asyncAck("link", "run1", { sessionFile: "/s/root/link/run-0/session.jsonl" })).code, "SESSION_FILE_OUTSIDE_PARENT_ROOT");
  assert.equal(sym.attempt(ps.key).state, "pending");
});

test("a damaged durable state fails closed", async () => {
  const { createFileStore } = await import("../../pi/extension/workflow.ts");
  const files = new Map([["/x/led.json", "{not json"]]);
  const io = {
    readFileSync: (p) => { if (!files.has(p)) { const e = new Error("nope"); e.code = "ENOENT"; throw e; } return files.get(p); },
    writeFileSync: (p, d) => files.set(p, d),
    renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); },
    mkdirSync: () => {},
  };
  const shared = { lock: (fn) => ({ ok: true, value: fn() }), canon: (p) => p };
  assert.throws(() => new WorkflowLedger({ store: createFileStore("/x/led.json", io), ...shared }));
  assert.equal(new WorkflowLedger({ store: createFileStore("/x/none.json", io), ...shared }).rootState(), null);
  assert.throws(() => new WorkflowLedger({ store: createFileStore("/x/none.json", io) }), /transaction lock/);
});

// ---- ohmybeads-0lz.7 round 3 ----

test("R3 P1-1: every exported root path refuses without a grant, and a stale grant with no outstanding attempt cannot admit", () => {
  const { ledger } = mk();
  const raw = new WorkflowLedger({ store: createMemoryStore() });
  raw.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE });
  const p = raw.registerPending(asyncPending("worker-a", { grant: raw.currentGrant() }));
  assert.equal(raw.registerPending(asyncPending("worker-b")).code, "NO_GRANT");
  assert.equal(raw.corroborate(p.key, { runId: "r", sessionFile: SF }).code, "NO_GRANT");
  assert.equal(raw.joinForeground(p.key, { ok: true }).code === "WRONG_MODE", true);
  assert.equal(raw.joinDetached(p.key, resultFile("r", "aa11")).code, "NO_GRANT");
  assert.equal(raw.registerRevival({ callId: "c", priorKey: p.key, model: null, thinking: null, turnCap: 3 }).code, "NO_GRANT");
  assert.equal(raw.receiptFor(p.key, undefined).code, "NO_GRANT");
  // A rebind with nothing outstanding leaves no retained quarantine, yet the old grant is still stale.
  const empty = new WorkflowLedger({ store: createMemoryStore() });
  empty.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE });
  const old = empty.currentGrant();
  assert.equal(empty.bindRoot({ projectRoot: PROJECT, workflowId: WF, sessionFile: ROOT_FILE }).rootEpoch, 2);
  assert.equal(empty.protectedWorkBlocked(), false, "no outstanding attempt: nothing is retained");
  assert.equal(empty.registerPending(asyncPending("worker-a", { grant: old })).code, "STALE_EPOCH");
  assert.equal(empty.registerPending(asyncPending("worker-a", { grant: empty.currentGrant() })).ok, true);
  assert.equal(ledger.currentGrant().epoch, 1);
  assert.equal(Object.isFrozen(ledger.currentGrant()), true);
});

test("R3 P1-3: a different literal agent with the same role is refused; a matching status without its own copy cannot join", () => {
  const { ledger } = mk();
  const p = ledger.registerPending(asyncPending("worker-a"));
  ledger.setHandle(p.key, "run1");
  assert.equal(ledger.acknowledge(asyncAck("aa11", "run1", { agent: "implementer" })).code, "WRONG_AGENT");
  assert.equal(ledger.attempt(p.key).state, "quarantined");
  const m = mk().ledger;
  const prior = completedAsync(m);
  assert.equal(m.recordCopy("run1", "d1", "/c/run1.json").ok, true);
  const rev = m.registerRevival({ callId: "c", priorKey: prior, model: MODEL, thinking: "low", turnCap: 3 });
  m.setHandle(rev.key, "run1b");
  const a = m.acknowledge(asyncAck("aa11", "run1b"));
  m.commitReadiness(a.key, { epoch: 1, generation: 1 });
  assert.equal(m.corroborate(a.key, { runId: "run1b", sessionFile: SF }).ok, true);
  const out = m.joinDetached(rev.key, resultFile("run1b", "aa11"), { status: revStatus() });
  assert.equal(out.code, "OWN_COPY_MISSING", "the prior generation's copy never unlocks the revival");
  assert.equal(m.attempt(rev.key).receipt, null);
  assert.equal(m.recordCopy("run1b", "d2", "/c/run1b.json").ok, true);
  assert.equal(m.joinDetached(rev.key, resultFile("run1b", "aa11"), { status: revStatus() }).credit, true);
});

test("R3 P1-7: a status with the right handle but another file or parent is refused while running, and an absent turn count is zero", () => {
  const live = (over) => {
    const { ledger } = mk();
    const key = revived(ledger);
    return { ledger, key, out: ledger.observeStatus(key, revStatus({ state: "running", ...over })) };
  };
  assert.equal(live({ turns: undefined }).out.ok, true);
  assert.equal(live({ turns: 3 }).out.ok, true);
  assert.equal(live({ turns: 4 }).out.code, "TURN_CAP_EXCEEDED");
  for (const over of [{ sessionFile: "/s/root/zz/run-0/session.jsonl" }, { sessionId: "/s/other/root.jsonl" }, { sessionId: undefined }, { steps: 2 }]) {
    const r = live(over);
    assert.equal(r.out.code, "TURN_STATUS_MISMATCH", JSON.stringify(over));
    assert.equal(r.ledger.attempt(r.key).state, "quarantined");
  }
  // terminal replay compares against the persisted verified evidence
  const { ledger } = mk();
  const key = revived(ledger);
  assert.equal(ledger.joinDetached(key, resultFile("run1b", "aa11"), { status: revStatus({ turns: 2 }) }).credit, true);
  assert.equal(ledger.attempt(key).terminal.turns, 2);
  assert.equal(ledger.joinDetached(key, resultFile("run1b", "aa11"), { status: revStatus({ turns: 2 }) }).replayed, true);
  assert.equal(ledger.joinDetached(key, resultFile("run1b", "aa11"), { status: revStatus({ turns: 1 }) }).code, "CONFLICT");
});

test("R3 P2-1: id ?? runId is exact; an empty or non-string id is refused even with a valid runId", () => {
  for (const id of ["", 7, "a/b", " "]) {
    const { ledger } = mk();
    const key = readyAsync(ledger, "worker-a", "aa11", "run1");
    assert.equal(ledger.joinDetached(key, resultFile("run1", "aa11", { id, runId: "run1" })).code, "BAD_RESULT_ID", JSON.stringify(id));
    assert.equal(ledger.attempt(key).state, "ready");
  }
  const { ledger } = mk();
  const key = readyAsync(ledger, "worker-a", "aa11", "run1");
  assert.equal(ledger.joinDetached(key, resultFile("run1", "aa11", { id: undefined, runId: "run1" })).credit, true);
});

test("R3 P2-2: an exact replay of a denied over-cap completion stays credit:false and leaves quarantine unchanged", () => {
  const { ledger } = mk();
  const key = revived(ledger);
  const status = revStatus({ turns: 4 });
  const first = ledger.joinDetached(key, resultFile("run1b", "aa11"), { status });
  assert.deepEqual({ ok: first.ok, credit: first.credit }, { ok: true, credit: false });
  const before = JSON.stringify(ledger.quarantineEntries());
  const again = ledger.joinDetached(key, resultFile("run1b", "aa11"), { status });
  assert.deepEqual({ ok: again.ok, credit: again.credit, replayed: again.replayed }, { ok: true, credit: false, replayed: true });
  assert.equal(JSON.stringify(ledger.quarantineEntries()), before);
  assert.equal(ledger.protectedWorkBlocked(), false);
});
