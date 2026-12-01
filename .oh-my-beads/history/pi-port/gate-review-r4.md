# P0 gate review, round 4 — Oh-My-Beads on pi (`ohmybeads-p8w`)

**Verdict: APPROVE WITH CHANGES.**

Read-only review. Tracker commands were `br list --label pi-port --json --limit 0`, `br show <id> --json`, `br dep cycles`, `br ready --label pi-port`. No write to the tracker.

Round 3's three items are fixed, the S12 amendments match `spikes/S12.md` and do not contradict C1–C6, and the graph is sound. One new P2: the S12 detached-join rule is written into `ohmybeads-ots` (the model-config bead) and not into the bead that builds the runner binding.

## Round-3 items

### 1. RESOLVED — `task` collision owner and doctor readiness

`CONTRACTS.md:53` names the owner and the mechanism: the tool-name collision is pi-subagents' built-in `task`, and OMB's own `exclude-tools` entry is what hides it. The same sentence says doctor fails readiness when `task` is still callable, so readiness is a doctor check and not only a prose note. `ohmybeads-qrr` AC carries the matching command: `node --test test/pi/doctor.test.mjs` plus the installed doctor, asserting the collision is hidden and that doctor fails readiness when `task` stays callable.

### 2. RESOLVED — C4 no longer offers a direct MCP transport

`CONTRACTS.md:74-76` defines one transport: one extension-owned private stdio connection, and says a direct MCP transport is not a V1 path. `CONTRACTS.md:139` records why: S2's direct transport failed for a restricted child, and a second config written by setup would override or duplicate the sole extension-owned server. `ohmybeads-0lz.8` AC says the same: "S2 direct/model-codemode and setup-written pi config alternatives are not shipped."

### 3. RESOLVED — disposition count is 18

`ohmybeads-0lz.4` AC item 7 now reads "The final disposition table lists all 18 gate findings (13 from round 1, 5 from round 2)." `CONTRACTS.md:128-139` has one row per finding, 18 rows.

### Required correction — RESOLVED

`plans/pi-port.md:323` is now one line: "Một dòng chỉ sang `.oh-my-beads/history/pi-port/CONTRACTS.md`: khi mâu thuẫn, CONTRACTS.md thắng mục này." The old body of section 10 is gone, so a worker cannot follow a stale plan paragraph against the contracts.

## S12 amendments check

`spikes/S12.md:277` records `SPIKE S12 RESULT: YES`. `CONTRACTS.md:141` says the amendments win over earlier text. Each bullet matches the spike:

| Amendment | Contract | Spike evidence | Fits C1–C6 |
|---|---|---|---|
| C1, bootstrap timing | `CONTRACTS.md:143` | `S12.md:182-183` shows `contact_supervisor` declared at `session_start` and gone at `before_agent_start`; `S12.md:248-250` asks for the bootstrap before the first provider request | Tightens C1, does not contradict it |
| C3, hidden `subagent` | `CONTRACTS.md:144` | `S12.md` conclusion: keep `subagent` active, hide it with `prepareLoadout().hiddenDeclarations`, and deny every raw call without the nested permit | Matches C3's existing permit rule |
| C6, detached join | `CONTRACTS.md:145` | `S12.md:207-210`: `id ?? runId`, canonical `sessionId` against the parent session file, `sessionFile` pinned, copy before unlink, never close on notify | **Overrides** C6 line 96. See finding P2.1 |
| C6, `wait` | `CONTRACTS.md:146` | `S12.md` open issue 5: `wait` returns before the job is registered | Matches C6 line 98, which already says `omb_wait` reads the OMB receipt, not the runner's `wait` |
| Revival | `CONTRACTS.md:147` | `S12.md:221` and open issue 2: `resume` ignores a model override and drops `turnBudget` | New rule; the Model config section (`CONTRACTS.md:112-114`) does not say otherwise |
| Async preallocation | `CONTRACTS.md:148` | `S12.md:273-274` | New constraint; nothing earlier claims async `sessionDir` preallocation |

No contradiction with C1–C5. The only clash is inside C6, and the contract itself says line 141 wins.

