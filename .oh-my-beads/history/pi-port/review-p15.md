# Review P1.5 — subagent-stop core (ohmybeads-ndt)

Verdict: **FINDINGS**

Scope reviewed (uncommitted only): `scripts/subagent-stop.mjs` (shell), `scripts/core/subagent-stop.mjs` (new), `test/pi/core-handback.test.mjs` (new). Compared with `git show HEAD:scripts/subagent-stop.mjs`. Authority: `.oh-my-beads/history/pi-port/CONTRACTS.md` C1 and C6, plan sections 4 and 6.

`hooks/` is untouched and no existing `test/*.mjs` changed (`git diff -- hooks/ test/*.mjs` is empty). CC shared functions (`parseHandback`, `handbackProblems`, `verifyDeliverables`, `missingSeatVerdict`, `recordHandbackFacts`) match HEAD aside from the host argument on the two state writers. `handleCc` still writes the tracking entry stopped before validation (`scripts/core/subagent-stop.mjs:541` then `:574`) and builds the old block string (`:583-587`). The shell prints that object with `printOutput` and prints nothing on `null` (`scripts/subagent-stop.mjs:30-34`).

The core has no `process`, `stdin`, `stdout`, `process.exit` or `process.env`. Transcript access is one call, `readTranscript(path, host)` inside `readSpawnMode` (`scripts/core/subagent-stop.mjs:355-356`), and `spawnModeOf` returns before that call when `host.kind === "pi"` (`:379-383`). `validateHandback` is pure. No module-level mutable state: `HANDBACK_RE` is reset per `matchAll`.

Commands:

- `node --test test/pi/core-handback.test.mjs` → 15/15 pass.
- `npm run test:pi` → pass (thin-shell suite included).
- `npm test` → `TOTAL: 760 | PASSED: 758 | FAILED: 2`. The two failures are the known environment rows: `f-fence.test.mjs` 39/40 and `npm210.test.mjs` 24/25. No new failure.

## P1

### P1-1. The attempt key prefers `parentId` over the child session, so one child's failure consumes a sibling's only correction

`scripts/core/subagent-stop.mjs:613-618`

```js
function assignmentKey(input, identity, agentId) {
  const key = identity?.peerId ?? identity?.assignmentId ?? identity?.parentId
    ?? identity?.localSessionId ?? identity?.sessionFile
    ?? input?.session_id ?? input?.sessionId
    ?? agentId;
```

C1 (`CONTRACTS.md:29`) defines `localSessionId` and `sessionFile` as the participant's own session and `parentId` as the parent's. C6 (`CONTRACTS.md:96-98`) says a handback is validated from the exact assigned child result, and the durable attempt is keyed by `(projectRoot, workflowId, parentLocalSession, rootEpoch, peerId, generation)` plus the current `(runId, index, canonical child session)`. C6 also says the logical attempt gets one continuation and the correction must be the same child session, never a new run id (`CONTRACTS.md:102`).

`parentId` is shared by every child of one parent. A child that has no `peerId` yet (C1 marks `peerId` optional, `CONTRACTS.md:29`) is keyed by that shared parent id, and `localSessionId` / `sessionFile` — the child session — are never consulted. Two siblings then share one `handbacks` record and one budget of `PI_MAX_ATTEMPTS = 2` (`:593`, enforced at `:671-673`).

Reproduced with `piHost` and `workflowSelection` (both selections `ok`, same workflow dir). Child A (`localSessionId: "child-A"`, `sessionFile: "child-A.json"`, `parentId: "parent-session"`, no `peerId`, invalid handback) returns `account: "pending-correction"`, `attempt: 1`, `assignment: "parent-session"`. Child B (its own `localSessionId` / `sessionFile`, same parent) returns `account: "blocked"`, `attempt: 2`, `blocked: true`, and `handbacks` has the single key `parent-session`. B's first, possibly valid, handback is terminal-blocked and its tracking row is written `blocked` (`:698-706`) with no correction of its own.

Fix: drop `parentId`, `input.session_id` and `input.sessionId` from `assignmentKey`. Key by `identity.peerId` when present, otherwise by the child session `identity.localSessionId ?? identity.sessionFile`, and include `identity.generation` (see P1-2). Use `agentId` only when none of those exist. Add a test with two children that share `parentId` and differ in `localSessionId`: the second child's first invalid handback must be `pending-correction`, not `blocked`.

### P1-2. A new generation of the same peer inherits the previous generation's attempt count, so its valid handback is terminal-blocked

`scripts/core/subagent-stop.mjs:613-618` and `:679-686`

C1 carries `generation` on the identity (`CONTRACTS.md:29`). C6 says a revival is a new generation and is validated like a fresh launch (`CONTRACTS.md:39`, `:147`), and the receipt key includes `generation` (`CONTRACTS.md:98`). `assignmentKey` never reads `identity.generation`, and the stored record (`:679-686`) does not either.

