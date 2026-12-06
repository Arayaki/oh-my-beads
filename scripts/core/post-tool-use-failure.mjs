/**
 * oh-my-beads core — PostToolUseFailure (pi port P1.2).
 *
 * A tool call failed at the engine level (distinct from PostToolUse, which fires
 * on success). Counts consecutive failures of the same tool inside a 60 s window
 * and returns escalation guidance once the threshold is reached; beads_village
 * tools escalate faster and also flag `session.bv_server_down` so the Stop hook
 * lets the agent stop.
 *
 * Core contract (plan §4, CONTRACTS.md C1):
 *  - no stdin, no stdout, no process exit: `handle(input, host)` returns the hook
 *    output object and the CC shell (scripts/post-tool-use-failure.mjs) prints it
 *    with `printOutput(await handle(...), host)`. The pi adapter owns its wiring
 *    (pi's `tool_result` with `isError: true`).
 *  - `input` is the parsed hook payload, or `null` when the shell could not parse
 *    its stdin: then the empty PostToolUseFailure notice is returned and no state
 *    is written (the old parse-failure path).
 *  - every process-shaped value comes from `host` (host.now for the retry window,
 *    host.projectDir for the cwd fallback, host.env through resolveStateDir and
 *    getSystemRoot).
 *
 * Safety, unchanged: atomic writes (tmp + rename) and a path containment guard on
 * the resolved state directory. A failing hook never blocks the host.
 */

import { join, resolve, sep } from "path";
import { getSystemRoot } from "../state-tools/resolve-state-dir.mjs";
import { trackingStateDir, isWorkflowRoot } from "./workflow.mjs";
import { readJson, writeJsonAtomic, buildHookOutput, beadsVillageCommand } from "../helpers.mjs";
import { loadConfig } from "../config.mjs";
import { redactString } from "../redact.mjs";

const HOOK_EVENT = "PostToolUseFailure";

// --- Constants ---
const RETRY_WINDOW_MS = 60_000; // 60 seconds
const ESCALATION_THRESHOLD = 5;
const BV_ESCALATION_THRESHOLD = 2; // beads_village tools escalate faster

// --- Path safety ---
function isPathContained(base, target) {
  const resolvedBase = resolve(base);
  const resolvedTarget = resolve(target);
  if (resolvedTarget === resolvedBase) return true;
  const prefix = resolvedBase.endsWith(sep) ? resolvedBase : resolvedBase + sep;
  return resolvedTarget.startsWith(prefix);
}

/**
 * Check if a tool name belongs to beads-village MCP tools.
 * Matches `mcp__beads-village__X` and `mcp__plugin_oh-my-beads_beads-village__X`.
 * @param {string} toolName
 * @returns {boolean}
 */
function isBeadsVillageTool(toolName) {
  return beadsVillageCommand(toolName) !== null;
}

function calculateRetryCount(existingState, toolName, now) {
  if (!existingState) return 1;

  // Reset if different tool or window expired
  const lastTime = existingState.last_failure_at
    ? new Date(existingState.last_failure_at).getTime()
    : 0;
  const elapsed = now - lastTime;

  if (existingState.tool_name !== toolName || elapsed > RETRY_WINDOW_MS) {
    return 1;
  }

  return (existingState.retry_count || 0) + 1;
}

// --- Main ---

/**
 * @param {object|null} input — parsed PostToolUseFailure payload, null when unparseable
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {object} the PostToolUseFailure hook output object (the shell prints it)
 */
