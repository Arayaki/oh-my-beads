#!/usr/bin/env node

/**
 * oh-my-beads doc tests (lane D): the Markdown skills keep the structure the code and the
 * hooks rely on. Reads skill files only; nothing is executed.
 *
 * Usage: node test/docs.test.mjs
 */

import { readFileSync, readdirSync, existsSync } from "fs";
import { join, dirname } from "path";
import { setup, test, assert, finish, ROOT } from "./helpers.mjs";

setup();

const read = (rel) => readFileSync(join(ROOT, rel), "utf-8");
const MASTER = "skills/master/SKILL.md";
const REFS = join(ROOT, "skills/master/references");
const MASTER_LINE_CAP = 380; // SKILL.md was 637 lines; phase detail lives in references/

// #2: the bootstrap skill names the state-bridge path, not the legacy repo-local file.
test("docs: using-oh-my-beads has no legacy .oh-my-beads/state/session.json", () => {
  const s = read("skills/using-oh-my-beads/SKILL.md");
  assert(!s.includes(".oh-my-beads/state/session.json"), "legacy path still named");
  assert(!/Write `state\/session\.json`|Read `state\/session\.json`/.test(s), "relative legacy state/session.json still named");
  assert(s.includes("state-bridge.cjs"), "state-bridge.cjs not named");
});

// #3: master SKILL.md is short; phase detail is in references/.
test(`docs: master SKILL.md is at most ${MASTER_LINE_CAP} lines`, () => {
  const n = read(MASTER).split("\n").length;
  assert(n <= MASTER_LINE_CAP, `${n} lines > ${MASTER_LINE_CAP}`);
});

test("docs: every references/*.md named by master SKILL.md exists, and every file there is named", () => {
  const s = read(MASTER);
  const named = new Set([...s.matchAll(/(?:master|CLAUDE_SKILL_DIR\})\/references\/([\w.-]+\.md)/g)].map((m) => m[1]));
  const files = readdirSync(REFS).filter((f) => f.endsWith(".md"));
  assert(named.size >= 8, `SKILL.md names only ${named.size} reference files (phase detail not moved)`);
  for (const f of named) assert(existsSync(join(REFS, f)), `named but missing: ${f}`);
  for (const f of files) assert(named.has(f), `not named by SKILL.md: ${f}`);
  // E2E-3 F1: a relative skills/master/references/ path does not resolve when Master runs in a user project.
  assert(!/skills\/master\/references\//.test(s), "master SKILL.md has a relative skills/master/references/ path; use ${CLAUDE_SKILL_DIR}/references/");
  // R5 P3-2: the reference files are read with Read, where ${CLAUDE_SKILL_DIR} is not substituted: they name a sibling file, not a project-relative path.
  for (const f of files) assert(!/skills\/master\/references\//.test(readFileSync(join(REFS, f), "utf8")), `${f} has a relative skills/master/references/ path; name the sibling file`);
});

test("docs: master SKILL.md has a 'Before Phase N read references/<file>.md' pointer for phases 0-7", () => {
  const s = read(MASTER);
  for (const n of ["0", "1", "2", "3", "4", "5", "6", "7"]) {
    const m = s.match(new RegExp(`Before Phase ${n}\\b[^\\n]*?read \`\\$\\{CLAUDE_SKILL_DIR\\}/references/([\\w.-]+\\.md)\``));
    assert(m, `no pointer for Phase ${n}`);
    assert(existsSync(join(REFS, m[1])), `Phase ${n} pointer names a missing file: ${m[1]}`);
  }
  assert(/Before Phase 6 and Phase 6\.5 read `\$\{CLAUDE_SKILL_DIR\}\/references\/phase-6-review\.md`/.test(s), "no Phase 6.5 pointer");
});

// PR3-03 (fix-all lane E): a relative `skills/<name>/...` path does not resolve when Claude runs in a user project.
// SKILL.md bodies get ${CLAUDE_SKILL_DIR}; agent files and Read-only reference files do not; Master passes cross-skill paths.
// Mr.Fast files are frozen and skipped.
const walkMd = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const rel = `${dir}/${e.name}`;
  return e.isDirectory() ? walkMd(rel) : e.name.endsWith(".md") ? [rel] : [];
});
const FROZEN = /^(?:skills\/mr-fast\/|skills\/fast-scout\/|agents\/executor\.md$|agents\/fast-scout\.md$)/;
const DOC_FILES = [...walkMd("skills"), ...walkMd("agents")].filter((f) => !FROZEN.test(f));
const REL_SKILL_PATH = /(?<![\w.}\/-])skills\/[a-z][a-z-]*\/(?:SKILL\.md|references\/)/;

test("docs: no skill, reference or agent file names a project-relative skills/<name>/ path", () => {
  assert(DOC_FILES.length > 40, `only ${DOC_FILES.length} files scanned`);
  const bad = [];
  for (const f of DOC_FILES) read(f).split("\n").forEach((l, i) => { if (REL_SKILL_PATH.test(l)) bad.push(`${f}:${i + 1}`); });
  assert(bad.length === 0, `relative skills/ path in: ${bad.join(", ")}`);
});

