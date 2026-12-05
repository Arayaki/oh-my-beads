# Design spec: Supervisor-Lead-Peer (SLP) workflow for Mr.Beads

Status: R2 draft, revised after spec review (`.oh-my-beads/history/slp-adaptation/spec-review.md`, fixes in `spec-fix-log.md`) and patched after the re-review (`spec-rereview.md`, live results in `spike-results.md`, changes in `spec-patch-log.md`), 2026-11-30. Branch `feat/slp-workflow` (off `update/claude-code-2026-11` @ 6262c4e).
Scope: Mr.Beads (full mode) of Oh-My-Beads (OMB). Docs, skill prompts, agent files, hooks. Mr.Fast is out of scope: no Mr.Fast file (`agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout`) is edited.
Inputs: `.oh-my-beads/history/slp-adaptation/plan-review.md` (4 P1, 7 P2, 5 P3), SLP source (`duongvm57/paseo-slp-plugin`, `src/roles/*`, `src/references/{orchestration,review-gates,anti-patterns,peer-tactics}.md`, `docs/architecture.md`), the OMB tree at 6262c4e, Claude Code notes in `.oh-my-beads/context/claude-code-2026-11/`.
Rule for this spec: Appendix W is frozen. Lanes copy it verbatim. If a lane needs a new string, it asks the integrator; it does not invent one.

## 0. Summary

| Piece | Decision |
|---|---|
| Roles | Human > Supervisor (observes) ; Lead = Master ; Peers = the other 11 existing agent files. One new file, `agents/supervisor.md`, makes 13. Peer work is typed by a **disposition** in the spawn prompt, not by file. |
| Supervisor | Not spawned by Master. Three mechanisms: hook checkpoints (facts), a detached headless `claude -p --agent oh-my-beads:supervisor` at every round close (default) and at the 3 gates (opt-in, R-06), and a user-run skill `/oh-my-beads:supervise` (forked to the Supervisor agent). |
| Spawning | Only Master spawns Peers. `Agent` is withheld from scout, architect, reviewer (file + hook). Their fan-outs move into Master's skill. |
| Verdicts | Reviewer: `APPROVE` or `FINDINGS` (P1..P3). Master: `ACCEPT`, `CHANGES_REQUESTED`, `BLOCKED`. `PASS/MINOR/FAIL` removed from review flow. |
| Done gate | `done()` is refused by a PreToolUse hook unless Master recorded `ACCEPT` bound to a candidate frozen by Master's `[REVIEW-PLAN]` message and not voided by a later write. |
| Review selection | Risk `R0..R3` per bead maps to a reviewer set. `R0` may skip, with a recorded reason. Selection is **advisory**: the hook enforces only that a plan exists and its seats returned; the Supervisor lists deviations (4.4). |
| Wire format | One frozen appendix (W). Hooks parse it. Tests assert it. |
| Build plan | R3 in three git worktrees (lanes A, B, C), integrator R4. Ownership map in Appendix O. |

## 1. Goals and non-goals

Goals
1. Independent judgment: the party that accepts is never the party that wrote, and the observer is not Master's child.
2. No false completion: `done()` needs a verdict bound to an exact candidate (SLP anti-patterns 6, 7, 16).
3. One vocabulary for handbacks and verdicts, parsed by hooks, not by prose.
4. Cheap: the Supervisor adds `<number of phases>` model calls per feature by default (one round close per phase). With `gate` turned on it adds `2 + 2 x <number of phases>` (Gate 1 once, Gate 2 once, Gate 3 once per phase, plus the round closes). Each call is capped by `supervisor.maxBudgetUsd`. No second memory, no heartbeat machinery.

Non-goals
- No new HITL gates. The 3 gates stay. No change to the 7 phases or their order.
- No `slp-record` JSON, no `slp_*` desk tools, no provider routing, no governance notebook (plan-review D2-D5).
- No new agent files except `agents/supervisor.md`.
- Mr.Fast is unchanged: no Mr.Fast agent or skill file is edited (S-08). No change to the beads_village server or the learnings flywheel (only what compounding spawns).
- No code in this item. This file is the only deliverable besides the plan review copy.

## 2. Role model

```
Human (user): product, cost, irreversible actions, the 3 gates
  |  \
  |   Supervisor: observes Master, writes reports. No write, verdict, close or accept.
  |
Master (Lead): framing, topology, dependencies, integration, ACCEPT/CHANGES_REQUESTED/BLOCKED, done()
  |
Peers: Engineer | Architect | Reviewer | Scout | TestEngineer | TestcaseAuthor   (dispositions)
```

| Role | Who | Authority | Never |
|---|---|---|---|
| Human | the user | the 3 gates, scope, cost, cancel | |
| Supervisor | `agents/supervisor.md`, run by hook or by the user | read state, transcripts, `.beads/`; write only its own `supervisor-<n>.md` | spawn, edit code, `reserve/claim/done/add/assign`, accept, relay as if it were Human (except via the user-run skill) |
| Lead | Master (main thread; `agents/master.md` is only a prompt carrier) | spawn Peers, record verdicts, call `done()`, create beads, talk to the user, update `session.json` through `state-bridge.cjs` | write source code, review code, spawn the Supervisor |
| Peer | the other 11 existing agent files | one bounded outcome per spawn, handback in the Appendix W format | spawn anything, call `done()`, accept their own work, widen scope |

A role title grants no write. Scope, phase and authority come from the spawn prompt and the hook tables (SLP `peer.md`).

### 2.1 Supervisor runtime (plan-review section A, mechanisms 2 + 3 + 4)

Why not a Master-spawned subagent (mechanism 1): Master would pick its prompt, inputs and timing. That is SLP authority gradient #1 inside the plugin. The rule "only Master spawns Peers" still holds, because the Supervisor is not a Peer and Master does not spawn it.

| # | Mechanism | Trigger | What it does | Master's duty |
|---|---|---|---|---|
| 2 | Hook checkpoints | every relevant tool event | Measure facts: verdict present, candidate frozen and not voided, scope respected, risk selection against the 4.4 table, stall age, retries, AP counters (section 6). Write them to `reviews/<id>.json` and `supervisor/<n>.facts.json` (both in the session state dir, W4). | none: hooks read files Master does not own |
| 3 | Detached headless run | `[ROUND-CLOSE]` msg (every phase, final phase included; default); `PreToolUse` on `AskUserQuestion` whose first question line starts `GATE <1|2|3>` (opt-in, `gate` in `supervisor.at`) | `scripts/supervisor-launch.mjs` starts `claude -p --agent oh-my-beads:supervisor ...` detached. Result: `.oh-my-beads/history/<feature>/supervisor-<n>.md`. | Show the report path in the gate question, answer every `P1` item, then ask. With `gate` on, the hook refuses the gate question until the report is terminal (bounded wait, 2.3). |
| 4 | User-run skill | user types `/oh-my-beads:supervise [session-dir] [relay <text>]` in a second terminal | Skill has `context: fork` and `agent: oh-my-beads:supervisor`, so tool limits come from the agent file and the role table (W7). Same protocol as the headless run. Without argument it finds the Master's state dir: the newest `~/.oh-my-beads/projects/<hash>/sessions/*/session.json` with `active: true` and `mode: mr.beads`; otherwise it asks the user for the path. `relay <text>` sends one `[RELAY] <n>` msg (the only msg the Supervisor may send) with the text as `Human-verbatim:`. | Read `inbox(thread=...)` or `inbox(unread=true)` at every gate and phase change (messages go to `all`, W2); treat `[RELAY]` as a Human instruction only for lines marked `Human-verbatim:`. |

Rejected: mechanism 5 (`claude --bg` polling: SLP anti-pattern 10, worktree isolation hides uncommitted state) and 6 (agent teams: experimental, flag breaks Peer spawning, `.oh-my-beads/context/claude-code-2026-11/agents.md:104-116`).

### 2.2 Headless run: inputs, tools, guards

- Launcher (lane C, `scripts/supervisor-launch.mjs`) builds the brief from a fixed template plus file paths. Master supplies no text. The brief states outcome and authority, not a conclusion (SLP anti-pattern 20; peer-tactics "progressive disclosure").
- Inputs, all read-only: `supervisor/<n>.facts.json` (primary), `reviews/*.json`, `session.json`, the main `transcript_path` from the hook input and each Peer's `agent_transcript_path` (stored by SubagentStop; the brief says to grep them for the facts-file keys, not read them whole, because a multi-MB transcript can exhaust the budget and end the run `PARTIAL`), `.beads/issues.jsonl`, `.oh-my-beads/history/<feature>/*`, `git diff --stat`.
- Command: see W9. It uses `--strict-mcp-config` (no beads MCP in the child, so no second `init`, no identity side effects), `--permission-mode dontAsk`, `--permission-prompts none`, `--allowedTools` limited to Read, Grep, Glob, `Edit(.oh-my-beads/history/<slug>/supervisor-<n>.md)` (fallback `Edit(.oh-my-beads/history/*/supervisor-*.md)`; Claude Code 2.1.332 BUG-1 requires `Edit(<path>)` instead of `Write(<glob>)` under `dontAsk` to allow file-write tools for that path only, while the `supervisor` role table still denies `Edit`/`MultiEdit`), exact git commands `Bash(git diff --stat)`, `Bash(git log --oneline -n 30)`, `Bash(git status --short)` (plus `-C <projectDir>` forms; prevents `git diff|log --output=<path>`), `Bash(br list *)`, `Bash(br show *)`; `--disallowedTools Agent AskUserQuestion`; `--no-session-persistence`; `--max-budget-usd` from config, `--max-turns 25` (accepted by 2.1.323, spike S5; the real turn cap, because agent-file `maxTurns` is not shown to apply to a `--agent` main thread, U14), `--model` from `models.supervisor`.
- Recursion guard: the child inherits `OMB_SUPERVISOR_RUN=1` and `OMB_AGENT_ROLE=supervisor`. Every hook script exits with no output when `OMB_SUPERVISOR_RUN=1`, except `pre-tool-enforcer.mjs`, which then applies the `supervisor` role table. Reason: SessionStart, Stop and SessionEnd hooks would otherwise treat the child as a new OMB session and rewrite `session.json`.
- Plugin loading: `--plugin-dir "${CLAUDE_PLUGIN_ROOT}"` so the child uses the same plugin copy as the parent. A `--plugin-dir` copy shadows an installed one of the same name (`plugins.md:81-82`), so there is one copy.
- Cancel: the PID is stored in `supervisor/<n>.pid`; `skills/cancel` and `session-end.mjs` kill it.
- Defaults: `supervisor.at = ["round"]` (R-06: the gate wait, U11, and the nested run, U1, are not yet seen working in an interactive session; flip the default to `["gate","round"]` only after both are seen once in a logged-in TUI run, an owner action), `supervisor.timeoutSec = 180`, `supervisor.maxBudgetUsd = 1`, `models.supervisor = "opus"`. Off switch: `supervisor.at = []` (W6).

### 2.3 Gate handshake (bounded wait)

1. Master prepares gate N and calls `AskUserQuestion` whose first question line starts `GATE N`.
2. Hook (match: `^GATE ([123])(?: (\d+))?\b` on the first line of the question text, `tool_input.questions[0].question`, falling back to `tool_input.question` and, if neither exists, the first string value of `tool_input` (R-17a); a question without a `GATE` first line never triggers a run, even if it quotes one; shape unverified, U3). `<N>` is the gate and `<k>` an optional counter (default 1): Gate 3 runs once per phase, so Master writes `GATE 3 <phase>`; a Gate 2 revision writes `GATE 2 <revision>`. A run is keyed `gate-<N>-<k>`; a repeated key reuses its run and report, a new key starts a new run (R-04). If `supervisor.at` has `gate` and no run exists for the key, the launcher first runs a synchronous pre-flight (binary resolves, and either `claude auth status` reports logged in or one of `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` is set; doctor shows which test passed, R-16; hard limit 2 s). On pre-flight failure it writes the `FAILED` stub with the reason and the hook **allows** the call at once (no deny, no sleep). Otherwise it launches the run (detached), then **denies** the call with `Supervisor run <n> started for gate-<N>-<k>; retry in 20s (timeout in <s>s)` and records `denials` in `supervisor.json`.
3. Master waits (one `Bash sleep 20`) and retries. At most `ceil(timeoutSec/20)` denials. The launcher wrapper (W9) kills the child at `timeoutSec` and writes the terminal status itself (`COMPLETE`, `PARTIAL`, `FAILED` on early child exit, or a `TIMEOUT` stub after the kill), so the hook only reads `supervisor.json`; it never waits longer than `timeoutSec` and allows the call once the status is terminal.
4. When the run is terminal (`COMPLETE`, `PARTIAL`, `FAILED`, `TIMEOUT`), the hook allows the call only if the question text contains the report path `supervisor-<n>.md`, and, when `P1-Count` > 0, the line `SUPERVISOR-P1-RESPONSE:` followed by one `S<n>-F<k>: ACT|REJECT|ESCALATE - <reason>` line per P1 finding. Otherwise it denies with what is missing.
5. A missing `claude` binary or an expired login makes the run `FAILED` in the pre-flight (step 2). The gate is never blocked by infrastructure; the report shows `Status: FAILED` to the user.

This relies on Claude Code retrying an `AskUserQuestion` that a hook denied, without stopping the turn or asking the user. That is unverified (U11), which is why `gate` is opt-in (R-06); the default `["round"]` never denies a gate question. The wait is bounded by a terminal state the hook writes itself, so it is not the polling debt of SLP anti-pattern 10. It is a deviation from "show at the next gate"; see Challenge C2.

Round close (`supervisor.at` contains `round`, the default): Master sends `[ROUND-CLOSE] <feature> <k>` after every phase, the final phase included, so execution (Phases 5-6.5) is observed; the hook launches a run and does not block. The report is shown at the next gate question, or in the Phase 7 summary for the final phase (a run still `running` there is listed as running). Unanswered `P1` items in a round report block the next gate question the same way as in step 4, but only when `gate` is in `supervisor.at`; with the default `["round"]` Master shows the report path and answers the `P1` items by prompt rule (no deny).

## 3. Dispositions and handback contracts

### 3.1 Disposition map

| Disposition | Agent files | Runs as | Writes | Result values |
|---|---|---|---|---|
| Engineer | `worker` | one bead, own reservation | reserved paths only | `DONE` |
| Architect | `architect` | planning or decomposition | `.oh-my-beads/plans/` | `DONE` |
| Reviewer | `reviewer`, `code-reviewer`, `security-reviewer`, `verifier` | one frozen candidate or phase diff | none (verifier runs checks: commands, no edits) | `APPROVE` or `FINDINGS` |
| Scout | `scout`, `explorer` | read-only facts | `CONTEXT.md` (scout), none (explorer) | `DONE` |
| TestEngineer | `test-engineer` | granted test files on a pinned candidate | test files only | `DONE` |
| TestcaseAuthor | `architect` with `DISPOSITION: TestcaseAuthor` (no new file) | requirement-linked cases | `.oh-my-beads/plans/testcases-<id>.md` | `DONE` |

