#!/usr/bin/env node

/**
 * oh-my-beads user configuration module.
 *
 * Reads user-level config from ~/.oh-my-beads/config.json (or $OMB_HOME/config.json).
 * Provides default model assignments for each agent role, overridable by user config.
 *
 * Exports:
 *   loadConfig(host?)           — Read config.json, returns `{ profile, models, supervisor, enforce, review }`.
 *   getModelForRole(role, hostOrOpts?) — Returns the configured model for a role (4-tier precedence, mode/risk-aware).
 *   getSupervisorConfig(host?)  — `supervisor` keys (at, mode, timeoutSec, maxBudgetUsd, bin), validated.
 *   getEnforceConfig(host?)     — `enforce` keys (doneGate, masterScope: deny|warn|off; fence: off|on), validated.
 *   MODEL_PROFILES              — Frozen profile tables (`balanced`, `max`, `economy`).
 *   DEFAULT_PROFILE             — Default profile name (`"balanced"`).
 *   DEFAULT_MODELS              — Default model mapping (`MODEL_PROFILES.balanced`).
 *
 * `host` is the optional core host (scripts/core/host.mjs). When given, its `env` is
 * the only env read, so a caller can point the config root somewhere else without
 * touching process.env. Without it the module behaves exactly as before.
 */

import { readFileSync, statSync } from "fs";
import { join } from "path";
import { homedir } from "os";

/**
 * Model profiles for all agent roles.
 * Values are model aliases (opus, sonnet, haiku) matching the agent .md frontmatter.
 * Alias-only: the Agent tool `model` parameter does not accept full model IDs.
 */
export const DEFAULT_PROFILE = "balanced";

export const MODEL_PROFILES = Object.freeze({
  balanced: Object.freeze({
    "master": "sonnet",
    "scout": "sonnet",
    "fast-scout": "haiku",
    "architect": "opus",
    "worker": "sonnet",
    "reviewer": "sonnet",
    "explorer": "haiku",
    "executor": "sonnet",
    "verifier": "sonnet",
    "code-reviewer": "sonnet",
    "security-reviewer": "sonnet",
    "test-engineer": "sonnet",
    "testcase-author": "sonnet",
    "supervisor": "sonnet",
  }),
  max: Object.freeze({
    "master": "opus",
    "scout": "opus",
    "fast-scout": "sonnet",
    "architect": "opus",
    "worker": "sonnet",
    "reviewer": "sonnet",
    "explorer": "haiku",
    "executor": "sonnet",
    "verifier": "sonnet",
    "code-reviewer": "opus",
    "security-reviewer": "sonnet",
    "test-engineer": "sonnet",
    "testcase-author": "opus",
    "supervisor": "opus",
  }),
  economy: Object.freeze({
    "master": "sonnet",
    "scout": "sonnet",
    "fast-scout": "haiku",
    "architect": "sonnet",
    "worker": "sonnet",
    "reviewer": "sonnet",
    "explorer": "haiku",
    "executor": "sonnet",
    "verifier": "sonnet",
    "code-reviewer": "sonnet",
    "security-reviewer": "sonnet",
    "test-engineer": "sonnet",
    "testcase-author": "sonnet",
    "supervisor": "sonnet",
  }),
});

export const DEFAULT_MODELS = MODEL_PROFILES[DEFAULT_PROFILE];

const BALANCED_ARCHITECT_SONNET_MODES = Object.freeze(["decomposition", "testcases", "lite"]);

/**
 * Defaults for the non-model keys (spec W6).
 * `mode: "hybrid"` runs deterministic $0 audit on clean rounds and only escalates to LLM on anomalies;
 * `maxBudgetUsd: 1` caps each escalated run (override in config.json or set `models.supervisor: "sonnet"` for large transcripts).
 */
// Frozen seeds (P1.9 review P1-2): a mutation of an export cannot change a later load. Every load copies them.
export const DEFAULT_SUPERVISOR = Object.freeze({ at: Object.freeze(["round"]), mode: "hybrid", timeoutSec: 180, maxBudgetUsd: 1, bin: "claude" });
const VALID_SUPERVISOR_MODES = Object.freeze(["hybrid", "always", "deterministic"]);
export const DEFAULT_ENFORCE = Object.freeze({
  doneGate: "deny",
  masterScope: "warn",
  fence: "off",
  shadowRules: Object.freeze([]),
});
export const DEFAULT_REVIEW = Object.freeze({ skipMaxFiles: 1 });
export const DEFAULT_TELEMETRY = Object.freeze({ enabled: false, captureContent: false });

const isPosInt = (v) => Number.isInteger(v) && v > 0;

