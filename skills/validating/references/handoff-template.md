# Validation Handoff Template

Write to `.oh-my-beads/handoffs/validation-handoff.md` when the 65% context ceiling is hit (discovered and re-injected on compaction alongside system-level hook handoffs).

```markdown
## Validation Handoff — Context Budget Exceeded

### Progress
- Depth: <light|standard|deep>
- Bead count: <N>
- Stage reached: <Stage N, Step X.Y>
- Context usage at handoff: ~<N>%

### Completed
- Structural verification: <APPROVE/IN_PROGRESS — iteration N of max>
  - Dimensions OK: <list>
  - Dimensions ISSUE: <list or none>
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
Resume validating skill in Master's context with:
- depth: <same depth>
- resume_from: "<Stage N, Step X.Y>"
- completed_dimensions: [<list>]
```

Handback block: this handoff is written by Master (the validating skill runs in Master's context). A Reviewer
spawned for validation (`MODE: validate`) ends with `HANDBACK: Reviewer APPROVE|FINDINGS`; record its
`Counts` and any `P1` under Completed.
