# Phase 2: Planning, Feedback & Plan Persistence

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   **For complex path:** Spawn Explorers for research areas chosen from the CONTEXT.md decisions
   (`MODE: research`, haiku), then the Architect (planning mode) with `## Explorer Findings` and LEARNINGS_CONTEXT:
   ```
   Agent(
     description="Architect planning",
     subagent_type="oh-my-beads:architect",
     prompt="DISPOSITION: Architect\nFEATURE: <slug>\nMODE: planning\n\n## CONTEXT.md\n<content>\n\n## Explorer Findings\n<findings>\n\n<LEARNINGS_CONTEXT>\n\nLEARNINGS-PROTOCOL: <absolute path, see the Spawn Table in SKILL.md>",
     model="opus"
   )
   ```
   The Architect cannot spawn. If it returns `HANDBACK: Architect DEPENDENCY_REQUEST` naming research it needs, spawn
   that research (Explorers, `MODE: research`) and resume the Architect with `SendMessage` (agent ID) carrying the new
   `## Explorer Findings`. The plan gives `Strongest-Counterargument` and `Reversal-Conditions` for each major decision.
   The Architect returns the draft plan in its final message and does NOT write `plan.md`; keep that text for Gate 2.

   **For simple path:** Master writes a brief inline plan directly (no Architect spawn):
   - Summarize: what to change, which files, approach, acceptance criteria
   - Keep it to 1 paragraph + a file list

   **HITL Gate 2:** Present plan to user. First line is `GATE 2`.
   ```
   AskUserQuestion: "GATE 2\nReview implementation plan. Approve, revise with feedback, or restart?"
   Options: [Approve, Revise, Start over]
   ```

   **Structured Revision Protocol:** if the user revises at Gate 2, follow `plan-revision.md` (the same folder as this file)
   (capture feedback, increment `revision_count`, re-spawn `oh-my-beads:architect` with `MODE: planning-revision`,
   re-present at `GATE 2 <revision>`, max 3 revisions then Accept-as-is or Cancel).

   **Plan Persistence (final step of Phase 2):**
   After user approves the plan, Master writes the approved draft (the Architect's returned text, with any Gate 2 revisions) to persistent storage:
   - `.oh-my-beads/plans/plan.md` (canonical)
   - `.oh-my-beads/plan.md` (convenience copy)
