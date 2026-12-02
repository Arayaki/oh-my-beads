# Round 2 review — ohmybeads-wpq / P1.6

Scope: unstaged CC shell, review-state and C2 contract diff, plus `scripts/core/post-tool-verifier.mjs` and `test/pi/core-results.test.mjs`. Applied the Supervisor’s option B for peer writes.

## Prior findings

| Round 1 | Round 2 | Evidence |
|---|---|---|
| P1-1 — receipt issuer keyed only by peer | **PARTIAL (P1)** | The newest generation wins, and the superseded-generation case is covered (`scripts/core/post-tool-verifier.mjs:220-239`, `test/pi/core-results.test.mjs:425-456`). Physical child-session binding still fails open; see finding 1. |
| P1-2 — peer writes workflow state | **PARTIAL (P1)** | The early peer return now skips the root tracking, session, memory and feedback writes (`scripts/core/post-tool-verifier.mjs:615-628`); ordinary peer events and the allowed bead effects have tests (`test/pi/core-results.test.mjs:683-768`). The peer still reaches root-only review transitions and workflow-wide health; see finding 2. |
| P2-1 — delivery sets `valid` before handback | **RESOLVED** | `valid` and `promoted` stay false; only `binds` is computed (`scripts/review-state.mjs:622-647`). The delivery and handback tests assert no promotion (`test/pi/core-results.test.mjs:336-356,536-572`). |

## Findings

### 1. P1 — P1-1 residual: the physical child session is not required to bind

- **Evidence / failing case:** `scripts/core/post-tool-verifier.mjs:193-205,229-239` accepts either missing session as a match and reduces a session ID and file to one value. The producer `scripts/core/subagent-tracker.mjs:60-77,128-129` does not put either physical session field in its row; the positive fixture does (`test/pi/core-results.test.mjs:105-110`). With a tracker-produced row for the current peer and generation, the receipt binds without a parent-issued session to compare. Even when both fields are supplied, equal IDs mask disagreeing files. This is not a test-only gap: the hook sets `binds: true` without establishing C1’s physical identity. `valid` and `promoted` still stay false.
- **Exact fix:** Read the parent-issued bound tuple (persist `localSessionId` and canonical `sessionFile` in the tracking producer if that remains the source). Require current generation, explicit peer ID (no `row.id` fallback), and matching nonempty child session ID and canonical file before returning an assignment. Reject a missing or contradictory physical key. Exercise a tracker-produced row in the receipt test, not only rows with hand-injected fields.

### 2. P1 — P1-2 residual: the peer path reuses the root-capable handler

- **Evidence / failing case:** `scripts/core/post-tool-verifier.mjs:586-590,622-625` uses `selection.isRoot` only to choose an early branch, then that branch calls the shared handler. At `:345,443-446,488-496`, protocol authority is still inferred from an empty `agentId`. The selector accepts a non-root identity with role and workflow but no `peerId` (`scripts/core/workflow.mjs:164-189`); a `[BLOCKED]` result for that identity reaches `applyBlock` and sets `status` and `decision` (`scripts/review-state.mjs:699-705`), rather than writing nothing. Even a fully identified worker's own `Write` in `changes_requested` changes `status` to `rewriting` (`scripts/core/post-tool-verifier.mjs:390`, `scripts/review-state.mjs:490-505`). And a peer `ls`/`inbox` or plain `msg` writes the workflow-wide poll or `msg_seen` state before any bead scope is established (`scripts/core/post-tool-verifier.mjs:349-361,407-412`; `scripts/review-state.mjs:137-149`). Reserve/write rows persist only `agent_id`, not the child session and generation required by C2 (`scripts/review-state.mjs:474-493`; `.oh-my-beads/history/pi-port/CONTRACTS.md:47`).
- **Exact fix:** Before allowing peer bookkeeping, require the verified current peer/session/generation tuple. Use a separate allowlisted peer branch for only reserve, write digest/void, and provisional seat delivery; take root protocol authority from `selection.isRoot`, never empty IDs. Keep peer health inside the affected bead, and store the verified tuple on its reserve/write entries. Add a peer-only write path or flag that preserves the digest and candidate void without changing `status`; leave CC transitions unchanged. Add regressions for a missing peer ID, a misbound child, a peer poll/plain `msg`, and a correction write that leaves `status`, `seats_returned` and `decision` unchanged.

### 3. P2 (new coverage gap) — no wrong child session test at matching peer and generation

- **Evidence / failing case:** `test/pi/core-results.test.mjs:385-479` tests another peer, an unknown generation and two rows with distinct generations. No test keeps the current peer and generation and varies only the physical session, so dropping the session comparison does not fail those tests.
- **Exact fix:** Add a current-generation case with the same peer, allow and stamped assignment, but a different `localSessionId`, plus a case with the same ID and a different `sessionFile`; require no workflow or review mutation for an unverifiable caller and verify the matching tuple is the positive control.

## Acceptance criteria

| Criterion | Result |
|---|---|
| Core exposes `handle()` | Met (`scripts/core/post-tool-verifier.mjs:569`). Per-call SLP context and host purity verified by `test/pi/core-results.test.mjs:207,293,315`. |
| `npm test` green | Pending parent verification; deliberately not run by this seat. Focused test: 16/16. `npm run test:pi`: 174/174. |
| No test output changes | `git diff --stat hooks/` empty; no existing tests changed. Focused CC shell parity passes for success, failure, clipping, invalid stdin and clipping configuration (`scripts/post-tool-verifier.mjs:25-35`, `test/pi/core-results.test.mjs:225-280`). Whole-suite CC parity is pending the parent run. |
| Required scenarios | Repeated/interleaved warnings, actual-vs-allowed input/issuer drift, partial reserve, absent Counts/digest, wrong peer/generation, invalid/aborted handback and matching validation are covered (`test/pi/core-results.test.mjs:293-580`). No delivery publishes a pi verdict. The handback match tests the validation seam only; the promotion owner is downstream. Physical identity and peer write scope still need the fixes above. |

Validation: `br show ohmybeads-wpq --json`; read-only scope/status/diff checks; `node --test test/pi/core-results.test.mjs`; `npm run test:pi`. Scoped `git diff --check` passed; `git diff --cached --name-only` was empty. Only this report was written by the reviewer.

REVIEW RESULT: FINDINGS P1=2 P2=1 P3=0
