/**
 * pi port P1a review — P1-1, P2-1, P2-2: one workflow selector, a positive root
 * identity, CC-only legacy state, and workflow-scoped pi state.
 *
 *   node --test test/pi/workflow-scope.test.mjs
 *   npm run test:pi
 *
 * Every test here fails on the code the review examined: the cores disagreed
 * about which identity field selected the workflow, a root with insufficient
 * fields fell back to the project store, the legacy checkout-level session was
 * read on pi, and two workflows in one checkout shared the skill dedup file and
 * the compaction handoffs.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost, piHost } from "../../scripts/core/host.mjs";
import { isWorkflowRoot, workflowSelection } from "../../scripts/core/workflow.mjs";
import { handle as keywordDetector } from "../../scripts/core/keyword-detector.mjs";
import { handle as sessionStart } from "../../scripts/core/session-start.mjs";
import { handle as sessionEnd } from "../../scripts/core/session-end.mjs";
import { handle as preCompact } from "../../scripts/core/pre-compact.mjs";
import { handle as skillInjector } from "../../scripts/core/skill-injector.mjs";

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-pi-scope-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** A pi host rooted in `ws`: no ambient env, a frozen clock, no real probes. */
function host(ws, overrides = {}) {
  return piHost({
    projectDir: ws.project,
    env: { OMB_HOME: ws.ombHome },
    now: () => 1700000000000,
    runtime: { nodeVersion: "20.0.0" },
    spawnSync: () => ({ status: 0 }),
    ...overrides,
  });
}

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const contextOf = (out) => out?.hookSpecificOutput?.additionalContext ?? null;
const workflowDir = (ws, id) => join(ws.ombHome, "projects", projectHashOf(ws.project), "sessions", id);

/** projectHash is the helper the state tools use; read it from the module. */
import { getProjectStateRoot } from "../../scripts/state-tools/resolve-state-dir.mjs";
const projectHashOf = (cwd) => getProjectStateRoot(cwd, { env: { OMB_HOME: "/x" } }).split("/").pop();
const projectHashDir = (ws) => getProjectStateRoot(ws.project, host(ws));
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** A root identity exactly as CONTRACTS.md defines it: checkout + root session id. */
const rootIdentity = (ws, extra = {}) => ({
  projectRoot: ws.project,
  workflowId: "root-session",
  localSessionId: "root-session",
  role: "master",
  rootEpoch: "epoch-1",
  ...extra,
});

const peerIdentity = (ws, extra = {}) => ({
  projectRoot: ws.project,
  workflowId: "root-session",
  localSessionId: "peer-session",
  peerId: "peer-1",
  runId: "run-1",
  index: 1,
  generation: 1,
  role: "worker",
  rootEpoch: "epoch-1",
  ...extra,
});

const writeJson = (file, data) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
};

// --- P1-1: one selector -------------------------------------------------------

test("one selector: the root and its peer select the same workflow dir and id", () => {
  const ws = workspace();
  try {
    const h = host(ws);
    const root = workflowSelection({ workflow: rootIdentity(ws) }, h);
    // A peer presents the canonical session id in the payload and its own local
    // session in the identity: the old code selected `null` for the peer.
    const peer = workflowSelection({
      session_id: "root-session",
      workflow: peerIdentity(ws),
    }, h);
    assert.equal(root.ok, true);
    assert.equal(peer.ok, true);
    assert.equal(root.dir, ws.project);
    assert.equal(peer.dir, ws.project, "the peer selects the same checkout");
    assert.equal(root.sessionId, "root-session");
    assert.equal(peer.sessionId, "root-session", "the peer selects the root's workflow id, not its own");
    assert.equal(peer.stateDir, root.stateDir, "and the same scoped state dir");
    assert.equal(root.isRoot, true);
    assert.equal(peer.isRoot, false);
  } finally {
    ws.cleanup();
  }
});

