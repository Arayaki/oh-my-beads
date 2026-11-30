# Phase 4: Validation & Approval

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   Invoke the validating skill for comprehensive pre-execution verification:
   ```
   Skill: oh-my-beads:validating
   ```
   The validating skill runs (all spawns are Master's, per the Spawn Table):
   - **Structural verification** — 8 dimensions (max 3 iterations), statuses `OK|ISSUE`, result `APPROVE|FINDINGS`
   - **Spike execution** — time-boxed investigation of HIGH-risk items
   - **Bead polishing** — graph analytics, deduplication, fresh-eyes review
   - **Exit-state readiness** — confirms phase will be delivered if all beads close
   - **Approval gate (HITL Gate 3)** — first line `GATE 3 <phase>`; user chooses Sequential or Parallel

   See the `oh-my-beads:validating` skill for full protocol and reference files.
