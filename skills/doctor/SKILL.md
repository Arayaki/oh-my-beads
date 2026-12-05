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

**A hook failure blocks tool calls.** The PreToolUse entry for `Bash|Monitor|PowerShell|mcp__.*beads.*` has `onFailure: "block"` (fail
closed on purpose, so a broken guard cannot let a bead write through). With the plugin enabled, a hook that crashes or hits its 5 s
timeout (a missing or old `node`, a damaged plugin cache, a very slow host) blocks every Bash, Monitor, PowerShell and beads call in
any project, not only in a Mr.Beads session. If calls are refused with a hook error: run `/reload-plugins`, check `node --version`
(18+), run Step A8 (script syntax), or disable the plugin for the project (`/plugin`) until it is fixed. `Write`, `Edit`, `Agent`
and `AskUserQuestion` are not affected (they fail open).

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
3. Run the start probe (`initialize` + `tools/list`, 30 s timeout; `--version` is not a check, the server prints nothing for it):
   node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-probe.mjs" --timeout 30
   Expect `"ok":true`, server `beads-village` and a tools count. The server is the `beads-village` npm package, pinned to an
   exact version in `.mcp.json`: it needs `npx`, `python3` 3.10+, `br` and access to `registry.npmjs.org`.
   On `"ok":false` show `reason` and name the missing program or host.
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

The Supervisor runs a deterministic rule-engine (`scripts/supervisor-audit.mjs`) at `[ROUND-CLOSE]` under the default
`supervisor.mode: "hybrid"` and escalates to a detached headless `claude -p --agent oh-my-beads:supervisor` on any anomaly
(or unconditionally when `supervisor.mode` is `"always"`, or at gates when `supervisor.at` has `gate`). Clean rounds in
`"hybrid"` and all rounds in `"deterministic"` succeed at `$0` without `claude` CLI auth; LLM runs need the `claude` binary
and a login. This check is WARN only, never ERROR: the Supervisor is optional and a failed pre-flight only turns an LLM run's
report into a `Status: FAILED` stub.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/supervisor-launch.mjs" --preflight
```

The command prints one JSON line: `{"ok":true|false,"bin":"...","test":"auth-status|env:ANTHROPIC_API_KEY|env:CLAUDE_CODE_OAUTH_TOKEN","reason":"...","at":["round"],"mode":"hybrid"}`.
- `ok: true`: PASS. Show which test passed (`test`): `auth-status` means `<bin> auth status` reported a login, `env:<NAME>` means that variable is set.
- `ok: false`: WARN with `reason` (binary not found, or not logged in). Fix: install or log in to `claude`, or set `supervisor.bin` in `~/.oh-my-beads/config.json`, or set `supervisor.mode` to `"deterministic"` (no LLM escalation) or `supervisor.at = []` (off).
- Also report `supervisor.at` (default `["round"]`; `[]` is off; `gate` is opt-in) and `supervisor.mode` (`"hybrid"` default, `"always"`, `"deterministic"`) from the same JSON (`at`, `mode`).

### Step A11: Check the beads Server Name Matches the Hook Matcher

The PreToolUse hook (`hooks/hooks.json`) fires on tool names that match `Bash|Monitor|PowerShell|mcp__.*beads.*` (this entry has `onFailure: "block"`) or `Write|Edit|MultiEdit|NotebookEdit|Agent|AskUserQuestion`.
An MCP tool is named `mcp__<server>__<tool>`, so the **server name must contain `beads`**. A beads server with another
name (for example `bv`, `tasks` or `village`) is not seen by the hook: `done()`, `add()` and `msg()` run with no done gate,
no bead-authority check and no `[REVIEW-PLAN]`/`[ACCEPT]` tracking.

```bash
claude mcp list
```
Also read the tool names you have (`mcp__<server>__status`, `__ls`, `__done`, `__reservations`) and any `.mcp.json`
at the project root and `~/.claude.json`.
- Every server that provides the beads tools (`status`, `init`, `ls`, `claim`, `done`, `reservations`, `msg`) has `beads` in its name
  (`plugin:oh-my-beads:beads-village` and `beads-village` both do): PASS
- A server that provides those tools has no `beads` in its name: ERROR, "server `<name>` is not covered by the hook matcher
  `mcp__.*beads.*`; the done gate and bead-authority checks do not run for it".

**Fix to tell the user:** rename the server so the name contains `beads`. Remove the entry (`claude mcp remove <name>`, or
delete it from `.mcp.json`) and add it back as `beads-village` (`claude mcp add beads-village -- npx -y beads-village@<version>`, copy the pinned version from the plugin's `.mcp.json`, or the
`mcpServers` key in `.mcp.json`), or use the plugin's own server. Then run `/reload-plugins` and rerun 'doctor omb'.
Do not edit the plugin's `hooks/hooks.json` in the plugin cache: an update overwrites it.

### Step A12: Check the `bv` Binary Is on PATH

The beads-village tools `bv_insights`, `bv_plan` and `bv_priority` run the `bv` binary. The server lists them even when
`bv` is missing, so a call fails at run time and Master skips the graph-health step of Phase 4 (bead polishing).

```bash
command -v bv || which bv
```
- A path is printed: PASS. Show it.
- Nothing is printed: WARN, "`bv` is not on PATH; `bv_insights`, `bv_plan` and `bv_priority` need it. Phase 4 graph health,
  priority alignment and execution tracks will be skipped." Fix to tell the user: install `bv` (beads viewer, shipped with the
  beads tooling: `br`/`bd` and `bv` are separate binaries) and make sure its directory is on PATH, then restart Claude Code.
  This is WARN, not ERROR: Mr.Beads still runs, and `ls`, `claim`, `done` and `graph` do not need it.

### Step A13: Check the Peer Bash Fence

`enforce.fence` in `~/.oh-my-beads/config.json` (`off` default, `on`) runs a Peer's Bash inside an OS fence that keeps `.beads` and the
OMB state root read-only (bwrap when it works, else Landlock). This check runs the fence once in a scratch project. WARN only, never ERROR.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/fence.mjs" --check "$PWD"
```

