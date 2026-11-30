# Claude Code hooks vs Oh-My-Beads (OMB): audit

Date: 2026-11-29. OMB at /home/nhatsang/Working/Code/OhMyBeads (plugin v1.3.0). Installed Claude Code 2.1.323.
No project file was edited.

Sources (all fetched this cycle):
- [REF] https://code.claude.com/docs/en/hooks.md (full reference, read in full mode)
- [GUIDE] https://code.claude.com/docs/en/hooks-guide.md (read the sections on multiple hooks, compaction re-injection, Stop block cap, and "Hook JSON has no effect"; not every section)
- [CL] https://code.claude.com/docs/en/changelog.md (scanned lines mentioning hooks for versions after 2.1.90)

Version note: REF documents features up to roughly 2.1.332, which is newer than the installed 2.1.323. Features marked "requires vX" below are from the docs. `onFailure` needs 2.1.295+ (command/http) and 2.1.328+ for `mcp_tool` (REF "Block the action when a hook fails"). Plugin exec form `args` landed in 2.1.139 (CL).

The hooks.json event names are all valid events (UserPromptSubmit, SessionStart, PreToolUse, PostToolUse, PostToolUseFailure, Stop, PreCompact, SubagentStart, SubagentStop, SessionEnd; REF event table). The `matcher: ""` is valid and means match all (REF "Matcher patterns": `"*"`, `""`, or omitted). The `type: "command"`, `timeout` and `statusMessage` fields are valid (REF "Common fields"). The file layout `{"hooks": {...}}` is valid (GUIDE "Configure hook location": plugin `hooks/hooks.json`).

---

## 1. Mismatches and bugs

### 1.1 Role enforcement never fires for real subagents (pre-tool-enforcer.mjs)
- Code: `/home/nhatsang/Working/Code/OhMyBeads/scripts/pre-tool-enforcer.mjs:120-135` (`detectRole`) returns a role only from `process.env.OMB_AGENT_ROLE`. The comment at line 133 says "Spawned agents get their own OMB_AGENT_ROLE via agent frontmatter".
- Evidence that this env var is never set: `grep OMB_AGENT_ROLE` finds it only in pre-tool-enforcer.mjs, keyword-detector.mjs:299 and test/run-tests.mjs (tests inject it manually). The agent file `/home/nhatsang/Working/Code/OhMyBeads/agents/worker.md` frontmatter has only name, description, model, level. No docs page I read supports setting env vars from agent frontmatter.
- Doc: "`agent_id` and `agent_type` tell your script which agent a hook fired in, such as a subagent ... `agent_type`: Agent name ... Present when ... the hook fires inside a subagent." (REF "Common input fields"). PreToolUse fires inside subagents, so `data.agent_type` is available there. Plugin subagents report plugin-scoped names such as `my-plugin:reviewer` (REF SubagentStart).
- Effect: ROLE_RESTRICTIONS (deny lists, fileRestriction) is effectively dead code in production. Only the Bash blocklist/warnings run.
- Fix: in `detectRole`, fall back to `data.agent_type` (strip the `oh-my-beads:` prefix, as subagent-tracker.mjs:38-43 already does). Keep the env var as an override for tests.

### 1.2 Top-level `additionalContext` is not a supported field (helpers.mjs, helpers.cjs, session-end, subagent-stop)
- Code: `/home/nhatsang/Working/Code/OhMyBeads/scripts/helpers.mjs:87-94` (`simpleOutput`) and `/home/nhatsang/Working/Code/OhMyBeads/scripts/helpers.cjs:73-80` put `additionalContext` at the top level. Used by subagent-stop.mjs:287,293 and session-end.mjs:24.
- Doc: "When your hook returns `permissionDecision` or `additionalContext` at the top level instead of inside `hookSpecificOutput`, the JSON still parses, and Claude Code ignores the misplaced fields without reporting an error." (GUIDE "Fields at the wrong level"). Also REF "Add context for Claude": `additionalContext` is returned "inside `hookSpecificOutput` alongside the event name".
- Effect: the SubagentStop "WARNINGS: Missing expected deliverable ..." message (subagent-stop.mjs:286-296) never reaches Claude. The deliverable check has no effect.
- Related stale comment: helpers.mjs:50-60 and helpers.cjs:65-70 claim Stop, SubagentStop and SessionEnd are "NOT in Claude Code's allowed union" for hookSpecificOutput. For Stop and SubagentStop this is wrong now: "SubagentStop hooks use the same decision control format as Stop hooks, including `hookSpecificOutput.additionalContext` with `hookEventName` set to `"SubagentStop"`" (REF SubagentStop), and the changelog entry for 2.1.163 says "Stop and SubagentStop hooks can now return `hookSpecificOutput.additionalContext`" (CL). SessionEnd has no decision control and its JSON is discarded (see 1.5), so only SessionEnd should stay plain.

