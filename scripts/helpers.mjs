#!/usr/bin/env node

/**
 * oh-my-beads shared helpers — used by all hook scripts.
 *
 * Exports:
 *   readJson(path) — Read and parse JSON file, returns null on error/missing.
 *   writeJsonAtomic(filePath, data, host?) — Atomic JSON write (tmp + rename).
 *   buildHookOutput(hookEventName, additionalContext?, systemMessage?) — Pure: the hook output object, prints nothing.
 *   buildSimpleOutput(systemMessage?) — Pure: plain `{continue:true}` object.
 *   buildStopBlockOutput(reason) — Pure: `{decision:"block", reason}` object.
 *   printOutput(output, host?) — CC shell serialization: JSON.stringify to stdout, no newline.
 *   hookOutput(hookEventName, additionalContext?, systemMessage?) — build + print, returns the object.
 *   simpleOutput(systemMessage?) — build + print, returns the object.
 *   stopBlockOutput(reason) — build + print, returns the object.
 *   getQuietLevel(host?) — OMB_QUIET from the given host env (or process.env).
 *   stripAgentPrefix(agentType) — "oh-my-beads:worker" → "worker".
 *   beadsVillageCommand(toolName) — "mcp__[plugin_x_]beads-village__ls" → "ls" (null if not a beads-village tool).
 *
 * pi port P1.1: the `build*` functions and printOutput are the pure form a core
 * module (scripts/core/<hook>.mjs) uses with a `host`. The old `hookOutput` /
 * `simpleOutput` / `stopBlockOutput` wrappers stay for the wrappers that have not
 * migrated yet; each one is `printOutput(build…())` plus the returned object, so
 * every existing caller keeps working and stdout stays byte-identical. They are
 * removed when the last hook migrates.
 *
 * All hook scripts import from this module instead of defining inline copies.
 * CJS scripts (persistent-mode.cjs, state-bridge.cjs) use helpers.cjs shim.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, statSync } from "fs";
import { dirname } from "path";

/**
 * True only for a regular file (a symlink to one counts). A FIFO, a socket, a device or a directory is not: `readFileSync` on a FIFO that nobody
 * writes to blocks for ever, so no hook may read a state path before this check (followups-e2e row 24). A missing path is false, never an error.
 * @param {string} path
 */
export function isRegularFile(path) {
  try { return statSync(path).isFile(); } catch { return false; }
}

/**
 * Read and parse a JSON file.
 * @param {string} path — Absolute path to JSON file.
 * @returns {object|null} Parsed JSON or null if file missing/invalid.
 */
