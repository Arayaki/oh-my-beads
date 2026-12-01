#!/usr/bin/env node

/**
 * oh-my-beads keyword detector — UserPromptSubmit hook.
 *
 * Detects "oh-my-beads" / "omb" keywords in user prompts and routes
 * directly to the appropriate skill (master, fast-scout, or executor).
 * Also handles "cancel omb" / "stop omb" to clear active sessions.
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { upgradePrompt } from "./prompt-leverage.mjs";
import { getProjectStateRoot, ensureDir } from "./state-tools/resolve-state-dir.mjs";
import { hookOutput as _hookOutput, getQuietLevel, isRegularFile } from "./helpers.mjs";
import { loadMemory, saveMemory, addDirective } from "./project-memory.mjs";
import { loadConfig, getModelForRole, DEFAULT_MODELS } from "./config.mjs";

// --- Config ---
const KEYWORDS = [
  // Cancel patterns (check first — order matters)
  { pattern: /\b(?:cancel\s*mr\.?fast|stop\s*mr\.?fast)\b/i, action: "cancel" },
  { pattern: /\b(?:cancel\s*mr\.?beads|stop\s*mr\.?beads)\b/i, action: "cancel" },
  { pattern: /\b(?:cancel\s*omb|stop\s*omb|cancel\s*oh-my-beads)\b/i, action: "cancel" },
  // Update pattern (before invoke patterns to avoid omb catching it)
  { pattern: /\b(?:update\s*omb|omb\s*update|update\s*oh-my-beads|upgrade\s*omb|omb\s*upgrade)\b/i, action: "update" },
  // Setup pattern (before invoke patterns to avoid omb catching it)
  { pattern: /\b(?:setup\s+omb|omb\s+setup|setup\s+oh-my-beads)\b/i, action: "setup" },
  // Doctor pattern (before invoke patterns to avoid omb catching it)
  { pattern: /\b(?:doctor\s+omb|omb\s+doctor|doctor\s+oh-my-beads)\b/i, action: "doctor" },
  // External context pattern (before invoke patterns to avoid omb catching it)
  { pattern: /\b(?:fetch\s+docs|find\s+docs|external\s+context)\b/i, action: "external-context" },
  // Learn pattern (before invoke patterns to avoid omb catching it)
  { pattern: /\b(?:learn\s+this|save\s+this|remember\s+this\s+pattern)\b/i, action: "learn" },
  // Invoke patterns (mr.fast before omb to avoid omb catching everything)
  { pattern: /\b(?:mr\.?\s*fast|mrfast)\b/i, action: "invoke-fast" },
  { pattern: /\b(?:mr\.?\s*beads|mrbeads)\b/i, action: "invoke" },
  { pattern: /\b(?:oh-my-beads|omb)\b/i, action: "invoke" },
];

function getStateDir() {
  return getProjectStateRoot(process.cwd());
}

// --- Model Config ---

/**
 * Build a model configuration section for skill invocations.
 * Only includes roles that differ from defaults.
 * @returns {string} Model config section or empty string if all defaults.
 */
function buildModelConfigSection() {
  try {
    const config = loadConfig();
    const overrides = [];
    for (const [role, model] of Object.entries(config.models)) {
      if (model !== DEFAULT_MODELS[role]) {
        overrides.push(`  - ${role}: ${model}`);
      }
    }
    if (overrides.length === 0) return "";
    return `\n\n## Model Configuration\nCustom model overrides active:\n${overrides.join("\n")}\nAll other roles use defaults.`;
  } catch {
    return "";
  }
}

// --- Helpers ---
function extractPrompt(input) {
  try {
    const data = JSON.parse(input);
    // Claude Code sends `prompt` field for UserPromptSubmit hook.
    // `query` and `message` are legacy fallbacks for test compatibility.
    return data.prompt ?? data.query ?? data.message ?? (typeof data === "string" ? data : "");
  } catch {
    return input; // plain text
  }
}

