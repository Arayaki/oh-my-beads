# Review P1.5 round 2 — subagent-stop core (ohmybeads-ndt)

Verdict: **FINDINGS**

Scope reviewed (uncommitted only): `scripts/subagent-stop.mjs` (shell), `scripts/core/subagent-stop.mjs` (new), `scripts/core/host.mjs` (`readTranscript` + `host.context`), `test/pi/core-handback.test.mjs` (new), and the one-line P1.5 seam note in `.oh-my-beads/history/pi-port/CONTRACTS.md:100`. Round 1 (`.oh-my-beads/history/pi-port/review-p15.md`) was read and not edited. `.beads/` changes were not reviewed.

Commands:
- `node test/pi/run.mjs` → exit 0, `tests 156, pass 156, fail 0`.
- `node --test test/pi/core-handback.test.mjs` → `tests 21, pass 21, fail 0`.
- `npm test` → exit 1, `TOTAL: 760 | PASSED: 758 | FAILED: 2`. The two failures are the known environment rows: `f-fence.test.mjs` 39/40 and `npm210.test.mjs` 24/25. No new failure.
- A throwaway probe (isolated `OMB_HOME`, removed afterwards) drove `handle()` with the S6 shape. It is described under "The run-id claim" and was not kept.

## Round-1 findings

### P1-1 — RESOLVED

`assignmentKey` (`scripts/core/subagent-stop.mjs:623-628`) is now `peerId|localSessionId#g<generation>`. `parentId` is not read anywhere in the core (`rg` finds it only in the comment at `:618`). Two children that share a parent no longer share a budget: `test/pi/core-handback.test.mjs:452` pins child B's first failure as `pending-correction` rather than `blocked`.

### P1-2 — RESOLVED

The generation is part of the key (`:627`), and a stored record is a prior attempt only when its generation equals this event's (`:724-725`). A new generation therefore starts at attempt 1. `test/pi/core-handback.test.mjs:468` and `:485` pin both the fresh count and the stale-record case.

### P2-1 — RESOLVED

`measureContext` (`scripts/core/subagent-stop.mjs:658-672`) calls only `host.context.usage({sessionFile, localSessionId, runId})`, returns `{available:false, reason}` when the API is absent or throws, and never reads a transcript. `piHost` carries the slot (`scripts/core/host.mjs:184`). `test/pi/core-handback.test.mjs:495` asserts the call arguments, the returned numbers, and the two failure shapes.

### P2-2 — RESOLVED

`readTranscript` returns an empty transcript with `error` on a pi host when the reader is missing, throws, or returns a non-object (`scripts/core/host.mjs:241-252`); the CC head reader is reached only for a non-pi host (`:254-265`). `test/pi/core-handback.test.mjs:514` plants a session file and checks that none of the three pi cases reads it, and that a CC host still does.

### P3-1 — PARTIAL

The generation half is fixed: `trackingRow` (`scripts/core/subagent-stop.mjs:635-651`) requires the row's generation to equal the event's, so generation 2's `blocked` no longer lands on generation 1's row. `test/pi/core-handback.test.mjs:536` pins that, including the no-run-id case.

The run-id half is wrong, and it is the new P1 below. `trackingRow:646` rejects a row whose `run_id` differs from the event's `runId`. S6 measured that a resume keeps the child session and issues a new run id, so the resumed correction never matches the row the tracker wrote.

### P3-2 — RESOLVED

`handlePi` writes the attempt record on the tracking file it already holds (`scripts/core/subagent-stop.mjs:701-764`) under `tracking.handbacks[key]`. There is no `handback-attempts.json`: the probe's read of that path returned `ENOENT`, and `test/pi/core-handback.test.mjs:411` asserts `Object.keys(tracking.handbacks)` is exactly the one assignment key.

## The run-id claim

The worker's claim is false. `spikes/S6.md` concludes `SPIKE S6 RESULT: NO`: resume does not keep the run id. The measured pairs are `3cab4ad4 → 0b1dc6f7`, `7395062a → dcd1865c`, `4a3fca25 → 4f418abc` and `278518d7 → e2f31b6e`, while the child session file path stays (`.../3cab4ad4/run-0/session.jsonl` is named in the revived child's task). CONTRACTS C6 (`CONTRACTS.md:100`) says the attempt key must survive a rotating handle, and the same sentence now states the key is assignment + child physical session + generation.

What the code actually does:

- The attempt key does not depend on the run id (`assignmentKey`, `scripts/core/subagent-stop.mjs:623-628`), and the attempt count does not either (`:724-728`). A correction with a rotated run id is counted as the same assignment. That part matches S6.
- The tracking-row match does depend on it. `trackingRow:646` returns no row when both sides carry a run id and they differ, and `handlePi:752-759` only then marks a row `stopped` or `blocked`.
- The row always carries a run id. `scripts/core/subagent-tracker.mjs:63-64` and `:125-131` copy `workflow.runId` onto `entry.workflow.run_id` at start, keyed by the start event's `agent_id` (`:116`).
- The stop event's id also rotates. `handlePi:697` takes `input.agent_id ?? identity.runId`, and `trackingRow:636` only matches `a.id === agentId` first. With the new run id in `agent_id`, that compare misses too.

