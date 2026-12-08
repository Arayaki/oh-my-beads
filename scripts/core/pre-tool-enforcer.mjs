/**
 * oh-my-beads pre-tool enforcer.
 *
 * Enforces tool access control per agent role as defined in AGENTS.md.
 * Also includes a Bash permission handler for dangerous commands.
 *
 * Role matrix:
 * | Agent            | NEVER use                                            |
 * |------------------|------------------------------------------------------|
 * | Master           | Edit (Write restricted to .oh-my-beads/ paths)       |
 * | Scout            | Edit, reserve, claim, done (Write→CONTEXT.md) |
 * | Fast Scout       | Write, Edit, reserve, claim, done, Agent (read-only) |
 * | Architect        | Edit, reserve, claim, done (Write→plans/ only)       |
 * | Worker           | graph, add, assign, done, Agent, AskUserQuestion     |
 * | Reviewer         | Write, Edit, reserve, release, claim, done, Agent    |
 * | Explorer         | Write, Edit, Agent                                   |
 * | Executor         | Agent, AskUserQuestion                               |
 * | Verifier         | Write, Edit, Agent                                   |
 * | Code-Reviewer    | Write, Edit, Agent                                   |
 * | Security-Reviewer| Write, Edit, Agent                                   |
 * | Test-Engineer    | Agent (can Write/Edit test files only)                |
 *
 * Bash safeguards (all roles):
 * - Block: rm -rf /, drop database, format commands
 * - Warn: git push --force, git reset --hard
 *
 * Mr.Beads gates (spec W7; active session with mode "mr.beads" only, Mr.Fast and
 * inactive sessions pass untouched). Order:
 *   Bash safety, state-owner, close-bypass, done gate, spawn rule + review spawn,
 *   supervisor gate, then role detection and role tables.
 * A hook error in a gate allows the call (a gate must not strand a session).
 * Under OMB_SUPERVISOR_RUN=1 (the headless Supervisor child) only Bash safety and the
 * supervisor role table apply.
 */

import { join, resolve, sep, dirname, basename } from "path";
import { existsSync, statSync, lstatSync, realpathSync, readlinkSync, accessSync, constants as FS } from "fs";
import { resolveStateDir, getProjectStateRoot, getSystemRoot } from "../state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, getQuietLevel, stripAgentPrefix, beadsVillageCommand } from "../helpers.mjs";
import { getEnforceConfig, getSupervisorConfig, loadConfig } from "../config.mjs";
import { appendTelemetry, extractRuleId, isTelemetryEnabled } from "../telemetry.mjs";
import { readReview, updateReview, evaluateDoneGate, readHealth, updateHealth, withLock } from "../review-state.mjs";
import { gateCheck } from "../supervisor-launch.mjs";
import { beadCliCalls, isBeadRead, isHelpCall, beadsWriteTarget, fenceEscapeLaunchers } from "../bash-beads.mjs";
import { fenceTargets, probeFence, wrapFence } from "../fence.mjs";
import { userBashVerdict, hasBashRules } from "../perm-rules.mjs";
import { workflowSelection, ROOT_ROLES } from "./workflow.mjs";
import { readTranscript } from "./host.mjs";

// The pi host is passed on to the state and gate helpers; the CC call keeps the exact argument list it always had.
const hostArg = (host) => (host?.kind === "pi" ? host : undefined);

// OMB_SUPERVISOR_RUN and OMB_AGENT_ROLE are CC-only overrides. A pi caller never gets authority from an inherited variable.
const supervisorRun = (host) => host?.kind !== "pi" && host?.env?.OMB_SUPERVISOR_RUN === "1";
const isThenable = (v) => !!v && typeof v.then === "function";

// --- State effects ---
// The evaluator is read-only in the protected (strict) mode: a write the CC hook makes while it decides is recorded as an
// effect instead, and the root applies the effects only after an `allow` that is still inside its deadline.
const EFFECT_KINDS = new Set(["health-fact", "review-round-mismatch", "review-seat-spawn", "agent-spawn"]);

function performEffect(effect, host) {
  if (effect.kind === "health-fact") {
    updateHealth(effect.stateDir, (h) => { h.facts = h.facts || []; if (!h.facts.includes(effect.fact)) h.facts.push(effect.fact); }, hostArg(host));
  } else if (effect.kind === "review-round-mismatch") {
    updateReview(effect.stateDir, effect.id, (r) => {
      r.facts = r.facts || [];
      r.facts.push({ fact: "round-mismatch", detail: `prompt ${effect.round}, plan ${r.round}`, at: effect.at });
    }, hostArg(host));
  } else if (effect.kind === "review-seat-spawn" || effect.kind === "agent-spawn") {
    const trackingFile = join(effect.stateDir, "subagent-tracking.json");
    withLock(join(effect.stateDir, "subagent-tracking.lock"), () => {
      const tracking = readJson(trackingFile) || { agents: [] };
      if (!Array.isArray(tracking.agents)) tracking.agents = [];
      if (!Array.isArray(tracking.pending_spawns)) tracking.pending_spawns = [];
      const item = effect.kind === "review-seat-spawn"
        ? {
          role: effect.role,
          bead: effect.bead ?? null,
          round: effect.round ?? null,
          mode: effect.mode ?? null,
          ...(effect.model ? { model: effect.model } : {}),
          at: effect.at,
        }
        : {
          role: effect.role,
          model: effect.model,
          at: effect.at,
        };
      tracking.pending_spawns.push(item);
      if (tracking.pending_spawns.length > 50) tracking.pending_spawns = tracking.pending_spawns.slice(-50);
      writeJsonAtomic(trackingFile, tracking, hostArg(host));
    }, { now: host?.now, tries: 25, waitMs: 15 });
  }
}

/**
 * Apply the effects a protected evaluation planned. Each one is validated (known kind, a state directory under the
 * system root, a plain bead id); a bad or failing effect is skipped, it never fails the call.
 * @returns {number} how many were applied
 */
export function applyEffects(effects, host) {
  let applied = 0;
  if (!Array.isArray(effects)) return applied;
  const root = getSystemRoot(host);
  for (const effect of effects) {
    try {
      if (!effect || typeof effect !== "object" || !EFFECT_KINDS.has(effect.kind)) continue;
      if (typeof effect.stateDir !== "string" || !effect.stateDir || !inside(resolve(effect.stateDir), root)) continue;
      if (effect.kind === "health-fact" && effect.fact !== "gate-blind") continue;
      if (effect.kind === "review-round-mismatch" && !(typeof effect.id === "string" && /^[^/\\\0\s]+$/.test(effect.id) && ![".", ".."].includes(effect.id)
        && Number.isInteger(effect.round) && typeof effect.at === "string")) continue;
      if (effect.kind === "review-seat-spawn" && !(typeof effect.role === "string" && REVIEW_SEATS.has(effect.role)
        && (effect.bead === null || effect.bead === undefined || typeof effect.bead === "string")
        && (effect.round === null || effect.round === undefined || Number.isInteger(effect.round))
        && (effect.mode === null || effect.mode === undefined || typeof effect.mode === "string")
        && (effect.model === null || effect.model === undefined || typeof effect.model === "string")
        && typeof effect.at === "string")) continue;
      if (effect.kind === "agent-spawn" && !(typeof effect.role === "string" && !!ROLE_RESTRICTIONS[effect.role]
        && typeof effect.model === "string" && effect.model.trim() !== ""
        && typeof effect.at === "string")) continue;
      performEffect(effect, host);
      applied++;
    } catch { /* telemetry only */ }
  }
  return applied;
}

// --- Role Restrictions ---
// Canonical beads-village tool name. Incoming names are canonicalised with
// canonicalToolName() so both `mcp__beads-village__X` and
// `mcp__plugin_oh-my-beads_beads-village__X` hit the same deny list entry.
const BV = (name) => `mcp__beads-village__${name}`;
function canonicalToolName(toolName) {
  const cmd = beadsVillageCommand(toolName);
  return cmd ? BV(cmd) : toolName;
}