All dispositions may also return `REOPEN_REQUEST`, `DEPENDENCY_REQUEST`, `BLOCKED`.
`executor` and `fast-scout` belong to Mr.Fast and keep their current output formats (S-08); they have no disposition here.
`verifier` is a Reviewer that executes checks, which is closest to SLP's TestEngineer; it keeps the Reviewer result values and must list commands (AP-5).
TestcaseAuthor is used only for beads with tag `testcases`; no current flow needs it otherwise (plan-review B). It runs on `architect` because the architect `fileRestriction` already limits writes to `plans/`, which a hook can enforce; see Challenge C1.

### 3.2 Common rules for every Peer

- One bounded outcome per spawn. A different outcome is a scope question back to Master.
- Challenging a premise grants no edit to another owner's scope.
- Required check failure or missing authority returns `BLOCKED`, a failed premise returns `REOPEN_REQUEST`, a missing owner or result returns `DEPENDENCY_REQUEST`; each with evidence and the decision needed. Bead Peers also send the matching bead msg (W2).
- No spawning, no `done()`, no commit, no push, no external effect without an explicit grant in the spawn prompt.
- Reading that consumes about one third of context with no artifact: return a scope question with remaining obligations and proposed slices (SLP `peer.md`). OMB already has the Worker checkpoint at ~75% (`skills/worker/SKILL.md`); keep it.
- The last message ends with the handback block (W1). `subagent-stop.mjs` blocks once if it is missing.

### 3.3 Handback fields per disposition

Plain `Key: value` lines after the header line (W1). Lists use `- ` lines. Adapted from the SLP `peer.md` table. Field names are frozen in W1.

| Disposition | Required fields (after `HANDBACK:` header) |
|---|---|
| Engineer | `Bead`, `Candidate-Paths` (list), `Diff-Summary`, `Commands` (each `<cmd> => exit <n>`), `Checks-After-Last-Write: yes\|no`, `Acceptance` (checklist, each criterion checked or not), `Self-Check` (per changed mechanism: enumeration possibly missing, docs sentence describing it, failure class lacking a falsifying test; evidence or `unknown`), `Assumptions`, `Risks`, `Dependencies`. Workers verify best-effort on changed files only; project-wide build and test belong to the verifier (section 5). |
| Architect | `Problem` (reconstructed), `Ownership-Lifecycle-Failure`, `Alternatives`, `Recommendation`, `Strongest-Counterargument`, `Reversal-Conditions`, `Assumptions`, `Risks`, `Dependencies`. Decomposition mode adds `Beads-Proposed` (count) and `Is-Final-Phase: true\|false`. |
| Reviewer | `Bead` or `Phase-Review`, `Candidate` (hash given in the prompt, or `unreported`), `Mandate` (lens), `Counts: P1=<n> P2=<n> P3=<n>`, `Findings` (each: trigger -> consequence -> evidence -> counterevidence or unknown), `Commands` (verifier and any seat that ran checks), `Checked`, `Unchecked`, `Unverifiable`, `Assumptions`, `Risks`, `Dependencies`. Probes write only in scratch, kill only recorded PIDs. Reviewer does not return ACCEPT. |
| Scout | `Sources`, `Facts`, `Inferences`, `Unknowns`. Scout (full) also writes `CONTEXT.md` with locked decisions D1..Dn. |
| TestEngineer | `Granted-Artifacts`, `Commands` (on the pinned candidate), `Coverage`, `Gaps`. No product verdict. |
| TestcaseAuthor | `Cases` (each: `Req-ID`, prerequisites, inputs, expected result), `Coverage`, `Unknowns`. No acceptance. |

`Engineer`, `Architect`, and `Reviewer` handbacks also carry `Assumptions`, `Risks`, `Dependencies` (may be `none`, per W1); `Scout`, `TestEngineer`, and `TestcaseAuthor` omit them. Read-only reports stay in the session unless the assignment names a write path.

## 4. Verdicts, frozen candidate, done gate, review selection

### 4.1 Vocabulary (decision 5)

| Who | Values | Where it is recorded |
|---|---|---|
| Reviewer seat | `APPROVE`, `FINDINGS` with `P1`/`P2`/`P3` counts | bead msg `[APPROVE] <id>` or `[FINDINGS] <id>` (thread = bead) and handback header |
| Master | `ACCEPT`, `CHANGES_REQUESTED`, `BLOCKED` | bead msg `[ACCEPT] <id>`, `[CHANGES_REQUESTED] <id>`, `[BLOCKED] <id>` (sent from the main thread) |
| Any Peer | `REOPEN_REQUEST`, `DEPENDENCY_REQUEST`, `BLOCKED` | bead msg with the same label, or handback header |

`BLOCKED` has two senders. The hook tells them apart by sender: a Peer's `[BLOCKED]` (it cannot proceed) has `agent_id`; Master's (the bead is blocked) has none and sets decision `BLOCKED`. The `[APPROVE]`/`[FINDINGS]` msg records the seat verdict; `subagent-stop.mjs` compares the handback `Counts` with the stored seat record and reports a mismatch as a fact.

`PASS`, `MINOR`, `FAIL` are removed from the review flow in every file. Not removed: the health-check statuses `PASS|WARN|ERROR|MISSING|FIXED|SKIP` in `skills/doctor` and `skills/setup` (a different domain, 36 hits). Command results (`Build: PASS|FAIL`) in `agents/verifier.md` and `skills/reviewer` become `<cmd> => exit <n>`. Mr.Fast files (`agents/executor.md`, `skills/mr-fast`) keep theirs. Severity mapping, old to new: FAIL maps to a `P1` finding, MINOR to `P2`/`P3`, PASS to `APPROVE`.

Master rulings follow SLP `review-gates.md`: a verdict (even all-green) is not acceptance. Master rules on each material finding with reason and residual risk. Missing required proof cannot be accepted as recorded risk. `P1 > 0` from any seat forbids `ACCEPT` (the hook enforces it: the `[ACCEPT]` is not recorded and `done()` is denied).

### 4.2 Frozen candidate (decision 6, plan-review P2-2)

Workers do not commit mid-phase and may share a file by region, so the candidate is not a commit sha.

Definition (frozen in W3): `candidate = "sha256:" + hex(sha256(manifest))`. The manifest is the sorted list of lines for the bead's reservations:
- exclusive path: `<relpath>\0<sha256 of file bytes, or MISSING>\n`
- shared path: `<relpath>\0shared\0<edit-log digest>\n`, where the edit-log digest is the sha256 of the concatenated per-write digests (`sha256(path \0 old_string \0 new_string)`, or of the full content for `Write`) logged for that bead's `agent_id`. A shared file's other regions cannot change the hash.

Lifecycle (state in `reviews/<id>.json`, one file per bead, W4). The freeze trigger is Master's `[REVIEW-PLAN] <id>` message. It exists on every path: R0 skip, first review, and re-review after `SendMessage`. It is not an `Agent` spawn (S-01).
1. Worker `reserve(paths, mode, region, reason="bead:<id>")` is seen by PostToolUse. The hook records only the paths granted in `tool_response` (a refused or partly granted reservation records only what was granted; shape unverified, U13). The bead file is created with status `open`.
2. Worker `Write`/`Edit`/`MultiEdit` calls are logged per bead by `agent_id` (PostToolUse already tracks `files_modified`; this adds the bead key and digest). Writes by any agent to an exclusive path of a bead are logged in that bead's file too.
3. Master sends `[REVIEW-PLAN] <id>` with `Round: <n>` (W2), `n = 1` for the first plan and `previous round + 1` after that. PostToolUse on that `msg` computes the candidate, stores it with `frozen_at` and the round, sets status `frozen`, clears the void and clears `seats_returned`. It returns the hash in `additionalContext` (`Candidate frozen: <id> round <n> sha256:...`; delivery confirmed at CLI level as a system reminder on the next turn, U4, but a model may overlook it, so the file and the done-gate deny text carry the hash too) and it is in `reviews/<id>.json` (Master can `Read` it; state files are denied for writes only). Master puts the hash and the round in the seat prompt as `CANDIDATE: sha256:<hex>` and `ROUND: <n>` (W10) and quotes the hash in `[ACCEPT]`. Then Master spawns the seats. The `PreToolUse(Agent)` hook only checks that the plan exists, status is `frozen`, and the seat is in the plan seats (W7). For `R0`, `[ACCEPT]` follows the plan directly: no seat is spawned and the hash from step 3 is the one quoted.
4. Void rule: after `frozen`, any write by that bead's `agent_id`, or any write by anyone to an **exclusive** path of the bead, sets `review_voided = true` with `void.by/path/at`. Writes by other agents to a **shared** path do not void. A voided candidate needs a new `[REVIEW-PLAN]` round before `done()`.
5. `done()` hook recomputes the hash from disk for exclusive paths and compares. This also catches edits made through `Bash` (`sed -i`) that PostToolUse cannot see. Shared paths rely on the edit log only (a Bash edit to a shared file is an unverified gap, section 11).
6. After `CHANGES_REQUESTED`, the next write by the Worker sets status `rewriting` without voiding. Master then sends `[REVIEW-PLAN] <id>` with `Round: <n+1>` (new candidate, new void state). A seat verdict whose round is not the current round, or that arrives while status is not `frozen`, is ignored and counted as a fact (it cannot satisfy the done gate).

Re-review continues the same independent seat (`SendMessage` to its agent ID) with the new `CANDIDATE:` hash and its own prior findings; a replacement seat gets a neutral first brief (SLP `review-gates.md`). `SendMessage` itself is not hooked: the new round starts at the `[REVIEW-PLAN]`, so no hook has to see the resume. Prior approval never transfers to a new candidate.

State transitions are one table in W4 (one row per status and event).

### 4.3 Done gate (decision 6, plan-review P2-3)

Tool: `done`, provided by the beads-village MCP server. Source of the name: `mcp-beads-village-ref/beads_village/tools/__init__.py` (`TOOLS["done"]`, inputs `id` (required), `msg`) and `mcp-beads-village-ref/beads_village/server.py:54` (tool name is the dict key). That clone is gitignored and `.mcp.json` runs the npm package, so the same names for the published package are unverified (U17). Full names:
- `mcp__beads-village__done` (project `.mcp.json` entry)
- `mcp__plugin_oh-my-beads_beads-village__done` (plugin-bundled server)

The existing matcher in `hooks/hooks.json` (`mcp__.*beads.*`) already routes both to `pre-tool-enforcer.mjs`; `beadsVillageCommand()` in `scripts/helpers.mjs` already maps both to `done`. No matcher change.

Order inside the enforcer: the done gate runs **before** `detectRole`, so it applies to the main thread (Master has no `agent_id`, and `pre-tool-enforcer.mjs:239` returns "no role -> unrestricted" today). "Main thread" means `agent_id` absent everywhere in this spec; `agent_type` is not used for it, because a `--agent` main-thread session may carry `agent_type` (U6).

Gate logic (active `session.mode == "mr.beads"` only; Mr.Fast and inactive sessions pass):

| Check | Deny reason (W7) |
|---|---|
| `reviews/<id>.json` exists and has a plan (status is not `open`) | `DONE-GATE: no REVIEW-PLAN for <id>` |
| decision is `ACCEPT`, recorded from the main thread | `DONE-GATE: no ACCEPT for <id>` |
| `review_voided` is false and recomputed hash equals the stored candidate | `DONE-GATE: candidate changed after review for <id>` |
| every seat in `seats` has a verdict recorded in the current round (`seats_returned.<seat>.round == round`) with `P1=0`, or `seats` is `none` and `plan_reason` is non-empty | `DONE-GATE: seat <name> missing or P1>0 for <id>` |
| `[ACCEPT]` body `Candidate:` equals the stored candidate | `DONE-GATE: ACCEPT bound to a different candidate for <id>` |

`enforce.doneGate` (W6): `deny` (default), `warn` (adds context only), `off`. A hook failure (bad JSON, missing file) allows and logs; the gate must not strand a session. One case is not a failure but would strand Master: the PostToolUse record is never written (U13: the `msg`/`reserve` shapes are unverified, or the 5 s PostToolUse limit killed the hook). So PostToolUse increments `msg_seen` in `<S>/hook-health.json` for every MCP `msg` it parses. If `msg_seen` is 0 when `done()` is called, the gate runs in `warn` mode for that call and adds fact `gate-blind` (R-07). A candidate recorded as `unhashed` (W3 overrun) also warns instead of denying.
Also denied for every role while a Mr.Beads session is active: `Bash` commands that close beads outside `done` (`br close`, `bd close`, `br update ... --status closed`, `bd done`). Pattern in W7.
State files are hook-owned: paths under `getProjectStateRoot(cwd)` (the `projects/<hash>/` tree) are denied for `Write/Edit/MultiEdit` by every role including Master. The rest of `getSystemRoot()` (`config.json`, `setup.json`, global `skills/`) stays writable so `learn this` and config edits keep working (R-12). Today Master's `fileRestriction` regex `(?:^|[/\\])\.oh-my-beads[/\\]` also matches `~/.oh-my-beads/projects/<hash>/reviews/<id>.json`, so Master could forge a record (Challenge C4). The new rule: Master may write only under `<cwd>/.oh-my-beads/` and never under the project state root. This protects against drift and accident. A Master using `Bash` to write files is outside what hooks can fully stop (section 11).

`session.json` is the one hook-owned file Master must change (Phase 0 `feature_slug`, phase updates). Master does that through `node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase <phase> --session-id <id> --data '<json>'` via `Bash`, which the state-owner rule does not block (it matches `Write/Edit/MultiEdit` only). Lane B edits `skills/master` and `skills/cancel` to use it (`skills/cancel` also stops reading the legacy `.oh-my-beads/state/session.json`). All state files of one session, `session.json`, `reviews/`, `supervisor.json`, `supervisor/`, live in the same directory: `resolveStateDir(cwd, hookInput).stateDir` (W4). It assumes subagent hooks carry the parent's `session_id` (U16, confirmed). Master learns the id from the line `OMB-STATE: session_id=<id> dir=<S>` that `scripts/session-start.mjs` adds to its `additionalContext` (R-09; `$CLAUDE_SESSION_ID` is not a documented variable).

### 4.4 Review selection (decision 7, plan-review P2-5)

Each bead carries `Risk: R0|R1|R2|R3` and `Disposition:` in its description, set by the Architect at decomposition (W2). Master may raise the risk. Lowering it needs `Downgrade-Reason`. Master records the selection in the `[REVIEW-PLAN]` message, which also freezes the candidate (4.2).

