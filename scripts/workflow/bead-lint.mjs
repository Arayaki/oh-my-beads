#!/usr/bin/env node

/**
 * $0 Deterministic Phase 4 Structural Bead Linter for oh-my-beads.
 *
 * Reads beads JSON (from `--input <file.json>` or live `br list --json`) and
 * deterministically checks:
 *   - Graph cycles & dangling dependencies
 *   - Mandatory `Risk: R0|R1|R2|R3` and `Disposition:` fields
 *   - Literal-prefix File Scope paths (rejects root-less globs like `**\/*.js`)
 *   - Overlapping exclusive file scopes among ready parallel beads
 *   - Recommended validation depth (`light` <= 5, `standard` 6..15, `deep` > 15)
 *   - Deterministic execution mode (`parallel` when >= 3 beads and >= 2 ready disjoint)
 *
 * Usage:
 *   node scripts/workflow/bead-lint.mjs [--input <beads.json>] [--json]
 */

import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";

const VALID_RISK_RE = /\bRisk:\s*(R[0-3])\b/i;
const VALID_DISP_RE = /\bDisposition:\s*(Engineer|Architect|Reviewer|Scout|TestEngineer|TestcaseAuthor)\b/i;
const BAD_GLOB_RE = /(?:^|\s)(\*\*\/|\*\*|\*\/)/;

function depsOf(b) {
  if (Array.isArray(b?.deps)) return b.deps.filter((d) => typeof d === "string" && d);
  if (Array.isArray(b?.depends_on)) return b.depends_on.filter((d) => typeof d === "string" && d);
  if (Array.isArray(b?.dependencies)) {
    return b.dependencies
      .map((d) => (typeof d === "string" ? d : d?.depends_on_id))
      .filter((d) => typeof d === "string" && d);
  }
  return [];
}

function detectCycles(beads) {
  const byId = new Map(beads.map((b) => [b.id, b]));
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  const cycles = [];
  const visit = (id, stack) => {
    state.set(id, 1);
    const deps = depsOf(byId.get(id));
    for (const d of deps) {
      if (!byId.has(d)) continue;
      if (state.get(d) === 1) {
        cycles.push([...stack.slice(stack.indexOf(d)), d]);
      } else if (!state.get(d)) {
        visit(d, [...stack, d]);
      }
    }
    state.set(id, 2);
  };
  for (const b of beads) {
    if (!state.get(b.id)) visit(b.id, [b.id]);
  }
  return cycles;
}

function extractFileScopePaths(desc) {
  const m = /##\s*File Scope[\s\S]*?(?=\n##\s|$)/i.exec(String(desc || ""));
  if (!m) return [];
  const paths = [];
  for (const line of m[0].split("\n").slice(1)) {
    const pm = /`([^`\n]+)`/.exec(line) || /^[-*]\s+([^\s(]+)/.exec(line.trim());
    if (pm) paths.push(pm[1].trim());
  }
  return paths;
}

/**
 * Lint a list of bead objects deterministically.
 * @param {Array<{ id: string, title?: string, description?: string, deps?: string[], status?: string }>} beads
 */
export function lintBeads(beads) {
  const list = Array.isArray(beads) ? beads : [];
  const ids = new Set(list.map((b) => b.id));
  const errors = [];
  const warnings = [];
  const danglingDeps = [];
  const missingMeta = [];
  const badGlobs = [];

  for (const b of list) {
    const desc = String(b.description ?? b.desc ?? "");
    const deps = depsOf(b);
    for (const d of deps) {
      if (!ids.has(d)) danglingDeps.push({ bead: b.id, missing_dep: d });
    }
    const riskM = VALID_RISK_RE.exec(desc);
    const dispM = VALID_DISP_RE.exec(desc);
    if (!riskM) missingMeta.push({ bead: b.id, missing: "Risk" });
    if (!dispM) missingMeta.push({ bead: b.id, missing: "Disposition" });

    const paths = extractFileScopePaths(desc);
    for (const p of paths) {
      if (BAD_GLOB_RE.test(p)) badGlobs.push({ bead: b.id, path: p });
    }
  }

  const cycles = detectCycles(list);
  if (cycles.length > 0) errors.push({ kind: "cycle", cycles });
  if (danglingDeps.length > 0) errors.push({ kind: "dangling_deps", items: danglingDeps });
  if (missingMeta.length > 0) errors.push({ kind: "missing_meta", items: missingMeta });
  if (badGlobs.length > 0) errors.push({ kind: "invalid_reserve_glob", items: badGlobs });

  // Determine ready beads (zero unresolved deps) and check file overlap
  const ready = list.filter((b) => depsOf(b).length === 0);
  const pathOwners = new Map();
  const overlaps = [];
  for (const b of ready) {
    for (const p of extractFileScopePaths(b.description ?? b.desc ?? "")) {
      if (pathOwners.has(p)) {
        overlaps.push({ path: p, beads: [pathOwners.get(p), b.id] });
      } else {
        pathOwners.set(p, b.id);
      }
    }
  }
  if (overlaps.length > 0) warnings.push({ kind: "ready_file_overlap", items: overlaps });

  const overlappingBeads = new Set(overlaps.flatMap((o) => o.beads));
  const disjointReadyCount = ready.filter((b) => !overlappingBeads.has(b.id)).length;
  const depth = list.length <= 5 ? "light" : (list.length <= 15 ? "standard" : "deep");
  const executionMode = list.length >= 3 && disjointReadyCount >= 2 ? "parallel" : "sequential";

  return {
    ok: errors.length === 0,
    bead_count: list.length,
    ready_count: ready.length,
    recommended_depth: depth,
    recommended_execution_mode: executionMode,
    errors,
    warnings,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const idx = process.argv.indexOf("--input");
    let raw = "";
    if (idx >= 0 && process.argv[idx + 1]) {
      raw = readFileSync(process.argv[idx + 1], "utf8");
    } else {
      try {
        raw = execFileSync("br", ["list", "--json"], { encoding: "utf8", timeout: 10_000 });
      } catch {
        raw = readFileSync(".beads/issues.jsonl", "utf8");
      }
    }
    let beads;
    const trimmed = raw.trim();
    if (!trimmed) {
      beads = [];
    } else if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        beads = Array.isArray(parsed) ? parsed : (parsed.issues || [parsed]);
      } catch {
        beads = trimmed.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
      }
    } else {
      beads = trimmed.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    }
    const res = lintBeads(beads);
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    process.exit(res.ok ? 0 : 1);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: err?.message || String(err) })}\n`);
    process.exit(1);
  }
}
