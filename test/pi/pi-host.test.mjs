/**
 * pi port P2.2 — pi/extension/host.ts: roleSource, per-call context, checked dispatch.
 *
 *   node --test test/pi/pi-host.test.mjs
 *
 * Node's built-in type stripping loads the .ts files directly (erasable syntax only).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PermitStore,
  checkNested,
  createCallContext,
  dispatchChecked,
  prepareCall,
  roleSource,
} from "../../pi/extension/host.ts";
import { workflowSelection } from "../../scripts/core/workflow.mjs";
import { piHost } from "../../scripts/core/host.mjs";
import { handle as coreHandle } from "../../scripts/core/pre-tool-enforcer.mjs";
import { getProjectStateRoot } from "../../scripts/state-tools/resolve-state-dir.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-pihost-")));
const childCwd = join(root, "child-cwd");
mkdirSync(childCwd);
const WF = "wf-root-session";
const CHILD_SESSION = "child-session-1";

const childEnv = (agent, extra = {}) => ({
  PI_SUBAGENT_CHILD: "1",
  PI_SUBAGENT_CHILD_AGENT: agent,
  PI_SUBAGENT_PARENT_SESSION: "/p/parent.jsonl",
  PI_SUBAGENT_RUN_ID: "run-1",
  PI_SUBAGENT_CHILD_INDEX: "2",
  ...extra,
});

function rootCtx(mode = "mr.beads", extra = {}) {
  const r = createCallContext({
    mode, env: {}, projectRoot: root, workflowId: WF, localSessionId: WF, localCwd: root, now: () => 1000, ...extra,
  });
  assert.ok(r.ok, JSON.stringify(r));
  return r.ctx;
}

function childCtx(agent, mode = "mr.beads", extra = {}) {
  const r = createCallContext({
    mode,
    env: childEnv(agent),
    projectRoot: root,
    workflowId: WF,
    localSessionId: CHILD_SESSION,
    localCwd: childCwd,
    ack: { peerId: "peer-a", generation: 3, localSessionId: CHILD_SESSION },
    now: () => 1000,
    ...extra,
  });
  assert.ok(r.ok, JSON.stringify(r));
  return r.ctx;
}

// ------------------------------------------------------------------ roleSource

test("roleSource: no child marker is the mode's root", () => {
  const b = roleSource({ env: {}, mode: "mr.beads" });
  assert.deepEqual([b.ok, b.kind, b.role], [true, "root", "master"]);
  const f = roleSource({ env: {}, mode: "mr.fast" });
  assert.deepEqual([f.ok, f.kind, f.role], [true, "root", "root"]);
});

test("roleSource: a marked child resolves its listed role, run id is reported but not decisive", () => {
  const a = roleSource({ env: childEnv("oh-my-beads:worker"), mode: "mr.beads" });
  assert.deepEqual([a.ok, a.kind, a.role, a.runId, a.parentSession, a.index], [true, "child", "worker", "run-1", "/p/parent.jsonl", 2]);
  const b = roleSource({ env: childEnv("worker", { PI_SUBAGENT_RUN_ID: "run-2-after-resume" }), mode: "mr.beads" });
  assert.deepEqual([b.ok, b.role], [true, "worker"]);
  assert.equal(b.runId, "run-2-after-resume");
  const f = roleSource({ env: childEnv("executor"), mode: "mr.fast" });
  assert.deepEqual([f.ok, f.kind, f.role], [true, "child", "executor"]);
});

test("roleSource: unsupported or inconsistent callers are refused with a stable code", () => {
  const code = (input) => {
    const r = roleSource(input);
    assert.equal(r.ok, false);
    assert.equal(r.isError, true);
    return r.code;
  };
  assert.equal(code({ env: { OMB_SUPERVISOR_RUN: "1" }, mode: "mr.beads" }), "UNSUPPORTED_CALLER");
  assert.equal(code({ env: {}, mode: "nope" }), "UNSUPPORTED_CALLER");
  assert.equal(code({ env: { PI_SUBAGENT_RUN_ID: "r" }, mode: "mr.beads" }), "UNSUPPORTED_CALLER"); // half-marked
  assert.equal(code({ env: { PI_SUBAGENT_CHILD: "1" }, mode: "mr.beads" }), "UNSUPPORTED_CALLER"); // no agent
  assert.equal(code({ env: childEnv("stranger"), mode: "mr.beads" }), "UNSUPPORTED_CALLER");
  assert.equal(code({ env: childEnv("master"), mode: "mr.beads" }), "UNSUPPORTED_CALLER"); // a child is never the root
  assert.equal(code({ env: childEnv("root"), mode: "mr.fast" }), "UNSUPPORTED_CALLER");
  assert.equal(code({ env: childEnv("worker"), mode: "mr.fast" }), "UNSUPPORTED_CALLER"); // not a Fast role
  assert.equal(code({ env: childEnv("worker", { PI_SUBAGENT_CHILD: "0" }), mode: "mr.beads" }), "UNSUPPORTED_CALLER");
  assert.equal(code({ env: childEnv("worker"), mode: "mr.beads", ack: { role: "reviewer" } }), "IDENTITY");
  assert.equal(code({ env: {}, mode: "mr.beads", ack: { role: "worker" } }), "IDENTITY");
});

// ---------------------------------------------------------------- call context

test("context: physical session/cwd stay separate from the workflow identity", () => {
  const r = rootCtx();
  assert.deepEqual({ ...r.physical }, { sessionId: WF, cwd: root, transcriptPath: null });
  assert.equal(r.workflow.isRoot, true);
  assert.equal(r.workflow.role, "master");

  const c = childCtx("worker", "mr.beads", { transcriptPath: "/t/child.jsonl" });
  assert.equal(c.physical.sessionId, CHILD_SESSION);
  assert.equal(c.physical.cwd, childCwd);
  assert.equal(c.physical.transcriptPath, "/t/child.jsonl");
  assert.equal(c.workflow.workflowId, WF);
  assert.equal(c.workflow.projectRoot, root);
  assert.equal(c.workflow.localSessionId, CHILD_SESSION);
  assert.equal(c.workflow.localCwd, childCwd);
  assert.deepEqual(
    [c.workflow.isRoot, c.workflow.peerId, c.workflow.generation, c.workflow.index, c.workflow.parentId, c.workflow.runId],
    [false, "peer-a", 3, 2, "/p/parent.jsonl", "run-1"],
  );
  assert.equal(Object.isFrozen(c.workflow), true);
  assert.equal(Object.isFrozen(c.physical), true);
});

test("context: a call host is a fresh pi host with the injected env, cwd and no process leak", () => {
  const a = rootCtx("mr.beads", { homeDir: "/h", configDir: "/h/.pi/agent" });
  const b = rootCtx();
  assert.notEqual(a.host, b.host);
  assert.equal(a.host.kind, "pi");
  assert.equal(a.host.projectDir, root);
  assert.equal(a.host.homeDir, "/h");
  assert.equal(a.host.configDir, "/h/.pi/agent");
  assert.deepEqual({ ...a.host.env }, {});
  assert.equal(Object.isFrozen(a.host.env), true);
  assert.deepEqual({ ...a.host.localRoot }, { sessionId: WF, projectRoot: root });
  assert.equal(a.host.now(), 1000);
  const c = childCtx("worker");
  assert.equal(c.host.localRoot, null);
  assert.equal(c.host.projectDir, childCwd);
});

test("context: incomplete or contradictory identity is refused", () => {
  const base = { mode: "mr.beads", env: {}, projectRoot: root, workflowId: WF, localSessionId: WF, localCwd: root };
  const code = (o) => {
    const r = createCallContext({ ...base, ...o });
    assert.equal(r.ok, false);
    return r.code;
  };
  assert.equal(code({ localSessionId: "other" }), "IDENTITY"); // root session is the workflow id
  assert.equal(code({ localCwd: childCwd }), "IDENTITY"); // root cwd is the checkout
  assert.equal(code({ projectRoot: "relative" }), "IDENTITY");
  assert.equal(code({ workflowId: "" }), "IDENTITY");
  const child = { env: childEnv("worker"), localSessionId: CHILD_SESSION, localCwd: childCwd };
  assert.equal(code({ ...child }), "IDENTITY"); // no ack: no peer id
  assert.equal(code({ ...child, ack: { peerId: "p", generation: -1 } }), "IDENTITY");
  assert.equal(code({ ...child, ack: { peerId: "p", generation: 1.5 } }), "IDENTITY");
  assert.equal(code({ ...child, ack: { peerId: "p", localSessionId: "someone-else" } }), "IDENTITY");
  assert.equal(code({ ...child, localSessionId: WF, ack: { peerId: "p" } }), "IDENTITY");
  assert.equal(code({ env: { OMB_SUPERVISOR_RUN: "1" } }), "UNSUPPORTED_CALLER");
  // an absent generation is generation 0
  const ok = createCallContext({ ...base, ...child, ack: { peerId: "p" } });
  assert.equal(ok.ok, true);
  assert.equal(ok.ctx.workflow.generation, 0);
});

// ----------------------------------------------------------------- prepareCall

test("prepareCall: Edit reaches the core with old_string/new_string and the physical session", () => {
  const ctx = childCtx("worker");
  const p = prepareCall(ctx, {
    toolName: "omb_edit",
    input: { path: "src/a.ts", oldText: "x", newText: "y" },
    toolCallId: "call-1",
  });
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.ccTool, "Edit");
  assert.deepEqual(p.ccInput, { file_path: join(childCwd, "src/a.ts"), old_string: "x", new_string: "y" });
  assert.equal(p.hookInput.tool_name, "Edit");
  assert.deepEqual(p.hookInput.tool_input, p.ccInput);
  assert.equal(p.hookInput.session_id, CHILD_SESSION);
  assert.equal(p.hookInput.cwd, childCwd);
  assert.equal(p.hookInput.tool_use_id, "call-1");
  assert.equal(p.hookInput.workflow.workflowId, WF);
  assert.equal(p.hookInput.workflow.localSessionId, CHILD_SESSION);
  assert.equal("old_string" in p.ccInput && "oldText" in p.ccInput, false);
  assert.deepEqual(
    { ...p.hookInput.permit },
    { target: "Edit", args: p.ccInput, caller: "peer-a", role: "worker", generation: 3 },
  );
});

test("prepareCall: an absolute path stays absolute and root caller has an empty issuer", () => {
  const ctx = rootCtx();
  const p = prepareCall(ctx, { toolName: "read", input: { path: join(root, "a/../b.txt") } });
  assert.ok(p.ok);
  assert.equal(p.ccInput.file_path, join(root, "b.txt"));
  assert.equal(p.permit.caller, "");
  assert.equal(p.permit.generation, 0);
  assert.equal(p.hookInput.workflow.isRoot, true);
});

test("prepareCall: the effect class comes from the table, not from the input", () => {
  const ctx = rootCtx();
  const claim = { candidateAffecting: false, effect: "none", class: "none" };
  const show = prepareCall(ctx, { toolName: "omb_beads_show", input: { id: "bd-1", ...claim } });
  assert.ok(show.ok);
  assert.equal(show.classification.effect, "none");
  assert.equal(show.classification.candidateAffecting, false);
  const done = prepareCall(ctx, { toolName: "omb_beads_done", input: { id: "bd-1", ...claim } });
  assert.ok(done.ok);
  assert.equal(done.classification.effect, "close");
  assert.equal(done.classification.candidateAffecting, true);
  assert.equal(done.ccTool, "mcp__beads-village__done");
  const edit = prepareCall(ctx, { toolName: "omb_edit", input: { path: "a", oldText: "a", newText: "b" } });
  assert.equal(edit.classification.candidateAffecting, true);
  // a native tool with a forged field is a bad input, never a reclassification
  const forged = prepareCall(ctx, { toolName: "omb_edit", input: { path: "a", oldText: "a", newText: "b", effect: "none" } });
  assert.equal(forged.code, "BAD_INPUT");
});

test("prepareCall: bad input and a missing request are refused", () => {
  const ctx = rootCtx();
  assert.equal(prepareCall(ctx, { toolName: "read", input: {} }).code, "BAD_INPUT");
  assert.equal(prepareCall(ctx, { toolName: "read", input: null }).code, "BAD_INPUT");
  assert.equal(prepareCall(ctx, { toolName: "read", input: { file_path: "/a" } }).code, "BAD_INPUT");
  assert.equal(prepareCall(ctx, undefined).code, "UNCLASSIFIED_TOOL");
});

// ------------------------------------------------- refusal of dispatch (AC 3)

const RAW = [
  "bash", "edit", "write", "subagent", "task", "intercom", "codemode", "mcp__beads-village__done",
  "mcp__plugin_oh-my-beads_beads-village__done", "omb_beads_batch", "omb_beads_init", "omb_beads_village_tui", "Agent", "Bash",
];

test("dispatch: unclassified tools are refused for root and child, in both modes", () => {
  const ctxs = [
    rootCtx("mr.beads"), rootCtx("mr.fast"), childCtx("worker"), childCtx("verifier"), childCtx("executor", "mr.fast"),
  ];
  for (const ctx of ctxs) {
    for (const name of RAW) {
      const r = prepareCall(ctx, { toolName: name, input: { command: "id" } });
      assert.equal(r.ok, false, `${ctx.mode}/${ctx.role}/${name}`);
      assert.equal(r.code, "UNCLASSIFIED_TOOL");
      assert.equal(r.isError, true);
    }
  }
});

test("dispatch: a classified tool outside the role's set is refused", () => {
  const denied = [
    [rootCtx("mr.beads"), "omb_bash"], // Master has no shell
    [rootCtx("mr.beads"), "omb_beads_reserve"],
    [rootCtx("mr.beads"), "omb_beads_search"],
    [rootCtx("mr.fast"), "omb_edit"],
    [rootCtx("mr.fast"), "omb_ask"],
    [rootCtx("mr.fast"), "omb_beads_done"],
    [childCtx("reviewer"), "omb_write"],
    [childCtx("reviewer"), "omb_bash"],
    [childCtx("code-reviewer"), "omb_edit"],
    [childCtx("scout"), "omb_beads_msg"],
    [childCtx("architect"), "omb_write"],
    [childCtx("worker"), "omb_beads_done"],
    [childCtx("worker"), "omb_beads_claim"],
    [childCtx("worker"), "omb_beads_graph"],
    [childCtx("worker"), "omb_spawn"],
    [childCtx("worker"), "omb_resume"],
    [childCtx("verifier"), "omb_edit"],
    [childCtx("test-engineer"), "omb_beads_msg"],
    [childCtx("executor", "mr.fast"), "omb_beads_reserve"], // Turbo: no beads
    [childCtx("executor", "mr.fast", { tier: "standard" }), "omb_beads_done"],
    [childCtx("fast-scout", "mr.fast"), "omb_write"],
  ];
  for (const [ctx, tool] of denied) {
    const r = prepareCall(ctx, { toolName: tool, input: {} });
    assert.equal(r.ok, false, `${ctx.mode}/${ctx.role}/${tool}`);
    assert.equal(r.code, "TOOL_NOT_ALLOWED", `${ctx.mode}/${ctx.role}/${tool}`);
  }
  // the Standard Executor has the optional lock wrappers, Turbo does not
  const std = childCtx("executor", "mr.fast", { tier: "standard" });
  assert.ok(prepareCall(std, { toolName: "omb_beads_reserve", input: { paths: ["a"] } }).ok);
});

test("dispatch: only a listed spawn target is accepted, and a child cannot spawn at all", () => {
  const m = rootCtx("mr.beads");
  assert.ok(prepareCall(m, { toolName: "omb_spawn", input: { agent: "oh-my-beads:worker", task: "p" } }).ok);
  for (const bad of ["master", "oh-my-beads:master", "stranger", "", undefined]) {
    const r = prepareCall(m, { toolName: "omb_spawn", input: { agent: bad, task: "p" } });
    assert.equal(r.code, "SPAWN_TARGET", String(bad));
  }
  const f = rootCtx("mr.fast");
  assert.ok(prepareCall(f, { toolName: "omb_spawn", input: { agent: "executor", task: "p" } }).ok);
  assert.equal(prepareCall(f, { toolName: "omb_spawn", input: { agent: "worker", task: "p" } }).code, "SPAWN_TARGET");
  assert.equal(prepareCall(f, { toolName: "omb_spawn", input: { agent: "root", task: "p" } }).code, "SPAWN_TARGET");
});

test("dispatch: omb_spawn reads the target from `agent` like the pinned runner (P1)", () => {
  const m = rootCtx("mr.beads");
  const spawn = (input) => prepareCall(m, { toolName: "omb_spawn", input });
  // accepted shape: one agent per call. tasks and chain are valid runner shapes, but they are not one CC Agent call,
  // so they are refused here (fail closed) until each child is prepared on its own.
  assert.ok(spawn({ agent: "worker", task: "p" }).ok);
  // conflicting or unknown target fields are refused and record nothing
  const before = m.permits.size;
  const bad = [
    { tasks: [{ agent: "worker", task: "a" }, { agent: "reviewer", task: "b" }] },
    { chain: [{ agent: "scout", task: "a" }, { parallel: [{ agent: "worker", task: "b" }] }] },
    { agent: "worker", task: 5 },
    { agent: "worker", task: "p", prompt: "other" },
    { agent: "worker", subagent_type: "scout", task: "p" },
    { subagent_type: "worker", prompt: "p" },
    { agent: "worker", tasks: [{ agent: "worker", task: "p" }] },
    { agent: "worker", task: "p", action: "resume" },
    { tasks: [{ agent: "worker", task: "a" }, { task: "no agent" }] },
    { tasks: [{ agent: "worker", task: "a" }, { agent: "master", task: "b" }] },
    { tasks: [] },
    { chain: [{ agent: "worker", task: "a" }, { task: "no agent" }] },
    { chain: [{ agent: "worker", subagent_type: "master" }] },
    { chain: [{ parallel: [{ agent: "worker", task: "a" }, { agent: "master", task: "b" }] }] },
    { chain: [{ parallel: [{ task: "no agent" }] }] },
  ];
  for (const input of bad) {
    assert.equal(spawn(input).code, "SPAWN_TARGET", JSON.stringify(input));
  }
  assert.equal(m.permits.size, before);
});

test("prepareCall: a root omb_spawn carries subagent_type from the verified agent and prompt from task", () => {
  const m = rootCtx("mr.beads");
  const task = "BEAD: bd-1\nROUND: 1\nreview it";
  const p = prepareCall(m, { toolName: "omb_spawn", input: { agent: "reviewer", task } });
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.ccTool, "Agent");
  assert.equal(p.ccInput.subagent_type, "oh-my-beads:reviewer");
  assert.equal(p.ccInput.prompt, task);
  assert.equal("agent" in p.ccInput || "task" in p.ccInput, false);
  assert.equal(p.hookInput.tool_name, "Agent");
  assert.deepEqual(p.hookInput.tool_input, p.ccInput);
  assert.deepEqual(p.hookInput.permit.args, p.ccInput);
  // the prefixed and alias spellings land on the same canonical role
  for (const a of ["oh-my-beads:worker", "Worker"]) {
    const w = prepareCall(m, { toolName: "omb_spawn", input: { agent: a, task: "p" } });
    assert.equal(w.ccInput.subagent_type, "oh-my-beads:worker", a);
  }
  // the runner's own payload still has agent and task: the permit is consumed with the raw nested args
  assert.deepEqual(checkNested(m, { target: "Agent", args: { agent: "reviewer", task } }), { ok: true });
  // a payload cannot override the role: the spawn role is the verified `agent` only
  assert.equal(prepareCall(m, { toolName: "omb_spawn", input: { agent: "worker", subagent_type: "master", task: "p" } }).code, "SPAWN_TARGET");
});

test("core: the omb_spawn ccInput passes the real spawn rule and the seat gate reads its prompt", () => {
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "omb-pihost-core-")));
  const project = join(ws, "project");
  const ombHome = join(ws, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  const mkHost = () => piHost({
    projectDir: project, homeDir: ws, configDir: join(ws, ".pi"), env: { OMB_HOME: ombHome }, now: () => 1_700_000_000_000,
  });
  const stateDir = join(getProjectStateRoot(project, mkHost()), "sessions", WF);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "session.json"), JSON.stringify({ active: true, mode: "mr.beads", started_at: "2023-11-14T22:13:20.000Z" }));

  const created = createCallContext({
    mode: "mr.beads", env: {}, projectRoot: project, workflowId: WF, localSessionId: WF, localCwd: project, now: () => 1000,
  });
  assert.ok(created.ok, JSON.stringify(created));
  const workflow = { projectRoot: project, workflowId: WF, localSessionId: WF, role: "master", rootEpoch: "e1" };
  const decisionOf = (out) => out?.hookSpecificOutput?.permissionDecision ?? "allow";
  const reasonOf = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? "";
  const run = (input) => {
    const p = prepareCall(created.ctx, { toolName: "omb_spawn", input });
    assert.ok(p.ok, JSON.stringify(p));
    return coreHandle(p.hookInput, mkHost(), { workflow });
  };

  // the verified worker spawn is not denied for a missing subagent_type
  const w = run({ agent: "worker", task: "implement bd-1" });
  assert.equal(decisionOf(w), "allow", reasonOf(w));

  // control: the raw pi payload without subagent_type does hit the spawn rule, so the session and gate are live
  const raw = coreHandle(
    { tool_name: "Agent", tool_input: { agent: "worker", task: "p" }, cwd: project, session_id: WF },
    mkHost(), { workflow },
  );
  assert.equal(decisionOf(raw), "deny");
  assert.match(reasonOf(raw), /SPAWN-RULE: subagent_type required/);

  // a review seat: the gate reads BEAD from the prompt (it no longer says the label is missing)
  const seat = run({ agent: "reviewer", task: "BEAD: bd-9\nROUND: 1\nreview" });
  assert.equal(decisionOf(seat), "deny");
  assert.match(reasonOf(seat), /REVIEW-SPAWN: no frozen REVIEW-PLAN for bd-9/);
  assert.doesNotMatch(reasonOf(seat), /missing label/);
  // and a seat brief with no label is still refused as unlabelled
  const bare = run({ agent: "reviewer", task: "just look" });
  assert.match(reasonOf(bare), /REVIEW-SPAWN: missing label/);
});

test("dispatch: omb_resume accepts only the runner's resume shape and binds the run id (P2)", () => {
  const m = rootCtx("mr.beads");
  const resume = (input) => prepareCall(m, { toolName: "omb_resume", input });
  const ok = resume({ action: "resume", id: "run-7", message: "go on" });
  assert.ok(ok.ok);
  assert.equal(ok.permit.args.id, "run-7");
  assert.ok(resume({ action: "resume", runId: "run-8" }).ok);
  // the permit is bound to that run id
  assert.deepEqual(checkNested(m, { target: "SendMessage", args: { action: "resume", id: "run-7", message: "go on" } }), { ok: true });
  assert.equal(checkNested(m, { target: "SendMessage", args: { action: "resume", id: "run-9", message: "go on" } }).code, "NO_PERMIT");
  const before = m.permits.size;
  for (const input of [
    { to: "peer-a" },
    {},
    { action: "steer", id: "run-7" },
    { id: "run-7" },
    { action: "resume" },
    { action: "resume", id: "" },
    { action: "resume", id: 7 },
    { action: "resume", id: "a", runId: "b" },
    { action: "resume", id: "a", to: "peer-a" },
    { action: "resume", id: "a", message: 3 },
  ]) {
    const r = resume(input);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.equal(r.code, "BAD_INPUT", JSON.stringify(input));
  }
  assert.equal(m.permits.size, before);
});

test("dispatch: a raw nested dispatch needs a live, exact, single-use permit", () => {
  let t = 1000;
  const ctx = rootCtx("mr.beads", { now: () => t });
  const args = { agent: "worker", task: "do bd-1" };
  // no permit yet: the raw runner call is refused
  assert.equal(checkNested(ctx, { target: "Agent", args }).code, "NO_PERMIT");

  const p = prepareCall(ctx, { toolName: "omb_spawn", input: args });
  assert.ok(p.ok);
  // different args, different target: no permit
  assert.equal(checkNested(ctx, { target: "Agent", args: { ...args, task: "other" } }).code, "NO_PERMIT");
  assert.equal(checkNested(ctx, { target: "subagent", args: p.ccInput }).code, "NO_PERMIT");
  // the exact call passes once, key order irrelevant
  const reordered = { task: args.task, agent: args.agent };
  assert.deepEqual(checkNested(ctx, { target: "Agent", args: reordered }), { ok: true });
  assert.equal(checkNested(ctx, { target: "Agent", args }).code, "NO_PERMIT");

  // a permit expires
  const p2 = prepareCall(ctx, { toolName: "omb_spawn", input: args });
  assert.ok(p2.ok);
  t += 61_000;
  assert.equal(checkNested(ctx, { target: "Agent", args }).code, "NO_PERMIT");
});

test("dispatch: a permit is bound to caller, role and generation", () => {
  const permits = new PermitStore({ now: () => 1000 });
  const a = rootCtx("mr.beads", { permits });
  const args = { agent: "worker", task: "p" };
  assert.ok(prepareCall(a, { toolName: "omb_spawn", input: args }).ok);
  // a child (other caller, role, generation) sharing the store cannot spend the root's permit
  const child = childCtx("worker", "mr.beads", { permits });
  assert.equal(checkNested(child, { target: "Agent", args }).code, "NO_PERMIT");
  const gen4 = createCallContext({
    mode: "mr.beads", env: childEnv("worker"), projectRoot: root, workflowId: WF, localSessionId: CHILD_SESSION,
    localCwd: childCwd, ack: { peerId: "peer-a", generation: 4 }, permits, now: () => 1000,
  });
  assert.equal(checkNested(gen4.ctx, { target: "Agent", args }).code, "NO_PERMIT");
  assert.deepEqual(checkNested(a, { target: "Agent", args }), { ok: true });
});

test("dispatch: a spawn permit is spent only by the exact literal agent string", () => {
  const ctx = rootCtx("mr.beads", { now: () => 1000 });
  const task = "do bd-1";
  const p = prepareCall(ctx, { toolName: "omb_spawn", input: { agent: "worker", task } });
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.permit.runnerAgent, "worker");
  // other spellings normalize to the same role, but the runner resolves the name literally
  for (const alias of ["Worker", "oh-my-beads:worker", "WORKER"]) {
    assert.equal(checkNested(ctx, { target: "Agent", args: { agent: alias, task } }).code, "NO_PERMIT", alias);
  }
  // a refusal does not spend the permit; the identical literal still passes, once
  assert.equal(ctx.permits.size, 1);
  assert.deepEqual(checkNested(ctx, { target: "Agent", args: { agent: "worker", task } }), { ok: true });
  assert.equal(checkNested(ctx, { target: "Agent", args: { agent: "worker", task } }).code, "NO_PERMIT");

  // a permit issued for the alias spelling is bound to that spelling
  const q = prepareCall(ctx, { toolName: "omb_spawn", input: { agent: "Worker", task } });
  assert.ok(q.ok);
  assert.equal(checkNested(ctx, { target: "Agent", args: { agent: "worker", task } }).code, "NO_PERMIT");
  assert.deepEqual(checkNested(ctx, { target: "Agent", args: { agent: "Worker", task } }), { ok: true });
});

test("dispatch: a full permit store refuses a new spawn instead of throwing", () => {
  const permits = new PermitStore({ now: () => 1000, max: 2 });
  const ctx = rootCtx("mr.beads", { permits });
  const go = (n) => prepareCall(ctx, { toolName: "omb_spawn", input: { agent: "worker", task: `p${n}` } });
  assert.ok(go(1).ok);
  assert.ok(go(2).ok);
  assert.equal(go(3).code, "NO_PERMIT");
  // ordinary calls never take a slot
  for (let i = 0; i < 20; i++) assert.ok(prepareCall(ctx, { toolName: "read", input: { path: join(root, "a") } }).ok);
  assert.equal(permits.size, 2);
});

test("dispatchChecked: a refusal runs nothing and records no receipt", async () => {
  const cases = [
    [rootCtx("mr.beads"), { toolName: "bash", input: { command: "id" } }, "UNCLASSIFIED_TOOL"],
    [rootCtx("mr.beads"), { toolName: "omb_bash", input: { command: "id" } }, "TOOL_NOT_ALLOWED"],
    [childCtx("reviewer"), { toolName: "omb_write", input: { path: "a", content: "x" } }, "TOOL_NOT_ALLOWED"],
    [childCtx("worker"), { toolName: "subagent", input: { agent: "worker" } }, "UNCLASSIFIED_TOOL"],
    [childCtx("worker"), { toolName: "omb_edit", input: { path: "a", old_string: "a", new_string: "b" } }, "BAD_INPUT"],
    [rootCtx("mr.beads"), { toolName: "omb_spawn", input: { agent: "master" } }, "SPAWN_TARGET"],
  ];
  for (const [ctx, req, code] of cases) {
    let executed = 0;
    let recorded = 0;
    const r = await dispatchChecked(ctx, req, () => { executed++; return "ran"; }, () => { recorded++; });
    assert.equal(r.ok, false);
    assert.equal(r.code, code);
    assert.equal(r.isError, true);
    assert.deepEqual([executed, recorded, ctx.permits.size], [0, 0, 0], req.toolName);
  }
});

test("dispatchChecked: an allowed call runs once, then records once", async () => {
  const ctx = childCtx("worker");
  const order = [];
  const r = await dispatchChecked(
    ctx,
    { toolName: "omb_write", input: { path: "n.txt", content: "c" } },
    (p) => { order.push("run:" + p.ccTool); return 7; },
    (_p, v) => { order.push("record:" + v); },
  );
  assert.ok(r.ok);
  assert.equal(r.value, 7);
  assert.deepEqual(order, ["run:Write", "record:7"]);
});

// ------------------------------------------- the core accepts the identity

test("hook input identity is accepted by the core selector as root or peer", () => {
  const r = prepareCall(rootCtx(), { toolName: "read", input: { path: join(root, "a") } });
  const selRoot = workflowSelection({ ...r.hookInput }, rootCtx().host);
  assert.equal(selRoot.ok, true, JSON.stringify(selRoot));
  assert.equal(selRoot.isRoot, true);
  assert.equal(selRoot.dir, root);
  assert.equal(selRoot.sessionId, WF);

  const cctx = childCtx("worker");
  const c = prepareCall(cctx, { toolName: "read", input: { path: join(childCwd, "a") } });
  const selChild = workflowSelection({ ...c.hookInput }, cctx.host);
  assert.equal(selChild.ok, true, JSON.stringify(selChild));
  assert.equal(selChild.isRoot, false);
  assert.equal(selChild.sessionId, WF);
  assert.equal(selChild.identity.peerId, "peer-a");
  assert.equal(selChild.identity.generation, 3);
  // physical ids are untouched on the payload
  assert.equal(c.hookInput.session_id, CHILD_SESSION);
});
