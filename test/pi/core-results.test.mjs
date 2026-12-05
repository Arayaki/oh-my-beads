/**
 * pi port P1.6 — the PostToolUse core: the extraction, the per-call SLP context,
 * and the pi results path (CONTRACTS C2, C3, C4).
 *
 *   node --test test/pi/core-results.test.mjs
 *   npm run test:pi
 *
 * What is pinned here:
 *  - the core is pure (no stdin, no stdout, no exit, no process state, no
 *    console) and `handle` is its only entry point; the CC shell is a thin
 *    wrapper that prints what the core returns, and its output is unchanged;
 *  - the SLP context is per call: a repeated-poll AP-6 warning never leaks into
 *    the next event, and two interleaved events keep their own context;
 *  - pi records server delivery and a *provisional* seat receipt, and promotion
 *    stays parent-owned: a receipt is promotable only when seat, round, candidate
 *    digest, explicit Counts, sender peer and generation, and the C3 permit all
 *    bind. No delivery alone promotes a pi verdict;
 *  - C3 drift — the actual input or the actual issuer is not the recorded permit
 *    — taints the receipt;
 *  - C4 reserve: a partial grant is recorded as partial, a malformed response
 *    stays unverified, and neither is read as the whole request.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost, piHost } from "../../scripts/core/host.mjs";
import { handle } from "../../scripts/core/post-tool-verifier.mjs";
import { handle as subagentStop, validateHandback } from "../../scripts/core/subagent-stop.mjs";
import { updateReview } from "../../scripts/review-state.mjs";
import { resolveStateDir, getProjectStateRoot } from "../../scripts/state-tools/resolve-state-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = join(here, "..", "..", "scripts");
const CORE = join(scriptsDir, "core", "post-tool-verifier.mjs");
const SHELL = join(scriptsDir, "post-tool-verifier.mjs");

// --- fixtures ---------------------------------------------------------------

/** One throwaway project + OMB_HOME pair per test. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-core-results-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const ccHostFor = (ws, overrides = {}) =>
  ccHost({ env: { OMB_HOME: ws.ombHome }, projectDir: ws.project, ...overrides });

const piHostFor = (ws, overrides = {}) =>
  piHost({ env: { OMB_HOME: ws.ombHome }, projectDir: ws.project, ...overrides });

const WORKFLOW_ID = "root-session";

/** The pi workflow dir: the selector keys it by projectRoot + workflowId (C1). */
const piStateDir = (ws, host) => join(getProjectStateRoot(ws.project, host), "sessions", WORKFLOW_ID);

const ccStateDir = (ws, host) => resolveStateDir(ws.project, {}, host).stateDir;

/** The parent-issued identity of a reviewer child on pi (C1/C2). */
const PEER = (ws, extra = {}) => ({
  projectRoot: ws.project, workflowId: WORKFLOW_ID, role: "reviewer",
  rootEpoch: "epoch-1", peerId: "peer-1", runId: "run-1", index: 1, generation: 2,
  localSessionId: "peer-session",
  ...extra,
});

function writeJson(dir, name, value) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2));
}

const readJsonFile = (path) => {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
};

const contextOf = (out) => out?.hookSpecificOutput?.additionalContext ?? null;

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

/** Seed an active pi workflow with a frozen review for bd-1 and the parent's assignment rows. */
function seedPi(ws, {
  seats = ["reviewer"], round = 2, candidate = "abc123", status = "frozen", agents,
} = {}) {
  const host = piHostFor(ws);
  const dir = piStateDir(ws, host);
  writeJson(dir, "session.json", { active: true, mode: "mr.beads", current_phase: "phase_6_review" });
  writeJson(dir, "subagent-tracking.json", {
    agents: agents ?? [{
      id: "peer-1", role: "reviewer", status: "running",
      workflow: { peer_id: "peer-1", generation: 2, local_session_id: "peer-session" },
    }],
  });
  updateReview(dir, "bd-1", (rec) => {
    rec.round = round;
    rec.seats = seats;
    rec.candidate = candidate;
    rec.status = status;
  }, host);
  return { host, dir };
}

const reviewOf = (dir) => readJsonFile(join(dir, "reviews", "bd-1.json"));

// --- the msg (verdict) event ------------------------------------------------

const MSG_BODY = (extra = {}) => {
  const fields = { Seat: "reviewer", Round: "2", Candidate: "abc123", Counts: "P1=0 P2=1 P3=0", ...extra };
  return Object.entries(fields)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
};

