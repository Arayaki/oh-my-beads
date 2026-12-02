# Review: ohmybeads-d4h / P1.7, round 2

Reviewed the seven requested files against the bead (`.beads/issues.jsonl:34`), C6, and `review-p17.md`. Counts include findings that remain from round 1 and the one new finding below. Lease atomicity and durable dispatch reconciliation remain deferred to `ohmybeads-0lz.6`.

## Prior findings

| Round 1 | Status | Evidence and remaining fix |
|---|---|---|
| P1 #1 — payload grants workflow authority | **RESOLVED** | `scripts/core/pre-tool-guard.mjs:115–130` and `scripts/pre-tool-guard-worker.mjs:31–40` carry adapter authority separately. `scripts/core/pre-tool-enforcer.mjs:700–735` drops payload authority, and uses peer + generation + child session, not the rotating run ID; CC environment role/supervisor overrides are ignored on pi (`:52,260–273`). The real-worker forged-payload case records zero dispatches (`test/pi/core-enforcer.test.mjs:376–395`). |
| P1 #2 — malformed guard protocol can become allow | **PARTIAL** | Missing tool names and bare or version-incompatible replies now fail (`scripts/core/pre-tool-guard.mjs:88–96,112–114,152–156`). But a partial reply with the correct version, explicit `allow`, `output: {}`, and `effects: []` still passes: absence of `hookSpecificOutput` is accepted and defaults to allow (`:72–95,169–174,184`). Even an output saying `continue: false` is accepted as allow. Require a `PreToolUse` hook object and `continue: true` for allow/ask, with a consistent explicit decision or the exact existing implicit-allow output shape. Validate that shape on both sides; exercise partial allow and a real worker's inner policy throw against a protected dispatch sentinel. `test/pi/core-enforcer.test.mjs:401–430` doesn't test the partial output shape; `:214–227,271–284` only tests a direct policy throw and a synthetic worker throw separately. |
| P1 #3 — pi `done` uses unresolved rehash as verdict | **PARTIAL** | `scripts/core/pre-tool-enforcer.mjs:354–360,455–484` now waits for the rehash and rejects inactive, off/warn, blind and unverifiable cases. The production worker still reconstructs a *new* deadline from the original relative budget (`scripts/core/pre-tool-guard.mjs:119–137`, `scripts/pre-tool-guard-worker.mjs:33–40`); it doesn't carry the parent abort into the rehash. With a delayed nested Git enumeration, the parent can time out or abort and reap the worker while Git survives in its separate process group (`scripts/review-state.mjs:241–249`, `scripts/core/host.mjs:307–309,365–382,433–438`). Pass the same absolute deadline in a shared clock domain and launch nested Git without creating a separate process group when it runs under this guard, so outer TERM/KILL covers both. Add a real-worker `done` regression that delays the Git fixture and verifies it is gone, as well as zero dispatch, on timeout/abort. The new rehash cases are direct calls (`test/pi/core-enforcer.test.mjs:434–474`). |
| P1 #4 — cancellable evaluator writes state or launches Supervisor | **RESOLVED** for the evaluator | The real worker always supplies strict mode and an effect list (`scripts/pre-tool-guard-worker.mjs:33–41`). The two gate writes now propose effects, and Supervisor auto-launch is CC-only (`scripts/core/pre-tool-enforcer.mjs:469–470,544–564,744–746`). Tests compare the state tree and verify a denied real-worker call leaves health unchanged (`test/pi/core-enforcer.test.mjs:477–509`). See the distinct coordinator-side deadline regression below. |
| P2 #5 — missing deadline and late dispatch | **PARTIAL** | `scripts/core/pre-tool-guard.mjs:119–137,177–184` supplies a finite default and checks immediately before dispatch; `test/pi/core-enforcer.test.mjs:512–527` covers a late evaluator and an expired explicit deadline. A dispatch callback that starts in budget and resolves after expiry or caller abort still returns its receipt unqualified (`scripts/core/pre-tool-guard.mjs:184–185`), despite C6's requirement to check on result. Recheck signal and deadline after the callback settles; return an ambiguous dispatched outcome without an authoritative receipt on expiry/abort. Do not imply that nothing was dispatched or retry it here. |
| P2 #6 — script inspection uses the wrong home | **RESOLVED** | The pi enforcer passes the injected host (`scripts/core/pre-tool-enforcer.mjs:437`); the lexer expands `~` with the supplied home and keeps the hostless CC fallback (`scripts/bash-beads.mjs:285–288,959–965`). The two-home fixture covers the lexer and the policy caller (`test/pi/core-enforcer.test.mjs:531–548`). |

## New findings

