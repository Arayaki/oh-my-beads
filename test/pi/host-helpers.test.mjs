/**
 * pi port P1.8 — the pure modules take a host.
 *
 *   node --test test/pi/host-helpers.test.mjs
 *   npm run test:pi
 *
 * The modules covered here are the ones a hook, the CLI and a pi shell all call:
 * config.mjs, fence.mjs, supervisor-launch.mjs and bash-beads.mjs. Every one of
 * them keeps its old signature and reads the process only when no host is given.
 *
 * What is pinned here:
 *  - a host's env is the ONLY env read (config root, fence roots, OMB_FEATURE) and
 *    the no-host path still reads process.env, so no CC caller changes;
 *  - the host clock drives the 60 s pre-flight cache, and that cache lives in the
 *    persisted supervisor.json of the project's own state dir, not in a module
 *    global;
 *  - the CC process seams (spawnSync for `auth status`, the real spawn for the
 *    detached wrapper) are the host's, and a probe that cannot run reports the
 *    error instead of \"not logged in\";
 *  - C5: realpath targets and the helper argv, so a shell can spawn argv directly;
 *  - C6: the async fence probe is cancellable and its deadline reaches the child;
 *  - no exported helper of supervisor-launch calls process.exit.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ccHost, piHost } from "../../scripts/core/host.mjs";
import {
  checkFence, fenceArgv, fenceTargets, probeFence, probeFenceAsync, realpathTargets,
} from "../../scripts/fence.mjs";
import {
  cachedPreflight, childCommand, preflight, resolveSlug, runWrapper, startRun, PREFLIGHT_TTL_MS,
} from "../../scripts/supervisor-launch.mjs";
import { getEnforceConfig, getModelForRole, getSupervisorConfig, loadConfig } from "../../scripts/config.mjs";
import { beadCliCalls } from "../../scripts/bash-beads.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const SCRIPTS = join(repoRoot, "scripts");

/** A fresh scratch directory, removed by the caller. */
function scratch() {
  return mkdtempSync(join(tmpdir(), "omb-pi-hh-"));
}

/** An executable `#!/bin/sh` stub, so resolveBin() accepts it as the CC binary. */
function stubBin(dir, body = "exit 0") {
  const p = join(dir, "claude-stub");
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

/** Run `fn` with process.env patched, restoring every key afterwards. */
function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** A ChildProcess stand-in for abortableExec and for the detached wrapper. */
function fakeChild({ onKill, pid = 4242 } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end() {} };
  child.exitCode = null;
  child.signalCode = null;
  child.unref = () => {};
  child.kill = (sig) => {
    onKill?.(sig);
    child.signalCode = sig;
    child.emit("close", null, sig);
    return true;
  };
  return child;
}

// --- config.mjs: host roots -------------------------------------------------

