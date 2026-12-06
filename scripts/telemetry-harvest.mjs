#!/usr/bin/env node

/**
 * Lazy Claude Code JSONL transcript usage, prompt-cache, proxy-mismatch,
 * and unit-economics harvester for oh-my-beads.
 *
 * Library + CLI:
 *   node scripts/telemetry-harvest.mjs --state-dir <dir> [--transcript <path>] [--json]
 */

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { isRegularFile, readJson } from "./helpers.mjs";
import { summarizeTelemetry } from "./telemetry.mjs";

// USD per 1M tokens (Anthropic Claude 4.5 / 4.6 published rates)
export const MODEL_PRICING_USD_PER_MTOK = Object.freeze({
  haiku: Object.freeze({ input: 1.0, output: 5.0, cache_read: 0.1, cache_write: 1.25 }),
  sonnet: Object.freeze({ input: 3.0, output: 15.0, cache_read: 0.3, cache_write: 3.75 }),
  opus: Object.freeze({ input: 5.0, output: 25.0, cache_read: 0.5, cache_write: 6.25 }),
});

/**
 * Map a full model string or alias to a pricing family (`haiku` | `sonnet` | `opus` | null).
 * @param {string|null|undefined} model
 * @returns {"haiku"|"sonnet"|"opus"|null}
 */
export function resolvePricingTier(model) {
  if (typeof model !== "string" || !model.trim()) return null;
  const low = model.toLowerCase();
  if (low.includes("opus")) return "opus";
  if (low.includes("sonnet")) return "sonnet";
  if (low.includes("haiku")) return "haiku";
  return null;
}

/**
 * Estimate USD cost for a single usage object and model string.
 * Unknown/non-Claude models default to Sonnet pricing if tier cannot be matched,
 * unless `strictUnknown` is true (returns 0).
 * @param {object} usage
 * @param {string|null|undefined} model
 * @param {{ strictUnknown?: boolean }} [opts]
 * @returns {number}
 */
export function estimateCostUsd(usage, model, opts = {}) {
  if (!usage || typeof usage !== "object") return 0;
  const tier = resolvePricingTier(model);
  if (!tier && opts.strictUnknown) return 0;
  const p = MODEL_PRICING_USD_PER_MTOK[tier || "sonnet"];
  const inp = Number(usage.input_tokens) || 0;
  const out = Number(usage.output_tokens) || 0;
  const cRead = Number(usage.cache_read_input_tokens) || 0;
  const cWrite = Number(usage.cache_creation_input_tokens) || 0;
  const usd = (inp * p.input + out * p.output + cRead * p.cache_read + cWrite * p.cache_write) / 1_000_000;
  return Number(usd.toFixed(6));
}

function extractUsageRecord(entry) {
  if (!entry || typeof entry !== "object") return null;
  const msg = entry.message && typeof entry.message === "object" ? entry.message : null;
  const usage = (msg && msg.usage && typeof msg.usage === "object")
    ? msg.usage
    : (entry.usage && typeof entry.usage === "object" ? entry.usage : null);
  if (!usage) return null;
  const hasTokenField = (
    typeof usage.input_tokens === "number" ||
    typeof usage.output_tokens === "number" ||
    typeof usage.cache_read_input_tokens === "number" ||
    typeof usage.cache_creation_input_tokens === "number"
  );
  if (!hasTokenField) return null;
  const model = (typeof msg?.model === "string" && msg.model)
    || (typeof entry.model === "string" && entry.model)
    || null;
  const turnKey = (typeof msg?.id === "string" && msg.id)
    || (typeof entry.requestId === "string" && entry.requestId)
    || (typeof entry.uuid === "string" && entry.uuid)
    || null;
  return {
    turnKey,
    model,
    input_tokens: Number(usage.input_tokens) || 0,
    output_tokens: Number(usage.output_tokens) || 0,
    cache_read_input_tokens: Number(usage.cache_read_input_tokens) || 0,
    cache_creation_input_tokens: Number(usage.cache_creation_input_tokens) || 0,
  };
}