It prints one JSON line: `{"fence":"on|off|unavailable","config":"on|off","backend":"bwrap|landlock|none","write_denied":..,"write_ok":..,"br_list":"ok|failed|skipped","reason":".."}`.
Show it as `fence: on`, `fence: off` or `fence: unavailable`.
- `on`: PASS. The fence works (`touch .beads/x` denied, a write elsewhere allowed). Show `backend` and `br_list`.
  `br_list: failed` is WARN: `br list` did not run inside the fence in this project (check `br` and `BEADS_DIR`).
- `off`: PASS, informational. The fence is available (show `backend`) but not enabled. To enable it, set `enforce.fence` to `"on"`.
- `unavailable`: WARN with `reason`. If `config` is `on`, say that a Peer's Bash is refused until the fence is turned off or the host
  supports Landlock (Linux 5.13+) or bwrap with user namespaces. macOS and Windows have no fence: the Bash blocklist is the only guard there.
- With the fence on, a Worker's `cd` does not persist between Bash calls, and the Landlock backend cannot create, remove or rename an entry
  directly inside the project root (use the Write tool for a new top-level file).

---

## Section B: Session Diagnostics

### Step B1: Check Session State

A session-scoped run writes its state under `sessions/`. List the session files, newest first, and read the newest:
```
ls -t ~/.oh-my-beads/projects/{hash}/sessions/*/session.json
```
where `{hash}` is SHA-256(project cwd) first 8 hex chars.

Last fallbacks, only when no `sessions/*/session.json` exists: the project-level file
`~/.oh-my-beads/projects/{hash}/session.json`, then `{cwd}/.oh-my-beads/state/session.json`.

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

### Step B6: Check Hook Health (`gate-blind`)

