/**
 * oh-my-beads core — the host contract (pi port, P1.1).
 *
 * A core module (scripts/core/<hook>.mjs) never reads the process directly: it
 * receives a `host` as its second argument. The CC shell (scripts/<hook>.mjs)
 * passes ccHost(); the pi shell (P2) passes piHost(). Everything the old scripts
 * took from `process` moves behind this object:
 *
 *   kind         "claude" | "pi"                    — which shell is running
 *   env          object                             — replaces process.env
 *   pluginRoot   string|null                        — replaces CLAUDE_PLUGIN_ROOT
 *   projectDir   string                             — replaces CLAUDE_PROJECT_DIR / process.cwd()
 *   configDir    string                             — ~/.claude or ~/.pi/agent
 *   now()        number                             — replaces Date.now()
 *   spawn        function                           — child_process.spawn (supervisor, fence probe)
 *   spawnSync    function                           — child_process.spawnSync (fence probe)
 *
 * Those eight are the minimum of contract 4.1 in `.oh-my-beads/plans/pi-port.md`
 * and are the only ones a core module may assume. The rest is additive, and each
 * field is optional by construction (`host.io`, `host.transcript`, `host.pid`,
 * `host.exec`, `host.capabilities`):
 *
 *   pid          number                  — replaces process.pid (atomic temp names)
 *   io           {stdout(chunk), stderr(chunk)} — replaces process.stdout/stderr
 *   transcript   {read(path, opts)}      — replaces reading a CC/pi session file
 *   exec         function|null           — C6 abortable exec; pi only
 *   capabilities {abortableExec: bool}   — what the shell can actually do
 *
 * Why `exec` is a pi capability and null on a CC host (C6, CONTRACTS.md): a CC
 * hook is one short serialized process per event and its helpers are sync
 * (readJson, writeJsonAtomic, hookOutput). An async, cancellable child in a CC
 * hook would change the wrapper's ordering and its serialization, which the 760
 * tests pin. pi needs the opposite: guard and MCP calls must be killable and
 * reaped on an abort or an absolute deadline. So the abortable exec lives on the
 * host, ccHost() leaves it null, and nothing in the CC import graph can reach it
 * by accident.
 *
 * Two properties are load-bearing and pinned by test/pi/host.test.mjs:
 *   1. Explicit host isolation — with a host passed in, no core module reads
 *      process.env / process.cwd() / Date.now(). A missing OMB_HOME in the
 *      injected env means the default, never the caller's process.env.
 *   2. Abort and deadline propagation — abortableExec kills AND reaps the child
 *      before it resolves, and it never spawns at all for an already-aborted
 *      signal or an already-passed deadline.
 *
 * This module imports only node builtins, so it can be imported from the core,
 * from a CC wrapper and from a pi extension without a cycle. helpers.mjs and
 * state-tools/resolve-state-dir.mjs take the same object structurally (no import)
 * and keep their old signature when it is omitted.
 */

import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The contract 4.1 fields every host must have. */
export const HOST_CONTRACT_FIELDS = Object.freeze([
  "kind",
  "env",
  "pluginRoot",
  "projectDir",
  "configDir",
  "now",
  "spawn",
  "spawnSync",
]);

/** Default head read for a transcript (a CC `.jsonl` or a pi session file). */
const TRANSCRIPT_HEAD_BYTES = 65536;

/**
 * Process IO as the cores need it: two write functions, nothing else.
 *
 * `streams` is for tests; the default is the real process. The wrapper keeps
 * calling these synchronously, so the old write order is unchanged.
 * @param {{stdout?: {write: Function}, stderr?: {write: Function}}} [streams]
 */
export function processIO(streams = {}) {
  const out = streams.stdout ?? process.stdout;
  const err = streams.stderr ?? process.stderr;
  return {
    stdout: (chunk) => out.write(chunk),
    stderr: (chunk) => err.write(chunk),
  };
}

/** Default clock: Date.now, behind the host so a test can freeze it. */
const defaultNow = () => Date.now();

/** Default transcript reader: the CC JSONL head reader below. */
const ccTranscriptReader = { read: (path, opts) => readTranscriptHead(path, opts) };

