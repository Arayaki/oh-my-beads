/**
 * pi port, ohmybeads-0lz.6 — the cancellable guard, the workflow lease and the durable recovery quarantine (C2/C6).
 *
 *   node --test test/pi/guard.test.mjs
 *
 *  - lease: one holder at a time across processes; a killed holder is never replaced by expiry or a dead pid on an
 *    ordinary acquire (only the explicit reclaim does that).
 *  - journal: the intent is durable before the effect; a killed coordinator leaves a blocked (pending, then quarantined)
 *    key; nothing is credited or dispatched twice until an authoritative outcome plus local teardown reconcile it.
 *  - guard: GUARD_ERROR, a killed helper and a timeout before dispatch leave zero dispatches, zero receipts, no intent.
 *  - adapter effects returned by guardedDispatch are committed under the lease, before the effect.
 *  - peer receipt (review-p16 r4/r5): the lease is held from the issuerAssignment lookup through the receipt write.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { piHost } from "../../scripts/core/host.mjs";
import { GUARD, guardedDispatch } from "../../scripts/core/pre-tool-guard.mjs";
import { handle as postHandle } from "../../scripts/core/post-tool-verifier.mjs";
import { isAlive, leaseHolder, reclaimDeadLease, withLeaseAsync, withLeaseSync, LEASE } from "../../scripts/workflow-lease.mjs";
import { INTENT, beginIntent, blockedIntents, creditStatus, readIntent, reconcileIntent, recoverJournal } from "../../scripts/dispatch-journal.mjs";
import { updateReview } from "../../scripts/review-state.mjs";
import { getProjectStateRoot } from "../../scripts/state-tools/resolve-state-dir.mjs";

const NODE = process.execPath;
const HOST_URL = pathToFileURL(new URL("../../scripts/core/host.mjs", import.meta.url).pathname).href;
const GUARD_URL = pathToFileURL(new URL("../../scripts/core/pre-tool-guard.mjs", import.meta.url).pathname).href;
const LEASE_URL = pathToFileURL(new URL("../../scripts/workflow-lease.mjs", import.meta.url).pathname).href;

function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-pi-guard-")));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  const stateDir = join(root, "state");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  return { root, project, ombHome, stateDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const hostArgs = (ws, extra = {}) => ({
  projectDir: ws.project, homeDir: ws.root, configDir: join(ws.root, ".pi"), env: { OMB_HOME: ws.ombHome },
  localRoot: { sessionId: "root-session", projectRoot: ws.project }, ...extra,
});
/** A frozen logical clock: only an abort signal can make a call late. */
const frozenHost = (ws, extra = {}) => piHost(hostArgs(ws, { now: () => 1700000000000, ...extra }));
/** The real clock, for a worker that must actually exceed its deadline. */
const realHost = (ws) => piHost(hostArgs(ws));
const readCall = (ws) => ({ tool_name: "Read", tool_input: { file_path: "a.js" }, cwd: ws.project });
const OPTS = (ws, key, extra = {}) => ({ execPath: NODE, timeoutMs: 20000, coordinator: { stateDir: ws.stateDir, key }, ...extra });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(path, ms = 20000) {
  const end = Date.now() + ms;
  while (!existsSync(path)) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${path}`);
    await sleep(25);
  }
}
function startChild(ws, name, source, cfg) {
  const file = join(ws.root, name);
  writeFileSync(file, source);
  const child = spawn(NODE, [file, JSON.stringify(cfg)], { stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d; });
  return { child, exited, stderr: () => stderr };
}
async function kill(c) {
  c.child.kill("SIGKILL");
  await c.exited;
}

// --- the lease ----------------------------------------------------------------

test("lease: one holder at a time; a second taker waits and then gets LEASE_TIMEOUT", () => {
  const ws = workspace();
  try {
    const outer = withLeaseSync(ws.stateDir, () => {
      assert.equal(leaseHolder(ws.stateDir).pid, process.pid);
      const inner = withLeaseSync(ws.stateDir, () => "never", { budgetMs: 80 });
      assert.deepEqual(inner, { ok: false, code: LEASE.TIMEOUT });
      // A live holder is never reclaimed.
      assert.equal(reclaimDeadLease(ws.stateDir), false);
      return "held";
    });
    assert.deepEqual(outer, { ok: true, value: "held" });
    assert.equal(leaseHolder(ws.stateDir), null);
    assert.equal(withLeaseSync(ws.stateDir, () => 1).ok, true);
  } finally { ws.cleanup(); }
});

test("lease: an abort ends the async wait; no lease means no state directory is created", async () => {
  const ws = workspace();
  try {
    const ac = new AbortController();
    const held = await withLeaseAsync(ws.stateDir, async () => {
      setTimeout(() => ac.abort(), 30);
      return withLeaseAsync(ws.stateDir, () => "never", { signal: ac.signal, budgetMs: 5000 });
    });
    assert.deepEqual(held.value, { ok: false, code: LEASE.ABORTED });
    const missing = join(ws.root, "no-such-state");
    assert.deepEqual(withLeaseSync(missing, () => 1), { ok: false, code: LEASE.NO_STATE });
    assert.equal(existsSync(missing), false);
  } finally { ws.cleanup(); }
});

test("lease: a killed holder is not replaced by expiry or a dead pid; only the explicit reclaim frees it", async () => {
  const ws = workspace();
  try {
    const marker = join(ws.root, "held");
    const holder = startChild(ws, "holder.mjs", `
      import { withLeaseSync } from ${JSON.stringify(LEASE_URL)};
      import { writeFileSync } from "node:fs";
      const cfg = JSON.parse(process.argv[2]);
      withLeaseSync(cfg.stateDir, () => { writeFileSync(cfg.marker, "held"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000); });
    `, { stateDir: ws.stateDir, marker });
    await waitFor(marker);
    const pid = holder.child.pid;
    await kill(holder);
    assert.equal(isAlive(pid), false);
    // The dead holder's lease still blocks an ordinary acquire: no transfer by expiry or by a dead pid.
    assert.deepEqual(withLeaseSync(ws.stateDir, () => 1, { budgetMs: 150 }), { ok: false, code: LEASE.TIMEOUT });
    assert.equal(leaseHolder(ws.stateDir).pid, pid);
    assert.equal(reclaimDeadLease(ws.stateDir), true);
    assert.equal(withLeaseSync(ws.stateDir, () => "ok").ok, true);
  } finally { ws.cleanup(); }
});

// --- kill the helper / the coordinator separately ------------------------------

const crashChild = `
  import { piHost } from ${JSON.stringify(HOST_URL)};
  import { guardedDispatch } from ${JSON.stringify(GUARD_URL)};
  import { writeFileSync } from "node:fs";
  const cfg = JSON.parse(process.argv[2]);
  const host = piHost({ projectDir: cfg.project, homeDir: cfg.root, configDir: cfg.root + "/.pi", env: { OMB_HOME: cfg.ombHome },
    now: () => 1700000000000, localRoot: { sessionId: "root-session", projectRoot: cfg.project } });
  const keep = setInterval(() => {}, 1000);
  await guardedDispatch({ tool_name: "Read", tool_input: { file_path: "a.js" }, cwd: cfg.project }, host, async () => {
    writeFileSync(cfg.started, "started");
    // The delayed fixture effect: it would land after the coordinator was killed.
    await new Promise((r) => setTimeout(r, 3000));
    writeFileSync(cfg.effect, "effect");
  }, { execPath: process.execPath, timeoutMs: 20000, coordinator: { stateDir: cfg.stateDir, key: cfg.key } });
  clearInterval(keep);
`;

test("a killed coordinator leaves the key blocked: no second dispatch, no credit, until reconciled", async () => {
  const ws = workspace();
  try {
    const cfg = { project: ws.project, root: ws.root, ombHome: ws.ombHome, stateDir: ws.stateDir, key: "call-1", started: join(ws.root, "started"), effect: join(ws.root, "effect") };
    const coord = startChild(ws, "coord.mjs", crashChild, cfg);
    await waitFor(cfg.started);
    // Durable intent exists before the effect, and the lease is not held across the dispatch.
    assert.equal(readIntent(ws.stateDir, "call-1").status, "pending");
    assert.equal(leaseHolder(ws.stateDir), null);
    const deadPid = coord.child.pid;
    await kill(coord);
    assert.equal(isAlive(deadPid), false);
    assert.equal(existsSync(cfg.effect), false);

    // A competing process restarts and races the same key before any recovery pass: refused, zero dispatches.
    let dispatched = 0;
    const raced = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; return "r"; }, OPTS(ws, "call-1"));
    assert.equal(raced.dispatched, false);
    assert.equal(raced.code, GUARD.QUARANTINED);
    assert.equal(dispatched, 0);
    assert.equal(readIntent(ws.stateDir, "call-1").status, "quarantined");
    assert.equal(creditStatus(ws.stateDir, "call-1").creditable, false);

    // The recovery pass keeps it quarantined (never freed by a dead pid); another key is unaffected.
    assert.deepEqual(recoverJournal(ws.stateDir), { ok: true, quarantined: [] });
    const other = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; return "r2"; }, OPTS(ws, "call-2"));
    assert.equal(other.dispatched, true);
    assert.equal(other.receipt, "r2");
    assert.equal(dispatched, 1);

    // Unknown outcome, missing source or missing teardown: still blocked.
    for (const bad of [{ outcome: "unknown", source: "s", teardown: true }, { outcome: "absent", source: "", teardown: true }, { outcome: "absent", source: "s" }, { outcome: "absent", source: "s", teardown: false }]) {
      assert.equal(reconcileIntent(ws.stateDir, "call-1", bad).ok, false);
    }
    assert.equal(readIntent(ws.stateDir, "call-1").status, "quarantined");
    const still = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; }, OPTS(ws, "call-1"));
    assert.equal(still.dispatched, false);

    // Authoritative "completed" plus teardown: credited, and still never dispatched a second time.
    assert.equal(reconcileIntent(ws.stateDir, "call-1", { outcome: "completed", source: "host-result:run-1", teardown: true }).ok, true);
    assert.equal(creditStatus(ws.stateDir, "call-1").creditable, true);
    const again = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; }, OPTS(ws, "call-1"));
    assert.equal(again.dispatched, false);
    assert.equal(dispatched, 1);
  } finally { ws.cleanup(); }
});

test("a pending intent whose owner died is quarantined by recovery; absent plus teardown frees one fresh dispatch", async () => {
  const ws = workspace();
  try {
    const cfg = { project: ws.project, root: ws.root, ombHome: ws.ombHome, stateDir: ws.stateDir, key: "call-9", started: join(ws.root, "started"), effect: join(ws.root, "effect") };
    const coord = startChild(ws, "coord.mjs", crashChild, cfg);
    await waitFor(cfg.started);
    await kill(coord);
    assert.deepEqual(blockedIntents(ws.stateDir), [{ key: "call-9", status: "pending", reason: null }]);
    assert.deepEqual(recoverJournal(ws.stateDir), { ok: true, quarantined: ["call-9"] });
    assert.equal(readIntent(ws.stateDir, "call-9").reason, "owner-died");
    // Reconcile only a quarantined record, and only with an authoritative absent + teardown.
    assert.equal(reconcileIntent(ws.stateDir, "call-9", { outcome: "absent", source: "host-result:none", teardown: true }).ok, true);
    let dispatched = 0;
    const fresh = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; return "ok"; }, OPTS(ws, "call-9"));
    assert.equal(fresh.dispatched, true);
    assert.equal(dispatched, 1);
    assert.equal(creditStatus(ws.stateDir, "call-9").creditable, true);
    assert.deepEqual(blockedIntents(ws.stateDir), []);
  } finally { ws.cleanup(); }
});

test("a killed helper, a throwing evaluator and a timeout before dispatch give zero dispatches, zero receipts, no intent", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const dispatch = () => { dispatched++; return "receipt"; };
    const cases = [
      ["self-kill", "process.kill(process.pid, 'SIGKILL');", GUARD.ERROR, 20000],
      ["rehash failure", "throw new Error('rehash failed');", GUARD.ERROR, 20000],
      ["garbage", "process.stdout.write('not json');", GUARD.ERROR, 20000],
      ["hang", "setInterval(() => {}, 1000);", GUARD.TIMEOUT, 600],
    ];
    for (const [name, body, code, timeoutMs] of cases) {
      const worker = join(ws.root, `w-${name.replace(/\W/g, "")}.mjs`);
      writeFileSync(worker, body);
      const r = await guardedDispatch(readCall(ws), realHost(ws), dispatch, OPTS(ws, `k-${name}`, { worker, timeoutMs, killGraceMs: 200 }));
      assert.equal(r.dispatched, false, name);
      assert.equal(r.decision, "deny", name);
      assert.equal(r.code, code, name);
      assert.equal(r.receipt, undefined, name);
      assert.equal(readIntent(ws.stateDir, `k-${name}`), null, name);
    }
    assert.equal(dispatched, 0);
    assert.deepEqual(blockedIntents(ws.stateDir), []);
    assert.equal(leaseHolder(ws.stateDir), null);
  } finally { ws.cleanup(); }
});

// --- the coordinator in one process -------------------------------------------

test("a second call on an in-flight key is refused; the first completes and is credited once", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    let started;
    const startedP = new Promise((r) => { started = r; });
    let release;
    const gate = new Promise((r) => { release = r; });
    const first = guardedDispatch(readCall(ws), frozenHost(ws), async () => { dispatched++; started(); await gate; return "first"; }, OPTS(ws, "k"));
    await startedP;
    assert.equal(creditStatus(ws.stateDir, "k").creditable, false);
    const second = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; return "second"; }, OPTS(ws, "k"));
    assert.equal(second.dispatched, false);
    assert.equal(second.code, GUARD.QUARANTINED);
    assert.match(second.output.hookSpecificOutput.permissionDecisionReason, new RegExp(INTENT.IN_FLIGHT));
    release();
    const done = await first;
    assert.equal(done.dispatched, true);
    assert.equal(done.receipt, "first");
    assert.equal(done.intent.key, "k");
    assert.equal(creditStatus(ws.stateDir, "k").creditable, true);
    const third = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; }, OPTS(ws, "k"));
    assert.equal(third.dispatched, false);
    assert.equal(dispatched, 1);
  } finally { ws.cleanup(); }
});

test("a cancelled dispatch and an in-time rejection quarantine the key: no receipt, no credit, no retry", async () => {
  const ws = workspace();
  try {
    const ac = new AbortController();
    const late = await guardedDispatch(readCall(ws), frozenHost(ws), async () => { ac.abort(); return "x"; }, OPTS(ws, "late", { signal: ac.signal }));
    assert.equal(late.dispatched, true);
    assert.equal(late.ambiguous, true);
    assert.equal(late.code, GUARD.ABORTED);
    assert.equal(late.receipt, undefined);
    assert.match(readIntent(ws.stateDir, "late").reason, /outcome-unknown/);

    await assert.rejects(guardedDispatch(readCall(ws), frozenHost(ws), async () => { throw new Error("transport"); }, OPTS(ws, "rej")), /transport/);
    assert.equal(readIntent(ws.stateDir, "rej").status, "quarantined");

    let dispatched = 0;
    for (const key of ["late", "rej"]) {
      const r = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; }, OPTS(ws, key));
      assert.equal(r.dispatched, false);
      assert.equal(creditStatus(ws.stateDir, key).creditable, false);
    }
    assert.equal(dispatched, 0);
  } finally { ws.cleanup(); }
});

test("adapter effects are committed under the lease, before the effect, and only after an allow with a recorded intent", async () => {
  const ws = workspace();
  try {
    const order = [];
    const effects = [];
    const commit = (planned) => {
      order.push(["commit", leaseHolder(ws.stateDir)?.pid, readIntent(ws.stateDir, "c1")?.status]);
      effects.push(planned);
      return 0;
    };
    const r = await guardedDispatch(readCall(ws), frozenHost(ws), () => { order.push(["dispatch", leaseHolder(ws.stateDir)?.pid]); return "r"; }, OPTS(ws, "c1", { coordinator: { stateDir: ws.stateDir, key: "c1", commit } }));
    assert.equal(r.dispatched, true);
    assert.deepEqual(order, [["commit", process.pid, "pending"], ["dispatch", undefined]]);
    assert.equal(r.effectsApplied, 0);

    // A deny commits nothing and records no intent.
    const denied = await guardedDispatch({ tool_name: "Write", tool_input: { file_path: join(ws.project, "a.js"), content: "x" }, cwd: ws.project }, piHost(hostArgs(ws, { localRoot: undefined, now: () => 1700000000000 })), () => { order.push("bad"); }, OPTS(ws, "c2", { coordinator: { stateDir: ws.stateDir, key: "c2", commit } }));
    assert.equal(denied.dispatched, false);
    assert.equal(effects.length, 1);
    assert.equal(readIntent(ws.stateDir, "c2"), null);

    // A refused key commits nothing either.
    const refused = await guardedDispatch(readCall(ws), frozenHost(ws), () => { order.push("bad"); }, OPTS(ws, "c1", { coordinator: { stateDir: ws.stateDir, key: "c1", commit } }));
    assert.equal(refused.dispatched, false);
    assert.equal(effects.length, 1);
    assert.equal(order.includes("bad"), false);
  } finally { ws.cleanup(); }
});

test("a commit that fails dispatches nothing and frees the key (nothing was dispatched)", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const r = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; }, OPTS(ws, "f1", { coordinator: { stateDir: ws.stateDir, key: "f1", commit: () => { throw new Error("disk full"); } } }));
    assert.equal(r.dispatched, false);
    assert.equal(r.code, GUARD.ERROR);
    assert.equal(dispatched, 0);
    assert.equal(readIntent(ws.stateDir, "f1").status, "reconciled-absent");
    assert.equal(creditStatus(ws.stateDir, "f1").creditable, false);
    const ok = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; return "r"; }, OPTS(ws, "f1"));
    assert.equal(ok.dispatched, true);
    assert.equal(dispatched, 1);
  } finally { ws.cleanup(); }
});

test("a malformed coordinator and an unavailable lease dispatch nothing", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const bad = await guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; }, { execPath: NODE, timeoutMs: 20000, coordinator: { key: "k" } });
    assert.equal(bad.code, GUARD.ERROR);
    const held = withLeaseSync(ws.stateDir, () => null) && await withLeaseAsync(ws.stateDir, () => guardedDispatch(readCall(ws), frozenHost(ws), () => { dispatched++; }, OPTS(ws, "L", { coordinator: { stateDir: ws.stateDir, key: "L", leaseBudgetMs: 60 } })));
    assert.equal(held.value.dispatched, false);
    assert.equal(held.value.code, GUARD.LEASE);
    assert.equal(dispatched, 0);
    assert.equal(readIntent(ws.stateDir, "L"), null);
    // The journal refuses an empty key outright.
    assert.equal(beginIntent(ws.stateDir, "").code, INTENT.BAD);
  } finally { ws.cleanup(); }
});

// --- the peer receipt write (review-p16 r4/r5) --------------------------------

const WORKFLOW_ID = "root-session";
const PEER = (ws) => ({
  projectRoot: ws.project, workflowId: WORKFLOW_ID, role: "reviewer", rootEpoch: "epoch-1",
  peerId: "peer-1", runId: "run-1", index: 1, generation: 2, localSessionId: "peer-session",
});
function seedPeer(ws, hostExtra = {}) {
  const host = piHost({ env: { OMB_HOME: ws.ombHome }, projectDir: ws.project, ...hostExtra });
  const dir = join(getProjectStateRoot(ws.project, host), "sessions", WORKFLOW_ID);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), JSON.stringify({ active: true, mode: "mr.beads", current_phase: "phase_6_review" }));
  writeFileSync(join(dir, "subagent-tracking.json"), JSON.stringify({
    agents: [{ id: "peer-1", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", generation: 2, local_session_id: "peer-session" } }],
  }));
  updateReview(dir, "bd-1", (rec) => { rec.round = 2; rec.seats = ["reviewer"]; rec.candidate = "abc123"; rec.status = "frozen"; }, host);
  return { host, dir };
}
function msgEvent(ws) {
  const input = { thread: "bd-1", subj: "[APPROVE] bd-1", body: "Seat: reviewer\nRound: 2\nCandidate: abc123\nCounts: P1=0 P2=0 P3=0" };
  return {
    tool_name: "mcp__beads-village__msg", tool_input: input, tool_response: JSON.stringify({ id: "m-1", ok: true }),
    workflow: PEER(ws), agent_type: "oh-my-beads:reviewer",
    permit: { target: "mcp__beads-village__msg", args: input, caller: "peer-1", role: "oh-my-beads:reviewer", generation: 2 },
  };
}
const receipts = (dir) => JSON.parse(readFileSync(join(dir, "reviews", "bd-1.json"), "utf8")).receipts ?? [];

test("peer receipt: the lease is held through the receipt write and released after it", async () => {
  const ws = workspace();
  try {
    const holders = [];
    let dir;
    const clock = () => { if (dir) holders.push(leaseHolder(dir)?.pid ?? null); return 1700000000000; };
    const seeded = seedPeer(ws, { now: clock });
    dir = seeded.dir;
    await postHandle(msgEvent(ws), seeded.host);
    assert.equal(receipts(dir).length, 1);
    assert.equal(receipts(dir)[0].promoted, false);
    assert.ok(holders.includes(process.pid), "the receipt/fact write ran while this process held the workflow lease");
    assert.equal(leaseHolder(dir), null);
  } finally { ws.cleanup(); }
});

test("peer receipt: with the lease unavailable nothing is written; once free the same event records its receipt", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seedPeer(ws);
    await withLeaseAsync(dir, async () => { await postHandle(msgEvent(ws), host); });
    assert.equal(receipts(dir).length, 0, "no lease, no receipt and no fact");
    await postHandle(msgEvent(ws), host);
    assert.equal(receipts(dir).length, 1);
    assert.equal(leaseHolder(dir), null);
  } finally { ws.cleanup(); }
});

test("peer receipt: a correction (generation bump) made under the lease lands before or after the whole write, never between", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seedPeer(ws);
    // The parent bumps the generation while holding the lease; the peer's event waits, then fails the assignment check.
    await withLeaseAsync(dir, async () => {
      writeFileSync(join(dir, "subagent-tracking.json"), JSON.stringify({
        agents: [{ id: "peer-1", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", generation: 3, local_session_id: "peer-session" } }],
      }));
      await postHandle(msgEvent(ws), host);
    });
    await postHandle(msgEvent(ws), host);
    assert.equal(receipts(dir).length, 0, "a superseded generation never records a receipt");
  } finally { ws.cleanup(); }
});
