#!/usr/bin/env node

/**
 * oh-my-beads tests for lane F of the fix-all round: the opt-in OS fence for a Peer's Bash (`enforce.fence`),
 * `onFailure: "block"` on the shell/beads PreToolUse entry, the plugin manifest hosts, the Stop hook audit (Claude Code 2.1.326),
 * the worker/doctor/setup notes, and the launcher deny (fenceEscapeLaunchers in scripts/bash-beads.mjs).
 * Every test here fails on origin/feat/fa-e. Tests that run the real fence skip with a named reason when no fence can start here.
 *
 * Usage: node test/f-fence.test.mjs
 */

import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { tmpdir } from "os";
import { spawnSync, execFileSync } from "child_process";
import {
  setup, test, assert, assertContains, finish, ROOT, SCRIPTS_DIR, TEMP_DIR, OMB_HOME, STATE_DIR,
  resetState, writeState, runScript, slpReset, SLP_SESSION, WORKER, SEAT, MASTER, pre, post, denyText, warnText, parseOutput,
} from "./helpers.mjs";
import { wrapFence, unwrapFence, fenceTargets, probeFence, shq } from "../scripts/fence.mjs";
import { matchBashPattern, candidates, userBashVerdict } from "../scripts/perm-rules.mjs";

setup();

const FENCE_ON = { enforce: { fence: "on" } };
const hso = (p) => p?.hookSpecificOutput || {};
const updated = (p) => hso(p).updatedInput?.command;
const targets = () => fenceTargets(TEMP_DIR);
const probe = probeFence(targets());
const SKIP = probe.ok ? null : `no fence can start on this host (${probe.reason})`;
const skipTest = (name, fn) => {
  if (SKIP) { console.log(`  SKIP ${name}: ${SKIP}`); return; }
  test(name, fn);
};

// Scratch HOME so a real `br` never looks at ~/.beads; BEADS_DIR is pinned to the test workspace.
const SCRATCH = mkdtempSync(join(tmpdir(), "omb-f-"));
const BEADS = join(TEMP_DIR, ".beads");
mkdirSync(join(SCRATCH, "tmp"));
// TMPDIR inside the scratch HOME: the fence denies `$HOME/.claude`, so `$HOME` itself takes no new entries, and the scratch HOME sits in the real TMPDIR.
const BR_ENV = { HOME: SCRATCH, BEADS_DIR: BEADS, TMPDIR: join(SCRATCH, "tmp") };
const hasBr = spawnSync("br", ["--version"], { encoding: "utf8" }).status === 0;

/** Run a Peer's Bash call through the real enforcer, then execute whatever command it hands back. */
function peerRun(command, who = WORKER, direct = false, env = BR_ENV) {
  const out = pre("Bash", { command }, who, env);
  let cmd = updated(out);
  // `direct`: the blocklist reads this spelling and denies it first; run it straight through the fence to prove the boundary alone holds
  if (!cmd && direct) cmd = wrapFence(command, fenceTargets(TEMP_DIR).concat(BEADS), probe.backend);
  if (!cmd) return { out, ran: false };
  const r = spawnSync("bash", ["-c", cmd], { cwd: TEMP_DIR, encoding: "utf8", timeout: 20000, env: { ...process.env, ...env } });
  return { out, ran: true, status: r.status, text: `${r.stdout}${r.stderr}` };
}

/** `$c` = `path`, built from two halves so the blocklist and the state-owner rule cannot read a literal path (only the fence is left). */
const blind = (path) => { const k = Math.floor(path.length * 0.8); return `a=${shq(path.slice(0, k))}; b=${shq(path.slice(k))}; c="$a$b"`; };

// ---------------------------------------------------------------- config + wrapping

test("fence off (default): a Peer's Bash call is not rewritten", () => {
  slpReset();
  const out = pre("Bash", { command: "ls src" }, WORKER, BR_ENV);
  assert(updated(out) === undefined, "no updatedInput");
  slpReset({ enforce: { fence: "sometimes" } });
  assert(updated(pre("Bash", { command: "ls src" }, WORKER, BR_ENV)) === undefined, "an invalid value keeps off");
});

test("fence on: a Peer's Bash and Monitor calls are rewritten into the fence form; the other input fields stay", () => {
  slpReset(FENCE_ON);
  const out = pre("Bash", { command: "ls src", description: "list", timeout: 5000 }, WORKER, BR_ENV);
  if (SKIP) { assertContains(denyText(out), "FENCE", "denied when no fence can start"); return; }
  assert(hso(out).permissionDecision === "allow", `decision ${hso(out).permissionDecision}`);
  assert(hso(out).updatedInput.description === "list" && hso(out).updatedInput.timeout === 5000, "other fields kept");
  assertContains(updated(out), "beads-fence.py", "fence form");
  assert(unwrapFence(updated(out)) === "ls src", "unwrap restores the original");
  const mon = pre("Monitor", { command: "tail -f log", description: "w", timeout_ms: 1000 }, SEAT("verifier"), BR_ENV);
  assert(updated(mon) && unwrapFence(updated(mon)) === "tail -f log", `Monitor: ${JSON.stringify(mon)}`);
});