/** Merge user values over defaults key by key; an invalid value keeps the default. */
function mergeSupervisor(user) {
  const out = { ...DEFAULT_SUPERVISOR, at: [...DEFAULT_SUPERVISOR.at] };
  if (!user || typeof user !== "object") return out;
  if (Array.isArray(user.at) && user.at.every((x) => x === "gate" || x === "round")) out.at = [...new Set(user.at)];
  if (VALID_SUPERVISOR_MODES.includes(user.mode)) out.mode = user.mode;
  if (isPosInt(user.timeoutSec)) out.timeoutSec = Math.min(user.timeoutSec, 86400); // PR-15: setTimeout overflows above 2147483 s
  if (typeof user.maxBudgetUsd === "number" && user.maxBudgetUsd > 0) out.maxBudgetUsd = user.maxBudgetUsd;
  if (typeof user.bin === "string" && user.bin.trim()) out.bin = user.bin;
  return out;
}

function mergeEnforce(user) {
  const out = { ...DEFAULT_ENFORCE, shadowRules: [...DEFAULT_ENFORCE.shadowRules] };
  if (user && ["deny", "warn", "off"].includes(user.doneGate)) out.doneGate = user.doneGate;
  if (user && ["deny", "warn", "off"].includes(user.masterScope)) out.masterScope = user.masterScope; // #4
  if (user && ["off", "on"].includes(user.fence)) out.fence = user.fence; // lane F: opt-in OS fence for a Peer's Bash
  if (user && Array.isArray(user.shadowRules)) {
    const clean = user.shadowRules
      .filter((r) => typeof r === "string" && r.trim())
      .map((r) => r.trim());
    out.shadowRules = [...new Set(clean)];
  }
  return out;
}

function mergeReview(user) {
  const out = { ...DEFAULT_REVIEW };
  if (user && Number.isInteger(user.skipMaxFiles) && user.skipMaxFiles >= 0) out.skipMaxFiles = user.skipMaxFiles;
  return out;
}

function mergeTelemetry(user) {
  const out = { ...DEFAULT_TELEMETRY };
  if (user && typeof user === "object") {
    if (typeof user.enabled === "boolean") out.enabled = user.enabled;
    if (typeof user.captureContent === "boolean") out.captureContent = user.captureContent;
  }
  return out;
}

/**
 * Get the OMB system root directory.
 * Respects OMB_HOME env override, otherwise ~/.oh-my-beads/
 * @param {object} [host] — Core host; its `env` replaces process.env and its
 *   `homeDir` replaces `homedir()` when given (R2-P2-3), so a test that injects a
 *   home reaches it instead of the real one.
 * @returns {string} Absolute path to system root.
 */
function getSystemRoot(host) {
  const env = host?.env ?? process.env;
  return env.OMB_HOME || join(host?.homeDir ?? homedir(), ".oh-my-beads");
}

/**
 * Internal helper: load config.json along with the exact map of valid `models[role]`
 * keys explicitly set by the user in config.json (distinguishing an explicit user
 * `models: { architect: "opus" }` from the merged profile default).
 *
 * @param {object} [host]
 * @returns {{ config: { profile: string, models: Record<string, string>, supervisor: object, enforce: object, review: object }, explicitModels: Record<string, string> }}
 */
function loadConfigWithMeta(host) {
  const configPath = join(getSystemRoot(host), "config.json");
  const defaults = (profile = DEFAULT_PROFILE) => ({
    profile,
    models: { ...MODEL_PROFILES[profile] },
    supervisor: mergeSupervisor(null),
    enforce: mergeEnforce(null),
    review: mergeReview(null),
    telemetry: mergeTelemetry(null),
  });
  const failClosed = (reason) => {
    const msg = `[oh-my-beads] config.json (${configPath}) ${reason}; failing closed (enforce.fence=on, doneGate=deny)\n`;
    if (host?.io?.stderr) host.io.stderr(msg);
    else if (!host) process.stderr.write(msg);
    const out = defaults();
    out.enforce = { ...out.enforce, fence: "on", doneGate: "deny" };
    return { config: out, explicitModels: {} };
  };

  try {
    let raw;
    try {
      // Row 24: a FIFO (or socket, device) as config.json would block the read for ever. It exists but is not a regular file, so it is unreadable: fail closed below.
      // A missing path makes statSync throw ENOENT (the defaults), as the read did.
      if (!statSync(configPath).isFile()) throw Object.assign(new Error("config.json is not a regular file"), { code: "EINVAL" });
      raw = readFileSync(configPath, "utf8");
    } catch (e) {
      if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return { config: defaults(), explicitModels: {} }; // no config: the defaults
      // r3-verify P1-1: the file or its directory exists but cannot be read (chmod 000, EACCES, EPERM, a loop): do not fall back to
      // `fence: off`. A Peer that could not write the config could still make it unreadable. Fail closed.
      return failClosed(`cannot be read (${e?.code || e?.message || "read error"})`);
    }
    const parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      // AUD-13: corrupted/non-object config.json fails closed rather than silently disabling fence/doneGate.
      return failClosed("is not a JSON object");
    }

    const profile = typeof parsed.profile === "string" && Object.hasOwn(MODEL_PROFILES, parsed.profile)
      ? parsed.profile
      : DEFAULT_PROFILE;
    const out = defaults(profile);
    const explicitModels = {};
    // Merge valid user models over profile defaults and capture explicit overrides
    if (typeof parsed.models === "object" && parsed.models !== null && !Array.isArray(parsed.models)) {
      for (const [role, val] of Object.entries(parsed.models)) {
        if (typeof val === "string" && val.trim()) {
          explicitModels[role] = val;
          out.models[role] = val;
        }
      }
    }
    out.supervisor = mergeSupervisor(parsed.supervisor);
    out.enforce = mergeEnforce(parsed.enforce);
    out.review = mergeReview(parsed.review);
    out.telemetry = mergeTelemetry(parsed.telemetry);
    return { config: out, explicitModels };
  } catch (err) {
    // AUD-13: empty/truncated/corrupted JSON fails closed (fence: "on", doneGate: "deny") just like read errors.
    return failClosed(`failed to parse (${err?.message || "invalid JSON"})`);
  }
}

