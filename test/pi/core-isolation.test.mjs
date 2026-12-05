/**
 * pi port P1.9 — module-level state in the core and its pure imports.
 *
 *   node --test test/pi/core-isolation.test.mjs
 *
 * In-process on pi, one module instance serves every call, so request state must
 * live in the call or the host. What is pinned here:
 *  - no top-level `let`/`var` in scripts/core/*.mjs or the pure modules it imports
 *    (the only one was bash-beads `badKey`, now `ctx.badKey`);
 *  - a reentrant beadCliCalls (a host getter that scans another command while the
 *    outer call builds its context) cannot hand its doubt key to the outer call;
 *  - repeated and interleaved calls: the same command gives the same answer, and a
 *    doubt key never survives into a later call;
 *  - two projects and two host kinds interleaved through the enforcer: each deny
 *    and each state file stays in its own workspace, each clock is its own;
 *  - the exported default tables of config.mjs are never handed out by reference;
 *  - the supervisor 60 s pre-flight cache is the project's supervisor.json plus the
 *    caller's clock, not a module global.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost, piHost, readTranscript } from "../../scripts/core/host.mjs";
import { ROOT_ROLES } from "../../scripts/core/workflow.mjs";
import { STATUS, SEAT_NAMES } from "../../scripts/review-state.mjs";
import { handle as enforce } from "../../scripts/core/pre-tool-enforcer.mjs";
import { beadCliCalls, isBeadRead, fenceEscapeLaunchers, BEAD_READ_SUBS, FENCE_LAUNCHERS } from "../../scripts/bash-beads.mjs";
import {
  loadConfig, getSupervisorConfig, getEnforceConfig, DEFAULT_MODELS, MODEL_PROFILES, DEFAULT_SUPERVISOR, DEFAULT_ENFORCE, DEFAULT_REVIEW,
} from "../../scripts/config.mjs";
import { PREFLIGHT_TTL_MS, TERMINAL, cachedPreflight, readSupervisor, updateSupervisor } from "../../scripts/supervisor-launch.mjs";
import { getProjectStateRoot } from "../../scripts/state-tools/resolve-state-dir.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPTS = join(REPO, "scripts");

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-iso-")));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const tree = (dir) => readdirSync(dir, { recursive: true }).sort();

// ---------------------------------------------------------------------------------------------
// Static: no top-level let/var, no top-level mutable collection that a call writes to
// ---------------------------------------------------------------------------------------------

const AUDITED = [
  ...readdirSync(join(SCRIPTS, "core")).filter((f) => f.endsWith(".mjs")).map((f) => join("core", f)),
  "review-state.mjs", "config.mjs", "fence.mjs", "supervisor-launch.mjs", "bash-beads.mjs", "helpers.mjs",
];

test("no audited module has a top-level let or var", () => {
  assert.ok(AUDITED.length >= 20, "the audit list is not empty");
  for (const rel of AUDITED) {
    const code = stripComments(readFileSync(join(SCRIPTS, rel), "utf8"));
    const hits = code.match(/^(?:export\s+)?(?:let|var)\s+[\w$]+/gm) || [];
    assert.deepEqual(hits, [], `${rel} must not keep module-level mutable bindings`);
  }
});

test("no audited module writes to a top-level Map, Set or table by name", () => {
  for (const rel of AUDITED) {
    const code = stripComments(readFileSync(join(SCRIPTS, rel), "utf8"));
    const names = [...code.matchAll(/^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+(?:Map|Set|WeakMap|WeakSet)\b/gm)].map((m) => m[1]);
    for (const name of names) {
      const mut = new RegExp(`(?<![\\w$.])${name}\\.(?:set|add|delete|clear)\\(`);
      assert.doesNotMatch(code, mut, `${rel}: top-level ${name} must stay read-only`);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// bash-beads: the doubt key is the call's
// ---------------------------------------------------------------------------------------------

const keyOf = (calls) => calls.find((c) => c.doubt)?.key;

test("beadCliCalls: repeated and alternating calls give the same doubt key, and a clean call after a doubt has none", () => {
  const doubtful = "git -c core.hooksPath=hooks status";
  const homeDoubt = "HOME=/x git log";
  const clean = "git status";
  const first = [keyOf(beadCliCalls(doubtful)), keyOf(beadCliCalls(homeDoubt))];
  assert.deepEqual(first, ["core.hooksPath", "HOME"]);
  for (let i = 0; i < 3; i++) {
    assert.equal(keyOf(beadCliCalls(doubtful)), "core.hooksPath");
    assert.deepEqual(beadCliCalls(clean), [], "a clean call after a doubt reports nothing");
    assert.equal(keyOf(beadCliCalls(homeDoubt)), "HOME");
  }
});

test("beadCliCalls: a reentrant call cannot hand its key to the outer call", () => {
  // `host.homeDir` is read while the outer call builds its context; the getter scans another command that
  // sets a doubt key. The outer command (`git -c alias.x='!sh' x`) is a doubt with no key of its own.
  const outerCommand = "git -c alias.x='!sh' x";
  assert.equal(keyOf(beadCliCalls(outerCommand)), null, "baseline: the outer command names no key");
  let inner;
  const host = {
    get homeDir() {
      inner = beadCliCalls("git -c core.hooksPath=hooks status");
      return "/home/reentrant";
    },
  };
  const outer = beadCliCalls(outerCommand, { host });
  assert.equal(keyOf(inner), "core.hooksPath", "the inner call names its own key");
  assert.equal(keyOf(outer), null, "the outer call must not report the inner call's key");
});

// ---------------------------------------------------------------------------------------------
// Interleaved projects and host kinds through the enforcer
// ---------------------------------------------------------------------------------------------

const peerWorkflow = (ws) => ({
  projectRoot: ws.project, workflowId: "root-a", localSessionId: "child-a", role: "reviewer",
  rootEpoch: "e1", peerId: "peer-1", runId: "run-1", index: 1, generation: 1,
});
const decisionOf = (out) => out?.hookSpecificOutput?.permissionDecision ?? "allow";
const reasonOf = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? "";

function activeSession(ws, sessionId) {
  const stateDir = join(getProjectStateRoot(ws.project, piHost({ projectDir: ws.project, homeDir: ws.root, configDir: join(ws.root, ".pi"), env: { OMB_HOME: ws.ombHome } })), "sessions", sessionId);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "session.json"), JSON.stringify({ active: true, mode: "mr.beads", started_at: "2023-11-14T22:13:20.000Z" }));
  return stateDir;
}

test("interleaved pi and CC hosts on two projects: decisions, reasons and state files do not bleed", () => {
  const a = workspace();
  const b = workspace();
  try {
    activeSession(a, "root-a");
    activeSession(b, "root-b");
    const hostA = piHost({
      projectDir: a.project, homeDir: a.root, configDir: join(a.root, ".pi"), env: { OMB_HOME: a.ombHome }, now: () => 1_700_000_000_000,
    });
    const hostB = ccHost({ projectDir: b.project, homeDir: b.root, env: { OMB_HOME: b.ombHome }, now: () => 1_800_000_000_000 });
    const closeBead = { command: "br close bd-1" };
    const peerA = (command) => ({ tool_name: "Bash", tool_input: { command }, cwd: a.project });
    // B runs as a CC peer (the identity is a payload field on CC) and A as a pi peer (a trusted workflow).
    const ccPeerB = (command) => ({
      tool_name: "Bash", tool_input: { command }, cwd: b.project, session_id: "root-b", agent_id: "agent-b", agent_type: "oh-my-beads:reviewer",
    });
    const beforeA = tree(a.root);
    const beforeB = tree(b.root);

    const seq = [];
    for (let i = 0; i < 3; i++) {
      seq.push(["A-close", enforce(peerA(closeBead.command), hostA, { workflow: peerWorkflow(a) })]);
      seq.push(["B-close", enforce(ccPeerB(closeBead.command), hostB)]);
      seq.push(["A-read", enforce(peerA("git status"), hostA, { workflow: peerWorkflow(a) })]);
      seq.push(["B-read", enforce(ccPeerB("git status"), hostB)]);
    }
    const first = Object.fromEntries(seq.slice(0, 4).map(([k, o]) => [k, { d: decisionOf(o), r: reasonOf(o) }]));
    assert.equal(first["A-close"].d, "deny", "a peer's bead write is denied on the pi host");
    assert.equal(first["B-close"].d, "deny", "a peer's bead write is denied on the CC host");
    assert.equal(first["A-read"].d, "allow");
    assert.equal(first["B-read"].d, "allow");
    // Every later round gives the same answer as the first: nothing carried over from an earlier call.
    seq.forEach(([k, o], i) => assert.deepEqual({ d: decisionOf(o), r: reasonOf(o) }, first[k], `call ${i} (${k}) differs from the first round`));
    // No diagnostic names the other project.
    for (const [k, o] of seq) {
      const text = JSON.stringify(o);
      assert.ok(!text.includes(k.startsWith("A") ? b.root : a.root), `${k} output must not name the other workspace`);
    }
    // Reads wrote nothing into either tree; a deny changes only its own workspace.
    assert.deepEqual(tree(a.root).filter((p) => !beforeA.includes(p)).filter((p) => !p.startsWith("omb-home")), []);
    assert.deepEqual(tree(b.root).filter((p) => !beforeB.includes(p)).filter((p) => !p.startsWith("omb-home")), []);
  } finally {
    a.cleanup();
    b.cleanup();
  }
});

test("reentering one project with different events keeps each call's answer", () => {
  const a = workspace();
  try {
    activeSession(a, "root-a");
    const host = piHost({ projectDir: a.project, homeDir: a.root, configDir: join(a.root, ".pi"), env: { OMB_HOME: a.ombHome }, now: () => 1_700_000_000_000 });
    const wf = { workflow: peerWorkflow(a) };
    const run = (tool, input) => enforce({ tool_name: tool, tool_input: input, cwd: a.project }, host, wf);
    const sequence = [
      ["Bash", { command: "br close bd-1" }, "deny"],
      ["Read", { file_path: join(a.project, "x.js") }, "allow"],
      ["Bash", { command: "git -c core.hooksPath=hooks status" }, "deny"],
      ["Bash", { command: "git status" }, "allow"],
      ["Write", { file_path: join(a.project, "x.js"), content: "1" }, "deny"],
      ["Bash", { command: "br close bd-1" }, "deny"],
    ];
    const reasons = new Map();
    for (const [tool, input, want] of sequence) {
      const out = run(tool, input);
      assert.equal(decisionOf(out), want, `${tool} ${JSON.stringify(input)}`);
      const key = `${tool}:${JSON.stringify(input)}`;
      if (reasons.has(key)) assert.equal(reasonOf(out), reasons.get(key), "the same event gives the same reason");
      reasons.set(key, reasonOf(out));
    }
    // The git-config deny names its own key, and the allow after it names nothing.
    assert.match(reasons.get(`Bash:${JSON.stringify({ command: "git -c core.hooksPath=hooks status" })}`), /core\.hooksPath/);
    assert.doesNotMatch(reasons.get(`Bash:${JSON.stringify({ command: "br close bd-1" })}`), /core\.hooksPath/);
  } finally {
    a.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// config.mjs: defaults are copied, roots are the host's
// ---------------------------------------------------------------------------------------------

test("config: a caller that mutates a loaded config cannot change the next load or the exported defaults", () => {
  const a = workspace();
  const b = workspace();
  try {
    const hostA = ccHost({ env: { OMB_HOME: a.ombHome } });
    const hostB = ccHost({ env: { OMB_HOME: b.ombHome } });
    const snapshot = JSON.stringify(DEFAULT_MODELS);
    const c1 = loadConfig(hostA);
    c1.models.master = "haiku";
    c1.supervisor.at.push("gate");
    c1.enforce.doneGate = "off";
    c1.review.skipMaxFiles = 99;
    const s1 = getSupervisorConfig(hostA);
    s1.at.push("x");
    getEnforceConfig(hostA).fence = "on";

    const c2 = loadConfig(hostB);
    assert.equal(c2.models.master, "sonnet");
    assert.equal(c2.models.architect, "opus");
    assert.deepEqual(c2.supervisor.at, ["round"]);
    assert.equal(c2.enforce.doneGate, "deny");
    assert.equal(c2.review.skipMaxFiles, 1);
    assert.deepEqual(getSupervisorConfig(hostA).at, ["round"]);
    assert.equal(getEnforceConfig(hostA).fence, "off");
    assert.equal(JSON.stringify(DEFAULT_MODELS), snapshot);

    // Interleaved homes: each load reads its own host's config file.
    writeFileSync(join(a.ombHome, "config.json"), JSON.stringify({ models: { master: "sonnet" } }));
    writeFileSync(join(b.ombHome, "config.json"), JSON.stringify({ models: { master: "haiku" } }));
    for (let i = 0; i < 3; i++) {
      assert.equal(loadConfig(hostA).models.master, "sonnet");
      assert.equal(loadConfig(hostB).models.master, "haiku");
    }
  } finally {
    a.cleanup();
    b.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// supervisor-launch: the 60 s pre-flight cache is file state
// ---------------------------------------------------------------------------------------------

test("supervisor pre-flight cache: it is supervisor.json plus the caller's clock, per project", () => {
  const a = workspace();
  const b = workspace();
  try {
    const S_A = join(a.root, "state");
    const S_B = join(b.root, "state");
    mkdirSync(S_A, { recursive: true });
    mkdirSync(S_B, { recursive: true });
    const t0 = 5_000_000;
    const hostA = { now: () => t0 };
    updateSupervisor(S_A, (sup) => { sup.preflight = { ok: true, bin: "claude", at: t0 }; }, hostA);

    // Project A serves the cached probe; project B, read in between, does not.
    assert.equal(cachedPreflight(readSupervisor(S_A), "claude", t0 + 1000)?.at, t0);
    assert.equal(cachedPreflight(readSupervisor(S_B), "claude", t0 + 1000), null, "project B inherits nothing from project A");
    // The clock is the caller's: the same file is a hit and a miss at two times, in any order.
    assert.equal(cachedPreflight(readSupervisor(S_A), "claude", t0 + PREFLIGHT_TTL_MS - 1)?.at, t0);
    assert.equal(cachedPreflight(readSupervisor(S_A), "claude", t0 + PREFLIGHT_TTL_MS), null);
    assert.equal(cachedPreflight(readSupervisor(S_A), "claude", t0 + 1000)?.at, t0, "an expired read does not evict the entry from another clock");
    // A different binary is a miss, and the file (not the process) carries the entry: delete it and the hit is gone.
    assert.equal(cachedPreflight(readSupervisor(S_A), "other", t0 + 1000), null);
    rmSync(join(S_A, "supervisor.json"));
    assert.equal(cachedPreflight(readSupervisor(S_A), "claude", t0 + 1000), null, "no module copy outlives the file");
  } finally {
    a.cleanup();
    b.cleanup();
  }
});

test("supervisor-launch keeps no cache variable in module state", () => {
  const code = stripComments(readFileSync(join(SCRIPTS, "supervisor-launch.mjs"), "utf8"));
  assert.doesNotMatch(code, /^(?:export\s+)?(?:let|var)\s/m);
  assert.doesNotMatch(code, /^const\s+\w*(?:cache|memo|last|seen)\w*\s*=/im);
});

// ---------------------------------------------------------------------------------------------
// Fix round 2 (review-p19): P1-1 transcript reader, P1-2 exported tables, P2-1 home, P2-2 fixture
// ---------------------------------------------------------------------------------------------

test("P1-1: each default CC host has its own transcript reader; a default pi host has none", () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-iso-tr-"));
  try {
    const file = join(dir, "t.jsonl");
    writeFileSync(file, `${JSON.stringify({ type: "own-fixture" })}\n`);
    const cc1 = ccHost();
    const cc2 = ccHost();
    const pi = piHost();
    assert.notEqual(cc1.transcript, cc2.transcript, "no reader object is shared between CC hosts");
    assert.equal(pi.transcript, null, "pi has no ambient CC reader");
    // Replacing one default CC reader changes nothing for another host.
    cc1.transcript.read = () => ({ path: file, lines: [], entries: [{ type: "SENTINEL" }], bytes: 0, truncated: false });
    assert.equal(readTranscript(file, cc1).entries[0].type, "SENTINEL");
    assert.equal(readTranscript(file, cc2).entries[0].type, "own-fixture", "a second CC host still reads its own fixture");
    assert.equal(readTranscript(file, ccHost()).entries[0].type, "own-fixture", "a later CC host is unaffected");
    const missing = readTranscript(file, pi);
    assert.deepEqual(missing.entries, [], "pi without an injected reader gets the empty result");
    assert.match(missing.error, /no transcript reader/);
    // An injected reader is left alone.
    const injected = piHost({ transcript: { read: () => ({ path: file, lines: [], entries: [{ type: "injected" }], bytes: 0, truncated: false }) } });
    assert.equal(readTranscript(file, injected).entries[0].type, "injected");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-2: mutating an exported default or policy table cannot change a later load or decision", () => {
  const attempt = (fn) => { try { fn(); } catch { /* strict mode throws on a frozen object; either way the value must hold */ } };
  const before = JSON.stringify({ m: DEFAULT_MODELS, p: MODEL_PROFILES, s: DEFAULT_SUPERVISOR, e: DEFAULT_ENFORCE, r: DEFAULT_REVIEW });
  const ws = workspace();
  try {
    const host = () => ccHost({ projectDir: ws.project, homeDir: ws.root, env: { OMB_HOME: ws.ombHome } });
    const cfg0 = JSON.stringify(loadConfig(host()));
    attempt(() => { DEFAULT_MODELS.master = "haiku"; });
    attempt(() => { DEFAULT_MODELS.extra = "x"; });
    attempt(() => { MODEL_PROFILES.max.master = "haiku"; });
    attempt(() => { MODEL_PROFILES.custom = {}; });
    attempt(() => { DEFAULT_SUPERVISOR.at.push("gate"); });
    attempt(() => { DEFAULT_SUPERVISOR.bin = "evil"; });
    attempt(() => { DEFAULT_ENFORCE.doneGate = "off"; });
    attempt(() => { DEFAULT_REVIEW.skipMaxFiles = 99; });
    assert.equal(JSON.stringify({ m: DEFAULT_MODELS, p: MODEL_PROFILES, s: DEFAULT_SUPERVISOR, e: DEFAULT_ENFORCE, r: DEFAULT_REVIEW }), before);
    assert.equal(JSON.stringify(loadConfig(host())), cfg0, "a later load is unchanged");
    assert.equal(getEnforceConfig(host()).doneGate, "deny");
    assert.deepEqual(getSupervisorConfig(host()).at, ["round"]);
    // The copies a caller gets stay mutable and do not write back into the seeds.
    const got = loadConfig(host());
    got.models.master = "haiku";
    got.supervisor.at.push("gate");
    assert.equal(loadConfig(host()).models.master, "sonnet");
    assert.deepEqual(loadConfig(host()).supervisor.at, ["round"]);

    // Policy tables: no mutator, and the Set prototype cannot reach the data.
    const views = { ROOT_ROLES, BEAD_READ_SUBS, FENCE_LAUNCHERS, SEAT_NAMES, TERMINAL };
    for (const [name, view] of Object.entries(views)) {
      const members = [...view];
      assert.ok(members.length > 0 && view.size === members.length, `${name} keeps size and iteration`);
      for (const m of ["add", "delete", "clear"]) assert.equal(view[m], undefined, `${name} has no ${m}`);
      attempt(() => Set.prototype.add.call(view, "zz-injected"));
      attempt(() => Set.prototype.delete.call(view, members[0]));
      attempt(() => { view.add = () => {}; });
      attempt(() => { view.has = () => true; });
      assert.ok(!view.has("zz-injected"), `${name} did not take a member`);
      assert.deepEqual([...view], members, `${name} lost no member`);
    }
    attempt(() => STATUS.push("bogus"));
    attempt(() => { STATUS[0] = "bogus"; });
    assert.ok(Object.isFrozen(STATUS) && !STATUS.includes("bogus") && STATUS[0] === "open");
    // The decisions that read the tables are unchanged.
    assert.equal(isBeadRead(beadCliCalls("br show bd-1")[0]), true);
    assert.equal(isBeadRead(beadCliCalls("br close bd-1")[0]), false);
    assert.deepEqual(fenceEscapeLaunchers("docker ps", { cwd: ws.project }), ["docker"]);
    assert.deepEqual(fenceEscapeLaunchers("git status", { cwd: ws.project }), []);
    const piH = piHost({ projectDir: ws.project, homeDir: ws.root, configDir: join(ws.root, ".pi"), env: { OMB_HOME: ws.ombHome } });
    activeSession(ws, "root-a");
    const peerClose = enforce({ tool_name: "Bash", tool_input: { command: "br close bd-1" }, cwd: ws.project }, piH, { workflow: peerWorkflow(ws) });
    assert.equal(decisionOf(peerClose), "deny");
  } finally {
    ws.cleanup();
  }
});

