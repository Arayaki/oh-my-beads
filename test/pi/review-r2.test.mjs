/**
 * pi port P1a re-review, round 2 — one test per finding of
 * `.oh-my-beads/history/pi-port/review-p1a-r2.md`, plus the P2-4 stderr gap of
 * round 1. Every test here fails without the round-2 fix it names.
 *
 *   R2-P1-1  a cancelled exec resolves only after the group escalation
 *   R2-P1-2  Stop and the two tracking cores take the workflow selector on pi
 *   R2-P1-3  the CC prompt hooks keep their own (project-level) state location
 *   R2-P2-1  a fresh pi root really bootstraps through handle()
 *   R2-P2-2  the pi Git budget is the remaining budget, with evidence
 *   R2-P2-3  loadConfig() honours an injected home
 *   P2-4     a JSON null SessionStart keeps the old CC stderr
 *
 *   node --test test/pi/review-r2.test.mjs
 *   npm run test:pi
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { abortableExec, piHost } from "../../scripts/core/host.mjs";
import { loadConfig } from "../../scripts/config.mjs";
import { computeCandidate, blankReview, evaluateDoneGate, updateReview } from "../../scripts/review-state.mjs";
import { projectHash } from "../../scripts/state-tools/resolve-state-dir.mjs";
import { handle as sessionStart } from "../../scripts/core/session-start.mjs";
import { handle as sessionEnd } from "../../scripts/core/session-end.mjs";
import { handle as preCompact } from "../../scripts/core/pre-compact.mjs";
import { handle as keywordDetector } from "../../scripts/core/keyword-detector.mjs";
import { handle as skillInjector } from "../../scripts/core/skill-injector.mjs";
import { handle as stopHook, stopDecision } from "../../scripts/core/persistent-mode.mjs";
import { handle as subagentTracker } from "../../scripts/core/subagent-tracker.mjs";
import { handle as postToolFailure } from "../../scripts/core/post-tool-use-failure.mjs";

const REPO = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const SCRIPTS = join(REPO, "scripts");

// --- harness -----------------------------------------------------------------

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-pi-r2-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readState = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};

const projectRoot = (ws) => join(ws.ombHome, "projects", projectHash(ws.project));
const workflowDir = (ws, id = "root-session") => join(projectRoot(ws), "sessions", id);

/** A pi host rooted in `ws` with a frozen clock and quiet probes. */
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

const ROOT_WORKFLOW = (ws) => ({
  projectRoot: ws.project, workflowId: "root-session", role: "master",
  rootEpoch: "epoch-1", localSessionId: "root-session",
});

const PEER_WORKFLOW = (ws) => ({
  projectRoot: ws.project, workflowId: "root-session", role: "worker",
  rootEpoch: "epoch-1", peerId: "peer-1", runId: "run-1", index: 1, generation: 1,
  localSessionId: "peer-session", localCwd: join(ws.project, "nested"),
});

const contextOf = (out) => out?.hookSpecificOutput?.additionalContext ?? null;

// --- R2-P1-1 -----------------------------------------------------------------

/** A ChildProcess stand-in whose TERM reaps the leader at once (a real tree does not). */
function fakeLeader() {
  const child = new EventEmitter();
  // A pid that cannot exist keeps `process.kill(-pid)` at ESRCH, so the test never
  // signals a real process group; the fake `kill` is the only signal path.
  child.pid = 2147483647;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end() {} };
  child.kills = [];
  child.kill = (sig) => {
    child.kills.push(sig);
    // The leader dies on TERM: `exit` + `close` arrive before the grace expires.
    if (sig === "SIGTERM") {
      setImmediate(() => { child.emit("exit", null, sig); child.emit("close", null, sig); });
    }
    return true;
  };
  return child;
}

test("R2-P1-1: a cancelled exec waits for the group escalation before it resolves", async () => {
  const child = fakeLeader();
  const ac = new AbortController();
  const exec = abortableExec("fake-git", ["-C", "."], {
    spawn: () => child,
    signal: ac.signal,
    killGraceMs: 120,
    drainMs: 5,
  });
  let settled = false;
  exec.then(() => { settled = true; });
  ac.abort();
  // The leader is already reaped by TERM, but KILL has not been sent yet.
  await sleep(40);
  assert.equal(settled, false, "the call must not resolve while the escalation is still pending");
  const result = await exec;
  assert.deepEqual(child.kills, ["SIGTERM", "SIGKILL"], "the group gets TERM and then KILL before the result");
  assert.equal(result.aborted, true);
  assert.equal(settled, true);
});

