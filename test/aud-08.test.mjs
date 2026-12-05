#!/usr/bin/env node
/**
 * AUD-08: Bind HANDBACK <Disposition> to role, validate TestEngineer/TestcaseAuthor,
 * exempt non-DONE results on scout/architect, fix readSpawnMode() >64 KB / >256 KB
 * truncation, scope scout CONTEXT.md to feature_slug, fix recordHandbackFacts()
 * calling-seat check + host forwarding, exclude worker-*.md from worker tracking,
 * and include MultiEdit/NotebookEdit in post-tool-verifier CODE_TOOLS.
 *
 * Run: node test/aud-08.test.mjs
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ccHost } from "../scripts/core/host.mjs";
import { handle as handleStop, validateHandback } from "../scripts/core/subagent-stop.mjs";
import { handle as handlePostTool } from "../scripts/core/post-tool-verifier.mjs";
import { resolveStateDir } from "../scripts/state-tools/resolve-state-dir.mjs";

let total = 0;
let passed = 0;
let failed = 0;

async function test(name, fn) {
  total++;
  try {
    await fn();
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

function assertIncludes(haystack, needle, msg) {
  if (typeof haystack !== "string" || !haystack.includes(needle)) {
    throw new Error(`${msg || "assertIncludes"}: expected ${JSON.stringify(needle)} in ${JSON.stringify(haystack)}`);
  }
}

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-aud08-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  const host = ccHost({ env: { OMB_HOME: ombHome }, projectDir: project, now: () => 1700000000000 });
  const stateDir = resolveStateDir(project, {}, host).stateDir;
  mkdirSync(stateDir, { recursive: true });
  return {
    root,
    project,
    ombHome,
    host,
    stateDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function writeJson(file, data) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
}

console.log("\n=== AUD-08: Handback role-binding, TestEngineer/TestcaseAuthor, readSpawnMode & deliverable fixes ===\n");

// --- 1. ROLE_ALLOWED_DISPOSITIONS ---

await test("AUD-08.1: worker emitting HANDBACK: Scout DONE is blocked with disposition-mismatch", async () => {
  const res = validateHandback("HANDBACK: Scout DONE\nFeature: f\n", "worker", null, null);
  assert(!res.valid, "must be invalid");
  assertIncludes(res.problems[0], 'disposition "Scout" is not allowed for role "worker"');

  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads" });
    writeJson(join(ws.stateDir, "tool-tracking.json"), { files_modified: ["src/a.js"] });
    const out = await handleStop({
      cwd: ws.project,
      agent_id: "w-1",
      agent_type: "oh-my-beads:worker",
      last_assistant_message: "HANDBACK: Scout DONE\nFeature: f\n",
    }, ws.host);
    assert(out?.decision === "block", "CC stop hook must block");
    assertIncludes(out.reason, 'disposition "Scout" is not allowed for role "worker"');
  } finally {
    ws.cleanup();
  }
});

await test("AUD-08.1: reviewer/verifier emitting HANDBACK: Scout DONE is blocked (cannot bypass Counts or verdict)", async () => {
  for (const role of ["reviewer", "verifier", "code-reviewer", "security-reviewer"]) {
    const res = validateHandback("HANDBACK: Scout DONE\nFeature: f\n", role, "review", null);
    assert(!res.valid, `${role} must be invalid`);
    assertIncludes(res.problems[0], `disposition "Scout" is not allowed for role "${role}"`);
  }
});

await test("AUD-08.1: scout/architect/test-engineer reject mismatched dispositions", async () => {
  const scoutBad = validateHandback("HANDBACK: Engineer DONE\nCommands:\n- true => exit 0\nChecks-After-Last-Write: yes\n", "scout", null, null);
  assert(!scoutBad.valid);
  assertIncludes(scoutBad.problems[0], 'disposition "Engineer" is not allowed for role "scout"');

  const archBad = validateHandback("HANDBACK: Engineer DONE\nCommands:\n- true => exit 0\nChecks-After-Last-Write: yes\n", "architect", null, null);
  assert(!archBad.valid);
  assertIncludes(archBad.problems[0], 'disposition "Engineer" is not allowed for role "architect"');

  const teBad = validateHandback("HANDBACK: Engineer DONE\nCommands:\n- true => exit 0\nChecks-After-Last-Write: yes\n", "test-engineer", null, null);
  assert(!teBad.valid);
  assertIncludes(teBad.problems[0], 'disposition "Engineer" is not allowed for role "test-engineer"');
});

// --- 2. TestEngineer & TestcaseAuthor validation + MODE: testcases ---

await test("AUD-08.2: TestEngineer DONE validates Commands (=> exit N) and Coverage", async () => {
  const missingBoth = validateHandback("HANDBACK: TestEngineer DONE\nBead: bd-1\n", "test-engineer", null, null);
  assert(!missingBoth.valid);
  assert(missingBoth.problems.some((p) => p.includes('"Commands:"')), "needs Commands");
  assert(missingBoth.problems.some((p) => p.includes('"Coverage:"')), "needs Coverage");

  const badCmd = validateHandback("HANDBACK: TestEngineer DONE\nCommands:\n- npm test\nCoverage: 90%\n", "test-engineer", null, null);
  assert(!badCmd.valid);
  assert(badCmd.problems.some((p) => p.includes("=> exit")), "needs => exit <n>");

  const ok = validateHandback("HANDBACK: TestEngineer DONE\nBead: bd-1\nCommands:\n- npm test => exit 0\nCoverage: auth + edge cases\n", "test-engineer", null, null);
  assert(ok.valid, `expected valid, got: ${ok.problems.join(" | ")}`);
});

await test("AUD-08.2: TestcaseAuthor DONE validates Bead and Cases; MODE: testcases checks plans/testcases-*.md", async () => {
  const missingBoth = validateHandback("HANDBACK: TestcaseAuthor DONE\nFeature: f\n", "architect", "testcases", null);
  assert(!missingBoth.valid);
  assert(missingBoth.problems.some((p) => p.includes('"Bead:"')), "needs Bead");
  assert(missingBoth.problems.some((p) => p.includes('"Cases:"')), "needs Cases");

  const validHb = "HANDBACK: TestcaseAuthor DONE\nFeature: f\nBead: bd-7\nCases:\n- TC-1: happy path\n";
  const okPure = validateHandback(validHb, "architect", "testcases", null);
  assert(okPure.valid, `expected valid, got: ${okPure.problems.join(" | ")}`);

  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads", feature_slug: "f" });
    const transcript = join(ws.root, "arch-tc.jsonl");
    writeFileSync(transcript, JSON.stringify({ type: "user", message: { role: "user", content: "DISPOSITION: TestcaseAuthor\nMODE: testcases\nBEAD: bd-7\n" } }) + "\n");

    const blocked = await handleStop({
      cwd: ws.project,
      agent_id: "arch-1",
      agent_type: "oh-my-beads:architect",
      agent_transcript_path: transcript,
      last_assistant_message: validHb,
    }, ws.host);
    assert(blocked?.decision === "block", "must block when plans/testcases-*.md is missing");
    assertIncludes(blocked.reason, "plans/testcases-*.md");
    assert(!blocked.reason.includes("plans/plan.md"), "must NOT demand plans/plan.md in testcases mode");

    mkdirSync(join(ws.project, ".oh-my-beads", "plans"), { recursive: true });
    writeFileSync(join(ws.project, ".oh-my-beads", "plans", "testcases-bd-7.md"), "# Testcases\n");

    const allowed = await handleStop({
      cwd: ws.project,
      agent_id: "arch-2",
      agent_type: "oh-my-beads:architect",
      agent_transcript_path: transcript,
      last_assistant_message: validHb,
    }, ws.host);
    assert(allowed === null, `must allow once testcases-bd-7.md exists, got: ${JSON.stringify(allowed)}`);
  } finally {
    ws.cleanup();
  }
});

// --- 3. Non-DONE exemption on scout and architect ---

await test("AUD-08.3: scout in MODE: synthesis returning BLOCKED/REOPEN_REQUEST/DEPENDENCY_REQUEST is exempt from CONTEXT.md", async () => {
  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads", feature_slug: "f" });
    const transcript = join(ws.root, "scout-syn.jsonl");
    writeFileSync(transcript, JSON.stringify({ type: "user", message: { role: "user", content: "DISPOSITION: Scout\nMODE: synthesis\n" } }) + "\n");

    for (const result of ["BLOCKED", "REOPEN_REQUEST", "DEPENDENCY_REQUEST"]) {
      const out = await handleStop({
        cwd: ws.project,
        agent_id: `s-${result}`,
        agent_type: "oh-my-beads:scout",
        agent_transcript_path: transcript,
        last_assistant_message: `HANDBACK: Scout ${result}\nMissing: spec\n`,
      }, ws.host);
      assert(out === null, `scout ${result} without CONTEXT.md must be allowed, got: ${JSON.stringify(out)}`);
    }
  } finally {
    ws.cleanup();
  }
});

await test("AUD-08.3: architect in decomposition/testcases returning BLOCKED/REOPEN_REQUEST/DEPENDENCY_REQUEST is exempt from plan.md/testcases-*.md", async () => {
  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads", feature_slug: "f" });
    for (const mode of ["decomposition", "testcases"]) {
      const transcript = join(ws.root, `arch-${mode}.jsonl`);
      writeFileSync(transcript, JSON.stringify({ type: "user", message: { role: "user", content: `DISPOSITION: Architect\nMODE: ${mode}\n` } }) + "\n");
      for (const result of ["BLOCKED", "REOPEN_REQUEST", "DEPENDENCY_REQUEST"]) {
        const out = await handleStop({
          cwd: ws.project,
          agent_id: `a-${mode}-${result}`,
          agent_type: "oh-my-beads:architect",
          agent_transcript_path: transcript,
          last_assistant_message: `HANDBACK: Architect ${result}\nMissing: context\n`,
        }, ws.host);
        assert(out === null, `architect ${mode} ${result} must be allowed, got: ${JSON.stringify(out)}`);
      }
    }
  } finally {
    ws.cleanup();
  }
});

// --- 4. readSpawnMode() >64 KB and >256 KB truncation ---

await test("AUD-08.4: architect with >64 KB line-1 prompt containing MODE: planning is not falsely blocked for plan.md", async () => {
  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads", feature_slug: "f" });
    const transcript = join(ws.root, "arch-80k.jsonl");
    const bigContext = "x".repeat(80 * 1024);
    writeFileSync(transcript, JSON.stringify({
      type: "user",
      message: { role: "user", content: `DISPOSITION: Architect\nFEATURE: f\nMODE: planning\n\n${bigContext}` },
    }) + "\n");

    const out = await handleStop({
      cwd: ws.project,
      agent_id: "arch-80k",
      agent_type: "oh-my-beads:architect",
      agent_transcript_path: transcript,
      last_assistant_message: "Draft plan body\nHANDBACK: Architect DONE\nFeature: f\n",
    }, ws.host);
    assert(out === null, `80 KB planning prompt must not demand plan.md, got: ${JSON.stringify(out)}`);
  } finally {
    ws.cleanup();
  }
});

await test("AUD-08.4: >256 KB truncated line-1 JSON falls back to raw regex and detects MODE: exploration and ## Mode: Exploration", async () => {
  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads", feature_slug: "f" });
    const hugePad = "y".repeat(300 * 1024);

    for (const [label, header] of [
      ["mode-label", "DISPOSITION: Scout\nMODE: exploration\n"],
      ["heading", "DISPOSITION: Scout\n## Mode: Exploration\n"],
    ]) {
      const transcript = join(ws.root, `scout-300k-${label}.jsonl`);
      writeFileSync(transcript, JSON.stringify({
        type: "user",
        message: { role: "user", content: `${header}${hugePad}` },
      }) + "\n");

      const out = await handleStop({
        cwd: ws.project,
        agent_id: `s-300k-${label}`,
        agent_type: "oh-my-beads:scout",
        agent_transcript_path: transcript,
        last_assistant_message: "HANDBACK: Scout DONE\nFeature: f\n",
      }, ws.host);
      assert(out === null, `300 KB truncated ${label} must detect exploration, got: ${JSON.stringify(out)}`);
    }
  } finally {
    ws.cleanup();
  }
});

// --- 5. Additional deliverable/fact fixes ---

await test("AUD-08.5a: scout deliverable check is scoped to session.feature_slug (old feature CONTEXT.md does not satisfy new feature)", async () => {
  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads", feature_slug: "new-feat" });
    const oldDir = join(ws.project, ".oh-my-beads", "history", "old-feat");
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(join(oldDir, "CONTEXT.md"), "# Old\nD1: locked decision\n");

    const blocked = await handleStop({
      cwd: ws.project,
      agent_id: "s-scoped-1",
      agent_type: "oh-my-beads:scout",
      last_assistant_message: "HANDBACK: Scout DONE\nFeature: new-feat\n",
    }, ws.host);
    assert(blocked?.decision === "block", "must block when only old-feat/CONTEXT.md exists");
    assertIncludes(blocked.reason, "history/new-feat/CONTEXT.md");

    // Create new-feat/CONTEXT.md WITHOUT locked decisions — old-feat's D1 must NOT satisfy it!
    const newDir = join(ws.project, ".oh-my-beads", "history", "new-feat");
    mkdirSync(newDir, { recursive: true });
    writeFileSync(join(newDir, "CONTEXT.md"), "# New feature\nNo decisions yet.\n");

    const blockedDecisions = await handleStop({
      cwd: ws.project,
      agent_id: "s-scoped-2",
      agent_type: "oh-my-beads:scout",
      last_assistant_message: "HANDBACK: Scout DONE\nFeature: new-feat\n",
    }, ws.host);
    assert(blockedDecisions?.decision === "block", "must block when new-feat/CONTEXT.md lacks D1 decisions");
    assertIncludes(blockedDecisions.reason, "CONTEXT.md has locked decisions");

    writeFileSync(join(newDir, "CONTEXT.md"), "# New feature\nD1: use strict scoping\n");
    const ok = await handleStop({
      cwd: ws.project,
      agent_id: "s-scoped-3",
      agent_type: "oh-my-beads:scout",
      last_assistant_message: "HANDBACK: Scout DONE\nFeature: new-feat\n",
    }, ws.host);
    assert(ok === null, `must pass once new-feat/CONTEXT.md has D1, got: ${JSON.stringify(ok)}`);
  } finally {
    ws.cleanup();
  }
});

await test("AUD-08.5b: recordHandbackFacts() compares against calling seat only and forwards host", async () => {
  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads" });
    writeJson(join(ws.stateDir, "reviews", "bd-9.json"), {
      bead: "bd-9",
      round: 1,
      candidate: "sha256:aaa",
      seats: ["reviewer", "verifier"],
      seats_returned: {
        reviewer: { verdict: "APPROVE", p1: 0, p2: 0, p3: 0 },
        verifier: { verdict: "FINDINGS", p1: 1, p2: 0, p3: 0 },
      },
      facts: [],
    });

    // verifier hands back P1=0 P2=0 P3=0 — matches reviewer's counts, NOT verifier's!
    const out = await handleStop({
      cwd: ws.project,
      agent_id: "v-1",
      agent_type: "oh-my-beads:verifier",
      last_assistant_message: [
        "HANDBACK: Reviewer APPROVE",
        "Bead: bd-9",
        "Candidate: sha256:aaa",
        "Counts: P1=0 P2=0 P3=0",
        "Commands:",
        "- npm test => exit 0",
      ].join("\n"),
    }, ws.host);
    assert(out === null, `handback itself is valid (facts only), got: ${JSON.stringify(out)}`);

    const rec = JSON.parse(readFileSync(join(ws.stateDir, "reviews", "bd-9.json"), "utf8"));
    assert(rec.facts.some((f) => f.fact === "counts-mismatch"), `expected counts-mismatch fact, got: ${JSON.stringify(rec.facts)}`);
    assert(rec.facts[0].at === new Date(1700000000000).toISOString(), "timestamp must come from host.now()");
  } finally {
    ws.cleanup();
  }
});

await test("AUD-08.5c: EXPECTATIONS.worker excludes .oh-my-beads/plans/worker-*.md from files_modified", async () => {
  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads" });
    writeJson(join(ws.stateDir, "tool-tracking.json"), {
      files_modified: [
        join(ws.project, ".oh-my-beads", "plans", "worker-1.md"),
        ".oh-my-beads/plans/worker-bd-2.md",
      ],
    });
    const workerHb = "HANDBACK: Engineer DONE\nCommands:\n- npm test => exit 0\nChecks-After-Last-Write: yes\n";
    const blocked = await handleStop({
      cwd: ws.project,
      agent_id: "w-1",
      agent_type: "oh-my-beads:worker",
      last_assistant_message: workerHb,
    }, ws.host);
    assert(blocked?.decision === "block", "must block when only worker-*.md briefs are in files_modified");
    assertIncludes(blocked.reason, "Tool tracking shows file modifications");

    writeJson(join(ws.stateDir, "tool-tracking.json"), {
      files_modified: [
        ".oh-my-beads/plans/worker-1.md",
        join(ws.project, "src", "feature.mjs"),
      ],
    });
    const ok = await handleStop({
      cwd: ws.project,
      agent_id: "w-2",
      agent_type: "oh-my-beads:worker",
      last_assistant_message: workerHb,
    }, ws.host);
    assert(ok === null, `must pass once a real source file is modified, got: ${JSON.stringify(ok)}`);
  } finally {
    ws.cleanup();
  }
});

await test("AUD-08.5d: post-tool-verifier CODE_TOOLS tracks MultiEdit and NotebookEdit in tool-tracking.json", async () => {
  const ws = makeWorkspace();
  try {
    writeJson(join(ws.stateDir, "session.json"), { active: true, mode: "mr.beads" });
    await handlePostTool({
      cwd: ws.project,
      tool_name: "MultiEdit",
      tool_input: { file_path: join(ws.project, "src", "multi.mjs"), edits: [] },
      tool_response: { ok: true },
    }, ws.host);
    await handlePostTool({
      cwd: ws.project,
      tool_name: "NotebookEdit",
      tool_input: { notebook_path: join(ws.project, "nb", "analysis.ipynb") },
      tool_response: { ok: true },
    }, ws.host);

    const tracking = JSON.parse(readFileSync(join(ws.stateDir, "tool-tracking.json"), "utf8"));
    assert(tracking.files_modified.includes(join(ws.project, "src", "multi.mjs")), "MultiEdit must be tracked");
    assert(tracking.files_modified.includes(join(ws.project, "nb", "analysis.ipynb")), "NotebookEdit must be tracked");
  } finally {
    ws.cleanup();
  }
});

console.log(`\n==================================================`);
console.log(`  TOTAL: ${total}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log(`==================================================\n`);
process.exit(failed > 0 ? 1 : 0);