**Selection is advisory (S-07).** The hook does not check `Risk` against `Bead-Risk`, the seat minimums, `Downgrade-Reason`, the R0 reason length or `review.skipMaxFiles`. It enforces one thing: a plan exists, and every seat the plan lists returned in the current round with `P1=0` (`seats: none` needs a non-empty `Reason`). The hook records the plan fields as written and computes these as facts in `supervisor/<n>.facts.json`; the Supervisor lists them and does not deny anything: `Risk` below `Bead-Risk` or below the bead description's `Risk:` (the Supervisor reads `.beads/issues.jsonl`), seats below the table minimum, missing `Downgrade-Reason`, an R0 skip with a `Reason` shorter than 20 characters, an R0 skip over more than `review.skipMaxFiles` reserved files. Reason: the hook has no reliable source for the bead's `Risk:` (it would have to parse `add()` input and `show()` output), and Master can lie to a hook but not to the Supervisor's transcript read.

```
[REVIEW-PLAN] <id>   body: Round / Bead-Risk / Risk / Downgrade-Reason / Seats / Reason     (W2)
```

| Risk | Typical bead | Seats (minimum, advisory) | Skip allowed | `done()` accepts |
|---|---|---|---|---|
| R0 | docs, comments, config text, container or epic bead; at most `review.skipMaxFiles` (1) reserved file; no code behavior | none | yes, `Reason` (non-empty for the hook; at least 20 characters is a Supervisor fact) | `ACCEPT` with `Seats-Returned: SKIPPED`, plus the reason. Supervisor lists every skip. |
| R1 | single code bead, no shared interface | `reviewer` | no | `ACCEPT` after `reviewer` returned `APPROVE`, or `FINDINGS` with `P1=0` and each finding ruled |
| R2 | 3 or more files, shared interface, shared-mode reservation, data format or migration | `reviewer`, `verifier` | no | both seats returned in this round, `P1=0`; `verifier` lists at least one command with exit code (checked by `subagent-stop.mjs` for every `verifier` handback) |
| R3 | auth, secrets, crypto, permissions, external effects, hook or enforcement code | `reviewer`, `verifier`, `security-reviewer` | no | all three seats returned in this round, `P1=0` |

Rules:
- Seats may exceed the minimum with a `Reason`. More than the minimum plus a third re-review round is flagged AP-8 (ceremony capture).
- "Review before close" (AGENTS.md Concurrency Rule 5) becomes: **a verdict bound to a frozen candidate, or a recorded `R0` skip, before close.** The per-bead HARD-GATE in `skills/reviewer` ("Master MUST spawn a Reviewer for every completed bead") becomes "for every bead with Risk of R1 or higher".
- Retries: `CHANGES_REQUESTED` resumes the same Worker via `SendMessage` (max 2, then the debugging skill, then escalate), as today. Three consecutive findings of the same class trigger mechanism investigation, not a fourth point fix (SLP `review-gates.md`; AP-3).

Phase 6.5 (feature-level review) is kept and risk-selected. The round risk is the maximum bead risk of the phase.

| Round risk | 6.5 seats (spawned by Master, W10) | Batch verification |
|---|---|---|
| all R0 | skipped, recorded as `[ROUND-REVIEW] <feature> <k>` with `Reason` | not required if no source changed, else `verifier` |
| max R1 | `code-reviewer` (Code+Architecture) and `reviewer` `MODE: learnings` | `verifier` on the phase candidate |
| R2 or R3 | all 3: `code-reviewer`, `security-reviewer`, `reviewer` `MODE: learnings` | `verifier` on the phase candidate |

Findings become beads created **by Master** (`add`, using `skills/reviewer/references/review-bead-template.md`): `P1` = fix bead in the same round, blocks Phase 7; `P2/P3` = follow-up beads. Peers no longer call `add`. 6.5 is not hook-gated at `done()`; Phase 7 entry is checked by the Supervisor facts (`[ROUND-REVIEW]` present) and by the Phase 7 checklist.

`.oh-my-beads/protocol.md` (optional, one page, section 7) can set thresholds that raise the default risk for named paths.

## 5. Phase-by-phase changes

Phase numbers and gates are unchanged. "Master" below means the Master skill (`skills/master/SKILL.md`, lane B).

| Phase / gate | Today | Change |
|---|---|---|
| 0 Load memory | learnings + project memory | Also read `.oh-my-beads/protocol.md` if present (section 7). Write `session.json` through `state-bridge.cjs` (4.3): `feature_slug`, `slp: {version: 1}`. Nothing else (bead files are created by hooks). |
| 1 Scout | Master spawns Scout (exploration, then synthesis). Scout spawns 1-2 Explorers. | Master spawns 1-2 `explorer` (haiku, `DISPOSITION: Scout`, `MODE: map`) first, then the Scout(s) with `## Explorer Findings` in the prompt. Scout loses `Agent`. Scout ends with `HANDBACK: Scout DONE` and still writes `CONTEXT.md`. |
| Gate 1 | `AskUserQuestion` on D1..Dn | First question line is `GATE 1`. Handshake (2.3): wait for `supervisor-<n>.md`, quote its path, answer P1 items. |
| 2 Architect (planning) | Architect spawns 2-4 Explorers | Master spawns the Explorers (areas chosen from CONTEXT.md decisions), passes `## Explorer Findings`. If the Architect needs more, it returns `DEPENDENCY_REQUEST` naming the research; Master spawns and resumes it (`SendMessage`). Plan gains `Strongest-Counterargument` and `Reversal-Conditions` per major decision. Master writes `plan.md` after approval as today. |
| Gate 2 | approve / revise (max 3) / restart | First question line is `GATE 2`. Same handshake. Revision loop unchanged. |
| 3 Decomposition | Architect returns beads, Master `add()`s | Each bead description gains `Risk:`, `Disposition:` (W2). Architect returns `Is-Final-Phase`. Master `add()`s; Peers never call `add`. |
| 4 Validation | validating skill, spawns plan-checker, spikes, bead-reviewer | All three spawns are Master's, and stay in Master's context. Mapping in W10. Statuses `OK\|ISSUE` per dimension, overall `APPROVE\|FINDINGS`. Dimension 7 (verification completeness) also checks that every bead has `Risk` and `Disposition`. |
| Gate 3 | Sequential or Parallel | First question line is `GATE 3`. Same handshake. |
| 5 Execution | Worker claims, reserves, implements, `msg` | `reserve(..., reason="bead:<id>")`. Handback block plus `[DONE] <id>` msg. After `[DONE]` the Worker makes no further writes until resumed (candidate pause). `REOPEN_REQUEST`, `DEPENDENCY_REQUEST`, `BLOCKED` replace the ad-hoc BLOCKED variants. Swarming templates use the W2 subjects only. |
| 6 Per-bead review | Master spawns Reviewer for every bead; PASS/MINOR/FAIL | Master sends `[REVIEW-PLAN]` with `Round` (this freezes the candidate and returns its hash), spawns the seats in 4.4 with `BEAD: <id>`, `CANDIDATE: <hash>` and `DISPOSITION: Reviewer` (none for `R0`), collects `[APPROVE]`/`[FINDINGS]`, rules, then records `[ACCEPT]`, `[CHANGES_REQUESTED]` or `[BLOCKED]`, then calls `done()` (hook-gated). After `CHANGES_REQUESTED` and the rewrite, Master sends a new `[REVIEW-PLAN]` with `Round + 1`. |
| 6 Batch verification | Reviewer runs full build, test, lint | `verifier` seat spawned by Master on the phase candidate. Result `APPROVE`/`FINDINGS` plus `Commands`. Failure -> identify the bead(s) and resume the Worker(s); max 2 iterations. |
| 6.5 Full review | Reviewer (full-review mode) spawns 3 specialists | Master spawns the seats directly (4.4 table). `skills/reviewer` keeps the specialist prompts (`references/review-agent-prompts.md`) as seat instructions; its "full-review mode that spawns" text is removed. Master creates the beads from `FINDINGS`. |
| Round close | loop back to Phase 3 if not final | If `supervisor.at` has `round` (default): send `[ROUND-CLOSE] <feature> <k>` after every phase, the final one too. |
| 7 Summary + compounding | Master + compounding skill spawns 4 agents on `executor` | The 4 analysis agents run on `explorer` with `model="sonnet"` (Scout disposition: facts, inferences, unknowns), because `executor` is an Engineer with write tools and Mr.Fast only. Learnings gain an `anti_patterns:` list (AP ids hit). WRAP-UP lists each `supervisor-<n>.md`, its P1 answers, and every R0 skip. Verify closure with `br list --json` filtered by status, or `.beads/issues.jsonl`, not only `ls(status="open")`, which returned nothing for an open issue in the spike (U18); lane B edits `skills/master` (lines 394, 460) and `skills/swarming` (line 247). |

Cancel (`skills/cancel`): also stop a running Supervisor (kill PID from `supervisor/<n>.pid`, mark `supervisor.json` status `FAILED reason=cancelled`) and delete `reviews/` for the session.

## 6. Anti-patterns shipped (6-8, checkable)

From SLP `anti-patterns.md` (20 hypotheses). Plan-review D1 says ship only those a hook or a transcript read can check. Each has an id, a detector, and one bounded response. IDs are frozen (W8).

| Id | SLP # | Pattern | Detector | Response |
|---|---|---|---|---|
| AP-1 | 1 | Authority gradient in a review brief | `PreToolUse(Agent)` on reviewer-set spawns: prompt matches `expected verdict`, `should (pass\|approve)`, `prior findings:` (first review). Brief that names the Worker: Supervisor transcript read | deny with the rule; Master re-sends a neutral brief (outcome, candidate, mandate, facts, falsifiable questions) |
| AP-2 | 6 | Moving-scope collision | PostToolUse: write after freeze, or two writers on one exclusive path | set `review_voided`; Supervisor lists it; Master restarts the round |
| AP-3 | 3 | Parachute patches | bead reaches `Round >= 2` with the same finding class, or 3 `CHANGES_REQUESTED` in a phase | add `AP-3` to the next gate question; Master invokes the debugging skill before round 3 |
| AP-4 | 7, 16 | Self-acceptance, status as acceptance | `[ACCEPT]` without matching seat verdicts, or `done()` after only `[DONE]` | `done()` denied (4.3); Supervisor lists attempts |
| AP-5 | 8 | Test-shaped proof | R2/R3 `verifier` or Engineer handback with no `<cmd> => exit <n>` line, or all criteria checked with only lint/syntax run | `subagent-stop` blocks once; Master asks for a falsifying check |
| AP-6 | 10 | Polling and loop debt | same read-only beads call (`ls`, `inbox`, `reservations`) 5 times with no state change; gate denials beyond the cap | warn Master; Supervisor reads inbox only on events |
| AP-7 | 9 | Over-engineering (scope inflation) | Worker writes outside its reservation, or `Candidate-Paths` in the handback exceeds the bead scope | PostToolUse flag; reviewer `Scope Adherence` dimension fails |
| AP-8 | 11 | Ceremony capture | seats beyond the table minimum with no `Reason` (a fact the hook computes from the plan, never a deny), or more than 2 review rounds on one bead | Supervisor lists; Master justifies at the next gate |

Detectors that need a field W1 does not define are Supervisor transcript reads, not hook rules: AP-3 "same finding class", AP-5 "all criteria checked with only lint/syntax run", AP-6 "no state change". Hooks check only what W1, W2 and W7 define.

Not shipped: SLP #2, 4, 5, 12-15, 17-20. #17 (supervisor overreach) and #20 (verdict-first supervision) are handled by construction: the Supervisor role table has no write path except its report, and its report format forbids verdicts (W5).

## 7. Optional `.oh-my-beads/protocol.md`

One page. Read by Master in Phase 0 only. It may hold exactly one thing no other place holds: repo-specific review thresholds.

```
# protocol
risk_floor:            # raise default risk for matching paths
  - paths: ["scripts/**", "hooks/**"]   risk: R3
  - paths: ["docs/**", "*.md"]          risk: R0
review_skip_max_files: 1
```

Everything else stays where it is (AGENTS.md, `.claude/CLAUDE.md`, project-memory directives, `priority-context.md`). If the file is absent, defaults in 4.4 apply. Master copies the effective floor into each `[REVIEW-PLAN]` as `Reason`. The hook does not read this file (it only reads the `[REVIEW-PLAN]`), so a stale file cannot break `done()`.

## 8. Plan-review findings: decisions and locations

| Finding | Decision | Where |
|---|---|---|
| P1-1 Supervisor has no independent runtime | Hook checkpoints + detached headless run at gates + user-run skill. Master does not spawn it. | 2.1, 2.2, 2.3, W9 |
| P1-2 R3 split not disjoint, orphans | Split by role and by file; every touched file listed once; orphans assigned (CLAUDE.md, using-oh-my-beads, mr-fast, setup, doctor, cancel, config). | Appendix O |
| P1-3 Handback/verdict strings collide | One frozen appendix, old -> new map, hooks and tests assert it. | W1-W3, W11, O tests |
| P1-4 R3 repeats moving-scope collision | One git worktree per lane on `feat/slp-{a,b,c}`; integrator merges; lane C proves done on its own tree with a recorded tree hash. | O.0, O lane rules |
| P2-1 "Only Master spawns" touches 10+ files | `disallowedTools: Agent` in 3 agent files, 3 hook entries, fan-outs moved to Master, supervisor entry added to the enforcer. | 5, W10, O lanes A/B/C |
| P2-2 Frozen candidate unspecified | Hash of reserved paths and regions, write log per bead by `agent_id`, void on later write. Freeze on Master's `[REVIEW-PLAN]`. | 4.2, W3, W4 |
| P2-3 Done gate needs a hook and the tool name | Tool is `done`; both prefixes confirmed in source; gate runs before role detection. | 4.3, W7 |
| P2-4 No review of the spec before R3 | Gate: one fresh read-only reviewer on this file between R2 and R3. | 12 (Build order) |
| P2-5 Reviewer selection silently replaces reviews | Risk table with what `done()` accepts, skip with reason, Rule 5 and Phase 6.5 reconciled. | 4.4 |
| P2-6 "Relays user decisions" has no channel, may fight gates | Supervisor never talks to the user mid-gate. Report file shown at the gate. Relay only through the user-run skill (`[RELAY]`). | 2.1, 2.3 |
| P2-7 Test churn unowned | Lane C owns tests, the doctor and setup count strings (`Agents = 13`). Evidence: `test/run-tests.mjs` (5365 lines) reads nothing from the plugin's `agents/` or `skills/` directories (only `.oh-my-beads/skills/` fixtures), so tests couple to A/B only through W strings. | O lane C |
| P3-1 Version and plugin.json description unowned | Integrator R4. | O.4 |
| P3-2 `DEFAULT_MODELS.supervisor` | Lane C, `scripts/config.mjs`. | O lane C |
| P3-3 Stacked on PR #1 | Branch is cut from `update/claude-code-2026-11` @ 6262c4e; R4 pins the head sha and rebases if it moves. | O.0 |
| P3-4 Weak proof for lane C | Lane reports attach `npm test` output and `git write-tree` hash of the tree it ran on. | O.0 rules |
| P3-5 Impact analysis before editing symbols | Lane C prompt must include `gitnexus_impact` for `detectRole`, `ROLE_RESTRICTIONS`, `KNOWN_ROLES`, `ROLE_DELIVERABLES`. | O lane C |
| Plan-review D1-D8 (cuts) | Applied: 8 anti-patterns, no monitoring machinery, no governance, no JSON records, no routing, protocol.md optional, no TestcaseAuthor file, one verdict vocabulary. | 1, 6, 7, 4.1 |
| Plan-review E (smaller) | Supervisor denied `done/claim/reserve/add`; `cancel` stops the run; background-subagent risk kept in section 11. | 2.2, 5, 11 |

