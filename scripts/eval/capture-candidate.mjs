#!/usr/bin/env node

/**
 * Production-Failure -> Regression Candidate Stub Generator.
 *
 * Reads a finished session's stateDir (reviews/*.json, supervisor.json,
 * telemetry.jsonl, subagent-tracking.json), scrubs secrets via redactObject,
 * and emits a structured repro stub into evals/candidates/<YYYYMMDD>-<slug>.json.
 *
 * Usage:
 *   node scripts/eval/capture-candidate.mjs --state-dir <S> --slug <name> [--out <dir>]
 */

import { mkdirSync, readdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { readJson } from "../helpers.mjs";
import { redactObject } from "../redact.mjs";
import { summarizeTelemetry } from "../telemetry.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function captureCandidate({ stateDir, slug, outDir = join(ROOT, "evals", "candidates"), now = new Date() }) {
  const safeSlug = String(slug || "session").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
  const datePrefix = now.toISOString().slice(0, 10).replace(/-/g, "");
  const session = readJson(join(stateDir, "session.json")) || {};
  const supervisor = readJson(join(stateDir, "supervisor.json")) || {};
  const tracking = readJson(join(stateDir, "tool-tracking.json")) || {};
  const telemetry = summarizeTelemetry(stateDir);

  const reviewAnomalies = [];
  try {
    const rDir = join(stateDir, "reviews");
    for (const f of readdirSync(rDir).filter((x) => x.endsWith(".json")).sort()) {
      const rec = readJson(join(rDir, f));
      if (!rec) continue;
      if (rec.review_voided || (Array.isArray(rec.ap) && rec.ap.length > 0) || (Array.isArray(rec.ignored) && rec.ignored.length > 0)) {
        reviewAnomalies.push({
          bead: rec.bead,
          risk: rec.risk,
          round: rec.round,
          review_voided: Boolean(rec.review_voided),
          ap: rec.ap || [],
          ignored: rec.ignored || [],
        });
      }
    }
  } catch { /* no reviews dir */ }

  const stub = redactObject({
    schema: "omb.eval.candidate.v1",
    captured_at: now.toISOString(),
    slug: safeSlug,
    mode: session.mode || null,
    phase: session.current_phase || null,
    review_anomalies: reviewAnomalies,
    supervisor_runs: Array.isArray(supervisor.runs) ? supervisor.runs.map((r) => ({
      n: r.n, trigger: r.trigger, engine: r.engine || "llm", status: r.status, p1: r.p1 ?? null,
    })) : [],
    recent_failures: Array.isArray(tracking.failures) ? tracking.failures.slice(-5) : [],
    telemetry_summary: {
      block_rate: telemetry.block_rate,
      deny_by_rule: telemetry.deny_by_rule,
      shadow_by_rule: telemetry.shadow_by_rule,
      tool_failure_rate: telemetry.tool_failure_rate,
    },
    triage_target: reviewAnomalies.length > 0 ? "evals/behavioral/regression" : "evals/reviewer-gold",
    status: "pending_triage",
  });

  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `${datePrefix}-${safeSlug}.json`);
  writeFileSync(outPath, `${JSON.stringify(stub, null, 2)}\n`, "utf8");
  return { outPath, stub };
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
    console.error("Usage: node scripts/eval/capture-candidate.mjs --state-dir <S> --slug <name> [--out <dir>]");
    process.exit(1);
  }
  const { outPath } = captureCandidate({
    stateDir: args["state-dir"],
    slug: args.slug || "session",
    outDir: args.out || join(ROOT, "evals", "candidates"),
  });
  console.log(`Captured redacted candidate stub: ${outPath}`);
}
