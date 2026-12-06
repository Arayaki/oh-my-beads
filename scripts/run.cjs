#!/usr/bin/env node
"use strict";

/**
 * Hook runner for oh-my-beads plugin.
 * Spawns .mjs hook scripts using the current Node binary.
 * Handles stale CLAUDE_PLUGIN_ROOT paths and propagates exit codes.
 *
 * Usage: node run.cjs <path-to-hook-script.mjs> [args...]
 */

const { execFileSync } = require("child_process");
const { existsSync, readdirSync } = require("fs");
const { join, dirname, resolve } = require("path");

function resolveTarget(target) {
  if (existsSync(target)) return target;

  // If CLAUDE_PLUGIN_ROOT is stale (version changed), scan for the script
  const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
  if (!pluginRoot) return target;

  // Try walking up to the cache directory and scanning version dirs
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
if (process.env.OMB_SUPERVISOR_RUN === "1" && require("path").basename(args[0]) !== "pre-tool-enforcer.mjs") {
  process.exit(0);
}

const target = resolveTarget(args[0]);
const scriptArgs = args.slice(1);

const profileLog = process.env.OMB_HOOK_PROFILE_LOG;
const t0Ns = profileLog ? process.hrtime.bigint() : 0n;
let exitCode = 0;

try {
  execFileSync(process.execPath, [target, ...scriptArgs], {
    stdio: "inherit",
    env: process.env,
    timeout: 60_000,
  });
} catch (err) {
  // Propagate exit code; exit non-zero on signal kills or spawn failures so onFailure: "block" triggers
  exitCode = err.status ?? (err.signal ? 128 : 1);
} finally {
  if (profileLog) {
    try {
      const totalMs = Number(process.hrtime.bigint() - t0Ns) / 1e6;
      const { appendFileSync } = require("fs");
      const { basename } = require("path");
      appendFileSync(profileLog, `${JSON.stringify({
        hook: basename(target),
        total_ms: Math.round(totalMs * 100) / 100,
        exit_code: exitCode,
        ts: new Date().toISOString(),
      })}\n`, "utf8");
    } catch { /* profiling must never affect hook exit */ }
  }
}

if (exitCode !== 0) {
  process.exit(exitCode);
}
