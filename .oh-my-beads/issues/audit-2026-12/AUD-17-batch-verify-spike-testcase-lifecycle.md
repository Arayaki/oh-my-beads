# AUD-17: Fix Phase 6 Batch Verification failure flow and Phase 4 Spike / TestcaseAuthor / R0 close lifecycles

- **Ticket ID:** `AUD-17`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.17`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `D — Mr.Beads Workflow & Agent Definitions Drift`
- **Labels:** `audit, mr-beads, workflow`
- **Depends On:** `none`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Three bead-closing lifecycles in the Mr.Beads workflow contradict `beads-village@2.x` or leave open beads that hijack Phase 5 execution:
1. **Batch Verification failure tries to `CHANGES_REQUESTED` already-closed beads:** `skills/master/references/phase-6-review.md:58-64` and `skills/reviewer/SKILL.md:149-166,345-348` run `verifier` (`MODE: batch`) **after** all per-bead reviews are `[ACCEPT]`ed and closed via `done(id)`. On failure, they instruct Master to resume the Worker with `CHANGES_REQUESTED` and re-review — **without creating a fix bead** (unlike Phase 6.5 at `phase-6-review.md:78-80`), colliding with an already-closed bead and tripping `AP-2` / `review_voided` (`scripts/review-state.mjs:503-509`).
2. **Phase 4 Spike beads left open at `pri=0` with `Disposition: Engineer`:** `skills/validating/SKILL.md:151-177` creates spike beads at `pri=0`, `desc="Risk: R0\nDisposition: Engineer\n..."` (putting `Risk:`/`Disposition:` at the top instead of the end per `skills/architect/SKILL.md:177`, and marking `Disposition: Engineer` despite Step 2.2 spawning `oh-my-beads:explorer` with `DISPOSITION: Scout`). Step 2.3 (`L172-177`) never closes the spike bead, so Phase 5 `ls(status="ready")` serves it first to a Worker!
3. **`TestcaseAuthor` beads have no closing path:** `skills/master/references/phase-3-decomposition.md:25-26` spawns `architect` (`MODE: testcases`) in Phase 3 to write `.oh-my-beads/plans/testcases-<id>.md`. Architect cannot `claim`/`done`, and neither Phase 3 nor Phase 5 closes that bead — leaving it open for Phase 5 Workers.
4. **Master `claim()` vs `done()` contradiction on `beads-village@2.x`:** `skills/master/SKILL.md:58,282-289,315` and `skills/validating/SKILL.md:409-412` state 2.x only lets the agent that `claim()`ed a bead call `done()`, while forbidding Master from calling `claim()` — leaving R0 spike/duplicate/testcase bead closes contradictory. Additionally, Gate 3 reject (`validating/SKILL.md:364`) and Spike NO "Revise plan" (`L199`) return to Phase 2 without cleaning up Phase 3 beads.

## Scope
### In Scope
- `skills/master/references/phase-6-review.md:58-65`
- `skills/reviewer/SKILL.md:149-168,345-349`
- `skills/validating/SKILL.md:151-205,360-366,409-415`
- `skills/master/references/phase-3-decomposition.md:20-32`
- `skills/master/SKILL.md:55-68,280-292,310-320`

### Out of Scope
- `test-engineer` contract (`AUD-18`)
- `subagent-stop.mjs` `MODE: testcases` code (`AUD-08`)

## Locked Design Decision
On Batch Verification failure (`phase-6-review.md:58-64`, `reviewer/SKILL.md:149-166`), create a P1 fix bead via `add()` and run normal Worker → per-bead review → `done()` (never `CHANGES_REQUESTED` on a closed bead). Create Phase 4 Spike beads with trailing `Risk: R0\nDisposition: Scout` and close them in Step 2.3 via the R0 skip path (`reclaim()` if needed for 2.x ownership → `[REVIEW-PLAN] Seats: none` → `[ACCEPT]` → `done()`). Apply the identical R0 close step to `TestcaseAuthor` beads at the end of Phase 3. Document Phase 3 bead cleanup on Gate 3 reject & Spike NO → Revise plan. Clarify in `master/SKILL.md` & `validating/SKILL.md` that Master never `claim()`s code beads, using `reclaim()` only for Master-closed R0 non-code beads.

## Implementation Plan
1. Update Batch Verification failure in `phase-6-review.md` and `reviewer/SKILL.md`: create a P1 fix bead via `add()` (matching Phase 6.5) and run the normal Worker → per-bead review → `done()` cycle, never `CHANGES_REQUESTED` on an already-closed bead.
2. In `validating/SKILL.md` Step 2: create Spike beads with `Risk: R0` and `Disposition: Scout` at the end of `desc`, and require closing the spike bead in Step 2.3 (after YES or NO) via the R0 skip path (`[REVIEW-PLAN] Seats: none` → `[ACCEPT]` → `done()`). Also document cleanup/closing of Phase 3 beads on Gate 3 reject or Spike NO → Revise plan.
3. In `phase-3-decomposition.md`, add explicit R0 close step for `TestcaseAuthor` beads once `testcases-<id>.md` is written and verified so Phase 5 Workers never claim them.
4. Clarify Master's `beads-village@2.x` ownership rule in `master/SKILL.md` and `validating/SKILL.md`: Master never `claim()`s implementation beads, but for Master-closed R0 beads (spikes, duplicates, `TestcaseAuthor`), document the exact `reclaim()` / R0 close sequence that succeeds under `beads-village@2.1.0`.

## Invariants & Guardrails
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Preserve R0 spike/duplicate doc test:** `test/docs.test.mjs:128-135` checks `skills/master/SKILL.md` for `zero reserved paths`, `[REVIEW-PLAN]`, `Seats: none`, `Reason`, `[ACCEPT]`, `done(`.

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/docs.test.mjs:19,30,103-135`, `test/npm210.test.mjs:111-118`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Batch Verification fails after per-bead `done()` | Master creates P1 fix bead via `add()` (does not reopen/mutate closed bead) |
| Phase 4 Spike returns YES or NO | Spike bead closed via R0 skip path in Step 2.3 before Phase 5 starts |

## Verify Commands
```bash
node test/docs.test.mjs && node test/npm210.test.mjs
npm test
```

## Acceptance Criteria
- [ ] Batch Verification failure creates a P1 fix bead instead of attempting `CHANGES_REQUESTED` on closed beads.
- [ ] Phase 4 Spike beads use `Disposition: Scout` with trailing `Risk: R0` and are explicitly closed in Step 2.3.
- [ ] `TestcaseAuthor` beads have an explicit Phase 3 closing step.
- [ ] Gate 3 reject and Spike NO → Revise plan document Phase 3 bead cleanup.
- [ ] `node test/docs.test.mjs` passes (preserving all `master/SKILL.md` HARD-GATE lines and line cap <= 380).

Risk: R2
Disposition: Engineer