/** The contract 4.1 fields. */
function contractFields(kind, defaults, overrides) {
  const env = overrides.env ?? process.env;
  // CLAUDE_CONFIG_DIR is a CC variable: it must not steer the pi config root.
  const envConfigDir = kind === "claude" ? env.CLAUDE_CONFIG_DIR : undefined;
  return {
    kind,
    env,
    pluginRoot: overrides.pluginRoot ?? env.CLAUDE_PLUGIN_ROOT ?? null,
    projectDir: overrides.projectDir ?? env.CLAUDE_PROJECT_DIR ?? defaults.projectDir,
    configDir: overrides.configDir ?? envConfigDir ?? defaults.configDir,
    now: overrides.now ?? defaultNow,
    spawn: overrides.spawn ?? nodeSpawn,
    spawnSync: overrides.spawnSync ?? nodeSpawnSync,
  };
}

/** The additive fields; `exec` stays null until piHost() fills it. */
function additiveFields(overrides) {
  return {
    pid: overrides.pid ?? process.pid,
    io: overrides.io ?? processIO(),
    transcript: overrides.transcript ?? ccTranscriptReader,
    exec: null,
    capabilities: { abortableExec: false, ...overrides.capabilities },
  };
}

/**
 * Build a host of either kind. Internal: ccHost()/piHost() are the public form.
 * @param {"claude"|"pi"} kind
 * @param {object} defaults — shell-specific defaults (projectDir, configDir)
 * @param {object} overrides — caller injection, wins over defaults
 */
function makeHost(kind, defaults, overrides = {}) {
  return { ...contractFields(kind, defaults, overrides), ...additiveFields(overrides) };
}

/**
 * The CC host: process.env, CLAUDE_PLUGIN_ROOT, CLAUDE_PROJECT_DIR / cwd,
 * ~/.claude, Date.now, the real spawn/spawnSync, the real process IO and a
 * synchronous transcript head reader. No abortable exec (see the header note).
 * @param {object} [overrides] — any field, for tests and for the pi shell
 */
export function ccHost(overrides = {}) {
  return makeHost("claude", {
    projectDir: process.cwd(),
    configDir: join(homedir(), ".claude"),
  }, overrides);
}

/**
 * The pi host: same shape, plus the C6 abortable exec bound to this host's
 * spawn/clock, so a fake spawn or a frozen clock in a test covers the exec too.
 * @param {object} [overrides]
 */
export function piHost(overrides = {}) {
  const host = makeHost("pi", {
    projectDir: process.cwd(),
    configDir: join(homedir(), ".pi", "agent"),
  }, overrides);
  host.exec = (command, args, options = {}) =>
    abortableExec(command, args, { spawn: host.spawn, now: host.now, ...options });
  host.capabilities = { ...host.capabilities, abortableExec: true };
  return host;
}

/**
 * Read the head of a CC transcript (JSONL) without blocking on a missing or
 * unreadable file. The same shape serves a pi session file once a reader is
 * provided on `host.transcript`; `readTranscript()` below is the single seam.
 *
 * @param {string|null} path
 * @param {{maxBytes?: number}} [options]
 * @returns {{path: string|null, lines: string[], entries: object[], bytes: number, truncated: boolean}}
 */
export function readTranscriptHead(path, options = {}) {
  const maxBytes = options.maxBytes ?? TRANSCRIPT_HEAD_BYTES;
  const result = { path: path ?? null, lines: [], entries: [], bytes: 0, truncated: false };
  if (!path) return result;
  let fd;
  try {
    if (!existsSync(path)) return result;
    fd = openSync(path, "r");
    const buf = Buffer.alloc(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    result.bytes = n;
    result.truncated = n >= maxBytes;
    result.lines = buf.toString("utf8", 0, n).split("\n");
    // A truncated read can end mid-line: that tail is not an entry.
    if (result.truncated) result.lines.pop();
    for (const line of result.lines) {
      if (!line) continue;
      try { result.entries.push(JSON.parse(line)); } catch { /* not JSON: keep the raw line */ }
    }
  } catch { /* unreadable transcript: empty, never throws */ }
  finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } } }
  return result;
}

/**
 * The single transcript seam: the host's reader when it has one, the CC head
 * reader otherwise. Never throws — a hook must not fail on a bad transcript.
 * @param {string|null} path
 * @param {object} [host]
 * @param {object} [options]
 */
