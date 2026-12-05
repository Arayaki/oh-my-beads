# Phase 2: Planning, Feedback & Plan Persistence

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   **For complex path (Discovery Reuse):** Read `.oh-my-beads/plans/research.md` (persisted in Phase 1; Master still NEVER calls `Read`/`Glob`/`Grep` on source code).
   Spawn targeted Explorers (`MODE: research`, `haiku`) **ONLY for explicit unanswered gaps** not already covered in `research.md` (`0–2` Explorers instead of mandatory `2–4`; spawn `0` if `research.md` is sufficient).
   Then spawn the Architect (`MODE: planning`) passing `CONTEXT.md`, `research.md`, any gap-fill `## Explorer Findings`, and `LEARNINGS_CONTEXT`:
   ```
   Agent(
     description="Architect planning",
     subagent_type="oh-my-beads:architect",
     prompt="DISPOSITION: Architect\nFEATURE: <slug>\nMODE: planning\n\n## CONTEXT.md\n<content>\n\n## Research (.oh-my-beads/plans/research.md)\n<research.md content>\n\n## Explorer Findings (gap-fill, if any)\n<findings or none>\n\n<LEARNINGS_CONTEXT>\n\nLEARNINGS-PROTOCOL: <absolute path, see the Spawn Table in SKILL.md>\n\n## Single-Pass Phase-1 Cap\n- If Phase 1 fits within <= 5 beads AND <= 10 files: return BOTH the draft plan AND Phase-1 execution-ready bead proposals (full 9-section Decomposition Mode schema, conflict-checked, acyclic deps, trailing Risk:/Disposition:) plus `Beads-Proposed: <n>` and `Is-Final-Phase: true|false` in the handback.\n- If Phase 1 exceeds 5 beads OR 10 files: return the draft plan + Story Map + `Phase-1-Beads: deferred` (Phase 3 decomposition on sonnet will slice Phase 1).\n- Do NOT write plan.md or call add().",
     model="opus"
   )
   ```
   The Architect cannot spawn. If it returns `HANDBACK: Architect DEPENDENCY_REQUEST` naming research it needs, spawn
   that research (Explorers, `MODE: research`) and resume the Architect with `SendMessage` (agent ID) carrying the new
   `## Explorer Findings`. The plan gives `Strongest-Counterargument` and `Reversal-Conditions` for each major decision.
   The Architect returns the draft plan (plus Phase-1 bead proposals when within `<= 5` beads AND `<= 10` files, or `Phase-1-Beads: deferred` when larger) in its final message and does NOT write `plan.md` or call `add()`; keep that text for Gate 2.

   **For simple path:** Confirm the minimal 5-line inline `.oh-my-beads/history/<slug>/CONTEXT.md` was written in Phase 0 Step 0.4 and `.oh-my-beads/protocol.md` was checked. Master writes a brief inline plan directly (no Architect spawn):
   - Summarize: what to change, which files, approach, and Story 1 with concrete acceptance criteria + `Risk:` / `Disposition:` lines
   - Keep it to 1 paragraph + a file list + Story 1 so `plan.md` satisfies `validating` and downstream skills

   **HITL Gate 2:** Update session.json to `gate_2_pending` (`state-bridge.cjs write --phase gate_2_pending --session-id <id>`). Render the draft plan and Phase-1 bead table (when proposed) in markdown first, then issue a compact `<= 15`-line `AskUserQuestion` whose first line is `GATE 2`:
   ```
   AskUserQuestion: "GATE 2\nReview implementation plan (and Phase-1 bead table above, if proposed). Approve, revise with feedback, or restart?"
   Options: [Approve, Revise, Start over]
   ```

   **Structured Revision Protocol:** if the user revises at Gate 2, follow `plan-revision.md` (the same folder as this file)
   (capture feedback, increment `revision_count`, re-spawn `oh-my-beads:architect` with `MODE: planning-revision` passing both `## Original Plan` and `## Original Phase-1 Bead Proposals` — or revise inline on Simple path —
   re-present at `GATE 2 <revision>`, max 3 revisions then Accept-as-is or Cancel).

   **Gate 2 `Start over` Protocol:**
   If the user chooses `Start over`:
   1. Discard the unapproved draft plan (do not write `.oh-my-beads/plans/plan.md`).
   2. Ask whether to restart from Phase 1 (re-clarify requirements / `CONTEXT.md`) or Phase 2 (fresh plan with new constraints).
   3. Reset `revision_count` to `0` and set the target phase via `state-bridge.cjs`:
      ```
      node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase <phase_1_exploration|phase_2_planning> --session-id <id> --data '{"revision_count":0}'
      ```
   4. Re-run the chosen phase from scratch.

   **Plan Persistence & Single-Pass Bead Creation (final step of Phase 2):**
   After user approves the plan at `GATE 2`, Master writes the approved draft (the Architect's returned text, with any Gate 2 revisions) to persistent storage:
   - `.oh-my-beads/plans/plan.md` (canonical)
   - `.oh-my-beads/plan.md` (convenience copy)

   Then branch on whether Phase-1 beads were proposed in Phase 2:
   - **Single-pass Phase-1 beads proposed (`<= 5` beads and `<= 10` files):** Master runs `mcp__beads-village__init(team="oh-my-beads", leader=true)`, creates each approved Phase-1 bead verbatim with `mcp__beads-village__add(...)` (mapping proposal numbers in `deps` to real IDs and keeping trailing `Risk:` / `Disposition:`), stores `is_final_phase` in `session.json`, verifies `graph()` and `bv_insights()`, handles any `testcases`-tagged bead via the `TestcaseAuthor` flow in `phase-3-decomposition.md`, and **skips the Phase 3 Architect spawn** (proceed directly to Phase 4 validation).
   - **`Phase-1-Beads: deferred` (`> 5` beads or `> 10` files):** Proceed to Phase 3 (`phase-3-decomposition.md`, `MODE: decomposition`, `model="sonnet"`).
