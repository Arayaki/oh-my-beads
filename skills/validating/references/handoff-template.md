# Validation Handoff Template

Write to `.oh-my-beads/handoffs/validation-handoff.md` when the 65% context ceiling is hit.

```markdown
## Validation Handoff — Context Budget Exceeded

### Progress
- Depth: <light|standard|deep>
- Bead count: <N>
- Phase reached: <Phase N, Step X.Y>
- Context usage at handoff: ~<N>%

### Completed
- Structural verification: <PASS/IN_PROGRESS — iteration N of max>
  - Dimensions passed: <list>
  - Dimensions failed: <list or none>
- Spikes: <completed/skipped/in_progress — N of M done>
- Polishing: <completed/skipped/in_progress — round N of 6>
- Exit-state: <completed/not_started>
- Approval gate: <not_reached>

### Remaining Work
- <specific phases/rounds still needed>

### Artifacts
- plan.md: <path>
- CONTEXT.md: <path>
- Bead IDs checked: <list>

### Resume Instructions
Re-spawn validating skill with:
- depth: <same depth>
- resume_from: "<Phase N, Step X.Y>"
- completed_dimensions: [<list>]
```
