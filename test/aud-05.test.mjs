#!/usr/bin/env node

/**
 * AUD-05 tests: fast-scout & executor contracts, BRIEF.md lifecycle & verification,
 * beads-village@2.1.0 rules, and executor subagent-tracker description.
 *
 * Usage: node test/aud-05.test.mjs
 */

import { readFileSync, writeFileSync, rmSync, existsSync } from "fs";
import { join } from "path";
import {
  ROOT, TEMP_DIR, STATE_DIR, OMB_HOME,
  setup, resetState, writeState, runScript, parseOutput,
  test, assert, assertContains, assertNotContains, finish,
} from "./helpers.mjs";

process.env.OMB_HOME = OMB_HOME;
setup();

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const briefPath = join(TEMP_DIR, "BRIEF.md");

function cleanupBrief() {
  if (existsSync(briefPath)) rmSync(briefPath, { force: true });
}

// 1. SubagentStop verifies structured inline brief for fast-scout (OPT-01 supersedes BRIEF.md)
test("AUD-05: fast-scout stop without structured inline brief is blocked by subagent-stop.mjs", () => {
  resetState();
  cleanupBrief();
  writeState({
    active: true,
    current_phase: "fast_scout",
    mode: "mr.fast",
    started_at: new Date().toISOString(),
  });
  const { output } = runScript("subagent-stop.mjs", {
    cwd: TEMP_DIR,
    hook_event_name: "SubagentStop",
    agent_id: "fs-aud05-missing",
    agent_type: "oh-my-beads:fast-scout",
    last_assistant_message: "Done looking at src/app.ts.",
  });
  const parsed = parseOutput(output);
  assert(parsed?.decision === "block", `expected block when inline brief missing, got: ${output}`);
  assertContains(parsed?.reason || "", "Structured inline brief delivered", "block reason should name structured inline brief");
});

test("AUD-05: fast-scout stop with structured inline brief passes subagent-stop.mjs", () => {
  resetState();
  cleanupBrief();
  writeState({
    active: true,
    current_phase: "fast_scout",
    mode: "mr.fast",
    started_at: new Date().toISOString(),
  });
  const { output } = runScript("subagent-stop.mjs", {
    cwd: TEMP_DIR,
    hook_event_name: "SubagentStop",
    agent_id: "fs-aud05-ok",
    agent_type: "oh-my-beads:fast-scout",
    last_assistant_message: "## Brief — Mr.Fast Analysis\n\nRoot cause: Fix typo in src/app.ts:42.",
  });
  assert(output.trim() === "", `expected empty output on success, got: ${output}`);
  assert(!existsSync(briefPath), "fast-scout must not require or write BRIEF.md");
});

// 2. SubagentStart tracker records concrete description for executor (not unknown)
test("AUD-05: executor start in subagent-tracker.mjs records concrete Expected description", () => {
  resetState();
  const { output } = runScript("subagent-tracker.mjs", {
    cwd: TEMP_DIR,
    hook_event_name: "SubagentStart",
    agent_id: "exec-aud05-1",
    agent_type: "oh-my-beads:executor",
  });
  const parsed = parseOutput(output);
  const ctx = parsed?.hookSpecificOutput?.additionalContext || "";
  assertContains(ctx, "Subagent started: executor (exec-aud05-1).", "tracker should log executor");
  assertNotContains(ctx, "Expected: unknown", "executor must not log Expected: unknown");

  const tracking = JSON.parse(readFileSync(join(STATE_DIR, "subagent-tracking.json"), "utf8"));
  const entry = tracking.agents.find((a) => a.id === "exec-aud05-1");
  assert(entry && entry.role === "executor", "executor tracking entry should exist");
  assert(entry.expected_deliverables && entry.expected_deliverables !== "unknown",
    `expected concrete deliverables, got: ${entry?.expected_deliverables}`);
});

