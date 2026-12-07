#!/usr/bin/env node

/**
 * $0 Deterministic Phase 7 Clean Wrap-Up Digest Generator.
 *
 * Builds WRAP-UP.md and appends a 1-line JSONL clean-run ledger entry directly
 * from session JSON state + telemetry-harvest.mjs, eliminating the need to load
 * the 30.4 KB `compounding` skill on clean runs (P1=0, retries=0, debug_notes=0).
 *
 * Usage:
 *   node scripts/workflow/wrapup-digest.mjs --state-dir <S> --slug <feature> [--cwd <dir>]
 */

import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { isRegularFile, readJson } from "../helpers.mjs";
import { resolveStateDir } from "../state-tools/resolve-state-dir.mjs";
import { harvestSession } from "../telemetry-harvest.mjs";

function readBeadCounts(cwd) {
  const counts = { total: 0, open: 0, closed: 0 };
  const file = join(cwd, ".beads", "issues.jsonl");
  if (!isRegularFile(file)) return counts;
  try {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      const item = JSON.parse(line);
      counts.total += 1;
      if (String(item.status || "").toLowerCase() === "closed") counts.closed += 1;
      else counts.open += 1;
    }
  } catch { /* best effort */ }
  return counts;
}

export function generateWrapupDigest({ stateDir, slug = "feature", cwd = process.cwd(), mainTranscript = null }) {
  const safeSlug = String(slug || "feature").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
  const effectiveStateDir = stateDir || resolveStateDir(cwd, {}).stateDir;
  const session = readJson(join(effectiveStateDir, "session.json")) || {};
  const subagents = readJson(join(effectiveStateDir, "subagent-tracking.json")) || { agents: [] };
  const supervisor = readJson(join(effectiveStateDir, "supervisor.json")) || { runs: [] };
  const hookHealth = readJson(join(effectiveStateDir, "hook-health.json")) || {};
  const harvest = harvestSession(effectiveStateDir, { mainTranscript });
  const counts = readBeadCounts(cwd);

  const reviews = [];
  try {
    const rDir = join(effectiveStateDir, "reviews");
    for (const f of readdirSync(rDir).filter((x) => x.endsWith(".json")).sort()) {
      const rec = readJson(join(rDir, f));
      if (rec && rec.bead) reviews.push(rec);
    }
  } catch { /* no reviews */ }

  const totalRetries = reviews.reduce((s, r) => s + Math.max(0, (r.round || 1) - 1), 0);
  const apSet = new Set();
  for (const r of reviews) for (const ap of r.ap || []) apSet.add(ap);
  for (const ap of Array.isArray(hookHealth.ap) ? hookHealth.ap : []) apSet.add(ap);
  const supRuns = Array.isArray(supervisor.runs) ? supervisor.runs : [];
  const supP1Runs = supRuns.filter((r) => (r?.p1_count || r?.p1 || 0) > 0);
  const r0Skips = reviews
    .filter((r) => r.risk === "R0")
    .map((r) => ({ bead: r.bead, reason: r.plan_reason || "" }));

  const isClean = totalRetries === 0
    && apSet.size === 0
    && (session.failure_count || 0) === 0
    && supP1Runs.length === 0;

  const historyDir = join(cwd, ".oh-my-beads", "history", safeSlug);
  mkdirSync(historyDir, { recursive: true });
  const wrapupPath = join(historyDir, "WRAP-UP.md");

  const md = [
    `# Wrap-Up: ${safeSlug}`,
    ``,
    `- **Generated:** ${new Date().toISOString()} (deterministic \`$0\` digest)`,
    `- **Mode:** ${session.mode || "mr.beads"}`,
    `- **Clean Run:** ${isClean ? "YES (0 retries, 0 APs, 0 Supervisor P1)" : "NO (see retries/APs/Supervisor below)"}`,
    `- **Beads (.beads/):** total=${counts.total}, closed=${counts.closed}, open=${counts.open}`,
    `- **Beads Reviewed:** ${reviews.length} | **Accepted/Closed:** ${harvest.accepted_beads} | **Total Retries:** ${totalRetries}`,
    `- **Subagents Spawned:** ${(subagents.agents || []).length}`,
    `- **Supervisor Runs:** ${supRuns.length}${supRuns.length ? ` (${supRuns.map((r) => `supervisor-${r.n}.md:${r.status || "unknown"}`).join(", ")})` : ""}`,
    `- **R0 Skips:** ${r0Skips.length ? r0Skips.map((s) => `${s.bead} (${s.reason || "none"})`).join("; ") : "none"}`,
    `- **Telemetry Tokens:** in=${harvest.tokens.input_tokens}, out=${harvest.tokens.output_tokens}, cache_read=${harvest.tokens.cache_read_input_tokens}, hit=${harvest.cache_hit_ratio ?? "n/a"}, est_usd=$${harvest.est_cost_usd}`,
    `- **Anti-Patterns Observed:** ${apSet.size > 0 ? [...apSet].join(", ") : "none"}`,
    ``,
    `## Bead Summary`,
    `| Bead | Risk | Rounds | Status | Decision |`,
    `|---|---|---:|---|---|`,
    ...reviews.map((r) => `| ${r.bead} | ${r.risk || "-"} | ${r.round || 1} | ${r.status || "-"} | ${r.decision || "-"} |`),
    ``,
  ].join("\n");

  writeFileSync(wrapupPath, md, "utf8");

  const ledgerPath = join(cwd, ".oh-my-beads", "history", "clean-runs.jsonl");
  appendFileSync(ledgerPath, `${JSON.stringify({
    ts: new Date().toISOString(),
    slug: safeSlug,
    clean: isClean,
    beads: reviews.length,
    retries: totalRetries,
    spawns: (subagents.agents || []).length,
    est_cost_usd: harvest.est_cost_usd,
    cache_hit_ratio: harvest.cache_hit_ratio,
  })}\n`, "utf8");

  return {
    ok: true,
    clean: isClean,
    counts,
    r0_skips: r0Skips,
    supervisor_runs: supRuns.map((r) => ({ n: r.n, status: r.status || "unknown", p1: r.p1_count || r.p1 || 0 })),
    hook_health_ap: Array.isArray(hookHealth.ap) ? hookHealth.ap : [],
    wrapup_path: wrapupPath,
    ledger_path: ledgerPath,
  };
}

function parseCli(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) { out[k] = next; i += 1; }
      else out[k] = true;
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseCli(process.argv.slice(2));
  const cwd = args.cwd || process.cwd();
  const stateDir = args["state-dir"] || resolveStateDir(cwd, { session_id: args["session-id"] }).stateDir;
  const res = generateWrapupDigest({
    stateDir,
    slug: args.slug || "feature",
    cwd,
    mainTranscript: args.transcript || null,
  });
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
}