So the two halves disagree. The attempt record says "same assignment, accepted"; the tracking row says "different run, not mine."

Probe, isolated under `OMB_HOME=/tmp/omb-r2-home` and removed after: a tracker row `{id:"3cab4ad4", status:"running", workflow:{peer_id:"peer-1", run_id:"3cab4ad4", generation:1}}` plus a stop event `{agent_id:"0b1dc6f7", workflow.runId:"0b1dc6f7"}` with the same `peerId`, `localSessionId` and `generation` and a valid handback. Result: `account:"stopped"`, `handback.valid:true`, and the row still `{id:"3cab4ad4", status:"running"}`. No second row was written. The assignment is accepted and its row stays `running` forever, so a dependent that waits on `stopped` never proceeds. This is P1.

The regression is untested. `test/pi/core-handback.test.mjs:396-412` rotates `agent_id` to `"handle-2"` but the event is built from `PI_PEER` (`:288-298`), whose `runId` stays `"run-1"`, equal to the seeded row's `run_id`. The assertion at `:410` ("found by peer + generation, not the rotated agent id") holds only while the run id is unchanged, which is the case S6 says does not happen.

## New findings

### P1 — a resumed correction never marks its tracking row (NEW)

`scripts/core/subagent-stop.mjs:646` and `:752-759`, fed by `scripts/core/subagent-tracker.mjs:116` and `:125-131`.

A pi resume keeps the child session and changes the run id (S6). The attempt key treats that as one assignment, but `trackingRow` requires the run id to match, and the `agent_id` compare misses as well because the stop event carries the new run id. `handlePi` still returns `account:"stopped"` for a valid correction while the original row stays `running`.

Exact fix: in `trackingRow`, delete the run-id compare at `:646` (the peer id and the generation are the match; the comment at `:631-633` must drop the run-id clause too). Add a test that seeds a row with `run_id:"3cab4ad4"` and `id:"3cab4ad4"`, sends the correction with `agent_id:"0b1dc6f7"` and `workflow.runId:"0b1dc6f7"` at the same `peerId`, `localSessionId` and `generation`, and asserts the seeded row's `status` is `"stopped"`.

### P2 — the CC spawn-mode read is no longer byte-identical at the 64 KiB boundary (NEW)

`scripts/core/subagent-stop.mjs:355-371` against `scripts/core/host.mjs:209-232`.

The old shell read 65536 bytes and scanned the first five split lines. `readTranscriptHead` reads the same 65536 (`host.mjs:70`) but, when the read comes back full, pops the last line (`:224-225`) before `readSpawnMode` slices the first five. A transcript whose 65536th byte falls inside line 5 or earlier loses that line, so a `MODE:` label that used to be read is now missed and the CC handback is judged under no mode. The same function also returns `null` for an empty path where the old one threw and was caught; that one is harmless.

Exact fix: in `readSpawnMode`, when `transcript.truncated` is true, scan `lines.slice(0, 5)` plus the following raw line, or have `readTranscriptHead` keep the tail line and mark it partial instead of dropping it. Add a CC test whose transcript is exactly 65536 bytes with `MODE:` inside the line that crosses the boundary, and assert the mode is still read.

### P3 — the purity scan skips every comment line, so a commented-out read would still pass (NEW)

`test/pi/core-handback.test.mjs:120-123`.

The scan drops any line whose first non-space character is `*` or `/` before counting `readTranscript(`. A block comment that contains a second `readTranscript(` call is invisible to it, and a `/* ... */` comment that starts mid-line is not stripped, so the filter is both too wide and too narrow. The production code is clean today: one real call site, at `scripts/core/subagent-stop.mjs:356`.

Exact fix: count matches in the source with comments removed by a tokenizer, or assert the single match is the call at the `readSpawnMode` line rather than filtering lines by their first character.

## Noted, not filed

- `recordHandbackFacts` stamps `at` with `host.now()` (`scripts/core/subagent-stop.mjs:499`) where the shell used `new Date()`. The field is a timestamp inside `reviews/<bead>.json`, and the CC shell test covers the block text rather than this stamp. Behavior change, but not a contract break.
- `handleCc` preserves the write-before-validation order: the row is set to `stopped` (`:533-540`) before `deliverableWarnings` and `validateHandback` run (`:559-572`).

## Residual risk

The P1 only shows when a pi resume rotates the run id. No such test exists, and nothing else in the suite exercises `trackingRow` with two different run ids, so the green 156/156 run does not cover it.

REVIEW RESULT: FINDINGS P1=1 P2=1 P3=1
