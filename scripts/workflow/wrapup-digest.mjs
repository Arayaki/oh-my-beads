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

import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { readJson } from "../helpers.mjs";
import { harvestSession } from "../telemetry-harvest.mjs";

export function generateWrapupDigest({ stateDir, slug = "feature", cwd = process.cwd(), mainTranscript = null }) {
  const safeSlug = String(slug || "feature").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
  const session = readJson(join(stateDir, "session.json")) || {};
  const subagents = readJson(join(stateDir, "subagent-tracking.json")) || { agents: [] };
  const supervisor = readJson(join(stateDir, "supervisor.json")) || { runs: [] };
  const harvest = harvestSession(stateDir, { mainTranscript });

  const reviews = [];
  try {
    const rDir = join(stateDir, "reviews");
    for (const f of readdirSync(rDir).filter((x) => x.endsWith(".json")).sort()) {
      const rec = readJson(join(rDir, f));
      if (rec && rec.bead) reviews.push(rec);
    }
  } catch { /* no reviews */ }

  const totalRetries = reviews.reduce((s, r) => s + Math.max(0, (r.round || 1) - 1), 0);
  const apSet = new Set();
  for (const r of reviews) for (const ap of r.ap || []) apSet.add(ap);
  const isClean = totalRetries === 0 && apSet.size === 0 && (session.failure_count || 0) === 0;

  const historyDir = join(cwd, ".oh-my-beads", "history", safeSlug);
  mkdirSync(historyDir, { recursive: true });
  const wrapupPath = join(historyDir, "WRAP-UP.md");

  const md = [
    `# Wrap-Up: ${safeSlug}`,
    ``,
    `- **Generated:** ${new Date().toISOString()} (deterministic \`$0\` digest)`,
    `- **Mode:** ${session.mode || "mr.beads"}`,
    `- **Clean Run:** ${isClean ? "YES (0 retries, 0 APs)" : "NO (see retries/APs below)"}`,
    `- **Beads Reviewed:** ${reviews.length} | **Accepted/Closed:** ${harvest.accepted_beads} | **Total Retries:** ${totalRetries}`,
    `- **Subagents Spawned:** ${(subagents.agents || []).length}`,
    `- **Supervisor Runs:** ${(supervisor.runs || []).length}`,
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

  return { ok: true, clean: isClean, wrapup_path: wrapupPath, ledger_path: ledgerPath };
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
  if (!args["state-dir"]) {
    console.error("Usage: node scripts/workflow/wrapup-digest.mjs --state-dir <S> --slug <feature> [--cwd <dir>]");
    process.exit(1);
  }
  const res = generateWrapupDigest({
    stateDir: args["state-dir"],
    slug: args.slug || "feature",
    cwd: args.cwd || process.cwd(),
    mainTranscript: args.transcript || null,
  });
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
}
