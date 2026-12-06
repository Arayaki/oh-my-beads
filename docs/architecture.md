# Oh-My-Beads — AGENTS.md

> Multi-agent orchestration plugin for Claude Code.
> Uses **beads_village** as the single source of truth for task tracking, dependency management, and concurrency safety.
> All execution on the primary directory — **no git worktrees**.

## Modes

Oh-My-Beads has two execution modes:

| Mode | Keyword | Agents | HITL Gates | beads_village | Use For |
|------|---------|--------|------------|---------------|---------|
| **Mr.Beads** | `omb`, `oh-my-beads`, `mr.beads` | Master (Lead) → Peers: Scout, Architect, Worker (Engineer), Reviewer seats; Supervisor observes | 3 gates | Full (tasks + locks) | Complex features, multi-file changes, new systems |
| **Mr.Fast** | `mr.fast`, `mrfast` | Turbo: Executor only / Standard: Fast Scout → Executor | 0 gates | Turbo: locks only if needed / Standard: lite (locks) | Bug fixes, small changes, root cause analysis |

### Mr.Beads Flow (7-phase, with phase-at-a-time loop)

Master classifies intent first:
- **Trivial** → suggest Mr.Fast and stop
- **Simple** → compressed path (skip Scout, inline plan, single decomposition phase)
- **Complex** → full 7-phase flow

```
User prompt → keyword-detector → skill-injector → prompt-leverage (augment) → Master skill
Phase 0: Load learnings + project memory → Scout (Phase 1) → Gate 1
→ Architect planning + persistence (Phase 2) → Gate 2
→ Architect decomposition for current phase (Phase 3)
→ Validation (Phase 4) → Gate 3
→ Workers (Phase 5) → Per-bead review plan + seats + ACCEPT + done() (Phase 6) → Full review (Phase 6.5)
→ [ROUND-CLOSE → Supervisor report] → [loop back to Phase 3 if not final phase]
→ Summary + Compounding + Skill Promotion (Phase 7)
```

### Supervisor-Lead-Peer (SLP) Roles

Mr.Beads runs as Supervisor-Lead-Peer. The party that accepts work is never the party that wrote it, and the observer is not a child of Master.

```
Human (user): product, cost, irreversible actions, the 3 gates
  |  \
  |   Supervisor: observes Master, writes reports. No write, verdict, close or accept.
  |
Master (Lead): framing, topology, dependencies, integration, ACCEPT / CHANGES_REQUESTED / BLOCKED, done()
  |
Peers: Engineer | Architect | Reviewer | Scout | TestEngineer | TestcaseAuthor   (dispositions)
```

| Role | Who | Authority | Never |
|------|-----|-----------|-------|
| Human | the user | the 3 gates, scope, cost, cancel | |
| Supervisor | `agents/supervisor.md`, started by a hook or by the user (`/oh-my-beads:supervise`) | read state, transcripts and `.beads/`; write only its own `supervisor-<n>.md` | spawn, edit code, `reserve/claim/done/add/assign`, accept, give a verdict |
| Lead | Master (main thread) | spawn Peers, create beads, record verdicts, call `done()`, talk to the user, update `session.json` through `state-bridge.cjs` | write source code, review code, spawn the Supervisor. A prompt rule, also checked by the hook: a Master run as `--agent oh-my-beads:master` has `Edit`/`MultiEdit` denied and `Write` only under `<cwd>/.oh-my-beads/`. On a plain main thread (no `agent_type`, no `agent_id`) of an active Mr.Beads session touched within 12 h, `enforce.masterScope` decides for `Edit`/`MultiEdit` and for `Write`/`NotebookEdit` outside `.oh-my-beads/`: `warn` (default) allows with a `MASTER-SCOPE` warning, `deny` blocks, `off` is silent. The candidate void plus the Supervisor still catch what slips through |
| Peer | the other agent files | one bounded outcome per spawn, ends with a handback block | spawn anything, call `done()`, `add` or `assign` (the enforcer denies these for every subagent, as MCP tools (also `cleanup`, `defer`, `undefer`, `sync`, `doctor`, `reclaim`, `update`; `batch` is denied for every caller, Master included) and as `br`/`bd` CLI through `Bash`: a Peer may only run read subcommands such as `list`, `show`, `ready`. The Bash guard is a blocklist for ordinary commands, a guard for an honest model and not a sandbox. It does not see a program name built at run time (`b""r`, `$X$Y`), a script file over 64 KB or one changed after the check, an alias or function, a runner that is not on the scanned list (a quoted command for `tmux`, `screen`, `ssh`, `at`, `batch`, `su`, `parallel`, `watch`, `script`, `flock` and similar is scanned as a command line; `Monitor` is checked like `Bash`), or a tool other than `br`/`bd` that writes `.beads/*`. `.beads` is denied as a write target only (redirect, `rm`/`mv`/`tee`, the destination of `cp`, `sed -i`, `sqlite3` without `-readonly`, inline interpreter code, `git checkout/restore`), so `jq`, `cat` or `cp -r .beads /tmp/bk` still work; a Peer's `Write`/`Edit` there is denied. Read forms `br scheduler`, `br doctor` (no repair flag), `br coordination status` are allowed. The PreToolUse entry that matches `Bash`, `Monitor`, `PowerShell` and the beads tools has `onFailure: "block"` (Claude Code 2.1.295+): a hook crash or its 5 s timeout blocks the call (fail closed). The entry for `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Agent` and `AskUserQuestion` still fails open under load. Real isolation needs an OS sandbox, or `enforce.fence: on` for the `.beads` writes of a Peer's Bash, see the fence paragraph below), accept their own work, widen scope |

**Peer guard rules added by the fix-all round.**

- **File tools.** In an active Mr.Beads session a Peer's `Write`, `Edit`, `MultiEdit` and `NotebookEdit` are denied (`STATE-OWNER`) on `OMB_HOME`, `~/.claude`, `CLAUDE_PLUGIN_ROOT`, `<cwd>/.claude/settings*.json` and `<cwd>/.mcp.json`, by real path (a symlink does not help). Before, only the project state root was denied. Limit: with `claude --plugin-dir <this repo>` the plugin root is the repo, so a Peer cannot edit `scripts/` in that mode.
- **PowerShell.** A Peer's `PowerShell` call is denied without parsing (the Bash tokenizer cannot read it). Master gets a warning. Nothing changes outside an active Mr.Beads session (a Mr.Fast executor keeps `PowerShell`). The tool does not exist on Linux, so this is tested with simulated hook input only.
- **git.** For git a Peer may set only allowlisted keys (`user.name`, `user.email`, `color.*`, `core.quotepath` and a few yes/no keys); a key that names a program (`core.pager`, `core.editor`, `credential.helper`, `GIT_PAGER`, `EDITOR`) takes one bare program name (pagers also allow safe display flags such as `less -R` / `less -FRX`); every `!` alias must end in a known read command. A key outside the allowlist is denied even with a harmless value (`http.sslVerify=false`, `core.hooksPath=hooks`).
- **state-bridge.** `state-bridge.cjs write --data` lists the keys it dropped (`mode`, `active`) in `ignored` (PR-07 behaviour, now visible).
- **Keyword.** `skip ahead|right|directly|over|straight to omb ...` is a request for `omb`. `skip omb` still negates.
- **Boundary.** The Bash guard is a blocklist for an honest model. Closed by boundary, not fixed: `GIT_DIR`, `git -C`, `--git-dir`, a `.git/config` or `~/.gitconfig` written by a file tool or by a program the Peer runs, `PATH`, `GIT_EXEC_PATH`, a name or path built at run time (`at now < $PWD/f`, `exec <$PWD/f; sh`), `cat f | sh`, the Bash-side lexical `.beads` symlink, and any program the Peer writes and then runs. Only an OS sandbox closes them; `enforce.fence: on` does for the `.beads` and state-root writes (next paragraph).

**beads-village 2.1.0 tool authority.** `.mcp.json` pins `beads-village@2.1.0` (it lists 30 tools, 34 with the `bv` binary installed). In an active Mr.Beads session `pre-tool-enforcer.mjs` applies:

| Tool | Master | Peer (any subagent) | Why |
|------|--------|---------------------|-----|
| `batch` | denied | denied | runs other tools (`done`, `add`, `assign`, `msg`) inside one call, past every gate; no OMB skill uses it |
| `done`, `add`, `assign`, `cleanup`, `defer`, `undefer`, `sync`, `doctor` | allowed (`done` is gate-checked) | denied | Master-only bead authority |
| `reclaim`, `update` | allowed | denied | `reclaim` takes a claim from another agent; `update` rewrites plan, notes, acceptance |
| `village_tui` | allowed | denied | dashboard; not on the Peer allowlist |
| `init`, `ls`, `show`, `find`, `resume`, `claim`, `reserve`, `release`, `reservations`, `msg`, `inbox`, `search_messages`, `ack_message`, `status`, `search`, `stale`, `changelog`, `graph`, `bv_insights`, `bv_plan`, `bv_priority`, `bv_diff` | allowed | allowed, then narrowed by the role table (Scout, Architect and Reviewer: no `claim`/`reserve`; Worker: no `graph`) | the Peer allowlist |
| any other beads-village tool (a later release) | allowed | denied (fail closed until it is listed in `PEER_BV_ALLOW`) | a new tool must not start out open |

`beads-village` 2.x also changes three things OMB depends on: `inbox` hides the caller's own messages, and every subagent shares Master's MCP server, so verdict reads use `inbox(thread="<id>", all=true)`; `done`/`update`/`defer`/`undefer` work only on a bead claimed by the same agent id, which changes at every server start (a resumed session runs `reclaim()` after `NOT_OWNER`, see `skills/master`); and reserve paths must start at a literal directory (`src/**/*.py`, not `**/*.py`).

