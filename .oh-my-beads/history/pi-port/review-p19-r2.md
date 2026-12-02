# P1.9 round 2 review — ohmybeads-yp8

Candidate: unstaged code/test diff from HEAD plus untracked `scripts/readonly-set.mjs` and `test/pi/core-isolation.test.mjs`. The separate worktree changes in `.oh-my-beads/plans/pi-port.md:238,254–265,331` concern P4/P5 and are not part of the bead; leave them out of the bead commit. The index, `hooks/` diff, and CC shell diff are empty.

## Prior findings

| Round 1 item | Status | Evidence |
|---|---|---|
| P1-1 — Shared transcript reader | RESOLVED | `scripts/core/host.mjs:91–92,114–128` allocates a fresh CC reader per host and defaults pi to `null`; `:250–260` returns the C6 missing-reader error for pi. `test/pi/core-isolation.test.mjs:300–320` proves that mutating one CC reader does not affect another or pi, and injection still works. `test/pi/host.test.mjs:109–111` properly splits the old common assertion: CC still exposes its reader and bare pi correctly has none. |
| P1-2 — Mutable policy/default exports | RESOLVED | `scripts/config.mjs:30–50,54–57,101–108` freezes the defaults including nested `at` while loads copy them. `scripts/readonly-set.mjs:12–22` hides the backing Set and freezes the view; `scripts/review-state.mjs:22` freezes `STATUS`. `test/pi/core-isolation.test.mjs:326–374` verifies mutation attempts cannot change later defaults, membership or guard decisions. |
| P2-1 — Dropped CC host home | RESOLVED | `scripts/core/pre-tool-enforcer.mjs:363,437,651` passes the actual host for all three scans; `scripts/bash-beads.mjs:286–290,960–983` uses that home for `~/`. `test/pi/core-isolation.test.mjs:380–403` distinguishes injected CC homes using the same script name and also interleaves pi. Stock CC uses `ccHost()` at `scripts/pre-tool-enforcer.mjs:26`; its `homeDir` is `homedir()` (`scripts/core/host.mjs:119`), matching the old fallback, and all three call sites supply cwd explicitly. Eight JSON outputs matched HEAD byte-for-byte, including inactive warning, active peer denial and fence-launcher denial. |
| P2-2 — Interleaved clock/state/path evidence | PARTIAL (P2) | `test/pi/core-isolation.test.mjs:409–457` now distinguishes missing state, fresh/stale clocks, and the emitted workspace path, and compares state paths and bytes after the batch. But every clock-sensitive host uses `ccHost` (`:419–422`) and every clock-sensitive call omits a pi workflow (`:439–455`); mixed-kind cases at `:144–161,388–398` only run Bash. In an in-memory mutation probe making only pi read `Date.now()` in `scripts/core/pre-tool-enforcer.mjs:590`, all 13 focused tests still passed while a fresh pi root lost its expected `MASTER-SCOPE` warning. **Exact fix:** make A's clock-sensitive host a `piHost`, pass a trusted root workflow (`projectRoot`, `workflowId`/`localSessionId` = `root-a`, role `master`, `rootEpoch`) on every A call including the swapped-clock call, and retain B and C as CC. Reuse the three OMB-home snapshots immediately after each no-write call instead of only at the end. |

## Findings (new this round)

None. The result count below includes the remaining portion of prior P2-2, not a new finding.

All production uses of the five replaced exports in `scripts/` are membership reads: `ROOT_ROLES` (`scripts/core/workflow.mjs:86`, `scripts/core/pre-tool-enforcer.mjs:730`), `BEAD_READ_SUBS`/`FENCE_LAUNCHERS` (`scripts/bash-beads.mjs:51,454,905`), `SEAT_NAMES` (`scripts/review-state.mjs:453,557,598`), and `TERMINAL` (`scripts/supervisor-launch.mjs:390,440,506,526,596`). In `test/`, the existing launcher assertion also uses `.has` (`test/r3-fix.test.mjs:140`). The new test uses supported size/iteration (`test/pi/core-isolation.test.mjs:351–362`); `Set.prototype` calls are deliberate negative checks. No consumer uses `instanceof Set`, spread into `new Set`, native-only read methods or JSON of a view. `new Set([...view])` would still work through the iterator.

