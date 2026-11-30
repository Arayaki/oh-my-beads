# Phase 3: Team Init & Task Decomposition (Phase-at-a-Time)

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   ```
   mcp__beads-village__init(team="oh-my-beads", leader=true)
   ```


   Spawn Architect (decomposition mode) to propose beads for the **current phase only**:
   ```
   Agent(
     description="Architect decomposition (phase <N>)",
     subagent_type="oh-my-beads:architect",
     prompt="DISPOSITION: Architect\nFEATURE: <slug>\nMODE: decomposition\n\n## plan.md\n<content>\n\n## CONTEXT.md\n<content>\n\n## Phase Scope\nDecompose ONLY the current execution phase (<phase_name>).\nPropose beads for this phase's stories only. Each bead description carries the lines `Risk: R0|R1|R2|R3` and `Disposition: Engineer|TestEngineer|TestcaseAuthor`.\nSet Is-Final-Phase: true if this is the last phase, false otherwise.",
     model="opus"
   )
   ```

   The Architect returns the proposed beads (title, description with `Risk:` and `Disposition:` lines, priority, tags, deps),
   `Beads-Proposed` and `Is-Final-Phase`. Peers never call `add`: **Master creates each bead** with
   `mcp__beads-village__add(...)`, keeping the `Risk:` and `Disposition:` lines in the description. Master may raise a
   `Risk`; lowering one needs a `Downgrade-Reason` later in the `[REVIEW-PLAN]`.

   For a bead tagged `testcases`, also spawn the Architect with `DISPOSITION: TestcaseAuthor`, `MODE: testcases`, `BEAD: <id>`
   (output `.oh-my-beads/plans/testcases-<id>.md`).

   Store the `Is-Final-Phase` flag in session.json for the loop-back check after Phase 6.

   Verify graph integrity:
   ```
   mcp__beads-village__graph()
   mcp__beads-village__bv_insights()
   ```

   **For simple path:** Only one phase exists, so `is_final_phase` is always `true`.
