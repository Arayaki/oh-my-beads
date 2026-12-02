/**
 * pi port P1a review — P1-2, P1-3, P2-3: a helper can be killed and reaped
 * without taking the caller down, the imported Supervisor runner returns a
 * status instead of exiting, and an injected host controls every subprocess.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOST = fileURLToPath(new URL("../../scripts/core/host.mjs", import.meta.url));
const SUPERVISOR = fileURLToPath(new URL("../../scripts/supervisor-launch.mjs", import.meta.url));
const SESSION_START = fileURLToPath(new URL("../../scripts/core/session-start.mjs", import.meta.url));
const { piHost, ccHost } = await import(HOST);
const { handle: sessionStart } = await import(SESSION_START);

/** A temp dir with an injected HOME so nothing touches the real state root. */
function scratch() {
  const root = mkdtempSync(join(tmpdir(), "omb-host-exec-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Run a module as a real subprocess, with a hard wall-clock guard. */
function runNode(source, { cwd, env, timeout = 40000 } = {}) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    cwd, env: { ...process.env, ...env }, encoding: "utf8", timeout,
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- P1-2: the helper cannot crash the caller or outlive its deadline -------------

test("abortableExec: a child that closes stdin early is a result, not a crash (P1-2)", () => {
  // 1 MiB into a child that exits at once: `child.stdin` emits EPIPE. Before the fix
  // the writable-stream error was unlistened and took the hook process down.
  const ws = scratch();
  try {
    const out = runNode(`
      import { abortableExec } from ${JSON.stringify(HOST)};
      const r = await abortableExec(process.execPath, ["-e", "process.exit(0)"], {
        input: "x".repeat(1024 * 1024), timeoutMs: 5000, cwd: ${JSON.stringify(ws.project)},
      });
      console.log(JSON.stringify({ code: r.code, hasInputError: !!r.inputError }));
      console.log("SURVIVED");
    `, { cwd: ws.project });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /SURVIVED/, "the caller survived its own helper");
    assert.doesNotMatch(out.stderr, /EPIPE|ERR_STREAM|Unhandled|uncaught/i, out.stderr);
    const seen = JSON.parse(out.stdout.split("\n")[0]);
    assert.equal(seen.code, 0, "the child's own exit code is preserved");
  } finally {
    ws.cleanup();
  }
});

test("abortableExec: a deadline reaps a descendant that holds the pipes (P1-2)", async () => {
  const ws = scratch();
  let helperPid = null;
  try {
    const pidFile = join(ws.root, "grandchild.pid");
    const child = `
      const { spawn } = require("node:child_process");
      const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: ["ignore", "inherit", "inherit"] });
      require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
      setTimeout(() => {}, 20000);
    `;
    const out = runNode(`
      import { abortableExec } from ${JSON.stringify(HOST)};
      const started = Date.now();
      const r = await abortableExec(process.execPath, ["-e", ${JSON.stringify(child)}], {
        timeoutMs: 500, cwd: ${JSON.stringify(ws.project)},
      });
      console.log(JSON.stringify({ timedOut: r.timedOut, ms: Date.now() - started, signal: r.signal }));
      console.log("SURVIVED");
    `, { cwd: ws.project });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /SURVIVED/, out.stderr);
    const seen = JSON.parse(out.stdout.split("\n")[0]);
    assert.equal(seen.timedOut, true, "a deadline fired");
    assert.ok(seen.ms < 5000, `the call settled near its deadline, took ${seen.ms}ms (the grandchild lived 20s)`);
    if (existsSync(pidFile)) {
      helperPid = Number(readFileSync(pidFile, "utf8"));
      await sleep(300);
      assert.throws(() => process.kill(helperPid, 0), /ESRCH/, "the inherited-pipe descendant is gone too");
    }
  } finally {
    if (helperPid) { try { process.kill(-helperPid, "SIGKILL"); } catch { /* gone */ } }
    ws.cleanup();
  }
});

test("abortableExec: an abort during input settles once and terminates (P1-2)", () => {
  const ws = scratch();
  try {
    const out = runNode(`
      import { abortableExec } from ${JSON.stringify(HOST)};
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 80);
      const r = await abortableExec(process.execPath, ["-e", "process.stdin.resume(); setTimeout(() => {}, 20000)"], {
        input: "y".repeat(4 * 1024 * 1024), signal: ac.signal, cwd: ${JSON.stringify(ws.project)},
      });
      console.log(JSON.stringify({ aborted: r.aborted, code: r.code, signal: r.signal }));
      console.log("SURVIVED");
    `, { cwd: ws.project });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /SURVIVED/, out.stderr);
    const seen = JSON.parse(out.stdout.split("\n")[0]);
    assert.equal(seen.aborted, true, "the abort is reported");
  } finally {
    ws.cleanup();
  }
});