## 9. Challenges (decisions pushed back, with evidence)

| # | Decision | Challenge | Evidence | Proposed |
|---|---|---|---|---|
| C1 | TestcaseAuthor "on test-engineer or architect with a write limit" | Only `architect` is enforceable. `test-engineer` may write any test file, and test files are code. | `pre-tool-enforcer.mjs` `test-engineer.fileRestriction` allows `*.test.*`, `tests/`; `architect.fileRestriction` allows only `.oh-my-beads/plans/` | TestcaseAuthor runs on `architect` only. |
| C2 | Supervisor launched "at the 3 gates ... Master must show and answer at the next gate" | A report that arrives after the gate question cannot inform the user's decision, and "next gate" lags a whole phase. | Gate questions are blocking `AskUserQuestion` calls (`skills/master/SKILL.md:177,207`) | Gate runs wait (bounded, 2.3) when `gate` is in `supervisor.at`; that is opt-in. Round-close runs follow the original "next gate" rule and are the default (R-06): Master shows the last report at the next gate. |
| C3 | (same) The gate wait is a hook deny and retry loop | It can cost up to 9 denied calls at the default timeout, and Master spends turns on `sleep`. | `ceil(180/20) = 9` | Cap is `supervisor.timeoutSec`; the retry text is exact; the default is `supervisor.at = ["round"]`, so only users who opt in to `gate` see it. No documented hook can pause a tool call for minutes, so a deny and retry is the only option found. |
| C4 | Hook state is "file Master does not own" | Master can write it today. | Master `fileRestriction` regex matches `~/.oh-my-beads/...` (`pre-tool-enforcer.mjs:49`) | Tighten to `<cwd>/.oh-my-beads/`; deny project-state-root writes for all roles; Master updates `session.json` through `state-bridge.cjs` (4.3). |
| C5 | "PASS/MINOR/FAIL removed everywhere" | doctor/setup use PASS as a health status (36 hits) and command results use PASS/FAIL. Deleting those breaks unrelated output. | `grep -c` on `skills/setup`, `skills/doctor` | Remove review verdicts only; command results become exit codes; health statuses stay (4.1). |
| C6 | `done()` hook is the gate | A bead can be closed through `Bash` (`br close`). | `br` is on PATH; `.beads/` is a br store | Add a Bash deny pattern while a Mr.Beads session is active (W7). |
| C7 | Done gate "must not depend on role detection" | The sender check for `[ACCEPT]` ("main thread") relies on the absence of `agent_id`. | Documented: `agent_id`/`agent_type` present inside subagents (`hooks.md:22`). The absence rule is not tested. | Unverified item U6 in section 11. If false, add a `Lead: master` line to the `[ACCEPT]` body (a W2 change) and require it plus no `agent_id`. |

## 10. Spike (run 2026-11-30, Claude Code 2.1.323, no billable call made; partly superseded by the live results in `spike-results.md`, see the status column in section 11)

Machine: `/home/nhatsang/Working/Code/OhMyBeads` at `feat/slp-workflow`. All commands exit before any API request, so cost was zero.

| # | Command | Result |
|---|---|---|
| S1 | `claude --version` | `2.1.323 (Claude Code)` |
| S2 | `claude -p --help \| grep -nE "agent\|plugin-dir\|--bare\|add-dir\|allowedTools\|disallowedTools\|permission\|max-budget\|no-session\|strict-mcp"` | Present: `--agent <agent>`, `--agents <json-or-file>`, `--plugin-dir <path>` (repeatable, "for this session only"), `--add-dir`, `--allowedTools`, `--disallowedTools`, `--permission-mode` (`acceptEdits auto bypassPermissions manual dontAsk plan`), `--permission-prompts host\|none`, `--max-budget-usd`, `--no-session-persistence`, `--strict-mcp-config`, `--mcp-config`, `--output-format`, `--model`, `--effort`, `--settings`, `--setting-sources`, `--bare`. `--bare` skips plugin hooks and reads only `ANTHROPIC_API_KEY` (no OAuth), so it is not used. No `--max-turns` line in help; `maxTurns` comes from the agent file. |
| S3 | `claude --plugin-dir /home/nhatsang/Working/Code/OhMyBeads plugin details oh-my-beads` | `oh-my-beads 1.3.0`; `Skills (20)`; `Agents (12)`: reviewer, explorer, verifier, code-reviewer, security-reviewer, test-engineer, worker, fast-scout, executor, master, scout, architect; `Hooks (10)`; `MCP servers (1)  beads-village`; always-on cost ~2,112 tokens. (The earlier note `plugins.md:22` said `Agents (0)`; PR #1 fixed it.) |
| S4 | `claude auth status` | `"loggedIn": false`, `"authMethod": "none"`, `"apiProvider": "firstParty"`. |
| S5 | `claude --plugin-dir . -p --agent oh-my-beads:worker --max-turns 1 "say ok"` | `Failed to authenticate: this login reached its time limit and cannot be renewed. Run \`claude auth login\` to sign in again, or use \`claude setup-token\` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs`. Exit 1. `--max-turns` was accepted (no "unknown option" error) though it is not in the help output. |
| S6 | `claude --plugin-dir . -p --agent oh-my-beads:nosuch --max-turns 1 "say ok"` | `--agent 'oh-my-beads:nosuch' not found. Available agents: claude, Explore, general-purpose, oh-my-beads:architect, oh-my-beads:code-reviewer, oh-my-beads:executor, oh-my-beads:explorer, oh-my-beads:fast-scout, oh-my-beads:master, oh-my-beads:reviewer, oh-my-beads:scout, oh-my-beads:security-reviewer, oh-my-beads:test-engineer, oh-my-beads:verifier, oh-my-beads:worker, Plan, statusline-setup`. Exit 1. Agent resolution happens before authentication. |
| S7 | `claude agents --json` (with `--plugin-dir .`) | Lists background sessions of the machine (unrelated). Not used further. |

Conclusions
- Verified: `-p --agent oh-my-beads:<name>` with `--plugin-dir` resolves plugin agents headless (S6: the error lists all 12 plugin agents, so a 13th file `agents/supervisor.md` will resolve the same way).
- Verified: the flag set the launcher needs exists (S2).
- Not verified: a real `claude -p` run. The login is expired, so the "one tiny call" was not possible. Owner action, then re-run once:
  `claude auth login` (or `claude setup-token` and `export CLAUDE_CODE_OAUTH_TOKEN=...`), then
  `cd /home/nhatsang/Working/Code/OhMyBeads && claude --plugin-dir . -p --agent oh-my-beads:explorer --max-budget-usd 0.05 --no-session-persistence "Reply with the single word ok"`.
  Expected: `ok`, exit 0. Until this runs, the supervisor launch path is unproven end to end, and the launcher must treat a failed start as `Status: FAILED` (2.3 step 5).
- Not verified (no cheap check exists): U1 to U17 in section 11. Superseded in part by `spike-results.md` (section 11 has a status column).

## 11. Risks and what stays unverified

Unverified items and spike status (live results: `.oh-my-beads/history/slp-adaptation/spike-results.md`; CONFIRMED rows need no further check, the other rows keep the fallback named in the table)

| Id | Item | Check | Fallback if false | Spike status |
|---|---|---|---|---|
| U1 | A real headless `claude -p --agent oh-my-beads:supervisor` run, started from a hook, with the user's OAuth login. Also: a nested `claude -p` under a Claude Code hook works (env markers such as `CLAUDECODE`), `--strict-mcp-config` also keeps out the plugin-bundled `beads-village` server (the plugin's own `.mcp.json` loads it), and a `$1` cap is enough for a facts-first read | the S5 command above after login; then lane C smoke test; check `claude mcp list` inside the child | `supervisor.at = []`; the user-run skill still works; if the plugin MCP loads anyway, the enforcer supervisor role table already denies its write tools | PARTIAL: child starts, `--strict-mcp-config` gave `mcp_servers: []`; never reached `result` (503); OAuth untested. A child with no `result` after `timeoutSec` is `FAILED`/`TIMEOUT` (W9) |
| U2 | Detached child survives the hook process and `run.cjs`'s `execFileSync` | lane C test: launch `sleep`, hook exits, process alive | `nohup`/`setsid` wrapper | CONFIRMED |
| U3 | `AskUserQuestion` `tool_input` shape (for `GATE <n>` and path checks) | log one real input | the 2.3 step 2 fallback: `tool_input.question`, then the first string value of `tool_input` (W7) | INCONCLUSIVE: needs an interactive TUI run; headless `-p` has no `AskUserQuestion`, so a headless Master never triggers the gate run, round close still works |
| U4 | `PreToolUse` `additionalContext` is delivered to Master on `allow`, and `PostToolUse` `additionalContext` is delivered after an MCP `msg` call (the freeze hash, 4.2 step 3) | lane C live check (changelog says 2.1.110 fixed the failure case; PostToolUse context: `hooks.md:170`) | the freeze hash is also written to `reviews/<id>.json`; Master reads it with `Read` | CONFIRMED at CLI level (system reminder on the next turn); a model may overlook it, so the file and the deny text carry the hash too (R-08) |
| U5 | `disallowedTools: Agent` in a plugin agent file is honored once `subagent_type` is set (`agents.md:185` item 2) | spawn scout, try `Agent` | the hook deny (W7) is the second layer; keep both | CONFIRMED |
| U6 | Main-thread events carry no `agent_id` (the notes quote it as present "when ... the hook fires inside a subagent", `hooks.md:22`, middle elided), so the `[ACCEPT]` sender can be told from a Peer. `agent_type` may also appear on a `--agent` main thread, so only `agent_id` is tested | log one `msg` from Master and one from a Worker | C7 fallback | CONFIRMED |
| U7 | `agent_type` is present for a `--agent` main-thread session (Supervisor role table) | log in the U1 run | `OMB_AGENT_ROLE=supervisor` is set anyway and the enforcer already reads it | CONFIRMED |
| U8 | `.beads/issues.jsonl` is current when the Supervisor reads it (br flush) | compare with `br list --json` | allow `Bash(br list *)` (already in the allow list) | CONFIRMED (for `add`; but see U18) |
| U10 | `msg(to="master")` and `to="supervisor"` reach the right `inbox()` (REFUTED, see status). The server stores `to` as a free string (`beads_village/messaging.py:203-206`) and matches it to the reader's agent id or `all` | live `init` + `msg` + `inbox` test | use `to="all"` with the bead `thread`; the hooks never read `to` | REFUTED: one shared server, identity `agent-<pid>`; outcome adopted: `to="all"` everywhere (R-01, W2) |
| U9 | The path-scoped allow rule `Write(.oh-my-beads/history/*/supervisor-*.md)` is valid in `--allowedTools` | the U1 run | allow plain `Write`; the enforcer's supervisor `fileRestriction` still limits the path | INCONCLUSIVE (not run) |
| U11 | A hook-denied `AskUserQuestion` is retried by Claude Code after the deny reason, without stopping the turn or escalating to the user (2.3) | lane C live check with a stub hook that denies twice | `supervisor.at = ["round"]`: no deny at gates; Master shows the last report path at the next gate | INCONCLUSIVE (tool absent headless); the reason `gate` is opt-in (R-06) |
| U12 | `PreToolUse(Agent)` hook input has `tool_input.subagent_type` and `tool_input.prompt`; `subagent_type` may be prefixed (`oh-my-beads:reviewer`) or bare (`verifier`) | log one spawn each; hooks normalise with `stripAgentPrefix` | the review-spawn, AP-1 and spawn-rule gates allow and log (no deny), the done gate still holds | CONFIRMED (prefixed form). A spawn with no `subagent_type` runs as `general-purpose` (R-11). Spawn is async: `PostToolUse(Agent)` fires at launch and nothing waits on it; seat results come from `[APPROVE]`/`[FINDINGS]` and `SubagentStop` |
| U13 | `PostToolUse` input shapes: `tool_input` for `msg` (`subj`, `body`, `thread`), `reserve` (`paths`, `region`), `Edit`/`Write` (`old_string`, `new_string`, `content`) and `tool_response` for the `reserve` grant | log one of each | hook falls back to the whole `tool_input` JSON string; granted paths default to the requested ones and are flagged `unverified-grant` in the facts | INCONCLUSIVE (Bash/Agent shapes logged only); lane C captures fixtures (O.3 check 4); `gate-blind` degrade (4.3, R-07) |
| U14 | `maxTurns` and `model` from an agent file apply to a `--agent` main-thread session; `--max-turns` works headless | the U1 run | the launcher passes `--max-turns 25` and `--model` explicitly (W9) | PARTIAL: `model` and `--max-turns` CONFIRMED; agent-file `maxTurns` not shown to apply on a `--agent` main thread, so the launcher's `--max-turns 25` is the real cap |
| U15 | A plugin skill with `context: fork` and `agent: oh-my-beads:supervisor` runs under that agent's tool limits (`skills-memory.md:16`) | run `/oh-my-beads:supervise` once, check the enforcer log role | fall back to the headless run only; document the skill as best-effort | INCONCLUSIVE (not run); if fork is ignored `/supervise` runs with the user's full tools, so the skill text says `report only; write nothing but supervisor-<n>.md` (best-effort, not enforceable, R-17b) |
| U16 | Subagent hooks carry the same `session_id` as the main thread, so `resolveStateDir` gives one directory for Master, Workers and hooks | log `session_id` from a Worker hook and from Master | key the state dir by `getProjectStateRoot(cwd)` plus `session.json.session_id`, written by Master in Phase 0 | CONFIRMED |
| U17 | The published npm package `beads-village` (what `.mcp.json` runs with `npx -y`) lists `done`, `reserve`, `msg` with the same input names as the local reference clone, which is gitignored (4.3 source) | one `tools/list` call against the package | change the W2/W7 tool names to the published ones before R3 | CONFIRMED |
| U18 | The beads-village `ls(status="open")` filter name returns open issues (Phase 7 closure check, R-18) | one `add` then `ls(status="open")` and `br list --json` | verify closure with `br list --json` or `.beads/issues.jsonl` | NEW: in the spike `ls(status="open")` returned `{"items":[],"total":0}` right after `add`, so "must return empty" passes falsely |
Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Shared-file edits through `Bash` are not in the edit log | a shared region can change unseen | exclusive paths are re-hashed from disk at `done()`; shared paths flagged in the Supervisor facts; reviewers read the file, not the log |
| Master can write files with `Bash` | the hook state could be forged by a determined Master | guards target drift and accident, not an adversary; the Supervisor reads raw transcripts, not Master's summary |
| Master's extra spawns (it now spawns Explorers and 6.5 seats) raise turns and wait time, and subagents run in background by default | longer sessions; Stop hook ignores `background_tasks` | run the P2-C live test from PR #1 notes first; keep seat counts at the table minimum |
| Gate denial loop confuses Master | up to 9 retries (none when pre-flight fails) | exact retry text in the deny reason, one `sleep 20` per retry, hard cap, then stub report; U11 |
| Concurrent hook writes to state | lost write or void | one file per bead plus a `mkdir` lock (W4); two-process test in lane C |
| 5 hook scripts change at once | regressions in unrelated hooks | lane C runs the full existing suite (388 tests) plus new tests; no matcher changes |
| Cost | `<phases>` Supervisor calls per feature by default, `2 + 2 x <phases>` with `gate` on, at opus, high effort | `maxBudgetUsd` cap, the launcher's `--max-turns 25` (agent-file `maxTurns` is not shown to apply to a `--agent` main thread, U14), a wall-clock kill (W9), `supervisor.at` can be `[]` |
| Agent count 12 to 13 | doctor/setup strings, plugin description | lane C owns doctor/setup; integrator owns plugin.json and docs |
| `agents/master.md` is a prompt carrier and not the real Master | wording drift between it and `skills/master` | lane A keeps it to role, constraints, and a pointer to the skill; it repeats no verdict or subject strings |
| Spec itself is untested by a second reader | flaws built three times | Build order step 2: independent read-only review of this file before R3 |