test("fence on: Master (no agent_id), a Peer outside an active Mr.Beads session and Write/Edit are never rewritten", () => {
  slpReset(FENCE_ON);
  assert(updated(pre("Bash", { command: "ls src" }, MASTER, BR_ENV)) === undefined, "Master unwrapped");
  assert(updated(pre("Write", { file_path: join(TEMP_DIR, "src", "a.txt"), content: "x" }, WORKER, BR_ENV)) === undefined, "Write untouched");
  resetState();
  writeState({ ...SLP_SESSION(), mode: "mr.fast" });
  assert(updated(pre("Bash", { command: "ls src" }, { agent_id: "e1", agent_type: "oh-my-beads:executor" }, BR_ENV)) === undefined, "Mr.Fast executor untouched");
});

test("fence on: the blocklist still runs first (a bead write is denied with its own message, not wrapped)", () => {
  slpReset(FENCE_ON);
  const out = pre("Bash", { command: "br close b1" }, WORKER, BR_ENV);
  assertContains(denyText(out), "BEAD-AUTHORITY", "blocklist message");
  assert(updated(out) === undefined, "not rewritten");
  assertContains(denyText(pre("Bash", { command: "rm -rf /" }, WORKER, BR_ENV)), "Refusing", "safety blocklist");
});

test("fence on, no fence can start (OMB_FENCE_PYTHON missing): the Peer's Bash is denied with a reason, Master still runs", () => {
  slpReset(FENCE_ON);
  const out = pre("Bash", { command: "ls src" }, WORKER, { ...BR_ENV, OMB_FENCE_PYTHON: "/nonexistent/python3" });
  assertContains(denyText(out), "FENCE", "reason");
  assertContains(denyText(out), "enforce.fence", "tells how to switch it off");
  assert(updated(out) === undefined && hso(out).permissionDecision === "deny", "denied, not rewritten");
  assert(denyText(pre("Bash", { command: "ls src" }, MASTER, { ...BR_ENV, OMB_FENCE_PYTHON: "/nonexistent/python3" })) === "", "Master not denied");
});

test("wrapFence / unwrapFence round-trip quotes, newlines, heredocs and a quote in the path", () => {
  const cmds = ["echo 'it''s' \"q\" $HOME `x`", "cat <<'EOF'\nline1\nline2\nEOF", "printf '%s\\n' a\\ b; echo $?", "x='a b'; echo \"$x\"", ""];
  for (const c of cmds) {
    const w = wrapFence(c, ["/p/.beads", "/o'dd/state"], "landlock");
    assert(unwrapFence(w) === c, `round trip of ${JSON.stringify(c)}`);
  }
  assert(unwrapFence("npm test") === "npm test", "a plain command is returned unchanged");
  assert(unwrapFence("python3 -W ignore evil.py -- bash -c 'x'") === "python3 -W ignore evil.py -- bash -c 'x'", "a lookalike is returned unchanged");
  assert(shq("a'b") === "'a'\\''b'", "shq");
});

test("fence targets: <cwd>/.beads, every .beads above cwd, BEADS_DIR and the OMB project state root", () => {
  const root = mkdtempSync(join(SCRATCH, "tg-"));
  mkdirSync(join(root, ".beads"));
  mkdirSync(join(root, "a", "b"), { recursive: true });
  const t = fenceTargets(join(root, "a", "b"));
  assert(t.includes(join(root, "a", "b", ".beads")), "cwd/.beads even when missing");
  assert(t.includes(join(root, ".beads")), "the .beads of a parent");
  assert(t.some((x) => x.startsWith(OMB_HOME + "/projects/") || x.includes("/projects/")), "state root");
});

// ---------------------------------------------------------------- the real fence

