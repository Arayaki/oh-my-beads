# P0 gate review, round 2 — Oh-My-Beads on pi (`ohmybeads-p8w`)

**Verdict: APPROVE WITH CHANGES.** Revision 1 closes the round-1 security overclaims and the tracker is consistent, but two blocking gaps remain: the detached completion authority is pinned to runner events no spike observed, and the new `npm run test:pi` command does not run the files the beads name. Do not close P0 or start V1 until both are fixed and this gate is re-run. No tracker edit was applied and no source or test file was changed.

Reviewed: `CONTRACTS.md` (Revision 1, 138 lines), `bead-changes.json` (34 updates, 4 creates `N1`–`N4`, 13 `deps_add`, 0 closures), spikes `S1.md`–`S11.md`, plan §10, the first external review `.pi-subagents/artifacts/b3330bce_reviewer_0_output.md`, and the live tracker (`br list --label pi-port` = 33 open; `br graph ohmybeads-0lz --dependencies` = 44 nodes / 107 edges). Line cites are `C:` contracts, `B:` bead-changes, `S<n>:` spikes, `Plan:` `.oh-my-beads/plans/pi-port.md`, `R:` the first review.

## Round-1 findings

### P1

1. **Preventive child barrier named without a runner — RESOLVED.** `C:51` and `C:125` drop the barrier claim: a child that never loads OMB "may run; zero authorized credit", and N4 "must not invent a runner barrier". `B` N4 AC0 says the same. Matches `S3:231` (missing OMB is silent; the child runs).

2. **MCP init before the model, unproven — RESOLVED as a proof obligation.** `C:76–78` no longer asserts the ordering was measured. Bootstrap is a V1 proof (`C:137`), and `B` `ohmybeads-0lz.5` AC0 requires the init receipt before the first protected dispatch without claiming the stock child is stopped from seeing its prompt. `S2:249` still stands: beads tools are unusable in a `tools:`-restricted child, which is why the private connection exists.

3. **Coordinator death and swallowed guard errors — RESOLVED.** `C:43–47` and `C:127` require a durable pending-before-dispatch quarantine, a hard `GUARD_ERROR` with zero receipts, and a kill-the-coordinator proof against a competing restarted holder. `B` N2 AC0 states the same command (`node --test test/pi/guard.test.mjs`).

4. **Async completion authority not selected — PARTIAL.** `C:94` and `C:128` now name one authority (`subagent:async-started` / `subagent:async-complete`, presentation separated). The names exist in the pinned runner (`pi-subagents` 0.34.0 `src/shared/types.ts:904–905`, emitted at `src/runs/background/async-execution.ts:808` and `src/runs/background/result-watcher.ts:193`). No spike observed either event. `S4:258–260,289` measured a different surface: the `subagent-notify` custom message plus `async-subagent-results/<runId>.json`, and recorded "no notify yet" as normal. See new P1.1.

5. **Post-check mutation treated as enforceable — RESOLVED.** `C:53` and `C:88` state S11's boundary: a `tool_call` allow binds OMB's handler position, a later extension can change `event.input`, deny still short-circuits, and `tool_result` is detection only. That matches `S11:161–168`. `C:84` also stops counting an unfenced Master or an operator shell as protected.

6. **Verdict promotion and close authorization mixed — RESOLVED.** `C:39–41,80` split the three: N3 returns a delivery receipt only, `ohmybeads-wpq` records a provisional seat, `ohmybeads-wms` promotes it, `ohmybeads-inv` authorizes close. `B` N3 AC1 forbids N3 from promoting a seat.

7. **Fence and Master shell overclaim — RESOLVED.** `C:84–88` reject a custom `shellCommandPrefix` / `shellPath` before execution, require the real Linux fence, and give the supported Master no model shell route (`bash` or `omb_bash`), including CLI close attempts. `B` `ohmybeads-a8h` AC0 and `ohmybeads-md4` AC0–AC1 assert canaries and "no raw Master shell". Matches `S10:163–210`. Operator commands, external clients and a child that failed to load OMB stay outside the claim (`C:84`).

### P2

1. **Event and session-reason map — RESOLVED as an explicit contract.** `C:11–25` maps every row, including root `startup/reload/resume`, child `startup/resume` (revival may arrive as `startup`), child `reload` invalidating readiness, and `new/fork` unsupported. The reason strings match the installed pi 1.7.0 docs (`docs/extensions.md:479,607`). S7 did not measure them (S7 is the tool-concurrency spike, `S7` result YES); the map is a contract, and `C:117` sends profile/revival evidence to N4 rather than claiming it was measured.

