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

/** Default CC transcript reader: a fresh object per host, so no two hosts share one by reference. */
const newCcTranscriptReader = () => ({ read: (path, opts) => readTranscriptHead(path, opts) });

/** The contract 4.1 fields. */
function contractFields(kind, defaults, overrides) {
  const env = overrides.env ?? process.env;
  // CLAUDE_CONFIG_DIR is a CC variable: it must not steer the pi config root.
  const envConfigDir = kind === "claude" ? env.CLAUDE_CONFIG_DIR : undefined;
  return {
    kind,
    env,
    pluginRoot: overrides.pluginRoot ?? env.CLAUDE_PLUGIN_ROOT ?? null,
    // P2-4: the old CC wrappers took their cwd from the payload or process.cwd(),
    // never from CLAUDE_PROJECT_DIR, so the env must not override the shell cwd.
    projectDir: overrides.projectDir ?? defaults.projectDir,
    configDir: overrides.configDir ?? envConfigDir ?? defaults.configDir,
    now: overrides.now ?? defaultNow,
    spawn: overrides.spawn ?? nodeSpawn,
    spawnSync: overrides.spawnSync ?? nodeSpawnSync,
  };
}

/** The additive fields; `exec` stays null until piHost() fills it. */
function additiveFields(kind, overrides) {
  return {
    pid: overrides.pid ?? process.pid,
    // P2-3: the home directory is a host value, so a core or a path helper never
    // calls homedir() itself and two hosts can live in one process.
    homeDir: overrides.homeDir ?? homedir(),
    io: overrides.io ?? processIO(),
    // The wall clock a child process shares with this one. `now` may be injected (a test, a skewed host); this is what
    // an absolute deadline sent to a child is expressed in.
    transportNow: overrides.transportNow ?? defaultNow,
    // P1.9: a CC host gets its own reader; a pi host has none unless one is injected
    // (readTranscript() then reports "pi host has no transcript reader").
    transcript: overrides.transcript ?? (kind === "claude" ? newCcTranscriptReader() : null),
    exec: null,
    capabilities: { abortableExec: false, ...overrides.capabilities },
  };
}

/**
 * Options for one subprocess start: the host's cwd and env are the defaults, a
 * call's own values win, and an explicit `undefined` never erases a default.
 */
function processOptions(host, options) {
  const out = { cwd: host.projectDir, env: host.env };
  if (options && typeof options === "object") {
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined) out[key] = value;
    }
  }
  return out;
}
/**
 * Build a host of either kind. Internal: ccHost()/piHost() are the public form.
 * @param {"claude"|"pi"} kind
 * @param {object} defaults — shell-specific defaults (projectDir, configDir)
 * @param {object} overrides — caller injection, wins over defaults
 */
function makeHost(kind, defaults, overrides = {}) {
  const host = { ...contractFields(kind, defaults, overrides), ...additiveFields(kind, overrides) };
  // P2-3: a probe a core starts (fence, startup, Supervisor pre-flight) inherits
  // the host's cwd and env unless it asks for its own.
  const spawn = host.spawn;
  const spawnSync = host.spawnSync;
  host.spawn = (command, args, options) => spawn(command, args, processOptions(host, options));
  host.spawnSync = (command, args, options) => spawnSync(command, args, processOptions(host, options));
  return host;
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
  host.localRoot = overrides.localRoot ?? null;
  // P1.5 / AC 5: the pi context API (`context.usage({sessionFile, localSessionId,
  // runId})` → the host's own numbers). The pi extension supplies it from
  // `ctx.getContextUsage()`; absent means "not measurable", never an estimate.
  host.context = overrides.context ?? null;
  // P2-3: the exec carries the host's cwd and env, so an injected host isolates
  // the child completely; a call's own cwd/env still wins.
  host.exec = (command, args, options = {}) =>
    abortableExec(command, args, {
      spawn: host.spawn,
      now: host.now,
      cwd: host.projectDir,
      env: host.env,
      ...options,
    });
  host.capabilities = { ...host.capabilities, abortableExec: true };
  return host;
}

