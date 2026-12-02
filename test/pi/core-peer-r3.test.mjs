/**
 * pi port P1.6, round 3 — physical child-session binding and the peer write scope.
 *
 *   node --test test/pi/core-peer-r3.test.mjs
 *
 *  - P1-1: a receipt binds only when the delivering child's physical session
 *    (local session id, and canonical session file when either side names one) is
 *    verified and equal to the one the parent recorded. A missing or contradictory
 *    session means `binds: false`.
 *  - P1-2: a peer writes only bead-scoped provisional data (its reserve grant, its
 *    write digest, its provisional receipt). It never reaches status, seats_returned,
 *    decision or the workflow-wide hook-health counters.
 *  - P2: same peer + same generation + a different physical child session => no bind.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { piHost } from "../../scripts/core/host.mjs";
import { handle } from "../../scripts/core/post-tool-verifier.mjs";
import { handle as trackSubagent } from "../../scripts/core/subagent-tracker.mjs";
import { updateReview } from "../../scripts/review-state.mjs";
import { getProjectStateRoot } from "../../scripts/state-tools/resolve-state-dir.mjs";

const WORKFLOW_ID = "root-session";

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-peer-r3-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const piHostFor = (ws) => piHost({ env: { OMB_HOME: ws.ombHome }, projectDir: ws.project });
const piStateDir = (ws, host) => join(getProjectStateRoot(ws.project, host), "sessions", WORKFLOW_ID);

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

/** An active pi workflow with a review of bd-1 and the parent's assignment rows. */
function seed(ws, { status = "frozen", agents } = {}) {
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
    rec.round = 2;
    rec.seats = ["reviewer"];
    rec.candidate = "abc123";
    rec.status = status;
  }, host);
  return { host, dir };
}

const reviewOf = (dir) => readJsonFile(join(dir, "reviews", "bd-1.json"));

const BODY = [
  "Seat: reviewer", "Round: 2", "Candidate: abc123", "Counts: P1=0 P2=1 P3=0",
].join("\n");

function msgEvent(ws, { subj = "[APPROVE] bd-1", body = BODY, workflow = PEER(ws) } = {}) {
  const toolInput = { thread: "bd-1", subj, body };
  return {
    tool_name: "mcp__beads-village__msg",
    tool_input: toolInput,
    tool_response: JSON.stringify({ id: "m-1", ok: true }),
    workflow,
    agent_type: "oh-my-beads:reviewer",
    permit: {
      target: "mcp__beads-village__msg", args: toolInput,
      caller: "peer-1", role: "oh-my-beads:reviewer", generation: workflow.generation ?? 2,
    },
  };
}

function assertNotPromoted(rec, label) {
  assert.equal(rec.status, "frozen", `${label}: status unchanged`);
  assert.deepEqual(rec.seats_returned, {}, `${label}: no seat returned`);
  assert.equal(rec.decision, null, `${label}: no decision`);
  for (const r of rec.receipts || []) {
    assert.equal(r.valid, false, `${label}: valid stays false`);
    assert.equal(r.promoted, false, `${label}: promoted stays false`);
  }
}

/** C2 peer write scope: a verdict from an unverified assignment writes nothing at all. */
function assertNoWrite(rec, label) {
  assert.equal((rec.receipts || []).length, 0, `${label}: no receipt is written`);
  assert.deepEqual(rec.facts || [], [], `${label}: no fact is written`);
  assertNotPromoted(rec, label);
}

// --- P2 / P1-1: the physical child session ----------------------------------

test("P2: same peer and generation but another physical child session does not bind", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seed(ws);
    await handle(msgEvent(ws, { workflow: PEER(ws, { localSessionId: "other-session" }) }), host);
    const rec = reviewOf(dir);
    assertNoWrite(rec, "a different physical session");
  } finally {
    ws.cleanup();
  }
});