### 1.3 SubagentStop cannot just "inform"; additionalContext or block keeps the subagent running (subagent-stop.mjs)
- Doc: SubagentStop `hookSpecificOutput.additionalContext` is "non-error feedback that keeps the subagent running"; `decision: "block"` with `reason` "keeps the subagent running and delivers `reason` to the subagent as its next instruction". "To inject context into the parent session after a subagent returns, use a PostToolUse hook on the [Agent tool]" (REF SubagentStop; the tail of that sentence was truncated in my extract, so check the exact tool name before relying on it).
- Code: subagent-stop.mjs:283-296 emits the same "completed, deliverables verified" message on success. If it is moved into `hookSpecificOutput.additionalContext` (fix 1.2), a success message would keep every subagent running. Do not do that.
- Fix: on missing deliverables, emit `{"decision":"block","reason":"Missing deliverable: ..."}` (this makes the subagent fix it). On success, emit nothing. Honour `stop_hook_active` (see 1.6) to avoid loops. To tell the parent (Master) about it, use PostToolUse on the Agent tool, or a file.

### 1.4 PostToolUse reads `tool_output`, which does not exist (post-tool-verifier.mjs:96)
- Code: `/home/nhatsang/Working/Code/OhMyBeads/scripts/post-tool-verifier.mjs:96`: `data.tool_output ?? data.toolOutput ?? data.output ?? ""`.
- Doc: "The input includes both `tool_input`, the arguments sent to the tool, and `tool_response`, the result it returned." The example shows `"tool_response": {"filePath": ..., "type": "create"}` (REF "PostToolUse input"). For Bash the `tool_response` is an object with `stdout`, `stderr`, `interrupted`, `isImage` (REF PostToolUse decision control, `updatedToolOutput` example).
- Effect: `toolOutput` is always `""`, so failure detection (post-tool-verifier.mjs:100-300, "Tool failure detected"), output clipping (MAX_OUTPUT_CHARS) and any `<remember>` tag processing that read it are silently inactive. Verify by running the script with a real payload.
- Fix: read `data.tool_response`. It can be an object, so stringify it (the script already does this at line 97). For Bash, prefer `tool_response.stdout`/`stderr`.

### 1.5 PostToolUseFailure: `tool_error` is not a field; `error` is (post-tool-use-failure.mjs:94)
- Code: `/home/nhatsang/Working/Code/OhMyBeads/scripts/post-tool-use-failure.mjs:94`: `data.tool_error ?? data.error ?? data.tool_output ?? ""`.
- Doc: "`error` | String describing what went wrong." Also `is_interrupt` (boolean) and `duration_ms` (REF "PostToolUseFailure input"). The first line is `Exit code N` for Bash.
- Effect: works by accident through the `?? data.error` fallback. Remove the invented names. Skip counting when `is_interrupt` is true. Do not parse the error text beyond `Exit code N`: "treat the rest of the string as display text, not a stable format" (REF).

