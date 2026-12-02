#!/usr/bin/env node

/**
 * oh-my-beads tests for the R2 integration of the fix-all round: the pinned fork MCP server (`.mcp.json`, start check, session-start
 * warning, doctor/setup/README text) and the hook-crash behaviour of `onFailure: "block"` (P2-3).
 *
 * Usage: node test/r2-int.test.mjs
 */

import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync, copyFileSync, readdirSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { spawnSync } from "child_process";
import { setup, test, assert, assertContains, assertNotContains, finish, ROOT, SCRIPTS_DIR, TEMP_DIR, OMB_HOME, parseOutput, runScript } from "./helpers.mjs";

setup();
const read = (...p) => readFileSync(join(ROOT, ...p), "utf8");
const SCRATCH = mkdtempSync(join(tmpdir(), "omb-r2-"));

// ---------------------------------------------------------------- the pinned fork

test(".mcp.json runs the npm package pinned to an exact version under the server key beads-village, with BEADS_WS", () => {
  const m = JSON.parse(read(".mcp.json")).mcpServers;
  assert(Object.keys(m).join() === "beads-village", "server key stays beads-village (tool names and hook matchers)");
  assert(m["beads-village"].command === "npx", "npx");
  assert(JSON.stringify(m["beads-village"].args) === JSON.stringify(["-y", "beads-village@2.1.0"]), JSON.stringify(m["beads-village"].args));
  assert(/^beads-village@\d+\.\d+\.\d+$/.test(m["beads-village"].args[1]), "exact version, no range, no tag");
  assert(m["beads-village"].env?.BEADS_WS === "${CLAUDE_PROJECT_DIR}", "BEADS_WS is the variable the server reads");
  assert(!("BEADS_WORKING_DIR" in (m["beads-village"].env || {})), "the dead BEADS_WORKING_DIR is gone");
});

test("plugin.json network.hosts names npm only: the package no longer comes from GitHub", () => {
  const h = JSON.parse(read(".claude-plugin", "plugin.json")).network?.hosts || [];
  assert(JSON.stringify(h) === JSON.stringify(["registry.npmjs.org"]), JSON.stringify(h));
});

test("session-start: names the package and the missing program; silent when npx, python3 and br exist (git is not needed)", () => {
  const bin = join(SCRATCH, "bin");
  mkdirSync(bin);
  symlinkSync(spawnSync("which", ["which"], { encoding: "utf8" }).stdout.trim(), join(bin, "which"));
  const ctx = () => parseOutput(runScript("session-start.mjs", { cwd: TEMP_DIR, source: "startup", session_id: "r2" }, { PATH: bin }).output)?.hookSpecificOutput?.additionalContext || "";
  const warn = ctx();
  assertContains(warn, "npm package beads-village", "names the package");
  for (const p of ["npx", "python3", "br"]) assertContains(warn, p, `names ${p}`);
  assertNotContains(warn, "git", "git is not a requirement of the npm package");
  assertNotContains(warn, "npm install -g", "no advice for the unpinned npm package");
  for (const p of ["npx", "python3", "br"]) symlinkSync("/bin/true", join(bin, p));
  assertNotContains(ctx(), "beads-village MCP", "silent when npx, python3 and br exist (no git)");
});

// ---------------------------------------------------------------- the start probe (scripts/mcp-probe.mjs)

const FAKE = join(SCRATCH, "fake-server.mjs");
writeFileSync(FAKE, `
import { createInterface } from "readline";
const name = process.env.FAKE_NAME || "beads-village", tools = Number(process.env.FAKE_TOOLS ?? 3);
if (process.env.FAKE_HANG) setInterval(() => {}, 1000);
else createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", serverInfo: { name, version: "9.9" }, capabilities: {} } }));
  if (m.method === "tools/list") console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: Array.from({ length: tools }, (_, i) => ({ name: "t" + i })) } }));
});
`);
function probe(env = {}, command = process.execPath, args = [FAKE], timeout = 20) {
  const f = join(SCRATCH, "mcp.json");
  writeFileSync(f, JSON.stringify({ mcpServers: { "beads-village": { command, args, env: { X: "${CLAUDE_PROJECT_DIR}" } } } }));
  const r = spawnSync(process.execPath, [join(SCRIPTS_DIR, "mcp-probe.mjs"), "--mcp-json", f, "--timeout", String(timeout)], { encoding: "utf8", env: { ...process.env, ...env }, cwd: SCRATCH, timeout: 30_000 });
  return { code: r.status, json: JSON.parse(r.stdout.trim().split("\n").pop()) };
}

