# Review: ohmybeads-d4h / P1.7, round 3

Reviewed the seven named working-tree files against `br show ohmybeads-d4h --json`, C6 and both earlier reports. Scope excludes the adapter's lease (`ohmybeads-0lz.6`). Counts below are for new defects only.

## Prior findings

| Round-2 finding | Status | Evidence |
|---|---|---|
| P1 #2 — incomplete guard reply could authorize dispatch | **RESOLVED** | `scripts/core/pre-tool-guard.mjs:84–108` requires a complete PreToolUse output and matching envelope decision; `scripts/pre-tool-guard-worker.mjs:51–52` rejects incomplete core output before printing. The real-parent cases for `{}`, `continue:false`, missing hook object and incomplete ask all assert `GUARD_ERROR` and zero dispatches (`test/pi/core-enforcer.test.mjs:401–439`). |
| P1 #3 — `done` rehash could escape cancellation or restart its deadline | **RESOLVED** for the reported production-clock/POSIX case | `scripts/core/pre-tool-guard.mjs:141–151` transmits and enforces the parent's deadline; `scripts/pre-tool-guard-worker.mjs:31–49` uses it with the normal wall clock and prevents the nested Git from detaching. The real-worker abort test asserts zero dispatch and no live Git (`test/pi/core-enforcer.test.mjs:532–568`); a separate real-worker timeout probe also returned `GUARD_TIMEOUT` with zero dispatch and Git gone. The new clock-domain regression is below. |
| P2 #5 — late successful dispatch exposed an authoritative receipt | **RESOLVED** for the reported fulfillment case | `scripts/core/pre-tool-guard.mjs:190–198` checks before dispatch and returns an ambiguous result without a receipt on late fulfillment. `test/pi/core-enforcer.test.mjs:522–528,572–590` verifies the abort-on-fulfillment and pre-dispatch expiry paths. The rejection case is below. |
| P2 — the guard could commit a proposed review fact after expiry | **RESOLVED** | `scripts/core/pre-tool-guard.mjs:181–198` returns proposals only; no effect commit is in the dispatch path. `test/pi/core-enforcer.test.mjs:509–528` exercises a real proposal, checks unchanged bytes, and calls `applyEffects` explicitly as a test stand-in. CC still performs its immediate effect at `scripts/core/pre-tool-enforcer.mjs:737–745`. |

## Findings

1. **P2 — Clock proximity is not clock-domain identity.** `scripts/pre-tool-guard-worker.mjs:39–43` takes the parent's absolute deadline when its timestamp is within five seconds of the worker's `Date.now()`. With the supported injected parent clock (`scripts/core/host.mjs:107`), `now: () => Date.now() - 3000` and a 1000 ms budget, the worker sees an already-expired deadline. Verified with an otherwise valid ACCEPTed `done`: normal clock allows and dispatches once; the offset clock returns `DONE-GATE: candidate verification unavailable` with zero dispatches. **Fix:** in `scripts/core/pre-tool-guard.mjs:130–151`, translate the remaining logical budget to an absolute deadline using an explicit shared transport clock supplied by the host immediately before `exec`; pass that deadline to the worker for its nested I/O. In `scripts/pre-tool-guard-worker.mjs:39–43`, consume that deadline directly, without guessing clock identity or restarting the budget on worker startup. Keep the parent's dispatch checks on its own clock. Add a real-worker `done` regression with a small clock offset.
2. **P2 — A late rejected dispatch bypasses the new ambiguity check.** `scripts/core/pre-tool-guard.mjs:193–198` checks lateness only if `await dispatch(...)` fulfills. An async callback that has already forwarded a request and then rejects on `AbortSignal` or deadline expiry instead rejects `guardedDispatch` with the raw transport error; the caller gets neither the typed cancellation/timeout nor `dispatched:true, ambiguous:true`. Reproduced both variants with a valid allow reply and a callback that aborts or expires before throwing. C6 (`.oh-my-beads/history/pi-port/CONTRACTS.md:96,100`) requires checking on result and distinguishing possibly executed work. **Fix:** settle dispatch in `try/catch` and classify cancellation/deadline after either outcome. Return the same receipt-free ambiguous result for late rejection as for late fulfillment; preserve timely transport errors and do not retry. Add one test per late rejection variant.

## AC table

