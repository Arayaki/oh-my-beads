/**
 * pi port P1.1 — the host contract and the pure output builders.
 *
 *   node --test test/pi/host.test.mjs
 *   npm run test:pi
 *
 * What is pinned here:
 *  - ccHost() carries every field of contract 4.1 (.oh-my-beads/plans/pi-port.md)
 *    plus the additive env/clock/paths/transcript/IO fields;
 *  - an explicit host is the only source of env and clock (no process leak);
 *  - the abortable exec is a pi capability: abort and deadline kill AND reap the
 *    child before resolving, and an already-aborted call never spawns;
 *  - the CC wrapper serialization is byte-identical to the old helpers, and the
 *    sync helpers stay synchronous;
 *  - hooks/hooks.json is unchanged.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  HOST_CONTRACT_FIELDS,
  abortableExec,
  ccHost,
  piHost,
  processIO,
  readTranscript,
  readTranscriptHead,
} from "../../scripts/core/host.mjs";
import {
  buildHookOutput,
  buildSimpleOutput,
  buildStopBlockOutput,
  getQuietLevel,
  hookOutput,
  printOutput,
  simpleOutput,
  stopBlockOutput,
  writeJsonAtomic,
} from "../../scripts/helpers.mjs";
import {
  getProjectStateRoot,
  getSystemRoot,
  resolveStateDir,
} from "../../scripts/state-tools/resolve-state-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const require = createRequire(import.meta.url);
const helpersCjs = require(join(repoRoot, "scripts", "helpers.cjs"));

const CC_CONTRACT_41 = [
  "kind", "env", "pluginRoot", "projectDir", "configDir", "now", "spawn", "spawnSync",
];

/** A writable that records what a shell would have printed. */
function recorder() {
  const chunks = [];
  return { chunks, write: (chunk) => { chunks.push(String(chunk)); return true; } };
}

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

// --- contract 4.1 -----------------------------------------------------------

test("ccHost() has every field of contract 4.1", () => {
  const host = ccHost();
  for (const field of CC_CONTRACT_41) {
    assert.ok(Object.hasOwn(host, field), `ccHost() is missing contract 4.1 field '${field}'`);
  }
  assert.equal(HOST_CONTRACT_FIELDS.join(","), CC_CONTRACT_41.join(","), "HOST_CONTRACT_FIELDS names contract 4.1");
  assert.equal(host.kind, "claude");
  assert.equal(typeof host.env, "object");
  assert.equal(host.projectDir, process.cwd());
  assert.equal(host.configDir, join(homedir(), ".claude"));
  assert.equal(typeof host.now, "function");
  assert.equal(typeof host.now(), "number");
  assert.equal(typeof host.spawn, "function");
  assert.equal(typeof host.spawnSync, "function");
});

test("the additive fields are present and typed on both hosts", () => {
  for (const host of [ccHost(), piHost()]) {
    assert.equal(typeof host.pid, "number");
    assert.equal(typeof host.io.stdout, "function");
    assert.equal(typeof host.io.stderr, "function");
    assert.equal(typeof host.capabilities.abortableExec, "boolean");
  }
  // P1.9 review P1-1: a CC host owns a reader; a pi host has none until the shell injects one.
  assert.equal(typeof ccHost().transcript.read, "function");
  assert.equal(piHost().transcript, null);
  assert.equal(ccHost().capabilities.abortableExec, false);
  assert.equal(ccHost().exec, null, "a CC host must not offer the abortable exec");
  assert.equal(piHost().capabilities.abortableExec, true);
  assert.equal(typeof piHost().exec, "function");
  assert.equal(piHost().kind, "pi");
  assert.equal(piHost().configDir, join(homedir(), ".pi", "agent"));
});

test("configDir: CC honours CLAUDE_CONFIG_DIR, pi ignores it", () => {
  withEnv({ CLAUDE_CONFIG_DIR: "/cc-config" }, () => {
    assert.equal(ccHost().configDir, "/cc-config");
    assert.equal(piHost().configDir, join(homedir(), ".pi", "agent"), "a CC variable must not steer the pi config root");
  });
});

