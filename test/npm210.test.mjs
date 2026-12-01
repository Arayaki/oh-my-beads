#!/usr/bin/env node

/**
 * beads-village 2.1.0 upgrade (branch feat/npm-210): the batch gate, the Peer allowlist, Master-only reclaim/update, the docs
 * rules (inbox all=true, resume step, cancel cleanup, reserve paths), and the leftover rows 20-25 of followups-e2e/closed.md.
 * Every test here fails on origin/main 5615d62.
 *
 * Usage: node test/npm210.test.mjs
 */

import { join } from "path";
import { readFileSync, readdirSync, statSync } from "fs";
import {
  ROOT, SCRIPTS_DIR, TEMP_DIR, OMB_HOME, setup, writeState,
  test, assert, assertContains, finish,
  SLP_SESSION, MASTER, WORKER, SEAT, BVT, BVP, slpReset, pre, denyText,
} from "./helpers.mjs";

process.env.OMB_HOME = OMB_HOME;
setup();
const read = (...p) => readFileSync(join(ROOT, ...p), "utf8");

// ---------------------------------------------------------------- P1-1: batch, reclaim, update, unknown tools

const PREFIXES = ["mcp__beads-village__", "mcp__plugin_oh-my-beads_beads-village__", "mcp__beads_village__", "mcp__plugin_x_beads-village__"];
const PEERS = ["worker", "scout", "architect", "reviewer", "explorer", "verifier", "code-reviewer", "security-reviewer", "test-engineer", "executor", "supervisor", "fast-scout"].map((r) => SEAT(r, `n-${r}`));
PEERS.push({ agent_id: "u1", agent_type: "Explore" }, { agent_id: "u2" });

test("P1-1: batch is denied for Master and every Peer on every prefix (it runs done/add/assign/msg past the gates)", () => {
  slpReset();
  const ops = { ops: [{ tool: "claim", args: { id: "b1" } }, { tool: "done", args: { id: "b1", msg: "no verdict" } }] };
  for (const prefix of PREFIXES) {
    assertContains(denyText(pre(`${prefix}batch`, ops, MASTER)), "batch runs tools past the gates", `Master ${prefix}`);
    for (const who of PEERS) assertContains(denyText(pre(`${prefix}batch`, ops, who)), "batch runs tools past the gates", `${who.agent_type} ${prefix}`);
  }
});

test("P1-1: batch is not gated outside an active Mr.Beads session (Mr.Fast and no session)", () => {
  slpReset();
  writeState({ ...SLP_SESSION(), mode: "mr.fast" });
  assert(denyText(pre(BVT("batch"), { ops: [] }, MASTER)) === "", "mr.fast");
  assert(denyText(pre(BVT("batch"), { ops: [] }, WORKER)) === "", "mr.fast worker");
});

test("P1-1: reclaim and update are Master-only: every Peer is denied, Master is not", () => {
  slpReset();
  for (const prefix of PREFIXES) {
    for (const t of ["reclaim", "update"]) {
      for (const who of PEERS) assertContains(denyText(pre(`${prefix}${t}`, { id: "b1" }, who)), "BEAD-AUTHORITY", `${t} ${prefix} ${who.agent_type}`);
      assert(denyText(pre(`${prefix}${t}`, { id: "b1" }, MASTER)) === "", `Master ${t} ${prefix}`);
    }
  }
});

test("P1-1: an unknown beads-village tool fails closed for a Peer, Master keeps it; village_tui is not on the Peer allowlist", () => {
  slpReset();
  for (const t of ["brand_new_tool", "village_tui", "Batch2", "ls2"]) {
    for (const who of PEERS) assertContains(denyText(pre(BVP(t), {}, who)), "not on the Peer allowlist", `${t} ${who.agent_type}`);
    assert(denyText(pre(BVP(t), {}, MASTER)) === "", `Master ${t}`);
  }
});