// Only Master (main thread) closes, creates, assigns, defers or deletes beads (PR-01, RR2-08). Every Peer
// role carries these in its deny list; runGates denies them for any subagent as a second layer.
// #17: also `sync` (flushes and imports the JSONL) and `doctor` (may repair the database).
// Row 21: 200,000 (was 1,000,000). Measured on the hook, a worst shape (`env -S -S ` repeated) takes about 0.43 s at 200,000 and 2.0 s at 1,000,000, with
// fence on and user rules about 0.9 s: the old cap left no margin under the 5 s hook limit on a slower host. A real command is far below it; big data goes through Write.
const MAX_PEER_COMMAND = 200_000;
// beads-village 2.x: `reclaim` takes a claim from another agent and `update` rewrites a bead (plan, notes, acceptance), so both are Master-only too.
const MASTER_ONLY = [BV("done"), BV("add"), BV("assign"), BV("cleanup"), BV("defer"), BV("undefer"), BV("sync"), BV("doctor"), BV("reclaim"), BV("update")];
// `batch` (2.x) runs other tools inside one call, so none of the per-tool gates below would see them: no caller may use it in an active
// Mr.Beads session (no OMB skill or agent names it).
const BATCH = BV("batch");
// A subagent may call only these beads-village tools (2.1.0 lists 30, 34 with `bv`). Anything else, known or added by a later release, is refused until it is
// listed here: a new tool must not start out open. The role tables narrow this further (Scout: no claim or reserve, Worker: no graph ...).
const PEER_BV_ALLOW = new Set(["init", "ls", "show", "find", "resume", "claim", "reserve", "release", "reservations", "msg", "inbox", "search_messages",
  "ack_message", "status", "search", "stale", "changelog", "graph", "bv_insights", "bv_plan", "bv_priority", "bv_diff"].map(BV));

const ROLE_RESTRICTIONS = {
  master: {
    deny: ["Edit", "MultiEdit", BV("reserve"), BV("release")],
    msg: "Master NEVER edits source code directly — delegate to Workers. Write is allowed only for .oh-my-beads/ state/plan files.",
    // Master writes only under <cwd>/.oh-my-beads/ (real path) and never under the hook-owned
    // project state root (a function: it needs the hook's cwd).
    fileRestriction: (filePath, cwd, host) => {
      if (!filePath) return false;
      const abs = resolve(cwd, filePath);
      const real = realResolve(abs);
      return inside(real, realResolve(join(cwd, ".oh-my-beads")))
        && !insideReal(abs, getProjectStateRoot(cwd, host));
    },
  },
  scout: {
    deny: ["Edit", "MultiEdit", "NotebookEdit", "Agent", "AskUserQuestion", BV("reserve"), BV("release"), BV("claim"), BV("ls"), ...MASTER_ONLY],
    msg: "Scout is read-only except for CONTEXT.md output. Master spawns Explorers.",
    fileRestriction: (filePath, cwd) => {
      if (!filePath) return false;
      const real = realResolve(resolve(cwd, filePath));
      const histRoot = realResolve(join(cwd, ".oh-my-beads", "history"));
      if (!inside(real, histRoot)) return false;
      const rel = real.slice(histRoot.length + (histRoot.endsWith(sep) ? 0 : 1));
      return /^[^/\\]+[/\\]CONTEXT\.md$/.test(rel);
    },
  },
  architect: {
    deny: ["Edit", "MultiEdit", "NotebookEdit", "Agent", BV("reserve"), BV("release"), BV("claim"), ...MASTER_ONLY],
    msg: "Architect does not write code, only plans. Master spawns Explorers and creates beads.",
    fileRestriction: (filePath, cwd) => {
      if (!filePath) return false;
      const real = realResolve(resolve(cwd, filePath));
      return inside(real, realResolve(join(cwd, ".oh-my-beads", "plans")))
        || inside(real, realResolve(join(cwd, ".oh-my-beads", "plan")));
    },
  },
  "testcase-author": {
    deny: ["Edit", "MultiEdit", "NotebookEdit", "Agent", BV("reserve"), BV("release"), BV("claim"), ...MASTER_ONLY],
    msg: "Testcase Author does not write code, only test specifications. Master spawns Explorers and creates beads.",
    fileRestriction: (filePath, cwd) => {
      if (!filePath) return false;
      const real = realResolve(resolve(cwd, filePath));
      return inside(real, realResolve(join(cwd, ".oh-my-beads", "plans")))
        || inside(real, realResolve(join(cwd, ".oh-my-beads", "plan")));
    },
  },
  worker: {
    deny: [BV("graph"), ...MASTER_ONLY, "Agent", "AskUserQuestion"], // RR2-07: the Worker calls ls(status="ready")
    msg: "Worker must not orchestrate or close beads.",
  },
  reviewer: {
    deny: ["Write", "Edit", "MultiEdit", "NotebookEdit", BV("reserve"), BV("release"), BV("claim"), ...MASTER_ONLY, "Agent"],
    msg: "Reviewer is read-only.",
  },
  explorer: {
    deny: ["Write", "Edit", "MultiEdit", "NotebookEdit", BV("reserve"), BV("release"), BV("claim"), "Agent", ...MASTER_ONLY],
    msg: "Explorer is read-only.",
  },
  executor: {
    deny: ["Agent", "AskUserQuestion"],
    msg: "Executor must not spawn sub-agents or ask user questions.",
  },
  verifier: {
    deny: ["Write", "Edit", "MultiEdit", "NotebookEdit", BV("reserve"), BV("release"), BV("claim"), "Agent", ...MASTER_ONLY],
    msg: "Verifier is read-only.",
  },
  "code-reviewer": {
    deny: ["Write", "Edit", "MultiEdit", "NotebookEdit", BV("reserve"), BV("release"), BV("claim"), "Agent", ...MASTER_ONLY],
    msg: "Code Reviewer is read-only.",
  },
  "security-reviewer": {
    deny: ["Write", "Edit", "MultiEdit", "NotebookEdit", BV("reserve"), BV("release"), BV("claim"), "Agent", ...MASTER_ONLY],
    msg: "Security Reviewer is read-only.",
  },
  "fast-scout": {
    deny: ["Write", "Edit", "MultiEdit", "NotebookEdit", BV("reserve"), BV("release"), BV("claim"), ...MASTER_ONLY, "Agent"],
    msg: "Fast Scout is strictly read-only. Return a structured inline brief in your final message.",
  },
  "test-engineer": {
    deny: [BV("graph"), "Agent", "AskUserQuestion", ...MASTER_ONLY],
    msg: "Test Engineer must not spawn sub-agents, ask user questions, or close beads.",
    // Note: test-engineer CAN use Write/Edit, but only on test files under <cwd>.
    // AUD-18: test-engineer owns standalone Disposition: TestEngineer beads and may call
    // ls, show, claim, reserve, release, msg, inbox (permitted via PEER_BV_ALLOW).
    fileRestriction: (filePath, cwd) => {
      if (!filePath) return false;
      const real = realResolve(resolve(cwd, filePath));
      const realCwd = realResolve(cwd);
      if (!inside(real, realCwd)) return false;
      const rel = real.slice(realCwd.length + (realCwd.endsWith(sep) ? 0 : 1));
      return /\.(?:test|spec)\.[^/\\]+$/.test(rel) || /(?:^|[/\\])(?:tests?|__tests__)[/\\]/.test(rel);
    },
  },
  supervisor: {
    deny: ["Edit", "MultiEdit", "NotebookEdit", "Agent", "AskUserQuestion", BATCH,
      BV("reserve"), BV("release"), BV("claim"), ...MASTER_ONLY],
    msg: "Supervisor observes only. It writes its report and nothing else.",
    fileRestriction: (filePath, cwd, host) => {
      if (!filePath) return false;
      const abs = resolve(cwd, filePath);
      const real = realResolve(abs);
      return /(?:^|[/\\])\.oh-my-beads[/\\]history[/\\][^/\\]+[/\\]supervisor-\d+\.md$/.test(real)
        && !insideReal(abs, getProjectStateRoot(cwd, host));
    },
  },
};

const REVIEW_SEATS = new Set(["reviewer", "verifier", "code-reviewer", "security-reviewer"]);

/** True when `child` is `parent` or below it (both absolute). */
function inside(child, parent) {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/**
 * PR3-06: the path as the file system sees it. realpath of the deepest existing ancestor plus the rest of the names, so a
 * file that does not exist yet still resolves; a dangling symlink is followed by hand (a Write creates its target).
 */
function realResolve(p, hops = 0) {
  const abs = resolve(p);
  const rest = [];
  let cur = abs;
  for (;;) {
    try { return join(realpathSync(cur), ...rest); } catch { /* not there, or dangling: go on below */ }
    try {
      if (hops < 40 && lstatSync(cur).isSymbolicLink()) return join(realResolve(resolve(dirname(cur), readlinkSync(cur)), hops + 1), ...rest);
    } catch { /* no entry */ }
    const up = dirname(cur);
    if (up === cur) return abs;
    rest.unshift(basename(cur));
    cur = up;
  }
}

/** `child` is `parent` or below it, by name or by real path (both sides resolved, so a cwd under a symlink works). */
function insideReal(child, parent) {
  return inside(child, parent) || inside(realResolve(child), realResolve(parent));
}

// AUD-11: Read-only Bash allowlist for role === "supervisor" (both headless and user-run /oh-my-beads:supervise).
// Rejects all shell chaining, redirection, subshells, and command substitution before matching allowed read-only forms.
const SUPERVISOR_SHELL_META_RE = /[\r\n;&|<>`]|\$\(/;
const SUPERVISOR_GIT_RE = /^git\s+(?:-C\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s+)?(?:diff\s+--stat|status(?:\s+(?:--short|-s))?|log(?:\s+(?:--oneline|-n\s+\d+|--max-count=\d+|--stat|--no-decorate))*)$/;
const SUPERVISOR_BR_RE = /^br\s+(?:list|show)(?:\s+(?:"[^"$`\\]*"|'[^']*'|[^\s"'$`\\]+))*$/;
const SUPERVISOR_STATE_BRIDGE_RE = /^node\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s+list(?:\s+--cwd\s+(?:"[^"$`\\]+"|'[^']+'|[^\s"'$`\\]+))?$/;
const SUPERVISOR_RESERVE_RE = /^node\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s+--reserve(?:\s+(?:--state-dir|--cwd)\s+(?:"[^"$`\\]+"|'[^']+'|[^\s"'$`\\]+))*$/;