// --- P1-3: the runner returns a status; only the CLI exits ------------------------

test("runWrapper: imported without an exit option it returns, never exits (P1-3)", () => {
  const ws = scratch();
  try {
    // No OMB_STATE_DIR: the runner must answer 1 and let its caller continue.
    const out = runNode(`
      import { runWrapper } from ${JSON.stringify(SUPERVISOR)};
      const code = runWrapper(1, null, { env: {} });
      console.log("AFTER:" + code);
    `, { cwd: ws.project });
    assert.equal(out.status, 0, `the imported runner exited its host: ${out.stderr}`);
    assert.match(out.stdout, /AFTER:1/, "the status came back to the caller");
  } finally {
    ws.cleanup();
  }
});

test("runWrapper: a child run settles the returned promise exactly once (P1-3)", () => {
  const ws = scratch();
  try {
    const bin = join(ws.root, "fake-supervisor.sh");
    writeFileSync(bin, "#!/bin/sh\nexit 0\n");
    chmodSync(bin, 0o755);
    const S = join(ws.ombHome, "projects", "h", "sessions", "wf-1");
    mkdirSync(join(S, "supervisor"), { recursive: true });
    writeFileSync(join(ws.ombHome, "config.json"), JSON.stringify({ supervisor: { bin } }));
    writeFileSync(join(S, "supervisor.json"), JSON.stringify({
      next_n: 2,
      runs: [{ n: 1, status: "RUNNING", token: "t", trigger: "round", bin, report: join(ws.project, ".oh-my-beads", "history", "f", "supervisor-1.md") }],
    }));
    const env = { OMB_HOME: ws.ombHome, OMB_STATE_DIR: S, OMB_FEATURE: "f", OMB_RUN_TOKEN: "t" };
    const out = runNode(`
      import { runWrapper } from ${JSON.stringify(SUPERVISOR)};
      const p = runWrapper(1, null, { env: ${JSON.stringify(env)}, projectDir: ${JSON.stringify(ws.project)} });
      if (typeof p === "number") { console.log("SYNC:" + p); process.exit(0); }
      const code = await p;
      console.log("ASYNC:" + code);
    `, { cwd: ws.project, env: { OMB_HOME: ws.ombHome } });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /ASYNC:0/, out.stderr);
    const sup = JSON.parse(readFileSync(join(S, "supervisor.json"), "utf8"));
    assert.equal(sup.runs[0].status, "FAILED", "the run is finalized once, as the old wrapper did");
    assert.equal(sup.runs[0].pid > 0, true, "the pid was recorded");
  } finally {
    ws.cleanup();
  }
});

test("the CLI still returns the runner's status codes (P1-3)", () => {
  const ws = scratch();
  try {
    const noState = spawnSync(process.execPath, [SUPERVISOR, "--run", "1"], {
      cwd: ws.project, env: { ...process.env, OMB_HOME: ws.ombHome }, encoding: "utf8", timeout: 20000,
    });
    assert.equal(noState.status, 1, `no OMB_STATE_DIR is exit 1: ${noState.stdout}${noState.stderr}`);
  } finally {
    ws.cleanup();
  }
});

// --- P2-3: injected host fields control the operations ----------------------------

