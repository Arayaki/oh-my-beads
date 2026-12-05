# Phase 4: Validation & Approval

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   Invoke the validating skill for comprehensive pre-execution verification:
   ```
   Skill: oh-my-beads:validating
   ```
   The validating skill runs (all spawns are Master's, per the Spawn Table):
   - **Streamlined path (`< 5` beads AND `0` Gate 2 revision cycles):** Skip redundant `plan-checker`; run single-pass `bead-reviewer` (enforcing P1 Patterns 1–8) in parallel with `graph()` + `bv_insights()`, plus deduplication
   - **Full path (`>= 5` beads OR `>= 1` Gate 2 revision cycle):**
     - **Structural verification** — `plan-checker` (4 dimensions on revised light, 8 dimensions on standard/deep, max 2–4 iterations), statuses `OK|ISSUE`, result `APPROVE|FINDINGS`
     - **Spike execution** — time-boxed investigation of HIGH-risk items (standard/deep)
     - **Bead polishing** — graph analytics (`graph()`, `bv_insights()`), deduplication, fresh-eyes `bead-reviewer` (P1 Patterns 1–8)
   - **Exit-state readiness** — confirms phase will be delivered if all beads close
   - **Approval gate (HITL Gate 3)** — first line `GATE 3 <phase>`; user chooses Sequential or Parallel

   See the `oh-my-beads:validating` skill for full protocol and reference files.
