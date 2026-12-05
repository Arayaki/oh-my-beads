---
name: setup
description: Interactive setup wizard for Oh-My-Beads. Checks that the plugin is loaded, verifies Node.js and the beads-village MCP server, configures the statusline and CLAUDE.md. Idempotent. Triggers - "setup omb", "setup oh-my-beads", "omb setup".
when_to_use: First install (session-start shows a [FIRST RUN] banner), after a plugin update (an [UPDATE] banner), or when the user says "setup omb", "setup oh-my-beads" or "omb setup".
disable-model-invocation: true
model: claude-sonnet-4-6
---

<Purpose>
Interactive 3-phase setup wizard for Oh-My-Beads. Validates prerequisites (Node.js, beads-village),
creates directories, configures the statusline and CLAUDE.md, and tracks completion state. Plugin hooks and
the beads-village MCP server are loaded by Claude Code from the plugin itself, so the wizard never writes them. Designed to be
idempotent — running it twice is safe. Supports `--force` to re-run from scratch and `--update` to
refresh only CLAUDE.md.
</Purpose>

<Use_When>
- First-time installation of Oh-My-Beads (session-start shows `[FIRST RUN]` banner)
- After plugin update (session-start shows `[UPDATE]` banner)
- When directories, statusline or CLAUDE.md blocks are missing or misconfigured
- User says "setup omb", "setup oh-my-beads", or "omb setup"
</Use_When>

<Do_Not_Use_When>
- Oh-My-Beads is already fully configured (all checks pass)
- User wants to diagnose issues (use `/oh-my-beads:doctor` instead)
- User wants to start a workflow (use `omb` or `mr.fast` keywords)
</Do_Not_Use_When>

