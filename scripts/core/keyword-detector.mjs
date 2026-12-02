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
import { buildHookOutput, getQuietLevel, isRegularFile } from "../helpers.mjs";
import { loadMemory, saveMemory, addDirective } from "../project-memory.mjs";
import { loadConfig, DEFAULT_MODELS } from "../config.mjs";
import { isWorkflowRoot, workflowSelection } from "./workflow.mjs";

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
 * Only includes roles that differ from defaults.
 * @returns {string} Model config section or empty string if all defaults.
 */
function buildModelConfigSection(host) {
  try {
    const config = loadConfig(host);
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
  const state = {
    current_phase: phase,
    active: true,
    mode,
    started_at: new Date(ctx.host.now()).toISOString(),
    reinforcement_count: 0,
    awaiting_confirmation: true,
  };
  if (intent) state.intent = intent;
  const content = JSON.stringify(state, null, 2);
  try {
    writeFileSync(join(stateDir, "session.json"), content, ctx.stateDir ? undefined : { flag: "wx" });
  } catch (error) {
    if (!ctx.stateDir && error.code === "EEXIST") return false;
    throw error;
  }
  return true;
}

// --- Mr.Fast Intent Classification ---

// Turbo: requires BOTH an explicit file path (with extension) AND a specific location
// (line number, function name, or very specific change like "remove a debug log")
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

function clearSessionState(ctx) {
  const stateDir = getStateDir(ctx);
  const sessionFile = join(stateDir, "session.json");
  // Write cancel signal file with 30s TTL to prevent TOCTOU race
  try {
    ensureStateDirs(ctx);
    const signal = {
      cancelled_at: new Date(ctx.host.now()).toISOString(),
      expires_at: new Date(ctx.host.now() + 30_000).toISOString(),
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
      state.cancelled_at = new Date(ctx.host.now()).toISOString();
      writeFileSync(sessionFile, JSON.stringify(state, null, 2));
    } catch {
      rmSync(sessionFile, { force: true });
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
      // Mode conflict: block Mr.Fast if Mr.Beads is active
      const currentSession = readCurrentSession(ctx);
      if (currentSession?.active && currentSession.mode === "mr.beads") {
        const phase = currentSession.current_phase || "unknown";
        return context(
          `[MODE CONFLICT] Cannot start Mr.Fast — an active Mr.Beads session is in progress ` +
          `(phase: ${phase}). Cancel the current session first with "cancel omb", ` +
          `or wait for it to complete.`
        );
      }

      const intent = classifyFastIntent(raw);

      if (intent === "complex") {
        // Complex intent: do NOT activate session, suggest Mr.Beads instead
        if (ctx.stateDir) {
          ensureStateDirs(ctx);
          const state = {
            current_phase: "fast_bootstrap",
            active: false,
            mode: "mr.fast",
            intent: "complex",
            started_at: new Date(host.now()).toISOString(),
            reinforcement_count: 0,
          };
          writeFileSync(join(getStateDir(ctx), "session.json"), JSON.stringify(state, null, 2));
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

      // Route directly to the appropriate skill based on intent:
      // - turbo → executor (skip fast-scout entirely)
      // - standard → fast-scout (then executor)
      const skill = intent === "turbo" ? "oh-my-beads:executor" : "oh-my-beads:fast-scout";
      const modelConfig = buildModelConfigSection(host);
      return route(
        `[MAGIC KEYWORD: mr-fast]\n\nYou MUST invoke the skill using the Skill tool:\n\nSkill: ${skill}\n\nIntent: ${intent}\n\nUser request:\n${augmented}${modelConfig}\n\nIMPORTANT: Invoke the skill IMMEDIATELY. Do not proceed without loading the skill instructions.`,
        "mr.fast",
        `Skill: ${skill}\nIntent: ${intent}\n\nUser request:\n${augmented}${modelConfig}\n\nThe oh-my-beads extension attaches the ${skill} instructions to this turn.`
      );
    }

    // Activate Mr.Beads (default mode)
    // Mode conflict: block Mr.Beads if Mr.Fast is active
    {
      const currentSession = readCurrentSession(ctx);
      if (currentSession?.active && currentSession.mode === "mr.fast") {
        const phase = currentSession.current_phase || "unknown";
        return context(
          `[MODE CONFLICT] Cannot start Mr.Beads — an active Mr.Fast session is in progress ` +
          `(phase: ${phase}). Cancel the current session first with "cancel mrfast", ` +
          `or wait for it to complete.`
        );
      }
    }
    if (!writeSessionState(ctx, "bootstrap", "mr.beads")) return context("Bind to the existing workflow before resuming it.");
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
  // R2-P1-3: the prompt hooks keep the old CC project-level store (no `sessions/<id>`).
  const selection = workflowSelection(data, host, { ccDir: host.projectDir, ccState: "project" });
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
  const clean = sanitize(raw);

  return hookOutput(decide(ctx, raw, clean), host);
}