test("one selector: an incomplete or contradictory identity is refused, never the project store", () => {
  const ws = workspace();
  try {
    const h = host(ws);
    const cases = {
      "no projectRoot": { workflowId: "wf", role: "master" },
      "no workflowId": { projectRoot: ws.project, role: "master" },
      "empty workflowId": { projectRoot: ws.project, workflowId: "", role: "master" },
      "no role at all": { projectRoot: ws.project, workflowId: "wf" },
      "a root whose payload names another session": null, // handled below
    };
    for (const [label, workflow] of Object.entries(cases)) {
      if (!workflow) continue;
      const sel = workflowSelection({ workflow }, h);
      assert.equal(sel.ok, false, label);
      assert.equal(sel.stateDir, null, `${label}: no state dir to fall back to`);
    }
    const contradictory = workflowSelection({
      session_id: "some-other-session",
      workflow: rootIdentity(ws),
    }, h);
    assert.equal(contradictory.ok, false, "a root whose canonical session id disagrees is refused");
    assert.match(contradictory.reason, /session/i);
  } finally {
    ws.cleanup();
  }
});

test("one selector: a fresh unbound root uses the local root context; a subagent never selects state", () => {
  const ws = workspace();
  try {
    const h = host(ws, { localRoot: { projectRoot: ws.project, sessionId: "new-root" } });
    const fresh = workflowSelection({ session_id: "new-root", cwd: ws.project }, h);
    assert.equal(fresh.ok, true);
    assert.equal(fresh.fresh, true);
    assert.equal(fresh.dir, ws.project);
    assert.equal(fresh.sessionId, "new-root");
    assert.equal(fresh.stateDir, null);
    const child = workflowSelection({ session_id: "child", agent_type: "oh-my-beads:worker" }, h);
    assert.equal(child.ok, false, "an unbound child may not select project or legacy state");
    const envChild = workflowSelection({ session_id: "child" }, host(ws, { env: { OMB_HOME: ws.ombHome, PI_SUBAGENT_CHILD: "1" } }));
    assert.equal(envChild.ok, false, "nor may a child identified only by the pi child env");
  } finally {
    ws.cleanup();
  }
});

test("positive root proof: a peer marker wins over isRoot:true, and an unverified role is not a root", () => {
  const ws = workspace();
  try {
    const h = host(ws);
    assert.equal(isWorkflowRoot({ workflow: peerIdentity(ws, { isRoot: true }) }, h), false,
      "a peer that claims isRoot:true is still a peer");
    assert.equal(isWorkflowRoot({ workflow: { projectRoot: ws.project, workflowId: "wf" } }, h), false,
      "no role at all is not proof");
    assert.equal(isWorkflowRoot({ workflow: rootIdentity(ws) }, h), true);
    assert.equal(isWorkflowRoot({}, ccHost({ env: {} })), true, "CC keeps today's behavior");
    assert.equal(isWorkflowRoot({}, h), false, "absence of markers is not root authority");
    assert.equal(isWorkflowRoot({}, piHost({ projectDir: ws.project, env: {}, localRoot: { projectRoot: ws.project, sessionId: "physical-id" } })), true);
    assert.equal(isWorkflowRoot({}, piHost({ env: { PI_SUBAGENT_CHILD: "1" } })), false,
      "a pi child with no identity is not the root");
  } finally {
    ws.cleanup();
  }
});

test("pi keyword-detector: inherited CC worker flags cannot silence a verified pi root", async () => {
  const ws = workspace();
  try {
    // A pi root inherits a CC worker's environment (a nested shell). The identity
    // — not the inherited flags — decides.
    const h = host(ws, { env: { OMB_HOME: ws.ombHome, OMB_AGENT_ROLE: "worker", OMB_TEAM_WORKER: "1" } });
    const out = await keywordDetector({ prompt: "omb build me a REST API", workflow: rootIdentity(ws) }, h);
    const text = contextOf(out);
    assert.ok(text, "the root still gets routing context");
    assert.match(text, /Skill: oh-my-beads:master/);

    // The same flags with a peer identity: nothing, as before.
    const peerOut = await keywordDetector({ prompt: "omb build me a REST API", workflow: peerIdentity(ws) }, h);
    assert.equal(contextOf(peerOut), null);
  } finally {
    ws.cleanup();
  }
});

