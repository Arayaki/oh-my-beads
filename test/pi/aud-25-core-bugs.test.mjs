/**
 * AUD-25 regression tests: 7 concrete bugs in shared scripts/core/ and pi/extension/runner.ts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_MODELS, MODEL_PROFILES, getModelForRole } from "../../scripts/config.mjs";
import { piHost } from "../../scripts/core/host.mjs";
import { handle as enforcerHandle } from "../../scripts/core/pre-tool-enforcer.mjs";
import { handle as trackerHandle } from "../../scripts/core/subagent-tracker.mjs";
import { handle as stopHandle, validateHandback } from "../../scripts/core/subagent-stop.mjs";
import { handle as postHandle } from "../../scripts/core/post-tool-verifier.mjs";
import { handle as failureHandle } from "../../scripts/core/post-tool-use-failure.mjs";
import { getProjectStateRoot } from "../../scripts/state-tools/resolve-state-dir.mjs";
import { withLeaseAsync } from "../../scripts/workflow-lease.mjs";
import { startTurnMonitor } from "../../pi/extension/runner.ts";

const WF_ID = "wf-aud25";

function makeWorkspace() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "omb-aud25-")));
  const project = join(base, "proj");
  const ombHome = join(base, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  const env = { OMB_HOME: ombHome };
  const host = piHost({ projectDir: project, env, now: () => 1_750_000_000_000 });
  const stateDir = join(getProjectStateRoot(project, host), "sessions", WF_ID);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "session.json"), JSON.stringify({
    active: true,
    mode: "mr.beads",
    phase: "execution",
    feature_slug: "aud25",
  }));
  return {
    base,
    project,
    ombHome,
    stateDir,
    env,
    host,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

const readJson = (p) => {
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
};

// --- 1. testcase-author role across config, enforcer, tracker, stop ----------

test("AUD-25 #1: testcase-author is registered in config profiles and admitted by enforcer, tracker, and stop", async () => {
  assert.equal(DEFAULT_MODELS["testcase-author"], "sonnet");
  assert.equal(MODEL_PROFILES.balanced["testcase-author"], "sonnet");
  assert.equal(MODEL_PROFILES.max["testcase-author"], "opus");
  assert.equal(MODEL_PROFILES.economy["testcase-author"], "sonnet");

  const ws = makeWorkspace();
  try {
    assert.equal(getModelForRole("testcase-author", ws.host), "sonnet");

    const peerIdentity = {
      projectRoot: ws.project,
      workflowId: WF_ID,
      role: "testcase-author",
      peerId: "peer-tca",
      runId: "run-tca",
      localSessionId: "sess-tca",
      generation: 1,
    };

    // Enforcer admits Read and beads show (no IDENTITY denial)
    const readRes = enforcerHandle(
      { tool_name: "Read", tool_input: { file_path: join(ws.project, "README.md") } },
      ws.host,
      { workflow: peerIdentity },
    );
    assert.equal(readRes.hookSpecificOutput?.permissionDecision, undefined, "Read must be allowed for testcase-author");

    const showRes = enforcerHandle(
      { tool_name: "mcp__beads-village__show", tool_input: { id: "bd-1" } },
      ws.host,
      { workflow: peerIdentity },
    );
    assert.equal(showRes.hookSpecificOutput?.permissionDecision, undefined, "beads show must be allowed for testcase-author");

    // Enforcer denies Edit and done
    const editRes = enforcerHandle(
      { tool_name: "Edit", tool_input: { file_path: join(ws.project, "src/a.js"), old_string: "a", new_string: "b" } },
      ws.host,
      { workflow: peerIdentity },
    );
    assert.equal(editRes.hookSpecificOutput?.permissionDecision, "deny");
    assert.doesNotMatch(editRes.hookSpecificOutput?.permissionDecisionReason ?? "", /IDENTITY:/);

    // SubagentStart tracker records role "testcase-author" (not "unknown")
    await trackerHandle({
      agent_id: "peer-tca",
      workflow: peerIdentity,
    }, ws.host);
    const tracking = readJson(join(ws.stateDir, "subagent-tracking.json"));
    assert.equal(tracking.agents[0].role, "testcase-author");

    // SubagentStop recognizes role "testcase-author" and validates TestcaseAuthor handback
    const validHb = [
      "Test cases drafted.",
      "HANDBACK: TestcaseAuthor DONE",
      "Bead: bd-1",
      "Cases:",
      "- happy path",
    ].join("\n");
    const stopRes = await stopHandle({
      agent_id: "run-tca",
      workflow: peerIdentity,
      last_assistant_message: validHb,
    }, ws.host);
    assert.ok(stopRes, "pi stopHandle returns a result object (not null/unknown)");
    assert.equal(stopRes.account, "stopped");
    assert.equal(stopRes.handback.valid, true);
    assert.equal(stopRes.handback.disposition, "TestcaseAuthor");

    // Wrong disposition for testcase-author is rejected
    const badDisp = validateHandback("HANDBACK: Engineer DONE\nCommands:\n- test => exit 0\nChecks-After-Last-Write: yes", "testcase-author", null, null);
    assert.equal(badDisp.valid, false);
    assert.ok(badDisp.problems.some((p) => p.includes('not allowed for role "testcase-author"')));
  } finally {
    ws.cleanup();
  }
});

// --- 2. applyPlan on pi uses injected host (async piGit, host.now) -----------

test("AUD-25 #2: applyPlan on pi host uses injected host.exec and host.now", async () => {
  const ws = makeWorkspace();
  try {
    mkdirSync(join(ws.project, "src"), { recursive: true });
    writeFileSync(join(ws.project, "src", "app.js"), "export const x = 1;\n");

    const execCalls = [];
    const hostWithExec = piHost({
      projectDir: ws.project,
      env: ws.env,
      now: () => 1_750_000_000_000,
    });
    hostWithExec.exec = async (cmd, args) => {
      execCalls.push({ cmd, args });
      if (args.includes("rev-parse")) return { code: 0, stdout: "true\n", stderr: "" };
      if (args.includes("check-ignore")) return { code: 1, stdout: "", stderr: "" };
      if (args.includes("ls-files")) return { code: 0, stdout: "src/app.js\0", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };

    // Seed a review record with a glob reservation so git enumeration is exercised
    const reviewsDir = join(ws.stateDir, "reviews");
    mkdirSync(reviewsDir, { recursive: true });
    writeFileSync(join(reviewsDir, "bd-1.json"), JSON.stringify({
      bead: "bd-1",
      status: "open",
      round: 0,
      candidate: null,
      reservations: [{ agent_id: "peer-w", paths: ["src/**/*.js"], mode: "exclusive" }],
      writes: [],
      seats_planned: [],
      seats_returned: {},
      receipts: [],
      facts: [],
      ap: [],
      ignored: [],
    }));

    const rootIdentity = {
      projectRoot: ws.project,
      workflowId: WF_ID,
      role: "master",
      isRoot: true,
    };

    const out = await postHandle({
      tool_name: "mcp__beads-village__msg",
      tool_input: {
        thread: "bd-1",
        subj: "[REVIEW-PLAN] bd-1",
        body: "Round: 1\nBead-Risk: R1\nRisk: R1\nSeats: reviewer\nReason: standard",
      },
      tool_response: JSON.stringify({ ok: true }),
      workflow: rootIdentity,
    }, hostWithExec);

    assert.ok(execCalls.length > 0, "pi host.exec.run was invoked by computeCandidate");
    assert.ok(execCalls.some((c) => c.cmd === "git" && c.args.includes("ls-files")), "piGit enumerated files via injected host.exec");
    const rec = readJson(join(reviewsDir, "bd-1.json"));
    assert.equal(rec.status, "frozen");
    assert.equal(rec.manifest_source, "git");
    assert.ok(rec.candidate && rec.candidate !== "unhashed");
    assert.match(out.hookSpecificOutput?.additionalContext ?? "", /Candidate frozen: bd-1 round 1/);
  } finally {
    ws.cleanup();
  }
});

