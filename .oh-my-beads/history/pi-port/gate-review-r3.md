# P0 gate review, round 3 — Oh-My-Beads on pi (`ohmybeads-p8w`)

**Verdict: APPROVE WITH CHANGES.**

Round 2's two blocking items and both required corrections are closed, and the tracker stays consistent. One new blocking item: the plan's own override rule and the contract's precedence sentence point opposite ways, so a worker that reads the plan plus one bead can still implement the transport and the resume identity that the spikes disproved. Everything else found this round is a correction, not a blocker.

## Round-2 findings

GATE RESULT: CHANGES P1=2 P2=2 P3=1

### P1

1. **Detached completion pinned to events no spike measured — RESOLVED.** `CONTRACTS.md:96` now binds detached completion to the two things `spikes/S4.md:206,208,258` measured: the `subagent-notify` message (`triggerTurn: true`) and the copied `async-subagent-results/<runId>.json`. It names `subagent:async-started` and `subagent:async-complete` as an N4 hypothesis and forbids listening for them. The pinned runner does emit both (`pi-subagents/src/shared/types.ts:904-905`, `src/extension/index.ts:558-559`), so the "hypothesis" wording is accurate rather than a denial. `bead-changes.json` N1 and N4 repeat the same rule, and no other bead mentions the events.

2. **`npm run test:pi` does not exist and the cited command exits 0 on an empty match — RESOLVED.** `package.json:19` now defines `test:pi` as `node test/pi/run.mjs`, and `ohmybeads-ic3`'s description says that runner walks `test/pi/` recursively and fails when it finds no `*.test.mjs`. The old glob is explicitly rejected there.

### P2

1. **V1 acceptance has no command and names production components — RESOLVED.** `ohmybeads-0lz.5` AC0–AC3 each name a command and a recorded exit code, and AC1 says a case with no command is not met. Its description confines the slice to one throwaway script under `spikes/v1/`, never imported by `pi/` or `scripts/`, and says it stubs N1, N2, N3, `ohmybeads-wms` and `ohmybeads-qrr` with fixture doubles.

2. **Tool-name collision has no owner — RESOLVED.** `CONTRACTS.md:53` assigns `--exclude-tools task,subagent` to the launcher and the readiness refusal to `ohmybeads-qrr`, whose AC1 checks "direct MCP/config conflicts" and refuses readiness. The attribution of `task` is wrong; see new P2.1.

### P3

1. **`pi-port.md` still states the superseded decisions — PARTIAL.** `ohmybeads-p8w` AC1 now says the gate record captures the changes "without rewriting pi-port.md", so the stale text is intentional. What is missing is a precedence statement inside the plan, and that gap is now blocking. See new P1.1.

## First external review (R #1–#11)

All eleven stay closed. R #4's open half was the detached event pairing, which round 2's P1.1 tracked and this round's P1.1 closes.

## Checks that passed

- `bead-changes.json` parses. 34 update ids, 33 of them in `br list --label pi-port` and the 34th, `ohmybeads-0lz.1`, a closed spike bead confirmed with `br show`. Creates N1–N4. Every `deps_add` target and every create dependency resolves. `close_obsolete` is empty.
- Blocking graph of the live beads plus the 13 added edges and the 4 create dependencies: 48 nodes, 0 cycles. The eleven blockers outside the pi-port label are the closed S1–S11 spike beads.
- No bead promises the disproved properties. The fence text requires the real Linux fence and rejects a custom shell prefix (`CONTRACTS.md:86-88`, backed by `spikes/S10.md`). Post-check mutation stays detection (`CONTRACTS.md:55`, backed by `spikes/S11.md`).
- Scope holds. CC entrypoints, outputs, aliases and `hooks/` stay (`CONTRACTS.md:5`, `ohmybeads-ic3` AC1 "git diff hooks/ is empty"). No automatic Supervisor, no second MCP transport, no CC permission-rule parity.

## New findings

### P1

#### 1. The plan and the contract each say they win, so the disproved transport and resume identity are still live instructions

`plans/pi-port.md:323` is titled "Sửa theo review (thắng các mục trên khi mâu thuẫn)" — section 10 wins where it conflicts with earlier sections. `CONTRACTS.md:3` then says the opposite: "Where they differ, this revision is the proposed implementation contract." `ohmybeads-p8w` AC1 makes the staleness deliberate by requiring the changes to be captured "without rewriting pi-port.md".

Two rows in section 10 contradict both the spikes and the revision:

- `plans/pi-port.md` §10.1 C1 says a child has a stable identity "cùng đích resume `(runId, index)`". `spikes/S9.md:160` records that resume does not keep `runId` (async `fc53fdbc…` → `99ceb82a`, same session), and `CONTRACTS.md:31` correctly demotes that sentence to superseded. A worker reading the plan still keys peer identity on the run id.
- `plans/pi-port.md` §10.1 C4 still names "MCP direct của pi" with config in `~/.pi/agent/mcp.json` / `.pi/mcp.json` as the transport candidate. `CONTRACTS.md:74-76` and `CONTRACTS.md:139` drop that route and keep one extension-owned private stdio connection. A worker reading the plan builds the second bridge the review forbade.

**Exact fix:** add one line under `plans/pi-port.md:323` reading "Superseded by `.oh-my-beads/history/pi-port/CONTRACTS.md` (Revision 1); where they differ, CONTRACTS.md wins." That is a one-line precedence marker, not a rewrite, so change `ohmybeads-p8w` AC1 from "without rewriting pi-port.md" to "without rewriting pi-port.md beyond a one-line precedence pointer to CONTRACTS.md".

### P2

#### 1. The `task` collision is blamed on a built-in tool pi 1.7.0 does not ship

`CONTRACTS.md:53` says "pi 1.7.0 ships a built-in `task` tool (S4:278)". `spikes/S4.md:23` says the tool came from a separately installed package, `npm:@heyhuynhgiabuu/pi-task`, and `S4.md:251-252` describes a collision between two extensions on that host. pi 1.7.0's own dependency list has no `pi-task`, and its `dist/core/tools/` has no task tool. `--exclude-tools` itself is real (`docs/cli.md:125`).

The consequence is small but concrete: `ohmybeads-qrr` refuses readiness "when either name is still callable" (`CONTRACTS.md:53`). On a clean profile where `pi-task` is not installed, `task` is simply absent, so a doctor that treats "not callable" as a failure blocks a good profile.

**Exact fix:** in `CONTRACTS.md:53` replace "pi 1.7.0 ships a built-in `task` tool (S4:278)" with "a host-installed `pi-task` package registers a `task` tool (`spikes/S4.md:23,251`); pi 1.7.0 does not ship one". In the same sentence change the doctor rule to "refuse readiness when `subagent` is callable, and exclude `task` when it is present; an absent `task` is not a failure."

### P3

#### 1. `ohmybeads-0lz.4` asks for a disposition table of 13 findings, and there are 18

`bead-changes.json` `ohmybeads-0lz.4` AC0 says "The final disposition table lists all 13 gate findings." Round 1 closed with 13 findings (7 P1, 5 P2, 1 P3) and round 2 added 5 more (2 P1, 2 P2, 1 P3). `CONTRACTS.md:128-139` already has rows for all 18. The acceptance line is the only place still saying 13, and it is the bead's own done check.

**Exact fix:** in `ohmybeads-0lz.4` AC0 replace "all 13 gate findings" with "all 18 gate findings (13 from round 1, 5 from round 2)".

GATE RESULT: CHANGES P1=1 P2=1 P3=1