test("P2-1: the CC shell scan expands ~ with the supplied host home, interleaved with pi", () => {
  const a = workspace();
  const b = workspace();
  try {
    activeSession(a, "root-a");
    activeSession(b, "root-b");
    // The same script name has different contents in each injected home; neither is the ambient home.
    writeFileSync(join(a.root, "step.sh"), "br close bd-1\n");
    writeFileSync(join(b.root, "step.sh"), "git status\n");
    const ccA = ccHost({ projectDir: a.project, homeDir: a.root, env: { OMB_HOME: a.ombHome } });
    const ccB = ccHost({ projectDir: b.project, homeDir: b.root, env: { OMB_HOME: b.ombHome } });
    const piA = piHost({ projectDir: a.project, homeDir: a.root, configDir: join(a.root, ".pi"), env: { OMB_HOME: a.ombHome } });
    const cc = (ws, id) => ({ tool_name: "Bash", tool_input: { command: "sh ~/step.sh" }, cwd: ws.project, session_id: id, agent_id: `agent-${id}`, agent_type: "oh-my-beads:reviewer" });
    const piEvent = { tool_name: "Bash", tool_input: { command: "sh ~/step.sh" }, cwd: a.project };
    const got = [];
    for (let i = 0; i < 2; i++) {
      got.push(["ccA", decisionOf(enforce(cc(a, "root-a"), ccA))]);
      got.push(["ccB", decisionOf(enforce(cc(b, "root-b"), ccB))]);
      got.push(["piA", decisionOf(enforce(piEvent, piA, { workflow: peerWorkflow(a) }))]);
    }
    for (const [k, d] of got) {
      assert.equal(d, k === "ccB" ? "allow" : "deny", `${k}: the script of its own home decides`);
    }
  } finally {
    a.cleanup();
    b.cleanup();
  }
});

