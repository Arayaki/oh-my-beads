/**
 * pi port P1.3 — the prompt-side cores: skill-injector, session-start,
 * keyword-detector.
 *
 * Three claims are checked:
 *
 *  1. Purity and thin shells. Each core exports `handle(input, host)`, reads no
 *     stdin, prints nothing and reads no ambient environment; each CC shell is a
 *     thin wrapper (read stdin, parse, hand over, print).
 *  2. CC fixtures. 49 fixtures recorded from the pre-port hooks (test/pi/
 *     fixtures/context/cc-golden.json, generated from `git archive` of the last
 *     commit before this bead) replay through the CC shells and must reproduce
 *     stdout byte for byte, on the same pre-existing state — keyword routing,
 *     resume/cancel and skill injection included.
 *  3. pi rules (CONTRACTS.md C1). The cores select the workflow (the identity's
 *     project root, and the root's session — never a peer's own), a peer neither
 *     bootstraps nor cancels, two workflow selectors do not share state, and pi
 *     output is context: no "invoke the Skill tool" instruction anywhere.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { piHost } from "../../scripts/core/host.mjs";
import { loadConfig, getModelForRole, MODEL_PROFILES, DEFAULT_PROFILE, DEFAULT_MODELS } from "../../scripts/config.mjs";
import { projectHash } from "../../scripts/state-tools/resolve-state-dir.mjs";
import { handle as skillInjector } from "../../scripts/core/skill-injector.mjs";
import { handle as sessionStart } from "../../scripts/core/session-start.mjs";
import { handle as keywordDetector } from "../../scripts/core/keyword-detector.mjs";

const REPO = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const SCRIPTS = join(REPO, "scripts");
const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/context/cc-golden.json", import.meta.url), "utf8"));

// --- harness -----------------------------------------------------------------

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-pi-context-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Substitute the placeholders a golden fixture carries. */
function fill(text, ws) {
  if (typeof text !== "string") return text;
  return text
    .replaceAll("{{PROJECT}}", ws.project)
    .replaceAll("{{OMB_HOME}}", ws.ombHome)
    .replaceAll("{{ROOT}}", ws.root)
    .replaceAll("{{HASH}}", projectHash(ws.project));
}

/** fill() plus a real clock: fixture state carries `<ISO>` where a timestamp was. */
function fillState(text, ws) {
  return fill(text, ws).replaceAll("<ISO>", new Date().toISOString());
}

/** The normalizations the capture used: clocks and elapsed time. */
function norm(text) {
  return text
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, "<ISO>")
    .replace(/\b1\d{12}\b/g, "<EPOCH_MS>")
    .replace(/\((?:\d+h )?\d+m (elapsed|ago)\)/g, "(<ELAPSED> $1)")
    .replace(/\[oh-my-beads\] fence: on \((?:bwrap|landlock)\)\./g, "[oh-my-beads] fence: on (<BACKEND>).")
    .replace(/failed to parse \(.+?\); failing closed/g, "failed to parse (<PARSE_ERR>); failing closed");
}

function writeFile(ws, relPath, content) {
  const target = fill(relPath, ws);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, fillState(content, ws));
}

function runShell(script, stdin, ws, env = {}) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, script)], {
    input: fill(typeof stdin === "string" ? stdin : JSON.stringify(stdin), ws),
    encoding: "utf8",
    timeout: 20000,
    cwd: ws.project,
    env: { ...process.env, OMB_HOME: ws.ombHome, OMB_QUIET: "", ...env },
  });
  return r;
}

/** A pi host rooted in `ws`, with the clock and the PATH probes frozen. */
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

const stateRoot = (ws) => join(ws.ombHome, "projects", projectHash(ws.project), "session.json");
// The workflow session dir: the one state-bridge selects with --session-id and
// the one both prompt cores write on pi. C1 keys a workflow by the ROOT session
// id, so `workflowId` IS that id (review P1-1: the fixtures used to invent a
// second id, which is exactly how the divergence stayed hidden).
const workflowDir = (ws) => join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "root-session");
const workflowState = (ws) => join(workflowDir(ws), "session.json");
const readState = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);

const ROOT_WORKFLOW = (ws, extra = {}) => ({
  projectRoot: ws.project,
  workflowId: "root-session",
  role: "master",
  rootEpoch: "epoch-1",
  localSessionId: "root-session",
  ...extra,
});

const PEER_WORKFLOW = (ws, extra = {}) => ({
  // A peer shares the workflow id (the root's session) and differs only in its
  // local, physical values — which must never select state.
  projectRoot: ws.project,
  workflowId: "root-session",
  role: "worker",
  rootEpoch: "epoch-1",
  peerId: "peer-1",
  runId: "run-1",
  index: 1,
  generation: 1,
  localSessionId: "peer-session",
  localCwd: join(ws.project, "nested"),
  ...extra,
});

const contextOf = (out) => out?.hookSpecificOutput?.additionalContext ?? null;

