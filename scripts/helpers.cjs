#!/usr/bin/env node

/**
 * oh-my-beads shared helpers — CJS shim.
 *
 * Provides the same readJson, writeJsonAtomic, build/printOutput and hookOutput
 * functions for CommonJS scripts (persistent-mode.cjs, state-bridge.cjs).
 *
 * Cannot import from helpers.mjs (ESM), so functions are re-implemented
 * using require() equivalents with identical behavior. The build/printOutput
 * split is the pi port P1.1 shape: pure builders plus the CC serialization;
 * the legacy wrappers build, print and return the object.
 */

"use strict";

const { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, statSync } = require("fs");
const { dirname } = require("path");

/**
 * True only for a regular file (a symlink to one counts). A FIFO would block `readFileSync` for ever (followups-e2e row 24). Same as helpers.mjs.
 * @param {string} path
 */
function isRegularFile(path) {
  try { return statSync(path).isFile(); } catch { return false; }
}

/**
 * Read and parse a JSON file.
 * @param {string} path — Absolute path to JSON file.
 * @returns {object|null} Parsed JSON or null if file missing/invalid.
 */
function readJson(path) {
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
 * @param {object} [host] — Core host; its `pid` names the temp file when given.
 */
function writeJsonAtomic(filePath, data, host) {
  try {
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${host?.pid ?? process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, filePath);
  } catch { /* best effort */ }
}

/**
 * Standard hook output object. Pure.
 * @param {string} hookEventName — Hook event name (e.g., "Stop").
 * @param {string|null} [additionalContext] — Advisory context for Claude.
 * @param {string} [systemMessage] — Optional system message for re-injection.
 */
function buildHookOutput(hookEventName, additionalContext, systemMessage) {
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
 * @param {string} [systemMessage] — Optional warning shown to the user.
 */
function buildSimpleOutput(systemMessage) {
  return {
    continue: true,
    ...(systemMessage ? { systemMessage } : {}),
  };
}

/**
 * Stop / SubagentStop block object. Pure.
 * @param {string} reason
 */
function buildStopBlockOutput(reason) {
  return { decision: "block", reason };
}

/**
 * CC shell serialization: JSON.stringify to stdout, no trailing newline (same bytes as helpers.mjs).
 * @param {object} output — A build* result.
 * @param {object} [host] — Uses host.io.stdout when present, process.stdout otherwise.
 * @returns {string} The exact text written.
 */
function printOutput(output, host) {
  const text = JSON.stringify(output);
  const write = host?.io?.stdout;
  if (typeof write === "function") write(text);
  else process.stdout.write(text);
  return text;
}

/**
 * Produce standard hook output JSON and write to stdout.
 * @param {string} hookEventName — Hook event name (e.g., "Stop").
 * @param {string|null} [additionalContext] — Advisory context for Claude.
 * @param {string} [systemMessage] — Optional system message for re-injection.
 * @returns {object} The output object (also serialized to stdout).
 */
function hookOutput(hookEventName, additionalContext, systemMessage) {
  const output = buildHookOutput(hookEventName, additionalContext, systemMessage);
  printOutput(output);
  return output;
}

/**
 * Produce plain hook output JSON without hookSpecificOutput (for events whose JSON is discarded).
 * Top-level `additionalContext` is not a documented field, so it is not emitted.
 * @param {string} [systemMessage] — Optional warning shown to the user.
 * @returns {object} The output object (also serialized to stdout).
 */
function simpleOutput(systemMessage) {
  const output = buildSimpleOutput(systemMessage);
  printOutput(output);
  return output;
}

/**
 * Stop / SubagentStop block: keeps the agent running and delivers `reason` as its next instruction.
 * @param {string} reason
 * @returns {object} The output object (also serialized to stdout).
 */
function stopBlockOutput(reason) {
  const output = buildStopBlockOutput(reason);
  printOutput(output);
  return output;
}

/**
 * Get the OMB_QUIET level from env var.
 * Level 0 (default): normal output.
 * Level 1: suppress informational additionalContext (keep warnings/errors).
 * Level 2: suppress all non-critical output (only blocks/critical errors).
 * @param {object} [host] — Core host; its `env` is the only env read when given.
 * @returns {number} 0, 1, or 2.
 */
function getQuietLevel(host) {
  const env = host?.env ?? process.env;
  return parseInt(env.OMB_QUIET || "0", 10) || 0;
}

module.exports = {
  isRegularFile, readJson, writeJsonAtomic,
  buildHookOutput, buildSimpleOutput, buildStopBlockOutput, printOutput,
  hookOutput, simpleOutput, stopBlockOutput, getQuietLevel,
};
