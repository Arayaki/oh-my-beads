# Review P1.6 — extract the core of post-tool-verifier (ohmybeads-wpq)

Verdict: **FINDINGS**

Scope reviewed: `git diff -- scripts/post-tool-verifier.mjs scripts/review-state.mjs`, plus the new `scripts/core/post-tool-verifier.mjs` and `test/pi/core-results.test.mjs`. `hooks/` is untouched and no existing test file changed. `.oh-my-beads/history/followups-e2e/fix-f-run-tests.patch` was ignored as instructed.

What holds:

- The CC shell is a thin wrapper (`scripts/post-tool-verifier.mjs:28-34`): parse stdin, `ccHost()`, `handle()`, `printOutput`. `hooks/` is not in the diff.
- The core is pure of the banned surfaces. A comment-stripped scan of `scripts/core/post-tool-verifier.mjs` finds no `process.env`, `process.exit`, `process.stdout`, `process.stdin`, `Date.now` or `console.`; the clock is `host.now()` (`scripts/core/post-tool-verifier.mjs:98`). The old module-level `slpContext` is now the per-call `ctx` (`scripts/core/post-tool-verifier.mjs:534`).
- C1 routing goes through `workflowSelection` (`scripts/core/post-tool-verifier.mjs:546`). An unbound pi caller returns before any write (`scripts/core/post-tool-verifier.mjs:547`).
- Receipts never write `seats_returned`, `status` or `decision`: `applyReceipt` only appends to `rec.receipts` (`scripts/review-state.mjs:637-638`), and `promoted` is hard-coded `false` (`scripts/review-state.mjs:632`).
- C3 drift is checked before anything else (`scripts/review-state.mjs:586`, computed at `scripts/core/post-tool-verifier.mjs:228-268`).
- C4 partial reserve is recorded only when the grant is partial, and the `partial` key is omitted otherwise, so a CC record stays the same (`scripts/review-state.mjs:474-486`, `scripts/core/post-tool-verifier.mjs:139-156`).
- `applyReserve`, `applyWrite`, `applyPlan`, `applyVerdict`, `applyAccept`, `applyChangesRequested` and `applyBlock` keep their signatures. `applyReceipt` is new and has exactly one caller, `scripts/core/post-tool-verifier.mjs:274`. `scripts/pre-tool-enforcer.mjs` only reads reviews and calls `evaluateDoneGate`; `scripts/core/subagent-stop.mjs` reads `seats_returned` and never calls these transitions.
- CC regression: `node --test test/run-tests.mjs` → 388/388 passed. `node --test test/pi/core-results.test.mjs` → 13/13 passed. The new tests would fail if the extraction, the warning isolation, the drift check, the partial flag or the missing Counts/digest checks were reverted. They do not cover the two defects below.

## Findings

### P1 — a resumed seat is keyed by peer id alone, so a stale generation is accepted

`issuerAssignment` (`scripts/core/post-tool-verifier.mjs:191-207`) returns the first tracking row whose `peer_id` equals the caller's `peerId`. It never compares `generation`, `localSessionId` or `sessionFile`.

```191:207:scripts/core/post-tool-verifier.mjs
function issuerAssignment(stateDir, data) {
  const identity = workflowIdentityOf(data);
  const peer = identity?.peerId;
  if (!peer) return null;
  const agents = readJson(join(stateDir, "subagent-tracking.json"))?.agents;
  if (!Array.isArray(agents)) return null;
  const row = agents.find((a) => {
    const w = a.workflow && typeof a.workflow === "object" ? a.workflow : {};
    return (a.peer_id ?? w.peer_id) === peer;
  });
```

S6 says a resume keeps the child session and rotates the run id, and C1 keys identity by child session plus generation. The approved stop core already does this: `trackingRow` requires the generation to match and never matches on the run id (`scripts/core/subagent-stop.mjs:631-652`). This core does the opposite. Because tracking rows accumulate (`scripts/core/subagent-tracker.mjs:125` only drops a row with the same `id`, and a resume has a new run id), the old generation's row stays first.

`receiptProblem` then compares the receipt against that stale row and reports a match (`scripts/review-state.mjs:598`).

Reproduced with a probe: tracking held generation 1 (`stopped`, `run-old`, `sess-old`) and generation 2 (`running`, `run-new`, `sess-new`) for the same `peer-1`. A `msg` from generation 1, carrying generation 1's permit, produced `{valid: true, reason: null, generation: 1, expected_generation: 1}`. The test at `test/pi/core-results.test.mjs:380` only plants one row, so it cannot see this.

