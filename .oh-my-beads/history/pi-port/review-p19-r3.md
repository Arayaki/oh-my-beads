# P1.9 round 3 review — ohmybeads-yp8

Scope: only round-2 P2-2 and the corresponding change in `test/pi/core-isolation.test.mjs:409–474`.

## Prior findings

| Item | Status | Evidence and exact fix |
|---|---|---|
| P2-2 — Interleaved clock/state/path evidence | **PARTIAL (P2)** | The clock gap is closed: `test/pi/core-isolation.test.mjs:420–430,445–451` uses a trusted pi root for A, without a payload session ID, and keeps B and C on CC. The repeated calls assert their own diagnostics and paths (`:436–457`); the swap reverses both clock outcomes (`:462–465`). In a `/tmp` copy, replacing `host.now()` at `scripts/core/pre-tool-enforcer.mjs:590` with `Date.now()` **only for pi** made the focused suite exit 1. The P2-2 assertion at `test/pi/core-isolation.test.mjs:455` failed at `round 0 A-edit` because the expected `MASTER-SCOPE` warning disappeared. The worktree files' SHA-256 sums matched before and after. The per-call state check is still incomplete: `:457` checks all three homes after each loop call, but `:464–467` checks the two swapped calls only as a pair. A write during stale-pi A that the next CC call reverses passes the end-of-pair comparison, despite a change between calls. **Exact fix:** insert `assert.deepEqual({ a: snap(a), b: snap(b), c: snap(c) }, before, "swapped A: an OMB home changed")` immediately after the assertion at `:464`; keep the existing comparison at `:467` for swapped B. |

## Findings (new this round)

None. The P2 count is the remaining part of P2-2, not a new finding.

## AC table

| Criterion | Status | Evidence |
|---|---|---|
| Implement the requested change without widening scope | Partial | Test-only change; pi/CC clock coverage passes and catches the pi-only mutation. The swapped pi call lacks its own immediate state assertion. |
| Return evidence sufficient for an independent acceptance review | Met | Focused suite 13/13; pi suite 223/223; isolated mutation caught at the expected assertion. `git diff --cached --name-only` printed nothing. No diff in `hooks/` or `scripts/pre-tool-enforcer.mjs`; this round changes only the test, not CC shell behavior. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-2","status":"satisfied","evidence":"Independent pi-only mutation rejected at test/pi/core-isolation.test.mjs:455; both requested suites passed unmutated; index empty."}
  ],
  "changedFiles": ["test/pi/core-isolation.test.mjs", ".oh-my-beads/history/pi-port/review-p19-r3.md"],
  "testsAddedOrUpdated": ["test/pi/core-isolation.test.mjs:409–474 (P2-2)"],
  "commandsRun": [
    {"command":"node --test test/pi/core-isolation.test.mjs","result":"passed","summary":"13/13 (exit 0)."},
    {"command":"npm run test:pi","result":"passed","summary":"223/223 (exit 0)."},
    {"command":"node --test <temporary-copy>/test/pi/core-isolation.test.mjs (pi-only Date.now() mutation)","result":"expected failure","summary":"Exit 1; P2-2 failed at :455, round 0 A-edit, missing MASTER-SCOPE. Worktree hashes unchanged."},
    {"command":"git diff --cached --name-only","result":"passed","summary":"No output; no staged files."},
    {"command":"git diff --stat -- hooks/ scripts/pre-tool-enforcer.mjs","result":"passed","summary":"No output; no hook or CC shell diff."}
  ],
  "validationOutput": ["Focused 13/13, pi 223/223; the copied pi-only ambient clock regression failed exactly at the fresh pi root's warning check."],
  "residualRisks": ["P2-2: a transient OMB-home change between swapped A and swapped B is unasserted."],
  "noStagedFiles": true,
  "diffSummary": "Run the mixed-clock regression with a trusted pi root, reverse the pi and CC clock outcomes, and check state after each interleaved loop call.",
  "reviewFindings": ["No new findings. Prior P2-2 remains partial at test/pi/core-isolation.test.mjs:464–467: add the immediate three-home assertion after swapped A."],
  "manualNotes": "Criterion-1 is partial. The only worktree file written by the reviewer is this report. Full npm test was not run."
}
```

REVIEW RESULT: FINDINGS P1=0 P2=1 P3=0
