# OPT-03: Mr.Beads Full — Discovery Reuse, Master-Written Synthesis & Streamlined Validation

- **Ticket ID:** `OPT-03`
- **Bead ID:** `ohmybeads-opt-2026-12-omb-flow-uu8.3`
- **Priority:** `P1`
- **Type:** `feature`
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 3)
- **Labels:** `optimization, mr-beads, workflow`
- **Depends On:** `AUD-17`, `AUD-20`, `AUD-22`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Mr.Beads Full currently scans the codebase twice (Phase 1 `explorer(map)` + Phase 2 `explorer(research)`), spends a second `opus/high` `scout` spawn solely to format `CONTEXT.md` from Q&A answers Master already holds, and runs redundant `plan-checker` in Phase 4 right after Gate 2 approval on small bead sets.

## Scope
### In Scope
- modify: `skills/master/references/phase-1-requirements.md` (persist `research.md`; Master writes `CONTEXT.md` directly for `<= 6` decisions)
- modify: `skills/master/references/phase-2-planning.md` (pass `research.md`; spawn `explorer(research)` only for genuine gaps)
- modify: `skills/master/references/phase-4-validation.md`, `skills/validating/SKILL.md` (skip `plan-checker` on `< 5` beads with 0 Gate 2 revisions; run `bead-reviewer` in parallel with `graph()`/`bv_insights()`)
- modify: `skills/master/SKILL.md:184-185,344` (in-place 0-net-line wording sync reflecting Master-written `CONTEXT.md` for `<= 6` decisions / Scout fallback for `> 6`)

### Out of Scope
- Mr.Beads Lite 1-gate path (`OPT-02`)
- Pipelined Swarming & Conditional Phase 6.5 (`OPT-04`)

## Locked Design Decision
1. **Discovery Reuse:** Master persists Phase 1 `explorer(map)` + Scout findings into `.oh-my-beads/plans/research.md`. In Phase 2, Master passes `research.md` to `architect` (`MODE: planning`) and spawns `explorer(research)` ONLY for explicit unanswered gaps (0–2 Explorers instead of mandatory 2–4).
2. **Master-Written Synthesis (`<= 6` decisions):** After Phase 1 Q&A completes with `<= 6` locked decisions, Master writes `.oh-my-beads/history/<slug>/CONTEXT.md` directly via `Write` (permitted under `<cwd>/.oh-my-beads/`), saving 1 full `scout` Synthesis session. Retain `scout` (`MODE: synthesis`, `model="sonnet"`) ONLY when Q&A produced `> 6` decisions.
3. **Streamlined Phase 4 Validation:** When the plan passed Gate 2 with `0` revision cycles AND Phase 3 produced `< 5` beads, skip redundant `plan-checker` and run a single-pass `bead-reviewer` (enforcing P1 Patterns 1–8) in parallel with `graph()` + `bv_insights()`. Keep full `plan-checker` + `bead-reviewer` for `>= 5` beads or revised plans.

## Implementation Plan
1. Update `skills/master/references/phase-1-requirements.md` to write `.oh-my-beads/plans/research.md` after Exploration and have Master write `CONTEXT.md` directly for `<= 6` decisions (delegating to `scout` `sonnet` only for `> 6`).
2. Update `skills/master/references/phase-2-planning.md` to feed `research.md` into Architect and make Phase 2 `explorer(research)` gap-driven (0–2 spawns).
3. Update `skills/master/references/phase-4-validation.md` and `skills/validating/SKILL.md` to skip `plan-checker` on `< 5` beads with 0 Gate 2 revisions and run `bead-reviewer` in parallel with `graph()`/`bv_insights()`.
4. Apply 0-net-line wording sync in `skills/master/SKILL.md:184-185,344`.

## Invariants & Guardrails
- **Docs lint (`test/docs.test.mjs`):** `skills/master/SKILL.md` MUST stay `<= 380` lines and retain all 9 exact `<HARD-GATE>` substrings (`NEVER research the codebase yourself`, etc.).
- **Master read-only source rule:** Master still NEVER calls `Read`/`Glob`/`Grep` on source code — it only persists `explorer` output into `.oh-my-beads/plans/research.md` and writes `CONTEXT.md` from user Q&A.

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/docs.test.mjs` (12/12), `test/e2e-fix.test.mjs` (B5, B6).

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Phase 1 Q&A with 4 locked decisions | Master writes `CONTEXT.md` directly (`0` Synthesis Scout spawn) + persists `research.md` |
| Phase 1 Q&A with 8 locked decisions | Master spawns `scout` (`MODE: synthesis`, `model="sonnet"`) |
| Phase 4 with 3 beads and 0 Gate 2 revisions | Skips `plan-checker`; runs `bead-reviewer` in parallel with `graph()`/`bv_insights()` |
| `node test/docs.test.mjs` | `12/12 PASSED`, `master/SKILL.md <= 380` lines |

## Verify Commands
```bash
node test/docs.test.mjs && node test/e2e-fix.test.mjs
npm test
```

## Acceptance Criteria
- [ ] Phase 1 persists `.oh-my-beads/plans/research.md` and Phase 2 reuses it with gap-only `explorer(research)` spawns.
- [ ] Master writes `CONTEXT.md` directly for `<= 6` decisions (Scout Synthesis `sonnet` fallback for `> 6`), synced with `skills/master/SKILL.md:184-185,344`.
- [ ] Phase 4 skips redundant `plan-checker` on `< 5` beads with 0 Gate 2 revisions and runs `bead-reviewer` in parallel with `graph()`/`bv_insights()`.
- [ ] `node test/docs.test.mjs` and `node test/e2e-fix.test.mjs` pass.

Risk: R1
Disposition: Engineer
