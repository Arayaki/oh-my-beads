#!/usr/bin/env node

/**
 * oh-my-beads fence: the opt-in OS boundary for a Peer's Bash (`enforce.fence: "on"`).
 *
 * The enforcer rewrites a Peer's Bash/Monitor command (PreToolUse `updatedInput`) so that it runs inside
 * `scripts/beads-fence.py`, which denies writes under `<cwd>/.beads` (and any `.beads` above it), the OMB system root (config
 * included), the plugin, `~/.claude`, `.mcp.json` and `.claude/settings*.json`, whatever the spelling of the command. PostToolUse sees the rewritten command, so `unwrapFence` restores it.
 *
 * Exports:
 *   fenceTargets(cwd)         — directories the fence keeps read-only.
 *   probeFence(targets)       — { ok, backend, reason }: can a fence start here? (runs the helper once)
 *   wrapFence(cmd, targets, backend) — the command line that runs `cmd` inside the fence.
 *   unwrapFence(cmd)          — the original command, or `cmd` unchanged when it is not a fence form.
 *   checkFence(cwd)           — the doctor check: runs the fence once, see below.
 *
 * CLI: `node fence.mjs --check [cwd]` prints one JSON line (doctor omb, Step A13):
 *   {"fence":"on|off|unavailable","config":"on|off","backend":"bwrap|landlock|none","write_denied":bool,"write_ok":bool,"br_list":"ok|failed|skipped","reason":"..."}
 *   on = enabled and working; off = available but not enabled; unavailable = no fence can start, or the self-test failed.
 */

import { join, dirname, resolve, sep } from "path";
import { existsSync, mkdtempSync, mkdirSync, rmSync, readdirSync } from "fs";
import { tmpdir, homedir } from "os";
import { spawnSync } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";
import { getProjectStateRoot, getSystemRoot } from "./state-tools/resolve-state-dir.mjs";
import { getEnforceConfig } from "./config.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FENCE_SCRIPT = join(HERE, "beads-fence.py");
const PYTHON = "python3";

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
 */
export function fenceTargets(cwd) {
  const out = new Set([join(cwd, ".beads")]);
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const b = join(d, ".beads");
    if (existsSync(b)) out.add(b);
    if (dirname(d) === d) break;
  }
  if (process.env.BEADS_DIR) out.add(resolve(cwd, process.env.BEADS_DIR));
  out.add(getProjectStateRoot(cwd));
  const here = resolve(cwd);
  for (const r of [getSystemRoot(), process.env.CLAUDE_PLUGIN_ROOT, join(homedir(), ".claude"), process.env.CLAUDE_CONFIG_DIR]) {
    if (!r) continue;
    const root = resolve(r);
    if (here !== root && !here.startsWith(root + sep)) out.add(root);
  }
  // the project the settings belong to: cwd, and CLAUDE_PROJECT_DIR when it is another directory (the hook reads the project rules from there)
  for (const dir of new Set([cwd, process.env.CLAUDE_PROJECT_DIR].filter(Boolean))) {
    out.add(join(dir, ".mcp.json"));
    const claudeDir = join(dir, ".claude");
    const settings = new Set(["settings.json", "settings.local.json"]);
    try { for (const f of readdirSync(claudeDir)) if (/^settings.*\.json$/i.test(f)) settings.add(f); } catch { /* no .claude dir */ }
    for (const f of settings) out.add(join(claudeDir, f));
  }
  return [...out];
}

const denyArgs = (targets) => targets.map((t) => `--deny ${shq(t)}`).join(" ");

/** Run the helper's probe once. `backend` is "bwrap" or "landlock" when ok. */
export function probeFence(targets) {
  const py = process.env.OMB_FENCE_PYTHON || PYTHON;
  const args = ["-W", "ignore", FENCE_SCRIPT, "--probe", ...targets.flatMap((t) => ["--deny", t])];
  const r = spawnSync(py, args, { encoding: "utf8", timeout: 3000 });
  if (r.error) return { ok: false, backend: "none", reason: `cannot run ${py}: ${r.error.code || r.error.message}` };
  const backend = String(r.stdout || "").trim();
  if (r.status === 0 && (backend === "bwrap" || backend === "landlock")) return { ok: true, backend, reason: "" };
  return { ok: false, backend: "none", reason: "no working bwrap and no Landlock on this host" };
}

/** `python3 -W ignore '<fence>' --backend B --deny 'D'... -- bash -c '<cmd>'` */
export function wrapFence(command, targets, backend) {
  const py = process.env.OMB_FENCE_PYTHON || PYTHON;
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

const run = (cmd, cwd, env) => spawnSync("bash", ["-c", cmd], { cwd, encoding: "utf8", timeout: 10000, env: { ...process.env, ...env } });

/** Run the fence once in a scratch project: a write under `.beads` must be denied, a write elsewhere must work. */
export function checkFence(cwd = process.cwd()) {
  const config = getEnforceConfig().fence;
  const out = { fence: "unavailable", config, backend: "none", write_denied: false, write_ok: false, br_list: "skipped", reason: "" };
  const scratch = mkdtempSync(join(tmpdir(), "omb-fence-"));
  try {
    mkdirSync(join(scratch, ".beads"));
    mkdirSync(join(scratch, "src"));
    const targets = [join(scratch, ".beads")];
    const p = probeFence(targets);
    out.backend = p.backend;
    if (!p.ok) { out.reason = p.reason; return out; }
    const fenced = (c) => run(wrapFence(c, targets, p.backend), scratch, {});
    out.write_denied = fenced("touch .beads/x").status !== 0 && !existsSync(join(scratch, ".beads", "x"));
    out.write_ok = fenced("echo ok > src/x").status === 0 && existsSync(join(scratch, "src", "x"));
    if (!out.write_denied || !out.write_ok) { out.reason = "fence self-test failed"; return out; }
    if (existsSync(join(cwd, ".beads")) && run("command -v br", cwd).status === 0) {
      const t = fenceTargets(cwd);
      out.br_list = run(wrapFence("br list", t, p.backend), cwd, {}).status === 0 ? "ok" : "failed";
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