export async function handle(input, host) {
  // Unparseable stdin: the empty notice, no state written.
  if (!input || typeof input !== "object") return buildHookOutput(HOOK_EVENT, null);

  // User interrupts (Esc) are not tool failures — don't count them toward escalation.
  if (input.is_interrupt === true) return buildHookOutput(HOOK_EVENT, null);

  // R2-P1-2: the retry/escalation state belongs to the workflow. On pi a bound
  // peer writes into its root's workflow store, not into its own physical
  // session; an unbound pi caller records nothing. CC keeps its session dir.
  const stateDir = trackingStateDir(input, host);
  if (!stateDir) return buildHookOutput(HOOK_EVENT, null);
  const errorFile = join(stateDir, "last-tool-error.json");

  // Path containment guard — stateDir may be under system root or project dir
  const directory = input.cwd || host.projectDir;
  const systemRoot = getSystemRoot(host);
  if (!isPathContained(directory, stateDir) && !isPathContained(systemRoot, stateDir)) {
    return buildHookOutput(HOOK_EVENT, null);
  }

  const toolName = input.tool_name ?? "unknown";
  // Documented field is `error` (string; first line "Exit code N" for Bash, rest is display text).
  const toolError = input.error ?? "";
  const errorStr = typeof toolError === "string" ? toolError : JSON.stringify(toolError);
  const now = host.now();

  // Determine escalation threshold (beads_village tools escalate faster)
  const isBvTool = isBeadsVillageTool(toolName);
  const threshold = isBvTool ? BV_ESCALATION_THRESHOLD : ESCALATION_THRESHOLD;

  // Load existing error state
  const existingState = readJson(errorFile);
  const retryCount = calculateRetryCount(existingState, toolName, now);

  // Build new error state
  const captureContent = loadConfig(host).telemetry.captureContent === true;
  const rawSnippet = errorStr.substring(0, 500);
  const errorState = {
    tool_name: toolName,
    retry_count: retryCount,
    last_failure_at: new Date(now).toISOString(),
    error_snippet: captureContent ? rawSnippet : redactString(rawSnippet),
    escalated: retryCount >= threshold,
  };

  // Write atomically
  writeJsonAtomic(errorFile, errorState, host);

  // beads_village-specific escalation: write flag so persistent-mode allows stops.
  // C1 (AUD-25): only the workflow root may mutate session.json (on CC, isWorkflowRoot is true).
  if (isBvTool && retryCount >= BV_ESCALATION_THRESHOLD && isWorkflowRoot(input, host)) {
    try {
      const sessionFile = join(stateDir, "session.json");
      const session = readJson(sessionFile);
      if (session) {
        session.bv_server_down = true;
        writeJsonAtomic(sessionFile, session, host);
      }
    } catch { /* best effort */ }
  }

  // Generate guidance
  if (isBvTool && retryCount >= BV_ESCALATION_THRESHOLD) {
    return buildHookOutput(HOOK_EVENT,
      `[oh-my-beads] beads_village tool "${toolName}" has failed ${retryCount} times in ${RETRY_WINDOW_MS / 1000}s.\n` +
      `beads_village MCP server may be down. Run 'doctor omb' to diagnose.\n` +
      `Consider:\n` +
      `1. Check if beads-village MCP server is running\n` +
      `2. Restart the MCP server\n` +
      `3. Ask the user for help if blocked\n` +
      `Error: ${errorStr.substring(0, 200)}`
    );
  }
  if (retryCount >= threshold) {
    return buildHookOutput(HOOK_EVENT,
      `[oh-my-beads] Tool "${toolName}" has failed ${retryCount} times in ${RETRY_WINDOW_MS / 1000}s.\n` +
      `This suggests a systemic issue. Consider:\n` +
      `1. Check if the tool's prerequisites are met\n` +
      `2. Try a different approach or tool\n` +
      `3. Ask the user for help if blocked\n` +
      `Error: ${errorStr.substring(0, 200)}`
    );
  }
  if (retryCount >= 3) {
    return buildHookOutput(HOOK_EVENT,
      `[oh-my-beads] Tool "${toolName}" failed (attempt ${retryCount}/${threshold}).\n` +
      `Investigate the root cause before retrying.\n` +
      `Error: ${errorStr.substring(0, 200)}`
    );
  }
  return buildHookOutput(HOOK_EVENT,
    `[oh-my-beads] Tool "${toolName}" failed (attempt ${retryCount}/${threshold}).\n` +
    `Error: ${errorStr.substring(0, 200)}`
  );
}