// --- R2-P1-2 -----------------------------------------------------------------

test("R2-P1-2: pi Stop selects the workflow, and only a bound root may be asked to continue", async () => {
  const ws = workspace();
  try {
    const h = host(ws);
    const checkedAt = new Date(1700000000000).toISOString();
    writeJson(join(workflowDir(ws), "session.json"), {
      active: true, current_phase: "phase_5_execution", mode: "mr.beads", reinforcement_count: 1,
      started_at: checkedAt, last_checked_at: checkedAt,
    });
    // A different description's state, on the payload's own session id: the old
    // `resolveStateDir()` path read and rewrote this one.
    writeJson(join(workflowDir(ws, "someone-else"), "session.json"), {
      active: true, current_phase: "phase_5_execution", mode: "mr.beads", reinforcement_count: 9,
      started_at: checkedAt, last_checked_at: checkedAt,
    });

    const rootOut = await stopHook({ cwd: ws.project, session_id: "root-session", workflow: ROOT_WORKFLOW(ws) }, h);
    assert.equal(rootOut.decision, "block", "the bound root is asked to continue");

    const victimBefore = readState(join(workflowDir(ws, "someone-else"), "session.json"));
    const peer = stopDecision({ cwd: ws.project, session_id: "someone-else", workflow: PEER_WORKFLOW(ws) }, h);
    assert.equal(peer.action, "allow", "a peer is never asked to continue its root's workflow");
    assert.equal(peer.code, "not_the_workflow_root");
    assert.equal(peer.nextState, null, "and nothing is written");
    assert.deepEqual(readState(join(workflowDir(ws, "someone-else"), "session.json")), victimBefore,
      "another session's state is untouched");

    const unboundBefore = readState(join(workflowDir(ws, "someone-else"), "session.json"));
    const unbound = stopDecision({ cwd: ws.project, session_id: "fresh-own-session" }, host(ws));
    assert.equal(unbound.action, "allow", "an unbound root is allowed to stop");
    assert.equal(unbound.code, "not_the_workflow_root", "unbound selection never reads a workflow state file");
    assert.equal(unbound.stateFile, null);
    assert.deepEqual(readState(join(workflowDir(ws, "someone-else"), "session.json")), unboundBefore,
      "and no other session is read either");
  } finally {
    ws.cleanup();
  }
});

test("R2-P1-2: the pi Stop never reads the legacy checkout store", async () => {
  const ws = workspace();
  try {
    // The pre-port location, written by an old install in the same checkout.
    writeJson(join(ws.project, ".oh-my-beads", "state", "session.json"), {
      active: true, current_phase: "phase_5_execution", mode: "mr.beads",
    });
    const decided = stopDecision({ cwd: ws.project, workflow: ROOT_WORKFLOW(ws) }, host(ws));
    assert.equal(decided.action, "allow", "pi state comes from the workflow, not the checkout legacy path");
    assert.equal(decided.code, "no_active_session");
  } finally {
    ws.cleanup();
  }
});

