# Oh-My-Beads -- Multi-Agent Orchestration for Claude Code

Oh-My-Beads (OMB) is a Claude Code plugin that coordinates specialized agents through structured workflows. It splits complex features into dependency-tracked beads managed by beads_village MCP, routes each bead through the right agent (Scout, Architect, Worker, Reviewer), and enforces human-in-the-loop gates so nothing ships without your approval. Mr.Beads runs as Supervisor-Lead-Peer: the Master (Lead) is the only role that spawns agents and accepts work, Peers return structured handbacks, hooks refuse `done()` without a verdict bound to a frozen candidate, and a Supervisor observes and reports. For smaller fixes it offers a lightweight two-step path that skips the ceremony entirely.

## Quick Start

Just say `omb build me X` or `mr.fast fix Y` in Claude Code.

```
omb build me a REST API with auth        # Full 7-phase workflow
mr.fast fix the login validation bug     # Lightweight 2-step workflow
cancel omb                               # Cancel active session
/oh-my-beads:supervise                    # Observe a running Mr.Beads session (second terminal)
```

## Two Modes

### Mr.Beads -- Full Autonomous Workflow

Seven phases with three mandatory human-in-the-loop (HITL) gates. Designed for complex features, multi-file changes, and new systems.

- **Phase 1** -- Scout clarifies requirements via Socratic dialogue (Master spawns the Explorers first)
- **Gate 1** -- You approve locked decisions
- **Phase 2** -- Architect produces the implementation plan; Master persists it after Gate 2
- **Gate 2** -- You approve plan (with feedback loop)
- **Phase 3** -- Architect proposes beads for the current phase, Master creates them (`Risk` and `Disposition` on each)
- **Phase 4** -- Validation across 8 dimensions, spikes, bead polishing
- **Gate 3** -- You choose Sequential or Parallel execution
- **Phase 5** -- Workers implement, one bead each, and stop after `[DONE]`
- **Phase 6** -- Per bead: Master freezes the candidate with `[REVIEW-PLAN]`, spawns the Reviewer seats the risk needs, rules, records `[ACCEPT]`, then calls `done()`. A `verifier` runs batch verification. **Phase 6.5**: specialist seats review the whole round.
- **Phase 7** -- Summary and compounding (learning flywheel). Loop back to Phase 3 while phases remain.

Every Peer ends with a `HANDBACK: <Disposition> <RESULT>` block (`Engineer`, `Architect`, `Reviewer`, `Scout`, `TestEngineer`, `TestcaseAuthor`). Reviewer seats return `APPROVE` or `FINDINGS` (P1-P3). Only Master records `ACCEPT`, `CHANGES_REQUESTED` or `BLOCKED`.

#### Review selection

| Risk | Typical bead | Seats |
|------|--------------|-------|
| R0 | docs, comments, config text, container bead | none, with a recorded reason |
| R1 | single code bead | `reviewer` |
| R2 | 3+ files, shared interface, data format | `reviewer`, `verifier` |
| R3 | auth, secrets, crypto, permissions, hook code | `reviewer`, `verifier`, `security-reviewer` |

Selection is advisory. The hook enforces that a plan exists and every planned seat returned with `P1=0` before `done()`; the Supervisor lists deviations.

#### Supervisor

The Supervisor observes Master and writes `.oh-my-beads/history/<feature>/supervisor-<n>.md` (facts, findings P1-P3, open questions, no verdicts). It is never spawned by Master:

- A hook starts a detached headless run at every `[ROUND-CLOSE]` (default) and, if you opt in, at the three gates.
- You can run `/oh-my-beads:supervise` in a second terminal. `/oh-my-beads:supervise relay <text>` sends your words to Master as a `[RELAY]` message.
- A missing or logged-out `claude` binary makes the report `Status: FAILED`; the workflow is never blocked by it. `doctor omb` runs the pre-flight.

Config in `~/.oh-my-beads/config.json` (all optional):

```json
{
  "models": { "supervisor": "opus" },
  "supervisor": { "at": ["round"], "timeoutSec": 180, "maxBudgetUsd": 1, "bin": "claude" },
  "enforce": { "doneGate": "deny", "masterScope": "warn" },
  "review": { "skipMaxFiles": 1 }
}
```

