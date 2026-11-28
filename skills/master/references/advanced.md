# Master — Advanced Reference

Moved out of SKILL.md to keep it under 500 lines. Workflow semantics are unchanged.

## State Transitions

On every phase transition, update `state/session.json` and write `handoffs/<phase>.md`:

```markdown
## Handoff: Phase N -> Phase N+1
- **Decided**: [key decisions made]
- **Rejected**: [alternatives considered]
- **Risks**: [for next phase]
- **Files**: [artifacts created]
- **Remaining**: [work for next phase]
```

Phase state values (session.json `current_phase`):
- `bootstrap` → `phase_1_exploration` → `gate_1_pending` → `phase_2_planning`
- → `gate_2_pending` → `phase_3_decomposition` → `phase_4_validation`
- → `gate_3_pending` → `phase_5_execution` → `phase_6_review`
- → `phase_6_5_full_review` → (loop back to `phase_3_decomposition` OR `phase_7_summary`)
- → `complete`

## Sub-Agent Context Isolation

| Phase | Agent | Context Given |
|-------|-------|--------------|
| 1 (Step 1) | Scout (Exploration) | User request + slug + LEARNINGS_CONTEXT |
| 1 (Step 3) | Scout (Synthesis) | Exploration findings + locked decisions + slug |
| 2 | Architect | CONTEXT.md + handoff + LEARNINGS_CONTEXT |
| 3 | Architect | plan.md + CONTEXT.md + phase scope |
| 4 | Validating | Current phase beads + plan + CONTEXT.md |
| 5 | Worker | Single bead + referenced decisions ONLY (from worker-{bead-id}.md) |
| 5 | Swarming | Current phase beads + reservations (parallel mode) |
| 6 | Reviewer | Single bead + worker output |

## Phase-at-a-Time Loop

```
Phase 3 (decompose current phase)
  → Phase 4 (validate current phase)
    → Phase 5 (execute current phase)
      → Phase 6 (review current phase)
        → is_final_phase?
          NO  → back to Phase 3 (next phase)
          YES → Phase 7 (summary)
```

This loop ensures:
- Beads are created incrementally (not all at once)
- Each phase is validated before execution
- Completed phase learnings inform next phase decomposition
- Context budget is preserved by focusing on one phase at a time

## Error Recovery

| Error | Action |
|-------|--------|
| Worker fails | Resume via SendMessage, else re-spawn (max 2) then escalate |
| Review rejects | Resume Worker via SendMessage, else re-spawn (max 2) then escalate |
| Validation fails 3x | Escalate to user with failing dimensions |
| Spike returns NO | Full stop, approach needs replanning |
| beads_village error | doctor() then retry then report |
| File conflict (parallel) | Swarming resolves: wait, release, or defer |