| Bead acceptance criterion | Status and evidence |
|---|---|
| Core exports `handle()` | Met. `scripts/core/pre-tool-enforcer.mjs:681,700–746` accepts explicit host and adapter identity, selects state using verified root/peer context, and records strict effects as proposals. Host-injection and role tests are at `test/pi/core-enforcer.test.mjs:85–98,139–209,376–398`. |
| CC core error fails closed the same way | Met for reviewed cases. `scripts/pre-tool-enforcer.mjs:22–30` preserves parse fallback, single JSON print, and uncaught error propagation; `hooks/hooks.json:43` still blocks shell/beads failures and `hooks/` has no diff. Ten HEAD comparisons matched stdout bytes, signal and exit status. `test/r2-int.test.mjs:113–124` changes fixture copying only, not its crash assertions. |
| Record baseline; unchanged CC test expectations | Baseline recorded: **758/760**, with known `f-fence` r4-verify P1-1 and `npm210` P2-1 inbox environment failures (`.oh-my-beads/history/pi-port/prompts/worker-rules.md:20`). Current full-suite confirmation belongs to the parent. |
| Pi uses the cancellable process boundary | Met for the normal host clock: `scripts/core/pre-tool-guard.mjs:141–168` runs the strict worker through abortable exec and validates its output. The two new corner cases above affect deadline and settlement semantics. |
| Focused tests, full-suite verification, zero receipts on error or timeout | Focused **24/24** and pi **207/207**. Real inner policy throw returned `GUARD_ERROR` with zero dispatches; real nested rehash timeout returned `GUARD_TIMEOUT` with zero dispatches. `test/pi/core-enforcer.test.mjs:214–230,271–300,532–568` covers strict-vs-CC catch behavior, worker crash, timeout and nested abort. Full `npm test` not run by this seat. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-1","status":"satisfied","evidence":"Reviewed all seven assigned files, classified the four open round-2 items, and wrote only the round-3 report; no implementation changes were made by this reviewer."},
    {"id":"criterion-2","status":"satisfied","evidence":"Prior-finding dispositions, the AC table, concrete reproductions and exact proposed fixes are recorded above; full CC baseline verification is explicitly pending the parent's run."}
  ],
  "changedFiles": [".oh-my-beads/history/pi-port/review-p17-r3.md"],
  "testsAddedOrUpdated": [],
  "commandsRun": [
    {"command":"br show ohmybeads-d4h --json","result":"passed","summary":"Loaded bead AC and C6 reference."},
    {"command":"git diff --stat -- hooks/; git diff --cached --name-only; git diff --check -- hooks/ scripts/bash-beads.mjs scripts/pre-tool-enforcer.mjs test/r2-int.test.mjs","result":"passed","summary":"No hook, staged or whitespace differences in the relevant checks."},
    {"command":"node --test test/pi/core-enforcer.test.mjs","result":"passed","summary":"24/24."},
    {"command":"npm run test:pi","result":"passed","summary":"207/207."},
    {"command":"node --input-type=module (inline HEAD-vs-working-tree CC comparison)","result":"passed","summary":"10/10 identical exit status, signal and stdout bytes."},
    {"command":"node --input-type=module (inline real-worker strict-error, clock-offset and nested-timeout probes)","result":"reproduced","summary":"Policy exception and timeout failed closed; nested Git was gone at timeout return. Date.now()-3000 denied a healthy ACCEPTed done under a 1 s budget."},
    {"command":"node --input-type=module (inline dispatch cancellation/deadline rejection probe)","result":"reproduced","summary":"Both late rejections escape instead of producing an ambiguous guard outcome."}
  ],
  "validationOutput": ["Focused: 24 passed; pi: 207 passed.","CC parity: 10/10 sampled outputs match HEAD byte-for-byte; no hooks changed.","Real strict error and real nested timeout produced zero dispatches."],
  "residualRisks": ["Parent full npm test comparison to the recorded 758/760 CC baseline remains pending.","The adapter owns committing proposals under the lease in ohmybeads-0lz.6; not reviewed here."],
  "noStagedFiles": true,
  "diffSummary": "The reviewed working tree extracts PreToolUse from its CC shell and hardens the pi worker reply, nested cancellation, dispatch settlement and effect proposals.",
  "reviewFindings": ["P2 scripts/pre-tool-guard-worker.mjs:39–43 — a nearby injected clock is incorrectly assumed to share the worker's clock domain.","P2 scripts/core/pre-tool-guard.mjs:193–198 — late rejected dispatches bypass ambiguity classification."],
  "manualNotes": "Counts include only new findings. No source, test, plan or tracker edits by this reviewer. Full npm test left to the parent."
}
```

REVIEW RESULT: FINDINGS P1=0 P2=2 P3=0
