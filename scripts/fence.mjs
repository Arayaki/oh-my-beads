#!/usr/bin/env node

/**
 * oh-my-beads fence: the opt-in OS boundary for a Peer's Bash (`enforce.fence: "on"`).
 *
 * The enforcer rewrites a Peer's Bash/Monitor command (PreToolUse `updatedInput`) so that it runs inside
 * `scripts/beads-fence.py`, which denies writes under `<cwd>/.beads` (and any `.beads` above it), the OMB system root (config
 * included), the plugin, `~/.claude`, `.mcp.json` and `.claude/settings*.json`, whatever the spelling of the command. PostToolUse sees the rewritten command, so `unwrapFence` restores it.
 *
 * Exports:
 *   fenceTargets(cwd, host?)   — directories the fence keeps read-only.
 *   realpathTargets(targets, opts?) — the same list with symlinks and aliases resolved (C5).
 *   probeFence(targets, host?) — { ok, backend, reason }: can a fence start here? (runs the helper once)
 *   probeFenceAsync(targets, opts?) — the same probe as a cancellable promise (C6: host.exec).
 *   fenceArgv(targets, backend) — the helper's argv, for a shell that spawns argv directly (C5).
 *   wrapFence(cmd, targets, backend, host?) — the command line that runs `cmd` inside the fence.
 *   unwrapFence(cmd)          — the original command, or `cmd` unchanged when it is not a fence form.
 *   checkFence(cwd?, host?)   — the doctor check: runs the fence once, see below.
 *
 * `host` is the optional core host (scripts/core/host.mjs): `env` replaces process.env,
 * `spawnSync`/`spawn` replace the real ones, `now` replaces Date.now and `realpath`
 * replaces realpathSync. Without a host the module behaves exactly as before; nothing
 * here knows about pi.
 *
 * CLI: `node fence.mjs --check [cwd]` prints one JSON line (doctor omb, Step A13):
 *   {"fence":"on|off|unavailable","config":"on|off","backend":"bwrap|landlock|none","write_denied":bool,"write_ok":bool,"br_list":"ok|failed|skipped","reason":"..."}
 *   on = enabled and working; off = available but not enabled; unavailable = no fence can start, or the self-test failed.
 */

import { join, dirname, resolve, sep, basename } from "path";
import { existsSync, mkdtempSync, mkdirSync, rmSync, readdirSync, realpathSync, readFileSync, writeFileSync, renameSync } from "fs";
import { tmpdir, homedir } from "os";
import { spawnSync } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";
import { getProjectStateRoot, getSystemRoot } from "./state-tools/resolve-state-dir.mjs";
import { getEnforceConfig } from "./config.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FENCE_SCRIPT = join(HERE, "beads-fence.py");
const PYTHON = "python3";

/** The inert defaults: no host means process.env, the real spawnSync and realpathSync. */
const envOf = (host) => host?.env ?? process.env;
const spawnSyncOf = (host) => host?.spawnSync ?? spawnSync;
const pythonOf = (host) => envOf(host).OMB_FENCE_PYTHON || PYTHON;

/** POSIX single-quote: wrap in '...', each ' becomes '\''. */
export function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * Paths a fence keeps read-only: `<cwd>/.beads`, every existing `.beads` above cwd (`br` walks up to find one), `$BEADS_DIR`,
 * and what the hooks read on every call, so a Peer cannot switch the fence off or rewrite the guard:
 * all of the OMB system root (`getSystemRoot()`: `config.json` holds `enforce.fence`), the plugin (`CLAUDE_PLUGIN_ROOT`),
 * `~/.claude` (and `$CLAUDE_CONFIG_DIR`), `<cwd>/.mcp.json` and `<cwd>/.claude/settings*.json` (also under `$CLAUDE_PROJECT_DIR`). A root that holds cwd is skipped (`--plugin-dir <this repo>`).
 * A path that does not exist yet is listed too: Landlock then refuses to create it; bwrap cannot bind a missing path and skips it.
 * @param {string} cwd
 * @param {object} [host] — Core host. Its `env` is the only env read, and its `realpath`
 *   (when given) canonicalizes every target the way C5's protected-paths does. A plain CC
 *   call passes no host and keeps the raw `resolve()` spellings the existing rows expect.
 */