Skipped in this spec: no code was written or run beyond the spike commands; `hooks.md` `if` handlers and `PostToolBatch` batching are not used (separate item); Mr.Fast changes beyond shared Peer wording.

## 12. Build order

1. R2: this spec, committed on `feat/slp-workflow` with `plan-review.md`.
2. Spec review: one fresh read-only reviewer checks W and O against the tree (plan-review P2-4). Fixes go into this file before R3.
3. R3: three worktrees from `feat/slp-workflow`, in parallel (A, B, C). Lane C needs A/B text for nothing: its tests simulate hook stdin.
4. R4: integrator merges `feat/slp-a`, `feat/slp-b`, `feat/slp-c` into `feat/slp-workflow` in that order, edits the integrator files, runs the checks in O.5. A fresh reviewer (not the integrator) reviews the integrated head (SLP: lane reviews do not prove integration).

---

# Appendix W: FROZEN wire format

Everything a skill, an agent file, a hook or a test shares. Copy verbatim. Case, spaces and punctuation are part of the string. `<id>` is a beads_village issue id (for example `bd-12`); `<n>`, `<k>` are integers; `<slug>` is `session.json.feature_slug`.

## W1 Handback block (all Peers)

The last message of every OMB Peer in a Mr.Beads session contains a block that starts with this header line (the hook uses the last matching line):

```
HANDBACK: <Disposition> <RESULT>
```

Regex (multiline, `subagent-stop.mjs`): `^HANDBACK: (Engineer|Architect|Reviewer|Scout|TestEngineer|TestcaseAuthor) (DONE|APPROVE|FINDINGS|REOPEN_REQUEST|DEPENDENCY_REQUEST|BLOCKED)\s*$`

| Disposition | Allowed RESULT |
|---|---|
| Reviewer | `APPROVE`, `FINDINGS`, `REOPEN_REQUEST`, `DEPENDENCY_REQUEST`, `BLOCKED` |
| Engineer, Architect, Scout, TestEngineer, TestcaseAuthor | `DONE`, `REOPEN_REQUEST`, `DEPENDENCY_REQUEST`, `BLOCKED` |

Field lines follow the header, one `Key: value` per line (list items start `- `). Hook-checked fields are marked (H); all others are prompt-level.

| Disposition + RESULT | Fields |
|---|---|
| Engineer `DONE` | `Feature:` `Bead:` `Candidate-Paths:` `Diff-Summary:` `Commands:` (H, at least one `<cmd> => exit <n>` line) `Checks-After-Last-Write:` (H, `yes` or `no`) `Acceptance:` `Self-Check:` `Assumptions:` `Risks:` `Dependencies:` |
| Architect `DONE` | `Feature:` `Problem:` `Ownership-Lifecycle-Failure:` `Alternatives:` `Recommendation:` `Strongest-Counterargument:` `Reversal-Conditions:` `Assumptions:` `Risks:` `Dependencies:` (+ `Beads-Proposed:` `Is-Final-Phase:` in decomposition mode) |
| Reviewer `APPROVE` or `FINDINGS` | `Feature:` `Bead:` or `Phase-Review:` `Candidate:` `Mandate:` `Counts: P1=<n> P2=<n> P3=<n>` (H) `Findings:` `Commands:` (H for `verifier`: every `verifier` `APPROVE` or `FINDINGS` has at least one `<cmd> => exit <n>` line, R-15) `Checked:` `Unchecked:` `Unverifiable:` `Assumptions:` `Risks:` `Dependencies:` |
| Scout `DONE` | `Feature:` `Sources:` `Facts:` `Inferences:` `Unknowns:` |
| TestEngineer `DONE` | `Feature:` `Bead:` `Granted-Artifacts:` `Commands:` `Coverage:` `Gaps:` |
| TestcaseAuthor `DONE` | `Feature:` `Bead:` `Cases:` `Coverage:` `Unknowns:` |
| any `REOPEN_REQUEST` | `Failed-Premise:` `Consequence:` `Evidence:` `Decision-Needed:` |
| any `DEPENDENCY_REQUEST` | `Owner:` `Minimum-Interface:` `Evidence:` |
| any `BLOCKED` | `Missing:` `Evidence:` `Decision-Needed:` |

Rules enforced by `subagent-stop.mjs` (block once, then allow when `stop_hook_active` is true): header present; Reviewer `APPROVE` has `Counts` with `P1=0`; Reviewer `FINDINGS` has `Counts`; Engineer `DONE` has `Commands` and `Checks-After-Last-Write`.
Exempt: agent types `explorer`, `master`, `executor` and `fast-scout` (the last two are Mr.Fast), and any session where `session.mode != "mr.beads"`. A Reviewer spawned with `MODE: validate` has neither `Bead:` nor `Phase-Review:`; the hook checks those two only for `MODE: review|batch|specialist|learnings`. `Candidate:` is optional for the hook: when present it must equal the bead's stored candidate (else counted as a fact), when `unreported` the seat is bound by round and state (4.2), not by the hash.
Deliverable text per role (replaces `ROLE_DELIVERABLES` and `ROLE_DESCRIPTIONS` strings; `fast-scout` and `executor` keep theirs): scout `CONTEXT.md with locked decisions`; architect `Implementation plan or bead decomposition`; worker `HANDBACK: Engineer DONE and [DONE] <id> message to Master`; reviewer `HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master`.

## W2 beads_village messages and bead fields

Tool: `msg(subj, body, to, thread, importance, global, cc, ack_required)` (server schema). The label is the first token of `subj`. `thread` is the bead id for all bead messages. Sender is identified by the hook: no `agent_id` means main thread = Master; with `agent_id`, `agent_type` names the Peer role.

| Subject (exact) | Sender | `to` | Body first lines | Hook effect |
|---|---|---|---|---|
| `[DONE] <id>` | Engineer | `all` | the W1 Engineer block | status stays; marks handback time |
| `[BLOCKED] <id>` | any Peer or Master | `all` | `Missing:` `Evidence:` `Decision-Needed:` (Peer); `Verdict: BLOCKED` `Needs: <text>` (Master) | Master's sets decision `BLOCKED` |
| `[REOPEN_REQUEST] <id>` | any Peer | `all` | W1 fields | none |
| `[DEPENDENCY_REQUEST] <id>` | any Peer | `all` | W1 fields | none |
| `[CHECKPOINT] <id>` | Engineer | `all` | `Progress:` `Remaining:` `State:` | none |
| `[APPROVE] <id>` | Reviewer seat | `all` | `Seat: <agent role>` `Round: <n>` `Candidate: <hash or unreported>` `Counts: P1=0 P2=<n> P3=<n>` | records seat verdict for the current round (ignored if `Round` is not current or status is not `frozen`) |
| `[FINDINGS] <id>` | Reviewer seat | `all` | `Seat:` `Round:` `Candidate:` `Counts: P1=<n> P2=<n> P3=<n>` | records seat verdict (same round rule) |
| `[REVIEW-PLAN] <id>` | Master | `all` | `Round: <n>` `Bead-Risk: R<0-3>` `Risk: R<0-3>` `Downgrade-Reason: <text or none>` `Seats: <comma list or none>` `Reason: <text>` | creates the plan, **freezes the candidate** (W4), returns the hash |
| `[ACCEPT] <id>` | Master | `all` | `Verdict: ACCEPT` `Round: <n>` `Candidate: sha256:<hex>` `Seats-Returned: <seat>=<APPROVE\|FINDINGS>,... or SKIPPED` `Findings-Ruled: <n or none>` `Evidence: <line>` | decision `ACCEPT` |
| `[CHANGES_REQUESTED] <id>` | Master | `all` | `Verdict: CHANGES_REQUESTED` `Round: <n>` `Required: <list>` | decision `CHANGES_REQUESTED` |
| `[ROUND-REVIEW] <slug> <k>` | Master | `all` | `Seats: <list or none>` `Reason: <text>` | fact for the Supervisor |
| `[ROUND-CLOSE] <slug> <k>` | Master | `all` | `Phase: <n>` `Is-Final-Phase: true\|false` | launches a run when `round` in `supervisor.at` |
| `[RELAY] <n>` | `/oh-my-beads:supervise` session | `all` | `Human-verbatim: <text>` or `Inference: <text>` per line | none; Master reads `inbox()` |
| `[SWARM START] <slug>`, `[OVERSEER] <text>`, `[FILE CONFLICT] <path>`, `Re: [FILE CONFLICT] <path>` | unchanged from `swarming/references/message-templates.md` | | | none |

Bead description lines added by the Architect (decomposition), one per line, exact keys:

```
Risk: R0|R1|R2|R3
Disposition: Engineer|TestEngineer|TestcaseAuthor
```

`reserve` call (Worker): `reserve(paths=[...], mode="exclusive"|"shared", region="<text>", reason="bead:<id>", ttl=600)`. The server parameter is `region`, not `region_hint` (AGENTS.md wording is wrong and the integrator fixes it).

`to` is always `all`. Routing is by `thread` (the bead id) and the subject label. Hooks never read `to`. Reason: `to="<role>"` only reaches a reader whose `BEADS_AGENT` equals it, and the plugin sets none, so every reader has the id `agent-<pid>` (spike U10). Readers use `inbox(thread=...)` or `inbox(unread=true)`.

`done` call (Master): `done(id="<id>", msg="ACCEPT <candidate>")`.

SendMessage text to a Worker after `CHANGES_REQUESTED`: first line `CHANGES_REQUESTED for <id> (round <n>):`.

SendMessage text to a seat for a re-review: first line `RE-REVIEW <id> ROUND <n> CANDIDATE sha256:<hex>`.

## W3 Candidate hash

```
manifest line, exclusive path : <relpath>\0<sha256-hex of file bytes | MISSING>\n
manifest line, shared path    : <relpath>\0shared\0<edit-log digest hex>\n
edit-log digest               : sha256 over, in order of occurrence, sha256-hex(path \0 old_string \0 new_string) (Edit/MultiEdit) or sha256-hex(path \0 content) (Write), for that bead's agent_id, joined by "\n"
candidate                     : "sha256:" + hex(sha256(sorted manifest lines joined))
```
`<relpath>` is relative to `cwd`, `/` separators. A reserved directory is hashed as the sorted list of its file paths and file hashes; a glob in `reserve` paths is rejected by the hook (recorded as fact `glob-reservation`, not denied). Only paths granted in the `reserve` `tool_response` enter the manifest. Hashing is capped at 2 s and 200 files; on overrun the hook records `candidate: "unhashed"` and fact `hash-overrun`, and the done gate warns instead of denying (R-07). Phase candidate (`PHASE-REVIEW`): union of all exclusive paths of the phase's beads. Format check: `^sha256:[0-9a-f]{64}$`.

## W4 State files (hook-owned, one session directory)

Directory: `<S>` = `resolveStateDir(cwd, hookInput).stateDir`, which is `~/.oh-my-beads/projects/<hash>/sessions/<session_id>/` when the hook input has `session_id`. `session.json` is already there. Everything below lives under `<S>`, so a second terminal or an old session cannot read or overwrite it. The launcher passes this exact path to the Supervisor (W9). For the user-run skill see 2.1 mechanism 4.

Concurrency: PostToolUse runs in parallel for 2-4 Workers, and `writeJsonAtomic` is last-writer-wins. So there is no shared file. Each bead has its own file `<S>/reviews/<id>.json`, updated read-modify-write under a lock `<S>/reviews/<id>.lock` (`mkdir` lock, 5 tries 20 ms apart, a lock older than 5 s is stale and taken over; on failure the hook allows and logs). Cross-bead totals (AP counts) are summed from the bead files when read. Lane C adds a two-process test (two writers on one bead file, no lost entry).

`reviews/<id>.json`
```json
{ "version": 1, "bead": "<id>",
  "bead_risk": "R1", "risk": "R1", "seats": ["reviewer"], "plan_reason": "", "downgrade_reason": "",
  "reservations": [ { "agent_id": "", "paths": [], "mode": "exclusive", "region": "" } ],
  "writes": [ { "agent_id": "", "path": "", "at": "", "digest": "" } ],
  "round": 1, "status": "open",
  "candidate": null, "frozen_at": null,
  "seats_returned": { "reviewer": { "round": 1, "candidate": "sha256:...", "verdict": "APPROVE", "p1": 0, "p2": 0, "p3": 0, "at": "" } },
  "decision": null, "decision_round": null, "decision_candidate": null, "decided_at": null,
  "review_voided": false, "void": null,
  "ignored": [ { "event": "", "reason": "", "at": "" } ],
  "ap": []
}
```
`status` values: `open`, `frozen`, `reviewed`, `accepted`, `changes_requested`, `rewriting`, `blocked`. `decision` values: `null`, `ACCEPT`, `CHANGES_REQUESTED`, `BLOCKED`. `void` is `null` or `{ "by": "<agent_id>", "path": "", "at": "" }`. `seats_returned` keeps only the current round. `bead_risk`, `risk`, `downgrade_reason` are copied from the `[REVIEW-PLAN]` as written (advisory, 4.4).

