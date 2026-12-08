#!/usr/bin/env node

/**
 * oh-my-beads tests for lane E of the fix-all round: PowerShell (P2-2), Peer file-tool writes outside the project (P2-3),
 * keyword N8, state-bridge F4. Simulated hook stdin only. Every test here fails on 508b534.
 *
 * Usage: node test/e-enforcer.test.mjs
 */

import { mkdirSync, symlinkSync, existsSync } from "fs";
import { execFileSync } from "child_process";
import { join } from "path";
import {
  setup, test, assert, assertContains, finish, TEMP_DIR, OMB_HOME, SCRIPTS_DIR,
  resetState, writeState, runStateBridge, runScript, parseOutput, slpReset, readState,
  SLP_SESSION, WORKER, SEAT, MASTER, pre, denyText, warnText,
} from "./helpers.mjs";

setup();

// ---------------------------------------------------------------- P2-2: PowerShell

test("P2-2: a Peer's PowerShell call is denied without parsing, every role, any command", () => {
  slpReset();
  for (const who of [WORKER, SEAT("reviewer"), SEAT("verifier"), SEAT("explorer"), SEAT("test-engineer")]) {
    for (const command of ["br close b1", "Get-ChildItem", ""]) {
      const d = denyText(pre("PowerShell", { command }, who));
      assert(d.includes("PowerShell"), `${who.agent_type} ${JSON.stringify(command)}: ${d || "allowed"}`);
    }
  }
  assert(denyText(pre("Bash", { command: "br close b1" }, WORKER)) !== "", "Bash is still denied");
});

test("P2-2: Master's PowerShell call is a warning, not a deny", () => {
  slpReset();
  const p = pre("PowerShell", { command: "Get-ChildItem" }, MASTER);
  assert(denyText(p) === "", "Master not denied");
  assertContains(warnText(p), "PowerShell", "warning");
});

test("P2-2: outside an active Mr.Beads session PowerShell is untouched (Mr.Fast executor)", () => {
  resetState();
  writeState({ ...SLP_SESSION(), mode: "mr.fast" });
  assert(denyText(pre("PowerShell", { command: "Get-ChildItem" }, { agent_id: "e1", agent_type: "oh-my-beads:executor" })) === "", "Mr.Fast untouched");
});

// ---------------------------------------------------------------- P2-3: Peer writes outside the project

test("P2-3: a Worker's file tools are denied on OMB_HOME, ~/.claude, the plugin, .claude/settings*.json and .mcp.json", () => {
  slpReset();
  const home = join(TEMP_DIR, "fake-home");
  const plugin = join(TEMP_DIR, "fake-plugin");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(plugin, "hooks"), { recursive: true });
  const env = { HOME: home, CLAUDE_PLUGIN_ROOT: plugin };
  const paths = [
    join(OMB_HOME, "config.json"),
    join(OMB_HOME, "projects", "x", "session.json"),
    join(OMB_HOME, "skills", "s.md"),
    join(home, ".claude", "settings.json"),
    join(plugin, "hooks", "hooks.json"),
    join(TEMP_DIR, ".claude", "settings.json"),
    join(TEMP_DIR, ".claude", "settings.local.json"),
    join(TEMP_DIR, ".mcp.json"),
    TEMP_DIR + "/sub/../.mcp.json", // not normalised by the caller
  ];
  for (const tool of ["Write", "Edit", "MultiEdit"]) {
    for (const file_path of paths) {
      const d = denyText(pre(tool, { file_path, content: "x" }, WORKER, env));
      assert(d.includes("STATE-OWNER"), `${tool} ${file_path}: ${d || "allowed"}`);
    }
  }
  const d = denyText(pre("NotebookEdit", { notebook_path: join(OMB_HOME, "config.json") }, WORKER, env));
  assert(d.includes("STATE-OWNER"), `NotebookEdit: ${d || "allowed"}`);
});

test("P2-3: a Worker is denied through a symlink that points at OMB_HOME", () => {
  slpReset();
  mkdirSync(OMB_HOME, { recursive: true });
  try { symlinkSync(OMB_HOME, join(TEMP_DIR, "lnk")); } catch { /* exists */ }
  const d = denyText(pre("Write", { file_path: join(TEMP_DIR, "lnk", "config.json"), content: "x" }, WORKER));
  assert(d.includes("STATE-OWNER"), d || "allowed");
});

