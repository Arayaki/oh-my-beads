# Spike results: spec section 11 (U1-U17) and hook shapes

Date: 2026-11-30. Spec: `.oh-my-beads/plans/slp-adaptation.md` at commit 4042d50 (feat/slp-workflow). Plugin copy: `git archive feat/slp-workflow | tar -x -C /tmp/omb-spike` (repo untouched, nothing committed).

## How it was run

- CLI: `claude-ocp` 2.1.332 (Claude Code CLI). It is backed by DeepSeek (`opus`/`haiku` alias -> `deepseek-v4.1-flash`, `sonnet` -> `glm-5.3-flash`) through a local bridge. Plain `claude` was not used.
- Hook evidence comes from a throwaway plugin `/tmp/spike-lean` (name `oh-my-beads`, the 12 real agent files copied from the archive, plus `spiketurns`, `spiketurns2`, and a `supervise` skill). Its `scripts/log.mjs` appends the raw hook stdin JSON to `$SPIKE_LOGDIR/hooks.jsonl` and can emit a scripted hook output (deny, additionalContext, block, detach).
- Common flags: `-p --setting-sources project,local --strict-mcp-config --mcp-config '{"mcpServers":{}}' --permission-mode bypassPermissions --max-budget-usd 0.2 --no-session-persistence --output-format stream-json --verbose`. Working dir `/tmp/spike-work`.
- The upstream model endpoint was unstable (503 "Service temporarily unavailable", 30 s first-byte stalls). Many runs needed retries or died. DeepSeek also often emitted a tool call with an empty tool name (`No such tool available: `). These are model/bridge faults, not CLI faults. Every row says whether it can depend on the model.
- `claude` OAuth was not used, so anything that needs the owner's login (U1 supervisor with OAuth) was not tested.
- Raw logs: `/tmp/spike-logs/<run>/hooks.jsonl` and `out.jsonl` (not committed, session ids and paths trimmed below).

## Summary

| Id | Verdict | Model-dependent? |
|---|---|---|
| U1 | INCONCLUSIVE (parts CONFIRMED) | partly |
| U2 | CONFIRMED | no |
| U3 | INCONCLUSIVE | no (tool absent headless) |
| U4 | CONFIRMED at CLI level (delivered as system-reminder); model attention is model-dependent | partly |
| U5 | CONFIRMED | no (control run) |
| U6 | CONFIRMED | no |
| U7 | CONFIRMED | no |
| U8 | CONFIRMED | no |
| U9 | INCONCLUSIVE (not run) | - |
| U10 | REFUTED for one shared server | no |
| U11 | INCONCLUSIVE | no (tool absent headless) |
| U12 | CONFIRMED (prefixed form) | partly |
| U13 | INCONCLUSIVE (Bash/Agent shapes logged only) | - |
| U14 | PARTIAL: `model` CONFIRMED, agent-file `maxTurns` REFUTED/INCONCLUSIVE, `--max-turns` CONFIRMED | no |
| U15 | INCONCLUSIVE (not run) | - |
| U16 | CONFIRMED | no |
| U17 | CONFIRMED | no |
| S-01 SendMessage hook visibility | INCONCLUSIVE | - |
| Headless `--agent oh-my-beads:<role>` | CONFIRMED | no |
| `agent_type` for plugin subagents | CONFIRMED | no |
| SubagentStop input shape | CONFIRMED (output `block` not observed) | no |

## Rows

### U1 nested headless run under a hook; strict-mcp-config; cap | INCONCLUSIVE (parts CONFIRMED)

Claim: a headless `claude -p --agent oh-my-beads:<role>` can be started from a hook; `--strict-mcp-config` keeps out the plugin `beads-village` server; a `$1` cap is enough.

