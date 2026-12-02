# Review P1.5 round 3 — subagent-stop core (ohmybeads-ndt)

Verdict: **APPROVE**

Scope reviewed (uncommitted only): `scripts/subagent-stop.mjs` (shell), `scripts/core/subagent-stop.mjs` (new), `scripts/core/host.mjs` (the transcript seam), `test/pi/core-handback.test.mjs` (new), and the one-line note in `.oh-my-beads/history/pi-port/CONTRACTS.md`. Earlier reports `review-p15.md` and `review-p15-r2.md` were read and not edited. Bead text was not re-read this round; the round-2 report already pinned it, and the code under review is the same extraction.

## Round-2 findings

### P1 — tracking row missed after a resume rotates the run id — RESOLVED

`trackingRow` (`scripts/core/subagent-stop.mjs:642-653`) no longer compares `workflow.run_id` with the event's `agent_id`. An `id` match still wins (`:643`); otherwise the row is the one `peer_id` whose generation equals the event's (`:647-652`). The comment at `:635-640` states why: S6 measured `3cab4ad4 → 0b1dc6f7` with the child session file unchanged, so both the stored `run_id` and the event `agent_id` move under one correction.

The attempt key was already independent of the run id (`assignmentKey`, `:623-626`: `peerId|localSessionId#g<generation>`, falling back to the raw `agent_id` only when there is no peer). `handlePi` looks the row up with that same identity (`:754`) and writes `stopped` / `blocked` onto it (`:762-770`). So a correction whose run id rotated is accepted as the same assignment and its tracker row is marked.

Covered by `review round 3 P1` (`test/pi/core-handback.test.mjs:620`): the tracker row is stored under `id: "3cab4ad4"`, the correction arrives as `agent_id: "0b1dc6f7"` with the same `peerId`, `localSessionId` and `generation: 1`, and the assertions require `attempt === 2`, `account === "stopped"`, and `tracking.agents[0].id === "3cab4ad4"` with `status === "stopped"`. The CC path (`:533`) still matches `a.id === agentId` only, which is correct: CC does not resume and its `agent_id` is the row id.

### P2 — the 65536-byte boundary line was dropped — RESOLVED

`readTranscriptHead` (`scripts/core/host.mjs:216-239`) splits the whole 65536-byte buffer and keeps the tail (`:228`). `truncated` is set when the read filled the buffer (`:227`), and the comment at `:204-211` records that the tail is kept on purpose. `readSpawnMode` (`scripts/core/subagent-stop.mjs:355-369`) still scans only `lines.slice(0, 5)` (`:356`), which is what the pre-extraction reader did (`git show HEAD:scripts/subagent-stop.mjs`, `readSpawnMode`: `split("\n").slice(0, 5)`).

`review round 3 P2` (`test/pi/core-handback.test.mjs:657-687`) builds a file whose fifth line's closing quote lands on byte 65536, asserts `truncated === true`, `bytes === 65536` and five lines, and then runs the CC shell: `MODE: exploration` on that boundary line still exempts `CONTEXT.md` (`stdout === ""`). A separate check against the old algorithm (`Buffer.alloc(65536)`, `split("\n").slice(0, 5)`) on a 700-line file of 100-byte lines found the first five lines identical, including a full tail line inside the window.

### P3 — the purity scan counted comment text as code — RESOLVED

`stripComments` (`test/pi/core-handback.test.mjs:121-147`) walks the source, keeps quoted strings and template literals (with backslash escapes), and drops both `//` to end of line and `/* ... */`, including a block that starts mid-line. `countSeamReads` (`:150`) counts `readTranscript(` only after that strip. The purity test (`:152-179`) asserts exactly one call site and that it is the `= readTranscript(path, host)` in `readSpawnMode`, and it checks both directions on a synthetic snippet: a commented-out call is not counted, a real call beside a comment is. The core itself has no `process.`, `console.`, `require(` or `openSync` (the `process` mentions at `:33` are inside the file's leading comment block, which the scanner removes). `readFileSync` remains, and only for the deliverable checks (`:81`, `:112`), which is the pre-extraction behavior and not a transcript read.

## New findings

None.

Checked and not filed:

- The run id is not part of any match. `measureContext` (`scripts/core/subagent-stop.mjs:669`) forwards `identity.runId` to the host's context API as a measurement argument; it does not select a row or an attempt. A rotated run id therefore cannot split one assignment into two.
- CC byte-identity of the mode scan holds for the boundary case the round-2 finding named, and the shell (`scripts/subagent-stop.mjs:19-34`) only parses stdin, builds a CC host and prints what the core returns.
- `handleCc` (`scripts/core/subagent-stop.mjs:533-540` then `:559-572`) still writes `stopped` before `deliverableWarnings` and `validateHandback`, so the C6 write-before-validation order is intact.

## Commands

- `node --test test/pi/core-handback.test.mjs` → exit 0, `tests 23, pass 23, fail 0`.
- `npm run test:pi` → exit 0, `tests 158, pass 158, fail 0`.
- A one-off comparison of `readTranscriptHead` against the old `split("\n").slice(0, 5)` reader on a 700-line fixture: `first5same: true`.

`npm test` (the 758/760 baseline) was not re-run; the two known environment failures are unchanged by this extraction and the pi suite is the one this bead owns.

## Residual risk

None in the round-2 items. The comment stripper is a small scanner that copies a regex literal through as code (`test/pi/core-handback.test.mjs:116-119` says so); the scanned core has no comment marker inside a regex, so it does not affect the count.

REVIEW RESULT: APPROVE P1=0 P2=0 P3=0