// --- 1. purity and thin shells ----------------------------------------------

const CORES = ["skill-injector.mjs", "session-start.mjs", "keyword-detector.mjs"];

test("the three prompt cores are pure: no stdin, no stdout, no clock, no env", () => {
  for (const name of CORES) {
    const source = readFileSync(join(SCRIPTS, "core", name), "utf8");
    for (const forbidden of ["process.", "console."]) {
      assert.ok(!source.includes(forbidden), `scripts/core/${name} must not reference ${forbidden}`);
    }
    assert.match(source, /export async function handle\(input, host\)/, `scripts/core/${name} exports handle(input, host)`);
  }
});

test("the three CC shells are thin wrappers over their core", () => {
  for (const name of CORES) {
    const source = readFileSync(join(SCRIPTS, name), "utf8");
    assert.ok(source.length < 1600, `scripts/${name} is a shell, not the implementation (${source.length} bytes)`);
    assert.match(source, new RegExp(`from "\\./core/${name.replace(".mjs", "")}\\.mjs"`), `scripts/${name} imports its core`);
    assert.match(source, /printOutput\(/, `scripts/${name} prints what the core returns`);
    assert.ok(!source.includes("KEYWORDS"), `scripts/${name} holds no routing table`);
  }
});

// --- 2. CC fixtures (before/after parity) ------------------------------------

test("CC fixtures: keyword-detector, session-start and skill-injector reproduce their recorded output", () => {
  const names = Object.keys(GOLDEN);
  assert.equal(names.length, 49, "the golden set is the full captured fixture set");
  const failures = [];
  for (const name of names) {
    const fixture = GOLDEN[name];
    const ws = workspace();
    try {
      for (const [relPath, content] of Object.entries(fixture.setup)) writeFile(ws, relPath, content);
      const r = runShell(fixture.script, fixture.stdin, ws, fixture.env);
      const expected = norm(fill(fixture.stdout, ws));
      const actual = norm(r.stdout ?? "");
      if (actual !== expected) {
        failures.push(`${name} (${fixture.script})\n--- expected ---\n${expected}\n--- actual ---\n${actual}`);
      }
      // P2-4: the goldens now compare the process result too, not only stdout.
      if (r.status !== (fixture.status ?? 0)) failures.push(`${name}: exit ${r.status}, expected ${fixture.status ?? 0}`);
      const expectedErr = norm(fill(fixture.stderr ?? "", ws));
      if (norm(r.stderr ?? "") !== expectedErr) {
        failures.push(`${name}: stderr\n--- expected ---\n${expectedErr}\n--- actual ---\n${r.stderr}`);
      }
    } finally {
      ws.cleanup();
    }
  }
  assert.deepEqual(failures, [], failures.join("\n\n"));
});

test("CC cancel fixture: the cancel signal and the cancelled session are written", () => {
  const ws = workspace();
  try {
    for (const [relPath, content] of Object.entries(GOLDEN["kw-cancel-omb"].setup)) writeFile(ws, relPath, content);
    runShell(GOLDEN["kw-cancel-omb"].script, GOLDEN["kw-cancel-omb"].stdin, ws);
    const signal = readState(join(ws.ombHome, "projects", projectHash(ws.project), "cancel-signal.json"));
    assert.ok(signal, "cancel-signal.json is written");
    assert.ok(signal.expires_at, "the signal carries a 30 s TTL");
    const state = readState(stateRoot(ws));
    assert.equal(state.active, false, "the cancelled session is inactive");
    assert.equal(state.current_phase, "cancelled");
  } finally {
    ws.cleanup();
  }
});

test("CC bootstrap fixture: the session state is written", () => {
  const ws = workspace();
  try {
    runShell("keyword-detector.mjs", { prompt: "omb build me a REST API", cwd: ws.project }, ws);
    const state = readState(stateRoot(ws));
    assert.equal(state.mode, "mr.beads");
    assert.equal(state.active, true);
    assert.equal(state.current_phase, "bootstrap");
  } finally {
    ws.cleanup();
  }
});

test("CC resume fixture: a session ended by SessionEnd is restored on resume", () => {
  const ws = workspace();
  try {
    for (const [relPath, content] of Object.entries(GOLDEN["ss-resume-restores"].setup)) writeFile(ws, relPath, content);
    const file = join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "s1", "session.json");
    assert.equal(readState(file).active, false, "the fixture starts inactive");
    runShell("session-start.mjs", { cwd: ws.project, source: "resume", session_id: "s1" }, ws);
    const after = readState(file);
    assert.equal(after.active, true, "resume reactivates the Mr.Beads session");
    assert.ok(after.resumed_at, "the restore is stamped");
  } finally {
    ws.cleanup();
  }
});