/**
 * Read the head of a CC transcript (JSONL) without blocking on a missing or
 * unreadable file. The same shape serves a pi session file once a reader is
 * provided on `host.transcript`; `readTranscript()` below is the single seam.
 *
 * The 65536-byte cap and the mid-line cut are the pre-extraction CC reader's own
 * (`git show HEAD:scripts/subagent-stop.mjs`, `readSpawnMode`): 65536 bytes, then
 * `split("\n")`, then the caller scans the first five lines. The tail line is
 * therefore KEPT, `truncated` marks it as possibly partial, and a caller that
 * scans the first five lines sees exactly what the old reader saw (review round 3
 * P2). It is not dropped: a dropped line would shift nothing but lose a line the
 * old reader still offered to the JSON parse.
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
  if (host?.kind === "pi") {
    // pi never falls back to the CC head reader (review P2-2): a missing,
    // throwing or non-object reader is an empty transcript with the reason.
    const empty = (error) => ({ path: path ?? null, lines: [], entries: [], bytes: 0, truncated: false, error });
    if (typeof read !== "function") return empty("pi host has no transcript reader");
    try {
      const out = read(path, options);
      return out && typeof out === "object" ? out : empty("pi transcript reader returned no object");
    } catch (err) {
      return empty(`pi transcript reader failed: ${err?.message ?? err}`);
    }
  }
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
 * - The child runs in its own process group (POSIX), so an abort signals the
 *   whole tree: a descendant that inherited the output pipes cannot outlive the
 *   deadline. TERM escalates to KILL for the group even after the leader exited,
 *   and a cancelled call resolves only once that escalation has run (R2-P1-1).
 * - `stdin` errors (EPIPE from a child that stops reading) are captured, never
 *   thrown: they surface as `inputError` and the child is terminated, so the
 *   caller is never crashed by its own helper.
 *
 * @param {string} command
 * @param {string[]} [args]
 * @param {{
 *   cwd?: string, env?: object, signal?: AbortSignal, deadline?: number,
 *   timeoutMs?: number, input?: string, killGraceMs?: number, drainMs?: number,
 *   maxBuffer?: number, spawn?: Function, now?: () => number
 * }} [options]
 * @returns {Promise<{command: string, args: string[], spawned: boolean, code: number|null,
 *   signal: string|null, stdout: string, stderr: string, aborted: boolean,
 *   timedOut: boolean, durationMs: number, inputError?: Error, error?: Error}>}
 */