export function fenceTargets(cwd, host) {
  const env = envOf(host);
  const realpath = typeof host?.realpath === "function" ? host.realpath : null;
  const add = (p) => {
    if (!p) return;
    out.add(realpath ? canonicalPath(p, realpath) : resolve(p));
  };
  const out = new Set();
  add(join(cwd, ".beads"));
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const b = join(d, ".beads");
    if (existsSync(b)) add(b);
    if (dirname(d) === d) break;
  }
  if (env.BEADS_DIR) add(resolve(cwd, env.BEADS_DIR));
  add(getProjectStateRoot(cwd, host));
  const here = resolve(cwd);
  const home = host?.homeDir ?? homedir();
  const hostRoots = host?.kind === "pi"
    ? [host.pluginRoot, host.configDir]
    : [env.CLAUDE_PLUGIN_ROOT, join(home, ".claude"), env.CLAUDE_CONFIG_DIR];
  for (const r of [getSystemRoot(host), ...hostRoots]) {
    if (!r) continue;
    const root = resolve(r);
    if (here !== root && !here.startsWith(root + sep)) add(root);
  }
  // the project the settings belong to: cwd, and CLAUDE_PROJECT_DIR when it is another directory (the hook reads the project rules from there)
  for (const dir of new Set([cwd, env.CLAUDE_PROJECT_DIR].filter(Boolean))) {
    add(join(dir, ".mcp.json"));
    const claudeDir = join(dir, ".claude");
    const settings = new Set(["settings.json", "settings.local.json"]);
    try { for (const f of readdirSync(claudeDir)) if (/^settings.*\.json$/i.test(f)) settings.add(f); } catch { /* no .claude dir */ }
    for (const f of settings) add(join(claudeDir, f));
  }
  return [...out];
}

/**
 * Canonical form of one path, symlinks and aliases resolved the way C5's
 * protected-paths does: a path that does not exist yet resolves through its
 * nearest existing ancestor, so `..` and a symlinked middle segment cannot be
 * used to spell a protected path differently. A realpath that throws keeps the
 * `resolve()` spelling: the fence must never be given a shorter list.
 * @param {string} p
 * @param {(p: string) => string} realpath
 */
export function canonicalPath(p, realpath) {
  const start = resolve(p);
  const tail = [];
  for (let d = start; ; d = dirname(d)) {
    try { return join(realpath(d), ...[...tail].reverse()); } catch { /* not there yet: climb */ }
    if (dirname(d) === d) break;
    tail.push(basename(d));
  }
  return start;
}

/**
 * C5: the pi extension resolves aliases and symlinks itself and hands the core
 * a canonical list. This is the core half of that — the same targets, resolved
 * through `opts.realpath` (default realpathSync), de-duplicated.
 * @param {string[]} targets
 * @param {{realpath?: (p: string) => string}} [opts]
 * @returns {string[]}
 */
export function realpathTargets(targets, opts = {}) {
  const realpath = typeof opts.realpath === "function" ? opts.realpath : realpathSync;
  const out = new Set();
  for (const t of targets || []) if (typeof t === "string" && t) out.add(canonicalPath(t, realpath));
  return [...out];
}

const denyArgs = (targets) => targets.map((t) => `--deny ${shq(t)}`).join(" ");

/**
 * The helper's argv for a fence around `command`. `wrapFence` turns this into a
 * shell line for CC; a host that spawns argv directly (pi, C5) uses it as it is,
 * so fencing is never a rewrite handed to an uncontrolled shell.
 * @param {string} command
 * @param {string[]} targets
 * @param {string} backend
 */
export function fenceArgv(command, targets, backend) {
  return [
    "-W", "ignore", FENCE_SCRIPT, "--backend", backend,
    ...(targets || []).flatMap((t) => ["--deny", t]),
    "--", "bash", "-c", command,
  ];
}

