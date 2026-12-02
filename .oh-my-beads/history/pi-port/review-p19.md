# P1.9 review — ohmybeads-yp8

Candidate: unstaged `scripts/bash-beads.mjs` and untracked `test/pi/core-isolation.test.mjs`. Other worktree changes were excluded. No staged files; no diff under `hooks/` or in the CC shell.

## Findings

### P1-1 — Default transcript reader is shared between hosts

- Evidence: `scripts/core/host.mjs:92,124` puts the same mutable reader object on every default host, including pi. `scripts/core/host.mjs:248–260` invokes the function from that object. In a read-only Node probe, replacing a CC host's `transcript.read` caused a separately constructed pi host to return the CC host's sentinel transcript entries. Even without a mutation, a pi host without an injected reader gets the ambient CC reader rather than the missing-reader result described at line 251.
- Fix: Allocate a fresh `{ read: readTranscriptHead }` for each CC host and set the default pi reader to `null`; leave explicitly injected readers alone. Add a regression that modifies one default CC reader, verifies a second CC host still reads its own fixture, and verifies pi without an injected reader returns the missing-reader result.

### P1-2 — Public mutable collections still change later calls' policy and defaults

- Evidence: `scripts/config.mjs:30,47–49,54–78,100–107` copies **returned** config correctly, but the copied-from seeds are mutable exports. In an isolated process, modifying `DEFAULT_MODELS.master` and appending to `DEFAULT_SUPERVISOR.at` changed a different host's subsequent config. `scripts/core/workflow.mjs:32,85` freezes a `Set` object, not its membership: changing membership changed root classification for the same marker-free identity. The same probe confirmed that deleting a member of `BEAD_READ_SUBS` changes later `isBeadRead()` results (`scripts/bash-beads.mjs:23,50`). Analogous public live tables are `FENCE_LAUNCHERS` (`scripts/bash-beads.mjs:310,904`), `SEAT_NAMES` (`scripts/review-state.mjs:436,452,597`), and supervisor `TERMINAL` (`scripts/supervisor-launch.mjs:59,389,505`). The source scan at `test/pi/core-isolation.test.mjs:68–75` cannot catch mutations through exports.
- Fix: Freeze each `DEFAULT_*` seed, including `DEFAULT_SUPERVISOR.at`, while retaining existing copies returned to callers. Replace the exported live policy sets with read-only membership views backed by private data (keep export names, lookup and iteration), and freeze the exported `STATUS` array (`scripts/review-state.mjs:21`). Test attempted mutation of the exported seeds and sets, then assert later host decisions/defaults are unchanged.

### P2-1 — The CC shell scan in the shared enforcer discards the supplied host home

- Evidence: `scripts/core/pre-tool-enforcer.mjs:49,363,437` adapts CC hosts to `undefined` before calling `beadCliCalls`; `scripts/bash-beads.mjs:288,962` then expands `~` using ambient `homedir()`. With an active CC fixture and a script present only in the injected home, the enforcer allowed the peer's script call, while the pi host with the same home and fixture denied it. This is a host contract gap, not a regression in ordinary CC shell output: the ordinary wrapper's `ccHost()` supplies the OS home (`scripts/pre-tool-enforcer.mjs:26`).
- Fix: Pass the actual `host` through both `beadCliCalls` call sites, which already accept it; when checking fence launchers, pass the actual `host` at `scripts/core/pre-tool-enforcer.mjs:651` for the same path semantics. Pin different CC and pi homes with the same script name and distinct contents in the interleaving test.

### P2-2 — The interleaving fixture does not distinguish the project state or exercise either clock

- Evidence: `test/pi/core-isolation.test.mjs:137–165` alternates two hosts, but both state files are active, both see identical commands, and neither event queries `host.now()`. Swapping the two clocks or loading either active session would leave all expected outcomes unchanged. The path/diagnostic check uses path-free outcomes and excludes `omb-home` from the file assertions (`test/pi/core-isolation.test.mjs:167–173`), so it would miss changes to either actual session state file. The cache TTL test supplies different numeric timestamps directly; it does not exercise either enforcer host's clock (`test/pi/core-isolation.test.mjs:265–275`).
- Fix: Give the active and inactive projects different expected gate outcomes; interleave a path-sensitive case with different expected keys and a root `Edit` with controlled session timestamp/mtime and clocks on opposite sides of the 12-hour limit (`scripts/core/pre-tool-enforcer.mjs:574–594`). Assert each diagnostic's expected key or path and compare relevant `omb-home` file contents before and after every no-write event.

## AC table

