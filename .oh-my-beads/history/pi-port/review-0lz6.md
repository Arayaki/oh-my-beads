# Review ohmybeads-0lz.6 (round 1)

Prior findings: none (first review).

## Findings

None.

The worker's residual is acceptable and does not break AC 2. `scripts/core/subagent-tracker.mjs:137` writes generation/assignment with no lease, but a correction is a new start (`scripts/core/subagent-tracker.mjs:135-137` filters by agent id and pushes a new row). `issuerAssignment` (`scripts/core/post-tool-verifier.mjs:228-247`) takes the max generation across that peer's rows, so a bump that lands before the lookup yields null and a bump that lands after the lookup is a later row. Neither splits one lookup from its receipt. `handlePi` (`scripts/core/subagent-stop.mjs:754-762`) rewrites the file but only sets `status`/`stopped_at` on the existing row. The receipt path itself holds one lease from the lookup through the write (`scripts/core/post-tool-verifier.mjs:717-719`, assignment passed at `588-591`).

## AC table

| Item | Result | Evidence |
|---|---|---|
| AC 1 kill/race/unknown/zero receipts | met | Pending before the effect, killed coordinator, race refused with zero dispatches: `scripts/core/pre-tool-guard.mjs:222-240`, `scripts/dispatch-journal.mjs:100-104`. Dead owner quarantines, never frees: `scripts/dispatch-journal.mjs:168-179`. Credit only for `completed`/`reconciled-completed`: `199-202`. Reconcile needs source + outcome + `teardown: true`: `155-162`. GUARD_ERROR/rehash/timeout before dispatch return before `beginIntent`: `scripts/core/pre-tool-guard.mjs:205-211`. Tests: `test/pi/guard.test.mjs:113-137, 154-249, 278-300`. |
| AC 2 one lease around lookup and receipt | met | `scripts/core/post-tool-verifier.mjs:533, 550, 588-591, 717-719`. No lease means the callback never runs (`scripts/workflow-lease.mjs:111-127`). |
| No double dispatch or credit after kill/crash/timeout/unknown | met | `owned` requires the same instance (`scripts/dispatch-journal.mjs:116-119`); a live recycled pid is `INTENT_IN_FLIGHT` (`100-101`). Late/rejected/failed settle is ambiguous, no receipt (`scripts/core/pre-tool-guard.mjs:256-272`). |
| Lease only by explicit reclaim | met | Acquire never calls reclaim (`scripts/workflow-lease.mjs:111-120, 136-145`); `reclaimDeadLease` is explicit and refuses a live pid (`92-93`). Invalid pid counts as alive (`35`). |
| No coordinator is byte-identical; CC unchanged | met | `co` undefined skips intent/settle (`219, 246, 256-275`); returns match HEAD `guardedDispatch`. `hooks/` diff empty; no CC caller passes `coordinator`. |
| C1/C3/C6 | met | Receipt binds peer + session + current generation (`228-247`). Root-only commit stays behind the coordinator. `process.pid`/`process.kill` in the new modules are the lease/journal protocol (host clock and env stay injected); CC `withLock` is untouched. |

## Verification

- `node --test test/pi/guard.test.mjs`: 14 pass, 0 fail.
- `npm run test:pi`: 270 pass, 0 fail, 0 skipped.
- `git diff --cached` empty; `git diff --stat -- hooks/` empty. `npm test` not run (parent: 758/760, known fence/npm210 failures).

REVIEW RESULT: APPROVE P1=0 P2=0 P3=0

```acceptance-report
{
  "criteriaSatisfied": [
    {
      "id": "criterion-1",
      "status": "satisfied",
      "evidence": "Candidate is only scripts/workflow-lease.mjs, scripts/dispatch-journal.mjs, scripts/core/pre-tool-guard.mjs, scripts/core/post-tool-verifier.mjs and test/pi/guard.test.mjs. hooks/ diff empty; CC guardedDispatch return shape unchanged when no coordinator is passed."
    },
    {
      "id": "criterion-2",
      "status": "satisfied",
      "evidence": "AC 1 and AC 2 met with file:line evidence. node --test test/pi/guard.test.mjs 14/14; npm run test:pi 270/270 fail 0. Nothing staged."
    }
  ],
  "changedFiles": [
    "scripts/workflow-lease.mjs",
    "scripts/dispatch-journal.mjs",
    "scripts/core/pre-tool-guard.mjs",
    "scripts/core/post-tool-verifier.mjs"
  ],
  "testsAddedOrUpdated": [
    "test/pi/guard.test.mjs"
  ],
  "commandsRun": [
    {
      "command": "node --test test/pi/guard.test.mjs",
      "result": "passed",
      "summary": "14 pass, 0 fail"
    },
    {
      "command": "npm run test:pi",
      "result": "passed",
      "summary": "270 pass, 0 fail, 0 skipped"
    }
  ],
  "validationOutput": [
    "guard.test.mjs: tests 14, pass 14, fail 0",
    "npm run test:pi: tests 270, pass 270, fail 0, skipped 0",
    "git diff --cached empty; git diff --stat hooks/ empty"
  ],
  "residualRisks": [
    "subagent-tracker.mjs:137 writes generation without the lease. A correction pushes a new row and issuerAssignment uses the max generation, so it cannot split one lookup from its receipt. Not an AC 2 break."
  ],
  "noStagedFiles": true,
  "diffSummary": "Adds a non-expiring workflow lease and a durable dispatch journal; guardedDispatch records intent before the effect and quarantines unknown outcomes; the peer receipt lookup and write share one lease.",
  "reviewFindings": [
    "no blockers"
  ],
  "manualNotes": "REVIEW RESULT: APPROVE P1=0 P2=0 P3=0. Tracker lease gap judged acceptable for this bead."
}
```