/** The probe argv: the same helper, one self-test, no command. */
const probeArgv = (targets) => ["-W", "ignore", FENCE_SCRIPT, "--probe", ...(targets || []).flatMap((t) => ["--deny", t])];

export const PROBE_CACHE_TTL_MS = 30_000;
const PROBE_TIMEOUT_MS = 2_000;

function probeCacheKey(py, env, targets) {
  return JSON.stringify([py, env.PATH || "", ...[...(targets || [])].sort()]);
}

function probeCachePath(host, env) {
  const hasCustomSpawn = typeof host?.spawnSync === "function" && host.spawnSync !== spawnSync;
  const hasExplicitRoot = Boolean(env.OMB_HOME || host?.homeDir);
  if (hasCustomSpawn && !hasExplicitRoot) return null;
  return join(getSystemRoot(host), "fence-probe-cache.json");
}

function readProbeCache(cachePath) {
  if (!cachePath) return {};
  try {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8"));
    return parsed && typeof parsed.entries === "object" && parsed.entries && !Array.isArray(parsed.entries)
      ? parsed.entries
      : {};
  } catch {
    return {};
  }
}

function writeProbeCache(cachePath, entries, nowMs, pid) {
  if (!cachePath) return;
  try {
    const dir = dirname(cachePath);
    if (!existsSync(dir)) return;
    const live = {};
    let count = 0;
    for (const [k, v] of Object.entries(entries)) {
      if (count >= 16) break;
      if (v && typeof v.backend === "string" && typeof v.expiresAt === "number" && nowMs < v.expiresAt) {
        live[k] = { backend: v.backend, expiresAt: v.expiresAt };
        count++;
      }
    }
    const tmp = `${cachePath}.${pid}.${nowMs}.tmp`;
    writeFileSync(tmp, JSON.stringify({ entries: live }), "utf8");
    renameSync(tmp, cachePath);
  } catch { /* non-fatal: cache write failure never blocks fencing */ }
}

/**
 * Run the helper's probe once (cached on disk under OMB_HOME for 30s per interpreter/PATH/targets).
 * `backend` is "bwrap" or "landlock" when ok. Failed probes are never cached.
 * @param {string[]} targets
 * @param {object} [host] — its `spawnSync` runs the probe, `now` supplies the clock, and `env` holds OMB_FENCE_PYTHON.
 */
export function probeFence(targets, host) {
  const env = envOf(host);
  const py = pythonOf(host);
  const spawner = spawnSyncOf(host);
  const now = typeof host?.now === "function" ? host.now : Date.now;
  const key = probeCacheKey(py, env, targets);
  const cachePath = probeCachePath(host, env);
  const ts = now();
  const entries = readProbeCache(cachePath);
  const cached = entries[key];
  if (cached && (cached.backend === "bwrap" || cached.backend === "landlock") && ts < cached.expiresAt) {
    return { ok: true, backend: cached.backend, reason: "" };
  }
  const r = spawner(py, probeArgv(targets), { encoding: "utf8", timeout: PROBE_TIMEOUT_MS });
  if (r?.error) return { ok: false, backend: "none", reason: `cannot run ${py}: ${r.error.code || r.error.message}` };
  const backend = String(r?.stdout || "").trim();
  if (r?.status === 0 && (backend === "bwrap" || backend === "landlock")) {
    const doneAt = now();
    entries[key] = { backend, expiresAt: doneAt + PROBE_CACHE_TTL_MS };
    writeProbeCache(cachePath, entries, doneAt, host?.pid ?? process.pid);
    return { ok: true, backend, reason: "" };
  }
  return { ok: false, backend: "none", reason: "no working bwrap and no Landlock on this host" };
}

/**
 * C6: the same probe as a cancellable promise, through the host's abortable exec
 * (`host.exec` from piHost(), or `host.spawn` + `host.now`). A peer's dispatch can
 * be cancelled, and the probe dies and is reaped with it instead of holding a
 * synchronous 3 s slot. A host without either capability falls back to the sync
 * probe, so a CC shell is unchanged.
 * @param {string[]} targets
 * @param {{host?: object, signal?: AbortSignal, deadline?: number, timeoutMs?: number}} [opts]
 * @returns {Promise<{ok: boolean, backend: string, reason: string}>}
 */
