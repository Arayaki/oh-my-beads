#!/usr/bin/env node

/**
 * oh-my-beads session start hook.
 *
 * On SessionStart:
 * 1. Shows compact plugin banner with version, keywords, elapsed time
 * 2. Checks `source` field for auto-resume after compaction
 * 3. Loads .oh-my-beads/state/session.json for resume context
 * 4. For Mr.Fast sessions: offers Resume / Restart / Cancel options
 * 5. Loads checkpoint.json + latest handoff when resuming from compaction
 * 6. Emits bootstrap context with AGENTS.md reference
 *
 * Claude Code SessionStart input fields:
 *   - source: 'startup' | 'resume' | 'clear' | 'compact'
 *   - model, agent_type (optional)
 *
 * source === 'compact' is the post-compaction re-injection path (PreCompact output is
 * discarded by Claude Code): checkpoint + last handoff + project memory + priority
 * context + working memory are all injected here.
 */

import { readFileSync, existsSync, readdirSync, mkdirSync, copyFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { execFileSync } from "child_process";
import { getSystemRoot, getProjectStateRoot, resolveHandoffsDir, ensureRuntimeDirs, readJsonSafe } from "./state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, hookOutput as _hookOutput, isRegularFile } from "./helpers.mjs";
import { loadMemory, needsRescan, rescan, saveMemory, formatSummary } from "./project-memory.mjs";
import { loadConfig, DEFAULT_MODELS } from "./config.mjs";
import { fenceTargets, probeFence } from "./fence.mjs";

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Last-resort banner version, used only when neither .claude-plugin/plugin.json nor package.json is readable.
const PLUGIN_VERSION = "unknown";
// A session in one of these phases is finished; it is never restored and gets no INACTIVE warning.
const TERMINAL_PHASES = new Set(["complete", "completed", "failed", "cancelled", "canceled", "fast_complete"]);

const hookOutput = (additionalContext) => {
  _hookOutput("SessionStart", additionalContext);
};

/**
 * Keep a stable copy of statusline.mjs in ${CLAUDE_PLUGIN_DATA} (survives plugin
 * version bumps) so settings.json can point at `${CLAUDE_PLUGIN_DATA}/statusline.mjs`.
 * statusline.mjs is self-contained (no sibling imports). Silent, best effort.
 */
function syncStatusline() {
  const dataDir = process.env.CLAUDE_PLUGIN_DATA;
  if (!dataDir) return;
  try {
    const src = join(dirname(fileURLToPath(import.meta.url)), "statusline.mjs");
    const dest = join(dataDir, "statusline.mjs");
    if (!existsSync(src)) return;
    if (existsSync(dest) && readFileSync(dest).equals(readFileSync(src))) return;
    mkdirSync(dataDir, { recursive: true });
    copyFileSync(src, dest);
  } catch { /* best effort */ }
}

function getLatestHandoff(handoffsDir) {
  try {
    if (!existsSync(handoffsDir)) return null;
    const files = readdirSync(handoffsDir)
      .filter(f => f.endsWith(".md"))
      .sort()
      .reverse();
    if (files.length === 0) return null;
    return readFileSync(join(handoffsDir, files[0]), "utf8");
  } catch { return null; }
}

function formatElapsed(startedAt) {
  try {
    const start = new Date(startedAt);
    const now = new Date();
    const diffMs = now - start;
    if (diffMs < 0 || isNaN(diffMs)) return null;
    const mins = Math.floor(diffMs / 60000);
    const hours = Math.floor(mins / 60);
    const remainMins = mins % 60;
    if (hours > 0) return `${hours}h ${remainMins}m`;
    return `${mins}m`;
  } catch { return null; }
}

/** Plugin version for the banner: the plugin's own manifest (not the user's project), then its package.json. */
function getPluginVersion() {
  for (const rel of [join(".claude-plugin", "plugin.json"), "package.json"]) {
    try {
      const v = readJson(join(PLUGIN_ROOT, rel))?.version;
      if (typeof v === "string" && v) return `v${v}`;
    } catch { /* try the next file */ }
  }
  return PLUGIN_VERSION;
}

/**
 * B1: SessionEnd sets active:false (deactivated_reason "session_ended") so a closed session does not
 * keep gating. `claude --continue` / `--resume` reopens the SAME session_id (source "resume"), so a
 * Mr.Beads session in that state comes back with its phase intact. Everything else stays inactive:
 * another deactivated_reason (a cancel, max_reinforcements_reached), a terminal phase, a source that
 * starts a new conversation (startup, clear), another session_id (its own state file is never this one).
 * `compact` keeps the conversation, so it restores too.
 * Returns { state, restored } where state is the session after any restore.
 */
function restoreEndedSession(stateFile, source, sessionId) {
  const st = readJson(stateFile);
  if (!sessionId || !st || st.active) return { state: st, restored: false };
  const resumable = st.mode === "mr.beads" && st.deactivated_reason === "session_ended"
    && st.current_phase && !TERMINAL_PHASES.has(st.current_phase);
  if (!resumable || (source !== "resume" && source !== "compact")) return { state: st, restored: false };
  const now = new Date().toISOString();
  const restored = { ...st, active: true, last_checked_at: now, resumed_at: now, resumed_from: "session_ended" };
  delete restored.deactivated_reason;
  try { writeJsonAtomic(stateFile, restored); } catch { return { state: st, restored: false }; }
  return { state: restored, restored: true };
}

/**
 * Check Node.js version — warn if below 18.
 * Returns a warning string or null.
 */
function checkNodeVersion() {
  const major = parseInt(process.versions.node.split(".")[0], 10);
  if (major < 18) {
    return `[WARNING] Node.js ${process.versions.node} detected. oh-my-beads requires Node.js 18+. Some features may not work.`;
  }
  return null;
}

/**
 * Check what the beads-village MCP server needs to start. `.mcp.json` runs the npm package pinned to an exact version
 * (`npx -y beads-village@<version>`): npx fetches it from the registry and runs it with python3 (3.10+), and its
 * tools call `br`. The server itself is not started here (a cold start takes seconds); `doctor omb` runs the real probe.
 * Returns a warning string or null.
 */
function checkBeadsVillage() {
  const missing = ["npx", "python3", "br"].filter((bin) => {
    try {
      execFileSync("which", [bin], { stdio: "ignore", timeout: 2000 });
      return false;
    } catch {
      return true;
    }
  });
  if (!missing.length) return null;
  return `[WARNING] beads-village MCP (npm package beads-village, pinned to an exact version) needs ${missing.join(", ")} on PATH and it is missing. Task tracking (beads_village tools) will be unavailable. It needs npx, python3 3.10+ and br; run 'doctor omb'.`;
}

/**
 * Row 23: `config.json` and `session.json` that exist but do not parse read as "use the defaults" (fence off) and "no session" (gates off) in every
 * hook. A Peer cannot cause that inside the fence; an owner typo or a half-written file can. Master sees it here, on every session start.
 * A missing file is normal and says nothing. Returns one `STATE:` line per damaged file.
 */
function checkStateFiles(files) {
  const out = [];
  for (const f of new Set(files)) {
    let why = null;
    try {
      if (existsSync(f)) {
        if (!isRegularFile(f)) why = "is not a regular file";
        else { const raw = readFileSync(f, "utf8"); JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw); }
      }
    } catch { why = "does not parse as JSON"; }
    if (why) out.push(`STATE: ${f} ${why}, so the hooks read it as missing (config: the defaults, fence off; session: no session, gates off). Fix or delete it before closing beads.`);
  }
  return out;
}