test("R2-P1-2: the tracking cores attribute a peer to the workflow, not to its own session", async () => {
  const ws = workspace();
  try {
    const h = host(ws);
    await subagentTracker({ agent_id: "peer-1", agent_type: "oh-my-beads:worker", cwd: ws.project, workflow: PEER_WORKFLOW(ws) }, h);
    const tracked = readState(join(workflowDir(ws), "subagent-tracking.json"));
    assert.ok(Array.isArray(tracked?.agents) && tracked.agents.length === 1, "the entry is in the workflow's store");
    assert.equal(tracked.agents[0].id, "peer-1");
    assert.ok(!existsSync(join(workflowDir(ws, "peer-session"))), "nothing lands in the peer's own physical session");

    await postToolFailure({ tool_name: "Bash", error: "exit 1", cwd: ws.project, workflow: PEER_WORKFLOW(ws) }, h);
    assert.ok(existsSync(join(workflowDir(ws), "last-tool-error.json")), "the retry state is the workflow's");
    assert.ok(!existsSync(join(workflowDir(ws, "peer-session"), "last-tool-error.json")),
      "and not the peer's own session");

    // A pi child has no workflow at all: nothing is recorded anywhere.
    const child = host(ws, { env: { OMB_HOME: ws.ombHome, PI_SUBAGENT_CHILD: "1" } });
    const ghostTrack = await subagentTracker({ agent_id: "ghost", session_id: "ghost-session", cwd: ws.project }, child);
    assert.equal(contextOf(ghostTrack), null, "a child records nothing");
    assert.ok(!existsSync(join(workflowDir(ws, "ghost-session"))), "and no store is created for it");
    const ghostFailure = await postToolFailure(
      { tool_name: "Bash", error: "exit 1", session_id: "ghost-session", cwd: ws.project }, child);
    assert.equal(contextOf(ghostFailure), null);
    assert.ok(!existsSync(join(workflowDir(ws, "ghost-session"), "last-tool-error.json")));
  } finally {
    ws.cleanup();
  }
});

// --- R2-P1-3 -----------------------------------------------------------------

function runShell(script, stdin, ws, env = {}) {
  return spawnSync(process.execPath, [join(SCRIPTS, script)], {
    input: typeof stdin === "string" ? stdin : JSON.stringify(stdin),
    encoding: "utf8",
    timeout: 20000,
    cwd: ws.project,
    env: { ...process.env, OMB_HOME: ws.ombHome, OMB_QUIET: "", ...env },
  });
}

function learnedSkill(ws) {
  const file = join(ws.project, ".oh-my-beads", "skills", "auth-fix.md");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, [
    "---", "name: auth-fix", "description: Auth fix pattern",
    "triggers:", "  - \"auth\"", "source: learned", "tags:", "  - auth", "---", "",
    "# Auth fix", "Use the validateToken helper.", "",
  ].join("\n"));
}

test("AUD-01 (supersedes R2-P1-3): CC prompt hooks use sessions/<id> when session_id is present and fall back to project root when absent", () => {
  const ws = workspace();
  try {
    learnedSkill(ws);
    const cancel = runShell("keyword-detector.mjs", { prompt: "cancel omb", session_id: "s1" }, ws);
    assert.equal(cancel.status, 0, cancel.stderr);
    assert.ok(existsSync(join(workflowDir(ws, "s1"), "cancel-signal.json")),
      "the cancel signal lands in sessions/<session_id> when session_id is supplied");
    assert.ok(!existsSync(join(projectRoot(ws), "cancel-signal.json")),
      "and not in the project root when session_id is supplied");

    const inject = runShell("skill-injector.mjs", { prompt: "fix the auth bug", session_id: "s1" }, ws);
    assert.equal(inject.status, 0, inject.stderr);
    assert.ok(existsSync(join(workflowDir(ws, "s1"), "injected-skills.json")),
      "the skill dedup file lands in sessions/<session_id> when session_id is supplied");
    assert.ok(!existsSync(join(projectRoot(ws), "injected-skills.json")),
      "and not in the project root when session_id is supplied");

    const cancelNoSid = runShell("keyword-detector.mjs", { prompt: "cancel omb" }, ws);
    assert.equal(cancelNoSid.status, 0, cancelNoSid.stderr);
    assert.ok(existsSync(join(projectRoot(ws), "cancel-signal.json")),
      "without session_id, cancel-signal.json falls back to project root");

    const injectNoSid = runShell("skill-injector.mjs", { prompt: "fix the auth bug" }, ws);
    assert.equal(injectNoSid.status, 0, injectNoSid.stderr);
    assert.ok(existsSync(join(projectRoot(ws), "injected-skills.json")),
      "without session_id, injected-skills.json falls back to project root");
  } finally {
    ws.cleanup();
  }
});

test("R2-P1-3: CC SessionStart still reads the session-scoped store (unchanged)", () => {
  const ws = workspace();
  try {
    writeJson(join(workflowDir(ws, "s1"), "session.json"), {
      active: true, current_phase: "phase_5_execution", mode: "mr.beads",
    });
    const r = runShell("session-start.mjs", { source: "startup", session_id: "s1" }, ws);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /OMB-STATE: session_id=s1 /, r.stdout);
    assert.ok(r.stdout.includes(join(workflowDir(ws, "s1"))), `the session dir is reported: ${r.stdout}`);
  } finally {
    ws.cleanup();
  }
});