test("pi SessionStart: a peer with the canonical session id in the payload restores nothing", async () => {
  const ws = workspace();
  try {
    const h = host(ws);
    const dir = workflowDir(ws, "root-session");
    writeJson(join(dir, "session.json"), {
      active: true, mode: "mr.beads", current_phase: "phase_5_execution", feature_slug: "f",
      deactivated_reason: "session_ended", session_id: "root-session",
    });
    const peer = await sessionStart({ source: "resume", session_id: "root-session", workflow: peerIdentity(ws) }, h);
    assert.equal(contextOf(peer), null, "a peer restores no workflow");
  } finally {
    ws.cleanup();
  }
});

test("pi SessionEnd: an incomplete identity does not touch the project store", async () => {
  const ws = workspace();
  try {
    const h = host(ws);
    const projectState = getProjectStateRoot(ws.project, h);
    writeJson(join(projectState, "session.json"), {
      active: true, mode: "mr.beads", current_phase: "phase_5_execution", session_id: "root-session",
    });
    await sessionEnd({ cwd: ws.project, workflow: { workflowId: "root-session", role: "master" } }, h);
    const after = JSON.parse(readFileSync(join(projectState, "session.json"), "utf8"));
    assert.equal(after.active, true, "an identity with no projectRoot is refused, not projected onto the store");
  } finally {
    ws.cleanup();
  }
});

// --- P2-1: the legacy checkout session is CC-only -----------------------------

test("legacy checkout state is read on CC, never on pi", async () => {
  const ws = workspace();
  try {
    // A CC-shaped legacy session inside the checkout.
    writeJson(join(ws.project, ".oh-my-beads", "state", "session.json"), {
      active: true, mode: "mr.beads", current_phase: "phase_5_execution", feature_slug: "legacy",
      started_at: "2024-01-01T00:00:00.000Z", session_id: "legacy-session",
    });
    // pi: a fresh root must not report it.
    const piOut = await sessionStart({ source: "startup", session_id: "new-root", workflow: rootIdentity(ws, { workflowId: "new-root", localSessionId: "new-root" }) }, host(ws));
    const piText = contextOf(piOut) || "";
    assert.doesNotMatch(piText, /Active: Mr\.Beads/, "pi never reports a checkout-level session as active");
    // CC: the legacy fallback still works (no behavior change).
    const ccOut = await sessionStart({ cwd: ws.project }, ccHost({ env: { OMB_HOME: ws.ombHome } }));
    assert.match(contextOf(ccOut) || "", /Active: Mr\.Beads/, "CC keeps the legacy fallback");
  } finally {
    ws.cleanup();
  }
});

// --- P2-2: pi state belongs to the workflow ----------------------------------

test("two workflows in one checkout keep separate skill dedup state and handoffs", async () => {
  const ws = workspace();
  try {
    writeFileSync(join(ws.project, "package.json"), JSON.stringify({ name: "p" }));
    mkdirSync(join(ws.project, ".oh-my-beads", "skills"), { recursive: true });
    writeFileSync(join(ws.project, ".oh-my-beads", "skills", "auth-fix.md"),
      ["---", "name: auth-fix", "description: fix auth", "triggers:", "  - auth token", "---", "", "Use the auth helper."].join("\n"));

    const a = { ...rootIdentity(ws), workflowId: "workflow-a", localSessionId: "workflow-a" };
    const b = { ...rootIdentity(ws), workflowId: "workflow-b", localSessionId: "workflow-b" };
    const prompt = "fix the auth token issue";
    const outA = await skillInjector({ prompt, workflow: a }, host(ws));
    assert.ok(contextOf(outA), "workflow A is injected");
    // Workflow B in the same checkout sees the same skill: its own dedup state is empty.
    const outB = await skillInjector({ prompt, workflow: b }, host(ws));
    assert.ok(contextOf(outB), "workflow B is not silenced by workflow A's dedup file");
    assert.deepEqual(JSON.parse(readFileSync(join(workflowDir(ws, "workflow-a"), "injected-skills.json"), "utf8")).skills, ["auth-fix"]);
    assert.deepEqual(JSON.parse(readFileSync(join(workflowDir(ws, "workflow-b"), "injected-skills.json"), "utf8")).skills, ["auth-fix"]);
    assert.ok(!existsSync(join(getProjectStateRoot(ws.project, host(ws)), "injected-skills.json")),
      "nothing lands in the checkout store");

    // Compaction handoffs are per workflow too.
    writeJson(join(workflowDir(ws, "workflow-a"), "session.json"), { active: true, mode: "mr.beads", current_phase: "phase_5_execution", feature_slug: "fa" });
    await preCompact({ trigger: "manual", cwd: ws.project, workflow: a }, host(ws));
    const aHandoffs = join(workflowDir(ws, "workflow-a"), "handoffs");
    assert.ok(existsSync(aHandoffs) && readdirSync(aHandoffs).some((f) => /^pre-compact-.*\.md$/.test(f)),
      "A's handoff is in A's dir");
    assert.ok(!existsSync(join(workflowDir(ws, "workflow-b"), "handoffs")), "B is untouched");
  } finally {
    ws.cleanup();
  }
});