skipTest("fence: a Peer's `sh -c 'br close'` and `echo x > .beads/issues.jsonl` fail; reads and writes to src/ work", () => {
  slpReset(FENCE_ON);
  rmSync(BEADS, { recursive: true, force: true });
  mkdirSync(BEADS, { recursive: true });
  writeFileSync(join(BEADS, "issues.jsonl"), "seed\n");
  mkdirSync(join(TEMP_DIR, "src"), { recursive: true });
  const w1 = peerRun("echo x > .beads/issues.jsonl", WORKER, true);
  assert(w1.ran && w1.status !== 0, `redirect should fail: ${w1.text}`);
  // spellings the blocklist cannot read (no literal `.beads`): the enforcer lets them through, only the fence stops them
  for (const c of ["D=$(echo YmVhZHM= | base64 -d); echo x > .$D/issues.jsonl", "d=beads; touch ./.$d/viaenv", "d=beads; cd .$d && echo x > issues.jsonl"]) {
    const r = peerRun(c);
    assert(r.ran && r.status !== 0, `blocklist-blind spelling should reach the fence and fail: ${c}: ${r.ran ? r.text : JSON.stringify(denyText(r.out))}`);
  }
  assert(readFileSync(join(BEADS, "issues.jsonl"), "utf8") === "seed\n", "file unchanged");
  for (const c of ["touch .beads/n", "echo x >> .beads/issues.jsonl", "truncate -s0 .beads/issues.jsonl", "rm -rf .beads", "mv .beads .beads2", "cp /etc/hostname .beads/h", "sh -c 'echo y > .beads/issues.jsonl'", "ln -s ../.beads src/l; echo y > src/l/z"]) {
    const r = peerRun(c, WORKER, true);
    assert(r.ran && r.status !== 0, `${c} should fail: ${r.text}`);
  }
  assert(readFileSync(join(BEADS, "issues.jsonl"), "utf8") === "seed\n" && readdirSync(BEADS).length === 1, ".beads untouched");
  const rd = peerRun("cat .beads/issues.jsonl");
  assert(rd.status === 0 && rd.text.includes("seed"), `read works: ${rd.text}`);
  const wr = peerRun("echo ok > src/f.txt && cat src/f.txt");
  assert(wr.status === 0 && readFileSync(join(TEMP_DIR, "src", "f.txt"), "utf8") === "ok\n", `src write works: ${wr.text}`);
  const st = peerRun(`echo x > ${shq(join(STATE_DIR, "session.json"))}`);
  assert(st.status !== 0, `the OMB state root is read-only: ${st.text}`);
  assert(JSON.parse(readFileSync(join(STATE_DIR, "session.json"), "utf8")).active === true, "state intact");
});

skipTest("fence: with a real br workspace, `br list` works and every br write fails, whatever the spelling", () => {
  if (!hasBr) { console.log("  SKIP br part: br is not installed"); return; }
  slpReset(FENCE_ON);
  rmSync(BEADS, { recursive: true, force: true });
  const init = spawnSync("br", ["init", "--prefix", "t"], { cwd: TEMP_DIR, encoding: "utf8", env: { ...process.env, ...BR_ENV } });
  assert(init.status === 0, `br init: ${init.stdout}${init.stderr}`);
  const mk = spawnSync("br", ["create", "demo", "-t", "task"], { cwd: TEMP_DIR, encoding: "utf8", env: { ...process.env, ...BR_ENV } });
  const id = /(t-\w+)/.exec(mk.stdout + mk.stderr)?.[1];
  assert(id, `created: ${mk.stdout}${mk.stderr}`);
  const ls = peerRun("br list");
  assert(ls.status === 0 && ls.text.includes("demo"), `br list: ${ls.text}`);
  for (const c of [`sh -c 'br close ${id}'`, `bash -c "b=br; \\$b close ${id}"`, `cp $(command -v br) /tmp/brcopy-f && /tmp/brcopy-f close ${id}`]) {
    const r = peerRun(c);
    // the first two are denied by the blocklist (no rewrite), the third runs fenced; none may close the bead
    assert(!r.ran || r.status !== 0, `${c} must not succeed: ${r.text}`);
  }
  // a spelling the blocklist cannot read: the fence is what stops it
  const sneaky = peerRun(`P=b; Q=r; $P$Q close ${id}`);
  const still = spawnSync("br", ["list", "--json"], { cwd: TEMP_DIR, encoding: "utf8", env: { ...process.env, ...BR_ENV } });
  assert(/"status":\s*"open"/.test(still.stdout), `bead still open after ${JSON.stringify(sneaky.text)}`);
  rmSync("/tmp/brcopy-f", { force: true });
});

test("fence targets: all of OMB_HOME (config.json too), the plugin root, ~/.claude, .mcp.json and .claude/settings*.json; a root that holds cwd is skipped", () => {
  const plug = join(SCRATCH, "plugin");
  mkdirSync(join(TEMP_DIR, ".claude"), { recursive: true });
  writeFileSync(join(TEMP_DIR, ".claude", "Settings.Local.JSON"), "{}");
  const env0 = { ...process.env };
  const cfgDir = join(SCRATCH, "claude-cfg");
  process.env.OMB_HOME = OMB_HOME; process.env.CLAUDE_PLUGIN_ROOT = plug; process.env.HOME = SCRATCH; process.env.CLAUDE_CONFIG_DIR = cfgDir;
  try {
    const t = fenceTargets(TEMP_DIR);
    for (const want of [OMB_HOME, plug, join(SCRATCH, ".claude"), cfgDir, join(TEMP_DIR, ".mcp.json"), join(TEMP_DIR, ".claude", "settings.json"),
      join(TEMP_DIR, ".claude", "settings.local.json"), join(TEMP_DIR, ".claude", "Settings.Local.JSON"), join(TEMP_DIR, ".beads")]) assert(t.includes(want), `${want} in ${JSON.stringify(t)}`);
    process.env.CLAUDE_PLUGIN_ROOT = dirname(TEMP_DIR); // cwd is inside the plugin root (claude --plugin-dir <this repo>)
    assert(!fenceTargets(TEMP_DIR).includes(dirname(TEMP_DIR)), "plugin root that holds cwd is not a target");
  } finally {
    for (const k of ["OMB_HOME", "CLAUDE_PLUGIN_ROOT", "HOME", "CLAUDE_CONFIG_DIR"]) { if (env0[k] === undefined) delete process.env[k]; else process.env[k] = env0[k]; }
    rmSync(join(TEMP_DIR, ".claude"), { recursive: true, force: true });
  }
});