test("CC skill-injector fixture: injected skills are recorded for session dedup", () => {
  const ws = workspace();
  try {
    for (const [relPath, content] of Object.entries(GOLDEN["si-project"].setup)) writeFile(ws, relPath, content);
    runShell(GOLDEN["si-project"].script, GOLDEN["si-project"].stdin, ws);
    const injected = readState(join(ws.ombHome, "projects", projectHash(ws.project), "injected-skills.json"));
    assert.deepEqual(injected.skills, ["auth-fix"], "the injected skill is remembered");
  } finally {
    ws.cleanup();
  }
});

// --- 3. pi workflow selection (C1) ------------------------------------------

test("pi keyword-detector: the root bootstraps the workflow at the identity's project root", async () => {
  const ws = workspace();
  const child = join(ws.project, "packages", "app");
  try {
    mkdirSync(child, { recursive: true });
    const out = await keywordDetector({ prompt: "omb build me a REST API", cwd: child, workflow: ROOT_WORKFLOW(ws) }, host(ws));
    const text = contextOf(out);
    assert.ok(text, "the root gets routing context");
    assert.match(text, /^\[oh-my-beads\] workflow: mr\.beads/, "pi context names the workflow");
    assert.match(text, /Skill: oh-my-beads:master/);
    assert.ok(!text.includes("Skill tool"), "no CC Skill-tool instruction on pi");
    assert.ok(!text.includes("You MUST invoke"), "no imperative invocation on pi");

    const state = readState(workflowState(ws));
    assert.equal(state.mode, "mr.beads", "the workflow state is bootstrapped");
    assert.equal(state.active, true);
    assert.equal(readState(stateRoot(ws)), null, "the project root keeps no second copy");

    // The selector is the identity's project root, not the caller's cwd.
    assert.ok(!existsSync(join(ws.ombHome, "projects", projectHash(child))), "the child cwd selects no second workflow");
  } finally {
    ws.cleanup();
  }
});

test("pi keyword-detector: a peer neither bootstraps nor cancels, and gets no context", async () => {
  const ws = workspace();
  try {
    const peerHost = host(ws);
    const routed = await keywordDetector({ prompt: "omb build me a REST API", workflow: PEER_WORKFLOW(ws) }, peerHost);
    assert.equal(contextOf(routed), null, "a peer prompt produces no context");
    assert.equal(readState(workflowState(ws)), null, "a peer never bootstraps the parent");

    const cancelled = await keywordDetector({ prompt: "cancel omb", workflow: PEER_WORKFLOW(ws) }, peerHost);
    assert.equal(contextOf(cancelled), null, "a peer cancel produces no context");
    assert.ok(!existsSync(join(workflowDir(ws), "cancel-signal.json")), "a peer writes no cancel signal");
    assert.equal(readState(workflowState(ws)), null);
  } finally {
    ws.cleanup();
  }
});

test("pi keyword-detector: a peer leaves an existing workflow untouched", async () => {
  const ws = workspace();
  try {
    await keywordDetector({ prompt: "omb build me a REST API", workflow: ROOT_WORKFLOW(ws) }, host(ws));
    const before = readFileSync(workflowState(ws), "utf8");
    await keywordDetector({ prompt: "cancel omb", workflow: PEER_WORKFLOW(ws) }, host(ws));
    assert.equal(readFileSync(workflowState(ws), "utf8"), before, "the parent state is byte-identical after a peer cancel");
  } finally {
    ws.cleanup();
  }
});

test("pi cores share one workflow selector: what the keyword bootstrap writes is the session SessionStart reads", async () => {
  const ws = workspace();
  try {
    await keywordDetector({ prompt: "omb build me a REST API", workflow: ROOT_WORKFLOW(ws) }, host(ws));
    const out = await sessionStart({ source: "startup", workflow: ROOT_WORKFLOW(ws) }, host(ws));
    const text = contextOf(out);
    assert.match(text, /Active: Mr\.Beads \[bootstrap\]/, "SessionStart sees the bootstrapped session");
    assert.ok(text.includes(join("sessions", "root-session")), "both cores select the workflow session dir");
    assert.ok(!text.includes("INACTIVE"), "the workflow is active, not an inactive leftover");
  } finally {
    ws.cleanup();
  }
});

test("pi project memory stays project-wide: a directive is saved at the project root, not the workflow session", async () => {
  const ws = workspace();
  try {
    await keywordDetector({ prompt: "omb please always use pnpm", workflow: ROOT_WORKFLOW(ws) }, host(ws));
    const memory = readState(join(ws.ombHome, "projects", projectHash(ws.project), "project-memory.json"));
    assert.equal(memory.userDirectives.length, 1, "the directive is recorded");
    assert.match(memory.userDirectives[0].directive, /always use pnpm/);
    assert.ok(!existsSync(join(workflowDir(ws), "project-memory.json")), "project memory is not per workflow session");
  } finally {
    ws.cleanup();
  }
});