**Hooks.** `hooks/hooks.json` has two PreToolUse entries, both running `pre-tool-enforcer.mjs` with a 5 s timeout: `Bash|Monitor|PowerShell|mcp__.*beads.*` with `onFailure: "block"`, and `Write|Edit|MultiEdit|NotebookEdit|Agent|AskUserQuestion` without it. `Agent` and `AskUserQuestion` stay fail-open on purpose (a blocked `AskUserQuestion` would strand a gate). Because the shell entry runs before the hook knows whether a Mr.Beads session is active, a crash or a 5 s timeout of the hook (a missing or old `node`, a damaged plugin cache, a very slow host) blocks every Bash, Monitor, PowerShell and beads call in any project that has the plugin enabled. `doctor omb` and the README say what to do (`/reload-plugins`, check `node --version`, disable the plugin for the project).

**Fence (`enforce.fence`, `off|on`, default `off`).** With `on`, a Peer's Bash and Monitor call in an active Mr.Beads session is rewritten (`permissionDecision: "allow"` with `updatedInput`) to run inside `scripts/beads-fence.py`, which keeps these paths read-only for every process the Peer's shell starts, whatever the spelling (`sh -c`, `env -S`, a git alias, `HOME=`, base64, a copied `br`): `<cwd>/.beads` (and any `.beads` above it, `$BEADS_DIR`); all of the OMB system root (`~/.oh-my-beads` or `$OMB_HOME`: `config.json` with `enforce.fence`, the project state); the plugin (`$CLAUDE_PLUGIN_ROOT`, so `scripts/` cannot be rewritten; not when cwd is inside it, as with `claude --plugin-dir <this repo>`); `~/.claude` (or `$CLAUDE_CONFIG_DIR`); `<cwd>/.mcp.json` and `<cwd>/.claude/settings*.json`. Without these a Peer could write `{"enforce":{"fence":"off"}}` into `config.json` and close a bead on its next call (PR #5 review P1-1). A path that does not exist yet is protected by Landlock (it cannot be created) and not by bwrap (it cannot bind a missing path). The fence covers writes by the Peer's shell; it does not cover the MCP server, the file tools (hook-denied) or the programs listed next. `chmod`, a POSIX ACL (`setfacl -m u::--- session.json` is `setxattr("system.posix_acl_access")`) and other xattr changes are not writes to Landlock, so a Peer could make `config.json`, `OMB_HOME` or the session state unreadable, and unreadable state used to read as the defaults or as "no session", that is `fence: off` and no gates (PR #5 verify P1-1 and r4-verify P1-1: the same escape as a config write). The class is closed in three layers: (1) the Landlock backend installs a seccomp filter that returns EPERM for the `chmod`/`chown` family (`chmod`, `fchmod`, `fchmodat`, `fchmodat2`, `chown`, `fchown`, `lchown`, `fchownat`), the `setxattr` and `removexattr` families (`setxattr`, `lsetxattr`, `fsetxattr`, `setxattrat`, `removexattr`, `lremovexattr`, `fremovexattr`, `removexattrat`) and `io_uring_setup` (io_uring has setxattr ops), on x86-64 and arm64. Cost: a fenced Peer cannot `chmod +x`, `npm install` (bin links) and `git checkout` of an executable file fail there (use the Write tool and `git update-index --chmod=+x`); it cannot set extended attributes or ACLs either (`cp -a`, `tar --xattrs`, `rsync -X`, `setfacl`, `setfattr` fail); a program that needs io_uring falls back or fails. (2) `loadConfig` fails closed (`fence: on`, `doneGate: deny`) on any read error except ENOENT. (3) State that exists and cannot be read is never "no session": for a subagent's call, of every tool and not only Bash, the hook refuses with the path (`FENCE: <path> cannot be read ...`) when `OMB_HOME`, `config.json`, the project state dir, `session.json`, `sessions/`, the session dir, its `session.json`, `reviews/` or `hook-health.json` exists and cannot be read or searched (EACCES, EPERM); `OMB_HOME` that is a regular file is refused with that fact; a missing path (ENOENT) is the defaults or no session. The main thread (Master) gets a `STATE:` warning line only. bwrap needs no filter (`--ro-bind` refuses chmod and xattrs). It uses bwrap (`--ro-bind`) when user namespaces work, else Landlock, else nothing: then a Peer's Bash is denied with a `FENCE:` reason, never run unfenced. The blocklist runs first and stays the friendly message. Master's Bash is never fenced. Helpers: `scripts/fence.mjs` (`node scripts/fence.mjs --check` is `doctor omb` step A13). Limits:

- Not seen by the fence: processes the Peer's shell does not start itself (`at`/`batch`/`crontab`, `systemd-run`, `ssh`, `docker`/`podman`/`nsenter`, a running `tmux`/`screen` server). With the fence on, a Peer is denied these programs by name (`FENCE_LAUNCHERS` in `scripts/bash-beads.mjs`, found in command position, also behind a wrapper and inside `sh -c`). That list is a boundary for an honest model: a run-time name (`a=docker; $a ps`), `kubectl`, `unshare`, `bwrap` or `curl --unix-socket` to a daemon pass. The user's D-Bus is a way out (`busctl --user call org.freedesktop.systemd1 ... StartTransientUnit` starts a process outside the fence): `busctl`, `gdbus` and `dbus-send` are on the list, but a run-time name passes.
- MCP: the beads-village server writes through MCP outside the fence; that gate stays by tool name, `agent_id` and the role tables.
- File tools: `Write`/`Edit` under `.beads` and the state root stay hook-denied for Peers. `setup omb` offers `permissions.deny: ["Edit(.beads/**)","Write(.beads/**)"]` (asks first) for the native rule.
- A Peer can point `BEADS_DIR` or `--db` at a copy it can write; it cannot write the real `.beads`. Reads are not fenced.
- Platforms: Linux 5.13+ only. macOS, Windows and hardened Linux have no fence (`fence: unavailable` in `doctor omb` and at session start).
- Landlock backend: no create, remove or rename of an entry directly in the project root, its parents, `~/.oh-my-beads` or `$HOME` (use `Write` for a new top-level file); `no_new_privs` (no `sudo`). bwrap has neither limit but was tested with a stub only (user namespaces are blocked on the test host).
- `cd` and exported variables do not persist between a fenced Peer's Bash calls (each call is a new `bash -c`).
- Permission rules: Claude Code evaluates permission rules against the rewritten command, so a user's `Bash(...)` deny or ask rule would never match the fence form, and there is no way to pass `updatedInput` and keep the rules on the original text (hooks docs). So the hook reads the `deny` and `ask` rules of the user, project and managed settings itself (`scripts/perm-rules.mjs`) and answers `deny` (`PERMISSION-RULE:`) or `ask` for a Peer's original command before it wraps it; each piece of the command is normalised first, as Claude Code does, and the matcher errs towards a match: quotes and backslashes removed (`ec""ho`, `\echo`, `"echo"`), any whitespace (tab, `\`+newline) one space, leading redirections dropped, a directory on the command word dropped (`/bin/rm`), the wrappers `env` (options, `NAME=value`, `-S`), `sudo`, `doas`, `exec`, `time`, `command`, `nice`, `nohup`, `stdbuf`, `timeout`, `setsid`, `ionice`, `builtin`, `noglob`, bare `xargs` stripped, compound commands and `$(...)` split, here-document bodies not stripped (a body line that looks like a command is tried too: a false match costs a prompt, a skipped one a leak). A settings file with a BOM is read. A command of more than 5000 pieces is an `ask`. Verified against Claude Code 2.1.332 live (41 rows, `r3-verify.md`). Not read: rules given on the command line (`--disallowedTools`, `--settings`), in `~/.claude.json` or by an SDK `canUseTool`. Any other call gets `allow`, so the prompt an `allow` rule or the permission mode would raise is skipped for that Peer Bash call.

A **disposition** in the spawn prompt (`DISPOSITION: Engineer|Architect|Reviewer|Scout|TestEngineer|TestcaseAuthor`) types the work. It is not a new agent file.

| Disposition | Agent files | Result values |
|-------------|-------------|---------------|
| Engineer | `worker` | `DONE` |
| Architect | `architect` | `DONE` |
| Reviewer | `reviewer`, `code-reviewer`, `security-reviewer`, `verifier` | `APPROVE` or `FINDINGS` (P1-P3) |
| Scout | `scout`, `explorer` | `DONE` |
| TestEngineer | `test-engineer` | `DONE` |
| TestcaseAuthor | `architect` with `DISPOSITION: TestcaseAuthor` (beads tagged `testcases` only) | `DONE` |

Any Peer may also return `REOPEN_REQUEST`, `DEPENDENCY_REQUEST` or `BLOCKED`. `executor` and `fast-scout` belong to Mr.Fast and have no disposition.

**Handback block.** The last message of every Peer ends with `HANDBACK: <Disposition> <RESULT>` followed by `Key: value` lines. `subagent-stop.mjs` blocks once when the header is missing, a Reviewer `APPROVE` lacks `Counts: P1=0 ...`, or an Engineer `DONE` lacks `Commands` (`<cmd> => exit <n>`) or `Checks-After-Last-Write`. The wire format is Appendix W of `.oh-my-beads/plans/slp-adaptation.md`.

**Verdict flow (per bead).**
1. Worker sends `[DONE] <id>` with its handback and stops writing (candidate pause).
2. Master sends `[REVIEW-PLAN] <id>` with `Round`, `Bead-Risk`, `Risk`, `Seats`, `Reason`. The hook freezes the candidate (a sha256 of the bead's reserved paths) and returns it.
3. Master spawns the planned seats (`reviewer`, `verifier`, `security-reviewer`) with `BEAD`, `CANDIDATE`, `ROUND` labels and a neutral brief. Each seat sends `[APPROVE] <id>` or `[FINDINGS] <id>`.
4. Master rules on each finding and records `[ACCEPT] <id>`, `[CHANGES_REQUESTED] <id>` or `[BLOCKED] <id>`.
5. `done(id, msg="ACCEPT <candidate>")` is refused by a PreToolUse hook unless the plan exists, every planned seat returned this round with `P1=0`, `ACCEPT` is bound to the current candidate, and no write voided it. The hook checks the recorded `ACCEPT` and the candidate hash, not the `msg` text: `msg` is only the close reason.
6. After `CHANGES_REQUESTED`, Master resumes the same Worker with `SendMessage`, then sends a new `[REVIEW-PLAN]` with `Round + 1` (max 2 retries, then the debugging skill, then escalate).

**Review selection (advisory).** Each bead carries `Risk: R0|R1|R2|R3` and `Disposition:` in its description, set by the Architect:

| Risk | Typical bead | Seats (minimum) |
|------|--------------|-----------------|
| R0 | docs, comments, config text, container bead; at most 1 reserved file | none, with a recorded reason (`Seats-Returned: SKIPPED`) |
| R1 | single code bead, no shared interface | `reviewer` |
| R2 | 3+ files, shared interface, shared-mode reservation, data format | `reviewer` (with targeted `Verify Commands` enforced in handback) |
| R3 | auth, secrets, crypto, permissions, external effects, hook code | `reviewer`, `verifier`, `security-reviewer` |

The hook enforces only that a plan exists and its seats returned (`subagent-stop.mjs` additionally enforces a `Commands: <cmd> => exit <n>` line on `R2` `reviewer` handbacks and records round-keyed `verifier (MODE: batch)` completions into `hook-health.json` `batch_verifiers[k]`). The Supervisor lists deviations as facts and deterministically audits `batch_verifiers[k]` on every non-R0 `round-<k>` close (missing or failed batch verifier emits a P1 finding and escalates `hybrid` Supervisor to LLM). `Seats: none` is accepted for any risk when `Reason` is non-empty; the 20-character and R0-only rules are Master's, and the Supervisor reports a skip that breaks them. While no `msg()` has ever been seen the done gate is blind and only warns (fact `gate-blind`), so a session that never sends a message has no done gate for the main thread; a subagent is still denied.

**Supervisor.** It is never spawned by Master. Three mechanisms: hook checkpoints (facts in `reviews/<id>.json` and `supervisor/<n>.facts.json`), a hybrid round-close audit (`scripts/supervisor-audit.mjs` runs at `$0` before `preflight()` on clean `[ROUND-CLOSE]` rounds under default `supervisor.mode: "hybrid"` and escalates to a detached headless `claude -p --agent oh-my-beads:supervisor` on any anomaly, at the 3 gates when `gate` is in `supervisor.at`, or unconditionally when `supervisor.mode` is `"always"`), and the user-run skill `/oh-my-beads:supervise`. The report is `.oh-my-beads/history/<feature>/supervisor-<n>.md`: facts, findings (P1-P3), open questions, no verdicts. Master shows the report path at the next gate and answers every P1 item.

Config in `~/.oh-my-beads/config.json`: `profile` (`"balanced"|"max"|"economy"`, default `"balanced"`), `supervisor.at` (default `["round"]`; `[]` turns it off), `supervisor.mode` (`"hybrid"|"always"|"deterministic"`, default `"hybrid"`), `supervisor.timeoutSec` (180), `supervisor.maxBudgetUsd` (1), `supervisor.bin` (`claude`), `models.supervisor` (`sonnet` in `balanced`/`economy`, `opus` in `max`), `enforce.doneGate` (`deny|warn|off`), `enforce.masterScope` (`deny|warn|off`, default `warn`), `enforce.fence` (`off|on`, default `off`), `review.skipMaxFiles` (1).

### Mr.Fast Flow (tiered)

Keyword-detector classifies intent:
- **Turbo** (explicit file + approach) → single Executor, no Fast Scout, no beads_village init
- **Standard** (moderate fix) → Fast Scout → Executor (self-verifies), no mandatory review
- **Complex** (too large) → suggest Mr.Beads instead, no active session created

```
User prompt → keyword-detector → skill-injector → intent classification → prompt-leverage (augment, Light intensity)

Turbo:   → Executor (read → edit → verify → report)
Standard: → Fast Scout (0-2 questions) → Executor (reserve → implement → self-verify → release)
Complex:  → "Consider Mr.Beads" suggestion (no session started)
```

### Prompt Leverage (automatic, both modes)

Every keyword-triggered invocation automatically runs prompt-leverage to strengthen the
user's raw prompt before routing to agents. The augmented prompt includes:

| Block | Purpose |
|-------|---------|
| Objective | Task + success definition |
| Context | Intent preservation + assumptions |
| Work Style | Task type + intensity (Light/Standard/Deep) |
| Tool Rules | Task-specific tool guidance |
| Output Contract | Expected result format |
| Verification | Correctness checks |
| Done Criteria | When to stop |

Mr.Fast caps intensity at Light (speed over thoroughness).
Both the original and augmented prompts are passed to agents.

## Quick Start

```bash
# Mr.Beads — full workflow for complex features
omb build me a REST API

# Mr.Fast — quick fix for bugs and small changes
mr.fast fix the login validation bug

# Cancel either mode
cancel omb
cancel mrfast

# Learn from current session (Learner skill)
learn this

# Fetch external docs (External Context skill)
fetch docs for Stripe API

# Observe a running Mr.Beads session from a second terminal (Supervisor report)
/oh-my-beads:supervise

# Setup / diagnose workspace
setup omb
doctor omb
```

## The 7-Phase Workflow

The Master Orchestrator classifies intent first, then enforces phase ordering strictly.

### Intent Classification (before any phase)

| Intent | Signals | Action |
|--------|---------|--------|
| **Trivial** | Single file, fix typo, rename, < 10 lines | Suggest Mr.Fast and stop |
| **Simple** | 1-2 files, clear approach, no architectural decisions | Compressed path: skip Scout, inline plan, single decomposition phase |
| **Complex** | Multi-file, new system, unclear requirements | Full 7-phase flow |

### Full Flow (Complex)

```
Phase 0: Load Institutional Memory        [Master: read critical-patterns.md + domain learnings + project memory]
   ↓
Phase 1: Requirements & Clarification     [Scout]
   ↓
 GATE 1: User approves locked decisions
   ↓
Phase 2: Planning, Feedback & Persistence  [Architect + Master plan write]
   ↓
 GATE 2: User approves plan (with enhancement feedback, max 3 revisions)
   ↓
Phase 3: Team Init & Task Decomposition    [Architect proposes, Master add()s: phase-at-a-time beads + beads_village]
   ↓
Phase 4: Validation & Approval             [Validating skill: configurable depth + spikes + polishing]
   ↓
 GATE 3: User chooses Sequential or Parallel
   ↓
Phase 5: Execution                         [Worker(s) or Swarming skill]
   ↓
Phase 6: Per-Task Quality Review           [Master: review plan, Reviewer seats, ACCEPT, done(); verifier batch verify]
   ↓
Phase 6.5: Feature-Level Full Review       [Master spawns 3 seats: code-reviewer, security-reviewer, reviewer (learnings)]
   ↓
 [ROUND-CLOSE → Supervisor report; loop back to Phase 3 if not final phase]
   ↓
Phase 7: Final Summary & Compounding       [Master + Compounding skill + Skill Promotion]
```

---

## Phase Details

### Phase 0: Load Institutional Memory
*(Complex path only — skipped for simple path)*

**Agent:** Master (direct)

Before entering any phase, the Master builds LEARNINGS_CONTEXT from accumulated learnings:
- Reads `.oh-my-beads/history/learnings/critical-patterns.md`
- Greps `learnings/` for domain keywords from the user request
- Builds LEARNINGS_CONTEXT string injected into Scout and Architect prompts
- Project Memory summary (tech stack, hot paths, directives) is automatically injected by session-start hook

### Phase 1: Requirements & Clarification
*(Complex path only — skipped for simple path)*

**Agent:** Scout | **Skill:** `oh-my-beads:scout` (Master spawns 1-2 `explorer` first and passes `## Explorer Findings`; the Scout cannot spawn)

The Scout clarifies requirements through Socratic dialogue and ends with `HANDBACK: Scout DONE`:
- Reads `critical-patterns.md` (past learnings) to inform questions
- One question at a time (HARD-GATE: never batched)
- Communication standards: plain language, practical-first, scenario-first
- Domain classification: SEE | CALL | RUN | READ | ORGANIZE
- Uses domain-specific gray area probes (`scout/references/gray-area-probes.md`)
- Red Flags section: scope creep, contradictory requirements, under-specification
- Gray areas probed by impact priority
- Decisions locked as D1, D2, D3...

**Output:** `.oh-my-beads/history/<feature>/CONTEXT.md`

**HITL Gate 1:** User reviews and approves locked decisions before planning begins. The question's first line is `GATE 1`.

### Phase 2: Planning, Feedback & Plan Persistence

**Agent:** Architect (planning mode) | **Skill:** `oh-my-beads:architect`

The Architect:
1. Reads CONTEXT.md (locked decisions)
2. Researches codebase deeply (Master spawns the Explorers; if more research is needed the Architect returns `DEPENDENCY_REQUEST`)
3. AI-slop detection: catches scope inflation, premature abstraction, over-validation
4. Produces plan with stories, acceptance criteria, file scopes, risks

**For simple path:** Master writes a brief inline plan directly (no Architect spawn).

**Output:** Draft plan (returned to Master)

**HITL Gate 2:** The question's first line is `GATE 2` (a revision writes `GATE 2 <revision>`). User reviews the plan. Can approve, provide enhancement feedback (Architect revises, max 3 revisions), or start over.

**Plan Persistence (final step of Phase 2):**
After user approves, Master writes the plan to persistent storage:
- `.oh-my-beads/plans/plan.md` — canonical location
- `.oh-my-beads/plan.md` — top-level convenience copy

### Phase 3: Team Init & Task Decomposition (Phase-at-a-Time)

**Agent:** Architect (decomposition mode, proposes only) + Master (`add()`) | **beads_village:** `init()`, `add()`

1. Master initializes beads_village: `init(team="oh-my-beads", leader=true)`
2. Architect decomposes the **current phase's stories** into proposed beads (not the entire feature). Peers never call `add`; Master creates each bead:
   - `add(title, desc, typ, pri, tags, deps)` per proposal, by Master
   - Each description ends with `Risk: R0|R1|R2|R3` and `Disposition: Engineer|TestEngineer|TestcaseAuthor`
   - Dependencies declared via `deps=["issue:bd-N"]`
   - File scope isolation enforced; bead conflict detection (overlapping file scopes → split, dependency, or merge)
   - The handback returns `Is-Final-Phase: true|false` indicating whether more phases remain
3. Master verifies graph: `graph()`, `bv_insights()` (check for cycles)

**For simple path:** Only one phase exists, so `Is-Final-Phase` is always `true`.

### Phase 4: Validation & Approval

**Skill:** `oh-my-beads:validating`

Configurable-depth pre-execution verification:

**Lighter path** (< 5 beads): Fewer dimensions, fewer iterations, faster validation.
**Standard/Deep** (≥ 5 beads): Full verification with all 8 dimensions.

Context budget monitoring at 65% threshold — writes handoff and defers if exceeded.

1. **Structural verification** — Master spawns a Reviewer (`MODE: validate`); 8 dimensions, each `OK|ISSUE` (plan coherence, story coverage, decision coverage, dependency correctness, file scope isolation, context budget, verification completeness incl. `Risk`/`Disposition` on every bead, exit-state completeness). Overall result `APPROVE|FINDINGS`. Max 3 iterations.
2. **Spike execution** — time-boxed investigation for HIGH-risk items. YES → embed findings. NO → full stop, replan.
3. **Bead polishing** — graph health (`bv_insights`), priority alignment (`bv_priority`), execution tracks (`bv_plan`), deduplication, fresh-eyes bead review (subagent).
4. **Exit-state readiness** — confirms phase will be delivered if all beads close.
5. **Approval gate (HITL Gate 3)** — first line `GATE 3 <phase>`; structured summary + user chooses Sequential or Parallel.

Reference files (in the skill's `references/` folder, read through `${CLAUDE_SKILL_DIR}`): `plan-checker-prompt.md`, `bead-reviewer-prompt.md`

### Phase 5: Execution

**Agent:** Worker(s) | **Skill:** `oh-my-beads:worker` (sequential), `oh-my-beads:swarming` (parallel)

**Worker prompt persistence (HARD-GATE):** Before spawning each Worker, Master writes
the full assignment to `.oh-my-beads/plans/worker-{bead-id}.md` for compaction recovery and audit trail.

#### Sequential Mode
```
For each ready bead (in dependency order):
  1. Master picks first: ls(status="ready")
  2. Master writes worker-{bead-id}.md with full assignment context
  3. Worker spawned with single bead context
  4. Worker: claim() → reserve(paths, reason="bead:<id>") → implement → best-effort verify → handback + [DONE] <id> → stop
  5. → Phase 6: [REVIEW-PLAN] → seats → [ACCEPT] for this bead
  6. After [ACCEPT]: done(id, msg="ACCEPT <candidate>") → next bead
  7. On CHANGES_REQUESTED: resume the Worker with SendMessage (max 2 retries)
```

**Worker HARD-GATE constraints:**
- Must reserve files before editing (file scope adherence)
- Best-effort verification only (lint/syntax on changed files) — full build+test deferred to Reviewer batch merge
- Turn termination rules: must end with the `HANDBACK: Engineer DONE` block and a `[DONE] <id>` message, then makes no further writes until Master resumes it (a write after `[DONE]` voids the frozen candidate)
- Context budget monitoring with handoff on approaching limits

#### Parallel Mode (Swarming)

Invokes the swarming skill for orchestrated parallel execution:

```
Swarming Orchestrator:
  1. Confirm readiness: ls(status="ready"), bv_insights()
  2. Spawn a pool of self-routing Workers (2-4 concurrent), one bead each
  3. Each Worker: ls(status="ready") → claim() → reserve(paths, region, reason="bead:<id>") → implement → msg("[DONE] <id>", thread="bd-N") → release() → stop
  4. Orchestrator monitors: inbox(all=true), reservations(), handles file conflicts, spawns the next Worker for the next ready bead
  5. Per-bead review: Master sends [REVIEW-PLAN] and spawns the seats as each Worker completes
  6. On [ACCEPT]: done(id) → unblocks dependents
  7. On CHANGES_REQUESTED: resume the Worker with feedback (max 2 retries)
```

A swarm Worker handles **one** bead and stops after `[DONE] <id>`. A second bead would write after the freeze and void the first bead's candidate.

Swarming uses **shared locks with a `region`** for concurrent edits to different sections
of the same file. Messages are threaded by bead ID (`thread="bd-N"`) for organized communication.

Reference files (in the skill's `references/` folder, read through `${CLAUDE_SKILL_DIR}`): `worker-spawn-template.md`, `message-templates.md`

**Concurrency safety:** Entirely via beads_village:
- `reserve(paths)` — exclusive file locks
- `ls(status="ready")` — dependency-aware filtering
- `done(id, msg="ACCEPT <candidate>")` — hook-gated; auto-release + unblock dependents
- No advisory lock files. No git worktrees.

### Phase 6: Per-Task Quality Review + Batch Merge Verification

**Agent:** Master (plan, spawn, rule, accept) + Reviewer seats (`reviewer`, `verifier`, `security-reviewer`) | **Skill:** `oh-my-beads:reviewer`

Runs **per bead**, immediately after each Worker completes. Master sends `[REVIEW-PLAN]`, spawns the seats the bead's risk needs (none for an R0 skip with a recorded reason), and each seat reviews the frozen candidate:

| Dimension | Check |
|-----------|-------|
| Functional Correctness | All acceptance criteria met? |
| Code Quality | Follows existing patterns? Clean code? |
| Scope Adherence | Only modified in-scope files? |
| Decision Compliance | Honors locked decisions (D1, D2...)? |

**Verdicts:**
- Seat result: **APPROVE** or **FINDINGS** (P1-P3, `Counts: P1=<n> P2=<n> P3=<n>`). A seat never accepts.
- Master ruling: **ACCEPT** → `done(id, msg="ACCEPT <candidate>")` (any seat `P1 > 0` forbids ACCEPT)
- **CHANGES_REQUESTED** → resume the Worker with the findings (max 2 retries, then the debugging skill, then escalate)
- **BLOCKED** → Master escalates to the user

**No TDD mandate.** Focus on functional review, not test coverage.

**Batch Merge Verification (HARD-GATE):** After all per-bead rulings, Master spawns a `verifier` (`MODE: batch`) that runs
full project-wide build+test+lint+type-check and lists each command with its exit code. Workers only do best-effort verification
on their changed files — the `verifier` is responsible for comprehensive batch verification.
If batch verification fails, the responsible bead(s) are identified and Workers re-spawned.

### Phase 6.5: Feature-Level Full Review

**Agent:** Master spawns the seats | **Skill:** `oh-my-beads:reviewer` (seat prompts)

After ALL per-bead rulings and batch merge verification pass, Master spawns **up to 3 consolidated specialist seats** for cross-cutting analysis, selected by the round's maximum bead risk (all R0: skipped and recorded as `[ROUND-REVIEW]`; max R1: `code-reviewer` + learnings; R2/R3: all 3):

| Agent | Focus | Severity |
|-------|-------|----------|
| Code+Architecture (`code-reviewer`) | Simplicity, DRY, error handling, type safety, coupling, cohesion, API design, patterns | P1-P3 |
| Security+Tests (`security-reviewer`) | OWASP Top 10, secrets, supply chain, unit tests, edge cases, AC verification | P1-P3 |
| Learnings Synthesizer (`reviewer`, `MODE: learnings`) | Cross-reference with critical-patterns.md, flag new patterns | P3 (candidates) |

**Review findings become beads_village issues, created by Master (Peers never call `add`):**
- **P1** (blocking) → Must fix before Phase 7. Worker re-spawned.
- **P2/P3** (non-blocking) → Tracked as follow-up beads.

**Artifact verification (3-level):** EXISTS → SUBSTANTIVE → WIRED for all deliverables.

Reference files (in the skill's `references/` folder, read through `${CLAUDE_SKILL_DIR}`; Master passes the absolute path to a seat as `SEAT-INSTRUCTIONS`): `review-agent-prompts.md`, `review-bead-template.md`

**Phase-at-a-time loop-back check:**
After Phase 6/6.5 completes, Master sends `[ROUND-CLOSE] <feature> <k>` (the hook starts a Supervisor run when `round` is in `supervisor.at`), then:
- If `Is-Final-Phase` is `false` → loop back to Phase 3 (Architect decomposes next phase)
- If `Is-Final-Phase` is `true` → proceed to Phase 7 (summary & compounding)

### Phase 7: Final Summary & Compounding

**Agent:** Master (direct) + Compounding Skill

1. Verify all beads closed: `br list --json` (or `.beads/issues.jsonl`) shows no open bead. `ls(status="open")` alone is not enough: it returned nothing for an open issue in a spike (U18)
2. Write `.oh-my-beads/history/<feature>/WRAP-UP.md` — execution report, listing each `supervisor-<n>.md`, its P1 answers, and every R0 skip
3. **Invoke compounding skill** (`oh-my-beads:compounding`) for structured learning capture:
   - 4 parallel analysis agents (`explorer`, `MODE: analysis`): Pattern Extractor, Decision Analyst, Failure Analyst, Exit-State Auditor
   - Produces `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` with domain tags and an `anti_patterns:` list
   - Promotes critical findings to `.oh-my-beads/history/learnings/critical-patterns.md`
   - **Pruning:** When critical-patterns.md exceeds 50 entries, archives oldest 20 to `critical-patterns-archive.md`
   - **Skill Promotion:** Qualifying learnings (P1/Critical severity or actionable patterns) are promoted to `.oh-my-beads/skills/{slug}.md` after passing 3 HARD-GATE quality gates: Reusable, Actionable, Triggerable. Source field uses `source: compounding` to distinguish from manually created skills.
4. Clear session state

The compounding flywheel ensures each completed feature makes the next one faster:
- **Scout** reads critical-patterns.md at Phase 1 → asks sharper questions
- **Architect** reads critical-patterns.md at Phase 2 → avoids known pitfalls
- **Skill Injector** auto-discovers promoted skill files → injects matching knowledge into future prompts

---

## Mr.Fast Workflow

Mr.Fast is the lightweight mode for quick fixes and small changes. No planning, no mandatory review,
no HITL gates. Intent classification determines the execution path.

### Intent Classification

The keyword-detector classifies Mr.Fast prompts into three intents:

| Intent | Signals | Path |
|--------|---------|------|
| **Turbo** | Explicit file + line reference AND explicit approach | Single Executor, no Fast Scout, no beads_village init |
| **Standard** | Moderate fix description without explicit file+line | Fast Scout → Executor |
| **Complex** | Large-scope work (refactor entire, redesign, rebuild) | Suggest Mr.Beads instead (no active session) |

Ambiguous prompts default to Standard (the safer path).

### Turbo Path

**Agent:** Executor only | **No beads_village init**

For when the user provides specific file + approach (e.g., "mr.fast fix typo on line 42 of auth.ts"):
1. Executor reads target file(s)
2. Applies the specific change described
3. File locking (`reserve`/`release`) used only if needed
4. Self-verify: lint/build/test on changed files
5. Report results

### Standard Path (Fast Scout → Executor)

**Agent:** Fast Scout | **Skill:** `oh-my-beads:fast-scout`

The Fast Scout performs rapid codebase analysis:
- Reads relevant files using Glob/Grep/Read
- HARD-GATE: asks at most 2 clarifying questions (only if truly needed)
- HARD-GATE: never writes code
- Red Flags: scope creep, over-analysis, writing code
- Returns BRIEF.md with root cause, affected files, and fix plan

**Agent:** Executor

The Executor implements the fix:
1. Reads BRIEF.md for the fix plan
2. `reserve(paths)` — lock affected files via beads_village
3. Follows fix plan step by step
4. Self-verify: build/lint/test on changed files
5. `release()` — unlock files
6. Report results with file:line citations

### Execution Phase

**Retry:** Max 1 retry if Executor fails, then escalate to user.

### Mr.Beads Resume

`session-end.mjs` marks a session `active:false` (`deactivated_reason: session_ended`) and keeps its phase. On `resume` or `compact` with the same `session_id`, `session-start.mjs` sets it active again (`resumed_at`) when the mode is `mr.beads`, the phase is not terminal and the reason is `session_ended`. A cancel, a terminal phase, `startup`/`clear` or a new `session_id` stays inactive, and a live-phase session in that state gets an `OMB-STATE: INACTIVE ...` line (its gates are off).

### Mr.Fast Resume

If a Mr.Fast session is interrupted (`active=true`, `mode=mr.fast`), `session-start.mjs`
detects the interrupted session and offers to resume on next startup.

---

## Agent Roles

Agent definitions live in `agents/*.md`. Each file defines the agent's role, model, constraints, and protocol.

| Agent | Agent File | Skill | Writes Code? | beads_village Tools | Model (alias) | Effort / maxTurns |
|-------|-----------|-------|-------------|-------------------|-------|-------------------|
| **Master** (Lead) | `agents/master.md` | `oh-my-beads:master` | NO | init, add, ls, show, done, assign, update, reclaim, graph, bv_plan, bv_insights, reservations, doctor, msg, inbox | opus | high / — |
| **Scout** | `agents/scout.md` | `oh-my-beads:scout` | NO | (none) | opus | high / 40 |
| **Fast Scout** | `agents/fast-scout.md` | `oh-my-beads:fast-scout` | NO | (none) | sonnet | medium / 20 |
| **Architect** | `agents/architect.md` | `oh-my-beads:architect` | NO | (none; proposes beads, Master `add()`s) | opus | high / 60 |
| **Worker** | `agents/worker.md` | `oh-my-beads:worker` | YES | init, ls (ready), claim, show, reserve, release, msg | sonnet | medium / 100 |
| **Reviewer** | `agents/reviewer.md` | `oh-my-beads:reviewer` | NO | ls (validate mode), show, search, msg (review mode) | sonnet | medium / 40 |
| **Explorer** | `agents/explorer.md` | — | NO | (none) | haiku | low / 25 |
| **Executor** | `agents/executor.md` | — | YES | reserve, release | sonnet | medium / 80 |
| **Verifier** | `agents/verifier.md` | — | NO | show, msg (review mode) | sonnet | medium / 30 |
| **Code Reviewer** | `agents/code-reviewer.md` | — | NO | (none) | opus | high / 40 |
| **Security Reviewer** | `agents/security-reviewer.md` | — | NO | show, msg (review mode) | sonnet | medium / 40 |
| **Test Engineer** | `agents/test-engineer.md` | — | Test files only | init, ls (ready), claim, show, reserve, release, msg, inbox | sonnet | medium / 60 |
| **Supervisor** | `agents/supervisor.md` | `oh-my-beads:supervise` (user-run) | NO (report file only) | (none; `msg`, `inbox` only in the user-run skill) | opus | high / 25 |

**Spawning and enforcement (Claude Code subagent docs, https://code.claude.com/docs/en/sub-agents.md):**

- Every `Agent(...)` call passes `subagent_type="oh-my-beads:<role>"` so the agent file's `tools`/`disallowedTools`, `model`, `effort` and `maxTurns` apply, and the agent body is the system prompt. The call's `prompt` carries only the per-spawn task context.
- The per-call `model` parameter takes aliases only (`opus`, `sonnet`, `haiku`), never full model IDs or `inherit`.
- `disallowedTools: Agent` is set on roles that must not spawn (worker, executor, verifier, code-reviewer, security-reviewer, test-engineer, explorer, fast-scout). Scout, Architect, Reviewer and Supervisor cannot spawn either: only Master spawns Peers (the enforcer denies `Agent` for them, and denies an `Agent` call without `subagent_type`).
- Role-based hook enforcement reads the role from the hook input `agent_type` (for plugin agents the scoped name, e.g. `oh-my-beads:worker`), not from an environment variable.
- `CHANGES_REQUESTED`: Master resumes the existing Worker with `SendMessage` to its agent ID (first line `CHANGES_REQUESTED for <id> (round <n>):`), and re-spawns a Worker only if the ID is unavailable.
- beads-village tool names depend on where the server is registered: a plugin-bundled server exposes `mcp__plugin_oh-my-beads_beads-village__*`; a project `.mcp.json` entry exposes `mcp__beads-village__*`. Prose in this repo uses the short `mcp__beads-village__*` form.

**Skills (not agents, but invoked as skills):**

| Skill | Skill File | Phase | beads_village Tools | Model |
|-------|-----------|-------|-------------------|-------|
| **Validating** | `skills/validating/SKILL.md` | Phase 4 | ls, show, bv_insights, bv_priority, bv_plan, graph, add, done | sonnet (subagents) |
| **Swarming** | `skills/swarming/SKILL.md` | Phase 5 (parallel) | ls, show, done, reservations, msg, inbox, ack_message, bv_insights | sonnet (Workers) |
| **Compounding** | `skills/compounding/SKILL.md` | Phase 7 | (none — reads/writes learnings + skill files) | sonnet (`explorer` analysts) |
| **Debugging** | `skills/debugging/SKILL.md` | Error recovery | show, add, msg, inbox, bv_insights, reservations | sonnet |
| **Supervise** | `skills/supervise/SKILL.md` | On-demand (second terminal) | (none by default; `msg` for `relay`) | opus (Supervisor agent) |
| **Learner** | `skills/learner/SKILL.md` | On-demand | (none — reads conversation, writes skill files) | sonnet |
| **External Context** | `skills/external-context/SKILL.md` | On-demand | (none — uses WebSearch/WebFetch, writes context files) | sonnet (subagents) |

## Context Isolation

Sub-agents receive ONLY what they need:

| Agent | Receives | Does NOT Receive |
|-------|----------|-----------------|
| Scout | User request, feature slug, LEARNINGS_CONTEXT | Plans, beads, code |
| Architect | CONTEXT.md, handoffs, LEARNINGS_CONTEXT | Scout's conversation, other agents |
| Architect (decomposition) | plan.md, CONTEXT.md, phase scope | Scout/Architect planning conversations |
| Validating | Current phase beads + plan + CONTEXT.md | Scout/Architect conversations |
| Worker | Single bead (from worker-{bead-id}.md) + referenced decisions | Full plan, other beads, chat history |
| Swarming | Current phase beads + reservations + messaging | Scout/Architect conversations, source code |
| Reviewer seat (per bead) | `BEAD`, `CANDIDATE`, `ROUND`, mandate, facts, falsifiable questions | The Worker's identity, expected verdicts, earlier findings (first review), full plan, chat history |
| Reviewer seat (phase) | Git diff + CONTEXT.md + plan.md + closed beads | Scout/Architect conversations, session state |
| Supervisor | Facts file, `reviews/*.json`, transcripts (grep only), `.beads/issues.jsonl`, history files | Master's summaries; it never gets Master-written text |

## beads_village Lifecycle

```
init(team="oh-my-beads", leader=true)    # Master initializes
  → add(title, desc, deps, tags)         # Master creates beads from the Architect's proposals
  → ls(status="ready")                   # Master finds claimable work
  → claim()                              # Worker picks up bead
  → reserve(paths, reason="bead:<id>")   # Worker locks files
  → [Worker implements]                  # Code changes
  → msg("[DONE] <id>") + release()       # Worker reports, unlocks, stops
  → msg("[REVIEW-PLAN] <id>")            # Master freezes the candidate
  → [Reviewer seats verify]              # [APPROVE] / [FINDINGS]
  → msg("[ACCEPT] <id>")                 # Master records the verdict
  → done(id, msg="ACCEPT <candidate>")   # Master closes; hook-gated
```

## Concurrency Rules

1. **File locks via beads_village ONLY** — `reserve()` before editing, `release()` after
2. **Never create advisory lock files** — beads_village IS the lock manager
3. **Ready tasks only** — `ls(status="ready")` filters blocked beads
4. **One bead per Worker** — Workers don't claim multiple beads; a write after `[DONE]` voids the candidate
5. **Verdict before close** — `done()` needs a verdict bound to a frozen candidate (`[ACCEPT]` after seats returned with `P1=0`), or a recorded R0 skip with a reason. A hook refuses `done()` and `br close` otherwise
6. **No git worktrees** — all work on primary directory

## HITL Gates

| Gate | Between | User Approves | Blocking? |
|------|---------|--------------|-----------|
| Gate 1 | Phase 1 → 2 | Locked decisions (CONTEXT.md) | YES |
| Gate 2 | Phase 2 → 3 | Implementation plan (with feedback loop, max 3 revisions) | YES |
| Gate 3 | Phase 4 → 5 | Execution mode (Sequential / Parallel) | YES |

All gates are **mandatory and blocking**. The first line of every gate question is `GATE <n>` (`GATE 2 <revision>`, `GATE 3 <phase>`): a hook matches it to start or await a Supervisor run when `gate` is in `supervisor.at`, and then allows the question only when it names the report path `supervisor-<n>.md` and answers every P1 item. The default `supervisor.at = ["round"]` never blocks a gate question.

## Error Recovery

| Error | Action |
|-------|--------|
| Worker fails implementation | Re-spawn with failure context (max 2 retries → invoke debugging skill → escalate) |
| `CHANGES_REQUESTED` | Resume Worker with feedback via `SendMessage`; new `[REVIEW-PLAN]` with `Round + 1` (max 2 retries → invoke debugging skill → escalate) |
| `done()` refused (`DONE-GATE`) | Read the reason: missing plan, seat, `[ACCEPT]`, or candidate changed after review; fix that step, never bypass |
| Supervisor run `FAILED`/`TIMEOUT` | Report shows `Status: FAILED`; the gate is never blocked by infrastructure. Run `doctor omb` for the pre-flight |
| Full-review P1 findings | Master creates a fix bead, Worker re-spawned → re-review (max 2 iterations → escalate) |
| Batch merge verification fails | Identify responsible bead(s), re-spawn Worker(s), max 2 iterations → escalate |
| Build/test failure | Invoke debugging skill (triage → reproduce → diagnose → fix → learn) |
| beads_village error | `doctor()` → retry → if still fails, pause and report |
| Validation fails 3 iterations | Escalate to user with failing dimensions |
| Spike returns NO | Full stop → approach needs replanning |
| File lock conflict (parallel) | Swarming resolves: wait, release, or defer bead |
| Context budget exceeded | Write handoff, spawn fresh sub-agent |
| Swarm orchestrator context heavy | Checkpoint + broadcast pause + handoff |
| User cancels mid-session | Write state, clean up active beads |
| Phase-at-a-time loop cancel | Cancel signal respected between loop iterations |

## Priority Context & Remember Tags

Agents can persist critical knowledge across sessions and compactions using `<remember>` tags in their output.

### Priority Context (`<remember priority>`)

Wrap critical, must-never-forget information in `<remember priority>` tags:

```
<remember priority>Always run database migrations before deploying. Auth module uses JWT with 24h expiry.</remember>
```

- **Writes to:** `.oh-my-beads/priority-context.md` (project-level, committed to repo)
- **Behavior:** Replaces entire file content (max 500 chars)
- **Loaded:** Every session start, injected as `[Priority Context]` in additionalContext
- **Survives:** Sessions AND compactions (persisted to disk)
- **Use for:** Critical patterns, architecture decisions, safety constraints

### Working Memory (`<remember>`)

Wrap session-relevant findings in plain `<remember>` tags:

```
<remember>Found that the config module reads from both ENV and .env file, ENV takes precedence</remember>
```

- **Writes to:** `.oh-my-beads/history/working-memory.md` (project-level, committed to repo)
- **Behavior:** Appends with timestamp (never replaces)
- **Use for:** Investigation findings, discovered patterns, context for future sessions

### Usage Rules

- Any agent can use `<remember>` tags in tool output (Bash, Agent, etc.)
- `<remember priority>` is for truly critical context only — it replaces the entire priority file
- `<remember>` (without priority) appends and accumulates over time
- Processing happens in `post-tool-verifier.mjs` (PostToolUse hook)

## Directory Structure

```
OhMyBeads/                              # Plugin root (git repo)
├── .claude-plugin/
│   ├── plugin.json                     # Plugin manifest
│   └── marketplace.json                # Marketplace registry entry
├── package.json                        # npm package metadata
├── .mcp.json                           # MCP server config: beads-village from the npm registry, pinned to 2.1.0 (needs npx, python3 3.10+, br)
├── agents/                             # Agent role definitions
│   ├── master.md                       # Master Orchestrator agent
│   ├── scout.md                        # Scout (requirements) agent
│   ├── fast-scout.md                   # Fast Scout (Mr.Fast analysis) agent
│   ├── architect.md                    # Architect (planning) agent
│   ├── worker.md                       # Worker (implementation) agent
│   ├── reviewer.md                     # Reviewer (quality) agent
│   ├── supervisor.md                   # Supervisor (observer, report only) agent
│   ├── explorer.md                     # Explorer (fast search, compounding analysts) agent
│   ├── executor.md                     # Executor (general implementation) agent
│   ├── verifier.md                     # Verifier (independent checks) agent
│   ├── code-reviewer.md                # Code Reviewer (deep review) agent
│   ├── security-reviewer.md            # Security Reviewer (audit) agent
│   └── test-engineer.md                # Test Engineer (test files only) agent
├── hooks/
│   └── hooks.json                      # Event-driven hooks config
├── scripts/                            # Hook runtime scripts
│   ├── run.cjs                         # Hook wrapper (spawns .mjs scripts)
│   ├── helpers.mjs                     # Shared helpers (readJson, writeJsonAtomic, hookOutput)
│   ├── helpers.cjs                     # CJS shim of shared helpers (for persistent-mode)
│   ├── config.mjs                      # User config loader (models, supervisor, enforce, review keys)
│   ├── review-state.mjs               # Per-bead review state: candidate hash, W4 transitions, done-gate evaluation
│   ├── bash-beads.mjs                 # Bash tokenizer: finds br/bd calls and subcommands (Peer bead-write guard); git-config allowlist; `FENCE_LAUNCHERS` / `fenceEscapeLaunchers`
│   ├── fence.mjs                      # Peer Bash fence: targets, probe, wrap/unwrap, `--check` (doctor A13)
│   ├── beads-fence.py                 # Fence helper: bwrap or Landlock, keeps `.beads` and the OMB state root read-only
│   ├── perm-rules.mjs                 # The user's Bash deny/ask rules from the settings files, applied to a fenced Peer's original command
│   ├── mcp-probe.mjs                  # MCP start check: `initialize` + `tools/list` against `.mcp.json` (doctor/setup A4)
│   ├── supervisor-launch.mjs          # Supervisor launcher: pre-flight (cached 60 s), facts file, detached run, gate handshake, `--reserve` report number
│   ├── project-memory.mjs             # Project Memory: auto-detect tech stack, hot paths, directives, notes
│   ├── skill-injector.mjs             # UserPromptSubmit: auto-discover and inject learned skills
│   ├── keyword-detector.mjs            # UserPromptSubmit: keyword detection + intent classification + directive detection
│   ├── session-start.mjs              # SessionStart: bootstrap + resume (restores a Mr.Beads session ended by SessionEnd) + project memory + priority context
│   ├── pre-tool-enforcer.mjs          # PreToolUse: state-owner, bead CLI parser (`bash-beads.mjs`), done gate, review spawn, spawn rule, supervisor gate, then role tables (role from hook input agent_type)
│   ├── post-tool-verifier.mjs         # PostToolUse: failure detection, tracking, hot paths, <remember> tags, review state (reserve, writes, W2 messages, AP counters, round-close launch)
│   ├── post-tool-use-failure.mjs      # PostToolUseFailure: retry tracking & escalation
│   ├── persistent-mode.cjs            # Stop: autonomy engine (blocks premature stops)
│   ├── pre-compact.mjs                # PreCompact: checkpoint + handoff + project memory summary
│   ├── session-end.mjs                # SessionEnd: cleanup state, deactivate sessions, kill a running Supervisor
│   ├── prompt-leverage.mjs            # Prompt augmentation (imported by keyword-detector)
│   ├── subagent-tracker.mjs           # SubagentStart: subagent lifecycle tracking
│   └── subagent-stop.mjs             # SubagentStop: handback block checks (W1) + deliverable tracking
├── skills/                             # All skills at plugin root
│   ├── using-oh-my-beads/SKILL.md      # Bootstrap & entry point (manual invocation)
│   ├── mr-fast/SKILL.md                # Mr.Fast entry point (turbo/standard/complex paths)
│   ├── master/SKILL.md                 # Master Orchestrator (7-phase, intent classification, phase-at-a-time)
│   │   └── references/phase-{0..7}-*.md # Per-phase detail Master reads before each phase
│   ├── scout/                          # Phase 1: Socratic exploration
│   │   ├── SKILL.md                    # HARD-GATE tags, Communication Standards, Red Flags
│   │   └── references/
│   │       ├── gray-area-probes.md     # Domain-specific probe templates
│   │       └── discovery-template.md   # Structured discovery output template
│   ├── fast-scout/SKILL.md             # Mr.Fast: Rapid analysis (HARD-GATE tags, Red Flags)
│   ├── architect/SKILL.md              # Phase 2-3: Planning, AI-slop detection, phase-at-a-time decomposition
│   │   └── references/
│   │       ├── approach-template.md    # Structured approach template
│   │       └── phase-contract-template.md # Phase contract format
│   ├── worker/SKILL.md                 # Phase 5: Implementation (HARD-GATE, turn termination, best-effort verify)
│   ├── reviewer/SKILL.md              # Phase 6 seat protocol + Phase 6.5 specialist seat prompts (Master spawns the seats)
│   │   └── references/
│   │       ├── review-agent-prompts.md # 3 consolidated specialist prompts (Code+Architecture, Security+Tests, Learnings)
│   │       └── review-bead-template.md # Review finding bead format (P1/P2/P3)
│   ├── validating/                     # Phase 4: Pre-execution verification (configurable depth)
│   │   ├── SKILL.md                    # HARD-GATE, lighter path for <5 beads, 65% context budget
│   │   └── references/
│   │       ├── plan-checker-prompt.md  # 8-dimension structural checker
│   │       └── bead-reviewer-prompt.md # Fresh-eyes bead quality review
│   ├── swarming/                       # Phase 5: Parallel execution (shared locks, regions)
│   │   ├── SKILL.md                    # HARD-GATE on concurrency safety
│   │   └── references/
│   │       ├── worker-spawn-template.md # Self-routing Worker spawn template (one bead per Worker, regions)
│   │       └── message-templates.md    # beads_village messaging formats (thread parameter)
│   ├── compounding/                    # Phase 7: Learning flywheel (pruning, domain tags, skill promotion)
│   │   ├── SKILL.md                    # HARD-GATE, pruning at >50 entries, archive oldest 20, skill promotion
│   │   └── references/
│   │       ├── learnings-template.md   # YAML template with domain tags
│   │       └── learnings-retrieval-protocol.md # 5-step protocol for consuming learnings
│   ├── learner/                        # On-demand: Extract reusable knowledge from sessions
│   │   ├── SKILL.md                    # 3 quality gates, project/global skill file output
│   │   └── references/
│   │       └── skill-template.md       # Learned skill file template
│   ├── external-context/SKILL.md       # On-demand: Parallel web search for SDK/API docs
│   ├── debugging/SKILL.md              # Systematic debugging (triage → reproduce → diagnose → fix → learn)
│   ├── supervise/SKILL.md              # User-run Supervisor (observation report, relay)
│   ├── prompt-leverage/                # Automatic prompt enhancement
│   │   ├── SKILL.md
│   │   └── references/
│   │       └── framework.md            # Framework block definitions
│   ├── setup/SKILL.md                 # Workspace setup and configuration
│   ├── statusline/SKILL.md            # Status bar configuration
│   ├── update-plugin/SKILL.md         # Plugin update management
│   ├── cancel/SKILL.md               # Cancel active session
│   └── doctor/SKILL.md               # Diagnose workspace health
├── test/
│   ├── run-all.mjs                    # `npm test`: runs every test file in parallel (760 tests)
│   ├── helpers.mjs                    # Shared test harness and fixtures
│   ├── run-tests.mjs                  # Hook simulation tests (388)
│   ├── guard.test.mjs                 # Enforcer, Bash guard, done gate, candidate hash (133)
│   ├── supervisor.test.mjs            # Supervisor launcher and gate handshake (28)
│   ├── e2e-fix.test.mjs               # E2E-1 fixes B1-B8 and the resume x masterScope seam (28)
│   ├── docs.test.mjs                  # Checks of skill docs, reference paths per file type (12)
│   ├── g3-residuals.test.mjs          # Guard residuals of PR #3: F1, F2, PR3V-06, PR3-04..06, B1 warning, Monitor pin, R4 fixes: `$'..'`, `<>`, git config routes, R5 fixes: alias args, glued `<`, HOME, include.path (22)
│   ├── h-residuals.test.mjs           # Flow residuals of PR #3: BUG-2..5, PR3-03, doctor Step B1, late-phase-seat, skip-to negator (22)
│   ├── g4-bash-guard.test.mjs         # Bash guard structure: N1-N7, git config allowlist, stdin redirects, env prefixes, speed (32)
│   ├── e-enforcer.test.mjs            # Peer PowerShell, Peer file-tool paths, N8 keyword, F4 state-bridge `ignored` (11)
│   ├── f-fence.test.mjs               # Fence, `onFailure: block`, manifest hosts, Stop-hook audit, launcher deny, fence targets (OMB_HOME, plugin, ~/.claude), the user's Bash permission rules, normalised spellings, chmod/ACL/xattr and unreadable-state fail-closed, size cap, direct-path fence rows on the test state (40)
│   ├── r2-int.test.mjs                # Pinned `.mcp.json` (beads-village@2.1.0), session-start warning, `mcp-probe.mjs`, hook crash blocks (7)
│   ├── npm210.test.mjs                # beads-village 2.1.0 upgrade: batch gate, Peer allowlist, Master-only reclaim/update, docs rules (inbox all=true, resume, cancel, reserve paths), rows 20-24, two fix rounds of the PR #6 checks (25)
│   └── r3-fix.test.mjs                # PR #5 fix round: `sed`/`git` runners, git-key deny reason and yes/no keys, D-Bus launchers, `run-all` skip count, abbreviated git exec options, `sed e`, Supervisor `git -C`, `sed --e...`/`-f` (12)
├── .oh-my-beads/                       # Project workspace (committed to repo)
│   ├── priority-context.md             # Critical context loaded every session (max 500 chars)
│   ├── plans/plan.md                   # Approved implementation plan
│   ├── plans/worker-{bead-id}.md       # Worker assignment files (compaction recovery)
│   ├── skills/                         # Learned skill files (auto-discovered by skill-injector)
│   │   └── {slug}.md                   # Individual learned skills with YAML frontmatter
│   ├── context/                        # External documentation cache
│   │   └── {topic}.md                  # Fetched SDK/API docs (from external-context skill)
│   └── history/
│       ├── <feature>/CONTEXT.md        # Locked decisions
│       ├── <feature>/WRAP-UP.md        # Session summary
│       ├── <feature>/supervisor-<n>.md # Supervisor reports (observations, no verdicts)
│       ├── working-memory.md           # Accumulated working memory (<remember> tags)
│       └── learnings/                  # Compounding flywheel
│           ├── critical-patterns.md    # Promoted critical learnings (read at session start)
│           ├── critical-patterns-archive.md # Archived patterns (when >50 entries, oldest 20 moved here)
│           └── YYYYMMDD-<slug>.md      # Per-feature structured learnings
├── AGENTS.md                           # This file
└── .gitignore
```

### System-Level State (not committed)

```
~/.oh-my-beads/                          # System root (or $OMB_HOME)
├── config.json                          # User config: model overrides per agent role, supervisor/enforce/review keys
├── skills/                              # Global learned skills (cross-project)
│   └── {slug}.md                        # User-level skill files
└── projects/{hash}/                     # Per-project runtime state
    ├── session.json                     # Current phase, progress, reinforcement count
    ├── sessions/{session_id}/           # Mr.Beads session state (hook-owned; no role may Write here)
    │   ├── session.json                 # + feature_slug, slp.version
    │   ├── reviews/{bead-id}.json       # Per-bead review state (plan, seats, candidate, decision, AP flags)
    │   ├── hook-health.json             # msg_seen counter, polling flag, seq, rounds[k].review|close
    │   ├── supervisor.json              # Supervisor runs (status, PID, report path, 60 s pre-flight cache)
    │   └── supervisor/{n}.{facts.json,pid,log}, supervisor/{n}/transcripts/  # copies of the run's .jsonl transcripts (the only --add-dir)
    ├── tool-tracking.json               # Files modified, failures detected
    ├── subagent-tracking.json           # Spawned subagent lifecycle
    ├── checkpoint.json                  # Pre-compaction checkpoint
    ├── last-tool-error.json             # Last tool failure, retry count
    ├── cancel-signal.json               # Cancel signal with 30s TTL
    ├── project-memory.json              # Auto-detected tech stack, hot paths, directives, notes
    ├── injected-skills.json             # Session dedup: which skills already injected
    └── handoffs/                        # Phase transition context
        └── phase_<N>.md
```

## Power Features

### Project Memory

Cross-session knowledge persistence that auto-detects project environment and learns over time.

| Component | Description |
|-----------|-------------|
| **Auto-detection** | `scripts/project-memory.mjs` scans package.json, tsconfig.json, go.mod, Cargo.toml, pyproject.toml etc. to detect languages, frameworks, package manager, runtime, and build/test/lint/dev commands |
| **Hot Paths** | `post-tool-verifier.mjs` tracks file access frequency (Read/Edit/Write/MultiEdit tools). Bounded to 50 entries. Top 3 shown in summary |
| **User Directives** | `keyword-detector.mjs` detects patterns like "always use X", "never modify Y", "prefer Z over W" and adds to project memory |
| **Custom Notes** | Timestamped notes (max 20) with categories |
| **Session Injection** | `session-start.mjs` formats a 650-char tiered summary ([Environment], [Hot Paths], [Directives], [Notes]) and injects into every session's additionalContext |
| **Compaction Survival** | `pre-compact.mjs` includes project memory summary in systemMessage |
| **Auto-rescan** | If lastScanned > 24 hours, tech stack is rescanned while preserving user data |

Stored at: `~/.oh-my-beads/projects/{hash}/project-memory.json`

### Priority Context Notepad

Agents persist critical knowledge using `<remember>` tags in their output:

| Tag | Behavior | Storage |
|-----|----------|---------|
| `<remember priority>` | Replaces entire file (max 500 chars) | `.oh-my-beads/priority-context.md` |
| `<remember>` | Appends with timestamp | `.oh-my-beads/history/working-memory.md` |

Priority context is loaded every session start and survives compaction. Processing happens in `post-tool-verifier.mjs`.

### Skill Injector

Auto-discovers learned skill files and injects relevant ones into prompts.

| Feature | Detail |
|---------|--------|
| **Discovery** | Scans `{cwd}/.oh-my-beads/skills/` (project, high priority) and `~/.oh-my-beads/skills/` (global) |
| **Matching** | Case-insensitive substring match of trigger keywords against user prompt |
| **Scoring** | +10 per trigger match, sorted descending |
| **Cap** | Max 3 skills per prompt |
| **Session Dedup** | Tracks injected skills in `injected-skills.json` to prevent re-injection |
| **Override** | Project skills override global skills with the same name |
| **Quiet** | OMB_QUIET=2 suppresses injection output |

Hook: `skill-injector.mjs` (UserPromptSubmit, runs after keyword-detector)

### Learner Skill

Extracts reusable, codebase-specific knowledge from the current session into learned skill files.

- Triggered by: "learn this", "save this", "remember this pattern", or `/oh-my-beads:learner`
- **3 HARD-GATE quality gates**: Not Googleable, Codebase-Specific, Real Effort
- Writes skill files to `{cwd}/.oh-my-beads/skills/{slug}.md` (project) or `~/.oh-my-beads/skills/{slug}.md` (global)
- Skill files follow YAML frontmatter format with `name`, `description`, `triggers[]`, `source: learned`, `tags[]`
- Auto-discovered by skill-injector on future prompts

### Compounding Skill Promotion

The compounding skill (Phase 7) can auto-promote qualifying learnings into skill files.

- **Promotion candidates**: P1/Critical severity findings, or patterns with specific error messages + file paths + actionable fixes
- **3 HARD-GATE quality gates**: Reusable, Actionable, Triggerable (same rigor as Learner)
- Promoted skill files use `source: compounding` to distinguish from manually created ones
- Creates files in `{cwd}/.oh-my-beads/skills/{slug}.md`

### Configurable Agent Models

Users can select a model profile (`"balanced"` default, `"max"`, or `"economy"`) and/or override individual roles via `~/.oh-my-beads/config.json`:

```json
{
  "profile": "balanced",
  "models": {
    "master": "sonnet",
    "scout": "sonnet",
    "fast-scout": "haiku",
    "architect": "opus",
    "worker": "sonnet",
    "reviewer": "sonnet",
    "explorer": "haiku",
    "executor": "sonnet",
    "verifier": "sonnet",
    "code-reviewer": "sonnet",
    "security-reviewer": "sonnet",
    "test-engineer": "sonnet",
    "supervisor": "sonnet"
  },
  "supervisor": { "at": ["round"], "mode": "hybrid", "timeoutSec": 180, "maxBudgetUsd": 1, "bin": "claude" },
  "enforce": { "doneGate": "deny", "masterScope": "warn", "fence": "off" },
  "review": { "skipMaxFiles": 1 }
}
```

- Module: `scripts/config.mjs` — exports `loadConfig(host?)`, `getModelForRole(role, hostOrOpts?)`, `getSupervisorConfig(host?)`, `getEnforceConfig(host?)`, `MODEL_PROFILES`, `DEFAULT_PROFILE`, `DEFAULT_MODELS`
- Profiles: `balanced` (default — `opus` on `architect` planning and `R3` `code-reviewer`; `sonnet` on `architect` decomposition/testcases/lite and most roles; `haiku` on `explorer`, `fast-scout`, and `trivial` `executor`), `max` (`opus` on `master`, `scout`, `architect`, `code-reviewer`, `supervisor`; no downgrades), `economy` (`sonnet` ceiling with `haiku` on `explorer`, `fast-scout`, and `trivial` `executor`; no `opus` escalations)
- 4-tier resolution in `getModelForRole(role, { host, mode, risk })`: (1) explicit user `models[role]` in `config.json`, (2) profile mode/risk rule, (3) `MODEL_PROFILES[profile][role]`, (4) fallback `"sonnet"`
- Values must be model aliases (`opus`, `sonnet`, `haiku`): the Agent tool `model` parameter does not accept full model IDs. Agent frontmatter uses the same aliases
- Missing config returns defaults; invalid/unreadable JSON fails closed (`enforce.fence: "on"`, `doneGate: "deny"`)
- Each agent .md file documents that its model can be overridden via config

### External Context Skill

Fetches SDK/API documentation via parallel web searches.

- Triggered by: "fetch docs for X", "find docs for X", or `/oh-my-beads:external-context`
- Decomposes query into 2–5 search facets
- Spawns parallel document-specialist subagents (each with WebSearch + WebFetch)
- Synthesizes results into a structured document with citations
- Saves output to `.oh-my-beads/context/{topic}.md`
- **HARD-GATE**: Never fabricate documentation — every fact must have a citation URL

---

## Prerequisites

- **beads_village MCP server** — must be installed and configured
- **Claude Code** — the plugin host environment (v1.0+)

The `using-oh-my-beads` bootstrap skill validates prerequisites on session start.

## Installation

### Option 1: Add as marketplace (recommended)

Add to your `~/.claude/settings.json`:
```json
{
  "extraKnownMarketplaces": {
    "oh-my-beads": {
      "source": {
        "source": "github",
        "repo": "Arayaki/oh-my-beads"
      }
    }
  },
  "enabledPlugins": {
    "oh-my-beads@oh-my-beads": true
  }
}
```

### Option 2: Local development

1. Clone the repo
2. Claude Code auto-discovers `.claude-plugin/plugin.json` in the working directory
3. Skills become available as `/oh-my-beads:<skill-name>`

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **OhMyBeads** (15858 symbols, 48696 relationships, 300 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze` in terminal first.

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## When Debugging

1. `gitnexus_query({query: "<error or symptom>"})` — find execution flows related to the issue
2. `gitnexus_context({name: "<suspect function>"})` — see all callers, callees, and process participation
3. `READ gitnexus://repo/OhMyBeads/process/{processName}` — trace the full execution flow step by step
4. For regressions: `gitnexus_detect_changes({scope: "compare", base_ref: "main"})` — see what your branch changed

## When Refactoring

- **Renaming**: MUST use `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` first. Review the preview — graph edits are safe, text_search edits need manual review. Then run with `dry_run: false`.
- **Extracting/Splitting**: MUST run `gitnexus_context({name: "target"})` to see all incoming/outgoing refs, then `gitnexus_impact({target: "target", direction: "upstream"})` to find all external callers before moving code.
- After any refactor: run `gitnexus_detect_changes({scope: "all"})` to verify only expected files changed.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## Tools Quick Reference

| Tool | When to use | Command |
|------|-------------|---------|
| `query` | Find code by concept | `gitnexus_query({query: "auth validation"})` |
| `context` | 360-degree view of one symbol | `gitnexus_context({name: "validateUser"})` |
| `impact` | Blast radius before editing | `gitnexus_impact({target: "X", direction: "upstream"})` |
| `detect_changes` | Pre-commit scope check | `gitnexus_detect_changes({scope: "staged"})` |
| `rename` | Safe multi-file rename | `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` |
| `cypher` | Custom graph queries | `gitnexus_cypher({query: "MATCH ..."})` |

## Impact Risk Levels

| Depth | Meaning | Action |
|-------|---------|--------|
| d=1 | WILL BREAK — direct callers/importers | MUST update these |
| d=2 | LIKELY AFFECTED — indirect deps | Should test |
| d=3 | MAY NEED TESTING — transitive | Test if critical path |

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/OhMyBeads/context` | Codebase overview, check index freshness |
| `gitnexus://repo/OhMyBeads/clusters` | All functional areas |
| `gitnexus://repo/OhMyBeads/processes` | All execution flows |
| `gitnexus://repo/OhMyBeads/process/{name}` | Step-by-step execution trace |

## Self-Check Before Finishing

Before completing any code modification task, verify:
1. `gitnexus_impact` was run for all modified symbols
2. No HIGH/CRITICAL risk warnings were ignored
3. `gitnexus_detect_changes()` confirms changes match expected scope
4. All d=1 (WILL BREAK) dependents were updated

## Keeping the Index Fresh

After committing code changes, the GitNexus index becomes stale. Re-run analyze to update it:

```bash
npx gitnexus analyze
```

If the index previously included embeddings, preserve them by adding `--embeddings`:

```bash
npx gitnexus analyze --embeddings
```

To check whether embeddings exist, inspect `.gitnexus/meta.json` — the `stats.embeddings` field shows the count (0 means no embeddings). **Running analyze without `--embeddings` will delete any previously generated embeddings.**

> Claude Code users: A PostToolUse hook handles this automatically after `git commit` and `git merge`.

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