| Acceptance criterion | Status | Evidence |
|---|---|---|
| Inventory of module-level variables and disposition in commit message | Pending, inventory incomplete | No candidate commit to inspect. No residual top-level `let`/`var` was found; the remaining live defaults, policy sets and reader are above. `PARAM_ENTRY_RE` (`scripts/bash-beads.mjs:473–483`) does mutate `lastIndex`, but every match sets it from the local cursor before executing; no shared cursor value influences the next call. `HANDBACK_RE` is read via `matchAll`, which does not advance the original (`scripts/core/subagent-stop.mjs:184,201`). |
| Repeated-call test passes | Met | `test/pi/core-isolation.test.mjs:85–113` tests alternating calls and real synchronous re-entry. The nested case independently reproduced the wrong key on HEAD and the correct null key on the candidate. |
| `slpContext` lives for one call | Met | The equivalent `sessionContext` is returned afresh (`scripts/core/pre-tool-enforcer.mjs:337–345`); `loc`, `memo`, `record`, and `x` are local to `handle` (`scripts/core/pre-tool-enforcer.mjs:698–746`). Verified-root writes and peer identity by child session + generation are preserved, independent of rotating run ID (`scripts/core/pre-tool-enforcer.mjs:719–735`; `scripts/core/subagent-stop.mjs:623–627`). |
| Repeated calls on one project and interleaved hosts | Partial | Both sequences run (`test/pi/core-isolation.test.mjs:133–209`); interleaved assertions do not prove the claimed state/clock/path isolation (P2-1, P2-2). |
| Supervisor 60 s cache belongs to the file | Met | `scripts/supervisor-launch.mjs:64,154–169,342–346` reads/writes `supervisor.json` using the launch host clock. `test/pi/core-isolation.test.mjs:257–283` checks cross-project miss, TTL boundary, and file deletion. |
| Validation and CC parity | Partial | `node --test test/pi/core-isolation.test.mjs`: 9/9. `node test/guard.test.mjs`: 133/133, including an expected gate-error warning from the malformed-data fixture. Full `npm test` not run per reviewer scope. `hooks/` and CC shell unchanged. The bash-beads exported signatures are unchanged; 12 representative CC enforcer JSON outputs (10 denies) matched HEAD byte-for-byte, including git settings, aliases and environment cases. |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-2","status":"satisfied","evidence":"Findings, exact fixes, AC evidence, focused results and HEAD comparison are recorded above. Criterion-1 is not yet satisfied."}
  ],
  "changedFiles": ["scripts/bash-beads.mjs"],
  "testsAddedOrUpdated": ["test/pi/core-isolation.test.mjs"],
  "commandsRun": [
    {"command":"br show ohmybeads-yp8 --json","result":"passed","summary":"Read bead and six acceptance items."},
    {"command":"node --test test/pi/core-isolation.test.mjs","result":"passed","summary":"9/9 passed."},
    {"command":"node test/guard.test.mjs","result":"passed","summary":"133/133 passed."},
    {"command":"git diff --check -- scripts/bash-beads.mjs; git diff --stat hooks/; git diff --cached --name-only","result":"passed","summary":"No whitespace errors, hook diff or staged files."},
    {"command":"Read-only inline Node probes against HEAD and the candidate","result":"passed","summary":"12 parser and CC enforcer outputs matched; the HEAD reentrancy leak and residual shared host/config/policy state were reproduced."}
  ],
  "validationOutput": ["9/9 isolation tests and 133/133 guard tests passed.","12 tested CC enforcer outputs matched HEAD byte-for-byte, including 10 deny outputs.","Full npm test intentionally not run in this review."],
  "residualRisks": ["Default transcript reader and public policy/default collections can affect a different host or later request.","CC path adapter can substitute the ambient home for the supplied home.","Interleaving tests cannot detect several clock/path/ledger routing regressions."],
  "noStagedFiles": true,
  "diffSummary": "Move the git doubt key into beadCliCalls's scan context; add nine isolation checks.",
  "reviewFindings": ["P1: scripts/core/host.mjs:92,124 — shared default transcript reader.","P1: scripts/config.mjs:30,47–49 and scripts/core/workflow.mjs:32 — exported mutable defaults and policy.","P2: scripts/core/pre-tool-enforcer.mjs:437 — CC path helper drops supplied host.","P2: test/pi/core-isolation.test.mjs:137–173 — clock/state/path insensitivity in interleaved test."],
  "manualNotes": "The commit-message inventory and the full suite remain for the parent; no source, test, plan, tracker, or git changes were made by this review."
}
```

REVIEW RESULT: FINDINGS P1=2 P2=2 P3=0
