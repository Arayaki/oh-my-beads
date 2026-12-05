---
name: using-oh-my-beads
description: >-
  Bootstrap and entry point for the Oh-My-Beads plugin. Initializes the Master
  Orchestrator, handles session resume, validates prerequisites (beads_village MCP),
  and routes to the 7-phase workflow. Invoke this skill to start any Oh-My-Beads session.
argument-hint: "[task description]"
---

<Purpose>
Oh-My-Beads is a multi-agent orchestration plugin for Claude Code. It uses beads_village
as the single source of truth for task tracking, dependency management, and concurrency safety.
This bootstrap skill validates prerequisites, checks for active sessions, and hands off to the
Master Orchestrator for the strict 7-phase workflow.
</Purpose>

<Use_When>
- User explicitly invokes `/oh-my-beads:using-oh-my-beads` to bootstrap or resume a Mr.Beads session (note: keyword triggers like `omb`, `oh-my-beads`, `mr.beads`, `mrbeads` route directly via `keyword-detector` to `oh-my-beads:master`, which runs the minimal `status()` pre-flight and directory creation in Phase 0)
- User wants to start the full Mr.Beads workflow (7-phase, multi-agent orchestration)
- User wants to resume a previous Mr.Beads session
- User has a non-trivial feature request that benefits from structured decomposition
</Use_When>

<Do_Not_Use_When>
- User wants a quick single-file fix (use Mr.Fast mode: keyword "mr.fast")
- User is asking a question or exploring options (respond conversationally)
- beads_village MCP server is not installed
</Do_Not_Use_When>

<Why_This_Exists>
Complex features require coordinated phases: requirements gathering, planning, decomposition,
parallel implementation, per-task review, and compounding learnings. Oh-My-Beads orchestrates
all phases through specialized agents (Scout, Architect, Worker, Reviewer) under a Master
Orchestrator, with beads_village providing concurrency-safe task tracking.

**Roles (13 agent files).** The user is the Human and owns the 3 gates, scope, cost and cancel.
Master is the Lead: it frames work, spawns Peers, rules on their handbacks, records the verdict
(`ACCEPT`, `CHANGES_REQUESTED`, `BLOCKED`) and calls `done()`. The other 11 existing agents are Peers
(Engineer, Architect, Reviewer, Scout, TestEngineer, TestcaseAuthor are dispositions named in the spawn prompt,
not separate files). The 13th file, `supervisor`, observes Master and writes a report; it has no write, verdict,
close or accept power, and Master never spawns it. Hooks start it at round close (and at the gates when the user opts in),
and the user can run `/oh-my-beads:supervise` in a second terminal. A Peer's verdict is not acceptance, and `done()`
is refused unless Master recorded `ACCEPT` for a frozen candidate. Mr.Fast is unchanged.
</Why_This_Exists>

<Execution_Policy>
- All 3 HITL gates are mandatory and blocking
- The 7-phase sequence is strict: no skipping, no reordering
- beads_village is the ONLY source of truth for task state
- All work on the primary directory (no git worktrees)
- Sub-agents get isolated context (only what they need)
</Execution_Policy>

<Steps>
1. **Pre-Flight: Validate beads_village**
   ```
   Call: mcp__beads-village__status()
   ```
   If fails: STOP. Tell user to install beads_village MCP server.

2. **Check for Active Session**
   Session state lives in the hook-owned state directory (`~/.oh-my-beads/projects/<hash>/sessions/<id>/session.json`),
   not in the repo. `<id>` is the `session_id` in the line `OMB-STATE: session_id=<id> dir=<S>` of the session-start context.
   Read it with `state-bridge.cjs` (never Read/Write the file directly; the hook denies a write there):
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" read --session-id <id>
   ```
   - If `data.active` is `true`: Ask user — Resume, Restart, or Cancel?
   - If no active session or `active: false`: proceed to new session.

3. **Create Runtime Directories** (if missing)
   ```
   .oh-my-beads/plans/
   .oh-my-beads/handoffs/
   .oh-my-beads/history/
   ```

4. **Initialize Session State**
   Write the session state with `state-bridge.cjs` (`active` is set with `--active`; `--allow-mode` is required so `"mode": "mr.beads"` is persisted and all Mr.Beads gates are active; start at `--phase bootstrap` so Master Phase 0 does not move backward):
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase bootstrap --active true --allow-mode --session-id <id> --data '<json below>'
   ```
   `--data`:
   ```json
   {
     "mode": "mr.beads",
     "feature_slug": "<slug-from-request>",
     "team_name": "oh-my-beads",
     "current_phase_number": 1,
     "execution_mode": null,
     "beads_created": 0,
     "beads_closed": 0,
     "started_at": "<ISO-8601>",
     "phase_history": ["bootstrap:<ISO-8601>"]
   }
   ```

