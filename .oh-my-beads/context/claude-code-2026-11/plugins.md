# Claude Code plugin system vs Oh-My-Beads (OMB)

Research date: 2026-11-29. OMB repo: `/home/nhatsang/Working/Code/OhMyBeads` (plugin v1.3.0, last plugin-file change Apr 2026). Installed Claude Code: 2.1.323. No project file was edited.

All doc URLs below are under `https://code.claude.com/docs/en/`. Short form used in tables: `M` = `plugins/manifest-reference.md`, `L` = `plugins/loading.md`, `C` = `plugins/components.md`, `MR` = `plugins/marketplace-reference.md`.

## 0. Method and fetch status

All 13 requested pages fetched with HTTP 200 (no failures). Raw copies are in `/home/nhatsang/.kiro/crew/scratch/0f4599ab/cc-research/docs/`.

| Page | Read how |
|---|---|
| manifest-reference, loading, components, dependencies, marketplace-reference (to line 260, then validation table), create-marketplace, publish, cli-hints | Read in full or nearly in full |
| plugin-evals (first ~140 lines plus targeted greps), measure, mods/overview, mods/reference (Files, hook function, Subagents sections), security | Partly read. Enough for the claims made below, not exhaustive |

Extra pages fetched only to corroborate a claim (grep, not full reads): `plugins/cli-reference.md`, `plugins/create.md`, `plugins/troubleshooting.md`, `mcp.md`, `hooks.md`, `statusline.md`, `skills.md`, `settings-reference.md`, `plugins/install.md`.

Local evidence, run this session against the OMB checkout (read-only commands):

- `claude plugin validate /home/nhatsang/Working/Code/OhMyBeads` → "Validation passed with warnings" (5 warnings, listed in 1.1, 1.8, 1.10).
- `claude plugin validate --strict .claude-plugin/marketplace.json` → "Validation failed (--strict treats warnings as errors)".
- `claude --plugin-dir <OMB> plugin details oh-my-beads` → 20 skills, **Agents (0)**, 10 hooks, 1 MCP server, always-on cost ~1,531 tokens (see 1.9).

Not verified: runtime behaviour of agents and of duplicate hooks. `claude -p` failed with an expired login, so I could not run a model call.

---

## 1. Breaking, deprecated, or wrong things OMB does today

Ordered by impact. Nothing here is a hard load failure on 2.1.323; the plugin loads. Items 1.2 to 1.6 are functional problems.

### 1.1 `plugin.json` has two keys Claude Code does not know

