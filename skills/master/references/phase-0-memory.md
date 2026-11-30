# Phase 0: Load Institutional Memory

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   *(Complex path only — skipped for simple path)*

   Before starting any phase, build a LEARNINGS_CONTEXT string from accumulated learnings:

   **Step 0.1 — Read critical-patterns.md:**
   ```
   Read .oh-my-beads/history/learnings/critical-patterns.md (if exists)
   ```

   **Step 0.2 — Grep learnings/ for domain keywords:**
   Extract domain keywords from the user request (e.g., "auth", "database", "api", "queue").
   ```
   Grep pattern="<domain-keyword>" path=".oh-my-beads/history/learnings/" glob="*.md"
   ```
   Collect matching excerpts from past learnings files that are relevant to the feature domain.

   **Step 0.3 — Build LEARNINGS_CONTEXT:**
   ```
   LEARNINGS_CONTEXT = ""

   If critical-patterns.md exists:
     LEARNINGS_CONTEXT += "## Critical Patterns (from past features)\n"
     LEARNINGS_CONTEXT += <critical-patterns.md content>

   If domain keyword matches found in learnings/:
     LEARNINGS_CONTEXT += "\n## Domain-Specific Learnings\n"
     LEARNINGS_CONTEXT += <matched excerpts with source file references>

   If no learnings found:
     LEARNINGS_CONTEXT = "## Known Patterns\nNone yet — this is the first feature in this domain."
   ```

   LEARNINGS_CONTEXT is injected into both the Scout spawn prompt (Phase 1) and the
   Architect spawn prompt (Phase 2).

   **Step 0.4 — Protocol and state:**
   - Read `.oh-my-beads/protocol.md` if it exists (optional, one page). It holds repo-specific `risk_floor` paths and
     `review_skip_max_files`. Copy the effective floor into each `[REVIEW-PLAN]` `Reason`. Absent file: defaults apply.
   - Write `feature_slug` and `slp` to session.json (see State_Writes):
     ```
     node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase bootstrap --session-id <id> --data '{"feature_slug":"<slug>","slp":{"version":1}}'
     ```
     Nothing else is written here. Bead state files are created by hooks.