/**
 * A delivered verdict on pi: the `msg` tool result, the sender's identity, and the
 * permit the host recorded for the call (C3).
 */
function msgEvent(ws, { subj = "[APPROVE] bd-1", body = MSG_BODY(), overrides = {} } = {}) {
  const toolInput = { thread: "bd-1", subj, body };
  return {
    tool_name: "mcp__beads-village__msg",
    tool_input: toolInput,
    tool_response: JSON.stringify({ id: "m-1", ok: true }),
    workflow: PEER(ws),
    agent_type: "oh-my-beads:reviewer",
    permit: {
      target: "mcp__beads-village__msg", args: toolInput,
      caller: "peer-1", role: "oh-my-beads:reviewer", generation: 2,
    },
    ...overrides,
  };
}

/** Deliver one event to a fresh, seeded pi workspace and read the receipt back. */
async function deliver(ws, event, seedOptions = {}) {
  const { host, dir } = seedPi(ws, seedOptions);
  const out = await handle(event, host);
  const rec = reviewOf(dir);
  return { out, rec, dir, receipt: rec?.receipts?.[0] ?? null };
}

/** A receipt's promotion fields must be untouched: delivery never promotes. */
function assertNotPromoted(rec, label) {
  assert.equal(rec.status, "frozen", `${label}: the review stays frozen until the parent promotes`);
  assert.deepEqual(rec.seats_returned, {}, `${label}: no seat is returned by a delivery`);
  assert.equal(rec.decision, null, `${label}: no decision is recorded by a delivery`);
  for (const r of rec.receipts || []) {
    assert.equal(r.provisional, true, `${label}: a receipt is provisional`);
    assert.equal(r.promoted, false, `${label}: a receipt is never promoted by the hook`);
    assert.equal(r.valid, false, `${label}: only the parent sets valid, after the handback (C2/C6)`);
  }
}

/** C2 peer write scope: a verdict from an unverified assignment writes nothing at all. */
function assertNoWrite(rec, label) {
  assert.equal((rec.receipts || []).length, 0, `${label}: no receipt is written`);
  assert.deepEqual(rec.facts || [], [], `${label}: no fact is written`);
  assertNotPromoted(rec, label);
}

// --- 1. the core, and the shell that prints it ------------------------------