// --- R2-P2-1 -----------------------------------------------------------------

test("R2-P2-1: a fresh pi root bootstraps through the real SessionStart handle", async () => {
  const ws = workspace();
  try {
    const out = await sessionStart({ cwd: ws.project, source: "startup", session_id: "fresh-1" }, host(ws, { localRoot: { projectRoot: ws.project, sessionId: "fresh-1" } }));
    const text = contextOf(out);
    assert.ok(text, "a first pi startup gets context instead of being refused as 'not the root'");
    assert.match(text, /oh-my-beads/i);
  } finally {
    ws.cleanup();
  }
});

test("R2-P2-1: a fresh pi root routes its first prompt and gets its first skills", async () => {
  const ws = workspace();
  try {
    learnedSkill(ws);
    const fresh = host(ws, { localRoot: { projectRoot: ws.project, sessionId: "fresh-route" } });
    const keyword = await keywordDetector({ prompt: "omb build me a REST API", cwd: ws.project }, fresh);
    assert.ok(contextOf(keyword), "the first prompt routes (it is not dropped as 'no root')");

    const skills = await skillInjector({ prompt: "fix the auth bug", cwd: ws.project }, fresh);
    assert.match(contextOf(skills) ?? "", /Injected 1 learned skill\(s\): auth-fix/, "the first prompt gets its skills");
  } finally {
    ws.cleanup();
  }
});

test("R2-P2-1: a pi child is still not a fresh root", async () => {
  const ws = workspace();
  try {
    const child = host(ws, { env: { OMB_HOME: ws.ombHome, PI_SUBAGENT_CHILD: "1" } });
    assert.equal(contextOf(await sessionStart({ cwd: ws.project, source: "startup" }, child)), null,
      "a child's SessionStart bootstraps nothing");
    assert.equal(contextOf(await keywordDetector({ prompt: "omb build me a REST API", cwd: ws.project }, child)), null,
      "and routes nothing");
  } finally {
    ws.cleanup();
  }
});

// --- R2-P2-2 -----------------------------------------------------------------

/** A git repository with two files, no commit needed for `ls-files -co`. */
function gitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "b.txt"), "b\n");
  git("add", "-A");
  return dir;
}

const reservedDir = () => Object.assign(blankReview("bd-1"), {
  reservations: [{ agent_id: "w", paths: ["src"], mode: "exclusive" }],
});

test("R2-P2-2: CC and pi produce the same candidate and their Git evidence is comparable", async () => {
  const ws = workspace();
  try {
    const repo = gitRepo(join(ws.root, "repo"));
    const rec = reservedDir();
    writeFileSync(join(repo, ".gitignore"), "src/ignored.txt\n");
    writeFileSync(join(repo, "src", "ignored.txt"), "not part of the candidate\n");
    const viaCc = computeCandidate(repo, rec);
    assert.ok(!("src/ignored.txt" in viaCc.manifest));
    const viaPi = await computeCandidate(repo, rec, { host: piHost({ projectDir: repo, env: process.env }) });
    assert.match(viaCc.candidate, /^sha256:/, "the CC candidate is a real hash");
    assert.equal(viaPi.candidate, viaCc.candidate, "the same checkout hashes the same on both hosts");
    assert.deepEqual(viaPi.git.map((e) => e.git), viaCc.git.map((e) => e.git),
      "both hosts record the same Git commands, so the comparison is a real one");
    for (const entry of viaCc.git) {
      assert.equal(typeof entry.remainingMs, "number", "CC evidence names the budget it started with");
      assert.equal(typeof entry.timeoutMs, "number", "and the timeout it was granted");
    }
    for (const entry of viaPi.git) {
      assert.equal(typeof entry.remainingMs, "number", "pi evidence names the budget it started with");
      assert.equal(typeof entry.timeoutMs, "number", "and the timeout it was granted");
    }
  } finally {
    ws.cleanup();
  }
});