test("pi keyword-detector: the root cancel still clears the workflow", async () => {
  const ws = workspace();
  try {
    await keywordDetector({ prompt: "omb build me a REST API", workflow: ROOT_WORKFLOW(ws) }, host(ws));
    const out = await keywordDetector({ prompt: "cancel omb", workflow: ROOT_WORKFLOW(ws) }, host(ws));
    assert.match(contextOf(out), /^\[oh-my-beads\] workflow: cancel/, "pi cancel is context");
    assert.ok(existsSync(join(workflowDir(ws), "cancel-signal.json")), "the root writes the cancel signal");
    assert.equal(readState(workflowState(ws)).current_phase, "cancelled");
  } finally {
    ws.cleanup();
  }
});

test("pi keyword-detector: an unwired skill is a capability diagnostic, not a CC invocation", async () => {
  const ws = workspace();
  try {
    const out = await keywordDetector({ prompt: "setup omb", workflow: ROOT_WORKFLOW(ws) }, host(ws));
    const text = contextOf(out);
    assert.match(text, /No pi workflow for 'setup' yet/);
    assert.ok(!text.includes("Skill tool"));
  } finally {
    ws.cleanup();
  }
});

test("pi session-start: the root restores its workflow session, a peer restores nothing", async () => {
  const ws = workspace();
  try {
    const file = join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "root-session", "session.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({
      mode: "mr.beads",
      active: false,
      current_phase: "phase_5_execution",
      deactivated_reason: "session_ended",
      started_at: new Date().toISOString(),
    }));

    const peerOut = await sessionStart({ source: "resume", workflow: PEER_WORKFLOW(ws) }, host(ws));
    assert.equal(contextOf(peerOut), null, "a peer session start emits no banner");
    assert.equal(readState(file).active, false, "a peer restores no parent workflow");

    const rootOut = await sessionStart({ source: "resume", workflow: ROOT_WORKFLOW(ws) }, host(ws));
    assert.match(contextOf(rootOut), /restored after session end/, "the root resumes the workflow");
    assert.equal(readState(file).active, true, "the root restores the workflow session");
  } finally {
    ws.cleanup();
  }
});

test("pi session-start: the workflow project is selected, the caller's own cwd never is", async () => {
  const ws = workspace();
  const child = join(ws.project, "packages", "app");
  try {
    mkdirSync(child, { recursive: true });

    // A peer selects nothing at all: no session dir, no store, no context.
    const peer = await sessionStart({ source: "startup", cwd: child, workflow: PEER_WORKFLOW(ws) }, host(ws, { projectDir: child }));
    assert.equal(contextOf(peer), null, "a peer session start prints nothing");
    assert.ok(!existsSync(join(ws.ombHome, "projects")), "a peer creates no workflow state");

    // The root started from the same child cwd still selects the workflow checkout.
    const root = await sessionStart({ source: "startup", cwd: child, workflow: ROOT_WORKFLOW(ws) }, host(ws, { projectDir: child }));
    assert.ok(contextOf(root).includes(join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "root-session")),
      "the workflow checkout and workflow session are selected");
    assert.ok(!existsSync(join(ws.ombHome, "projects", projectHash(child))), "no state for the caller's own cwd");
  } finally {
    ws.cleanup();
  }
});

test("pi state is isolated across two explicit workflow selectors", async () => {
  const a = workspace();
  const b = workspace();
  try {
    const hostA = host(a);
    const hostB = host(b);

    await keywordDetector({ prompt: "omb build me a REST API", workflow: ROOT_WORKFLOW(a) }, hostA);
    await keywordDetector({ prompt: "mr.fast fix the login validation bug", workflow: ROOT_WORKFLOW(b, { projectRoot: b.project, workflowId: "root-b", localSessionId: "root-b" }) }, hostB);

    const stateA = join(a.ombHome, "projects", projectHash(a.project), "sessions", "root-session", "session.json");
    const stateB = join(b.ombHome, "projects", projectHash(b.project), "sessions", "root-b", "session.json");
    assert.equal(readState(stateA).mode, "mr.beads", "workflow A bootstrapped Mr.Beads");
    assert.equal(readState(stateB).mode, "mr.fast", "workflow B bootstrapped Mr.Fast");
    assert.ok(!existsSync(join(a.ombHome, "projects", projectHash(b.project))), "workflow B writes nothing into A's store");
    assert.ok(!existsSync(join(b.ombHome, "projects", projectHash(a.project))), "workflow A writes nothing into B's store");

    // A root in B leaves A's state byte-identical.
    const beforeA = readFileSync(stateA, "utf8");
    await keywordDetector({ prompt: "cancel omb", workflow: ROOT_WORKFLOW(b, { projectRoot: b.project, workflowId: "root-b", localSessionId: "root-b" }) }, hostB);
    assert.equal(readFileSync(stateA, "utf8"), beforeA, "the workflow selector isolates A from B");
  } finally {
    a.cleanup();
    b.cleanup();
  }
});