/**
 * Remove `//` and `/* ... *\/` comments from JS source, respecting quoted strings,
 * so a source scan reads code only. Small on purpose: the scanned file has no
 * comment marker inside a regex.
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

test("the PostToolUse core is pure and its module state carries no SLP context", () => {
  const source = readFileSync(CORE, "utf8");
  const code = stripComments(source);
  for (const forbidden of ["process.", "console.", "require("]) {
    assert.ok(!code.includes(forbidden), `scripts/core/post-tool-verifier.mjs must not reference ${forbidden}`);
  }
  // P1.6: the SLP context is this call's, so it cannot be a module-level binding.
  assert.ok(!/^(let|var)\s+slpContext/m.test(code), "slpContext must not be module state");
  assert.ok(!/\bslpContext\b/.test(code), "the old module-level slpContext name must not survive in code");

  // The CC shell is only the stdin/stdout shell: the behaviour is in the core.
  const shell = readFileSync(SHELL, "utf8");
  assert.match(shell, /handle\(/, "the shell calls the core");
  for (const gone of ["handleReviewState", "applyVerdict", "beadsVillageCommand"]) {
    assert.ok(!shell.includes(gone), `the CC shell must not keep ${gone}`);
  }
});

test("CC: the shell output is unchanged for a pass, a failure, clipping and unparseable input", () => {
  const ws = workspace();
  try {
    const host = ccHostFor(ws);
    writeJson(ccStateDir(ws, host), "session.json", { active: true, mode: "mr.beads" });
    const run = (event) => runCcShell("post-tool-verifier.mjs", event, { cwd: ws.project, ombHome: ws.ombHome });

    const pass = run({ tool_name: "Bash", tool_response: "all good" });
    assert.equal(pass.status, 0, pass.stderr);
    assert.equal(pass.stdout.trim(), '{"continue":true,"hookSpecificOutput":{"hookEventName":"PostToolUse"}}',
      "a clean call still prints the bare PostToolUse note");

    const fail = run({ tool_name: "Bash", tool_response: "FAIL: 3 tests failed" });
    const failureText = contextOf(JSON.parse(fail.stdout));
    assert.match(failureText, /^\[oh-my-beads\] Tool failure detected: FAIL$/m, failureText);
    assert.match(failureText, /^Phase: unknown$/m, "the Phase line of the failure warning is unchanged");
    assert.match(failureText, /^Total failures this session: 1$/m, failureText);

    const clipped = runCcShell("post-tool-verifier.mjs", { tool_name: "Bash", tool_response: "x".repeat(15000) }, {
      cwd: ws.project, ombHome: ws.ombHome,
    });
    assert.equal(contextOf(JSON.parse(clipped.stdout)),
      "[oh-my-beads] Output clipped from 15000 to 12000 chars.", "the clip note is unchanged");

    const garbage = runCcShell("post-tool-verifier.mjs", "not json", { cwd: ws.project, ombHome: ws.ombHome });
    assert.equal(garbage.stdout.trim(), '{"continue":true,"hookSpecificOutput":{"hookEventName":"PostToolUse"}}',
      "unparseable stdin still prints the bare note");
  } finally {
    ws.cleanup();
  }
});

test("CC: OMB_MAX_OUTPUT_CHARS still sets the clipping budget from the host env", () => {
  const ws = workspace();
  try {
    const host = ccHostFor(ws, { env: { OMB_HOME: ws.ombHome, OMB_MAX_OUTPUT_CHARS: "50" } });
    writeJson(ccStateDir(ws, host), "session.json", { active: true, mode: "mr.beads" });
    const r = spawnSync(process.execPath, [SHELL], {
      input: JSON.stringify({ tool_name: "Bash", tool_response: "x".repeat(80) }),
      encoding: "utf8",
      cwd: ws.project,
      env: { ...process.env, OMB_HOME: ws.ombHome, OMB_MAX_OUTPUT_CHARS: "50" },
    });
    assert.equal(contextOf(JSON.parse(r.stdout)), "[oh-my-beads] Output clipped from 80 to 50 chars.", r.stdout);
  } finally {
    ws.cleanup();
  }
});

// --- 2. the SLP context is per call ----------------------------------------

const reserveEvent = (ws, { paths, response }) => ({
  tool_name: "mcp__beads-village__reserve",
  tool_input: { paths, reason: "bead:bd-1" },
  tool_response: JSON.stringify(response),
  workflow: PEER(ws, { role: "worker" }),
  agent_type: "oh-my-beads:worker",
});

/** The same read-only poll, repeated; AP-6 fires on the fifth. */
const pollEvent = (ws, status = "open") => ({
  tool_name: "mcp__beads-village__ls",
  tool_input: { status },
  tool_response: JSON.stringify([]),
  // The poll counter is workflow-wide health: only the root writes it (option B).
  workflow: { projectRoot: ws.project, workflowId: WORKFLOW_ID, role: "lead", localSessionId: WORKFLOW_ID, localCwd: ws.project },
});

test("the SLP context is per call: a repeated-poll warning does not leak into the next event", async () => {
  const ws = workspace();
  try {
    const { host } = seedPi(ws);
    const outputs = [];
    for (let i = 0; i < 5; i += 1) outputs.push(await handle(pollEvent(ws), host));
    assert.match(contextOf(outputs[4]) ?? "", /AP-6/, "the fifth identical poll warns");
    for (let i = 0; i < 4; i += 1) assert.equal(contextOf(outputs[i]), null, `poll ${i + 1} is silent`);

    // A different call in the same process, one that has no context of its own:
    // it must not inherit the previous call's warning (that is what module state did).
    const next = await handle(reserveEvent(ws, {
      paths: ["src/a.ts"], response: { granted: ["src/a.ts"] },
    }), host);
    assert.ok(!(contextOf(next) ?? "").includes("AP-6"),
      `the AP-6 warning must not leak into the next call: ${contextOf(next)}`);
    assert.equal(contextOf(next), null, "a reserve call has no context of its own");
  } finally {
    ws.cleanup();
  }
});

