/**
 * oh-my-beads core — Skill Injector (pi port P1.3).
 *
 * UserPromptSubmit: auto-discovers learned skill files and returns the injected
 * context. The CC shell (scripts/skill-injector.mjs) prints the returned object;
 * the pi adapter keeps it as context for the turn.
 *
 * Core contract (plan §4, CONTRACTS.md C1):
 *  - no stdin, no stdout, no exit and no ambient environment: `handle(input, host)`
 *    returns the hook output object.
 *  - `input` is the parsed UserPromptSubmit payload, or the raw stdin text when
 *    the shell could not parse it (the old plain-text path: the whole input is
 *    the prompt). `null`/`""` is the empty-prompt path.
 *  - every ambient value comes from `host`: the cwd fallback is
 *    host.projectDir, OMB_HOME is read through getSystemRoot(host), and
 *    host.now() stamps the dedup bookkeeping.
 *  - C1 workflow selection is additive: when the pi adapter supplies an identity
 *    (`input.workflow.projectRoot`), the project skills directory and the dedup
 *    state are resolved from the workflow's checkout — the same project state
 *    root state-bridge resolves — not from the caller's own cwd. No CC hook
 *    supplies an identity, so a CC injection is unchanged.
 *
 * Skill discovery:
 *   1. {cwd}/.oh-my-beads/skills/ (project-level, highest priority)
 *   2. ~/.oh-my-beads/skills/ (user-global)
 *
 * Skill file format: YAML frontmatter (name, description, triggers[], source, tags[])
 * + markdown body (# Problem, # Solution).
 *
 * Matching: word-boundary regex match of triggers against user prompt.
 * Scoring: +10 per single-word trigger match, +15 per multi-word trigger match.
 * Cap: MAX_SKILLS=3 per prompt.
 * Dedup: tracks injected skills per session to avoid re-injection.
 * Feedback: tracks negative feedback per skill; suppresses skills with ≥3 negatives.
 *
 * OMB_QUIET support: suppress at level 2.
 * Early-returns if no .oh-my-beads/skills/ directories exist.
 */

import { readdirSync, readFileSync, existsSync } from "fs";
import { join } from "path";
import { buildHookOutput, readJson, writeJsonAtomic, getQuietLevel, isRegularFile } from "../helpers.mjs";
import { getSystemRoot, getProjectStateRoot } from "../state-tools/resolve-state-dir.mjs";
import { isWorkflowRoot, workflowSelection } from "./workflow.mjs";

const HOOK_EVENT = "UserPromptSubmit";

// --- Config ---
const MAX_SKILLS = 3;
const SCORE_PER_TRIGGER = 10;
const SCORE_PER_MULTI_WORD_TRIGGER = 15;
const MIN_SCORE_THRESHOLD = 10;
const NEGATIVE_FEEDBACK_THRESHOLD = 3;

// --- Helpers ---

/** The parsed payload, or null when the shell handed over raw text. */
function payloadOf(input) {
  return input && typeof input === "object" ? input : null;
}

/** The user prompt: `prompt`, then the legacy `query`/`message` keys. */
function promptOf(data) {
  return data.prompt ?? data.query ?? data.message ?? "";
}

/**
 * Parse simple YAML frontmatter from a markdown file content.
 * Returns { frontmatter: object, body: string }.
 *
 * Handles:
 *   - String fields: name, description, source
 *   - Array fields: triggers[], tags[] (YAML list with `- item` syntax)
 */
