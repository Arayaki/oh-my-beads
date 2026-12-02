# Round 4 review — ohmybeads-wpq / P1.6

Scope: round-3 P1 and round-4 deltas in the unstaged PostToolUse code and two pi tests. C2 is authoritative. Unrelated plan and bead-data changes are excluded.

## Prior findings

| Round 3 finding | Round 4 status | Evidence |
|---|---|---|
| P1 — a peer verdict with no verified assignment writes a rejected receipt and fact | **PARTIAL (P1)** | The check at `scripts/core/post-tool-verifier.mjs:583-587` now skips peers whose assignment is null on the first lookup. The wrong/missing physical-session and stale/unassigned-peer tests assert zero receipts and facts (`test/pi/core-peer-r3.test.mjs:108-193`, `test/pi/core-results.test.mjs:412-480`). The write still uses a second, independently resolved assignment, which can be null after the new check. |

## Findings

### P1 — residual: the assignment checked is not the assignment used to write

- **Evidence / failing case:** `scripts/core/post-tool-verifier.mjs:585` checks the tracking row and discards it. `recordSeatReceipt` enters `updateReview` and resolves it again inside the callback (`scripts/core/post-tool-verifier.mjs:314-330`). `updateReview` may wait for its bead lock before calling back (`scripts/review-state.mjs:104-114,125-130`), while SubagentStart independently replaces `subagent-tracking.json` (`scripts/core/subagent-tracker.mjs:115,122,131-137`). If a generation-2 verdict passes the outer check and a generation-3 correction is registered during that interval, the inner lookup returns null (`scripts/core/post-tool-verifier.mjs:236-248`), but `applyReceipt` still appends an `unknown-peer` receipt and fact (`scripts/review-state.mjs:604,648-654`). That is the same C2 no-write violation (`.oh-my-beads/history/pi-port/CONTRACTS.md:47`), now limited to a changing assignment. It does not promote a verdict.
- **Exact fix:** Resolve the assignment once **inside the workflow lease** and pass that verified `{peer, session, generation, role}` into `recordSeatReceipt`; remove its peer-path lookup. Hold the lease through the review write and serialize assignment changes under it, so a correction cannot invalidate the assignment between verification and commit. On null, return before starting the review update. Add a regression that orders a correction before the old verdict's definitive verification and compares the full review file before and after; retain the matching provisional-receipt control.

No independent new regression found in the round-4 delta. The P1 above is counted once as a residual of round 3.

## AC table

| Bead criterion | Result |
|---|---|
| Core exposes `handle()` | Met (`scripts/core/post-tool-verifier.mjs:658`); host purity and call-local warnings pass (`test/pi/core-results.test.mjs:214-229,300-341`). |
| `npm test` green | Pending parent verification; not run by this seat. Focused pi tests 25/25; pi suite 183/183. |
| CC outcomes and test output unchanged | No `hooks/` or tracked-test diff; focused CC parity passes (`scripts/post-tool-verifier.mjs:22-35`, `test/pi/core-results.test.mjs:232-287`). |
| Warning isolation, permit drift, partial reserve, handback cases and no promotion on delivery | Focused checks pass (`test/pi/core-results.test.mjs:300-641`). `valid` and `promoted` stay false in PostToolUse (`scripts/review-state.mjs:630-654`). Static unverified-caller cases now write nothing; the concurrent assignment case remains open. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-2","status":"satisfied","evidence":"C2 and the round-4 delta reviewed; the residual has a cited failing interleaving, an exact fix, and focused and full pi test results. Criterion-1 remains blocked."}
  ],
  "changedFiles": ["scripts/post-tool-verifier.mjs","scripts/core/post-tool-verifier.mjs","scripts/core/subagent-tracker.mjs","scripts/review-state.mjs","test/pi/core-results.test.mjs","test/pi/core-peer-r3.test.mjs",".oh-my-beads/history/pi-port/CONTRACTS.md",".oh-my-beads/history/pi-port/review-p16-r4.md"],
  "testsAddedOrUpdated": ["test/pi/core-results.test.mjs","test/pi/core-peer-r3.test.mjs"],
  "commandsRun": [
    {"command":"br show ohmybeads-wpq --json","result":"passed","summary":"Read the bead's acceptance criteria."},
    {"command":"git diff; git diff --stat -- hooks/; git diff --cached --name-only; scoped git diff --check","result":"passed","summary":"Reviewed the unstaged code and contract; no hook-config diff, staged paths, or scoped tracked whitespace errors."},
    {"command":"node --test test/pi/core-results.test.mjs test/pi/core-peer-r3.test.mjs","result":"passed","summary":"25 passed, 0 failed."},
    {"command":"npm run test:pi","result":"passed","summary":"183 passed, 0 failed."}
  ],
  "validationOutput": ["25/25 focused; 183/183 pi; hooks/ diff and index empty."],
  "residualRisks": ["A peer verdict can still write a rejected receipt and fact if the parent advances its generation between the two assignment lookups.","Full npm test was deferred to the parent as requested."],
  "noStagedFiles": true,
  "diffSummary": "Round 4 adds an early peer-verdict identity guard and no-receipt/no-fact assertions. The receipt path still performs a separate assignment lookup at write time.",
  "reviewFindings": ["P1 blocker: scripts/core/post-tool-verifier.mjs:585 and :318-327 — a single verified assignment must carry through the leased receipt update."],
  "manualNotes": "Only this report was written by the reviewer. The file list covers the review candidate and report, not unrelated working-tree changes."
}
```

REVIEW RESULT: FINDINGS P1=1 P2=0 P3=0