test("two interleaved events keep their own SLP context", async () => {
  const ws = workspace();
  try {
    const { host } = seedPi(ws);
    for (let i = 0; i < 4; i += 1) await handle(pollEvent(ws), host);

    // Both calls are in flight in the same tick: the fifth poll of the first bead and
    // the first poll of a different one.
    const [a, b] = await Promise.all([
      handle(pollEvent(ws), host),
      handle(pollEvent(ws, "ready"), host),
    ]);
    assert.match(contextOf(a) ?? "", /AP-6/, "the fifth poll of the first call keeps its warning");
    assert.ok(!(contextOf(b) ?? "").includes("AP-6"), `the interleaved first poll has none: ${contextOf(b)}`);
  } finally {
    ws.cleanup();
  }
});

// --- 3. pi delivery is provisional (C2) ------------------------------------

test("pi: a matching delivered verdict becomes a provisional receipt and never promotes", async () => {
  const ws = workspace();
  try {
    const { rec, receipt } = await deliver(ws, msgEvent(ws));
    assert.ok(receipt, "the delivery is recorded");
    assert.equal(receipt.binds, true, `expected a bound receipt, got ${receipt.reason}`);
    assert.equal(receipt.valid, false, "C2: a bound receipt is still not a promotion");
    assert.equal(receipt.reason, null);
    assert.equal(receipt.seat, "reviewer");
    assert.equal(receipt.round, 2);
    assert.equal(receipt.candidate, "abc123");
    assert.equal(receipt.verdict, "APPROVE");
    assert.equal(receipt.counts, "P1=0 P2=1 P3=0");
    assert.equal(receipt.peer, "peer-1");
    assert.equal(receipt.peer_session, "peer-session", "the verified child session is recorded (S6)");
    assert.equal(receipt.generation, 2);
    assert.equal(receipt.expected_peer, "peer-1");
    assert.equal(receipt.expected_session, "peer-session");
    assert.equal(receipt.expected_generation, 2);
    assert.equal(receipt.delivery, "msg", "what arrived is a server delivery");
    assertNotPromoted(rec, "matching verdict");
  } finally {
    ws.cleanup();
  }
});

test("pi: missing Counts, a missing digest and a tainted digest are each refused", async () => {
  const cases = [
    ["no Counts line", { body: MSG_BODY({ Counts: null }) }, "counts-missing"],
    ["Counts without numbers", { body: MSG_BODY({ Counts: "none" }) }, "counts-missing"],
    ["no Candidate", { body: MSG_BODY({ Candidate: null }) }, "digest-missing"],
    ["another candidate", { body: MSG_BODY({ Candidate: "deadbeef" }) }, "digest-mismatch"],
  ];
  for (const [label, options, reason] of cases) {
    const ws = workspace();
    try {
      const { rec, receipt } = await deliver(ws, msgEvent(ws, options));
      assert.ok(receipt, `${label}: the delivery is still recorded`);
      assert.equal(receipt.valid, false, `${label}: it cannot promote`);
      assert.equal(receipt.binds, false, `${label}: its fields do not bind`);
      assert.equal(receipt.reason, reason, `${label}: reason`);
      assert.ok((rec.facts || []).some((f) => f.fact === reason), `${label}: the bead record is tainted with ${reason}`);
      assertNotPromoted(rec, label);
    } finally {
      ws.cleanup();
    }
  }
});

