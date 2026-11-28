---
name: statusline
description: Configure the Claude Code status line to show the Oh-My-Beads HUD (mode, phase, context %, agents, beads, session duration). Triggers - "omb status", "omb statusline", "omb hud".
when_to_use: User says "omb status", "omb statusline" or "omb hud", or wants persistent OMB session visibility in the status line.
disable-model-invocation: true
model: claude-sonnet-4-6
---

<Purpose>
Configure Claude Code's status line to display a rich Oh-My-Beads HUD, matching the OMC Hub style.
Shows mode, current phase, context window %, session duration, active agents, beads progress, and counters.
</Purpose>

<Use_When>
- User wants to see OMB session status in the Claude Code status line
- User triggers "omb status", "omb statusline", or "omb hud"
- Setting up a new workspace and wants persistent session visibility
</Use_When>

<Do_Not_Use_When>
- User is asking about beads_village task status (use `bv status` instead)
- User wants a one-time status check (just read session.json directly)
</Do_Not_Use_When>

<Status_Script>
The HUD is powered by `scripts/statusline.mjs` in the Oh-My-Beads plugin directory.
It reads stdin JSON from Claude Code (context_window, model info) plus `.oh-my-beads/state/` files.

## Output Format

Active session (Mr.Beads):
```
[OMB#1.3.0] Mr.Beads | Phase 6: Execution | ctx:[████████░░]80% COMPRESS? | session:12m | agents:WSR | beads:3/8 | files:5 | R:3 F:0
```

Active session (Mr.Fast):
```
[OMB#1.3.0] Mr.Fast | Implementing | ctx:42% | session:2m | agents:x | F:0
```

Idle / no session:
```
[OMB#1.3.0] idle | ctx:15%
```

## Display Elements

| Element | Format | Source |
|---------|--------|--------|
| Label | `[OMB#1.3.0]` | plugin.json version |
| Mode | `Mr.Beads` / `Mr.Fast` | session.json mode |
| Phase | `Phase 6: Execution` | session.json current_phase |
| Context | `ctx:[████░░░░░░]42%` | stdin context_window.used_percentage |
| Session | `session:12m` | session.json started_at |
| Agents | `agents:WSR` | subagent-tracking.json (running agents) |
| Beads | `beads:3/8` | session.json beads_closed/beads_created |
| Files | `files:5` | tool-tracking.json files_modified count |
| Counters | `R:3 F:0` | session.json reinforcement_count, failure_count |

## Color Coding

| Element | Green | Yellow | Red |
|---------|-------|--------|-----|
| Context | <70% | 70-84% | >=85% CRITICAL |
| Session | <60m | 60-120m | >120m |
| Reinforcements | <=5 | 6-10 | >10 |
| Failures | 0 | 1-3 | >3 |

Context window thresholds:
- 70%: yellow warning
- 80%: yellow + "COMPRESS?" suffix
- 85%: red + "CRITICAL" suffix

## Agent Codes

| Agent | Code | Model Color |
|-------|------|-------------|
| Master | M | Magenta (Opus) |
| Scout | S | Yellow (Sonnet) |
| Fast Scout | F | Yellow (Sonnet) |
| Architect | A | Magenta (Opus) |
| Worker | W | Yellow (Sonnet) |
| Reviewer | R | Yellow (Sonnet) |
| Explorer | e | Green (Haiku) |
| Executor | x | Yellow (Sonnet) |
| Verifier | V | Yellow (Sonnet) |
| Code Reviewer | CR | Magenta (Opus) |
| Security Reviewer | K | Yellow (Sonnet) |
| Test Engineer | T | Yellow (Sonnet) |