### 1.6 Stop hooks ignore `stop_hook_active` and the 8-continuation cap (persistent-mode.cjs)
- Code: `/home/nhatsang/Working/Code/OhMyBeads/scripts/persistent-mode.cjs:107` emits `{decision:"block", reason}`. The header comment (line 15) lists `stop_hook_active` but no code reads it. MAX_REINFORCEMENTS is 50 (line 38).
- Doc: "Claude Code applies an 8-consecutive-continuation cap: after stop hooks have continued the turn eight times in a row, Claude Code overrides the next block and ends the turn. The count ... resets each time Claude calls a tool. To raise the cap, set `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`." (REF Stop input). GUIDE "Stop hook hits the block cap" tells hooks to check `stop_hook_active`.
- Effect: the 50-reinforcement circuit breaker is mostly unreachable when Claude makes no tool calls between blocks, because Claude Code ends the turn after 8 and shows a warning. The `reinforcement_count` can also disagree with what actually ran. Not a correctness bug for the block shape (`decision:"block"` + `reason` is valid, REF Stop decision control).
- Fix: read `stop_hook_active`; when true and the previous reinforcement made no progress (no tool call), allow the stop and record why. Document `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` in OMB docs if long loops are intended.

### 1.7 Two Stop hooks run in parallel, so context-guard-stop cannot "pass through" to persistent-mode (hooks.json Stop, context-guard-stop.mjs:35-38)
- Doc: "When multiple hooks match the same event, every hook's command runs to completion before Claude Code merges the results. One hook returning `deny` doesn't stop sibling hooks" (GUIDE "Combine results from multiple hooks"); "its matching hooks run in parallel" (REF "Hook handler fields").
- Code: context-guard-stop.mjs:35-38 comment: "let the next Stop hook (persistent-mode.cjs) handle it", and the intent that on context pressure it writes a checkpoint and "allows stop". Because persistent-mode.cjs runs at the same time and emits `decision:"block"`, the block wins; context-guard's allow has no effect.
- Fix: merge the context-pressure check into persistent-mode.cjs, or have persistent-mode read the `context_limit_stop` flag written by context-guard (race: both run at the same time, so merging is safer).

### 1.8 Context pressure is read from an undocumented transcript field (context-guard-stop.mjs:59-61)
- Code: regex `"context_window":\d+` and `"input_tokens":\d+` over the last bytes of the transcript.
- Doc: the transcript is "written asynchronously and may lag the in-memory conversation" (REF Common input fields). No documented hook input field carries context window size. I found no field for this in REF. So this heuristic is unsupported and likely returns null (then the guard never triggers).
- Option: use PreCompact/PostCompact instead of guessing (see section 2), or keep as best-effort and label it so.

### 1.9 PreToolUse block output carries deprecated top-level fields (pre-tool-enforcer.mjs:151-170)
- Code: emits `decision:"block"` and `reason` at the top level plus `hookSpecificOutput.permissionDecision:"deny"`. The comment says the top level is "a fallback for older versions".
- Doc: "PreToolUse previously used top-level `decision` and `reason` fields, but these are deprecated for this event. Use `hookSpecificOutput.permissionDecision` and `permissionDecisionReason` instead." (REF PreToolUse decision control). `continue: true` is the default and unnecessary.
- Effect: works today; the deprecated pair is redundant. Drop `decision`/`reason`/`continue`. `additionalContext: "BLOCKED: ..."` alongside a deny is allowed but duplicates `permissionDecisionReason` ("For `deny`, shown to Claude"). The 2.1.110 fix ("PreToolUse hook additionalContext being dropped when the tool call fails", CL) is in range.
- Keep exit code 2 plus stderr as the simplest alternative: "A hook that blocks by exiting 2 routes the same way as `deny`" (REF).

### 1.10 PreCompact output: systemMessage and continue are discarded (pre-compact.mjs:29-30, 173-181)
- Code: `/home/nhatsang/Working/Code/OhMyBeads/scripts/pre-compact.mjs:146-181` builds `finalSystemMsg` (mode, phase, files, project memory) and emits it via `systemMessage` so it is "re-injected after compaction", plus `hookSpecificOutput.additionalContext`.
- Doc: "Claude Code discards a PreCompact hook's `systemMessage` and `continue` fields." (REF PreCompact). "When a PreCompact hook exits 0 and doesn't block, Claude Code uses its stdout as instructions for the compaction summary." (REF PreCompact output). The decision table lists PreCompact with top-level `decision` only; no `hookSpecificOutput` is documented for it.
- Effect: the post-compaction message never reaches Claude from this hook. Recovery today relies on session-start.mjs:248 (`source === "compact"` branch reading checkpoint.json and the handoff), which is the documented pattern (GUIDE "Re-inject context after compaction": SessionStart with matcher `compact`). I did not check whether session-start.mjs also embeds project memory in that branch; if it does not, memory is lost across compaction.
- Fix: from pre-compact.mjs, print plain text instructions (what the summary must preserve: phase, feature, bead IDs, handoff path) to stdout, keep the file writes, and make sure the SessionStart `compact` branch injects the project-memory summary. Do not rely on JSON `systemMessage`.
- Open point: I could not confirm from the docs whether JSON on PreCompact stdout is parsed or used verbatim as instructions. Plain text avoids the question.

