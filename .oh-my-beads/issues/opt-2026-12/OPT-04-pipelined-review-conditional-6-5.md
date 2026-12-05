# OPT-04: Pipelined Swarming Review + Conditional Phase 6.5

- **Ticket ID:** `OPT-04`
- **Bead ID:** `ohmybeads-opt-2026-12-omb-flow-uu8.4`
- **Priority:** `P1`
- **Type:** `feature`
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 4)
- **Labels:** `optimization, mr-beads, slp`
- **Depends On:** `AUD-16`, `AUD-19`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Swarming currently batches per-bead reviews behind Worker waves (increasing critical-path latency), and Phase 6.5 unconditionally spawns 3 specialist seats (`code-reviewer`, `security-reviewer`, `reviewer` `learnings`) even when every bead in the phase is `R0`/`R1` and already passed per-bead review + Batch Verifier.

## Scope
### In Scope
- modify: `skills/swarming/SKILL.md` (pipelined `[DONE]` → immediate `[REVIEW-PLAN]` + background review seat)
- modify: `skills/master/references/phase-6-review.md` (conditional Phase 6.5 matrix + `[ROUND-REVIEW]` with `Seats: none`, `Mode: skipped-r0-r1`, `Reason:`)
- modify: `skills/reviewer/SKILL.md` (align Step 4 with conditional Phase 6.5 & cross-bead integration focus)
- modify: `scripts/core/post-tool-verifier.mjs:436` (record `mode: bodyField(body, "Mode") || ""` on `[ROUND-REVIEW]` so Supervisor facts capture `skipped-r0-r1`)

### Out of Scope
- `scripts/state-tools/state-bridge.cjs:187-192` (already accepts `cur.review` with no change needed)
- `code-reviewer.md` forged-verdict fix (`AUD-16`) and Batch Verification P1 fix bead (`AUD-17`)

## Locked Design Decision
1. **Pipelined Per-Bead Review in Swarming:** As soon as ANY Worker sends `[DONE] <id>` and releases locks, Master immediately freezes the candidate (`[REVIEW-PLAN] <id>`) and spawns its review seat(s) (`run_in_background=true`) while sibling Workers continue implementing independent beads. `[ACCEPT]` + `done()` occur per-bead as each review completes, unlocking dependent beads immediately.
2. **Conditional Phase 6.5:**
   - **Skip Phase 6.5 specialist spawns** when ALL beads in the phase are `Risk: R0` or `Risk: R1` AND `< 4` beads share interfaces AND all passed per-bead review + Batch Verifier. Master MUST send `[ROUND-REVIEW] <slug> <k>` with `Seats: none`, `Mode: skipped-r0-r1`, and a non-empty `Reason:` so `state-bridge.cjs:187-192` and Supervisor facts stay complete.
   - **Run Phase 6.5** whenever `>= 1` bead is `R2`/`R3` OR `>= 4` beads touch shared interfaces (or after a Batch Verifier failure). Scope `code-reviewer` strictly to cross-bead integration and shared contracts (`sonnet` on `R2`; `opus` only when `>= 1` `R3` bead is present).

## Implementation Plan
1. Update `skills/swarming/SKILL.md` to pipeline `[DONE] <id>` → immediate `[REVIEW-PLAN] <id>` + background review seat spawn + per-bead `[ACCEPT]` + `done()`.
2. Update `skills/master/references/phase-6-review.md` and `skills/reviewer/SKILL.md` Step 4 with the Conditional Phase 6.5 trigger matrix and `[ROUND-REVIEW]` `Seats: none` / `Mode: skipped-r0-r1` / `Reason:` format.
3. In `scripts/core/post-tool-verifier.mjs:436`, also capture `mode: bodyField(body, "Mode") || ""` when recording `[ROUND-REVIEW]` into `hook-health.json`.

## Invariants & Guardrails
- **Host purity (`scripts/core/post-tool-verifier.mjs`):** Never read `process.env`, `Date.now()`, `process.cwd()`, or `os.homedir()` directly.
- **SLP `done()` gate untouched:** Every bead still passes per-bead review + `[ACCEPT]` before `done()`, and Batch Verifier still runs every phase.
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** Keep `inbox(thread="<id>", all=true)` everywhere.

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/docs.test.mjs`, `test/guard.test.mjs`, `test/npm210.test.mjs`, `test/pi/core-results.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `[ROUND-REVIEW] slug 1` with `Seats: none\nMode: skipped-r0-r1\nReason: all R0/R1 passed batch` | `post-tool-verifier.mjs` records `seats: "none"`, `mode: "skipped-r0-r1"`, `reason`; `state-bridge.cjs write --phase complete` emits zero warning |
| Phase with 2 `R1` beads passing per-bead + Batch Verifier | Phase 6.5 `code-reviewer` skipped cleanly with recorded `[ROUND-REVIEW]` |
| Phase with 1 `R2` or `R3` bead | Phase 6.5 runs cross-bead integration review (`sonnet` for R2, `opus` for R3) |

## Verify Commands
```bash
node test/docs.test.mjs && node test/guard.test.mjs && node test/npm210.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `skills/swarming/SKILL.md` pipelines per-bead review immediately upon each `[DONE] <id>` without blocking on sibling Workers.
- [ ] Phase 6.5 is conditional on `R2`/`R3` or `>= 4` cross-module beads (or Batch Verifier failure), and emits `[ROUND-REVIEW]` with `Seats: none`, `Mode: skipped-r0-r1`, `Reason:` when skipped.
- [ ] `scripts/core/post-tool-verifier.mjs:436` records `mode` on `[ROUND-REVIEW]` entries.
- [ ] `node test/docs.test.mjs`, `node test/guard.test.mjs`, `npm test`, and `npm run test:pi` pass.

Risk: R2
Disposition: Engineer