test("mcp-probe: initialize + tools/list; ok needs serverInfo.name beads-village and a tools count", () => {
  const ok = probe();
  assert(ok.code === 0 && ok.json.ok && ok.json.server === "beads-village" && ok.json.tools === 3 && ok.json.version === "9.9", JSON.stringify(ok));
  const wrong = probe({ FAKE_NAME: "other" });
  assert(wrong.code === 1 && !wrong.json.ok && wrong.json.reason.includes("other"), JSON.stringify(wrong));
  const none = probe({ FAKE_TOOLS: "0" });
  assert(none.code === 1 && !none.json.ok, JSON.stringify(none));
});

test("mcp-probe: a server that cannot start, exits at once or hangs gives ok:false with a reason, not a hang", () => {
  const nostart = probe({}, join(SCRATCH, "no-such-binary"), []);
  assert(nostart.code === 1 && !nostart.json.ok && nostart.json.reason.includes("cannot start"), JSON.stringify(nostart));
  const exits = probe({}, process.execPath, ["-e", "process.stderr.write('npm error enoent spawn git\\n');process.exit(1)"]);
  assert(exits.code === 1 && exits.json.reason.includes("enoent spawn git"), JSON.stringify(exits));
  const hang = probe({ FAKE_HANG: "1" }, process.execPath, [FAKE], 1);
  assert(hang.code === 1 && hang.json.reason.includes("no answer within 1 s"), JSON.stringify(hang));
});

test("doctor, setup and README name the pinned package and the initialize probe, not `--version`", () => {
  for (const f of [["skills", "doctor", "SKILL.md"], ["skills", "setup", "SKILL.md"]]) {
    const s = read(...f);
    assertContains(s, "mcp-probe.mjs", `${f.join("/")} runs the probe`);
    assertNotContains(s, "beads-village --version", `${f.join("/")} has no --version check`);
    assert(!/npx -y beads-village(?!@)/.test(s), `${f.join("/")} names no unpinned npm package`);
    assertNotContains(s, "github.com", `${f.join("/")} needs no GitHub host`);
    assertNotContains(s, "29 tools", `${f.join("/")} prints the probe's tool count, not a number`);
  }
  const r = read("README.md");
  assertContains(r, "npx -y beads-village@2.1.0", "README pin");
  assertContains(r, "pinned to an exact version; needs python3 3.10+, br", "README package line");
  assertNotContains(r, "codeload.github.com", "README names no GitHub host for the server");
  assertNotContains(r, "BEADS_WORKING_DIR", "README names BEADS_WS");
});

// ---------------------------------------------------------------- P2-3: onFailure "block"

test("a crashed hook on a Bash call is blocked and the cause is named: non-zero exit through run.cjs, stderr names the missing module", () => {
  const hooks = JSON.parse(read("hooks", "hooks.json")).hooks.PreToolUse;
  const shell = hooks.find((h) => new RegExp(`^(?:${h.matcher})$`).test("Bash"));
  assert(shell.hooks[0].onFailure === "block", "the entry that matches Bash blocks on failure");
  // A copy of scripts/ without bash-beads.mjs: the enforcer cannot load. Same shape as a missing file, a syntax error or a bad node.
  const dir = join(SCRATCH, "broken");
  mkdirSync(join(dir, "scripts", "state-tools"), { recursive: true });
  for (const f of readdirSync(SCRIPTS_DIR)) if (/\.(mjs|cjs)$/.test(f) && f !== "bash-beads.mjs") copyFileSync(join(SCRIPTS_DIR, f), join(dir, "scripts", f));
  for (const f of readdirSync(join(SCRIPTS_DIR, "state-tools"))) if (/\.(mjs|cjs)$/.test(f)) copyFileSync(join(SCRIPTS_DIR, "state-tools", f), join(dir, "scripts", "state-tools", f));
  mkdirSync(join(dir, "scripts", "core"), { recursive: true }); for (const f of readdirSync(join(SCRIPTS_DIR, "core"))) if (/\.(mjs|cjs)$/.test(f)) copyFileSync(join(SCRIPTS_DIR, "core", f), join(dir, "scripts", "core", f));
  const r = spawnSync(process.execPath, [join(dir, "scripts", "run.cjs"), join(dir, "scripts", "pre-tool-enforcer.mjs")], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: TEMP_DIR }), encoding: "utf8", env: { ...process.env, OMB_HOME },
  });
  assert(r.status !== 0, `exit ${r.status}: a hook crash must not exit 0`);
  assertContains(r.stderr, "bash-beads.mjs", "stderr names the file that could not load");
});

rmSync(SCRATCH, { recursive: true, force: true });
finish();