- Where: `.claude-plugin/plugin.json:35` (`"setup": "./skills/setup/SKILL.md"`) and `:37-43` (`"prerequisites": {...}`).
- Doc: "An unrecognized top-level key is stripped, and ... `claude plugin validate` reports each unrecognized top-level field as a warning" (M#unrecognized-fields). The Fields table (M#fields) lists no `setup` or `prerequisites` key.
- URL: https://code.claude.com/docs/en/plugins/manifest-reference.md#unrecognized-fields
- Local proof: validator prints `setup: Unknown field 'setup'. Claude Code ignores it at load time.` and the same for `prerequisites`.
- Effect: the setup skill is never auto-launched from the manifest, and the Node and beads-village prerequisites are never enforced. `claude plugin validate --strict` (the CI form recommended in https://code.claude.com/docs/en/plugins/publish.md#prepare-your-plugin-for-release) fails.

### 1.2 Setup wizard copies the plugin's hooks into `.claude/settings.json`

- Where: `skills/setup/SKILL.md:95-115` (A3 checks `.claude/settings.json` for the 10 hook scripts) and `:320-340` (B3 merges `hooks/hooks.json` into `.claude/settings.json`).
- Doc: "A plugin's hooks don't wait for one of the plugin's skills or commands to be used. Claude Code registers them when a session loads the plugin" and "Hooks in `hooks/hooks.json` and in the `hooks` manifest key both load." https://code.claude.com/docs/en/plugins/components.md#hooks
- Doc: `${CLAUDE_PLUGIN_ROOT}` is "the plugin's installation directory, for scripts bundled with a plugin" (https://code.claude.com/docs/en/hooks.md, "Reference scripts by path"). It is documented for plugin components, not for user settings files.
- Effect: for a normal marketplace install, A3 can never find the hooks in settings, so it always reports MISSING and B3 offers to add them. Accepting registers each hook twice (once from the plugin, once from settings). I found no dedup rule in hooks.md; it says only "its matching hooks run in parallel" (https://code.claude.com/docs/en/hooks.md#hook-events). The double-run is therefore inferred, not tested.
- The same section tells the user to restart for hook changes; with plugin hooks that is `/reload-plugins` (https://code.claude.com/docs/en/plugins/cli-reference.md#reload-plugins).

### 1.3 `${workspaceFolder}` is not a Claude Code variable

- Where: `.mcp.json:7` and `skills/setup/SKILL.md:303`.
- Doc: `.mcp.json` supports `${VAR}` and `${VAR:-default}` expansion of environment variables; "If a referenced environment variable isn't set and has no default value, the config still loads ... and uses the unexpanded `${VAR}` text as-is." https://code.claude.com/docs/en/mcp.md#environment-variable-expansion-in-mcp-json
- Doc: for a plugin-provided server, `${CLAUDE_PROJECT_DIR}` is substituted "directly and don't need the default" (https://code.claude.com/docs/en/mcp.md#option-3-add-a-local-stdio-server). Substitution also applies to plugin stdio `command`, `args`, `env` (https://code.claude.com/docs/en/plugins/manifest-reference.md#environment-variables).
- Effect: unless the shell happens to export `workspaceFolder`, beads-village receives the literal string `${workspaceFolder}` as `BEADS_WORKING_DIR`. Claude Code also sets `CLAUDE_PROJECT_DIR` in the server's own environment, so the server can fall back to that.
- Fix: `"BEADS_WORKING_DIR": "${CLAUDE_PROJECT_DIR}"`.

### 1.4 Plugin MCP tool names do not match what OMB code and prompts expect

- Where: `scripts/pre-tool-enforcer.mjs:36` (`const BV = (name) => \`mcp__beads-village__${name}\``), `scripts/post-tool-use-failure.mjs:42`, and 181 occurrences of `mcp__beads-village__` across 25 files in `agents/`, `skills/`, `scripts/`, `test/`.
- Doc: a plugin server appears as `plugin:<plugin>:<server>`, and its tools are named `mcp__plugin_<plugin>_<server>__<tool>`. For OMB that is `mcp__plugin_oh-my-beads_beads-village__<tool>`. "A matcher on the server name alone never fires." https://code.claude.com/docs/en/plugins/components.md#mcp-servers
- Effect: the plugin's own `.mcp.json` server is never the one OMB's role restrictions (`BV("reserve")`, `BV("claim")`, `BV("done")` deny lists) or agent prompts refer to. OMB only works today because `setup` B2 (`skills/setup/SKILL.md:286-318`) also writes a second, project-level `beads-village` server. Result: two declarations of the same server (plugin-scoped and project-scoped) and role restrictions that would silently not apply to the plugin-scoped tool names.
- Inference: running both may start two beads-village processes against the same working dir. I did not test this.

### 1.5 `update-plugin` hand-edits Claude Code's install records

- Where: `skills/update-plugin/SKILL.md:57-83` (reads `installed_plugins.json`, `known_marketplaces.json`), `:96-114` (git fetch on `origin main` in the marketplace clone), `:134-166` (pulls, `cp -r` into `~/.claude/plugins/cache/...`, then edits `installed_plugins.json` `version`, `installPath`, `gitCommitSha`), `:84` (`/install oh-my-beads from github:Arayaki/oh-my-beads`), `:222-230` (rollback by editing `installPath`).
- Doc: Claude Code owns those files and rebuilds or sets aside ones it cannot read (https://code.claude.com/docs/en/plugins/loading.md#find-plugins-on-disk, row `installed_plugins.set-aside...`). The supported path is `claude plugin update <plugin>`: "The new version loads in your next session, or after you run `/reload-plugins`" (https://code.claude.com/docs/en/plugins/cli-reference.md#plugin-update).
- Doc: the cache version comes from `plugin.json` `version` first, then the entry `version`, then the commit SHA; "a manifest that pins `"version": "1.0.0"` keeps every user on the cached copy until its author changes the string" (https://code.claude.com/docs/en/plugins/loading.md#how-claude-code-computes-the-version). OMB pins `1.3.0` in both files, but the skill decides "update available" from `git log HEAD..origin/main`. A commit without a version bump shows as an update in the skill while `claude plugin update` reports "already at the latest version".
- Doc: there is no `/install` command. Install is `claude plugin install <name>@<marketplace>` or `/plugin install <name> --marketplace <owner/repo>` (v2.1.275+) (https://code.claude.com/docs/en/plugins/publish.md#tell-users-how-to-install).
- Effect: the skill duplicates, and can fight with, Claude Code's own updater. `git fetch origin main` hardcodes the branch. A marketplace added from a local path or with a different default branch breaks it.

### 1.6 Statusline setup hard-codes a path that moves on every update

- Where: `skills/setup/SKILL.md:195-215` (A11), `:353-385` (B5), `skills/statusline/SKILL.md:121-150`. Examples use `/home/user/.claude/plugins/oh-my-beads/scripts/statusline.mjs`.
- Doc: installed marketplace plugins live at `cache/<marketplace>/<plugin>/<version>/`, and "Because `${CLAUDE_PLUGIN_ROOT}` points at a version directory, a plugin's root path changes with every version. Keep a plugin's durable files in `${CLAUDE_PLUGIN_DATA}` instead." Old version directories are deleted 14 days after an update. https://code.claude.com/docs/en/plugins/loading.md#find-plugins-on-disk and #cleanup-of-previous-versions
- Effect: `~/.claude/plugins/oh-my-beads/` is not a real install location for a marketplace install. An absolute path written into `~/.claude/settings.json` breaks after the next update plus cleanup.
- Constraint: I found no plugin-level `statusLine` component (not in the M#fields table or the C layout table). `statusLine` stays a user-settings entry (https://code.claude.com/docs/en/statusline.md#manually-configure-a-status-line). The fix is a stable target path (see P1-5).

### 1.7 README "Local Development" is wrong

- Where: `README.md:112-116` ("Claude Code auto-discovers `.claude-plugin/plugin.json` in the working directory").
- Doc: "Claude Code doesn't scan a project's `.claude/plugins/` directory"; local loading is `--plugin-dir`, `CLAUDE_CODE_PLUGIN_DIRS`, or a plugin saved under `.claude/skills/`. https://code.claude.com/docs/en/plugins/loading.md#plugins-shared-through-a-repository and #find-where-a-plugin-came-from
- Also: a `--plugin-dir` plugin silently replaces a same-named installed marketplace plugin (https://code.claude.com/docs/en/plugins/loading.md#name-conflicts), and when two enabled plugins share a name, only one registers its `hooks/hooks.json` hooks (#hooks-when-two-enabled-plugins-share-a-name). That matters for OMB's 10 hooks while developing.

### 1.8 `CLAUDE.md` at plugin root is not loaded

- Where: `/home/nhatsang/Working/Code/OhMyBeads/CLAUDE.md` (tracked), `package.json:13-14` (`files` lists `AGENTS.md`, `CLAUDE.md`).
- Doc: "A `CLAUDE.md` at the plugin root isn't loaded as context, and `claude plugin validate` warns" (M#standard-layout; C#skills). https://code.claude.com/docs/en/plugins/manifest-reference.md#standard-layout
- Local proof: validator prints `root: CLAUDE.md at the plugin root is not loaded as project context.`
- OMB already compensates by injecting a block into the user's `~/.claude/CLAUDE.md` (setup B6). The root file is only useful as contributor documentation; it also ships in every cache copy.

### 1.9 `claude plugin details` reports 0 agents (possible load problem, unverified at runtime)

- Where: `.claude-plugin/plugin.json:20-33` lists 12 agent files explicitly.
- Doc: `agents` takes "Agent `.md` files. Directories aren't accepted. Replaces the default `agents/` scan" (M#fields). The 12 paths follow that rule.
- Local test: with OMB, `plugin details` printed `Agents (0)`. In a scratch plugin containing one copy of `agents/master.md`: no `agents` key → `Agents (1) master`; `"agents": ["./agents/master.md"]` → `Agents (0)`; `"agents": "./agents/master.md"` → `Agents (0)`. A directory path made the plugin fail to load, matching the doc.
- This could be a reporting quirk or a real load gap in 2.1.323. I could not run a model call to confirm. The default `agents/` scan already covers all 12 files, so removing the key is a low-risk way to test (see P1-6). `superpowers` also printed `Agents (0)`, so check one plugin with known agents before drawing conclusions.
- Doc for the default scan and naming: https://code.claude.com/docs/en/plugins/components.md#agents

### 1.10 Smaller mismatches

| Item | Where | Doc / validator evidence |
|---|---|---|
| Marketplace file has no top-level `description` | `.claude-plugin/marketplace.json:1-7` | Validator warns "No marketplace description provided" (MR#validation-messages) |
| Version duplicated in plugin.json and marketplace entry | `plugin.json:3`, `marketplace.json:11` | `plugin.json` wins; mismatch warns (https://code.claude.com/docs/en/plugins/marketplace-reference.md#plugin-entries). `claude plugin tag` also requires them to agree (https://code.claude.com/docs/en/plugins/dependencies.md#create-a-release-tag). `setup` A10 checks the same equality by hand |
| Redundant `skills: "./skills/"` and `mcpServers: "./.mcp.json"` | `plugin.json:34,36` | `skills/` and `.mcp.json` are default locations (M#standard-layout); `.mcp.json` "loads first, then each declared shape", so the file is read twice. Harmless |
| Placeholder author email | `plugin.json:7` (`sangnhat@example.com`) | Shown in listings (M#fields). Cosmetic |
| `level:` and `trigger:` in skill frontmatter | all `skills/*/SKILL.md` | "A field name must match the table exactly ... Claude Code ignores" others (https://code.claude.com/docs/en/skills.md). Neither is in the field table. Keep only if OMB scripts read them |
| `level:` in agent frontmatter | `agents/*.md` | Not in the supported list (`name, description, model, effort, maxTurns, autoCompactWindow, tools, disallowedTools, skills, memory, background, omitClaudeMd, isolation, color`). OMB uses only supported keys otherwise. https://code.claude.com/docs/en/plugins/components.md#frontmatter-fields-in-plugin-agents |
| `LICENSE` in `package.json` `files`, but no `LICENSE` file in the repo | `package.json:16` | `plugin.json` sets `license: MIT` (M#fields). Cosmetic |
| No plugin icon | n/a | Validator "plugin directory checks": `ICON_MISSING`. Only matters for Anthropic directory submission (https://code.claude.com/docs/en/plugins/publish.md#submit-to-anthropics-directory) |

### 1.11 Checked and fine

- `hooks/hooks.json` plugin-level wiring: top-level `"hooks"` wrapper, `${CLAUDE_PLUGIN_ROOT}` double-quoted in shell form, `statusMessage` and `timeout` are valid command-hook fields (https://code.claude.com/docs/en/plugins/components.md#hooks; https://code.claude.com/docs/en/hooks.md). Validator reported nothing for it.
- Plugin `name` `oh-my-beads` is kebab-case and not reserved (M#name). Marketplace name `oh-my-beads` is not reserved (MR#reserved-names). Entry name equals manifest name, as required (https://code.claude.com/docs/en/plugins/create-marketplace.md#keep-the-entry-name-and-the-manifest-name-the-same).
- `source: "./"` with `plugin.json` present is a documented form (https://code.claude.com/docs/en/plugins/publish.md#add-the-marketplace-file-to-your-repository). Tracked repo content is ~976 KB, so the `*-ref/` directories (git-ignored) are not in the cache copy.
- No `package.json` dependencies and no lockfile, so the automatic Node dependency install (https://code.claude.com/docs/en/plugins/loading.md#node-js-package-dependencies) does nothing. That matches "zero-dependency".
- OMB does not use the deprecated-in-favour-of-skills `commands/` format.

---

## 2. New plugin features OMB could use

Versions in the "needs" column come from the docs. Installed Claude Code is 2.1.323.

| Feature | What the docs say | Needs | Value for OMB |
|---|---|---|---|
| `engines` | `"engines": { "claude-code": ">=2.1.xxx" }` is the supported way to declare the Claude Code range. Versions 2.0.15 to 2.1.75 reject a manifest that has the field (M#fields) | 2.1.323 | **Medium.** Replaces the dead `prerequisites` for the one prerequisite Claude Code can check. Choose a floor that matches the features OMB needs (for example 2.1.281 if you rely on `${CLAUDE_PROJECT_DIR}` substitution and MCP validation) |
| `userConfig` | Declared options are prompted at install and enabled; stored under `pluginConfigs`; non-sensitive values appear in `/config`; hooks get `CLAUDE_PLUGIN_OPTION_<KEY>`; `${user_config.KEY}` works in MCP/LSP config and exec-form hook `args` but not in shell-form hook commands (M#user-configuration) | 2.1.269 for `/config` rows; 2.1.271 for `options` | **Medium.** Fits `OMB_MAX_OUTPUT_CHARS`, quiet level, per-role model overrides now in `~/.oh-my-beads/config.json`. Cost: scripts must read `CLAUDE_PLUGIN_OPTION_*` and keep the JSON file as fallback. Hooks are shell-form today, so use env vars, not `${user_config.*}` |
| `${CLAUDE_PLUGIN_DATA}` | `~/.claude/plugins/data/<id>/`, survives updates, deleted on last uninstall; `<id>` for `oh-my-beads@oh-my-beads` is `oh-my-beads-oh-my-beads` (C#path-variables-and-persistent-data) | any | **Medium.** Stable home for a copied `statusline.mjs` (see 1.6). OMB state in `~/.oh-my-beads/` can stay; it is per project and intentionally outside plugin lifecycle |
| `claude plugin eval` | Runs prompts with only the plugin loaded, three runs per case, scores with `regex`, `tool_used`, `tool_order`, `file_exists`, `llm`, `baseline` graders; reports Δ vs no-plugin; MCP servers are mocked by default from `evals/mocks/<server>/<tool>.md`; CI exit codes (plugin-evals.md) | 2.1.269, git ≥ 2.31 | **High for skill triggering.** OMB's 127 tests (`test/run-tests.mjs`) cover scripts, not whether `omb ...` or `mr.fast ...` routes to the right skill. Cost: every run is a real model call (6 per case by default). Mock server name must equal the plugin's MCP server key, which makes the 1.4 naming issue visible early |
| `claude plugin details` / measure | Shows component inventory and always-on tokens; shorten `description` to cut it (measure.md) | any | **Low-medium.** Baseline today: ~1,531 tokens always-on for 20 skills. Heaviest always-on descriptions: compounding ~140, mr-fast ~130, prompt-leverage ~130, reviewer ~120, swarming ~110. Cheap to track, nothing urgent |
| `claude plugin validate --strict` in CI | Authoritative manifest check; MCP entries checked from 2.1.281; `--strict` turns warnings into failures (M#validate-the-manifest; publish.md) | 2.1.281 for MCP checks | **High, nearly free.** It already finds 1.1, 1.8 and the marketplace warnings. Add to `npm test` or CI |
| `claude plugin tag` | Creates `<name>--v<version>` tags after validate and a version-agreement check (dependencies.md#create-a-release-tag) | Not stated on the pages I read | **Low.** Only needed if another plugin must pin OMB by range. Nice release hygiene |
| `dependencies` | Array of plugin names or `{name, version, marketplace}`; installs and enables other plugins; constraints resolve against git tags (dependencies.md) | 2.1.319 for install on update | **Low / n/a.** beads-village is an npm MCP package, not a plugin, so it cannot be a dependency. Only useful if OMB is split into several plugins |
| `monitors` (`experimental.monitors`) | Background shell command whose stdout reaches Claude as notifications. Interactive sessions only. No `${user_config.*}`, no `CLAUDE_PLUGIN_OPTION_*`. Runs outside the sandbox. Do not load for project-scope repo plugins (C#monitors; L#trust-check-and-component-limits-for-repository-plugins) | 2.1.310 on some providers | **Low-medium.** Could push swarm or bead progress into the conversation without polling. Experimental manifest shape, so wait |
| `bin/` | Files on the Bash tool's `PATH` while the plugin is enabled; sit after the user's `PATH`; claude.ai and Cowork refuse a plugin containing `bin/` (C#executables) | any | **Low.** Could expose `omb-doctor` / state tooling as bare commands. OMB depends on local hooks and Node already, so the claude.ai limitation costs nothing, but the skills already call scripts by path |
| `network.hosts` | Declares reached hosts; "doesn't allow or block any host"; shown by validate (M#fields) | 2.1.328 (above 2.1.323; older versions strip it with a warning) | **Low.** Documentation value: `registry.npmjs.org` for `npx -y beads-village` |
| Mods (`hooks/hooks.json` `modules`) | JavaScript handlers running inside Claude Code; can guard or rewrite tool calls, hook `agent.spawn`, draw a pane or a band above the prompt; run in `-p` too but draw nothing there; not sandboxed (mods/overview.md; mods/reference.md#files) | 2.1.287 | **Low now, worth a spike later.** OMB's PreToolUse enforcer and SubagentStart/Stop trackers spawn a `node` process per event. A mod would remove that cost and could replace the statusline script with a real HUD. Large rewrite, new trust surface, higher minimum version |
| `settings` / plugin-shipped `settings.json` | Not found. Not in the Fields table, the standard-layout table, or `plugins/create.md` (grepped) | n/a | **n/a.** Plugins cannot ship settings such as `statusLine` in the docs I read |
| Output styles (`output-styles/`), themes, `lspServers`, `channels`, `workflows` | Documented components (M#fields; C) | various | **n/a** for OMB. `workflows/` (JS files that orchestrate subagents) is conceptually near OMB's master/worker model but I did not read https://code.claude.com/docs/en/workflows.md, so no judgement |
| CLI hints (`<claude-code-hint />`) | Only for plugins in an official marketplace name; community marketplace excluded (cli-hints.md) | n/a | **n/a.** OMB lives in its own marketplace |
| `defaultEnabled`, entry `relevance`, `renames`, `allowCrossMarketplaceDependenciesOn` | Marketplace/manifest fields (MR#top-level-fields, #plugin-entries) | various | **n/a** today. `renames` becomes relevant if the plugin is ever renamed (publish.md#rename-or-remove-a-plugin) |
| Security page guidance | Hooks, monitors, MCP servers and mods run outside the sandbox with full user permissions; auto-update can change reviewed files (security.md) | n/a | **Low.** OMB registers 10 hook events with an empty matcher. Say so plainly in the README so reviewers can judge it |

---

## 3. Recommended changes, ranked

No change below has been made. File paths are in the OMB repo.

### P1 (functional bugs or doc-confirmed breakage)

1. **Drop `setup` and `prerequisites` from `.claude-plugin/plugin.json` (lines 35, 37-43).**
   Move the prose into README Prerequisites (already there, `README.md:164-168`) and `skills/doctor`. Add `"engines": {"claude-code": ">=<floor>"}` for the one checkable prerequisite. Re-run `claude plugin validate --strict .`. Doc: https://code.claude.com/docs/en/plugins/manifest-reference.md#unrecognized-fields

2. **Pick one source of truth for the beads-village MCP server, then fix names and env (decision needed).**
   Option A (recommended): keep the plugin's `.mcp.json`, change line 7 to `"BEADS_WORKING_DIR": "${CLAUDE_PROJECT_DIR}"`, make `scripts/pre-tool-enforcer.mjs:36` and `scripts/post-tool-use-failure.mjs:42` match both `mcp__beads-village__*` and `mcp__plugin_oh-my-beads_beads-village__*`, remove setup B2 (`skills/setup/SKILL.md:286-318`) and rewrite A5/A6 to check the plugin-scoped name. The 181 prompt-text mentions in 25 files can follow with one search-and-replace once the enforcer accepts both, or use a short alias note in `skills/using-oh-my-beads`.
   Option B: delete the plugin `.mcp.json` and `mcpServers` key and keep the setup-written project server. Simpler, but users get no server from the plugin and need the wizard.
   Docs: https://code.claude.com/docs/en/plugins/components.md#mcp-servers, https://code.claude.com/docs/en/mcp.md#option-3-add-a-local-stdio-server

3. **Remove hook wiring from `skills/setup/SKILL.md` (A3 `:95-115`, B3 `:320-340`, the `hooksWired` flag in C2).**
   Replace A3 with a check that the plugin is enabled and loaded (`claude plugin list`, or the `/plugin` Errors tab). Plugin hooks load by themselves. Doc: https://code.claude.com/docs/en/plugins/components.md#hooks

4. **Rewrite `skills/update-plugin/SKILL.md` around the CLI.**
   Steps: check no active session → `claude plugin marketplace update oh-my-beads` (or rely on refresh before install) → `claude plugin update oh-my-beads@oh-my-beads --json` → tell the user to run `/reload-plugins` → run `setup --update`. Delete Steps 2-4's file edits, the `/install` line, and the rollback-by-editing section. Compare `plugin.json` versions, not commits, because the version pin decides what updates. Docs: https://code.claude.com/docs/en/plugins/cli-reference.md#plugin-update, https://code.claude.com/docs/en/plugins/loading.md#versions-and-updates

5. **Give the statusline a stable path.**
   Have the SessionStart hook (`scripts/session-start.mjs`, which already has `CLAUDE_PLUGIN_ROOT` and `CLAUDE_PLUGIN_DATA` in env) copy `statusline.mjs` to `${CLAUDE_PLUGIN_DATA}/statusline.mjs` when missing or older. Setup B5 then writes `node ~/.claude/plugins/data/oh-my-beads-oh-my-beads/statusline.mjs`. Fix the example paths in `skills/setup/SKILL.md:205,378` and `skills/statusline/SKILL.md:123,142`. Docs: https://code.claude.com/docs/en/plugins/loading.md#find-plugins-on-disk, https://code.claude.com/docs/en/plugins/components.md#install-dependencies-into-the-data-directory (shows the same copy-on-SessionStart pattern for package.json)

6. **Check the agents inventory, then simplify.**
   Remove the `agents` array from `plugin.json:20-33` (the default `agents/` scan covers the same 12 files), re-run `claude --plugin-dir . plugin details oh-my-beads`, and confirm `Agents (12)`. If it still reads 0, run `claude agents`-style listing in an interactive session before the next release. Docs: https://code.claude.com/docs/en/plugins/manifest-reference.md#how-each-key-combines-with-its-default-location

### P2 (correctness of docs and release flow, plus useful new features)

7. **README install and dev sections (`README.md:88-116`).**
   Add the one-step install `/plugin install oh-my-beads --marketplace Arayaki/oh-my-beads` (2.1.275+) or `claude plugin install oh-my-beads --marketplace Arayaki/oh-my-beads` (2.1.292+); the validator itself suggests the first. Keep the `extraKnownMarketplaces` form and add `"autoUpdate": true`, since third-party marketplaces default to off (https://code.claude.com/docs/en/plugins/loading.md#which-marketplaces-and-plugins-auto-update). Replace "auto-discovers" with `claude --plugin-dir /path/to/OhMyBeads`, and warn that it shadows an installed copy. Doc: https://code.claude.com/docs/en/plugins/publish.md#tell-users-how-to-install

8. **Add `claude plugin validate --strict .` to the test flow** (`package.json` `scripts.test`, or CI). It would have caught 1.1, 1.8 and the marketplace warnings. Doc: https://code.claude.com/docs/en/plugins/publish.md#prepare-your-plugin-for-release

9. **Marketplace file cleanup (`.claude-plugin/marketplace.json`).** Add a top-level `description`; drop the entry `version` (line 11) so `plugin.json` is the only place a release bumps, and update `setup` A10 (`skills/setup/SKILL.md:185-193`) accordingly. Doc: https://code.claude.com/docs/en/plugins/marketplace-reference.md#validation-messages

10. **Start an eval suite** with `claude plugin eval init --bare <case>` for the routing cases that matter most: `omb <request>` → `oh-my-beads:using-oh-my-beads`, `mr.fast <fix>` → `mr-fast`, `cancel omb` → `cancel`, and a negative case. Add `evals/mocks/beads-village/*.md` for the tools the first skill calls. Add `evals/results/` to `.gitignore`. Docs: https://code.claude.com/docs/en/plugin-evals.md

11. **Move config to `userConfig`** (optional): `max_output_chars` (number), `quiet_level` (string with `options`), per-role model overrides. Read `CLAUDE_PLUGIN_OPTION_*` in `scripts/config.mjs` before falling back to `~/.oh-my-beads/config.json`. Doc: https://code.claude.com/docs/en/plugins/manifest-reference.md#user-configuration

### P3 (cleanup and later spikes)

12. Move contributor content from root `CLAUDE.md` into `AGENTS.md` or `docs/`, and drop `CLAUDE.md` from `package.json` `files` and from the cache copy. Doc: https://code.claude.com/docs/en/plugins/manifest-reference.md#standard-layout
13. Remove redundant `skills` and `mcpServers` keys from `plugin.json:34,36`, or keep them deliberately. Replace the placeholder author email (`plugin.json:7`). Add `LICENSE`.
14. Strip `level:` and `trigger:` from skill frontmatter if no OMB script reads them; check with `grep -rn "level\|trigger" scripts/`. Doc: https://code.claude.com/docs/en/skills.md
15. Switch hook entries to exec form (`"command": "node"`, `"args": ["${CLAUDE_PLUGIN_ROOT}/scripts/run.cjs", ...]`) to remove quoting concerns on Windows. Doc: https://code.claude.com/docs/en/hooks.md (exec form and shell form) and https://code.claude.com/docs/en/plugins/components.md#environment-quoting-and-matching-mcp-tools
16. Trim always-on skill descriptions if context cost matters (`claude plugin details` baseline ~1,531 tokens). Re-test triggering with the eval suite after. Doc: https://code.claude.com/docs/en/plugins/measure.md
17. Add a short "What OMB runs on your machine" section to README listing the 10 hook events and the `npx` MCP server. Doc: https://code.claude.com/docs/en/plugins/security.md
18. Add `network.hosts` (`registry.npmjs.org`) once 2.1.328+ is the floor. Doc: https://code.claude.com/docs/en/plugins/manifest-reference.md#fields
19. Spike a mod (in-process PreToolUse enforcement and a HUD pane) only if per-event `node` spawn cost or the statusline limitation becomes a real complaint. Docs: https://code.claude.com/docs/en/plugins/mods/overview.md, https://code.claude.com/docs/en/plugins/mods/reference.md
20. Use `claude plugin tag --push` at release time. Doc: https://code.claude.com/docs/en/plugins/dependencies.md#create-a-release-tag

---

## 4. Open questions and limits

- Runtime effect of 1.2 (double hooks), 1.4 (two MCP servers) and 1.9 (agents) is inferred from docs plus `plugin details` output. A model call was impossible (expired Claude login), so none of these was confirmed in a live session.
- I did not read these related pages: `workflows.md`, `plugins/host-marketplace.md`, `plugins/relevance.md`, and the remaining sections of `mods/*.md` and `plugin-evals.md`.
- Agent `model:` values in `agents/*.md` use pinned IDs such as `claude-opus-4-6`. Whether those still resolve in Nov 2026 was not checked (https://code.claude.com/docs/en/plugins/components.md#agents shows aliases like `model: sonnet`). Check https://code.claude.com/docs/en/model-config.md before the next release.
