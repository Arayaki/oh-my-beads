#!/usr/bin/env node

/**
 * OTel GenAI-aligned append-only telemetry writer & summarizer for oh-my-beads.
 *
 * Schema: `omb.otel.genai.v1` written to `<stateDir>/telemetry.jsonl`.
 * Host-pure: zero top-level mutable state, deeply frozen exports, never throws,
 * never creates directories when telemetry is off or stateDir does not exist.
 */

import { appendFileSync, existsSync, readFileSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";
import { isRegularFile } from "./helpers.mjs";
import { redactObject } from "./redact.mjs";

export const TELEMETRY_SCHEMA = "omb.otel.genai.v1";

export const RULE_PREFIXES = Object.freeze([
  "DONE-GATE",
  "CLOSE-BYPASS",
  "STATE-OWNER",
  "SPAWN-RULE",
  "MASTER-SCOPE",
  "FENCE",
  "GUARD-ERROR",
  "SEND-MESSAGE",
  "PERMISSION-RULE",
  "REVIEW-SPAWN",
  "AP-1",
  "SIZE",
  "IDENTITY",
  "BASH-BLOCKLIST",
  "FILE-RESTRICTION",
  "TOOL-DENY",
  "UNKNOWN",
]);

const KNOWN_PREFIX_SET = Object.freeze(new Set(RULE_PREFIXES));

/**
 * Normalize an OMB hook reason string into a canonical rule ID.
 * @param {string|null|undefined} reason
 * @returns {string|null}
 */
export function extractRuleId(reason) {
  if (typeof reason !== "string" || !reason.trim()) return null;
  const cleaned = reason.replace(/^\[oh-my-beads\]\s*/i, "").trim();
  const colon = /^([A-Z][A-Z0-9-]{1,24})\s*:/.exec(cleaned);
  if (colon && KNOWN_PREFIX_SET.has(colon[1])) return colon[1];
  if (/\bAP-1\b|biased|expected verdict|prior findings/i.test(cleaned)) return "AP-1";
  if (/fileRestriction|can only modify allowed files/i.test(cleaned)) return "FILE-RESTRICTION";
  if (/Tool '[^']+' is not allowed|is read-only/i.test(cleaned)) return "TOOL-DENY";
  if (/Dangerous command|Destructive|blocked command|Command:/i.test(cleaned)) return "BASH-BLOCKLIST";
  if (colon) return colon[1];
  return "UNKNOWN";
}

/**
 * Determine whether runtime telemetry writing is active.
 * Env `OMB_TELEMETRY=1|0` overrides `config.telemetry.enabled`.
 * Defaults to false so default-config hook invocations write zero extra files.
 * @param {object|null|undefined} config
 * @param {object|null|undefined} host
 * @returns {boolean}
 */
export function isTelemetryEnabled(config, host) {
  const env = host?.env ?? process.env;
  if (env.OMB_TELEMETRY === "1") return true;
  if (env.OMB_TELEMETRY === "0") return false;
  return config?.telemetry?.enabled === true;
}

/**
 * Generate a 16-hex span identifier.
 * @returns {string}
 */
export function makeSpanId() {
  return randomBytes(8).toString("hex");
}

/**
 * Append a single OTel GenAI-aligned telemetry record to `<stateDir>/telemetry.jsonl`.
 * Best-effort: never throws, never creates `stateDir` if absent.
 * @param {string|null|undefined} stateDir
 * @param {object} event
 * @param {object} [host]
 * @param {{ captureContent?: boolean }} [opts]
 * @returns {boolean}
 */
export function appendTelemetry(stateDir, event, host, opts = {}) {
  try {
    if (!stateDir || typeof stateDir !== "string" || !existsSync(stateDir)) return false;
    const ts = typeof host?.now === "function" ? new Date(host.now()).toISOString() : new Date().toISOString();
    const record = {
      schema: TELEMETRY_SCHEMA,
      ts,
      span_id: event.span_id || makeSpanId(),
      ...event,
    };
    const payload = opts.captureContent === true ? record : redactObject(record);
    appendFileSync(join(stateDir, "telemetry.jsonl"), `${JSON.stringify(payload)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

/**
 * Compute percentile distribution over a numeric array.
 * Uses nearest-rank percentiles rounded to 2 decimal places.
 * @param {number[]} values
 * @returns {{ count: number, p50: number|null, p95: number|null, p99: number|null, max: number|null, mean: number|null }}
 */
export function computePercentiles(values) {
  const nums = (Array.isArray(values) ? values : [])
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  const n = nums.length;
  if (n === 0) return { count: 0, p50: null, p95: null, p99: null, max: null, mean: null };
  const round2 = (x) => Math.round(x * 100) / 100;
  const pick = (p) => nums[Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))];
  const sum = nums.reduce((acc, v) => acc + v, 0);
  return {
    count: n,
    p50: round2(pick(50)),
    p95: round2(pick(95)),
    p99: round2(pick(99)),
    max: round2(nums[n - 1]),
    mean: round2(sum / n),
  };
}

/**
 * Read and summarize `<stateDir>/telemetry.jsonl`.
 * @param {string|null|undefined} stateDir
 * @returns {object}
 */
export function summarizeTelemetry(stateDir) {
  const empty = {
    present: false,
    total_events: 0,
    hook_latency_ms: { overall: computePercentiles([]), by_hook: {} },
    decisions: { allow: 0, deny: 0, warn: 0, shadow_deny: 0, block: 0, ask: 0, error: 0 },
    deny_by_rule: {},
    shadow_by_rule: {},
    block_rate: null,
    tool_calls: 0,
    tool_failures: 0,
    tool_failure_rate: null,
  };
  if (!stateDir || typeof stateDir !== "string") return empty;
  const file = join(stateDir, "telemetry.jsonl");
  if (!isRegularFile(file)) return empty;

  let raw = "";
  try { raw = readFileSync(file, "utf8"); } catch { return empty; }

  const allLatencies = [];
  const byHookLatencies = Object.create(null);
  const decisions = { allow: 0, deny: 0, warn: 0, shadow_deny: 0, block: 0, ask: 0, error: 0 };
  const denyByRule = Object.create(null);
  const shadowByRule = Object.create(null);
  let totalEvents = 0;
  let evaluated = 0;
  let toolCalls = 0;
  let toolFailures = 0;

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!ev || typeof ev !== "object") continue;
    totalEvents += 1;

    const op = ev["gen_ai.operation.name"];
    const lat = ev["hook.latency_ms"];
    if (typeof lat === "number" && Number.isFinite(lat)) {
      allLatencies.push(lat);
      const hk = typeof ev["hook.name"] === "string" && ev["hook.name"] ? ev["hook.name"] : "unknown";
      if (!byHookLatencies[hk]) byHookLatencies[hk] = [];
      byHookLatencies[hk].push(lat);
    }

    if (op === "hook.evaluate") {
      evaluated += 1;
      const d = ev["hook.decision"];
      if (d && Object.hasOwn(decisions, d)) decisions[d] += 1;
      const rule = ev["hook.rule_id"] || "UNKNOWN";
      if (d === "deny" || d === "block") {
        denyByRule[rule] = (denyByRule[rule] || 0) + 1;
      } else if (d === "shadow_deny") {
        shadowByRule[rule] = (shadowByRule[rule] || 0) + 1;
      }
    } else if (op === "execute_tool") {
      toolCalls += 1;
      if (ev["error.type"]) toolFailures += 1;
    }
  }

  const byHookSummary = {};
  for (const [hk, vals] of Object.entries(byHookLatencies)) {
    byHookSummary[hk] = computePercentiles(vals);
  }
  const blockedTotal = decisions.deny + decisions.block;
  return {
    present: true,
    total_events: totalEvents,
    hook_latency_ms: {
      overall: computePercentiles(allLatencies),
      by_hook: byHookSummary,
    },
    decisions,
    deny_by_rule: denyByRule,
    shadow_by_rule: shadowByRule,
    block_rate: evaluated > 0 ? Number((blockedTotal / evaluated).toFixed(4)) : null,
    tool_calls: toolCalls,
    tool_failures: toolFailures,
    tool_failure_rate: toolCalls > 0 ? Number((toolFailures / toolCalls).toFixed(4)) : null,
  };
}