test("pi: a receipt from a peer that is not the seat, or from a stale generation, is refused", async () => {
  // A worker's identity claiming the reviewer seat.
  let ws = workspace();
  try {
    const event = msgEvent(ws, {
      overrides: {
        workflow: PEER(ws, { role: "worker", peerId: "peer-2", runId: "run-2" }),
        agent_type: "oh-my-beads:worker",
        permit: { target: "mcp__beads-village__msg", args: { thread: "bd-1", subj: "[APPROVE] bd-1", body: MSG_BODY() }, caller: "peer-2", role: "oh-my-beads:worker", generation: 2 },
      },
    });
    const agents = [
      { id: "peer-1", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", generation: 2, local_session_id: "peer-session" } },
      { id: "peer-2", role: "worker", status: "running", workflow: { peer_id: "peer-2", generation: 2, local_session_id: "peer-session" } },
    ];
    const { rec, receipt } = await deliver(ws, event, { agents });
    assert.equal(receipt.valid, false);
    assert.equal(receipt.reason, "wrong-peer", "a worker cannot return the reviewer's verdict");
    assertNotPromoted(rec, "wrong peer");
  } finally {
    ws.cleanup();
  }

  // The same peer, but its identity claims a generation the parent never issued.
  ws = workspace();
  try {
    const event = msgEvent(ws, {
      overrides: {
        workflow: PEER(ws, { generation: 3 }),
        permit: { target: "mcp__beads-village__msg", args: { thread: "bd-1", subj: "[APPROVE] bd-1", body: MSG_BODY() }, caller: "peer-1", role: "oh-my-beads:reviewer", generation: 3 },
      },
    });
    const { rec, receipt } = await deliver(ws, event);
    assert.equal(receipt, null, "generation 3 is not an assignment the parent recorded");
    assertNoWrite(rec, "wrong generation");
  } finally {
    ws.cleanup();
  }

  // P1-1: one assignment, two generations. A delivery from the superseded generation
  // must not inherit the seat, even though a row for that generation still exists.
  ws = workspace();
  try {
    const event = msgEvent(ws, {
      overrides: {
        workflow: PEER(ws, { generation: 1, runId: "run-old", localSessionId: "sess-old" }),
        permit: { target: "mcp__beads-village__msg", args: { thread: "bd-1", subj: "[APPROVE] bd-1", body: MSG_BODY() }, caller: "peer-1", role: "oh-my-beads:reviewer", generation: 1 },
      },
    });
    const { rec, receipt } = await deliver(ws, event, {
      agents: [
        { id: "peer-1", role: "reviewer", status: "stopped", workflow: { peer_id: "peer-1", generation: 1, run_id: "run-old", local_session_id: "sess-old" } },
        { id: "peer-1", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", generation: 2, run_id: "run-new", local_session_id: "sess-new" } },
      ],
    });
    assert.equal(receipt, null, "a superseded generation cannot deliver the seat (the current assignment is generation 2, not 1)");
    assertNoWrite(rec, "stale generation");

    // The current generation of the same assignment does bind (the same rows, reversed).
    const ws2 = workspace();
    try {
      const current = await deliver(ws2, msgEvent(ws2, {
        overrides: { workflow: PEER(ws2, { generation: 2, runId: "run-new", localSessionId: "sess-new" }) },
      }), {
        agents: [
          { id: "peer-1", role: "reviewer", status: "stopped", workflow: { peer_id: "peer-1", generation: 1, run_id: "run-old", local_session_id: "sess-old" } },
          { id: "peer-1", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", generation: 2, run_id: "run-new", local_session_id: "sess-new" } },
        ],
      });
      assert.equal(current.receipt.binds, true, `the current generation binds: ${current.receipt.reason}`);
    } finally {
      ws2.cleanup();
    }
  } finally {
    ws.cleanup();
  }

  // A sender the parent never started.
  ws = workspace();
  try {
    const event = msgEvent(ws, {
      overrides: {
        workflow: PEER(ws, { peerId: "stray", runId: "run-stray" }),
        permit: { target: "mcp__beads-village__msg", args: { thread: "bd-1", subj: "[APPROVE] bd-1", body: MSG_BODY() }, caller: "stray", role: "oh-my-beads:reviewer", generation: 2 },
      },
    });
    const { rec, receipt } = await deliver(ws, event);
    assert.equal(receipt, null, "an unassigned sender cannot return a seat");
    assertNoWrite(rec, "unknown peer");
  } finally {
    ws.cleanup();
  }
});

// --- 4. C3 drift ------------------------------------------------------------

test("pi: an actual call that is not the recorded permit taints the receipt (C3)", async () => {
  // Input drift: the body that arrived is not the body that was allowed.
  let ws = workspace();
  try {
    const event = msgEvent(ws);
    event.tool_input = { ...event.tool_input, body: MSG_BODY({ Counts: "P1=0 P2=0 P3=0" }) };
    const { rec, receipt } = await deliver(ws, event);
    assert.equal(receipt.valid, false);
    assert.equal(receipt.reason, "input-drift", "the delivered call is not the allowed call");
    assert.ok((rec.facts || []).some((f) => f.fact === "input-drift"), "the bead record carries the drift fact");
    assertNotPromoted(rec, "input drift");
  } finally {
    ws.cleanup();
  }

  // Issuer drift: the args match, the sender does not.
  ws = workspace();
  try {
    const event = msgEvent(ws);
    event.permit = { ...event.permit, caller: "peer-9", generation: 7 };
    const { rec, receipt } = await deliver(ws, event);
    assert.equal(receipt.reason, "issuer-drift", "another issuer recorded the permit");
    assertNotPromoted(rec, "issuer drift");
  } finally {
    ws.cleanup();
  }

  // No permit at all: a beads call that was never allowlisted cannot promote either.
  ws = workspace();
  try {
    const event = msgEvent(ws);
    delete event.permit;
    const { receipt } = await deliver(ws, event);
    assert.equal(receipt.reason, "no-permit", "an unrecorded dispatch cannot promote");
  } finally {
    ws.cleanup();
  }
});

// --- 5. delivery plus handback (C2/C6 seam) --------------------------------

const BINDING = { bead: "bd-1", round: 2, seat: "reviewer", candidate: "abc123", counts: { p1: 0, p2: 1, p3: 0 } };

const HB_OK = [
  "Verdict in this message.",
  "HANDBACK: Reviewer APPROVE",
  "Bead: bd-1",
  "Round: 2",
  "Seat: reviewer",
  "Candidate: abc123",
  "Counts: P1=0 P2=1 P3=0",
].join("\n");

test("pi: no delivery alone promotes; a valid receipt needs its matching handback, and a broken or aborted one promotes nothing", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seedPi(ws);

    // 1. The delivery arrives and is recorded as provisional.
    await handle(msgEvent(ws), host);
    const delivered = reviewOf(dir);
    assert.equal(delivered.receipts[0].binds, true, "the receipt binds");
    assert.equal(delivered.receipts[0].valid, false, "C2: binding is not promotion");
    assertNotPromoted(delivered, "delivery alone");

    // 2. An invalid handback does not promote it, and the parent charges it as a correction.
    const bad = await subagentStop({
      agent_type: "oh-my-beads:reviewer",
      last_assistant_message: HB_OK.replace("Counts: P1=0 P2=1 P3=0", "Counts: none"),
      workflow: PEER(ws), binding: BINDING,
    }, host);
    assert.equal(bad.account, "pending-correction", `an invalid handback is a correction, not a stop: ${JSON.stringify(bad)}`);
    const afterBad = reviewOf(dir);
    assertNotPromoted(afterBad, "invalid handback");
    assert.equal(afterBad.receipts.length, 1, "the bad handback adds no receipt of its own");

    // 3. An aborted stop is never retried, records nothing and promotes nothing either.
    const aborted = await subagentStop({
      agent_type: "oh-my-beads:reviewer",
      last_assistant_message: HB_OK,
      workflow: PEER(ws, { aborted: true }), binding: BINDING,
    }, host);
    assert.equal(aborted, null, "an aborted stop writes nothing and is never corrected");
    assertNotPromoted(reviewOf(dir), "aborted handback");

    // 4. The matching handback is what the parent may promote: the pure validator binds it.
    assert.deepEqual(validateHandback(HB_OK, "reviewer", null, BINDING).problems, [],
      "the matching handback binds the receipt the delivery left");
    // ... and the hook still promoted nothing: promotion is the parent's (C6, ohmybeads-wms).
    assertNotPromoted(reviewOf(dir), "matching handback");
  } finally {
    ws.cleanup();
  }
});

// --- 6. C4 reserve ----------------------------------------------------------

test("pi: a partial reserve is recorded as partial, never as the whole request (C4)", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seedPi(ws, { seats: [], status: "open" });
    await handle(reserveEvent(ws, {
      paths: ["src/a.ts", "src/b.ts"],
      response: { granted: ["src/a.ts"], denied: ["src/b.ts"] },
    }), host);
    const rec = reviewOf(dir);
    const reservation = rec.reservations[0];
    assert.deepEqual(reservation.paths, ["src/a.ts"], "only the granted path is recorded");
    assert.equal(reservation.partial, true, "the grant is partial");
    const fact = (rec.facts || []).find((f) => f.fact === "partial-grant");
    assert.ok(fact, "a partial grant is a fact on the record");
    assert.match(fact.detail, /src\/b\.ts/, "the fact names what was refused");
  } finally {
    ws.cleanup();
  }
});

