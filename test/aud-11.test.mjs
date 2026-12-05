#!/usr/bin/env node

/**
 * AUD-11: Role restrictions (claim/reserve/release, MultiEdit/NotebookEdit, batch, ls, AskUserQuestion),
 * fileRestriction path-traversal & symlink hardening, AskUserQuestion Peer gate guard,
 * Scout exploration-mode write block, Supervisor read-only Bash allowlist, and agents/*.md disallowedTools.
 *
 * Usage: node test/aud-11.test.mjs
 */

import { execFileSync } from "child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const ENFORCER = join(ROOT, "scripts", "pre-tool-enforcer.mjs");
const { getProjectStateRoot } = await import(join(ROOT, "scripts", "state-tools", "resolve-state-dir.mjs"));

const BASE = mkdtempSync(join(tmpdir(), "omb-aud11-"));
const PROJECT = join(BASE, "project");
const OMB_HOME = join(BASE, "omb-home");
mkdirSync(join(PROJECT, "src"), { recursive: true });
mkdirSync(join(PROJECT, "tests"), { recursive: true });
mkdirSync(join(PROJECT, "__tests__"), { recursive: true });
mkdirSync(join(PROJECT, ".oh-my-beads", "plans"), { recursive: true });
mkdirSync(join(PROJECT, ".oh-my-beads", "history", "feat-x"), { recursive: true });
mkdirSync(OMB_HOME, { recursive: true });

const STATE_DIR = getProjectStateRoot(PROJECT, { env: { OMB_HOME }, homeDir: BASE });

function writeSession(session) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(join(STATE_DIR, "session.json"), JSON.stringify(session, null, 2));
}

function clearSession() {
  rmSync(STATE_DIR, { recursive: true, force: true });
  rmSync(join(OMB_HOME, "config.json"), { force: true });
}

function runPre(tool_name, tool_input = {}, extra = {}, env = {}) {
  const input = JSON.stringify({
    cwd: PROJECT,
    hook_event_name: "PreToolUse",
    tool_name,
    tool_input,
    ...extra,
  });
  const out = execFileSync(process.execPath, [ENFORCER], {
    input,
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, OMB_HOME, ...env },
    cwd: PROJECT,
  });
  try { return JSON.parse(out); } catch { return null; }
}

const denyText = (p) => (p?.hookSpecificOutput?.permissionDecision === "deny" ? p.hookSpecificOutput.permissionDecisionReason : "");
const seat = (role, id = `id-${role}`) => ({ agent_id: id, agent_type: `oh-my-beads:${role}` });
const BVT = (c) => `mcp__beads-village__${c}`;
const BVP = (c) => `mcp__plugin_oh-my-beads_beads-village__${c}`;

let total = 0;
let passed = 0;
let failed = 0;

function test(name, fn) {
  total++;
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}