test("overrides inject every contract 4.1 field", () => {
  const env = { CLAUDE_PLUGIN_ROOT: "/plugin", CLAUDE_PROJECT_DIR: "/project" };
  const spawn = () => {};
  const spawnSync = () => ({ status: 0 });
  const now = () => 42;
  const host = ccHost({ env, spawn, spawnSync, now });
  assert.equal(host.env, env);
  assert.equal(host.pluginRoot, "/plugin");
  // P2-4: the old CC wrappers never took their cwd from CLAUDE_PROJECT_DIR.
  assert.equal(host.projectDir, process.cwd(), "CLAUDE_PROJECT_DIR does not steer the CC cwd");
  assert.equal(host.now(), 42);
  assert.equal(typeof host.spawn, "function");
  assert.equal(typeof host.spawnSync, "function");
  // The injected spawn is the seam: a call now carries the host's cwd and env.
  const calls = [];
  const seen = ccHost({ env: { A: "1" }, projectDir: "/d", now, spawnSync: (c, a, o) => { calls.push([c, a, o]); return { status: 0 }; } });
  seen.spawnSync("x", ["y"], { encoding: "utf8" });
  assert.deepEqual(calls[0], ["x", ["y"], { encoding: "utf8", cwd: "/d", env: { A: "1" } }]);

  const pinned = ccHost({ env: {}, pluginRoot: "/p", projectDir: "/d", configDir: "/c" });
  assert.equal(pinned.pluginRoot, "/p");
  assert.equal(pinned.projectDir, "/d");
  assert.equal(pinned.configDir, "/c");
  assert.equal(pinned.env.CLAUDE_PROJECT_DIR, undefined);
});