test("pi: a grant that covers the request is not partial, and an unreadable answer stays unverified (C4)", async () => {
  // Full grant.
  let ws = workspace();
  try {
    const { host, dir } = seedPi(ws, { seats: [], status: "open" });
    await handle(reserveEvent(ws, {
      paths: ["src/a.ts"], response: { granted: ["src/a.ts"] },
    }), host);
    const rec = reviewOf(dir);
    assert.deepEqual(rec.reservations[0].paths, ["src/a.ts"]);
    assert.ok(!rec.reservations[0].partial, "a full grant is not partial");
    assert.ok(!(rec.facts || []).some((f) => f.fact === "partial-grant"), "and writes no partial fact");
  } finally {
    ws.cleanup();
  }

  // Text-only response: no grant list at all.
  ws = workspace();
  try {
    const { host, dir } = seedPi(ws, { seats: [], status: "open" });
    await handle({
      tool_name: "mcp__beads-village__reserve",
      tool_input: { paths: ["src/a.ts"], reason: "bead:bd-1" },
      tool_response: "Reserved.",
      workflow: PEER(ws, { role: "worker" }),
      agent_type: "oh-my-beads:worker",
    }, host);
    const rec = reviewOf(dir);
    assert.deepEqual(rec.reservations[0].paths, ["src/a.ts"], "the requested path stands in for an unreadable grant");
    assert.ok((rec.facts || []).some((f) => f.fact === "unverified-grant"), "it is recorded as unverified");
    assert.ok(!rec.reservations[0].partial, "unverified is not partial");
  } finally {
    ws.cleanup();
  }
});