test("P2: the same session id with a different session file does not bind; the matching tuple does", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seed(ws, {
      agents: [{
        id: "peer-1", role: "reviewer", status: "running",
        workflow: { peer_id: "peer-1", generation: 2, local_session_id: "peer-session", session_file: "/s/real.jsonl" },
      }],
    });
    await handle(msgEvent(ws, { workflow: PEER(ws, { sessionFile: "/s/forged.jsonl" }) }), host);
    let rec = reviewOf(dir);
    assertNoWrite(rec, "a different session file");

    await handle(msgEvent(ws, { workflow: PEER(ws) }), host);
    rec = reviewOf(dir);
    assertNoWrite(rec, "a caller naming no file cannot match a row that names one");

    // Positive control: the whole tuple matches.
    await handle(msgEvent(ws, { workflow: PEER(ws, { sessionFile: "/s/real.jsonl" }) }), host);
    rec = reviewOf(dir);
    assert.equal(rec.receipts.length, 1, "only the matching tuple is recorded");
    assert.equal(rec.receipts[0].binds, true, "the matching tuple binds");
    assert.equal(rec.receipts[0].reason, null);
    assertNotPromoted(rec, "matching tuple");
  } finally {
    ws.cleanup();
  }
});

test("P1-1: a missing physical session never binds, on either side", async () => {
  // The caller names no session at all.
  let ws = workspace();
  try {
    const { host, dir } = seed(ws);
    const wf = PEER(ws);
    delete wf.localSessionId;
    await handle(msgEvent(ws, { workflow: wf }), host);
    const rec = reviewOf(dir);
    assertNoWrite(rec, "caller without session");
  } finally {
    ws.cleanup();
  }

  // The parent's row names no session (an old or foreign row), the caller does.
  ws = workspace();
  try {
    const { host, dir } = seed(ws, {
      agents: [{ id: "peer-1", role: "reviewer", status: "running", workflow: { peer_id: "peer-1", generation: 2 } }],
    });
    await handle(msgEvent(ws), host);
    const rec = reviewOf(dir);
    assertNoWrite(rec, "a row with no recorded session cannot verify a caller");
  } finally {
    ws.cleanup();
  }

  // The row's only key is its run id: never a peer identity.
  ws = workspace();
  try {
    const { host, dir } = seed(ws, {
      agents: [{ id: "peer-1", role: "reviewer", status: "running", workflow: { generation: 2, local_session_id: "peer-session" } }],
    });
    await handle(msgEvent(ws), host);
    assertNoWrite(reviewOf(dir), "row.id is not a peer id");
  } finally {
    ws.cleanup();
  }
});

test("P1-1: a row produced by the tracker carries the physical session and binds only to it", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seed(ws, { agents: [] });
    const wf = PEER(ws, { sessionFile: "/s/child.jsonl" });
    await trackSubagent({ cwd: ws.project, agent_id: "peer-1", agent_type: "oh-my-beads:reviewer", workflow: wf }, host);
    const row = readJsonFile(join(dir, "subagent-tracking.json")).agents[0];
    assert.equal(row.workflow.local_session_id, "peer-session", "the tracker persists the child session id");
    assert.equal(row.workflow.session_file, "/s/child.jsonl", "and the canonical session file");

    await handle(msgEvent(ws, { workflow: PEER(ws, { sessionFile: "/s/child.jsonl" }) }), host);
    await handle(msgEvent(ws, { workflow: PEER(ws, { sessionFile: "/s/child.jsonl", localSessionId: "intruder" }) }), host);
    const rec = reviewOf(dir);
    assert.equal(rec.receipts[0].binds, true, "the tracker-produced row verifies its own child");
    assert.equal(rec.receipts.length, 1, "another physical session writes nothing");
    assert.deepEqual(rec.facts || [], [], "and no fact");
    assertNotPromoted(rec, "tracker row");
  } finally {
    ws.cleanup();
  }
});

// --- P1-2: the peer write scope ---------------------------------------------

test("P1-2: a peer's poll and plain msg write no workflow-wide health counter", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seed(ws);
    for (let i = 0; i < 6; i += 1) {
      await handle({
        tool_name: "mcp__beads-village__ls", tool_input: { status: "open" }, tool_response: "[]",
        workflow: PEER(ws), agent_type: "oh-my-beads:reviewer",
      }, host);
    }
    await handle({
      tool_name: "mcp__beads-village__msg",
      tool_input: { thread: "bd-1", subj: "status", body: "just a note" },
      tool_response: JSON.stringify({ ok: true }),
      workflow: PEER(ws), agent_type: "oh-my-beads:reviewer",
    }, host);
    assert.ok(!existsSync(join(dir, "hook-health.json")), "a peer creates no hook-health.json");
    const rec = reviewOf(dir);
    assertNotPromoted(rec, "peer poll/msg");
    assert.equal((rec.receipts || []).length, 0, "a plain msg is not a receipt");
  } finally {
    ws.cleanup();
  }
});

