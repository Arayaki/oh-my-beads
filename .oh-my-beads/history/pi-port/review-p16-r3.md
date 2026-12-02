# Round 3 review — ohmybeads-wpq / P1.6

Scope: unstaged PostToolUse shell/core, tracker and review-state changes, and the two new pi test files. C2 is authoritative. The separate plan and tracker-data changes in the working tree are not part of this code verdict.

## Prior findings

| Round 2 item | Round 3 | Evidence |
|---|---|---|
| P1 — child-session binding fails open | **RESOLVED for binding** | `scripts/core/post-tool-verifier.mjs:193-197,227-249` uses explicit peer ID, current generation, nonempty matching child session ID, and rejects a missing or unequal session file when either side supplies one. The tracker now persists both physical fields (`scripts/core/subagent-tracker.mjs:60-78,131-132`); the producer/consumer test verifies a tracker-produced row (`test/pi/core-peer-r3.test.mjs:197-215`). An unverified identity still writes a rejected receipt; see the single finding below. |
| P1 — peer reaches root-capable review handling and workflow-wide health | **PARTIAL** | The selector now routes peers exclusively through the dedicated branch, before root tracking (`scripts/core/post-tool-verifier.mjs:671-676,708-719`). Peer polls, plain messages, and root protocol subjects do not reach review transitions or workflow-wide health (`scripts/core/post-tool-verifier.mjs:521-584`; `test/pi/core-peer-r3.test.mjs:220-260`). Verified reserves and writes carry the child session and generation; a correction write no longer sets `status` (`scripts/review-state.mjs:483-485,494-515`; `test/pi/core-peer-r3.test.mjs:262-313`). The verdict arm of that branch still does not enforce the verified tuple before writing. |
| P2 — missing wrong-session test with the same peer and generation | **PARTIAL** | Both physical mismatch cases and a matching control now exist (`test/pi/core-peer-r3.test.mjs:110-150`), so removing the binding checks breaks the tests. The negatives only assert nonbinding and actually require the C2-forbidden receipt write, rather than checking that the review is unchanged. This is part of the same P1 and is not counted separately. |

## Findings

### P1 — Round-3 peer handler persists receipts from identities it cannot verify

- **Evidence / failing case:** C2 requires an unverifiable caller to write nothing (`.oh-my-beads/history/pi-port/CONTRACTS.md:47`). Workflow selection finds the directory but does not validate the peer's physical tuple (`scripts/core/workflow.mjs:164-189`). The new peer handler gates reserves and writes on `issuerAssignment`, but not verdict messages (`scripts/core/post-tool-verifier.mjs:529-548,577-584`). `recordSeatReceipt` enters `updateReview` even when assignment resolution returns `null` (`scripts/core/post-tool-verifier.mjs:314-330`); `applyReceipt` appends a receipt keyed by the unverified input identity and adds a fact (`scripts/review-state.mjs:630-654`). With a matching peer and generation but a wrong child session, the passing regression explicitly asserts that the receipt was written (`test/pi/core-peer-r3.test.mjs:110-120`); the wrong-file case also writes (`:125-149`). `binds: false` prevents promotion but is not a no-op.
- **Exact fix:** Resolve the assignment once in the dedicated peer handler and return before any peer review update on `null`, including for `[APPROVE]` and `[FINDINGS]`. Pass the verified assignment into receipt recording and populate peer/session/generation from it. A verified sender's malformed or mismatched verdict can still leave a rejected receipt. Update the wrong-session, wrong/missing-file, missing-ID and stale/unassigned peer tests to assert unchanged review bytes (or no review file for an absent bead); retain the matching positive and nonpromotion assertions.

