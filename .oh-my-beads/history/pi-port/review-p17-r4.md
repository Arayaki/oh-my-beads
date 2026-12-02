# Review: ohmybeads-d4h / P1.7, round 4

Reviewed the four round-4 files in the uncommitted working tree against the two round-3 findings, the bead (`.beads/issues.jsonl:34`), and C6 (`.oh-my-beads/history/pi-port/CONTRACTS.md:94–100`).

## Prior findings

| Round-3 finding | Status | Evidence |
|---|---|---|
| P2 #1 — worker assumes a nearby injected clock shares its domain | **PARTIAL** | The standard `piHost()` supplies a wall clock independently of logical `now` (`scripts/core/host.mjs:107,121–123,177–196`). The guard sends a translated absolute deadline to the worker but keeps the logical deadline for parent exec and dispatch (`scripts/core/pre-tool-guard.mjs:140–155,196–207`). The worker consumes the absolute value without a proximity test (`scripts/pre-tool-guard-worker.mjs:35–47`). The real-worker offset test succeeds (`test/pi/core-enforcer.test.mjs:591–609`). The optional-field fallback still uses an unverified clock domain and now regresses previously working large offsets; see Findings. |
| P2 #2 — a late dispatch rejection escapes ambiguity classification | **RESOLVED** | Both fulfillment and rejection reach the same post-settlement signal/deadline check (`scripts/core/pre-tool-guard.mjs:198–214`). Late outcomes are `dispatched:true`, `ambiguous:true`, with no receipt or retry; timely rejections still propagate. Abort, expiry, and timely rejection are covered at `test/pi/core-enforcer.test.mjs:612–636`. |

## Findings

**P2 — The missing-`transportNow` fallback reintroduces a clock-domain mismatch and regresses valid structural hosts.** `scripts/core/pre-tool-guard.mjs:114,143–146` requires only `exec` and `now`; when the optional field is absent it uses logical `host.now` to build a timestamp the child now accepts unconditionally (`scripts/pre-tool-guard-worker.mjs:35–47`). Concrete case: use the same valid ACCEPTed `done` as `test/pi/core-enforcer.test.mjs:591–609`, but omit `transportNow` from a structural pi host and set `now: () => Date.now() - 20_000` with the same 3.5 s budget. The worker receives a timestamp roughly 16.5 s in its past and refuses the rehash (`scripts/review-state.mjs:334–338,408–414,729–731`); the outer exec still has time, but the call never dispatches. Round 3 used its relative fallback for an offset this large, so this is a new failing case of P2 #1, counted once. The fallback also calls `host.now` without its receiver, so a method that reads `this` can throw before the exec error handler. **Exact fix:** expose the shared local wall-clock default from `scripts/core/host.mjs` and use it when the optional field is absent; call an explicit override as `host.transportNow()`, not as a detached function. Keep outer exec/dispatch on `host.now()`. Repeat the real-worker accepted-done test with an offset structural host omitting the optional field.

## AC table