Events (what the hook sees): `RESERVE` (granted paths), `WRITE` (by the bead's agent, or by anyone to an exclusive path of the bead), `PLAN(r)` (`[REVIEW-PLAN]` with `Round: r`), `VERDICT(seat, r)` (`[APPROVE]` or `[FINDINGS]`), `ACCEPT(r)`, `CR(r)` (`[CHANGES_REQUESTED]`), `BLOCK` (Master's `[BLOCKED]`). `VERDICT(seat, r)` counts only if the sender has an `agent_id`, `stripAgentPrefix(agent_type)` equals `Seat:`, `Seat` is in `seats`, and the sender's `agent_id` is not in the bead's `reservations`. Otherwise the event goes to `ignored` and sets fact `forged-verdict` (R-03). Exception: a verdict from a seat agent that is not in the plan, on a bead already `accepted`, goes to `ignored` with the fact `late-phase-seat` (a Phase 6.5 seat; it changes nothing). `PLAN(r)` is valid when `r == round + 1`, or `r == 1` and status is `open`; `PLAN` creates the bead file if absent (empty manifest, hash of the empty list), so a container bead with no `reserve` can be planned (R-14c). An invalid or out-of-place event changes nothing and is appended to `ignored`.

Transitions (one row per status and event; "same" = no status change):

| Status | RESERVE | WRITE | PLAN(valid) | VERDICT | ACCEPT | CR | BLOCK |
|---|---|---|---|---|---|---|---|
| `open` | log, same | log, same | compute candidate, clear `seats_returned` and void, `round = r`, `frozen` | ignore | ignore | ignore | `blocked` |
| `frozen` | log, same | set `review_voided` (and `void`), same | new round: `frozen` (candidate recomputed, void cleared) | if the VERDICT sender rule holds, `Round == round`, seat in `seats` and `Candidate` matches or is `unreported`: record in `seats_returned`; when every seat in `seats` has returned: `reviewed`. Else ignore | only if `seats` is `none` and not voided: decision `ACCEPT`, `accepted`. Else ignore | `changes_requested` (R-14a: one seat may return `P1` while another still runs; void not set) | `blocked` |
| `reviewed` | log, same | set `review_voided`, same | `frozen` | ignore (R-14b: the spawn gate allows seats only while `frozen`) | if every seat has `P1=0`, not voided and `Round == round`: `accepted`. Else ignore and add `AP-4` to `ap` | `changes_requested` | `blocked` |
| `accepted` | log, same | set `review_voided`, same | `frozen` | ignore | same (idempotent) | `changes_requested` | `blocked` |
| `changes_requested` | log, same | by any `agent_id` in the bead's `reservations` (so a replacement Worker counts, R-14d): `rewriting`, void not set; other writes: log, same | `frozen` | ignore | ignore | same | `blocked` |
| `rewriting` | log, same | log, same | `frozen` | ignore | ignore | same | `blocked` |
| `blocked` | log, same | log, same | `frozen` | ignore | ignore | ignore | same |

Reads (no state change): the `PreToolUse(Agent)` seat check needs status `frozen` and the seat in `seats`. The `done()` gate (4.3) needs status `accepted`, `review_voided == false`, `decision_candidate == candidate`, and the recomputed hash equal to `candidate`. A voided candidate is never accepted again until a new `PLAN(round + 1)`.

`<S>/hook-health.json`: `{ "msg_seen": <n> }`, hook-owned, same lock (R-07).

`<S>/supervisor.json`
```json
{ "next_n": 1,
  "runs": [ { "n": 1, "trigger": "gate-1-1", "status": "running", "pid": 0, "started_at": "", "ended_at": null, "denials": 0, "report": ".oh-my-beads/history/<slug>/supervisor-1.md", "p1": null } ] }
```
`status`: `running`, `COMPLETE`, `PARTIAL`, `FAILED`, `TIMEOUT`. Other files, all under `<S>`: `supervisor/<n>.facts.json`, `supervisor/<n>.log`, `supervisor/<n>.pid`. `supervisor.json` is written only by the launcher and the gate hook (one writer at a time: gates run on the main thread; the same `mkdir` lock applies).

`session_id` source (R-09): `scripts/session-start.mjs` (lane C) adds one line to the Mr.Beads `additionalContext`: `OMB-STATE: session_id=<id> dir=<S>`. Master passes that `<id>` as `--session-id` to `state-bridge.cjs`. Launcher fallback for `<slug>`: `feature_slug` from `<S>/session.json`, else the newest `.oh-my-beads/history/*/CONTEXT.md` directory.

`session.json` additions (Master writes in Phase 0 through `state-bridge.cjs`, 4.3): `"feature_slug": "<slug>"`, `"slp": { "version": 1 }`. Existing keys (`active`, `mode`, `current_phase`, `intent`) unchanged. `mode` values stay `mr.beads` and `mr.fast`.

## W5 Supervisor report (`.oh-my-beads/history/<slug>/supervisor-<n>.md`)

```
Supervisor-Report: <n>
Trigger: gate-<N>-<k>|round-<k>|manual
Feature: <slug>
Status: COMPLETE|PARTIAL|FAILED|TIMEOUT
P1-Count: <n>
P2-Count: <n>
P3-Count: <n>
## Facts
<hook-measured facts copied from supervisor/<n>.facts.json; no interpretation>
## Findings
### S<n>-F<k> P1|P2|P3 AP-<id>|none
Trigger: <what happened>
Consequence: <why it matters>
Evidence: <path:line, transcript ref, or reviews/<id>.json key>
Counterevidence-Or-Unknown: <what would disprove it, or what is not known>
## Open-Questions
<questions for Master or Human; no verdicts, no ACCEPT, no instructions to Peers>
## Unchecked
<what was not examined>
END-OF-REPORT
```
Complete means the file contains `END-OF-REPORT` and the header. A stub written by the hook has `Status: FAILED` or `Status: TIMEOUT`, `P1-Count: 0`, and a `Reason:` line. P1 means a blocking process failure (AP-2, AP-3, AP-4 with a closed bead, a skipped required seat); P2/P3 are advisory.

`gate-<N>-<k>`: gate `<N>` and counter `<k>` from the question's first line `GATE <N> <k>` (2.3 step 2).

Master's reply in the gate question: `SUPERVISOR-P1-RESPONSE:` then one line per P1: `S<n>-F<k>: ACT|REJECT|ESCALATE - <reason>`.

## W6 Config keys (`~/.oh-my-beads/config.json`, read by `scripts/config.mjs`)

| Key | Type | Default | Meaning |
|---|---|---|---|
| `models.supervisor` | `opus\|sonnet\|haiku` | `opus` | model alias for the Supervisor (added to `DEFAULT_MODELS`) |
| `supervisor.at` | array of `"gate"`, `"round"` | `["round"]` | when the headless run starts; `[]` turns it off. `"gate"` is opt-in until U11 and U1 are seen in a logged-in TUI run (R-06) |
| `supervisor.timeoutSec` | integer | `180` | after this the launcher wrapper kills the child and writes a stub report with `Status: TIMEOUT` (W9) |
| `supervisor.maxBudgetUsd` | number | `1` | passed to `--max-budget-usd` |
| `supervisor.bin` | string | `claude` | binary to run |
| `enforce.doneGate` | `deny\|warn\|off` | `deny` | done gate mode |
| `review.skipMaxFiles` | integer | `1` | most reserved files an `R0` skip may cover; checked as a Supervisor fact only, never denied |

`loadConfig()` merges these over defaults; invalid or missing values return defaults. Export `getSupervisorConfig()` and `getEnforceConfig()`.

## W7 Hook-checked strings

All PreToolUse denials keep the existing prefix `[oh-my-beads] ` (`emitDecision`). Every row below applies only when the session is active and `session.mode == "mr.beads"`; Mr.Fast and inactive sessions pass untouched. `subagent_type` values are normalised with `stripAgentPrefix` before matching (`oh-my-beads:reviewer` and `reviewer` are the same). Reason text after the prefix:

| Gate | Tool and condition | Reason (exact start) |
|---|---|---|
| Done gate | beads `done`, session `mr.beads`, any caller. The reasons `candidate changed`, `ACCEPT bound to a different candidate` and `no ACCEPT` end with ` (current candidate sha256:<hex>, round <n>)` (R-08); the prefixes stay exact | `DONE-GATE: no REVIEW-PLAN for <id>` / `DONE-GATE: no ACCEPT for <id>` / `DONE-GATE: candidate changed after review for <id>` / `DONE-GATE: seat <name> missing or P1>0 for <id>` / `DONE-GATE: ACCEPT bound to a different candidate for <id>` |
| Close bypass | `Bash` matching `/\b(?:br\|bd)\s+(?:close\|done)\b\|\b(?:br\|bd)\s+update\b[^\n]*--status[ =]closed/` while a Mr.Beads session is active | `CLOSE-BYPASS: use done() after ACCEPT` |
| Review spawn | `Agent`, `subagent_type` in `reviewer`, `verifier`, `code-reviewer`, `security-reviewer`, prompt has none of `BEAD:`, `PHASE-REVIEW:`, `MODE: validate` | `REVIEW-SPAWN: missing label BEAD|PHASE-REVIEW|MODE` |
| | prompt has `^ROUND: (\d+)$`: optional, never denied; a mismatch with the bead's `round` is recorded as a fact |
| | prompt has `^BEAD: (\S+)$` and the bead file has no plan, or status is not `frozen` | `REVIEW-SPAWN: no frozen REVIEW-PLAN for <id>` |
| | seat not in plan | `REVIEW-SPAWN: seat <name> not in plan seats for <id>` |
| | prompt matches `/expected verdict\|should (?:pass\|approve)\|prior findings:/i` on a first review | `REVIEW-SPAWN: brief violates AP-1` |
| Spawn rule | `Agent` with `subagent_type` missing or `general-purpose`, active `mr.beads` session, any caller (R-11; the spike saw such a spawn run as `agent_type: "general-purpose"` with no role table) | `SPAWN-RULE: subagent_type required (oh-my-beads:<role>)` |
| Spawn rule | `Agent` called by role in `scout`, `architect`, `reviewer`, `supervisor`, plus the existing denies | `SPAWN-RULE: only Master spawns Peers (role <role>)` |
| Supervisor gate | `AskUserQuestion`, first line of the question text matches `^GATE ([123])(?: (\d+))?\b` (2.3 step 2; not a match anywhere in the text), `supervisor.at` has `gate` | `GATE-SUPERVISOR: run <n> started for gate-<g>; retry in 20s (timeout in <s>s)` (`<g>` is `<N>-<k>`) / `GATE-SUPERVISOR: question must include supervisor-<n>.md` / `GATE-SUPERVISOR: P1 response missing` |
| State owner | `Write`/`Edit`/`MultiEdit` to a path under `getProjectStateRoot(cwd)` by any role (`Bash` is not matched: Master updates `session.json` with `state-bridge.cjs`) | `STATE-OWNER: system state is hook-owned` |
| Master write scope | Master `Write` outside `<cwd>/.oh-my-beads/` | existing message, regex tightened to `<cwd>` |
| SubagentStop | handback rules (W1) | `HANDBACK: header missing or invalid. End your final message with a line "HANDBACK: <Disposition> <RESULT>" (see W1).` |

Role table additions in `ROLE_RESTRICTIONS` (names unchanged for existing roles):
- `scout`: add `Agent`. `architect`: add `Agent`, `mcp__beads-village__add`. `reviewer`: add `mcp__beads-village__add`, `mcp__beads-village__assign`.
- `supervisor`: deny `Edit`, `MultiEdit`, `Agent`, `AskUserQuestion`, `mcp__beads-village__{reserve,release,claim,done,add,assign}`; `fileRestriction: /(?:^|[/\\])supervisor-\d+\.md$/`; msg: `Supervisor observes only. It writes its report and nothing else.`
- Add `supervisor` to `KNOWN_ROLES` in `subagent-stop.mjs` and `subagent-tracker.mjs`; add the missing `code-reviewer`, `security-reviewer`, `test-engineer` there too (both lists omit them today).

Enforcer order: Bash safety, then state-owner, close-bypass, done gate, review spawn, supervisor gate, then role detection and role tables.

## W8 Anti-pattern ids

`AP-1` authority gradient, `AP-2` moving-scope collision, `AP-3` parachute patches, `AP-4` self-acceptance / status as acceptance, `AP-5` test-shaped proof, `AP-6` polling and loop debt, `AP-7` over-engineering (scope inflation), `AP-8` ceremony capture. Stored in `<S>/reviews/<id>.json` `ap[]`; totals are summed on read; written in learnings as `anti_patterns: [AP-n, ...]`.

## W9 Headless Supervisor command (`scripts/supervisor-launch.mjs`)

```
cwd:   <hook input cwd>
env:   OMB_SUPERVISOR_RUN=1  OMB_AGENT_ROLE=supervisor  OMB_SUPERVISOR_N=<n>  OMB_FEATURE=<slug>  OMB_STATE_DIR=<S>
argv:  <supervisor.bin> -p "<brief>"
       --agent oh-my-beads:supervisor
       --plugin-dir "${CLAUDE_PLUGIN_ROOT}"
       --add-dir "<dirname of transcript_path>" --add-dir "<S>"
       --strict-mcp-config
       --permission-mode dontAsk --permission-prompts none
       --allowedTools "Read" "Grep" "Glob" "Edit(.oh-my-beads/history/<slug>/supervisor-<n>.md)"
                      "Bash(git diff --stat)" "Bash(git log --oneline -n 30)" "Bash(git status --short)"
                      "Bash(git -C <projectDir> diff --stat)" "Bash(git -C <projectDir> log --oneline -n 30)" "Bash(git -C <projectDir> status --short)"
                      "Bash(br list *)" "Bash(br show *)"
       --disallowedTools "Agent" "AskUserQuestion"
       --model <models.supervisor> --max-turns 25
       --no-session-persistence --max-budget-usd <supervisor.maxBudgetUsd> --output-format json
spawn: the hook runs `child_process.spawn(process.execPath, ["scripts/supervisor-launch.mjs", "--run", "<n>"], { detached: true, stdio: "ignore" })` then `.unref()`. That wrapper spawns the `claude` argv above with `{ detached: true, stdio: ["ignore", logFd, logFd], env }` and:
  (a) kills the child's process group at `supervisor.timeoutSec` (`process.kill(-pid)`; GNU `timeout` is not used, it is not portable);
  (b) on child exit writes `supervisor.json` status: `COMPLETE` if the report has the header and `END-OF-REPORT`, `PARTIAL` if only the header, else `FAILED` with the exit code;
  (c) after a kill writes the `TIMEOUT` stub (`Reason:` line). A late child cannot overwrite a stub because it is already dead;
  (d) updates `<S>/supervisor.json` under the lock (W4). The gate hook only reads that status.
```
`dontAsk` denies every tool not in the allow list (`Edit(<report-path>)` is used instead of `Write(...)` due to Claude Code 2.1.332 BUG-1, while the `supervisor` role table in `pre-tool-enforcer.mjs` denies `Edit` and `MultiEdit` and allows `Write` only to `supervisor-<n>.md`; exact git commands prevent `git diff|log --output=<path>`). The brief is built only from: the report path, the trigger, the state dir `<S>`, the facts file path, the transcript paths, and the sentence `Report observations and open questions. Do not give a verdict, do not instruct Peers.` The model alias is `models.supervisor` (default `opus`, same as the agent file frontmatter), passed with `--model`. Pre-flight (2.3 step 2) runs before this command: `<supervisor.bin> auth status` or a set `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN`, 2 s limit.

