/**
 * pi port P1.5 — the SubagentStop core, its transcript seam and the pure
 * `validateHandback` (CONTRACTS C6).
 *
 *   node --test test/pi/core-handback.test.mjs
 *   npm run test:pi
 *
 * What is pinned here:
 *  - the core is pure: no stdin, no stdout, no exit, no process state, no
 *    console — and `readTranscript()` is the only transcript read in it
 *    (plan §P1 static check; AC 1-3);
 *  - the CC shell is byte-for-byte what it was, and CC keeps the
 *    write-before-validation ordering: the tracking entry is marked `stopped`
 *    even when the handback is rejected (CONTRACTS C6);
 *  - the CC spawn mode still comes from the transcript head, through the seam;
 *  - pi takes the role, the mode and the binding from the trusted assignment
 *    metadata the adapter passes and never reads a transcript (AC 4-5);
 *  - pi accounting: a rejected first handback leaves the final `stopped` write
 *    pending, one same-session correction is allowed, a second failure is
 *    terminal `blocked`, and an abort/timeout/cancel is never retried;
 *  - `validateHandback(text, assignedRole, verifiedMode, binding)` is pure and
 *    binds the handback to the parent's assignment (seat Counts/digest).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost, piHost, readTranscriptHead } from "../../scripts/core/host.mjs";
import { handle, parseHandback, validateHandback } from "../../scripts/core/subagent-stop.mjs";
import { getProjectStateRoot, resolveStateDir } from "../../scripts/state-tools/resolve-state-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = join(here, "..", "..", "scripts");
const CORE = join(scriptsDir, "core", "subagent-stop.mjs");

/** One throwaway project + OMB_HOME pair per test. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-core-handback-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome };
}

const ccHostFor = (ws, overrides = {}) =>
  ccHost({ env: { OMB_HOME: ws.ombHome }, projectDir: ws.project, ...overrides });

const piHostFor = (ws, overrides = {}) =>
  piHost({ env: { OMB_HOME: ws.ombHome }, projectDir: ws.project, ...overrides });

const ccStateDir = (ws, host) => resolveStateDir(ws.project, {}, host).stateDir;

const PI_WORKFLOW_ID = "wf-1";

/** The pi workflow dir: the selector keys it by projectRoot + workflowId (C1). */
const piStateDir = (ws, host) =>
  join(getProjectStateRoot(ws.project, host), "sessions", PI_WORKFLOW_ID);

function writeJson(dir, name, value) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2));
}

const readJsonFile = (path) => {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
};