// --- 3. Pi AP-7 (out-of-scope-write) & permitDrift() empty permit ------------

test("AUD-25 #3a: Pi AP-7 fires for worker even when data.agent_type is unset", async () => {
  const ws = makeWorkspace();
  try {
    const reviewsDir = join(ws.stateDir, "reviews");
    mkdirSync(reviewsDir, { recursive: true });
    writeFileSync(join(ws.stateDir, "subagent-tracking.json"), JSON.stringify({
      agents: [{
        id: "peer-w",
        role: "worker",
        status: "running",
        workflow: { peer_id: "peer-w", generation: 1, local_session_id: "sess-w" },
      }],
    }));
    writeFileSync(join(reviewsDir, "bd-1.json"), JSON.stringify({
      bead: "bd-1",
      status: "open",
      round: 0,
      reservations: [{ agent_id: "peer-w", paths: ["src/allowed.js"], mode: "exclusive" }],
      writes: [],
      seats_planned: [],
      seats_returned: {},
      receipts: [],
      facts: [],
      ap: [],
      ignored: [],
    }));

    // Note: data.agent_type is intentionally OMITTED (matching pi/extension/host.ts)
    await postHandle({
      tool_name: "Write",
      tool_input: { file_path: join(ws.project, "src", "outside.js"), content: "oops" },
      tool_response: { ok: true },
      workflow: {
        projectRoot: ws.project,
        workflowId: WF_ID,
        role: "worker",
        peerId: "peer-w",
        runId: "run-w",
        localSessionId: "sess-w",
        generation: 1,
      },
    }, ws.host);

    const rec = readJson(join(reviewsDir, "bd-1.json"));
    assert.ok(rec.ap.includes("AP-7"), "AP-7 must be recorded for out-of-scope pi worker write");
    assert.ok(rec.facts.some((f) => f.fact === "out-of-scope-write" && f.detail === "src/outside.js"));
  } finally {
    ws.cleanup();
  }
});