## W10 Spawn table (Master only)

Every call passes `subagent_type="oh-my-beads:<role>"`, a model alias, and the labels. Labels are the first lines of the prompt: `DISPOSITION: <name>`, `FEATURE: <slug>`, `BEAD: <id>` (per-bead only), `MODE: <mode>`, `PHASE-REVIEW: <slug> <k>` (phase-level only), `CANDIDATE: sha256:<hex>` (seat spawns: the hash the `[REVIEW-PLAN]` hook returned, 4.2 step 3), `ROUND: <n>` (seat spawns and re-review messages: the `Round` of the `[REVIEW-PLAN]`; the seat copies it into its `[APPROVE]`/`[FINDINGS]` body). Existing `## Mode: Exploration|Synthesis` headings for Scout and `MODE: planning|decomposition|planning-revision` for Architect stay.

| Phase | Purpose | `subagent_type` | Model | Labels (besides `FEATURE`) |
|---|---|---|---|---|
| 1 | map codebase | `explorer` | haiku | `DISPOSITION: Scout`, `MODE: map` |
| 1 | exploration, synthesis | `scout` | opus | `DISPOSITION: Scout` |
| 2 | research | `explorer` | haiku | `DISPOSITION: Scout`, `MODE: research` |
| 2 | plan, revise | `architect` | opus | `DISPOSITION: Architect`, `MODE: planning` / `planning-revision` |
| 3 | decompose | `architect` | opus | `DISPOSITION: Architect`, `MODE: decomposition` |
| 3 | test cases (tag `testcases` only) | `architect` | opus | `DISPOSITION: TestcaseAuthor`, `MODE: testcases`, `BEAD` |
| 4 | plan-checker, bead-reviewer | `reviewer` | sonnet | `DISPOSITION: Reviewer`, `MODE: validate` |
| 4 | spike | `explorer` | sonnet | `DISPOSITION: Scout`, `MODE: spike` |
| 5 | implement | `worker` | sonnet | `DISPOSITION: Engineer`, `BEAD` |
| 5 | tests for a bead | `test-engineer` | sonnet | `DISPOSITION: TestEngineer`, `BEAD` |
| 6 | per-bead seats (4.4) | `reviewer`, `verifier`, `security-reviewer` | sonnet | `DISPOSITION: Reviewer`, `MODE: review`, `BEAD` |
| 6 | batch verification | `verifier` | sonnet | `DISPOSITION: Reviewer`, `MODE: batch`, `PHASE-REVIEW` |
| 6.5 | Code+Architecture | `code-reviewer` | opus | `DISPOSITION: Reviewer`, `MODE: specialist`, `PHASE-REVIEW` |
| 6.5 | Security+Tests | `security-reviewer` | sonnet | `DISPOSITION: Reviewer`, `MODE: specialist`, `PHASE-REVIEW` |
| 6.5 | Learnings Synthesizer | `reviewer` | sonnet | `DISPOSITION: Reviewer`, `MODE: learnings`, `PHASE-REVIEW` |
| 7 | 4 compounding analysts | `explorer` | sonnet | `DISPOSITION: Scout`, `MODE: analysis` |

Model aliases come from `getModelForRole(role)`; the model column is the default.

## W11 Old to new

| Old string or behavior | Where today | New |
|---|---|---|
| `PASS` / `MINOR` / `FAIL` review verdicts | reviewer skill and agent, master, swarming, AGENTS.md, validating refs, `subagent-*.mjs` | `APPROVE` / `FINDINGS (P2,P3)` / `FINDINGS (P1)`; Master `ACCEPT` / `CHANGES_REQUESTED` |
| `### Verdict: PASS \| MINOR \| FAIL` | `skills/reviewer/SKILL.md` output format | `### Result: APPROVE \| FINDINGS` then the W1 block |
| `Verdict: PASS \| FAIL`, `Build: PASS\|FAIL`, criterion `PASS/FAIL` | `agents/verifier.md`, `skills/reviewer` | W1 block and `Commands: <cmd> => exit <n>`; criteria `met\|not met` |
| dimension `PASS`/`FAIL`, `OVERALL: [PASS \| FAIL]`, `Result: PASS (after N iterations)` | validating, plan-checker-prompt | dimension `OK\|ISSUE`; `Result: APPROVE (after <N> iterations)` |
| `CRITICAL` / `MINOR` flags | bead-reviewer-prompt | `P1` / `P3` |
| `Bead <id> complete` and `[DONE] <bead-id>: <bead-title>` | worker skill, message-templates | `[DONE] <id>` |
| `Bead <id> BLOCKED`, `[BLOCKED] <bead-id> - <text>` | worker skill, message-templates | `[BLOCKED] <id>` (text in body `Missing:`) |
| `Bead <id> CHECKPOINT - context budget` | worker skill | `[CHECKPOINT] <id>` |
| `Review FAIL for <bead-id>:` | master skill, swarming | `CHANGES_REQUESTED for <id> (round <n>):` |
| `to="master"`, `to="supervisor"`, `to="<requester-id>"` | worker skill (lines 87, 146, 193), `swarming/references/message-templates.md` (lines 43, 61, 80) | `to="all"` (R-01, W2) |
| `done(id, msg="Approved")` | master skill, swarming | `done(id="<id>", msg="ACCEPT <candidate>")` |
| `reserve(..., reason="<bead-id>")` | worker skill | `reserve(..., reason="bead:<id>")` |
| `region_hint` | AGENTS.md, swarming wording | `region` |
| Scout spawns Explorers; Architect spawns Explorers | scout and architect skills | Master spawns them (W10) |
| Reviewer full-review mode spawns 3 specialists | reviewer skill, master skill | Master spawns the seats (W10) |
| Reviewer and specialists call `add()` | reviewer skill, review-agent-prompts | Master calls `add()` from `FINDINGS` |
| compounding agents on `oh-my-beads:executor` | compounding skill | `oh-my-beads:explorer`, `MODE: analysis` |
| HITL question text without a label | master, validating | first line `GATE <1\|2\|3>`, optionally ` <k>` (Gate 3: the phase number; Gate 2: the revision) |
| `Agents = 12` | doctor skill, `.claude/CLAUDE.md`, README | `Agents = 13` |
| deliverable text `Review verdict (PASS/MINOR/FAIL) message to Master` | `subagent-stop.mjs`, `subagent-tracker.mjs` | W1 deliverable text |

Allowed to keep `PASS|WARN|ERROR|MISSING|FIXED|SKIP|CHECK` as health statuses only in `skills/doctor/SKILL.md`, `skills/setup/SKILL.md`, `skills/setup/references/global-claude-md.md`.

