/**
 * oh-my-beads core — Session Start (pi port P1.3).
 *
 * On SessionStart: prerequisite warnings, project memory / priority context /
 * working memory, the banner, resume or restore of the workflow session, the
 * fence pre-flight, and the post-compaction resume block. The CC shell
 * (scripts/session-start.mjs) prints what this returns.
 *
 * Core contract (plan §4, CONTRACTS.md C1):
 *  - no stdin, no stdout, no exit and no ambient environment: `handle(input, host)`
 *    returns the hook output object and the CC shell prints it with
 *    `printOutput(await handle(...), host)`.
 *  - `input` is the parsed hook payload; anything unparseable is `{}`, the old
 *    "no input or invalid JSON — use defaults" path.
 *  - every ambient value comes from `host`: `host.env` is the only environment
 *    read, `host.now` the only clock, `host.spawnSync` the only PATH probe, and
 *    `host.runtime.nodeVersion` the version warning's input.
 *  - C1 workflow: on pi the selected session is the workflow's, taken from the
 *    identity (`projectRoot` + `sessionId`/`rootSessionId`), not this
 *    process's own session id, so a peer does not select a second workflow
 *    (the same selector `state-bridge` resolves). Only the workflow root
 *    restores a deactivated session; a peer's start leaves the parent's state
 *    alone.
 *  - pi output is context: no CC resume command is suggested there, and the
 *    statusline copy (a CC plugin-data concern) is skipped.
 */

import { readFileSync, existsSync, readdirSync, mkdirSync, copyFileSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { getSystemRoot, getProjectStateRoot, ensureRuntimeDirs, readJsonSafe } from "../state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, buildHookOutput, isRegularFile } from "../helpers.mjs";
import { isWorkflowRoot, workflowSelection, workflowHandoffsDir } from "./workflow.mjs";
import { loadMemory, needsRescan, rescan, saveMemory, formatSummary } from "../project-memory.mjs";
import { loadConfig, DEFAULT_MODELS, DEFAULT_PROFILE, MODEL_PROFILES } from "../config.mjs";
import { fenceTargets, probeFence } from "../fence.mjs";

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const HOOK_EVENT = "SessionStart";
// Last-resort banner version, used only when neither .claude-plugin/plugin.json nor package.json is readable.
const PLUGIN_VERSION = "unknown";
// A session in one of these phases is finished; it is never restored and gets no INACTIVE warning.
const TERMINAL_PHASES = new Set(["complete", "completed", "failed", "cancelled", "canceled", "fast_complete"]);

// C1: the workflow selector lives in ./workflow.mjs — one selector for every
// migrated core (review P1-1).

/**
 * Keep a stable copy of statusline.mjs in ${CLAUDE_PLUGIN_DATA} (survives plugin
 * version bumps) so settings.json can point at `${CLAUDE_PLUGIN_DATA}/statusline.mjs`.
 * statusline.mjs is self-contained (no sibling imports). Silent, best effort.
 */
function syncStatusline(host) {
  // The plugin-data copy is a CC plugin concern; pi has no such directory.
  if (host.kind === "pi") return;
  const dataDir = host.env.CLAUDE_PLUGIN_DATA;
  if (!dataDir) return;
  try {
    const src = join(host.pluginRoot ?? PLUGIN_ROOT, "scripts", "statusline.mjs");
    const dest = join(dataDir, "statusline.mjs");
    if (!existsSync(src)) return;
    if (existsSync(dest) && readFileSync(dest).equals(readFileSync(src))) return;
    mkdirSync(dataDir, { recursive: true });
    copyFileSync(src, dest);
  } catch { /* best effort */ }
}

function getLatestHandoff(handoffsDirs) {
  const dirs = Array.isArray(handoffsDirs) ? handoffsDirs : [handoffsDirs];
  const candidates = [];
  for (const dir of dirs) {
    if (!dir) continue;
    try {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".md")) continue;
        const fullPath = join(dir, name);
        let mtimeMs = 0;
        try { mtimeMs = statSync(fullPath).mtimeMs; } catch { continue; }
        candidates.push({ fullPath, name, mtimeMs });
      }
    } catch { /* best effort */ }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));
  try {
    return readFileSync(candidates[0].fullPath, "utf8");
  } catch { return null; }
}

