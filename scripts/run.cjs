#!/usr/bin/env node
"use strict";

/**
 * Hook runner for oh-my-beads plugin.
 * Executes .mjs/.cjs hook scripts IN-PROCESS (eliminating double-Node spawn tax).
 * Handles stale CLAUDE_PLUGIN_ROOT paths and propagates non-zero exit codes on errors.
 *
 * Usage: node run.cjs <path-to-hook-script.mjs> [args...]
 */

const { appendFileSync, existsSync, readdirSync } = require("fs");
const { basename, dirname, join, resolve } = require("path");
const { pathToFileURL } = require("url");
try { require("module").enableCompileCache?.(); } catch { /* read-only sandbox */ }

function resolveTarget(target) {
  if (existsSync(target)) return target;

  // If CLAUDE_PLUGIN_ROOT is stale (version changed), scan for the script
  const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
  if (!pluginRoot) return target;

  const cacheParent = dirname(pluginRoot);
  if (!existsSync(cacheParent)) return target;

  try {
    const versions = readdirSync(cacheParent).sort().reverse();
    for (const ver of versions) {
      const candidate = join(cacheParent, ver, target.replace(pluginRoot, "").replace(/^[/\\]/, ""));
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // Fall through
  }
  return target;
}

const args = process.argv.slice(2);
if (args.length === 0) {
  process.exit(0);
}

// Headless Supervisor child (OMB_SUPERVISOR_RUN=1): every hook is silent except the
// enforcer, which applies the supervisor role table (spec 2.2, W13).
if (process.env.OMB_SUPERVISOR_RUN === "1" && basename(args[0]) !== "pre-tool-enforcer.mjs") {
  process.exit(0);
}

const target = resolveTarget(args[0]);
const scriptArgs = args.slice(1);
const profileLog = process.env.OMB_HOOK_PROFILE_LOG;
const t0Ns = profileLog ? process.hrtime.bigint() : 0n;

if (profileLog) {
  process.on("exit", (code) => {
    try {
      const totalMs = Number(process.hrtime.bigint() - t0Ns) / 1e6;
      appendFileSync(profileLog, `${JSON.stringify({
        hook: basename(target),
        total_ms: Math.round(totalMs * 100) / 100,
        exit_code: code,
        ts: new Date().toISOString(),
      })}\n`, "utf8");
    } catch { /* profiling must never affect hook exit */ }
  });
}

// Re-bind process.argv so target scripts see themselves as argv[1]
process.argv = [process.execPath, resolve(target), ...scriptArgs];

if (target.endsWith(".cjs")) {
  try {
    require(resolve(target));
  } catch (err) {
    process.stderr.write(`${err?.stack || err?.message || err}\n`);
    process.exit(1);
  }
} else {
  import(pathToFileURL(resolve(target)).href).catch((err) => {
    process.stderr.write(`${err?.stack || err?.message || err}\n`);
    process.exit(1);
  });
}