export function readTranscript(path, host, options = {}) {
  const read = host?.transcript?.read;
  if (typeof read === "function") {
    try {
      const out = read(path, options);
      if (out && typeof out === "object") return out;
    } catch { /* fall through to the CC reader */ }
  }
  return readTranscriptHead(path, options);
}

/**
 * C6 abortable exec (pi capability). Kills and REAPS the child before resolving:
 * a timeout is reported only after `close`, never on a `Promise.race` alone.
 *
 * - `signal`: an AbortSignal. Abort ⇒ SIGTERM, SIGKILL after `killGraceMs`.
 * - `deadline`: an absolute epoch-ms deadline, compared with the injected
 *   `now()`, so a frozen clock in a test controls it.
 * - An aborted signal or a passed deadline before the spawn resolves with
 *   `spawned: false` — no process is started at all.
 *
 * @param {string} command
 * @param {string[]} [args]
 * @param {{
 *   cwd?: string, env?: object, signal?: AbortSignal, deadline?: number,
 *   timeoutMs?: number, input?: string, killGraceMs?: number,
 *   maxBuffer?: number, spawn?: Function, now?: () => number
 * }} [options]
 * @returns {Promise<{command: string, args: string[], spawned: boolean, code: number|null,
 *   signal: string|null, stdout: string, stderr: string, aborted: boolean,
 *   timedOut: boolean, durationMs: number, error?: Error}>}
 */
export function abortableExec(command, args = [], options = {}) {
  const {
    cwd, env, signal, deadline, timeoutMs, input,
    killGraceMs = 250, maxBuffer = 10 * 1024 * 1024,
    spawn = nodeSpawn, now = Date.now,
  } = options;

  const at = Number.isFinite(deadline)
    ? deadline
    : (Number.isFinite(timeoutMs) ? now() + timeoutMs : undefined);
  const startedAt = now();

  return new Promise((resolve) => {
    let child = null;
    let settled = false;
    let stdout = "";
    let stderr = "";
    let deadlineTimer = null;
    let graceTimer = null;

    const finish = (extra) => {
      if (settled) return;
      settled = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve({
        command,
        args,
        spawned: child !== null,
        code: null,
        signal: null,
        stdout,
        stderr,
        aborted: false,
        timedOut: false,
        durationMs: now() - startedAt,
        ...extra,
      });
    };

    const kill = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
      graceTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
      }, killGraceMs);
      if (typeof graceTimer.unref === "function") graceTimer.unref();
    };

    let abortedBy = null; // "signal" | "deadline"
    function onAbort() {
      if (settled) return;
      abortedBy = abortedBy ?? "signal";
      kill();
    }

    // Already aborted / already past its deadline: never start the process.
    if (signal?.aborted) return finish({ aborted: true });
    if (at !== undefined && now() >= at) return finish({ timedOut: true });

    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch (err) {
      return finish({ error: err });
    }
    if (!child || typeof child.on !== "function") {
      return finish({ error: new Error(`spawn() did not return a child process for ${command}`), spawned: false });
    }

    const append = (which) => (chunk) => {
      const text = String(chunk);
      if (which === "stdout") { if (stdout.length < maxBuffer) stdout += text; }
      else if (stderr.length < maxBuffer) stderr += text;
    };
    child.stdout?.on("data", append("stdout"));
    child.stderr?.on("data", append("stderr"));

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    if (at !== undefined) {
      deadlineTimer = setTimeout(() => {
        if (settled) return;
        abortedBy = abortedBy ?? "deadline";
        kill();
      }, Math.max(0, at - now()));
      if (typeof deadlineTimer.unref === "function") deadlineTimer.unref();
    }
    if (input !== undefined && child.stdin) {
      child.stdin.end(input);
    }

    // A spawn() that fails this way (ENOENT, EACCES) never ran a process.
    child.on("error", (err) => finish({
      error: err,
      spawned: false,
      aborted: abortedBy === "signal",
      timedOut: abortedBy === "deadline",
    }));
    // `close` fires after the process is reaped and its stdio drained.
    child.on("close", (code, sig) => finish({
      code,
      signal: sig,
      aborted: abortedBy === "signal",
      timedOut: abortedBy === "deadline",
    }));
  });
}