Commands:
- `claude-ocp --plugin-dir /tmp/spike-lean -p ... --agent oh-my-beads:spiketurns2 "Run these as FIVE separate Bash tool calls..."` (headless agent run, ended `success`).
- Detached from a SessionStart hook (rule `detach` in `mode.json`): `cd /tmp/spike-work && timeout 170 claude-ocp --plugin-dir /tmp/omb-spike -p --agent oh-my-beads:explorer --strict-mcp-config --mcp-config '{"mcpServers":{}}' --setting-sources project,local --max-budget-usd 0.2 --no-session-persistence --output-format stream-json --verbose -- 'Reply with the single word ok'`
- Same real plugin without strict flag: `claude-ocp --plugin-dir /tmp/omb-spike -p --agent oh-my-beads:explorer --setting-sources project,local ... 'Reply ok'`

Evidence:
- Nested child started from the hook (hook env had `CLAUDECODE=1`, `CLAUDE_CODE_CHILD_SESSION=1`), emitted `system init` with `"mcp_servers": []`, `permissionMode: default`, and reached the API (`api_retry`, `error_status: 503`). It never produced a `result` because the upstream returned 503 for the whole 170 s. So "nested run completes" is not shown.
- Without `--strict-mcp-config` the real plugin loads its bundled server: `"mcp_servers": [{"name": "plugin:oh-my-beads:beads-village", "status": "connected", "source": "plugin"}]`. With the flag: `[]`. CONFIRMED: strict-mcp-config also excludes the plugin's `.mcp.json` server. The tool prefix for the plugin server is `mcp__plugin_oh-my-beads_beads-village__*` (server name `plugin:oh-my-beads:beads-village`).
- Not tested: OAuth login, a `$1` cap sufficiency (one tiny stream-json run costs about `$0.003`; a real facts-first read is model-dependent).

Spec change: none for the confirmed parts. Keep the pre-flight (`claude auth status`) and treat a no-result child as FAILED after a wall-clock limit (a 503 stall can last minutes). Say in 2.3 that the retry loop must not assume the child ends quickly.

### U2 detached child survives hook exit and `run.cjs` | CONFIRMED

Command (hook rules in `/tmp/spike-logs/u2/mode.json`, two SessionStart hooks, one direct, one through `node /tmp/omb-spike/scripts/run.cjs ... log.mjs SessionStart viarun`; each runs `spawn('sh',['-c','sleep 12; date +%s > alive-*.txt'],{detached:true,stdio:'ignore'}).unref()`): `SPIKE_LOGDIR=/tmp/spike-logs/u2 timeout 6 claude-ocp --plugin-dir /tmp/spike-lean -p ... -- ok`

Evidence: session killed at t0+6 s; both files were written at t0+12 s: `t0=1795977172`, `alive-direct.txt=1795977184`, `alive-viarun.txt=1795977184`. The child survived the hook, `run.cjs`'s `execFileSync`, and the death of the Claude process.

Spec change: none. `detached:true, stdio:'ignore', unref()` is enough; a `setsid` wrapper is not needed.

### U3 `AskUserQuestion` tool_input shape | INCONCLUSIVE

Commands: `claude-ocp ... --tools "AskUserQuestion,Bash" -- "Call the AskUserQuestion tool ..."` and the same without `--tools`.

Evidence: the `system init` tool list in `-p` has no `AskUserQuestion` (tools: Task, Bash, Cron*, Edit, EnterWorktree, ExitWorktree, ListAgents, Monitor, NotebookEdit, PushNotification, Read, ReportFindings, ScheduleWakeup, SendMessage, Skill, TaskStop, ToolSearch, WebFetch, WebSearch, Workflow, Write). `ToolSearch select:AskUserQuestion` returned `"matches": []` (`total_deferred_tools: 13`). `--tools "AskUserQuestion,Bash"` did not add it. The model then wrote `no AskUserQuestion tool exists in this session`. No PreToolUse for `AskUserQuestion` was ever produced.

Result: cannot be settled headless in 2.1.332. It needs an interactive TUI session (a PTY run by the owner, or a tmux-driven run).

Spec change: keep the W7 fallback (scan all string values of `tool_input`). Mark U3 as "needs interactive run" and do not claim the `questions[0].question` path until seen. Also note the consequence for the Supervisor gate trigger: a headless/`-p` Master has no `AskUserQuestion`, so no gate fires there. The `[REVIEW-PLAN]`/`done` gates still work.