/** Run a CC shell the way hooks.json does: node <script> with JSON on stdin. */
function runCcShell(script, stdin, { cwd, ombHome }) {
  const r = spawnSync(process.execPath, [join(scriptsDir, script)], {
    input: typeof stdin === "string" ? stdin : JSON.stringify(stdin),
    encoding: "utf8",
    timeout: 10_000,
    cwd,
    env: { ...process.env, OMB_HOME: ombHome },
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

// --- handback fixtures -------------------------------------------------------

const HB_REVIEW_OK = [
  "Verdict in this message.",
  "HANDBACK: Reviewer APPROVE",
  "Bead: bd-1",
  "Round: 2",
  "Seat: reviewer",
  "Candidate: abc123",
  "Counts: P1=0 P2=1 P3=0",
].join("\n");

const HB_REVIEW_BAD_COUNTS = HB_REVIEW_OK.replace("Counts: P1=0 P2=1 P3=0", "Counts: P1=1 P2=1 P3=0");

const HB_SCOUT_OK = [
  "Questions answered.",
  "HANDBACK: Scout DONE",
  "Feature: f",
  "Assumptions: none",
  "Decisions locked: D1: one",
].join("\n");

const HEADER_PROBLEM =
  'HANDBACK: header missing or invalid. End your final message with a line "HANDBACK: <Disposition> <RESULT>" (see W1).';

const BINDING = { bead: "bd-1", round: 2, seat: "reviewer", candidate: "abc123", counts: { p1: 0, p2: 1, p3: 0 } };

// --- 1. the core is pure, and the seam is single ----------------------------

/**
 * Remove `//` and `/* ... *\/` comments from JS source, respecting quoted strings
 * (and templates), so a source scan sees code only (review round 3 P3).
 *
 * It is deliberately small: a regex literal is copied as code, which is enough
 * here because the scanned file has no comment marker inside a regex.
 */
function stripComments(src) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") { out += next ?? ""; i += 2; continue; }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; out += c; i += 1; continue; }
    if (c === "/" && next === "/") { while (i < src.length && src[i] !== "\n") i += 1; continue; }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Every `readTranscript(` in CODE (comments removed) — the seam count. */
const countSeamReads = (src) => (stripComments(src).match(/readTranscript\(/g) || []).length;

test("the SubagentStop core is pure and reads a transcript only through readTranscript()", () => {
  const source = readFileSync(CORE, "utf8");
  for (const forbidden of ["process.", "console.", "require("]) {
    assert.ok(!source.includes(forbidden), `scripts/core/subagent-stop.mjs must not reference ${forbidden}`);
  }
  assert.ok(!source.includes("openSync"), "no direct transcript open: readTranscript() is the only seam");
  // Comments may name the seam; only code counts as a read. Comments are removed
  // with a small scanner (quotes respected) instead of dropping lines by their
  // first character: a block comment that starts mid-line is stripped too, and a
  // commented-out call is invisible rather than counted (review round 3 P3).
  const code = stripComments(source);
  assert.equal(countSeamReads(source), 1, `exactly one readTranscript() call site in the code (found ${countSeamReads(source)})`);
  assert.ok(
    /=\s*readTranscript\(path, host\)/.test(code),
    "the one call site is the readSpawnMode() read, `= readTranscript(path, host)`",
  );
  // Guard the scanner itself, in both directions: a read inside a comment is not
  // counted (a re-added call that is commented out cannot hide), and a read that
  // follows an inline block comment on the same line still is.
  assert.equal(countSeamReads("// readTranscript(x)\nreadTranscript(y)"), 1, "a line comment hides a read");
  assert.equal(countSeamReads("/* readTranscript(x) */\nconst a = 1;"), 0, "a block comment hides a read");
  assert.equal(countSeamReads("const q = 1; /* readTranscript(x) */"), 0, "a mid-line block comment is stripped too");
  assert.equal(countSeamReads("/* note */ const c = readTranscript(p, h);"), 1, "code after a mid-line block comment counts");
  assert.ok(
    /export async function handle\(input, host\)/.test(source),
    "the core exports handle(input, host)",
  );
  assert.ok(
    /export function validateHandback\(text, assignedRole, verifiedMode, binding/.test(source),
    "the core exports the pure validateHandback(text, assignedRole, verifiedMode, binding)",
  );
});

test("the hook file at its old path is a thin shell over the core", () => {
  const shell = readFileSync(join(scriptsDir, "subagent-stop.mjs"), "utf8");
  assert.ok(shell.includes("./core/subagent-stop.mjs"), "scripts/subagent-stop.mjs imports the core");
  assert.ok(shell.length < 1600, `scripts/subagent-stop.mjs is a thin shell (${shell.length} bytes)`);
});

// --- 2. CC parity: the exact old output, and write-before-validation ---------

test("CC parity: a rejected handback prints the old block, and the entry is already stopped", () => {
  const ws = workspace();
  const host = ccHostFor(ws);
  const stateDir = ccStateDir(ws, host);
  writeJson(stateDir, "session.json", { active: true, mode: "mr.beads" });
  writeJson(stateDir, "subagent-tracking.json", {
    agents: [{ id: "w-1", role: "worker", status: "running", started_at: "2020-01-01T00:00:00.000Z" }],
  });

  const r = runCcShell("subagent-stop.mjs", {
    cwd: ws.project,
    agent_id: "w-1",
    agent_type: "oh-my-beads:worker",
    last_assistant_message: "I am still thinking.",
  }, { cwd: ws.project, ombHome: ws.ombHome });

  assert.equal(r.status, 0);
  const expected = JSON.stringify({
    decision: "block",
    reason:
      "[oh-my-beads] Subagent worker (w-1) is not done yet:\n" +
      "  - Deliverable check failed: Tool tracking shows file modifications (NOT FOUND)\n" +
      `  - ${HEADER_PROBLEM}\n` +
      "Produce the missing deliverables before finishing.",
  });
  assert.equal(r.stdout, expected, "stdout is byte-identical to the pre-extraction shell");
  const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(tracking.agents[0].status, "stopped", "CC writes the stopped status before validation (C6)");
  assert.ok(tracking.agents[0].stopped_at, "stopped_at is still written");
});

test("CC parity: a valid handback prints nothing at all", () => {
  const ws = workspace();
  const host = ccHostFor(ws);
  const stateDir = ccStateDir(ws, host);
  writeJson(stateDir, "session.json", { active: true, mode: "mr.beads" });
  writeJson(stateDir, "subagent-tracking.json", { agents: [{ id: "rv-1", role: "reviewer", status: "running" }] });

  const r = runCcShell("subagent-stop.mjs", {
    cwd: ws.project,
    agent_id: "rv-1",
    agent_type: "oh-my-beads:reviewer",
    last_assistant_message: HB_REVIEW_OK,
  }, { cwd: ws.project, ombHome: ws.ombHome });

  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "nothing is printed on success (additionalContext would keep it running)");
  assert.equal(readJsonFile(join(stateDir, "subagent-tracking.json")).agents[0].status, "stopped");
});

test("CC keeps the transcript seam for the spawn mode: exploration exempts CONTEXT.md, no label does not", () => {
  const ws = workspace();
  const host = ccHostFor(ws);
  const stateDir = ccStateDir(ws, host);
  writeJson(stateDir, "session.json", { active: true, mode: "mr.beads" });
  const transcript = join(ws.root, "agent.jsonl");
  writeFileSync(transcript, JSON.stringify({ type: "user", message: { role: "user", content: "DISPOSITION: Scout\nMODE: exploration\n" } }) + "\n");

  const exploring = runCcShell("subagent-stop.mjs", {
    cwd: ws.project,
    agent_id: "s-1",
    agent_type: "oh-my-beads:scout",
    agent_transcript_path: transcript,
    last_assistant_message: HB_SCOUT_OK,
  }, { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(exploring.stdout, "", "MODE: exploration needs no CONTEXT.md");

  const synthesis = runCcShell("subagent-stop.mjs", {
    cwd: ws.project,
    agent_id: "s-2",
    agent_type: "oh-my-beads:scout",
    last_assistant_message: HB_SCOUT_OK,
  }, { cwd: ws.project, ombHome: ws.ombHome });
  assert.ok(synthesis.stdout.includes("CONTEXT.md"), "without a label the CONTEXT.md checks stay");
});

// --- 3. the pure validator ---------------------------------------------------

test("validateHandback: explicit mode and binding validate; the parser exposes the fields", () => {
  const hb = parseHandback(HB_REVIEW_OK);
  assert.equal(hb.disposition, "Reviewer");
  assert.equal(hb.result, "APPROVE");
  assert.equal(hb.field("Candidate"), "abc123");

  const ok = validateHandback(HB_REVIEW_OK, "reviewer", "review", BINDING);
  assert.equal(ok.valid, true, `no problem for an explicit match: ${ok.problems.join(" | ")}`);
  assert.deepEqual(ok.facts, []);
  assert.equal(ok.mode, "review", "the verified mode is the one passed in, never guessed");
  assert.equal(ok.fields.Candidate, "abc123");
  assert.equal(ok.fields.Counts, "P1=0 P2=1 P3=0");

  const noMode = validateHandback(HB_REVIEW_OK, "reviewer", null, null);
  assert.equal(noMode.valid, true, "a complete handback needs no mode to be valid");
  const reviewNoBead = HB_REVIEW_OK.replace("Bead: bd-1\n", "");
  const missingBead = validateHandback(reviewNoBead, "reviewer", "batch", null);
  assert.equal(missingBead.valid, false);
  assert.ok(missingBead.problems.some((p) => p.includes('"Bead:" or "Phase-Review:"')), missingBead.problems.join(" | "));
  assert.equal(validateHandback(reviewNoBead, "reviewer", null, null).valid, true,
    "without a verified mode the Bead/Phase-Review rule does not apply");
});

test("validateHandback: missing and invalid headers are the same W1 problems as before", () => {
  const missing = validateHandback("no handback here", "worker", null, null);
  assert.equal(missing.valid, false);
  assert.deepEqual(missing.problems, [HEADER_PROBLEM]);

  const invalid = validateHandback("HANDBACK: Engineer APPROVE", "worker", null, null);
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.problems, [HEADER_PROBLEM]);
  assert.equal(invalid.disposition, "Engineer", "the header was parsed, its result was not");

  const engineerNoCommands = validateHandback("HANDBACK: Engineer DONE\nChecks-After-Last-Write: yes", "worker", null, null);
  assert.ok(engineerNoCommands.problems.some((p) => p.includes('"Commands:"')), engineerNoCommands.problems.join(" | "));

  const verifierNoRun = validateHandback("HANDBACK: Reviewer APPROVE\nBead: bd-1\nCounts: P1=0 P2=0 P3=0", "verifier", "batch", null);
  assert.ok(verifierNoRun.problems.some((p) => p.includes("=> exit")), verifierNoRun.problems.join(" | "));
});

test("validateHandback: seat Counts and the digest bind to the parent's assignment", () => {
  const wrongCounts = validateHandback(HB_REVIEW_OK, "reviewer", "review", { ...BINDING, counts: { p1: 1, p2: 1, p3: 0 } });
  assert.equal(wrongCounts.valid, false);
  assert.deepEqual(wrongCounts.facts.map((f) => f.fact), ["counts-mismatch"]);

  const wrongDigest = validateHandback(HB_REVIEW_OK, "reviewer", "review", { ...BINDING, digest: "deadbeef" });
  assert.equal(wrongDigest.valid, false);
  assert.deepEqual(wrongDigest.facts.map((f) => f.fact), ["digest-mismatch"]);

  const noDigest = validateHandback(HB_REVIEW_OK.replace("Candidate: abc123\n", ""), "reviewer", "review", BINDING);
  assert.equal(noDigest.valid, false, "a missing digest cannot promote");
  assert.deepEqual(noDigest.facts.map((f) => f.fact), ["digest-mismatch"]);

  const unreported = validateHandback(HB_REVIEW_OK.replace("abc123", "unreported"), "reviewer", "review", BINDING);
  assert.equal(unreported.valid, false, "\"unreported\" is not an explicit match");

  const wrongSeat = validateHandback(HB_REVIEW_OK, "reviewer", "review", { ...BINDING, seat: "verifier" });
  assert.deepEqual(wrongSeat.facts.map((f) => f.fact), ["seat-mismatch"]);

  const wrongBead = validateHandback(HB_REVIEW_OK, "reviewer", "review", { ...BINDING, bead: "bd-2" });
  assert.deepEqual(wrongBead.facts.map((f) => f.fact), ["bead-mismatch"]);

  const badApprove = validateHandback(HB_REVIEW_BAD_COUNTS, "reviewer", "review", null);
  assert.ok(badApprove.problems.some((p) => p.includes('"Counts: P1=0')), badApprove.problems.join(" | "));
});

// --- 4. pi: trusted metadata, no transcript ---------------------------------

const PI_PEER = (ws, extra = {}) => ({
  projectRoot: ws.project,
  workflowId: PI_WORKFLOW_ID,
  role: "reviewer",
  peerId: "peer-1",
  runId: "run-1",
  localSessionId: "child-session-1",
  index: 1,
  generation: 1,
  spawnMode: "review",
  ...extra,
});

/** The attempt key of PI_PEER: assignment + child physical session + generation. */
const KEY = "peer-1|child-session-1#g1";

function piEvent(ws, overrides = {}) {
  return {
    cwd: ws.project,
    agent_id: "run-1",
    agent_type: "oh-my-beads:reviewer",
    last_assistant_message: HB_REVIEW_OK,
    workflow: PI_PEER(ws),
    ...overrides,
  };
}

/** A pi workspace with an active Mr.Beads workflow and a running peer entry. */
function piWorkspace(host = null) {
  const ws = workspace();
  const h = host ?? piHostFor(ws);
  const stateDir = piStateDir(ws, h);
  writeJson(stateDir, "session.json", { active: true, mode: "mr.beads" });
  writeJson(stateDir, "subagent-tracking.json", {
    agents: [{ id: "run-1", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", run_id: "run-1", generation: 1 } }],
  });
  return { ws, host: h, stateDir };
}

test("pi: the spawn mode comes from trusted metadata, never from the transcript (AC 4-5)", async () => {
  const { ws, host } = piWorkspace();
  let transcriptReads = 0;
  const countingHost = piHostFor(ws, {
    transcript: { read: () => { transcriptReads += 1; return { lines: [], entries: [] }; } },
  });
  const transcript = join(ws.root, "child.jsonl");
  writeFileSync(transcript, JSON.stringify({ type: "user", message: { content: "MODE: exploration" } }) + "\n");

  const seen = await handle(piEvent(ws, {
    agent_id: "run-1",
    agent_type: "oh-my-beads:scout",
    agent_transcript_path: transcript,
    last_assistant_message: HB_SCOUT_OK,
    workflow: PI_PEER(ws, { role: "scout", spawnMode: "synthesis" }),
  }), countingHost);

  assert.equal(transcriptReads, 0, "the pi core never reads a transcript");
  assert.equal(seen.account, "pending-correction", "the metadata says synthesis, so CONTEXT.md is still due");
  assert.ok(seen.warnings.some((w) => w.includes("CONTEXT.md")), seen.warnings.join(" | "));
  assert.equal(seen.handback.mode, "synthesis");
  assert.equal(host.kind, "pi");
});

test("pi: explicit mode and a matching binding account the entry stopped", async () => {
  const { ws, host, stateDir } = piWorkspace();
  const seen = await handle(piEvent(ws, { binding: BINDING }), host);

  assert.equal(seen.account, "stopped");
  assert.deepEqual(seen.warnings, []);
  assert.equal(seen.handback.valid, true);
  assert.equal(seen.handback.mode, "review");
  assert.equal(seen.handback.attempt, 1);
  assert.deepEqual(seen.handback.binding, []);
  const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(tracking.agents[0].status, "stopped", "a valid result marks the entry stopped");
  assert.equal(tracking.handbacks[KEY].state, "stopped");
});

test("pi: a missing or invalid first handback leaves the final stopped write pending", async () => {
  for (const text of ["still working, no handback", "HANDBACK: Engineer APPROVE"]) {
    const { ws, host, stateDir } = piWorkspace();
    const seen = await handle(piEvent(ws, { last_assistant_message: text }), host);

    assert.equal(seen.account, "pending-correction", `first attempt: ${text}`);
    assert.equal(seen.handback.attempt, 1);
    assert.equal(seen.handback.blocked, false);
    const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
    assert.equal(tracking.agents[0].status, "running", "no final stopped write on a rejected first handback");
    assert.equal(tracking.agents[0].stopped_at, undefined);
    assert.equal(tracking.handbacks[KEY].state, "pending-correction");
    assert.ok(tracking.handbacks[KEY].problems.length > 0);
  }
});

test("pi: an aborted first handback writes nothing and is never corrected", async () => {
  const { ws, host, stateDir } = piWorkspace();
  const before = readJsonFile(join(stateDir, "subagent-tracking.json"));

  for (const aborted of [{ aborted: true }, { stopReason: "timeout" }, { outcome: "abort" }]) {
    const seen = await handle(piEvent(ws, { ...aborted, last_assistant_message: "no handback" }), host);
    assert.equal(seen, null, `no correction for ${JSON.stringify(aborted)}`);
    assert.deepEqual(readJsonFile(join(stateDir, "subagent-tracking.json")), before, "nothing is written");
  }

  const later = await handle(piEvent(ws), host);
  assert.equal(later.account, "stopped", "a later, non-aborted result is still accounted");
});

test("pi: a successful same-session correction is accepted once", async () => {
  const { ws, host, stateDir } = piWorkspace();
  const first = await handle(piEvent(ws, { last_assistant_message: "no handback yet" }), host);
  assert.equal(first.account, "pending-correction");

  const corrected = await handle(piEvent(ws, {
    agent_id: "handle-2",                     // the handle rotated: same child session, same generation
    binding: BINDING,
  }), host);

  assert.equal(corrected.account, "stopped");
  assert.equal(corrected.handback.attempt, 2);
  assert.equal(corrected.handback.assignment, KEY, "the logical assignment, not the agent id");
  const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(tracking.agents[0].status, "stopped", "the row is found by peer + generation, not the rotated agent id");
  assert.deepEqual(Object.keys(tracking.handbacks), [KEY], "one attempt record for both runs (P3-2)");
  assert.equal(tracking.handbacks[KEY].attempts, 2);
});

test("pi: a second invalid result is terminal blocked, and acceptance is never restored", async () => {
  const { ws, host, stateDir } = piWorkspace();
  await handle(piEvent(ws, { last_assistant_message: "no handback yet" }), host);
  const second = await handle(piEvent(ws, { agent_id: "handle-2", last_assistant_message: "still no handback" }), host);

  assert.equal(second.account, "blocked");
  assert.equal(second.handback.blocked, true);
  assert.equal(second.handback.attempt, 2, "no third run");
  let tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(tracking.agents[0].status, "blocked");
  assert.deepEqual(Object.keys(tracking.handbacks), [KEY], "one attempt record across the two agent ids (P3-2)");
  assert.equal(tracking.handbacks[KEY].state, "blocked");

  const third = await handle(piEvent(ws, { binding: BINDING }), host);
  assert.equal(third.account, "blocked", "a valid result after a terminal block never promotes");
  tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(tracking.agents[0].status, "blocked");
});

test("pi: missing identity, an ended workflow and an unknown role are never retried", async () => {
  const { ws, host, stateDir } = piWorkspace();

  assert.equal(await handle(piEvent(ws, { workflow: { projectRoot: ws.project, role: "reviewer", index: 1 } }), host), null,
    "an identity with no workflowId selects nothing");
  assert.equal(await handle(piEvent(ws, { workflow: PI_PEER(ws, { role: "mystery" }), agent_type: "oh-my-beads:mystery" }), host), null,
    "an unknown role is not validated");

  writeJson(stateDir, "session.json", { active: false, mode: "mr.beads" });
  assert.equal(await handle(piEvent(ws, { last_assistant_message: "no handback" }), host), null,
    "an ended workflow is not corrected");
  const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(tracking.agents[0].status, "running", "an ended workflow leaves no stopped write");
  assert.equal(tracking.handbacks, undefined, "and no attempt record");
});

// --- 5. review-p15 findings (each fails with its fix reverted) --------------

test("review P1-1: siblings that share parentId keep their own correction budget", async () => {
  const { ws, host, stateDir } = piWorkspace();
  const sibling = (session) => ({
    projectRoot: ws.project, workflowId: PI_WORKFLOW_ID, role: "reviewer",
    parentId: "parent-1", localSessionId: session, index: 1, generation: 1, spawnMode: "review",
  });
  const a = await handle(piEvent(ws, { agent_id: "a-1", workflow: sibling("child-A"), last_assistant_message: "no handback" }), host);
  const b = await handle(piEvent(ws, { agent_id: "b-1", workflow: sibling("child-B"), last_assistant_message: "no handback" }), host);
  assert.equal(a.account, "pending-correction");
  assert.equal(b.account, "pending-correction", "child B's first failure is not charged to child A's attempt");
  assert.equal(b.handback.attempt, 1);
  const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(Object.keys(tracking.handbacks).length, 2);
  for (const k of Object.keys(tracking.handbacks)) assert.ok(!k.includes("parent-1"), `parentId is not in the key: ${k}`);
});

test("review P1-2: a new generation of the same peer starts with a fresh attempt count", async () => {
  const { ws, host } = piWorkspace();
  await handle(piEvent(ws, { last_assistant_message: "no handback" }), host);
  const g1 = await handle(piEvent(ws, { agent_id: "handle-2", last_assistant_message: "still none" }), host);
  assert.equal(g1.account, "blocked", "generation 1 is terminal");

  const g2 = await handle(piEvent(ws, {
    agent_id: "run-2",
    workflow: PI_PEER(ws, { runId: "run-2", generation: 2 }),
    binding: BINDING,
  }), host);
  assert.equal(g2.account, "stopped", "generation 2's valid handback is accepted");
  assert.equal(g2.handback.attempt, 1);
  assert.equal(g2.handback.generation, 2);
  assert.equal(g2.handback.assignment, "peer-1|child-session-1#g2");
});

test("review P1-2: a stored record of another generation under the same key is not a prior attempt", async () => {
  const { ws, host, stateDir } = piWorkspace();
  const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  tracking.handbacks = { [KEY]: { state: "blocked", attempts: 2, generation: 7 } };
  writeJson(stateDir, "subagent-tracking.json", tracking);
  const seen = await handle(piEvent(ws, { binding: BINDING }), host);
  assert.equal(seen.account, "stopped");
  assert.equal(seen.handback.attempt, 1);
});

test("review P2-1 / AC 5: context is measured through the pi host API", async () => {
  const { ws } = piWorkspace();
  const calls = [];
  const host = piHostFor(ws, {
    context: { usage: (who) => { calls.push(who); return { tokens: 1200, contextWindow: 200000, percent: 0.6 }; } },
  });
  const seen = await handle(piEvent(ws, { binding: BINDING }), host);
  assert.equal(calls.length, 1, "the host context API was called once");
  assert.deepEqual(calls[0], { sessionFile: null, localSessionId: "child-session-1", runId: "run-1" });
  assert.deepEqual(seen.context, { available: true, tokens: 1200, contextWindow: 200000, percent: 0.6 });

  const none = await handle(piEvent(ws, { binding: BINDING }), piHostFor(ws));
  assert.equal(none.context.available, false, "no host API: not measurable, never estimated");
  const broken = await handle(piEvent(ws, { binding: BINDING }),
    piHostFor(ws, { context: { usage: () => { throw new Error("boom"); } } }));
  assert.equal(broken.context.available, false);
  assert.match(broken.context.reason, /boom/);
});

test("review P2-2: readTranscript never falls back to the CC head reader on pi", async () => {
  const { readTranscript } = await import("../../scripts/core/host.mjs");
  const ws = workspace();
  const file = join(ws.root, "t.jsonl");
  writeFileSync(file, JSON.stringify({ type: "user", text: "MODE: exploration" }) + "\n");

  const broken = piHostFor(ws, { transcript: { read: () => { throw new Error("boom"); } } });
  const r1 = readTranscript(file, broken);
  assert.deepEqual(r1.lines, []);
  assert.deepEqual(r1.entries, []);
  assert.match(r1.error, /boom/);

  const nonObject = readTranscript(file, piHostFor(ws, { transcript: { read: () => null } }));
  assert.deepEqual(nonObject.entries, []);
  const missing = readTranscript(file, piHostFor(ws, { transcript: {} }));
  assert.deepEqual(missing.entries, []);
  assert.ok(missing.error);

  const cc = readTranscript(file, ccHost({ transcript: { read: () => { throw new Error("boom"); } } }));
  assert.equal(cc.entries.length, 1, "CC keeps its fallback");
});

test("review P3-1: a block marks the row of its own generation, not an earlier one with the same peer_id", async () => {
  const { ws, host, stateDir } = piWorkspace();
  writeJson(stateDir, "subagent-tracking.json", {
    agents: [
      { id: "run-1", role: "reviewer", status: "stopped", workflow: { peer_id: "peer-1", run_id: "run-1", generation: 1 } },
      { id: "run-2", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", run_id: "run-2", generation: 2 } },
    ],
  });
  const gen2 = PI_PEER(ws, { runId: "run-2", generation: 2 });
  await handle(piEvent(ws, { agent_id: "handle-a", workflow: gen2, last_assistant_message: "no handback" }), host);
  const seen = await handle(piEvent(ws, { agent_id: "handle-b", workflow: gen2, last_assistant_message: "none" }), host);
  assert.equal(seen.account, "blocked");
  const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(tracking.agents[0].status, "stopped", "generation 1's row is untouched");
  assert.equal(tracking.agents[1].status, "blocked", "generation 2's row is the one blocked");

  // Rows without a run id: the generation alone picks the row (the run id is never
  // part of the match — a resume rotates it, see the round 3 P1 test below).
  const bare = piWorkspace();
  writeJson(bare.stateDir, "subagent-tracking.json", {
    agents: [
      { id: "a-1", role: "reviewer", status: "stopped", workflow: { peer_id: "peer-1", generation: 1 } },
      { id: "a-2", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", generation: 2 } },
    ],
  });
  const gen2NoRun = PI_PEER(bare.ws, { runId: undefined, generation: 2 });
  await handle(piEvent(bare.ws, { agent_id: "handle-a", workflow: gen2NoRun, last_assistant_message: "no handback" }), bare.host);
  await handle(piEvent(bare.ws, { agent_id: "handle-b", workflow: gen2NoRun, last_assistant_message: "none" }), bare.host);
  const t2 = readJsonFile(join(bare.stateDir, "subagent-tracking.json"));
  assert.equal(t2.agents[0].status, "stopped", "no run id: generation 1's row is untouched");
  assert.equal(t2.agents[1].status, "blocked", "no run id: generation 2's row is blocked");
});

test("review round 3 P1: a resumed correction marks the tracker's row even though the run id rotated", async () => {
  const { ws, host, stateDir } = piWorkspace();
  // Spike S6: a pi-subagents resume keeps the child session and issues a NEW run id
  // (3cab4ad4 -> 0b1dc6f7), so both the row's `run_id` and the event's `agent_id` change.
  writeJson(stateDir, "subagent-tracking.json", {
    agents: [{ id: "3cab4ad4", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", run_id: "3cab4ad4", generation: 1 } }],
  });
  const first = await handle(piEvent(ws, {
    agent_id: "3cab4ad4",
    workflow: PI_PEER(ws, { runId: "3cab4ad4" }),
    last_assistant_message: "no handback",
  }), host);
  assert.equal(first.account, "pending-correction");
  assert.equal(readJsonFile(join(stateDir, "subagent-tracking.json")).agents[0].status, "running",
    "an invalid first handback writes no final stopped row");

  const resumed = await handle(piEvent(ws, {
    agent_id: "0b1dc6f7",
    workflow: PI_PEER(ws, { runId: "0b1dc6f7" }),
    binding: BINDING,
  }), host);
  assert.equal(resumed.account, "stopped", "the correction is the same assignment");
  assert.equal(resumed.handback.attempt, 2, "the rotated run id is not a new attempt");

  const tracking = readJsonFile(join(stateDir, "subagent-tracking.json"));
  assert.equal(tracking.agents.length, 1, "no second row for the resumed run id");
  assert.equal(tracking.agents[0].status, "stopped", "the resumed correction marks the tracker's row");
  assert.ok(tracking.agents[0].stopped_at, "the row carries its stop stamp");
  assert.deepEqual(Object.keys(tracking.handbacks), [KEY], "one attempt record under the assignment key");
});

test("review round 3 P2: the CC head reader keeps the partial 64 KiB tail line, so the old five-line scan is unchanged", () => {
  const ws = workspace();
  const host = ccHostFor(ws);
  const stateDir = ccStateDir(ws, host);
  writeJson(stateDir, "session.json", { active: true, mode: "mr.beads" });

  // Four complete JSONL lines, then a fifth line whose LAST byte (the closing quote
  // of a JSON string) sits exactly on 65536, then filler. The old reader read 65536
  // bytes, split on "\n" and scanned the first five lines, so the fifth element was
  // that string and `MODE: exploration` was found. Dropping the tail line loses it.
  const line = (pad) => JSON.stringify({ type: "user", message: { role: "user", content: "z".repeat(pad) } }) + "\n";
  const label = JSON.stringify("MODE: exploration");
  const first3 = [line(100), line(100), line(100)];
  const pad = 65536 - label.length - first3.reduce((n, l) => n + l.length, 0) - line(0).length;
  assert.ok(pad > 0);
  const head = first3.join("") + line(pad) + label;
  assert.equal(head.length, 65536, "the boundary lands on the closing quote of line 5");

  const transcript = join(ws.root, "agent-64k.jsonl");
  writeFileSync(transcript, head + "x".repeat(64));

  const read = readTranscriptHead(transcript, { maxBytes: 65536 });
  assert.equal(read.bytes, 65536);
  assert.equal(read.truncated, true);
  assert.deepEqual(read.lines, head.split("\n"), "the tail line is kept exactly as the old reader's split()");
  assert.equal(read.lines.length, 5);
  assert.equal(readTranscriptHead(transcript).truncated, false, "default 256 KiB head reads >64 KiB without truncation");

  const exploring = runCcShell("subagent-stop.mjs", {
    cwd: ws.project,
    agent_id: "s-1",
    agent_type: "oh-my-beads:scout",
    agent_transcript_path: transcript,
    last_assistant_message: HB_SCOUT_OK,
  }, { cwd: ws.project, ombHome: ws.ombHome });
  assert.equal(exploring.status, 0);
  assert.equal(exploring.stdout, "", "the MODE label on the boundary line is still read: no CONTEXT.md is required");
});

test("OPT-02: pi architect with spawnMode 'lite' stops cleanly without plan.md; decomposition still requires plan.md", async () => {
  const HB_ARCH_OK = [
    "Lite draft complete.",
    "HANDBACK: Architect DONE",
    "Feature: f",
    "Problem: small change",
    "Ownership-Lifecycle-Failure: worker owns edits",
    "Alternatives: none",
    "Recommendation: proceed",
    "Strongest-Counterargument: none",
    "Reversal-Conditions: scope expands",
    "Beads-Proposed: 2",
    "Is-Final-Phase: true",
  ].join("\n");

  const { ws, host } = piWorkspace();
  const lite = await handle(piEvent(ws, {
    agent_id: "run-1",
    agent_type: "oh-my-beads:architect",
    last_assistant_message: HB_ARCH_OK,
    workflow: PI_PEER(ws, { role: "architect", spawnMode: "lite" }),
  }), host);
  assert.equal(lite.account, "stopped", "MODE: lite exempts plan.md on disk");
  assert.deepEqual(lite.warnings, []);
  assert.equal(lite.handback.mode, "lite");

  const { ws: ws2, host: host2 } = piWorkspace();
  const decomp = await handle(piEvent(ws2, {
    agent_id: "run-1",
    agent_type: "oh-my-beads:architect",
    last_assistant_message: HB_ARCH_OK,
    workflow: PI_PEER(ws2, { role: "architect", spawnMode: "decomposition" }),
  }), host2);
  assert.equal(decomp.account, "pending-correction", "decomposition still demands plan.md");
  assert.ok(decomp.warnings.some((w) => w.includes("plan")), decomp.warnings.join(" | "));
});

test("AUD-18: subagent-stop validates test-engineer deliverables and handback", async () => {
  const HB_TE_OK = [
    "Tests added.",
    "HANDBACK: TestEngineer DONE",
    "Feature: f",
    "Bead: bd-9",
    "Commands:",
    "- node --test tests/auth.test.ts => exit 0",
    "Coverage: auth login & token refresh",
    "Gaps: none",
  ].join("\n");

  const HB_TE_BLOCKED = [
    "Blocked on fixture.",
    "HANDBACK: TestEngineer BLOCKED",
    "Missing: auth test fixture",
    "Evidence: tests/fixtures missing",
    "Decision-Needed: add fixture",
  ].join("\n");

  // 1. No test file modifications recorded -> pending-correction
  const { ws, host, stateDir } = piWorkspace();
  const noMods = await handle(piEvent(ws, {
    agent_id: "te-1",
    agent_type: "oh-my-beads:test-engineer",
    last_assistant_message: HB_TE_OK,
    workflow: PI_PEER(ws, { role: "test-engineer", peerId: "te-p1" }),
  }), host);
  assert.equal(noMods.account, "pending-correction", "missing test file modification blocks DONE");
  assert.ok(noMods.warnings.some((w) => w.includes("test file modifications")), noMods.warnings.join(" | "));

  // 2. Non-test file only in tool-tracking.json still fails test-engineer deliverable check
  writeJson(stateDir, "tool-tracking.json", { files_modified: ["src/auth.ts"] });
  const srcOnly = await handle(piEvent(ws, {
    agent_id: "te-2",
    agent_type: "oh-my-beads:test-engineer",
    last_assistant_message: HB_TE_OK,
    workflow: PI_PEER(ws, { role: "test-engineer", peerId: "te-p2" }),
  }), host);
  assert.equal(srcOnly.account, "pending-correction", "non-test file does not satisfy test-engineer deliverable");

  // 3. Test file recorded in tool-tracking.json + valid handback -> stopped with 0 warnings
  writeJson(stateDir, "tool-tracking.json", { files_modified: ["tests/auth.test.ts"] });
  const ok = await handle(piEvent(ws, {
    agent_id: "te-3",
    agent_type: "oh-my-beads:test-engineer",
    last_assistant_message: HB_TE_OK,
    workflow: PI_PEER(ws, { role: "test-engineer", peerId: "te-p3" }),
  }), host);
  assert.equal(ok.account, "stopped");
  assert.deepEqual(ok.warnings, []);
  assert.equal(ok.handback.valid, true);
  assert.equal(ok.handback.disposition, "TestEngineer");

  // 4. BLOCKED handback is exempt from test file modification check
  const { ws: ws2, host: host2 } = piWorkspace();
  const blocked = await handle(piEvent(ws2, {
    agent_id: "te-4",
    agent_type: "oh-my-beads:test-engineer",
    last_assistant_message: HB_TE_BLOCKED,
    workflow: PI_PEER(ws2, { role: "test-engineer", peerId: "te-p4" }),
  }), host2);
  assert.equal(blocked.account, "stopped");
  assert.deepEqual(blocked.warnings, []);
});

test("OPT-08: subagent-stop records duration_ms from injected host.now() on CC and pi", async () => {
  const startMs = Date.parse("2026-12-05T00:00:00.000Z");
  const stopMs = startMs + 12_500;

  // CC branch
  const wsCc = workspace();
  const hostCc = ccHostFor(wsCc, { now: () => stopMs });
  const dirCc = ccStateDir(wsCc, hostCc);
  writeJson(dirCc, "subagent-tracking.json", {
    agents: [{
      id: "w-dur-1",
      role: "worker",
      model: "sonnet",
      started_at: new Date(startMs).toISOString(),
      status: "running",
    }],
  });
  await handle({ cwd: wsCc.project, agent_id: "w-dur-1", agent_type: "oh-my-beads:worker" }, hostCc);
  const trackedCc = readJsonFile(join(dirCc, "subagent-tracking.json"));
  assert.equal(trackedCc.agents[0].status, "stopped");
  assert.equal(trackedCc.agents[0].duration_ms, 12500);

  // pi branch
  const wsPi = workspace();
  const hostPi = piHostFor(wsPi, { now: () => stopMs });
  const dirPi = piStateDir(wsPi, hostPi);
  writeJson(dirPi, "session.json", { active: true, mode: "mr.beads", feature_slug: "f" });
  writeJson(dirPi, "subagent-tracking.json", {
    agents: [{
      id: "r-dur-1",
      role: "reviewer",
      model: "sonnet",
      started_at: new Date(startMs).toISOString(),
      status: "running",
      workflow: { workflow_id: PI_WORKFLOW_ID, peer_id: "peer-dur-1", generation: 1 },
    }],
  });
  const resPi = await handle(piEvent(wsPi, {
    agent_id: "r-dur-1",
    agent_type: "oh-my-beads:reviewer",
    last_assistant_message: HB_REVIEW_OK,
    binding: BINDING,
    workflow: PI_PEER(wsPi, { role: "reviewer", peerId: "peer-dur-1", generation: 1, spawnMode: "review" }),
  }), hostPi);
  assert.equal(resPi.account, "stopped");
  const trackedPi = readJsonFile(join(dirPi, "subagent-tracking.json"));
  assert.equal(trackedPi.agents[0].duration_ms, 12500);
});

test("V3-04: pure validateHandback() enforces Commands: on R2 reviewer (MODE: review), not on R1", () => {
  const hbNoCmd = HB_REVIEW_OK;
  const hbWithCmd = `${HB_REVIEW_OK}\nCommands:\n- npm test => exit 0`;

  const r2Missing = validateHandback(hbNoCmd, "reviewer", "review", { ...BINDING, risk: "R2" });
  assert.equal(r2Missing.valid, false);
  assert.ok(
    r2Missing.problems.some((p) => p.includes('HANDBACK: R2 reviewer needs at least one "Commands:" line "<cmd> => exit <n>".')),
    `expected R2 reviewer Commands problem, got ${JSON.stringify(r2Missing.problems)}`,
  );

  const r2Ok = validateHandback(hbWithCmd, "reviewer", "review", { ...BINDING, risk: "R2" });
  assert.equal(r2Ok.valid, true, JSON.stringify(r2Ok.problems));

  const r1NoCmd = validateHandback(hbNoCmd, "reviewer", "review", { ...BINDING, risk: "R1" });
  assert.equal(r1NoCmd.valid, true, JSON.stringify(r1NoCmd.problems));
});

test("V3-04: pi handle() reads reviews/<bead>.json risk for R2 reviewer and records verifier (MODE: batch) into hook-health.json", async () => {
  const ws = workspace();
  const stopMs = Date.parse("2026-12-05T01:00:00.000Z");
  const host = piHostFor(ws, { now: () => stopMs });
  const dir = piStateDir(ws, host);
  writeJson(dir, "session.json", { active: true, mode: "mr.beads", feature_slug: "feat-v3" });
  writeJson(join(dir, "reviews"), "bd-1.json", { bead: "bd-1", risk: "R2", seats: ["reviewer"] });

  const r2Blocked = await handle(piEvent(ws, {
    agent_id: "rv-r2-1",
    agent_type: "oh-my-beads:reviewer",
    last_assistant_message: HB_REVIEW_OK,
    binding: BINDING,
    workflow: PI_PEER(ws, { role: "reviewer", peerId: "peer-r2", generation: 1, spawnMode: "review" }),
  }), host);
  assert.equal(r2Blocked.account, "pending-correction");
  assert.ok(r2Blocked.handback.problems.some((p) => p.includes('R2 reviewer needs at least one "Commands:"')));

  const hbBatch = [
    "Batch verified.",
    "HANDBACK: Reviewer APPROVE",
    "Phase-Review: feat-v3 2",
    "Counts: P1=0 P2=0 P3=0",
    "Commands:",
    "- npm test => exit 0",
  ].join("\n");
  const bvRes = await handle(piEvent(ws, {
    agent_id: "ver-batch-2",
    agent_type: "oh-my-beads:verifier",
    last_assistant_message: hbBatch,
    workflow: PI_PEER(ws, { role: "verifier", peerId: "peer-bv-2", generation: 1, spawnMode: "batch" }),
  }), host);
  assert.equal(bvRes.account, "stopped");
  const health = readJsonFile(join(dir, "hook-health.json"));
  assert.deepEqual(health.batch_verifiers["2"], {
    result: "APPROVE",
    commands_ok: true,
    phase_review: "feat-v3 2",
    ts: new Date(stopMs).toISOString(),
  });
});