**Post-freeze void: consistent with C2, not a finding.** C2 explicitly authorizes the peer's bead-scoped write digest/candidate void and requires overlapping post-freeze writes to invalidate the candidate (`.oh-my-beads/history/pi-port/CONTRACTS.md:41,47`). The peer supplies `peer: true`; `applyWrite` records the void but does not set `status`, `seats_returned`, or `decision` (`scripts/core/post-tool-verifier.mjs:547-559`; `scripts/review-state.mjs:494-515`). The stored decision remains untouched but is unusable at close (`scripts/review-state.mjs:722-726`). The focused test exercises the post-freeze void (`test/pi/core-results.test.mjs:745-756`).

## Acceptance criteria

| Criterion | Result |
|---|---|
| Core exposes `handle()`; repeated and interleaved warnings | Met. `scripts/core/post-tool-verifier.mjs:655-663`; host purity and call isolation covered at `test/pi/core-results.test.mjs:207-223,293-334`. |
| `npm test` green | Pending parent verification; this seat ran only the focused pi tests (25/25) and `npm run test:pi` (183/183). |
| CC outcomes and output unchanged | `git diff --stat -- hooks/` and the tracked test diff are empty. The CC shell delegates to the core and prints its return (`scripts/post-tool-verifier.mjs:22-35`); focused CC success, failure, clipping and malformed input output checks pass (`test/pi/core-results.test.mjs:225-280`). |
| Drift, partial reserve and handback cases; no delivery promotes | Focused tests cover input/issuer drift, grant cases, missing Counts/digest, wrong peer/generation, invalid/aborted handback and matching validation (`test/pi/core-results.test.mjs:336-637`). Delivery never sets `valid` or `promoted` (`scripts/review-state.mjs:630-655`), but C2's no-write requirement for unverified peers is not met. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-2","status":"satisfied","evidence":"Reviewed C2 and the working-tree code and tests; line-level evidence, failing case, exact fix and validation are in this report. Criterion-1 is blocked by the P1."}
  ],
  "changedFiles": [
    "scripts/post-tool-verifier.mjs", "scripts/core/post-tool-verifier.mjs", "scripts/core/subagent-tracker.mjs", "scripts/review-state.mjs", "test/pi/core-results.test.mjs", "test/pi/core-peer-r3.test.mjs", ".oh-my-beads/history/pi-port/CONTRACTS.md", ".oh-my-beads/history/pi-port/review-p16-r3.md"
  ],
  "testsAddedOrUpdated": ["test/pi/core-results.test.mjs", "test/pi/core-peer-r3.test.mjs"],
  "commandsRun": [
    {"command":"br show ohmybeads-wpq --json","result":"passed","summary":"Read bead acceptance criteria."},
    {"command":"git status --short; git diff; git diff --stat -- hooks/; git diff --cached --name-only; scoped git diff --check","result":"passed","summary":"Reviewed unstaged changes; no hook-config diff, staged paths, or whitespace errors in the scoped tracked diff."},
    {"command":"node --test test/pi/core-results.test.mjs test/pi/core-peer-r3.test.mjs","result":"passed","summary":"25 passed; 0 failed."},
    {"command":"npm run test:pi","result":"passed","summary":"183 passed; 0 failed."}
  ],
  "validationOutput": ["25/25 focused; 183/183 pi; scoped diff check clean; empty hooks/ diff and index."],
  "residualRisks": ["Misbound peer verdicts can still mutate bead review files; current tests explicitly permit this.", "Full npm test is the parent's check and was not run by this reviewer."],
  "noStagedFiles": true,
  "diffSummary": "Extracts a host-driven PostToolUse core, preserves the CC shell, and separates pi peer event bookkeeping from root transitions; the peer verdict arm still misses the no-write identity gate.",
  "reviewFindings": ["P1 blocker: scripts/core/post-tool-verifier.mjs:577-584 and :314-330 — require a verified assignment before any peer receipt write."],
  "manualNotes": "Only this report was written by the reviewer. Review-source file lists exclude unrelated plan and tracker-data edits."
}
```

REVIEW RESULT: FINDINGS P1=1 P2=0 P3=0
