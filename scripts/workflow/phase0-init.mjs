#!/usr/bin/env node

/**
 * $0 Deterministic Phase 0 Initializer for oh-my-beads.
 *
 * Replaces 5-7 manual Master turns with a single deterministic CLI:
 *   - Creates `.oh-my-beads/plans/` and `.oh-my-beads/history/<slug>/`
 *   - Reads `.oh-my-beads/protocol.md` and `.oh-my-beads/history/learnings/critical-patterns.md` (bounded)
 *   - Counts tracked repo files via `git ls-files` and caches `fileCount` in project-memory.json
 *   - Emits a compact JSON summary for Master
 *
 * Usage:
 *   node scripts/workflow/phase0-init.mjs --slug <feature-slug> [--cwd <dir>] [--max-chars 4000]
 */

import { execFileSync } from "child_process";
import { mkdirSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { isRegularFile } from "../helpers.mjs";
import { getProjectStateRoot } from "../state-tools/resolve-state-dir.mjs";
import { loadMemory, saveMemory } from "../project-memory.mjs";

export function runPhase0Init({ cwd = process.cwd(), slug = "feature", keywords = "", maxChars = 4000 } = {}) {
  const safeSlug = String(slug || "feature").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
  const plansDir = join(cwd, ".oh-my-beads", "plans");
  const handoffsDir = join(cwd, ".oh-my-beads", "handoffs");
  const historyDir = join(cwd, ".oh-my-beads", "history", safeSlug);
  mkdirSync(plansDir, { recursive: true });
  mkdirSync(handoffsDir, { recursive: true });
  mkdirSync(historyDir, { recursive: true });

  const readBounded = (p) => {
    if (!isRegularFile(p)) return null;
    try {
      const txt = readFileSync(p, "utf8");
      return txt.length > maxChars ? `${txt.slice(0, maxChars)}\n[TRUNCATED at ${maxChars} chars]` : txt;
    } catch { return null; }
  };

  const protocol = readBounded(join(cwd, ".oh-my-beads", "protocol.md"));
  const learningsDir = join(cwd, ".oh-my-beads", "history", "learnings");
  const criticalPatterns = readBounded(join(learningsDir, "critical-patterns.md"));

  const kwList = (Array.isArray(keywords) ? keywords : String(keywords || "").split(","))
    .map((k) => String(k).trim().toLowerCase())
    .filter(Boolean);
  const matchedLearnings = [];
  if (kwList.length > 0) {
    try {
      for (const f of readdirSync(learningsDir).filter((x) => x.endsWith(".md") && x !== "critical-patterns.md").sort()) {
        const full = join(learningsDir, f);
        if (!isRegularFile(full)) continue;
        const txt = readFileSync(full, "utf8");
        const low = txt.toLowerCase();
        if (kwList.some((kw) => low.includes(kw))) {
          matchedLearnings.push({ file: f, excerpt: txt.length > 800 ? `${txt.slice(0, 800)}...` : txt });
        }
      }
    } catch { /* learnings dir optional */ }
  }

  const ctxParts = [];
  if (criticalPatterns) ctxParts.push(`## Critical Patterns (from past features)\n${criticalPatterns}`);
  if (matchedLearnings.length > 0) {
    ctxParts.push(`## Domain-Specific Learnings\n${matchedLearnings.map((m) => `### ${m.file}\n${m.excerpt}`).join("\n\n")}`);
  }
  const learningsContext = ctxParts.length > 0
    ? ctxParts.join("\n\n")
    : "## Known Patterns\nNone yet — this is the first feature in this domain.";

  let fileCount = null;
  try {
    const out = execFileSync("git", ["ls-files"], { cwd, encoding: "utf8", timeout: 5000 });
    fileCount = out.split("\n").filter((l) => l.trim()).length;
  } catch { /* non-git dir */ }

  try {
    const projectStateRoot = getProjectStateRoot(cwd);
    const memory = loadMemory(projectStateRoot);
    if (fileCount !== null) {
      memory.repo = { ...(memory.repo || {}), fileCount, updatedAt: new Date().toISOString() };
      saveMemory(projectStateRoot, memory);
    }
  } catch { /* best effort */ }

  return {
    ok: true,
    slug: safeSlug,
    plans_dir: plansDir,
    handoffs_dir: handoffsDir,
    history_dir: historyDir,
    file_count: fileCount,
    skip_explorers_recommended: fileCount !== null && fileCount < 100,
    has_protocol: Boolean(protocol),
    has_critical_patterns: Boolean(criticalPatterns),
    protocol,
    critical_patterns: criticalPatterns,
    matched_learnings: matchedLearnings.map((m) => m.file),
    learnings_context: learningsContext,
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
  const res = runPhase0Init({
    cwd: args.cwd || process.cwd(),
    slug: args.slug || "feature",
    keywords: args.keywords || "",
    maxChars: args["max-chars"] ? parseInt(args["max-chars"], 10) : 4000,
  });
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
}