test("P2-2: two projects and two clocks interleaved: each session file, key and clock decides its own outcome", () => {
  const a = workspace(); // active session, clock 1 h after the session was touched
  const b = workspace(); // active session, clock 13 h after: past the 12 h limit
  const c = workspace(); // no session at all
  const T = 1_700_000_000_000;
  try {
    for (const [ws, id] of [[a, "root-a"], [b, "root-b"]]) {
      const dir = activeSession(ws, id);
      utimesSync(join(dir, "session.json"), T / 1000, T / 1000);
    }
    const mk = (ws, now) => ccHost({ projectDir: ws.project, homeDir: ws.root, env: { OMB_HOME: ws.ombHome }, now: () => now });
    // A is a pi root host (trusted root workflow, no session_id in the payload); B and C stay CC.
    const mkPi = (ws, now) => piHost({ projectDir: ws.project, homeDir: ws.root, configDir: join(ws.root, ".pi"), env: { OMB_HOME: ws.ombHome }, now: () => now });
    const rootA = { projectRoot: a.project, workflowId: "root-a", localSessionId: "root-a", role: "master", rootEpoch: "e1" };
    const hostA = mkPi(a, T + 3600_000);
    const hostB = mk(b, T + 13 * 3600_000);
    const hostC = mk(c, T + 3600_000);
    const edit = (ws, id) => ({ tool_name: "Edit", tool_input: { file_path: join(ws.project, "src", "x.js") }, cwd: ws.project, session_id: id });
    const write = (ws, id, rel) => ({ tool_name: "Write", tool_input: { file_path: join(ws.project, rel) }, cwd: ws.project, session_id: id });
    // The pi payload carries no session_id: the adapter's workflow is the identity.
    const piEdit = (ws) => ({ tool_name: "Edit", tool_input: { file_path: join(ws.project, "src", "x.js") }, cwd: ws.project });
    const piWrite = (ws, rel) => ({ tool_name: "Write", tool_input: { file_path: join(ws.project, rel) }, cwd: ws.project });
    const ctxOf = (out) => out?.hookSpecificOutput?.additionalContext ?? "";
    const snap = (ws) => Object.fromEntries(tree(ws.ombHome).map((p) => {
      try { return [p, readFileSync(join(ws.ombHome, p), "utf8")]; } catch { return [p, null]; }
    }));
    const before = { a: snap(a), b: snap(b), c: snap(c) };
    const expected = {
      "A-edit": (o) => /MASTER-SCOPE: Master never edits source \(Edit\)/.test(ctxOf(o)),
      "B-edit": (o) => ctxOf(o) === "",
      "C-edit": (o) => ctxOf(o) === "",
      "A-write-src": (o) => ctxOf(o).includes(join(a.project, "src", "w.js")) && !ctxOf(o).includes(b.root),
      "A-write-own": (o) => ctxOf(o) === "",
      "B-write-src": (o) => ctxOf(o) === "",
    };
    for (let i = 0; i < 3; i++) {
      const calls = {
        "A-edit": () => enforce(piEdit(a), hostA, { workflow: rootA }),
        "B-edit": () => enforce(edit(b, "root-b"), hostB),
        "C-edit": () => enforce(edit(c, "root-a"), hostC),
        "A-write-src": () => enforce(piWrite(a, "src/w.js"), hostA, { workflow: rootA }),
        "A-write-own": () => enforce(piWrite(a, ".oh-my-beads/plans/p.md"), hostA, { workflow: rootA }),
        "B-write-src": () => enforce(write(b, "root-b", "src/w.js"), hostB),
      };
      for (const [k, call] of Object.entries(calls)) {
        const o = call();
        assert.ok(expected[k](o), `round ${i} ${k}: unexpected output ${JSON.stringify(o)}`);
        // No call writes: all three OMB homes are unchanged right after it.
        assert.deepEqual({ a: snap(a), b: snap(b), c: snap(c) }, before, `round ${i} ${k}: an OMB home changed`);
      }
    }
    // Swapping the clocks swaps the outcomes: the clock really is what decides.
    // A is the pi root, so a pi-only clock regression flips this outcome.
    const swappedA = mkPi(a, T + 13 * 3600_000);
    const swappedB = mk(b, T + 3600_000);
    assert.equal(ctxOf(enforce(piEdit(a), swappedA, { workflow: rootA })), "");
    assert.deepEqual({ a: snap(a), b: snap(b), c: snap(c) }, before, "swapped A: an OMB home changed");
    assert.match(ctxOf(enforce(edit(b, "root-b"), swappedB)), /MASTER-SCOPE/);
    // Nothing in any OMB home changed (path and content).
    assert.deepEqual({ a: snap(a), b: snap(b), c: snap(c) }, before);
  } finally {
    a.cleanup();
    b.cleanup();
    c.cleanup();
  }
});