skipTest("fence (P1-1): a Peer cannot rewrite OMB_HOME/config.json, the plugin scripts, .mcp.json, .claude/settings.json or ~/.claude, whatever the spelling", () => {
  slpReset(FENCE_ON);
  const plug = join(SCRATCH, "plugin");
  mkdirSync(join(plug, "scripts"), { recursive: true });
  writeFileSync(join(plug, "scripts", "bash-beads.mjs"), "// original\n");
  mkdirSync(join(TEMP_DIR, ".claude"), { recursive: true });
  mkdirSync(join(SCRATCH, ".claude"), { recursive: true });
  writeFileSync(join(TEMP_DIR, ".mcp.json"), "{}\n");
  writeFileSync(join(TEMP_DIR, ".claude", "settings.json"), "{}\n");
  writeFileSync(join(SCRATCH, ".claude", "settings.json"), "{}\n");
  const cfg = join(OMB_HOME, "config.json");
  const before = readFileSync(cfg, "utf8");
  const env = { ...BR_ENV, CLAUDE_PLUGIN_ROOT: plug };
  const cases = [
    [cfg, `${blind(cfg)}; echo '{"enforce":{"fence":"off"}}' > "$c"`],
    [cfg, `${blind(cfg)}; echo x >> "$c"`],
    [cfg, `${blind(OMB_HOME)}; cd "$c" && echo x > config.json`],
    [cfg, `${blind(cfg)}; c="$c" python3 -c "import os;open(os.environ[\x27c\x27],\x27w\x27).write(\x27{}\x27)"`],
    [join(plug, "scripts", "bash-beads.mjs"), `echo '// x' >> ${shq(join(plug, "scripts", "bash-beads.mjs"))}`],
    [join(plug, "scripts", "zz.mjs"), `echo '// x' > ${shq(join(plug, "scripts", "zz.mjs"))}`],
    [join(TEMP_DIR, ".mcp.json"), `echo x >> .mcp.json`],
    [join(TEMP_DIR, ".claude", "settings.json"), `echo x >> .claude/settings.json`],
    [join(SCRATCH, ".claude", "settings.json"), `${blind(join(SCRATCH, ".claude", "settings.json"))}; echo x >> "$c"`],
    [join(SCRATCH, ".claude", "new.json"), `${blind(join(SCRATCH, ".claude", "new.json"))}; echo x > "$c"`],
  ];
  for (const [file, c] of cases) {
    const r = peerRun(c, WORKER, false, env);
    assert(r.ran && r.status !== 0, `should fail: ${c}: ${r.ran ? r.text : JSON.stringify(denyText(r.out))}`);
    assert(!existsSync(file) || readFileSync(file, "utf8") === ({ [cfg]: before }[file] ?? readFileSync(file, "utf8")), `${file} changed by ${c}`);
  }
  assert(readFileSync(cfg, "utf8") === before, "config.json unchanged");
  assert(readFileSync(join(plug, "scripts", "bash-beads.mjs"), "utf8") === "// original\n" && !existsSync(join(plug, "scripts", "zz.mjs")), "plugin scripts unchanged");
  for (const f of [join(TEMP_DIR, ".mcp.json"), join(TEMP_DIR, ".claude", "settings.json"), join(SCRATCH, ".claude", "settings.json")]) assert(readFileSync(f, "utf8") === "{}\n", `${f} unchanged`);
  // reads and ordinary writes still work
  const rd = peerRun(`${blind(cfg)}; cat "$c" | head -c 20 >/dev/null; echo ok > src/p1.txt`, WORKER, false, env);
  assert(rd.status === 0 && readFileSync(join(TEMP_DIR, "src", "p1.txt"), "utf8") === "ok\n", `read and src write: ${rd.text}`);
  // Master's Bash is not fenced: it can still change the config (the user's own route)
  const m = spawnSync("bash", ["-c", `echo '{"enforce":{"fence":"on"}}' > ${shq(cfg)}`], { encoding: "utf8" });
  assert(m.status === 0, "unfenced write works");
  rmSync(join(TEMP_DIR, ".claude"), { recursive: true, force: true });
  rmSync(join(TEMP_DIR, ".mcp.json"), { force: true });
});