/**
 * Check setup completion state for first-run / update detection.
 * Returns a banner string or null.
 */
function checkSetupState(pluginVersion) {
  try {
    const setupPath = join(getSystemRoot(), "setup.json");
    const setup = readJsonSafe(setupPath);
    if (!setup || !setup.setupCompleted) {
      return `[FIRST RUN] Oh-My-Beads is installed but not configured. Run 'setup omb' to complete installation.`;
    }
    // Compare setupVersion with current plugin version (strip 'v' prefix)
    const currentVer = pluginVersion.replace(/^v/, "");
    const setupVer = (setup.setupVersion || "0.0.0").replace(/^v/, "");
    if (setupVer !== currentVer) {
      return `[UPDATE] Oh-My-Beads updated from v${setupVer} to ${pluginVersion}. Run 'setup omb' to refresh configuration.`;
    }
    return null;
  } catch {
    return null;
  }
}

// --- Main ---
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  let data = {};
  try {
    data = JSON.parse(input.trim());
  } catch {
    // No input or invalid JSON — use defaults
  }

  const cwd = data.cwd || process.cwd();
  const source = data.source || "startup";
  const sessionId = data.session_id || null;

  syncStatusline();

  // Auto-initialize runtime directories (system-level)
  try { ensureRuntimeDirs(cwd, sessionId); } catch { /* best effort */ }

  // Resolve state paths (system-level)
  const projectStateRoot = getProjectStateRoot(cwd);
  const stateDir = sessionId ? join(projectStateRoot, "sessions", sessionId) : projectStateRoot;
  const STATE_FILE = join(stateDir, "session.json");
  const CHECKPOINT_FILE = join(stateDir, "checkpoint.json");
  const HANDOFFS_DIR = resolveHandoffsDir(cwd);
  const AGENTS_FILE = join(cwd, "AGENTS.md");

  // Legacy fallback: check project-level state if system-level doesn't exist
  const LEGACY_STATE_FILE = join(cwd, ".oh-my-beads", "state", "session.json");

  const parts = [];
  const version = getPluginVersion();

  // Prerequisite checks (only on startup/resume, not on compact)
  if (source !== "compact") {
    const nodeWarn = checkNodeVersion();
    if (nodeWarn) parts.push(nodeWarn);
    const beadsWarn = checkBeadsVillage();
    if (beadsWarn) parts.push(beadsWarn);
    const setupWarn = checkSetupState(version);
    if (setupWarn) parts.push(setupWarn);
  }

  // Load project memory, rescan if stale (>24h) or missing, inject summary
  try {
    let memory = loadMemory(projectStateRoot);
    if (needsRescan(memory)) {
      memory = rescan(cwd, memory);
      saveMemory(projectStateRoot, memory);
    }
    const memorySummary = formatSummary(memory, 650);
    if (memorySummary) {
      parts.unshift(`[Project Memory]\n${memorySummary}`);
    }
  } catch { /* best effort — don't block session start */ }

  // Load priority context (project-level, committed to repo)
  try {
    const priorityContextPath = join(cwd, ".oh-my-beads", "priority-context.md");
    if (isRegularFile(priorityContextPath)) {
      const raw = readFileSync(priorityContextPath, "utf8").trim();
      if (raw.length > 0) {
        // Cap at 500 chars as per spec
        const content = raw.length > 500 ? raw.substring(0, 500) : raw;
        parts.unshift(`[Priority Context]\n${content}`);
      }
    }
  } catch { /* best effort — don't block session start */ }

  // Load working memory — last 5 entries (project-level, committed to repo)
  try {
    const wmPath = join(cwd, ".oh-my-beads", "history", "working-memory.md");
    if (isRegularFile(wmPath)) {
      const raw = readFileSync(wmPath, "utf8").trim();
      if (raw.length > 0) {
        // Split entries by separator lines (entries start with \n---\n<timestamp>)
        const entries = raw.split(/\n---\n/).filter(e => e.trim());
        const recent = entries.slice(-5).join("\n---\n");
        // Cap at 800 chars total
        const content = recent.length > 800 ? recent.substring(recent.length - 800) : recent;
        // Insert after Priority Context but before Project Memory
        const pcIdx = parts.findIndex(p => p.startsWith("[Priority Context]"));
        if (pcIdx >= 0) {
          parts.splice(pcIdx + 1, 0, `[Working Memory (Recent)]\n${content}`);
        } else {
          parts.unshift(`[Working Memory (Recent)]\n${content}`);
        }
      }
    }
  } catch { /* best effort — don't block session start */ }

  // Enhanced plugin banner (compact, max 5 lines)
  let bannerLine = `oh-my-beads ${version} loaded.`;

  // B1: bring back a Mr.Beads session that SessionEnd deactivated (resume of the same session_id).
  const { state: ownState, restored } = restoreEndedSession(STATE_FILE, source, sessionId);

  // Check for active session state (system-level first, then legacy fallback)
  let activeState = ownState;
  if (!activeState?.active) {
    activeState = readJson(LEGACY_STATE_FILE);
  }
  if (activeState && !activeState.active) activeState = null;

  if (activeState) {
    const mode = activeState.mode || "mr.beads";
    const modeLabel = mode === "mr.fast" ? "Mr.Fast" : "Mr.Beads";
    const elapsed = formatElapsed(activeState.started_at || activeState.startedAt);
    const elapsedStr = elapsed ? ` (${elapsed} elapsed)` : "";
    bannerLine += ` Active: ${modeLabel} [${activeState.current_phase || "unknown"}]${elapsedStr}`;
  }

  parts.push(bannerLine);
  // R-09: Master reads its session id and state dir from this line (used with state-bridge.cjs).
  // SessionStart fires before the session is activated, so it is emitted for every session
  // except an active Mr.Fast one.
  if (sessionId && activeState?.mode !== "mr.fast") {
    parts.push(`OMB-STATE: session_id=${sessionId} dir=${stateDir}`);
  }
  if (restored) {
    parts.push(`[oh-my-beads] Mr.Beads session ${sessionId} restored after session end (phase ${activeState.current_phase}); gates are ON again.`);
  } else if (sessionId && ownState && !ownState.active && ownState.mode === "mr.beads"
      && ownState.current_phase && !TERMINAL_PHASES.has(ownState.current_phase)) {
    // Gates (CLOSE-BYPASS, DONE-GATE, SPAWN-RULE) only run for an active session: say loudly that they are off.
    parts.push(
      `OMB-STATE: INACTIVE session_id=${sessionId} phase=${ownState.current_phase} reason=${ownState.deactivated_reason || "none"} ` +
      `(source=${source}). Mr.Beads gates are OFF for this session. Resume it with \`claude --continue\` (same session) or say "cancel omb" to drop it.`
    );
  }
  parts.push(`Modes: Mr.Beads ('omb') | Mr.Fast ('mr.fast') | Cancel: 'cancel omb'`);
  try { parts.push(...checkStateFiles([join(getSystemRoot(), "config.json"), join(projectStateRoot, "session.json"), STATE_FILE])); } catch { /* best effort */ }

  // Inject model config overrides if custom config exists
  try {
    const config = loadConfig();
    const overrides = [];
    for (const [role, model] of Object.entries(config.models)) {
      if (model !== DEFAULT_MODELS[role]) {
        overrides.push(`${role}=${model}`);
      }
    }
    if (overrides.length > 0) {
      parts.push(`[Model Config] Custom model overrides active: ${overrides.join(", ")}`);
    }
  } catch { /* best effort */ }

  // Lane F pre-flight: with enforce.fence on, say now whether a Peer's Bash can run (the enforcer denies it when no fence starts).
  try {
    if (loadConfig().enforce.fence === "on") {
      const f = probeFence(fenceTargets(cwd));
      parts.push(f.ok
        ? `[oh-my-beads] fence: on (${f.backend}). A Peer's Bash runs with .beads and the OMB state root read-only; cd does not persist between its Bash calls.`
        : `[oh-my-beads] fence: unavailable (${f.reason}). enforce.fence is on, so a Peer's Bash is refused. Set enforce.fence to "off" in ~/.oh-my-beads/config.json or run on a host with Landlock or bwrap.`);
    }
  } catch { /* best effort */ }

  // Post-compaction auto-resume: load checkpoint + handoff
  if (source === "compact") {
    const checkpoint = readJson(CHECKPOINT_FILE);
    const handoff = getLatestHandoff(HANDOFFS_DIR);

    if (checkpoint) {
      const phase = checkpoint.phase || checkpoint.session?.current_phase || "unknown";
      const feature = checkpoint.feature || checkpoint.session?.feature_slug || "unknown";
      parts.push(
        `\n[oh-my-beads] POST-COMPACTION RESUME` +
        `\nPhase: ${phase} | Feature: ${feature}` +
        `\nCheckpointed at: ${checkpoint.checkpointed_at || "unknown"}` +
        `\nReinforcements: ${checkpoint.reinforcement_count || checkpoint.session?.reinforcement_count || 0}`
      );

      if (checkpoint.active_subagents?.length > 0) {
        parts.push(`Active subagents that may need re-spawning: ${checkpoint.active_subagents.map(a => `${a.role}(${a.id})`).join(", ")}`);
      }

      // Worker prompt recovery: inject worker prompt file path during execution phase
      if (checkpoint.worker_prompt_file) {
        parts.push(
          `\n[WORKER PROMPT RECOVERY] Re-read your bead assignment from: ${checkpoint.worker_prompt_file}` +
          `\nIf you are a Worker and lost context about your assigned bead, read this file immediately.`
        );
      } else if (phase === "phase_5_execution") {
        // Fallback: scan plans directory for worker prompt files
        try {
          const plansDir = join(cwd, ".oh-my-beads", "plans");
          if (existsSync(plansDir)) {
            const workerFiles = readdirSync(plansDir)
              .filter(f => f.startsWith("worker-") && f.endsWith(".md"))
              .sort()
              .reverse();
            if (workerFiles.length > 0) {
              parts.push(
                `\n[WORKER PROMPT RECOVERY] Worker prompt files found in .oh-my-beads/plans/:` +
                `\n${workerFiles.map(f => `  - .oh-my-beads/plans/${f}`).join("\n")}` +
                `\nIf you are a Worker and lost context, read the relevant file to recover your bead assignment.`
              );
            }
          }
        } catch { /* best effort */ }
      }
    }

    if (handoff) {
      // Include handoff (truncated to avoid context bloat)
      const truncated = handoff.length > 1500 ? handoff.substring(0, 1500) + "\n...(truncated)" : handoff;
      parts.push(`\n### Last Handoff\n${truncated}`);
    }

    if (checkpoint || handoff) {
      parts.push(
        `\nRESUME STEPS:` +
        `\n1. Run: node scripts/state-tools/state-bridge.cjs status (for current phase)` +
        `\n2. Read AGENTS.md for workflow rules` +
        `\n3. Check beads_village ls(status="ready") for next work` +
        `\n4. Continue from the phase indicated above`
      );
    }
  }

  // Check for active session (startup or resume) — mode-specific handling
  if (source !== "compact" && activeState) {
    const mode = activeState.mode || "mr.beads";
    const modeLabel = mode === "mr.fast" ? "Mr.Fast" : "Mr.Beads";
    const phase = activeState.current_phase || activeState.phase || "unknown";

    if (mode === "mr.fast") {
      // Mr.Fast resume path: offer 3 options
      const elapsed = formatElapsed(activeState.started_at || activeState.startedAt);
      const elapsedStr = elapsed ? ` (${elapsed} ago)` : "";

      let resumeInfo = `\nACTIVE Mr.Fast SESSION — Phase: ${phase}${elapsedStr}`;

      // Include executor progress if available
      if (activeState.failure_count > 0) {
        resumeInfo += ` | Retries: ${activeState.failure_count}`;
      }
      if (activeState.feature_slug) {
        resumeInfo += ` | Task: ${activeState.feature_slug}`;
      }

      resumeInfo += `\nOptions:`;
      resumeInfo += `\n  1. Resume — say "mr.fast" to continue from ${phase}`;
      resumeInfo += `\n  2. Restart — say "mr.fast restart" to clear state and start fresh`;
      resumeInfo += `\n  3. Cancel — say "cancel omb" to deactivate session`;

      parts.push(resumeInfo);
    } else {
      // Mr.Beads resume path (existing behavior)
      parts.push(
        `\nACTIVE SESSION DETECTED — Mode: ${modeLabel}, Phase: ${phase}, started: ${activeState.started_at || activeState.startedAt || "unknown"}.` +
        `\nResume by saying "omb" or start fresh with "cancel omb" first.`
      );
    }
  }

  // Reference AGENTS.md for orchestration rules
  if (existsSync(AGENTS_FILE)) {
    parts.push("\nOrchestration rules: see AGENTS.md in project root.");
  }

  hookOutput(parts.join("\n"));
});