Read the session's hook health file:
```
~/.oh-my-beads/projects/{hash}/sessions/<session_id>/hook-health.json
```
`<session_id>` is the `session_id` in the `OMB-STATE: session_id=<id> dir=<S>` line of the session-start context; `<S>` is the
directory that holds the file. `{hash}` is as in Step B1. Fields: `msg_seen` (number of beads `msg()` calls the PostToolUse hook has
seen) and `facts` (a list).

- No `gate-blind` in `facts`: PASS
- `gate-blind` in `facts`: WARN. `pre-tool-enforcer.mjs` writes it when `done()` is called while `msg_seen` is `0`. The hook has
  never seen a `msg()`, so the done gate cannot tell whether a `[REVIEW-PLAN]` or `[ACCEPT]` was sent. It only warns (it does not
  deny) for the main thread, so a bead can close without a review. A subagent is still denied.

**What to tell the user:** the done gate is blind in this session. Likely causes: (1) Master closed a bead without ever sending
`[REVIEW-PLAN]`/`[ACCEPT]` through `msg()`; (2) the beads MCP server name has no `beads` in it, so hooks miss its tools (run Step A11);
(3) the plugin hooks did not load (Step A2). Ask Master to send `[REVIEW-PLAN] <id>` for the open beads and review them before
the next `done()`, fix the cause, then restart the session so the counter begins again. Setting `enforce.doneGate` to `deny` in
`~/.oh-my-beads/config.json` does not help while the gate is blind.

### Step B7: Resumed Session (`NOT_OWNER`)

beads-village 2.x lets only the agent that claimed a bead call `done` or `update` on it, and the agent id changes at every MCP server start
(`--continue`, `/reload-plugins`, a reconnect). If the user reports `NOT_OWNER` from `done()`:

1. Call `mcp__plugin_oh-my-beads_beads-village__reclaim()` (or `mcp__beads-village__reclaim()` on the legacy server). It lists each claim as `stale` or `fresh`
   and takes the ones it may.
2. After `reclaim()` took the bead, `done()` works again with the usual `[ACCEPT]`.
3. If the claim is `fresh` (`can_reclaim: false`), tell the user to wait until it turns stale or to decide; do not close the bead with `br close` or `batch`.

`.mcp.json` sets no fixed `BEADS_AGENT` (a shared id would also hide the Supervisor's relay in `inbox`). Report: INFO resume ... reclaim() then done().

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
| A10 | Supervisor pre-flight | OK/WARN | which test passed, `supervisor.at`, `supervisor.mode` |
| A11 | beads server name vs hook matcher | OK/ERROR | server names, matcher `mcp__.*beads.*` |
| A12 | `bv` binary on PATH | OK/WARN | path, or "bv_insights/bv_plan/bv_priority need bv" |
| A13 | Peer Bash fence | OK/WARN | `fence: on/off/unavailable`, backend |

### Session Diagnostics
| # | Check | Status | Details |
|---|-------|--------|---------|
| B1 | Session state | OK/WARN | <details> |
| B2 | beads_village health | OK/WARN | <details> |
| B3 | File locks | OK/WARN | <details> |
| B4 | Subagent tracking | OK/WARN | <details> |
| B5 | Tool error state | OK/WARN | <details> |
| B6 | Hook health (`gate-blind`) | OK/WARN | `msg_seen`, `facts` |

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
- Read: Check state files, `hook-health.json`, CLAUDE.md, plugin.json, marketplace.json, setup.json
- Glob: Verify directory structure, find scripts
- Bash: Run `node --check` on scripts, `node --version`, `node scripts/fence.mjs --check`, `claude plugin list --json`, `claude mcp list`, `printenv`
- mcp__plugin_oh-my-beads_beads-village__status / __doctor / __reservations (or the legacy `mcp__beads-village__*` names): connectivity, health, file locks
- AskUserQuestion: Offer auto-repair via setup wizard
</Tool_Usage>