test("P2-3: a Worker may still write project files; a Master may write .oh-my-beads/plans/ and is not widened", () => {
  slpReset();
  const env = { HOME: join(TEMP_DIR, "fake-home"), CLAUDE_PLUGIN_ROOT: join(TEMP_DIR, "fake-plugin") };
  for (const f of ["src/a.txt", ".claude/commands/x.md", "settings.json", "docs/.mcp.json.md"]) {
    assert(denyText(pre("Write", { file_path: join(TEMP_DIR, f), content: "x" }, WORKER, env)) === "", `Worker ${f}`);
  }
  assert(denyText(pre("Edit", { file_path: join(TEMP_DIR, "src/a.txt") }, WORKER, env)) === "", "Worker Edit src");
  assert(denyText(pre("Write", { file_path: join(TEMP_DIR, ".oh-my-beads/plans/plan.md"), content: "x" }, MASTER, env)) === "", "Master plans/");
  // Master is not a Peer: the new rule does not apply to it (the project state root stays denied by STATE-OWNER).
  assert(denyText(pre("Write", { file_path: join(TEMP_DIR, ".claude", "settings.json"), content: "x" }, MASTER, env)) === "", "Master not widened");
});

test("P2-3: the rule runs only in an active Mr.Beads session", () => {
  resetState();
  writeState({ ...SLP_SESSION(), mode: "mr.fast" });
  assert(denyText(pre("Write", { file_path: join(TEMP_DIR, ".mcp.json"), content: "x" }, WORKER)) === "", "Mr.Fast untouched");
});

test("AUD-13: --plugin-dir <this repo> dev mode skips CLAUDE_PLUGIN_ROOT consistently while installed plugins outside cwd stay denied", () => {
  slpReset();
  const home = join(TEMP_DIR, "fake-home");
  const outsidePlugin = join(home, "installed-plugin");
  mkdirSync(join(outsidePlugin, "scripts"), { recursive: true });
  // Dev mode: cwd === CLAUDE_PLUGIN_ROOT
  const devEnv = { HOME: home, CLAUDE_PLUGIN_ROOT: TEMP_DIR };
  assert(denyText(pre("Write", { file_path: join(TEMP_DIR, "scripts", "a.mjs"), content: "x" }, WORKER, devEnv)) === "", "dev mode (cwd === pluginRoot): Peer Write allowed");
  assert(denyText(pre("Edit", { file_path: join(TEMP_DIR, "scripts", "a.mjs") }, WORKER, devEnv)) === "", "dev mode (cwd === pluginRoot): Peer Edit allowed");
  // Still denied on .mcp.json, .claude/settings.json, OMB_HOME even in dev mode
  assert(denyText(pre("Write", { file_path: join(TEMP_DIR, ".mcp.json"), content: "x" }, WORKER, devEnv)).includes("STATE-OWNER"), "dev mode: .mcp.json still denied");
  assert(denyText(pre("Write", { file_path: join(OMB_HOME, "config.json"), content: "x" }, WORKER, devEnv)).includes("STATE-OWNER"), "dev mode: OMB_HOME still denied");
  // Installed plugin outside cwd: strictly denied
  const prodEnv = { HOME: home, CLAUDE_PLUGIN_ROOT: outsidePlugin };
  assert(denyText(pre("Write", { file_path: join(outsidePlugin, "scripts", "a.mjs"), content: "x" }, WORKER, prodEnv)).includes("STATE-OWNER"), "installed plugin outside cwd: strictly denied");
});

// ---------------------------------------------------------------- N8: keyword

const kw = (prompt) => {
  resetState();
  const ctx = parseOutput(runScript("keyword-detector.mjs", { prompt }).output)?.hookSpecificOutput?.additionalContext || "";
  if (ctx.includes("MAGIC KEYWORD: oh-my-beads")) return "beads";
  if (ctx.includes("MAGIC KEYWORD: mr-fast")) return "fast";
  return ctx.includes("MAGIC KEYWORD") ? ctx.match(/MAGIC KEYWORD: ([\w-]+)/)[1] : "none";
};

test("N8: `skip ahead/right/directly/over/straight to omb` is a request", () => {
  for (const w of ["ahead", "right", "directly", "over", "straight"]) assert(kw(`skip ${w} to omb build me an api`) === "beads", `skip ${w} to omb`);
  assert(kw("skip to omb build x") === "beads", "skip to omb (old pin)");
});

test("N8: a real negation still holds", () => {
  assert(kw("skip omb, mr.fast fix it") === "fast", "skip omb");
  assert(kw("skip the omb ceremony, mr.fast fix it") === "fast", "skip the omb");
  assert(kw("skip ahead of omb, mr.fast fix it") === "fast", "skip ahead of omb");
});