test("R2-P2-2: the pi Git budget is the remaining budget and an exhausted one is an overrun", async () => {
  const ws = workspace();
  try {
    const repo = gitRepo(join(ws.root, "repo"));
    // A fake Git that answers correctly and consumes `perCall` of fake time per call.
    const fakeGit = (clock, granted, perCall) => async (_cmd, args, opts) => {
      const remaining = opts.deadline - clock.t;
      granted.push(remaining);
      // A child that respects the timeout it was given: it consumes what it was
      // granted, up to `perCall` of fake time.
      clock.t += Math.min(remaining, perCall);
      if (args.includes("--is-inside-work-tree")) return { code: 0, stdout: "true\n" };
      if (args.includes("check-ignore")) return { code: 1, stdout: "" };
      return { code: 0, stdout: "src/b.txt\0" };
    };

    // 1. No 1.5 s cap: each call may use the whole remaining request budget, so a
    //    slow sequence cannot run past `maxMs` and still be hashed.
    const clock = { t: 0 };
    const granted = [];
    const pi = piHost({
      projectDir: repo, env: process.env, now: () => clock.t,
    });
    pi.exec = fakeGit(clock, granted, 1500);
    const inside = await computeCandidate(repo, reservedDir(), { host: pi, maxMs: 5000 });
    assert.deepEqual(granted, [5000, 3500, 2000],
      "each Git call is granted the remaining request budget, not a fixed 1.5 s");
    assert.equal(clock.t, 4500, "the sequence finished before the 5000ms deadline");
    assert.notEqual(inside.candidate, "unhashed", "and the candidate was still produced");

    // 2. A call that cannot start inside the budget is not started: the candidate is
    //    unhashed with the overrun fact, instead of being hashed late.
    const clock2 = { t: 0 };
    const granted2 = [];
    const pi2 = piHost({
      projectDir: repo, env: process.env, now: () => clock2.t,
    });
    pi2.exec = fakeGit(clock2, granted2, 1500);
    const spent = await computeCandidate(repo, reservedDir(), { host: pi2, maxMs: 2500 });
    assert.deepEqual(granted2, [2500, 1000], "the third call has no budget left and is not started");
    assert.equal(spent.candidate, "unhashed", "a call that could not start inside the budget is reported");
    assert.ok(spent.facts.includes("hash-overrun"), `facts: ${JSON.stringify(spent.facts)}`);
    const last = spent.git[spent.git.length - 1];
    assert.equal(last.remainingMs, 1000, "records the last call started before expiry");
    assert.equal(last.timedOut, true, "completion at the deadline is too late");
  } finally {
    ws.cleanup();
  }
});

test("R2-P2-2: a real Git timeout is reported as a fact, with the command and the budget", async () => {
  const ws = workspace();
  const saved = process.env.PATH;
  try {
    const repo = gitRepo(join(ws.root, "repo"));
    const bin = join(ws.root, "bin");
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, "git");
    writeFileSync(fake, "#!/bin/sh\nsleep 5\n");
    chmodSync(fake, 0o755);
    process.env.PATH = `${bin}:${saved}`;
    const started = Date.now();
    const result = await computeCandidate(repo, reservedDir(), {
      host: piHost({ projectDir: repo, env: { ...process.env, PATH: `${bin}:${saved}` } }),
      maxMs: 400,
    });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 4000, `the request stayed near its budget (${elapsed}ms, git would sleep 5s)`);
    assert.ok(result.facts.includes("git-timeout"), `facts: ${JSON.stringify(result.facts)}`);
    const hit = result.git.find((e) => e.timedOut);
    assert.ok(hit, `a timeout is recorded: ${JSON.stringify(result.git)}`);
    assert.match(hit.git, /is-inside-work-tree/, "the evidence names the command");
    assert.ok(hit.remainingMs <= 400, "and the budget it started with");
  } finally {
    process.env.PATH = saved;
    ws.cleanup();
  }
});

// --- R2-P2-3 -----------------------------------------------------------------