**P2 — A proposed round-mismatch fact can be committed after the guard deadline.** `scripts/core/pre-tool-guard.mjs:177–185` checks time on either side of synchronous `applyEffects`, but the fact is committed between those checks (`scripts/core/pre-tool-enforcer.mjs:63–67,76–89`). Concrete case: review-spawn evaluation allows with a mismatch fact and 10 ms remaining; an existing per-review lock becomes free during the first 20 ms retry wait (`scripts/review-state.mjs:94–120`). The root acquires it and writes the review JSON (`:125–131`), then returns `GUARD_TIMEOUT` and never starts the Agent. The review now records a fact for a spawn that never ran, committed after expiry. **Fix:** do not apply advisory pi effects from `guardedDispatch` in P1.7; return proposals without committing them, preserving CC's immediate write. Add a tight-budget effect regression asserting unchanged review bytes and zero dispatch on expiry. This is a late write even when the per-review lock behaves correctly, not a request to implement lease atomicity.

## AC table

| Bead acceptance criterion | Status | Evidence |
|---|---|---|
| Core exposes `handle()` | Met | `scripts/core/pre-tool-enforcer.mjs:681–698`; no direct ambient process access in the core, checked at `test/pi/core-enforcer.test.mjs:85–97`. |
| CC shell preserves failure/output and role behavior | Met for reviewed paths | `git diff --stat -- hooks/` is empty; `hooks/hooks.json:43` still blocks Bash/beads hook crashes. The shell retains parse-failure allow and uncaught error behavior and delegates to the exact-byte printer (`scripts/pre-tool-enforcer.mjs:19–30`, `scripts/helpers.mjs:137–142`). `test/pi/core-enforcer.test.mjs:119–133` checks the shell; `test/r2-int.test.mjs:111–121` only adds the copied `core/` fixture, leaving crash assertions intact. |
| Record independent CC baseline | Pending parent run | Recorded comparison baseline: 758/760, `f-fence` r4-verify P1-1 and `npm210` P2-1 inbox are known environment failures (`.oh-my-beads/history/pi-port/prompts/worker-rules.md:20`). This seat did not run `npm test`. |
| Cancellable pi boundary per C6 | Partial | The process boundary is exercised, but nested teardown and handling of a late dispatch result remain incomplete (prior #3 and #5). |
| Zero protected receipts on inner policy error or timeout, CC checks unchanged | Partial | Focused suite passed 23/23 and pi suite 206/206. Existing negatives split direct policy errors from synthetic worker throws/timeouts (`test/pi/core-enforcer.test.mjs:214–227,271–300`); they don't prove the integrated real-worker inner policy-error and nested `done` timeout cases. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-1","status":"satisfied","evidence":"Reviewed only the seven assigned files and wrote only this report; no source/test/tracker edits."},
    {"id":"criterion-2","status":"satisfied","evidence":"All six prior findings have dispositions, the new regression has a concrete failing case and fix, and the AC table separates verified and pending evidence."}
  ],
  "changedFiles": ["scripts/core/pre-tool-enforcer.mjs","scripts/core/pre-tool-guard.mjs","scripts/pre-tool-guard-worker.mjs","scripts/bash-beads.mjs","scripts/pre-tool-enforcer.mjs","test/pi/core-enforcer.test.mjs","test/r2-int.test.mjs",".oh-my-beads/history/pi-port/review-p17-r2.md"],
  "testsAddedOrUpdated": ["test/pi/core-enforcer.test.mjs","test/r2-int.test.mjs"],
  "commandsRun": [
    {"command":"node --test test/pi/core-enforcer.test.mjs","result":"passed","summary":"23/23"},
    {"command":"npm run test:pi","result":"passed","summary":"206/206"},
    {"command":"git diff --check -- hooks/ scripts/bash-beads.mjs scripts/pre-tool-enforcer.mjs test/r2-int.test.mjs; git diff --stat -- hooks/; git diff --cached --name-only","result":"passed","summary":"No tracked diff whitespace errors; no hooks diff; no staged files."}
  ],
  "validationOutput": ["Focused: 23 passed, 0 failed. Pi suite: 206 passed, 0 failed. Full CC suite left to parent against the recorded 758/760 baseline."],
  "residualRisks": ["Partial allow replies, nested teardown, late dispatch receipts and late advisory state commits remain. Lease atomicity and durable reconciliation are deferred to ohmybeads-0lz.6."],
  "noStagedFiles": true,
  "diffSummary": "Extracts CC policy into a shared core, adds a pi guard subprocess, separates workflow authority and effect proposals, and adapts tests and shell path inspection.",
  "reviewFindings": ["P1 prior #2: scripts/core/pre-tool-guard.mjs:88–96 accepts partial allow output.","P1 prior #3: scripts/pre-tool-guard-worker.mjs:33–40 does not bind nested work to the original deadline or teardown.","P2 prior #5: scripts/core/pre-tool-guard.mjs:184–185 returns a late dispatch result unqualified.","P2 new: scripts/core/pre-tool-guard.mjs:177–185 can commit a review fact after expiry."],
  "manualNotes": "Only the report was written. Findings count unresolved prior items plus the new item. The reviewer did not run npm test."
}
```

REVIEW RESULT: FINDINGS P1=2 P2=2 P3=0