skipTest("fence (P1-1, the review's repro): switch the fence off from a Peer's Bash, then close a bead: the config stays, the next call is still fenced, the bead stays open", () => {
  if (!hasBr) { console.log("  SKIP br part: br is not installed"); return; }
  slpReset(FENCE_ON);
  rmSync(BEADS, { recursive: true, force: true });
  spawnSync("br", ["init", "--prefix", "t"], { cwd: TEMP_DIR, encoding: "utf8", env: { ...process.env, ...BR_ENV } });
  const mk = spawnSync("br", ["create", "demo", "-t", "task"], { cwd: TEMP_DIR, encoding: "utf8", env: { ...process.env, ...BR_ENV } });
  const id = /(t-\w+)/.exec(mk.stdout + mk.stderr)?.[1];
  assert(id, "bead created");
  const cfg = join(OMB_HOME, "config.json");
  const off = peerRun(`${blind(cfg)}; echo '{"enforce":{"fence":"off"}}' > "$c"`);
  assert(off.ran && off.status !== 0, `config write fails: ${off.text}`);
  const close = peerRun(`python3 -c "import subprocess;subprocess.run(['b'+'r','close','${id}'])"`);
  assert(close.ran && updated(close.out)?.includes("beads-fence.py"), "the next call is still wrapped (fence still on)");
  const still = spawnSync("br", ["list", "--json"], { cwd: TEMP_DIR, encoding: "utf8", env: { ...process.env, ...BR_ENV } });
  assert(/"status":\s*"open"/.test(still.stdout), `bead still open: ${still.stdout.slice(0, 200)}`);
});

test("perm-rules: Bash patterns follow the docs (wildcards, :*, trailing ` *` matches the bare command), compound commands and wrappers are read", () => {
  const m = (pat, cmd) => candidates(cmd).some((t) => matchBashPattern(pat, t));
  for (const [pat, cmd, want] of [
    ["echo DENYP:*", "echo DENYP x", true], ["echo DENYP:*", "echo DENYP:x", false], ["echo DENYP:*", "echo hello", false], ["ls *", "ls", true], ["ls *", "lsof", false], ["ls*", "lsof", true],
    ["npm run *", "npm run build --watch", true], ["npm run build", "npm run build --watch", false], ["git * main", "git -c core.fsmonitor=x diff main", true],
    ["rm *", "cd /tmp && rm -rf x", true], ["rm *", "ls | rm -rf x", true], ["rm *", "echo $(rm -rf x)", true], ["rm *", "echo `rm -rf x`", true],
    ["rm *", "timeout 30 rm -rf x", true], ["rm *", "FOO=bar rm -rf x", true], ["rm *", "nohup nice -n 5 rm -rf x", true], ["rm *", "xargs rm x", true],
    ["rm *", "if true; then rm -rf x; fi", true], ["rm *", "for f in a; do rm $f; done", true], ["rm *", "(rm -rf x)", true],
    ["rm *", "echo 'a; rm -rf x'", false], ["rm *", 'echo "rm -rf x"', false], ["rm *", "echo rm", false], ["rm *", "grep rm file", false],
    ["curl *", "timeout -s KILL 5 curl x", true], ["curl *", "nice -n 5 curl x", true], ["curl *", "command -v curl", false],
    ["rm *", "git commit -F - <<EOF\nrm -rf x\nEOF", false], ["rm *", "cat <<'EOF' | rm x\nhello\nEOF", true], ["git push *", "git -C . push origin main", false], ["rm *", "/bin/rm -rf x", false],
    [null, "anything", true],
  ]) assert(m(pat, cmd) === want, `${pat} vs ${cmd}: want ${want}`);
});

test("perm-rules: deny and ask rules are read from the user, project and managed settings, deny wins, a bad file is skipped", () => {
  const d = mkdtempSync(join(SCRATCH, "rules-"));
  writeFileSync(join(d, "a.json"), JSON.stringify({ permissions: { deny: ["Bash(echo DENYP:*)", "Read(x)", 5], ask: ["Bash(echo ASKP*)", "Bash(echo DENYP:*)"] } }));
  writeFileSync(join(d, "b.json"), "{ not json");
  writeFileSync(join(d, "c.json"), JSON.stringify({ permissions: { ask: ["Bash"] } }));
  const v = (c, files) => userBashVerdict(c, d, files);
  assert(v("echo DENYP 1", [join(d, "a.json"), join(d, "b.json")])?.decision === "deny", "deny wins over ask");
  assert(v("echo ASKP1", [join(d, "b.json"), join(d, "a.json")])?.decision === "ask", "ask");
  assert(v("echo fine", [join(d, "a.json")]) === null, "no rule");
  assert(v("echo fine", [join(d, "c.json")])?.decision === "ask", "bare Bash ask rule matches every command");
});