test("R2-P2-3: loadConfig() reads the host's home, not the real one", () => {
  const ws = workspace();
  try {
    writeJson(join(ws.root, ".oh-my-beads", "config.json"), { models: { worker: "haiku" }, enforce: { fence: "on" } });
    const viaHome = loadConfig({ env: {}, homeDir: ws.root, projectDir: ws.project });
    assert.equal(viaHome.models.worker, "haiku", "the injected home's config is the one read");
    assert.equal(viaHome.enforce.fence, "on");
    // OMB_HOME still wins over homeDir, exactly as before.
    const viaEnv = loadConfig({ env: { OMB_HOME: join(ws.root, ".oh-my-beads") }, homeDir: join(ws.root, "nowhere") });
    assert.equal(viaEnv.models.worker, "haiku");
  } finally {
    ws.cleanup();
  }
});

// --- P2-4 (round 1, PARTIAL) -------------------------------------------------

test("F1: identity-less and verified fresh callers cannot touch a decoy workflow; new roots can activate independently", async () => {
  const ws = workspace();
  try {
    const pinned = workflowDir(ws);
    const state = { session_id: "root-session", active: true, mode: "mr.beads", current_phase: "phase_5_execution" };
    writeJson(join(pinned, "session.json"), state);
    writeJson(join(pinned, "checkpoint.json"), { phase: "DECOY_CHECKPOINT" });
    const event = { cwd: ws.project, session_id: "root-session", source: "compact" };
    const ordinary = host(ws);
    const local = (sessionId) => host(ws, { localRoot: { projectRoot: ws.project, sessionId } });
    assert.equal(contextOf(await sessionStart(event, ordinary)), null);
    for (const caller of [ordinary, local("root-session")]) {
      const startup = contextOf(await sessionStart(event, caller));
      assert.doesNotMatch(startup ?? "", /ACTIVE SESSION|DECOY_CHECKPOINT|dir=/);
      assert.equal((await stopDecision(event, caller)).stateFile, null);
      await sessionEnd(event, caller);
      await preCompact(event, caller);
      await subagentTracker({ ...event, agent_id: "stray" }, caller);
      await postToolFailure({ ...event, tool_name: "Bash", error: "failed" }, caller);
      await keywordDetector({ ...event, prompt: "omb build an API" }, caller);
      assert.deepEqual(readState(join(pinned, "session.json")), state);
      assert.deepEqual(readdirSync(pinned).sort(), ["checkpoint.json", "session.json"]);
    }
    for (const id of ["new-root-a", "new-root-b"]) {
      const caller = local(id);
      assert.ok(contextOf(await sessionStart({ cwd: ws.project, source: "startup" }, caller)));
      assert.equal(existsSync(workflowDir(ws, id)), false);
      const submit = await keywordDetector({ cwd: ws.project, prompt: "omb build an API" }, caller);
      assert.match(contextOf(submit), /workflow: mr\.beads/);
      assert.equal(readState(join(workflowDir(ws, id), "session.json")).active, true);
    }
  } finally { ws.cleanup(); }
});

