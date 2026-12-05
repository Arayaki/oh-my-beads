#!/usr/bin/env node

/**
 * beads-village 2.1.0 upgrade (branch feat/npm-210): the batch gate, the Peer allowlist, Master-only reclaim/update, the docs
 * rules (inbox all=true, resume step, cancel cleanup, reserve paths), and the leftover rows 20-25 of followups-e2e/closed.md.
 * Every test here fails on origin/main 5615d62.
 *
 * Usage: node test/npm210.test.mjs
 */

import { join } from "path";
import { readFileSync, writeFileSync, readdirSync, statSync, rmSync, mkdirSync } from "fs";
import { spawnSync } from "child_process";
import {
  ROOT, SCRIPTS_DIR, TEMP_DIR, OMB_HOME, STATE_DIR, setup, writeState, parseOutput,
  test, assert, assertContains, finish,
  SLP_SESSION, MASTER, warnText, WORKER, SEAT, BVT, BVP, slpReset, pre, denyText,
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

const EXCLUDED_DOC_DIRS = new Set([
  "node_modules", ".git", ".test-workspace", ".oh-my-beads", "test",
  ".pi-subagents", ".cartographer", ".omc", ".agents", ".factory",
]);

/** Every text file of the plugin that a model reads (skills, agents, AGENTS.md, README). */
function docFiles(dir = ROOT, out = []) {
  for (const n of readdirSync(dir)) {
    if (EXCLUDED_DOC_DIRS.has(n) || n.startsWith(".beads") || n.endsWith("-ref")) continue;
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

// ---------------------------------------------------------------- row 24: a FIFO as a state file must not hang a hook

const HOOKS = [
  ["pre-tool-enforcer.mjs", { tool_name: "Bash", tool_input: { command: "echo hi" } }],
  ["pre-tool-enforcer.mjs", { tool_name: "Write", tool_input: { file_path: "x.txt", content: "a" } }],
  ["post-tool-verifier.mjs", { tool_name: "Bash", tool_input: { command: "echo hi" }, tool_response: "hi" }],
  ["post-tool-use-failure.mjs", { tool_name: "Bash", tool_input: { command: "false" }, error: "exit 1" }],
  ["keyword-detector.mjs", { prompt: "cancel omb" }],
  ["keyword-detector.mjs", { prompt: "hello" }],
  ["skill-injector.mjs", { prompt: "hello" }],
  ["session-start.mjs", { source: "startup", session_id: "s1" }],
  ["session-end.mjs", { session_id: "s1" }],
  ["pre-compact.mjs", { session_id: "s1" }],
  ["subagent-tracker.mjs", { agent_id: "w1", agent_type: "oh-my-beads:worker" }],
  ["subagent-stop.mjs", { agent_id: "w1", agent_type: "oh-my-beads:worker", last_assistant_message: "HANDBACK: Engineer DONE" }],
  ["persistent-mode.cjs", { session_id: "s1", stop_hook_active: false }],
  ["statusline.mjs", { session_id: "s1" }],
  ["state-tools/state-bridge.cjs", null],
];
function runHook(script, input, env = {}) {
  const args = [join(SCRIPTS_DIR, script)];
  if (script.endsWith("state-bridge.cjs")) args.push("read", "--session-id", "s1");
  return spawnSync(process.execPath, args, { input: JSON.stringify({ cwd: TEMP_DIR, hook_event_name: "x", session_id: "s1", ...input }), encoding: "utf8", timeout: 5000, cwd: TEMP_DIR, env: { ...process.env, OMB_HOME, ...env } });
}
const mkfifo = (p) => { rmSync(p, { force: true, recursive: true }); mkdirSync(join(p, ".."), { recursive: true }); const r = spawnSync("mkfifo", [p]); assert(r.status === 0, `mkfifo ${p}`); };

test("row 24: a FIFO as session.json, config.json or hook-health.json never hangs a hook (5 s limit each; statusline always idles 3 s on its own stdin timer); the old readFileSync blocked for ever", () => {
  for (const name of ["session.json", "config.json", "hook-health.json"]) {
    slpReset();
    const target = name === "config.json" ? join(OMB_HOME, name) : join(STATE_DIR, name);
    mkfifo(target);
    for (const [script, input] of HOOKS) {
      const r = runHook(script, input || {});
      assert(r.error?.code !== "ETIMEDOUT", `${script} hung on a FIFO ${name}`);
    }
  }
});

test("row 24: a FIFO as session.json, hook-health.json or config.json is refused for a Peer (deny, never no-session) and a STATE warning for Master", () => {
  for (const name of ["session.json", "hook-health.json", "config.json"]) {
    slpReset();
    const target = name === "config.json" ? join(OMB_HOME, name) : join(STATE_DIR, name);
    mkfifo(target);
    const peer = runHook("pre-tool-enforcer.mjs", { tool_name: "Bash", tool_input: { command: "echo hi" }, agent_id: "w1", agent_type: "oh-my-beads:worker", session_id: undefined });
    assert(peer.error?.code !== "ETIMEDOUT", `${name}: peer hung`);
    const d = parseOutput(peer.stdout)?.hookSpecificOutput;
    assert(d?.permissionDecision === "deny" && /exists but is not a regular file/.test(d.permissionDecisionReason) && d.permissionDecisionReason.includes(name), `${name}: ${peer.stdout.slice(0, 200)}`);
    const master = runHook("pre-tool-enforcer.mjs", { tool_name: "Bash", tool_input: { command: "echo hi" }, session_id: undefined });
    assert(master.error?.code !== "ETIMEDOUT", `${name}: master hung`);
    assertContains(parseOutput(master.stdout)?.hookSpecificOutput?.additionalContext || "", "not a regular file", `${name}: Master STATE warning`);
  }
});

test("row 24: a Peer cannot create a FIFO or device node under the hook state (mkfifo, mknod are write verbs for the state-owner guard)", () => {
  slpReset();
  for (const cmd of [`mkfifo ${STATE_DIR}/hook-health.json`, `mknod ${STATE_DIR}/reviews/bd-1.json p`]) assertContains(denyText(pre("Bash", { command: cmd }, WORKER)), "STATE-OWNER", cmd);
});

// ---------------------------------------------------------------- row 23: STATE warning for a state file that does not parse

test("row 23: session-start prints a STATE: line when config.json or session.json exists but does not parse; nothing for a missing or valid file", () => {
  const ctx = () => parseOutput(runHook("session-start.mjs", { source: "startup", session_id: undefined }).stdout)?.hookSpecificOutput?.additionalContext || "";
  slpReset();
  assert(!/STATE: /.test(ctx().replace(/OMB-STATE: /g, "")), "valid files: no STATE line");
  rmSync(join(STATE_DIR, "session.json"), { force: true });
  assert(!/(^|\n)STATE: /.test(ctx()), "missing session.json: no STATE line");
  writeFileSync(join(OMB_HOME, "config.json"), '{"enforce": {"fence": "on",}}');
  writeFileSync(join(STATE_DIR, "session.json"), '{"active": tru');
  const t = ctx();
  assert(/(^|\n)STATE: .*config\.json does not parse as JSON/.test(t), `config line in: ${t.slice(0, 300)}`);
  assert(/(^|\n)STATE: .*session\.json does not parse as JSON/.test(t), "session line");
  assertContains(t, "gates off", "says what it means");
  slpReset();
  assert(!/(^|\n)STATE: /.test(ctx()), "fixed: gone");
});

// ---------------------------------------------------------------- fix round (b-verify.md)

test("b-verify P1-1: sed -i[SUFFIX] ends the cluster scan, so its suffix is not an e, f or l option and the script after it is read", () => {
  slpReset();
  for (const cmd of ["sed -i.new 'e br close b1' f", "sed -i.prev 'e br close b1' f", "sed -i.l 'e br close b1' f", "sed -ni.before 'e br close b1' f", "sed -i.new -n 'e br close b1' f",
    "sed -i.before 'e' f", "sed -i.new e f", "sed -ni e f", "sed -nl 5 'e br close b1' f"]) assertContains(denyText(pre("Bash", { command: cmd }, WORKER)), "BEAD-AUTHORITY", cmd);
  for (const cmd of ["sed -i.bak 's/a/b/' f", "sed -i.new 's/a/b/' f", "sed -ni.orig 's/a/b/p' f", "sed -i.l p f", "sed -l 5 p f"]) assert(denyText(pre("Bash", { command: cmd }, WORKER)) === "", `allowed: ${cmd}`);
});

test("b-verify P2-1: inside double quotes env -S keeps `\\_` (the shell does), so a user rule Bash(rm *) matches the quoted spellings", () => {
  const hit = (cmd) => perm.candidates(cmd).some((t) => perm.matchBashPattern("rm *", t));
  for (const cmd of ['env -S "rm\\_x"', 'env --s="rm\\_x"', 'env -S "rm\\_x y"', 'env -S "  rm\\_x"', 'env --split-string "rm\\_-rf"']) assert(hit(cmd), `should match: ${cmd}`);
  for (const cmd of ['echo "x\\ y"', 'env -S "echo\\_rm"', 'echo "rm"']) assert(!hit(cmd), `should not match: ${cmd}`);
  assert(hit('rm "a b"') && hit('rm "a\\"b"') && hit('"rm" x'), "double quotes and escaped quotes still normalise");
});

test("b-verify P3-1: a FIFO as priority-context.md, working-memory.md or a skill file never hangs session-start, skill-injector or post-tool-verifier", () => {
  const omb = join(TEMP_DIR, ".oh-my-beads");
  for (const [rel, script, input] of [
    ["priority-context.md", "session-start.mjs", { source: "startup" }],
    ["history/working-memory.md", "session-start.mjs", { source: "startup" }],
    ["skills/x.md", "skill-injector.mjs", { prompt: "hello" }],
    ["priority-context.md", "post-tool-verifier.mjs", { tool_name: "Bash", tool_input: { command: "echo" }, tool_response: "<remember priority>keep this</remember>" }],
    ["history/working-memory.md", "post-tool-verifier.mjs", { tool_name: "Bash", tool_input: { command: "echo" }, tool_response: "<remember>note this</remember>" }],
  ]) {
    slpReset();
    mkdirSync(join(omb, "skills"), { recursive: true });
    mkfifo(join(omb, rel));
    const r = runHook(script, input);
    assert(r.error?.code !== "ETIMEDOUT", `${script} hung on a FIFO ${rel}`);
    rmSync(join(omb, rel), { force: true });
  }
});

test("b-verify P3-2: a switched-off Mr.Beads session warns on batch like on done and reclaim", () => {
  slpReset();
  writeState({ ...SLP_SESSION(), active: false, deactivated_reason: "session_ended" });
  for (const t of ["batch", "reclaim", "done"]) assertContains(warnText(pre(BVT(t), {}, MASTER)), "switched off", t);
  assert(warnText(pre(BVT("ls"), {}, MASTER)) === "", "ls: no warning");
});

// ---------------------------------------------------------------- fix round 2 (c-verify.md)

test("c-verify P1-1: a sed `e` command or `s///e` flag is seen after any address (number, N~M, A,B, A,+N, A,~N, /re/I, /re/M, \\,re,, a first command, any s delimiter)", () => {
  slpReset();
  const X = "br close b1";
  const bad = [`'1s/x/${X}/e'`, `'1,3s/x/${X}/e'`, `'2s|x|${X}|e'`, `'1~2s/x/${X}/e'`, `'/a/,3s/x/${X}/e'`, `'x;1s/x/${X}/e'`, `'$!{1s/a/b/e}'`, `'1,/y/s/x/${X}/Me'`,
    `'1~2e ${X}'`, `'0~2e ${X}'`, `'1,+2e ${X}'`, `'1,~2e ${X}'`, `'/x/I e ${X}'`, `'/x/Ie ${X}'`, `'/x/Me ${X}'`, `'\\,x,e ${X}'`, `'/x/,/y/!e ${X}'`, `'1!e ${X}'`, `'$e ${X}'`, `'p;e'`, `'1,3{e}'`, `'1 e'`].map((sc) => `sed ${sc} f`);
  bad.push(`sed -i '1s/x/${X}/e' f`, `sed -n '1s/x/${X}/ep' f`, `sed --expression='1s/x/${X}/e' f`, `sed -e p -e '1s/x/${X}/e' f`);
  for (const cmd of bad) assertContains(denyText(pre("Bash", { command: cmd }, WORKER)), "BEAD-AUTHORITY", cmd);
  const ok = ["sed '1s/a/b/' f", "sed -n '1,3p' f", "sed '/x/Id' f", "sed -n '1s/a/b/p' f", "sed '1~2p' f", "sed '$!N;s/\\n/ /' f", "sed '1,3{s/a/b/;p}' f", "sed 'y/abc/xyz/' f", "sed '1a hello e world' f",
    "sed '/foo/{p;q}' f", "sed ':a;N;$!ba;s/\\n/ /g' f", "sed '2q5' f", "sed '1,+2d' f", "sed '1,~2d' f", "sed '0~2d' f", "sed 's/hello world/e/' f", "sed '/e/d' f", "sed '1s/e/x/g' f", "sed -n '/x/I p' f", "sed '1,/y/w out.txt' f"];
  for (const cmd of ok) assert(denyText(pre("Bash", { command: cmd }, WORKER)) === "", `allowed: ${cmd}`);
});

test("c-verify P2-1: env -iS / -vS (a cluster ending in S) takes the next word as the command line, so a user rule Bash(rm *) matches", () => {
  const hit = (cmd) => perm.candidates(cmd).some((t) => perm.matchBashPattern("rm *", t));
  for (const cmd of ["env -iS 'rm\\_x'", 'env -iS "rm\\_x"', "env -vS 'rm\\_x'", "env -iS rm\\\\_x", "env -iS 'rm x'", "env -S 'rm\\_x'"]) assert(hit(cmd), `should match: ${cmd}`);
  for (const cmd of ["env -iS 'echo\\_rm'", "env -i echo rm", "env -u A echo hi"]) assert(!hit(cmd), `should not match: ${cmd}`);
});

test("c-verify P3-1: a FIFO as CONTEXT.md never hangs subagent-stop, and a FIFO as the Supervisor report never hangs classifyReport", () => {
  slpReset();
  const dir = join(TEMP_DIR, ".oh-my-beads", "history", "feat-x");
  mkdirSync(dir, { recursive: true });
  mkfifo(join(dir, "CONTEXT.md"));
  const r = runHook("subagent-stop.mjs", { agent_id: "sc1", agent_type: "oh-my-beads:scout", last_assistant_message: "HANDBACK: Scout DONE", session_id: undefined });
  assert(r.error?.code !== "ETIMEDOUT", "subagent-stop hung on a FIFO CONTEXT.md");
  mkfifo(join(dir, "supervisor-1.md"));
  const c = spawnSync(process.execPath, ["--input-type=module", "-e", `import { classifyReport } from ${JSON.stringify(join(SCRIPTS_DIR, "supervisor-launch.mjs"))}; process.stdout.write(JSON.stringify(classifyReport(${JSON.stringify(TEMP_DIR)}, ".oh-my-beads/history/feat-x/supervisor-1.md", 1)));`], { encoding: "utf8", timeout: 5000 });
  assert(c.error?.code !== "ETIMEDOUT", "classifyReport hung on a FIFO report");
  assert(JSON.parse(c.stdout).status === null, `a FIFO report is no report: ${c.stdout}`);
});

finish();