test("pi skill-injector: a peer's prompt is never injected (the root-only gate)", async () => {
  const ws = workspace();
  try {
    mkdirSync(join(ws.project, ".oh-my-beads", "skills"), { recursive: true });
    writeFileSync(join(ws.project, ".oh-my-beads", "skills", "auth-fix.md"),
      ["---", "name: auth-fix", "description: fix auth", "triggers:", "  - auth token", "---", "", "Use the auth helper."].join("\n"));
    const out = await skillInjector({ prompt: "fix the auth token issue", workflow: peerIdentity(ws) }, host(ws));
    assert.equal(contextOf(out), null, "no injection for a peer");
    assert.ok(!existsSync(workflowDir(ws, "root-session")), "and no dedup state written");
  } finally {
    ws.cleanup();
  }
});

test("the selector's dir is the one state-bridge scopes with --session-id (P1-1)", async () => {
  const ws = workspace();
  try {
    const identity = { projectRoot: ws.project, workflowId: "root-session", localSessionId: "root-session", role: "master", rootEpoch: "e1" };
    // The bootstrap (a root's `omb ...` prompt) is what writes the session file.
    await keywordDetector({ prompt: "omb build me a REST API", workflow: identity }, host(ws));
    const dir = workflowSelection({ workflow: identity }, host(ws)).stateDir;
    assert.equal(dir, join(projectHashDir(ws), "sessions", "root-session"), "the selector scopes the session dir");
    // The bridge, given the same canonical id, reads the file the core wrote.
    const r = spawnSync(process.execPath, [join(REPO, "scripts", "state-tools", "state-bridge.cjs"), "status", "--session-id", "root-session"], {
      cwd: ws.project, encoding: "utf8", env: { ...process.env, OMB_HOME: ws.ombHome },
    });
    assert.equal(r.status, 0, r.stderr);
    const status = JSON.parse(r.stdout);
    assert.equal(status.has_session, true, "state-bridge reads the same session dir");
    assert.equal(status.state_dir, projectHashDir(ws), "and the same project store");
  } finally {
    ws.cleanup();
  }
});

test("root cancel and end touch only the selected workflow (P1-1)", async () => {
  const ws = workspace();
  try {
    const a = { projectRoot: ws.project, workflowId: "workflow-a", localSessionId: "workflow-a", role: "master", rootEpoch: "e1" };
    const b = { projectRoot: ws.project, workflowId: "workflow-b", localSessionId: "workflow-b", role: "master", rootEpoch: "e1" };
    await keywordDetector({ prompt: "omb build me a REST API", workflow: a }, host(ws));
    await keywordDetector({ prompt: "omb build me a REST API", workflow: b }, host(ws));
    await keywordDetector({ prompt: "cancel omb", workflow: a }, host(ws));
    const aState = readJson(join(workflowDir(ws, "workflow-a"), "session.json"));
    const bState = readJson(join(workflowDir(ws, "workflow-b"), "session.json"));
    assert.equal(aState.current_phase, "cancelled");
    assert.notEqual(bState.current_phase, "cancelled", "B is not cancelled by A's cancel");
    await sessionEnd({ cwd: ws.project, workflow: a }, host(ws));
    assert.equal(readJson(join(workflowDir(ws, "workflow-a"), "session.json")).active, false);
    assert.equal(readJson(join(workflowDir(ws, "workflow-b"), "session.json")).active, true, "B's session is still active");
  } finally {
    ws.cleanup();
  }
});