test("pi skill-injector: the same project selector, and context instead of a print", async () => {
  const ws = workspace();
  const child = join(ws.project, "packages", "app");
  try {
    const skill = join(ws.project, ".oh-my-beads", "skills", "auth-fix.md");
    mkdirSync(dirname(skill), { recursive: true });
    writeFileSync(skill, [
      "---", "name: auth-fix", "description: Auth fix pattern",
      "triggers:", "  - \"auth\"", "source: learned", "tags:", "  - auth", "---", "",
      "# Auth fix", "Use the validateToken helper.", "",
    ].join("\n"));
    mkdirSync(child, { recursive: true });

    const out = await skillInjector({ prompt: "fix the auth bug", cwd: child, workflow: ROOT_WORKFLOW(ws) }, host(ws, { projectDir: child }));
    const text = contextOf(out);
    assert.match(text, /Injected 1 learned skill\(s\): auth-fix/, "the workflow's learned skill is injected");
    assert.ok(!text.includes("Skill tool"), "no CC instruction in pi context");

    // P2-2: the dedup state is the workflow's, not the checkout's.
    const injected = readState(join(workflowDir(ws), "injected-skills.json"));
    assert.deepEqual(injected.skills, ["auth-fix"], "dedup state lands in the workflow's store");
    assert.ok(!existsSync(join(ws.ombHome, "projects", projectHash(ws.project), "injected-skills.json")),
      "no checkout-level dedup file for a pi workflow");
    assert.ok(!existsSync(join(ws.ombHome, "projects", projectHash(child))), "the child cwd selects no store");
  } finally {
    ws.cleanup();
  }
});

// --- P2-4: the CC boundary keeps its old payload, cwd and error semantics ---
test("CC parity: a JSON null SessionStart exits 1 and prints nothing", () => {
  const ws = workspace();
  try {
    const r = runShell("session-start.mjs", "null", ws);
    assert.equal(r.status, 1, "the old wrapper exited 1 on a null payload");
    assert.equal(r.stdout ?? "", "", "and printed no hook output");
  } finally {
    ws.cleanup();
  }
});
test("CC parity: no payload cwd means the shell cwd, never CLAUDE_PROJECT_DIR", () => {
  const ws = workspace();
  try {
    writeFileSync(join(ws.project, "AGENTS.md"), "# project rules\n");
    const decoy = join(ws.root, "decoy");
    mkdirSync(decoy, { recursive: true });
    const r = runShell("session-start.mjs", { source: "startup" }, ws, { CLAUDE_PROJECT_DIR: decoy });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Orchestration rules: see AGENTS\.md/, "the shell cwd's project is the context");
    assert.ok(!existsSync(join(decoy, ".oh-my-beads")), "the env directory is never initialized");
  } finally {
    ws.cleanup();
  }
});
test("CC parity: keyword-detector selects the shell cwd, not the payload cwd", () => {
  const ws = workspace();
  try {
    const decoy = join(ws.root, "decoy");
    mkdirSync(decoy, { recursive: true });
    const r = runShell("keyword-detector.mjs", { prompt: "cancel omb", cwd: decoy }, ws);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(readState(join(ws.ombHome, "projects", projectHash(ws.project), "cancel-signal.json")),
      "the cancel signal landed in the process cwd's store");
    assert.ok(!existsSync(join(ws.ombHome, "projects", projectHash(decoy))), "the payload cwd selects no store");
  } finally {
    ws.cleanup();
  }
});

// --- AUD-01: Unified CC session store & MODE CONFLICT / cancel / resume ------