### 1.11 SessionEnd: hooks.json timeout 30 s is not honoured; JSON output is discarded (hooks.json:139, session-end.mjs)
- Doc: "SessionEnd hooks have a default timeout of 1.5 seconds ... Per-hook `timeout` ... Timeouts set on plugin-provided hooks don't raise the budget." and "Claude Code discards their JSON output fields, such as `systemMessage`." (REF SessionEnd). The `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` env var is the only way for a plugin to get more time, and the user must set it.
- Code: `/home/nhatsang/Working/Code/OhMyBeads/hooks/hooks.json:139` sets `"timeout": 30`. session-end.mjs only does small JSON file writes, then `hookOutput(null)`. It goes through `node run.cjs` and a second `node` spawn (run.cjs:46-50), which adds startup time against a 1.5 s budget.
- Effect: probably fine on a fast disk, but under load the hook can be cancelled before `session.json` is updated. Also the output call is pointless.
- Fix: lower the timeout to something honest (2 s), call the script directly (no run.cjs double spawn), write state first, emit nothing. Make session-start tolerate "ended but not cleaned" state (it already uses `session_ended_at`).

### 1.12 SubagentStop/SubagentStart read fields that do not exist (subagent-stop.mjs:156-171, 216-217, 226, 273; subagent-tracker.mjs:31-49)
- Code: `agent_role`, `agentRole`, `role`, `exit_code`, `exitCode`, `feature_slug`, `description`, `agent_description`, `prompt`, `id`.
- Doc: SubagentStart input is `agent_id`, `agent_type` plus common fields. SubagentStop input is `stop_hook_active`, `agent_id`, `agent_type`, `agent_transcript_path`, `last_assistant_message`, plus `background_tasks`/`session_crons` (REF SubagentStart/SubagentStop input). No exit code, role, description, prompt or feature slug.
- Effect: `exit_code` is always 0, so "Agent exited with code N" never appears. The heuristic role detection from `prompt`/`description` falls through to `"unknown"` whenever `agent_type` does not contain a role name. `agent_type` for plugin agents is plugin-scoped (`oh-my-beads:worker`); the `stripped.includes(r)` logic handles it. The camelCase variants (`agentType`, `toolName`, `toolInput`, `sessionId`) are not used by Claude Code in command-hook stdin; they are harmless but dead.
- Fix: drop undocumented reads. For success/failure signals use `last_assistant_message` (documented) or the `agent_transcript_path` file. Do not keep the 'unknown' heuristic.

### 1.13 SessionStart: `data.directory` / `data.sessionId` and `CLAUDE_SESSION_ID` (session-start.mjs:133-135)
- Doc common input is `session_id`, `cwd` (REF). `directory`, `sessionId`, `toolName`, `toolInput`, `transcriptPath` are not documented. `$CLAUDE_SESSION_ID` is not a documented hook env var (not found in REF). Harmless fallbacks, but they hide mismatches. Low priority cleanup.

### 1.14 `systemMessage` in hookOutput is delivered only on events that keep it (helpers.mjs:63-73)
- Doc: "`systemMessage` | Warning message shown to the user." with the note "Some events discard it" (REF JSON output). Discarded on PreCompact, PostCompact, SessionEnd (REF). `hookOutput` and `simpleOutput` always add `continue:true`, which is the default.
- Fix: stop passing systemMessage for PreCompact (see 1.10) and SessionEnd (see 1.11).