| Bead acceptance criterion | Status and evidence |
|---|---|
| Core exports `handle()` | Met. Entry point unchanged by round 4 (`scripts/core/pre-tool-enforcer.mjs:681`); injected authority/effect handling remains at `:700–746`. Purity test at `test/pi/core-enforcer.test.mjs:85–94` passed. |
| CC shell failure/output behavior unchanged | Met for the round-4 change. `transportNow` is an unused function-valued addition on the CC path: `ccHost()` still has `exec:null` (`scripts/core/host.mjs:114–126,152–171`), the CC wrapper calls `handle()` and the same printer, not the guard (`scripts/pre-tool-enforcer.mjs:17–30`, `scripts/helpers.mjs:137–142`), and `hooks/` has no diff (`hooks/hooks.json:43`). Focused CC tests (`test/pi/core-enforcer.test.mjs:100–133`) confirm exact parse-fallback bytes, nonzero failure on null, and shell deny shape. |
| Recorded CC baseline; independent suite | Baseline **758/760** with known `f-fence` r4-verify P1-1 and `npm210` P2-1 inbox environment failures (`.oh-my-beads/history/pi-port/prompts/worker-rules.md:20`). Full `npm test` comparison left to the parent. |
| Cancellable pi process boundary (C6) | Met for standard `piHost()`; partial for a clock-injected structural host lacking the optional field (P2 above). The worker stays strict, and does not detach nested Git (`scripts/pre-tool-guard-worker.mjs:31–49`). |
| Tests, zero receipts on guard failures, CC behavior | Focused **26/26**, pi **209/209**. Worker exception/timeout and nested abort tests assert zero dispatches (`test/pi/core-enforcer.test.mjs:271–300,532–568`); round 3 separately recorded the real inner-policy exception and nested-timeout probes in `review-p17-r3.md`. Round-4 tests cover the standard clock fix and dispatch settlement. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-1","status":"satisfied","evidence":"Reviewed only round-3 P2 closure and regressions from the four round-4 files; wrote only this report."},
    {"id":"criterion-2","status":"satisfied","evidence":"Recorded both dispositions, the fallback regression and exact fix, CC path evidence, and passing independent test counts."}
  ],
  "changedFiles": [".oh-my-beads/history/pi-port/review-p17-r4.md"],
  "testsAddedOrUpdated": ["test/pi/core-enforcer.test.mjs (round-4 candidate; reviewer did not edit tests)"],
  "commandsRun": [
    {"command":"node --test --test-reporter=tap test/pi/core-enforcer.test.mjs","result":"passed","summary":"26/26 including both round-4 cases and CC parity checks; exit 0."},
    {"command":"NODE_OPTIONS=--test-reporter=tap npm run test:pi","result":"passed","summary":"209/209; exit 0."},
    {"command":"git status --short; git diff --stat; git diff -- scripts/core/host.mjs; git diff --check -- hooks/ scripts/core/host.mjs scripts/pre-tool-enforcer.mjs scripts/bash-beads.mjs test/r2-int.test.mjs; git diff --stat -- hooks/; git diff --cached --name-only; git ls-files --others --exclude-standard -- scripts/core test/pi scripts/pre-tool-guard-worker.mjs","result":"passed","summary":"Inspected tracked and untracked candidate files; no tracked whitespace errors, hook changes or staged files."},
    {"command":"git show HEAD:.beads/issues.jsonl | jq -c 'select(.id == \"ohmybeads-d4h\") | {id,title,description,acceptance_criteria}'","result":"passed","summary":"Read the bead without invoking the tracker CLI."}
  ],
  "validationOutput": ["Focused: 26 passed, 0 failed. Pi: 209 passed, 0 failed.", "CC parse fallback, nonzero null failure and shell deny tests passed; no hooks diff."],
  "residualRisks": ["A structural host lacking transportNow can deny a valid done when its logical clock is offset.", "Full CC suite confirmation remains with the parent against the recorded 758/760 baseline."],
  "noStagedFiles": true,
  "diffSummary": "Round-4 candidate updates scripts/core/host.mjs, scripts/core/pre-tool-guard.mjs, scripts/pre-tool-guard-worker.mjs and test/pi/core-enforcer.test.mjs to translate worker deadlines and classify late dispatch rejections. Reviewer added only this report.",
  "reviewFindings": ["P2 scripts/core/pre-tool-guard.mjs:143–146 — missing transportNow falls back to the wrong domain for a valid structural host; this is the remaining P2 #1, not a second count."],
  "manualNotes": "No npm test, source changes or tracker writes by this reviewer. Lease atomicity excluded as instructed. The fallback case is established by inspection of the two clock domains and worker expiry path, not by adding a test."
}
```

REVIEW RESULT: FINDINGS P1=0 P2=1 P3=0