test("P1-1: the Peer allowlist keeps what the Worker, Scout and Reviewer skills call; the role tables still narrow it", () => {
  slpReset();
  for (const t of ["init", "ls", "show", "find", "resume", "claim", "reserve", "release", "reservations", "msg", "inbox", "search_messages", "ack_message", "status", "search", "bv_insights"]) {
    assert(denyText(pre(BVT(t), {}, WORKER)) === "", `Worker ${t}`);
  }
  for (const t of ["ls", "show", "search", "msg", "inbox"]) assert(denyText(pre(BVT(t), {}, SEAT("reviewer"))) === "", `Reviewer ${t}`);
  for (const t of ["claim", "reserve"]) assert(denyText(pre(BVT(t), {}, SEAT("scout"))) !== "", `Scout ${t} stays denied`);
  assert(denyText(pre(BVT("graph"), {}, WORKER)) !== "", "Worker graph stays denied");
});

test("P1-1: AGENTS.md has the beads-village 2.1.0 role table (batch, update, reclaim, village_tui, unknown tools)", () => {
  const a = read("AGENTS.md");
  for (const s of ["beads-village 2.1.0 tool authority", "| `batch` |", "| `reclaim`, `update` |", "`village_tui`", "PEER_BV_ALLOW"]) assertContains(a, s, s);
});

// ---------------------------------------------------------------- docs rules

/** Every text file of the plugin that a model reads (skills, agents, AGENTS.md, README). */
function docFiles(dir = ROOT, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".git" || n === ".test-workspace" || n === ".oh-my-beads" || n === "test" || n.startsWith(".beads")) continue;
    const f = join(dir, n);
    if (statSync(f).isDirectory()) docFiles(f, out);
    else if (/\.md$/.test(n)) out.push(f);
  }
  return out;
}

test("P2-1: no doc reads a thread with inbox(thread=...) without all=true (2.x inbox hides the caller's own messages; subagents share Master's id)", () => {
  const bad = [];
  for (const f of docFiles()) for (const [i, line] of read(f.slice(ROOT.length + 1)).split("\n").entries()) {
    for (const m of line.matchAll(/inbox\(([^)]*thread=[^)]*)\)/g)) if (!/\ball=true\b/.test(m[1])) bad.push(`${f.slice(ROOT.length + 1)}:${i + 1}`);
  }
  assert(bad.length === 0, `inbox(thread=...) without all=true: ${bad.join(", ")}`);
});

test("P2-1: inbox(unread=true) without all=true appears only where the Supervisor relay is read (master, supervise)", () => {
  const bad = [];
  for (const f of docFiles()) {
    const rel = f.slice(ROOT.length + 1);
    if (rel === "skills/master/SKILL.md" || rel === "skills/supervise/SKILL.md") continue;
    for (const [i, line] of read(rel).split("\n").entries()) if (/inbox\(unread=true\)/.test(line)) bad.push(`${rel}:${i + 1}`);
  }
  assert(bad.length === 0, `inbox(unread=true) without all=true: ${bad.join(", ")}`);
  assertContains(read("skills", "master", "references", "phase-6-review.md"), 'inbox(thread="<id>", all=true)', "phase 6 verdict read");
});

test("P2-2: .mcp.json sets no BEADS_AGENT; master and doctor carry the resume step (NOT_OWNER -> reclaim(); a fresh claim: wait or ask)", () => {
  const env = JSON.parse(read(".mcp.json")).mcpServers["beads-village"].env || {};
  assert(!("BEADS_AGENT" in env), "a fixed id would hide the Supervisor relay in inbox");
  for (const f of [["skills", "master", "SKILL.md"], ["skills", "doctor", "SKILL.md"]]) {
    const t = read(...f);
    for (const s of ["NOT_OWNER", "reclaim()", "fresh", "wait", "ask the user|tell the user"]) assert(new RegExp(s).test(t), `${f.join("/")} names ${s}`);
  }
});

test("P3-1: cancel --force calls cleanup(days=30), never the bare cleanup() (2 days, team mail of every project)", () => {
  const t = read("skills", "cancel", "SKILL.md");
  assert(!/cleanup\(\)/.test(t), "bare cleanup() left");
  assertContains(t, "cleanup(days=30)", "days=30");
});

