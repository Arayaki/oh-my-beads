---
name: doctor
description: Full diagnostic suite for Oh-My-Beads - plugin load state, beads_village connectivity, file locks, subagent tracking, environment switches, and guided self-repair. Triggers - "omb doctor", "doctor omb", "diagnose omb".
when_to_use: Something seems stuck or broken, before resuming a stale session, after setup or a plugin update, or when the user asks to check OMB health.
disable-model-invocation: true
---

<Purpose>
Diagnose and repair Oh-My-Beads workspace issues. Three diagnostic sections:
1. **Install Diagnostics** — verify plugin load, MCP, environment switches, directory structure, config, scripts, setup state
2. **Session Diagnostics** — check runtime state, locks, subagents, artifacts
3. **Auto-Repair** — offer to invoke `/oh-my-beads:setup` for fixable issues
</Purpose>

<Use_When>
- Something seems stuck or broken
- User wants to check workspace health
- Before resuming a potentially stale session
- After initial setup to verify installation
- After plugin update to verify integrity
</Use_When>

<Steps>

## Section A: Install Diagnostics

### Step A0: Check Setup Completion State

Read `~/.oh-my-beads/setup.json` (or `$OMB_HOME/setup.json`):
- If file exists and `setupCompleted` is set:
  - Read plugin version from `.claude-plugin/plugin.json`
  - If `setupVersion` matches: PASS — "Setup complete (v{version}, configured {date})"
  - If `setupVersion` is older: WARN — "Setup outdated (v{old} → v{new}). Run 'setup omb' to update."
- If file does not exist: WARN — "Setup not completed. Run 'setup omb' for guided installation."

### Step A1: Check Node.js Version

```bash
node --version
```

- If >= 18: PASS
- If < 18: ERROR — "Node.js {version} detected, requires >= 18"

### Step A2: Check Plugin Enabled and Loaded

```bash
claude plugin list --json
```

- Entry `oh-my-beads@oh-my-beads` present and enabled, no load error: PASS ("v{version}")
- Present but disabled: WARN. Fix: `claude plugin enable oh-my-beads@oh-my-beads`, then `/reload-plugins`
- Absent: ERROR. Fix: `/plugin install oh-my-beads --marketplace Arayaki/oh-my-beads`
- Also run `claude plugin details oh-my-beads` if available and confirm Agents = 13, Hooks = 10, MCP servers = 1

Hooks are loaded by the plugin itself (hooks/hooks.json); do NOT look for them in `.claude/settings.json`.
If the plugin is loaded twice (a `--plugin-dir` copy plus a marketplace copy of the same name), only one
copy registers its hooks. Warn if both exist.

**Self-repair:** `/reload-plugins`, or run 'setup omb'.

### Step A3: Check beads_village Tools Present and Reachable

Look through the available tools for beads-village under either prefix:
- `mcp__plugin_oh-my-beads_beads-village__*` (plugin-provided server, expected)
- `mcp__beads-village__*` (legacy project-level server)

Report which prefix is present.
- Plugin prefix present: PASS
- Only legacy prefix present: WARN, "legacy project-level server; run 'setup omb' to migrate to the plugin server"
- Both present: WARN, "duplicate servers; run 'setup omb' to remove the project-level entry"
- Neither: ERROR, "beads-village tools not found; check `/mcp`"

Then call `status` using the prefix found:
```
mcp__plugin_oh-my-beads_beads-village__status()
```
- If succeeds: PASS, "MCP server responding"
- If fails: ERROR, report the error message

**Self-repair:** If unreachable:
```
1. Run /mcp and look for plugin:oh-my-beads:beads-village
2. Run /reload-plugins
3. Verify `npx -y beads-village --version` works (network, npm registry)
```

### Step A4: Check Environment Switches

Read the environment (`printenv`):
- `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`: WARN. Every subagent runs on one model and OMB's per-role `model` settings are ignored.
- `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`: WARN. Named subagents can become teammates, which changes how OMB roles run.
- Neither set: PASS

Do not unset them for the user; report the value and what it changes.

### Step A5: Check System-Level Runtime Directories