### U4 `additionalContext` delivery (PreToolUse allow, PostToolUse) | CONFIRMED at CLI level; model use is model-dependent

Command: hooks scripted to print, for tool `Bash`: PreToolUse `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","additionalContext":"PRE-SECRET=alpha-731"}}` and PostToolUse `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"POST-SECRET=beta-942"}}`. Run with session persistence on and a debug file: `SPIKE_LOGDIR=/tmp/spike-logs/c4 claude-ocp --plugin-dir /tmp/spike-lean -p --setting-sources project,local --strict-mcp-config --mcp-config '{"mcpServers":{}}' --permission-mode bypassPermissions --debug-file /tmp/spike-logs/c4/debug.txt --output-format stream-json --verbose -- "Run the Bash command: echo hi. Then say only DONE."`

Evidence (session transcript, `attachment` entries):
- `"hookEvent":"PreToolUse" ... "rendered":[{"content":"<system-reminder>\nPreToolUse:Bash hook additional context: PRE-SECRET=alpha-731\n</system-reminder>"}],"renderedRole":"system"`
- `"hookEvent":"PostToolUse" ... "rendered":[{"content":"<system-reminder>\nPostToolUse:Bash hook additional context: POST-SECRET=beta-942\n</system-reminder>"}],"renderedRole":"system"`
- Debug log: `Hook PreToolUse (...) provided additionalContext (20 chars)` and the same line for PostToolUse.

So the CLI delivers both, PreToolUse `additionalContext` on `allow` and PostToolUse `additionalContext`, as system reminders on the next model turn. Model-dependent part: in an earlier run (`c3`) the model was asked to quote any SECRET text and answered `NONE`, so a model can overlook a reminder. Stream-json output does not show tool-hook context, only the persisted transcript does. Not tested: PostToolUse on an MCP `msg` call (no MCP in these runs); the delivery path is the same for every tool.

Spec change: none required for delivery. Keep the file fallback (hash in `reviews/<id>.json`) because a model can overlook a reminder; the done gate's deny text should repeat the expected hash.

### U5 `disallowedTools: Agent` in a plugin agent file | CONFIRMED

Commands:
- Treatment: main spawns `oh-my-beads:explorer` (frontmatter `disallowedTools: Write, Edit, Agent`) and asks it to call `Agent`.
- Control: main spawns `oh-my-beads:scout` (frontmatter `disallowedTools: Edit`) with the same ask.

Evidence:
- Explorer's own final message: `DONE — NOAGENT (no Agent tool available; only deferred tools are EnterWorktree, ExitWorktree, Monitor, NotebookEdit, SendMessage, TaskStop, WebFetch, WebSearch)`. No `Agent` PreToolUse with the explorer's `agent_id` appeared.
- Control: scout's own call reached the hook: `{"hook_event_name":"PreToolUse","agent_id":"ae060b4ee335b1cda","agent_type":"oh-my-beads:scout","tool_name":"Agent","tool_input":{"description":"Probe explorer agent type","prompt":"hi","subagent_type":"oh-my-beads:explorer","model":"haiku","run_in_background":false}}`, followed by `SubagentStart` for a nested `oh-my-beads:explorer`.

So the frontmatter field is honored for plugin agents, and scout (no Agent ban) can spawn nested subagents. Model-independent (tool list is a CLI property).

Spec change: none. Keep both layers. Note that scout and architect really can spawn, as the spec says.

### U6 main-thread events carry no `agent_id` | CONFIRMED

Evidence (raw): main thread `PreToolUse` Agent: `{"session_id":"b56b...","hook_event_name":"PreToolUse","tool_name":"Agent","tool_input":{...},"tool_use_id":"call-..."}` (no `agent_id`, no `agent_type`). Subagent events: `{"agent_id":"aa351f2968a9efa11","agent_type":"oh-my-beads:explorer","hook_event_name":"PreToolUse","tool_name":"Bash",...}`. With `--agent` the main thread has `agent_type` but still no `agent_id` (see U7). Not tested through a beads `msg` call (MCP not wired into these runs); the rule is the same for all tools.