test("session-audit: Pi worker Write to OS /tmp scratch path (outside project and OMB_HOME) does not flag AP-7", async () => {
  const ws = makeWorkspace();
  try {
    const reviewsDir = join(ws.stateDir, "reviews");
    mkdirSync(reviewsDir, { recursive: true });
    writeFileSync(join(ws.stateDir, "subagent-tracking.json"), JSON.stringify({
      agents: [{
        id: "peer-w",
        role: "worker",
        status: "running",
        workflow: { peer_id: "peer-w", generation: 1, local_session_id: "sess-w" },
      }],
    }));
    writeFileSync(join(reviewsDir, "bd-scratch.json"), JSON.stringify({
      bead: "bd-scratch",
      status: "open",
      round: 1,
      reservations: [{ agent_id: "peer-w", paths: ["src/mine.js"], mode: "exclusive" }],
      writes: [],
      seats_planned: [],
      seats_returned: {},
      receipts: [],
      facts: [],
      ap: [],
      ignored: [],
    }));

    const scratchPath = join(tmpdir(), `omb-pi-scratch-${process.pid}`, "norm.py");
    await postHandle({
      tool_name: "Write",
      tool_input: { file_path: scratchPath, content: "print(1)" },
      tool_response: { ok: true },
      workflow: {
        projectRoot: ws.project,
        workflowId: WF_ID,
        role: "worker",
        peerId: "peer-w",
        runId: "run-w",
        localSessionId: "sess-w",
        generation: 1,
      },
    }, ws.host);

    const rec = readJson(join(reviewsDir, "bd-scratch.json"));
    assert.ok(!rec.ap.includes("AP-7"), "AP-7 must not fire for /tmp scratch write");
    assert.ok(!rec.facts.some((f) => f.fact === "out-of-scope-write"), "out-of-scope-write must not fire for /tmp scratch write");
    assert.equal(rec.writes.length, 0, "scratch write not recorded in writes");
  } finally {
    ws.cleanup();
  }
});

