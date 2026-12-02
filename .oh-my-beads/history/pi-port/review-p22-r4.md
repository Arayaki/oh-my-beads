# Review P2.2 — ohmybeads-0s8 (round 4)

Round 4 changes `pi/extension/host.ts` and `test/pi/pi-host.test.mjs`. The bead's `pi/extension/toolmap.ts` and `test/pi/toolmap.test.mjs` were reviewed as context; all four files are untracked, so ordinary `git diff` does not show them.

## Prior findings

- **Round-3 P1 — RESOLVED.** `prepareCall` records the original spawn agent alongside the unchanged canonical CC `args` (`pi/extension/host.ts:537–545`). `checkNested` uses the raw nested agent as the same key component (`pi/extension/host.ts:313–321,583–603`). A nonmatching key returns without deleting the live entry; a matching key is deleted on consumption (`pi/extension/host.ts:349–353`). The regression test refuses `Worker`, `oh-my-beads:worker`, and `WORKER` on a `worker` permit, verifies the permit remains live, then accepts `worker` once. It also checks the reverse, where a permit issued for `Worker` cannot be spent by `worker` (`test/pi/pi-host.test.mjs:473–493`).
- **Non-spawn permit compatibility:** Edit and `omb_resume`/`SendMessage` still carry only `target`, `args`, `caller`, `role`, and `generation`; the new `null` key component is private to the store, not a permit payload field (`pi/extension/host.ts:313–321,537–550,583–603`). The Edit test asserts the complete permit shape, and the resume test accepts the matching `SendMessage` for the issued run ID (`test/pi/pi-host.test.mjs:172–194,403–430`). The core still compares the canonical target, args, caller, role, and generation (`scripts/core/post-tool-verifier.mjs:273–297`).

## Findings

No new round-4 regressions found.

## AC and verification

| Check | Result | Evidence |
|---|---|---|
| Tool table round-trips and canonical key stability | Met | `test/pi/toolmap.test.mjs:65–115,186–193` |
| `roleSource` handles root and child; physical IDs stay distinct from workflow identity | Met | `test/pi/pi-host.test.mjs:68–125,543–561` |
| Unclassified or disallowed root/child calls do not run or leave receipts; nested calls require the exact live permit | Met | `test/pi/pi-host.test.mjs:240–274,433–493,507–524` |
| Edit translates `oldText`/`newText` to `old_string`/`new_string` | Met | `test/pi/toolmap.test.mjs:115–123`; `test/pi/pi-host.test.mjs:172–194` |
| Exact Fast and Mr.Beads sets and focused test command | Met | `test/pi/toolmap.test.mjs:229–266`; focused run below. The bead's host implementation tests are in `test/pi/pi-host.test.mjs`; the full pi suite also ran `test/pi/host.test.mjs`. |
| Workflow, generation, and host purity unaffected by the permit change | Met | `test/pi/workflow-scope.test.mjs:325`; `test/pi/core-handback.test.mjs:620`; `test/pi/pi-host.test.mjs:129–143,457–470`; the new permit fields do not touch workflow state or host I/O. |
| CC hook isolation and clean index | Met | Hook diff and staged-file list were empty; CC wrapper golden output check passed (`test/pi/host.test.mjs:250–270`). |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-1","status":"satisfied","evidence":"pi/extension/host.ts:537–545,583–603 binds only Agent permits to the literal runner name without changing canonical args or other permit payloads."},
    {"id":"criterion-2","status":"satisfied","evidence":"test/pi/pi-host.test.mjs:473–493 covers alias refusal, preserving the live permit, exact single use, and reverse alias binding; the focused and full pi suites passed."}
  ],
  "changedFiles": ["pi/extension/host.ts", "test/pi/pi-host.test.mjs"],
  "testsAddedOrUpdated": ["test/pi/pi-host.test.mjs:473 — a spawn permit is spent only by the exact literal agent string"],
  "commandsRun": [
    {"command":"node --test test/pi/toolmap.test.mjs test/pi/pi-host.test.mjs","result":"passed","summary":"Exit 0; 41 passed, 0 failed, 0 skipped."},
    {"command":"npm run test:pi","result":"passed","summary":"Exit 0; 311 passed, 0 failed, 0 skipped."},
    {"command":"git diff --stat -- hooks/","result":"passed","summary":"Exit 0; no output."},
    {"command":"git diff --cached --name-only","result":"passed","summary":"Exit 0; no output."}
  ],
  "validationOutput": ["Alias mismatch returns NO_PERMIT and leaves one permit live; exact match succeeds once.", "Canonical Edit payload and SendMessage run-ID binding pass.", "CC wrapper golden output passed; no hooks diff or staged files."],
  "residualRisks": ["This review exercises the host permit boundary, not a live pinned-runner child launch."],
  "noStagedFiles": true,
  "diffSummary": "Round 4 adds the exact runner agent spelling to spawn permit keys and adds a focused regression test. Toolmap and its tests are unchanged round-4 context.",
  "reviewFindings": [],
  "manualNotes": "Full npm test was not run, as requested. All four bead candidate files are untracked."
}
```

REVIEW RESULT: APPROVE P1=0 P2=0 P3=0
