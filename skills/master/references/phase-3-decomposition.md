# Phase 3: Team Init & Task Decomposition (Phase-at-a-Time)

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   **When Phase 3 runs:**
   - Run Phase 3 (`MODE: decomposition`, `model="sonnet"`) when Phase 2 emitted `Phase-1-Beads: deferred` (Phase 1 exceeded `5` beads or `10` files) **OR** on Phase `k >= 2` of a multi-phase plan (loop-back after Phase 6).
   - If Phase 2 single-pass planning (`<= 5` beads AND `<= 10` files) already proposed Phase-1 beads and Master created them via `init()` + `add()` after `GATE 2` approval, **skip** the Phase 3 Architect spawn for Phase 1 and proceed directly to Phase 4 validation.

   ```
   mcp__beads-village__init(team="oh-my-beads", leader=true)
   ```


   Spawn Architect (decomposition mode, `sonnet` — aligned with `balanced` profile) to propose beads for the **current phase only**:
   ```
   Agent(
     description="Architect decomposition (phase <N>)",
     subagent_type="oh-my-beads:architect",
     prompt="DISPOSITION: Architect\nFEATURE: <slug>\nMODE: decomposition\n\n## plan.md\n<content>\n\n## CONTEXT.md\n<content>\n\n## Phase Scope\nDecompose ONLY the current execution phase (<phase_name>).\nPropose beads for this phase's stories only. Each bead description carries the lines `Risk: R0|R1|R2|R3` and `Disposition: Engineer|TestEngineer|TestcaseAuthor`.\nSet Is-Final-Phase: true if this is the last phase, false otherwise.",
     model="sonnet"
   )
   ```

   The Architect returns the proposed beads (title, full execution-ready description with `Locked Design Decision`, `File Scope`, `Invariants & Guardrails`, `Impacted Tests & Fixtures`, `Acceptance Criteria`, `Verify Commands`, `Risk:`, and `Disposition:`, priority, tags, deps),
   `Beads-Proposed` and `Is-Final-Phase`. Peers never call `add`: **Master creates each bead** with
   `mcp__beads-village__add(...)`, passing the **entire** execution-ready description verbatim (never compress it into a 1-line summary — Workers read `show(id)` cold) and keeping the trailing `Risk:` and `Disposition:` lines. Master may raise a
   `Risk`; lowering one needs a `Downgrade-Reason` later in the `[REVIEW-PLAN]`.
   When Phase 4 fresh-eyes bead review flags any `P1` gaps, update the live bead directly with
   `mcp__beads-village__update(id="<id>", desc="...")` before Gate 3 so Workers always read the polished spec from `show(id)`.

   For a bead tagged `testcases`, also spawn the Architect with `DISPOSITION: TestcaseAuthor`, `MODE: testcases`, `BEAD: <id>`
   (output `.oh-my-beads/plans/testcases-<id>.md`). Once `.oh-my-beads/plans/testcases-<id>.md` is written and verified,
   Master closes the `TestcaseAuthor` bead via the R0 skip path so Phase 5 Workers never claim it (Architect cannot `claim` or `done`):
   1. Call `reclaim()` if needed for `beads-village@2.x` ownership (Master never `claim()`s code beads).
   2. Send `[REVIEW-PLAN] <id>` with `Round: 1`, `Bead-Risk: R0`, `Risk: R0`, `Seats: none`, and a `Reason` of at least 20 characters (e.g. `testcases: spec written to testcases-<id>.md, no source files changed`).
   3. Send `[ACCEPT] <id>` bound to the frozen candidate (`Seats-Returned: SKIPPED`).
   4. Call `mcp__beads-village__done(id="<id>", msg="ACCEPT <candidate>")`.

   Store the `Is-Final-Phase` flag in session.json for the loop-back check after Phase 6.

   Verify graph integrity:
   ```
   mcp__beads-village__graph()
   mcp__beads-village__bv_insights()
   ```

   **For simple path:** Only one phase exists, so `is_final_phase` is always `true`.