`supervisor.at` takes `"round"` and/or `"gate"`; `[]` turns the Supervisor off. `enforce.doneGate` is `deny`, `warn` or `off`. `enforce.masterScope` is `deny`, `warn` (default) or `off`: it decides what happens when the main thread of an active Mr.Beads session edits source files itself.

### Mr.Fast -- Lightweight Workflow

Two steps, zero gates. Designed for bug fixes, small changes, and root cause analysis.

- **Step 1** -- Fast Scout analyzes codebase, asks 0-2 questions
- **Step 2** -- Executor implements, self-verifies, and reports

## Workflow Diagram

```
                           Mr.Beads (7-phase, SLP)
                           =======================

  User ──> keyword-detector ──> prompt-leverage ──> Bootstrap
                                                       |
          ┌────────────────────────────────────────────┘
          v
  Phase 1: Scout (requirements)
          |
      [GATE 1] ── user approves decisions
          |
  Phase 2: Architect (planning) + plan persistence
          |
      [GATE 2] ── user approves plan
          |
  Phase 3: Architect proposes beads, Master creates them
          |
  Phase 4: Validation (8 dimensions + spikes + polish)
          |
      [GATE 3] ── user chooses Sequential / Parallel
          |
  Phase 5: Worker(s) implement beads ── [DONE] <id>
          |
  Phase 6: [REVIEW-PLAN] ─> seats [APPROVE]/[FINDINGS] ─> [ACCEPT] ─> done()
          |
  Phase 6.5: specialist seats, round review
          |
  [ROUND-CLOSE] ─> Supervisor report ─> next phase (Phase 3) or Phase 7
          |
  Phase 7: Summary + Compounding
          |
         Done

  Supervisor (hook-started or /oh-my-beads:supervise): observes, writes reports, no verdicts


                           Mr.Fast (2-step)
                           ================

  User ──> keyword-detector ──> prompt-leverage ──> Bootstrap
                                                       |
          ┌────────────────────────────────────────────┘
          v
  Step 1: Fast Scout (analyze, 0-2 questions)
          |
  Step 2: Executor (reserve -> implement -> verify -> release)
          |
         Done
```

## Installation

Requires Claude Code 2.1.323 or later. The `network.hosts` entry in `plugin.json` needs 2.1.328 or later; older versions strip it with a warning and the plugin still works.

### One-step install

In Claude Code:

```
/plugin install oh-my-beads --marketplace Arayaki/oh-my-beads
```

From a shell: `claude plugin install oh-my-beads --marketplace Arayaki/oh-my-beads`.
Then run `/reload-plugins` and `setup omb` to initialize the workspace.

### Settings-based install

Add to your `~/.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "oh-my-beads": {
      "source": {
        "source": "github",
        "repo": "Arayaki/oh-my-beads"
      },
      "autoUpdate": true
    }
  },
  "enabledPlugins": {
    "oh-my-beads@oh-my-beads": true
  }
}
```

