---
name: update-plugin
description: Check for and apply Oh-My-Beads plugin updates with the Claude Code plugin CLI, then reload and refresh setup. Triggers - "update omb", "omb update", "update oh-my-beads", "upgrade omb", "omb upgrade".
when_to_use: User says "update omb", "omb update", "upgrade omb" or "/oh-my-beads:update-plugin", sees an [UPDATE] banner at session start, or wants to know whether a newer version exists.
disable-model-invocation: true
model: claude-sonnet-4-6
---

<Purpose>
Update Oh-My-Beads through Claude Code's own plugin commands, reload the running session, and refresh
OMB's setup state. This skill never edits `installed_plugins.json`, `known_marketplaces.json` or the plugin
cache: Claude Code owns those files.
</Purpose>

<Use_When>
- User says "update omb", "omb update", "upgrade omb", or "/oh-my-beads:update-plugin"
- Session-start showed an `[UPDATE]` banner
- User wants to check if a newer version is available
</Use_When>

<Do_Not_Use_When>
- User wants to configure OMB from scratch (use `/oh-my-beads:setup`)
- User wants to diagnose issues (use `/oh-my-beads:doctor`)
- An active Mr.Beads or Mr.Fast session is running (update after cancelling)
</Do_Not_Use_When>

<Execution_Policy>
- Show installed vs available version before applying
- Never update during an active OMB session (check session.json first)
- Use only `claude plugin ...` commands for install state; no manual file edits, no `git`/`cp` into the plugin cache
- The version Claude Code compares is `plugin.json` `version`; a commit without a version bump is not an update
- Idempotent: when already current, report "No update available"
</Execution_Policy>

<Steps>

## Step 1: Check for Active Session

Read `~/.oh-my-beads/projects/{hash}/session.json` (`{hash}` is the first 8 hex chars of SHA-256 of the project cwd; legacy fallback `{cwd}/.oh-my-beads/state/session.json`).

If `active: true` and phase is not `complete`/`cancelled`/`failed`:
> "An active Oh-My-Beads session is running (phase: {phase}). Cancel it first with 'cancel omb', then retry the update."
> STOP.

## Step 2: Detect Installation

```bash
claude plugin list --json
```

Find the entry `oh-my-beads@oh-my-beads` and note its `version` and whether it is enabled.

**If not installed:**
> "Oh-My-Beads is not installed. Install it with:
> `/plugin install oh-my-beads --marketplace Arayaki/oh-my-beads`
> (or from a shell: `claude plugin install oh-my-beads --marketplace Arayaki/oh-my-beads`), then run `/reload-plugins` and `/oh-my-beads:setup`."
> STOP.

**If installed but the marketplace `oh-my-beads` is unknown** (not in `claude plugin marketplace list`):
add it with `claude plugin marketplace add Arayaki/oh-my-beads`, then continue.

## Step 3: Refresh the Marketplace and Update

```bash
claude plugin marketplace update oh-my-beads
claude plugin update oh-my-beads@oh-my-beads --json
```

Interpret the result:
- Output says it is already at the latest version: report "No update available (v{version})" and STOP.
- Update succeeded: report `v{old} → v{new}`.
- Failure: show the error text verbatim and STOP. Do not retry by editing files.

Optional pre-check (read-only): compare the installed version with `version` in the marketplace
clone's `.claude-plugin/plugin.json` (path is the `installLocation` from `claude plugin marketplace list --json`).

## Step 4: Reload

Tell the user:
> "Updated to v{new}. Run `/reload-plugins` now to load it in this session (a new session also loads it).
> Hooks, skills and the beads-village MCP server switch to the new version on reload."

Claude Code cannot be reloaded from inside a skill; the user must run the slash command.

## Step 5: Post-Update Setup

After the reload, run `/oh-my-beads:setup --update` so the global CLAUDE.md block, statusline path and
`~/.oh-my-beads/setup.json` match the new version. The statusline script is refreshed from the
SessionStart hook into `~/.claude/plugins/data/oh-my-beads-oh-my-beads/`, so no path edits are needed.

## Step 6: Final Report

```
=== Oh-My-Beads Update ===
Version:  v{old} → v{new}
Reload:   run /reload-plugins
Setup:    run /oh-my-beads:setup --update
```

## Rollback

Not automated by this skill. Never roll back by editing `installed_plugins.json` or the plugin cache.
If an update misbehaves, run `/oh-my-beads:doctor` and report the issue at https://github.com/Arayaki/oh-my-beads/issues.

</Steps>

<Tool_Usage>
- Read: session.json
- Bash: `claude plugin list --json`, `claude plugin marketplace update`, `claude plugin update`
- AskUserQuestion: confirm before running the update
</Tool_Usage>
