# Phase 7: Final Summary & Compounding

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   **Step 7.0 — Verify closure.** `ls(status="open")` can return nothing for an open issue, so do not rely on it alone. Check
   ```
   br list --json    # or read .beads/issues.jsonl: no issue may be open except follow-up P2/P3 beads
   ```
   and confirm every `P1` finding has a closed fix bead and a `[ROUND-REVIEW]` or phase review exists for each phase.

   **Step 7.1 — Write WRAP-UP.md:**
   Generate execution report: beads completed, files modified, review rounds and retries, phases executed.
   List each `supervisor-<n>.md` (report path, `Status`, your answer to each P1; a run still `running` is listed as running)
   and every R0 skip with its reason. Write `.oh-my-beads/history/<feature>/WRAP-UP.md`

   **Step 7.2 — Run Compounding (4 Parallel Analysis Agents):**
   Invoke the compounding skill to capture learnings:
   ```
   Skill: oh-my-beads:compounding
   ```
   The compounding skill runs 4 parallel analysts (spawned by Master, `explorer`, `MODE: analysis`):
   - **Pattern Extractor** — identifies reusable code/architecture/process patterns
   - **Decision Analyst** — evaluates decisions (good calls, bad calls, surprises, trade-offs)
   - **Failure Analyst** — catalogs failures, blockers, wasted effort with prevention rules
   - **Exit-State Auditor** — compares planned vs actual outcomes, decision compliance, scope fidelity

   These produce:
   - `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` — structured learnings file (with `anti_patterns:`)
   - Updates to `.oh-my-beads/history/learnings/critical-patterns.md` — promoted critical findings

   **Step 7.3 — Close Session:**
   Set session.json → `active: false`, `current_phase: "complete"` (State_Writes command with `--active false --phase complete`).