function isSafePluginScriptPath(rawPath, suffixRe) {
  if (!rawPath || rawPath.includes("..")) return false;
  const stripped = rawPath.replace(/^\$(?:\{CLAUDE_PLUGIN_ROOT\}|CLAUDE_PLUGIN_ROOT)(?=[/\\])/, "");
  if (stripped.includes("$")) return false;
  return suffixRe.test(stripped);
}

function isSupervisorAllowedBash(command, cwd) {
  if (typeof command !== "string") return false;
  const cmd = command.trim();
  if (!cmd || SUPERVISOR_SHELL_META_RE.test(cmd)) return false;

  const gitM = SUPERVISOR_GIT_RE.exec(cmd);
  if (gitM) {
    const dir = gitM[1] ?? gitM[2] ?? gitM[3];
    if (dir !== undefined) {
      if (dir.includes("$") || dir.includes("..")) return false;
      if (realResolve(resolve(cwd, dir)) !== realResolve(cwd)) return false;
    }
    return true;
  }

  if (SUPERVISOR_BR_RE.test(cmd)) return true;

  const sbM = SUPERVISOR_STATE_BRIDGE_RE.exec(cmd);
  if (sbM) {
    return isSafePluginScriptPath(sbM[1] ?? sbM[2] ?? sbM[3], /(?:^|[/\\])scripts[/\\]state-tools[/\\]state-bridge\.cjs$/);
  }

  const resM = SUPERVISOR_RESERVE_RE.exec(cmd);
  if (resM) {
    return isSafePluginScriptPath(resM[1] ?? resM[2] ?? resM[3], /(?:^|[/\\])scripts[/\\]supervisor-launch\.mjs$/);
  }

  return false;
}

/** AUD-11: Detect Scout spawn mode (`exploration` vs `synthesis`) when available. */
function detectScoutSpawnMode(data, host, options) {
  if (host.kind === "pi") {
    const m = options?.workflow?.mode;
    return typeof m === "string" && m.trim() ? m.trim().toLowerCase() : null;
  }
  const tp = typeof data.agent_transcript_path === "string" ? data.agent_transcript_path : "";
  if (!tp) return null;
  const transcript = readTranscript(tp, host);
  const lines = Array.isArray(transcript?.lines) ? transcript.lines.slice(0, 5) : [];
  for (const line of lines) {
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const strings = [];
    const walk = (v) => { if (typeof v === "string") strings.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
    walk(obj);
    for (const t of strings) {
      const m = /^(?:## )?MODE:\s*(\S+)/im.exec(t);
      if (m) return m[1].trim().toLowerCase();
    }
  }
  return null;
}

const FILE_WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
// #16b: `Monitor` (Claude Code 2.1.332) runs `tool_input.command` as a shell command and follows the Bash permission
// rules. A `ws` input (WebSocket watch) has no command. Every Bash check below also applies to Monitor.
const isShellTool = (toolName) => toolName === "Bash" || toolName === "Monitor";
const PROTECTED_TOOL_RE = /^(?:Bash|Monitor|PowerShell|mcp__.*beads.*)$/;
const isProtectedTool = (rawName, canonName) =>
  PROTECTED_TOOL_RE.test(rawName) || PROTECTED_TOOL_RE.test(canonName);

// --- Dangerous Bash Commands ---
const BASH_BLOCKLIST = [
  { pattern: /rm\s+(-[a-zA-Z]*f[a-zA-Z]*\s+)?\/\s*$/,   reason: "Refusing rm on root filesystem" },
  { pattern: /rm\s+-rf\s+\/(?!\S)/,                        reason: "Refusing rm -rf /" },
  // RR2-01: the old `(-[a-zA-Z]*[rf][a-zA-Z]*\s+)*` matched `-rrrr` in n ways per option, 2^n on a failed match.
  // `-[a-zA-Z]+` matches an option in one way (the rule also covers `rm -v /*`).
  { pattern: /rm\s+(?:-[a-zA-Z]+\s+)*\/\*/,                  reason: "Refusing rm on root glob" },
  { pattern: /--no-preserve-root/,                          reason: "Refusing --no-preserve-root" },
  { pattern: /find\s+\/\s+.*-delete/,                       reason: "Refusing find / -delete" },
  { pattern: /mkfs\b/,                                     reason: "Refusing filesystem format" },
  { pattern: /dd\s+.*of=\/dev\//,                          reason: "Refusing dd to device" },
  { pattern: /:(){ :|:& };:/,                              reason: "Refusing fork bomb" },
  { pattern: /DROP\s+DATABASE/i,                            reason: "Refusing DROP DATABASE" },
  { pattern: /DROP\s+TABLE/i,                               reason: "Refusing DROP TABLE" },
  { pattern: />\s*\/dev\/sd[a-z]/,                          reason: "Refusing write to block device" },
];

const BASH_WARNINGS = [
  { pattern: /git\s+push\s+.*--force/,   warning: "Force push detected. Confirm with user first." },
  { pattern: /git\s+reset\s+--hard/,     warning: "Hard reset detected. This discards uncommitted changes." },
  { pattern: /git\s+clean\s+-[a-zA-Z]*f/, warning: "Git clean -f detected. This deletes untracked files." },
  { pattern: /npm\s+publish/,            warning: "npm publish detected. Confirm with user first." },
];

// --- Helpers ---
/**
 * Role from hook input `agent_type` (present only inside a subagent; plugin
 * agents report `oh-my-beads:<name>`). OMB_AGENT_ROLE is a fallback only.
 * Main thread (no agent_type) → null (master/unrestricted).
 * @returns {{role: string|null, fromAgentType: boolean, omb: boolean}}
 */
function detectRole(data, host) {
  // The headless Supervisor child always runs under the supervisor role table.
  if (supervisorRun(host)) return { role: "supervisor", fromAgentType: false, omb: true };
  const agentType = typeof data.agent_type === "string" ? data.agent_type : "";
  if (agentType) {
    const name = stripAgentPrefix(agentType);
    if (name && ROLE_RESTRICTIONS[name]) {
      return { role: name, fromAgentType: true, omb: agentType.toLowerCase().startsWith("oh-my-beads:") };
    }
  }

  const envRole = host.kind === "pi" ? undefined : host.env.OMB_AGENT_ROLE;
  if (envRole) {
    const normalized = envRole.toLowerCase().replace(/_/g, "-");
    if (ROLE_RESTRICTIONS[normalized]) return { role: normalized, fromAgentType: false, omb: true };
  }

  return { role: null, fromAgentType: false, omb: false };
}

function extractBashCommand(data) {
  return data.tool_input?.command ?? null;
}

function extractFilePath(data) {
  return data.tool_input?.file_path
    ?? data.tool_input?.notebook_path
    ?? null;
}

function decisionOutput(decision, reason, host) {
  const quiet = getQuietLevel(host);
  if (decision === "block") {
    // PreToolUse deny: only hookSpecificOutput.permissionDecision/Reason (top-level decision/reason are deprecated).
    // Blocks are always emitted regardless of quiet level (critical).
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `[oh-my-beads] ${reason}`,
      },
    };
  }
  if (decision === "warn") {
    // Warnings suppressed at quiet level 2
    if (quiet >= 2) return { continue: true, hookSpecificOutput: { hookEventName: "PreToolUse" } };
    return {
      continue: true,
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext: `WARNING: ${reason}`,
      },
    };
  }
  return { continue: true, hookSpecificOutput: { hookEventName: "PreToolUse" } };
}

// --- Mr.Beads gates (spec W7) ---