5. **Init beads_village**
   ```
   mcp__beads-village__init(team="oh-my-beads", leader=true)
   ```

6. **Hand Off to Master**
   Load the `oh-my-beads:master` skill to begin the 7-phase workflow.
   Pass the user's original request and the feature slug.
</Steps>

<Tool_Usage>
- `mcp__beads-village__status()` — validate MCP availability
- `mcp__beads-village__init()` — initialize the team workspace
- `mcp__beads-village__doctor()` — if init fails, diagnose and retry
- `Bash` — `state-bridge.cjs` for session.json (`read`, `write`, `clear`)
- `Read` / `Write` — `.oh-my-beads/` plan, handoff and history files only
- `Skill` — load oh-my-beads:master for handoff
- `AskUserQuestion` — session resume decisions
</Tool_Usage>

<Examples>
<Good>
User: "omb: add user authentication with JWT"
Why good: Clear feature request. Bootstrap validates MCP, creates session, hands to Master.
</Good>

<Good>
User: "oh-my-beads resume"
Why good: Detects active session, loads state, asks user to resume or restart.
</Good>

<Bad>
User: "fix the typo on line 42"
Why bad: Trivial fix. Oh-My-Beads is overkill — just fix it directly.
</Bad>
</Examples>

<Escalation_And_Stop_Conditions>
- beads_village MCP not found: STOP, report installation instructions
- Corrupt session.json: run `state-bridge.cjs clear --session-id <id>`, warn user, start fresh
- init() fails after doctor() retry: STOP, report to user
</Escalation_And_Stop_Conditions>

<Final_Checklist>
- [ ] beads_village MCP responds to status()
- [ ] Session state written through `state-bridge.cjs` (state dir `~/.oh-my-beads/projects/<hash>/sessions/<id>/`)
- [ ] beads_village initialized with team="oh-my-beads"
- [ ] Master skill loaded with user request context
</Final_Checklist>

<Advanced>
## Skill Registry

| Skill | Phase | Purpose |
|-------|-------|---------|
| `oh-my-beads:using-oh-my-beads` | Bootstrap | Entry point, pre-flight |
| `oh-my-beads:mr-fast` | Bootstrap | Mr.Fast entry point |
| `oh-my-beads:master` | All | 7-phase state machine |
| `oh-my-beads:scout` | 1 | Socratic requirements |
| `oh-my-beads:fast-scout` | Mr.Fast | Rapid analysis |
| `oh-my-beads:architect` | 2, 3 | Planning, decomposition |
| `oh-my-beads:validating` | 4 | Pre-execution validation & Gate 3 |
| `oh-my-beads:worker` | 5 | Implementation |
| `oh-my-beads:swarming` | 5 | Parallel Worker orchestration |
| `oh-my-beads:reviewer` | 4, 6, 6.5 | Validation, per-bead & full review |
| `oh-my-beads:compounding` | 7 | Summary learnings & skill promotion |
| `oh-my-beads:supervise` | Any | User-run Supervisor report (second terminal) |
| `oh-my-beads:cancel` | Any | Session cancellation (also stops a running Supervisor) |
| `oh-my-beads:doctor` | Any | Workspace diagnostics |

## Error Recovery

| Error | Action |
|-------|--------|
| beads_village not found | Stop. Tell user to install. |
| Corrupt session.json | `state-bridge.cjs clear --session-id <id>`, start fresh, warn user. |
| Missing directories | Create silently. |
| init() fails | `doctor()` → retry → report if still fails. |

## Resume Flow

1. Run `state-bridge.cjs read --session-id <id>` for the current phase
2. Read latest `handoffs/<phase>.md`
3. Re-init beads_village
4. Query bead status: `mcp__beads-village__ls(status="all")`
5. Hand off to Master with resume context
</Advanced>
