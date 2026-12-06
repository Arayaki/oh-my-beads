---
name: swarming
description: >-
  Orchestrates parallel Worker agents for feature execution. Use after the
  validating skill approves execution in parallel mode. Initializes coordination
  via beads_village messaging, spawns self-routing Workers, monitors for
  completions/blockers/file conflicts, coordinates rescues and course corrections,
  and hands off to Phase 6 review when all beads are closed. The orchestrator
  TENDS — it never implements beads directly.
---

<Purpose>
The Swarming Orchestrator launches and manages parallel Worker agents. It replaces
the simple "spawn one Worker at a time" loop of sequential mode with a concurrent
execution model where multiple Workers self-route through the bead graph using
beads_village's dependency-aware filtering, shared/exclusive file reservation with
regions, and threaded messaging.

The orchestrator's job is to TEND the swarm: launch workers, monitor coordination via
threaded beads_village messaging, handle escalations, resolve file conflicts, and keep
the swarm moving. It never implements beads directly.
</Purpose>

<Use_When>
- Execution mode is "Parallel" — either auto-selected by the deterministic DAG rule (`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths) or chosen/overridden by the user at `GATE 2` / `GATE 3 <phase>`
- All beads are validated and approved for execution
- `>= 3` total beads exist AND `>= 2` ready beads have `0` overlapping reserved file paths
</Use_When>

<Do_Not_Use_When>
- Execution mode is "Sequential" (auto-selected when `< 3` total beads OR `< 2` ready disjoint beads, or chosen by the user) — use the standard Master Phase 5 sequential loop instead
- Only 1-2 beads exist (`< 3` total beads; sequential is simpler and sufficient)
- Fewer than 2 ready beads have `0` overlapping reserved file paths (e.g., strict chain or overlapping file scopes with no parallelism opportunity)
</Do_Not_Use_When>

<Why_This_Exists>
Sequential execution wastes time when beads are independent. A swarm of Workers
claiming beads from the live graph, coordinated through beads_village's shared/exclusive
file locks with regions and threaded messaging, executes faster while preventing
conflicts. The orchestrator adds intelligent oversight: conflict resolution, blocker
handling, broadcast corrections, and graceful context checkpoint when the coordinator's
context gets heavy.
</Why_This_Exists>

<HARD-GATE>
## Concurrency Safety — Non-Negotiable

**Every file edit MUST be preceded by a successful `reserve()`.** Workers MUST call
`mcp__beads-village__reserve(paths, reason="bead:<id>", ttl)` before editing ANY file. If reservation
fails (file locked by another Worker), the Worker MUST report `[BLOCKED] <id>` and stop (Master decides).
The reservation is the review boundary: the candidate hash covers exactly the granted paths. Editing without a reservation is a gate violation — no exceptions.

**Every Worker turn MUST end with `release()`.** After `[DONE] <id>`, Workers
MUST call `mcp__beads-village__release()` to unlock all held files. Failing to release
holds up the entire swarm. The orchestrator MUST verify via `reservations()` that no
stale locks remain.

**Shared locks always require a `region`.** When two Workers need the same file, use
`mode="shared"` with a non-empty `region` describing the edit scope (function name, line range,
or module section) so beads_village can detect overlapping edits. Never omit `region` on a shared
lock; if a bead requires whole-file control, use `mode="exclusive"` instead. Never use
`mode="exclusive"` when shared access with non-overlapping regions would suffice — exclusive locks
serialize work unnecessarily. Note: any bead using a shared-mode reservation is at least Risk **R2** (`reviewer` seat running targeted `Verify Commands`).

**All messages MUST use `thread` keyed to bead ID, and `to="all"`.** Worker completion reports, blocker
alerts, review plans, seat verdicts and Master verdicts MUST include `thread="bd-N"` (the bead ID) so that
conversation threads per bead are preserved. The orchestrator uses `inbox(thread="bd-N", all=true)`
to retrieve all messages related to a specific bead. Global broadcasts (swarm-wide) use
no thread or a feature-level thread. Only the subjects in `${CLAUDE_SKILL_DIR}/references/message-templates.md` are used.
</HARD-GATE>

<HARD-GATE>
## Review Boundary — Non-Negotiable

**A bead is closed only through `done()` after Master recorded `[ACCEPT] <id>` for a frozen candidate.** A hook denies
`done()` otherwise. After `[DONE] <id>` a Worker makes NO further writes until Master resumes it: a later write voids the
candidate and forces a new review round. So a swarm Worker handles ONE bead (self-routed: `ls` then `claim`), then
releases and stops. Master keeps the pool filled by spawning the next Worker when a ready bead exists.
</HARD-GATE>

<Execution_Policy>
- The orchestrator NEVER writes source code. Workers implement. Reviewer seats verify. Master accepts.
- The orchestrator is Master (the Lead). Only Master spawns Peers. It never spawns the Supervisor.
- Read the inbox on events (a Worker message, a seat verdict, a phase change), not in a loop: the same read-only call (`ls`, `inbox`, `reservations`) five times with no state change is polling debt.
- beads_village is the single source of truth for bead state, file locks, and messaging.
- Workers are self-routing: they call `ls(status="ready")` and `claim()` themselves.
- The orchestrator monitors, resolves conflicts, pipelines per-bead reviews as soon as any Worker finishes, and keeps the swarm healthy.
- No pre-assigned tracks or waves. The live bead graph drives execution order.
- File coordination via `reserve()` / `release()` / `reservations()` with shared/exclusive modes.
- All per-bead communication threaded via `thread="bd-N"` for traceability.
</Execution_Policy>

<Steps>
## Phase 1: Confirm Swarm Readiness

1. Check live bead status:
   ```
   mcp__beads-village__ls(status="ready")     # verify executable work exists
   mcp__beads-village__bv_insights()           # verify no cycles or blockers
   ```

2. Verify prerequisites:
   - Open beads exist with `ready` status
   - Dependency graph is acyclic
   - No unresolved validation blockers remain

3. Determine Worker pool size:
   - Count ready beads with no dependency conflicts
   - Check `mcp__beads-village__reservations()` for existing file locks
   - Recommended: 2-4 Workers for most features (cap at number of ready beads)

4. Update session.json via `state-bridge.cjs`:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_5_execution --session-id <id> --data '{"execution_mode":"parallel","swarm_workers":N}'
   ```

## Phase 2: Initialize Coordination

Send a swarm start notification via beads_village messaging:

```
mcp__beads-village__msg(
  subj="[SWARM START] <feature-name>",
  body="Swarm initialized. Workers: <N>. Execution model: self-routing via ls(status='ready') + claim(). File coordination via reserve(mode, region)/release(). Report completions and blockers via msg(thread='bd-N').",
  to="all",
  global=true,
  importance="high"
)
```

## Phase 3: Spawn Workers

**HARD-GATE (from `oh-my-beads:master`):** Before spawning Workers, write `.oh-my-beads/plans/worker-{bead-id}.md` for every ready bead in the current phase. `worker-{bead-id}.md` supplements (never strips or replaces) the live bead description from `show(id)` and carries any invariants, pinned tests, or verify commands learned from earlier beads.

Master spawns Workers in parallel using the Agent tool. Each fresh self-routing Worker gets the labels `DISPOSITION: Engineer` and `FEATURE: <slug>`
(no `BEAD:` label: the Worker self-routes and learns its bead from `claim()`). For a replacement or post-checkpoint Worker on an already-`in_progress` bead, pass both `BEAD: <id>` and `MODE: resume` so it skips `claim()` and calls `show(<id>)` + `reserve()` directly:

```
Agent(
  description="Worker <N>: bead executor",
  subagent_type="oh-my-beads:worker",
  prompt="DISPOSITION: Engineer\nFEATURE: <slug>\n\n## Swarm Context\n- Feature: <name>\n- Worker number: <N>\n- Execution mode: Parallel (self-routing; loop and reporting rules are in your agent definition)\n\n## Startup Hint (optional)\n<hint about a ready bead if one is obvious, labeled as hint not assignment>",
  model="sonnet",
  run_in_background=true
)
```

For standalone beads tagged `Disposition: TestEngineer`, route directly to `oh-my-beads:test-engineer` (never spawn `test-engineer` as a side-helper on a Worker's bead — it must own its own bead so its reserved test files enter its own frozen candidate hash with zero `AP-2` collision):

```
Agent(
  description="TestEngineer: <bead-id>",
  subagent_type="oh-my-beads:test-engineer",
  prompt="DISPOSITION: TestEngineer\nFEATURE: <slug>\nBEAD: <bead-id>\n\n## Swarm Context\n- Feature: <name>\n- Execution mode: Parallel (standalone TestEngineer bead)\n\nRead .oh-my-beads/plans/worker-<bead-id>.md. Claim the bead, reserve only your test files (reason=\"bead:<bead-id>\"), write and run tests, send [DONE] <bead-id> with HANDBACK: TestEngineer DONE, then release.",
  model="sonnet",
  run_in_background=true
)
```

Load `${CLAUDE_SKILL_DIR}/references/worker-spawn-template.md` for the full spawn template.

**Peer self-routing (one bead per Worker or Test Engineer):**
1. `mcp__beads-village__init(team="oh-my-beads")`
2. `mcp__beads-village__ls(status="ready")` — find claimable work
3. `mcp__beads-village__claim()` — pick up a bead
4. `mcp__beads-village__reserve(paths, reason="bead:<id>", ttl, mode, region)` — lock files, with a `region` for shared mode (`test-engineer` reserves test files only)
5. Implement + self-verify (best-effort)
6. End with `HANDBACK: Engineer DONE` (or `HANDBACK: TestEngineer DONE`) and `mcp__beads-village__msg(subj="[DONE] <id>", to="all", thread="<id>", body=<handback block>)`
7. `mcp__beads-village__release()` — unlock files, then stop writing (candidate pause)

Workers and Test Engineers do NOT call `done()` — Master does that after `[ACCEPT]`.

## Phase 4: Monitor + Tend

This is the core orchestrator phase. The swarm is live; now manage it.

### Event checks

Check beads_village inbox and bead status when an event arrives (a Worker or seat message, a finished Worker, a gate), not on a timer:

```
mcp__beads-village__inbox(unread=true, all=true)         # check for worker messages
mcp__beads-village__ls(status="in_progress")   # active work
mcp__beads-village__ls(status="ready")         # available work
mcp__beads-village__reservations()             # file lock state (includes mode/region)
```

### Handling Worker Completion Reports (Pipelined Per-Bead Review)

**Pipeline immediately — do NOT wait for sibling Workers or batch reviews behind a wave.** As soon as ANY Worker reports `[DONE] <bead-id>` and releases its locks, Master immediately freezes the candidate (`[REVIEW-PLAN] <id>`) and spawns its review seat(s) with `run_in_background=true` while sibling Workers continue implementing independent beads. `[ACCEPT]` + `done()` occur per-bead as each review completes, unlocking dependent beads immediately.

When a Worker reports `[DONE] <bead-id>`, run the per-bead flow in Phase 6 of the `oh-my-beads:master` skill right away:

1. Verify the bead state: `mcp__beads-village__show(id=<bead-id>)`, read the Worker's handback block, confirm locks were released (`reservations()`), then `mcp__beads-village__ack_message(id=<msg-id>)`.
2. Immediately read `Risk:` from the bead and send the plan; this freezes the candidate and returns its hash (do not wait for other in-progress Workers):
   ```
   mcp__beads-village__msg(subj="[REVIEW-PLAN] <id>", to="all", thread="<id>",
     body="Round: <n>\nBead-Risk: R<0-3>\nRisk: R<0-3>\nDowngrade-Reason: <text or none>\nSeats: <comma list or none>\nReason: <text>")
   ```
3. Immediately spawn all seats the bead's Risk requires in parallel with `run_in_background=true` (`reviewer` for R1; `reviewer` running targeted `Verify Commands` for R2 — including 3+ files, shared interface, shared-mode reservation, or data format/migration; `reviewer` + `verifier` + `security-reviewer` for R3; `Seats: none` for an R0 skip — docs/comments/config text/container bead, at most `review.skipMaxFiles` (default 1) reserved file, no code behavior — with a `Reason` of at least 20 characters). Sibling Workers keep running in parallel.
   Each seat gets a neutral brief and the labels:
   ```
   Agent(
     description="Review <id>: <seat>",
     subagent_type="oh-my-beads:<reviewer|verifier|security-reviewer>",
     prompt="DISPOSITION: Reviewer\nFEATURE: <slug>\nBEAD: <id>\nMODE: review\nCANDIDATE: sha256:<hex>\nROUND: <n>\n\n## Mandate\n<lens>\n## Facts\n<bead details, criteria>\n## Questions\n<falsifiable questions>",
     model="sonnet",
     run_in_background=true
   )
   ```
   Do not name the Worker or state an expected verdict.
4. As soon as that bead's review seat(s) complete (without waiting for sibling Workers or other reviews), collect `[APPROVE] <id>` / `[FINDINGS] <id>` with `inbox(thread="<id>", all=true)`, rule on each finding, record `[ACCEPT] <id>` (candidate quoted, `Seats-Returned:` filled), and call `mcp__beads-village__done(id="<id>", msg="ACCEPT <candidate>")`. `P1 > 0` from any seat forbids `[ACCEPT]`. Closing per-bead immediately unlocks any dependent beads in the graph.
5. On findings that need a fix: send `[CHANGES_REQUESTED] <id>`, then resume the existing Worker with
   `SendMessage(to="<worker-agent-id>", message="CHANGES_REQUESTED for <id> (round <n>):\n<findings and required fixes>\nRe-reserve the bead's files first (you released them after [DONE]), fix only these, re-verify, re-send [DONE], release.")`
   using the agent ID from its spawn/completion notification (max 2 retries per bead, then the debugging skill, then escalate). A finished
   subagent resumes with its full history. If the ID is unavailable or the resume is refused,
   fall back to spawning a fresh replacement `oh-my-beads:worker` with `BEAD: <id>` and `MODE: resume` (the bead is already `in_progress`, so it skips `claim()` and calls `show(<id>)` + `reserve()` directly), plus `.oh-my-beads/plans/worker-<id>.md` and the findings in its prompt.
   After the rewrite and the Worker's new `[DONE] <id>`, send `[REVIEW-PLAN] <id>` with `Round: <n+1>` and re-review by resuming the same seat
   (first line `RE-REVIEW <id> ROUND <n+1> CANDIDATE sha256:<hex>`).
6. Fill the pool immediately: whenever a Worker finishes or a per-bead `done()` unlocks newly ready dependent beads and fewer Workers than the pool size are running, spawn the next Worker.

### Handling Blocker & Checkpoint Alerts

When a Peer reports `[BLOCKED] <bead-id>` (body: `Missing:`, `Evidence:`, `Decision-Needed:`), `[CHECKPOINT] <bead-id>` (Worker stopped at ~75% context with `HANDBACK: Engineer BLOCKED`), `[REOPEN_REQUEST] <bead-id>` or `[DEPENDENCY_REQUEST] <bead-id>`:

1. Check the thread for context: `mcp__beads-village__inbox(thread="<bead-id>", all=true)`
2. Assess severity:
   - **Context checkpoint (`[CHECKPOINT] <bead-id>`)** → spawn a fresh replacement Worker with `BEAD: <bead-id>` and `MODE: resume` carrying `.oh-my-beads/plans/worker-<bead-id>.md` and the checkpoint `Progress`/`Remaining`/`State` (skips `claim()`, calls `show(<bead-id>)` + `reserve()` directly)
   - **File conflict** → see File Conflict Resolution below
   - **Dependency not met** → check graph, may be a timing issue
   - **Technical failure** → create fix bead or escalate
   - **Needs user decision** → escalate to user immediately
3. Respond with `SendMessage` to the Worker's agent ID, or for a file conflict by msg with thread: `mcp__beads-village__msg(subj="Re: [FILE CONFLICT] <path>", body=<resolution>, to="all", thread="<bead-id>")`. If the bead itself cannot proceed, record `[BLOCKED] <id>` (body `Verdict: BLOCKED`, `Needs: <text>`) from the main thread.
4. Do not let Workers spin silently on blockers

### File Conflict Resolution

When a Worker needs a file another Worker holds:

1. Check reservations: `mcp__beads-village__reservations()`
2. Identify holder, requester, their modes, and regions
3. Choose resolution:
   - **Shared access:** If both Workers edit different regions, convert to `mode="shared"` with a `region` each — both can proceed concurrently (note: any bead using a shared-mode reservation is at least Risk **R2** and requires `reviewer` running targeted `Verify Commands`)
   - **Wait:** Requester defers to next ready bead
   - **Release:** Ask holder to release at safe checkpoint
   - **Defer:** Create follow-up bead for the blocked change
4. Reply in the thread: `mcp__beads-village__msg(subj="Re: [FILE CONFLICT] <path>", to="all", thread="<bead-id>", ...)`

### Overseer Broadcasts

Use when the swarm needs a shared correction (no thread — swarm-wide):

```
mcp__beads-village__msg(
  subj="[OVERSEER] <instruction>",
  to="all", global=true, importance="high",
  body="<correction or new information>"
)
```

Examples:
- "Do not touch file X until blocker Y is cleared"
- "New user decision: D7 is locked, honor it in all remaining work"
- "Build is broken — pause new beads until fix bead completes"

### Context Checkpoint

After each significant event, estimate context budget.

**If context is heavy (many worker interactions processed):**
1. Write checkpoint with swarm state
2. Broadcast pause: `mcp__beads-village__msg(subj="[OVERSEER] Orchestrator checkpointing, finish your bead and stop", to="all", global=true, importance="high")`
3. Write handoff to `.oh-my-beads/handoffs/swarming-checkpoint.md`
4. Report to user that orchestrator paused safely and how to resume

## Phase 5: Swarm Complete

When no beads remain `in_progress` and no `ready` beads exist:

1. Final verification:
   ```
   br list --json                                 # or .beads/issues.jsonl: no open or in_progress beads of this phase
   mcp__beads-village__ls(status="in_progress")   # should be empty (use br list --json for open issues)
   mcp__beads-village__reservations()             # should be empty (no stale locks)
   ```

2. If orphaned or blocked beads remain:
   - Report which beads remain and why
   - Ask user whether to defer, create cleanup beads, or continue later

3. If all beads are closed and reviewed:
   - Update session.json via `state-bridge.cjs` (canonical phase `phase_6_review`):
     ```
     node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_6_review --session-id <id> --data '{"swarm_complete":true,"beads_closed":N,"workers_used":K}'
     ```

4. Handoff:
   `Swarm execution complete. All beads accepted and closed. Proceed to batch verification and Phase 6.5 (Phase 6 of the oh-my-beads:master skill).`
</Steps>

<Tool_Usage>
- **beads_village:** ls, show, add, update, done, reservations, msg, inbox, ack_message, bv_insights, bv_priority, bv_plan
- **Agent** — Spawn Worker and Reviewer seat sub-agents (always with `subagent_type="oh-my-beads:<role>"` and labels)
- **SendMessage** — Resume a Worker or a seat by agent ID on `CHANGES_REQUESTED`
- **Read, Write** — State files and handoffs ONLY (never source code)
- **AskUserQuestion** — Escalate blockers requiring user decision
- **NEVER:** Edit/Write source code, reserve, release, claim (Worker's job)
</Tool_Usage>

<Red_Flags>
Stop and self-correct if you catch yourself doing any of these:
- **Editing source code** — orchestrator never writes code (Workers do)
- **Assigning specific beads** — Workers self-route via `ls(status="ready")` + `claim()`
- **Ignoring file conflicts** — every conflict must be resolved or escalated
- **Skipping review** — every bead needs `[REVIEW-PLAN]` and `[ACCEPT]` before `done()`; R0 skips (at most `review.skipMaxFiles` reserved file, no code behavior) need a `Reason` of at least 20 characters; shared-mode reservations are at least R2
- **Batching reviews behind Worker waves** — pipeline `[DONE] <id>` → immediate `[REVIEW-PLAN] <id>` + background review seat(s) → per-bead `[ACCEPT]` + `done()` as each bead finishes so dependent beads unlock immediately without waiting for sibling Workers
- **Accepting a seat verdict as acceptance** — only Master's `[ACCEPT]` counts
- **Using `br close`** — the hook denies it; close with `done()` only
- **Messages without thread** — all per-bead messages must use `thread="bd-N"`
- **Letting stale locks persist** — check `reservations()` regularly, prod Workers to release
</Red_Flags>

<Examples>
<Good>
Orchestrator spawns 3 Workers. Worker-1 and Worker-2 both need `src/routes.ts`.
Worker-1 reserves with `mode="shared", region="function getUser lines 10-50"`.
Worker-2 reserves with `mode="shared", region="function listProducts lines 80-140"`.
Both proceed concurrently — different regions, no conflict.
Worker-3 completes bd-4, sends `msg(subj="[DONE] bd-4", thread="bd-4")`.
Orchestrator sends `[REVIEW-PLAN] bd-4` (R1, `Seats: reviewer`), reads the frozen candidate, spawns the reviewer seat,
reads `[APPROVE] bd-4` via `inbox(thread="bd-4", all=true)`, sends `[ACCEPT] bd-4`, calls `done(id="bd-4", msg="ACCEPT sha256:...")`.
Why good: Shared locks with regions enable concurrent edits. Threaded messaging
keeps per-bead conversations organized. Orchestrator tends without writing code.
</Good>

<Bad>
Orchestrator manually assigns specific beads to specific Workers, uses exclusive locks
on all files (blocking other Workers unnecessarily), and sends messages without thread
parameter (making per-bead conversation tracking impossible).
Why bad: Workers self-route (no manual assignment). Shared locks with regions enable
parallelism. Messages must be threaded for traceability.
</Bad>
</Examples>

<Escalation_And_Stop_Conditions>
- Worker fails same bead 2 times, or 2 `CHANGES_REQUESTED` rounds on one bead: debugging skill, then escalate to user with failure context
- File conflict repeats on same file: bead decomposition may be too coarse — escalate
- No progress across 3 consecutive event checks (no bead state or reservation change): check if all Workers are stuck, escalate if so (never poll in a loop)
- Build/test failures accumulate: create fix beads or stop and escalate
- Orchestrator context heavy: checkpoint and pause gracefully
</Escalation_And_Stop_Conditions>

<Final_Checklist>
- [ ] Swarm readiness confirmed (ready beads exist, graph acyclic)
- [ ] `.oh-my-beads/plans/worker-{bead-id}.md` persisted for every ready bead before spawning Workers (HARD-GATE)
- [ ] Workers spawned with `DISPOSITION: Engineer` label and region guidance (one bead per Worker; replacement/post-checkpoint Workers get `BEAD: <id>` + `MODE: resume`)
- [ ] Every completed bead has a `[REVIEW-PLAN]`, seats per risk (R2 includes shared-mode reservations; R0 skip requires at most `review.skipMaxFiles` file and a `Reason` >= 20 chars) and Master's `[ACCEPT]`
- [ ] All blockers resolved or escalated
- [ ] File conflicts coordinated — shared locks with regions preferred over exclusive
- [ ] All per-bead messages use `thread="bd-N"` (HARD-GATE)
- [ ] All beads closed via `done(id, msg="ACCEPT <candidate>")` after `[ACCEPT]`
- [ ] No orphaned or stuck beads remain
- [ ] No stale file reservations remain (`reservations()` is empty)
- [ ] Session state updated
- [ ] Handoff written for batch verification and Phase 6.5
</Final_Checklist>

<Advanced>
## Reservation Modes

The `reserve` parameter is `region` (not `region_hint`).

| Mode | Region | Behavior |
|------|--------|----------|
| `exclusive` | — | Only this Worker can access the file. Use for sole ownership. |
| `shared` | `"function parseArgs"` | Multiple Workers can edit the same file if regions don't overlap (at least Risk **R2**). |
| `shared` | `"lines 50-120"` | Line-range `region`. beads_village checks for range overlap (at least Risk **R2**). |

**Always specify a `region` on `mode="shared"`** (never omit `region`; if whole-file ownership is needed, use `mode="exclusive"`).
**Prefer shared+region** when beads touch different parts of the same file.
**Use exclusive** only when the bead requires whole-file control (e.g., config files, package.json).

## Message Threading

All per-bead messages use `thread="bd-N"`:
- Worker → all: `msg(subj="[DONE] bd-5", to="all", thread="bd-5")`
- Master → all: `msg(subj="[ACCEPT] bd-5", to="all", thread="bd-5")`
- Orchestrator retrieves bead context: `inbox(thread="bd-5", all=true)`

Swarm-wide broadcasts (no thread):
- `msg(subj="[OVERSEER] ...", to="all", global=true)` — no thread, applies to all

## Sequential vs. Parallel Decision Matrix

**Deterministic DAG auto-selection rule:** Auto-recommend **Parallel (Swarming)** ONLY when **`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths**; otherwise auto-recommend **Sequential** (pre-selected at `GATE 2` or `GATE 3 <phase>` with user override).

| Condition | Recommendation |
|-----------|---------------|
| All beads form a strict chain (`< 2` ready disjoint) | Sequential |
| 1-2 beads total (`< 3` total beads) | Sequential |
| `>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths | Parallel (swarming) (auto-recommended) |
| High file overlap between beads | Parallel with shared locks + regions (user override) |
| Feature is time-sensitive | Parallel (faster) |
| Single story with tight coupling | Sequential |
| Multiple stories with independent scope (`>= 3` total, `>= 2` ready disjoint) | Parallel |

## Worker Pool Sizing

| Ready Beads | Recommended Workers |
|-------------|-------------------|
| 1-2 | 1 (sequential is better) |
| 3-5 | 2-3 |
| 6-10 | 3-4 |
| 10+ | 4 (cap — more adds coordination overhead) |

## Recovery from Orchestrator Context Checkpoint

When resuming from a checkpoint:

1. Read `.oh-my-beads/handoffs/swarming-checkpoint.md`
2. Check `mcp__beads-village__inbox(unread=true, all=true)` for messages during pause
3. Check bead state: `br list --json` (all open/in-progress issues) + `mcp__beads-village__ls(status="in_progress")`
4. Check `mcp__beads-village__reservations()` for stale locks
5. Resume monitoring loop from Phase 4
</Advanced>