test("AUD-04: cancel symmetry, informational/negator guards, and invoke precedence", () => {
  assert(kw("cancel mr. fast") === "cancel-omb", "cancel mr. fast");
  assert(kw("cancel mr. beads") === "cancel-omb", "cancel mr. beads");
  assert(kw("stop oh-my-beads") === "cancel-omb", "stop oh-my-beads");
  assert(kw("what is mr fast?") === "none", "what is mr fast?");
  assert(kw("what does cancel omb do?") === "none", "what does cancel omb do?");
  assert(kw("don't cancel omb") === "none", "don't cancel omb");
  assert(kw("supervise omb") === "none", "supervise omb");
  assert(kw("mr.fast fix the fetch docs button") === "fast", "leading mr.fast beats fetch docs");
  assert(kw("mr.fast analyze why the API returns 500 errors") === "fast", "imperative why");
});

// ---------------------------------------------------------------- F4: state-bridge

test("F4: state-bridge write lists the dropped `active` and `mode` keys in `ignored`", () => {
  resetState();
  writeState({ active: true, mode: "mr.beads", current_phase: "p" });
  const r = runStateBridge(["write", "--data", '{"mode":"mr.fast","active":false,"feature_slug":"f"}']);
  assert(JSON.stringify(r.ignored) === JSON.stringify(["mode", "active"]), JSON.stringify(r.ignored));
  const st = readState();
  assert(st.mode === "mr.beads" && st.active === true && st.feature_slug === "f", "PR-07 unchanged");
  const only = runStateBridge(["write", "--data", '{"active":false}']);
  assert(JSON.stringify(only.ignored) === JSON.stringify(["active"]), JSON.stringify(only.ignored));
});

test("F4: no `ignored` key when nothing was dropped, and none with --allow-mode", () => {
  resetState();
  writeState({ active: true, mode: "mr.beads", current_phase: "p" });
  assert(!("ignored" in runStateBridge(["write", "--data", '{"feature_slug":"f"}'])), "nothing dropped");
  assert(!("ignored" in runStateBridge(["write", "--allow-mode", "--data", '{"mode":"mr.fast"}'])), "allow-mode");
});

test("session-audit: keyword-detector ignores <task-notification> and <system-reminder> envelopes without mutating session.json", () => {
  resetState();
  writeState({ active: true, mode: "mr.fast", current_phase: "fast_turbo", feature_slug: "keep-me" });
  const notif = '<task-notification>\n<task-id>a7fb</task-id>\n<status>completed</status>\n<summary>Agent "Mr.Fast turbo executor" finished</summary>\n</task-notification>';
  const out1 = parseOutput(runScript("keyword-detector.mjs", { prompt: notif }).output)?.hookSpecificOutput?.additionalContext || "";
  assert(out1 === "", `task-notification with Mr.Fast ignored, got: ${out1}`);
  const st1 = readState();
  assert(st1 && st1.feature_slug === "keep-me" && st1.current_phase === "fast_turbo", `session preserved: ${JSON.stringify(st1)}`);

  const cancelNotif = '<task-notification>\n<summary>Agent ran cancel omb test</summary>\n</task-notification>';
  const out2 = parseOutput(runScript("keyword-detector.mjs", { prompt: cancelNotif }).output)?.hookSpecificOutput?.additionalContext || "";
  assert(out2 === "", `task-notification with cancel omb ignored, got: ${out2}`);
  assert(readState()?.active === true, "active session not cancelled by task-notification");

  assert(kw("omb build auth\n<system-reminder>mr.fast</system-reminder>") === "beads", "real prompt routes ignoring system-reminder");
});

test("session-audit: state-bridge --cwd targets specified project root and subdir calls reuse ancestor session", () => {
  const projRoot = join(TEMP_DIR, "sb-proj");
  const subDir = join(projRoot, "research");
  mkdirSync(subDir, { recursive: true });
  const bridge = join(SCRIPTS_DIR, "state-tools", "state-bridge.cjs");
  const env = { ...process.env, OMB_HOME };

  const created = JSON.parse(execFileSync("node", [
    bridge, "write", "--cwd", projRoot, "--phase", "phase_2_planning", "--active", "true",
    "--allow-mode", "--session-id", "s-sub-1", "--data", '{"mode":"mr.beads"}',
  ], { cwd: TEMP_DIR, env, encoding: "utf8" }));
  assert(created.success === true && existsSync(created.path), "created via --cwd");

  // Running from child subdirectory with same session-id reuses ancestor session dir instead of splitting hash
  const updated = JSON.parse(execFileSync("node", [
    bridge, "write", "--phase", "fast_turbo", "--active", "true",
    "--allow-mode", "--session-id", "s-sub-1", "--data", '{"mode":"mr.fast"}',
  ], { cwd: subDir, env, encoding: "utf8" }));
  assert(updated.success === true && updated.path === created.path, `expected same path ${created.path}, got ${updated.path}`);
});

finish();