Verify `~/.oh-my-beads/` (or `$OMB_HOME`) exists:
- `~/.oh-my-beads/projects/` — project state root

Note: Per-project directories under `projects/{hash}/` are auto-created by SessionStart.
No manual creation needed.

- If exists: PASS
- If missing: WARN — "Runtime directory missing. Will be auto-created on next session start."

### Step A6: Check Project-Level Artifact Directories

Verify these directories exist under project root:
- `{cwd}/.oh-my-beads/plans/` — plan storage (committed)
- `{cwd}/.oh-my-beads/history/` — execution history (committed)

Note: Runtime state is at system-level (`~/.oh-my-beads/projects/{hash}/`), NOT
at `{cwd}/.oh-my-beads/state/`. The `state/` directory is legacy.

- If all exist: PASS
- If missing: WARN — "Artifact directories missing. Run 'setup omb' or they will be auto-created."

### Step A7: Check CLAUDE.md Has OMB Section

Read the project `CLAUDE.md`:
- Look for `<!-- OMB:START -->` marker (managed section)
- Or search for "Oh-My-Beads" or "oh-my-beads" section header
- Check it references correct mode names ("Mr.Beads", "Mr.Fast")

- If markers found: PASS — "Managed OMB section present"
- If content but no markers: WARN — "OMB content found without merge markers. Run 'setup omb' to add markers."
- If missing: WARN — "No OMB section in CLAUDE.md"

**Self-repair:** Run 'setup omb' to add/update the OMB section with idempotent markers.

### Step A8: Check Scripts Syntax

Run `node --check` on all hook scripts to verify no syntax errors:
```bash
node --check scripts/keyword-detector.mjs
node --check scripts/persistent-mode.cjs
node --check scripts/post-tool-verifier.mjs
node --check scripts/pre-tool-enforcer.mjs
node --check scripts/pre-compact.mjs
node --check scripts/session-start.mjs
node --check scripts/post-tool-use-failure.mjs
node --check scripts/session-end.mjs
node --check scripts/prompt-leverage.mjs
node --check scripts/state-tools/state-bridge.cjs
```

- Report PASS for each, or the specific syntax error

### Step A9: Check Version Source

Read `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`:
- Both should exist
- `plugin.json.version` is the single version source; `marketplace.json.plugins[0]` should NOT carry a `version`
- `package.json.version` should equal `plugin.json.version`
- Report the current version

**Self-repair:** If they mismatch:
```
Version mismatch: plugin.json={a}, package.json={b}. Update package.json; remove any marketplace entry version.
```

### Step A10: Check Supervisor Pre-flight

