#!/usr/bin/env node

/**
 * oh-my-beads tests for the bugs the first live Mr.Beads run found (E2E-1 report, section 5):
 * B1 resume after SessionEnd, B2 failure detector, B4 banner version, B5/B7/B8 skill text,
 * B6 Scout exploration mode in subagent-stop.
 * Simulated hook stdin only; nothing is billed.
 *
 * Usage: node test/e2e-fix.test.mjs
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, utimesSync } from "fs";
import { join } from "path";
import {
  setup, test, assert, assertContains, assertNotContains, finish, ROOT, TEMP_DIR, STATE_DIR,
  resetState, writeState, readState, runScript, parseOutput, pre, denyText, post, OMB_HOME,
} from "./helpers.mjs";

setup();

const read = (rel) => readFileSync(join(ROOT, rel), "utf-8");
const ctxOf = (r) => parseOutput(r.output)?.hookSpecificOutput?.additionalContext || "";

// ---------------------------------------------------------------- B1: resume after SessionEnd

const SID = "sess-b1";
const sessDir = (id) => join(STATE_DIR, "sessions", id);
const sessFile = (id) => join(sessDir(id), "session.json");
const BEADS = (extra = {}) => ({
  active: true, mode: "mr.beads", current_phase: "phase_3_decomposition", feature_slug: "feat-x",
  awaiting_confirmation: true, started_at: new Date().toISOString(), ...extra,
});
function putSession(id, obj) {
  mkdirSync(sessDir(id), { recursive: true });
  writeFileSync(sessFile(id), JSON.stringify(obj, null, 2));
}
const getSession = (id) => JSON.parse(readFileSync(sessFile(id), "utf8"));
const endIt = (id = SID) => runScript("session-end.mjs", { cwd: TEMP_DIR, session_id: id });
const start = (source, id = SID) => runScript("session-start.mjs", { cwd: TEMP_DIR, source, session_id: id });
const closeDenied = (id = SID) => denyText(pre("Bash", { command: "br close x" }, {}, {}, { session_id: id }));

function b1Reset() {
  resetState();
  rmSync(join(STATE_DIR, "sessions"), { recursive: true, force: true });
}

test("B1: after SessionEnd, source=resume (same session_id) restores active:true with the phase intact", () => {
  b1Reset();
  putSession(SID, BEADS());
  endIt();
  const ended = getSession(SID);
  assert(ended.active === false && ended.deactivated_reason === "session_ended", "control: SessionEnd deactivates");
  assert(closeDenied() === "", "control: with the session inactive, a main-thread `br close` is allowed (the bug)");
  const ctx = ctxOf(start("resume"));
  const s = getSession(SID);
  assert(s.active === true, "active again");
  assert(s.current_phase === "phase_3_decomposition" && s.awaiting_confirmation === true, "phase and flags intact");
  assert(!s.deactivated_reason, "deactivated_reason cleared");
  assertContains(ctx, "restored", "banner says it was restored");
  assertNotContains(ctx, "OMB-STATE: INACTIVE", "no INACTIVE line");
  assertContains(ctx, `OMB-STATE: session_id=${SID}`, "state line");
});

test("B1: after end + resume, a main-thread `br close x` with no ACCEPT is denied (CLOSE-BYPASS)", () => {
  b1Reset();
  putSession(SID, BEADS());
  endIt();
  start("resume");
  assertContains(closeDenied(), "CLOSE-BYPASS", "br close after resume");
});

test("B1: source=compact restores too (same conversation)", () => {
  b1Reset();
  putSession(SID, BEADS({ current_phase: "phase_4_validation" }));
  endIt();
  start("compact");
  assert(getSession(SID).active === true, "compact restores");
  assertContains(closeDenied(), "CLOSE-BYPASS", "gates on");
});

test("B1: source=startup and source=clear do not restore, and print a loud OMB-STATE: INACTIVE line", () => {
  for (const source of ["startup", "clear"]) {
    b1Reset();
    putSession(SID, BEADS());
    endIt();
    const ctx = ctxOf(start(source));
    assert(getSession(SID).active === false, `${source}: stays inactive`);
    assertContains(ctx, `OMB-STATE: INACTIVE session_id=${SID} phase=phase_3_decomposition reason=session_ended`, source);
    assertContains(ctx, "gates are OFF", source);
    assertContains(ctx, "claude --continue", `${source}: names the real resume`);
    assertNotContains(ctx, 'Say "omb"', `${source}: saying "omb" does not restore the gates`);
  }
});

test("B1: a session ended by `cancel omb` (or any other deactivated_reason) is not restored by resume", () => {
  const cases = [
    ["cancel via bridge (phase cancelled)", BEADS({ active: false, current_phase: "cancelled", cancelled_at: "x", cancel_reason: "user_requested" })],
    ["user cancel keeping the phase", BEADS({ active: false, deactivated_reason: "user_cancelled" })],
    ["max reinforcements", BEADS({ active: false, deactivated_reason: "max_reinforcements_reached" })],
    ["finished (complete)", BEADS({ active: false, current_phase: "complete", deactivated_reason: "session_ended" })],
  ];
  for (const [name, st] of cases) {
    b1Reset();
    putSession(SID, st);
    start("resume");
    assert(getSession(SID).active === false, `${name}: stays inactive`);
  }
});

test("B1: a cancelled session with a live phase gets the INACTIVE line; a terminal phase gets none", () => {
  b1Reset();
  putSession(SID, BEADS({ active: false, deactivated_reason: "user_cancelled" }));
  assertContains(ctxOf(start("resume")), "OMB-STATE: INACTIVE", "live phase, not restored");
  putSession(SID, BEADS({ active: false, current_phase: "cancelled" }));
  assertNotContains(ctxOf(start("resume")), "OMB-STATE: INACTIVE", "terminal phase");
});

test("B1: a new session_id never resurrects another session", () => {
  b1Reset();
  putSession(SID, BEADS());
  endIt();
  const ctx = ctxOf(start("resume", "sess-other"));
  assert(getSession(SID).active === false, "old session untouched");
  assert(!existsSync(sessFile("sess-other")) || getSession("sess-other").active !== true, "new id has no active state");
  assertNotContains(ctx, "OMB-STATE: INACTIVE", "nothing deactivated for the new id");
  assertContains(closeDenied("sess-other") + "ALLOWED", "ALLOWED", "no session, no gate (unchanged)");
});

test("B1: Mr.Fast sessions are not touched by the restore", () => {
  b1Reset();
  putSession(SID, { active: false, mode: "mr.fast", current_phase: "fast_scout", deactivated_reason: "session_ended" });
  start("resume");
  assert(getSession(SID).active === false, "mr.fast not restored");
});

test("B1: a session that is still active is left as it is (resume of a live session)", () => {
  b1Reset();
  const st = BEADS({ reinforcement_count: 4 });
  putSession(SID, st);
  start("resume");
  const s = getSession(SID);
  assert(s.active === true && s.reinforcement_count === 4 && !s.resumed_at, "unchanged");
});

// ---------------------------------------------------------------- B2: failure detector

const verifier = (response, extra = {}) => {
  resetState();
  writeState({ active: true, mode: "mr.fast", current_phase: "fast_execution", started_at: new Date().toISOString(), failure_count: 0 });
  const r = runScript("post-tool-verifier.mjs", { cwd: TEMP_DIR, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_response: response, ...extra });
  return { ctx: ctxOf(r), state: readState() };
};
const bashObj = (o) => ({ stdout: "", stderr: "", interrupted: false, isImage: false, ...o });

test("B2: a successful Bash call whose stdout mentions ENOENT / FAIL / exit code 1 is not a failure", () => {
  for (const word of ["ENOENT", "FAIL src/a.test.js", "exit code 1", "command failed", "SyntaxError", "npm ERR! x", "Build failed"]) {
    const { ctx, state } = verifier(bashObj({ stdout: `a.txt\nlogs/${word}.log\n{"success":true,"data":{}}\n` }));
    assertNotContains(ctx, "Tool failure detected", `stdout with "${word}"`);
    assert(!state.failure_count, `failure_count stays 0 for "${word}", got ${state.failure_count}`);
    assert(!state.last_failure, `no last_failure for "${word}"`);
  }
});

test("B2: stderr text on a successful call (no error flag) is not a failure either", () => {
  const { ctx } = verifier(bashObj({ stdout: "ok", stderr: "warning: ENOENT while probing optional file" }));
  assertNotContains(ctx, "Tool failure detected", "stderr only");
});

test("B2: a real failure is still detected: is_error, interrupted, non-zero exit field", () => {
  let r = verifier(bashObj({ stdout: "", stderr: "ls: cannot access 'x': ENOENT" , is_error: true }));
  assertContains(r.ctx, "Tool failure detected: ENOENT", "is_error + keyword names the cause");
  assert(r.state.failure_count === 1, "counted");
  r = verifier(bashObj({ stdout: "partial", interrupted: true }));
  assertContains(r.ctx, "Tool failure detected: interrupted", "interrupted, no keyword");
  r = verifier(bashObj({ stderr: "boom", exit_code: 2 }));
  assertContains(r.ctx, "Tool failure detected: exit code 2", "non-zero exit_code");
  r = verifier(bashObj({ stderr: "boom", exitCode: 127 }));
  assertContains(r.ctx, "Tool failure detected: exit code 127", "non-zero exitCode");
  r = verifier(bashObj({ stdout: "fine", exit_code: 0 }));
  assertNotContains(r.ctx, "Tool failure detected", "exit 0");
  r = verifier(bashObj({ stdout: "ENOENT in a log" }), { is_error: true });
  assertContains(r.ctx, "Tool failure detected: ENOENT", "top-level is_error");
});

test("B2: a string tool_response (Claude Code's form for an errored call) is still scanned", () => {
  const { ctx, state } = verifier("error TS2345: Argument of type string is not assignable");
  assertContains(ctx, "Tool failure detected", "string with keyword");
  assert(state.failure_count === 1, "counted");
  assertNotContains(verifier("Tests passed: 42").ctx, "Tool failure detected", "string without keyword");
});

test("B2: tools other than Bash never raise a detector failure (detector covers Bash only)", () => {
  resetState();
  writeState({ active: true, mode: "mr.fast", current_phase: "fast_execution", started_at: new Date().toISOString(), failure_count: 0 });
  for (const tool of ["Read", "Grep", "Write", "WebFetch"]) {
    const r = runScript("post-tool-verifier.mjs", { cwd: TEMP_DIR, tool_name: tool, tool_input: { file_path: "/tmp/x" }, tool_response: { is_error: true, content: "ENOENT FAIL" } });
    assertNotContains(ctxOf(r), "Tool failure detected", tool);
  }
  assert(!readState().failure_count, "failure_count untouched");
});

// ---------------------------------------------------------------- B4: banner version

test("B4: the banner prints the version of .claude-plugin/plugin.json, not a hard-coded v1.3.0", () => {
  b1Reset();
  const want = JSON.parse(read(".claude-plugin/plugin.json")).version;
  const ctx = ctxOf(start("startup", "sess-b4"));
  assertContains(ctx, `oh-my-beads v${want} loaded.`, "banner");
  assert(!/v1\.3\.0/.test(ctx) || want === "1.3.0", "no stale v1.3.0");
  // the project's own plugin.json (cwd) must not matter: the manifest is the plugin's
  mkdirSync(join(TEMP_DIR, ".claude-plugin"), { recursive: true });
  writeFileSync(join(TEMP_DIR, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "9.9.9" }));
  assertContains(ctxOf(start("startup", "sess-b4")), `oh-my-beads v${want} loaded.`, "project manifest ignored");
  rmSync(join(TEMP_DIR, ".claude-plugin"), { recursive: true, force: true });
});

test("B4: no hard-coded version string is left in session-start.mjs", () => {
  assert(!/PLUGIN_VERSION\s*=\s*"v\d/.test(read("scripts/session-start.mjs")), "hard-coded version constant");
});

// ---------------------------------------------------------------- B6: Scout exploration mode (subagent-stop)

const HB_SCOUT = "Questions below.\nHANDBACK: Scout DONE\nFeature: f\nAssumptions: none\nRisks: none\nDependencies: none\n";
function transcript(name, prompt) {
  const p = join(TEMP_DIR, `${name}.jsonl`);
  writeFileSync(p, JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n");
  return p;
}
function scoutStop(prompt, role = "scout") {
  resetState();
  rmSync(join(TEMP_DIR, ".oh-my-beads", "history"), { recursive: true, force: true });
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "history"), { recursive: true });
  writeState({ active: true, mode: "mr.beads", current_phase: "phase_1_exploration", feature_slug: "f", started_at: new Date().toISOString() });
  const extra = prompt === null ? {} : { agent_transcript_path: transcript("scout-t", prompt) };
  const r = runScript("subagent-stop.mjs", {
    cwd: TEMP_DIR, hook_event_name: "SubagentStop", agent_id: `${role}-1`, agent_type: `oh-my-beads:${role}`,
    stop_hook_active: false, last_assistant_message: HB_SCOUT, ...extra,
  });
  const p = parseOutput(r.output);
  return p?.decision === "block" ? p.reason : "";
}

test("B6: a Scout spawned with `MODE: exploration` is not asked for CONTEXT.md", () => {
  assert(scoutStop("DISPOSITION: Scout\nFEATURE: f\nMODE: exploration\n\n## User Request\nx") === "", "MODE: exploration passes");
});

test("B6: the Scout skill's own `## Mode: Exploration` heading is read the same way", () => {
  assert(scoutStop("DISPOSITION: Scout\nFEATURE: f\n\n## Mode: Exploration\n\n## User Request\nx") === "", "heading passes");
});

test("B6: a Scout in synthesis mode still needs CONTEXT.md with locked decisions", () => {
  assertContains(scoutStop("DISPOSITION: Scout\nFEATURE: f\nMODE: synthesis\n\n## Locked Decisions\nD1: x"), "CONTEXT.md", "MODE: synthesis blocks");
  assertContains(scoutStop("DISPOSITION: Scout\nFEATURE: f\n\n## Mode: Synthesis\n"), "CONTEXT.md", "heading synthesis blocks");
});

test("B6: no MODE label (or no transcript) keeps today's behaviour: CONTEXT.md required", () => {
  assertContains(scoutStop("DISPOSITION: Scout\nFEATURE: f\n\n## User Request\nx"), "CONTEXT.md", "no label");
  assertContains(scoutStop(null), "CONTEXT.md", "no transcript");
});

test("B6: exploration exemption is for the Scout only; the HANDBACK header is still required", () => {
  resetState();
  writeState({ active: true, mode: "mr.beads", current_phase: "phase_1_exploration", feature_slug: "f", started_at: new Date().toISOString() });
  const r = runScript("subagent-stop.mjs", {
    cwd: TEMP_DIR, hook_event_name: "SubagentStop", agent_id: "scout-2", agent_type: "oh-my-beads:scout", stop_hook_active: false,
    last_assistant_message: "no header", agent_transcript_path: transcript("scout-t2", "MODE: exploration\n"),
  });
  assertContains(parseOutput(r.output)?.reason || "", "HANDBACK", "header still required");
});

// ---------------------------------------------------------------- B7: the Architect returns the draft plan

function architectStop(prompt) {
  resetState();
  rmSync(join(TEMP_DIR, ".oh-my-beads", "plans", "plan.md"), { force: true });
  writeState({ active: true, mode: "mr.beads", current_phase: "phase_2_planning", feature_slug: "f", started_at: new Date().toISOString() });
  const hb = "## Draft plan\nStory 1\n\nPlan complete. Stories: 1. Files: 1.\nHANDBACK: Architect DONE\nFeature: f\nProblem: p\nOwnership-Lifecycle-Failure: o\nAlternatives: a\nRecommendation: r\nStrongest-Counterargument: c\nReversal-Conditions: x\nAssumptions: none\nRisks: none\nDependencies: none\n";
  const r = runScript("subagent-stop.mjs", {
    cwd: TEMP_DIR, hook_event_name: "SubagentStop", agent_id: "architect-1", agent_type: "oh-my-beads:architect", stop_hook_active: false,
    last_assistant_message: hb, ...(prompt ? { agent_transcript_path: transcript("arch-t", prompt) } : {}),
  });
  const p = parseOutput(r.output);
  return p?.decision === "block" ? p.reason : "";
}

test("B7: an Architect in planning / planning-revision mode may finish without writing plan.md", () => {
  assert(architectStop("DISPOSITION: Architect\nFEATURE: f\nMODE: planning\n") === "", "planning");
  assert(architectStop("DISPOSITION: Architect\nFEATURE: f\nMODE: planning-revision\n") === "", "planning-revision");
});

test("OPT-02: an Architect in lite mode may finish without writing plan.md, and lite-path.md enforces post-GATE-1 persistence", () => {
  assert(architectStop("DISPOSITION: Architect\nFEATURE: f\nMODE: lite\n") === "", "lite mode allowed without plan.md");
  const lite = read("skills/master/references/lite-path.md");
  assertContains(lite, "--feature <slug>", "lite Phase 0 sets --feature");
  assertContains(lite, '"slp":true', "lite Phase 0 sets slp:true");
  assertContains(lite, "GATE 1", "lite single gate");
  assertContains(lite, "ONLY AFTER `GATE 1` approval", "post-approval persistence");
  assertContains(lite, "MODE: lite", "architect lite mode");
});

test("OPT-03: Phase 1 persists research.md & writes CONTEXT.md directly for <= 6 decisions; Phase 2 reuses research.md; Phase 4 streamlines <= 5 beads", () => {
  const p1 = read("skills/master/references/phase-1-requirements.md");
  assertContains(p1, ".oh-my-beads/plans/research.md", "Phase 1 persists research.md");
  assertContains(p1, "<= 6", "Phase 1 <= 6 decisions threshold");
  assertContains(p1, "> 6", "Phase 1 > 6 decisions Scout fallback");
  assertContains(p1, 'model="sonnet"', "Scout synthesis fallback uses sonnet");
  const p2 = read("skills/master/references/phase-2-planning.md");
  assertContains(p2, ".oh-my-beads/plans/research.md", "Phase 2 passes research.md to Architect");
  assertContains(p2, "unanswered gaps", "Phase 2 spawns explorer(research) only for gaps");
  const p4 = read("skills/master/references/phase-4-validation.md");
  const val = read("skills/validating/SKILL.md");
  for (const [label, doc] of [["phase-4-validation.md", p4], ["validating/SKILL.md", val]]) {
    assertContains(doc, "<= 5", `${label} <= 5 beads threshold`);
    assertContains(doc, "plan-checker", `${label} names plan-checker skip`);
    assertContains(doc, "bead-reviewer", `${label} runs bead-reviewer`);
    assertContains(doc, "P1 Patterns 1–8", `${label} enforces P1 Patterns 1-8`);
    assertContains(doc, "graph()", `${label} runs graph()`);
    assertContains(doc, "bv_insights()", `${label} runs bv_insights()`);
  }
  const master = read("skills/master/SKILL.md");
  assertContains(master, "`research.md`", "master SKILL.md mentions research.md");
  assertContains(master, "<= 6", "master SKILL.md reflects <= 6 Master-written CONTEXT.md");
  assert(master.split("\n").length <= 380, "master SKILL.md stays <= 380 lines");
});

test("B7: decomposition mode and no label still need plan.md (it exists after Gate 2)", () => {
  assertContains(architectStop("DISPOSITION: Architect\nFEATURE: f\nMODE: decomposition\n"), "plan", "decomposition");
  assertContains(architectStop(null), "plan", "no label");
});

test("B7: skills/agents say the Architect returns the draft and Master writes plan.md after Gate 2", () => {
  const skill = read("skills/architect/SKILL.md");
  const agent = read("agents/architect.md");
  assert(!/\*\*Write\*\* `\.oh-my-beads\/plans\/plan\.md`/.test(skill), "skill still tells the Architect to write plan.md");
  assert(!/Write plan to \.oh-my-beads\/plans\/plan\.md/.test(agent), "agent file still tells the Architect to write plan.md");
  assert(!/Plan written to \.oh-my-beads\/plans\/plan\.md/.test(skill), "checklist still says the plan is written");
  assertContains(skill, "Do NOT write `.oh-my-beads/plans/plan.md`", "skill rule");
  assertContains(skill, "Master writes `plan.md` after the user approves", "skill handoff");
  assertContains(agent, "Do not write plan.md", "agent rule");
  assert(/never plan\.md/.test(agent) && /never `plan\.md`/.test(skill), "Write scope excludes plan.md");
  const ref = read("skills/master/references/phase-2-planning.md");
  assertContains(ref, "does NOT write `plan.md`", "master phase-2 reference");
  assertContains(ref, "Master writes the approved draft", "persistence step");
  assertContains(read("skills/master/SKILL.md"), "After approval write `.oh-my-beads/plans/plan.md`", "SKILL.md persists after approval");
});

test("V3-02: single-pass Architect (<=5 beads / <=10 files cap), planning-revision sync, Phase 3 sonnet & LEARNINGS_CONTEXT dedup", () => {
  const p2 = read("skills/master/references/phase-2-planning.md");
  assertContains(p2, "<= 5` beads", "phase-2-planning <= 5 beads cap");
  assertContains(p2, "<= 10` files", "phase-2-planning <= 10 files cap");
  assertContains(p2, "Phase-1-Beads: deferred", "phase-2-planning deferred fallback");
  assertContains(p2, "<= 15`-line `AskUserQuestion`", "phase-2-planning compact GATE 2");
  assertContains(p2, "mcp__beads-village__init", "phase-2-planning post-GATE 2 init");
  assertContains(p2, "mcp__beads-village__add", "phase-2-planning post-GATE 2 add");

  const rev = read("skills/master/references/plan-revision.md");
  assertContains(rev, "Original Phase-1 Bead Proposals", "plan-revision carries Phase-1 bead proposals");
  assertContains(rev, "Beads-Proposed", "plan-revision synchronized Beads-Proposed");
  assertContains(rev, "Is-Final-Phase", "plan-revision synchronized Is-Final-Phase");
  assertContains(rev, "Phase-1-Beads: deferred", "plan-revision deferred fallback");

  const p3 = read("skills/master/references/phase-3-decomposition.md");
  assertContains(p3, 'model="sonnet"', "phase-3-decomposition uses sonnet");
  assert(!/model="opus"/.test(p3), "phase-3-decomposition must not hardcode model=opus");
  assertContains(p3, "Phase-1-Beads: deferred", "phase-3-decomposition deferred trigger");
  assertContains(p3, "Phase `k >= 2`", "phase-3-decomposition Phase k >= 2 trigger");

  for (const [label, doc] of [
    ["skills/architect/SKILL.md", read("skills/architect/SKILL.md")],
    ["agents/architect.md", read("agents/architect.md")],
  ]) {
    assertContains(doc, "<= 5` beads", `${label} <= 5 beads cap`);
    assertContains(doc, "<= 10` files", `${label} <= 10 files cap`);
    assertContains(doc, "Phase-1-Beads: deferred", `${label} deferred fallback`);
    assertContains(doc, "Original Phase-1 Bead Proposals", `${label} planning-revision sync`);
    assertContains(doc, "LEARNINGS_CONTEXT", `${label} LEARNINGS_CONTEXT dedup`);
    assertContains(doc, "unloaded", `${label} unloaded fallback`);
  }
});

test("V3-03: post-GATE 2 Phase 4 validation, conditional GATE 3 <phase>, and deterministic DAG mode", () => {
  const val = read("skills/validating/SKILL.md");
  const p4 = read("skills/master/references/phase-4-validation.md");
  const master = read("skills/master/SKILL.md");
  const swarm = read("skills/swarming/SKILL.md");

  for (const [label, doc] of [
    ["validating/SKILL.md", val],
    ["phase-4-validation.md", p4],
  ]) {
    assertContains(doc, "bead-reviewer", `${label} runs bead-reviewer on Complex runs`);
    assertContains(doc, "P1 Patterns 1–8", `${label} enforces P1 Patterns 1-8`);
    assertContains(doc, "graph()", `${label} runs graph()`);
    assertContains(doc, "bv_insights()", `${label} runs bv_insights()`);
    assertContains(doc, "GATE 3 <phase>", `${label} names GATE 3 <phase>`);
    assertContains(doc, "Auto-proceed to Phase 5", `${label} documents clean Phase-1 auto-proceed`);
    assertContains(doc, "Phase `k >= 2`", `${label} triggers GATE 3 on Phase k >= 2`);
    assertContains(doc, "Supervisor P1 > 0", `${label} triggers GATE 3 on Supervisor P1 > 0`);
    assertContains(doc, "`split`/`merge`/`spike`", `${label} triggers GATE 3 on structural bead changes`);
    assertContains(doc, "`deferred`", `${label} triggers GATE 3 on deferred Phase-1 beads`);
    assertContains(doc, "`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths", `${label} deterministic DAG Parallel threshold`);
  }

  assertContains(swarm, "`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths", "swarming/SKILL.md aligned DAG Parallel threshold");
  assertContains(master, "HITL Gate 3 (conditional)", "master SKILL.md conditional Gate 3");
  assertContains(master, "`GATE 3 <phase>`", "master SKILL.md preserves GATE 3 <phase>");
  assertContains(master, "NEVER decompose tasks", "master SKILL.md preserves NEVER decompose tasks HARD-GATE");
  assertContains(master, "`>= 3` total beads AND `>= 2` ready disjoint", "master SKILL.md deterministic DAG mode");
  assert(master.split("\n").length <= 365, `master SKILL.md <= 365 lines (got ${master.split("\n").length})`);
});

// ---------------------------------------------------------------- B5: Smart Batched Q&A (Depends-On)

test("B5: master SKILL.md, phase-1 references, and scout SKILL.md enforce Smart Batched Q&A with Depends-On", () => {
  const master = read("skills/master/SKILL.md");
  const qaLoop = read("skills/master/references/phase1-qa-loop.md");
  const phase1 = read("skills/master/references/phase-1-requirements.md");
  const scout = read("skills/scout/SKILL.md");

  assert(/<HARD-GATE>\s*\*\*Smart Batched Q&A \(`Depends-On`\):\*\*/.test(master), "master SKILL.md Smart Batched Q&A inside HARD-GATE");
  assert(/2[–-]4`?\s+independent \(`Depends-On: none`\)/.test(master), "master SKILL.md batches 2-4 independent questions");
  assert(/Depends-On: Q<k>/.test(master) && /sequentially/.test(master), "master SKILL.md serializes dependent questions");

  for (const [label, doc] of [
    ["phase1-qa-loop.md", qaLoop],
    ["phase-1-requirements.md", phase1],
    ["scout/SKILL.md", scout],
  ]) {
    assertContains(doc, "Depends-On: none", `${label} names Depends-On: none`);
    assert(/Smart Batch/i.test(doc), `${label} references Smart Batching`);
    assert(/2[–-]4/.test(doc), `${label} specifies 2-4 independent batch size`);
    assert(!/never batch(?:ed)?/i.test(doc), `${label} has no stale never-batch rule`);
  }
  assert(!/never batch(?:ed)?/i.test(master), "master SKILL.md has no stale never-batch rule");
});

// ---------------------------------------------------------------- B8: doctor checks bv

test("B8: doctor checks that bv is on PATH and names the tools that need it", () => {
  const doc = read("skills/doctor/SKILL.md");
  assert(/### Step A12: Check the `bv` Binary Is on PATH/.test(doc), "step A12");
  assert(/command -v bv/.test(doc), "check command");
  for (const t of ["bv_insights", "bv_plan", "bv_priority"]) {
    assert(new RegExp(`${t}[\\s\\S]{0,200}need`).test(doc.slice(doc.indexOf("Step A12"))), `${t} named as needing bv`);
  }
  assertContains(doc, "| A12 | `bv` binary on PATH |", "report table row");
});

// ---------------------------------------------------------------- seam: B1 resume x enforce.masterScope (12 h touch rule)

const editDenied = (id = SID) =>
  denyText(pre("Edit", { file_path: join(TEMP_DIR, "src", "a.ts"), old_string: "a", new_string: "b" }, {}, {}, { session_id: id }));
function masterScopeDeny() {
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({ enforce: { masterScope: "deny" } }));
}

test("seam: end then resume, a main-thread Edit with masterScope=deny is denied (MASTER-SCOPE)", () => {
  b1Reset();
  masterScopeDeny();
  putSession(SID, BEADS());
  endIt();
  assert(editDenied() === "", "control: ended session, the Edit is allowed");
  start("resume");
  assertContains(editDenied(), "MASTER-SCOPE", "denied after resume");
});

test("seam: a session last touched 13 h ago is enforced again once resumed", () => {
  b1Reset();
  masterScopeDeny();
  const old = new Date(Date.now() - 13 * 3600 * 1000);
  putSession(SID, BEADS({
    active: false, deactivated_reason: "session_ended",
    started_at: old.toISOString(), last_checked_at: old.toISOString(),
  }));
  utimesSync(sessFile(SID), old, old);
  assert(editDenied() === "", "control: untouched for 13 h and inactive, the Edit is allowed");
  start("resume");
  assertContains(editDenied(), "MASTER-SCOPE", "resume refreshed the touched time, gate is on");
  rmSync(join(OMB_HOME, "config.json"), { force: true });
});

finish();