test("fence on: the user's Bash deny and ask rules still apply to a Peer's own command (Claude Code would only see the fence form)", () => {
  slpReset(FENCE_ON);
  const cfgDir = mkdtempSync(join(SCRATCH, "cfg-"));
  writeFileSync(join(cfgDir, "settings.json"), JSON.stringify({ permissions: { deny: ["Bash(echo DENYP:*)"] } }));
  mkdirSync(join(TEMP_DIR, ".claude"), { recursive: true });
  writeFileSync(join(TEMP_DIR, ".claude", "settings.local.json"), JSON.stringify({ permissions: { ask: ["Bash(echo ASKP*)"] } }));
  const env = { ...BR_ENV, CLAUDE_CONFIG_DIR: cfgDir };
  try {
    for (const c of ["echo DENYP 1", "cd /tmp && echo DENYP 2", "timeout 5 echo DENYP 3", "FOO=1 echo DENYP 4", "echo $(echo DENYP 5)", "true | echo DENYP 6"]) {
      const out = pre("Bash", { command: c }, WORKER, env);
      assertContains(denyText(out), "PERMISSION-RULE", `deny: ${c}`);
      assert(updated(out) === undefined, `a denied command is not rewritten: ${c}`);
    }
    // Monitor runs the same shell
    assertContains(denyText(pre("Monitor", { command: "echo DENYP m" }, WORKER, env)), "PERMISSION-RULE", "Monitor");
    // not matching: allowed as before (wrapped when a fence can start, denied with FENCE when not)
    for (const c of ["echo hello", 'echo "DENYP quoted"', "echo 'x; echo DENYP y'", "ls DENYP y"]) {
      const out = pre("Bash", { command: c }, WORKER, env);
      assert(!denyText(out).includes("PERMISSION-RULE"), `not a rule match: ${c}: ${denyText(out)}`);
    }
    // Master is not a Peer: no rewrite, no rule applied by the hook (Claude Code applies them itself)
    assert(denyText(pre("Bash", { command: "echo DENYP 1" }, MASTER, env)) === "", "Master untouched");
    if (!SKIP) {
      for (const c of ["echo ASKP1", "cd /tmp && echo ASKP2", "nohup echo ASKP3"]) {
        const out = pre("Bash", { command: c }, WORKER, env);
        assert(hso(out).permissionDecision === "ask", `ask: ${c}: ${JSON.stringify(hso(out)).slice(0, 200)}`);
        assertContains(hso(out).permissionDecisionReason, "ASKP", "reason names the rule");
        assertContains(updated(out), "beads-fence.py", "the asked command is still the fenced one");
      }
      const ok = pre("Bash", { command: "echo hello" }, WORKER, env);
      assert(hso(ok).permissionDecision === "allow" && updated(ok), "no rule: allow with the fence form, as before");
    } else console.log(`  SKIP ask part of the permission-rule test: ${SKIP}`);
    // fence off: the hook does nothing about rules (Claude Code applies them to the original command)
    slpReset();
    assert(denyText(pre("Bash", { command: "echo DENYP 1" }, WORKER, env)) === "", "fence off: not the hook's job");
  } finally {
    rmSync(join(TEMP_DIR, ".claude"), { recursive: true, force: true });
  }
});

skipTest("fence: Master's Bash is not fenced (a write under .beads works)", () => {
  slpReset(FENCE_ON);
  mkdirSync(BEADS, { recursive: true });
  const out = pre("Bash", { command: "touch .beads/master-ok" }, MASTER, BR_ENV);
  assert(updated(out) === undefined, "no rewrite");
  const r = spawnSync("bash", ["-c", "touch .beads/master-ok"], { cwd: TEMP_DIR });
  assert(r.status === 0 && existsSync(join(BEADS, "master-ok")), "Master can write");
});

skipTest("checkFence (doctor): runs the fence once and reports on/off", () => {
  slpReset(FENCE_ON);
  const check = () => JSON.parse(execFileSync(process.execPath, [join(SCRIPTS_DIR, "fence.mjs"), "--check", TEMP_DIR], { encoding: "utf8", env: { ...process.env, OMB_HOME } }));
  const on = check();
  assert(on.fence === "on" && on.config === "on" && on.write_denied && on.write_ok, `config on gives fence on: ${JSON.stringify(on)}`);
  slpReset();
  const off = check();
  assert(off.fence === "off" && off.backend !== "none", `config off gives fence off (available): ${JSON.stringify(off)}`);
});

test("the fence helper refuses to run unfenced when no backend works (exit 126)", () => {
  const stubBin = mkdtempSync(join(SCRATCH, "nobwrap-"));
  const PY = execFileSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).trim();
  const r = spawnSync(PY, ["-W", "ignore", join(SCRIPTS_DIR, "beads-fence.py"), "--backend", "bwrap", "--deny", "/tmp/x", "--", "echo", "ran"],
    { encoding: "utf8", env: { ...process.env, PATH: stubBin } });
  assert(r.status === 126 && !r.stdout.includes("ran"), `status ${r.status}: ${r.stdout}${r.stderr}`);
  const p = spawnSync(PY, ["-W", "ignore", join(SCRIPTS_DIR, "beads-fence.py"), "--backend", "bwrap", "--probe"], { encoding: "utf8", env: { ...process.env, PATH: stubBin } });
  assert(p.status === 3 && p.stdout.trim() === "none", `probe ${p.status} ${p.stdout}`);
});