<Why_This_Exists>
Oh-My-Beads needs the beads_village MCP server (provided by the plugin's `.mcp.json`), runtime directories,
a statusline entry and CLAUDE.md documentation. Hooks need no wiring: Claude Code registers them when the plugin loads. This wizard handles everything automatically so users don't need to
figure out each piece manually. On first install from the marketplace, only this wizard needs to run.
</Why_This_Exists>

<Execution_Policy>
- Always check before modifying — never overwrite existing valid config
- Use AskUserQuestion for every modification that touches user files
- Print clear status labels: CHECK / PASS / MISSING / FIXED / SKIP
- Proceed phase by phase: A (Pre-Check) → B (Install/Wire) → C (Configure)
- If everything passes in Phase A, report success and skip B/C
- Track completion in `~/.oh-my-beads/setup.json` for idempotency
</Execution_Policy>

<Steps>

## Phase A: Pre-Check

Run all checks and collect results before making any changes.

### A0. Setup Completion Gate

Check `~/.oh-my-beads/setup.json`:

```
Read ~/.oh-my-beads/setup.json
```

**If file exists AND `setupCompleted` is set AND not `--force`:**

Read the plugin version from `.claude-plugin/plugin.json`.

If `setupVersion` matches the current plugin version:

> "Oh-My-Beads setup is already complete (v{version}, configured {date})."
> 1. **Quick update** — Refresh CLAUDE.md only (skip to C1)
> 2. **Full wizard** — Re-run all checks and reconfigure
> 3. **Cancel** — Exit

If `setupVersion` is older than the current plugin version:

> "Oh-My-Beads has been updated from v{old} to v{new}."
> 1. **Update config** — Re-run checks and update (Recommended)
> 2. **Cancel** — Keep current config

**If file does not exist OR `--force`:** Proceed with full wizard.

### A1. Check Node.js Version

```bash
node --version
```

**If >= 18:** CHECK Node.js ... PASS (v{version})
**If < 18:** CHECK Node.js ... ERROR (v{version}, requires >= 18)

### A2. Check Plugin Is Enabled and Loaded

```bash
claude plugin list
```

Look for `oh-my-beads@oh-my-beads` with status enabled and no load errors.

**If enabled and loaded:** CHECK plugin ... PASS (v{version})
**If installed but disabled:** CHECK plugin ... WARN (run `claude plugin enable oh-my-beads@oh-my-beads`, then `/reload-plugins`)
**If not installed:** CHECK plugin ... MISSING (run `/plugin install oh-my-beads --marketplace Arayaki/oh-my-beads`)

### A3. Hooks (informational)

Plugin hooks in `hooks/hooks.json` load automatically when a session loads the plugin
(https://code.claude.com/docs/en/plugins/components.md#hooks). Do not read or write
`.claude/settings.json` for them. A session that shows the `[FIRST RUN]`/`[UPDATE]` banner proves the
SessionStart hook ran.

**If A2 passed:** CHECK hooks ... PASS (loaded by plugin)
**Otherwise:** CHECK hooks ... SKIP (plugin not loaded)

### A4. Check beads-village Availability

The plugin starts the server with `npx -y beads-village@<version>` (the exact version is pinned in `.mcp.json`). npx fetches it from the npm registry and runs it with python3 (3.10+); its tools call `br`. `--version` is not a check: the server has no flag handling and prints nothing. Run the start probe, it sends `initialize` and `tools/list` and prints one JSON line:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-probe.mjs" --timeout 30
```

**If it prints `"ok":true`** (server name `beads-village`, a tools count): CHECK beads-village ... PASS (pinned package starts, N tools)
**If it prints `"ok":false`:** CHECK beads-village ... MISSING (the `reason` field names the cause; the usual ones are no `python3` 3.10+, no `br`, or no access to `registry.npmjs.org`)

### A5. Check beads-village Server Registration

The server comes from the plugin's `.mcp.json` and appears as `plugin:oh-my-beads:beads-village`
(run `/mcp` to see it). Its tools are named `mcp__plugin_oh-my-beads_beads-village__<tool>`.

Also read the project `.mcp.json`. Older versions of this wizard wrote a second, project-level
`beads-village` server there.

**If plugin server is listed and no project-level `beads-village` entry:** CHECK MCP registration ... PASS
**If a project-level `beads-village` entry exists:** CHECK MCP registration ... PARTIAL (duplicate from an old setup, offered for removal in B2)
**If plugin server is not listed:** CHECK MCP registration ... MISSING (plugin not loaded or `.mcp.json` not picked up; run `/reload-plugins`)

### A6. Check beads_village MCP Connectivity

```
mcp__plugin_oh-my-beads_beads-village__status()
```

If that tool name does not exist but `mcp__beads-village__status` does, the legacy project-level
server is the one answering: use it and report PARTIAL.

**If responds:** CHECK beads_village MCP ... PASS (server responding)
**If fails:** CHECK beads_village MCP ... OFFLINE (server not running; restart Claude Code or run `/reload-plugins`)

### A7. Check System-Level Runtime Dirs

Check if `~/.oh-my-beads/` exists (or `$OMB_HOME`).

**If exists:** CHECK runtime dirs ... PASS
**If missing:** CHECK runtime dirs ... MISSING (auto-created by session-start, no action needed)

### A8. Check Project-Level Artifact Dirs

Check for:
- `{cwd}/.oh-my-beads/plans/`
- `{cwd}/.oh-my-beads/history/`

**If all exist:** CHECK artifact dirs ... PASS
**If some missing:** CHECK artifact dirs ... PARTIAL (missing: [list])
**If none exist:** CHECK artifact dirs ... MISSING

### A9. Check CLAUDE.md OMB Section

```
Read CLAUDE.md
```

Look for `<!-- OMB:START -->` marker (idempotent merge marker).
If no marker, look for "Oh-My-Beads" or "oh-my-beads" section header.

**If OMB section present with markers:** CHECK CLAUDE.md ... PASS (managed section found)
**If OMB content present without markers:** CHECK CLAUDE.md ... PARTIAL (needs marker upgrade)
**If no OMB content:** CHECK CLAUDE.md ... MISSING
**If no CLAUDE.md file:** CHECK CLAUDE.md ... MISSING (will create)

### A10. Check Version Consistency

```
Read .claude-plugin/plugin.json → version
Read package.json → version
```

`plugin.json` is the single version source (the marketplace entry carries no version).

**If they match:** CHECK versions ... PASS (v{version})
**If mismatch:** CHECK versions ... WARNING (plugin.json: {a}, package.json: {b})

### A11. Check Statusline Configuration

```
Read ~/.claude/settings.json
```

Check if the file contains a `statusLine` entry pointing to the Oh-My-Beads statusline script.

Build the expected stable command from the plugin's persistent data directory:
`node <home>/.claude/plugins/data/oh-my-beads-oh-my-beads/statusline.mjs`
(`${CLAUDE_PLUGIN_DATA}` for `oh-my-beads@oh-my-beads`; a SessionStart hook copies `statusline.mjs` there,
so the path survives plugin updates, unlike the versioned cache directory).

**If `statusLine` exists AND the command points at the data-dir `statusline.mjs`:** CHECK statusline ... PASS
**If `statusLine` points at an OMB `statusline.mjs` under a versioned cache path (`.../plugins/cache/...`) or `~/.claude/plugins/oh-my-beads/`:** CHECK statusline ... STALE (will rewrite to the stable path in Phase B)
**If `statusLine` exists BUT command points to a different (non-OMB) script:** CHECK statusline ... SKIP (non-OMB statusline configured — will not overwrite)
**If `statusLine` is missing or `~/.claude/settings.json` does not exist:** CHECK statusline ... MISSING (will auto-configure in Phase B)

### A12. Check Global CLAUDE.md OMB Section

```
Read ~/.claude/CLAUDE.md
```

Look for `<!-- OMB:START -->` and `<!-- OMB:END -->` markers.

**If OMB markers exist with current version (`<!-- OMB:VERSION:X.Y.Z -->` matches plugin version):** CHECK Global CLAUDE.md ... PASS (OMB block up to date)
**If OMB markers exist with older version:** CHECK Global CLAUDE.md ... UPDATE (OMB block outdated, will update in Phase B)
**If no OMB markers / file does not exist:** CHECK Global CLAUDE.md ... MISSING (will inject in Phase B)

### A13. Report Summary

Present all results:

```
=== Oh-My-Beads Setup Pre-Check ===

| #  | Component              | Status  | Detail                        |
|----|------------------------|---------|-------------------------------|
| A1 | Node.js                | PASS    | v22.22.0                      |
| A2 | Plugin loaded          | PASS    | oh-my-beads@oh-my-beads v1.3.0 |
| A3 | Hooks                  | PASS    | loaded by plugin              |
| A4 | beads-village          | PASS    | pinned package starts, tools=<probe> |
| A5 | MCP registration       | PASS    | plugin:oh-my-beads:beads-village |
| A6 | beads_village MCP      | OFFLINE | Server not responding         |
| A7 | Runtime dirs           | PASS    | ~/.oh-my-beads/ exists        |
| A8 | Artifact dirs          | PASS    | plans/, history/              |
| A9 | CLAUDE.md OMB section  | MISSING |                               |
| A10| Version consistency    | PASS    | v1.3.0                        |
| A11| Statusline             | MISSING | Not configured in settings    |
| A12| Global CLAUDE.md       | MISSING | OMB block not found           |

Items to configure: 6
```

**If all PASS:** "Oh-My-Beads is fully configured. No changes needed." → STOP.

**If any MISSING/PARTIAL:**

> "Found N items to configure. Shall I proceed with setup?"
> 1. **Yes, configure everything** (Recommended)
> 2. **Let me choose** — Select which items to fix
> 3. **Cancel** — Exit without changes

---

## Phase B: Install/Wire

Execute only for items that are MISSING or PARTIAL from Phase A.

### B1. beads-village Availability

**Only if A4 was MISSING.**

The plugin launches beads-village through `npx -y beads-village@<version>`; a global install is not used.
Tell the user the server did not start and show the `reason` of the probe. Suggest installing the missing program (`python3` 3.10+, `br`),
or checking network/proxy access to `registry.npmjs.org`, then running the probe (A4) again. Report: SKIP beads-village ... user to resolve.

### B2. Remove Duplicate Project-Level beads-village Server

**Only if A5 was PARTIAL.**

> "Your project `.mcp.json` has a `beads-village` server from an older setup. The plugin now provides it, so both would run. Remove the project entry?"
> 1. **Yes** — Remove only the `beads-village` key from `mcpServers` (other servers untouched)
> 2. **Skip** — Keep both

Never create or write a `beads-village` entry in the project `.mcp.json`.

Report: FIXED .mcp.json ... duplicate beads-village removed

### B3. Hooks

Nothing to do. Plugin hooks load automatically; never merge `hooks/hooks.json` into settings files.

### B4. Create Project Artifact Dirs

**Only if A8 was MISSING or PARTIAL.**

```bash
mkdir -p .oh-my-beads/plans
mkdir -p .oh-my-beads/history
```

Check `.gitignore` includes `.oh-my-beads/state/` (legacy) — suggest adding if missing.
Note: Runtime state is at `~/.oh-my-beads/` (system-level) so no gitignore needed for runtime.

Report: FIXED artifact dirs ... plans/, history/ created

### B5. Configure Statusline

**Only if A11 was MISSING or STALE.**

The target is the stable data-dir copy (kept up to date by the SessionStart hook):

```
<home>/.claude/plugins/data/oh-my-beads-oh-my-beads/statusline.mjs
```

If that file does not exist yet, tell the user to start a new session (or run `/reload-plugins`) so
SessionStart copies it, then re-run setup. Do not fall back to the versioned cache path.

Read `~/.claude/settings.json` (or create `{}` if it does not exist) and set:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node <home>/.claude/plugins/data/oh-my-beads-oh-my-beads/statusline.mjs",
    "refreshInterval": 5
  }
}
```

**Important constraints:**
- Use the absolute path of the user's home directory
- `refreshInterval` (seconds) keeps agent/bead segments current while background subagents run and the main session is idle
- Preserve ALL existing keys in `~/.claude/settings.json`; only add/update `statusLine`
- This is auto-configured without asking the user (no AskUserQuestion needed)
- If `statusLine` already points to a non-OMB command (A11 was SKIP), do NOT overwrite; warn the user instead

Report: FIXED statusline ... HUD configured in ~/.claude/settings.json

### B6. Configure Global CLAUDE.md

**Only if A12 was MISSING or UPDATE.**

Read the OMB block content from `${CLAUDE_SKILL_DIR}/references/global-claude-md.md`.

Read `~/.claude/CLAUDE.md` (if it exists).

**If `<!-- OMB:START -->` and `<!-- OMB:END -->` markers already exist:** Replace the content
between markers (inclusive) with the OMB block from the reference file.

**If no `<!-- OMB:START -->` markers exist but file exists:** Prepend the OMB block at the top
of the file (before any existing content), followed by a blank line to separate from user content.

**If `~/.claude/CLAUDE.md` does not exist:** Create the file with the OMB block content.

Preserve all other content in the file (user customizations, other plugin blocks).

Report: FIXED Global CLAUDE.md ... OMB block injected/updated

### B7. Offer a Deny Rule for `.beads` File Tools

Optional, and always asked first (never part of "configure everything"). Claude Code's own permission rules can stop the
Edit and Write tools from touching the bead database for every agent, Master included (Master never writes `.beads`).
It does nothing for Bash: the Bash guard is the blocklist, and `enforce.fence` in `~/.oh-my-beads/config.json` (default `off`) adds an OS fence.

Read the project `.claude/settings.json` (it may not exist) and ask:

> "Add `permissions.deny: [\"Edit(.beads/**)\", \"Write(.beads/**)\"]` to this project's `.claude/settings.json`?"
> 1. **Yes** — add the two rules, keep every other key and any existing `permissions.deny` entries
> 2. **Show me the change first**
> 3. **Skip**

On Yes: merge the two entries into `permissions.deny` (no duplicates; create the file or the key if missing). If the file has invalid JSON,
show the rules and let the user add them. Report: FIXED `.claude/settings.json` ... deny rules for .beads added, or SKIPPED.

---

## Phase C: Configure + Finalize

### C1. Add OMB Section to CLAUDE.md

**Only if A9 was MISSING or PARTIAL.**

Read the current CLAUDE.md (if exists). The OMB section is wrapped in markers for
idempotent updates:

```markdown
<!-- OMB:START — Do not edit this section manually. Run 'setup omb' to update. -->
## Oh-My-Beads Quick Reference

### Keywords

| Keyword | Mode | Description |
|---------|------|-------------|
| `omb`, `oh-my-beads`, `mr.beads` | Mr.Beads | Full 8-step workflow with 3 HITL gates |
| `mr.fast`, `mrfast` | Mr.Fast | Lightweight 2-step fix (Scout → Executor) |
| `cancel omb`, `cancel mrfast` | Cancel | Stop active session cleanly |

### State Model

- Runtime state: `~/.oh-my-beads/projects/{hash}/` (system-level, never committed)
- Project artifacts: `{cwd}/.oh-my-beads/plans/`, `history/` (committed to repo)
- No per-project setup needed — SessionStart auto-creates dirs

### Skills

| Skill | Purpose |
|-------|---------|
| `/oh-my-beads:setup` | This setup wizard |
| `/oh-my-beads:doctor` | Diagnose workspace health |
| `/oh-my-beads:cancel` | Cancel active session |

### Agents

Master | Scout | Fast Scout | Architect | Worker | Reviewer |
Explorer | Executor | Verifier | Code Reviewer | Security Reviewer | Test Engineer | Supervisor

Only Master spawns Peers. Reviewers return `APPROVE` or `FINDINGS` (P1..P3); Master rules `ACCEPT`, `CHANGES_REQUESTED` or `BLOCKED`.
Phase 6: risk-selected review seats per bead, bound to a frozen candidate; `done()` needs a recorded `ACCEPT`.
Phase 6.5: Master spawns the specialist seats; findings become beads created by Master.
Supervisor: observes only, writes `supervisor-<n>.md` reports. Config in `~/.oh-my-beads/config.json`:
`profile` (`balanced|max|economy`, default `balanced`), `models.*` (explicit role overrides), `supervisor.at` (default `["round"]`), `supervisor.timeoutSec`, `supervisor.maxBudgetUsd`, `supervisor.bin`,
`enforce.doneGate` (`deny|warn|off`), `review.skipMaxFiles`.
<!-- OMB:END -->
```

**If markers already exist:** Replace content between `<!-- OMB:START -->` and `<!-- OMB:END -->`.
**If no markers but OMB content exists:** Wrap existing content in markers, then update.
**If no OMB content:** Append the section to CLAUDE.md.

> "Add Oh-My-Beads quick-reference to CLAUDE.md?"
> 1. **Yes** — Add/update with merge markers
> 2. **Show me the content first** — Preview
> 3. **Skip** — I'll add it myself

Report: FIXED CLAUDE.md ... OMB section added/updated

### C2. Write Setup Completion State

Write `~/.oh-my-beads/setup.json`:

```json
{
  "setupCompleted": "<ISO-8601 timestamp>",
  "setupVersion": "<current plugin version>",
  "beadsVillageMethod": "plugin-npx",
  "claudeMdUpdated": true
}
```

This file is the idempotency gate — next time `/oh-my-beads:setup` runs, it checks
this file first and offers a quick-update path instead of the full wizard.

### C3. Final Summary

```
=== Oh-My-Beads Setup Complete ===

| Component              | Status |
|------------------------|--------|
| Node.js                | PASS   |
| Plugin loaded          | PASS   |
| beads-village (plugin) | PASS   |
| Artifact dirs          | PASS   |
| Statusline             | FIXED  |
| CLAUDE.md              | FIXED  |
| Global CLAUDE.md       | FIXED  |

Oh-My-Beads v{version} is ready!

Quick start:
  "omb <feature request>"    → Mr.Beads (full 8-step workflow)
  "mr.fast <quick fix>"      → Mr.Fast (lightweight 2-step)
  "/oh-my-beads:doctor"      → Check workspace health

Note: Run /reload-plugins (or restart Claude Code) if the plugin or its MCP server was just installed or changed.
```

</Steps>

<Tool_Usage>
- Read: Check existing files (settings.json, CLAUDE.md, .mcp.json, setup.json)
- Write: Create/update files when confirmed by user
- Edit: Merge config into existing files (settings.json, CLAUDE.md; .mcp.json only to drop a duplicate server)
- Bash: `claude plugin list`, `node ${CLAUDE_PLUGIN_ROOT}/scripts/mcp-probe.mjs`, create directories (mkdir -p)
- Glob: Verify directory existence
- AskUserQuestion: Every modification requires user confirmation
- mcp__plugin_oh-my-beads_beads-village__status: Test beads_village connectivity
</Tool_Usage>

<Idempotency>
This wizard is designed to be run multiple times safely:
- Phase A0 checks `~/.oh-my-beads/setup.json` to detect prior completion
- Phase A always checks current state before suggesting changes
- Phase B only modifies what is MISSING, STALE or PARTIAL
- Phase C1 uses `<!-- OMB:START/END -->` markers for surgical CLAUDE.md merge
- Phase C2 writes completion state for future idempotency
- Existing configurations from other plugins are preserved during merge
- Running the wizard when everything is configured results in "No changes needed"
</Idempotency>

<Error_Handling>
- If Node.js < 18: ERROR, stop (scripts won't work)
- If `~/.claude/settings.json` has invalid JSON: warn, offer to back up and recreate
- If `claude` CLI is unavailable inside the session: skip A2 and report SKIP
- If the beads-village probe fails: report its `reason` and the probe command
- If beads_village MCP is unreachable: note it as post-setup action (`/reload-plugins` or restart Claude Code)
- If directory creation fails: report error, suggest checking permissions
- If CLAUDE.md write fails: show content to add manually
</Error_Handling>