// 3. fast-scout agent & skill contracts
test("AUD-05: fast-scout docs have no contradictions and no subagent AskUserQuestion instructions", () => {
  const agent = read("agents/fast-scout.md");
  const skill = read("skills/fast-scout/SKILL.md");

  assertNotContains(agent, "returns inline summary", "no inline-summary contradiction");
  assertNotContains(agent, "10-question", "full Scout cap is 8, not 10");
  assertNotContains(agent, "MAX 2 AskUserQuestion", "no subagent AskUserQuestion call");
  assertNotContains(agent, "Writing files (you are read-only)", "no read-only/BRIEF contradiction");
  assertContains(agent, "disallowedTools: Write, Edit, MultiEdit, NotebookEdit, Agent, AskUserQuestion",
    "Write and AskUserQuestion should be in disallowedTools");
  assertContains(agent, "structured inline brief", "agent documents structured inline brief");

  assertNotContains(skill, "Use `AskUserQuestion`", "skill must not instruct subagent AskUserQuestion");
  assertNotContains(skill, "**AskUserQuestion** — clarify", "skill Tool_Usage must not list AskUserQuestion as usable");
  assertContains(skill, "structured inline brief", "skill documents structured inline brief");
});

// 4. executor & mr-fast contracts, single compounding owner, beads-village@2.1.0 rules, BRIEF.md cleanup
test("AUD-05: executor and mr-fast contracts align on compounding, model routing, beads-village 2.1.0, and cleanup", () => {
  const executor = read("agents/executor.md");
  const mrFast = read("skills/mr-fast/SKILL.md");
  const gitignore = read(".gitignore");

  // Single compounding owner
  assertNotContains(executor, "<Post_Execution_Learning>", "executor must not duplicate post-execution learning");
  assertContains(mrFast, "### C2. Post-Execution Learning (Mini-Compounding)", "mr-fast owns mini-compounding");

  // Model routing aligned with config.mjs (no Complex/Opus tier)
  assertNotContains(executor, "**Opus**: Complex autonomous work", "executor must not list Opus/Complex tier");
  assertContains(executor, "models.executor", "executor references config.mjs models.executor");

  // beads-village@2.1.0 rules in both docs
  for (const [name, content] of [["agents/executor.md", executor], ["skills/mr-fast/SKILL.md", mrFast]]) {
    assertContains(content, "mcp__plugin_oh-my-beads_beads-village__", `${name} documents plugin prefix`);
    assertContains(content, "mcp__beads-village__", `${name} documents project .mcp.json prefix`);
    assertContains(content, "literal directory", `${name} documents 2.1.0 literal-directory reserve rule`);
    assertContains(content, "release()", `${name} documents failure/retry release()`);
  }

  // Turbo skips init() and does not instruct reserve()
  const turboSection = mrFast.slice(mrFast.indexOf("## Turbo Path"), mrFast.indexOf("## Standard Path"));
  assertNotContains(turboSection, "mcp__beads-village__reserve", "Turbo path must not instruct reserve()");

  // BRIEF.md lifecycle (OPT-01): ignored in .gitignore and never written by Mr.Fast; C3 Cleanup deactivates session
  assert(/^BRIEF\.md$/m.test(gitignore), ".gitignore must ignore BRIEF.md");
  const cleanupSection = mrFast.slice(mrFast.indexOf("### C3. Cleanup"), mrFast.indexOf("</Steps>"));
  assertContains(cleanupSection, "state-bridge.cjs", "C3 Cleanup deactivates session via state-bridge.cjs");
  assertContains(mrFast, "never write `BRIEF.md`", "mr-fast prohibits writing BRIEF.md");
});

// 5. All 4 Mr.Fast docs conform to docs.test.mjs path rules
test("AUD-05: all 4 Mr.Fast docs have zero relative skills/ paths and zero bare references/ paths", () => {
  const relSkill = /(?<![\w.}\/-])skills\/[a-z][a-z-]*\/(?:SKILL\.md|references\/)/;
  const bareRef = /(?<![\w}\/-])references\/[\w.-]+\.md/;
  for (const rel of [
    "agents/fast-scout.md",
    "skills/fast-scout/SKILL.md",
    "agents/executor.md",
    "skills/mr-fast/SKILL.md",
  ]) {
    const content = read(rel);
    assert(!relSkill.test(content), `${rel} contains relative skills/ path`);
    if (rel.endsWith("SKILL.md")) {
      assert(!bareRef.test(content), `${rel} contains bare references/ path`);
    }
  }
});

finish();