test("P3-3: Architect and Worker text says reserve paths start at a literal directory (2.x refuses **/*.py, ** and */x)", () => {
  for (const f of [["skills", "architect", "SKILL.md"], ["agents", "architect.md"], ["skills", "worker", "SKILL.md"], ["agents", "worker.md"]]) {
    const t = read(...f);
    assert(/literal directory/.test(t) && t.includes("**/*.py"), `${f.join("/")}`);
  }
});

// ---------------------------------------------------------------- row 20: sed -l / --line-length takes a value

const BAD_SED = ["sed -l 5 e f", "sed --l 5 e f", "sed --li 5 e f", "sed --line 5 e f", "sed --line-length 5 e f", "sed -nl 5 e f", "sed -n -l 5 e f", "sed -l5 e f", "sed --line-length=5 e f", "sed --l=5 e f",
  "sed -nl5 e f", "sed -e e f", "sed -nle e"];
const OK_SED = ["sed -l 5 p f", "sed --line-length=5 p f", "sed --l 5 p f", "sed -nl 5 p f", "sed -n p f", "sed -l 5 -e p f", "sed -n 's/a/b/' f"];

test("row 20: sed -l N / --line-length N (any prefix, any cluster ending in l) takes the next word as a value, so `e` is the script and the Peer is denied", () => {
  slpReset();
  for (const cmd of BAD_SED) assertContains(denyText(pre("Bash", { command: cmd }, WORKER)), "BEAD-AUTHORITY", cmd);
  for (const cmd of OK_SED) assert(denyText(pre("Bash", { command: cmd }, WORKER)) === "", `allowed: ${cmd}`);
});

// ---------------------------------------------------------------- row 22: perm-rules env -S spellings

const perm = await import(join(SCRIPTS_DIR, "perm-rules.mjs"));
test("row 22: a user rule `Bash(rm *)` matches env -S through any prefix of --split-string and through `\\_` in the value", () => {
  const hit = (cmd) => perm.candidates(cmd).some((t) => perm.matchBashPattern("rm *", t));
  for (const cmd of ["env --s='rm x'", "env --sp='rm x'", "env --split='rm x'", "env --split-str='rm x'", "env --s 'rm x'", "env --split 'rm x'", "env --split-string 'rm x'", "env --split-string='rm x'",
    "env -S'rm\\_x'", "env -S 'rm\\_x'", "env --s='rm\\_x'", "env -iS'rm x'", "env -u X --s='rm x'"]) assert(hit(cmd), `should match: ${cmd}`);
  for (const cmd of ["env --sa='rm x'", "env --split-stringx='rm x'", "env FOO=1 echo rm", "env --s='echo rm x'"]) assert(!hit(cmd), `should not match: ${cmd}`);
});

// ---------------------------------------------------------------- row 21: the Peer command cap is 200,000

test("row 21: a Peer's command over 200,000 characters is refused with SIZE (it was 1,000,000); 150,000 and Master are not; the worst shapes at the cap take under 2 s", () => {
  slpReset();
  assertContains(denyText(pre("Bash", { command: `echo ${"a".repeat(250_000)}` }, WORKER)), "over the 200000 limit", "250k refused");
  assert(!denyText(pre("Bash", { command: `echo ${"a".repeat(150_000)}` }, WORKER)).includes("SIZE:"), "150k allowed");
  assert(!denyText(pre("Bash", { command: `echo ${"a".repeat(250_000)}` }, MASTER)).includes("SIZE:"), "Master not capped");
  const fit = (unit, head = "", tail = "") => head + unit.repeat(Math.floor((199_900 - head.length - tail.length) / unit.length)) + tail;
  const shapes = [fit("env -S -S "), "echo " + "$(".repeat(66_000) + "x" + ")".repeat(66_000), fit(" <f", "cat"), fit("echo $(date); "), fit("`x`", "echo "), fit("cat <<A\n")];
  for (const c of shapes) {
    const t0 = Date.now();
    pre("Bash", { command: c }, WORKER);
    assert(Date.now() - t0 < 2000, `${c.slice(0, 20)}: ${Date.now() - t0} ms`);
  }
});

finish();