The Supervisor runs a detached headless `claude -p --agent oh-my-beads:supervisor` at round close (and at gates when
`supervisor.at` has `gate`). It needs the `claude` binary and a login. This check is WARN only, never ERROR: the
Supervisor is optional and a failed pre-flight only turns its report into a `Status: FAILED` stub.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/supervisor-launch.mjs" --preflight
```

The command prints one JSON line: `{"ok":true|false,"bin":"...","test":"auth-status|env:ANTHROPIC_API_KEY|env:CLAUDE_CODE_OAUTH_TOKEN","reason":"...","at":["round"]}`.
- `ok: true`: PASS. Show which test passed (`test`): `auth-status` means `<bin> auth status` reported a login, `env:<NAME>` means that variable is set.
- `ok: false`: WARN with `reason` (binary not found, or not logged in). Fix: install or log in to `claude`, or set `supervisor.bin` in `~/.oh-my-beads/config.json`, or turn the Supervisor off with `supervisor.at = []`.
- Also report `supervisor.at` (default `["round"]`; `[]` is off; `gate` is opt-in) from the same JSON (`at`).

---

## Section B: Session Diagnostics

### Step B1: Check Session State

Read session state from system-level path:
```
~/.oh-my-beads/projects/{hash}/session.json
```
where `{hash}` is SHA-256(project cwd) first 8 hex chars.

Also check legacy fallback at `{cwd}/.oh-my-beads/state/session.json`.

- Does it exist? Is it valid JSON?
- Is `active` true but `started_at` older than 2 hours? (stale)
- Is `reinforcement_count` approaching 50? (circuit breaker risk)
- Is `current_phase` valid for the mode?
  - Mr.Beads phases: bootstrap, phase_1_exploration, phase_2_planning, phase_3_decomposition, phase_4_validation, phase_5_execution, phase_6_review, phase_6_5_full_review, phase_7_summary, gate_1_pending, gate_2_pending, gate_3_pending, complete, completed, cancelled, failed
  - Mr.Fast phases: fast_bootstrap, fast_scout, fast_turbo, fast_execution, fast_complete, complete, failed, cancelled

Report findings.

**Self-repair:** If stale session detected:
```
Session stale (>2 hours). Run 'cancel omb' to deactivate, or start fresh.
```

### Step B2: Check beads_village Health

```
mcp__plugin_oh-my-beads_beads-village__doctor()  # or mcp__beads-village__doctor() on the legacy server
```

Report any issues found.

### Step B3: Check File Locks

```
mcp__plugin_oh-my-beads_beads-village__reservations()  # or mcp__beads-village__reservations()
```

Look for:
- Stale reservations (no active Worker)
- Conflicting locks on the same file

### Step B4: Check Subagent Tracking

Read subagent tracking from system-level path:
```
~/.oh-my-beads/projects/{hash}/subagent-tracking.json
```

Also check legacy at `{cwd}/.oh-my-beads/state/subagent-tracking.json`.

- Are there agents stuck in "running" state?
- Do stopped agents have verified deliverables?

### Step B5: Check Tool Error State

Read from system-level path:
```
~/.oh-my-beads/projects/{hash}/last-tool-error.json
```

- If `escalated` is true: WARN — "Tool failure escalated (retry_count={N})"
- If `retry_count` > 3: WARN — "High retry count for {tool_name}"

---

## Step Final: Report & Recommend

Present a structured health report:

```
## Oh-My-Beads Health Report

### Install Diagnostics
| # | Check | Status | Details |
|---|-------|--------|---------|
| A0 | Setup state | OK/WARN | <details> |
| A1 | Node.js | OK/ERROR | <details> |
| A2 | Plugin enabled/loaded | OK/WARN/ERROR | v{version}, agents/hooks/MCP counts |
| A3 | beads_village tools | OK/WARN/ERROR | prefix found, status() result |
| A4 | Env switches | OK/WARN | SUBAGENT_MODEL_FORCE / AGENT_TEAMS |
| A5 | Runtime dirs | OK/WARN | <details> |
| A6 | Artifact dirs | OK/WARN | <details> |
| A7 | CLAUDE.md OMB section | OK/WARN | <details> |
| A8 | Scripts syntax | OK/ERROR | <details> |
| A9 | Version consistency | OK/WARN | v{version} |
| A10 | Supervisor pre-flight | OK/WARN | which test passed, `supervisor.at` |

### Session Diagnostics
| # | Check | Status | Details |
|---|-------|--------|---------|
| B1 | Session state | OK/WARN | <details> |
| B2 | beads_village health | OK/WARN | <details> |
| B3 | File locks | OK/WARN | <details> |
| B4 | Subagent tracking | OK/WARN | <details> |
| B5 | Tool error state | OK/WARN | <details> |

### Recommendations
1. <action to fix issues>
2. ...
```

**Auto-repair offer:** If 2+ install checks are WARN/ERROR:
```
Multiple install issues detected. Would you like to run 'setup omb' to auto-repair?
1. Yes — run setup wizard (Recommended)
2. No — I'll fix manually
```

If critical session issues found, recommend `cancel omb` as last resort for session issues.

</Steps>

<Tool_Usage>
- Read: Check state files, CLAUDE.md, plugin.json, marketplace.json, setup.json
- Glob: Verify directory structure, find scripts
- Bash: Run `node --check` on scripts, `node --version`, `claude plugin list --json`, `printenv`
- mcp__plugin_oh-my-beads_beads-village__status / __doctor / __reservations (or the legacy `mcp__beads-village__*` names): connectivity, health, file locks
- AskUserQuestion: Offer auto-repair via setup wizard
</Tool_Usage>