### 1.15 run.cjs wrapper: exit codes and timeout (run.cjs:46-56)
- Code: `execFileSync(process.execPath, [target, ...], {stdio:"inherit", timeout:60000})`; on error `process.exit(err.status ?? 0)`.
- Doc points that matter: exit code 2 blocks on blocking events; "Exit code 1 without valid JSON output is a non-blocking error ... even though 1 is the conventional Unix failure code" (REF Exit code 0 warning). Propagating `status` is correct. But if the child is killed by the 60 s timeout, `err.status` is null and the wrapper exits 0 (silently allows). Since the hooks.json timeouts are 3-30 s, Claude Code cancels first anyway ("Claude Code cancels a command ... hook that reaches its timeout, discarding the hook's output", REF Timeouts), so the 60 s value is moot.
- The resolver for stale `CLAUDE_PLUGIN_ROOT` is a real problem in the field: "Fixed plugin Stop/UserPromptSubmit hooks failing when cache cleanup deletes a version still in use by a running session" (CL 2.1.136). Keep it.
- persistent-mode.cjs is the only hook script wired without run.cjs, so it lacks the stale-root fallback (hooks.json Stop second hook). Inconsistent, low risk.
- `${CLAUDE_PLUGIN_ROOT}` shell form with escaped quotes works. Exec form is now preferred: `"command":"node","args":["${CLAUDE_PLUGIN_ROOT}/scripts/run.cjs", ...]` avoids quoting problems with paths with spaces ("Set `args` whenever the hook references a path placeholder", REF "Exec form and shell form"; added in 2.1.139, CL). The docs also list `CLAUDE_PLUGIN_DATA` as exported to hook processes. OMB state is under its own `~/.oh-my-beads`-style root; no use of `CLAUDE_PLUGIN_DATA` found by grep.

### 1.16 Timeouts (hooks.json)
- UserPromptSubmit default is 30 s; OMB sets 5 s for both hooks (REF "Common fields"). Fine, but note that on timeout "output, including any `additionalContext`, is discarded. The prompt still reaches Claude without that context." (REF UserPromptSubmit). keyword-detector magic keywords would be silently lost if the machine is slow. 5 s is acceptable; do not go lower.
- SessionStart is 5 s. SessionStart hooks "run in the background" at launch and the first response waits for them (REF SessionStart). session-start.mjs does prerequisite checks (line 154-) and loads memory; keep it under the limit.

---

## 2. New hook events and features worth adopting