## AC table

| Criterion | Status | Evidence |
|---|---|---|
| Module-level inventory with dispositions in commit message | Pending commit | The candidate is uncommitted. Include `badKey` → call context, CC reader → host instance, default/policy collections → immutable, and supervisor cache → durable file; note that shared regex cursors do not carry state between calls. |
| Repeated-call test passes | Met | `test/pi/core-isolation.test.mjs:89–114,184–209`; 13/13 focused checks. |
| `slpContext` is call-scoped | Met | `scripts/core/pre-tool-enforcer.mjs:337–345,698–746` keeps selection, memo and effects local. Verified roots retain state write authority; peer identity stays keyed by peer + child session + generation, not rotating run ID (`:719–735`, `scripts/core/subagent-stop.mjs:623–627`). No new ambient reads in the core shell scan. |
| Repeat one project and interleave host kinds, state, clock, path and diagnostics | Partial | Reentry, distinct home/state/path and CC clock cases pass; mixed-kind clock assertion is still missing (P2-2). |
| Supervisor 60-second cache is file state | Met | `scripts/supervisor-launch.mjs:67–89,155–169,343–347` uses `supervisor.json` and the caller's clock; `test/pi/core-isolation.test.mjs:261–285` checks project miss, TTL edge and deletion. |
| Requested validation and CC parity | Focused checks met | Isolation 13/13; pi suite 223/223; CC guard 133/133 and hook tests 388/388. No hook/CC shell diff; eight default-CC outputs matched HEAD. Parent owns the full `npm test` evidence. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-2","status":"satisfied","evidence":"Prior finding dispositions, concrete remaining test gap and fix, caller inventory, CC parity and four test runs are recorded above. Criterion-1 remains partial."}
  ],
  "changedFiles": ["scripts/bash-beads.mjs","scripts/config.mjs","scripts/core/host.mjs","scripts/core/pre-tool-enforcer.mjs","scripts/core/workflow.mjs","scripts/readonly-set.mjs","scripts/review-state.mjs","scripts/supervisor-launch.mjs","test/pi/core-isolation.test.mjs","test/pi/host.test.mjs",".oh-my-beads/history/pi-port/review-p19-r2.md"],
  "testsAddedOrUpdated": ["test/pi/core-isolation.test.mjs","test/pi/host.test.mjs"],
  "commandsRun": [
    {"command":"node --test test/pi/core-isolation.test.mjs","result":"passed","summary":"13/13"},
    {"command":"node --test test/guard.test.mjs","result":"passed","summary":"133/133 internal cases"},
    {"command":"node --test test/run-tests.mjs","result":"passed","summary":"388/388 internal cases"},
    {"command":"npm run test:pi","result":"passed","summary":"223/223"},
    {"command":"Inline Node HEAD/worktree CC parity and in-memory clock mutation probes","result":"passed","summary":"Eight CC outputs match exactly; direct pi-root assertion detects the clock regression that the focused suite misses."},
    {"command":"git diff --check; git diff --stat -- hooks/ scripts/pre-tool-enforcer.mjs; git diff --quiet --cached","result":"passed","summary":"No whitespace errors, hook or CC shell diff, or staged files."}
  ],
  "validationOutput": ["13/13 isolation; 223/223 pi; 133/133 guard; 388/388 hooks.","Eight byte-for-byte default CC JSON matches; no Set-only caller regressions."],
  "residualRisks": ["P2-2: the isolated pi clock path is still not covered by the interleaving regression test.","Commit-message inventory and full suite evidence remain with the parent."],
  "noStagedFiles": true,
  "diffSummary": "Move parser doubt state to each call, isolate transcript readers, freeze shared defaults/policy, forward the host to the shell scans and extend regression checks.",
  "reviewFindings": ["No new findings or P1 blockers.","Prior P2-2 remains partial: test/pi/core-isolation.test.mjs:419–422 — use a trusted pi root with one of the interleaved clocks."],
  "manualNotes": "Only this report was written; no source, tests, plans, tracker or git changes were made by the reviewer. Full npm test was not rerun."
}
```

REVIEW RESULT: FINDINGS P1=0 P2=1 P3=0