function formatElapsed(startedAt, host) {
  try {
    const start = new Date(startedAt);
    const now = new Date(host.now());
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
function getPluginVersion(host) {
  // P2-3: the plugin root is a host value; the module path is only the fallback.
  const pluginRoot = host?.pluginRoot ?? PLUGIN_ROOT;
  for (const rel of [join(".claude-plugin", "plugin.json"), "package.json"]) {
    try {
      const v = readJson(join(pluginRoot, rel))?.version;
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
function restoreEndedSession(stateFile, source, sessionId, host) {
  const st = readJson(stateFile);
  if (!sessionId || !st || st.active) return { state: st, restored: false };
  const resumable = st.mode === "mr.beads" && st.deactivated_reason === "session_ended"
    && st.current_phase && !TERMINAL_PHASES.has(st.current_phase);
  if (!resumable || (source !== "resume" && source !== "compact")) return { state: st, restored: false };
  const now = new Date(host.now()).toISOString();
  const restored = { ...st, active: true, last_checked_at: now, resumed_at: now, resumed_from: "session_ended" };
  delete restored.deactivated_reason;
  try { writeJsonAtomic(stateFile, restored, host); } catch { return { state: st, restored: false }; }
  return { state: restored, restored: true };
}

/**
 * Check Node.js version — warn if below 18.
 * Returns a warning string or null.
 */
function checkNodeVersion(host) {
  const version = host.runtime?.nodeVersion;
  if (!version) return null;
  const major = parseInt(String(version).split(".")[0], 10);
  if (major < 18) {
    return `[WARNING] Node.js ${version} detected. oh-my-beads requires Node.js 18+. Some features may not work.`;
  }
  return null;
}

/**
 * Check what the beads-village MCP server needs to start. `.mcp.json` runs the npm package pinned to an exact version
 * (`npx -y beads-village@<version>`): npx fetches it from the registry and runs it with python3 (3.10+), and its
 * tools call `br`. The server itself is not started here (a cold start takes seconds); `doctor omb` runs the real probe.
 * Returns a warning string or null.
 */
function hasBinary(host, bin) {
  try {
    const r = host.spawnSync("which", [bin], { stdio: "ignore", timeout: 2000 });
    // spawnSync reports a failed command in its result, it does not throw.
    if (r && typeof r === "object") {
      if (r.error) return false;
      if (typeof r.status === "number") return r.status === 0;
    }
    return true;
  } catch {
    return false;
  }
}

function checkBeadsVillage(host) {
  const missing = ["npx", "python3", "br"].filter((bin) => !hasBinary(host, bin));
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
function checkSetupState(pluginVersion, host) {
  try {
    const setupPath = join(getSystemRoot(host), "setup.json");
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

/** The parsed payload, or the empty object the old parse-failure path used. */
function payloadOf(input) {
  return input && typeof input === "object" ? input : {};
}

/**
 * Restore a session that SessionEnd deactivated. Only the workflow root may do
 * it on pi (CONTRACTS.md C1): a peer's session start must not resurrect the
 * parent's gates.
 * @returns {{state: object|null, restored: boolean}}
 */
function maybeRestore(stateFile, source, sessionId, host, input) {
  if (host.kind === "pi" && !isWorkflowRoot(input, host)) {
    return { state: readJson(stateFile), restored: false };
  }
  return restoreEndedSession(stateFile, source, sessionId, host);
}

/**
 * @param {object|null} input — parsed SessionStart payload ({} when unparseable)
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {object} the SessionStart hook output object (the shell prints it)
 */
export async function handle(input, host) {
  const data = payloadOf(input);
  const pi = host.kind === "pi";

  // C1: a pi peer's session start is not the workflow's start. It selects no
  // session, restores nothing and prints nothing.
  if (pi && !isWorkflowRoot(data, host)) return buildHookOutput(HOOK_EVENT, null);

  // P1-1: one selector. An incomplete or contradictory bound identity is refused
  // instead of falling back to the project store or the legacy path.
  const selection = workflowSelection(data, host, { ccDir: data.cwd || host.projectDir, ccSessionId: data.session_id || null });
  if (!selection.ok) return buildHookOutput(HOOK_EVENT, null);
  const cwd = selection.dir;
  const sessionId = selection.sessionId;
  const source = data.source || "startup";

  syncStatusline(host);

  // Auto-initialize runtime directories (system-level)
  try { if (selection.stateDir) ensureRuntimeDirs(cwd, sessionId, host); } catch { /* best effort */ }

  // Resolve state paths (system-level)
  const projectStateRoot = getProjectStateRoot(cwd, host);
  const stateDir = selection.stateDir;
  const STATE_FILE = stateDir ? join(stateDir, "session.json") : null;
  // P2-2: on pi a compaction handoff belongs to the workflow, not the checkout.
  const HANDOFFS_DIR = workflowHandoffsDir(selection, host);
  const AGENTS_FILE = join(cwd, "AGENTS.md");

  // Legacy fallback: check project-level state if system-level doesn't exist.
  // P2-1: CC only — a pi workflow never reports a checkout-level session as active.
  const LEGACY_STATE_FILE = pi ? null : join(cwd, ".oh-my-beads", "state", "session.json");

  const parts = [];
  const version = getPluginVersion(host);

  // Prerequisite checks (only on startup/resume, not on compact)
  if (source !== "compact") {
    const nodeWarn = checkNodeVersion(host);
    if (nodeWarn) parts.push(nodeWarn);
    const beadsWarn = checkBeadsVillage(host);
    if (beadsWarn) parts.push(beadsWarn);
    const setupWarn = checkSetupState(version, host);
    if (setupWarn) parts.push(setupWarn);
  }

  // Load project memory, rescan if stale (>24h) or missing, inject summary
  try {
    let memory = loadMemory(projectStateRoot);
    if (needsRescan(memory, host)) {
      memory = rescan(cwd, memory, host);
      saveMemory(projectStateRoot, memory, host);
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
  const { state: ownState, restored } = STATE_FILE
    ? maybeRestore(STATE_FILE, source, sessionId, host, data)
    : { state: null, restored: false };

  // Check for active session state (system-level first, then the CC legacy fallback)
  let activeState = ownState;
  if (!activeState?.active && LEGACY_STATE_FILE) {
    activeState = readJson(LEGACY_STATE_FILE);
  }
  if (activeState && !activeState.active) activeState = null;

  if (activeState) {
    const mode = activeState.mode || "mr.beads";
    const modeLabel = mode === "mr.fast" ? "Mr.Fast" : "Mr.Beads";
    const elapsed = formatElapsed(activeState.started_at || activeState.startedAt, host);
    const elapsedStr = elapsed ? ` (${elapsed} elapsed)` : "";
    bannerLine += ` Active: ${modeLabel} [${activeState.current_phase || "unknown"}]${elapsedStr}`;
  }

  parts.push(bannerLine);
  // R-09: Master and Mr.Fast read their session id and state dir from this line (used with state-bridge.cjs).
  // Emitted for every session with a stateDir and sessionId, including active Mr.Fast sessions.
  if (stateDir && sessionId) {
    parts.push(`OMB-STATE: session_id=${sessionId} dir=${stateDir}`);
  }
  if (restored) {
    parts.push(`[oh-my-beads] Mr.Beads session ${sessionId} restored after session end (phase ${activeState.current_phase}); gates are ON again.`);
  } else if (sessionId && ownState && !ownState.active && ownState.mode === "mr.beads"
      && ownState.current_phase && !TERMINAL_PHASES.has(ownState.current_phase)) {
    // Gates (CLOSE-BYPASS, DONE-GATE, SPAWN-RULE) only run for an active session: say loudly that they are off.
    parts.push(
      `OMB-STATE: INACTIVE session_id=${sessionId} phase=${ownState.current_phase} reason=${ownState.deactivated_reason || "none"} ` +
      `(source=${source}). Mr.Beads gates are OFF for this session. ` +
      (pi
        ? `Resume the workflow from its root pi session (same session id) or say "cancel omb" to drop it.`
        : `Resume it with \`claude --continue\` (same session) or say "cancel omb" to drop it.`)
    );
  }
  parts.push(`Modes: Mr.Beads ('omb') | Mr.Fast ('mr.fast') | Cancel: 'cancel omb'`);
  try { parts.push(...checkStateFiles([join(getSystemRoot(host), "config.json"), ...(!pi ? [join(projectStateRoot, "session.json")] : []), STATE_FILE].filter(Boolean))); } catch { /* best effort */ }

  // Inject model config profile / overrides if non-default config exists
  let config = null;
  try {
    config = loadConfig(host);
    const profile = config.profile || DEFAULT_PROFILE;
    const baseModels = MODEL_PROFILES[profile] || DEFAULT_MODELS;
    const overrides = [];
    for (const [role, model] of Object.entries(config.models)) {
      if (model !== baseModels[role]) {
        overrides.push(`${role}=${model}`);
      }
    }
    if (profile !== DEFAULT_PROFILE && overrides.length > 0) {
      const resolved = Object.entries(config.models).map(([r, m]) => `${r}=${m}`).join(", ");
      parts.push(`[Model Config] Profile: ${profile} | Custom model overrides active: ${overrides.join(", ")} | Resolved: ${resolved}`);
    } else if (profile !== DEFAULT_PROFILE) {
      const resolved = Object.entries(config.models).map(([r, m]) => `${r}=${m}`).join(", ");
      parts.push(`[Model Config] Profile: ${profile} | Resolved: ${resolved}`);
    } else if (overrides.length > 0) {
      parts.push(`[Model Config] Custom model overrides active: ${overrides.join(", ")}`);
    }
  } catch { /* best effort */ }

  // Lane F pre-flight: with enforce.fence on, say now whether a Peer's Bash can run (the enforcer denies it when no fence starts).
  try {
    if ((config ?? loadConfig(host)).enforce.fence === "on") {
      const f = probeFence(fenceTargets(cwd, host), host);
      parts.push(f.ok
        ? `[oh-my-beads] fence: on (${f.backend}). A Peer's Bash runs with .beads and the OMB state root read-only; cd does not persist between its Bash calls.`
        : `[oh-my-beads] fence: unavailable (${f.reason}). enforce.fence is on, so a Peer's Bash is refused. Set enforce.fence to "off" in ~/.oh-my-beads/config.json or run on a host with Landlock or bwrap.`);
    }
  } catch { /* best effort */ }

  // Post-compaction auto-resume: load checkpoint + handoff
  if (source === "compact" && stateDir) {
    const checkpoint = readJson(join(stateDir, "checkpoint.json"));
    const projectHandoffsDir = join(cwd, ".oh-my-beads", "handoffs");
    const handoff = getLatestHandoff([HANDOFFS_DIR, projectHandoffsDir]);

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

      // Worker prompt recovery: inject worker prompt file path(s) during execution phase
      const wpFiles = Array.isArray(checkpoint.worker_prompt_files) && checkpoint.worker_prompt_files.length > 0
        ? checkpoint.worker_prompt_files
        : (checkpoint.worker_prompt_file ? [checkpoint.worker_prompt_file] : []);
      if (wpFiles.length === 1) {
        parts.push(
          `\n[WORKER PROMPT RECOVERY] Re-read your bead assignment from: ${wpFiles[0]}` +
          `\nIf you are a Worker and lost context about your assigned bead, read this file immediately.`
        );
      } else if (wpFiles.length > 1) {
        parts.push(
          `\n[WORKER PROMPT RECOVERY] Re-read active bead assignments from:` +
          `\n${wpFiles.map((f) => `  - ${f}`).join("\n")}` +
          `\nIf you are a Worker and lost context about your assigned bead, read your bead file immediately.`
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
      const compactMode = activeState?.mode || checkpoint?.session?.mode || checkpoint?.mode || "mr.beads";
      if (compactMode === "mr.fast") {
        parts.push(
          `\nRESUME STEPS:` +
          `\n1. Run: node scripts/state-tools/state-bridge.cjs status (for current phase)` +
          `\n2. Read AGENTS.md for workflow rules` +
          `\n3. Continue the Mr.Fast workflow from the phase indicated above`
        );
      } else {
        parts.push(
          `\nRESUME STEPS:` +
          `\n1. Run: node scripts/state-tools/state-bridge.cjs status (for current phase)` +
          `\n2. Read AGENTS.md for workflow rules` +
          `\n3. Check beads_village ls(status="ready") for next work` +
          `\n4. Continue from the phase indicated above`
        );
      }
    }
  }

  // Check for active session (startup or resume) — mode-specific handling
  if (source !== "compact" && activeState) {
    const mode = activeState.mode || "mr.beads";
    const modeLabel = mode === "mr.fast" ? "Mr.Fast" : "Mr.Beads";
    const phase = activeState.current_phase || activeState.phase || "unknown";

    if (mode === "mr.fast") {
      // Mr.Fast resume path: offer resume or cancel
      const elapsed = formatElapsed(activeState.started_at || activeState.startedAt, host);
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
      resumeInfo += `\n  2. Cancel — say "cancel mrfast" (or "cancel omb") to clear state and start fresh`;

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

  return buildHookOutput(HOOK_EVENT, parts.join("\n"));
}