`ohmybeads-0lz.7` AC item 2 carries the revival half: "Revival re-validated like a fresh launch (model, thinking, sessionFile from the revival ack); mismatch refused; OMB-side turn cap for revivals (CONTRACTS.md S12 amendments)."

`ohmybeads-ots` AC item 7 carries the join half: "Detached join per CONTRACTS.md S12 amendments: copy result file before unlink, key id??runId + canonical sessionId path + sessionFile, refuse duplicate/missing/altered file, never close on notify text, never sequence on wait." It also carries the model/thinking/budget half in its rewritten launch item. So both beads name the amendment text. Where the join item sits is the problem in P2.1.

## Tracker check

- `br dep cycles` → "No dependency cycles detected."
- `br ready --label pi-port` → exactly one ready issue, `ohmybeads-p8w`.
- `ohmybeads-p8w` depends on `ohmybeads-0lz.4` and `ohmybeads-0lz.9`. Both are closed, and so is every spike they depend on (`0lz.1`, `0lz.2`, `0lz.3`, `vb2`, `avr`, `vc7`, `x0v`, `qju`, `zba`, `3i9`, `f08`). Nothing blocks the gate except itself.
- Closing `p8w` unblocks `ohmybeads-0lz.5` (vertical slice), whose only other dependency is the epic `ohmybeads-0lz`. `0lz.5` then blocks `ohmybeads-weo` (P1.1), which blocks the rest of P1. So the first implementation work is reachable in the order the gate asks for.
- 35 open pi-port issues. Setting aside the epic `ohmybeads-0lz` and the gate `ohmybeads-p8w`, every open implementation bead has acceptance criteria that name a concrete command: `node --test test/pi/<file>.test.mjs`, `npm test`, `npm run test:pi`, `docs.test.mjs`, or an installed/live check. Two beads have no shell command and do not need one: `ohmybeads-te8` (a written manual-scenario matrix, checked by reading it) and `ohmybeads-nn6` (docs, checked by `docs.test.mjs` passing).

## New findings

### P2.1 — the S12 detached-join rule is on the model-config bead, not the runner bead

`CONTRACTS.md:145` is a runner rule: copy the result file before the runner unlinks it, key the join on `id ?? runId` plus a canonical parent `sessionId` path plus `sessionFile`, refuse a duplicate, missing or altered file, and never close a slot on `subagent-notify` text. `CONTRACTS.md:96` still says the older thing, that the result file "holds `id`, `sessionId`, `sessionFile`, `asyncDir` and per-child `sessionFile`, which is enough to join." Line 141 makes line 145 win, but a worker reads the bead in front of them, not the precedence clause.

The only acceptance line that states the join rule is `ohmybeads-ots` AC item 7. `ots` is "P4b: pi.models config in config.mjs" (`test/pi/models.test.mjs`), and it depends on `ohmybeads-93d`, `ohmybeads-0lz.8`, `ohmybeads-0s8`, `ohmybeads-rv3`. The runner binding is `ohmybeads-0lz.7`, "Bind authenticated pi runner attempts and child acknowledgements," and its AC mentions S12 only for revival re-validation (model, thinking, `sessionFile`, turn cap). `ohmybeads-wms` (P3.5, handback and root Stop) says "detached correction with another pending run" and "duplicate/missing/wrong" but never states `id ?? runId`, the canonical `sessionId` path, or the copy-before-unlink rule.

So the worker who builds the binding (`0lz.7`, then `wms`) can implement the `CONTRACTS.md:96` join, and the worker who owns `ots` is told to test a join their bead does not build. The rule is real and evidenced; it is filed on the wrong bead.

**Exact fix:** move the detached-join acceptance line off `ohmybeads-ots` and onto `ohmybeads-0lz.7` (the binding) with `ohmybeads-wms` (the handback) citing it, and add one sentence to `CONTRACTS.md:96` pointing at line 145 for the key shape (`id ?? runId`, canonical parent `sessionId` path). Leave the revival and model/budget lines on `ots` and `0lz.7`, where they already are.

No P1. No P3.

GATE RESULT: CHANGES P1=0 P2=1 P3=0
