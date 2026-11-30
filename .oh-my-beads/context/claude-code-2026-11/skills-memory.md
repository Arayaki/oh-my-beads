# Claude Code skills / memory / features vs Oh-My-Beads (OMB)

Researched 2026-11-29. Installed Claude Code 2.1.323; newest changelog entry is 2.1.332 (2026-11-25).
OMB repo: /home/nhatsang/Working/Code/OhMyBeads (plugin version 1.3.0, last commit 2026-04-04 content). No project file was edited.
Raw doc copies: $KIROCREW_SCRATCH/cc-research/docs/*.md. Changelog extraction: $KIROCREW_SCRATCH/cc-research/sel3.txt.

Ground truth check: `claude plugin validate /home/nhatsang/Working/Code/OhMyBeads` (read-only, run with 2.1.323) reported:
- `plugin.json → setup: Unknown field 'setup'. Claude Code ignores it at load time.`
- `plugin.json → prerequisites: Unknown field 'prerequisites'. Claude Code ignores it at load time.`
- `CLAUDE.md at the plugin root is not loaded as project context. To ship context with your plugin, use a skill (skills/<name>/SKILL.md) instead.`
- marketplace.json: no description; no plugin icon (advice only); README has no marketplace install line.

---------------------------------------------------------------------------
## 1. Invalid / outdated skill frontmatter and conventions

Valid SKILL.md fields per https://code.claude.com/docs/en/skills.md#frontmatter-reference: `name, description, when_to_use, argument-hint, arguments, disable-model-invocation, user-invocable, allowed-tools, disallowed-tools, model, effort, context, agent, background, hooks, paths, shell, metadata, license, compatibility`.
Doc quote: "A field name must match the table exactly, hyphens included: Claude Code ignores a field it doesn't recognize without reporting an error."

| # | Where | Finding | Doc evidence |
|---|-------|---------|--------------|
| 1.1 | `level:` in all 20 skills: /home/nhatsang/Working/Code/OhMyBeads/skills/{architect:8, cancel:7, compounding:11, debugging:9, doctor:6, external-context:7, fast-scout:6, learner:7, master:7, mr-fast:11, prompt-leverage:10, reviewer:10, scout:7, setup:4, statusline:4, swarming:10, update-plugin:6, using-oh-my-beads:7, validating:8, worker:7}/SKILL.md | `level` is not a field. Silently ignored. No script reads it (grep of scripts/ and test/ found no use). Dead metadata. Fix: delete, or move under `metadata: {level: 3}` (free-form map Claude Code ignores). | skills.md frontmatter table, `metadata` row: "Free-form YAML map for your own key-value data ... Claude Code doesn't act on its contents." |
| 1.2 | `trigger: "setup omb\|..."` in skills/setup/SKILL.md:6, skills/statusline/SKILL.md:6, skills/update-plugin/SKILL.md:8 | `trigger` is not a field and does nothing. The real routing is scripts/keyword-detector.mjs. Putting phrases in `when_to_use` (or `description`) is what actually helps Claude match them. | skills.md: `when_to_use` "Additional context for when Claude should invoke the skill, such as trigger phrases or example requests"; same page, 1,536-char cap on description+when_to_use. |
| 1.3 | Same `level:` in agents/*.md (12 files, line ~6-8) | Not an agent field. Valid agent fields: name, description, tools, disallowedTools, model, permissionMode, maxTurns, skills, mcpServers, hooks, memory, background, effort, isolation, color, initialPrompt (+ omitClaudeMd 2.1.271, autoCompactWindow 2.1.296). `claude --debug` now names unrecognized agent fields (2.1.296). | https://code.claude.com/docs/en/sub-agents.md (frontmatter table); changelog 2.1.296. |
| 1.4 | skills/compounding/SKILL.md:7 `YYYYMMDD-<slug>.md` in `description:` | `<` and `>` in description render as `&lt;slug&gt;` in the listing. | skills.md "Angle brackets in a skill description show as `&lt;` and `&gt;`": use square brackets. |
| 1.5 | skills/mr-fast/SKILL.md description (lines 3-10, 482 chars) contains an internal maintenance "NOTE: keyword-detector now routes ..." | Description is the text Claude uses to decide when to load the skill and counts toward the listing budget (1% of context window). Maintenance notes belong in the body. Not invalid, just wasteful. | skills.md: "Put the key use case first ... truncated at 1,536 characters". |
| 1.6 | Body length: skills/master/SKILL.md 599 lines, validating 547, setup 536, compounding 476 | Docs recommend under 500 lines and move detail to supporting files. After compaction only the first 5,000 tokens of each invoked skill are re-attached (25,000 total), so the tail of a 600-line orchestrator skill is lost. Put the HARD-GATEs at the top. | skills.md "Keep `SKILL.md` under 500 lines"; "Skill content lifecycle": "keeping the first 5,000 tokens of each. Re-attached skills share a combined budget of 25,000 tokens." Also context-window.md "What survives compaction". |
| 1.7 | skills/setup, statusline, update-plugin: `model: claude-sonnet-4-6` | Valid. But per 2.1.330 a skill `model` setting applies only to `/name` runs and `context: fork`; Claude-invoked runs keep the session model. Behavior note only. | skills.md `model` row; changelog 2.1.330. |
| 1.8 | No skill uses `disable-model-invocation`, `user-invocable`, `argument-hint`, `allowed-tools`, `disallowed-tools`, `effort`, `context`, `paths`, `hooks` | Not invalid, but unused. Candidates in section 4. | skills.md table. |
| 1.9 | /home/nhatsang/Working/Code/OhMyBeads/.claude-plugin/plugin.json:35 `"setup"`, :37 `"prerequisites"` | Unknown top-level keys, stripped (validator warns). The `setup` skill is not auto-run by this key. `prerequisites.node` could become `engines`. | https://code.claude.com/docs/en/plugins-reference.md "Unrecognized fields": "An unrecognized top-level key is stripped"; `engines` row (needs 2.1.323+). |
| 1.10 | /home/nhatsang/Working/Code/OhMyBeads/skills/statusline/SKILL.md:95-102 phase table | Stale and internally inconsistent: skill lists `phase_3_persistence`, `phase_4_decomposition` ... `phase_8_summary`, while scripts/statusline.mjs PHASE_DISPLAY (L~38-60) uses `phase_3_decomposition`, `phase_4_validation`, `phase_5_execution`, `phase_6_review`, `phase_6_5_full_review`, `phase_7_summary`. Header says "22 phases". Doc drift in the project itself. | Local files. |
| 1.11 | skills/statusline/SKILL.md:122,125 and skills/setup/SKILL.md:205,378 hard-code `~/.claude/plugins/oh-my-beads/scripts/statusline.mjs` and write that absolute path into settings.json | Marketplace plugins are cached per version; the path changes on update, so the saved `statusLine.command` goes stale. | https://code.claude.com/docs/en/plugins_components.md: "`${CLAUDE_PLUGIN_ROOT}` ... Each version has its own cache directory, so the path changes when the plugin updates." |
| 1.12 | CLAUDE.md (492 lines, 29 KB) and AGENTS.md (905 lines, 46 KB) are near copies | With both present Claude reads only CLAUDE.md ("An AGENTS.md and a CLAUDE.md ... Claude reads your CLAUDE.md files only"). AGENTS.md is then dead for Claude Code (still useful for other tools). Both far exceed the 200-line target. Plugin-root CLAUDE.md is not loaded for plugin users (validator message above), so it only serves developers of the repo. Fix: make CLAUDE.md a short file with `@AGENTS.md` import plus Claude-only notes, or split with `.claude/rules/`. | https://code.claude.com/docs/en/memory.md#agents-md; "Size: target under 200 lines per CLAUDE.md file". |

Checked and OK: every skill has `name` matching its directory (valid), all descriptions are under 1,536 chars (max 531), no invalid name characters, hooks.json uses `${CLAUDE_PLUGIN_ROOT}` quoted correctly, agents use only `name/description/model/disallowedTools` (+ `level`), no `permissionMode`/`hooks` in plugin agents (those are ignored for plugin subagents per sub-agents.md).

---------------------------------------------------------------------------
## 2. Native features that overlap OMB custom systems (verdicts)

| OMB system | Native feature (doc) | Overlap | Verdict |
|------------|----------------------|---------|---------|
| scripts/project-memory.mjs `detectProjectEnv` (tech stack, build cmds), hot paths, 650-char summary injected every SessionStart | Claude reads the repo itself; `/doctor` "proposes trimming checked-in CLAUDE.md files by cutting content Claude could derive from the codebase" (2.1.206). Auto memory `MEMORY.md` (first 200 lines/25 KB loaded each session) https://code.claude.com/docs/en/memory.md#auto-memory | High for tech-stack and hot paths; Claude can derive both on demand. | **Replace** (drop env detection and hotPaths; costs tokens every session, adds a PostToolUse write per Read/Edit). |
| project-memory `userDirectives` ("always use X") via keyword-detector, `customNotes` | CLAUDE.md / `.claude/rules/` (explicit) and auto memory (Claude saves corrections itself); `/memory` UI; memory files get ISO `modified` timestamp (2.1.214) | High. | **Replace** with native auto memory + `#`-style CLAUDE.md edits. Keep only OMB workflow-specific state (session.json, beads state), which has no native equivalent. |
| `<remember>` / `<remember priority>` tags -> history/working-memory.md, notepad priority context (post-tool-verifier.mjs:217-262) | No tag mechanism. Auto memory is written by Claude with file tools. Post-compact context via SessionStart `compact` matcher (context-window.md "What survives compaction"). | Partial. | **Keep** (workflow-scoped, survives compaction by design), but prefer re-injection through SessionStart matcher `compact` and stay under skill/CLAUDE.md caps. |
| scripts/skill-injector.mjs (UserPromptSubmit; reads `.oh-my-beads/skills/` and `~/.oh-my-beads/skills/`; trigger regex; max 3; negative feedback) + skills/learner (writes custom format with `triggers:[]`, `source`, `tags`) | Native skills: `.claude/skills/<name>/SKILL.md` (project) and `~/.claude/skills/` (personal), model-matched via `description`/`when_to_use`, `paths:` globs to activate on file match, live change detection, `/skills`, `/skill-doctor` (2.1.252/2.1.261), `skillOverrides`. SessionStart hook may return `reloadSkills: true` (2.1.152). https://code.claude.com/docs/en/skills.md | High. Native does the discovery and injection; OMB's regex-trigger layer duplicates it and injects raw text through a hook on every prompt. | **Adopt native, keep a thin shim.** Make learner write standard `SKILL.md` (frontmatter: `name`, `description` with exact error strings, `paths`, optional `metadata`) into `.claude/skills/learned-<slug>/`. Retire skill-injector.mjs or reduce it to the negative-feedback suppression (no native equivalent; implement by `skillOverrides: "off"` or by deleting the skill). Native does not do error-string regex matching, so if exact-error triggering matters, put the error text in `description`. |
| persistent-mode.cjs / context-guard-stop.mjs (Stop hooks that block stop while workflow active) | `/goal` (2.1.139): "Claude keeps working across turns until the condition is met"; `/loop`; skill `hooks:` frontmatter; Stop-hook/goal interplay fixed in 2.1.328. https://code.claude.com/docs/en/commands.md | Partial. OMB gates on beads/phase state, `/goal` uses an evaluator. | **Keep** (state-machine based), document coexistence. No change required. |
| scripts/statusline.mjs HUD | Native `statusLine` command with richer stdin: `effort.level`, `thinking.enabled`, `rate_limits.*`, `prompt_cache`, `workspace.git_worktree`, `worktree.*`, `pr.*`; `refreshInterval`, `padding`, `COLUMNS`/`LINES` env. https://code.claude.com/docs/en/statusline.md | OMB uses the native hook already, only `context_window.used_percentage`, `cwd`. | **Keep, extend** (see P2). |
| skills/doctor | Built-in `/doctor` skill (checks installation, settings, extensions, CLAUDE.md) and `/status` listing broken agent/skill files (2.1.327); `claude plugin validate`. | Name clash: bare `/doctor` is the built-in; OMB's is `/oh-my-beads:doctor`. Different scope (beads_village, locks, session). | **Keep**, but add a step that runs `claude plugin validate` and points to `/doctor`. |
| skills/statusline | Built-in `/statusline` command. | Name clash on bare name only. | **Keep.** |
| skills/debugging, reviewer, mr-fast | Bundled `/debug`, `/code-review` (alias `/review`), `/simplify`, `/batch`, `/verify`. https://code.claude.com/docs/en/commands.md | Different purpose (beads-aware, multi-agent). | **Keep.** Note: `/batch` also decomposes into 5-30 background units; OMB swarming is differentiated by beads locks. |
| skills/update-plugin, setup | `claude plugin update`, `/plugin`, `/reload-plugins`; plugin `userConfig` and `claude plugin configure` (2.1.285); `engines` (2.1.323); `dependencies`/`optionalDependencies` (2.1.331). | Setup wizard partially replaceable by `userConfig` prompts + `dependencies`. | **Keep** wizard (installs beads-village binary); **adopt** `engines`. |
| Subagent model config via ~/.oh-my-beads/config.json `models.*` | Agent frontmatter `model`, `effort`; Agent tool `effort` param (2.1.292); `/model` | OMB's override layer is custom; native has `model: inherit` etc. | **Keep.** |
| agents (no memory) | Subagent `memory: user\|project\|local` frontmatter = persistent per-agent memory dir https://code.claude.com/docs/en/sub-agents.md#enable-persistent-memory. Main-conversation auto memory is not loaded into subagents (memory.md "How it works"). | New capability. | **Adopt (optional)** for scout/architect/reviewer instead of reading critical-patterns.md by hand. |
| skills/compounding + .oh-my-beads/history/learnings | None native (auto memory is flat notes). | None. | **Keep.** |

---------------------------------------------------------------------------
## 3. Relevant changelog items, April -> Nov 2026
Source: https://code.claude.com/docs/en/changelog.md (parsed locally; items below are Added/Changed lines I read, versions as printed). Installed = 2.1.323; items marked (>323) need an upgrade.

Plugins / manifest
- 2.1.94: plugin skills via `"skills": ["./"]` use frontmatter `name`; plugin skill YAML-frontmatter hooks no longer silently ignored; `keep-coding-instructions` for plugin output styles.
- 2.1.98: `/reload-plugins` picks up plugin skills without restart. 2.1.105: top-level `monitors` manifest key (background monitors armed at session start or on skill invoke).
- 2.1.110/2.1.154: plugin dependencies honored; `defaultEnabled: false`. 2.1.120: validator accepts `$schema`, `version`, `description` in marketplace.json.
- 2.1.136: `skills` entry in plugin.json no longer hides default `skills/`. 2.1.140: warns when a default folder is ignored because plugin.json sets the matching key.
- 2.1.142/2.1.221: root-level SKILL.md and `"."` skills path supported.
- 2.1.233: `claude plugin validate` checks bare `.claude/skills` frontmatter. 2.1.281: validate checks MCP entries, `${user_config.*}`, and warns on unquoted `${CLAUDE_PLUGIN_ROOT}` in shell-form hooks.
- 2.1.283-2.1.285: validate checks `outputStyles/themes/monitors/lspServers` paths; `claude plugin configure`; `plugin install --config`.
- 2.1.286: plugin installs refuse npm git/folder sources. 2.1.268: `/plugin` changes apply on menu close.
- 2.1.323: `engines["claude-code"]` in plugin.json (plugins outside the range are not installed/loaded); `unsetOptionCount`; `subagentStatusLine` setting removed.
- 2.1.325: MCP bundles unpack under the plugins dir. 2.1.326: malformed display fields in plugin.json (`author`, `homepage`) are ignored with a note instead of refusing the plugin.
- 2.1.331 (>323): `optionalDependencies` in manifests.

Skills
- 2.1.105: skill listing description cap raised 250 -> 1,536 chars. 2.1.178: truncation warning shows count; 2.1.144 moved to `/doctor`.
- 2.1.111/2.1.121: `/skills` sort by tokens, type-to-filter. 2.1.252-2.1.261: `/skill-doctor`.
- 2.1.152: `disallowed-tools` in skill frontmatter; SessionStart hook may return `reloadSkills: true`.
- 2.1.186: kebab/snake/camel keys accepted for `display-name`, `default-enabled`, `fallback`, `metadata.*`; malformed frontmatter loads body with empty metadata.
- 2.1.216/2.1.246: plugin-prefixed `name` fixes (no doubled prefix from 2.1.246). 2.1.218: boolean aliases yes/no/on/off/1/0; `context: fork` skills now run in background by default (`background: false` to opt out).
- 2.1.222: refusal message for `disable-model-invocation` skills tells Claude to ask the user to run it.
- 2.1.259/2.1.267: frontmatter `model:` and `effort:` fixes (previously ignored in some cases). 2.1.330: skill `model` limited to `/name` and fork runs.
- 2.1.290: skill found by SKILL.md `name` when folder name differs. 2.1.295: subagents preload at most 32 skills.
- 2.1.299: `UserPromptSubmit` hooks now run before a skill/command expands (a blocking hook also stops embedded shell commands); a skill's own frontmatter UserPromptSubmit hook first fires on the next prompt.
- 2.1.304: context-window.md says skill descriptions are re-injected after compaction (2.1.304+). Also skills under "plugin-only hooks" policy lose `allowed-tools` if hooks are blocked.
- 2.1.325: `/loop` and scheduled tasks ask before running a skill that declares `allowed-tools` or hooks.
- 2.1.332 (>323): skills from MCP servers (beta, shown `server:skill`); `PreSkillShellCommand` hook event.

Memory / instructions
- 2.1.186, 2.1.210, 2.1.211, 2.1.268: MEMORY.md over-limit is now an explicit error; reminder to compact the index; warning says how many lines were cut. Limit: 200 lines or 25 KB.
- 2.1.214: ISO `modified` timestamp in memory frontmatter. 2.1.284: invisible characters and fake Claude Code markup neutralized in MEMORY.md and recalled notes. 2.1.311: stale MEMORY.md/CLAUDE.md after auto-compact fixed.
- 2.1.206: `/doctor` proposes trimming derivable CLAUDE.md content.
- 2.1.277: AGENTS.md read when no CLAUDE.md exists; 2.1.285 plugin id `cc-plugin-agents-md@builtin`; 2.1.290 subdirectory AGENTS.md fixes.
- 2.1.309: per-file size cap (40,000 chars on 200K window) for subdirectory CLAUDE.md and path-scoped rules (memory.md "Claude ignores the end of my subdirectory CLAUDE.md").
- 2.1.271: `omitClaudeMd` agent frontmatter (subagents without CLAUDE.md). 2.1.296: `autoCompactWindow` agent frontmatter.

Hooks / agents
- 2.1.94: `hookSpecificOutput.sessionTitle`. 2.1.97: prompt-type Stop/SubagentStop fixes. 2.1.101: unknown hook event name no longer invalidates settings.json.
- 2.1.116/2.1.117: agent frontmatter `hooks` and `mcpServers` work for `--agent` main-thread agents. 2.1.119: `-p` honors agent `tools`/`disallowedTools`.
- 2.1.142: prompt/agent-type hooks on SessionStart/Setup/SubagentStart error (use command type; OMB uses command type, OK).
- 2.1.152: `MessageDisplay` hook event. 2.1.199: SessionStart/Setup/SubagentStart stderr shown on exit 2. 2.1.251: `PreModelSwitch`/`PostModelSwitch`.
- 2.1.265: preloaded skills/SubagentStart context kept in prompt prefix (cache reuse). 2.1.275/2.1.311: SubagentStop matcher/duplicate-run fixes.
- 2.1.292: Agent tool `effort` param. 2.1.289/2.1.288: plugin-defined agent spawned by name runs with its own prompt/tools/effort.
- 2.1.323: PreCompact, PostCompact and post-compact SessionStart hooks now receive `agent_id`/`agent_type` for subagent compaction. 2.1.329: Stop/SubagentStop `background_tasks` lists monitors as `monitor`.

Status line
- 2.1.97: `refreshInterval`; `workspace.git_worktree`. 2.1.119: `effort.level`, `thinking.enabled`. 2.1.132: `context_window` token counts fixed to current usage. 2.1.145: GitHub repo/PR in stdin.
- 2.1.153: `COLUMNS`/`LINES` env. 2.1.234: GitLab MR badge. 2.1.251: `prompt_cache`, `rate_limits.spend_limit`. 2.1.260: cache-miss cause.
- 2.1.141/2.1.323: multi-row status line fixes. 2.1.326: width/folder refresh fixes. 2.1.327: `/statusline` writes to `CLAUDE_CONFIG_DIR`.
- 2.1.329: "a status line script that prints without end freezing the prompt and using gigabytes of memory" fixed.
- 2.1.323: `subagentStatusLine` setting removed. (2.1.293/2.1.214 had added `agentType`/effort to its payload; irrelevant now.)

MCP
- 2.1.281: `claude plugin validate` MCP checks. 2.1.290: `allowedMcpServers` rules cover plugin/agent servers. 2.1.304: `alwaysLoad: true` for plugin MCP. 2.1.319: `/context` condenses on-demand MCP tools. 2.1.330: `/mcp` shows "Plugin MCPs".

Other relevant
- 2.1.139 `/goal`; 2.1.169 `--safe-mode`; 2.1.222 worktree isolation hardened; 2.1.269 `/output-style`; 2.1.224 cross-session `SendMessage`/`ListAgents`; 2.1.178 agent teams: TeamCreate/TeamDelete removed.

---------------------------------------------------------------------------
## 4. Ranked changes

### P1 (fix now; low risk, real defects)
1. Remove unknown `setup` and `prerequisites` from /home/nhatsang/Working/Code/OhMyBeads/.claude-plugin/plugin.json:35,37 (validator warns; keys are stripped). Replace `prerequisites.node` with `"engines": {"claude-code": ">=2.1.323"}` only if you accept dropping support below 2.1.323 (older versions <=2.1.75 reject `engines`). Run `claude plugin validate . --strict` in CI/test.
2. Drop dead `level:` (20 skills, 12 agents) and `trigger:` (3 skills); move trigger phrases into `when_to_use` and, if you want to keep `level`, into `metadata`.
3. Fix the statusline setup path. skills/statusline/SKILL.md:122-147 and skills/setup/SKILL.md:205,378 write a versioned-cache path into settings.json that breaks on plugin update. Copy statusline.mjs (and its tiny deps) to a stable location (e.g. `~/.claude/omb/statusline.mjs`, or `${CLAUDE_PLUGIN_DATA}` at setup time), or have update-plugin re-run the statusline step. 
4. Reconcile phase table in skills/statusline/SKILL.md:95-102 with scripts/statusline.mjs PHASE_DISPLAY.
5. Replace `<slug>` in skills/compounding/SKILL.md description with `[slug]`.

### P2 (adopt native features; moderate effort)
1. CLAUDE.md/AGENTS.md: Claude reads only CLAUDE.md when both exist. Make CLAUDE.md a short file (`@AGENTS.md` + Claude-only notes) or split to `.claude/rules/` with `paths:`; both files are 492/905 lines vs the 200-line target. Optionally ship plugin-user guidance as the `using-oh-my-beads` skill (validator says plugin-root CLAUDE.md is not loaded).
2. Learner/skill-injector: write native skills (`.claude/skills/learned-<slug>/SKILL.md`, `description` carrying exact error text, optional `paths:`). Retire or slim skill-injector.mjs (removes a UserPromptSubmit hook that runs on every prompt). Keep the negative-feedback suppression only if still wanted.
3. project-memory: remove tech-stack detection and hot-path tracking (and the PostToolUse write on every Read/Edit); route directives/notes to CLAUDE.md or auto memory. Keep working-memory/priority `<remember>` for workflow state and re-inject on SessionStart `compact`.
4. Statusline script: add `refreshInterval` (docs: needed when "background subagents change ... while the main session is idle", exactly the swarming case), read `workspace.current_dir`/`effort.level`/`rate_limits.five_hour.used_percentage`/`workspace.git_worktree`, honor `COLUMNS`, always end output with a newline and exit 0 (2.1.329 freeze fix), and have setup write `padding`/`refreshInterval`. Do not assume a 200K window when coloring thresholds (docs list 1M windows).
5. `disable-model-invocation: true` for user-only utility skills: cancel, doctor, setup, statusline, update-plugin (and optionally learner). Caveat from docs: this also blocks preloading into subagents and Claude-initiated invocation, so do NOT set it on skills Master/other agents invoke (scout, architect, worker, reviewer, validating, swarming, compounding, debugging).
6. Move `master`, `validating`, `setup` bodies under 500 lines (extract references to files in the skill dir); put HARD-GATEs first because compaction keeps only the first 5,000 tokens per skill.
7. Add marketplace.json `description` (validator warning) and an install line to README (`/plugin install oh-my-beads --marketplace Arayaki/oh-my-beads`, works on 2.1.275+).

### P3 (optional / polish)
1. Add `argument-hint` and `$ARGUMENTS` to skills that take input (e.g. `/oh-my-beads:master [task]`).
2. Use `context: fork` + `agent:` + `effort:` frontmatter for read-only analysis skills (fast-scout, external-context) instead of spawning through the Agent tool; note 2.1.218 makes forks background by default (set `background: false` when the result is needed in-turn).
3. Subagent `memory: project` on scout/architect/reviewer; `omitClaudeMd: true` on explorer/verifier/executor to save context; `maxTurns` for turbo executor; `color`.
4. Skill `paths:` globs for file-type specific skills (none of OMB's are file-specific, low value).
5. Plugin `userConfig` + `claude plugin configure` to hold `models.*` overrides instead of ~/.oh-my-beads/config.json; `${CLAUDE_PLUGIN_DATA}` for durable per-plugin state (survives updates).
6. Plugin `monitors` (2.1.105) for beads/lock health instead of polling hooks; `PreSkillShellCommand`, `PostCompact` hook events for guardrails (compaction handoff currently uses PreCompact + SessionStart).
7. Add an icon (validator advice).
8. Upgrade installed Claude Code 2.1.323 -> 2.1.332 only if wanting MCP skills / `PreSkillShellCommand`; nothing in OMB requires it.

Not verified (no source read): runtime behavior of OMB hooks under 2.1.332; whether `/doctor` listing-cost estimate flags OMB skills; contents of hooks.md semantics beyond event-name existence (SessionStart, PreCompact, PostCompact, InstructionsLoaded, Setup, PreSkillShellCommand, UserPromptSubmit, Stop, SubagentStart, TaskCreated, FileChanged exist as sections in https://code.claude.com/docs/en/hooks.md).
