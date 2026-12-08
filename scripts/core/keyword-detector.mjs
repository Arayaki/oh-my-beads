/**
 * oh-my-beads core — Keyword Detector (pi port P1.3).
 *
 * UserPromptSubmit: detects the "omb" / "mr.fast" keywords and decides the
 * routing context. The CC shell (scripts/keyword-detector.mjs) prints what this
 * returns.
 *
 * Core contract (plan §4, CONTRACTS.md C1):
 *  - no stdin, no stdout, no exit and no ambient environment: `handle(input, host)`
 *    returns the hook output object and the CC shell prints it with
 *    `printOutput(await handle(...), host)`.
 *  - `input` is the parsed hook payload, or the raw prompt text when the shell
 *    could not parse its stdin (the old plain-text path). `null`/`undefined`
 *    is an empty prompt.
 *  - every ambient value comes from `host`: `host.env` is the only environment
 *    read, `host.now` is the only clock, and the project state root is resolved
 *    from the C1 workflow directory below.
 *  - C1 workflow: the state this hook reads and writes is the workflow's, not
 *    the caller's. On pi the directory comes from the identity's `projectRoot`
 *    (so a peer in a child cwd selects the same project as the root and as
 *    `state-bridge`), and only the workflow root may bootstrap or cancel: a
 *    peer gets no routing context and touches no state.
 *  - pi output is context, never a CC Skill instruction: the routing result
 *    names the workflow and the skill, and the pi extension attaches the
 *    instructions. CC output is unchanged.
 */

import { readFileSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { upgradePrompt } from "../prompt-leverage.mjs";
import { getProjectStateRoot, ensureDir } from "../state-tools/resolve-state-dir.mjs";
import { buildHookOutput, writeJsonAtomic, getQuietLevel, isRegularFile } from "../helpers.mjs";
import { loadMemory, saveMemory, addDirective } from "../project-memory.mjs";
import { loadConfig, DEFAULT_MODELS, DEFAULT_PROFILE, MODEL_PROFILES } from "../config.mjs";
import { isWorkflowRoot, workflowSelection } from "./workflow.mjs";

// --- Config ---
const KEYWORDS = [
  // Cancel patterns (check first — order matters)
  { pattern: /\b(?:cancel|stop)\s*mr\.?\s*fast\b/i, action: "cancel" },
  { pattern: /\b(?:cancel|stop)\s*mr\.?\s*beads\b/i, action: "cancel" },
  { pattern: /\b(?:cancel|stop)\s*(?:omb|oh-my-beads)\b/i, action: "cancel" },
  // Update pattern (before invoke patterns to avoid omb catching it)
  { pattern: /\b(?:update\s*omb|omb\s*update|update\s*oh-my-beads|upgrade\s*(?:omb|oh-my-beads)|omb\s*upgrade)\b/i, action: "update" },
  // Setup pattern (before invoke patterns to avoid omb catching it)
  { pattern: /\b(?:setup\s+omb|omb\s+setup|setup\s+oh-my-beads)\b/i, action: "setup" },
  // Doctor pattern (before invoke patterns to avoid omb catching it)
  { pattern: /\b(?:doctor\s+omb|omb\s+doctor|doctor\s+oh-my-beads)\b/i, action: "doctor" },
  // External context pattern
  { pattern: /\b(?:fetch\s+docs|find\s+docs|external\s+context)\b/i, action: "external-context" },
  // Learn pattern
  { pattern: /\b(?:learn\s+this|save\s+this|remember\s+this\s+pattern)\b/i, action: "learn" },
  // Invoke patterns (mr.fast before omb to avoid omb catching everything)
  { pattern: /\b(?:mr[.\s-]*fast|mrfast)\b/i, action: "invoke-fast" },
  { pattern: /\b(?:mr\.?\s*beads|mrbeads)\b/i, action: "invoke" },
  { pattern: /\b(?:oh-my-beads|omb)\b/i, action: "invoke" },
];

// Exclude "supervise omb" / "omb supervise" / "supervise oh-my-beads" / "supervise mr.beads"
// from accidentally triggering invoke (supervision is user-invoked via /oh-my-beads:supervise).
const SUPERVISE_PATTERN = /\b(?:supervise\s+(?:omb|oh-my-beads|mr\.?\s*beads|mrbeads)|(?:omb|oh-my-beads|mr\.?\s*beads|mrbeads)\s+supervise)\b/i;

const COMMAND_ACTIONS = new Set(["cancel", "update", "setup", "doctor"]);

/**
 * C1: the directory whose project state this hook selects. On pi that is the
 * workflow's canonical checkout (`identity.projectRoot`), which is also what
 * `state-bridge` resolves, so a peer in a child cwd does not create a second
 * project. On CC it is the payload cwd, exactly as before.
 */
/**
 * The workflow state directory for this call. On CC it is the project state
 * root (the old `getProjectStateRoot(cwd)`), the dir state-bridge calls `root`.
 * On pi it is the workflow session's dir when the identity names one — the dir
 * state-bridge selects with `--session-id`, which is the one SessionStart and
 * the enforcer read. A bootstrap written elsewhere would be invisible to them.
 */
function getProjectDir(ctx) {
  return getProjectStateRoot(ctx.dir, ctx.host);
}

function getStateDir(ctx) {
  // One selector (review P1-1): never recomposed from ctx.sessionId here.
  return ctx.stateDir;
}

// --- Model Config ---

/**
 * Build a model configuration section for skill invocations.
 * Silent ("") on default `balanced` profile with no custom overrides.
 * Displays active non-default profile and/or overrides differing from that profile.
 * @returns {string} Model config section or empty string if default profile with no overrides.
 */
function buildModelConfigSection(host) {
  try {
    const config = loadConfig(host);
    const profile = config.profile || DEFAULT_PROFILE;
    const baseModels = MODEL_PROFILES[profile] || DEFAULT_MODELS;
    const overrides = [];
    for (const [role, model] of Object.entries(config.models)) {
      if (model !== baseModels[role]) {
        overrides.push(`  - ${role}: ${model}`);
      }
    }
    if (profile === DEFAULT_PROFILE && overrides.length === 0) return "";
    if (profile === DEFAULT_PROFILE) {
      return `\n\n## Model Configuration\nCustom model overrides active:\n${overrides.join("\n")}\nAll other roles use defaults.`;
    }
    const lines = [`\n\n## Model Configuration\nProfile: ${profile}`];
    if (overrides.length > 0) {
      lines.push(`Custom model overrides active:\n${overrides.join("\n")}`);
    }
    const roleTable = Object.entries(config.models)
      .map(([r, m]) => `${r}=${m}`)
      .join(", ");
    lines.push(`Resolved models (${profile}): ${roleTable}`);
    lines.push(`All other roles use ${profile} profile defaults.`);
    return lines.join("\n");
  } catch {
    return "";
  }
}

// --- Helpers ---
const SYSTEM_ENVELOPE_RE = /<(task-notification|system-reminder|command-message|local-command-stdout|local-command-stderr)\b[^>]*>[\s\S]*?<\/\1>/gi;
const UNCLOSED_TASK_NOTIF_RE = /<task-notification\b[^>]*>[\s\S]*$/i;

function stripSystemEnvelopes(text) {
  return String(text || "")
    .replace(SYSTEM_ENVELOPE_RE, "")
    .replace(UNCLOSED_TASK_NOTIF_RE, "");
}

function sanitize(text) {
  return stripSystemEnvelopes(text)
    .replace(/<[^>]+>/g, "")          // strip XML/HTML tags
    .replace(/```[\s\S]*?```/g, "")   // strip fenced code blocks BEFORE inline code
    .replace(/`[^`]+`/g, "")          // strip inline code
    .replace(/https?:\/\/\S+/g, "")   // strip URLs
    .replace(/[\/\\][\w.\-\/\\]+/g, ""); // strip file paths
}

// Sanitize text for Mr.Fast intent classification: strip system envelopes, XML tags, code blocks,
// URLs, and stack-trace frames while preserving explicit file paths like `src/auth.ts:42`.
function sanitizeForIntent(text) {
  return stripSystemEnvelopes(text)
    .replace(/<[^>]+>/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\bat\s+(?:async\s+)?(?:[\w.$<>[\]]+\s+)?\([^)\n]*:\d+(?::\d+)?\)/gi, "")
    .replace(/^\s*at\s+\S+:\d+(?::\d+)?\s*$/gm, "")
    .replace(/\bFile\s+"[^"\n]+",\s*line\s+\d+\b/gi, "");
}

const BEFORE_INQUIRY = /\b(?:what(?:'s|\s+(?:is|are|does|do|would|should|could|can))|how(?:'s|\s+(?:is|are|does|do|would|should|could|can|to))|why(?:'s|\s+(?:is|are|does|do|would|should|could|can|use))|when(?:'s|\s+(?:is|are|does|do|would|should|could|can|to))|where(?:'s|\s+(?:is|are|does|do|can))|who(?:'s|\s+(?:is|are))|explain|describe|tell\s+me\s+(?:about|what|how|why)|is\s+there|can\s+(?:i|we|you)|should\s+(?:i|we)|would\s+(?:i|we)|could\s+(?:i|we))\b/i;
const CLAUSE_OPENER_INQUIRY = /^(?:does|do\s+(?:i|we)|is|are)\b/i;
const AFTER_META_INQUIRY = /^[\s,:;\u2014-]+(?:what\s+(?:is|are|does|do)\s+(?:it|that|this)\b|how\s+does\s+(?:it|that|this)\s+work\b|explain\b|describe\b)/i;

function isMatchInformational(text, matchIndex, matchLength) {
  const winStart = Math.max(0, matchIndex - 80);
  const winEnd = Math.min(text.length, matchIndex + matchLength + 80);
  const rawBefore = text.slice(winStart, matchIndex);
  const rawAfter = text.slice(matchIndex + matchLength, winEnd);

  // Stay within the current sentence for `before` (do not split on `mr.` or file dots)
  const beforeParts = rawBefore.split(/(?:[?!\n]|(?<!\bmr)\.\s+)/i);
  const before = (beforeParts[beforeParts.length - 1] ?? "").trim();

  // Stay within the current line for `after`
  const nlIdx = rawAfter.indexOf("\n");
  const after = (nlIdx >= 0 ? rawAfter.slice(0, nlIdx) : rawAfter).trim();

  if (before && (BEFORE_INQUIRY.test(before) || CLAUSE_OPENER_INQUIRY.test(before))) {
    return true;
  }
  if (before === "" && /^\?+$/.test(after)) {
    return true;
  }
  if (AFTER_META_INQUIRY.test(rawAfter)) {
    return true;
  }
  return false;
}

// BUG-2: among the invoke keywords (mr.fast, mr.beads, omb) the earliest one wins,
// and one that sits within three words after a negator is ignored.
// A comma, semicolon, colon, period or ! or ? ends the window. shortcut: lexical test, no grammar; "not only omb" counts as a negation. Upgrade if it misfires.
const NEGATOR = /(?:^|[^\w'\u2019])(?:not|no|never|avoid|skip(?!\s+(?:(?:straight|ahead|directly|right|over)\s+)?to\b)|without|don['\u2019]?t|can['\u2019]?t|instead\s+of)(?:[\s(]+[^\s,;:!?]+(?<!\.)){0,2}[\s(]+$/i;

function firstEffectiveIndex(text, pattern) {
  const re = new RegExp(pattern.source, "gi");
  let m;
  while ((m = re.exec(text)) !== null) {
    if (!NEGATOR.test(text.slice(Math.max(0, m.index - 80), m.index))) return m.index;
    if (m[0].length === 0) re.lastIndex++;
  }
  return -1;
}

function spansOverlap(start, end, spans) {
  for (const [s, e] of spans) {
    if (start < e && end > s) return true;
  }
  return false;
}

function collectSpans(text, pattern, out) {
  const re = new RegExp(pattern.source, "gi");
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    out.push([m.index, m.index + m[0].length]);
  }
}

function findEffectiveMatch(text, pattern, blockedSpans = []) {
  const re = new RegExp(pattern.source, "gi");
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    const start = m.index;
    const end = start + m[0].length;
    if (spansOverlap(start, end, blockedSpans)) continue;
    if (NEGATOR.test(text.slice(Math.max(0, start - 80), start))) continue;
    if (isMatchInformational(text, start, m[0].length)) continue;
    return { index: start, end };
  }
  return null;
}

const HOOK_EVENT = "UserPromptSubmit";

/**
 * The UserPromptSubmit output object for one call. The quiet level, the event
 * name and the suppression rule are unchanged from the shell that printed this.
 */
function hookOutput(additionalContext, host) {
  const quiet = getQuietLevel(host);
  // At quiet level 2, suppress non-critical keyword output (informational parts).
  // Keyword routing and cancel signals are always critical.
  if (quiet >= 2 && additionalContext && !additionalContext.includes("MAGIC KEYWORD") && !additionalContext.includes("cancel-omb")) {
    return buildHookOutput(HOOK_EVENT, null);
  }
  return buildHookOutput(HOOK_EVENT, additionalContext);
}

function ensureStateDirs(ctx) {
  ensureDir(getStateDir(ctx));
}

function writeSessionState(ctx, phase, mode = "mr.beads", intent = undefined) {
  const stateDir = ctx.stateDir ?? join(getProjectDir(ctx), "sessions", ctx.sessionId);
  ensureDir(stateDir);
  const nowIso = new Date(ctx.host.now()).toISOString();
  const state = {
    current_phase: phase,
    active: true,
    mode,
    started_at: nowIso,
    last_checked_at: nowIso,
    reinforcement_count: 0,
    awaiting_confirmation: true,
  };
  if (intent) state.intent = intent;
  const sessionFile = join(stateDir, "session.json");
  if (!ctx.stateDir) {
    // Fresh unbound pi root: create-only (`wx`) so we never overwrite an existing workflow.
    try {
      writeFileSync(sessionFile, JSON.stringify(state, null, 2), { flag: "wx" });
    } catch (error) {
      if (error.code === "EEXIST") return false;
      throw error;
    }
    return true;
  }
  writeJsonAtomic(sessionFile, state, ctx.host);
  return true;
}

const TERMINAL_PHASES = new Set([
  "complete", "completed", "failed", "cancelled", "canceled", "fast_complete",
]);
const SESSION_STALE_MS = 2 * 60 * 60 * 1000; // 2 hours

function isSessionLive(session, nowMs) {
  if (!session || !session.active) return false;
  if (session.current_phase && TERMINAL_PHASES.has(session.current_phase)) return false;
  const ts = session.last_checked_at || session.started_at;
  if (ts) {
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed) && nowMs - parsed > SESSION_STALE_MS) return false;
  }
  return true;
}

function isBareResume(clean, mode) {
  const kwPattern = mode === "mr.fast"
    ? /\b(?:mr\.?\s*fast|mrfast)\b/gi
    : /\b(?:oh-my-beads|omb|mr\.?\s*beads|mrbeads)\b/gi;
  const rest = clean.replace(kwPattern, "").replace(/^[\s:,.!?-]+|[\s:,.!?-]+$/g, "");
  return rest === "" || /^(?:resume|continue)$/i.test(rest);
}

function touchSessionState(ctx, currentSession) {
  if (!ctx.stateDir) return false;
  const stateDir = getStateDir(ctx);
  ensureDir(stateDir);
  writeJsonAtomic(join(stateDir, "session.json"), {
    ...currentSession,
    last_checked_at: new Date(ctx.host.now()).toISOString(),
  }, ctx.host);
  return true;
}

// --- Mr.Fast Intent Classification ---

// Turbo: requires BOTH an explicit file path (with extension) AND a specific location
// (line number, function name, or very specific change like "remove a debug log")
const TURBO_PATTERNS = [
  // file.ext:linenum — explicit file with extension and line number (rejects v1.2:3, mr.fast:1, host.com:port/path)
  /(?:^|[\s([{"'])([\w./\\-]+\.[a-zA-Z][a-zA-Z0-9]{0,4})\s*:\s*\d+(?!\s*\/)/,
  // line N of/in file.ext — line number referencing a file
  /\bline\s+\d+\s+(?:of|in)\s+[\w./\\-]+\.[a-zA-Z]\w{0,4}\b/i,
  // on line N of/in file.ext
  /\bon\s+line\s+\d+\s+(?:of|in)\s+[\w./\\-]+\.[a-zA-Z]\w{0,4}\b/i,
  // at line N in file.ext
  /\bat\s+line\s+\d+\s+(?:in|of)\s+[\w./\\-]+\.[a-zA-Z]\w{0,4}\b/i,
  // action + specific target (well-known code element or typo) + in file.ext
  /\b(?:fix|change|replace|update|remove|add|rename)\s+(?:the\s+|a\s+)?(?:typo|return\s+type|type\s+annotation|import|export|console\.log|debugger)\b.{0,40}\b(?:in|at|on|of)\s+[\w./\\-]+\.[a-zA-Z]\w{0,4}\b/i,
  // action + "function/method/variable/class NAME" + in file.ext
  /\b(?:fix|change|replace|update|remove|add|rename)\s+(?:the\s+)?(?:function|method|variable|class|const|let|var)\s+\w+\b.{0,40}\b(?:in|at|on|of)\s+[\w./\\-]+\.[a-zA-Z]\w{0,4}\b/i,
  // action + case-sensitive camelCase/snake_case identifier + in file.ext
  /\b(?:[Ff]ix|[Cc]hange|[Rr]eplace|[Uu]pdate|[Rr]ename)\s+(?:the\s+)?(?:[a-z]+[A-Z][A-Za-z0-9]*|[a-zA-Z0-9]+_[a-zA-Z0-9_]+)\b.{0,40}\b(?:in|at|on|of)\s+[\w./\\-]+\.[a-zA-Z]\w{0,4}\b/,
];

// Complex: large-scope work → suggest Mr.Beads instead
const COMPLEX_PATTERNS = [
  /\brefactor\s+(?:the\s+)?entire\b/i,
  /\bredesign\b/i,
  /\brebuild\s+(?:the\s+)?(?:entire|whole|all|system|app|architecture|auth)\b/i,
  /\bnew\s+system\b/i,
  /\bmultiple\s+modules\b/i,
  /\brewrite\s+(?:the\s+)?(?:entire|all|whole)\b/i,
  /\boverhaul\b/i,
  /\bfrom\s+scratch\b/i,
];

const FILE_EXT_RE = /\b(?:[\w-]+\/)*[\w-]+\.(?:[tj]sx?|mjs|cjs|py|go|rs|java|rb|php|css|scss|html|json|ya?ml|md|sql|sh)\b/gi;

/**
 * Classify the user's Mr.Fast prompt into an intent tier.
 * @param {string} rawPrompt - The raw user prompt (sanitized internally for URLs/code/stack traces)
 * @returns {"turbo"|"standard"|"complex"}
 */
function classifyFastIntent(rawPrompt) {
  const intentText = sanitizeForIntent(rawPrompt);

  // Check complex first — complex overrides turbo, respecting negation ("don't redesign")
  for (const pattern of COMPLEX_PATTERNS) {
    if (firstEffectiveIndex(intentText, pattern) >= 0) return "complex";
  }

  // Count distinct file paths (excluding mr.fast itself)
  const files = new Set(
    (intentText.match(FILE_EXT_RE) || [])
      .map((f) => f.toLowerCase())
      .filter((f) => f !== "mr.fast")
  );
  if (files.size >= 5) return "complex";
  if (files.size >= 2) return "standard";

  // Check turbo patterns (explicit single file + specific location/target)
  for (const pattern of TURBO_PATTERNS) {
    const m = pattern.exec(intentText);
    if (m && !/^mr\.fast$/i.test((m[1] || "").trim())) return "turbo";
  }

  // Default to standard (safest path for ambiguous prompts)
  return "standard";
}

// --- User Directive Detection ---

/**
 * Detect user directives in prompts like "always use X", "never modify Y", "prefer Z over W".
 * Simple regex-based detection — not ML.
 */
const DIRECTIVE_PATTERNS = [
  /\balways\s+(?:use|prefer|run|include|add|keep|check)\s+(.+?)(?:\.|$)/i,
  /\bnever\s+(?:modify|change|delete|remove|touch|edit|use)\s+(.+?)(?:\.|$)/i,
  /\bprefer\s+(.+?)\s+over\s+(.+?)(?:\.|$)/i,
  /\bdon'?t\s+(?:ever\s+)?(?:modify|change|delete|remove|touch|edit|use)\s+(.+?)(?:\.|$)/i,
  /\bmake\s+sure\s+(?:to\s+)?always\s+(.+?)(?:\.|$)/i,
];

// Fast pre-check: combined keyword regex to skip all patterns quickly when no directive keywords present.
// Zero I/O path for non-directive prompts.
const DIRECTIVE_QUICK_CHECK = /\b(?:always|never|prefer|don'?t|make\s+sure)\b/i;

/**
 * Extract user directives from a raw prompt. Returns array of directive strings.
 * Uses DIRECTIVE_QUICK_CHECK for fast early-return (zero I/O for non-directive prompts).
 * @param {string} rawPrompt
 * @returns {string[]}
 */
export function extractDirectives(rawPrompt) {
  if (typeof rawPrompt !== "string") return [];
  const cleaned = rawPrompt
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .trim();
  // Fast path: skip questions and prompts without directive keywords
  if (!cleaned || /\?\s*$/.test(cleaned) || !DIRECTIVE_QUICK_CHECK.test(cleaned)) return [];

  const directives = [];
  for (const pattern of DIRECTIVE_PATTERNS) {
    const match = cleaned.match(pattern);
    if (match) {
      const before = cleaned.slice(Math.max(0, match.index - 24), match.index);
      if (/\b(?:cannot|can't|won't|doesn't|why|how|what|when|if|whether)\s+$/i.test(before)) continue;
      const directive = match[0].replace(/\.\s*$/, "").trim();
      if (directive.length >= 5 && directive.length <= 200) {
        directives.push(directive);
      }
    }
  }
  return directives;
}

/**
 * Detect and save user directives found in a prompt to project memory.
 * @param {string} rawPrompt
 */
function detectAndSaveDirectives(ctx, rawPrompt) {
  try {
    const directives = extractDirectives(rawPrompt);
    if (directives.length === 0) return;

    // Project memory is per project, not per workflow session: SessionStart's
    // summary reads it from the project state root.
    const stateDir = getProjectDir(ctx);
    const memory = loadMemory(stateDir);

    for (const directive of directives) {
      // Skip if this directive already exists (avoid duplicates)
      const existing = (memory.userDirectives || []).find(d => d.directive === directive);
      if (!existing) {
        addDirective(memory, directive, "normal", ctx.host);
      }
    }

    saveMemory(stateDir, memory, ctx.host);
  } catch { /* best effort */ }
}

function readCurrentSession(ctx) {
  if (!ctx.stateDir) return null;
  const sessionFile = join(getStateDir(ctx), "session.json");
  if (!isRegularFile(sessionFile)) return null;
  try {
    return JSON.parse(readFileSync(sessionFile, "utf8"));
  } catch {
    return null;
  }
}

function deactivateSessionFile(sessionFile, nowIso, host, { onlyIfActive = false } = {}) {
  if (!isRegularFile(sessionFile)) return;
  try {
    const state = JSON.parse(readFileSync(sessionFile, "utf8"));
    if (onlyIfActive && !state.active) return;
    state.active = false;
    state.current_phase = "cancelled";
    state.cancel_requested = true;
    state.cancelled_at = nowIso;
    state.last_checked_at = nowIso;
    writeJsonAtomic(sessionFile, state, host);
  } catch {
    if (!onlyIfActive) rmSync(sessionFile, { force: true });
  }
}

function clearSessionState(ctx) {
  const stateDir = getStateDir(ctx);
  const sessionFile = join(stateDir, "session.json");
  const nowIso = new Date(ctx.host.now()).toISOString();
  // Write cancel signal file with 30s TTL to prevent TOCTOU race
  try {
    ensureStateDirs(ctx);
    const signal = {
      cancelled_at: nowIso,
      expires_at: new Date(ctx.host.now() + 30_000).toISOString(),
    };
    writeJsonAtomic(join(stateDir, "cancel-signal.json"), signal, ctx.host);
  } catch { /* best effort */ }
  // Deactivate session state (system-level only)
  deactivateSessionFile(sessionFile, nowIso, ctx.host);
  // Mirror-deactivate any active project-root session.json on CC so stale root
  // files can never cause ghost [MODE CONFLICT]s. (Not on pi: workflows are isolated.)
  if (!ctx.pi) {
    const projectRoot = getProjectDir(ctx);
    if (projectRoot !== stateDir) {
      deactivateSessionFile(join(projectRoot, "session.json"), nowIso, ctx.host, { onlyIfActive: true });
    }
  }
}

// --- Main ---

/** The parsed payload, or null when the shell passed raw text (plain-text prompt). */
function payloadOf(input) {
  return input && typeof input === "object" ? input : null;
}

/** The prompt text of a parsed payload (the old `prompt`/`query`/`message` order). */
function promptOf(data) {
  return data.prompt ?? data.query ?? data.message ?? "";
}

/**
 * The pi form of a routing result: context that NAMES the workflow and the
 * skill. The pi extension attaches the instructions itself, so the core never
 * emits a CC Skill instruction on pi.
 */
function piContext(workflow, body) {
  return `[oh-my-beads] workflow: ${workflow}\n\n${body}`;
}

/**
 * Route one prompt. Returns the routing context (a string) or null.
 * This is the CC loop body, unchanged except for the C1 pi branch and the ctx.
 */
function decide(ctx, raw, clean) {
  const { host, pi } = ctx;

  /**
   * A skill routing result. CC keeps the Skill-tool instruction it always had;
   * pi gets context that names the workflow and the skill, because the pi
   * extension attaches the instructions itself (CONTRACTS.md C1: a peer never
   * bootstraps, and the core never prints an instruction).
   */
  const route = (cc, workflow, body) => (pi ? piContext(workflow, body) : cc);

  /** A result that is context on both hosts (a mode conflict carries no instruction). */
  const context = (text) => text;

  // Detect and save user directives ("always use X", "never modify Y", etc.)
  detectAndSaveDirectives(ctx, raw);

  // Exclude "supervise omb" / "omb supervise" spans from triggering invoke.
  const blockedSpans = [];
  collectSpans(clean, SUPERVISE_PATTERN, blockedSpans);

  // 1. Check command-level actions (cancel, update, setup, doctor) first.
  //    Each is guarded by both NEGATOR and isMatchInformational(); suppressed
  //    occurrences add their spans to blockedSpans so inner `omb`/`mr.fast`
  //    tokens cannot fall through to invoke.
  let winner = null;
  for (const kw of KEYWORDS) {
    if (!COMMAND_ACTIONS.has(kw.action)) continue;
    if (!kw.pattern.test(clean)) continue;
    if (findEffectiveMatch(clean, kw.pattern, blockedSpans)) {
      winner = kw;
      break;
    }
    collectSpans(clean, kw.pattern, blockedSpans);
  }

  // 2. Otherwise race task-level actions (external-context, learn, invoke-fast, invoke)
  //    by earliest effective match index so explicit leading `omb`/`mr.fast` commands
  //    take precedence over incidental "fetch docs" / "save this" substrings.
  if (!winner) {
    let winnerAt = Infinity;
    for (const kw of KEYWORDS) {
      if (COMMAND_ACTIONS.has(kw.action)) continue;
      const match = findEffectiveMatch(clean, kw.pattern, blockedSpans);
      if (match && match.index < winnerAt) {
        winnerAt = match.index;
        winner = kw;
      }
    }
  }

  if (!winner) return null;

  const kw = winner;
  {

    if (kw.action === "cancel") {
      if (!ctx.stateDir) return null;
      clearSessionState(ctx);
      return route(
        "[MAGIC KEYWORD: cancel-omb]\n\nYou MUST cancel the active oh-my-beads session. Clear state and report.",
        "cancel",
        "The active oh-my-beads workflow state was cleared and a cancel signal was written. Report the cancellation to the user."
      );
    }

    if (kw.action === "update") {
      return route(
        `[MAGIC KEYWORD: update-omb]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:update-plugin\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
        "update",
        `Skill: oh-my-beads:update-plugin\n\nUser request:\n${raw}\n\nNo pi workflow for 'update' yet: the oh-my-beads:update-plugin skill is not wired on pi, so nothing was started for it.`
      );
    }

    if (kw.action === "setup") {
      return route(
        `[MAGIC KEYWORD: setup-omb]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:setup\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
        "setup",
        `Skill: oh-my-beads:setup\n\nUser request:\n${raw}\n\nNo pi workflow for 'setup' yet: the oh-my-beads:setup skill is not wired on pi, so nothing was started for it.`
      );
    }

    if (kw.action === "doctor") {
      return route(
        `[MAGIC KEYWORD: doctor-omb]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:doctor\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
        "doctor",
        `Skill: oh-my-beads:doctor\n\nUser request:\n${raw}\n\nNo pi workflow for 'doctor' yet: the oh-my-beads:doctor skill is not wired on pi, so nothing was started for it.`
      );
    }

    if (kw.action === "learn") {
      return route(
        `[MAGIC KEYWORD: learn-omb]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:learner\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
        "learn",
        `Skill: oh-my-beads:learner\n\nUser request:\n${raw}\n\nNo pi workflow for 'learn' yet: the oh-my-beads:learner skill is not wired on pi, so nothing was started for it.`
      );
    }

    if (kw.action === "external-context") {
      return route(
        `[MAGIC KEYWORD: external-context]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:external-context\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
        "external-context",
        `Skill: oh-my-beads:external-context\n\nUser request:\n${raw}\n\nNo pi workflow for 'external-context' yet: the oh-my-beads:external-context skill is not wired on pi, so nothing was started for it.`
      );
    }

    if (kw.action === "invoke-fast") {
      // Mode conflict: block Mr.Fast if a live (non-stale, non-terminal) Mr.Beads session is active
      const currentSession = readCurrentSession(ctx);
      const liveSession = isSessionLive(currentSession, host.now());
      if (liveSession && currentSession.mode === "mr.beads") {
        const phase = currentSession.current_phase || "unknown";
        return context(
          `[MODE CONFLICT] Cannot start Mr.Fast — an active Mr.Beads session is in progress ` +
          `(phase: ${phase}). Cancel the current session first with "cancel omb", ` +
          `or wait for it to complete.`
        );
      }

      // Same-mode resume: bare "mr.fast" (or "mr.fast resume/continue") on a live Mr.Fast session
      // preserves current_phase, failure_count, and feature_slug instead of clobbering session.json.
      if (liveSession && currentSession.mode === "mr.fast" && isBareResume(clean, "mr.fast")) {
        touchSessionState(ctx, currentSession);
        const resumedIntent = currentSession.intent || (currentSession.current_phase === "fast_turbo" ? "turbo" : "standard");
        const resumedSkill = "oh-my-beads:mr-fast";
        const { augmented } = upgradePrompt(raw, { mode: "mr.fast" });
        const modelConfig = buildModelConfigSection(host);
        return route(
          `[MAGIC KEYWORD: mr-fast]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: ${resumedSkill}\n\nIntent: ${resumedIntent}\n\nUser request:\n${augmented}${modelConfig}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
          "mr.fast",
          `Skill: ${resumedSkill}\nIntent: ${resumedIntent}\n\nUser request:\n${augmented}${modelConfig}\n\nThe oh-my-beads extension attaches the ${resumedSkill} instructions to this turn.`
        );
      }

      const intent = classifyFastIntent(raw);

      if (intent === "complex") {
        // Complex intent: do NOT activate session, suggest Mr.Beads instead.
        // Never overwrite an already-active Mr.Fast session with active: false.
        if (ctx.stateDir && !(liveSession && currentSession.mode === "mr.fast")) {
          ensureStateDirs(ctx);
          const nowIso = new Date(host.now()).toISOString();
          const state = {
            current_phase: "fast_bootstrap",
            active: false,
            mode: "mr.fast",
            intent: "complex",
            started_at: nowIso,
            last_checked_at: nowIso,
            reinforcement_count: 0,
          };
          writeJsonAtomic(join(getStateDir(ctx), "session.json"), state, host);
        }
        return context(
          `[MAGIC KEYWORD: mr-fast]\n\nThe request appears too complex for Mr.Fast (detected: large-scope work). ` +
          `Consider using Mr.Beads instead for full planning and multi-agent execution:\n\n` +
          `  omb ${raw.replace(/\b(?:mr\.?\s*fast|mrfast)\b/gi, "").trim()}\n\n` +
          `If you still want Mr.Fast, rephrase with a narrower scope.`
        );
      }

      const phase = intent === "turbo" ? "fast_turbo" : "fast_scout";
      if (!writeSessionState(ctx, phase, "mr.fast", intent)) return context("Bind to the existing workflow before resuming it.");
      const { augmented } = upgradePrompt(raw, { mode: "mr.fast" });

      // Route both Turbo and Standard through the unified Mr.Fast orchestrator skill:
      // - turbo → oh-my-beads:mr-fast (Intent: turbo → spawns executor directly)
      // - standard → oh-my-beads:mr-fast (Intent: standard → spawns fast-scout then executor)
      const skill = "oh-my-beads:mr-fast";
      const modelConfig = buildModelConfigSection(host);
      return route(
        `[MAGIC KEYWORD: mr-fast]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: ${skill}\n\nIntent: ${intent}\n\nUser request:\n${augmented}${modelConfig}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
        "mr.fast",
        `Skill: ${skill}\nIntent: ${intent}\n\nUser request:\n${augmented}${modelConfig}\n\nThe oh-my-beads extension attaches the ${skill} instructions to this turn.`
      );
    }

    // Activate Mr.Beads (default mode)
    // Mode conflict: block Mr.Beads if a live (non-stale, non-terminal) Mr.Fast session is active
    {
      const currentSession = readCurrentSession(ctx);
      const liveSession = isSessionLive(currentSession, host.now());
      if (liveSession && currentSession.mode === "mr.fast") {
        const phase = currentSession.current_phase || "unknown";
        return context(
          `[MODE CONFLICT] Cannot start Mr.Beads — an active Mr.Fast session is in progress ` +
          `(phase: ${phase}). Cancel the current session first with "cancel mrfast", ` +
          `or wait for it to complete.`
        );
      }
      if (liveSession && currentSession.mode === "mr.beads" && isBareResume(clean, "mr.beads")) {
        touchSessionState(ctx, currentSession);
      } else {
        if (!writeSessionState(ctx, "bootstrap", "mr.beads")) return context("Bind to the existing workflow before resuming it.");
      }
    }
    const { augmented } = upgradePrompt(raw, { mode: "mr.beads" });
    const modelConfig = buildModelConfigSection(host);
    return route(
      `[MAGIC KEYWORD: oh-my-beads]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:master\n\nUser request:\n${augmented}${modelConfig}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
      "mr.beads",
      `Skill: oh-my-beads:master\n\nUser request:\n${augmented}${modelConfig}\n\nThe oh-my-beads extension attaches the oh-my-beads:master instructions to this turn.`
    );
  }

  // No keyword matched — pass through
  return null;
}

/**
 * @param {object|string|null} input — parsed UserPromptSubmit payload, or the raw
 *   prompt text when the shell could not parse stdin (the old plain-text path)
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {object} the UserPromptSubmit hook output object (the shell prints it)
 */
export async function handle(input, host) {
  const data = payloadOf(input);
  const env = host.env ?? {};
  const rawText = typeof input === "string" ? input : null;

  // C1: on pi only the workflow root routes a prompt or mutates the workflow.
  // A peer's prompt is its spawn brief, not a user request: no bootstrap, no
  // cancel, no state and no context. The pi identity alone decides this: the
  // inherited OMB_* worker flags are the CC fallback and must not silence a
  // verified pi root (review P1-1).
  if (host.kind === "pi") {
    if (!isWorkflowRoot(data, host)) return hookOutput(null, host);
  } else if (data?.agent_id || data?.agent_type || env.OMB_AGENT_ROLE || env.OMB_TEAM_WORKER) {
    // Guard: skip keyword matching inside subagents (prevents infinite spawn loops).
    // Documented signal: hook input carries agent_id / agent_type only inside a subagent.
    // OMB_AGENT_ROLE / OMB_TEAM_WORKER env vars are kept as CC fallbacks.
    return hookOutput(null, host);
  }

  // P1-1: one selector. An incomplete or contradictory identity selects nothing.
  // AUD-01: when CC supplies session_id, scope state under sessions/<session_id>/
  // (falling back to project root only when session_id is absent). Keep ccDir: host.projectDir
  // to preserve CC shell-cwd parity.
  const ccSessionId = data?.session_id || data?.sessionId || env.CLAUDE_SESSION_ID || null;
  const selection = workflowSelection(data, host, {
    ccDir: host.projectDir,
    ccSessionId,
    ccState: "session",
  });
  if (!selection.ok) return hookOutput(null, host);
  const { dir, sessionId, identity } = selection;
  const ctx = {
    host,
    dir,
    sessionId,
    identity,
    pi: host.kind === "pi",
    stateDir: selection.stateDir,
  };
  const raw = data ? promptOf(data) : (rawText ?? "");
  const userText = stripSystemEnvelopes(raw);
  if (!userText.trim()) return hookOutput(null, host);
  const clean = sanitize(userText);

  return hookOutput(decide(ctx, userText, clean), host);
}