`autoUpdate` is off by default for third-party marketplaces; this turns on background updates
([docs](https://code.claude.com/docs/en/plugins/loading.md#which-marketplaces-and-plugins-auto-update)).
Then run `setup omb` in Claude Code.

### Updating

Run `update omb`, or by hand: `claude plugin marketplace update oh-my-beads` then
`claude plugin update oh-my-beads@oh-my-beads`, then `/reload-plugins` in your session.

### Local Development

1. Clone the repository
2. Start Claude Code with `claude --plugin-dir /path/to/OhMyBeads`. Claude Code does not scan a project directory for plugins, so the flag is required
3. Skills become available as `/oh-my-beads:<skill-name>`
4. A `--plugin-dir` plugin replaces an installed copy with the same name for that session
5. Run `npm run validate` (`claude plugin validate --strict .`) before committing

## What OMB runs on your machine

OMB is not a prompt-only plugin. When enabled it executes code with your user permissions
(not sandboxed; see [plugin security](https://code.claude.com/docs/en/plugins/security.md)):

- **Hooks (10 events)**, Node scripts in `scripts/` started from `hooks/hooks.json`: `UserPromptSubmit`, `SessionStart`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `PreCompact`, `SubagentStart`, `SubagentStop`, `SessionEnd`. They detect keywords, enforce per-role tool limits, gate `done()` on a recorded verdict, check each Peer's handback block, track subagents and write session state under `~/.oh-my-beads/`. With `supervisor.at` containing `round` or `gate`, a hook also starts a detached `claude -p --agent oh-my-beads:supervisor` process (read-only tools, one report file, budget from `supervisor.maxBudgetUsd`); set `supervisor.at` to `[]` to prevent it.
- **MCP server**: `npx -y beads-village@2.1.0` (from `.mcp.json`), the beads-village package from the npm registry, pinned to an exact version; needs python3 3.10+, br. It runs with `BEADS_WS` set to your project directory and provides task tracking and file locks. Check that it starts with `node scripts/mcp-probe.mjs` (`doctor omb` runs it).
- **Hook failure blocks tool calls.** The PreToolUse hook for `Bash`, `Monitor`, `PowerShell` and the beads tools is fail-closed (`onFailure: "block"`, needs Claude Code 2.1.295+), so a broken guard cannot let a bead write through. With the plugin enabled, a hook crash or a 5 s timeout (a missing or old `node`, a damaged plugin cache, a very slow host) blocks every Bash, Monitor, PowerShell and beads call in any project, not only in a Mr.Beads session. If calls are refused with a hook error: run `/reload-plugins`, check `node --version` (18+), run `doctor omb`, or disable the plugin for the project (`/plugin`) until it is fixed. `Write`, `Edit`, `Agent` and `AskUserQuestion` are not affected.
- **Peer Bash fence** (off by default): with `enforce.fence` set to `on` in `~/.oh-my-beads/config.json`, a Peer's Bash call in an active Mr.Beads session runs inside an OS fence (bwrap, else Landlock; Linux 5.13+) that keeps `.beads`, the whole OMB system root (`config.json` included), the plugin directory, `~/.claude`, `.mcp.json` and `.claude/settings*.json` read-only, whatever the spelling of the command. With no fence available a Peer's Bash is refused. Claude Code checks permission rules against the rewritten command, so the hook reads your Bash `deny` and `ask` rules from the user, project and managed settings itself and applies them to the Peer's own command (`PERMISSION-RULE:`); rules given on the command line are not seen. Any other call is allowed without a prompt. `doctor omb` reports `fence: on/off/unavailable`. Without the fence, the Bash guard is a blocklist for an honest model, not a sandbox.
- **Statusline copy** (optional): `SessionStart` copies `statusline.mjs` into the plugin data directory `~/.claude/plugins/data/oh-my-beads-oh-my-beads/`.

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `OMB_MAX_OUTPUT_CHARS` | (none) | Limit agent output size |

Session state is stored under `~/.oh-my-beads/projects/<hash>/` (runtime only, not committed): `session.json`, per-session `reviews/<bead-id>.json` and `supervisor.json`. Supervisor reports go to `.oh-my-beads/history/<feature>/supervisor-<n>.md`.

## Agent Roster

| Agent | Role | Writes Code | Model |
|-------|------|-------------|-------|
| Master (Lead) | Orchestrates the 7-phase workflow, spawns all Peers, records ACCEPT / CHANGES_REQUESTED / BLOCKED, calls `done()` | No | opus |
| Scout | Socratic requirements clarification (Phase 1) | No | opus |
| Fast Scout | Rapid codebase analysis for Mr.Fast | No | sonnet |
| Architect | Planning and bead proposals (Phases 2-3); Master creates the beads | No | opus |
| Worker | Implements a single bead with file locking (Phase 5) | Yes | sonnet |
| Reviewer | Review seat: `APPROVE` or `FINDINGS` per bead and per phase (Phases 4, 6, 6.5) | No | sonnet |
| Explorer | Fast codebase search | No | haiku |
| Executor | General implementation for Mr.Fast | Yes | sonnet/opus |
| Verifier | Independent correctness checks | No | sonnet |
| Code Reviewer | Deep code review | No | opus |
| Security Reviewer | OWASP-focused security audit | No | sonnet |
| Test Engineer | Writes and maintains test files only | Tests only | sonnet |
| Supervisor | Observes Master from outside, writes `supervisor-<n>.md`, no verdicts | Report file only | opus |

## Skills

| Skill | Purpose |
|-------|---------|
| `using-oh-my-beads` | Mr.Beads bootstrap and entry point |
| `mr-fast` | Mr.Fast bootstrap and entry point |
| `master` | Master Orchestrator (7-phase SLP Lead) |
| `scout` | Phase 1 -- Socratic exploration |
| `fast-scout` | Mr.Fast -- rapid analysis |
| `architect` | Phases 2-3 -- planning and decomposition |
| `worker` | Phase 5 -- single-bead implementation |
| `reviewer` | Phases 6-6.5 -- seat protocol for per-bead and round review |
| `validating` | Phase 4 -- 8-dimension pre-execution verification |
| `swarming` | Phase 5 (parallel) -- orchestrated concurrent workers |
| `compounding` | Phase 7 -- structured learning capture |
| `debugging` | Error recovery -- triage, reproduce, diagnose, fix |
| `supervise` | User-run Supervisor: observation report, `relay <text>` |
| `prompt-leverage` | Automatic prompt enhancement (both modes) |
| `cancel` | Cancel active session |
| `doctor` | Diagnose workspace health |
| `setup` | Initialize workspace and prerequisites |
| `update-plugin` | Update OMB through the Claude Code plugin CLI |
| `statusline` | Configure the OMB status line HUD |

## Prerequisites

- **Node.js 18+** -- all scripts are zero-dependency
- **beads_village MCP server** -- task tracking and concurrency management. It is the `beads-village` package (pinned to 2.1.0), fetched from the npm registry with `npx`, so the machine needs `npx`, `python3` 3.10+ and `br`, and access to `registry.npmjs.org`
- **Claude Code 2.1.323+** -- the plugin host environment (`engines` in `plugin.json`); 2.1.328+ for the `network.hosts` declaration

## Troubleshooting

Run the doctor skill to diagnose workspace issues:

```
/oh-my-beads:doctor
```

This checks plugin load state, beads_village connectivity (including the start probe `node scripts/mcp-probe.mjs`), the Peer Bash fence, state file integrity, environment switches, and agent definitions. It also checks the Supervisor pre-flight, that the beads server name matches the hook matcher (`beads` must be in the name), that `bv` is on PATH, and the `gate-blind` hook-health fact.

## Testing

```bash
npm test          # 911 unit, hook, SLP, fence & eval-harness tests (21 files)
npm run test:pi   # 427 pi-port host-isolation & contract tests
npm run validate  # claude plugin validate --strict .
```

`npm test` runs `test/run-tests.mjs` and every `test/*.test.mjs` in parallel (about 105 s). One file: `node test/<file>`. The tests cover keyword detection, persistent mode, tool enforcement, state management, handback verification, the done gate and review state, Supervisor launch and gate handshake, prompt leverage, failure tracking, session lifecycle, context guards, telemetry redaction, and v4 optimizations.

## Evaluation & Audit

Oh-My-Beads ships a committed evaluation and observability stack (`evals/` and `scripts/eval/`) covering Doc–Code Drift detection (`npm run eval:drift -- --strict`), hook cold-start latency (`npm run eval:bench-hooks`), adversarial hook-replay (`node scripts/eval/eval-behavioral.mjs --mode hook-replay`), a 50-case Seeded-Defect Reviewer Gold benchmark, a 25-task Behavioral suite with hidden tests, and paired statistical A/B comparison (`McNemar` + cluster bootstrap).

- Full playbook & pre-merge 2-axis audit workflow: **[docs/audit-and-eval.md](docs/audit-and-eval.md)**
- Corpora layout & quick commands: **[evals/README.md](evals/README.md)**

## License

MIT (see [LICENSE](LICENSE))