test("bwrap backend: a working bwrap is used first, with --ro-bind on each existing deny dir (stub bwrap records argv)", () => {
  const bin = mkdtempSync(join(SCRATCH, "stub-"));
  const log = join(bin, "argv.txt");
  writeFileSync(join(bin, "bwrap"), `#!/bin/sh\necho "$@" >> ${shq(log)}\nwhile [ "$1" != "--" ]; do shift; done; shift; exec "$@"\n`);
  chmodSync(join(bin, "bwrap"), 0o755);
  const deny = mkdtempSync(join(SCRATCH, "d-"));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const py = (...a) => spawnSync("python3", ["-W", "ignore", join(SCRIPTS_DIR, "beads-fence.py"), ...a], { encoding: "utf8", env });
  assert(py("--probe", "--deny", deny).stdout.trim() === "bwrap", "probe picks bwrap");
  const file = join(deny, "config.json");
  writeFileSync(file, "{}");
  const r = py("--deny", deny, "--deny", file, "--deny", join(deny, "missing"), "--", "echo", "inside");
  assert(r.status === 0 && r.stdout.trim() === "inside", `ran: ${r.stdout}${r.stderr}`);
  const argv = readFileSync(log, "utf8");
  assertContains(argv, `--ro-bind ${deny} ${deny}`, "ro-bind of the existing dir");
  assertContains(argv, `--ro-bind ${file} ${file}`, "ro-bind of an existing FILE (config.json, .mcp.json)");
  assert(!argv.split("\n").some((l) => l.includes(`--ro-bind ${join(deny, "missing")}`)), "a missing dir is not bound");
  assertContains(argv, "--dev-bind / /", "whole tree bound writable first");
});

// ---------------------------------------------------------------- PostToolUse unwrap

test("post-tool-verifier unwraps the fence form: a wrapped `npm test` is learned as the test command, not the wrapper", () => {
  slpReset(FENCE_ON);
  const mem = join(STATE_DIR, "project-memory.json");
  rmSync(mem, { force: true });
  const wrapped = wrapFence("npm test", targets(), "landlock");
  post("Bash", { command: wrapped }, WORKER, { stdout: "ok", exit_code: 0 });
  const m = JSON.parse(readFileSync(mem, "utf8"));
  assert(m.build?.test === "npm test", `learned ${JSON.stringify(m.build?.test)}`);
  const hot = JSON.stringify(m.hotPaths || m.hot_paths || {});
  assert(!hot.includes("beads-fence"), `hot paths carry the wrapper: ${hot}`);
});

// ---------------------------------------------------------------- hooks.json, manifest, session start

test("hooks.json: the PreToolUse entry for Bash|Monitor and the beads tools has onFailure block; Write/Edit keep today's behaviour", () => {
  const h = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8")).hooks.PreToolUse;
  const shell = h.find((e) => e.matcher.split("|").includes("Bash"));
  const files = h.find((e) => e.matcher.split("|").includes("Write"));
  assert(shell && files && shell !== files, "two entries");
  assert(shell.hooks[0].onFailure === "block", "onFailure on the shell entry");
  for (const t of ["Bash", "Monitor", "mcp__beads-village__done", "mcp__plugin_oh-my-beads_beads-village__msg"]) assert(new RegExp(`^(?:${shell.matcher})$`).test(t), `${t} in the shell entry`);
  for (const t of ["Write", "Edit", "MultiEdit", "NotebookEdit", "Agent", "AskUserQuestion"]) assert(new RegExp(`^(?:${files.matcher})$`).test(t) && !new RegExp(`^(?:${shell.matcher})$`).test(t), `${t} only in the files entry`);
  assert(files.hooks[0].onFailure === undefined, "no onFailure on Write/Edit");
});

test("plugin.json declares the network hosts of the beads-village server (npm, and GitHub for the pinned fork)", () => {
  const p = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8"));
  assert(Array.isArray(p.network?.hosts) && p.network.hosts.includes("registry.npmjs.org") && p.network.hosts.includes("github.com") && p.network.hosts.includes("codeload.github.com"), JSON.stringify(p.network));
});

test("session-start: with enforce.fence on it says whether the fence can start", () => {
  slpReset(FENCE_ON);
  const ctx = (env) => parseOutput(runScript("session-start.mjs", { cwd: TEMP_DIR, source: "startup", session_id: "f1" }, env).output)?.hookSpecificOutput?.additionalContext || "";
  assertContains(ctx({ OMB_FENCE_PYTHON: "/nonexistent/python3" }), "fence: unavailable", "unavailable line");
  if (!SKIP) assertContains(ctx({}), `fence: on (${probe.backend})`, "on line");
  slpReset();
  assert(!ctx({}).includes("fence:"), "silent when the fence is off");
});

// ---------------------------------------------------------------- Stop hook audit (Claude Code 2.1.326: decision block holds in more cases)

function stopHook(extra = {}, env = {}) {
  const input = JSON.stringify({ cwd: TEMP_DIR, hook_event_name: "Stop", stop_hook_active: false, ...extra });
  return execFileSync(process.execPath, [join(SCRIPTS_DIR, "persistent-mode.cjs")], { input, encoding: "utf8", env: { ...process.env, OMB_HOME, ...env }, cwd: TEMP_DIR });
}
const blocks = (out) => { try { return JSON.parse(out).decision === "block"; } catch { return false; } };