function parseFrontmatter(content) {
  const frontmatter = {};
  let body = content;

  const fmMatch = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!fmMatch) return { frontmatter, body };

  const [, fmRaw, bodyRaw] = fmMatch;
  body = bodyRaw;

  let currentKey = null;
  let isArray = false;

  for (const line of fmRaw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    // Array item: "  - item"
    if (trimmed.startsWith("- ") && isArray && currentKey) {
      frontmatter[currentKey].push(trimmed.slice(2).trim().replace(/^['"]|['"]$/g, ""));
      continue;
    }

    const kvMatch = trimmed.match(/^([\w-]+):\s*(.*)$/);
    if (!kvMatch) continue;

    const [, key, value] = kvMatch;
    currentKey = key;

    if (!value) {
      // Empty value — next lines may be array items
      frontmatter[currentKey] = [];
      isArray = true;
    } else if (value.startsWith("[") && value.endsWith("]")) {
      // Inline array: [a, b, c]
      frontmatter[currentKey] = value
        .slice(1, -1)
        .split(",")
        .map(s => s.trim().replace(/^['"]|['"]$/g, ""))
        .filter(Boolean);
      isArray = false;
    } else {
      frontmatter[currentKey] = value.replace(/^['"]|['"]$/g, "");
      isArray = false;
    }
  }

  return { frontmatter, body };
}

/**
 * Discover skill files from a directory.
 * Returns array of { name, description, triggers, source, tags, body, filePath, priority }.
 */
export function discoverSkills(dir, priority) {
  if (!existsSync(dir)) return [];

  const skills = [];
  let files;
  try {
    files = readdirSync(dir).filter(f => f.endsWith(".md"));
  } catch {
    return [];
  }

  for (const file of files) {
    try {
      const filePath = join(dir, file);
      if (!isRegularFile(filePath)) continue; // a FIFO would block the read for ever (row 24)
      const content = readFileSync(filePath, "utf8");
      const { frontmatter, body } = parseFrontmatter(content);

      // Require at minimum: name and triggers
      if (!frontmatter.name || !Array.isArray(frontmatter.triggers) || frontmatter.triggers.length === 0) {
        continue;
      }

      skills.push({
        name: frontmatter.name,
        description: frontmatter.description || "",
        triggers: frontmatter.triggers,
        source: frontmatter.source || "unknown",
        tags: Array.isArray(frontmatter.tags) ? frontmatter.tags : [],
        body: body.trim(),
        filePath,
        priority,
      });
    } catch {
      // Skip unreadable files
      continue;
    }
  }

  return skills;
}

/**
 * Escape special regex characters in a string.
 */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Match skill triggers against user prompt using word-boundary matching.
 * Returns score: +10 per single-word trigger match, +15 per multi-word trigger match.
 * Uses word-boundary regex instead of naive substring to avoid false positives
 * (e.g., "auth" should not match "author", "authorize", "authentication").
 */
export function scoreSkill(skill, prompt) {
  const lowerPrompt = prompt.toLowerCase();
  let score = 0;
  for (const trigger of skill.triggers) {
    const lowerTrigger = trigger.toLowerCase();
    const isMultiWord = lowerTrigger.includes(" ");
    try {
      // Punctuation-safe word boundary matching: supports .env, c++, @scope, --flag, .mcp.json
      const startsWord = /^\w/.test(lowerTrigger);
      const endsWord = /\w$/.test(lowerTrigger);
      const pre = startsWord ? "(?<![\\w])" : "(?:^|[\\s(\\[{\"',;:])";
      const post = endsWord ? "(?![\\w])" : "(?=$|[\\s)\\]}\"',;:])";
      const pattern = new RegExp(`${pre}${escapeRegex(lowerTrigger)}${post}`, "i");
      if (pattern.test(lowerPrompt)) {
        score += isMultiWord ? SCORE_PER_MULTI_WORD_TRIGGER : SCORE_PER_TRIGGER;
      }
    } catch {
      // Fallback to exact includes if regex fails
      if (lowerPrompt.includes(lowerTrigger)) {
        score += isMultiWord ? SCORE_PER_MULTI_WORD_TRIGGER : SCORE_PER_TRIGGER;
      }
    }
  }
  return score;
}

/**
 * Load previously injected skill names for this session.
 * Session-scoped: if the session's started_at differs from the stored one,
 * treat as a fresh session (all skills eligible for re-injection).
 */
function loadInjectedSkills(stateDir) {
  const filePath = join(stateDir, "injected-skills.json");
  const data = readJson(filePath);
  if (!data?.skills || !Array.isArray(data.skills)) return [];

  // Session-scoped dedup: check if the current session matches the stored one
  const sessionFile = join(stateDir, "session.json");
  const session = readJson(sessionFile);
  const currentStartedAt = session?.started_at || null;
  const storedStartedAt = data.session_started_at || null;

  // If session changed (different started_at), reset dedup
  if (currentStartedAt && storedStartedAt && currentStartedAt !== storedStartedAt) {
    return [];
  }

  return data.skills;
}

/**
 * Save injected skill names for this session, with per-skill tracking.
 * Includes session_started_at for session-scoped dedup.
 */
function saveInjectedSkills(stateDir, skillNames, newlyInjected, host) {
  const filePath = join(stateDir, "injected-skills.json");
  const existing = readJson(filePath) || {};
  const tracking = existing.tracking || {};

  // Update tracking for newly injected skills
  for (const name of newlyInjected) {
    if (!tracking[name]) {
      tracking[name] = { totalInjections: 0, lastInjected: null };
    }
    tracking[name].totalInjections += 1;
    tracking[name].lastInjected = new Date(host.now()).toISOString();
  }

  // Read current session's started_at for session-scoped dedup
  const sessionFile = join(stateDir, "session.json");
  const session = readJson(sessionFile);
  const sessionStartedAt = session?.started_at || null;

  writeJsonAtomic(filePath, {
    skills: skillNames,
    session_started_at: sessionStartedAt,
    tracking,
    updated_at: new Date(host.now()).toISOString(),
  }, host);
}

/**
 * Load skill feedback data (negative feedback counts).
 * Returns object: { slug: { negativeCount, lastNegative, reason } }
 */
export function loadSkillFeedback(stateDir) {
  const filePath = join(stateDir, "skill-feedback.json");
  return readJson(filePath) || {};
}

/**
 * Check if a skill is suppressed due to negative feedback.
 * Applies time-based decay: if the last negative feedback was more than 14 days ago,
 * halve the negativeCount (round down). This allows skills to recover if the codebase changes.
 */
function isSkillSuppressed(feedback, skillName, now) {
  const entry = feedback[skillName];
  if (!entry) return false;
  let count = entry.negativeCount || 0;

  // Time-based decay: halve negativeCount if last negative was >14 days ago
  if (entry.lastNegative && count >= NEGATIVE_FEEDBACK_THRESHOLD) {
    const lastNeg = new Date(entry.lastNegative).getTime();
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    if (now - lastNeg > fourteenDaysMs) {
      count = Math.floor(count / 2);
      // Persist the decayed count back to the feedback object (in-memory only;
      // will be saved on next feedback write)
      entry.negativeCount = count;
    }
  }

  return count >= NEGATIVE_FEEDBACK_THRESHOLD;
}

/**
 * Format matched skills into injection context.
 * Includes feedback hint so agents can report unhelpful skills.
 */
function formatInjection(matchedSkills) {
  const parts = matchedSkills.map(s => {
    const slug = s.name;
    let section = `### ${s.name}`;
    if (s.description) section += `\n${s.description}`;
    if (s.body) section += `\n\n${s.body}`;
    section += `\n\n_(Report issues: \`<skill-feedback name="${slug}" useful="false">reason</skill-feedback>\`)_`;
    return section;
  });
  return `<omb-learned-skills>\n${parts.join("\n\n---\n\n")}\n</omb-learned-skills>`;
}

// --- Main ---

/**
 * @param {object|string|null} input — parsed UserPromptSubmit payload, or the raw
 *   stdin text when the shell could not parse it
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {object} the UserPromptSubmit hook output object (the shell prints it)
 */
export async function handle(input, host) {
  const data = payloadOf(input);
  const pi = host.kind === "pi";

  // C1: only the workflow root may inject on pi. Also skip CC subagents.
  if (pi && !isWorkflowRoot(data, host)) return buildHookOutput(HOOK_EVENT, null);
  if (!pi && (data?.agent_id || data?.agent_type)) return buildHookOutput(HOOK_EVENT, null);

  // P1-1: one selector. An incomplete or contradictory identity selects nothing.
  // AUD-01: when CC supplies session_id, scope injected-skills.json & session.json under
  // sessions/<session_id>/ (falling back to project root only when session_id is absent).
  const env = host?.env ?? {};
  const ccSessionId = data?.session_id || data?.sessionId || env.CLAUDE_SESSION_ID || null;
  const selection = workflowSelection(data, host, {
    ccDir: data?.cwd ?? data?.directory ?? host.projectDir,
    ccSessionId,
    ccState: "session",
  });
  if (!selection.ok) return buildHookOutput(HOOK_EVENT, null);
  const prompt = data ? promptOf(data) : (typeof input === "string" ? input : "");
  const cwd = selection.dir;

  // Determine skill directories
  const projectSkillsDir = join(cwd, ".oh-my-beads", "skills");
  const globalSkillsDir = join(getSystemRoot(host), "skills");

  // Early-return if neither directory exists
  if (!existsSync(projectSkillsDir) && !existsSync(globalSkillsDir)) {
    return buildHookOutput(HOOK_EVENT, null);
  }

  // Discover skills from both directories
  // Project skills have higher priority (1) than global skills (2)
  const projectSkills = discoverSkills(projectSkillsDir, 1);
  const globalSkills = discoverSkills(globalSkillsDir, 2);

  // Merge: project skills override global ones with the same name
  const skillMap = new Map();
  for (const skill of globalSkills) {
    skillMap.set(skill.name, skill);
  }
  for (const skill of projectSkills) {
    skillMap.set(skill.name, skill); // override global
  }
  const allSkills = Array.from(skillMap.values());

  if (allSkills.length === 0) {
    return buildHookOutput(HOOK_EVENT, null);
  }

  // Score skills against prompt
  const scored = allSkills
    .map(skill => ({ ...skill, score: scoreSkill(skill, prompt) }))
    .filter(s => s.score >= MIN_SCORE_THRESHOLD)
    .sort((a, b) => {
      // Sort by score descending, then by priority ascending (project first)
      if (b.score !== a.score) return b.score - a.score;
      return a.priority - b.priority;
    });

  if (scored.length === 0) {
    return buildHookOutput(HOOK_EVENT, null);
  }

  // Session dedup: filter out already-injected skills. P2-2: on pi the dedup state
  // belongs to the workflow, not the checkout, so two workflows in one checkout
  // never share it.
  const stateDir = selection.stateDir;
  const injected = stateDir ? loadInjectedSkills(stateDir) : [];
  const newSkills = scored.filter(s => !injected.includes(s.name));

  if (newSkills.length === 0) {
    return buildHookOutput(HOOK_EVENT, null);
  }

  // Feedback-based suppression: skip skills with too much negative feedback.
  // post-tool-verifier writes skill-feedback.json at projectStateRoot, so fall back
  // there when session-scoped stateDir has none.
  let feedback = stateDir ? loadSkillFeedback(stateDir) : {};
  if (!pi && Object.keys(feedback).length === 0) {
    const projectRoot = getProjectStateRoot(cwd, host);
    if (projectRoot !== stateDir) feedback = loadSkillFeedback(projectRoot);
  }
  const unsuppressed = newSkills.filter(s => !isSkillSuppressed(feedback, s.name, host.now()));

  if (unsuppressed.length === 0) {
    return buildHookOutput(HOOK_EVENT, null);
  }

  // Cap at MAX_SKILLS
  const toInject = unsuppressed.slice(0, MAX_SKILLS);

  // OMB_QUIET support: suppress at level 2 BEFORE mutating injected-skills.json
  const quiet = getQuietLevel(host);
  if (quiet >= 2) {
    return buildHookOutput(HOOK_EVENT, null);
  }

  // Track injected skills
  const updatedInjected = [...injected, ...toInject.map(s => s.name)];
  try {
    if (stateDir) saveInjectedSkills(stateDir, updatedInjected, toInject.map(s => s.name), host);
  } catch { /* best effort */ }

  // Format and inject
  const injection = formatInjection(toInject);
  const skillNames = toInject.map(s => s.name).join(", ");

  return buildHookOutput(
    HOOK_EVENT,
    `[oh-my-beads] Injected ${toInject.length} learned skill(s): ${skillNames}\n\n${injection}`
  );
}