test("F2: candidate and done-gate share a sub-50ms absolute deadline, reject late results, and honor abort", async () => {
  const ws = workspace();
  try {
    mkdirSync(join(ws.project, "src"));
    writeFileSync(join(ws.project, "src", "b.txt"), "tracked contents\n");
    const rec = reservedDir();
    const h = host(ws, { now: () => clock });
    const ac = new AbortController();
    let clock = 1000;
    let interruption;
    const calls = [];
    h.exec = async (_cmd, args, options) => {
      calls.push({ options, remaining: options.deadline - clock });
      if (args.includes("rev-parse")) return { code: 0, stdout: "true\n" };
      if (args.includes("check-ignore")) return { code: 1, stdout: "" };
      if (interruption === "late") clock = options.deadline;
      if (interruption === "abort") ac.abort();
      return { code: 0, stdout: "src/b.txt\0", stdoutTruncated: interruption === "truncated" };
    };
    const options = { host: h, deadline: 1020, signal: ac.signal };
    const frozen = await computeCandidate(ws.project, rec, options);
    assert.match(frozen.candidate, /^sha256:/);
    assert.equal(calls.length, 3);
    assert.ok(calls.every(({ options: opts, remaining }) => opts.deadline === 1020 && opts.signal === ac.signal && remaining === 20));
    const S = workflowDir(ws);
    updateReview(S, "bd-1", (r) => Object.assign(r, rec, {
      status: "accepted", decision: "ACCEPT", candidate: frozen.candidate, decision_candidate: frozen.candidate,
      round: 1, seats: [], plan_reason: "skip",
    }), h);
    const good = await evaluateDoneGate(S, ws.project, "bd-1", h, options);
    assert.equal(good.ok, true);
    assert.equal(good.git.length, 3);
    interruption = "truncated";
    const truncated = await evaluateDoneGate(S, ws.project, "bd-1", h, options);
    assert.equal(truncated.code, "verification-unavailable");
    assert.equal(truncated.git.at(-1).error, "ENOBUFS");
    interruption = "late";
    const late = await evaluateDoneGate(S, ws.project, "bd-1", h, options);
    assert.equal(late.ok, false);
    assert.equal(late.code, "verification-unavailable");
    assert.ok(late.facts.includes("git-timeout"));
    assert.equal(late.git.at(-1).timedOut, true);
    const count = calls.length;
    assert.equal((await computeCandidate(ws.project, rec, options)).candidate, "unhashed");
    assert.equal(calls.length, count, "no subprocess starts at or after deadline");
    clock = 1000;
    interruption = "abort";
    const aborted = await evaluateDoneGate(S, ws.project, "bd-1", h, options);
    assert.equal(aborted.code, "verification-unavailable");
    assert.equal(aborted.git.at(-1).aborted, true);
    assert.ok(aborted.facts.includes("hash-aborted"));
    updateReview(S, "bd-1", (r) => { r.candidate = r.decision_candidate = "unhashed"; return true; }, h);
    assert.equal((await evaluateDoneGate(S, ws.project, "bd-1", h)).code, "verification-unavailable");
  } finally { ws.cleanup(); }
});

test("F3: pi Stop writes checkpoint JSON and Markdown only to the selected workflow", async () => {
  const ws = workspace();
  try {
    const transcript = join(ws.root, "transcript.jsonl");
    writeJson(transcript, { type: "assistant", message: { usage: { context_window: 200000, input_tokens: 190000 } } });
    const live = { active: true, current_phase: "phase_5_execution", mode: "mr.beads", started_at: new Date(host(ws).now()).toISOString() };
    const selected = workflowDir(ws);
    const other = workflowDir(ws, "other-root");
    writeJson(join(selected, "session.json"), live);
    writeJson(join(other, "session.json"), live);
    await stopHook({ cwd: ws.project, session_id: "root-session", workflow: ROOT_WORKFLOW(ws), transcript_path: transcript }, host(ws));
    assert.equal(readState(join(selected, "checkpoint.json")).reason, "context_pressure");
    assert.equal(readdirSync(join(selected, "handoffs")).length, 1);
    assert.deepEqual(readdirSync(other), ["session.json"]);
    assert.ok(!existsSync(join(projectRoot(ws), "handoffs")));
  } finally { ws.cleanup(); }
});

test("F4: late close before the timer callback and post-spawn errors both finish cleanup", async () => {
  const lateChild = fakeLeader();
  let clock = 10;
  const late = abortableExec("fake", [], { spawn: () => lateChild, now: () => clock, deadline: 1000, killGraceMs: 5 });
  clock = 1000;
  lateChild.emit("close", 0, null);
  assert.equal((await late).timedOut, true);
  assert.deepEqual(lateChild.kills, ["SIGTERM", "SIGKILL"]);

  const brokenChild = fakeLeader();
  const broken = abortableExec("fake", [], { spawn: () => brokenChild, killGraceMs: 5 });
  brokenChild.emit("spawn");
  const error = new Error("post-spawn failure");
  brokenChild.emit("error", error);
  assert.equal((await broken).error, error);
  assert.deepEqual(brokenChild.kills, ["SIGTERM", "SIGKILL"]);
});

test("F2: an output cap is reported even when the retained stdout looks complete", async () => {
  const r = await abortableExec(process.execPath, ["-e", "process.stdout.write('12345')"], { maxBuffer: 4 });
  assert.equal(r.code, 0);
  assert.equal(r.stdoutTruncated, true);
  assert.ok(Buffer.byteLength(r.stdout) <= 4);
});