2. **Live model fallback — RESOLVED by narrowing.** `C:110–112` keep one role/default/root selection, record the actual fallback, and state that the stock detached `action:'resume'` branch does not forward per-call model, thinking, `turnBudget` or `timeoutMs`. Confirmed at `subagent-executor.ts:1154–1173`: that call passes `sessionFile: target.sessionFile` and omits `modelOverride`, `thinkingOverride`, `turnBudget` and `timeoutMs`, unlike the fresh launch at `1930`. `B` `ohmybeads-ots` AC2 and N4 AC1 require the matching and mismatching revival runs.

3. **Supervisor cut — RESOLVED, still gated.** `C:102–106` make it manual-only, token/time bounded, with no USD cap and no automatic launch, matching `S5` ("spend cap exists: no"). `B` `ohmybeads-t21` AC0–AC2 and `ohmybeads-p8w` AC2 keep the human yes/no; a missing or negative answer leaves the gate pending.

4. **CC suite and `npm test` — PARTIAL.** `C:5,116` and `B` `ohmybeads-ic3` keep `test/run-all.mjs` and the `npm test` script untouched and put pi tests under `test/pi/` behind a new `npm run test:pi`. The command as written does not run the files the beads name. See new P1.2.

5. **Root continuation and the validator input — RESOLVED.** `C:98–100` take the handback from the exact assigned child result, allow one root continuation per logical request, and keep an independent next root request. `S1:224–243` supports one continuation per settle and shows there is no engine cap, so the logical-request limit is OMB's. `B` `ohmybeads-wms` AC0–AC2 and `ohmybeads-0lz.5` AC2 name the commands and the cases.

### P3

1. **S2 alternatives not dispositioned — RESOLVED.** `C:74,137` say the direct/model-codemode route and a setup-written pi MCP config do not ship: direct was not usable in the restricted child (`S2:249`) and a second config would duplicate the one extension-owned server. Bootstrap and guarded dispatch stay V1 proofs.

### First external review (R #1–#11)

All eleven stay closed by the dispositions above. R #4 is the only one still open, and only through P1.4's successor (new P1.1): the transport is chosen, the detached event pairing is not yet evidence.

## Checks that passed

- `bead-changes.json` parses. 34 unique update ids, all present in the live graph. Creates `N1`–`N4`. Every `deps_add` target and every create `deps` entry resolves. `close_obsolete` is empty.
- Simulated blocking graph (existing 107 edges plus the 13 additions and the 4 create deps): **48 nodes, 0 cycles**.
- No bead promises the disproved properties. Fence text requires a real backend and rejects a custom shell prefix (`C:86–88`). Post-check mutation is detection, not prevention (`C:53`).
- Scope holds. CC entrypoints, outputs, aliases and `hooks/` stay (`C:5`, `B` `ohmybeads-ic3` AC1 "git diff hooks/ is empty"). No automatic Supervisor, no second MCP transport, no CC permission-rule parity.

## New findings

### P1

#### 1. Detached completion is pinned to events no spike observed, and the contract tells workers to build on them now

- **Evidence:** `C:94` says "listen to exact `pi.events` `subagent:async-started` and `subagent:async-complete`" and `C:128` marks that the fix for P1.4. `S4:206,258–260,289` measured `subagent-notify` (`notify.ts:101–113`, `triggerTurn: true`) and the `async-subagent-results/<runId>.json` handshake, and says a missing notify is normal. The two new events are emitted (`result-watcher.ts:193`, `async-execution.ts:808`), but nothing in S1–S11 records a payload, a correlation to parent/attempt/child session, or dedup. `C:35` and `B` N4 AC0 put the proof before gate closure, yet `C:100`, `B` `ohmybeads-q1a` AC1 and `B` `ohmybeads-wms` AC1 already assign workers to subscribe to those events and treat notification as presentation only.
- **Why it blocks:** a worker reading only `ohmybeads-q1a` plus `CONTRACTS.md` will implement a listener for events whose payload and ordering are unread source, while the only measured completion path (the notify message and the result file) is demoted. If N4 finds the events do not correlate, the beads written against them are wrong and V1 is already specified on them.
- **Exact fix:** in `C:94` and `C:128`, mark `subagent:async-started` / `subagent:async-complete` as an N4 hypothesis, not the authority. State the measured fallback explicitly: until N4 records the payload and the parent/attempt/child correlation, detached completion authority is the `async-subagent-results/<runId>.json` file filtered by the bound run id (`S4:258–260`), and `subagent-notify` is presentation. In `B` `ohmybeads-q1a` AC1 and `B` `ohmybeads-wms` AC1, change "subscribe to the pinned events" to "subscribe to whichever authority N4 records". Leave N4 AC0 as the proof; it already says to return to P0 if the binding is not achievable.