Spec change: none. Use `agent_id` absent = main thread. Never use `agent_type` absence for that.

### U7 `agent_type` on a `--agent` main-thread session | CONFIRMED

Command: `claude-ocp --plugin-dir /tmp/spike-lean -p ... --agent oh-my-beads:spiketurns2 "Run these as FIVE separate Bash tool calls..."`

Evidence: `{"session_id":"6c60cbde-...","agent_type":"oh-my-beads:spiketurns2","hook_event_name":"SessionStart","source":"startup"}`, the same `agent_type` on `UserPromptSubmit`, `PreToolUse` (`tool_name":"Bash"`) and `PostToolUse`. No `agent_id` on any of them. The value is the scoped name (`oh-my-beads:<role>`), not the bare name.

Spec change: none. The role table must strip the `oh-my-beads:` prefix (the existing `stripAgentPrefix` does), and the main-thread supervisor is told apart from a spawned one by `agent_id` absence.

### U8 `.beads/issues.jsonl` is current | CONFIRMED (for `add`)

Command: MCP stdio client against `npx -y beads-village` (v1.6.4): `init(team=spike, leader=true)`, `add(title="spike bead", desc="d", typ="task", pri=2)`, then `cat .beads/issues.jsonl` and `br list --json` (br 0.7.6).

Evidence: right after `add` returned `{"id":"bv-t-3wm",...}`, `.beads/issues.jsonl` already held `{"id":"bv-t-3wm","title":"spike bead",...,"status":"open"}` and `br list --json` listed the same issue. `br create` directly also wrote the jsonl at once; `br sync --flush-only` then reported `Nothing to export`.
Side note: `ls(status="open")` through the server returned `{"items":[],"total":0}` right after that `add`, while the issue exists. Check the filter value the server expects before the spec relies on `ls(status="open")`.

Spec change: none for U8. Add a note to check `ls` status naming (U17 follow-up).

### U9 path-scoped `Write(...)` allow rule | INCONCLUSIVE (not run)

Out of time and the upstream was too unstable to drive a Write test. Command to run later: `claude-ocp --plugin-dir ... -p --permission-mode default --allowedTools 'Write(.oh-my-beads/history/*/supervisor-*.md)' -- "Write 'x' to .oh-my-beads/history/f/supervisor-1.md, then to /tmp/x.txt"`, and check which write is allowed.

### U10 `msg(to="master")` reaches the right `inbox()` | REFUTED for one shared server

Commands: MCP stdio client against `npx -y beads-village`. Instance 1 (no env): `init`, `msg(subj="[REVIEW-PLAN] bd-1", to="master", thread="bd-1")`, `msg(subj="ALLMSG", to="all")`, `inbox(n=10)`. Instance 2 with `BEADS_AGENT=master`: `inbox(n=10)`.

Evidence:
- Instance 1 identity: `{"ok":1,"agent":"agent-94793",...}`. Its own `inbox` returned the join messages and `ALLMSG`, but not the `to="master"` message (ids 1, 1, 3; id 2 missing).
- Instance 2 (`BEADS_AGENT=master`) `inbox` returned id 2 `"s":"[REVIEW-PLAN] bd-1","b":"to master"` as well as the others.
- Source: `beads_village/state.py:7` `AGENT = os.environ.get("BEADS_AGENT", f"agent-{os.getpid()}")`; `messaging.py` `recv_messages` matches `recipient = ? OR recipient = 'all'`.

So routing by role name works only when the reading server process has `BEADS_AGENT=<role>`. The plugin `.mcp.json` sets no `BEADS_AGENT`, and one Claude session has one server process per MCP config (the same `session_id` is used by subagents, U16), so Master and Workers read the same identity `agent-<pid>` (shared-process point inferred from the session-level MCP config; not logged live).

Spec change: use `to="all"` with the bead `thread` and a subject prefix as the primary path; do not depend on `to="master"`/`to="supervisor"`. Hooks already never read `to`. If role routing is wanted later, give the Supervisor child its own `BEADS_AGENT=supervisor` through its own env/`--mcp-config` (it is a separate process anyway).