test("F6: pi SessionStart fence preflight uses explicit plugin and config roots", async () => {
  const ws = workspace();
  try {
    writeJson(join(ws.ombHome, "config.json"), { enforce: { fence: "on" } });
    const pluginRoot = join(ws.root, "packed-plugin");
    const configDir = join(ws.root, "controlled-pi-config");
    const calls = [];
    const h = host(ws, {
      localRoot: { sessionId: "root-session", projectRoot: ws.project }, pluginRoot, configDir,
      spawnSync: (_cmd, args) => { calls.push(args); return { status: 0, stdout: "landlock" }; },
    });
    assert.match(contextOf(await sessionStart({ source: "startup" }, h)), /fence: on \(landlock\)/);
    const probe = calls.find(args => args.includes("--probe"));
    assert.ok(probe.includes(pluginRoot));
    assert.ok(probe.includes(configDir));
  } finally { ws.cleanup(); }
});

test("F5: CC cwd and session aliases match the 662c228 stdout, exit status, and stores", () => {
  const ws = workspace();
  try {
    const other = join(ws.root, "other");
    const otherStore = join(ws.ombHome, "projects", projectHash(other));
    const emptyStore = join(ws.ombHome, "projects", projectHash(""));
    const env = { PATH: "", HOME: ws.root, CLAUDE_PLUGIN_ROOT: dirname(SCRIPTS) };
    const expect = (r, hookEventName, additionalContext) => {
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, "");
      assert.equal(r.stdout, JSON.stringify({ continue: true, hookSpecificOutput: { hookEventName, additionalContext } }));
    };
    // Captured from 662c228 with PATH empty and the plugin root pinned.
    const startText = [
      "[WARNING] beads-village MCP (npm package beads-village, pinned to an exact version) needs npx, python3, br on PATH and it is missing. Task tracking (beads_village tools) will be unavailable. It needs npx, python3 3.10+ and br; run 'doctor omb'.",
      "[FIRST RUN] Oh-My-Beads is installed but not configured. Run 'setup omb' to complete installation.",
      "oh-my-beads v1.4.0 loaded.",
      "Modes: Mr.Beads ('omb') | Mr.Fast ('mr.fast') | Cancel: 'cancel omb'",
    ].join("\n");
    for (const payload of [{ directory: other, sessionId: "ignored" }, { cwd: "", directory: other, sessionId: "ignored" }]) {
      expect(runShell("session-start.mjs", payload, ws, env), "SessionStart", startText);
      assert.ok(existsSync(join(projectRoot(ws), "project-memory.json")));
      assert.ok(!existsSync(otherStore));
      assert.ok(!existsSync(workflowDir(ws, "ignored")));
    }
    for (const [cwd, name] of [[ws.project, "work-auth"], [other, "other-auth"]]) {
      const file = join(cwd, ".oh-my-beads", "skills", "auth.md");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `---\nname: ${name}\ndescription: Auth fix pattern\ntriggers: [auth bug]\n---\n${name} tip\n`);
    }
    for (const [payload, name, store] of [[{ directory: other }, "other-auth", otherStore], [{ cwd: "", directory: other }, "work-auth", emptyStore]]) {
      const skillOutput = runShell("skill-injector.mjs", { ...payload, prompt: "fix auth bug" }, ws, env);
      const expected = `[oh-my-beads] Injected 1 learned skill(s): ${name}\n\n<omb-learned-skills>\n### ${name}\nAuth fix pattern\n\n${name} tip\n\n_(Report issues: \`<skill-feedback name="${name}" useful="false">reason</skill-feedback>\`)_\n</omb-learned-skills>`;
      expect(skillOutput, "UserPromptSubmit", expected);
      assert.deepEqual(readState(join(store, "injected-skills.json")).skills, [name]);
    }
    assert.ok(!existsSync(join(projectRoot(ws), "injected-skills.json")), "empty cwd uses the empty-string state key");
  } finally { ws.cleanup(); }
});

test("P2-4: a JSON null SessionStart keeps the old CC stderr and status", () => {
  const ws = workspace();
  try {
    const r = runShell("session-start.mjs", "null", ws);
    assert.equal(r.status, 1, "the old wrapper exited 1");
    assert.equal(r.stdout ?? "", "", "with no stdout");
    assert.match(r.stderr ?? "", /TypeError: Cannot read properties of null/,
      `the old uncaught TypeError is still on stderr: ${r.stderr}`);
  } finally {
    ws.cleanup();
  }
});