Reproduced: peer `peer-9` generation 1 with an invalid handback returns `pending-correction`, attempt 1. The same peer at generation 2, with a new `localSessionId`, new `sessionFile` and a valid `HANDBACK: Engineer DONE` plus `Commands:` / `Checks-After-Last-Write:`, returns `account: "blocked"`, `attempt: 2`, `blocked: true`, `assignment: "peer-9"`. The valid handback is refused and the entry is written `blocked`.

Fix: append `identity.generation` (default `0`) to the key, and reject a stored record whose `generation` differs instead of counting it as a prior attempt. Add a test: an invalid generation 1 followed by a valid generation 2 of the same `peerId` must account `stopped`, attempt 1.

## P2

### P2-1. AC 5 is not met: the pi stop path never measures context through the pi API

Bead acceptance criterion 5 is "Context measured through the pi API". `rg` over `scripts/core/subagent-stop.mjs` finds no `usage_context`, `contextWindow`, token or context read. `handlePi` (`:627-721`) decides only handback validity, binding and the stop account. The new test's "AC 4-5" case (`test/pi/core-handback.test.mjs:324`) only asserts that a pi transcript reader is not called and that `spawnMode` comes from `workflow.spawnMode`. That is AC 4. Nothing in the test calls or stubs a pi context API.

Fix: either read context usage from the host-injected pi API inside `handlePi` (for example `host.context.usage(sessionFile)`, returned on the pi result and covered by a test that fails if the stub is not called), or, if AC 5 belongs to a later bead, record that explicitly and stop citing it as covered by `test/pi/core-handback.test.mjs:324`. As written, the criterion is open.

### P2-2. `readTranscript` falls back to the CC head reader when the host reader throws, so a pi caller can still parse a transcript

`scripts/core/host.mjs:235-243`

```js
export function readTranscript(path, host, options = {}) {
  const read = host?.transcript?.read;
  if (typeof read === "function") {
    try {
      const out = read(path, options);
      if (out && typeof out === "object") return out;
    } catch { /* fall through to the CC reader */ }
  }
  return readTranscriptHead(path, options);
}
```

`readSpawnMode` is correctly skipped for `host.kind === "pi"` (`scripts/core/subagent-stop.mjs:380`), so today's pi branch does not reach this. The seam the bead says is the only transcript read is not itself pi-safe: a thrown or non-object host reader is silently replaced by `readTranscriptHead`, which opens the path with `openSync` (`scripts/core/host.mjs:213`). A later caller that trusts "readTranscript is the only read, and it honors the host" will scan transcript text after a reader failure. The purity test (`test/pi/core-handback.test.mjs:114`) only checks that the core source contains no `readFileSync(input.agent_transcript_path)`, so this fallback is invisible to it.

Fix: when `host.kind === "pi"`, return the empty transcript (`{lines: [], entries: []}`) if the host reader is missing, throws, or returns a non-object. Do not call `readTranscriptHead` on pi.

## P3

### P3-1. A blocked assignment is matched back to the tracking row by `peer_id` only, so two generations of one peer can mark the wrong row

`scripts/core/subagent-stop.mjs:690-694`

```js
const agent = agents.find(a => a.id === agentId || a.agent_id === agentId
    || (identity?.runId !== undefined && (a.run_id === identity.runId || a.workflow?.runId === identity.runId))
    || (identity?.peerId !== undefined && a.peer_id === identity.peerId));
```

`find` returns the first match. After P1-2 is fixed, a new generation's terminal block can still set `status: "blocked"` on an earlier generation's row that shares `peer_id`, leaving the current `agent_id` running. The tracker writes both rows (`scripts/core/subagent-tracker.mjs`).

Fix: require `generation` (and `run_id` when both sides have one) to match before a `peer_id` hit, and prefer the `agent_id` match over the peer match.

### P3-2. The correction tests never give the two runs different `agent_id`s, so they do not pin "same child session, not the run id"

`test/pi/core-handback.test.mjs:393-428`. `piEvent` sets `agent_id: "agent-1"` (`:97-106`) for every stop, and the correction tests only change `last_assistant_message`. C6 (`CONTRACTS.md:102`) says the run id rotates and must not be the identity. A regression that keyed attempts on `agent_id` and reset the budget whenever it changed would still pass these tests.

Fix: in the correction and terminal-blocked tests, pass a second event with a different `agent_id` and the same `workflow.localSessionId` / `peerId`. Assert one `handbacks` entry and attempt 2.

## What holds

- CC output and ordering: rejected handback prints the historical block and the entry is already `stopped` (`test/pi/core-handback.test.mjs:142`); a valid handback prints nothing (`:173`); exploration mode still exempts `CONTEXT.md` and a missing label does not (`:192`).
- pi: spawn mode is metadata only (`:324`); missing and invalid first handbacks stay `pending-correction` with no final stopped write (`:363`); abort, missing identity, an ended workflow and an unknown role write nothing (`:379`, `:430`); a second invalid result is terminal `blocked` (`:412`); seat `Counts` and digest bind to the parent record (`:260`).
- `npm test` is 758/760 with only the two known environment failures.

REVIEW RESULT: FINDINGS P1=2 P2=2 P3=2