function sanitize(text) {
  return text
    .replace(/<[^>]+>/g, "")       // strip XML/HTML tags
    .replace(/`[^`]+`/g, "")       // strip inline code
    .replace(/```[\s\S]*?```/g, "") // strip fenced code blocks
    .replace(/https?:\/\/\S+/g, "") // strip URLs
    .replace(/[\/\\][\w.\-\/\\]+/g, ""); // strip file paths
}

function isInformational(text, keyword) {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const kwRegex = new RegExp(escaped, "gi");
  let match;
  while ((match = kwRegex.exec(text)) !== null) {
    // Check ±80 char context window around the match
    const start = Math.max(0, match.index - 80);
    const end = Math.min(text.length, match.index + match[0].length + 80);
    const window = text.slice(start, end).toLowerCase();
    // English inquiry patterns
    if (/(?:what|how|why|explain|describe|tell\s+me\s+about|does|can|is\s+there|when\s+to\s+use|where|who)\s+(?:is|does|are|do|should|would|could|can)?/.test(window)) return true;
    // Trailing question mark within window
    if (/\?\s*$/.test(window.trim())) return true;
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

const hookOutput = (additionalContext) => {
  const quiet = getQuietLevel();
  // At quiet level 2, suppress non-critical keyword output (informational parts).
  // MAGIC KEYWORD routing and cancel signals are always critical.
  if (quiet >= 2 && additionalContext && !additionalContext.includes("MAGIC KEYWORD") && !additionalContext.includes("cancel-omb")) {
    _hookOutput("UserPromptSubmit", null);
    return;
  }
  _hookOutput("UserPromptSubmit", additionalContext);
};

function ensureStateDirs() {
  ensureDir(getStateDir());
}

function writeSessionState(phase, mode = "mr.beads", intent = undefined) {
  ensureStateDirs();
  const state = {
    current_phase: phase,
    active: true,
    mode,
    started_at: new Date().toISOString(),
    reinforcement_count: 0,
    awaiting_confirmation: true,
  };
  if (intent) state.intent = intent;
  const content = JSON.stringify(state, null, 2);
  writeFileSync(join(getStateDir(), "session.json"), content);
}

// --- Mr.Fast Intent Classification ---

// Turbo: requires BOTH an explicit file path (with extension) AND a specific location
// (line number, function name, or very specific change like "remove console.log")
const TURBO_PATTERNS = [
  // file.ext:linenum — explicit file with line number
  /[\w./\\-]+\.\w{1,5}\s*:\s*\d+/i,
  // line N of/in file.ext — line number referencing a file
  /\bline\s+\d+\s+(?:of|in)\s+[\w./\\-]+\.\w{1,5}\b/i,
  // on line N of/in file.ext
  /\bon\s+line\s+\d+\s+(?:of|in)\s+[\w./\\-]+\.\w{1,5}\b/i,
  // at line N in file.ext
  /\bat\s+line\s+\d+\s+(?:in|of)\s+[\w./\\-]+\.\w{1,5}\b/i,
  // action + specific target (well-known code element) + in file.ext
  /\b(?:fix|change|replace|update|remove|add|rename)\s+(?:the\s+)?(?:return\s+type|type\s+annotation|import|export|console\.log|debugger)\b.{0,40}\b(?:in|at|on|of)\s+[\w./\\-]+\.\w{1,5}\b/i,
  // action + "function/method/variable/class NAME" + in file.ext
  /\b(?:fix|change|replace|update|remove|add|rename)\s+(?:the\s+)?(?:function|method|variable|class|const|let|var)\s+\w+\b.{0,40}\b(?:in|at|on|of)\s+[\w./\\-]+\.\w{1,5}\b/i,
  // action + camelCase/snake_case identifier + in file.ext — named target
  /\b(?:change|replace|update|rename)\s+(?:the\s+)?\w+(?:[A-Z]\w*|_\w+)\b.{0,40}\b(?:in|at|on|of)\s+[\w./\\-]+\.\w{1,5}\b/i,
];

// Complex: large-scope work → suggest Mr.Beads instead
const COMPLEX_PATTERNS = [
  /\brefactor\s+(?:the\s+)?entire\b/i,
  /\bredesign\b/i,
  /\brebuild\b/i,
  /\bnew\s+system\b/i,
  /\bmultiple\s+modules\b/i,
  /\brewrite\s+(?:the\s+)?(?:entire|all|whole)\b/i,
  /\boverhaul\b/i,
  /\bfrom\s+scratch\b/i,
];

/**
 * Classify the user's Mr.Fast prompt into an intent tier.
 * @param {string} rawPrompt - The raw user prompt (before sanitization)
 * @returns {"turbo"|"standard"|"complex"}
 */
function classifyFastIntent(rawPrompt) {
  // Check complex first — complex overrides turbo
  for (const pattern of COMPLEX_PATTERNS) {
    if (pattern.test(rawPrompt)) return "complex";
  }

  // Check turbo patterns (explicit file + approach)
  for (const pattern of TURBO_PATTERNS) {
    if (pattern.test(rawPrompt)) return "turbo";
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
  // Fast path: skip all pattern matching if no directive keywords present
  if (!DIRECTIVE_QUICK_CHECK.test(rawPrompt)) return [];

  const directives = [];
  for (const pattern of DIRECTIVE_PATTERNS) {
    const match = rawPrompt.match(pattern);
    if (match) {
      // Use the full matched phrase as the directive (trim trailing punctuation)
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
function detectAndSaveDirectives(rawPrompt) {
  try {
    const directives = extractDirectives(rawPrompt);
    if (directives.length === 0) return;

    const stateDir = getStateDir();
    const memory = loadMemory(stateDir);

    for (const directive of directives) {
      // Skip if this directive already exists (avoid duplicates)
      const existing = (memory.userDirectives || []).find(d => d.directive === directive);
      if (!existing) {
        addDirective(memory, directive, "normal");
      }
    }

    saveMemory(stateDir, memory);
  } catch { /* best effort */ }
}

function readCurrentSession() {
  const sessionFile = join(getStateDir(), "session.json");
  if (!isRegularFile(sessionFile)) return null;
  try {
    return JSON.parse(readFileSync(sessionFile, "utf8"));
  } catch {
    return null;
  }
}

function clearSessionState() {
  const stateDir = getStateDir();
  const sessionFile = join(stateDir, "session.json");
  // Write cancel signal file with 30s TTL to prevent TOCTOU race
  try {
    ensureStateDirs();
    const signal = {
      cancelled_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30_000).toISOString(),
    };
    const signalContent = JSON.stringify(signal, null, 2);
    writeFileSync(join(stateDir, "cancel-signal.json"), signalContent);
  } catch { /* best effort */ }
  // Deactivate session state (system-level only)
  if (isRegularFile(sessionFile)) {
    try {
      const state = JSON.parse(readFileSync(sessionFile, "utf8"));
      state.active = false;
      state.current_phase = "cancelled";
      state.cancelled_at = new Date().toISOString();
      writeFileSync(sessionFile, JSON.stringify(state, null, 2));
    } catch {
      rmSync(sessionFile, { force: true });
    }
  }
}

// --- Main ---
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  // Guard: skip keyword matching inside subagents (prevents infinite spawn loops).
  // Documented signal: hook input carries agent_id / agent_type only inside a subagent.
  // OMB_AGENT_ROLE / OMB_TEAM_WORKER env vars are kept as fallbacks.
  let hookInput = null;
  try { hookInput = JSON.parse(input.trim()); } catch { /* plain text prompt */ }
  if (hookInput?.agent_id || hookInput?.agent_type || process.env.OMB_AGENT_ROLE || process.env.OMB_TEAM_WORKER) {
    hookOutput(null);
    return;
  }

  const raw = extractPrompt(input.trim());
  const clean = sanitize(raw);

  // Detect and save user directives ("always use X", "never modify Y", etc.)
  detectAndSaveDirectives(raw);

  const invokeKws = KEYWORDS.filter((k) => k.action === "invoke" || k.action === "invoke-fast");
  const invokeInfo = (kw) => kw.action === "invoke-fast"
    ? (isInformational(clean, "mr.fast") || isInformational(clean, "mrfast"))
    : (isInformational(clean, "omb") || isInformational(clean, "oh-my-beads") || isInformational(clean, "mr.beads") || isInformational(clean, "mrbeads"));
  let invokeWinner = null;
  let winnerAt = Infinity;
  for (const k of invokeKws) {
    if (invokeInfo(k)) continue;
    const at = firstEffectiveIndex(clean, k.pattern);
    if (at >= 0 && at < winnerAt) { winnerAt = at; invokeWinner = k; }
  }

  for (const kw of KEYWORDS) {
    if (!kw.pattern.test(clean)) continue;
    if ((kw.action === "invoke" || kw.action === "invoke-fast") && kw !== invokeWinner) continue;

    // Skip informational context ("what is omb?", "what is mr.fast?")
    if (kw.action === "invoke" && (isInformational(clean, "omb") || isInformational(clean, "oh-my-beads") || isInformational(clean, "mr.beads") || isInformational(clean, "mrbeads"))) continue;
    if (kw.action === "invoke-fast" && (isInformational(clean, "mr.fast") || isInformational(clean, "mrfast"))) continue;
    if (kw.action === "update" && (isInformational(clean, "update omb") || isInformational(clean, "omb update"))) continue;
    if (kw.action === "setup" && (isInformational(clean, "setup omb") || isInformational(clean, "omb setup"))) continue;
    if (kw.action === "doctor" && (isInformational(clean, "doctor omb") || isInformational(clean, "omb doctor"))) continue;
    if (kw.action === "learn" && (isInformational(clean, "learn this") || isInformational(clean, "save this") || isInformational(clean, "remember this pattern"))) continue;
    if (kw.action === "external-context" && (isInformational(clean, "fetch docs") || isInformational(clean, "find docs") || isInformational(clean, "external context"))) continue;

    if (kw.action === "cancel") {
      clearSessionState();
      hookOutput("[MAGIC KEYWORD: cancel-omb]\n\nYou MUST cancel the active oh-my-beads session. Clear state and report.");
      return;
    }

    if (kw.action === "update") {
      hookOutput(
        `[MAGIC KEYWORD: update-omb]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:update-plugin\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`
      );
      return;
    }

    if (kw.action === "setup") {
      hookOutput(
        `[MAGIC KEYWORD: setup-omb]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:setup\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`
      );
      return;
    }

    if (kw.action === "doctor") {
      hookOutput(
        `[MAGIC KEYWORD: doctor-omb]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:doctor\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`
      );
      return;
    }

    if (kw.action === "learn") {
      hookOutput(
        `[MAGIC KEYWORD: learn-omb]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:learner\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`
      );
      return;
    }

    if (kw.action === "external-context") {
      hookOutput(
        `[MAGIC KEYWORD: external-context]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:external-context\n\nUser request:\n${raw}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`
      );
      return;
    }

    if (kw.action === "invoke-fast") {
      // Mode conflict: block Mr.Fast if Mr.Beads is active
      const currentSession = readCurrentSession();
      if (currentSession?.active && currentSession.mode === "mr.beads") {
        const phase = currentSession.current_phase || "unknown";
        hookOutput(
          `[MODE CONFLICT] Cannot start Mr.Fast — an active Mr.Beads session is in progress ` +
          `(phase: ${phase}). Cancel the current session first with "cancel omb", ` +
          `or wait for it to complete.`
        );
        return;
      }

      const intent = classifyFastIntent(raw);

      if (intent === "complex") {
        // Complex intent: do NOT activate session, suggest Mr.Beads instead
        ensureStateDirs();
        const state = {
          current_phase: "fast_bootstrap",
          active: false,
          mode: "mr.fast",
          intent: "complex",
          started_at: new Date().toISOString(),
          reinforcement_count: 0,
        };
        writeFileSync(join(getStateDir(), "session.json"), JSON.stringify(state, null, 2));
        hookOutput(
          `[MAGIC KEYWORD: mr-fast]\n\nThe request appears too complex for Mr.Fast (detected: large-scope work). ` +
          `Consider using Mr.Beads instead for full planning and multi-agent execution:\n\n` +
          `  omb ${raw.replace(/\b(?:mr\.?\s*fast|mrfast)\b/gi, "").trim()}\n\n` +
          `If you still want Mr.Fast, rephrase with a narrower scope.`
        );
        return;
      }

      const phase = intent === "turbo" ? "fast_turbo" : "fast_scout";
      writeSessionState(phase, "mr.fast", intent);
      const { augmented } = upgradePrompt(raw, { mode: "mr.fast" });

      // Route directly to the appropriate skill based on intent:
      // - turbo → executor (skip fast-scout entirely)
      // - standard → fast-scout (then executor)
      const skill = intent === "turbo" ? "oh-my-beads:executor" : "oh-my-beads:fast-scout";
      const modelConfig = buildModelConfigSection();
      hookOutput(
        `[MAGIC KEYWORD: mr-fast]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: ${skill}\n\nIntent: ${intent}\n\nUser request:\n${augmented}${modelConfig}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`
      );
      return;
    }

    // Activate Mr.Beads (default mode)
    // Mode conflict: block Mr.Beads if Mr.Fast is active
    {
      const currentSession = readCurrentSession();
      if (currentSession?.active && currentSession.mode === "mr.fast") {
        const phase = currentSession.current_phase || "unknown";
        hookOutput(
          `[MODE CONFLICT] Cannot start Mr.Beads — an active Mr.Fast session is in progress ` +
          `(phase: ${phase}). Cancel the current session first with "cancel mrfast", ` +
          `or wait for it to complete.`
        );
        return;
      }
    }
    writeSessionState("bootstrap", "mr.beads");
    const { augmented } = upgradePrompt(raw, { mode: "mr.beads" });
    const modelConfig = buildModelConfigSection();
    hookOutput(
      `[MAGIC KEYWORD: oh-my-beads]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: oh-my-beads:master\n\nUser request:\n${augmented}${modelConfig}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`
    );
    return;
  }

  // No keyword matched — pass through
  hookOutput(null);
});