test("a CC host keeps the sync helper behavior (spawnSync, sync IO)", () => {
  const host = ccHost();
  const r = host.spawnSync(process.execPath, ["-e", "process.exit(0)"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(typeof host.io.stdout, "function");
});

// --- env and clock isolation ------------------------------------------------

test("env isolation: helpers and resolve-state-dir read only the injected env", () => {
  const host = ccHost({ env: { OMB_HOME: "/tmp/omb-host-test-home", OMB_QUIET: "2", CLAUDE_SESSION_ID: "env-sess" } });
  assert.equal(getQuietLevel(host), 2);
  assert.equal(getSystemRoot(host), "/tmp/omb-host-test-home");
  assert.equal(getProjectStateRoot("/repo/x", host).startsWith("/tmp/omb-host-test-home/projects/"), true);

  const resolved = resolveStateDir("/repo/x", {}, host);
  assert.equal(resolved.sessionId, "env-sess");
  assert.ok(resolved.stateDir.endsWith(join("sessions", "env-sess")));
  assert.ok(resolved.stateDir.startsWith("/tmp/omb-host-test-home/projects/"));

  // process.env must not leak into a call that carries a host.
  withEnv({ OMB_HOME: "/tmp/process-env-home", OMB_QUIET: "1", CLAUDE_SESSION_ID: "proc-sess" }, () => {
    const isolated = ccHost({ env: {} });
    assert.equal(getQuietLevel(isolated), 0);
    assert.equal(getSystemRoot(isolated), join(homedir(), ".oh-my-beads"));
    assert.equal(resolveStateDir("/repo/x", {}, isolated).sessionId, null);
    assert.equal(resolveStateDir("/repo/x", { session_id: "input-sess" }, isolated).sessionId, "input-sess");
  });

  // Without a host the old process.env behavior is unchanged.
  withEnv({ OMB_HOME: "/tmp/process-env-home", OMB_QUIET: "1" }, () => {
    assert.equal(getSystemRoot(), "/tmp/process-env-home");
    assert.equal(getQuietLevel(), 1);
  });
});

test("clock isolation: the injected now() drives the deadline check", async () => {
  let spawned = 0;
  const host = piHost({ now: () => 1000, spawn: () => { spawned += 1; return null; } });
  const past = await host.exec("node", ["-e", "0"], { deadline: 999 });
  assert.equal(past.timedOut, true);
  assert.equal(past.spawned, false);
  assert.equal(past.durationMs, 0);
  assert.equal(spawned, 0, "an already-passed deadline must not start a process");

  const aborted = await host.exec("node", ["-e", "0"], { signal: AbortSignal.abort() });
  assert.equal(aborted.aborted, true);
  assert.equal(aborted.spawned, false);
  assert.equal(spawned, 0, "an already-aborted signal must not start a process");
});

// --- pure builders and the CC serialization ---------------------------------

test("builders are pure and match the CC output shape", () => {
  assert.deepEqual(buildHookOutput("UserPromptSubmit", "ctx", "warn"), {
    continue: true,
    systemMessage: "warn",
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "ctx" },
  });
  assert.deepEqual(buildHookOutput("Stop"), {
    continue: true,
    hookSpecificOutput: { hookEventName: "Stop" },
  });
  assert.deepEqual(buildSimpleOutput("warn"), { continue: true, systemMessage: "warn" });
  assert.deepEqual(buildSimpleOutput(), { continue: true });
  assert.deepEqual(buildStopBlockOutput("nope"), { decision: "block", reason: "nope" });

  const original = process.stdout.write;
  let writes = 0;
  process.stdout.write = () => { writes += 1; return true; };
  try {
    buildHookOutput("Stop", "ctx", "warn");
    buildSimpleOutput("warn");
    buildStopBlockOutput("nope");
  } finally {
    process.stdout.write = original;
  }
  assert.equal(writes, 0, "the build* functions must print nothing");
});

test("printOutput writes exactly the old bytes, once, with no trailing newline", () => {
  const io = recorder();
  const host = ccHost({ io: { stdout: io.write, stderr: io.write } });
  const output = buildHookOutput("UserPromptSubmit", "ctx", "warn");
  const text = printOutput(output, host);
  assert.equal(io.chunks.length, 1);
  assert.equal(
    text,
    '{"continue":true,"systemMessage":"warn","hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"ctx"}}',
  );
  assert.equal(io.chunks[0], text);
  assert.ok(!text.endsWith("\n"));

  assert.equal(printOutput(buildSimpleOutput(), host), '{"continue":true}');
  assert.equal(printOutput(buildStopBlockOutput("nope"), host), '{"decision":"block","reason":"nope"}');
});

test("golden: a real CC wrapper run serializes exactly as before", () => {
  const helpersUrl = pathToFileURL(join(repoRoot, "scripts", "helpers.mjs")).href;
  const run = (call) => {
    const code = `import { ${call.name} } from ${JSON.stringify(helpersUrl)}; ${call.name}(${call.args.join(", ")});`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
    return r.stdout;
  };

  assert.equal(
    run({ name: "hookOutput", args: ['"UserPromptSubmit"', '"ctx"', '"warn"'] }),
    '{"continue":true,"systemMessage":"warn","hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"ctx"}}',
  );
  assert.equal(
    run({ name: "hookOutput", args: ['"Stop"'] }),
    '{"continue":true,"hookSpecificOutput":{"hookEventName":"Stop"}}',
  );
  assert.equal(run({ name: "simpleOutput", args: ['"warn"'] }), '{"continue":true,"systemMessage":"warn"}');
  assert.equal(run({ name: "stopBlockOutput", args: ['"nope"'] }), '{"decision":"block","reason":"nope"}');
});

test("the legacy wrappers return the object they printed", () => {
  // The wrappers have no host argument (the unmigrated shells call them as
  // before); the golden child-run test above pins the bytes they print. Capture
  // stdout so the test run itself stays clean.
  const original = process.stdout.write;
  const io = recorder();
  process.stdout.write = io.write;
  try {
    assert.deepEqual(hookOutput("Stop"), {
      continue: true,
      hookSpecificOutput: { hookEventName: "Stop" },
    });
    assert.deepEqual(simpleOutput("warn"), { continue: true, systemMessage: "warn" });
    assert.deepEqual(stopBlockOutput("nope"), { decision: "block", reason: "nope" });
  } finally {
    process.stdout.write = original;
  }
  assert.equal(io.chunks.length, 3);
  assert.equal(io.chunks[0], JSON.stringify({ continue: true, hookSpecificOutput: { hookEventName: "Stop" } }));
});

test("helpers.cjs mirrors the builders and the CC serialization", () => {
  assert.deepEqual(
    helpersCjs.buildHookOutput("UserPromptSubmit", "ctx", "warn"),
    buildHookOutput("UserPromptSubmit", "ctx", "warn"),
  );
  assert.deepEqual(helpersCjs.buildSimpleOutput("warn"), buildSimpleOutput("warn"));
  assert.deepEqual(helpersCjs.buildStopBlockOutput("nope"), buildStopBlockOutput("nope"));

  const io = recorder();
  const text = helpersCjs.printOutput(helpersCjs.buildHookOutput("Stop", null, "warn"), {
    io: { stdout: io.write, stderr: io.write },
  });
  assert.equal(text, '{"continue":true,"systemMessage":"warn","hookSpecificOutput":{"hookEventName":"Stop"}}');
  assert.equal(io.chunks[0], text);
  assert.equal(helpersCjs.getQuietLevel({ env: { OMB_QUIET: "2" } }), 2);
});

test("writeJsonAtomic accepts a host pid and stays synchronous", () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-host-"));
  const file = join(dir, "state.json");
  writeJsonAtomic(file, { a: 1 }, { pid: 4242 });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { a: 1 });
  assert.equal(existsSync(`${file}.4242.tmp`), false);
});

// --- transcript capability --------------------------------------------------

