# AUD-06: Fix fail-open parseCounts() (P1=0), blank Seats: R0 skip, verdict check & round-bump bypass

- **Ticket ID:** `AUD-06`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.6`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `B — SLP Review-State & Handback Integrity`
- **Labels:** `audit, slp, review-state`
- **Depends On:** `none`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Four concrete enforcement holes in `scripts/core/post-tool-verifier.mjs` and `scripts/review-state.mjs` allow beads with P1 findings or malformed plans to pass `[ACCEPT]` and `done()`:
1. **Fail-open `parseCounts()` on CC (`scripts/core/post-tool-verifier.mjs:163-166`):** Returns `{ p1: 0, p2: 0, p3: 0 }` on ANY regex mismatch (missing `Counts:`, comma-separated `P1=2, P2=0, P3=0`, lowercase `p1=2 p2=0 p3=0`, or `P1=1` without `P2`/`P3`). Because `allSeatsClean()` (`scripts/review-state.mjs:660`) and `evaluateDoneGate()` (`L754`) check only `p1 === 0` (never `verdict === "APPROVE"`), a `[FINDINGS]` message with real P1s and slightly different formatting silently becomes `p1: 0` and passes `done()`.
2. **Blank/missing `Seats:` becomes silent R0 skip (`scripts/review-state.mjs:446-456`):** `parsePlanSeats("")` / `parsePlanSeats(null)` produces `tokens.length === 0` and returns `{ seats: [], dropped: [] }` — identical to `Seats: none`. Also `Seats: none, reviewer, bogus` returns `{ seats: [] }` because `tokens[0] === "none"` exits early without checking trailing tokens.
3. **Round-bump override bypass (`scripts/review-state.mjs:526`):** After seats return `P1 > 0` (`status === "reviewed"`), Master can send `[REVIEW-PLAN]` with `Round: n+1`, `Seats: none`, `Reason: x` without `[CHANGES_REQUESTED]`, wiping `seats_returned` and `review_voided`, then `[ACCEPT]` + `done()` succeeds.
4. **Misleading empty-Reason error & CC/pi `Candidate:` mismatch:** `Seats: none` with blank `Reason:` passes `applyPlan` and `applyAccept` then fails `done()` with `"DONE-GATE: seat none missing or P1>0"` (`review-state.mjs:757-758`). On CC, `applyVerdict` accepts `Candidate: unreported` (`L570-573`) and reads only `Candidate:` (`post-tool-verifier.mjs:497`), whereas pi rejects `"unreported"` (`L604`) and also reads `Digest:` (`L321`).

## Scope
### In Scope
- `scripts/core/post-tool-verifier.mjs:163-176,490-510` (`parseCounts`, verdict ingestion)
- `scripts/review-state.mjs:446-456,520-585,655-670,745-765` (`parsePlanSeats`, `applyPlan`, `applyVerdict`, `allSeatsClean`, `evaluateDoneGate`)
- Unit tests in `test/guard.test.mjs` and `test/r2-int.test.mjs`

### Out of Scope
- Glob reservations and `reserve()` tracking (`AUD-07`)
- Reviewer `agent_id` ↔ bead binding (`AUD-09`)

## Locked Design Decision
Replace fail-open `parseCounts()` with strict parsing accepting optional commas/case (`P1=2, P2=0, P3=0` → `{p1:2,p2:0,p3:0}`), returning `null` on missing/unparseable (and rejecting the verdict in `applyVerdict()` with fact `malformed-counts` instead of defaulting to `p1: 0`). Require `v.verdict === "APPROVE" && v.p1 === 0` in `allSeatsClean()` and `evaluateDoneGate()`. Reject empty/blank `Seats:` (`seats: null`) and non-comment trailing tokens after `none` in `parsePlanSeats()`. Reject round-bump `[REVIEW-PLAN]` after `P1 > 0` (`status === "reviewed" && !allSeatsClean(rec)`) unless `[CHANGES_REQUESTED]` was recorded. Return explicit `"DONE-GATE: R0 skip (Seats: none) requires non-empty Reason"` when `seats.length === 0 && !reason`. Support `Digest:` alias in CC `post-tool-verifier.mjs:497` matching pi `L321`.

## Implementation Plan
1. Replace fail-open `parseCounts()` with strict parsing (accepting optional commas/case-insensitivity like `P1=2, P2=0, P3=0` cleanly, returning `null` when missing/unparseable) and reject verdicts with `counts === null` instead of defaulting to `{ p1: 0, p2: 0, p3: 0 }`.
2. Require `v.verdict === "APPROVE" && v.p1 === 0` in `allSeatsClean()` and `evaluateDoneGate()` (so `[FINDINGS]` can never pass `done()` even if `p1 === 0` or misformatted).
3. In `parsePlanSeats()`: return `{ seats: null, dropped: ["<empty>"] }` when `tokens.length === 0`, and reject non-comment trailing tokens after `none`.
4. In `applyPlan()`: reject a round bump after `P1 > 0` (`status === "reviewed"` with `!allSeatsClean(rec)`) unless `[CHANGES_REQUESTED]` was recorded first.
5. Return an explicit `"DONE-GATE: R0 skip (Seats: none) requires a non-empty Reason"` error when `rec.seats.length === 0 && !rec.reason`.
6. Align `Candidate:` / `Digest:` parsing and document/handle `unreported` consistently across CC and pi.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Preserve valid R0 skips:** `Seats: none (R0 skip)` with non-empty `Reason:` MUST still freeze and pass `done()` (`test/guard.test.mjs:1075,1368`).

## Impacted Tests & Fixtures
- **Update intentionally:** None expected (only malformed/bypass cases are rejected).
- **Must stay green:** `test/guard.test.mjs:224-232,1075,1368`, `test/r2-int.test.mjs`, `test/supervisor.test.mjs:394`, `test/pi/core-results.test.mjs`, `test/pi/review-r2.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `[FINDINGS] bd-1` with `Counts: P1=2, P2=0, P3=0` | Parsed as `p1: 2` (blocks `done()`) |
| `[FINDINGS] bd-1` with missing `Counts:` or `Counts: bad` | Rejected (`malformed-counts`); never defaults to `p1: 0` |
| `[FINDINGS] bd-1` with `Counts: P1=0 P2=1 P3=0` | `allSeatsClean()` returns `false` (`verdict !== "APPROVE"`) |
| `[REVIEW-PLAN] bd-1` with `Seats: ` (blank) or `Seats: none, reviewer` | Rejected (`seats: null`) |
| `[REVIEW-PLAN]` Round 2 `Seats: none` immediately after Round 1 `P1=1` (no `[CHANGES_REQUESTED]`) | Rejected |
| `Seats: none` with blank `Reason:` → `done()` | Denied with explicit missing-`Reason` message |

## Verify Commands
```bash
node test/guard.test.mjs && node test/r2-int.test.mjs && node --test test/pi/review-r2.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `[FINDINGS]` with `Counts: P1=2, P2=0, P3=0` or missing `Counts:` is never treated as `p1: 0` and blocks `done()`.
- [ ] `[FINDINGS]` with `Counts: P1=0 P2=1 P3=0` does NOT satisfy `allSeatsClean()` unless `verdict === "APPROVE"`.
- [ ] `[REVIEW-PLAN]` with missing/blank `Seats:` or `Seats: none, reviewer` is rejected.
- [ ] Bumping `Round + 1` with `Seats: none` after `P1 > 0` without `[CHANGES_REQUESTED]` is rejected.
- [ ] `Seats: none` with blank `Reason:` returns a clear missing-Reason denial.
- [ ] `npm test` and `npm run test:pi` pass.

Risk: R3
Disposition: Engineer
