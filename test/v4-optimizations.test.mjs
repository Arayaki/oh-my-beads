#!/usr/bin/env node

/**
 * v4 Optimization Regression Suite (Waves 1–3).
 *
 * Covers:
 *   W1.1 done() -> status:"closed" preventing retroactive AP-2 void
 *   W1.1 subagent-stop stop_hook_active retry + commands_ok exit-code validation
 *   W1.1 out-of-order parallel reviewer agent_transcript_path binding
 *   W1.2 bwrap missing-file gap (.mcp.json creation denied even with fence:"on")
 *   W1.3 AP-3 (Master source edit) & AP-5 (test .skip / deleted assertions) detectors -> Supervisor P1
 *   W3.1 Supervisor audit: P3 non-escalation, newly mapped P1/P2 facts, phase-scoped hasNonR0
 *   W3.2 keyword-detector: classifyFastIntent gold cases, extractDirectives gating, economy profile table
 *   W3.2 skill-injector: punctuation triggers, CC subagent guard, OMB_QUIET=2 dedup preservation
 *   W3.2 persistent-mode: 64 KB detectContextPressure with cache_read_input_tokens
 *   W3.2 pre-compact: multi-worker worker_prompt_files[] via reserve(reason="bead:<id>")
 *   W3.3 $0 deterministic workflow CLIs: phase0-init.mjs, bead-lint.mjs, wrapup-digest.mjs
 */

import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "fs";
import { join } from "path";

import {
  setup, test, assert, finish, ROOT, SCRIPTS_DIR, TEMP_DIR, OMB_HOME, STATE_DIR,
} from "./helpers.mjs";

import { ccHost } from "../scripts/core/host.mjs";
import {
  applyReserve, applyWrite, applyPlan, applyVerdict, applyAccept, applyClose,
  readReview, readHealth, updateReview, STATUS,
} from "../scripts/review-state.mjs";
import { handle as postHandle } from "../scripts/core/post-tool-verifier.mjs";
import { handle as preHandle } from "../scripts/core/pre-tool-enforcer.mjs";
import { handle as stopSubagentHandle } from "../scripts/core/subagent-stop.mjs";
import { handle as keywordHandle } from "../scripts/core/keyword-detector.mjs";
import { handle as skillHandle } from "../scripts/core/skill-injector.mjs";
import { detectContextPressure } from "../scripts/core/persistent-mode.mjs";
import { handle as preCompactHandle } from "../scripts/core/pre-compact.mjs";
import { handle as sessionStartHandle } from "../scripts/core/session-start.mjs";
import { auditFacts } from "../scripts/supervisor-audit.mjs";

setup();

function makeHost(extraEnv = {}) {
  return ccHost({
    projectDir: TEMP_DIR,
    env: { ...process.env, OMB_HOME, ...extraEnv },
  });
}

function resetSession(extra = {}) {
  rmSync(join(STATE_DIR, "reviews"), { recursive: true, force: true });
  for (const f of [
    "session.json", "hook-health.json", "tool-tracking.json",
    "subagent-tracking.json", "injected-skills.json", "checkpoint.json",
  ]) {
    rmSync(join(STATE_DIR, f), { force: true });
  }
  mkdirSync(join(STATE_DIR, "reviews"), { recursive: true });
  writeFileSync(join(STATE_DIR, "session.json"), JSON.stringify({
    active: true,
    mode: "mr.beads",
    feature_slug: "v4-feat",
    current_phase: "phase_5_execution",
    current_phase_number: 1,
    started_at: new Date().toISOString(),
    ...extra,
  }));
}