### U11 hook-denied `AskUserQuestion` is retried | INCONCLUSIVE

Same blocker as U3: the tool does not exist in `-p` (2.1.332). Deny rule was installed (`PreToolUse`, tool `AskUserQuestion`, deny twice, reason `SPIKE-DENY: report not ready, retry in a moment`) but never fired. What was seen for another tool: the model keeps going after a tool error (it retried a failed call several times), which says nothing about a hook deny on `AskUserQuestion`. Needs an interactive session.

Spec change: keep the `supervisor.at = ["round"]` fallback and say U11 is open. Do not ship the 9-retry deny loop on the gate question until it is seen once in the TUI.

### U12 `PreToolUse(Agent)` input has `subagent_type` and `prompt` | CONFIRMED (prefixed form)

Evidence (raw, trimmed): `{"session_id":"b56b26f4-...","hook_event_name":"PreToolUse","tool_name":"Agent","tool_input":{"description":"Test subagent capability","prompt":"First run the Bash command: echo subagent-hello. ...","subagent_type":"oh-my-beads:explorer"},"tool_use_id":"call-..."}`. Second run adds `"run_in_background":false`; a nested spawn also had `"model":"haiku"`.
- The tool name in hooks is `Agent`, while the `system init` tool list shows `Task`. The hooks matcher `Agent` matched.
- `subagent_type` was the prefixed `oh-my-beads:explorer`. A bare form was not observed.
- Model-dependent: one run where the model omitted the parameter produced `tool_input` without `subagent_type` and the subagent started as `agent_type: "general-purpose"`. The gates must treat a missing `subagent_type` as `general-purpose` (and a spawn rule that denies it).
- Spawns are asynchronous: `PostToolUse(Agent).tool_response` is `{"isAsync":true,"status":"async_launched","agentId":"aa351f2968a9efa11","resolvedModel":"deepseek-v4.1-flash","outputFile":"...","canContinueAgent":true}` even with `run_in_background:false` (the model reported the call returned async). The subagent result arrives later as a `<task-notification>` prompt (a `UserPromptSubmit` with that text).

Spec change: keep `stripAgentPrefix`. Add: missing `subagent_type` means `general-purpose`. Add: a PostToolUse on `Agent` fires at launch, not at completion, so nothing that must run "after the reviewer finishes" can hang off it; use `SubagentStop`.

### U13 `PostToolUse` shapes (`msg`, `reserve`, Edit/Write) | INCONCLUSIVE

Not run (no MCP server wired into a model run, no Edit/Write call logged). Logged shapes: Bash `tool_input {"command","description"}`, `tool_response {"stdout","stderr","interrupted","isImage","noOutputExpected"}`; ToolSearch `tool_response {"matches":[...],"query","total_deferred_tools"}`; Agent `tool_response` as above; every PostToolUse also has `tool_use_id`, `duration_ms`. Tool parameter names from the real server (`tools/list`, see U17): `msg(subj, body, to, thread, importance, global, cc, ack_required)`, `reserve(paths, ttl, reason, mode, region)`, `done(id, msg)`. `tool_input` for MCP calls should carry exactly these keys; not seen in a hook.

Spec change: none yet. Keep the fallback (whole `tool_input` JSON string).

### U14 agent-file `model`/`maxTurns` on a `--agent` main thread; `--max-turns` | PARTIAL

Commands: `--agent oh-my-beads:spiketurns` (frontmatter `model: sonnet`, `maxTurns: 2`), `--agent oh-my-beads:spiketurns2` (`model: opus`, `maxTurns: 2`) with a prompt asking for five sequential Bash calls; `--max-turns 1` with a three-call prompt.

Evidence:
- `model`: `system init` showed `"model":"glm-5.3-flash"` for the `sonnet` agent and `"model":"deepseek-v4.1-flash"` for the `opus` agent (the bridge maps the aliases). CONFIRMED that the agent-file `model` applies to the main thread.
- `maxTurns` in the agent file: the first `spiketurns2` run ended `success` with `num_turns: 7` (limit 2). Not applied to the main thread, or not counted as turns (most turns there were failed blank-tool calls). Not conclusive because of the model fault; treat as NOT honored until a clean run shows otherwise.
- `--max-turns 1`: result `{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":2}` after one tool call. CONFIRMED that the flag works headless.