/**
 * Parse a single Claude Code JSONL transcript and aggregate deduplicated API-turn usage.
 * Deduplicates streaming chunks by `message.id` / `requestId`, retaining the entry with
 * the highest `output_tokens` (final chunk for that API turn).
 * @param {string} jsonlPath
 * @returns {object}
 */
export function harvestTranscript(jsonlPath) {
  const empty = {
    path: jsonlPath || null,
    present: false,
    api_turns: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    total_input_tokens: 0,
    cache_hit_ratio: null,
    models_observed: {},
    est_cost_usd: 0,
  };
  if (!jsonlPath || !isRegularFile(jsonlPath)) return empty;

  let raw = "";
  try { raw = readFileSync(jsonlPath, "utf8"); } catch { return empty; }

  const byTurn = new Map();
  const unkeyed = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const rec = extractUsageRecord(entry);
    if (!rec) continue;
    if (rec.turnKey) {
      const prev = byTurn.get(rec.turnKey);
      if (!prev || rec.output_tokens >= prev.output_tokens) {
        byTurn.set(rec.turnKey, rec);
      }
    } else {
      unkeyed.push(rec);
    }
  }

  const turns = [...byTurn.values(), ...unkeyed];
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalCost = 0;
  const modelsObserved = {};

  for (const t of turns) {
    inputTokens += t.input_tokens;
    outputTokens += t.output_tokens;
    cacheRead += t.cache_read_input_tokens;
    cacheWrite += t.cache_creation_input_tokens;
    if (t.model) modelsObserved[t.model] = (modelsObserved[t.model] || 0) + 1;
    totalCost += estimateCostUsd(t, t.model);
  }

  const totalInput = inputTokens + cacheRead + cacheWrite;
  return {
    path: jsonlPath,
    present: true,
    api_turns: turns.length,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite,
    total_input_tokens: totalInput,
    cache_hit_ratio: totalInput > 0 ? Number((cacheRead / totalInput).toFixed(4)) : null,
    models_observed: modelsObserved,
    est_cost_usd: Number(totalCost.toFixed(6)),
  };
}

function detectProxyMismatch(modelsObserved, requestedAliases) {
  const observedList = Object.keys(modelsObserved);
  if (observedList.length === 0) return { mismatch: false, reasons: [] };
  const reasons = [];
  for (const m of observedList) {
    const low = m.toLowerCase();
    if (!low.includes("claude")) {
      reasons.push(`non-claude model executed: ${m}`);
    }
  }
  const observedTiers = new Set(observedList.map(resolvePricingTier).filter(Boolean));
  for (const req of requestedAliases) {
    const reqTier = resolvePricingTier(req);
    if (reqTier && observedTiers.size > 0 && !observedTiers.has(reqTier)) {
      reasons.push(`requested tier '${reqTier}' not seen in observed models (${observedList.join(", ")})`);
    }
  }
  return { mismatch: reasons.length > 0, reasons };
}

function countAcceptedBeads(stateDir) {
  if (!stateDir) return 0;
  const dir = join(stateDir, "reviews");
  try {
    let accepted = 0;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      const rec = readJson(join(dir, f));
      if (rec && (rec.decision === "ACCEPT" || rec.status === "accepted" || rec.status === "closed")) {
        accepted += 1;
      }
    }
    return accepted;
  } catch {
    return 0;
  }
}

/**
 * Harvest full session telemetry + transcript usage across Master & all tracked subagents.
 * @param {string|null|undefined} stateDir
 * @param {{ mainTranscript?: string|null }} [opts]
 * @returns {object}
 */
