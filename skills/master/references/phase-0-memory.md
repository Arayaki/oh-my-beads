# Phase 0: Pre-Flight & Institutional Memory

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   *(Steps 0.0 and 0.4 run on both Complex and Simple paths; Steps 0.1–0.3 run on Complex path only)*

   **Step 0.0 — Pre-flight & Bootstrap (both paths):**
   Because `keyword-detector` routes `omb` / `oh-my-beads` / `mr.beads` directly to `oh-my-beads:master` (without running `/oh-my-beads:using-oh-my-beads` first), run the minimal pre-flight here:
   1. Validate `beads_village` MCP: call `mcp__beads-village__status()`. If it fails, STOP and tell the user to install or start `beads_village`.
   2. Ensure runtime directories exist (create silently if missing): `.oh-my-beads/plans/`, `.oh-my-beads/handoffs/`, `.oh-my-beads/history/`. (Optional `$0` helper: `node "${CLAUDE_PLUGIN_ROOT}/scripts/workflow/phase0-init.mjs" --slug <slug> --keywords "<k1,k2>"` creates directories, checks `.oh-my-beads/protocol.md`, and builds `LEARNINGS_CONTEXT` JSON in one call.)
   3. Initialize `beads_village` if not already initialized in this session: `mcp__beads-village__init(team="oh-my-beads", leader=true)`.

   Before starting Phase 1 (Complex path), build a LEARNINGS_CONTEXT string from accumulated learnings:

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

   **Step 0.4 — Protocol, state, and Simple-path CONTEXT.md (both paths):**
   - Read `.oh-my-beads/protocol.md` if it exists (optional, one page). It holds repo-specific `risk_floor` paths and
     `review_skip_max_files`. Copy the effective floor into each `[REVIEW-PLAN]` `Reason`. Absent file: defaults apply.
   - Write `feature_slug`, `intent`, `current_phase_number`, and `slp` to session.json (see State_Writes):
     ```
     node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase bootstrap --active true --allow-mode --session-id <id> --data '{"mode":"mr.beads","feature_slug":"<slug>","intent":"<complex|simple>","current_phase_number":1,"slp":{"version":1}}'
     ```
     Nothing else is written here. Bead state files are created by hooks.
   - **Simple path only:** Write a minimal 5-line inline `.oh-my-beads/history/<slug>/CONTEXT.md` so downstream skills (`architect`, `validating`, `reviewer`, `compounding`) have a valid `CONTEXT.md`:
     ```markdown
     # Context: <slug>
     - **Path:** simple (compressed)
     - **Request:** <1-line user request>
     - **Decisions:** D1 — <primary approach/constraint from user request>
     - **Scope:** <1-2 target files>
     ```