Spec change: keep W9 passing `--max-turns 25` and `--model` explicitly in argv (as already planned). Do not count on `maxTurns` from the agent file for the Supervisor.

### U15 skill `context: fork` + `agent: oh-my-beads:supervisor` | INCONCLUSIVE (not run)

Only the loading half is seen: the plugin skill `supervise` appears in `system init` as slash command `oh-my-beads:supervise`. Running it was not done (time, upstream). Command to run later: `claude-ocp --plugin-dir /tmp/spike-lean -p ... -- "/oh-my-beads:supervise"` and read `agent_type` on the PreToolUse for the `Bash` call.

### U16 subagent hooks carry the main `session_id` | CONFIRMED

Evidence: main `PreToolUse(Agent)` `session_id":"b56b26f4-b6f7-4432-aca5-9b6417ab204b"`; subagent `SubagentStart`, `PreToolUse(Bash)`, `PostToolUse(Bash)` and `SubagentStop` all carry the same `session_id` with `agent_id":"aa351f2968a9efa11"`. Also the same `transcript_path` (main transcript); `SubagentStop` adds `agent_transcript_path`.

Spec change: none. `resolveStateDir` by `session_id` gives one directory.

### U17 published npm `beads-village` tool names | CONFIRMED

Command: `python3 /tmp/mcpcall.py /tmp/bv-npm calls-list.json -- npx -y beads-village` (stdio `tools/list`). Server `serverInfo {"name":"beads-village","version":"2.0"}`, npm package 1.6.4, protocol `2024-11-05` (the local clone under `/home/nhatsang/Working/Code/mcp-beads-village` is the Python package 1.4.0, so it is not the same build).

Input names from `tools/list`:
`init(ws, team, role, leader, start_tui)`, `claim()`, `done(id, msg)`, `add(title, desc, typ, pri, tags, deps, parent)`, `assign(id, role, notify)`, `ls(status, limit, offset)`, `show(id)`, `reserve(paths, ttl, reason, mode, region)`, `release(paths)`, `reservations()`, `msg(subj, body, to, thread, importance, global, cc, ack_required)`, `inbox(n, unread, global, thread)`, `search_messages`, `ack_message(id)`, `status`, `bv_insights`, `bv_plan`, `bv_priority(limit)`, `graph(issue, compact, all)`, `defer`, `undefer`, `search`, `stale`, `changelog`, `cleanup`, `doctor`, `sync`. These match what the spec uses for `done`, `reserve`, `msg`.
`claim` takes no arguments (the spec must not pass any). `init` does not accept an agent name.

Spec change: none for names. Note `claim()` and `init()` shapes when writing W7.

### S-01 `SendMessage` visible to PreToolUse/PostToolUse | INCONCLUSIVE

`SendMessage` is in the `-p` tool list (deferred; the model loaded it with `ToolSearch select:SendMessage` and the search returned `"matches":["SendMessage"]`, visible to the hooks as an ordinary tool call), but the run that was to call it did not reach the call (upstream stalls). The log hooks use matcher `""` and so would see it; the OMB `PreToolUse` matcher (`Write|Edit|MultiEdit|NotebookEdit|Bash|Agent|AskUserQuestion|mcp__.*beads.*`) has no `SendMessage`, and `PostToolUse` has matcher `""`. So a `PostToolUse` hook can see `SendMessage` (if it fires for it); a `PreToolUse` hook cannot without a matcher change.

Spec change: the 4.2 freeze trigger already moved to `[REVIEW-PLAN]` (the MCP `msg`), which both hooks cover. Keep it. Do not add `SendMessage` hooks.

### `PostToolUse` `additionalContext` reaching the model | see U4

### `disallowedTools: Agent` honored | see U5

