# Master — Advanced Reference

Moved out of SKILL.md to keep it short. Workflow semantics are in SKILL.md; this file is reference only.

## State Transitions

On every phase transition, update session.json with `node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase <phase> --session-id <id> --data '<json>'` (never Write/Edit on the state dir) and write `.oh-my-beads/handoffs/<phase>.md`:

```markdown
## Handoff: Phase N -> Phase N+1
- **Decided**: [key decisions made]
- **Rejected**: [alternatives considered]
- **Risks**: [for next phase]
- **Files**: [artifacts created]
- **Remaining**: [work for next phase]
```

Phase state values (session.json `current_phase`):
- **v3 single-phase happy path (1-gate):** `bootstrap` → `phase_1_exploration` → `phase_2_planning` → `gate_2_pending` → `phase_4_validation` → `phase_5_execution` → `phase_6_review` → `phase_6_5_full_review` → `phase_7_summary` → `complete` (standalone `gate_1_pending` fires only when `> 6` decisions trigger Scout Synthesis or a `HIGH`-impact decision is `Scout-defaulted`)
- **Multi-phase / conditional-gate path:** `bootstrap` → `phase_1_exploration` → (`gate_1_pending` if triggered) → `phase_2_planning` → `gate_2_pending` → `phase_3_decomposition` → `phase_4_validation` → `gate_3_pending` → `phase_5_execution` → `phase_6_review` → `phase_6_5_full_review` → (loop back to `phase_3_decomposition` → `phase_4_validation` → `gate_3_pending` OR `phase_7_summary`) → `complete`

## Sub-Agent Context Isolation

| Phase | Agent | Context Given |
|-------|-------|--------------|
| 1 (map) | Explorer (1–2, spawned by Master when `>= 100` files or `>= 3` domains) | User request + area to map |
| 1 (Step 1) | Scout (Exploration) | User request + slug + `## Explorer Findings` + LEARNINGS_CONTEXT |
| 1 (Step 3) | Scout (Synthesis) | Exploration findings + locked decisions + slug |
| 2 (research) | Explorer (spawned by Master) | One research area from CONTEXT.md decisions |
| 2 | Architect | CONTEXT.md + handoff + `## Explorer Findings` + LEARNINGS_CONTEXT |
| 3 | Architect | plan.md + CONTEXT.md + phase scope |
| 4 | Validating | Current phase beads + plan + CONTEXT.md |
| 5 | Worker | Single bead + referenced decisions ONLY (from worker-{bead-id}.md) |
| 5 | Swarming | Current phase beads + reservations (parallel mode) |
| 6 | Reviewer seats | Bead id, `CANDIDATE`, `ROUND`, mandate, acceptance criteria, facts, falsifiable questions. Never the Worker's name, an expected verdict or earlier findings (first review) |
| 6 batch / 6.5 | verifier, code-reviewer, security-reviewer, reviewer | `PHASE-REVIEW` label, build commands, CONTEXT.md, plan.md, phase diff |

## Phase-at-a-Time Loop

```
Phase 3 (decompose current phase)
  → Phase 4 (validate current phase)
    → Phase 5 (execute current phase)
      → Phase 6 (review current phase, then [ROUND-CLOSE] <slug> <k> when supervisor.at has round)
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
| Worker fails | Resume via SendMessage, else re-spawn (max 2) then debugging skill, then escalate |
| Master records `CHANGES_REQUESTED` | Resume Worker via SendMessage, else re-spawn (max 2) then debugging skill, then escalate. New `[REVIEW-PLAN]` with `Round + 1` after the rewrite |
| Peer returns `REOPEN_REQUEST`, `DEPENDENCY_REQUEST` or `BLOCKED` | Master decides: fix the premise, spawn the missing owner, or escalate |
| `done()` denied (`DONE-GATE: ...`) | Fix what the reason names (plan, ACCEPT, changed candidate, seat, candidate mismatch); never bypass with `br close` |
| Supervisor report `Status: FAILED` or `TIMEOUT` | Show it at the gate and continue |
| Validation fails 3x | Escalate to user with failing dimensions |
| Spike returns NO | Full stop, approach needs replanning |
| beads_village error | doctor() then retry then report |
| File conflict (parallel) | Swarming resolves: wait, release, or defer |