test("docs: every SKILL.md names its own references/ files through ${CLAUDE_SKILL_DIR}, and each one exists", () => {
  for (const f of DOC_FILES.filter((x) => /^skills\/[^/]+\/SKILL\.md$/.test(x))) {
    const s = read(f);
    for (const m of s.matchAll(/(?<![\w}\/-])((?:\$\{CLAUDE_SKILL_DIR\}\/)?)references\/([\w.-]+\.md)/g)) {
      assert(m[1], `${f}: bare references/${m[2]}; use \${CLAUDE_SKILL_DIR}/references/${m[2]}`);
      assert(existsSync(join(ROOT, dirname(f), "references", m[2])), `${f}: references/${m[2]} does not exist`);
    }
  }
});

test("docs: Master's Spawn Table passes the cross-skill paths that agent and skill files name", () => {
  const s = read(MASTER);
  for (const [label, file] of [["SEAT-INSTRUCTIONS", "reviewer/references/review-agent-prompts.md"], ["LEARNINGS-PROTOCOL", "compounding/references/learnings-retrieval-protocol.md"], ["SKILL-TEMPLATE", "learner/references/skill-template.md"]]) {
    assert(s.includes(`${label}: \${CLAUDE_SKILL_DIR}/../${file}`), `master SKILL.md does not pass ${label}`);
    assert(existsSync(join(ROOT, "skills", file)), `${file} missing`);
  }
  for (const a of ["agents/code-reviewer.md", "agents/security-reviewer.md"]) assert(read(a).includes("SEAT-INSTRUCTIONS"), `${a} does not name SEAT-INSTRUCTIONS`);
  assert(read("skills/architect/SKILL.md").includes("LEARNINGS-PROTOCOL"), "architect SKILL.md does not name LEARNINGS-PROTOCOL");
});

test("docs: late-phase-seat is named next to forged-verdict in the Supervisor agent file and in the SLP spec", () => {
  for (const f of ["agents/supervisor.md", ".oh-my-beads/plans/slp-adaptation.md"]) {
    const s = read(f);
    assert(s.includes("forged-verdict") && s.includes("late-phase-seat"), `${f} must name both forged-verdict and late-phase-seat`);
  }
});

test("docs: master SKILL.md keeps the HARD-GATE lines", () => {
  const s = read(MASTER);
  const gates = [...s.matchAll(/<HARD-GATE>([\s\S]*?)<\/HARD-GATE>/g)].map((m) => m[1]);
  assert(gates.length >= 8, `only ${gates.length} HARD-GATE blocks`);
  const all = gates.join("\n");
  for (const needle of [
    "NEVER research the codebase yourself",       // phase 1
    "NEVER plan or research the codebase yourself", // phase 2
    "NEVER decompose tasks",                      // phase 3
    "NEVER implement code yourself",              // phase 5
    "persist the full assignment to disk",        // phase 5 worker prompt
    "NEVER review code yourself",                 // phase 6
    "`done()` is refused by a hook unless",       // done gate
    "Never close a bead with `br close`",         // done gate
    "NEVER reserve/release/claim",                // tool usage
  ]) assert(all.includes(needle), `HARD-GATE text missing: ${needle}`);
  // Frozen verdict strings, the 3 gates and the spawn rule stay in SKILL.md itself.
  for (const needle of [
    "APPROVE", "FINDINGS", "ACCEPT", "CHANGES_REQUESTED", "BLOCKED",
    "`GATE 1`", "`GATE 2`", "`GATE 3 <phase>`",
    "Only Master spawns Peers", "subagent_type=\"oh-my-beads:<role>\"",
  ]) assert(s.includes(needle), `SKILL.md lost: ${needle}`);
});

// #1: the lighter done path for a spike or duplicate bead is the R0 skip; no code.
test("docs: master documents the R0 spike/duplicate path (Seats: none, Reason, ACCEPT, done)", () => {
  const s = read(MASTER);
  const i = s.indexOf("Spike or duplicate bead");
  assert(i >= 0, "no 'Spike or duplicate bead' paragraph");
  const part = s.slice(i, i + 1500);
  for (const needle of ["zero reserved paths", "[REVIEW-PLAN]", "Seats: none", "Reason", "[ACCEPT]", "done("])
    assert(part.includes(needle), `R0 spike path lacks: ${needle}`);
});

// #7 and #15: doctor checks.
test("docs: doctor flags the gate-blind fact and says where hook-health.json lives", () => {
  const s = read("skills/doctor/SKILL.md");
  assert(s.includes("gate-blind"), "no gate-blind check");
  assert(s.includes("hook-health.json"), "does not name hook-health.json");
  assert(/sessions\/<session_id>\/hook-health\.json/.test(s), "does not say where hook-health.json lives");
});

test("docs: doctor checks that a beads MCP server name matches the hook matcher mcp__.*beads.*", () => {
  const s = read("skills/doctor/SKILL.md");
  assert(s.includes("mcp__.*beads.*"), "matcher not named");
  assert(s.includes("claude mcp list"), "does not list the MCP servers");
  assert(/server name must contain `beads`/.test(s), "does not state the naming rule");
  assert(/Fix to tell the user/.test(s), "no fix for the user");
  // The matcher the doc names is the one hooks.json carries.
  const hooks = read("hooks/hooks.json");
  assert(hooks.includes("mcp__.*beads.*"), "hooks.json no longer has the matcher the doctor names");
});

finish();