### Headless `claude-ocp --plugin-dir <dir> -p --agent oh-my-beads:explorer "Reply ok"` | CONFIRMED (mechanism); that exact command did not complete

Commands run: `claude-ocp --plugin-dir /tmp/omb-spike -p --agent oh-my-beads:explorer ... "Reply with the single word ok"` hung in 503 retries 3 times (`[API ERROR] attempt 1/11: 503`, 30 s first-byte warnings, `exit 124`). `--agent` resolution and startup work: `system init` listed all agents (`oh-my-beads:architect ... oh-my-beads:worker`, plus `spiketurns*`), and `--agent oh-my-beads:spiketurns`, `spiketurns2` (same plugin, same flag) ran and returned `result` (`success`). A plain run without `--agent` printed `ok` in 2 s when the upstream was healthy.
Model-dependent / upstream: the explorer-specific hang is the upstream (the same endpoint answered `curl` calls with 503 at the same time), not the plugin.

### `agent_type` for plugin subagents | CONFIRMED

`SubagentStart`: `{"session_id":"...","agent_id":"aa351f2968a9efa11","agent_type":"oh-my-beads:explorer","hook_event_name":"SubagentStart"}`. The same `agent_id`/`agent_type` on every PreToolUse/PostToolUse the subagent makes. Value is `oh-my-beads:<role>` (scoped). For a spawn that omitted `subagent_type`: `"agent_type":"general-purpose"`.

### `SubagentStop` input/output shape | CONFIRMED (input); output not observed

Input (raw, trimmed): `{"session_id":"b56b...","agent_id":"aa351f2968a9efa11","agent_type":"oh-my-beads:explorer","hook_event_name":"SubagentStop","stop_hook_active":false,"agent_transcript_path":".../subagents/agent-aa351f2968a9efa11.jsonl","last_assistant_message":"...DONE — NOAGENT ...","background_tasks":[{"id":"aa351f2968a9efa11","type":"subagent","status":"running","description":"Test subagent capability","agent_type":"oh-my-beads:explorer"}],"session_crons":[]}`. Extra common fields: `transcript_path`, `cwd`, `prompt_id`, `permission_mode`, `effort {level}`.
- `last_assistant_message` is the subagent's final text, so the W1 `HANDBACK:` regex can run on it directly (no transcript read needed).
- `background_tasks` lists the stopping subagent itself with `status: running`. A check "no background tasks running" must ignore the entry whose `id == agent_id`.
- The `Stop` hook of the main thread also carries `background_tasks` and `last_assistant_message`, and fires when only background subagents are running (a `Stop` was seen with the explorer still `running`; the task result comes back later as a `UserPromptSubmit` with a `<task-notification>` body).
- Output shape: a scripted `{"decision":"block","reason":"SPIKE-BLOCK: ..."}` rule was installed for SubagentStop but the run ended before the subagent stopped (main thread stopped with the subagent in background), so whether `block` makes the subagent continue was not observed.

Spec change: use `last_assistant_message` for the handback check; ignore self in `background_tasks`. Mark "SubagentStop block continues the subagent" as unverified.

## Spec changes, ordered by weight

1. U10: stop using `to="master"`/`to="supervisor"`. Use `to="all"` plus `thread` and a subject prefix.
2. U3/U11: both need an interactive TUI run; they cannot be settled headless. Hold the gate-deny loop until seen.
3. U4: delivery works. Still keep the hash in `reviews/<id>.json` and in deny reasons, since a model may ignore a reminder.
4. U12: spawns are async (`PostToolUse(Agent)` fires at launch); missing `subagent_type` means `general-purpose`.
5. U14: pass `--max-turns` and `--model` in argv; agent-file `maxTurns` is not shown to apply.
6. U17: names match; `ls(status="open")` returned nothing for an existing open issue, so check the status filter.

Not checked: OAuth login runs, U9, U13 for MCP/Edit/Write, U15, SendMessage call, SubagentStop `block` output, bare `subagent_type` form, interactive `AskUserQuestion`. Risk: DeepSeek tool-call faults and 503 stalls made every model-driven row weaker than a Claude run would be.
