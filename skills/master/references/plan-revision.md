# Phase 2 — Structured Revision Protocol

**Structured Revision Protocol:**

If user says "revise" or provides feedback at HITL Gate 2 (the question's first line is `GATE 2`, and `GATE 2 <revision>` on each revision):

1. **Capture feedback explicitly** — extract the user's specific revision requests
   as a structured list of constraints.

2. **Track revision count** — increment `revision_count` in session.json via `state-bridge.cjs`:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_2_planning --session-id <id> --data '{"revision_count":<N>}'
   ```

3. **Revise the plan:**
   - **Complex path — Re-spawn Architect** with original plan + user feedback as constraints:
     ```
     Agent(
       description="Architect revision (attempt <N>/<max 3>)",
       subagent_type="oh-my-beads:architect",
       prompt="DISPOSITION: Architect\nFEATURE: <slug>\nMODE: planning-revision\n\n## CONTEXT.md\n<content>\n\n<LEARNINGS_CONTEXT>\n\n## Original Plan\n<previous draft plan text>\n\n## User Feedback (MUST address all points)\n<structured feedback list>\n\n## Revision Constraints\n- This is revision <N> of max 3\n- Address ALL feedback points explicitly\n- Preserve approved aspects of the original plan\n- Mark changed sections with [REVISED] prefix",
       model="opus"
     )
     ```
   - **Simple path (fallback):** Master revises the inline plan directly to address all feedback points, preserving approved parts and marking changed sections with `[REVISED]` (uses the minimal 5-line inline `CONTEXT.md` from Phase 0 Step 0.4; no Architect spawn required).

4. **Present revised plan** at HITL Gate 2 again: set `gate_2_pending` (`state-bridge.cjs write --phase gate_2_pending --session-id <id>`), first line `GATE 2 <revision>`, Supervisor rules as in the Gates section of SKILL.md. Show what changed.

5. **Max 3 revisions** — if `revision_count` reaches 3 and user still wants changes:
   ```
   AskUserQuestion: "GATE 2 <revision>\nMaximum revision limit (3) reached. Choose how to proceed:"
   Options: [Accept plan as-is, Cancel session]
   ```
   On "Accept as-is": proceed with current plan.
   On "Cancel": deactivate via `state-bridge.cjs`:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase cancelled --active false --session-id <id> --data '{"cancelled_at":"<ISO-8601>","cancel_reason":"gate_2_revision_limit"}'
   ```