test("AUD-25 #3b: permitDrift() rejects empty {} permit and missing required permit fields", async () => {
  const ws = makeWorkspace();
  try {
    const reviewsDir = join(ws.stateDir, "reviews");
    mkdirSync(reviewsDir, { recursive: true });
    writeFileSync(join(ws.stateDir, "subagent-tracking.json"), JSON.stringify({
      agents: [{
        id: "peer-r",
        role: "reviewer",
        status: "running",
        workflow: { peer_id: "peer-r", generation: 2, local_session_id: "sess-r" },
      }],
    }));
    writeFileSync(join(reviewsDir, "bd-1.json"), JSON.stringify({
      bead: "bd-1",
      status: "frozen",
      round: 1,
      candidate: "abc123",
      reservations: [],
      writes: [],
      seats_planned: ["reviewer"],
      seats_returned: {},
      receipts: [],
      facts: [],
      ap: [],
      ignored: [],
    }));

    const toolInput = {
      thread: "bd-1",
      subj: "[APPROVE] bd-1",
      body: "Seat: reviewer\nRound: 1\nCandidate: abc123\nCounts: P1=0 P2=0 P3=0",
    };

    // Empty {} permit must be flagged as drift (never silently pass)
    await postHandle({
      tool_name: "mcp__beads-village__msg",
      tool_input: toolInput,
      tool_response: JSON.stringify({ ok: true }),
      workflow: {
        projectRoot: ws.project,
        workflowId: WF_ID,
        role: "reviewer",
        peerId: "peer-r",
        runId: "run-r",
        localSessionId: "sess-r",
        generation: 2,
      },
      permit: {},
    }, ws.host);

    const rec = readJson(join(reviewsDir, "bd-1.json"));
    assert.equal(rec.receipts.length, 1);
    assert.equal(rec.receipts[0].binds, false);
    assert.equal(rec.receipts[0].reason, "target-drift");
  } finally {
    ws.cleanup();
  }
});

// --- 4. workflow.lease mutual exclusion on subagent-tracking.json ------------

test("AUD-25 #4: subagent-tracker and subagent-stop acquire workflow.lease on pi", async () => {
  const ws = makeWorkspace();
  try {
    const peerIdentity = {
      projectRoot: ws.project,
      workflowId: WF_ID,
      role: "reviewer",
      peerId: "peer-r",
      runId: "run-r",
      localSessionId: "sess-r",
      generation: 1,
    };

    // While workflow.lease is held, subagent-tracker times out and does not write
    await withLeaseAsync(ws.stateDir, async () => {
      await trackerHandle({ agent_id: "peer-r", workflow: peerIdentity }, ws.host);
    });
    assert.equal(readJson(join(ws.stateDir, "subagent-tracking.json")), null, "tracker did not write while lease was held");

    // Once free, tracker writes the entry
    await trackerHandle({ agent_id: "peer-r", workflow: peerIdentity }, ws.host);
    let tracking = readJson(join(ws.stateDir, "subagent-tracking.json"));
    assert.equal(tracking.agents.length, 1);
    assert.equal(tracking.agents[0].status, "running");

    // While workflow.lease is held, subagent-stop does not mutate subagent-tracking.json
    const hb = "HANDBACK: Reviewer APPROVE\nBead: bd-1\nCandidate: abc123\nCounts: P1=0 P2=0 P3=0";
    await withLeaseAsync(ws.stateDir, async () => {
      await stopHandle({ agent_id: "peer-r", workflow: peerIdentity, last_assistant_message: hb }, ws.host);
    });
    tracking = readJson(join(ws.stateDir, "subagent-tracking.json"));
    assert.equal(tracking.agents[0].status, "running", "stop did not mutate tracking while lease was held");

    // Once free, stop marks the entry stopped
    await stopHandle({ agent_id: "peer-r", workflow: peerIdentity, last_assistant_message: hb }, ws.host);
    tracking = readJson(join(ws.stateDir, "subagent-tracking.json"));
    assert.equal(tracking.agents[0].status, "stopped");
  } finally {
    ws.cleanup();
  }
});

// --- 5. post-tool-use-failure.mjs C1 root-only session.json + isPathContained -