#### 2. `npm run test:pi` does not run the tests the beads require

- **Evidence:** `C:116` and `B` `ohmybeads-ic3` set `npm run test:pi` to `node --test test/pi/*.test.mjs`. Node's test runner does not expand globs, and that glob is one directory level. The acceptance commands are nested or extensionless: `B` `ohmybeads-0s8` AC1 runs `test/pi/host.test.mjs` and `test/pi/toolmap.test.mjs`; `B` `ohmybeads-md4` AC0–AC1 run `test/pi/fence.test.mjs` and `test/pi/fence/live.test.mjs`; `B` N1 AC0 runs `test/pi/workflow.test.mjs`. `test/run-all.mjs:21` only loads `test/*.test.mjs`, so these files are also outside `npm test`, by design (`C:116`).
- **Why it blocks:** `ohmybeads-ic3` AC0 says a green `npm run test:pi` is the pi bar. As specified it runs none of the nested files and, without a quoted expansion, none at all. A worker can satisfy the bead with an empty run while every other bead's command is unrun.
- **Exact fix:** in `C:116` and `B` `ohmybeads-ic3` AC0, replace the command with `node --test test/pi/**/*.test.mjs` quoted so the shell expands it, and add one line: every `node --test` path in `bead-changes.json` must match that pattern. Point `B` `ohmybeads-md4` AC1 at `test/pi/fence/live.test.mjs` under the separate live command already named in `C:116` (`node --test test/pi/live/*.test.mjs`), not under `test:pi`.

### P2

#### 1. V1 acceptance has no command and names production components the description says not to build

- **Evidence:** `B` `ohmybeads-0lz.5` description says "do not wait for production N1–N3/P1" and "build only enough isolated scaffolding". Its AC0–AC2 (608, 688 and 331 characters) require private MCP bootstrap, foreground admission through `sessionDir/run-0/session.jsonl`, a restarted root epoch, candidate guard contention and coordinator death, and name no command. `C:117–119` say V1 is the integration proof but also name no command for it.
- **Exact fix:** add one acceptance line to `B` `ohmybeads-0lz.5`: "Record the exact command and exit code for each AC0–AC2 case in the vertical-slice report; a case with no command is not met." In AC0, replace "close uses the original Master connection" with "close uses the fixture connection the scaffolding owns", and leave the real original-connection close in `B` N3 AC0 and `B` `ohmybeads-inv`, which already own it.

#### 2. The `task` tool collision is measured and not in the contract

- **Evidence:** `S4:278–279`: with both tools present the model selects `task`, and "the pi shell must pin `subagent` (denylist `task` / `--exclude-tools`)". `C:51–70` list the supported tool sets and never mention `task`. `B` `ohmybeads-qrr` owns `setup omb` and does not name the denylist.
- **Exact fix:** add one sentence to `C:51`: "The launcher passes `--exclude-tools task` so the model cannot select the colliding `task` tool (`S4:278–279`)." Add to `B` `ohmybeads-qrr` AC0: "the generated launch command includes `--exclude-tools task`".

### P3

#### 1. Plan §10.2 still states the disproved completion and fence claims

- **Evidence:** `Plan:336–350` still say the parent `tool_result` carries the handback for both sync and async, and that the fence prefix is the pi control path. `S4:289` and `S10` disproved both. `C:1–3` say the contracts resolve §10, but the plan file still asserts them, and `B` `ohmybeads-0lz.5` AC3 forbids editing the plan.
- **Exact fix:** add one line to `C:114`: "Where plan §10.2 disagrees with S4 or S10, the spike and this contract win; the plan text is not edited in this port." No plan edit.

## Tracker notes (not findings)

Existing edges already block `ohmybeads-weo` on `ohmybeads-0lz.5` and `ohmybeads-p8w`, and `ohmybeads-0lz.5` on `ohmybeads-p8w`. The new `deps_add` entries (`ohmybeads-0lz.5` on `ohmybeads-0lz.4`, `ohmybeads-p8w` on N4, and the N1/N3 chains) keep V1 and P1 behind this gate and behind the N4 probe. N4 correctly depends on nothing and blocks the gate.

GATE RESULT: CHANGES P1=2 P2=2 P3=1