/**
 * Load user configuration from config.json.
 * Returns `{ profile, models, supervisor, enforce, review }` with user values merged over profile defaults.
 * Returns defaults if the file is missing (ENOENT); an invalid value keeps its default.
 * A file or directory that exists but cannot be read, or fails to parse as a JSON object
 * (including empty/truncated/corrupted JSON), returns `enforce.fence: "on"` and `doneGate: "deny"` (fail closed).
 *
 * @param {object} [host] — Core host; its `env` is the only env read when given.
 * @returns {{ profile: string, models: Record<string, string>, supervisor: object, enforce: object, review: object }}
 */
export function loadConfig(host) {
  return loadConfigWithMeta(host).config;
}

/**
 * @param {object} [host] — Core host; see loadConfig().
 * @returns {{ at: string[], mode: "hybrid"|"always"|"deterministic", timeoutSec: number, maxBudgetUsd: number, bin: string }}
 */
export function getSupervisorConfig(host) {
  return loadConfig(host).supervisor;
}

/**
 * @param {object} [host] — Core host; see loadConfig().
 * @returns {{ doneGate: "deny"|"warn"|"off", masterScope: "deny"|"warn"|"off", fence: "off"|"on" }}
 */
export function getEnforceConfig(host) {
  return loadConfig(host).enforce;
}

/**
 * @param {object} [host] — Core host; see loadConfig().
 * @returns {{ enabled: boolean, captureContent: boolean }}
 */
export function getTelemetryConfig(host) {
  return loadConfig(host).telemetry;
}

/**
 * Get the configured model for a given agent role with 4-tier precedence:
 *   1. `explicitModels[role]` (explicit user override in config.json ALWAYS wins)
 *   2. Profile mode/risk rule:
 *      - `balanced`: `architect` with `mode` in `["decomposition", "testcases", "lite"]` -> `"sonnet"`;
 *        `code-reviewer` with `risk === "R3"` -> `"opus"`; `executor` with `mode === "trivial"` -> `"haiku"`.
 *      - `max`: no downgrades.
 *      - `economy`: no `opus` escalations; `executor` with `mode === "trivial"` -> `"haiku"`.
 *   3. `MODEL_PROFILES[profile][role]`
 *   4. Fallback `"sonnet"`.
 *
 * Values are model aliases (opus, sonnet, haiku). The Agent tool's `model`
 * parameter accepts aliases only, not full model IDs or "inherit"
 * (https://code.claude.com/docs/en/sub-agents.md#choose-a-model).
 *
 * @param {string} role — Agent role name (e.g., "master", "worker", "fast-scout").
 * @param {object} [hostOrOpts] — Core host OR `{ host?, mode?, risk? }`.
 * @returns {string} Model alias (a user-configured value is returned as-is, unvalidated).
 */
export function getModelForRole(role, hostOrOpts) {
  let host;
  let mode;
  let risk;
  if (hostOrOpts && typeof hostOrOpts === "object") {
    if ("host" in hostOrOpts || "mode" in hostOrOpts || "risk" in hostOrOpts) {
      ({ host, mode, risk } = hostOrOpts);
    } else {
      host = hostOrOpts;
    }
  }

  const { config, explicitModels } = loadConfigWithMeta(host);

  // Tier 1: Explicit user override in config.json ALWAYS wins.
  if (Object.hasOwn(explicitModels, role)) {
    return explicitModels[role];
  }

  // Tier 2: Profile mode/risk rules.
  const { profile } = config;
  if (profile === "balanced") {
    if (role === "architect" && BALANCED_ARCHITECT_SONNET_MODES.includes(mode)) return "sonnet";
    if (role === "code-reviewer" && risk === "R3") return "opus";
    if (role === "executor" && mode === "trivial") return "haiku";
  } else if (profile === "economy") {
    if (role === "executor" && mode === "trivial") return "haiku";
  }

  // Tier 3: Profile default for role.
  const profileModels = MODEL_PROFILES[profile] || DEFAULT_MODELS;
  if (Object.hasOwn(profileModels, role)) {
    return profileModels[role];
  }

  // Tier 4: Fallback.
  return "sonnet";
}