// --- 7. an unbound pi caller records nothing (C1) ---------------------------

test("pi: an unbound caller records nothing at all", async () => {
  const ws = workspace();
  try {
    const host = piHostFor(ws);
    const out = await handle({ tool_name: "Bash", tool_input: { command: "ls" }, tool_response: "x" }, host);
    assert.equal(contextOf(out), null);
    assert.ok(!existsSync(join(ws.ombHome, "projects")), "no state root is created for a caller with no workflow");
  } finally {
    ws.cleanup();
  }
});

// --- 8. a pi peer writes only its own bead-scoped review data (C1/C2) -------
//
// P1-2 of review-p16 asked for a blanket `out(null)` on a peer event. That would
// kill the whole review-state path, which is driven by peer events (C2: PostToolUse
// records the provisional seat receipt; C4: the worker's reserve grant). The narrow
// gate: a peer writes its reserve grant, its write digest and its provisional
// receipt, and never the workflow's own session state.

/** Only what the root owns: the session and the parent's tracking rows. */
function seedPeerOnly(ws) {
  const host = piHostFor(ws);
  const dir = piStateDir(ws, host);
  writeJson(dir, "session.json", { active: true, mode: "mr.beads", current_phase: "phase_6_review" });
  writeJson(dir, "subagent-tracking.json", {
    agents: [{
      id: "peer-1", role: "worker", status: "running",
      workflow: { peer_id: "peer-1", generation: 2, local_session_id: "peer-session" },
    }],
  });
  return { host, dir };
}

/** Every root-owned file of the workflow, as text, so a peer can be shown to leave them alone. */
function rootState(dir) {
  const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null);
  return {
    session: read("session.json"),
    tracking: read("tool-tracking.json"),
    health: read("hook-health.json"),
    reviews: existsSync(join(dir, "reviews")) ? readdirSync(join(dir, "reviews")).sort() : [],
  };
}

test("pi: a peer's ordinary tool event writes none of the workflow's own state", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seedPeerOnly(ws);
    const before = rootState(dir);
    const projectMemory = join(getProjectStateRoot(ws.project, host), "project-memory.json");

    // A read: the root path would record a hot path and a tracking row.
    const out = await handle({
      tool_name: "Read",
      tool_input: { file_path: join(ws.project, "src", "a.ts") },
      tool_response: "const a = 1;\n",
      workflow: PEER(ws, { role: "worker" }),
      agent_type: "oh-my-beads:worker",
    }, host);
    assert.equal(contextOf(out), null, "a peer gets no root warning");
    assert.deepEqual(rootState(dir), before, "a peer leaves session.json, tool-tracking.json and hook-health.json alone");
    assert.ok(!existsSync(projectMemory), "a peer records no project memory");

    // A failure: the root path would count it in session.json and warn.
    const failed = await handle({
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      tool_response: "Error: boom\n",
      workflow: PEER(ws, { role: "worker" }),
      agent_type: "oh-my-beads:worker",
    }, host);
    assert.equal(contextOf(failed), null, "a peer gets no failure notice: the counters are the root's");
    assert.deepEqual(rootState(dir), before, "a peer's failure writes no session or tracking state");
  } finally {
    ws.cleanup();
  }
});