test("the transcript seam reads a CC JSONL head and never throws", () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-host-transcript-"));
  const file = join(dir, "session.jsonl");
  writeFileSync(file, `${JSON.stringify({ type: "user", text: "MODE: exploration" })}\n${JSON.stringify({ type: "assistant" })}\n`);

  const host = ccHost();
  const read = host.transcript.read(file);
  assert.equal(read.entries.length, 2);
  assert.equal(read.entries[0].text, "MODE: exploration");
  assert.equal(read.truncated, false);
  assert.deepEqual(readTranscript(file, host), read);
  assert.deepEqual(readTranscriptHead(file), read);

  const missing = readTranscript(join(dir, "nope.jsonl"), host);
  assert.deepEqual(missing.entries, []);
  assert.deepEqual(readTranscript(null, host).lines, []);

  // A host-provided reader wins; a throwing reader falls back to the CC head reader.
  const fake = ccHost({ transcript: { read: () => ({ path: file, lines: ["x"], entries: [{ from: "pi" }], bytes: 1, truncated: false }) } });
  assert.deepEqual(readTranscript(file, fake).entries, [{ from: "pi" }]);
  const broken = ccHost({ transcript: { read: () => { throw new Error("boom"); } } });
  assert.equal(readTranscript(file, broken).entries.length, 2);
});

// --- C6 abortable exec (pi capability) --------------------------------------

test("abortableExec: an abort kills and reaps the child before resolving", async () => {
  const controller = new AbortController();
  const started = Date.now();
  const pending = abortableExec(process.execPath, ["-e", 'process.stdout.write("ready"); setInterval(() => {}, 1000);'], {
    signal: controller.signal,
    killGraceMs: 100,
  });
  setTimeout(() => controller.abort(), 150);
  const result = await pending;
  assert.equal(result.spawned, true);
  assert.equal(result.aborted, true);
  assert.equal(result.timedOut, false);
  assert.match(result.stdout, /ready/);
  assert.ok(Date.now() - started < 5000, "the child must be killed, not awaited");
});

test("abortableExec: a deadline kills and reaps the child and reports timedOut", async () => {
  const started = Date.now();
  const result = await abortableExec(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
    deadline: Date.now() + 100,
    killGraceMs: 100,
  });
  assert.equal(result.spawned, true);
  assert.equal(result.timedOut, true);
  assert.equal(result.aborted, false);
  assert.ok(Date.now() - started < 5000, "the deadline must not wait for the child");
});

test("abortableExec: normal exit keeps the code and the captured output", async () => {
  const result = await abortableExec(process.execPath, [
    "-e",
    'process.stdout.write("hi"); process.stderr.write("err"); process.exit(3);',
  ]);
  assert.equal(result.spawned, true);
  assert.equal(result.code, 3);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "hi");
  assert.equal(result.stderr, "err");
  assert.equal(result.aborted, false);
  assert.equal(result.timedOut, false);
});

test("abortableExec: a missing binary resolves with an error, not a rejection", async () => {
  const result = await abortableExec("omb-definitely-not-a-command");
  assert.equal(result.spawned, false);
  assert.equal(result.error.code, "ENOENT");
});

test("piHost().exec uses the host's own spawn", async () => {
  const calls = [];
  const host = piHost({ spawn: (command, args) => { calls.push([command, args]); return null; } });
  const result = await host.exec("fake-binary", ["--x"]);
  assert.deepEqual(calls, [["fake-binary", ["--x"]]]);
  assert.equal(result.spawned, false);
  assert.ok(result.error instanceof Error);
});

test("processIO writes through the injected streams", () => {
  const out = recorder();
  const err = recorder();
  const io = processIO({ stdout: out, stderr: err });
  io.stdout("a");
  io.stderr("b");
  assert.deepEqual(out.chunks, ["a"]);
  assert.deepEqual(err.chunks, ["b"]);
});

// --- hooks configuration ----------------------------------------------------

test("hooks/hooks.json is unchanged", () => {
  const config = JSON.parse(readFileSync(join(repoRoot, "hooks", "hooks.json"), "utf8"));
  const pre = config.hooks.PreToolUse;
  assert.equal(pre.length, 2);
  assert.equal(pre[0].matcher, "Bash|Monitor|PowerShell|mcp__.*beads.*");
  assert.equal(pre[0].hooks.length, 1);
  assert.equal(pre[0].hooks[0].timeout, 5);
  assert.equal(pre[0].hooks[0].onFailure, "block");
  assert.match(pre[0].hooks[0].command, /scripts\/pre-tool-enforcer\.mjs/);
  assert.equal(pre[1].matcher, "Write|Edit|MultiEdit|NotebookEdit|Agent|AskUserQuestion");
  assert.equal(pre[1].hooks[0].onFailure, undefined);
  assert.match(pre[1].hooks[0].command, /scripts\/pre-tool-enforcer\.mjs/);
});