export function abortableExec(command, args = [], options = {}) {
  const {
    cwd, env, signal, deadline, timeoutMs, input,
    killGraceMs = 250, maxBuffer = 10 * 1024 * 1024, drainMs = 50,
    spawn = nodeSpawn, now = Date.now,
  } = options;

  const startedAt = now();
  let at;
  if (Number.isFinite(deadline)) at = deadline;
  else if (Number.isFinite(timeoutMs)) at = startedAt + timeoutMs;
  // A detached child is a process-group leader on POSIX; on Windows there is no
  // group to signal and `child.kill` is the only option.
  const grouped = process.platform !== "win32";

  return new Promise((resolve) => {
    let child = null;
    let settled = false;
    let spawned = false;
    let exited = false;
    let exitInfo = null;
    let inputError = null;
    let processError = null;
    let cleanupStarted = false;
    let stdout = "";
    let stderr = "";
    const outputBytes = { stdout: 0, stderr: 0 };
    const truncated = { stdout: false, stderr: false };
    let deadlineTimer = null;
    let graceTimer = null;
    let drainTimer = null;

    const clearTimers = () => {
      for (const timer of [deadlineTimer, graceTimer, drainTimer]) {
        if (timer) clearTimeout(timer);
      }
      deadlineTimer = graceTimer = drainTimer = null;
    };

    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (signal) signal.removeEventListener("abort", onAbort);
      // The child is gone or abandoned: release the pipes so the caller's event
      // loop holds nothing of this helper.
      for (const stream of [child?.stdin, child?.stdout, child?.stderr]) {
        try { stream?.destroy?.(); } catch { /* already closed */ }
      }
      resolve({
        command,
        args,
        spawned,
        code: null,
        signal: null,
        stdout,
        stderr,
        ...(truncated.stdout ? { stdoutTruncated: true } : {}),
        ...(truncated.stderr ? { stderrTruncated: true } : {}),
        aborted: false,
        timedOut: false,
        durationMs: now() - startedAt,
        ...(inputError ? { inputError } : {}),
        ...extra,
      });
    };

    // Signal the whole group when there is one (its leader may already be gone),
    // else the direct child.
    const signalTree = (sig) => {
      const pid = child?.pid;
      if (grouped && typeof pid === "number" && pid > 0) {
        try { process.kill(-pid, sig); return; } catch { /* fall through to the child */ }
      }
      try { child?.kill(sig); } catch { /* already gone */ }
    };

    const terminate = () => {
      if (!child || settled || cleanupStarted) return;
      cleanupStarted = true;
      signalTree("SIGTERM");
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (settled) return;
        signalTree("SIGKILL");
        groupCleanupDone = true;
        if (exited) scheduleDrain();
      }, killGraceMs);
      // Ref'd on purpose: after an abort this timer is what lets the call settle, so
      // the helper keeps the loop alive for its own cleanup (at most killGraceMs)
      // instead of leaving the caller's await unsettled.
    };

    // R2-P1-1: a cancelled call is not finished when its leader is reaped. The
    // group is still being torn down (TERM now, KILL after `killGraceMs`) and a
    // descendant can outlive the leader, so the promise waits for the escalation
    // it started. This is the only cancellation path, and it refuses until
    // `groupCleanupDone` says the group has had both signals.
    const settleFromExit = () => {
      if (settled) return;
      if (!abortedBy && at !== undefined && now() >= at) {
        abortedBy = "deadline";
        terminate();
      }
      if (cleanupStarted && !groupCleanupDone) return;
      finish({
        ...(processError ? { error: processError } : {}),
        code: exitInfo?.code ?? null,
        signal: exitInfo?.signal ?? null,
        aborted: abortedBy === "signal",
        timedOut: abortedBy === "deadline",
      });
    };

    // `exit` is the reap; after an abort, settle shortly after it once the pipes
    // have had `drainMs` to close, so a descendant that still holds them cannot
    // keep the caller waiting for ever.
    const scheduleDrain = () => {
      if (settled || drainTimer) return;
      drainTimer = setTimeout(() => { drainTimer = null; if (!settled) settleFromExit(); }, drainMs);
      // Ref'd for the same reason as the grace timer: this settle must not be
      // abandoned when the leader's pipes are already closed.
    };

    let abortedBy = null; // "signal" | "deadline"
    let groupCleanupDone = false;
    function onAbort() {
      if (settled) return;
      abortedBy = abortedBy ?? "signal";
      terminate();
    }

    // Already aborted / already past its deadline: never start the process.
    if (signal?.aborted) return finish({ aborted: true });
    if (at !== undefined && now() >= at) return finish({ timedOut: true });

    try {
      child = spawn(command, args, {
        cwd,
        env,
        detached: grouped,
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch (err) {
      return finish({ error: err });
    }
    if (!child || typeof child.on !== "function") {
      return finish({ error: new Error(`spawn() did not return a child process for ${command}`), spawned: false });
    }

    const append = (which) => (chunk) => {
      if (truncated[which]) return;
      const text = String(chunk);
      outputBytes[which] += Buffer.byteLength(text);
      if (outputBytes[which] > maxBuffer) { truncated[which] = true; return; }
      if (which === "stdout") stdout += text;
      else stderr += text;
    };
    child.stdout?.setEncoding?.("utf8");
    child.stderr?.setEncoding?.("utf8");
    child.stdout?.on("data", append("stdout"));
    child.stderr?.on("data", append("stderr"));

    // P1-2: an EPIPE here is a stream error, not a ChildProcess error, so it
    // needs its own listener or it takes the caller down. The final exit outcome
    // is preserved; a child that is still running after refusing its input is
    // terminated so the call cannot hang.
    if (input !== undefined && child.stdin) {
      child.stdin.on("error", (err) => {
        inputError = inputError ?? err;
        if (settled || exited) return;
        terminate();
      });
      try { child.stdin.end(input); } catch (err) { inputError = inputError ?? err; terminate(); }
    }

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    if (at !== undefined) {
      // setTimeout overflows above 2^31-1 ms and would fire at once.
      const delay = Math.min(Math.max(0, at - now()), 2147483647);
      deadlineTimer = setTimeout(() => {
        if (settled) return;
        abortedBy = abortedBy ?? "deadline";
        terminate();
      }, delay);
      if (typeof deadlineTimer.unref === "function") deadlineTimer.unref();
    }

    child.on("spawn", () => { spawned = true; });
    // An ENOENT/EACCES from the spawn itself never ran a process; an error after
    // the `spawn` event is a post-spawn error and keeps `spawned: true`.
    child.on("error", (err) => {
      if (settled) return;
      if (!spawned && !child.pid) {
        finish({ error: err, aborted: abortedBy === "signal", timedOut: abortedBy === "deadline" });
        return;
      }
      spawned = true;
      processError ??= err;
      terminate();
    });
    // `exit` is the reap: after an abort, settle shortly after it even when a
    // descendant still holds the output pipes (the mention in the contract is
    // "kill and reap before result", not "wait for every pipe holder") — but only
    // once the escalation has signalled the whole group (R2-P1-1).
    child.on("exit", (code, sig) => {
      exited = true;
      exitInfo = { code, signal: sig };
      spawned = true;
      if (!settled && cleanupStarted) scheduleDrain();
    });
    // `close` fires after the process is reaped and its stdio drained.
    child.on("close", (code, sig) => {
      exited = true;
      exitInfo = { code, signal: sig };
      spawned = true;
      settleFromExit();
    });
  });
}