test("pi: a peer records its reserve, its write and its receipt, and nothing root-owned", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seedPi(ws, {
      agents: [{
        id: "peer-1", role: "reviewer", status: "running",
        workflow: { peer_id: "peer-1", generation: 2, local_session_id: "peer-session" },
      }],
    });
    const session = readFileSync(join(dir, "session.json"), "utf8");

    // C4: the peer's own reserve grant, keyed by the verified peer identity even
    // though the payload carries no `agent_id` at all (the run id is not a key).
    await handle({
      tool_name: "mcp__beads-village__reserve",
      tool_input: { paths: [join(ws.project, "src", "a.ts")], reason: "bead:bd-1" },
      tool_response: "Reserved.",
      workflow: PEER(ws, { role: "reviewer" }),
      agent_type: "oh-my-beads:reviewer",
    }, host);
    const reserved = reviewOf(dir);
    assert.equal(reserved.reservations.length, 1, "the peer's reserve grant is recorded");
    assert.equal(reserved.reservations[0].agent_id, "peer-1", "keyed by the verified peer, not by tool input");
    assert.equal(readFileSync(join(dir, "session.json"), "utf8"), session, "a peer writes no session state");
    assert.ok(!existsSync(join(dir, "tool-tracking.json")), "a peer creates no tool-tracking file");

    // The peer's write is a bead-scoped record and voids the frozen candidate.
    await handle({
      tool_name: "Write",
      tool_input: { file_path: join(ws.project, "src", "a.ts"), content: "const a = 2;\n" },
      tool_response: "ok",
      workflow: PEER(ws, { role: "reviewer" }),
      agent_type: "oh-my-beads:reviewer",
    }, host);
    const written = reviewOf(dir);
    assert.equal(written.writes.length, 1, "the peer's write is recorded");
    assert.equal(written.writes[0].agent_id, "peer-1", "the write is keyed by the verified peer");
    assert.equal(written.review_voided, true, "a peer write after the freeze voids the candidate");
    assert.ok(!existsSync(join(dir, "tool-tracking.json")), "still no tool-tracking file");
    assert.equal(readFileSync(join(dir, "session.json"), "utf8"), session, "still no session state");

    // C2: the reviewer's delivery, still bead-scoped only.
    await handle(msgEvent(ws), host);
    const delivered = reviewOf(dir);
    assert.equal(delivered.receipts.length, 1, "the peer's provisional receipt is recorded");
    assert.equal(delivered.receipts[0].binds, true, "it binds the record and the assignment");
    assert.ok(!existsSync(join(dir, "tool-tracking.json")), "a peer msg creates no tool-tracking file");
    assert.equal(readFileSync(join(dir, "session.json"), "utf8"), session, "a peer msg writes no session state");
  } finally {
    ws.cleanup();
  }
});

test("pi: a peer event the selector cannot verify writes nothing", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seedPeerOnly(ws);
    const before = rootState(dir);
    const out = await handle(msgEvent(ws, {
      overrides: { workflow: PEER(ws, { workflowId: "" }) },
    }), host);
    assert.equal(contextOf(out), null);
    assert.deepEqual(rootState(dir), before, "an unverifiable identity writes no reviews, session or tracking state");
    assert.ok(!existsSync(join(dir, "reviews")), "no review record is created for an unverified caller");
  } finally {
    ws.cleanup();
  }
});

test("OPT-04: post-tool-verifier records mode on [ROUND-REVIEW] in hook-health.json", async () => {
  const ws = workspace();
  try {
    const host = ccHostFor(ws);
    const dir = ccStateDir(ws, host);
    writeJson(dir, "session.json", { active: true, mode: "mr.beads", current_phase: "phase_6_review" });

    await handle({
      tool_name: "mcp__beads-village__msg",
      tool_input: {
        subj: "[ROUND-REVIEW] slug 1",
        to: "all",
        body: "Seats: none\nMode: skipped-r0-r1\nReason: all R0/R1 passed batch",
      },
      tool_response: "Sent.",
      cwd: ws.project,
    }, host);

    const health = readJsonFile(join(dir, "hook-health.json"));
    assert.equal(health?.rounds?.["1"]?.review?.seats, "none");
    assert.equal(health?.rounds?.["1"]?.review?.mode, "skipped-r0-r1");
    assert.equal(health?.rounds?.["1"]?.review?.reason, "all R0/R1 passed batch");
  } finally {
    ws.cleanup();
  }
});