export function readJson(path) {
  try {
    if (!isRegularFile(path)) return null;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch { return null; }
}

/**
 * Write JSON to a file atomically using tmp + rename pattern.
 * Creates parent directories if they don't exist.
 * @param {string} filePath — Absolute path to target file.
 * @param {object} data — Data to serialize as JSON.
 */
export function writeJsonAtomic(filePath, data, host) {
  try {
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${host?.pid ?? process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, filePath);
  } catch { /* best effort */ }
}

/**
 * Get the OMB_QUIET level from env var.
 * Level 0 (default): normal output.
 * Level 1: suppress informational additionalContext (keep warnings/errors).
 * Level 2: suppress all non-critical output (only blocks/critical errors).
 * @param {object} [host] — Core host; its `env` is the only env read when given.
 * @returns {number} 0, 1, or 2.
 */
export function getQuietLevel(host) {
  const env = host?.env ?? process.env;
  return parseInt(env.OMB_QUIET || "0", 10) || 0;
}

/**
 * Standard hook output object. Pure: prints nothing, so a core module can return
 * it and the shell decides how to serialize it.
 * @param {string} hookEventName — Hook event name (e.g., "UserPromptSubmit").
 * @param {string|null} [additionalContext] — Advisory context for Claude.
 * @param {string} [systemMessage] — Optional warning shown to the user (discarded by PreCompact, PostCompact, SessionEnd).
 */
export function buildHookOutput(hookEventName, additionalContext, systemMessage) {
  return {
    continue: true,
    ...(systemMessage ? { systemMessage } : {}),
    hookSpecificOutput: {
      hookEventName,
      ...(additionalContext ? { additionalContext } : {}),
    },
  };
}

/**
 * Plain hook output object without hookSpecificOutput. Pure.
 *
 * For events with no decision control whose JSON is discarded (SessionEnd).
 * Stop and SubagentStop DO accept hookSpecificOutput.additionalContext
 * (REF hooks.md "Stop decision control"), but additionalContext there keeps the
 * agent running, so OMB emits nothing on success and buildStopBlockOutput() on failure.
 * Top-level `additionalContext` is not a documented field and is ignored.
 *
 * @param {string} [systemMessage] — Optional warning shown to the user.
 */
export function buildSimpleOutput(systemMessage) {
  return {
    continue: true,
    ...(systemMessage ? { systemMessage } : {}),
  };
}

/**
 * Stop / SubagentStop block object: keeps the agent running and delivers `reason`
 * as its next instruction. Pure.
 * @param {string} reason
 */
export function buildStopBlockOutput(reason) {
  return { decision: "block", reason };
}

/**
 * CC shell serialization: write the object to stdout exactly as the wrappers have
 * always done — one JSON.stringify, no trailing newline. The pi shell translates
 * the object instead of calling this.
 * @param {object} output — A build* result.
 * @param {object} [host] — Uses host.io.stdout when present, process.stdout otherwise.
 * @returns {string} The exact text written (for tests and for the pi translation).
 */
export function printOutput(output, host) {
  const text = JSON.stringify(output);
  const write = host?.io?.stdout;
  if (typeof write === "function") write(text);
  else process.stdout.write(text);
  return text;
}

/**
 * Produce standard hook output JSON and write to stdout.
 * @param {string} hookEventName — Hook event name (e.g., "UserPromptSubmit").
 * @param {string|null} [additionalContext] — Advisory context for Claude.
 * @param {string} [systemMessage] — Optional warning shown to the user (discarded by PreCompact, PostCompact, SessionEnd).
 * @returns {object} The output object (also serialized to stdout).
 */
export function hookOutput(hookEventName, additionalContext, systemMessage) {
  const output = buildHookOutput(hookEventName, additionalContext, systemMessage);
  printOutput(output);
  return output;
}

/**
 * Produce plain hook output JSON without hookSpecificOutput.
 * @param {string} [systemMessage] — Optional warning shown to the user.
 * @returns {object} The output object (also serialized to stdout).
 */
export function simpleOutput(systemMessage) {
  const output = buildSimpleOutput(systemMessage);
  printOutput(output);
  return output;
}

/**
 * Stop / SubagentStop block: keeps the agent running and delivers `reason` as its next instruction.
 * @param {string} reason
 * @returns {object} The output object (also serialized to stdout).
 */
export function stopBlockOutput(reason) {
  const output = buildStopBlockOutput(reason);
  printOutput(output);
  return output;
}

/**
 * Strip the plugin prefix and normalise an agent_type ("oh-my-beads:Fast_Scout" → "fast-scout").
 * @param {string|null|undefined} agentType
 * @returns {string|null} Normalised name, or null if empty.
 */
export function stripAgentPrefix(agentType) {
  if (typeof agentType !== "string" || !agentType) return null;
  const normalized = agentType.toLowerCase().replace(/_/g, "-");
  const stripped = normalized.includes(":") ? normalized.split(":").pop() : normalized;
  return stripped || null;
}

/**
 * Return the beads-village command for an MCP tool name, or null.
 * Matches both `mcp__beads-village__X` and `mcp__plugin_oh-my-beads_beads-village__X`.
 * @param {string} toolName
 * @returns {string|null}
 */
export function beadsVillageCommand(toolName) {
  if (typeof toolName !== "string") return null;
  const m = /^mcp__(?:.*_)?beads[-_]village__(.+)$/i.exec(toolName);
  return m ? m[1] : null;
}