export async function probeFenceAsync(targets, opts = {}) {
  const { host, signal, deadline, timeoutMs = 3000 } = opts;
  const exec = typeof host?.exec === "function" ? host.exec : null;
  if (!exec) return probeFence(targets, host);
  const py = pythonOf(host);
  const r = await exec(py, probeArgv(targets), { signal, deadline, timeoutMs });
  if (r?.error) return { ok: false, backend: "none", reason: `cannot run ${py}: ${r.error.code || r.error.message}` };
  if (r?.timedOut) return { ok: false, backend: "none", reason: "probe timed out" };
  if (r?.aborted) return { ok: false, backend: "none", reason: "probe cancelled" };
  const backend = String(r?.stdout || "").trim();
  if (r?.code === 0 && (backend === "bwrap" || backend === "landlock")) return { ok: true, backend, reason: "" };
  return { ok: false, backend: "none", reason: "no working bwrap and no Landlock on this host" };
}

/** `python3 -W ignore '<fence>' --backend B --deny 'D'... -- bash -c '<cmd>'` */
export function wrapFence(command, targets, backend, host) {
  const py = pythonOf(host);
  return `${py} -W ignore ${shq(FENCE_SCRIPT)} --backend ${backend} ${denyArgs(targets)} -- bash -c ${shq(command)}`;
}

const Q = `'(?:[^']|'\\\\'')*'`; // one shq() string
const UNWRAP_RE = new RegExp(`^\\S+ -W ignore '(?:[^']|'\\\\'')*beads-fence\\.py' --backend (?:bwrap|landlock)(?: --deny ${Q})* -- bash -c (${Q})$`, "s");

/** The original command of a fence form, else the input. */
export function unwrapFence(command) {
  if (typeof command !== "string") return command;
  const m = UNWRAP_RE.exec(command);
  if (!m) return command;
  return m[1].slice(1, -1).replace(/'\\''/g, "'");
}

const run = (cmd, cwd, env, host) => spawnSyncOf(host)("bash", ["-c", cmd], { cwd, encoding: "utf8", timeout: 10000, env: { ...envOf(host), ...env } });

/**
 * Run the fence once in a scratch project: a write under `.beads` must be denied, a write elsewhere must work.
 * @param {string} [cwd]
 * @param {object} [host] — its `env` holds OMB_HOME (the config read here), and its
 *   `spawnSync` runs the self-test instead of the real one.
 */
export function checkFence(cwd = process.cwd(), host) {
  const config = getEnforceConfig(host).fence;
  const out = { fence: "unavailable", config, backend: "none", write_denied: false, write_ok: false, br_list: "skipped", reason: "" };
  const scratch = mkdtempSync(join(tmpdir(), "omb-fence-"));
  try {
    mkdirSync(join(scratch, ".beads"));
    mkdirSync(join(scratch, "src"));
    const targets = [join(scratch, ".beads")];
    const p = probeFence(targets, host);
    out.backend = p.backend;
    if (!p.ok) { out.reason = p.reason; return out; }
    const fenced = (c) => run(wrapFence(c, targets, p.backend, host), scratch, {}, host);
    out.write_denied = fenced("touch .beads/x").status !== 0 && !existsSync(join(scratch, ".beads", "x"));
    out.write_ok = fenced("echo ok > src/x").status === 0 && existsSync(join(scratch, "src", "x"));
    if (!out.write_denied || !out.write_ok) { out.reason = "fence self-test failed"; return out; }
    if (existsSync(join(cwd, ".beads")) && run("command -v br", cwd, {}, host).status === 0) {
      const t = fenceTargets(cwd, host);
      out.br_list = run(wrapFence("br list", t, p.backend, host), cwd, {}, host).status === 0 ? "ok" : "failed";
    }
    out.fence = config === "on" ? "on" : "off";
    return out;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === "--check") {
  process.stdout.write(JSON.stringify(checkFence(process.argv[3] || process.cwd())) + "\n");
}