// RR-01: bead CLI calls in Bash are parsed (scripts/bash-beads.mjs), not matched by literal string.
// shortcut: a blocklist for an honest model, not a boundary (see the list in bash-beads.mjs: a program name
// built at run time, a script over 64 KB, an alias, a remote shell). Upgrade only with an OS sandbox.
const MASTER_BASH_DENY_SUBS = new Set(["close", "done", "delete"]);
// RR-02: the verb may follow options (`--session-id s1 write`), so match it anywhere in the segment.
// RR2-01: tested per segment (split first), not by one regex with a `[^...]*` tail from every occurrence (quadratic).
const STATE_BRIDGE_WRITE_SEG_RE = /\b(?:write|clear)\b/;
const stateBridgeWrite = (command) => command.split(/[\n;&|]/).some((seg) => seg.includes("state-bridge.cjs") && STATE_BRIDGE_WRITE_SEG_RE.test(seg));
const BASH_WRITE_RE = /(?<![0-9&>])>|\b(?:rm|mv|cp|tee|truncate|dd|ln|install|touch|chmod|mkfifo|mknod|sed\s+-[a-z]*i|node|python3?|perl|ruby)\b/;
// RR2-06: `.beads` (the bead database) is Master-only for a Peer; reads stay allowed.
const BEADS_PATH_RE = /\.beads(?![\w-])/;
const BEADS_BASH_WRITE_RE = /\bgit\s+(?:-\S+\s+)*(?:checkout|restore|stash|reset|clean)\b/;
// RR2-10: the user-level state home (`~/.oh-my-beads`, `$OMB_HOME`), not the project's own `.oh-my-beads/` and not an env override (`OMB_HOME=/tmp/...`).
const OMB_HOME_RE = /\bOMB_HOME\b(?!=)|(?:~|\$\{?HOME\}?|\/home\/[^/\s]+|\/Users\/[^/\s]+|\/root)\/\.oh-my-beads/;
// AUD-12: project-level Claude settings and MCP config are protected for Peers in Bash too (matching file-tool guard when fence is off).
const PROTECTED_CONFIG_RE = /(?:^|[\s/'"=>])(?:\.claude\/settings[^/\s'"]*\.json|\.mcp\.json)(?=$|[\s'"&|;)`])/;
function protectedConfigAllExist(command, cwd) {
  const re = /(?:^|[\s/'"=>])([^\s'"&|;)`]*(?:\.claude\/settings[^/\s'"]*\.json|\.mcp\.json))(?=$|[\s'"&|;)`])/g;
  const paths = [];
  let m;
  while ((m = re.exec(command)) !== null) paths.push(m[1]);
  return paths.length > 0 && paths.every((p) => existsSync(resolve(cwd, p)));
}
const FIND_DELETE_RE = /\bfind\b[^\n]*-delete\b/;
const AP1_RE = /expected verdict|should (?:pass|approve)|prior findings:/i;

/**
 * AUD-09: strip markdown `## Acceptance Criteria` (or deeper heading) sections
 * before testing AP1_RE so pasted criteria ("tests should pass", "admin should approve")
 * do not falsely block legitimate Round 1 review spawns, while preserving AP-1
 * bias detection elsewhere in the brief.
 */
function stripAcceptanceCriteria(prompt) {
  const lines = String(prompt).split(/\r?\n/);
  const out = [];
  let skipLevel = 0;
  for (const line of lines) {
    const hm = /^\s*(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (hm) {
      const level = hm[1].length;
      const title = hm[2].replace(/[:#]+$/, "").trim().toLowerCase();
      if (skipLevel > 0) {
        if (level <= skipLevel) skipLevel = 0;
        else continue;
      }
      if (title === "acceptance criteria") {
        skipLevel = level;
        continue;
      }
    }
    if (skipLevel === 0) out.push(line);
  }
  return out.join("\n");
}

/** Session context for the gates; `beads` is true only for an active mr.beads session. */
function sessionContext(data, x) {
  const cwd = data.cwd || x.host.projectDir;
  const { stateDir, canWrite } = x.loc();
  // pi: a fresh unbound root has no state directory yet, so no session and no gates.
  const session = stateDir ? readJson(join(stateDir, "session.json")) : null;
  // B1: a live Mr.Beads session that is switched off (SessionEnd, not a cancel): its gates do not run, so say it on a bead write.
  const switchedOff = !!session && session.active === false && session.mode === "mr.beads"
    && !!session.current_phase && !TERMINAL_PHASES.has(session.current_phase) && !/cancel/i.test(String(session.deactivated_reason || ""));
  return { cwd, S: stateDir, canWrite, beads: !!(session?.active && session.mode === "mr.beads"), switchedOff };
}

const TERMINAL_PHASES = new Set(["complete", "completed", "failed", "cancelled", "canceled", "fast_complete"]);

/**
 * Run the Mr.Beads gates. Returns { type: "deny"|"warn", reason } or null (no objection).
 * Any exception allows: a gate must not strand a session.
 */
function runGates(data, toolName, x) {
  const { host } = x;
  const ctx = sessionContext(data, x);
  if (!ctx.beads) {
    // pi: the done gate has no CC compatibility fallback; an inactive or unbound session cannot close a bead.
    if (host.kind === "pi" && toolName === BV("done")) return { type: "deny", reason: "DONE-GATE: no active Mr.Beads session is verified for this workflow" };
    // B1: warn only, never deny (a project that does not use Mr.Beads must keep working). Parsed only for a switched-off session.
    if (ctx.switchedOff) {
      const write = MASTER_ONLY.includes(toolName) || toolName === BATCH
        || (isShellTool(toolName) && beadCliCalls(extractBashCommand(data), { cwd: ctx.cwd, host }).some((c) => !isBeadRead(c)));
      if (write) return { type: "warn", reason: "OMB-STATE: this Mr.Beads session is switched off (active:false), so the bead gates (CLOSE-BYPASS, DONE-GATE) are NOT checking this call. Resume it with `claude --continue` (same session) or say \"cancel omb\" to drop it." };
    }
    return null;
  }
  const { cwd, S } = ctx;
  const input = data.tool_input || {};

  // 1. State owner: hook-owned files under the project state root.
  if (FILE_WRITE_TOOLS.has(toolName)) {
    const fp = extractFilePath(data);
    if (fp && insideReal(resolve(cwd, fp), getProjectStateRoot(cwd, host))) {
      return { type: "deny", reason: "STATE-OWNER: system state is hook-owned" };
    }
  }

  // 1-peer. P2-3: a Peer file tool may not write the hook's own configuration or the user's Claude settings: the state
  //    home (all of OMB_HOME: config.json, doneGate off), ~/.claude, the plugin itself, `<cwd>/.claude/settings*.json`
  //    and `<cwd>/.mcp.json`. Wider than the project state root on purpose, for a Peer only; Master is not touched.
  //    AUD-13: in `--plugin-dir <this repo>` dev mode (`cwd` is the plugin root or inside it), skip pluginRoot
  //    consistently with fence.mjs so Peers can edit the repo while installed plugins outside `cwd` stay denied.
  if (FILE_WRITE_TOOLS.has(toolName) && data.agent_id) {
    const fp = extractFilePath(data);
    if (fp) {
      const abs = resolve(cwd, fp);
      const real = realResolve(abs);
      const pluginRoot = host.kind === "pi" ? host.pluginRoot : host.env.CLAUDE_PLUGIN_ROOT;
      const includePlugin = pluginRoot && !insideReal(resolve(cwd), pluginRoot);
      const roots = (host.kind === "pi"
        ? [getSystemRoot(host), host.configDir, includePlugin ? pluginRoot : null]
        : [getSystemRoot(host), join(host.homeDir, ".claude"), includePlugin ? pluginRoot : null]).filter(Boolean);
      const claudeDir = realResolve(join(cwd, ".claude"));
      if (roots.some((r) => insideReal(abs, r))
        || (dirname(real) === claudeDir && /^settings.*\.json$/.test(basename(real)))
        || real === realResolve(join(cwd, ".mcp.json"))) {
        return { type: "deny", reason: "STATE-OWNER: a Peer may not write hook state, hook config, Claude settings or the plugin" };
      }
    }
  }

  // 1a. RR2-06: a Peer never edits the bead database (`<cwd>/.beads`) with a file tool; Master may.
  if (FILE_WRITE_TOOLS.has(toolName) && data.agent_id) {
    const fp = extractFilePath(data);
    if (fp && insideReal(resolve(cwd, fp), join(cwd, ".beads"))) {
      return { type: "deny", reason: "BEAD-AUTHORITY: .beads is Master-only" };
    }
  }

  // 1c. P2-2: PowerShell is not bash and the bead parser cannot read it, so a Peer gets no PowerShell at all; Master is warned.
  if (toolName === "PowerShell") {
    return data.agent_id
      ? { type: "deny", reason: "BEAD-AUTHORITY: a Peer may not use PowerShell (the bead guards read bash only); use Bash" }
      : { type: "warn", reason: "PowerShell: the bead guards (CLOSE-BYPASS, state owner) read bash only and do not check this call." };
  }

  // 1b. State owner through Bash (PR-07): a subagent may not write or clear hook-owned state.
  //     Reads stay allowed (the Supervisor reads state). A guard for an honest model, not a boundary.
  if (isShellTool(toolName) && data.agent_id) {
    const command = extractBashCommand(data) || "";
    const root = getProjectStateRoot(cwd, host);
    // RR-02: also a path with a glob or `~` in place of the literal state root.
    // RR2-10: also the state home itself (`cd ~/.oh-my-beads && rm -rf projects`, `$OMB_HOME`, `find ... -delete`).
    const omb = host.env.OMB_HOME;
    const touchesRoot = command.includes(root) || /\.oh-my-beads\/projects\b/.test(command)
      || OMB_HOME_RE.test(command)
      || (PROTECTED_CONFIG_RE.test(command) && ((x.cfg ? x.cfg().enforce : getEnforceConfig(host)).fence !== "on" || !protectedConfigAllExist(command, cwd)))
      || command.includes(join(host.homeDir, ".oh-my-beads")) || (omb && command.includes(omb));
    if (stateBridgeWrite(command) || (touchesRoot && (BASH_WRITE_RE.test(command) || FIND_DELETE_RE.test(command)))) {
      return { type: "deny", reason: "STATE-OWNER: system state is hook-owned" };
    }
    // RR2-06 / #19: a Peer may read `.beads` but not write it: only a write TARGET is denied (see beadsWriteTarget),
    // plus a git restore of it. `br` imports a hand-edited `.beads/issues.jsonl`, so no write case may open.
    if ((BEADS_PATH_RE.test(command) && BEADS_BASH_WRITE_RE.test(command)) || beadsWriteTarget(command)) {
      return { type: "deny", reason: "BEAD-AUTHORITY: .beads is Master-only" };
    }
  }

  // 2. Bead CLI through Bash (RR-01). A Peer (agent_id) may only read beads: close, create, update,
  //    assign, delete and every unknown subcommand are denied. Master may not close outside done().
  if (isShellTool(toolName)) {
    const calls = beadCliCalls(extractBashCommand(data), { cwd, host });
    if (data.agent_id) {
      const bad = calls.find((c) => !isBeadRead(c));
      if (bad?.sub === "config-doubt") {
        const what = bad.key ? `git key or variable ${bad.key} is not on the allowlist` : "this git command sets a config key, a program name or a config file the guard cannot read";
        return { type: "deny", reason: `BEAD-AUTHORITY: only Master closes, creates or assigns beads. This command was refused on doubt: ${what}. A Peer may set user.name, user.email, color.*, core.quotepath and a few yes/no keys (commit.gpgsign, pull.ff, rerere.enabled ...); ask Master for another, or use the flag form of the command` };
      }
      if (bad?.sub === "exec-doubt") {
        return { type: "deny", reason: `BEAD-AUTHORITY: only Master closes, creates or assigns beads. This command was refused on doubt: this ${bad.cli} command runs a command line the guard cannot read (built at run time, too many, or a sed e command or flag). Write the command out, or ask Master` };
      }
      if (bad) return { type: "deny", reason: "BEAD-AUTHORITY: only Master closes, creates or assigns beads" };
    } else if (calls.some((c) => !isHelpCall(c) && (MASTER_BASH_DENY_SUBS.has(c.sub) || (c.sub === "update" && c.rest.some((x) => /^(?:--status=|-s=?)?closed$/i.test(x)))))) {
      return { type: "deny", reason: "CLOSE-BYPASS: use done() after ACCEPT" };
    }
  }

  // 3. Done gate. A subagent that calls done() gets the gate's own reason when the gate
  //    denies; otherwise (gate passes, warns or is blind) it is still denied (PR-01).
  if (toolName === BV("done")) {
    const peer = !!data.agent_id; // only the main thread has no agent_id (spike U6)
    const onlyMaster = { type: "deny", reason: "DONE-GATE: only Master closes beads" };
    const pi = host.kind === "pi";
    let mode = (x.cfg ? x.cfg().enforce : getEnforceConfig(host)).doneGate;
    if (pi) {
      // pi never uses the CC off/warn/blind fallbacks: only a verified root in `deny` mode can pass the gate.
      if (peer) return onlyMaster;
      if (mode !== "deny") return { type: "deny", reason: `DONE-GATE: enforce.doneGate is ${mode}; the pi host runs the done gate only in deny mode` };
    }
    if (mode === "off") return peer ? onlyMaster : null;
    const id = String(input.id ?? "");
    const blind = (readHealth(S).msg_seen || 0) === 0;
    if (blind) {
      if (ctx.canWrite) x.record({ kind: "health-fact", stateDir: S, fact: "gate-blind" });
      if (pi) return { type: "deny", reason: `DONE-GATE: gate-blind: no msg seen by PostToolUse, so ${id || "the bead"} cannot be verified` };
      if (mode === "deny") mode = "warn";
    }
    const settle = (r) => {
      if (r.ok) return peer ? onlyMaster : r.warn ? { type: "warn", reason: r.warn } : null;
      if (peer && mode !== "deny") return onlyMaster;
      return { type: mode === "deny" ? "deny" : "warn", reason: blind ? `${r.reason} (gate-blind: no msg seen by PostToolUse)` : r.reason };
    };
    // The pi rehash is a Promise: it is awaited, never read synchronously. A failed rehash is an error in strict mode and a deny otherwise.
    const r = evaluateDoneGate(S, cwd, id, hostArg(host), pi ? { deadline: x.deadline, signal: x.signal } : undefined);
    if (!isThenable(r)) return settle(r);
    return r.then(settle, (err) => {
      if (x.strict) throw err;
      return { type: "deny", reason: `DONE-GATE: candidate verification failed for ${id} (${err?.message ?? err})` };
    });
  }

  // 3a. `batch` hides its inner calls from every gate here: denied for Master and every Peer.
  if (toolName === BATCH) {
    return { type: "deny", reason: "BEAD-AUTHORITY: batch runs tools past the gates (done, add, assign, msg); call each tool on its own" };
  }

  // 3b. Master-only bead authority for add/assign (PR-01) and cleanup/defer/undefer (RR2-08), any subagent, known role or not.
  if ((toolName === BV("add") || toolName === BV("assign")) && data.agent_id) {
    return { type: "deny", reason: "BEAD-AUTHORITY: only Master creates or assigns beads" };
  }
  if ((toolName === BV("cleanup") || toolName === BV("defer") || toolName === BV("undefer")) && data.agent_id) {
    return { type: "deny", reason: "BEAD-AUTHORITY: only Master cleans up, defers or undefers beads" };
  }
  if ((toolName === BV("sync") || toolName === BV("doctor")) && data.agent_id) {
    return { type: "deny", reason: "BEAD-AUTHORITY: only Master syncs or repairs the bead database" };
  }
  if ((toolName === BV("reclaim") || toolName === BV("update")) && data.agent_id) {
    return { type: "deny", reason: "BEAD-AUTHORITY: only Master reclaims a claim or updates a bead" };
  }
  // Fail closed: a beads-village tool a subagent may not use unless it is listed (a new release adds tools; village_tui is a dashboard).
  if (data.agent_id && beadsVillageCommand(toolName) && !PEER_BV_ALLOW.has(toolName)) {
    return { type: "deny", reason: `BEAD-AUTHORITY: a Peer may not call beads-village tool '${beadsVillageCommand(toolName)}' (not on the Peer allowlist)` };
  }

  // 4. Spawn rule and review spawn gate.
  if (toolName === "Agent") {
    const seat = stripAgentPrefix(input.subagent_type);
    if (!seat || seat === "general-purpose") {
      return { type: "deny", reason: "SPAWN-RULE: subagent_type required (oh-my-beads:<role>)" };
    }
    // PR-03 / AUD-10: deny ANY subagent calling Agent before review-round-mismatch recording
    // so no Peer can mutate reviews/<id>.json on a denied call.
    const caller = stripAgentPrefix(data.agent_type);
    if (data.agent_id) {
      return { type: "deny", reason: `SPAWN-RULE: only Master spawns Peers (role ${caller || "unknown"})` };
    }
    // PR-03: Master spawns only OMB Peers: `oh-my-beads:<role>` or a bare role name; never
    // the Supervisor or Master itself, never another plugin's agent.
    const rawType = String(input.subagent_type).toLowerCase();
    const prefixOk = !rawType.includes(":") || rawType.startsWith("oh-my-beads:");
    if (!prefixOk || !ROLE_RESTRICTIONS[seat] || seat === "master") {
      return { type: "deny", reason: `SPAWN-RULE: unknown subagent_type ${input.subagent_type} (use oh-my-beads:<role>)` };
    }
    if (seat === "supervisor") {
      return { type: "deny", reason: "SPAWN-RULE: Master never spawns the Supervisor" };
    }
    const spawnModel = typeof input.model === "string" && input.model.trim() ? input.model.trim() : null;
    if (REVIEW_SEATS.has(seat)) {
      const prompt = typeof input.prompt === "string" ? input.prompt : "";
      const beadM = /^\s*BEAD:\s*(\S+)/m.exec(prompt);
      const hasPhase = /^\s*PHASE-REVIEW:/m.test(prompt);
      const modeM = /^\s*MODE:\s*(\S+)/im.exec(prompt);
      const modeRaw = modeM ? modeM[1].trim().toLowerCase() : null;
      const validate = /^\s*MODE:\s*validate\b/im.test(prompt);
      if (!beadM && !hasPhase && !validate) {
        return { type: "deny", reason: "REVIEW-SPAWN: missing label BEAD|PHASE-REVIEW|MODE" };
      }
      const roundM = /^\s*ROUND:\s*(\d+)\s*$/m.exec(prompt);
      let round = roundM ? parseInt(roundM[1], 10) : 1;
      if (beadM && !hasPhase) {
        const id = beadM[1];
        const rec = readReview(S, id);
        if (!rec || rec.status !== "frozen") return { type: "deny", reason: `REVIEW-SPAWN: no frozen REVIEW-PLAN for ${id}` };
        if (!(rec.seats || []).includes(seat)) return { type: "deny", reason: `REVIEW-SPAWN: seat ${seat} not in plan seats for ${id}` };
        if (roundM && round !== rec.round && ctx.canWrite) {
          x.record({ kind: "review-round-mismatch", stateDir: S, id, round, at: new Date(host.now()).toISOString() });
        }
        if (!roundM) round = rec.round;
      }
      if (round === 1 && AP1_RE.test(stripAcceptanceCriteria(prompt))) {
        return { type: "deny", reason: "REVIEW-SPAWN: brief violates AP-1" };
      }
      // AUD-09: record pending seat binding so SubagentStart binds agent_id to (bead, round, mode, model).
      if (ctx.canWrite && S) {
        const boundBead = (!hasPhase && beadM) ? beadM[1] : null;
        const boundMode = modeRaw || (hasPhase ? "phase-review" : (boundBead ? "review" : "unknown"));
        x.record({
          kind: "review-seat-spawn",
          stateDir: S,
          role: seat,
          bead: boundBead,
          round,
          mode: boundMode,
          ...(spawnModel ? { model: spawnModel } : {}),
          at: new Date(host.now()).toISOString(),
        });
      }
    } else if (ctx.canWrite && S && spawnModel) {
      x.record({
        kind: "agent-spawn",
        stateDir: S,
        role: seat,
        model: spawnModel,
        at: new Date(host.now()).toISOString(),
      });
    }
    return null;
  }

  // 4a. AUD-10: SendMessage is Master-only; Peers communicate via beads-village msg().
  if (toolName === "SendMessage" && data.agent_id) {
    const caller = stripAgentPrefix(data.agent_type);
    return { type: "deny", reason: `SEND-MESSAGE: only Master may use SendMessage (role ${caller || "unknown"})` };
  }

  // 5. Supervisor gate on GATE questions (Master / main thread only — never a Peer).
  if (toolName === "AskUserQuestion" && !data.agent_id) {
    // The automatic Supervisor launcher writes state and detaches a process: CC only. pi has no gate launcher in this evaluator.
    if (host.kind === "pi") return null;
    const cfg = x.cfg ? x.cfg().supervisor : getSupervisorConfig(host);
    if (!cfg.at.includes("gate")) return null;
    const r = gateCheck({ cwd, S, toolInput: input, transcript: data.transcript_path, cfg, host: hostArg(host) });
    return r.allow ? null : { type: "deny", reason: r.reason };
  }
  return null;
}

// --- Master write scope on the plain main thread (#4) ---
// The main thread has no agent_type, so detectRole() gives it no role and it is unrestricted. In an active Mr.Beads
// session it is Master and must not edit source. `enforce.masterScope` = deny | warn (default) | off.
// A session untouched for more than 12 h is ignored, so a crash that left `active: true` cannot lock anyone out.
const MASTER_SCOPE_MAX_AGE_MS = 12 * 3600 * 1000;
function masterScopeCheck(data, toolName, x) {
  const { host } = x;
  if (data.agent_type || data.agent_id) return null; // a subagent: its own role table applies
  if (!FILE_WRITE_TOOLS.has(toolName)) return null;
  const cwd = data.cwd || host.projectDir;
  const fp = extractFilePath(data);
  const editTool = toolName === "Edit" || toolName === "MultiEdit";
  if (!editTool && (!fp || ROLE_RESTRICTIONS.master.fileRestriction(fp, cwd, host))) return null; // Write inside .oh-my-beads/ is Master's own
  const { stateDir } = x.loc();
  if (!stateDir) return null;
  const file = join(stateDir, "session.json");
  const session = readJson(file);
  if (!session?.active || session.mode !== "mr.beads") return null;
  let touched = 0;
  try { touched = statSync(file).mtimeMs; } catch { /* keep 0 */ }
  for (const k of ["last_checked_at", "started_at"]) { const t = Date.parse(session[k]); if (t > touched) touched = t; }
  if (host.now() - touched > MASTER_SCOPE_MAX_AGE_MS) return null;
  const mode = (x.cfg ? x.cfg().enforce : getEnforceConfig(host)).masterScope;
  if (mode === "off") return null;
  const reason = editTool
    ? `MASTER-SCOPE: Master never edits source (${toolName}); delegate to a Worker.`
    : `MASTER-SCOPE: Master writes only under .oh-my-beads/ (${fp}); delegate to a Worker.`;
  return { type: mode === "deny" ? "deny" : "warn", reason };
}

/**
 * r3-verify P1-1, r4-verify P1-1: the hook's state (config, session, reviews, hook health) lives under the OMB system root. A Peer that makes
 * any of it unreadable (chmod, `setfacl`, `setxattr`) would switch every gate and the fence off, because an unreadable session reads as "no
 * session". So an existing path that cannot be read is not "no session": the first one is returned as `{ path, why }`; a missing one (ENOENT)
 * is the defaults or no session. Deny for a subagent (any tool), a warning for the main thread.
 */
function unreadableState(x) {
  const { host } = x;
  const root = getSystemRoot(host);
  try {
    if (!statSync(root).isDirectory()) return { path: root, why: "exists but is not a directory" };
  } catch (e) {
    return e?.code === "EACCES" || e?.code === "EPERM" ? { path: root, why: "cannot be read" } : null; // ENOENT: nothing to read
  }
  const { projectRoot, stateDir: bound } = x.loc();
  // pi: a fresh unbound root has no state directory; the placeholder does not exist, which reads as nothing to check.
  const stateDir = bound ?? join(projectRoot, "sessions", "unbound");
  const rd = FS.R_OK, dir = FS.R_OK | FS.X_OK;
  const checks = [[root, dir], [join(root, "config.json"), rd], [projectRoot, dir], [join(projectRoot, "session.json"), rd], [join(projectRoot, "sessions"), dir],
    [stateDir, dir], [join(stateDir, "session.json"), rd], [join(stateDir, "reviews"), dir], [join(stateDir, "hook-health.json"), rd]];
  for (const [p, mode] of checks) {
    try { accessSync(p, mode); } catch (e) { if (e?.code === "EACCES" || e?.code === "EPERM") return { path: p, why: "cannot be read" }; }
    // Row 24: a state file that is a FIFO, socket or device is not a file the hook can read (readJson answers null for it, and a read would hang): refuse, never "no session".
    if (mode === rd) { try { if (!statSync(p).isFile()) return { path: p, why: "exists but is not a regular file" }; } catch { /* missing: the defaults */ } }
  }
  return null;
}

// --- OS fence for a Peer's Bash (lane F, `enforce.fence: "on"`, default off) ---
// A Peer's Bash/Monitor command runs inside scripts/beads-fence.py (Landlock or bwrap): no write under `.beads` or the OMB
// project state root, whatever the spelling. The blocklist above still runs first and stays the friendly message.
// Master (no agent_id) is never wrapped. Active Mr.Beads session only, like every gate. No fence can start: the call is
// denied, never run unfenced. Claude Code evaluates the user's permission rules against the REWRITTEN command, so the user's
// Bash deny and ask rules would never match the fence form: the hook reads them itself (perm-rules.mjs) and answers deny or
// ask on the ORIGINAL command first. Any other call gets `allow` with `updatedInput`, which skips the prompt that an allow
// rule or the mode would have raised. shortcut: the probe runs on every call (about 40 ms), not cached.
/** @returns {null | {type:"deny", reason:string} | {updatedInput:object, backend:string, ask?:string}} */
function fenceStep(data, toolName, x) {
  const { host } = x;
  if (!isShellTool(toolName) || !data.agent_id || supervisorRun(host)) return null;
  const command = extractBashCommand(data);
  if (typeof command !== "string" || !command) return null;
  if ((x.cfg ? x.cfg().enforce : getEnforceConfig(host)).fence !== "on") return null;
  if (!sessionContext(data, x).beads) return null;
  // pi has no fence backend yet (a later bead owns it): with enforce.fence on, a Peer's shell is refused, never run unfenced.
  if (host.kind === "pi") return { type: "deny", reason: "FENCE: enforce.fence is on but the pi host has no fence backend; a Peer's shell is refused rather than run unfenced" };
  const cwd = data.cwd || host.projectDir;
  const rule = userBashVerdict(command, host.env.CLAUDE_PROJECT_DIR || cwd, { toolName, host });
  if (rule?.decision === "deny") {
    return { type: "deny", reason: `PERMISSION-RULE: your settings deny this command (${rule.rule} in ${rule.file}); the fence rewrite would hide it from Claude Code's own check, so the hook applies the rule` };
  }
  // The fence covers what the Peer's own shell starts, not a service manager, container runtime, scheduler or remote shell.
  const escapes = fenceEscapeLaunchers(command, { cwd, host });
  if (escapes.length) {
    return { type: "deny", reason: `FENCE: a Peer may not run ${escapes.join(", ")} while enforce.fence is on: it starts work outside the fence (.beads and the OMB state root would be writable there)` };
  }
  const targets = fenceTargets(cwd, host);
  const p = probeFence(targets, host);
  if (!p.ok) {
    return { type: "deny", reason: `FENCE: enforce.fence is on but no fence can start (${p.reason}). A Peer's Bash is refused rather than run unfenced. Use the Write/Edit tools, or ask the user to set enforce.fence to off.` };
  }
  return { updatedInput: { ...data.tool_input, command: wrapFence(command, targets, p.backend, host) }, backend: p.backend,
    ask: rule ? `your settings ask before this command (${rule.rule} in ${rule.file})` : undefined };
}

function fencedOutput(step, warn, host) {
  const out = {
    continue: true,
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: step.ask ? "ask" : "allow",
      permissionDecisionReason: step.ask
        ? `[oh-my-beads] PERMISSION-RULE: ${step.ask}. The command shown is the fence form of the Peer's command`
        : `[oh-my-beads] FENCE (${step.backend}): this Peer command runs with .beads and the OMB state root read-only`,
      updatedInput: step.updatedInput,
    },
  };
  if (warn && getQuietLevel(host) < 2) out.hookSpecificOutput.additionalContext = `WARNING: ${warn}`;
  return out;
}

const NON_SHADOWABLE_RULES = new Set([
  "IDENTITY", "GUARD-ERROR", "REQUEST",
  "FENCE", "BASH-BLOCKLIST", "PERMISSION-RULE", "SIZE",
  "STATE-OWNER", "BEAD-AUTHORITY", "CLOSE-BYPASS", "DONE-GATE",
]);

// --- Main ---
export function handle(input, host, options = {}) {
  // `strict` is the pi protected-evaluation mode (C6): an error inside a gate, the fence step or the
  // master-scope check is rethrown so the guard boundary reports GUARD_ERROR, instead of the CC
  // behaviour (log to stderr and let the call through). The CC shell never sets it.
  const strict = options.strict === true;
  let startedMs = 0;
  try { startedMs = host.now(); } catch { /* broken clock is tested inside gates */ }
  const stderr = (text) => host.io?.stderr?.(text);
  let data = input;
  let loc = null;
  const elapsedMs = () => {
    try { return Math.max(0, Math.round((host.now() - startedMs) * 100) / 100); } catch { return 0; }
  };
  let cachedCfg;
  const cfgOf = () => (cachedCfg ??= loadConfig(host));
  const emit = (decision, reason) => {
    try {
      const cfg = cfgOf();
      const ruleId = decision === "allow" ? null : extractRuleId(reason);
      const shadowList = Array.isArray(cfg?.enforce?.shadowRules) ? cfg.enforce.shadowRules : [];
      const curTool = data && typeof data === "object" ? canonicalToolName(data.tool_name ?? "") : "";
      const shellUnderFence = cfg?.enforce?.fence === "on" && isShellTool(curTool);
      const canShadow = !strict
        && host.kind !== "pi"
        && !shellUnderFence
        && decision === "block"
        && ruleId !== null
        && !NON_SHADOWABLE_RULES.has(ruleId)
        && (shadowList.includes(ruleId) || shadowList.includes("*"));
      const telOn = isTelemetryEnabled(cfg, host);
      if (canShadow || telOn) {
        const locInfo = typeof loc === "function" ? loc() : null;
        if (!strict && locInfo?.canWrite !== false) {
          const roleInfo = data && typeof data === "object" ? detectRole(data, host) : { role: null };
          appendTelemetry(locInfo?.stateDir ?? null, {
            "trace_id": data?.session_id || null,
            "gen_ai.operation.name": "hook.evaluate",
            "hook.name": "pre-tool-enforcer",
            "hook.decision": canShadow ? "shadow_deny" : (decision === "block" ? "deny" : decision),
            "hook.rule_id": ruleId,
            "hook.latency_ms": elapsedMs(),
            "tool.name": data?.tool_name || null,
            "agent.id": data?.agent_id || null,
            "agent.role": roleInfo.role || "master",
          }, host, { captureContent: cfg?.telemetry?.captureContent === true });
        }
      }
      if (canShadow) {
        return decisionOutput("allow", undefined, host);
      }
    } catch { /* telemetry/shadow must never break enforcement */ }
    return decisionOutput(decision, reason, host);
  };
  // Unparseable stdin (the shell passes undefined) allows, exactly as before. A JSON null is not
  // undefined: it throws at `data.tool_name` below, the same uncaught error the old hook raised.
  // pi has no such allow: an absent or malformed request is refused (the guard boundary reports it as GUARD_ERROR).
  if (host.kind === "pi") {
    if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.tool_name !== "string" || !data.tool_name) {
      return emit("block", "REQUEST: the call is missing or malformed (no tool name); nothing runs and nothing is written");
    }
  } else if (data === undefined) return emit("allow");

  // `loc` is declared at handle() top so telemetry/shadow logging can resolve stateDir safely.
  if (host.kind === "pi") {
    // The workflow identity is the adapter's trusted argument (`options.workflow`), never a field of the tool payload. Payload
    // workflow, agent_id and agent_type are dropped before selection; absent adapter identity falls back to the host's own
    // verified local root, and malformed identity is refused.
    const trusted = options.workflow;
    if (trusted !== undefined && trusted !== null && (typeof trusted !== "object" || Array.isArray(trusted))) {
      return emit("block", "IDENTITY: the adapter's workflow identity is malformed; an unverified caller runs nothing and writes nothing");
    }
    const selectorInput = { ...data };
    delete selectorInput.workflow;
    delete selectorInput.agent_id;
    delete selectorInput.agent_type;
    if (trusted) selectorInput.workflow = trusted;
    // C1: one selector. The identity the pi adapter verified is the only authority: any agent_id or
    // agent_type in the payload is dropped, and a peer is keyed by peer + generation + child session
    // (never the run id, which rotates on resume). An unverified caller runs nothing and writes nothing.
    const sel = workflowSelection(selectorInput, host);
    if (!sel.ok || !sel.dir) {
      return emit("block", `IDENTITY: the caller's workflow identity is not verified (${sel.reason || "no selection"}); an unverified caller runs nothing and writes nothing`);
    }
    const base = { ...selectorInput, cwd: sel.dir };
    delete base.workflow;
    if (sel.isRoot) {
      data = base;
    } else {
      const id = sel.identity ?? {};
      const role = stripAgentPrefix(id.role);
      const generation = id.generation === undefined || id.generation === null ? 0 : id.generation;
      const peerOk = typeof id.peerId === "string" && id.peerId !== ""
        && typeof id.localSessionId === "string" && id.localSessionId !== ""
        && Number.isInteger(generation);
      if (!peerOk || !role || !ROLE_RESTRICTIONS[role] || ROOT_ROLES.has(role)) {
        return emit("block", "IDENTITY: the peer identity is incomplete or names no peer role (peer, generation, child session and a peer role are required); it runs nothing and writes nothing");
      }
      data = { ...base, agent_id: `peer:${id.peerId}:g${generation}:s${id.localSessionId}`, agent_type: `oh-my-beads:${role}` };
    }
    loc = () => ({ projectRoot: getProjectStateRoot(sel.dir, host), stateDir: sel.stateDir, canWrite: sel.isRoot });
  } else {
    let memo = null;
    loc = () => {
      if (memo) return memo;
      const { projectRoot, stateDir } = resolveStateDir(data.cwd || host.projectDir, data, host);
      return (memo = { projectRoot, stateDir, canWrite: true });
    };
  }
  const effects = Array.isArray(options.effects) ? options.effects : [];
  const record = (effect) => { if (strict) effects.push(effect); else performEffect(effect, host); };
  const x = { host, loc, cfg: cfgOf, strict, record, deadline: options.deadline, signal: options.signal };

  const rawToolName = data.tool_name ?? "";
  const toolName = canonicalToolName(rawToolName);

  let pendingWarn = null;

  // r4-verify P1-1: state that exists and cannot be read is never "no session". A subagent's call (every tool, not only shell) is refused with the
  // path; the main thread (Master) gets a warning line only.
  if (!supervisorRun(host)) {
    let bad = null;
    try { bad = unreadableState(x); } catch (err) {
      if (strict) throw err;
      if (isProtectedTool(rawToolName, toolName)) {
        stderr(`[oh-my-beads] unreadableState error on ${rawToolName}: ${err?.message}\n`);
        return emit("block", `GUARD-ERROR: state readability check failed for ${rawToolName} (${err?.message ?? err})`);
      }
      /* a hook bug (a non-string cwd) on a non-protected tool is not a permission problem: the existing hook-error path decides */
    }
    if (bad) {
      const msg = `${bad.path} ${bad.why}, so the hook cannot tell which gates and fence apply (an unreadable session reads as none)`;
      if (data.agent_id) {
        return emit("block", `FENCE: ${msg}; a subagent's call is refused until it is fixed (chmod u+rx on the directory, u+r on the file; check \`getfacl\`)`);
      }
      pendingWarn = `STATE: ${msg}; the gates may be off. Fix the permissions (chmod, getfacl) before closing beads.`;
    }
  }

  // r4-verify P3-2: a subagent's shell command over 200,000 characters is not tokenised (the hook has 5 s; a timeout blocks the call anyway).
  if (isShellTool(toolName) && data.agent_id && !supervisorRun(host)) {
    const len = String(extractBashCommand(data) ?? "").length;
    if (len > MAX_PEER_COMMAND) {
      const reason = `SIZE: a subagent's shell command of ${len} characters is over the ${MAX_PEER_COMMAND} limit the hook can check in time; write the data to a file with the Write tool`;
      if (host.kind !== "pi" && hasBashRules(host.env.CLAUDE_PROJECT_DIR || data.cwd || host.projectDir, { toolName, host })) { // the user has rules for this tool: ask, since the command cannot be read against them
        return { continue: true, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: `[oh-my-beads] ${reason}` } };
      }
      return emit("block", reason);
    }
  }

  // --- Bash safety checks (all roles, always active; Monitor runs the same shell) ---
  if (isShellTool(toolName)) {
    const command = extractBashCommand(data);
    if (command) {
      for (const { pattern, reason } of BASH_BLOCKLIST) {
        if (pattern.test(command)) {
          return emit("block", `${reason}. Command: ${command.substring(0, 100)}`);
        }
      }
      for (const { pattern, warning } of BASH_WARNINGS) {
        if (pattern.test(command)) {
          // PR-02: a warning must not skip the Mr.Beads gates (e.g. a chained `br close`).
          pendingWarn = warning;
          break;
        }
      }
    }
  }

  // --- Mr.Beads gates (skipped inside the Supervisor child) ---
  // `proceed` is the rest of the evaluation; it runs after the gates, which may return a Promise on pi (the done-gate rehash).
  const proceed = (gate) => {
    if (gate?.type === "deny") {
      return emit("block", gate.reason);
    }
    if (gate) pendingWarn = pendingWarn ? `${pendingWarn} ${gate.reason}` : gate.reason; // a warning still lets the role table deny
    const allow = () => {
      let step = null;
      try { step = fenceStep(data, toolName, x); } catch (err) {
        if (strict) throw err;
        stderr(`[oh-my-beads] fence error: ${err?.message}\n`);
        step = { type: "deny", reason: "FENCE: the fence check failed, so the Peer's Bash is refused rather than run unfenced" };
      }
      if (step?.type === "deny") return emit("block", step.reason);
      if (step) return fencedOutput(step, pendingWarn, host);
      return pendingWarn ? emit("warn", pendingWarn) : emit("allow");
    };

    // --- Role detection ---
    // Subagent roles come from hook input agent_type (OMB_AGENT_ROLE is a fallback).
    // Main thread (no agent_type) → no role → unrestricted.
    const { role, fromAgentType, omb } = detectRole(data, host);

    // No role detected: the plain main thread (Master, #4) or an unknown agent type
    if (!role) {
      if (toolName === "Agent" && !data.agent_id) {
        const inp = data.tool_input || {};
        const spawnModel = typeof inp.model === "string" && inp.model.trim() ? inp.model.trim() : null;
        const seat = stripAgentPrefix(inp.subagent_type);
        if (spawnModel && seat && ROLE_RESTRICTIONS[seat]) {
          try {
            const { stateDir, canWrite } = x.loc();
            if (canWrite && stateDir) {
              const session = readJson(join(stateDir, "session.json"));
              if (session?.active && session.mode === "mr.fast") {
                x.record({ kind: "agent-spawn", stateDir, role: seat, model: spawnModel, at: new Date(host.now()).toISOString() });
              }
            }
          } catch { /* telemetry only */ }
        }
      }
      let scope = null;
      try { scope = masterScopeCheck(data, toolName, x); } catch (err) {
        if (strict) throw err;
        stderr(`[oh-my-beads] masterScope error ignored: ${err?.message}\n`);
      }
      if (scope?.type === "deny") {
        return emit("block", scope.reason);
      }
      if (scope) pendingWarn = pendingWarn ? `${pendingWarn} ${scope.reason}` : scope.reason;
      return allow();
    }

    // An OMB-owned agent (plugin prefix or env role) is always enforced. A bare,
    // unprefixed agent_type (e.g. a user's own "worker" agent) is enforced only
    // while an OMB session is active.
    if (fromAgentType && !omb) {
      const { stateDir } = x.loc();
      const session = stateDir ? readJson(join(stateDir, "session.json")) : null;
      if (!session || !session.active) {
        return allow();
      }
    }

    const restrictions = ROLE_RESTRICTIONS[role];

    // AUD-10: SendMessage is Master-only for OMB Peer roles.
    if (toolName === "SendMessage" && role !== "master") {
      return emit("block", `SEND-MESSAGE: only Master may use SendMessage (role ${role})`);
    }

    // Check tool deny list (spec W7 spawn rule: every non-master role denies Agent).
    const blocked = restrictions.deny.find((t) => toolName === t);
    if (blocked) {
      if (toolName === "Agent") {
        return emit("block", `SPAWN-RULE: only Master spawns Peers (role ${role}). ${restrictions.msg}`);
      }
      return emit("block", `${restrictions.msg} Tool '${rawToolName}' is not allowed for ${role} role.`);
    }

    // AUD-11: User-run and headless Supervisor Bash/Monitor commands must match the read-only observation allowlist.
    if (role === "supervisor" && isShellTool(toolName)) {
      const cmd = extractBashCommand(data);
      if (!isSupervisorAllowedBash(cmd, data.cwd || host.projectDir)) {
        return emit("block",
          "Supervisor is read-only and may only run observation Bash commands " +
          "(git diff --stat, git log, git status, br list, br show, state-bridge.cjs list, supervisor-launch.mjs --reserve)."
        );
      }
    }

    // AUD-11: Scout in exploration mode is read-only and must not write CONTEXT.md.
    if (role === "scout" && FILE_WRITE_TOOLS.has(toolName) && detectScoutSpawnMode(data, host, options) === "exploration") {
      return emit("block", "Scout in exploration mode is read-only and cannot write CONTEXT.md (CONTEXT.md is written in synthesis mode only).");
    }

    // Check file restriction (test-engineer, master, scout, architect, fast-scout, supervisor)
    if (restrictions.fileRestriction && FILE_WRITE_TOOLS.has(toolName)) {
      const filePath = extractFilePath(data);
      const allowed = typeof restrictions.fileRestriction === "function"
        ? restrictions.fileRestriction(filePath ?? "", data.cwd || host.projectDir, host)
        : restrictions.fileRestriction.test(filePath ?? "");
      if (filePath && !allowed) {
        return emit("block",
          `${role} can only modify allowed files matching its fileRestriction. ` +
          `Attempted: ${filePath}`
        );
      }
    }

    return allow();
  };

  let gate = null;
  if (!supervisorRun(host)) {
    try { gate = runGates(data, toolName, x); } catch (err) {
      if (strict) throw err;
      if (isProtectedTool(rawToolName, toolName)) {
        stderr(`[oh-my-beads] gate error on ${rawToolName}: ${err?.message}\n`);
        return emit("block", `GUARD-ERROR: gate check failed for ${rawToolName} (${err?.message ?? err})`);
      }
      stderr(`[oh-my-beads] gate error ignored: ${err?.message}\n`);
    }
  }
  return isThenable(gate) ? gate.then(proceed) : proceed(gate);
}
