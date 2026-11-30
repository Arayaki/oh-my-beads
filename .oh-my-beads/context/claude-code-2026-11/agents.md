# Claude Code subagents / multi-agent: what OMB should adopt (docs as of Nov 2026)

Project reviewed (read-only): `/home/nhatsang/Working/Code/OhMyBeads` (plugin v1.3.0, last updated 2026-04-04).
Installed Claude Code: 2.1.323 (`claude --version`). The docs I read mention versions up to v2.1.332, so a few items below need a newer build; each is marked.
Local copies of every doc page used: `/home/nhatsang/.kiro/crew/scratch/0f4599ab/cc-research/docs/*.md`.

Doc URLs (all under https://code.claude.com/docs/en/):
- SUB = `sub-agents.md`, TEAMS = `agent-teams.md`, WF = `workflows.md`, PAR = `agents.md`, VIEW = `agent-view.md`
- ROUT = `routines.md` (now titled "scheduled tasks", formerly routines), SCHED = `scheduled-tasks.md`
- Supporting: `tools-reference.md`, `hooks.md`, `skills.md`, `plugins/components.md`, `plugins/manifest-reference.md`, `mcp.md`, `model-config.md`, `worktrees.md`, `goal.md`

---------------------------------------------------------------------------------------------------

## 0. Valid agent frontmatter (the checklist everything below is measured against)

SUB#frontmatter-reference: "Only `name` and `description` are required. Multi-word field names use camelCase ... and must match the table exactly: Claude Code ignores a field it doesn't recognize without reporting an error."

Fields listed for subagents: `name`, `description`, `tools`, `disallowedTools`, `model`, `permissionMode`, `maxTurns`, `autoCompactWindow` (>= 2.1.296), `skills`, `mcpServers`, `hooks`, `memory` (`user|project|local`), `background`, `omitClaudeMd` (>= 2.1.271), `effort` (`low|medium|high|xhigh|max`), `isolation` (`worktree` only), `color` (`red|blue|green|yellow|purple|orange|pink|cyan`), `initialPrompt`, `experimental` (`cacheTtl: 5m|1h`, >= 2.1.248).

Plugin agents are narrower. plugins/components.md#agents ("Frontmatter fields in plugin agents"):
- Supported: `name, description, model, effort, maxTurns, autoCompactWindow, tools, disallowedTools, skills, memory, background, omitClaudeMd, isolation, color`, and `experimental.cacheTtl`.
- Ignored: `permissionMode`, `hooks`, `mcpServers`, `initialPrompt`. Quote: "An agent file can't add hooks or MCP servers on its own, so add those as plugin hooks and MCP servers instead." (Same rule in SUB#choose-the-subagent-scope.)

OMB's 12 agent files use only `name, description, model, disallowedTools` plus one non-listed key (`level`). None of the ignored plugin-only fields are used, so there is nothing invalid-and-dangerous. The gaps are unused valid fields and how the agents are spawned (section 1).

---------------------------------------------------------------------------------------------------

## 1. Invalid / outdated agent definitions

Strength key: strong = 2+ independent sources (doc + code), moderate = one source, weak = inference.

### 1.1 `level:` is not a documented field (all 12 agents) [strong]
- Where: `agents/architect.md:6`, `code-reviewer.md:6`, `executor.md:6`, `explorer.md:6`, `fast-scout.md:6`, `master.md:6`, `reviewer.md:6`, `scout.md:9`, `security-reviewer.md:6`, `test-engineer.md:6`, `verifier.md:6`, `worker.md:6`.
- Also on skills: `skills/*/SKILL.md` (e.g. `skills/architect/SKILL.md:8`, `skills/cancel/SKILL.md:7`). The skills frontmatter table (skills.md#frontmatter-reference) has no `level`; its free-form slot is `metadata` ("Claude Code doesn't act on its contents").
- Doc: SUB#frontmatter-reference, quote above ("ignores a field it doesn't recognize without reporting an error"). Debug check exists: `claude --debug`, grep `does not recognize or apply` in `~/.claude/debug/<session-id>.txt` (needs >= 2.1.296).
- Impact: no runtime effect, dead metadata. If OMB tooling reads `level`, move it under `metadata:` for skills and drop or document it for agents.

### 1.2 Agents are never selected by `subagent_type`, so their frontmatter is not applied to spawns [strong]
- Evidence in OMB: every spawn is `Agent(description=..., prompt="<skill content>...", model="opus|sonnet", [run_in_background=true])` with no `subagent_type`:
  `skills/master/SKILL.md:133-149,190,217,245,282,392`; `skills/swarming/SKILL.md:130,175`; `skills/swarming/references/worker-spawn-template.md:10`; `skills/reviewer/SKILL.md:189-208`; `skills/validating/SKILL.md:105,164,246`; `skills/mr-fast/SKILL.md:70,125,144`; `skills/compounding/SKILL.md:95,120,142,168`. `grep -rn subagent_type agents skills AGENTS.md CLAUDE.md` returns nothing.
- Doc: SUB#frontmatter-reference says the agent file's `tools`, `disallowedTools`, `model`, `maxTurns`, `isolation` etc. configure "a subagent" that is started by name. tools-reference.md#agent-tool-behavior: tool access "depends on the `tools` and `disallowedTools` fields in the subagent definition". SUB#built-in-subagents shows the Agent call falls back to `general-purpose` ("every tool available to subagents") when no type fits; the error text `subagent_type is required` is raised only "when the session has no `general-purpose` subagent to fall back on".
- Consequence: Worker, Reviewer, Scout etc. run as general-purpose with all tools. The "READ-ONLY" intent (`disallowedTools: Write, Edit`) and `disallowedTools: Agent` in `explorer.md:7` / `fast-scout.md:7` are not enforced. The only persona is whatever skill text is pasted into `prompt`.
- I did not find an explicit sentence that says "omitting subagent_type means general-purpose"; this is inferred from the two doc passages above. Quick test: spawn one OMB Worker and run `/tasks`, which shows the model and agent type on the row (SUB#check-a-subagents-model).
- Plugin agents are addressed as `oh-my-beads:<name>` (plugins/components.md#agents; SUB#invoke-subagents-explicitly).

### 1.3 Role enforcement hook depends on an env var nothing sets [strong]
- `scripts/pre-tool-enforcer.mjs:122-135` returns a role only from `process.env.OMB_AGENT_ROLE`; comment at line 133 says "Spawned agents get their own OMB_AGENT_ROLE via agent frontmatter". There is no `env` (or similar) frontmatter field in the table. `grep -rn OMB_AGENT_ROLE` finds it set only in `test/run-tests.mjs:516-539`. In a real session `detectRole` returns `null`, so the per-role deny lists (`ROLE_RESTRICTIONS`, lines ~38-80) never apply to subagents.
- Doc: hooks.md#common-input-fields: tool hooks "fire the same configured hooks as in the main conversation, and the input carries the `agent_id` and `agent_type` ... fields that identify the subagent." For plugin agents `agent_type` is the scoped name, e.g. `oh-my-beads:worker` (hooks.md#subagentstart).
- Related: `scripts/subagent-tracker.mjs:34-48` and `scripts/subagent-stop.mjs` already read `agent_type`, but with generic spawns the value is `general-purpose`, so they fall back to prompt-text heuristics.

### 1.4 Pinned full model IDs lag the aliases and contradict OMB's own config docs [strong]
- Where: `agents/architect.md:4`, `code-reviewer.md:4`, `master.md:4`, `scout.md:7` = `claude-opus-4-6`; `executor.md:4`, `fast-scout.md:4`, `reviewer.md:4`, `security-reviewer.md:4`, `test-engineer.md:4`, `verifier.md:4`, `worker.md:4` = `claude-sonnet-4-6`; `explorer.md:4` = `claude-haiku-4-5-20251001`.
- Doc: SUB#choose-a-model accepts "a full model ID" (so these are valid), but model-config.md#version-history says `opus` resolves to Opus 5.5 (v2.1.280), `sonnet` to Sonnet 5.5 (v2.1.284), `haiku` to Haiku 5.5 (v2.1.293) on the Anthropic API. The pinned IDs therefore keep OMB agents a generation behind the aliases that the Agent(`model="opus"`) calls use. I could not confirm from the docs that the 4.6 IDs are retired; model-config.md still shows `claude-opus-4-6[1m]` as selectable.
- OMB inconsistency: `scripts/config.mjs:20-22` says defaults are "aliases (opus, sonnet, haiku) matching the agent .md frontmatter", and `AGENTS.md` role table lists aliases, but the frontmatter holds full IDs.

### 1.5 Config override promises full model names, but the Agent call parameter only takes aliases [strong]
- `AGENTS.md:754` and `scripts/config.mjs:79` say `models.<role>` may be "model aliases ... or full model names".
- Doc: SUB#choose-a-model: "On an Agent tool call, the parameter takes a model alias, not a full model ID or `inherit`." The per-invocation `model` is first in the precedence order, so a full ID produced by `getModelForRole()` and pasted into `Agent(model=...)` is not a documented-valid value.
- Also relevant: SUB#run-every-subagent-on-one-model (`CLAUDE_CODE_SUBAGENT_MODEL` + `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`, >= 2.1.257) already gives users a native global override.

### 1.6 Useful valid fields are unused [strong that they are valid; effect on OMB is judgment]
- `maxTurns`: no agent sets it. Worker/Executor have no runaway cap. SUB: "When the subagent reaches the limit, Claude Code returns its output marked as partial, and Claude can resume it" (partial marking >= 2.1.246).
- `effort`: none set. SUB#choose-an-effort-level. Candidates: scout/architect/code-reviewer `high`, worker/executor `medium`, explorer `low`.
- `tools` allowlists: none; only denylists. A read-only role built from `disallowedTools: Write, Edit` can still change files through Bash. SUB#restrict-which-tools-a-subagent-can-use shows the exact caveat ("can still change files through Bash"). Worker prose says "NEVER: ls, assign, graph, done, Agent, AskUserQuestion" (`agents/worker.md` Tool_Usage) but `disallowedTools` is absent; `Agent` is the only one of those that is natively removable, `AskUserQuestion` is already removed for every subagent (SUB#available-tools).
- `omitClaudeMd`, `skills`, `memory`, `isolation`, `background`, `color`: unused. Detail in section 3.
- `master.md` has `disallowedTools: Edit` but "never writes code"; `Write` is still allowed. The Write-only-to-`.oh-my-beads/` rule lives in the hook (1.3), which is inert.

### 1.7 Behavioral contradiction between `agents/worker.md` and swarming [strong, internal]
- `agents/worker.md:33` "One bead only — implement it, report, stop" and `:52` "9. Stop", versus `skills/swarming/SKILL.md:148` "8. Loop back to step 2" and the worker-spawn template's self-routing loop. With a generic spawn the loop prompt wins; if OMB later adopts `subagent_type: oh-my-beads:worker` the two texts will conflict. Not a Claude Code validity issue but it blocks 3.P1-A.

### 1.8 Plugin manifest keys not in the manifest reference [strong]
- `.claude-plugin/plugin.json:35` `setup`, `:37` `prerequisites`. plugins/manifest-reference.md#unrecognized-fields: "the field is stripped and the plugin loads. `claude plugin validate` reports each unrecognized top-level field as a warning". Valid and unused: `engines` (v2.1.323+ only; older builds reject with `Unrecognized key`), `dependencies`, `userConfig`, `workflows`.
- `plugin.json:20` `agents` array of file paths and `:34` `skills` dir are valid ("Agent `.md` files. Directories aren't accepted").
- `.mcp.json:7` uses `${workspaceFolder}` (a VS Code token). Documented expansion is `${CLAUDE_PROJECT_DIR}` for plugin MCP stdio servers (plugins/manifest-reference.md#where-each-variable-resolves) and plain env vars `${VAR}` / `${VAR:-default}` (mcp.md#environment-variable-expansion-in-mcpjson). Unset vars are passed through as literal text with a warning. Whether beads-village falls back to cwd is unverified.

### 1.9 beads_village tool names depend on where the server is registered [moderate]
- Doc: mcp.md#plugin-mcp-tool-names: tools from a plugin-bundled server are `mcp__plugin_<plugin>_<server>__<tool>` and "A hook matcher written against the bare server key ... never fires". hooks.md#match-mcp-tools says the same.
- OMB prose, `scripts/pre-tool-enforcer.mjs` `BV()` and the spawn templates all use `mcp__beads-village__*`. `skills/setup` writes a project `.mcp.json` with the same `npx -y beads-village` command, and mcp.md says plugin servers are matched to manual ones by command and counted as duplicates, so after `/oh-my-beads:setup` the bare name is probably what loads. Without setup, the plugin's own `.mcp.json` yields the long name and every `mcp__beads-village__*` reference and hook deny rule misses. Needs a live check with `/mcp` in a clean project.

---------------------------------------------------------------------------------------------------

## 2. Native features vs OMB: keep / adopt / replace

| Native feature | Doc | What it does | OMB piece it touches | Verdict | Reason |
|---|---|---|---|---|---|
| Subagents with custom definitions, `subagent_type`, `maxTurns`, `tools`, `effort`, `skills` | SUB | Role = file; tools and model enforced by runtime | `agents/*.md`, every `Agent(...)` call | **ADOPT** (use the files you already have) | OMB reimplements roles as pasted prompts (1.2). Native gives enforced tools, hook-visible `agent_type`, `/tasks` rows, resume. |
| Background-by-default subagents | SUB#run-subagents-in-foreground-or-background | Non-`web-fetch` subagents start in background; result arrives as a later notification. Fork mode default on since v2.1.302 means Claude "can't wait for a subagent" in interactive terminals | Master's synchronous steps (Scout, Architect, Reviewer), Stop hook `persistent-mode.cjs` | **ADOPT awareness; test** | Master flows assume the result is in hand. Stop hook blocks stop while a phase is non-terminal (`persistent-mode.cjs:213-224`) and does not read `background_tasks` (hooks.md#stop-input: lets hooks tell "done" from "waiting on background work"). Risk of idle block/loop; unverified. |
| `SendMessage` + resume by agent ID | SUB#resume-subagents | A finished subagent can be resumed with full history; `SendMessage` works without agent teams | Swarming "FAIL verdict: re-spawn Worker with review feedback (max 2 retries)" (`skills/swarming/SKILL.md:182`) | **ADOPT** | Resume keeps the Worker's context and prompt cache instead of rebuilding from the bead text. Does not replace beads_village `msg` (that is cross-worker and persists). |
| Nested subagents (default depth 3, `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`) | SUB#let-subagents-spawn-their-own-subagents | Subagent can spawn subagents unless `Agent` is withheld | Scout "can spawn Explorer", Reviewer full-review spawns 3 agents | **KEEP** | Already within depth; enforce "Worker spawns nothing" with `disallowedTools: Agent`. |
| Concurrent limit 20 (`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`) | SUB#concurrent-subagent-limit | `Concurrent subagent limit reached` at 20 | Worker pool cap of 4 (`skills/swarming/SKILL.md:370`) | **KEEP** | OMB's cap is well below native; no change. |
| Built-in Explore / Plan | SUB#built-in-subagents | Read-only, no CLAUDE.md/git status. Explore runs on the parent's model (Opus alias on subscriptions) | `agents/explorer.md` (haiku) | **KEEP `explorer`** | Native Explore costs more than a Haiku explorer on most setups. Docs suggest defining a user/project `Explore` with `model: haiku`; a plugin-scope agent is not documented to override the built-in, so keep the separate name. |
| `isolation: worktree` (frontmatter or per-call) | SUB, worktrees.md#isolate-subagents-with-worktrees | Own checkout; branches from the default branch unless `worktree.baseRef: "head"`; kept if changed | `AGENTS.md:469` "No git worktrees"; beads_village `reserve/release` | **KEEP locks; optional opt-in worktrees** | OMB's dependent beads must see predecessors' edits in the same tree; worktrees branch from default branch and need a merge step. Locks with region hints (`shared` mode) have no native equivalent. |
| Agent teams (experimental, `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`) | TEAMS | Lead + teammates (own sessions), shared task list with deps and file-locked claiming, mailbox, `TeammateIdle`/`TaskCreated`/`TaskCompleted` hooks | Swarming + beads_village `ls/claim/msg/inbox` | **KEEP beads_village; do not replace now** | See 2a. |
| Dynamic workflows (`Workflow` tool, `/workflows`, plugin `workflows/*.js`) | WF, plugins/manifest-reference.md (`workflows` field) | JS script runs up to 16 agents (default) with `agent()/pipeline()/parallel()`, structured `schema` output, resume, saved/pluginable | One-shot fan-outs: parallel Scouts (`master/SKILL.md:147-149`), Validating's 3 agents, Reviewer's 3-agent full review (`review-agent-prompts.md:200-204`), Compounding's 4 agents | **ADOPT for fan-out/synthesize phases (opt-in); KEEP swarming loop** | See 2b. |
| Skills with `context: fork` + `agent:` + `background: false` | skills.md#run-skills-in-a-subagent | A skill runs in a subagent of a named type | The "paste `<oh-my-beads:worker skill content>` into prompt" pattern | **ADOPT (alternative to 1.2 fix)** | Lets a skill choose the agent definition; needs `background: false` to wait. Prefer plain `subagent_type`. |
| Subagent hooks: `SubagentStart` `additionalContext`, `SubagentStop` `decision: block` | hooks.md#subagentstart, #subagentstop | Inject context at start; keep subagent running with a reason | `subagent-tracker.mjs`, `subagent-stop.mjs`, worker HARD-GATE "every turn MUST end with release()" | **ADOPT** | Native place to enforce "release() + [DONE] message before stop". |
| `memory:` (user/project/local) | SUB#enable-persistent-memory | Per-agent persistent directory, first 200 lines/25KB of `MEMORY.md` injected | OMB Compounding/Learner and `LEARNINGS_CONTEXT` injection | **KEEP OMB learnings; trial `memory: project` on reviewers** | OMB learnings are feature-scoped and phase-aware; native memory is per-agent free-form. Low-cost to trial, not a replacement. |
| Agent view / `claude --bg` / `claude --agent <name> --bg` | VIEW#dispatch-an-agent-from-your-shell, #how-file-edits-are-isolated | Background sessions, each moved into its own worktree before editing | OMB `no worktrees` rule; Master run | **KEEP; document** | Not a replacement for in-session orchestration. A dispatched session edits in a worktree unless `worktree.bgIsolation: "none"`. Master + HITL gates need an attached session. |
| Scheduled tasks (routines) | ROUT | Cloud runs on a fresh clone with connectors | Local beads_village MCP + `.beads` state | **N/A** | Cloud fresh clone has no local stdio MCP state; no overlap with swarming. |
| `/loop`, `/goal`, Stop hook | SCHED, goal.md | Interval or goal-driven continuation; goal checked by a separate model each turn | `persistent-mode.cjs` Stop hook | **KEEP** (consider `/goal` as user-facing alternative) | OMB's hook is phase-state aware. Fix: read `background_tasks` in Stop input. |
| `/deep-research` bundled workflow | WF#bundled-workflows | Cross-checked cited research | `skills/external-context` | **KEEP** (optional pointer) | external-context writes context files for OMB; different output. |
| `Monitor` tool | tools-reference.md (`Monitor`) | Streams a background command's output lines to Claude | Swarming "polling loop" over `inbox`/`ls` (`swarming/SKILL.md` Phase 4) | **EVALUATE (P3)** | Could wake Master on new beads_village events instead of polling; requires an event source that beads-village does not expose (unverified). |

### 2a. Agent teams vs swarming + beads_village
What teams provide (TEAMS#architecture, #assign-and-claim-tasks): lead + teammates as separate sessions, a shared task list (pending/in progress/completed, dependencies, auto-unblock, "file locking to prevent race conditions" on claims), mailbox, teammate-to-teammate messages, quality-gate hooks.

Why it does not replace OMB today:
1. No file-level locking. TEAMS#avoid-file-conflicts: "Two teammates editing the same file leads to overwrites. Break the work so each teammate owns a different set of files." OMB's `reserve(paths, mode, region, ttl)` covers shared edits to one file with region hints. The task-claim lock is not an edit lock.
2. Experimental, with listed limits (TEAMS#limitations): no `/resume` of in-process teammates, "Task status can lag", one team per session, teammates cannot spawn subagents in the background.
3. Persistence and graph: OMB beads live in the repo (`.beads`) with dependency graph, `bv_plan`, `bv_insights`, messaging threads, across sessions. The team task list is session-scoped (`~/.claude/tasks/{team}` stays on disk but the team config is removed at session end).
4. Teammates take only part of a subagent definition (TEAMS#use-subagent-definitions-for-teammates): `skills` and (in-process) `mcpServers` are not applied; `tools`, `model`, `disallowedTools`, `effort`, body are. OMB roles would still work.
5. Cost: TEAMS#token-usage "significantly more tokens"; subagent-per-bead is cheaper.

Risk to handle regardless: when teams are enabled, "a subagent that Claude names launches as a teammate" (TEAMS#claude-spawns-teammates-instead-of-subagents). OMB's generic `Agent(...)` calls may then become teammates with a different result path. `/oh-my-beads:doctor` should warn when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` is `1`; the documented off-switch is setting it to `0`.

Where teams could be adopted later: a research/review-only team (parallel reviewers that challenge each other, TEAMS#use-case-examples), and the `TaskCompleted` / `TeammateIdle` hooks as a model for OMB gates. Not for the code-writing swarm.

### 2b. Dynamic workflows vs OMB fan-outs
What they provide (WF#how-a-workflow-runs, #behavior-and-limits): script holds the loop and intermediate results (Claude's context sees only the final answer), `parallel()/pipeline()`, `schema` for JSON outputs with validation, adversarial cross-check, resumable, up to 16 concurrent agents by default (`CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS`, up to 256), 1,000 agents per run, prompt-cache sharing across matching siblings. Plugins can ship `workflows/` (WF#distribute-a-workflow-in-a-plugin), namespaced `/oh-my-beads:<name>`.

Fits: phases that are "fan out N agents with a fixed prompt, collect, synthesize", with no user questions mid-run: Phase 1 parallel Scouts (Exploration Mode only), Phase 4 Validating's checkers, Phase 6.5 three-agent full review, Phase 7 Compounding. Structured `schema` output would replace the free-text verdict parsing (PASS/MINOR/FAIL).

Does not fit: HITL gates ("No mid-run user input", WF#behavior-and-limits: "For sign-off between stages, run each stage as its own workflow"), and the self-routing Worker loop that needs `claim()`/`reserve()`/`msg` and orchestrator tending. Also: `Workflow` is removed from every subagent's toolset (SUB#available-tools), so a workflow can be started only from the main thread; OMB's Master is a main-thread skill, so that is fine, but Swarming/Reviewer spawned as subagents could not start one.
Unverified: the docs do not say whether workflow `agent()` calls can pick a plugin agent type or call plugin MCP tools. Subagents inherit MCP tools, so MCP is likely available; agent type selection is not documented on the pages I read.
Also, workflows are off for some plans/providers and can be disabled (`disableWorkflows`, WF#turn-workflows-off), so OMB must keep the current Agent-based path as a fallback.

---------------------------------------------------------------------------------------------------

## 3. Ranked changes

Effort: S < 1 h, M = half day, L = multi-day. "Test" is what to run before shipping.

### P1: change now (correctness)

**P1-A. Spawn by `subagent_type: "oh-my-beads:<role>"` and trim the pasted prompt (M).**
Why: 1.2, 1.3. Makes `tools`/`disallowedTools`/`model`/`maxTurns` real, makes `agent_type` accurate for `subagent-tracker.mjs`/`subagent-stop.mjs`, and shrinks every spawn prompt (the agent body is the system prompt; per SUB#what-loads-at-startup it plus the task message is what the subagent gets).
Steps: add `subagent_type` to each `Agent(` call listed in 1.2; reconcile `agents/worker.md:33,52` with swarming's loop (1.7) by adding the loop to the agent body or by making the swarm prompt the single source; keep `model=` per call only where `config.mjs` overrides apply, and only with aliases (1.5).
Test: spawn a Worker and a Reviewer, check `/tasks` (shows model and agent) and verify a Reviewer `Write` is refused.

**P1-B. Replace the dead `OMB_AGENT_ROLE` role detection with `agent_type` from the hook input (S-M).**
Why: 1.3. In `scripts/pre-tool-enforcer.mjs` derive role from `data.agent_type` (strip the `oh-my-beads:` prefix, as `subagent-tracker.mjs:38-44` already does). Keep only what native fields cannot express: path restrictions (Write only under `.oh-my-beads/` or `CONTEXT.md`) and the `mcp__beads-village__*` role deny lists. Update the 5 tests at `test/run-tests.mjs:516-539` to pass `agent_type`.
Depends on P1-A (otherwise `agent_type` is `general-purpose`).

**P1-C. Make frontmatter honest (S).**
- Remove `level:` from agents, move to `metadata:` on skills if tooling reads it (1.1).
- Switch `model:` to `opus` / `sonnet` / `haiku` to match `config.mjs` and `AGENTS.md` (1.4), or keep pins and fix the docs; choose one. Aliases follow the default model upgrades the docs list in model-config.md#version-history.
- Restrict `config.mjs`/`AGENTS.md:754` to aliases for the `Agent(model=...)` parameter (1.5).
- Add native tool limits that match the prose: `disallowedTools: Agent` on `worker`, `executor`, `reviewer`, `verifier`, `code-reviewer`, `security-reviewer`; for read-only roles prefer a `tools:` allowlist (e.g. `Read, Grep, Glob, Bash` plus the specific `mcp__beads-village__*` names they use), noting the Bash caveat in SUB#restrict-which-tools-a-subagent-can-use.

### P2: next release (robustness and cost)

**P2-A. Add `maxTurns` and `effort` per role (S).** Suggested starting points (tune with real runs): worker/executor `maxTurns` 60-100, reviewers 30-40, explorer 20-30; effort `high` for scout/architect/code-reviewer, `medium` for worker/executor/reviewer, `low` for explorer. Both fields are valid for plugin agents. `maxTurns` partial output can be resumed (SUB#resume-subagents), which also gives swarming a clean "worker ran out of turns" path.

**P2-B. Resume instead of re-spawn on review FAIL (S-M).** In `swarming/SKILL.md` Phase 4 and Master Phase 6: keep the agent ID from the Worker's completion notification and use `SendMessage` to it with the Reviewer feedback (SUB#resume-subagents). Fallback to re-spawn if the ID is gone. Keep beads_village `msg` for worker-to-worker and persisted status.

**P2-C. Handle background-by-default (S, plus a live test).** Verify what happens when Master spawns Scout/Architect/Reviewer without `run_in_background` on 2.1.323 with fork mode on: does the turn end and Stop hook fire? In `scripts/persistent-mode.cjs` read `background_tasks` / `session_crons` from the Stop input (hooks.md#stop-input) and allow stop (or no-op) while OMB-owned background work is in flight, instead of blocking with "continue the phase". Where Master truly needs the result in the same turn, document `CLAUDE_CODE_FORK_SUBAGENT=0` in setup/doctor (SUB#let-claude-wait-for-a-subagent); the plugin cannot set env vars for the user.

**P2-D. Enforce the Worker "release before stop" gate natively (M).** Add a `SubagentStop` hook matched on `^oh-my-beads:worker$` (anchor, because of the colon, hooks.md#subagentstart) that checks `reservations()` for the worker and returns `{"decision":"block","reason":"release() ..."}` (hooks.md#subagentstop). Use `SubagentStart` `additionalContext` to inject swarm context rather than embedding it in every prompt.

**P2-E. Manifest and MCP hygiene (S).**
- Drop or relocate `setup` and `prerequisites` (1.8); use `claude plugin validate` in CI; consider `dependencies`/`userConfig` for beads-village settings.
- `.mcp.json:7` change `${workspaceFolder}` to `${CLAUDE_PROJECT_DIR}` after confirming beads-village reads `BEADS_WORKING_DIR` (1.8).
- Resolve the tool-name issue (1.9): make `pre-tool-enforcer.mjs` match by suffix (`__claim`, `__reserve`, ...) so both `mcp__beads-village__*` and `mcp__plugin_oh-my-beads_beads-village__*` work, and add a `doctor` check that prints the actual names from `/mcp`.
- Add `engines: {"claude-code": ">=2.1.323"}` only if you accept that older builds reject the manifest (manifest-reference note).

**P2-F. Doctor/setup checks for new native switches (S).** Warn when: `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` (named subagents become teammates, 2a); `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` (ignores every `model` field, SUB#run-every-subagent-on-one-model); `worktree.bgIsolation` unset when the user dispatches OMB through `claude --bg` (sessions move into a worktree, VIEW#how-file-edits-are-isolated); background permission prompts. Plugin agents cannot set `permissionMode`, so ship recommended `permissions.allow` rules for the `mcp__beads-village__*` calls instead (SUB#permission-modes: ignored for plugin subagents; background subagents surface every prompt in the main session).

### P3: evaluate / later

**P3-A. Ship dynamic workflows for the one-shot fan-outs (L).** Start with the Phase 6.5 full review (3 agents + synthesis) and Phase 1 parallel Scouts as `workflows/*.js` in the plugin (`/oh-my-beads:full-review`). Use `schema` to return PASS/MINOR/FAIL JSON. Keep the Agent-based path behind a check for `disableWorkflows`. Prerequisite: confirm in a spike whether `agent()` can use the plugin's agents and `mcp__...beads-village` tools. Do not move Swarming or the HITL gates.

**P3-B. Optional worktree isolation for fully disjoint beads (M).** `isolation: worktree` on a `worker-isolated` variant, with a merge step in Phase 6 batch verification. Note the default base is the repository's default branch, not HEAD, unless `worktree.baseRef: "head"` (worktrees.md#isolate-subagents-with-worktrees). Do not enable for dependent beads.

**P3-C. Trial `memory: project` on reviewers and `omitClaudeMd: true` on Scout/Explorer/Verifier (S).** Native memory is per agent (`.claude/agent-memory/<name>/`); `omitClaudeMd` drops CLAUDE.md/AGENTS.md from the agent's start context (SUB#what-loads-at-startup shows all CLAUDE.md files and `AGENTS.md` load into every non-fork subagent otherwise). Measure token impact before committing; Workers likely need project rules.

**P3-D. Prune and describe.** The 12 plugin agents cost description tokens at every session (SUB: 15,000-token startup warning applies to non-built-in descriptions; OMB's are short, so no action needed now). Consider merging `executor` with `worker` once P1-A lands, and add `color:` per role for `/tasks` readability. `agents/master.md` says "8-step workflow" while skills say "7-phase": align wording.

**P3-E. Agent teams pilot, research/review only (M).** After GA or after the limits in TEAMS#limitations are lifted. Use `TaskCompleted`/`TeammateIdle` hooks as a model for OMB gate hooks.

---------------------------------------------------------------------------------------------------

## 4. Open items I could not verify from docs (each is a cheap live test)

1. Default `subagent_type` when omitted (inferred general-purpose, 1.2).
2. Whether plugin `agents/` entries can be used in the `Agent(oh-my-beads:scout, ...)` allowlist form for a main-thread `claude --agent oh-my-beads:master` run (SUB#restrict-which-subagents-can-be-spawned shows the syntax only with bare names). If it works, `master.md` can get `tools: Agent(oh-my-beads:scout, ...), Read, Write, Bash, ...` and become a real main-thread orchestrator; today `agents/master.md` is only a prompt carrier.
3. Workflow `agent()` access to plugin agent types and plugin MCP tools (2b).
4. beads-village behavior with literal `${workspaceFolder}` and the exact tool-name prefix in a clean project (1.8, 1.9).
5. Effect of background-by-default plus fork mode on Master's synchronous steps and the Stop hook (2, P2-C).
6. Features newer than 2.1.323 in the docs (e.g. `network` manifest field needs 2.1.328, bare `sonnet` alias fixes in 2.1.332). Nothing in sections 1-3 requires a build newer than 2.1.323 except those noted.

## 5. Source index (pages read in full or in the relevant sections)
- SUB (all 1,510 lines, frontmatter, tools, permissions, hooks, background, nesting, resume, fork)
- TEAMS (when to use, compare, architecture, subagent definitions, permissions, limitations, file conflicts, troubleshooting)
- WF (when to use, bundled, save/plugin, script shape, behavior and limits, turn off)
- PAR (full), VIEW (dispatch, file-edit isolation, settings/plugins/MCP, limitations), ROUT (intro and trigger model), SCHED (compare table, headings)
- Supporting pages fetched for cross-checks: tools-reference, hooks, skills, plugins/components, plugins/manifest-reference, mcp, model-config, worktrees, goal