test("P1-2: a non-root identity with no peer id cannot reach root transitions", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seed(ws);
    const wf = PEER(ws);
    delete wf.peerId;
    await handle(msgEvent(ws, { subj: "[BLOCKED] bd-1", body: "stuck", workflow: wf }), host);
    await handle(msgEvent(ws, { workflow: wf }), host);
    const rec = reviewOf(dir);
    assertNotPromoted(rec, "no peer id");
    assert.equal((rec.receipts || []).length, 0, "no receipt without a peer id");
    assert.ok(!existsSync(join(dir, "hook-health.json")), "no health either");
  } finally {
    ws.cleanup();
  }
});

test("P1-2: a correction write keeps its digest and leaves status, seats_returned and decision alone", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seed(ws, { status: "changes_requested" });
    updateReview(dir, "bd-1", (rec) => {
      rec.reservations = [{ agent_id: "peer-1", paths: ["src/a.ts"], mode: "exclusive", region: "" }];
    }, host);
    await handle({
      tool_name: "Write",
      tool_input: { file_path: join(ws.project, "src", "a.ts"), content: "const a = 2;\n" },
      tool_response: "ok", workflow: PEER(ws), agent_type: "oh-my-beads:reviewer",
    }, host);
    const rec = reviewOf(dir);
    assert.equal(rec.writes.length, 1, "the write digest is recorded");
    assert.ok(rec.writes[0].digest, "with its digest");
    assert.equal(rec.writes[0].peer_session, "peer-session", "keyed by the verified child session");
    assert.equal(rec.writes[0].generation, 2, "and generation");
    assert.equal(rec.status, "changes_requested", "the root owns the rewriting transition");
    assert.deepEqual(rec.seats_returned, {});
    assert.equal(rec.decision, null);
    assert.ok(!existsSync(join(dir, "hook-health.json")));
  } finally {
    ws.cleanup();
  }
});

test("P1-2: a reserve or write from a misbound child records nothing", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seed(ws);
    updateReview(dir, "bd-1", (rec) => {
      rec.reservations = [{ agent_id: "peer-1", paths: ["src/a.ts"], mode: "exclusive", region: "" }];
    }, host);
    const bad = PEER(ws, { localSessionId: "intruder" });
    await handle({
      tool_name: "Write",
      tool_input: { file_path: join(ws.project, "src", "a.ts"), content: "x" },
      tool_response: "ok", workflow: bad, agent_type: "oh-my-beads:reviewer",
    }, host);
    await handle({
      tool_name: "mcp__beads-village__reserve",
      tool_input: { paths: [join(ws.project, "src", "b.ts")], reason: "bead:bd-1" },
      tool_response: "Reserved.", workflow: bad, agent_type: "oh-my-beads:reviewer",
    }, host);
    const rec = reviewOf(dir);
    assert.equal((rec.writes || []).length, 0, "no write digest");
    assert.equal(rec.reservations.length, 1, "no new reserve grant");
    assert.equal(rec.review_voided ?? false, false, "the candidate is not voided by an unverified caller");
    assertNotPromoted(rec, "misbound child");
  } finally {
    ws.cleanup();
  }
});

test("P1-2: a verified peer's reserve grant carries its child session and generation", async () => {
  const ws = workspace();
  try {
    const { host, dir } = seed(ws);
    await handle({
      tool_name: "mcp__beads-village__reserve",
      tool_input: { paths: [join(ws.project, "src", "a.ts")], reason: "bead:bd-1" },
      tool_response: "Reserved.", workflow: PEER(ws), agent_type: "oh-my-beads:reviewer",
    }, host);
    const rec = reviewOf(dir);
    assert.equal(rec.reservations.length, 1);
    assert.equal(rec.reservations[0].agent_id, "peer-1");
    assert.equal(rec.reservations[0].peer_session, "peer-session");
    assert.equal(rec.reservations[0].generation, 2);
  } finally {
    ws.cleanup();
  }
});