function assertContains(haystack, needle, msg) {
  if (!String(haystack).includes(needle)) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${JSON.stringify(needle)} in ${JSON.stringify(haystack)}`);
  }
}

try {
  console.log("\n=== AUD-11: Role restrictions, path traversal, AskUserQuestion & Supervisor Bash ===\n");

  test("1. verifier, code-reviewer, security-reviewer, explorer are denied reserve, release, claim (both prefixes)", () => {
    clearSession();
    for (const role of ["verifier", "code-reviewer", "security-reviewer", "explorer"]) {
      for (const cmd of ["reserve", "release", "claim"]) {
        for (const tool of [BVT(cmd), BVP(cmd)]) {
          const d = denyText(runPre(tool, { paths: ["src/a.ts"], id: "b1" }, seat(role)));
          assert(d !== "", `${role} ${tool} must be denied`);
        }
      }
    }
  });

  test("2. scout is denied release, ls, AskUserQuestion; architect is denied release", () => {
    clearSession();
    for (const tool of [BVT("release"), BVP("release"), BVT("ls"), BVP("ls"), "AskUserQuestion"]) {
      assert(denyText(runPre(tool, {}, seat("scout"))) !== "", `scout ${tool} must be denied`);
    }
    for (const tool of [BVT("release"), BVP("release")]) {
      assert(denyText(runPre(tool, {}, seat("architect"))) !== "", `architect ${tool} must be denied`);
    }
  });

  test("3. master role is denied reserve and release, keeps claim (AUD-17 alignment)", () => {
    clearSession();
    const env = { OMB_AGENT_ROLE: "master" };
    assert(denyText(runPre(BVT("reserve"), { paths: ["src/a.ts"] }, {}, env)) !== "", "master reserve denied");
    assert(denyText(runPre(BVT("release"), {}, {}, env)) !== "", "master release denied");
    assert(denyText(runPre(BVT("claim"), { id: "b1" }, {}, env)) === "", "master claim allowed");
  });

  test("4. MultiEdit and NotebookEdit are denied for scout, architect, fast-scout, supervisor; STATE-OWNER denies NotebookEdit", () => {
    clearSession();
    for (const role of ["scout", "architect", "fast-scout", "supervisor"]) {
      for (const tool of ["MultiEdit", "NotebookEdit"]) {
        const d = denyText(runPre(tool, { file_path: join(PROJECT, "src/a.ts"), notebook_path: join(PROJECT, "a.ipynb") }, seat(role)));
        assert(d !== "", `${role} ${tool} must be denied`);
      }
    }
    writeSession({ active: true, mode: "mr.beads", current_phase: "phase_5_execution", started_at: new Date().toISOString() });
    const d = denyText(runPre("NotebookEdit", { notebook_path: join(STATE_DIR, "session.json") }));
    assertContains(d, "STATE-OWNER", "STATE-OWNER must deny NotebookEdit on project state root");
  });

  test("5. supervisor is denied batch and NotebookEdit even outside an active Mr.Beads session", () => {
    clearSession();
    for (const tool of [BVT("batch"), BVP("batch"), "NotebookEdit"]) {
      assert(denyText(runPre(tool, { ops: [], notebook_path: join(PROJECT, "a.ipynb") }, seat("supervisor"))) !== "", `supervisor no-session ${tool}`);
      assert(denyText(runPre(tool, { ops: [], notebook_path: join(PROJECT, "a.ipynb") }, {}, { OMB_AGENT_ROLE: "supervisor" })) !== "", `supervisor env ${tool}`);
    }
  });

  test("6. fast-scout is denied all MASTER_ONLY beads-village tools and release", () => {
    clearSession();
    for (const cmd of ["done", "add", "assign", "cleanup", "defer", "undefer", "sync", "doctor", "reclaim", "update", "release"]) {
      assert(denyText(runPre(BVT(cmd), { id: "b1" }, seat("fast-scout"))) !== "", `fast-scout ${cmd} must be denied`);
    }
  });

  test("7. fileRestriction blocks path traversal for architect, test-engineer, fast-scout, scout, supervisor", () => {
    clearSession();
    // architect
    assert(denyText(runPre("Write", { file_path: ".oh-my-beads/plans/../../src/evil.ts" }, seat("architect"))) !== "", "architect traversal");
    assert(denyText(runPre("Write", { file_path: ".oh-my-beads/plans/plan.md" }, seat("architect"))) === "", "architect valid plan");
    // test-engineer
    assert(denyText(runPre("Write", { file_path: "tests/../src/app.ts" }, seat("test-engineer"))) !== "", "test-engineer traversal");
    assert(denyText(runPre("Write", { file_path: "/tmp/tests/evil.js" }, seat("test-engineer"))) !== "", "test-engineer outside cwd");
    assert(denyText(runPre("Write", { file_path: "tests/unit.js" }, seat("test-engineer"))) === "", "test-engineer tests/");
    assert(denyText(runPre("Write", { file_path: "__tests__/unit.ts" }, seat("test-engineer"))) === "", "test-engineer __tests__/");
    assert(denyText(runPre("Write", { file_path: "src/foo.test.ts" }, seat("test-engineer"))) === "", "test-engineer *.test.*");
    // fast-scout (OPT-01: strictly read-only — Write denied for all paths including BRIEF.md)
    assert(denyText(runPre("Write", { file_path: "src/NOT_BRIEF.md" }, seat("fast-scout"))) !== "", "fast-scout NOT_BRIEF");
    assert(denyText(runPre("Write", { file_path: "src/BRIEF.md" }, seat("fast-scout"))) !== "", "fast-scout nested BRIEF");
    assert(denyText(runPre("Write", { file_path: "BRIEF.md" }, seat("fast-scout"))) !== "", "fast-scout cwd BRIEF.md denied");
    assert(denyText(runPre("Write", { file_path: join(PROJECT, "BRIEF.md") }, seat("fast-scout"))) !== "", "fast-scout abs cwd BRIEF.md denied");
    // scout
    assert(denyText(runPre("Write", { file_path: "src/CONTEXT.md" }, seat("scout"))) !== "", "scout src/CONTEXT.md");
    assert(denyText(runPre("Write", { file_path: ".oh-my-beads/history/feat-x/../../src/CONTEXT.md" }, seat("scout"))) !== "", "scout traversal");
    assert(denyText(runPre("Write", { file_path: ".oh-my-beads/history/feat-x/CONTEXT.md" }, seat("scout"))) === "", "scout valid CONTEXT.md");
    // supervisor
    assert(denyText(runPre("Write", { file_path: "/tmp/supervisor-1.md" }, seat("supervisor"))) !== "", "supervisor /tmp/supervisor-1.md");
    assert(denyText(runPre("Write", { file_path: "supervisor-1.md" }, seat("supervisor"))) !== "", "supervisor root supervisor-1.md");
    assert(denyText(runPre("Write", { file_path: ".oh-my-beads/history/feat-x/../../src/supervisor-1.md" }, seat("supervisor"))) !== "", "supervisor traversal");
    assert(denyText(runPre("Write", { file_path: ".oh-my-beads/history/feat-x/supervisor-1.md" }, seat("supervisor"))) === "", "supervisor valid report");
  });

  test("8. fileRestriction blocks symlink escapes under .oh-my-beads/, tests/, and BRIEF.md", () => {
    clearSession();
    const symPlan = join(PROJECT, ".oh-my-beads", "plans", "sym-src");
    const symHist = join(PROJECT, ".oh-my-beads", "history", "feat-x", "supervisor-9.md");
    const symTest = join(PROJECT, "tests", "sym-src");
    const symMaster = join(PROJECT, ".oh-my-beads", "sym-src");
    symlinkSync(join(PROJECT, "src"), symPlan);
    symlinkSync(join(BASE, "outside-report.md"), symHist);
    symlinkSync(join(PROJECT, "src"), symTest);
    symlinkSync(join(PROJECT, "src"), symMaster);

    assert(denyText(runPre("Write", { file_path: join(symMaster, "evil.ts") }, {}, { OMB_AGENT_ROLE: "master" })) !== "", "master symlink escape");
    assert(denyText(runPre("Write", { file_path: join(symPlan, "evil.ts") }, seat("architect"))) !== "", "architect symlink escape");
    assert(denyText(runPre("Write", { file_path: symHist }, seat("supervisor"))) !== "", "supervisor symlink escape");
    assert(denyText(runPre("Write", { file_path: join(symTest, "evil.ts") }, seat("test-engineer"))) !== "", "test-engineer symlink escape");
  });

  test("9. Scout in MODE: exploration is blocked from writing CONTEXT.md; MODE: synthesis is allowed", () => {
    clearSession();
    const expTr = join(BASE, "scout-exp.jsonl");
    const synTr = join(BASE, "scout-syn.jsonl");
    writeFileSync(expTr, JSON.stringify({ role: "user", content: "DISPOSITION: Scout\nMODE: exploration\nExplore codebase" }) + "\n");
    writeFileSync(synTr, JSON.stringify({ role: "user", content: "DISPOSITION: Scout\nMODE: synthesis\nWrite CONTEXT.md" }) + "\n");

    const ctxPath = ".oh-my-beads/history/feat-x/CONTEXT.md";
    const dExp = denyText(runPre("Write", { file_path: ctxPath }, { ...seat("scout"), agent_transcript_path: expTr }));
    assertContains(dExp, "exploration mode", "scout exploration write blocked");
    const dSyn = denyText(runPre("Write", { file_path: ctxPath }, { ...seat("scout"), agent_transcript_path: synTr }));
    assert(dSyn === "", `scout synthesis write allowed, got: ${dSyn}`);
  });

  test("10. Peers calling AskUserQuestion('GATE 1') never trigger Supervisor gate launches", () => {
    clearSession();
    writeSession({ active: true, mode: "mr.beads", current_phase: "gate_1_pending", feature_slug: "feat-x", started_at: new Date().toISOString() });
    writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({ supervisor: { at: ["gate", "round"], bin: "/nonexistent/claude" } }));

    const q = { questions: [{ question: "GATE 1\nApprove locked decisions?", options: [] }] };
    assert(denyText(runPre("AskUserQuestion", q, seat("worker"))) !== "", "worker AskUserQuestion denied");
    assert(!existsSync(join(STATE_DIR, "supervisor.json")), "worker must not launch Supervisor");

    assert(denyText(runPre("AskUserQuestion", q, seat("scout"))) !== "", "scout AskUserQuestion denied");
    assert(!existsSync(join(STATE_DIR, "supervisor.json")), "scout must not launch Supervisor");

    runPre("AskUserQuestion", q, { agent_id: "u1", agent_type: "Explore" });
    assert(!existsSync(join(STATE_DIR, "supervisor.json")), "unknown Peer must not launch Supervisor");
  });

  test("11. Supervisor read-only Bash allowlist allows observation commands and denies mutating/chained commands (no session)", () => {
    clearSession();
    const supEnv = { OMB_AGENT_ROLE: "supervisor" };
    const allowed = [
      "git diff --stat",
      `git -C "${PROJECT}" diff --stat`,
      "git log --oneline -n 30",
      "git status --short",
      "git status",
      "br list --json",
      "br show bd-1",
      'node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" list',
      'node "${CLAUDE_PLUGIN_ROOT}/scripts/supervisor-launch.mjs" --reserve --state-dir "/tmp/s"',
    ];
    for (const command of allowed) {
      const d = denyText(runPre("Bash", { command }, {}, supEnv));
      assert(d === "", `supervisor allowed bash rejected: ${command} -> ${d}`);
    }

    const denied = [
      "rm -rf src",
      "touch evil.txt",
      "git diff --stat --output=/tmp/x",
      "git -C /tmp status --short",
      "git checkout .",
      "git status; rm -rf src",
      "git status && echo x",
      "git status | cat",
      "echo $(id)",
      "br close bd-1",
      'node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --data "{}"',
      'node "${CLAUDE_PLUGIN_ROOT}/scripts/supervisor-launch.mjs" --run 1',
      'node -e "process.exit(0)"',
    ];
    for (const command of denied) {
      const d = denyText(runPre("Bash", { command }, {}, supEnv));
      assert(d !== "", `supervisor denied bash was allowed: ${command}`);
    }
    assert(denyText(runPre("Monitor", { command: "rm -rf src" }, {}, supEnv)) !== "", "supervisor Monitor denied");
  });

  test("12. agents/*.md disallowedTools includes MultiEdit and NotebookEdit for restricted agents", () => {
    const restricted = [
      "architect.md", "code-reviewer.md", "explorer.md", "fast-scout.md",
      "master.md", "reviewer.md", "scout.md", "security-reviewer.md",
      "supervisor.md", "verifier.md",
    ];
    for (const file of restricted) {
      const head = readFileSync(join(ROOT, "agents", file), "utf8").split("\n").slice(0, 15).join("\n");
      const m = /^disallowedTools:\s*(.+)$/m.exec(head);
      assert(m, `${file} missing disallowedTools`);
      assertContains(m[1], "MultiEdit", `${file} disallowedTools`);
      assertContains(m[1], "NotebookEdit", `${file} disallowedTools`);
    }
    const scoutHead = readFileSync(join(ROOT, "agents", "scout.md"), "utf8").split("\n").slice(0, 15).join("\n");
    assertContains(scoutHead, "AskUserQuestion", "scout.md disallowedTools");
  });
} finally {
  rmSync(BASE, { recursive: true, force: true });
}

console.log(`\n==================================================`);
console.log(`  TOTAL: ${total}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log(`==================================================\n`);
if (failed > 0) process.exit(1);