VERDICT-GREP (the one command every lane check and O.5 #2 uses; it must print nothing):

```
grep -rnE '\b(PASS|MINOR|FAIL)\b' agents skills AGENTS.md README.md .claude/CLAUDE.md scripts hooks \
  | grep -vE '^(skills/(doctor|setup|learner|mr-fast|fast-scout)/|agents/(executor|fast-scout)\.md:|scripts/post-tool-verifier\.mjs:)'
```

The excluded files are not review-verdict text: health statuses (`doctor`, `setup`), a save-gate table (`skills/learner/SKILL.md:63`), test-runner output detection (`scripts/post-tool-verifier.mjs:30`, must stay), and the Mr.Fast files, which are not edited (S-08). Lane checks run the same command with the directory list narrowed to the lane's files. A hit that is not review-verdict text is added to the exclusion list in this spec by the integrator, not ignored.

## W12 Files and names

| Path | Owner lane | Notes |
|---|---|---|
| `agents/supervisor.md` | A | frontmatter: `name: supervisor`, `model: opus`, `effort: high`, `maxTurns: 25`, `disallowedTools: Edit, MultiEdit, Agent, AskUserQuestion` |
| `skills/supervise/SKILL.md` | B | `disable-model-invocation: true`, `context: fork`, `agent: oh-my-beads:supervisor`; same protocol as the headless run; finds the Master's state dir or takes it as argument; `relay <text>` sends `[RELAY] <n>` (2.1); if `context: fork` is ignored (U15) the skill text says `report only; write nothing but supervisor-<n>.md` (best-effort, R-17b) |
| `scripts/review-state.mjs` | C | `reviews/<id>.json` read/write with lock, candidate hash, transitions (W3, W4) |
| `scripts/supervisor-launch.mjs` | C | W9, report stubs, PID file |
| `.oh-my-beads/history/<slug>/supervisor-<n>.md` | runtime | W5 |
| `.oh-my-beads/protocol.md` | project (optional) | section 7 |
| `.oh-my-beads/plans/testcases-<id>.md` | runtime | TestcaseAuthor output |

## W13 Env vars

`OMB_SUPERVISOR_RUN=1` (every hook except the enforcer exits silently), `OMB_AGENT_ROLE=supervisor` (existing fallback in `detectRole`), `OMB_SUPERVISOR_N`, `OMB_FEATURE`, `OMB_STATE_DIR` (the session dir `<S>`, W4). Existing: `OMB_HOME`, `OMB_QUIET`.

---

# Appendix O: R3 ownership map

Every file the change touches appears once, in exactly one lane. A file not listed is not touched.

## O.0 Worktrees and branches

AGENTS.md's no-worktree rule is about OMB's runtime. Plugin development uses worktrees, so lanes never share an index or a working tree (plan-review P1-4).

```
cd /home/nhatsang/Working/Code/OhMyBeads            # on feat/slp-workflow, spec committed
git worktree add ../OhMyBeads-slp-a -b feat/slp-a feat/slp-workflow
git worktree add ../OhMyBeads-slp-b -b feat/slp-b feat/slp-workflow
git worktree add ../OhMyBeads-slp-c -b feat/slp-c feat/slp-workflow
```

The untracked `.beads/` and `.cartographer/` stay in the main checkout; lanes need no beads state.

Rules for every lane
1. Edit only the files in the lane list. Need another file or a new W string: stop and report `question` to the integrator.
2. Copy W strings verbatim. Do not paraphrase a label, subject, field name, config key or deny reason.
3. Commit as the configured user (Arayaki), no `Co-authored-by` trailer, several small commits. No push.
4. Final report: commit sha, `git write-tree` hash of the tree the checks ran on, the exact check commands and their output (plan-review P3-4).
5. Do not assume another lane's text or code exists. Cross-lane coupling is W only.

## O.1 Lane A: agents and Peer skills (branch `feat/slp-a`)

Files (19 existing, 1 new)

| File | Change |
|---|---|
| `agents/supervisor.md` (new) | Supervisor role: observes Master, reports W5, no verdicts, tools per W7. `maxTurns: 25`. |
| `agents/master.md` | Role, constraints, pointer to `skills/master`. States: only Master spawns; Master records ACCEPT/CHANGES_REQUESTED/BLOCKED; never spawns the Supervisor. No verdict or subject strings repeated (risk table, section 11). Fix "8 phases" to 7. |
| `agents/worker.md` | Engineer handback (W1), `reason="bead:<id>"`. Worker pauses writes after `[DONE]`. (`agents/executor.md` is Mr.Fast and is not edited.) |
| `agents/scout.md`, `agents/explorer.md` | Scout handback. Scout: add `Agent` to `disallowedTools`; remove "can spawn Explorers". (`agents/fast-scout.md` is Mr.Fast and is not edited.) |
| `agents/architect.md` | Architect handback, `Agent` in `disallowedTools`, `DEPENDENCY_REQUEST` for research, `Risk:`/`Disposition:` per bead, TestcaseAuthor mode. |
| `agents/reviewer.md` | Reviewer handback (`APPROVE`/`FINDINGS`), modes `review`, `validate`, `learnings`; `Agent` in `disallowedTools`; no `add()`; no spawning. Remove PASS/MINOR/FAIL. |
| `agents/code-reviewer.md`, `agents/security-reviewer.md`, `agents/verifier.md` | Reviewer handback; verifier lists `Commands` with exit codes. |
| `agents/test-engineer.md` | TestEngineer handback. |
| `skills/worker/SKILL.md` | Steps 2, 6, checkpoint: W2 subjects, W1 block, `reason="bead:<id>"`. |
| `skills/scout/SKILL.md` | Explorer findings arrive in the prompt (`## Explorer Findings`); no `Agent`; Scout handback; update Tool_Usage. |
| `skills/architect/SKILL.md` | Research via Master (`DEPENDENCY_REQUEST`); no `Agent`; bead fields `Risk`, `Disposition`; Architect handback. |
| `skills/architect/references/approach-template.md`, `skills/architect/references/phase-contract-template.md` | Add `Strongest-Counterargument`, `Reversal-Conditions`; add `Risk:`, `Disposition:` bead lines. |
| `skills/debugging/SKILL.md` | "Reviewer spawns debugger" becomes "Master invokes after FINDINGS or BLOCKED"; hand-off table updated. |
| `skills/reviewer/SKILL.md` | Verdicts per 4.1; seat instructions per 4.4; delete "full-review spawns" flow; per-bead HARD-GATE becomes "Risk of R1 or higher"; batch verification moves to the `verifier` seat text. |
| `skills/reviewer/references/review-agent-prompts.md`, `skills/reviewer/references/review-bead-template.md` | Specialist prompts become seat instructions (Master spawns); findings returned in the handback; Master creates beads from the template. |

Acceptance checks (run in the lane worktree)
1. VERDICT-GREP (W11) with the directory list `agents skills/worker skills/scout skills/architect skills/debugging skills/reviewer` prints nothing.
2. `for f in agents/*.md; do grep -q 'HANDBACK: ' "$f" || echo "$f"; done` prints only `agents/master.md`, `agents/supervisor.md`, `agents/executor.md`, `agents/fast-scout.md`.
3. `grep -lE '^disallowedTools:.*\bAgent\b' agents/scout.md agents/architect.md agents/reviewer.md agents/supervisor.md` prints 4 files.
4. `grep -nE 'Agent\(' skills/scout/SKILL.md skills/architect/SKILL.md skills/reviewer/SKILL.md` prints nothing.
5. Every `[LABEL] ...` subject and every `Key:` field in the changed files exists in Appendix W (a short script that extracts them and diffs against W2 and W1 lists; attach output).
6. `claude --plugin-dir . plugin details oh-my-beads` shows `Agents (13)`; `claude plugin validate --strict .` passes.

Must not assume: any hook behavior beyond the W7 strings; Master skill wording; that `npm test` knows about the new role. Do not edit scripts, `hooks.json`, tests or any Mr.Fast file (`agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout`).

## O.2 Lane B: orchestration skills (branch `feat/slp-b`)

Files (15 existing, 1 new)

| File | Change |
|---|---|
| `skills/master/SKILL.md` | Phases per section 5; W10 spawn table; `GATE <n>` first question line and the handshake duties (2.3); `[REVIEW-PLAN]` (with `Round`, freezes the candidate), `[ACCEPT]`, `[CHANGES_REQUESTED]`, `[BLOCKED]`, `[ROUND-REVIEW]`, `[ROUND-CLOSE]`; Phase 0 reads `protocol.md`, writes `feature_slug` through `state-bridge.cjs` (4.3); Phase 6/6.5/7 rewritten; FAIL path becomes CHANGES_REQUESTED; checklist updated. Never spawns the Supervisor. |
| `skills/master/references/advanced.md`, `skills/master/references/examples.md`, `skills/master/references/plan-revision.md` | Context table (Explorer rows), example verdicts, Gate 2 text. |
| `skills/validating/SKILL.md` | Spawns mapped per W10; statuses `OK\|ISSUE`, result `APPROVE\|FINDINGS`; Gate 3 text `GATE 3`; dimension 7 checks `Risk`/`Disposition`. |
| `skills/validating/references/plan-checker-prompt.md`, `skills/validating/references/bead-reviewer-prompt.md`, `skills/validating/references/handoff-template.md` | Same status words; `P1`/`P3` instead of CRITICAL/MINOR; handback block. |
| `skills/swarming/SKILL.md` | Reviewer seats per 4.4; `CHANGES_REQUESTED`; `done(... msg="ACCEPT <candidate>")`; `region` wording. |
| `skills/swarming/references/message-templates.md`, `skills/swarming/references/worker-spawn-template.md` | W2 subjects only (`[DONE] <id>`, `[BLOCKED] <id>`, ...); spawn labels; reservation `reason="bead:<id>"`. |
| `skills/compounding/SKILL.md` | 4 analysts on `explorer`, `MODE: analysis`, Scout handback; learnings get `anti_patterns:`. |
| `skills/compounding/references/learnings-template.md` | `anti_patterns:` field. |
| `skills/cancel/SKILL.md` | Stop the Supervisor run, delete `reviews/`; read and clear state through `state-bridge.cjs` and `<S>`, not the legacy `.oh-my-beads/state/session.json`. |
| `skills/using-oh-my-beads/SKILL.md` | Registry gains `supervise`; 13 agents; one paragraph on roles. |
| `skills/supervise/SKILL.md` (new) | User-run Supervisor protocol, W5 format, `[RELAY]`; frontmatter `disable-model-invocation: true`, `context: fork`, `agent: oh-my-beads:supervisor` (U15); finds the Master's state dir (2.1). States that contact grants no write, verdict or acceptance. |

Acceptance checks
1. VERDICT-GREP (W11) with the directory list `skills/master skills/validating skills/swarming skills/compounding skills/cancel skills/using-oh-my-beads skills/supervise` prints nothing.
2. `grep -c` for each of `[REVIEW-PLAN]`, `[ACCEPT]`, `[CHANGES_REQUESTED]`, `[ROUND-CLOSE]`, `[ROUND-REVIEW]` in `skills/master/SKILL.md` is at least 1; the W10 table rows are all present (script compares `subagent_type` and `MODE:` values).
3. `grep -rn 'oh-my-beads:executor' skills/compounding skills/validating skills/master` prints nothing.
4. `grep -n 'GATE [123]' skills/master/SKILL.md skills/validating/SKILL.md` shows all three gates.
5. `claude plugin validate --strict .` passes with the new skill.
6. Subject/field diff against W2 and W5 (as in A5).

Must not assume: how hooks compute or store anything beyond W3/W4/W7 text; the agent file contents; that the Supervisor run exists on the user's machine (the skill must say what to do on `Status: FAILED` or `TIMEOUT`: show it, continue). Do not edit scripts, `hooks.json`, agent files or tests.

## O.3 Lane C: hooks, config, health skills, tests (branch `feat/slp-c`)

Files (15 existing, 2 new)

| File | Change |
|---|---|
| `scripts/pre-tool-enforcer.mjs` | Enforcer order and strings per W7; role table changes; Master `fileRestriction` tightened to `<cwd>/.oh-my-beads/`; supervisor role; `OMB_SUPERVISOR_RUN` path. Run `gitnexus_impact` on `detectRole`, `ROLE_RESTRICTIONS`, `emitDecision`, `canonicalToolName` first and report it. |
| `scripts/post-tool-verifier.mjs` | Log `reserve` and writes per bead by `agent_id`; parse W2 subjects from `msg`; transitions and void (W4); AP-2, AP-6, AP-7 counters; reads sender from `agent_type`/`agent_id`. |
| `scripts/subagent-stop.mjs` | W1 header checks; new deliverable text; `KNOWN_ROLES` complete; store `agent_transcript_path` in tracking. |
| `scripts/subagent-tracker.mjs` | `ROLE_DESCRIPTIONS` text, complete role list. |
| `scripts/statusline.mjs` | Add `supervisor` to the agent-letter map (line 210). |
| `scripts/session-start.mjs` | Add the line `OMB-STATE: session_id=<id> dir=<S>` to `additionalContext` for a Mr.Beads session (R-09). |
| `scripts/session-end.mjs` | Kill running Supervisor PID; mark run `FAILED reason=session-end`; silent under `OMB_SUPERVISOR_RUN=1`. |
| `scripts/run.cjs` | When `OMB_SUPERVISOR_RUN=1`, exit 0 without output unless the target is `pre-tool-enforcer.mjs`. |
| `scripts/persistent-mode.cjs` | Same guard (this hook is not wrapped by `run.cjs`). |
| `scripts/config.mjs` | `DEFAULT_MODELS.supervisor`, `supervisor`/`enforce`/`review` keys (W6), `getSupervisorConfig()`, `getEnforceConfig()`. |
| `scripts/review-state.mjs` (new) | `reviews/<id>.json` API with `mkdir` lock, candidate hash (W3), transition table (W4). Pure functions plus atomic write via `writeJsonAtomic`. |
| `scripts/supervisor-launch.mjs` (new) | Pre-flight (2.3), facts file (including the advisory risk facts, 4.4), brief, W9 command and detached wrapper (`--run <n>`: kill at `timeoutSec`, exit-status mapping, R-05), PID file, stub reports. |
| `hooks/hooks.json` | PreToolUse `timeout` 3 to 5 (the done gate hashes files). No matcher change: `Write\|Edit\|MultiEdit\|NotebookEdit\|Bash\|Agent\|AskUserQuestion\|mcp__.*beads.*` already covers every gate. |
| `skills/doctor/SKILL.md` | `Agents = 13`; check `claude` binary and login (or the API-key/token env var) for the Supervisor and show which pre-flight test passed (WARN only, never ERROR); report `supervisor.at`. |
| `skills/setup/SKILL.md`, `skills/setup/references/global-claude-md.md` | Agent table (13), Phase 6/6.5 wording, config keys in W6. Health statuses unchanged. |
| `test/run-tests.mjs` | New tests below. |

New tests (assert W; no network, no billing: `supervisor.bin` points to a stub node script in the test workspace)
- W1 regex: valid and invalid headers, Reviewer vs non-Reviewer result sets, `Counts` rules, loop guard (`stop_hook_active`).
- Done gate: allow path; each of the 5 denies; `warn` and `off`; both tool-name prefixes; main thread caller; Mr.Fast session passes; hook error allows.
- Candidate hash: fixed fixture gives a fixed hash; exclusive change voids; shared region edit by another agent does not; `Bash`-edited exclusive file caught at `done()`.
- Transitions: every row of the W4 table (status x event), including `[REVIEW-PLAN]` on the R0 path, `Round + 1` after `SendMessage` re-review, `[APPROVE]` while `rewriting` (ignored), verdict with a stale round (ignored), new round clears the void.
- State concurrency: two processes write the same `reviews/<id>.json`, no entry lost; stale lock taken over.
- Review spawn gate: 3 deny reasons (label, no frozen plan, seat not in plan), AP-1 brief, `MODE: validate` exempt, `PHASE-REVIEW` exempt, bare and prefixed `subagent_type`, Mr.Fast session passes.
- Spawn rule for `scout`, `architect`, `reviewer`, `supervisor`; supervisor file restriction; `add` denied for architect and reviewer.
- State owner and Master write scope; Bash close-bypass patterns (positive and negative cases).
- Gate handshake: first-line `GATE n` matches, a question that only quotes `GATE 2` does not; launch, deny with retry text, stub on timeout, allow when path present, P1 response required; `supervisor.at` empty disables it; missing binary yields `FAILED` stub and an immediate allow (pre-flight).
- Guard: `OMB_SUPERVISOR_RUN=1` makes every hook silent except the enforcer.
- Config defaults and merge (default `supervisor.at` is `["round"]`); `session-end` kills the PID.
- R-03: `[APPROVE]` from the main thread and from a Worker in `reservations` goes to `ignored` with `forged-verdict`.
- R-05: a stub `supervisor.bin` that sleeps past `timeoutSec` is killed and yields `TIMEOUT`; one that exits 1 yields `FAILED` at once.
- R-07: `msg_seen == 0` makes the done gate warn with `gate-blind`; hash overrun records `unhashed` and warns.
- R-11: `Agent` with no `subagent_type` and with `general-purpose` is denied in a Mr.Beads session.
- R-04: `GATE 3 1` and `GATE 3 2` start two runs; the same key reuses one.

Acceptance checks
1. `npm test` is green: all 388 existing tests plus the new ones; attach output and the `git write-tree` hash.
2. `node -e "import('./scripts/review-state.mjs')"` loads; `claude plugin validate --strict .` passes.
3. The diff adds no read of the plugin's own `agents/` or `skills/` directories to `test/run-tests.mjs` (the existing `.oh-my-beads/skills/` fixtures are unrelated).
4. Real hook payload fixtures (R-07, U13): lane C captures one payload each for MCP `msg`, MCP `reserve` (with `tool_response`) and `Write`, by a logging hook in a scripted run (a `claude-ocp` run as in the spike is enough), and uses them as test fixtures. If a capture is impossible, the lane says so and the whole-`tool_input` fallback stays.

Must not assume: any agent or skill text exists or has changed; that `claude` is installed or logged in; that a real Supervisor run works (U1). Do not edit agent files, skills (other than `doctor`, `setup`), or docs.

## O.4 Integrator R4 (branch `feat/slp-workflow`, after merging A, B, C in that order)

| File | Change |
|---|---|
| `AGENTS.md` | Modes, flow, agent table (13), roles and authority, verdicts, Concurrency Rules (Rule 5 per 4.4), HITL gates text, hooks list, directory tree, Supervisor and config sections; `region_hint` becomes `region`; PASS/MINOR/FAIL lines removed (lines 236-237, 257-258, 286-288, 428 today); Phase 7 closure check (line 326) uses `br list --json`, not only `ls(status="open")` (R-18). |
| `.claude/CLAUDE.md` | Agent list and count (line 68 "12 agents"), skill list, hook tables, test count. |
| `.claude-plugin/plugin.json` | `description` (roles, Supervisor); `version` 1.3.0 to 1.4.0. |
| `.claude-plugin/marketplace.json` | `description` (it still says "8-step workflow"). |
| `package.json` | `version` 1.4.0. |
| `README.md` | Agent table, phase text (Phases 6-7), hooks, Supervisor usage and config. |

## O.5 Integration checks (R4 gate)

1. `npm test` green; `claude plugin validate --strict .` passes; `claude --plugin-dir . plugin details oh-my-beads` shows `Agents (13)`, `Skills (21)`, `Hooks (10)`.
2. VERDICT-GREP (W11) prints nothing. At 6262c4e it prints hits in 17 files, all lane-owned or `AGENTS.md`; the integrator re-runs it after the merge.
3. Subject check: every `[UPPER-CASE] ` label used in `agents/`, `skills/`, `scripts/` is in W2 (script attached).
4. `git diff --name-only <spec-commit>..HEAD` lists only files named in O.1-O.4 (O.6 script).
5. Fresh reviewer (not the integrator, not a lane writer) reviews the integrated head and returns `HANDBACK: Reviewer APPROVE|FINDINGS`.
6. If the owner has logged in: the S5 smoke command from section 10, then one end-to-end gate on a scratch repo with `supervisor.at = ["gate","round"]` (this is also the U11 and U1 check that allows flipping the default).
7. `git worktree remove` for the three lane worktrees.

## O.6 Coverage cross-check

Checked after the S-01..S-11 fixes with a script that reads the first column of the O.1-O.4 tables (`/tmp/ocheck.py`, logged in `spec-fix-log.md`): 59 distinct paths (A 20, B 16, C 17, integrator 6; `scripts/session-start.mjs` moved into lane C by R-09), 0 paths in two lanes, none of the 6 integrator files in a lane, 55 exist at 6262c4e and 4 are new (`agents/supervisor.md`, `skills/supervise/SKILL.md`, `scripts/review-state.mjs`, `scripts/supervisor-launch.mjs`). In R4, the integrator re-runs the same check against `git diff --name-only <spec-commit>..HEAD`: it fails on a file in two lanes or in none.

Files deliberately untouched although they mention reviewers or gates: `skills/statusline`, `skills/prompt-leverage` (+ references), `skills/learner`, `skills/external-context`, `skills/update-plugin`, `skills/validating/references/advanced.md`, `skills/master/references/phase1-qa-loop.md`, `skills/scout/references/*`, `scripts/pre-compact.mjs`, `scripts/keyword-detector.mjs`, `scripts/post-tool-use-failure.mjs`, `scripts/helpers.*`, `.mcp.json`, and the four Mr.Fast files `agents/executor.md`, `agents/fast-scout.md`, `skills/fast-scout`, `skills/mr-fast` (S-08).