test("config: a host's env is the only env read, and no host still reads process.env", () => {
  const a = scratch();
  const b = scratch();
  try {
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    writeFileSync(join(a, "config.json"), JSON.stringify({
      models: { worker: "haiku" },
      supervisor: { timeoutSec: 7 },
      enforce: { fence: "on" },
    }));
    writeFileSync(join(b, "config.json"), JSON.stringify({
      models: { worker: "opus" },
      supervisor: { timeoutSec: 99 },
      enforce: { fence: "off" },
    }));

    const host = ccHost({ env: { OMB_HOME: a } });
    withEnv({ OMB_HOME: b }, () => {
      assert.equal(getSupervisorConfig(host).timeoutSec, 7, "host root, not process.env");
      assert.equal(getEnforceConfig(host).fence, "on", "host root, not process.env");
      assert.equal(getModelForRole("worker", host), "haiku", "host root models");
      assert.equal(getSupervisorConfig().timeoutSec, 99, "no host: process.env, as before");
      assert.equal(getEnforceConfig().fence, "off", "no host: process.env, as before");
      assert.equal(getModelForRole("worker"), "opus", "no host: process.env models");
    });

    // A host whose root holds no config.json gets the defaults, never the other root's file.
    const empty = join(ccHost({ env: { OMB_HOME: join(a, "nope") } }).env.OMB_HOME);
    const defaults = loadConfig(ccHost({ env: { OMB_HOME: empty } }));
    assert.deepEqual(defaults.supervisor.at, ["round"], "defaults from a host root");
    assert.equal(defaults.enforce.fence, "off", "defaults from a host root");
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

// --- fence.mjs: roots, realpath, probe -------------------------------------

test("fence targets: a host's env supplies OMB_HOME, the plugin root, the config dir and BEADS_DIR", () => {
  const root = scratch();
  try {
    const projectDir = join(root, "proj");
    const other = join(root, "other");
    const plugin = join(root, "plugin");
    const cfgDir = join(root, "cc-cfg");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(join(projectDir, ".claude"), { recursive: true });
    writeFileSync(join(projectDir, ".claude", "settings.local.json"), "{}");
    mkdirSync(other, { recursive: true });
    mkdirSync(plugin, { recursive: true });
    mkdirSync(cfgDir, { recursive: true });

    const host = ccHost({
      env: {
        OMB_HOME: other, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_CONFIG_DIR: cfgDir,
        CLAUDE_PROJECT_DIR: other, BEADS_DIR: "elsewhere/.beads",
      },
    });
    // process.env must not add a single target when a host is given.
    withEnv({ OMB_HOME: join(root, "poison"), CLAUDE_PLUGIN_ROOT: join(root, "poison-plugin"), BEADS_DIR: "poison/.beads" }, () => {
      const t = fenceTargets(projectDir, host);
      for (const want of [
        join(projectDir, ".beads"),
        join(other, "projects"), // prefix of the host's project state root
        plugin,
        cfgDir,
        join(projectDir, ".mcp.json"),
        join(projectDir, ".claude", "settings.local.json"),
        resolve(projectDir, "elsewhere/.beads"),
      ]) {
        assert(t.some((x) => x === want || x.startsWith(want)), `${want} in ${JSON.stringify(t)}`);
      }
      assert(!t.some((x) => x.includes("poison")), `process.env leaked: ${JSON.stringify(t)}`);
    });

    // No host: process.env is the list again (the CC path).
    withEnv({ CLAUDE_PLUGIN_ROOT: plugin }, () => {
      assert(fenceTargets(projectDir).includes(plugin), "no host reads process.env");
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fence targets: a host realpath canonicalizes a symlinked target (C5), a missing path through its parent", () => {
  const root = scratch();
  try {
    const real = join(root, "real");
    const alias = join(root, "alias");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, alias);

    // `realpath` is additive on top of the contract host: the pi shell supplies it (C5).
    const host = { ...ccHost({ env: { OMB_HOME: join(root, "home") } }), realpath: realpathSync };
    const t = fenceTargets(alias, host);
    const realCwd = realpathSync(real);
    assert(t.includes(join(realCwd, ".beads")), `canonical .beads in ${JSON.stringify(t)}`);
    assert(!t.some((x) => x.startsWith(alias + "/")), `no alias spelling left: ${JSON.stringify(t)}`);

    // A target that does not exist yet resolves through its nearest existing ancestor.
    assert.deepEqual(
      realpathTargets([join(alias, "not", "yet", "x.json")], { realpath: realpathSync }),
      [join(realCwd, "not", "yet", "x.json")],
    );
    // A realpath that throws keeps the resolve() spelling: the fence list is never shortened.
    assert.deepEqual(realpathTargets([join(root, "gone", "x")], { realpath: () => { throw new Error("nope"); } }), [join(root, "gone", "x")]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fence probe: the host spawnSync runs it, and a probe that cannot run says so", () => {
  const okArgs = [];
  const okHost = {
    env: { OMB_FENCE_PYTHON: "py-that-does-not-exist" },
    spawnSync: (cmd, args) => { okArgs.push([cmd, args]); return { status: 0, stdout: "landlock\n", stderr: "" }; },
  };
  const ok = probeFence(["/x/.beads"], okHost);
  assert.deepEqual(ok, { ok: true, backend: "landlock", reason: "" });
  assert.equal(okArgs[0][0], "py-that-does-not-exist", "the host env picks the interpreter");
  assert(okArgs[0][1].includes("--probe"), "the probe flag is passed");

  const errHost = { env: {}, spawnSync: () => ({ status: null, error: Object.assign(new Error("nope"), { code: "EPROBE" }) }) };
  const bad = probeFence(["/x/.beads"], errHost);
  assert.equal(bad.ok, false);
  assert.equal(bad.backend, "none");
  assert.match(bad.reason, /cannot run python3: EPROBE/, bad.reason);

  const noBackend = probeFence(["/x/.beads"], { env: {}, spawnSync: () => ({ status: 1, stdout: "" }) });
  assert.equal(noBackend.ok, false);
  assert.match(noBackend.reason, /no working bwrap/, noBackend.reason);
});

test("fence argv: a shell that spawns argv gets the helper form, never a rewritten command line (C5)", () => {
  const argv = fenceArgv("br close b1", ["/x/.beads"], "landlock");
  assert.equal(argv[0], "-W");
  assert.equal(argv[1], "ignore");
  assert.match(argv[2], /beads-fence\.py$/);
  assert.deepEqual(argv.slice(3, 5), ["--backend", "landlock"]);
  assert.deepEqual(argv.slice(5, 7), ["--deny", "/x/.beads"]);
  assert.deepEqual(argv.slice(7), ["--", "bash", "-c", "br close b1"]);
});

test("fence probe (C6): the async probe is cancellable and its deadline reaches the child", async () => {
  // 1. Deadline propagation: the exec receives the caller's deadline/signal verbatim.
  let seen = null;
  const recorder = { exec: async (cmd, args, options) => { seen = { cmd, args, options }; return { code: 0, stdout: "bwrap\n" }; } };
  const r1 = await probeFenceAsync(["/x/.beads"], { host: recorder, deadline: 1234, signal: AbortSignal.abort() });
  assert.deepEqual(r1, { ok: true, backend: "bwrap", reason: "" });
  assert.equal(seen.options.deadline, 1234, "the deadline is propagated");
  assert(seen.options.signal instanceof AbortSignal, "the signal is propagated");

  // 2. A real piHost().exec: a past deadline never spawns, and a live one kills the probe.
  let spawned = 0;
  const past = piHost({ now: () => 1000, spawn: () => { spawned += 1; return null; } });
  const killed = [];
  const child = fakeChild({ onKill: (sig) => killed.push(sig), pid: 77 });
  const live = piHost({
    now: () => 1000,
    spawn: () => { spawned += 1; return child; },
  });

  const expired = await probeFenceAsync(["/x/.beads"], { host: past, deadline: 999 });
  assert.deepEqual(expired, { ok: false, backend: "none", reason: "probe timed out" });
  assert.equal(spawned, 0, "an already-passed deadline must not start a probe");

  const cancelled = await probeFenceAsync(["/x/.beads"], { host: live, deadline: 1001 });
  assert.equal(cancelled.ok, false);
  assert.match(cancelled.reason, /probe (timed out|cancelled)/, cancelled.reason);
  // R2-P1-1: the probe is cancelled only after the escalation has run, so the
  // whole group has had TERM and then KILL before the promise resolves.
  assert.deepEqual(killed, ["SIGTERM", "SIGKILL"], "the probe child is killed, escalated and reaped");

  // 3. A host with no async capability falls back to the sync probe, unchanged.
  const syncOnly = { env: {}, spawnSync: () => ({ status: 0, stdout: "landlock\n" }) };
  assert.deepEqual(await probeFenceAsync(["/x"], { host: syncOnly }), { ok: true, backend: "landlock", reason: "" });
});

test("checkFence: the host root supplies enforce.fence and a probe error is reported", () => {
  const root = scratch();
  try {
    mkdirSync(join(root, "cfg"), { recursive: true });
    writeFileSync(join(root, "cfg", "config.json"), JSON.stringify({ enforce: { fence: "on" } }));
    const host = { env: { OMB_HOME: join(root, "cfg") }, spawnSync: () => ({ status: null, error: Object.assign(new Error("x"), { code: "EBUSY" }) }) };
    const out = checkFence(root, host);
    assert.equal(out.fence, "unavailable");
    assert.equal(out.config, "on", "the host's config root is read");
    assert.equal(out.backend, "none");
    assert.match(out.reason, /cannot run python3: EBUSY/, out.reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- supervisor-launch.mjs: clock, process seams, no exits ------------------

test("preflight: the host spawnSync is the CC process seam; a probe error is not 'not logged in'", () => {
  const root = scratch();
  try {
    const bin = stubBin(root);
    const calls = [];
    const okHost = { env: { PATH: "" }, spawnSync: (cmd, args) => { calls.push([cmd, args]); return { status: 0 }; } };
    assert.deepEqual(preflight(bin, okHost), { ok: true, bin, resolved: bin, test: "auth-status" });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], [bin, ["auth", "status"]], "the 2 s auth probe goes through the host");

    // A token in the host env skips the probe, and process.env is not consulted.
    const tokenHost = { env: { ANTHROPIC_API_KEY: "sk-host" }, spawnSync: () => { throw new Error("must not probe"); } };
    assert.deepEqual(preflight(bin, tokenHost), { ok: true, bin, resolved: bin, test: "env:ANTHROPIC_API_KEY" });
    withEnv({ ANTHROPIC_API_KEY: "sk-process" }, () => {
      const noHost = { env: {}, spawnSync: () => ({ status: 1 }) };
      assert.match(preflight(bin, noHost).reason, /not logged in/, "no host env: the probe decides");
    });

    // A probe that cannot run is reported as such, never as a logged-out user.
    // P2-4: the diagnostic is the pi one; the CC boundary keeps the legacy wording.
    const errHost = { kind: "pi", env: {}, spawnSync: () => ({ status: null, error: Object.assign(new Error("no"), { code: "EACCES" }) }) };
    const err = preflight(bin, errHost);
    assert.equal(err.ok, false);
    assert.match(err.reason, /auth status probe failed: EACCES/, err.reason);
    assert.doesNotMatch(err.reason, /not logged in/, err.reason);
    const legacy = preflight(bin, { kind: "claude", env: {}, spawnSync: () => ({ status: null, error: Object.assign(new Error("no"), { code: "EACCES" }) }) });
    assert.match(legacy.reason, /not logged in/, "CC keeps the old probe wording");

    // A missing binary is still a pre-flight failure, and the host spawnSync is never reached.
    let probed = 0;
    const missing = preflight(join(root, "nope", "claude"), { env: {}, spawnSync: () => { probed += 1; return { status: 0 }; } });
    assert.equal(missing.ok, false);
    assert.match(missing.reason, /^binary not found/);
    assert.equal(probed, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("preflight: the CC path (no host) still runs the real binary", () => {
  const root = scratch();
  try {
    const bin = stubBin(root);
    const out = preflight(bin);
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.test, "auth-status");
    assert.equal(preflight(join(root, "absent", "claude")).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pre-flight cache: 60 s in the persisted supervisor.json, read through the host clock", () => {
  const record = { preflight: { ok: true, bin: "claude", at: 1_000 } };
  assert(cachedPreflight(record, "claude", 1_000), "same instant");
  assert(cachedPreflight(record, "claude", 1_000 + PREFLIGHT_TTL_MS - 1), "inside the window");
  assert.equal(cachedPreflight(record, "claude", 1_000 + PREFLIGHT_TTL_MS), null, "the window closes at 60 s");
  assert.equal(cachedPreflight(record, "other-bin", 1_001), null, "keyed on the binary");
  assert.equal(cachedPreflight({ preflight: { ok: false, bin: "claude", at: 1_000 } }, "claude", 1_000), null, "a failed probe is never cached");
  assert.equal(cachedPreflight({}, "claude", 1_000), null, "no record, no cache");
  assert.equal(cachedPreflight(record, "claude", 500), null, "a clock before the record is not a hit");

  // Nothing is remembered in between calls: the cache is the record, not a module global.
  let hits = 0;
  for (const at of [1_000, 9_999, 20_000]) if (cachedPreflight({ preflight: { ok: true, bin: "claude", at: 1_000 } }, "claude", at)) hits += 1;
  assert.equal(hits, 3, "every call re-reads the persisted record");
  assert.equal(cachedPreflight({ preflight: { ok: true, bin: "claude", at: 1_000 } }, "claude", 61_000), null, "a stale record stays stale");
});

test("startRun: the host clock, env and spawn drive the run, and the second run reuses the persisted probe", () => {
  const root = scratch();
  try {
    const cwd = join(root, "proj");
    const S = join(root, "state");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(S, { recursive: true });
    const bin = stubBin(root);
    const spawned = [];
    const probes = [];
    const host = {
      env: { OMB_FEATURE: "feat", OMB_STATE_DIR: S },
      projectDir: cwd,
      execPath: "/fake/node",
      now: () => 1_234,
      spawnSync: (cmd, args) => { probes.push([cmd, ...args]); return { status: 0 }; },
      spawn: (cmd, args, options) => { spawned.push({ cmd, args, options }); return fakeChild({ pid: 555 }); },
    };
    const cfg = { at: ["round"], mode: "always", timeoutSec: 5, maxBudgetUsd: 1, bin };

    const first = startRun({ cwd, S, trigger: "round-1", cfg, host });
    assert.equal(first.started, true);
    assert.equal(first.run.report, ".oh-my-beads/history/feat/supervisor-1.md", "the slug comes from the host env");
    assert.equal(first.run.status, "running");

    assert.equal(spawned.length, 1, "one detached wrapper");
    assert.equal(spawned[0].cmd, "/fake/node", "the host execPath starts the wrapper");
    assert.deepEqual(spawned[0].args.slice(1), ["--run", "1"], JSON.stringify(spawned[0].args));
    assert.equal(spawned[0].options.detached, true);
    assert.equal(spawned[0].options.cwd, cwd, "the host projectDir is the wrapper cwd");
    assert.equal(spawned[0].options.env.OMB_SUPERVISOR_RUN, "1");
    assert.equal(spawned[0].options.env.OMB_FEATURE, "feat");
    assert.equal(spawned[0].options.env.OMB_STATE_DIR, S);

    const persisted = JSON.parse(readFileSync(join(S, "supervisor.json"), "utf8"));
    assert.equal(persisted.preflight.at, 1_234, "the cache stamp is the host clock");
    assert.equal(persisted.preflight.bin, bin);

    // The probe is on disk now: a second run inside the window must not probe again.
    assert.equal(probes.length, 1);
    const second = startRun({ cwd, S, trigger: "round-2", cfg, host });
    assert.equal(second.started, true);
    assert.equal(probes.length, 1, "the persisted 60 s cache was reused");
    assert.equal(JSON.parse(readFileSync(join(S, "supervisor.json"), "utf8")).preflight.at, 1_234, "a cache hit does not restamp");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveSlug and childCommand read the host, not the process", () => {
  const root = scratch();
  try {
    withEnv({ OMB_FEATURE: "poisoned" }, () => {
      const host = { env: { OMB_FEATURE: "from-host" } };
      assert.equal(resolveSlug(root, root, host), "from-host", "host env wins");
      assert.equal(resolveSlug(root, root), "poisoned", "no host: process.env");
    });
    // childCommand: /proc is absent here, so the ps fallback runs through the host spawnSync.
    const calls = [];
    const host = { spawnSync: (cmd, args) => { calls.push([cmd, ...args]); return { status: 0, stdout: "  --agent oh-my-beads:supervisor x\n" }; } };
    assert.match(childCommand(4242, join(root, "no-proc"), host), /--agent oh-my-beads:supervisor/);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], ["ps", "-o", "command=", "-p", "4242"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no exported helper of supervisor-launch calls process.exit", () => {
  const src = readFileSync(join(SCRIPTS, "supervisor-launch.mjs"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")   // block comments
    .replace(/^\s*\/\/.*$/gm, "");      // line comments
  const at = [...src.matchAll(/process\.exit/g)].map((m) => m.index);
  assert(at.length > 0, "the CLI block still exits the process");
  // The single allowed definition (the default host exit) and the CLI block at the bottom.
  const def = src.indexOf("const exitProcess = (code) => process.exit(code);");
  assert(def > 0, "exitProcess is the one real exit");
  assert(!/export\s+(const|function|let)\s+exitProcess/.test(src), "exitProcess is not exported");
  const cli = src.indexOf("if (isMain())");
  assert(cli > 0, "the CLI block is last");
  for (const i of at) {
    const allowed = (i >= def && i < def + 60) || i > cli;
    assert(allowed, `process.exit at offset ${i} is inside an exported helper`);
  }
  // Every exported function body is before the CLI block, so the rule above covers them all.
  const lastExport = src.lastIndexOf("\nexport function ");
  assert(lastExport < cli, "no exported function is declared after the CLI block");
  // The wrapper returns a code instead of exiting, so a host can observe it.
  assert.match(src, /export function runWrapper\(n, transcript, host = \{\}\)/);
  assert.match(src, /^(async )?function runWrapper|^export function runWrapper/m);
});

test("runWrapper: a missing state dir and a terminal run return an exit code through the host", () => {
  const codes = [];
  const host = { env: {}, exit: (code) => { codes.push(code); return code; } };
  assert.equal(runWrapper(1, null, host), 1, "no OMB_STATE_DIR: exit 1");
  assert.deepEqual(codes, [1]);

  const root = scratch();
  try {
    writeFileSync(join(root, "supervisor.json"), JSON.stringify({ next_n: 2, runs: [{ n: 1, token: "t", trigger: "round-1", status: "COMPLETE", pid: 0, report: "r.md" }] }));
    const term = { env: { OMB_STATE_DIR: root }, exit: (code) => { codes.push(code); return code; } };
    assert.equal(runWrapper(1, null, term), 0, "a terminal run is a no-op exit 0");
    assert.deepEqual(codes, [1, 0]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- bash-beads.mjs: host projectDir ---------------------------------------

test("bash-beads: opts.host.projectDir is the default cwd for relative script paths", () => {
  const root = scratch();
  try {
    writeFileSync(join(root, "run.sh"), "br close b1\n");
    // With the host, the script file resolves under the host project dir and its bead write is seen.
    // (The parser reports the exact call and, conservatively, a loose duplicate: `some` is the rule the guard uses.)
    const viaHost = beadCliCalls("sh run.sh", { host: { projectDir: root } });
    assert(viaHost.length >= 1, JSON.stringify(viaHost));
    assert(viaHost.some((c) => c.sub === "close"), JSON.stringify(viaHost));
    // Without it the same relative path resolves against process.cwd() and finds nothing.
    assert.equal(beadCliCalls("sh run.sh", {}).length, 0, "no host: process.cwd()");
    // An explicit opts.cwd still wins over the host.
    assert(beadCliCalls("sh run.sh", { host: { projectDir: dirname(root) }, cwd: root }).some((c) => c.sub === "close"), "opts.cwd wins");
    // Plain commands are unaffected.
    assert.equal(beadCliCalls("br close b1", { host: { projectDir: "/nowhere" } }).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the modules keep their old export shape: no host, no change", async () => {
  const fence = await import("../../scripts/fence.mjs");
  for (const name of ["fenceTargets", "probeFence", "wrapFence", "unwrapFence", "checkFence", "shq"]) {
    assert.equal(typeof fence[name], "function", name);
  }
  assert.equal(fence.unwrapFence("npm test"), "npm test", "a plain command is unchanged");
  // The bidirectional check: a wrap with no host still unwraps.
  const wrapped = fence.wrapFence("npm test", ["/x/.beads"], "landlock");
  assert.equal(fence.unwrapFence(wrapped), "npm test");
  assert.match(wrapped, /^python3 -W ignore '/, wrapped);
});
