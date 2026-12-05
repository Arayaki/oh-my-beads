/**
 * pi port P1.7 — the PreToolUse (enforcer) core, its CC shell and the pi protected evaluation.
 *
 *   node --test test/pi/core-enforcer.test.mjs
 *   npm run test:pi
 *
 * Covers: core purity, CC shell parity (parse failure allows, a JSON null fails closed),
 * pi identity (a peer is keyed by peer + generation + child session, a payload agent_type
 * is never authority, an unverified caller runs and writes nothing), strict mode (a gate
 * error is thrown, not swallowed) and the protected child-process evaluation
 * (GUARD_ERROR / GUARD_TIMEOUT / GUARD_ABORTED, zero dispatches on any failure).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost, piHost } from "../../scripts/core/host.mjs";
import { handle as coreHandle, applyEffects } from "../../scripts/core/pre-tool-enforcer.mjs";
import { evaluateProtected as coreEvaluate, guardedDispatch as coreGuarded, GUARD, GUARD_PROTOCOL, validOutputShape } from "../../scripts/core/pre-tool-guard.mjs";
import { getProjectStateRoot } from "../../scripts/state-tools/resolve-state-dir.mjs";
import { updateReview, readReview, computeCandidate } from "../../scripts/review-state.mjs";
import { beadCliCalls } from "../../scripts/bash-beads.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const SHELL = join(REPO, "scripts", "pre-tool-enforcer.mjs");
const ALLOW_BYTES = '{"continue":true,"hookSpecificOutput":{"hookEventName":"PreToolUse"}}';

function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-pi-enf-")));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const ARGS = (ws) => ({
  projectDir: ws.project,
  homeDir: ws.root,
  configDir: join(ws.root, ".pi"),
  env: { OMB_HOME: ws.ombHome },
  now: () => 1700000000000,
});

const piRootHost = (ws, extra = {}) => piHost({ ...ARGS(ws), localRoot: { sessionId: "root-session", projectRoot: ws.project }, ...extra });
const piBareHost = (ws, extra = {}) => piHost({ ...ARGS(ws), ...extra });

const rootWorkflow = (ws) => ({ projectRoot: ws.project, workflowId: "root-session", localSessionId: "root-session", role: "master", rootEpoch: "e1" });
const peerWorkflow = (ws, extra = {}) => ({
  projectRoot: ws.project, workflowId: "root-session", localSessionId: "child-1", role: "reviewer",
  rootEpoch: "e1", peerId: "peer-1", runId: "run-1", index: 1, generation: 2, ...extra,
});
const stateDirOf = (ws) => join(getProjectStateRoot(ws.project, piBareHost(ws)), "sessions", "root-session");
// The workflow identity is the adapter's trusted argument, never a payload field: `call` keeps it beside the payload and
// the wrappers below hand it to the core as `options.workflow`.
const trustedWorkflow = new WeakMap();
const call = (ws, tool, input, workflow, extra = {}) => {
  const payload = { tool_name: tool, tool_input: input, cwd: ws.project, ...extra };
  if (workflow) trustedWorkflow.set(payload, workflow);
  return payload;
};
const withWorkflow = (payload, options = {}) => (trustedWorkflow.has(payload) ? { workflow: trustedWorkflow.get(payload), ...options } : options);
const handle = (payload, host, options = {}) => coreHandle(payload, host, withWorkflow(payload, options));
const evaluateProtected = (payload, host, options = {}) => coreEvaluate(payload, host, withWorkflow(payload, options));
const guardedDispatch = (payload, host, dispatch, options = {}) => coreGuarded(payload, host, dispatch, withWorkflow(payload, options));
const decisionOf = (out) => out?.hookSpecificOutput?.permissionDecision ?? "allow";
const reasonOf = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? "";
const tree = (dir) => readdirSync(dir, { recursive: true }).sort();

function activeSession(ws) {
  const dir = stateDirOf(ws);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), JSON.stringify({ active: true, mode: "mr.beads", started_at: "2023-11-14T22:13:20.000Z" }));
  return dir;
}

// ---------------------------------------------------------------------------------------------
// Core purity
// ---------------------------------------------------------------------------------------------

test("the core reads no ambient process, clock or home directory", () => {
  for (const file of ["pre-tool-enforcer.mjs", "pre-tool-guard.mjs"]) {
    const src = readFileSync(join(REPO, "scripts", "core", file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const re of [/\bprocess\./, /\bconsole\./, /\bhomedir\b/, /\bDate\.now\(/, /\bnew Date\(\)/, /\.cwd\(\)/, /process\.exit/]) {
      assert.doesNotMatch(src, re, `${file} must not contain ${re}`);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// CC parity
// ---------------------------------------------------------------------------------------------

test("CC: unparseable input allows with the exact old bytes, a JSON null still throws", () => {
  const ws = workspace();
  try {
    const host = ccHost({ projectDir: ws.project, env: { OMB_HOME: ws.ombHome } });
    assert.equal(JSON.stringify(handle(undefined, host)), ALLOW_BYTES);
    assert.throws(() => handle(null, host), TypeError);
  } finally { ws.cleanup(); }
});

test("CC: rm -rf / is denied through the core", () => {
  const ws = workspace();
  try {
    const host = ccHost({ projectDir: ws.project, env: { OMB_HOME: ws.ombHome } });
    const out = handle({ tool_name: "Bash", tool_input: { command: "rm -rf /" }, cwd: ws.project }, host);
    assert.equal(decisionOf(out), "deny");
    assert.match(reasonOf(out), /Refusing rm on root filesystem/);
  } finally { ws.cleanup(); }
});

test("CC shell: garbage stdin allows, a JSON null exits non-zero, output has no trailing newline", () => {
  const ws = workspace();
  try {
    const env = { PATH: process.env.PATH, OMB_HOME: ws.ombHome };
    const garbage = spawnSync(process.execPath, [SHELL], { input: "not json", cwd: ws.project, env, encoding: "utf8" });
    assert.equal(garbage.status, 0);
    assert.equal(garbage.stdout, ALLOW_BYTES);
    const nul = spawnSync(process.execPath, [SHELL], { input: "null", cwd: ws.project, env, encoding: "utf8" });
    assert.notEqual(nul.status, 0);
    const deny = spawnSync(process.execPath, [SHELL], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "rm -rf /" }, cwd: ws.project }), cwd: ws.project, env, encoding: "utf8" });
    assert.equal(deny.status, 0);
    assert.equal(decisionOf(JSON.parse(deny.stdout)), "deny");
    assert.ok(!deny.stdout.endsWith("\n"));
  } finally { ws.cleanup(); }
});

// ---------------------------------------------------------------------------------------------
// pi identity
// ---------------------------------------------------------------------------------------------

test("pi: an unverified caller runs nothing and writes nothing", () => {
  const ws = workspace();
  try {
    const before = tree(ws.ombHome);
    for (const payload of [
      call(ws, "Read", { file_path: "a.js" }),                                   // no identity, no local root
      call(ws, "Read", { file_path: "a.js" }, { projectRoot: ws.project }),      // no workflowId
      call(ws, "Read", { file_path: "a.js" }, null, { agent_type: "oh-my-beads:master" }),
    ]) {
      const out = handle(payload, piBareHost(ws));
      assert.equal(decisionOf(out), "deny");
      assert.match(reasonOf(out), /IDENTITY/);
    }
    assert.deepEqual(tree(ws.ombHome), before);
  } finally { ws.cleanup(); }
});

test("pi: a fresh local root and a verified root are allowed to read", () => {
  const ws = workspace();
  try {
    assert.equal(decisionOf(handle(call(ws, "Read", { file_path: "a.js" }), piRootHost(ws))), "allow");
    assert.equal(decisionOf(handle(call(ws, "Read", { file_path: "a.js" }, rootWorkflow(ws)), piBareHost(ws))), "allow");
  } finally { ws.cleanup(); }
});

test("pi: a peer's role comes from its verified identity, never from the payload", () => {
  const ws = workspace();
  try {
    const host = piBareHost(ws);
    const write = { file_path: join(ws.project, "a.js"), content: "x" };
    const plain = handle(call(ws, "Write", write, peerWorkflow(ws)), host);
    assert.equal(decisionOf(plain), "deny");
    assert.match(reasonOf(plain), /Reviewer is read-only/);
    // a forged agent_type / agent_id in the payload changes nothing
    const forged = handle(call(ws, "Write", write, peerWorkflow(ws), { agent_type: "oh-my-beads:master", agent_id: "root" }), host);
    assert.equal(decisionOf(forged), "deny");
    assert.match(reasonOf(forged), /Reviewer is read-only/);
    assert.equal(decisionOf(handle(call(ws, "Read", { file_path: "a.js" }, peerWorkflow(ws)), host)), "allow");
  } finally { ws.cleanup(); }
});

test("pi: an incomplete peer identity or a root role on a peer is refused", () => {
  const ws = workspace();
  try {
    const host = piBareHost(ws);
    for (const wf of [
      peerWorkflow(ws, { localSessionId: undefined }),
      peerWorkflow(ws, { localSessionId: "" }),
      peerWorkflow(ws, { peerId: "" }),
      peerWorkflow(ws, { role: "wizard" }),
      peerWorkflow(ws, { role: "master" }),
      peerWorkflow(ws, { generation: 1.5 }),
    ]) {
      const out = handle(call(ws, "Read", { file_path: "a.js" }, wf), host);
      assert.equal(decisionOf(out), "deny", JSON.stringify(wf));
    }
  } finally { ws.cleanup(); }
});

test("pi: a peer's done() call is denied and writes no review or health state", () => {
  const ws = workspace();
  try {
    const dir = activeSession(ws);
    const before = tree(ws.ombHome);
    const out = handle(call(ws, "mcp__beads-village__done", { id: "bd-1", msg: "ACCEPT x" }, peerWorkflow(ws)), piBareHost(ws));
    assert.equal(decisionOf(out), "deny");
    assert.deepEqual(tree(ws.ombHome), before);
    assert.deepEqual(readdirSync(dir), ["session.json"]);
  } finally { ws.cleanup(); }
});

// ---------------------------------------------------------------------------------------------
// strict mode
// ---------------------------------------------------------------------------------------------

test("a gate error is swallowed by default and thrown in strict mode", () => {
  const ws = workspace();
  try {
    activeSession(ws);
    const errs = [];
    const mk = () => piBareHost(ws, {
      io: { stdout() {}, stderr: (c) => errs.push(String(c)) },
      now: () => { throw new Error("clock broke"); },
    });
    const payload = call(ws, "Edit", { file_path: join(ws.project, "a.js"), old_string: "a", new_string: "b" }, rootWorkflow(ws));
    const out = handle(payload, mk());
    assert.equal(decisionOf(out), "allow");
    assert.ok(errs.some((e) => /error ignored: clock broke/.test(e)), errs.join("|"));
    assert.throws(() => handle(payload, mk(), { strict: true }), /clock broke/);
  } finally { ws.cleanup(); }
});

// ---------------------------------------------------------------------------------------------
// protected evaluation
// ---------------------------------------------------------------------------------------------

const NODE = process.execPath;

function fixtureWorker(ws, name, body) {
  const file = join(ws.root, name);
  writeFileSync(file, body);
  return file;
}

test("protected: an allow runs the real worker and dispatches exactly once", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const r = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), piRootHost(ws), () => { dispatched++; return "receipt-1"; }, { execPath: NODE, timeoutMs: 20000 });
    assert.equal(r.dispatched, true);
    assert.equal(r.decision, "allow");
    assert.equal(r.receipt, "receipt-1");
    assert.equal(dispatched, 1);
  } finally { ws.cleanup(); }
});

test("protected: a host without transportNow fails closed and dispatches nothing", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const host = piRootHost(ws);
    delete host.transportNow;
    const r = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), host, () => { dispatched++; }, { execPath: NODE, timeoutMs: 20000 });
    assert.equal(r.dispatched, false);
    assert.equal(r.decision, "deny");
    assert.equal(r.code, GUARD.UNAVAILABLE);
    assert.equal(dispatched, 0);
  } finally { ws.cleanup(); }
});

test("protected: a deny and an unverified caller dispatch nothing", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const dispatch = () => { dispatched++; };
    const denied = await guardedDispatch(call(ws, "Write", { file_path: join(ws.project, "a.js"), content: "x" }, peerWorkflow(ws)), piBareHost(ws), dispatch, { execPath: NODE, timeoutMs: 20000 });
    assert.equal(denied.dispatched, false);
    assert.equal(denied.decision, "deny");
    assert.match(reasonOf(denied.output), /Reviewer is read-only/);
    const unverified = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), piBareHost(ws), dispatch, { execPath: NODE, timeoutMs: 20000 });
    assert.equal(unverified.dispatched, false);
    assert.match(reasonOf(unverified.output), /IDENTITY/);
    assert.equal(dispatched, 0);
  } finally { ws.cleanup(); }
});

test("protected: a worker that throws or prints garbage is GUARD_ERROR with zero dispatches", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const dispatch = () => { dispatched++; };
    for (const body of ['throw new Error("boom");', 'process.stdout.write("not json");', "process.exit(3);"]) {
      const worker = fixtureWorker(ws, "w.mjs", body);
      const r = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), piRootHost(ws), dispatch, { execPath: NODE, worker, timeoutMs: 20000 });
      assert.equal(r.dispatched, false, body);
      assert.equal(r.decision, "deny", body);
      assert.equal(r.code, GUARD.ERROR, body);
      assert.match(reasonOf(r.output), /GUARD_ERROR/);
    }
    assert.equal(dispatched, 0);
  } finally { ws.cleanup(); }
});

test("protected: a hung worker is GUARD_TIMEOUT and is reaped", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const worker = fixtureWorker(ws, "hang.mjs", "setTimeout(() => {}, 60000);");
    const started = Date.now();
    const r = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), piRootHost(ws), () => { dispatched++; }, { execPath: NODE, worker, timeoutMs: 300, killGraceMs: 100 });
    assert.equal(r.dispatched, false);
    assert.equal(r.code, GUARD.TIMEOUT);
    assert.equal(dispatched, 0);
    assert.ok(Date.now() - started < 10000, "the evaluator must not run to its natural end");
  } finally { ws.cleanup(); }
});

test("protected: a cancelled call is GUARD_ABORTED, before and during evaluation", async () => {
  const ws = workspace();
  try {
    let spawns = 0;
    let dispatched = 0;
    const dispatch = () => { dispatched++; };
    const pre = new AbortController();
    pre.abort();
    const host = piRootHost(ws, { spawn: () => { spawns++; throw new Error("must not spawn"); } });
    const a = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), host, dispatch, { execPath: NODE, signal: pre.signal });
    assert.equal(a.code, GUARD.ABORTED);
    assert.equal(spawns, 0);

    const worker = fixtureWorker(ws, "hang2.mjs", "setTimeout(() => {}, 60000);");
    const live = new AbortController();
    setTimeout(() => live.abort(), 300);
    const b = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), piRootHost(ws), dispatch, { execPath: NODE, worker, signal: live.signal, timeoutMs: 20000, killGraceMs: 100 });
    assert.equal(b.dispatched, false);
    assert.equal(b.code, GUARD.ABORTED);
    assert.equal(dispatched, 0);
  } finally { ws.cleanup(); }
});

test("protected: no abortable exec or no node path is GUARD_UNAVAILABLE", async () => {
  const ws = workspace();
  try {
    const cc = await evaluateProtected(call(ws, "Read", { file_path: "a.js" }), ccHost({ projectDir: ws.project, env: {} }), { execPath: NODE });
    assert.equal(cc.code, GUARD.UNAVAILABLE);
    assert.equal(cc.decision, "deny");
    const noNode = await evaluateProtected(call(ws, "Read", { file_path: "a.js" }), piRootHost(ws), {});
    assert.equal(noNode.code, GUARD.UNAVAILABLE);
  } finally { ws.cleanup(); }
});

test("protected: an absent or malformed request is GUARD_ERROR and never dispatches", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    for (const bad of [undefined, null, "x", [], {}, { tool_name: "" }, { tool_name: 5 }]) {
      const r = await guardedDispatch(bad, piRootHost(ws), () => { dispatched++; }, { execPath: NODE, timeoutMs: 20000 });
      assert.equal(r.dispatched, false, JSON.stringify(bad));
      assert.equal(r.code, GUARD.ERROR, JSON.stringify(bad));
    }
    assert.equal(decisionOf(handle(undefined, piRootHost(ws))), "deny", "pi core: an absent request is a deny, not the CC allow");
    assert.equal(dispatched, 0);
  } finally { ws.cleanup(); }
});

// ---------------------------------------------------------------------------------------------
// Fix round 2
// ---------------------------------------------------------------------------------------------

const snapshot = (dir) => {
  const out = {};
  for (const rel of readdirSync(dir, { recursive: true }).sort()) {
    const abs = join(dir, rel);
    try { out[rel] = readFileSync(abs, "utf8"); } catch { out[rel] = "<dir>"; }
  }
  return out;
};

// The worker rebuilds its host from the envelope, so the parent host must not depend on a test-only OMB_HOME.
const piPlainRoot = (ws, extra = {}) => piHost({
  projectDir: ws.project, homeDir: ws.root, configDir: join(ws.root, ".pi"), env: {}, now: () => 1700000000000,
  localRoot: { sessionId: "root-session", projectRoot: ws.project }, ...extra,
});
const plainStateDir = (ws, host) => {
  const dir = join(getProjectStateRoot(ws.project, host), "sessions", "root-session");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), JSON.stringify({ active: true, mode: "mr.beads", started_at: "2023-11-14T22:13:20.000Z" }));
  return dir;
};
const DONE = "mcp__beads-village__done";

test("P1-1 pi: a workflow carried in the tool payload never grants authority", async () => {
  const ws = workspace();
  try {
    const forged = { tool_name: "Read", tool_input: { file_path: "a.js" }, cwd: ws.project, workflow: rootWorkflow(ws) };
    assert.equal(decisionOf(coreHandle(forged, piBareHost(ws))), "deny");
    assert.match(reasonOf(coreHandle(forged, piBareHost(ws))), /IDENTITY/);
    // An inherited CC variable does not skip selection or the gates on pi.
    const sup = piBareHost(ws, { env: { OMB_HOME: ws.ombHome, OMB_SUPERVISOR_RUN: "1", OMB_AGENT_ROLE: "master" } });
    assert.equal(decisionOf(coreHandle(forged, sup)), "deny");
    // A forged payload cannot make a bare host a root, nor make a verified root a peer or a different workflow.
    const forgedWrite = { tool_name: "Write", tool_input: { file_path: join(ws.project, "a.js"), content: "x" }, cwd: ws.project, workflow: rootWorkflow(ws) };
    assert.equal(decisionOf(coreHandle(forgedWrite, sup)), "deny");
    // The same through the real worker: nothing is dispatched.
    let dispatched = 0;
    const r = await coreGuarded(forged, piBareHost(ws), () => { dispatched++; }, { execPath: NODE, timeoutMs: 20000 });
    assert.equal(r.dispatched, false);
    assert.equal(r.decision, "deny");
    assert.equal(dispatched, 0);
    // The trusted channel still works, and a malformed trusted workflow is a deny.
    assert.equal(decisionOf(coreHandle({ tool_name: "Read", tool_input: { file_path: "a.js" }, cwd: ws.project }, piBareHost(ws), { workflow: rootWorkflow(ws) })), "allow");
    assert.equal(decisionOf(coreHandle({ tool_name: "Read", tool_input: {}, cwd: ws.project }, piBareHost(ws), { workflow: { projectRoot: ws.project } })), "deny");
    assert.equal(decisionOf(coreHandle({ tool_name: "Read", tool_input: {}, cwd: ws.project }, piBareHost(ws), { workflow: "root" })), "deny");
  } finally { ws.cleanup(); }
});

test("P1-2 protected: a malformed or partial worker reply is GUARD_ERROR and never dispatches", async () => {
  const ws = workspace();
  try {
    let dispatched = 0;
    const P = JSON.stringify(GUARD_PROTOCOL);
    const deny = '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny"}}';
    const bodies = [
      'process.stdout.write("{}")',
      `process.stdout.write(JSON.stringify({protocol:${P}}))`,
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"allow"}))`,
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"bogus",output:{continue:true}}))`,
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"allow",output:${deny}}))`,
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"allow",output:"x"}))`,
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"allow",output:{continue:true},effects:"x"}))`,
      'process.stdout.write(JSON.stringify({decision:"allow",output:{continue:true}}))',
      `process.stdout.write('{"protocol":${GUARD_PROTOCOL},"decision":"al')`.replace(`:${GUARD_PROTOCOL}`, `:"${GUARD_PROTOCOL}"`),
      'process.stdout.write("[]")',
      // A partial allow: right protocol and an explicit allow, but no PreToolUse hook object or continue:true.
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"allow",output:{},effects:[]}))`,
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"allow",output:{continue:false,hookSpecificOutput:{hookEventName:"PreToolUse"}},effects:[]}))`,
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"allow",output:{continue:true},effects:[]}))`,
      `process.stdout.write(JSON.stringify({protocol:${P},decision:"ask",output:{continue:true,hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"ask"}},effects:[]}))`,
    ];
    for (const body of bodies) {
      const worker = fixtureWorker(ws, "partial.mjs", body);
      const r = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), piRootHost(ws), () => { dispatched++; }, { execPath: NODE, worker, timeoutMs: 20000 });
      assert.equal(r.dispatched, false, body);
      assert.equal(r.code, GUARD.ERROR, body);
    }
    assert.equal(dispatched, 0);
    // A complete, explicit reply still dispatches once.
    const good = fixtureWorker(ws, "good.mjs", `process.stdout.write(JSON.stringify({protocol:${P},decision:"allow",output:{continue:true,hookSpecificOutput:{hookEventName:"PreToolUse"}},effects:[]}))`);
    const ok = await guardedDispatch(call(ws, "Read", { file_path: "a.js" }), piRootHost(ws), () => { dispatched++; return 1; }, { execPath: NODE, worker: good, timeoutMs: 20000 });
    assert.equal(ok.dispatched, true, JSON.stringify(ok.output));
    assert.equal(dispatched, 1);
    // The worker checks its own output too: an enforcer output that is not a complete hook output exits non-zero.
    assert.equal(validOutputShape({}), false);
    assert.equal(validOutputShape({ continue: false, hookSpecificOutput: { hookEventName: "PreToolUse" } }), false);
    assert.equal(validOutputShape(JSON.parse(ALLOW_BYTES)), true);
  } finally { ws.cleanup(); }
});

test("P1-3 pi: the done gate awaits the rehash and never falls back to warn", async () => {
  const ws = workspace();
  try {
    const host = piRootHost(ws);
    const S = activeSession(ws);
    writeFileSync(join(S, "hook-health.json"), JSON.stringify({ msg_seen: 3 }));
    const rec = { reservations: [], writes: [], agent_ids: [] };
    const real = await computeCandidate(ws.project, rec, { host });
    assert.match(real.candidate, /^sha256:/, "the empty candidate is hashed");
    const freeze = (candidate) => updateReview(S, "bd-1", (r) => {
      Object.assign(r, { status: "frozen", decision: "ACCEPT", candidate, round: 1, reservations: [], writes: [], agent_ids: [], seats: [], plan_reason: "R0 skip", decision_candidate: candidate });
      return true;
    }, host);
    const doneCall = () => call(ws, DONE, { id: "bd-1" }, rootWorkflow(ws));

    freeze(real.candidate);
    const pending = handle(doneCall(), host);
    assert.equal(typeof pending?.then, "function", "the pi done gate returns a Promise instead of reading one synchronously");
    assert.equal(decisionOf(await pending), "allow");

    freeze("sha256:not-the-candidate");
    const mismatch = await handle(doneCall(), host);
    assert.equal(decisionOf(mismatch), "deny");
    assert.match(reasonOf(mismatch), /candidate changed/);

    freeze("unhashed");
    const unverified = await handle(doneCall(), host);
    assert.equal(decisionOf(unverified), "deny", "an unverifiable candidate is a deny on pi, not a warning");
    assert.match(reasonOf(unverified), /verification unavailable/);

    // A rehash that rejects is an error in strict mode and a deny otherwise.
    freeze(real.candidate);
    const failing = piRootHost(ws);
    failing.exec = async () => { throw new Error("exec broke"); };
    const sync = { reservations: [{ mode: "exclusive", paths: [join(ws.project, "src")] }], writes: [], agent_ids: [] };
    mkdirSync(join(ws.project, "src"), { recursive: true });
    writeFileSync(join(ws.project, "src", "a.js"), "1");
    updateReview(S, "bd-1", (r) => { r.reservations = sync.reservations; return true; }, host);
    const broke = await handle(doneCall(), failing);
    assert.notEqual(decisionOf(broke), "allow");
  } finally { ws.cleanup(); }
});

test("P1-4 protected: the cancellable evaluation writes nothing; effects apply only after an allow", async () => {
  const ws = workspace();
  try {
    const host = piPlainRoot(ws);
    const S = plainStateDir(ws, host);

    // A blind done is denied on pi; the evaluator records the fact as an effect, never as a write.
    const effects = [];
    const before = snapshot(ws.root);
    const out = coreHandle(call(ws, DONE, { id: "bd-1" }), host, { strict: true, effects, workflow: rootWorkflow(ws) });
    assert.equal(decisionOf(out), "deny");
    assert.ok(effects.some((e) => e.kind === "health-fact" && e.fact === "gate-blind"), JSON.stringify(effects));
    assert.deepEqual(snapshot(ws.root), before, "a strict evaluation must not touch the state tree");
    let dispatched = 0;
    const denied = await coreGuarded(call(ws, DONE, { id: "bd-1" }), host, () => { dispatched++; }, { execPath: NODE, timeoutMs: 20000, workflow: rootWorkflow(ws) });
    assert.equal(denied.dispatched, false);
    assert.equal(dispatched, 0);
    assert.equal(existsSync(join(S, "hook-health.json")), false, "a denied call leaves no state change");

    // A round mismatch on a review spawn: planned by the evaluator, applied by the root after the allow.
    updateReview(S, "bd-2", (r) => { Object.assign(r, { status: "frozen", round: 1, seats: ["reviewer"] }); return true; }, host);
    const spawn = call(ws, "Agent", { subagent_type: "oh-my-beads:reviewer", prompt: "BEAD: bd-2\nROUND: 2\nCANDIDATE: sha256:x\nReview the frozen candidate." });
    const planned = [];
    const snap2 = snapshot(ws.root);
    const spawnOut = coreHandle(spawn, host, { strict: true, effects: planned, workflow: rootWorkflow(ws) });
    assert.equal(decisionOf(spawnOut), "allow", reasonOf(spawnOut));
    assert.ok(planned.some((e) => e.kind === "review-round-mismatch" && e.id === "bd-2"), JSON.stringify(planned));
    assert.deepEqual(snapshot(ws.root), snap2, "the planned effect is not applied by the evaluator");
    assert.equal((readReview(S, "bd-2").facts || []).length, 0);
    const applied = await coreGuarded(spawn, host, () => { dispatched++; return "ok"; }, { execPath: NODE, timeoutMs: 20000, workflow: rootWorkflow(ws) });
    assert.equal(applied.dispatched, true, reasonOf(applied.output));
    // The guard returns the effects as proposals and commits nothing (a commit after the deadline would be a late write).
    assert.ok(applied.effects.some((e) => e.kind === "review-round-mismatch"), JSON.stringify(applied.effects));
    assert.ok(applied.effects.some((e) => e.kind === "review-seat-spawn"), JSON.stringify(applied.effects));
    assert.equal((readReview(S, "bd-2").facts || []).length, 0, "guardedDispatch does not commit advisory effects");
    assert.equal(applyEffects(applied.effects, host), 2);
    assert.ok((readReview(S, "bd-2").facts || []).some((f) => f.fact === "round-mismatch"), "the root applies the effect itself");
    // A dispatch that settles after the caller cancelled is ambiguous: no receipt, and the effects are still unapplied.
    const ctl = new AbortController();
    const late = await coreGuarded(call(ws, "Read", { file_path: "a.js" }), host, () => { ctl.abort(); return "r"; }, { execPath: NODE, timeoutMs: 20000, workflow: rootWorkflow(ws), signal: ctl.signal });
    assert.equal(late.dispatched, true);
    assert.equal(late.ambiguous, true);
    assert.equal(late.code, GUARD.ABORTED);
    assert.equal(late.receipt, undefined);
  } finally { ws.cleanup(); }
});

test("P1-3 protected: a done rehash's nested git is reaped with the worker, and nothing dispatches", async () => {
  const ws = workspace();
  try {
    const bin = join(ws.root, "fakebin");
    const pidFile = join(ws.root, "git.pid");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`);
    chmodSync(join(bin, "git"), 0o755);
    const host = piRootHost(ws, { now: Date.now, env: { OMB_HOME: ws.ombHome, PATH: `${bin}:${process.env.PATH}` } });
    const S = activeSession(ws);
    writeFileSync(join(S, "hook-health.json"), JSON.stringify({ msg_seen: 3 }));
    mkdirSync(join(ws.project, "src"), { recursive: true });
    writeFileSync(join(ws.project, "src", "a.js"), "1");
    updateReview(S, "bd-1", (r) => {
      Object.assign(r, { status: "frozen", decision: "ACCEPT", candidate: "sha256:x", decision_candidate: "sha256:x", round: 1, writes: [], agent_ids: [], seats: [], plan_reason: "R0 skip",
        reservations: [{ mode: "exclusive", paths: [join(ws.project, "src")] }] });
      return true;
    }, host);
    const ctl = new AbortController();
    let dispatched = 0;
    const running = guardedDispatch(call(ws, DONE, { id: "bd-1" }, rootWorkflow(ws)), host, () => { dispatched++; }, { execPath: NODE, timeoutMs: 20000, killGraceMs: 100, signal: ctl.signal });
    const until = Date.now() + 10000;
    while (!existsSync(pidFile) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    assert.ok(existsSync(pidFile), "the nested git started under the real worker");
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    ctl.abort();
    const r = await running;
    assert.equal(r.dispatched, false);
    assert.equal(r.code, GUARD.ABORTED);
    assert.equal(dispatched, 0);
    const alive = () => {
      try { process.kill(pid, 0); } catch { return false; }
      try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return false; }
    };
    const gone = Date.now() + 3000;
    while (alive() && Date.now() < gone) await new Promise((r2) => setTimeout(r2, 25));
    assert.equal(alive(), false, "the nested git must not outlive the reaped worker");
  } finally { ws.cleanup(); }
});

test("P2 protected: the deadline is rechecked immediately before dispatch", async () => {
  const ws = workspace();
  try {
    let t = 1700000000000;
    const host = piPlainRoot(ws, { now: () => t });
    const realExec = host.exec;
    host.exec = async (...args) => { const r = await realExec(...args); t += 120000; return r; };
    let dispatched = 0;
    const late = await coreGuarded(call(ws, "Read", { file_path: "a.js" }), host, () => { dispatched++; }, { execPath: NODE, timeoutMs: 20000, workflow: rootWorkflow(ws) });
    assert.equal(late.dispatched, false);
    assert.equal(late.code, GUARD.TIMEOUT);
    assert.equal(dispatched, 0);
    // An absolute deadline that has already passed never starts a worker.
    const past = await coreGuarded(call(ws, "Read", { file_path: "a.js" }), piPlainRoot(ws), () => { dispatched++; }, { execPath: NODE, deadline: 1, workflow: rootWorkflow(ws) });
    assert.equal(past.code, GUARD.TIMEOUT);
    assert.equal(dispatched, 0);
  } finally { ws.cleanup(); }
});

test("P2 protected: an injected parent clock does not expire a valid done in the real worker", async () => {
  const ws = workspace();
  try {
    // The parent clock runs 4 s behind the wall clock the worker shares with the OS. The budget (3.5 s) is shorter than the offset,
    // so a worker that guessed clock identity from proximity would see a deadline that already passed.
    const host = piRootHost(ws, { now: () => Date.now() - 4000, env: { OMB_HOME: ws.ombHome } });
    const S = activeSession(ws);
    writeFileSync(join(S, "hook-health.json"), JSON.stringify({ msg_seen: 3 }));
    const real = await computeCandidate(ws.project, { reservations: [], writes: [], agent_ids: [] }, { host });
    updateReview(S, "bd-1", (r) => {
      Object.assign(r, { status: "frozen", decision: "ACCEPT", candidate: real.candidate, decision_candidate: real.candidate, round: 1, reservations: [], writes: [], agent_ids: [], seats: [], plan_reason: "R0 skip" });
      return true;
    }, host);
    let dispatched = 0;
    const r = await coreGuarded(call(ws, DONE, { id: "bd-1" }), host, () => { dispatched++; return "ok"; }, { execPath: NODE, timeoutMs: 3500, workflow: rootWorkflow(ws) });
    assert.equal(r.dispatched, true, `${r.code ?? ""} ${reasonOf(r.output)}`);
    assert.equal(r.decision, "allow");
    assert.equal(dispatched, 1);
  } finally { ws.cleanup(); }
});

test("P2 protected: a dispatch that rejects after cancellation or expiry is ambiguous, a timely rejection propagates", async () => {
  const ws = workspace();
  try {
    const read = () => call(ws, "Read", { file_path: "a.js" });
    // Rejects after the caller cancelled.
    const ctl = new AbortController();
    const aborted = await coreGuarded(read(), piPlainRoot(ws), () => { ctl.abort(); throw new Error("transport aborted"); }, { execPath: NODE, timeoutMs: 20000, workflow: rootWorkflow(ws), signal: ctl.signal });
    assert.equal(aborted.dispatched, true);
    assert.equal(aborted.ambiguous, true);
    assert.equal(aborted.code, GUARD.ABORTED);
    assert.equal(aborted.decision, "allow");
    assert.equal(aborted.receipt, undefined);
    // Rejects after the deadline passed.
    let t = 1700000000000;
    const expired = await coreGuarded(read(), piPlainRoot(ws, { now: () => t }), async () => { t += 120000; throw new Error("transport timed out"); }, { execPath: NODE, timeoutMs: 20000, workflow: rootWorkflow(ws) });
    assert.equal(expired.dispatched, true);
    assert.equal(expired.ambiguous, true);
    assert.equal(expired.code, GUARD.TIMEOUT);
    assert.equal(expired.receipt, undefined);
    // A rejection that arrives in time is a plain transport error and is not swallowed.
    await assert.rejects(
      coreGuarded(read(), piPlainRoot(ws), async () => { throw new Error("plain transport error"); }, { execPath: NODE, timeoutMs: 20000, workflow: rootWorkflow(ws) }),
      /plain transport error/,
    );
  } finally { ws.cleanup(); }
});

test("P2 bash-beads: script inspection resolves ~ against the injected host home", () => {
  const ws = workspace();
  try {
    const homeA = join(ws.root, "home-a");
    const homeB = join(ws.root, "home-b");
    mkdirSync(homeA, { recursive: true });
    mkdirSync(homeB, { recursive: true });
    writeFileSync(join(homeA, "s.sh"), "br close bd-1\n");
    writeFileSync(join(homeB, "s.sh"), "echo hello\n");
    const hostA = piHost({ ...ARGS(ws), homeDir: homeA });
    const hostB = piHost({ ...ARGS(ws), homeDir: homeB });
    assert.ok(beadCliCalls("sh ~/s.sh", { cwd: ws.project, host: hostA }).some((c) => c.sub === "close"), "the script under the host home is read");
    assert.equal(beadCliCalls("sh ~/s.sh", { cwd: ws.project, host: hostB }).some((c) => c.sub === "close"), false, "a script under another home is not");
    // The enforcer passes its own host, so a Peer cannot run the script under the dispatch home.
    activeSession(ws);
    const out = handle(call(ws, "Bash", { command: "sh ~/s.sh" }, peerWorkflow(ws)), piHost({ ...ARGS(ws), homeDir: homeA, localRoot: { sessionId: "root-session", projectRoot: ws.project } }));
    assert.equal(decisionOf(out), "deny");
    assert.match(reasonOf(out), /BEAD-AUTHORITY/);
  } finally { ws.cleanup(); }
});

test("AUD-10: Peer Agent with BEAD/ROUND writes nothing; SendMessage is Master-only; CC protected tools fail closed", () => {
  const ws = workspace();
  try {
    const errs = [];
    const host = ccHost({ projectDir: ws.project, env: { OMB_HOME: ws.ombHome }, io: { stdout() {}, stderr: (c) => errs.push(String(c)) } });
    const S = getProjectStateRoot(ws.project, host);
    mkdirSync(join(S, "reviews"), { recursive: true });
    writeFileSync(join(S, "session.json"), JSON.stringify({ active: true, mode: "mr.beads", started_at: "2023-11-14T22:13:20.000Z" }));
    const reviewFile = join(S, "reviews", "bd-1.json");
    const initial = JSON.stringify({ id: "bd-1", status: "frozen", round: 1, seats: ["reviewer"], candidate: "sha256:x", facts: [] });
    writeFileSync(reviewFile, initial);

    // Worker calling Agent with BEAD/ROUND must be denied without mutating reviews/bd-1.json
    const agentOut = coreHandle({
      cwd: ws.project,
      tool_name: "Agent",
      tool_input: { subagent_type: "oh-my-beads:reviewer", prompt: "BEAD: bd-1\nROUND: 99" },
      agent_id: "w1",
      agent_type: "oh-my-beads:worker",
    }, host);
    assert.equal(decisionOf(agentOut), "deny");
    assert.match(reasonOf(agentOut), /SPAWN-RULE/);
    assert.equal(readFileSync(reviewFile, "utf8"), initial);

    // SendMessage: Peer denied, Master allowed
    const peerMsg = coreHandle({ cwd: ws.project, tool_name: "SendMessage", tool_input: { to: "w1", message: "hi" }, agent_id: "w1", agent_type: "oh-my-beads:worker" }, host);
    assert.equal(decisionOf(peerMsg), "deny");
    assert.match(reasonOf(peerMsg), /SEND-MESSAGE/);
    const masterMsg = coreHandle({ cwd: ws.project, tool_name: "SendMessage", tool_input: { to: "w1", message: "hi" } }, host);
    assert.equal(decisionOf(masterMsg), "allow");

    // CC fail-closed on protected tool errors
    const badBash = coreHandle({ cwd: 12345, tool_name: "Bash", tool_input: { command: "echo hi" } }, host);
    assert.equal(decisionOf(badBash), "deny");
    assert.match(reasonOf(badBash), /GUARD-ERROR/);
    const badDone = coreHandle({ cwd: 12345, tool_name: DONE, tool_input: { id: "bd-1" } }, host);
    assert.equal(decisionOf(badDone), "deny");
    assert.match(reasonOf(badDone), /GUARD-ERROR/);
  } finally { ws.cleanup(); }
});