Phase display mapping (mirrors `PHASE_DISPLAY` in `scripts/statusline.mjs`; unknown phases are shown as-is):
| Internal Phase | Display |
|---------------|---------|
| bootstrap | Bootstrapping |
| phase_1_exploration | Phase 1: Exploration |
| phase_2_planning | Phase 2: Planning |
| phase_3_decomposition | Phase 3: Decomposition |
| phase_4_validation | Phase 4: Validation |
| phase_5_execution | Phase 5: Execution |
| phase_6_review | Phase 6: Review |
| phase_6_5_full_review | Phase 6.5: Full Review |
| phase_7_summary | Phase 7: Summary |
| gate_1_pending | Gate 1: Awaiting User |
| gate_2_pending | Gate 2: Awaiting User |
| gate_3_pending | Gate 3: Awaiting User |
| fast_bootstrap | Bootstrapping |
| fast_scout | Analyzing |
| fast_turbo | Turbo ⚡ |
| fast_execution | Implementing |
| fast_complete | Complete |
| complete | Complete |
| completed | Completed |
| cancelled | Cancelled |
| failed | Failed |
</Status_Script>

<Setup_Instructions>
Follow these steps to enable the OMB HUD. Claude Code has no plugin-level `statusLine` component,
so the entry lives in a settings file (https://code.claude.com/docs/en/statusline.md).

### Step 1: Locate the stable script path

Do NOT point at the plugin's versioned cache directory: `${CLAUDE_PLUGIN_ROOT}` changes on every
plugin update and old versions are deleted after 14 days. The SessionStart hook copies
`statusline.mjs` into the plugin's persistent data directory, which survives updates:

```
~/.claude/plugins/data/oh-my-beads-oh-my-beads/statusline.mjs
```

`oh-my-beads-oh-my-beads` is `${CLAUDE_PLUGIN_DATA}` for `oh-my-beads@oh-my-beads` (every character
other than a letter, digit, `_` or `-` becomes `-`).
If the file is missing (first session after install, hook not yet run), start a new session or
run `/reload-plugins`, then check again. Plugin developers using `claude --plugin-dir` can
point at `<repo>/scripts/statusline.mjs` instead.

### Step 2: Configure settings.json

Add the `statusLine` key to `~/.claude/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node /home/<user>/.claude/plugins/data/oh-my-beads-oh-my-beads/statusline.mjs",
    "padding": 0,
    "refreshInterval": 5
  }
}
```

Use the absolute path of the user's home directory. Preserve all other keys.

- `refreshInterval` (seconds, minimum 1) re-runs the script on a timer in addition to event updates.
  Set it for OMB: while Workers run as background subagents the main session can sit idle, and without
  a timer the `agents:` and `beads:` segments go stale. Omit it to update only on events.
- `padding` adds horizontal spacing; the script reads `COLUMNS` and drops trailing segments to fit
  `COLUMNS - 4`. If you set `padding`, the script does not subtract it, so keep the default `0`.

### Step 3: Project-scoped alternative

For a single project, put the same `statusLine` object in the project's `.claude/settings.json`.

### Step 4: Verify

- With no OMB session the HUD shows `[OMB#<version>] | idle` (`[OMB] | idle` when run from the data dir copy, which has no `plugin.json` beside it).
- Start an OMB session ("omb build me X") and the HUD shows mode, phase, context, etc.

### Troubleshooting

If the HUD does not appear:
1. `echo '{}' | node ~/.claude/plugins/data/oh-my-beads-oh-my-beads/statusline.mjs` should print one line and exit 0
2. Ensure `~/.claude/settings.json` is valid JSON
3. Check that Node.js 18+ is available
4. The script reads stdin JSON from Claude Code; when run manually, pipe `{}` as input
</Setup_Instructions>

<Implementation_Notes>
- Zero-dependency (only Node.js builtins)
- Never writes to stderr, never throws; always prints exactly one line ending in a newline and exits 0
- Self-contained (no sibling imports), so a lone copy in `${CLAUDE_PLUGIN_DATA}` runs
- Honors `COLUMNS`: trailing segments are dropped until the line fits `COLUMNS - 4`
- Reads stdin JSON from Claude Code (context_window, model, workspace.current_dir / cwd)
- Falls back to argv directory or cwd when no stdin is provided
- Uses non-breaking spaces for terminal alignment (same as OMC)
- Context bar uses block characters (█/░) with color thresholds
- Agent codes follow OMC's single-character pattern with model-tier coloring
- ANSI colors: green (normal), yellow (warning), red (critical), cyan (info), magenta (opus)
</Implementation_Notes>