Exact fix: match the stop core. In `issuerAssignment`, skip a row unless its `generation` (from `a.generation ?? w.generation`, default 0) equals `generationOf(identity)`, and require the row's child session (`local_session_id` / `session_file`) to equal the caller's `localSessionId` / `sessionFile` when either side has one. Never match or key by `run_id` or `agent_id`. Add a test with two rows for one peer (old generation first) and assert the stale generation's `msg` gets `reason: "unknown-peer"`, not `valid: true`.

### P1 — a pi peer writes workflow state; only the root may

`handle` selects the workflow and then writes with no root check:

```541:549:scripts/core/post-tool-verifier.mjs
  // C1: one selector. CC keeps its own session dir; on pi a bound peer belongs to its
  // root's workflow, and an unbound caller records nothing at all.
  let directory;
  let stateDir;
  if (host?.kind === "pi") {
    const selection = workflowSelection(data, host);
    if (!selection.ok || !selection.stateDir || !selection.dir) return out(null);
    directory = selection.dir;
    stateDir = selection.stateDir;
```

Every mutation after that runs for a peer: `tool-tracking.json` (`scripts/core/post-tool-verifier.mjs:629`), `session.json` (`scripts/core/post-tool-verifier.mjs:621`), project memory (`scripts/core/post-tool-verifier.mjs:634`), and `handleReviewState` (`scripts/core/post-tool-verifier.mjs:597`), which writes `reviews/*.json` and `hook-health.json`. CONTRACTS C1 says root-only mutations, and `workflowSelection` already returns `isRoot` for this (`scripts/core/workflow.mjs:189`). The other cores honour it (`scripts/core/session-end.mjs:68`, `scripts/core/keyword-detector.mjs:560`, `scripts/core/skill-injector.mjs:325`, `scripts/core/persistent-mode.mjs:231`).

Reproduced: a pi event with `role: "reviewer"`, `peerId: "peer-1"`, `isRoot: false` created `tool-tracking.json` (`tool_count: 1`) in the root workflow.

Exact fix: on pi, when `selection.isRoot` is false, return `out(null)` before any `readJson`, `writeJsonAtomic`, `updateReview` or `updateHealth`. Do this inside `handle`, so `handleReviewState` cannot be reached either. Add a test that a peer event leaves `tool-tracking.json`, `session.json`, `reviews/` and `hook-health.json` unchanged.

### P2 — `applyReceipt` marks a receipt valid before any handback exists

C2 says the provisional receipt becomes promotable only after the parent validates the matching handback. `receiptProblem` (`scripts/review-state.mjs:583-599`) never sees a handback, and `applyReceipt` sets `valid` from that result alone:

```635:636:scripts/review-state.mjs
  receipt.reason = receiptProblem(rec, receipt, ev);
  receipt.valid = receipt.reason === null;
```

The comment says the opposite of the code: "promotable (`valid: true`) only after the parent has validated the matching handback" (`scripts/review-state.mjs:609-611`). The test asserts the same contradiction: it expects `delivered.receipts[0].valid === true` immediately after the `msg` and before any handback (`test/pi/core-results.test.mjs:497-501`). Nothing reads `valid` today (`rg` shows only this file and the test), so this does not promote a verdict yet, but the flag is the switch a later parent bead will trust.

Exact fix: keep the delivery receipt `valid: false` and `promoted: false` always in `applyReceipt`. Record the binding outcome separately, for example `binds: receipt.reason === null`, meaning the delivered fields match. Leave `valid` for the parent to set when it has checked the handback. Update the comment at `scripts/review-state.mjs:609` and the assertion at `test/pi/core-results.test.mjs:500` so a delivery asserts `binds === true` and `valid === false`.

## Acceptance criteria

| Criterion | Result |
|---|---|
| Core has `handle()` | Met. `scripts/core/post-tool-verifier.mjs:530`. |
| `npm test` green | Not run. `node --test test/run-tests.mjs` is 388/388 and `node --test test/pi/core-results.test.mjs` is 13/13. The full `npm test` was not run in this review. |
| No test output changes | Met for the suites run: no existing test file is in the diff, and the CC hook suite passes. |
| Repeated/interleaved warnings, permit drift, partial reserve, valid and invalid handback, missing Counts/digest, wrong peer/generation | Present in `test/pi/core-results.test.mjs`, but the generation case only plants one tracking row, so it misses P1-1. |

REVIEW RESULT: FINDINGS P1=2 P2=1 P3=0