All events below are in the REF event table (https://code.claude.com/docs/en/hooks.md).

| Item | Doc basis | Value for OMB |
| :- | :- | :- |
| `SessionStart` matcher `compact` (and `resume`, `clear`, `startup`, `fork`) | REF SessionStart matchers; GUIDE "Re-inject context after compaction" | Split the one SessionStart hook so the compaction-recovery path runs only after compaction and prints plain stdout as context. |
| `PostCompact` (input `trigger`, `compact_summary`) | REF PostCompact | Log the generated summary and verify the phase/feature/bead IDs survived; write a note for the next SessionStart. No decision control, so side effects only. |
| `PreCompact` blocking (exit 2 or `decision:"block"`) | REF PreCompact | Block auto-compaction while a bead is mid-claim, if that is ever needed. Docs warn this can make the request fail when compaction recovers from an API context error. |
| `Stop`/`SubagentStop` `hookSpecificOutput.additionalContext` | REF Stop decision control; CL 2.1.163 | Non-error "keep going" feedback for persistent-mode, instead of `decision:"block"` which shows as a hook error. |
| `stop_hook_active`, `last_assistant_message`, `background_tasks`, `session_crons` on Stop | REF Stop input; CL 2.1.145 | Allow stop while `background_tasks` are running; use `last_assistant_message` instead of reading the transcript. |
| `TaskCreated` / `TaskCompleted` (exit 2 or `decision:"block"` keeps the task open) | REF TaskCompleted | Only useful if OMB adopts TaskCreate/TaskUpdate. OMB uses beads_village tasks, which are MCP tools, so these events do not fire for them. Instead, add a PreToolUse/PostToolUse matcher on `mcp__beads-village__done` (matcher regex form `mcp__.*`, REF "Matcher patterns"; confirm the real tool name) to enforce completion criteria. |
| `TeammateIdle` | REF event table | Applies to agent teams only. Skip unless OMB uses agent teams. |
| `PermissionRequest` (`decision.behavior` allow/deny) | REF PermissionRequest | Could auto-allow OMB's own safe commands. Low value. Not fired for agent-type hooks (CL 2.1.280). |
| `PermissionDenied`, `Notification`, `StopFailure` | REF | Optional telemetry. `StopFailure` is useful to mark session.json when a turn dies of an API error so persistent-mode does not count it. Output is ignored. |
| `PostToolBatch` | REF PostToolBatch | One injection per parallel batch instead of per tool; cuts duplicate `additionalContext` from post-tool-verifier when workers run parallel tool calls. |
| `if` field on a handler (permission-rule syntax, e.g. `Bash(git commit *)`, `Edit(**/*.ts)`) | REF "Common fields", "How `if` patterns match Bash commands" | Replace empty-matcher PreToolUse/PostToolUse (which spawn node on every tool call: hooks.json lines 29-49, plus run.cjs second spawn) with narrow matchers. Big latency win. `if` is only evaluated on tool events; "On other events, a hook with `if` set doesn't run" (REF). |
| Narrow matchers (`Bash`, `Write\|Edit`, `mcp__beads-village__.*`) | REF "Matcher patterns" | Same as above. Today PreToolUse and PostToolUse use `matcher: ""`. |
| `args` exec form | REF "Exec form and shell form"; CL 2.1.139 | Safer path handling on Windows and paths with spaces; removes one shell. Plugin hooks only allow `${user_config.*}` in exec form (CL 2.1.207). |
| `onFailure: "block"` (2.1.295+) | REF "Block the action when a hook fails" | For the pre-tool-enforcer (a safety gate) so a crash or timeout blocks instead of failing open. Today a timeout or crash lets the call through ("a timed-out ... hook doesn't block the tool call", REF Timeouts). Trade-off: a bug in OMB then blocks all Bash. Use only on a narrow `matcher` (e.g. `Bash`). |
| `async: true` / `asyncRewake` | REF "Run hooks in the background" | Run slow bookkeeping (project-memory update, tool tracking) without blocking. Async hooks can't block or decide, and their output arrives on the next turn. Good fit for post-tool-use-failure.mjs and the memory part of post-tool-verifier. Only valid for `type: "command"`. |
| `type: "prompt"` / `"agent"` hooks | REF "Prompt-based hooks", "Agent-based hooks" (experimental) | Could replace regex "is this task finished" checks on Stop with an LLM judgement; costs tokens and latency. Not recommended for OMB's hot path. |
| `type: "http"` / `"mcp_tool"` | REF "Hook handler fields" | `mcp_tool` could call beads_village directly, but `SessionStart` at launch runs before MCP servers exist, so it is skipped there. Not needed. |
| SessionStart extras: `sessionTitle`, `reloadSkills`, `watchPaths`, `initialUserMessage` | REF SessionStart decision control | `sessionTitle` could show "Mr.Beads: <feature>"; `reloadSkills` is useful when skill-injector installs learned skills at SessionStart. `watchPaths` + `FileChanged` can watch `.oh-my-beads/state/session.json` for external edits. |
| `UserPromptSubmit` `sessionTitle`, `suppressOriginalPrompt` | REF UserPromptSubmit decision control | Minor. |
| New input fields: `permission_mode`, `effort`, `prompt_id`, `scratchpad_dir`, `agent_id`, `agent_type`, SessionStart `source`, `session_title` | REF Common input fields | `agent_type` fixes 1.1. `permission_mode` can relax enforcement in `plan` mode. |
| `CLAUDE_ENV_FILE` (SessionStart, Setup, CwdChanged, FileChanged only) | REF "Persist environment variables" | Could export `OMB_QUIET` or the state dir to later Bash commands. Not needed. |
| `terminalSequence` | REF "Emit terminal notifications" | Desktop notification when a phase needs HITL approval (Gate 1). Optional. |
| `CwdChanged`, `FileChanged`, `InstructionsLoaded`, `ConfigChange`, `Worktree*`, `Elicitation*`, `*ModelSwitch`, `MessageDisplay`, `UserPromptExpansion`, `PreSkillShellCommand`, `Setup`, `DirectoryAdded` | REF event table | No clear OMB use. Listed for completeness. |

---

## 3. Ranked changes

### P1 (real defects or silent loss of features)
1. Fix `detectRole` to use `agent_type` from hook input (1.1). Without it, all per-role restrictions are inactive in real sessions.
2. Read `tool_response` in post-tool-verifier.mjs:96 instead of `tool_output` (1.4). Failure detection and output clipping depend on it.
3. Fix SubagentStop: emit `decision:"block"` + `reason` for missing deliverables, nothing on success, and use only documented input (`last_assistant_message`, `agent_transcript_path`) (1.2, 1.3, 1.12). Replace `simpleOutput`'s top-level `additionalContext`.
4. PreCompact: stop relying on `systemMessage`; print plain-text compaction instructions and make the SessionStart `source:"compact"` branch the single re-injection path, including project memory (1.10).
5. Stop hooks: merge context-guard-stop and persistent-mode (they run in parallel) and honour `stop_hook_active` plus the 8-block cap (1.6, 1.7).

### P2 (correctness hygiene and performance)
6. Replace empty matchers on PreToolUse/PostToolUse/PostToolUseFailure with narrow matchers or `if` conditions, so node is not spawned on every tool call (section 2).
7. SessionEnd: honest timeout (1.5-2 s), drop run.cjs for that hook, no output (1.11).
8. Drop deprecated top-level `decision`/`reason`/`continue` from PreToolUse deny output (1.9).
9. Stop reading undocumented fields (`tool_error`, camelCase variants, `exit_code`, `agent_role`, `feature_slug`, `CLAUDE_SESSION_ID`) (1.5, 1.12, 1.13). Use `is_interrupt` to skip failure counting on interrupts.
10. Consider `onFailure: "block"` on a narrow `Bash` PreToolUse hook that carries the dangerous-command blocklist (needs 2.1.295+; installed 2.1.323 qualifies).
11. Fix the helper comments claiming Stop/SubagentStop cannot use `hookSpecificOutput` (1.2); update CLAUDE.md hook table (lines 166-170) after the changes.

### P3 (optional)
12. Use exec form (`command:"node"`, `args:[...]`) in hooks.json for all hooks; wire persistent-mode.cjs through run.cjs for the stale-root fallback (1.15).
13. Add PostCompact logging, `sessionTitle`, `reloadSkills`, `StopFailure` bookkeeping, `PostToolBatch` batching, async for non-blocking bookkeeping (section 2).
14. Document `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` and `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` in OMB docs for users running long loops.
15. Context-pressure heuristic (1.8): label as best-effort or drop.

---

## Verified as OK (no change needed)
- SessionStart output via `hookSpecificOutput.additionalContext` with `hookEventName:"SessionStart"` is valid (REF SessionStart decision control).
- UserPromptSubmit output `hookSpecificOutput.additionalContext` is valid; `prompt` input field is read correctly (REF UserPromptSubmit input).
- SubagentStart output via `hookSpecificOutput.additionalContext` is valid and goes to the subagent's context (REF SubagentStart), not the parent. subagent-tracker.mjs:94 does this correctly.
- PostToolUse and PostToolUseFailure `hookSpecificOutput.additionalContext` shapes are valid (REF).
- persistent-mode.cjs block shape `{decision:"block", reason}` and `{continue:true, suppressOutput:true}` are accepted shapes (`suppressOutput` is documented as "Has no effect", harmless; REF JSON output).
- `tool_input.command` and `tool_input.file_path` reads are correct; `file_path` is absolute (REF PreToolUse input).
- `cwd`, `session_id`, `transcript_path`, `source` reads are correct.

## Not verified
- I did not run OMB's hook scripts against real payloads; findings come from reading code against docs.
- hooks-guide.md was read selectively, not in full.
- The changelog scan was keyword-based (hook, PreCompact, SessionEnd, SubagentStop, plugin names) on lines after 2.1.90; unrelated entries were not read.
- I did not find `CLAUDE_PLUGIN_DATA` usage in OMB; the docs say hooks get it as an env var (REF "Exec form and shell form") but I did not look into its semantics (persistent per-plugin data dir) beyond that.
