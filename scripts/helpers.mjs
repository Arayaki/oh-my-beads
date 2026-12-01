#!/usr/bin/env node

/**
 * oh-my-beads shared helpers — used by all hook scripts.
 *
 * Exports:
 *   readJson(path) — Read and parse JSON file, returns null on error/missing.
 *   writeJsonAtomic(filePath, data) — Atomic JSON write (tmp + rename).
 *   hookOutput(hookEventName, additionalContext?, systemMessage?) — Standard hook output.
 *   simpleOutput(systemMessage?) — Plain `{continue:true}` output, for events that discard hookSpecificOutput (SessionEnd).
 *   stopBlockOutput(reason) — `{decision:"block", reason}` for Stop / SubagentStop.
 *   stripAgentPrefix(agentType) — "oh-my-beads:worker" → "worker".
 *   beadsVillageCommand(toolName) — "mcp__[plugin_x_]beads-village__ls" → "ls" (null if not a beads-village tool).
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
export function writeJsonAtomic(filePath, data) {
  try {
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, filePath);
  } catch { /* best effort */ }
}

/**
 * Get the OMB_QUIET level from env var.
 * Level 0 (default): normal output.
 * Level 1: suppress informational additionalContext (keep warnings/errors).
 * Level 2: suppress all non-critical output (only blocks/critical errors).
 * @returns {number} 0, 1, or 2.
 */
export function getQuietLevel() {
  return parseInt(process.env.OMB_QUIET || "0", 10) || 0;
}

/**
 * Produce standard hook output JSON and write to stdout.
 * @param {string} hookEventName — Hook event name (e.g., "UserPromptSubmit").
 * @param {string|null} [additionalContext] — Advisory context for Claude.
 * @param {string} [systemMessage] — Optional warning shown to the user (discarded by PreCompact, PostCompact, SessionEnd).
 */
export function hookOutput(hookEventName, additionalContext, systemMessage) {
  const output = {
    continue: true,
    ...(systemMessage ? { systemMessage } : {}),
    hookSpecificOutput: {
      hookEventName,
      ...(additionalContext ? { additionalContext } : {}),
    },
  };
  process.stdout.write(JSON.stringify(output));
}

/**
 * Produce plain hook output JSON without hookSpecificOutput.
 *
 * For events with no decision control whose JSON is discarded (SessionEnd).
 * Stop and SubagentStop DO accept hookSpecificOutput.additionalContext
 * (REF hooks.md "Stop decision control"), but additionalContext there keeps the
 * agent running, so OMB emits nothing on success and stopBlockOutput() on failure.
 * Top-level `additionalContext` is not a documented field and is ignored.
 *
 * @param {string} [systemMessage] — Optional warning shown to the user.
 */
export function simpleOutput(systemMessage) {
  const output = {
    continue: true,
    ...(systemMessage ? { systemMessage } : {}),
  };
  process.stdout.write(JSON.stringify(output));
}

/**
 * Stop / SubagentStop block: keeps the agent running and delivers `reason` as its next instruction.
 * @param {string} reason
 */
export function stopBlockOutput(reason) {
  process.stdout.write(JSON.stringify({ decision: "block", reason }));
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
