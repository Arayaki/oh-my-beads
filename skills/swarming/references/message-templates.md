# beads_village Message Templates

Standard message formats for swarm and review coordination. All messages use beads_village's
`msg()` and `inbox()` tools. The orchestrator (Master) and Workers communicate
through this shared messaging system.

**Subject rule:** the label is the first token of `subj`. Use the exact subjects below and no others.
**Routing rule:** `to="all"` always (the server matches `to` to a reader's agent id, and every reader has a different id, so a role name would not arrive).
Routing is by `thread` and the subject label. Hooks never read `to`.
**Threading rule:** All per-bead messages MUST include `thread="<id>"` (the bead ID).
Swarm-wide broadcasts use no thread. This enables `inbox(thread="<id>", all=true)` to retrieve
the full conversation history for any bead.

---

## 1. Swarm Start Notification

**Sent by:** Orchestrator (Master)
**When:** After swarm readiness confirmed, before spawning Workers
**Thread:** None (swarm-wide)

```
mcp__beads-village__msg(
  subj="[SWARM START] <slug>",
  body="Swarm initialized.\n\nExecution model:\n- Workers self-route via ls(status='ready') + claim()\n- File coordination via reserve(mode, region)/release()\n- Report completions as [DONE] <id>, blockers as [BLOCKED] <id>\n- All per-bead messages must include thread='<id>'\n\nWorkers spawning: <N>\n\nEach Worker handles one bead: init, find a ready bead, claim, reserve (with a region for shared files), implement, report, release, stop.",
  to="all",
  global=true,
  importance="high"
)
```

---

## 2. Worker Completion Report

**Sent by:** Worker (Engineer)
**When:** After the bead is implemented and self-verified
**Thread:** `"<id>"` (the completed bead ID)

```
mcp__beads-village__msg(
  subj="[DONE] <id>",
  body="HANDBACK: Engineer DONE\nFeature: <slug>\nBead: <id>\nCandidate-Paths:\n- <path/to/file1>\n- <path/to/file2>\nDiff-Summary: <2-3 sentences>\nCommands:\n- <cmd> => exit <n>\nChecks-After-Last-Write: yes|no\nAcceptance:\n- [x] <criterion 1>\n- [x] <criterion 2>\nSelf-Check: <per changed mechanism, evidence or unknown>\nAssumptions: <list or none>\nRisks: <list or none>\nDependencies: <list or none>",
  to="all",
  thread="<id>"
)
```

After `[DONE] <id>` the Worker releases its files and makes no further writes until Master resumes it.

---

## 3. Worker Progress Checkpoint

**Sent by:** Worker (Engineer)
**When:** Context budget is about 75% used and the bead is not finished
**Thread:** `"<id>"`

```
mcp__beads-village__msg(
  subj="[CHECKPOINT] <id>",
  body="Progress: <what is done>\nRemaining: <what is left>\nState: <files touched, commands run, open questions>",
  to="all",
  thread="<id>"
)
```

---

## 4. Blocker, Reopen and Dependency Requests

**Sent by:** any Peer
**When:** Immediately upon discovering the condition
**Thread:** `"<id>"` (the affected bead ID)

```
mcp__beads-village__msg(
  subj="[BLOCKED] <id>",
  body="Missing: <what is missing>\nEvidence: <errors, file names, commands>\nDecision-Needed: <specific ask: file release, shared access with a region, user decision>",
  to="all",
  importance="high",
  thread="<id>"
)

mcp__beads-village__msg(subj="[REOPEN_REQUEST] <id>",
  body="Failed-Premise: <text>\nConsequence: <text>\nEvidence: <text>\nDecision-Needed: <text>", to="all", thread="<id>")

mcp__beads-village__msg(subj="[DEPENDENCY_REQUEST] <id>",
  body="Owner: <who or what must supply it>\nMinimum-Interface: <text>\nEvidence: <text>", to="all", thread="<id>")
```

The Worker stops on `[BLOCKED] <id>` (Master decides). Master's own `[BLOCKED] <id>` (section 8) has the body `Verdict: BLOCKED` and `Needs: <text>`.

---

## 5. File Conflict Request and Resolution

**Request sent by:** Worker. **Resolution sent by:** Orchestrator (Master). **Thread:** `"<id>"` (the requesting Worker's bead ID)

```
mcp__beads-village__msg(
  subj="[FILE CONFLICT] <path/to/file>",
  body="File conflict: Worker <N> needs a reserved file.\n\nRequested: <path/to/file>\nMy bead: <id>\nMy intended region: <function/lines/section I need to edit>\nReason needed: <why this file is required>\n\nSuggested resolution:\n1. Convert to shared locks with a region each (if editing different sections)\n2. Request holder release at safe checkpoint\n3. I stop and Master decides",
  to="all",
  importance="high",
  thread="<id>"
)

mcp__beads-village__msg(
  subj="Re: [FILE CONFLICT] <path/to/file>",
  body="Decision on file conflict for <path/to/file>:\n\nOption A (shared access): both re-reserve with mode='shared' and a region for their own edit scope.\nOption B (wait): the requester waits for the holder to release.\nOption C (release requested): the holder releases at its next safe checkpoint, the requester stands by.\nOption D (defer): the requester defers this change, Master creates a follow-up bead.",
  to="all",
  thread="<id>"
)
```

---

## 6. Overseer Broadcast and Pause

**Sent by:** Orchestrator (Master)
**When:** A shared correction or reminder is needed across the swarm, or the orchestrator context is heavy
**Thread:** None (swarm-wide)

```
mcp__beads-village__msg(
  subj="[OVERSEER] <short instruction>",
  body="Broadcast to all Workers:\n\n<instruction or correction>\n\nExamples:\n- Do not touch <file> until blocker <id> is resolved\n- New decision D7 locked: <summary>. Honor in all remaining work.\n- Build is broken, pause new beads until the fix bead completes.\n- Orchestrator checkpointing: finish your bead, report, stop. Resume artifact: .oh-my-beads/handoffs/swarming-checkpoint.md",
  to="all",
  global=true,
  importance="high"
)
```

---

## 7. Review Messages (Master and seats)

**Thread:** `"<id>"`. All `to="all"`.

| Subject | Sender | Body (one `Key: value` per line) |
|---------|--------|------|
| `[REVIEW-PLAN] <id>` | Master | `Round: <n>` `Bead-Risk: R<0-3>` `Risk: R<0-3>` `Downgrade-Reason: <text or none>` `Seats: <comma list or none>` `Reason: <text>`. Freezes the candidate and returns its hash. |
| `[APPROVE] <id>` | Reviewer seat | `Seat: <agent role>` `Round: <n>` `Candidate: <hash or unreported>` `Counts: P1=0 P2=<n> P3=<n>` |
| `[FINDINGS] <id>` | Reviewer seat | `Seat:` `Round:` `Candidate:` `Counts: P1=<n> P2=<n> P3=<n>` |

A seat verdict counts only for the current round while the candidate is frozen. A verdict from the main thread or from a Worker of the bead is ignored.

---

## 8. Master Verdicts

**Sent by:** Master (main thread only). **Thread:** `"<id>"`. `to="all"`.

```
mcp__beads-village__msg(
  subj="[ACCEPT] <id>",
  body="Verdict: ACCEPT\nRound: <n>\nCandidate: sha256:<hex>\nSeats-Returned: <seat>=<APPROVE|FINDINGS>,... (or SKIPPED)\nFindings-Ruled: <n or none>\nEvidence: <line>",
  to="all", thread="<id>"
)

mcp__beads-village__msg(
  subj="[CHANGES_REQUESTED] <id>",
  body="Verdict: CHANGES_REQUESTED\nRound: <n>\nRequired: <list with file:line citations>",
  to="all", thread="<id>"
)

mcp__beads-village__msg(subj="[BLOCKED] <id>", body="Verdict: BLOCKED\nNeeds: <text>", to="all", thread="<id>")
```

After `[ACCEPT] <id>`: `mcp__beads-village__done(id="<id>", msg="ACCEPT <candidate>")`.
After `[CHANGES_REQUESTED] <id>`, resume the Worker with `SendMessage`, first line `CHANGES_REQUESTED for <id> (round <n>):`.
Re-review a seat with `SendMessage`, first line `RE-REVIEW <id> ROUND <n> CANDIDATE sha256:<hex>`.

---

## 9. Phase Messages

**Sent by:** Master. **Thread:** none. `to="all"`.

```
mcp__beads-village__msg(subj="[ROUND-REVIEW] <slug> <k>", body="Seats: <list or none>\nReason: <text>", to="all")
mcp__beads-village__msg(subj="[ROUND-CLOSE] <slug> <k>", body="Phase: <n>\nIs-Final-Phase: true|false", to="all")
```

`[ROUND-CLOSE]` starts a Supervisor run when `supervisor.at` has `round`. Master never waits for it.

---

## Threading Summary

| Message Type | Thread Value | Rationale |
|-------------|-------------|-----------|
| `[SWARM START]` | (none) | Swarm-wide announcement |
| `[DONE]`, `[CHECKPOINT]`, `[BLOCKED]`, `[REOPEN_REQUEST]`, `[DEPENDENCY_REQUEST]` | `"<id>"` | Per-bead tracking |
| `[FILE CONFLICT]`, `Re: [FILE CONFLICT]` | `"<id>"` | Tied to requesting bead |
| `[REVIEW-PLAN]`, `[APPROVE]`, `[FINDINGS]`, `[ACCEPT]`, `[CHANGES_REQUESTED]` | `"<id>"` | Per-bead review tracking |
| `[OVERSEER]` | (none) | Swarm-wide correction or pause |
| `[ROUND-REVIEW]`, `[ROUND-CLOSE]` | (none) | Phase-wide |

Use `inbox(thread="<id>", all=true)` to retrieve the full conversation history for any bead.
Use `inbox(unread=true, all=true)` to check for new messages across all threads.
`all=true` is required: since beads-village 2.0 `inbox` hides the caller's own messages, and every subagent shares Master's MCP server (one agent id), so without it a Worker's or seat's message is not shown.