export function harvestSession(stateDir, opts = {}) {
  const telemetry = summarizeTelemetry(stateDir);
  const subagents = stateDir ? readJson(join(stateDir, "subagent-tracking.json")) : null;
  const agents = Array.isArray(subagents?.agents) ? subagents.agents : [];

  const byRole = {};
  const modelsObserved = {};
  const requestedAliases = new Set();
  const seenPaths = new Set();

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let apiTurns = 0;
  let totalCost = 0;

  const accumulate = (role, harvest, spawnIncrement) => {
    if (!byRole[role]) {
      byRole[role] = {
        spawns: 0,
        api_turns: 0,
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_hit_ratio: null,
        est_cost_usd: 0,
      };
    }
    const r = byRole[role];
    r.spawns += spawnIncrement;
    if (!harvest || !harvest.present) return;
    r.api_turns += harvest.api_turns;
    r.input_tokens += harvest.input_tokens;
    r.output_tokens += harvest.output_tokens;
    r.cache_read_input_tokens += harvest.cache_read_input_tokens;
    r.cache_creation_input_tokens += harvest.cache_creation_input_tokens;
    r.est_cost_usd = Number((r.est_cost_usd + harvest.est_cost_usd).toFixed(6));
    const rTotalIn = r.input_tokens + r.cache_read_input_tokens + r.cache_creation_input_tokens;
    r.cache_hit_ratio = rTotalIn > 0 ? Number((r.cache_read_input_tokens / rTotalIn).toFixed(4)) : null;

    apiTurns += harvest.api_turns;
    inputTokens += harvest.input_tokens;
    outputTokens += harvest.output_tokens;
    cacheRead += harvest.cache_read_input_tokens;
    cacheWrite += harvest.cache_creation_input_tokens;
    totalCost += harvest.est_cost_usd;
    for (const [m, count] of Object.entries(harvest.models_observed)) {
      modelsObserved[m] = (modelsObserved[m] || 0) + count;
    }
  };

  if (opts.mainTranscript && !seenPaths.has(opts.mainTranscript)) {
    seenPaths.add(opts.mainTranscript);
    accumulate("master", harvestTranscript(opts.mainTranscript), 1);
  }

  for (const a of agents) {
    if (!a || typeof a !== "object") continue;
    const role = typeof a.role === "string" && a.role.trim() ? a.role.trim() : "unknown";
    if (typeof a.model === "string" && a.model.trim()) requestedAliases.add(a.model.trim());
    const tp = typeof a.transcript_path === "string" && a.transcript_path ? a.transcript_path : null;
    if (tp && !seenPaths.has(tp)) {
      seenPaths.add(tp);
      accumulate(role, harvestTranscript(tp), 1);
    } else {
      accumulate(role, null, 1);
    }
  }

  const totalInput = inputTokens + cacheRead + cacheWrite;
  const estCostUsd = Number(totalCost.toFixed(6));
  const acceptedBeads = countAcceptedBeads(stateDir);
  const proxyCheck = detectProxyMismatch(modelsObserved, requestedAliases);

  return {
    state_dir: stateDir || null,
    transcripts_harvested: seenPaths.size,
    tokens: {
      api_turns: apiTurns,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
      total_input_tokens: totalInput,
    },
    cache_hit_ratio: totalInput > 0 ? Number((cacheRead / totalInput).toFixed(4)) : null,
    est_cost_usd: estCostUsd,
    accepted_beads: acceptedBeads,
    cost_per_solved_bead_usd: acceptedBeads > 0 && estCostUsd > 0
      ? Number((estCostUsd / acceptedBeads).toFixed(6))
      : null,
    models_observed: modelsObserved,
    proxy_mismatch: proxyCheck.mismatch,
    proxy_mismatch_reasons: proxyCheck.reasons,
    by_role: byRole,
    hooks: telemetry,
  };
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        out[k] = next;
        i += 1;
      } else {
        out[k] = true;
      }
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseCliArgs(process.argv.slice(2));
  const result = args["state-dir"]
    ? harvestSession(args["state-dir"], { mainTranscript: args.transcript || null })
    : (args.transcript ? harvestTranscript(args.transcript) : { error: "Provide --state-dir <dir> or --transcript <path>" });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