test("piHost().exec passes the host's env and cwd, not the ambient ones (P2-3)", async () => {
  const ws = scratch();
  const saved = process.env.OMB_TEST_LEAK;
  process.env.OMB_TEST_LEAK = "ambient";
  try {
    const host = piHost({
      projectDir: ws.project,
      env: { OMB_HOME: ws.ombHome, OMB_INJECTED: "yes" },
      spawn,
    });
    const probe = "console.log(JSON.stringify({ cwd: process.cwd(), injected: process.env.OMB_INJECTED ?? null, leaked: process.env.OMB_TEST_LEAK ?? null }))";
    const r = await host.exec(process.execPath, ["-e", probe]);
    assert.equal(r.code, 0, r.stderr);
    const seen = JSON.parse(r.stdout);
    assert.equal(seen.cwd, ws.project, "the child ran in the host's project dir");
    assert.equal(seen.injected, "yes", "the host env reached the child");
    assert.equal(seen.leaked, null, "the ambient env did not leak in");
    const sync = host.spawnSync(process.execPath, ["-e", probe], { encoding: "utf8" });
    assert.deepEqual(JSON.parse(sync.stdout), seen, "the sync probe gets the same cwd and env");
  } finally {
    if (saved === undefined) delete process.env.OMB_TEST_LEAK; else process.env.OMB_TEST_LEAK = saved;
    ws.cleanup();
  }
});

test("ccHost keeps the shell cwd: CLAUDE_PROJECT_DIR does not steer it (P2-4)", async () => {
  const host = ccHost({ env: { CLAUDE_PROJECT_DIR: "/elsewhere", OMB_HOME: "/tmp/omb-home" } });
  assert.equal(host.projectDir, process.cwd());
  const probe = "console.log(process.cwd())";
  const r = host.spawnSync(process.execPath, ["-e", probe], { encoding: "utf8" });
  assert.equal(r.stdout.trim(), process.cwd());
});

test("SessionStart honours host.pluginRoot for the version and the status line (P2-3)", async () => {
  const ws = scratch();
  try {
    const plugin = join(ws.root, "plugin");
    mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
    mkdirSync(join(plugin, "scripts"), { recursive: true });
    writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "9.9.9" }));
    writeFileSync(join(plugin, "scripts", "statusline.mjs"), "export default 1;\n");
    const host = piHost({
      projectDir: ws.project,
      pluginRoot: plugin,
      env: { OMB_HOME: ws.ombHome },
      spawnSync: () => ({ status: 0 }),
      now: () => 1700000000000,
    });
    const out = await sessionStart({
      source: "startup",
      workflow: { projectRoot: ws.project, workflowId: "root-1", localSessionId: "root-1", role: "master", rootEpoch: "e1" },
    }, host);
    const text = JSON.stringify(out);
    assert.match(text, /9\.9\.9/, "the banner version comes from the host's plugin root");
    // The status-line copy is a CC plugin concern (pi creates none, CONTRACTS P2).
    const dataDir = join(ws.root, "plugin-data");
    const cc = ccHost({ pluginRoot: plugin, projectDir: ws.project, env: { OMB_HOME: ws.ombHome, CLAUDE_PLUGIN_DATA: dataDir }, spawnSync: () => ({ status: 0 }) });
    await sessionStart({ source: "startup", cwd: ws.project }, cc);
    assert.ok(existsSync(join(dataDir, "statusline.mjs")), "the status line came from the host's plugin root");
  } finally {
    ws.cleanup();
  }
});

test("home and clock are host values: config, state and project memory (P2-3)", async () => {
  const ws = scratch();
  try {
    const home = join(ws.root, "home");
    mkdirSync(join(home, ".oh-my-beads"), { recursive: true });
    writeFileSync(join(home, ".oh-my-beads", "config.json"), JSON.stringify({ models: { worker: "opus" } }));
    const { loadConfig } = await import(new URL("../../scripts/config.mjs", import.meta.url).href);
    const host = piHost({ projectDir: ws.project, env: {}, homeDir: home, now: () => 1700000000000 });
    const { getSystemRoot } = await import(new URL("../../scripts/state-tools/resolve-state-dir.mjs", import.meta.url).href);
    assert.equal(getSystemRoot(host), join(home, ".oh-my-beads"), "the host home, not the ambient one");
    const memory = await import(new URL("../../scripts/project-memory.mjs", import.meta.url).href);
    const stateDir = join(host.homeDir, ".oh-my-beads", "projects", "p");
    mkdirSync(stateDir, { recursive: true });
    const mem = memory.loadMemory(stateDir);
    memory.saveMemory(stateDir, { ...mem, lastScanned: 0 }, host);
    assert.equal(memory.needsRescan(mem, { now: () => 1700000000000 }), true);
    const fresh = memory.rescan(ws.project, mem, host);
    assert.equal(fresh.lastScanned, 1700000000000, "the rescan takes the host clock");
    const withDirective = memory.addDirective(memory.loadMemory(stateDir), "always run lint", "high", host);
    assert.equal(withDirective.userDirectives.at(-1).timestamp, "2023-11-14T22:13:20.000Z");
    assert.ok(loadConfig(host).models, "config loads through the host home");
  } finally {
    ws.cleanup();
  }
});

