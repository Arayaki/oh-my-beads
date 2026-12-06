# Validating — Advanced Reference

Moved out of SKILL.md to keep it under 500 lines. Workflow semantics are unchanged.

## Depth Decision Matrix

| Signal | Depth |
|--------|-------|
| Bead count < 5 | light |
| Bead count 5-15 | standard |
| Bead count > 15 | deep |
| Master explicitly sets depth | use Master's setting |
| Context usage > 50% at start | prefer light regardless |
| Feature flagged as critical by plan | prefer deep regardless |
| Phase-at-a-time (not first phase) | prefer standard minimum |

## Relationship to Old 5-Phase Structure

The old validating skill had 5 sequential phases with no depth adaptation.
The new structure preserves all verification capabilities but makes them configurable:

| Old Structure | New Structure |
|---------------|---------------|
| Phase 1: All 8 dimensions, 3 iterations | Phase 1: 4 or 8 dimensions, 2-4 iterations by depth |
| Phase 2: All spikes always | Phase 2: Skip (light), HIGH-only (standard), all (deep) |
| Phase 3: All 6 rounds always | Phase 3: 2 rounds (light), 6 rounds (standard/deep) |
| Phase 4: All 4 questions | Phase 4: 2 questions (light), 4 questions (standard/deep) |
| Phase 5: Approval gate | Phase 5: Approval gate (unchanged — always mandatory) |

## Lightweight Mode Summary (<= 5 beads)

For features with fewer than 5 beads, the light depth path provides:
1. 4 key structural dimensions (story coverage, dependencies, file scope, verification)
2. Max 2 verification iterations
3. No spike execution
4. Graph health + deduplication only (skip priority, execution plan, fresh-eyes, coherence)
5. 2 exit-state questions (story completion + bead clarity)
6. Mandatory approval gate (unchanged)

This reduces validation time and context consumption by ~60% while preserving the
checks most likely to catch structural failures in small features.