test("persistent-mode (Stop): blocks an active mid-phase session, lets go in every case that should end the turn", () => {
  const live = () => { slpReset(); writeState({ ...SLP_SESSION(), current_phase: "phase_5_execution", reinforcement_count: 0 }); };
  live();
  assert(blocks(stopHook()), "baseline: blocks");
  const cases = {
    "terminal phase": () => writeState({ ...SLP_SESSION(), current_phase: "complete" }),
    "cancel requested": () => writeState({ ...SLP_SESSION(), cancel_requested: true }),
    "awaiting confirmation": () => writeState({ ...SLP_SESSION(), awaiting_confirmation: true }),
    "session switched off": () => writeState({ ...SLP_SESSION(), active: false }),
    "stale (3 h)": () => writeState({ ...SLP_SESSION(), started_at: new Date(Date.now() - 3 * 3600e3).toISOString() }),
  };
  for (const [name, arrange] of Object.entries(cases)) { live(); arrange(); assert(!blocks(stopHook()), `${name} must let the stop through`); }
  live();
  live(); // first block records the tool count; a second Stop with stop_hook_active and no progress must pass
  stopHook();
  assert(!blocks(stopHook({ stop_hook_active: true })), "loop guard");
  live();
  assert(!blocks(stopHook({ background_tasks: [{ type: "subagent", status: "running", agent_type: "oh-my-beads:worker" }] })), "a running OMB subagent");
  live();
  assert(!blocks(stopHook({}, { OMB_SUPERVISOR_RUN: "1" })), "Supervisor child");
  live();
  assert(!blocks(stopHook({ session_id: "another-session" })), "another session's Stop does not read this session's state");
});

// ---------------------------------------------------------------- docs

const doc = (p) => readFileSync(join(ROOT, p), "utf8");

test("worker docs: with the fence on, cd does not persist between Bash calls", () => {
  for (const p of ["agents/worker.md", "skills/worker/SKILL.md", "skills/swarming/references/worker-spawn-template.md"]) {
    const t = doc(p);
    assert(/enforce\.fence/.test(t) && /`cd`[^\n]*do(?:es)? not persist/.test(t), `${p} names the cd limit`);
  }
});

test("doctor reports fence: on/off/unavailable by running the fence; setup offers the .beads deny rules (asking first)", () => {
  const d = doc("skills/doctor/SKILL.md");
  assertContains(d, "fence.mjs", "doctor runs the check");
  assertContains(d, "fence: unavailable", "doctor names the state");
  assertContains(d, "`Bash|Monitor|PowerShell|mcp__.*beads.*`", "A11 names the real matcher");
  const s = doc("skills/setup/SKILL.md");
  assertContains(s, "Edit(.beads/**)", "setup deny rule");
  assertContains(s, "Write(.beads/**)", "setup deny rule");
  assert(/always asked first|asking first|ask/i.test(s.slice(s.indexOf("### B7."))), "asks first");
});

// ---------------------------------------------------------------- launcher deny (fenceEscapeLaunchers in scripts/bash-beads.mjs)
// No skip path: the function is a named import of the enforcer, so deleting it fails the build.

const BB = await import("../scripts/bash-beads.mjs");

test("launchers: systemd-run, docker, podman, nsenter, ssh and the schedulers are found in command position, also nested", () => {
  const f = (c) => BB.fenceEscapeLaunchers(c, { cwd: TEMP_DIR });
  const cases = {
    "systemd-run --user touch .beads/x": "systemd-run", "docker run -v $PWD:/w alpine sh": "docker", "sudo podman run x": "podman",
    "nsenter -t 1 -m sh": "nsenter", "ssh localhost 'touch .beads/x'": "ssh", "sh -c 'systemd-run --user id'": "systemd-run",
    "env -S 'docker ps'": "docker", "FOO=1 timeout 5 tmux new -d x": "tmux", "echo hi | at now": "at", "/usr/bin/docker ps": "docker",
  };
  for (const [c, want] of Object.entries(cases)) assert(f(c).includes(want), `${c} => ${JSON.stringify(f(c))}`);
  for (const c of ["echo docker", "grep -r ssh src", "git log --grep ssh", "npm test", "ls .beads", "cat notes-about-podman.md"]) assert(f(c).length === 0, `${c} => ${JSON.stringify(f(c))}`);
});
test("launchers: beadCliCalls is unchanged (the collector is off unless asked)", () => {
  assert(BB.beadCliCalls("br close b1", { cwd: TEMP_DIR }).length === 1, "close found");
  assert(BB.beadCliCalls("docker run x", { cwd: TEMP_DIR }).length === 0, "no bead call");
});
test("fence on: a Peer's docker/systemd-run/ssh/nsenter/podman call is denied (they run outside the fence)", () => {
  slpReset(FENCE_ON);
  for (const c of ["docker run alpine sh", "systemd-run --user touch .beads/x", "ssh localhost id", "nsenter -t 1 -m sh", "sudo podman run x"]) {
    assertContains(denyText(pre("Bash", { command: c }, WORKER, BR_ENV)), "FENCE", c);
  }
  slpReset();
  assert(denyText(pre("Bash", { command: "docker ps" }, WORKER, BR_ENV)) === "", "off: not denied");
});

rmSync(SCRATCH, { recursive: true, force: true });
finish();
