# Round 5 review — ohmybeads-wpq / P1.6

Scope: the round-4 P1 (duplicate assignment lookup in a peer receipt) and regressions from its fix only. Resolved findings were not reopened.

## Prior findings

| Round 4 finding | Round 5 status | Evidence |
|---|---|---|
| P1 — the assignment checked by the peer path was not the assignment used to write | **RESOLVED here; lease residual owned by `ohmybeads-0lz.6`** | `scripts/core/post-tool-verifier.mjs:587-590` resolves once, returns on null before any review update, and passes the verified object. The helper reuses it at `:314-330`; its lazy fallback is retained for the pi root caller at `:486-491`. CC still uses `applyVerdict` at `:493-497`. |

## Findings

None. The pre-lease timing gap remains: assignment advancement after the lookup but before the bead-file commit (`scripts/core/post-tool-verifier.mjs:587-590`, `scripts/review-state.mjs:104-114,125-132`) can let a stale delivery write a receipt that binds to the **old** snapshot. In the former two-read gap the stale delivery could write a rejected receipt and fact; round 5 changes the provisional classification in that window, not the attempt's authority. The receipt keeps its original generation and remains `valid: false`, `promoted: false` (`scripts/review-state.mjs:630-654`). No current production code consumes `binds` as credit; the only use outside the constructor is the delivery-status output (`scripts/core/post-tool-verifier.mjs:334-336`). C2/C6 require parent validation against the exact current attempt (`.oh-my-beads/history/pi-port/CONTRACTS.md:45,102`). This does not create a new authority path or another blocker for wpq.

`br show ohmybeads-0lz.6 --json` confirms the open follow-up explicitly requires holding the workflow lease from this single `issuerAssignment` lookup through the receipt/fact write (`.beads/issues.jsonl:8`). That covers the remaining gap: serialize assignment advancement and receipt commit under the same lease; when advancement wins, the old event must return before any review mutation. The bead-file lock is not that lease.

## AC table

| Criterion | Result |
|---|---|
| criterion-1 — fix without widening scope | Met. One lookup supplies the peer receipt; an absent match still returns before `updateReview`. The pi root fallback and CC branch are unchanged (`scripts/core/post-tool-verifier.mjs:314-330,486-497,581-590`). No `hooks/` diff; CC shell-output parity passed (`test/pi/core-results.test.mjs:232`). |
| criterion-2 — evidence sufficient for independent review | Met. Focused 25/25 and pi 183/183; static stale/unassigned deliveries assert no receipt/fact and a current delivery binds provisionally (`test/pi/core-results.test.mjs:412-480`; physical-session tests in `test/pi/core-peer-r3.test.mjs:108-193`). No staged files. |
| Bead-wide `npm test` | Deferred to the parent as instructed; not run in this seat. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-1","status":"satisfied","evidence":"scripts/core/post-tool-verifier.mjs:314-330,486-497,587-590: one verified peer assignment is reused, and root/CC behavior is unchanged. The lease residual has an exact follow-up acceptance item."},
    {"id":"criterion-2","status":"satisfied","evidence":"Cited call paths and follow-up ownership, focused 25/25 and pi 183/183; hooks diff and index empty."}
  ],
  "changedFiles": ["scripts/core/post-tool-verifier.mjs", ".oh-my-beads/history/pi-port/review-p16-r5.md"],
  "testsAddedOrUpdated": [],
  "commandsRun": [
    {"command":"br show ohmybeads-wpq --json; br show ohmybeads-0lz.6 --json","result":"passed","summary":"Verified bead criteria and exact lease follow-up ownership."},
    {"command":"git diff --stat -- hooks/; git diff --cached --name-only","result":"passed","summary":"No hooks config changes or staged paths."},
    {"command":"node --test test/pi/core-results.test.mjs test/pi/core-peer-r3.test.mjs","result":"passed","summary":"25 passed, 0 failed."},
    {"command":"npm run test:pi","result":"passed","summary":"183 passed, 0 failed."}
  ],
  "validationOutput": ["Focused: 25 passed, 0 failed; pi suite: 183 passed, 0 failed; no hooks/ diff or staged paths."],
  "residualRisks": ["Assignment advancement can still interleave with a provisional receipt commit until ohmybeads-0lz.6 supplies shared workflow-lease serialization."],
  "noStagedFiles": true,
  "diffSummary": "Round 5 passes a single verified peer assignment to the receipt writer while preserving the root fallback.",
  "reviewFindings": [],
  "manualNotes": "Only this report was written by the reviewer. No round-5 test edits; existing focused files were run. Full npm test is the parent's check."
}
```

REVIEW RESULT: APPROVE P1=0 P2=0 P3=0