test("two hosts in one process: distinct env, config, plugin root and clock; process.env untouched (P2-3)", async () => {
  const a = scratch();
  const b = scratch();
  const before = JSON.stringify(process.env);
  try {
    // Distinct config roots: each home carries its own config.json.
    for (const ws of [a, b]) mkdirSync(join(ws.ombHome), { recursive: true });
    writeFileSync(join(a.ombHome, "config.json"), JSON.stringify({ models: { worker: "opus" } }));
    writeFileSync(join(b.ombHome, "config.json"), JSON.stringify({ models: { worker: "haiku" } }));
    const pluginA = join(a.root, "plugin-a");
    const pluginB = join(b.root, "plugin-b");
    for (const [dir, version] of [[pluginA, "1.1.1"], [pluginB, "2.2.2"]]) {
      mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
      writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ version }));
    }
    const hostA = piHost({ projectDir: a.project, env: { OMB_HOME: a.ombHome }, homeDir: a.root, pluginRoot: pluginA, now: () => 1000, spawnSync: () => ({ status: 0 }) });
    const hostB = piHost({ projectDir: b.project, env: { OMB_HOME: b.ombHome }, homeDir: b.root, pluginRoot: pluginB, now: () => 2000, spawnSync: () => ({ status: 0 }) });
    const wf = (ws) => ({ projectRoot: ws.project, workflowId: "root-1", localSessionId: "root-1", role: "master", rootEpoch: "e1" });
    const outA = JSON.stringify(await sessionStart({ source: "startup", workflow: wf(a) }, hostA));
    const outB = JSON.stringify(await sessionStart({ source: "startup", workflow: wf(b) }, hostB));
    assert.match(outA, /1\.1\.1/);
    assert.match(outB, /2\.2\.2/);
    assert.ok(!outA.includes("2.2.2") && !outB.includes("1.1.1"), "no cross-talk between the two hosts");
    const { loadConfig } = await import(new URL("../../scripts/config.mjs", import.meta.url).href);
    assert.equal(loadConfig(hostA).models.worker, "opus");
    assert.equal(loadConfig(hostB).models.worker, "haiku");
    assert.equal(hostA.now(), 1000);
    assert.equal(hostB.now(), 2000);
    assert.equal(JSON.stringify(process.env), before, "no ambient environment change");
  } finally {
    a.cleanup();
    b.cleanup();
  }
});

test("the Supervisor record and facts take the host clock (P2-3)", async () => {
  const ws = scratch();
  try {
    const { startRun } = await import(new URL("../../scripts/supervisor-launch.mjs", import.meta.url).href);
    const S = join(ws.ombHome, "projects", "p", "sessions", "wf-1");
    mkdirSync(S, { recursive: true });
    const host = piHost({
      projectDir: ws.project,
      env: { OMB_HOME: ws.ombHome, ANTHROPIC_API_KEY: "test" },
      now: () => 1700000000000,
      spawnSync: () => ({ status: 0 }),
      spawn: () => ({ unref() {}, on() {}, pid: 0 }),
    });
    const r = startRun({ cwd: ws.project, S, trigger: "round", cfg: { bin: process.execPath, timeoutSec: 180, maxBudgetUsd: 1 }, host });
    assert.ok(r, "the run started");
    assert.equal(r.started, true, "the run really starts");
    assert.equal(r.run.started_at, "2023-11-14T22:13:20.000Z", "the run's start is the host clock");
    const facts = JSON.parse(readFileSync(join(S, "supervisor", `${r.run.n}.facts.json`), "utf8"));
    assert.equal(facts.generated_at, "2023-11-14T22:13:20.000Z", "the facts file is the host clock");
  } finally {
    ws.cleanup();
  }
});