test("AUD-01: omb with session_id writes sessions/<id>/session.json visible to session-start and statusline", () => {
  const ws = workspace();
  try {
    const kw = runShell("keyword-detector.mjs", { prompt: "omb build x", cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(kw.status, 0, kw.stderr);
    const sessionPath = join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "s1", "session.json");
    const state = readState(sessionPath);
    assert.ok(state, "sessions/s1/session.json is written");
    assert.equal(state.active, true);
    assert.equal(state.mode, "mr.beads");
    assert.equal(readState(stateRoot(ws)), null, "project root has no split-brain copy");

    const ss = runShell("session-start.mjs", { cwd: ws.project, source: "startup", session_id: "s1" }, ws);
    assert.equal(ss.status, 0, ss.stderr);
    assert.match(ss.stdout, /Active: Mr\.Beads \[bootstrap\]/, "session-start sees the session");

    const sl = runShell("statusline.mjs", { cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(sl.status, 0, sl.stderr);
    assert.match(sl.stdout, /Mr\.Beads/, "statusline reads sessions/s1/session.json");
  } finally {
    ws.cleanup();
  }
});

test("AUD-01: state-bridge write --active false mirror-deactivates project root and unblocks mr.fast", () => {
  const ws = workspace();
  try {
    const projRoot = join(ws.ombHome, "projects", projectHash(ws.project));
    const s1Path = join(projRoot, "sessions", "s1", "session.json");
    const rootPath = join(projRoot, "session.json");
    const activeBeads = JSON.stringify({ active: true, mode: "mr.beads", current_phase: "phase_7_summary", started_at: new Date().toISOString() });
    mkdirSync(dirname(s1Path), { recursive: true });
    writeFileSync(s1Path, activeBeads);
    writeFileSync(rootPath, activeBeads);

    const bridge = spawnSync(
      process.execPath,
      [join(SCRIPTS, "state-tools", "state-bridge.cjs"), "write", "--active", "false", "--phase", "complete", "--session-id", "s1"],
      { encoding: "utf8", cwd: ws.project, env: { ...process.env, OMB_HOME: ws.ombHome } },
    );
    assert.equal(bridge.status, 0, bridge.stderr);
    assert.equal(readState(s1Path).active, false, "sessions/s1/session.json deactivated");
    assert.equal(readState(rootPath).active, false, "project-root session.json mirror-deactivated");

    const fast = runShell("keyword-detector.mjs", { prompt: "mr.fast fix y", cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(fast.status, 0, fast.stderr);
    assert.ok(!fast.stdout.includes("[MODE CONFLICT]"), "no MODE CONFLICT after Phase 7 completion");
    assert.match(fast.stdout, /MAGIC KEYWORD: mr-fast/);
  } finally {
    ws.cleanup();
  }
});

test("AUD-01: stale (>2h) or terminal-phase sessions do not trigger MODE CONFLICT", () => {
  const ws = workspace();
  try {
    const s1Path = join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "s1", "session.json");
    mkdirSync(dirname(s1Path), { recursive: true });

    // Stale: last_checked_at 3 hours ago
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    writeFileSync(s1Path, JSON.stringify({
      active: true, mode: "mr.beads", current_phase: "phase_5_execution",
      started_at: threeHoursAgo, last_checked_at: threeHoursAgo,
    }));
    const staleRes = runShell("keyword-detector.mjs", { prompt: "mr.fast fix y", cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(staleRes.status, 0, staleRes.stderr);
    assert.ok(!staleRes.stdout.includes("[MODE CONFLICT]"), "stale session does not block mr.fast");
    assert.match(staleRes.stdout, /MAGIC KEYWORD: mr-fast/);

    // Terminal phase: active: true but current_phase: "complete"
    const now = new Date().toISOString();
    writeFileSync(s1Path, JSON.stringify({
      active: true, mode: "mr.beads", current_phase: "complete",
      started_at: now, last_checked_at: now,
    }));
    const termRes = runShell("keyword-detector.mjs", { prompt: "mr.fast fix z", cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(termRes.status, 0, termRes.stderr);
    assert.ok(!termRes.stdout.includes("[MODE CONFLICT]"), "terminal-phase session does not block mr.fast");
    assert.match(termRes.stdout, /MAGIC KEYWORD: mr-fast/);
  } finally {
    ws.cleanup();
  }
});

test("AUD-01: bare mr.fast on an active Mr.Fast session preserves phase, failure_count, and feature_slug", () => {
  const ws = workspace();
  try {
    const s1Path = join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "s1", "session.json");
    mkdirSync(dirname(s1Path), { recursive: true });
    const now = new Date().toISOString();
    writeFileSync(s1Path, JSON.stringify({
      active: true, mode: "mr.fast", current_phase: "fast_execution",
      failure_count: 2, feature_slug: "fix-login", started_at: now, last_checked_at: now,
    }));

    const r = runShell("keyword-detector.mjs", { prompt: "mr.fast", cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Skill: oh-my-beads:mr-fast/, "resumes mr-fast from fast_execution");
    const after = readState(s1Path);
    assert.equal(after.current_phase, "fast_execution", "current_phase preserved");
    assert.equal(after.failure_count, 2, "failure_count preserved");
    assert.equal(after.feature_slug, "fix-login", "feature_slug preserved");
  } finally {
    ws.cleanup();
  }
});

test("AUD-01: cancel omb with session_id deactivates both session and project root and writes session cancel-signal", () => {
  const ws = workspace();
  try {
    const projRoot = join(ws.ombHome, "projects", projectHash(ws.project));
    const s1Dir = join(projRoot, "sessions", "s1");
    const s1Path = join(s1Dir, "session.json");
    const rootPath = join(projRoot, "session.json");
    const activeBeads = JSON.stringify({ active: true, mode: "mr.beads", current_phase: "phase_5_execution", started_at: new Date().toISOString() });
    mkdirSync(s1Dir, { recursive: true });
    writeFileSync(s1Path, activeBeads);
    writeFileSync(rootPath, activeBeads);

    const r = runShell("keyword-detector.mjs", { prompt: "cancel omb", cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readState(s1Path).active, false, "sessions/s1/session.json deactivated");
    assert.equal(readState(rootPath).active, false, "project-root session.json deactivated");
    assert.ok(readState(join(s1Dir, "cancel-signal.json"))?.expires_at, "sessions/s1/cancel-signal.json written");
  } finally {
    ws.cleanup();
  }
});

test("AUD-01: skill-injector and session-end share sessions/<id>/injected-skills.json and session-end mirror-deactivates root", () => {
  const ws = workspace();
  try {
    const skill = join(ws.project, ".oh-my-beads", "skills", "auth-fix.md");
    mkdirSync(dirname(skill), { recursive: true });
    writeFileSync(skill, "---\nname: auth-fix\ndescription: Auth tip\ntriggers:\n  - auth\n---\nCheck expiry.\n");

    const projRoot = join(ws.ombHome, "projects", projectHash(ws.project));
    const s1Dir = join(projRoot, "sessions", "s1");
    mkdirSync(s1Dir, { recursive: true });
    const activeBeads = JSON.stringify({ active: true, mode: "mr.beads", current_phase: "phase_2_planning", started_at: new Date().toISOString() });
    writeFileSync(join(s1Dir, "session.json"), activeBeads);
    writeFileSync(join(projRoot, "session.json"), activeBeads);

    const inj = runShell("skill-injector.mjs", { prompt: "fix auth bug", cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(inj.status, 0, inj.stderr);
    const injFile = join(s1Dir, "injected-skills.json");
    assert.deepEqual(readState(injFile)?.skills, ["auth-fix"], "skill-injector writes sessions/s1/injected-skills.json");

    const end = runShell("session-end.mjs", { cwd: ws.project, session_id: "s1" }, ws);
    assert.equal(end.status, 0, end.stderr);
    assert.equal(readState(injFile)?.reason, "session_end", "session-end clears the same injected-skills.json");
    assert.equal(readState(join(s1Dir, "session.json")).active, false, "sessions/s1/session.json deactivated");
    assert.equal(readState(join(projRoot, "session.json")).active, false, "project-root session.json mirror-deactivated");
  } finally {
    ws.cleanup();
  }
});

test("AUD-03: mr.fast Turbo and Standard both route to oh-my-beads:mr-fast with Intent", () => {
  const ws = workspace();
  try {
    const turbo = runShell("keyword-detector.mjs", { prompt: "mr.fast remove console.log in auth.ts:42", cwd: ws.project, session_id: "s-turbo" }, ws);
    assert.equal(turbo.status, 0, turbo.stderr);
    assert.match(turbo.stdout, /Skill: oh-my-beads:mr-fast/, "turbo routes to oh-my-beads:mr-fast");
    assert.match(turbo.stdout, /Intent: turbo/, "turbo passes Intent: turbo");
    assert.ok(!turbo.stdout.includes("oh-my-beads:executor"), "turbo never routes to non-existent executor skill");

    const std = runShell("keyword-detector.mjs", { prompt: "mr.fast fix the login validation bug", cwd: ws.project, session_id: "s-std" }, ws);
    assert.equal(std.status, 0, std.stderr);
    assert.match(std.stdout, /Skill: oh-my-beads:mr-fast/, "standard routes to oh-my-beads:mr-fast");
    assert.match(std.stdout, /Intent: standard/, "standard passes Intent: standard");
    assert.ok(!std.stdout.includes("oh-my-beads:fast-scout"), "standard never routes directly to read-only fast-scout skill");
  } finally {
    ws.cleanup();
  }
});

test("AUD-03: SessionStart emits OMB-STATE for active mr.fast and lists cancel mrfast without mr.fast restart", () => {
  const ws = workspace();
  try {
    const s1Dir = join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "s-fast");
    mkdirSync(s1Dir, { recursive: true });
    writeFileSync(join(s1Dir, "session.json"), JSON.stringify({
      active: true, mode: "mr.fast", current_phase: "fast_scout",
      started_at: new Date().toISOString(),
    }));
    const r = runShell("session-start.mjs", { cwd: ws.project, source: "startup", session_id: "s-fast" }, ws);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes(`OMB-STATE: session_id=s-fast dir=${s1Dir}`), "emits OMB-STATE for active mr.fast session");
    assert.ok(r.stdout.includes("cancel mrfast"), "lists cancel mrfast option");
    assert.ok(!r.stdout.includes("mr.fast restart"), "does not advertise unimplemented mr.fast restart");
  } finally {
    ws.cleanup();
  }
});

test("AUD-03: SessionEnd during fast_scout preserves active: true", () => {
  const ws = workspace();
  try {
    const s1Dir = join(ws.ombHome, "projects", projectHash(ws.project), "sessions", "s-scout");
    const s1Path = join(s1Dir, "session.json");
    mkdirSync(s1Dir, { recursive: true });
    writeFileSync(s1Path, JSON.stringify({
      active: true, mode: "mr.fast", current_phase: "fast_scout",
      started_at: new Date().toISOString(),
    }));
    const r = runShell("session-end.mjs", { cwd: ws.project, session_id: "s-scout" }, ws);
    assert.equal(r.status, 0, r.stderr);
    const after = readState(s1Path);
    assert.equal(after.active, true, "fast_scout stays active across SessionEnd");
    assert.ok(after.session_ended_at, "records session_ended_at");
  } finally {
    ws.cleanup();
  }
});

test("OPT-06: getModelForRole 4-tier precedence and profile routing (balanced / max / economy)", () => {
  const ws = workspace();
  try {
    const h = host(ws);
    // Default (no config.json) -> balanced
    assert.equal(DEFAULT_PROFILE, "balanced");
    assert.equal(DEFAULT_MODELS, MODEL_PROFILES.balanced);
    assert.equal(loadConfig(h).profile, "balanced");
    assert.equal(getModelForRole("master", h), "sonnet");
    assert.equal(getModelForRole("fast-scout", h), "haiku");
    assert.equal(getModelForRole("architect", { host: h, mode: "planning" }), "opus");
    assert.equal(getModelForRole("architect", { host: h, mode: "planning-revision" }), "opus");
    assert.equal(getModelForRole("architect", { host: h, mode: "decomposition" }), "sonnet");
    assert.equal(getModelForRole("architect", { host: h, mode: "testcases" }), "sonnet");
    assert.equal(getModelForRole("architect", { host: h, mode: "lite" }), "sonnet");
    assert.equal(getModelForRole("code-reviewer", { host: h, risk: "R3" }), "opus");
    assert.equal(getModelForRole("code-reviewer", { host: h, risk: "R2" }), "sonnet");
    assert.equal(getModelForRole("executor", { host: h, mode: "trivial" }), "haiku");
    assert.equal(getModelForRole("executor", { host: h, mode: "standard" }), "sonnet");
    assert.equal(getModelForRole("unknown-role", { host: h }), "sonnet");

    // Tier 1 explicit override beats Tier 2 mode rule
    writeFileSync(join(ws.ombHome, "config.json"), JSON.stringify({ models: { architect: "opus" } }));
    assert.equal(getModelForRole("architect", { host: h, mode: "decomposition" }), "opus");

    // profile: "max" -> opus on master/scout/architect/code-reviewer/supervisor, no downgrades
    writeFileSync(join(ws.ombHome, "config.json"), JSON.stringify({ profile: "max" }));
    assert.equal(getModelForRole("master", { host: h }), "opus");
    assert.equal(getModelForRole("supervisor", { host: h }), "opus");
    assert.equal(getModelForRole("architect", { host: h, mode: "decomposition" }), "opus");
    assert.equal(getModelForRole("code-reviewer", { host: h, risk: "R2" }), "opus");
    assert.equal(getModelForRole("executor", { host: h, mode: "trivial" }), "sonnet");

    // profile: "economy" -> no opus escalations, trivial executor -> haiku
    writeFileSync(join(ws.ombHome, "config.json"), JSON.stringify({ profile: "economy" }));
    assert.equal(getModelForRole("architect", { host: h, mode: "planning" }), "sonnet");
    assert.equal(getModelForRole("code-reviewer", { host: h, risk: "R3" }), "sonnet");
    assert.equal(getModelForRole("executor", { host: h, mode: "trivial" }), "haiku");

    // Invalid profile falls back to balanced
    writeFileSync(join(ws.ombHome, "config.json"), JSON.stringify({ profile: "bogus" }));
    assert.equal(loadConfig(h).profile, "balanced");
  } finally {
    ws.cleanup();
  }
});

test("OPT-06: keyword-detector and session-start model config banners are silent on balanced default and show non-default profiles", () => {
  const ws = workspace();
  try {
    // Default balanced with no overrides -> silent in both hooks
    const kdDefault = runShell("keyword-detector.mjs", { prompt: "omb build feature", cwd: ws.project }, ws);
    assert.equal(kdDefault.status, 0, kdDefault.stderr);
    assert.ok(!kdDefault.stdout.includes("Model Configuration"), "keyword-detector silent on default balanced");

    const ssDefault = runShell("session-start.mjs", { cwd: ws.project, source: "startup" }, ws);
    assert.equal(ssDefault.status, 0, ssDefault.stderr);
    assert.ok(!ssDefault.stdout.includes("[Model Config]"), "session-start silent on default balanced");

    // Non-default profile with an override differing from that profile
    writeFileSync(join(ws.ombHome, "config.json"), JSON.stringify({ profile: "max", models: { worker: "opus" } }));
    const kdMax = runShell("keyword-detector.mjs", { prompt: "omb build feature", cwd: ws.project }, ws);
    assert.equal(kdMax.status, 0, kdMax.stderr);
    assert.match(kdMax.stdout, /Profile: max/);
    assert.match(kdMax.stdout, /worker: opus/);
    assert.ok(!kdMax.stdout.includes("master: opus"), "does not list roles matching max profile default");

    const ssMax = runShell("session-start.mjs", { cwd: ws.project, source: "startup" }, ws);
    assert.equal(ssMax.status, 0, ssMax.stderr);
    assert.match(ssMax.stdout, /\[Model Config\] Profile: max \| Custom model overrides active: worker=opus/);
  } finally {
    ws.cleanup();
  }
});