test("AUD-25 #5: peer failure in post-tool-use-failure.mjs never mutates session.json on pi", async () => {
  const ws = makeWorkspace();
  try {
    const peerIdentity = {
      projectRoot: ws.project,
      workflowId: WF_ID,
      role: "worker",
      peerId: "peer-w",
      runId: "run-w",
      localSessionId: "sess-w",
      generation: 1,
    };

    const peerFailure = {
      tool_name: "mcp__beads-village__show",
      error: "connection refused",
      cwd: ws.project,
      workflow: peerIdentity,
    };

    // Trigger >= BV_ESCALATION_THRESHOLD (2) consecutive failures as a peer
    await failureHandle(peerFailure, ws.host);
    await failureHandle(peerFailure, ws.host);

    const sessionAfterPeer = readJson(join(ws.stateDir, "session.json"));
    assert.equal(sessionAfterPeer.bv_server_down, undefined, "peer failure must NEVER mutate session.json");

    // Root failure DOES set bv_server_down = true
    const rootFailure = {
      tool_name: "mcp__beads-village__show",
      error: "connection refused",
      cwd: ws.project,
      workflow: { projectRoot: ws.project, workflowId: WF_ID, role: "master", isRoot: true },
    };
    await failureHandle(rootFailure, ws.host);
    const sessionAfterRoot = readJson(join(ws.stateDir, "session.json"));
    assert.equal(sessionAfterRoot.bv_server_down, true, "root failure sets bv_server_down");
  } finally {
    ws.cleanup();
  }
});

// --- 6. runner.ts startTurnMonitor catch passes args.grant to quarantine -----

test("AUD-25 #6: startTurnMonitor passes args.grant to deps.ledger.quarantine on error", async () => {
  const quarantineCalls = [];
  const grant = { rootSessionId: "root-1", rootEpoch: 1, token: "tok-1" };
  const fakeLedger = {
    reload() { throw new Error("disk error"); },
    attempt() { return null; },
    quarantine(key, code, reason, g) {
      quarantineCalls.push({ key, code, reason, grant: g });
    },
  };
  let scheduledFn = null;
  const mon = startTurnMonitor(
    {
      ledger: fakeLedger,
      executeTool: async () => ({}),
      schedule: (fn) => { scheduledFn = fn; return { cancel() {} }; },
    },
    { key: "k-1", statusDir: "/tmp/none", grant },
  );
  await mon.tick();
  mon.stop();

  assert.equal(quarantineCalls.length, 1);
  assert.equal(quarantineCalls[0].key, "k-1");
  assert.equal(quarantineCalls[0].code, "TURN_MONITOR_ERROR");
  assert.deepEqual(quarantineCalls[0].grant, grant);
});

// --- 7. bindingProblems W1/W2 alignment (Round:/Seat: optional in W1) --------

test("AUD-25 #7: bindingProblems accepts W1 Reviewer handback without Round:/Seat: lines", () => {
  const w1ReviewerHandback = [
    "Reviewed the bead.",
    "HANDBACK: Reviewer APPROVE",
    "Bead: bd-1",
    "Candidate: abc123",
    "Counts: P1=0 P2=1 P3=0",
  ].join("\n");

  const binding = { bead: "bd-1", round: 2, seat: "reviewer", candidate: "abc123", counts: { p1: 0, p2: 1, p3: 0 } };
  const ok = validateHandback(w1ReviewerHandback, "reviewer", "review", binding);
  assert.equal(ok.valid, true, `W1 handback without Round:/Seat: must pass: ${ok.problems.join(" | ")}`);
  assert.deepEqual(ok.facts, []);

  // Mismatched assignedRole vs binding.seat still catches seat-mismatch
  const wrongSeat = validateHandback(w1ReviewerHandback, "verifier", "review", binding);
  assert.ok(wrongSeat.facts.some((f) => f.fact === "seat-mismatch"));

  // Mismatched receiptRound vs binding.round catches round-mismatch
  const wrongReceiptRound = validateHandback(w1ReviewerHandback, "reviewer", "review", { ...binding, receiptRound: 1 });
  assert.ok(wrongReceiptRound.facts.some((f) => f.fact === "round-mismatch"));

  // Explicit wrong Round: in handback still catches round-mismatch
  const explicitWrongRound = validateHandback(w1ReviewerHandback + "\nRound: 1", "reviewer", "review", binding);
  assert.ok(explicitWrongRound.facts.some((f) => f.fact === "round-mismatch"));
});
