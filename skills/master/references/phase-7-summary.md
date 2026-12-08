# Phase 7: Final Summary & Compounding

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   **Step 7.0 — Verify closure.** `ls(status="open")` can return nothing for an open issue, so do not rely on it alone. Check
   ```
   br list --json    # or read .beads/issues.jsonl: no issue may be open except follow-up P2/P3 beads
   ```
   and confirm every `P1` finding has a closed fix bead and a `[ROUND-REVIEW]` or phase review exists for each phase.

   **Step 7.1 — Write WRAP-UP.md:**
   (Optional `$0` helper: `node "${CLAUDE_PLUGIN_ROOT}/scripts/workflow/wrapup-digest.mjs" --slug <feature>` prints deterministic closure counts, review rounds, Supervisor report statuses, and R0 skips from `.beads/` and state files.)
   Generate execution report: beads completed, files modified, review rounds and retries, phases executed.
   List each `supervisor-<n>.md` (report path, `Status`, your answer to each P1; a run still `running` is listed as running). Always inspect `<S>/supervisor.json` (or run `wrapup-digest.mjs --slug <feature>`) rather than only `ls .oh-my-beads/history/<feature>/`: a background Supervisor started at `[ROUND-CLOSE]` has not written `supervisor-<n>.md` yet and must be recorded as `running` (never `"None written"` while `supervisor.json` lists a run).
   Also list every R0 skip with its reason. Write `.oh-my-beads/history/<feature>/WRAP-UP.md`

   **Step 7.2 — Run Compounding (2-Tier Fast-Path):**
   Invoke the compounding skill to capture learnings:
   ```
   Skill: oh-my-beads:compounding
   ```
   The compounding skill uses a 2-tier fast-path (learnings are ALWAYS written):
   - **Clean Fast Wrap-Up (0 analyst subagents):** Whenever the session had `0` P1 findings, `0` Worker `CHANGES_REQUESTED` retries, and `0` debug notes — **regardless of bead count** (no bead-count cap) — unless a multi-phase run (`>= 2` phases) had architectural pivots, Master writes `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` (recording clean run + key locked decisions) and `WRAP-UP.md` directly — zero subagent spawns. Before declaring `run: clean (0 P1, ...)`, also check `<S>/reviews/*.json` and `<S>/supervisor/*.facts.json` (if present) for recorded hook facts/APs, not only seat handbacks.
   - **Consolidated Single Analyst (1 subagent):** Whenever the session had `>= 1` P1 finding, `>= 1` retry, `>= 1` debug note, or a multi-phase run (`>= 2` phases) where architectural pivots occurred, Master spawns **1** `oh-my-beads:explorer` (`model="sonnet"`, `MODE: analysis`) covering all 4 categories (**Patterns**, **Decisions**, **Failures**, **Exit-State Audit**) in one `HANDBACK: Scout DONE` pass (optional 2-analyst split only if `>= 3` phases AND `>= 10` beads).

   These produce:
   - `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` — structured learnings file (with `anti_patterns:`)
   - Updates to `.oh-my-beads/history/learnings/critical-patterns.md` — promoted critical findings

   **Step 7.3 — Close Session:**
   Set session.json → `active: false`, `current_phase: "complete"` (State_Writes command with `--active false --phase complete`).