async function main() {
  // ---------------------------------------------------------------------------
  // 1. W1.1: done() -> status: "closed" prevents retroactive AP-2 void
  // ---------------------------------------------------------------------------
  resetSession();
  const host = makeHost();
  writeFileSync(join(TEMP_DIR, "app.js"), "export const x = 1;\n");
  let frozenCand = null;
  updateReview(STATE_DIR, "bd-close", (rec) => {
    applyReserve(rec, { paths: ["app.js"], cwd: TEMP_DIR });
    applyPlan(rec, { round: 1, bead_risk: "R1", risk: "R1", seats: ["reviewer"], phase: 1, cwd: TEMP_DIR });
    frozenCand = rec.candidate;
    applyVerdict(rec, { seat: "reviewer", agent_id: "rev-1", agent_type: "oh-my-beads:reviewer", round: 1, verdict: "APPROVE", p1: 0, p2: 0, p3: 0, candidate: rec.candidate });
    applyAccept(rec, { round: 1, candidate: rec.candidate });
  }, host);

  // Trigger done() via post-tool-verifier (including a bead title with "error" to verify structured error check)
  await postHandle({
    tool_name: "mcp__beads-village__done",
    tool_input: { id: "bd-close", msg: `ACCEPT ${frozenCand}` },
    tool_response: { ok: true, title: "Fix login error handling" },
    cwd: TEMP_DIR,
  }, host);

  const afterDone = readReview(STATE_DIR, "bd-close");
  // Simulate a later Phase-2 worker writing to app.js
  writeFileSync(join(TEMP_DIR, "app.js"), "export const x = 2;\n");
  const voidedAfterClose = applyWrite(afterDone, { path: "app.js", cwd: TEMP_DIR });

  // Simulate Phase 6.5 code-reviewer naming the closed bead -> must record late-phase-seat (P3), NOT forged-verdict (P1)
  const lateOk = applyVerdict(afterDone, {
    seat: "code-reviewer", agent_type: "oh-my-beads:code-reviewer", agent_id: "cr-65",
    round: 1, verdict: "APPROVE", p1: 0, p2: 0, p3: 0, candidate: frozenCand,
  });

  // Verify live [REVIEW-PLAN] via post-tool-verifier populates rec.phase from session.current_phase_number
  await postHandle({
    tool_name: "mcp__beads-village__msg",
    tool_input: {
      subj: "[REVIEW-PLAN] bd-phase-live",
      body: "Round: 1\nBead-Risk: R0\nRisk: R0\nSeats: none\nReason: Documentation-only update with zero runtime impact",
      to: "all",
      thread: "bd-phase-live",
    },
    tool_response: { ok: true },
    cwd: TEMP_DIR,
  }, host);
  const livePhaseRec = readReview(STATE_DIR, "bd-phase-live");

  test("W1.1: done() marks bead closed, ignores later writes, allows Phase 6.5 late-phase-seat & populates live phase", () => {
    assert(afterDone.status === "closed", `expected status=closed, got ${afterDone.status}`);
    assert(!voidedAfterClose?.voided, `closed bead must ignore later writes: ${JSON.stringify(voidedAfterClose)}`);
    assert(!afterDone.review_voided, "review_voided must remain false");
    assert(!(afterDone.ap || []).includes("AP-2"), `unexpected AP-2: ${JSON.stringify(afterDone.ap)}`);
    assert(lateOk === false, "late-phase-seat does not overwrite verdicts");
    assert((afterDone.facts || []).some((f) => (f.fact || f) === "late-phase-seat"), JSON.stringify(afterDone.facts));
    assert(!(afterDone.facts || []).some((f) => (f.fact || f) === "forged-verdict"), JSON.stringify(afterDone.facts));
    assert(livePhaseRec?.phase === 1, `expected live phase=1, got ${JSON.stringify(livePhaseRec?.phase)}`);
  });

  // ---------------------------------------------------------------------------
  // 2. W1.1: subagent-stop retry (stop_hook_active) + commands_ok exit-code check
  // ---------------------------------------------------------------------------
  resetSession();
  const txVerifier = join(TEMP_DIR, "verifier.jsonl");
  writeFileSync(txVerifier, JSON.stringify({ role: "user", content: "MODE: batch\nPHASE-REVIEW: v4-feat 1" }) + "\n");

  // Attempt 1: bad APPROVE (missing Commands) -> blocks, does NOT freeze commands_ok: false
  const stop1 = await stopSubagentHandle({
    agent_id: "ver-1",
    agent_type: "oh-my-beads:verifier",
    agent_transcript_path: txVerifier,
    last_assistant_message: "HANDBACK: Reviewer APPROVE\nPhase-Review: v4-feat 1\nCounts: P1=0 P2=0 P3=0",
    stop_hook_active: false,
    cwd: TEMP_DIR,
  }, host);
  const healthAfter1 = readHealth(STATE_DIR);

  // Attempt 2 (stop_hook_active: true): valid Commands with exit 0 -> must record commands_ok: true!
  const stop2 = await stopSubagentHandle({
    agent_id: "ver-1",
    agent_type: "oh-my-beads:verifier",
    agent_transcript_path: txVerifier,
    last_assistant_message: "HANDBACK: Reviewer APPROVE\nPhase-Review: v4-feat 1\nCounts: P1=0 P2=0 P3=0\nCommands:\n- npm test => exit 0",
    stop_hook_active: true,
    cwd: TEMP_DIR,
  }, host);
  const healthAfter2 = readHealth(STATE_DIR);

  // Attempt with non-zero exit code on APPROVE -> commands_ok must be false
  await stopSubagentHandle({
    agent_id: "ver-2",
    agent_type: "oh-my-beads:verifier",
    agent_transcript_path: txVerifier,
    last_assistant_message: "HANDBACK: Reviewer APPROVE\nPhase-Review: v4-feat 2\nCounts: P1=0 P2=0 P3=0\nCommands:\n- npm test => exit 1",
    stop_hook_active: false,
    cwd: TEMP_DIR,
  }, host);
  const healthAfter3 = readHealth(STATE_DIR);

  test("W1.1: subagent-stop retry records batch_verifiers and rejects non-zero exit in APPROVE", () => {
    assert(stop1?.decision === "block", "attempt 1 must block on missing Commands");
    assert(!healthAfter1?.batch_verifiers?.["1"], "attempt 1 block must not freeze commands_ok:false");
    assert(stop2 === null, "stop_hook_active retry must allow stop");
    assert(healthAfter2?.batch_verifiers?.["1"]?.commands_ok === true, JSON.stringify(healthAfter2?.batch_verifiers));
    assert(healthAfter3?.batch_verifiers?.["2"]?.commands_ok === false, JSON.stringify(healthAfter3?.batch_verifiers));
  });

  // ---------------------------------------------------------------------------
  // 3. W1.1: out-of-order parallel reviewer agent_transcript_path binding
  // ---------------------------------------------------------------------------
  resetSession();
  for (const id of ["bd-p1", "bd-p2"]) {
    updateReview(STATE_DIR, id, (r) => {
      applyReserve(r, { paths: ["app.js"], cwd: TEMP_DIR });
      applyPlan(r, { round: 1, bead_risk: "R1", risk: "R1", seats: ["reviewer"], phase: 1, candidate: `sha256:${id}cand`, cwd: TEMP_DIR });
    }, host);
  }
  // Spawn reviewer for bd-p1 first, then bd-p2 (FIFO order: bd-p1, bd-p2)
  // But bd-p2 finishes FIRST with its own agent_transcript_path containing BEAD: bd-p2
  const txP2 = join(TEMP_DIR, "rev-p2.jsonl");
  writeFileSync(txP2, JSON.stringify({ role: "user", content: "BEAD: bd-p2\nMODE: review\nROUND: 1" }) + "\n");
  const rP2 = readReview(STATE_DIR, "bd-p2");
  await postHandle({
    tool_name: "mcp__beads-village__msg",
    agent_id: "rev-agent-2",
    agent_type: "oh-my-beads:reviewer",
    agent_transcript_path: txP2,
    tool_input: {
      subj: "[APPROVE] bd-p2",
      body: `Seat: reviewer\nRound: 1\nCandidate: ${rP2.candidate}\nCounts: P1=0 P2=0 P3=0`,
      to: "all",
      thread: "bd-p2",
    },
    tool_response: { ok: true },
    cwd: TEMP_DIR,
  }, host);
  const afterP2 = readReview(STATE_DIR, "bd-p2");

  test("W1.1: out-of-order parallel reviewer binds via agent_transcript_path without forged-verdict", () => {
    assert(afterP2.seats_returned?.reviewer?.verdict === "APPROVE", JSON.stringify(afterP2));
    assert(!(afterP2.facts || []).some((f) => (f.fact || f) === "forged-verdict"), JSON.stringify(afterP2.facts));
  });

  // ---------------------------------------------------------------------------
  // 4. W1.2: fence:"on" still denies creating non-existent .mcp.json via Bash
  // ---------------------------------------------------------------------------
  resetSession();
  rmSync(join(TEMP_DIR, ".mcp.json"), { force: true });
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({ enforce: { fence: "on" } }));
  const fenceCreateRes = preHandle({
    tool_name: "Bash",
    agent_id: "w-fence",
    agent_type: "oh-my-beads:worker",
    tool_input: { command: 'echo "{}" > .mcp.json' },
    cwd: TEMP_DIR,
  }, makeHost());
  rmSync(join(OMB_HOME, "config.json"), { force: true });

  test("W1.2: fence:on denies Peer Bash creating non-existent .mcp.json (closes bwrap gap)", () => {
    assert(
      fenceCreateRes?.hookSpecificOutput?.permissionDecision === "deny",
      `expected deny, got ${JSON.stringify(fenceCreateRes)}`,
    );
    assert(
      /STATE-OWNER/.test(fenceCreateRes?.hookSpecificOutput?.permissionDecisionReason || ""),
      JSON.stringify(fenceCreateRes),
    );
  });

  // ---------------------------------------------------------------------------
  // 5. W1.3: AP-3 (Master source edit) and AP-5 (test .skip / deleted assertions)
  // ---------------------------------------------------------------------------
  resetSession();
  await postHandle({
    tool_name: "Write",
    tool_input: { file_path: join(TEMP_DIR, "src", "feature.js"), content: "export const a = 1;\n" },
    tool_response: { ok: true },
    cwd: TEMP_DIR,
  }, host);
  await postHandle({
    tool_name: "Edit",
    agent_id: "w-ap5",
    agent_type: "oh-my-beads:worker",
    tool_input: {
      file_path: join(TEMP_DIR, "test", "foo.test.mjs"),
      old_string: 'test("works", () => { assert(1 === 1); });',
      new_string: 'test.skip("works", () => { assert(1 === 1); });',
    },
    tool_response: { ok: true },
    cwd: TEMP_DIR,
  }, host);
  const apHealth = readHealth(STATE_DIR);
  const apAudit = auditFacts({ n: 1, trigger: "round-1", feature: "v4-feat", hook_health: apHealth, beads: [] });

  test("W1.3: AP-3 & AP-5 detected deterministically in hook-health.json and escalated", () => {
    assert((apHealth.ap || []).includes("AP-3"), `missing AP-3 in ${JSON.stringify(apHealth)}`);
    assert((apHealth.ap || []).includes("AP-5"), `missing AP-5 in ${JSON.stringify(apHealth)}`);
    assert(apAudit.p1Count === 1 && apAudit.p2Count === 1 && apAudit.escalate === true, JSON.stringify(apAudit));
  });

  // ---------------------------------------------------------------------------
  // 6. W3.1: Supervisor audit P3 non-escalation, new facts, phase-scoped hasNonR0
  // ---------------------------------------------------------------------------
  const p3Only = auditFacts({
    n: 1,
    trigger: "round-1",
    feature: "v4-feat",
    hook_health: { msg_seen: 2, facts: [] },
    beads: [{
      bead: "bd-r0", status: "closed", round: 1, phase: 1, bead_risk: "R0", risk: "R0",
      seats: [], seats_returned: {}, decision: "ACCEPT",
      facts: ["late-phase-seat"],
    }],
  });
  const mappedNewFacts = auditFacts({
    n: 1,
    trigger: "round-1",
    feature: "v4-feat",
    hook_health: { msg_seen: 2, facts: [] },
    beads: [{
      bead: "bd-x", status: "accepted", round: 1, phase: 1, bead_risk: "R1", risk: "R1",
      seats: ["reviewer"], seats_returned: { reviewer: { round: 1, verdict: "APPROVE", p1: 0, p2: 0, p3: 0 } },
      decision: "ACCEPT",
      facts: ["candidate-pause-write", "verdict-overwrite-blocked", "partial-grant", "unverified-grant", "glob-reservation"],
    }],
  });
  const phase2R0Only = auditFacts({
    n: 2,
    trigger: "round-2",
    feature: "v4-feat",
    hook_health: { msg_seen: 4, facts: [], batch_verifiers: { "1": { result: "APPROVE", commands_ok: true } } },
    beads: [
      {
        bead: "bd-p1", status: "closed", round: 1, phase: 1, bead_risk: "R1", risk: "R1",
        seats: ["reviewer"], seats_returned: { reviewer: { round: 1, verdict: "APPROVE", p1: 0, p2: 0, p3: 0 } },
        decision: "ACCEPT",
      },
      {
        bead: "bd-p2-r0", status: "closed", round: 1, phase: 2, bead_risk: "R0", risk: "R0",
        seats: [], seats_returned: {}, decision: "ACCEPT",
      },
    ],
  });

  test("W3.1: Supervisor audit P3 non-escalation, all 5 new facts mapped, and phase-scoped hasNonR0", () => {
    assert(p3Only.p3Count === 1 && p3Only.p1Count === 0 && p3Only.p2Count === 0, JSON.stringify(p3Only));
    assert(p3Only.escalate === false, `P3-only must not escalate: ${JSON.stringify(p3Only)}`);
    const rules = new Set(mappedNewFacts.findings.map((f) => f.rule));
    for (const r of ["fact:candidate-pause-write", "fact:verdict-overwrite-blocked", "fact:partial-grant", "fact:unverified-grant", "fact:glob-reservation"]) {
      assert(rules.has(r), `missing mapped rule ${r}`);
    }
    assert(phase2R0Only.clean === true && phase2R0Only.escalate === false, JSON.stringify(phase2R0Only));
  });

  // ---------------------------------------------------------------------------
  // 7. W3.2: keyword-detector classifyFastIntent, extractDirectives, economy table
  // ---------------------------------------------------------------------------
  resetSession();
  rmSync(join(STATE_DIR, "session.json"), { force: true });
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({ profile: "economy" }));
  const kwTurboBacktick = await keywordHandle({ prompt: "mr.fast fix `src/auth.ts:42` in parseUserId", cwd: TEMP_DIR }, makeHost());
  const kwMultiFile = await keywordHandle({ prompt: "mr-fast fix src/a.ts and src/b.ts", cwd: TEMP_DIR }, makeHost());
  const kwRebuildPkg = await keywordHandle({ prompt: "mr.fast fix npm rebuild error in `scripts/build.js`", cwd: TEMP_DIR }, makeHost());
  // Reset directives check: question/code-block/negation should NOT save directives
  const kwNoDir = await keywordHandle({ prompt: "Should we always use tabs?\n```\nalways use semicolons\n```\nDon't always require tests", cwd: TEMP_DIR }, makeHost());
  rmSync(join(OMB_HOME, "config.json"), { force: true });

  const ctxTurbo = kwTurboBacktick?.hookSpecificOutput?.additionalContext || "";
  const ctxMulti = kwMultiFile?.hookSpecificOutput?.additionalContext || "";
  const ctxRebuild = kwRebuildPkg?.hookSpecificOutput?.additionalContext || "";
  const memFile = join(STATE_DIR, "project-memory.json");
  const mem = existsSync(memFile) ? JSON.parse(readFileSync(memFile, "utf8")) : { directives: [] };

  test("W3.2: keyword-detector handles backticks, multi-file, npm rebuild, economy table & directive gating", () => {
    assert(ctxTurbo.includes("Intent: turbo"), `expected turbo for backticked file: ${ctxTurbo}`);
    assert(ctxTurbo.includes("Resolved models (economy):"), `expected resolved economy table: ${ctxTurbo}`);
    assert(ctxMulti.includes("Intent: standard"), `expected standard for multi-file mr-fast: ${ctxMulti}`);
    assert(ctxRebuild.includes("Skill: oh-my-beads:mr-fast") && !ctxRebuild.includes("Intent: complex"), `npm rebuild should stay in mr.fast (not complex): ${ctxRebuild}`);
    assert((mem.directives || []).length === 0, `unexpected directives from question/code/negation: ${JSON.stringify(mem.directives)}`);
    assert(kwNoDir !== undefined, "non-keyword prompt returns valid output");
  });

  // ---------------------------------------------------------------------------
  // 8. W3.2: skill-injector punctuation triggers, CC subagent guard, OMB_QUIET=2
  // ---------------------------------------------------------------------------
  resetSession();
  const learnedDir = join(TEMP_DIR, ".oh-my-beads", "skills");
  mkdirSync(learnedDir, { recursive: true });
  writeFileSync(join(learnedDir, "env-guard.md"), "---\nname: env-guard\ntriggers:\n  - .env\n  - c++\n---\nAlways check .env safely.\n");

  // CC subagent must be ignored
  const skSub = await skillHandle({ prompt: "check .env file", agent_id: "sub-1", cwd: TEMP_DIR }, makeHost());
  // OMB_QUIET=2 must suppress AND not burn dedup
  const skQuiet = await skillHandle({ prompt: "check .env file", cwd: TEMP_DIR }, makeHost({ OMB_QUIET: "2" }));
  // Normal prompt right after OMB_QUIET=2 must still inject!
  const skNormal = await skillHandle({ prompt: "check .env file", cwd: TEMP_DIR }, makeHost({ OMB_QUIET: "0" }));

  test("W3.2: skill-injector supports punctuation triggers, skips CC subagents, preserves dedup under OMB_QUIET=2", () => {
    assert(!skSub?.hookSpecificOutput?.additionalContext, `subagent should not get skill injection: ${JSON.stringify(skSub)}`);
    assert(!skQuiet?.hookSpecificOutput?.additionalContext, `OMB_QUIET=2 should suppress: ${JSON.stringify(skQuiet)}`);
    assert(
      (skNormal?.hookSpecificOutput?.additionalContext || "").includes("env-guard"),
      `punctuation trigger .env should inject after quiet=2: ${JSON.stringify(skNormal)}`,
    );
  });

  // ---------------------------------------------------------------------------
  // 9. W3.2: detectContextPressure reads 64 KB tail including cache_read_input_tokens
  // ---------------------------------------------------------------------------
  const txPressure = join(TEMP_DIR, "pressure.jsonl");
  const bigFiller = JSON.stringify({ type: "user", content: "x".repeat(12_000) }) + "\n";
  const usageLine = JSON.stringify({
    type: "assistant",
    message: {
      model: "claude-sonnet-4-6",
      usage: { input_tokens: 1500, cache_read_input_tokens: 175000, cache_creation_input_tokens: 2000 },
    },
  }) + "\n";
  writeFileSync(txPressure, usageLine + bigFiller);
  const pressure = detectContextPressure(txPressure);

  test("W3.2: detectContextPressure sums input + cache_read + cache_creation across 64 KB tail", () => {
    assert(pressure !== null && pressure >= 0.85, `expected >= 0.85, got ${pressure}`);
  });

  // ---------------------------------------------------------------------------
  // 10. W3.2: pre-compact multi-worker worker_prompt_files[] via reserve(reason="bead:<id>")
  // ---------------------------------------------------------------------------
  resetSession();
  writeFileSync(join(STATE_DIR, "subagent-tracking.json"), JSON.stringify({
    agents: [
      { id: "w-1", role: "worker", status: "running", started_at: new Date().toISOString() },
      { id: "w-2", role: "worker", status: "running", started_at: new Date().toISOString() },
    ],
  }));
  writeFileSync(join(TEMP_DIR, ".oh-my-beads", "plans", "worker-bd-10.md"), "# bd-10\n");
  writeFileSync(join(TEMP_DIR, ".oh-my-beads", "plans", "worker-bd-11.md"), "# bd-11\n");

  await postHandle({
    tool_name: "mcp__beads-village__reserve",
    agent_id: "w-1",
    agent_type: "oh-my-beads:worker",
    tool_input: { paths: ["a.js"], reason: "bead:bd-10" },
    tool_response: { granted: ["a.js"] },
    cwd: TEMP_DIR,
  }, host);
  await postHandle({
    tool_name: "mcp__beads-village__reserve",
    agent_id: "w-2",
    agent_type: "oh-my-beads:worker",
    tool_input: { paths: ["b.js"], reason: "bead:bd-11" },
    tool_response: { granted: ["b.js"] },
    cwd: TEMP_DIR,
  }, host);
  await preCompactHandle({ cwd: TEMP_DIR }, host);
  const cp = JSON.parse(readFileSync(join(STATE_DIR, "checkpoint.json"), "utf8"));

  test("W3.2: pre-compact populates worker_prompt_files[] for multiple concurrent workers", () => {
    const files = cp.worker_prompt_files || [];
    assert(files.some((f) => f.includes("worker-bd-10.md")), JSON.stringify(cp));
    assert(files.some((f) => f.includes("worker-bd-11.md")), JSON.stringify(cp));
  });

  // ---------------------------------------------------------------------------
  // 11. W3.3: $0 deterministic workflow CLIs
  // ---------------------------------------------------------------------------
  const wfDir = join(TEMP_DIR, "wf-fixture");
  mkdirSync(join(wfDir, ".oh-my-beads", "history", "learnings"), { recursive: true });
  mkdirSync(join(wfDir, ".beads"), { recursive: true });
  writeFileSync(join(wfDir, ".oh-my-beads", "history", "learnings", "critical-patterns.md"), "- Always validate inputs\n");
  writeFileSync(join(wfDir, ".oh-my-beads", "history", "learnings", "20260101-auth.md"), "Auth token rotation pattern.\n");

  const p0Out = JSON.parse(execFileSync(process.execPath, [
    join(SCRIPTS_DIR, "workflow", "phase0-init.mjs"),
    "--cwd", wfDir, "--slug", "auth-v2", "--keywords", "auth",
  ], { encoding: "utf8" }));

  const validDesc = [
    "Risk: R1 | Disposition: Engineer",
    "## Locked Design Decision\nD1: use JWT",
    "## Context\nAuth handler",
    "## File Scope\n- `src/auth.js`",
    "## Invariants & Guardrails\nNo plaintext secrets",
    "## Impacted Tests & Fixtures\n- `test/auth.test.mjs`",
    "## Implementation Notes\nAdd helper",
    "## Acceptance Criteria\nTokens verified",
    "## Verify Commands\n`node --test test/auth.test.mjs`",
  ].join("\n\n");
  writeFileSync(join(wfDir, ".beads", "issues.jsonl"), [
    JSON.stringify({ id: "bd-1", title: "Auth core", status: "open", description: validDesc, depends_on: [] }),
    JSON.stringify({ id: "bd-2", title: "Bad bead", status: "open", description: "Too short", depends_on: [] }),
  ].join("\n") + "\n");

  let lintOut;
  try {
    lintOut = JSON.parse(execFileSync(process.execPath, [
      join(SCRIPTS_DIR, "workflow", "bead-lint.mjs"), "--cwd", wfDir,
    ], { cwd: wfDir, encoding: "utf8" }));
  } catch (err) {
    lintOut = JSON.parse(err.stdout || "{}");
  }

  const wrapOut = JSON.parse(execFileSync(process.execPath, [
    join(SCRIPTS_DIR, "workflow", "wrapup-digest.mjs"),
    "--state-dir", STATE_DIR, "--cwd", wfDir, "--slug", "auth-v2",
  ], { cwd: wfDir, encoding: "utf8", env: { ...process.env, OMB_HOME } }));

  let missingInputOut = {};
  try {
    execFileSync(process.execPath, [
      join(SCRIPTS_DIR, "workflow", "bead-lint.mjs"), "--input", join(wfDir, "nonexistent.json"),
    ], { cwd: wfDir, encoding: "utf8" });
  } catch (err) {
    missingInputOut = JSON.parse(err.stdout || "{}");
  }

  test("W3.3: $0 workflow CLIs (phase0-init, bead-lint, wrapup-digest) execute deterministically", () => {
    assert(p0Out.ok === true && p0Out.has_critical_patterns === true && p0Out.critical_patterns.includes("Always validate inputs"), JSON.stringify(p0Out));
    assert(existsSync(p0Out.handoffs_dir) && p0Out.learnings_context.includes("20260101-auth.md"), JSON.stringify(p0Out));
    assert(lintOut.bead_count === 2 && lintOut.ok === false && lintOut.errors.length > 0, JSON.stringify(lintOut));
    assert(missingInputOut.ok === false && typeof missingInputOut.error === "string", JSON.stringify(missingInputOut));
    assert(wrapOut.ok === true && wrapOut.counts.open === 2 && existsSync(wrapOut.wrapup_path) && existsSync(wrapOut.ledger_path), JSON.stringify(wrapOut));
  });

  // ---------------------------------------------------------------------------
  // 13. Pre-merge audit regressions: failed/peer done(), transcript forgery, wrapup-digest without --state-dir, multi-worker session-start
  // ---------------------------------------------------------------------------
  resetSession();
  updateReview(STATE_DIR, "bd-fail-done", (r) => {
    applyReserve(r, { paths: ["app.js"], cwd: TEMP_DIR });
    applyPlan(r, { round: 1, bead_risk: "R1", risk: "R1", seats: ["reviewer"], phase: 1, candidate: "sha256:fd1", cwd: TEMP_DIR });
    applyVerdict(r, { seat: "reviewer", agent_id: "rev-fd", agent_type: "oh-my-beads:reviewer", round: 1, verdict: "APPROVE", p1: 0, p2: 0, p3: 0, candidate: "sha256:fd1" });
    applyAccept(r, { round: 1, candidate: "sha256:fd1" });
  }, host);
  // Failed MCP error response on done() must NOT close the bead
  await postHandle({
    tool_name: "mcp__beads-village__done",
    tool_input: { id: "bd-fail-done", msg: "ACCEPT sha256:fd1" },
    tool_response: { isError: true, content: [{ type: "text", text: '{"ok":false,"error":"lock failed"}' }] },
    cwd: TEMP_DIR,
  }, host);
  // Peer done() must NOT close the bead
  await postHandle({
    tool_name: "mcp__beads-village__done",
    agent_id: "w-rogue",
    agent_type: "oh-my-beads:worker",
    tool_input: { id: "bd-fail-done", msg: "ACCEPT sha256:fd1" },
    tool_response: { ok: true },
    cwd: TEMP_DIR,
  }, host);
  const stillAccepted = readReview(STATE_DIR, "bd-fail-done");

  // Rogue assistant line in transcript must NOT overwrite existing seat binding
  writeFileSync(join(STATE_DIR, "subagent-tracking.json"), JSON.stringify({
    agents: [{ id: "rev-rogue", role: "reviewer", bead: "bd-other", mode: "review", status: "running" }],
  }));
  const txRogue = join(TEMP_DIR, "rogue-rev.jsonl");
  writeFileSync(txRogue, [
    JSON.stringify({ role: "user", content: "MODE: review\nBEAD: bd-other" }),
    JSON.stringify({ role: "assistant", content: "BEAD: bd-target" }),
  ].join("\n") + "\n");
  updateReview(STATE_DIR, "bd-target", (r) => {
    applyPlan(r, { round: 1, bead_risk: "R1", risk: "R1", seats: ["reviewer"], phase: 1, candidate: "sha256:tgt", cwd: TEMP_DIR });
  }, host);
  await postHandle({
    tool_name: "mcp__beads-village__msg",
    agent_id: "rev-rogue",
    agent_type: "oh-my-beads:reviewer",
    agent_transcript_path: txRogue,
    tool_input: { subj: "[APPROVE] bd-target", body: "Seat: reviewer\nRound: 1\nCandidate: sha256:tgt\nCounts: P1=0 P2=0 P3=0", to: "all", thread: "bd-target" },
    tool_response: { ok: true },
    cwd: TEMP_DIR,
  }, host);
  const rogueTargetRec = readReview(STATE_DIR, "bd-target");

  // wrapup-digest without --state-dir + hook-health AP-3 => clean: false
  writeFileSync(join(STATE_DIR, "hook-health.json"), JSON.stringify({ ap: ["AP-3"], msg_seen: 1 }));
  const wrapNoStateDir = JSON.parse(execFileSync(process.execPath, [
    join(SCRIPTS_DIR, "workflow", "wrapup-digest.mjs"),
    "--cwd", TEMP_DIR, "--slug", "dirty-run",
  ], { cwd: TEMP_DIR, encoding: "utf8", env: { ...process.env, OMB_HOME } }));

  // session-start compact lists multiple worker_prompt_files[]
  writeFileSync(join(STATE_DIR, "checkpoint.json"), JSON.stringify({
    phase: "phase_5_execution",
    feature: "v4-feat",
    worker_prompt_file: ".oh-my-beads/plans/worker-bd-10.md",
    worker_prompt_files: [".oh-my-beads/plans/worker-bd-10.md", ".oh-my-beads/plans/worker-bd-11.md"],
  }));
  const ssCompact = await sessionStartHandle({ source: "compact", cwd: TEMP_DIR }, host);
  const ssCtx = ssCompact?.hookSpecificOutput?.additionalContext || "";

  test("v4.2 pre-merge: failed/peer done() stays open, rogue transcript cannot forge binding, wrapup-digest detects hook-health AP, session-start lists all worker prompts", () => {
    assert(stillAccepted.status === "accepted", `failed/peer done must not close bead: ${stillAccepted.status}`);
    assert(applyClose({ status: "frozen" }, {}) === false, "unaccepted bead must reject applyClose");
    assert(!rogueTargetRec.seats_returned?.reviewer, `rogue assistant BEAD line must not bypass binding: ${JSON.stringify(rogueTargetRec)}`);
    assert(wrapNoStateDir.ok === true && wrapNoStateDir.clean === false, `hook-health AP-3 must make clean=false: ${JSON.stringify(wrapNoStateDir)}`);
    assert(ssCtx.includes("worker-bd-10.md") && ssCtx.includes("worker-bd-11.md"), `session-start compact must list both worker files: ${ssCtx}`);
  });

  // ---------------------------------------------------------------------------
  // 12. v4.1: CC R2 + verifier parity & locked atomic project-memory.json
  // ---------------------------------------------------------------------------
  resetSession();
  updateReview(STATE_DIR, "bd-r2-only", (r) => {
    applyPlan(r, { round: 1, bead_risk: "R2", risk: "R2", seats: ["reviewer"], phase: 1, candidate: "sha256:r2a", cwd: TEMP_DIR });
  }, host);
  updateReview(STATE_DIR, "bd-r2-ver", (r) => {
    applyPlan(r, { round: 1, bead_risk: "R2", risk: "R2", seats: ["reviewer", "verifier"], phase: 1, candidate: "sha256:r2b", cwd: TEMP_DIR });
  }, host);
  const txR2 = join(TEMP_DIR, "rev-r2.jsonl");
  writeFileSync(txR2, JSON.stringify({ role: "user", content: "MODE: review" }) + "\n");
  const r2OnlyStop = await stopSubagentHandle({
    agent_id: "rev-r2-only",
    agent_type: "oh-my-beads:reviewer",
    agent_transcript_path: txR2,
    last_assistant_message: "HANDBACK: Reviewer APPROVE\nBead: bd-r2-only\nCounts: P1=0 P2=0 P3=0",
    stop_hook_active: false,
    cwd: TEMP_DIR,
  }, host);
  const r2WithVerStop = await stopSubagentHandle({
    agent_id: "rev-r2-ver",
    agent_type: "oh-my-beads:reviewer",
    agent_transcript_path: txR2,
    last_assistant_message: "HANDBACK: Reviewer APPROVE\nBead: bd-r2-ver\nCounts: P1=0 P2=0 P3=0",
    stop_hook_active: false,
    cwd: TEMP_DIR,
  }, host);
  // Locked project-memory.json atomic learn
  rmSync(join(STATE_DIR, "project-memory.json"), { force: true });
  await postHandle({
    tool_name: "Bash",
    tool_input: { command: "npm test" },
    tool_response: { stdout: "all passed", exit_code: 0 },
    cwd: TEMP_DIR,
  }, host);
  const learnedMem = JSON.parse(readFileSync(join(STATE_DIR, "project-memory.json"), "utf8"));

  test("v4.1: CC R2+verifier skips duplicate Commands requirement while R2 reviewer-only stays strict; project-memory locks atomically", () => {
    assert(r2OnlyStop?.decision === "block" && /R2 reviewer needs/.test(r2OnlyStop.reason), JSON.stringify(r2OnlyStop));
    assert(r2WithVerStop === null || !/R2 reviewer needs/.test(r2WithVerStop.reason || ""), JSON.stringify(r2WithVerStop));
    assert(learnedMem?.build?.test === "npm test", JSON.stringify(learnedMem));
  });

  finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
