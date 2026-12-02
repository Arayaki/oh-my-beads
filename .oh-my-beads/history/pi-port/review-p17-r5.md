# Review: ohmybeads-d4h / P1.7, round 5

Scope: the round-4 missing-`transportNow` P2 and regressions attributable to its fix. The bead's acceptance criteria were read from `.beads/issues.jsonl:34`; this re-review does not reopen the full bead review.

## Prior findings

| Round-4 finding | Status | Evidence |
|---|---|---|
| P2 — falling back to logical `host.now` sends the worker an absolute deadline in the wrong clock domain | **RESOLVED** | `scripts/core/pre-tool-guard.mjs:141–158` computes the logical budget but returns `deny(GUARD.UNAVAILABLE, ...)` for a missing/non-function `transportNow` before building the worker envelope or starting `host.exec`. `scripts/core/pre-tool-guard.mjs:190–200` returns the deny with `dispatched:false`, before calling the tool. The new parent-authored `test/pi/core-enforcer.test.mjs:255–267` removes the clock from an otherwise working host and asserts `deny`, `GUARD.UNAVAILABLE` and zero dispatches. |

## Findings

None. Both factories use shared clock defaults (`scripts/core/host.mjs:89,114–126,149–150,166–181`); `piHost` also binds abortable exec (`scripts/core/host.mjs:188–197`). Repository search found no production caller of `evaluateProtected` or `guardedDispatch` outside the guard module; the child imports only protocol/validation helpers (`scripts/pre-tool-guard-worker.mjs:17`) and constructs a `piHost` (`:35`). The callers in `test/pi/core-enforcer.test.mjs:46–47,65–67` use factory-built hosts; the only intentional removal is the new negative test (`:260`). A future structural caller without a callable `transportNow` is denied by design, not silently translated using its logical clock.

## AC table

| Scoped criterion | Status and evidence |
|---|---|
| Fail closed without crossing clock domains or dispatching | Met. The guard returns before worker startup; the new regression test verifies the public denial and dispatch count (`scripts/core/pre-tool-guard.mjs:141–158,189–200`; `test/pi/core-enforcer.test.mjs:255–267`). |
| Preserve supported dispatch | Met. Real worker allow dispatches once (`test/pi/core-enforcer.test.mjs:243–253`); the valid `done` under an offset logical clock also dispatches once (`:605–624`). |
| Preserve CC shell behavior for this fix | Met. CC calls `handle` and `printOutput` directly, not the protected guard (`scripts/pre-tool-enforcer.mjs:17–30`); `hooks/` has no diff. The exact-output and malformed-input CC regression cases pass (`test/pi/core-enforcer.test.mjs:100–106,119–131`). |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-1","status":"satisfied","evidence":"Verified the parent's narrow change at scripts/core/pre-tool-guard.mjs:146 and the regression test at test/pi/core-enforcer.test.mjs:255–267; this reviewer wrote only the review report."},
    {"id":"criterion-2","status":"satisfied","evidence":"The prior P2 disposition, line-level caller audit, two passing test runs, and clean staged state are recorded here."}
  ],
  "changedFiles": [".oh-my-beads/history/pi-port/review-p17-r5.md"],
  "testsAddedOrUpdated": [],
  "commandsRun": [
    {"command":"node --test test/pi/core-enforcer.test.mjs","result":"passed","summary":"27/27; missing-clock denial, normal and offset-clock dispatch, and CC shell checks passed."},
    {"command":"npm run test:pi","result":"passed","summary":"210/210; no failures, skips or cancellations."},
    {"command":"rg --hidden -l (guard symbol/module reference audit; metadata and dependencies excluded)","result":"passed","summary":"Only the guard, worker helper import, and tests reference the protected APIs/module; no structural production caller is affected."},
    {"command":"git diff --stat HEAD -- hooks/; git diff --cached --quiet","result":"passed","summary":"No hook changes and no staged files."}
  ],
  "validationOutput": ["Focused: tests 27, pass 27, fail 0, exit 0.","Pi suite: tests 210, pass 210, fail 0, exit 0.","New parent-authored test: test/pi/core-enforcer.test.mjs:255–267 passed in both runs."],
  "residualRisks": [],
  "noStagedFiles": true,
  "diffSummary": "Reviewed parent changes in scripts/core/pre-tool-guard.mjs and test/pi/core-enforcer.test.mjs: require a transport clock before protected evaluation and assert zero dispatch on omission.",
  "reviewFindings": [],
  "manualNotes": "No source or test edits were made by this reviewer. The parent reported the revert check; this reviewer ran the fixed tree only. Full npm test was not run per scope."
}
```

REVIEW RESULT: APPROVE P1=0 P2=0 P3=0
