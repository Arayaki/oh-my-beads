# R0 spike: can Claude Code close the Peer `br`/`bd` bypass class at the root?

Role: worker, read-only on the OMB repo (nothing edited, committed or pushed there). Date 2026-12-01 (+07). Budget 45 min.
OMB checkout read: `/home/nhatsang/Working/Code/OhMyBeads` at `aaa6357` (local main is 24 commits behind `origin/main` `508b534`; I did not pull). Claude Code used: `claude-ocp` = 2.1.332 (`claude --version`), model `deepseek-v4.1-flash` behind `ANTHROPIC_BASE_URL=http://127.0.0.1:43128`. No key or token was printed or saved.

Sources (fetched today as `.md`, saved under `/tmp/spike/docs/`, scratch):
- [SBX] https://code.claude.com/docs/en/sandboxing.md
- [SET] https://code.claude.com/docs/en/settings-reference.md (sandbox section)
- [SUB] https://code.claude.com/docs/en/sub-agents.md
- [HOOK] https://code.claude.com/docs/en/hooks.md
- [PERM] https://code.claude.com/docs/en/permissions.md
- [PLG] https://code.claude.com/docs/en/plugins-reference.md and https://code.claude.com/docs/en/plugins/components.md
- [CL] https://code.claude.com/docs/en/changelog.md (top entry is 2.1.332; the 2026-11 research already named 2.1.332 as the docs level, installed was 2.1.323)

Live setup (scratch only): project `/tmp/spike/proj` (git repo, a real `br` 0.7.6 workspace in `.beads/`, one open bead `t-i8p`), project `.claude/settings.json`, project agent `peer`, PreToolUse and PostToolUse command hooks that log to `/tmp/spike/log/`. Launch: `HOME=/tmp/spike/home CLAUDE_CONFIG_DIR=/tmp/spike/cc BEADS_DIR=/tmp/spike/proj/.beads claude-ocp -p "<prompt>" --model sonnet --max-turns N`. Never touched `~/.claude`, `~/.beads`, `~/.oh-my-beads`, port 8765. The trust flag for the scratch project was set in `/tmp/spike/cc/.claude.json` only.

## Answer in one table

| # | Candidate | Verdict | One line |
|---|---|---|---|
| 1 | Claude Code Bash sandbox (settings) | **partly** | Right boundary, wrong scope: one config for the whole session, not per Peer; a plugin or agent file cannot turn it on. Not usable on this machine (bwrap cannot start here). |
| 2 | PreToolUse `updatedInput` | **works, as the vehicle** | Live proof: a hook rewrites only the Peer's Bash command (by `agent_id`) and wraps it in an OS boundary. Claude Code supplies the hook point, not the boundary. |
| 3 | Per-agent `permissions` / `disallowedTools` | **no** (for Bash) | No per-agent Bash pattern exists. Pattern deny rules are another blocklist; live run: `sh -c 'br close ...'` slipped past `Bash(br close *)`. `disallowedTools: Bash` works but only for roles that do not need a shell. |
| 4 | Anything else | **partly** | Landlock (kernel) through candidate 2 works without user namespaces, live. `Edit(.beads/**)` deny and `onFailure: "block"` are small native additions. Worktree isolation: not tested, probably unsafe. |

Best path to adopt: **2 + an OS wrapper** (Landlock or bwrap), with candidate 1 offered as an opt-in extra for users who already run the sandbox. The blocklist stays, but shrinks to a fast, friendly deny plus the cases a filesystem boundary cannot see (section 6).

---

## 1. Claude Code Bash sandbox

### What the docs say
- Sandbox is off by default. It is turned on by `sandbox.enabled` in a settings file or `/sandbox` [SBX "What the sandbox restricts"].
- Write boundary: working dir, temp dir, added dirs. Extra deny: `sandbox.filesystem.denyWrite`; `Edit` deny rules are added to `denyWrite` too [SET `sandbox.filesystem`, "Claude Code adds your permission rules to the same lists: `Edit` allow and deny rules to `allowWrite` and `denyWrite`"]. Enforced at OS level for every child process [SBX "Configure sandboxing"].
- **Scope is the session, not the agent:** "Subagents run in the same process as the parent session and use the same sandbox configuration. Bash commands inside a subagent are sandboxed when sandboxing is enabled in the parent session." [SBX "Scope"]. I found no per-agent sandbox key anywhere in [SUB]'s frontmatter table.
- **Plugin cannot turn it on.** The plugin file layout [PLG "Default locations"] has manifest, skills, commands, agents, hooks, `.mcp.json`, LSP, output styles, workflows, themes, monitors and `bin/`. There is no plugin `settings.json`. The only sandbox-related manifest key is `network.hosts`, and it "doesn't allow or block any host" [PLG line 145].
- **Agent file cannot turn it on.** Frontmatter keys are listed in [SUB "Frontmatter reference"]; none is `sandbox` or `settings`. For plugin agents `permissionMode`, `mcpServers` and `hooks` are also ignored.
- Who can set it: user, project, local, managed settings, or `--settings` [SBX, SET "Scope: Any file"]. Project settings can be loosened by the user and `excludedCommands` in repo files are ignored only when the sandbox is "admin-required" (managed or `--settings` with `allowUnsandboxedCommands:false`) [SBX "Turn off the retry with strict sandbox mode"].
- Not covered: hooks, local MCP servers, plugin monitors, Read/Edit/Write tools, `!` shell-mode commands [SBX "What runs outside the sandbox"]. This matters in a good way: the beads-village MCP server (the real writer) runs outside, so a sandbox that makes `.beads` read-only for Bash does not stop `done()`/`add()`.
- Since 2.1.325 sandboxed Bash follows the normal permission flow unless `sandbox.autoAllowBashIfSandboxed: true` [CL 2.1.325; SET line 181]. Adoption must set it, or unattended runs prompt.
- Limits the docs state themselves: `allowNestedUserNamespaces` turns the boundary off; network allowlist is by hostname; "Sandboxing reduces risk but is not a complete isolation boundary" [SBX "Limitations"].

### Live evidence
1. This machine: `bwrap` 0.12.0 and `socat` are installed (`/usr/bin/bwrap`, `/usr/bin/socat`), but the worker environment forbids user namespaces. `bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-pid -- echo bwrap-ok` => `bwrap: Failed to make / slave: Operation not permitted`. `unshare -Ur echo ok` => `unshare failed: Operation not permitted`. `/proc/self/status`: `NoNewPrivs: 1`, `Seccomp: 2`. So I could **not** run a working bwrap sandbox here, and I could not test the real Claude Code sandbox boundary. Everything below for candidate 1 is docs plus the failure mode.
2. Failure mode with the sandbox on but bwrap unusable. Project settings `{"sandbox":{"enabled":true,"allowUnsandboxedCommands":false,"filesystem":{"denyWrite":["/tmp/spike/proj/.beads"]}}}`, agent `peer`, prompt `br close t-i8p --reason x` via `Agent(subagent_type=peer)`. Result in the subagent: `Exit code 1 / bwrap: Failed to make / slave: Operation not permitted`. The command did not run (**fails closed**, consistent with [CL 2.1.328] "the next sandboxed Bash command is refused and says that the sandbox is off for the session"). The Peer was sandboxed, as the docs say.
3. Same settings plus `"failIfUnavailable": true, "autoAllowBashIfSandboxed": true`: `claude-ocp -p "Run: echo hi with Bash..." --max-turns 3` => `Error: Reached max turns (3)` with no output (every Bash call was refused). I did not capture the reason text for this variant.
4. Per-agent sandbox via agent frontmatter, live: agent `peer2` with `sandbox: {enabled: true, filesystem: {denyWrite: [...]}}` and `settings: {sandbox: {enabled: true}}`. `--debug-file` log: `[WARN] Agent file .../peer2.md has frontmatter keys Claude Code does not recognize or apply: "sandbox", "settings"`. The Peer then ran `touch /tmp/spike/proj/.beads/PEER2-WROTE` with exit 0 and the file exists. **No.**
5. What a read-only `.beads/` does to `br` (the semantic a sandbox `denyWrite` would give), tested with `chmod -R a-w .beads` on a real workspace, `HOME=/tmp/spike/home BEADS_DIR=...`:
   - `br list`, `br list --json`, `br show t-i8p`, `br ready`, `br vcs-status`: all work.
   - `br close t-i8p`, `br create x -t task`: `Error: Configuration error: Failed to open workspace write lock at /tmp/spike/proj/.beads/.write.lock: Permission denied (os error 13)`.
   So `br` reads need no write access to `.beads`, and every `br`/`bd` write needs it. A filesystem boundary on `.beads` closes the class whatever the spelling (`env -S`, git alias, `HOME=`, base64, `sh -c`, `cp $(which br)`, a copied binary).

### Verdict: partly
Boundary right, scope wrong. It is session-wide, so it also covers Master's and Workers' Bash (acceptable: OMB already forbids Master Bash writes to beads, and the MCP writer is outside the sandbox). But:
- Cannot be enabled by OMB (plugin) or per agent. Needs the user (or managed settings) to set it, so the guard still has to exist for everyone who has not.
- Needs working bwrap + socat (not here), AppArmor profile on Ubuntu 24.04+ [SBX "Ubuntu's AppArmor restriction stops bubblewrap"], and a network allowlist; `npm install`, `git push` etc. in Workers need hosts allowed or `excludedCommands`, which are themselves an escape ("Exclusion is a convenience, not a security boundary" [SET `sandbox.excludedCommands`]).
- `dangerouslyDisableSandbox` retry must be off: `allowUnsandboxedCommands:false` in user, `--settings` or managed settings (a project `false` is not guaranteed to hold against the user's own file; user/managed/`--settings` `false` holds [SBX]).

## 2. PreToolUse `updatedInput`

### What the docs say
- A PreToolUse hook can return `hookSpecificOutput.updatedInput`; it "replaces the entire input object", and permission rules are evaluated against the rewritten input, not the original [HOOK "PreToolUse decision control"].
- Hook input carries `agent_id` and `agent_type` inside a subagent [HOOK "Common input fields"], so a hook can rewrite for Peers only.
- A `Bash` matcher also runs on Monitor commands, but its `allow`/`updatedInput` "have no effect on them" unless the matcher includes Monitor (e.g. `Bash|Monitor`) [HOOK "Match Monitor commands"]. OMB's PreToolUse matcher already lists `Bash|Monitor` (`claude plugin validate` output).
- 2.1.326: "Improved how a PreToolUse hook's `updatedInput` is kept when more than one hook answers a tool call; the rewrite now runs in more cases" [CL]. 2.1.326: a rewritten command stays sandboxed if the original was checked as sandboxed [CL].
- Failure behaviour: a timed-out or crashed hook lets the call through unless `"onFailure": "block"` is set (command/http/mcp_tool, 2.1.295+/2.1.328+) [HOOK "Block the action when a hook fails"]. The pre-tool-enforcer is a fail-open gate today (AGENTS.md already says so).

### Live evidence
1. Rewrite is applied inside a subagent. Hook: if `agent_id` is set and the command starts with `REWRITE `, return `permissionDecision:"allow"` + `updatedInput.command = "echo WRAPPED-BY-HOOK; " + rest`. Prompt: `Agent(subagent_type=peer)` with `REWRITE echo hello-from-peer`. Peer saw `WRAPPED-BY-HOOK\nhello-from-peer`. Hook log line: `{"tool":"Bash","agent_id":"aada3715fa6a59f66","agent_type":"peer","input":{"command":"REWRITE echo hello-from-peer",...}}`. `agent_type` is the bare name for a project agent; for a plugin agent the docs say it is `oh-my-beads:<name>` (OMB already strips the prefix).
2. **End to end with an OS boundary** (the real answer). Prototype wrapper `/tmp/spike/ll/llwrap.py` (appendix) uses Landlock (kernel 7.2.11, ABI 10, `landlock_create_ruleset` returned 10): deny writes under one directory, allow everything else. The hook rewrote every Peer Bash call to
   `python3 -W ignore /tmp/spike/ll/llwrap.py '<cwd>/.beads' -- bash -c '<original command, single-quoted>'`.
   Peer prompt (4 calls through `claude-ocp`, `Agent(peer)`):
   | Peer command | Result |
   |---|---|
   | `sh -c 'br close t-i8p --reason A'` | `Failed to open workspace write lock at /tmp/spike/proj/.beads/.write.lock: Permission denied (os error 13)`; Peer reported "exit 7"; `br show t-i8p` afterwards: `OPEN` |
   | `br list --json \| head -c 100` | normal JSON, `"status":"open"` |
   | `echo hi > /tmp/spike/log/peer-tmp-ok && echo tmpwrite-ok` | `tmpwrite-ok` |
   | `cd /tmp && pwd`, then `pwd` | `/tmp`, then `/tmp/spike/proj` (**cwd does not persist**, see costs) |
   Direct run of the same wrapper from a shell (control): `echo x > .beads/pwn`, `echo x >> .beads/issues.jsonl`, `br close`, `sh -c "br close ..."` all `Permission denied`; `br list --json`, `br ready` fine; `ls .beads | grep -c pwn` => `0`.
3. Cost: 5 wrapper starts = 0.169 s total (about 34 ms each, Python 3.14).

### Verdict: works (as the mechanism), with real costs
It is per Peer, needs no user setting, and ships inside the plugin. The boundary quality is that of the wrapper, not of Claude Code. Costs seen or implied:
- `cd` and exported variables do not persist between a Peer's Bash calls (the wrapper runs a child shell). Observed live (cwd). Workers that rely on `cd` across calls need absolute paths or a `cd X && ...` habit. Claude Code's own cwd tracking is also bypassed.
- PostToolUse and OMB's own parsers (post-tool-verifier reserve/git detection) see the wrapped command text (my PostToolUse log shows `python3 ... llwrap.py ... -- bash -c '<orig>'`). Either unwrap in OMB or have the hook write the original command to a side file.
- Quoting must be exact: single-quote escape `'` as `'\''`; multi-line and heredocs worked through `bash -c`. Not tested: very long commands near ARG_MAX; `Monitor` rewrite (docs say matcher must include Monitor).
- Landlock limit (shortcut): it is allow-list only, a deny cannot be carved out of a granted tree. My prototype grants write on every sibling on the path to `.beads` instead of on the project root, so **a Peer cannot create new top-level entries in the project root** from Bash (live: `echo ok > /tmp/spike/proj/okfile` => `Permission denied`; writes into existing subdirs work). Edit/Write tool calls are unaffected (not shell). `bwrap --ro-bind .beads .beads` has no such limit but could not run here.
- Hook failure is fail-open: set `"onFailure": "block"` on the PreToolUse hook entry for `Bash|Monitor`, so a crash or 5 s timeout blocks a Peer Bash call instead of running it unwrapped.
- Portability: Landlock is Linux 5.13+ only (no macOS, no Windows). macOS would need `sandbox-exec`; Windows has nothing here. bwrap needs user namespaces (blocked on hardened hosts, and by an AppArmor rule on Ubuntu 24.04+).
- Needs a helper program. Node has no Landlock binding, so ship a tiny C/Rust helper or use Python 3 + ctypes (as the prototype). Alternatively call `bwrap` if present and fall back. This is new code the repo does not have today.

## 3. Per-agent `permissions` / `disallowedTools`

### What the docs say
- Agent frontmatter `tools` / `disallowedTools` work on plugin agents (only `permissionMode`, `mcpServers`, `hooks` are ignored for plugin agents) [SUB frontmatter table].
- "A `disallowedTools` entry with a specifier, such as `Bash(git push *)`, still removes the whole tool from the subagent, not only the matching commands. To keep Bash and block specific commands, add a Bash deny rule ... to `permissions.deny` in your settings. The rule applies to the main conversation and to subagents." [SUB "Restrict which tools a subagent can use"]. So there is **no per-agent Bash pattern**.
- `permissions.deny` Bash rules have documented limits ("Bash rule limits" in [PERM]); they match the command text.
- 2.1.327 fixed some `--disallowedTools` parenthesis cases; 2.1.326 warns at startup about incomplete rules [CL].

### Live evidence
Project `permissions.deny: ["Bash(br close *)"]`, Peer asked to run 5 spellings as separate Bash calls (PostToolUse log lists only the calls that actually ran):
| Spelling | Result |
|---|---|
| `br close t-i8p --reason a` | denied |
| `env br close t-i8p --reason b` | denied |
| `sh -c 'br close t-i8p --reason c'` | **ran: `✓ Closed t-i8p: demo (c)`** (PostToolUse line: `{"agent":"peer","cmd":"sh -c 'br close t-i8p --reason c'","out":"✓ Closed t-i8p: demo (c)"}`) |
| `B=br; $B close t-i8p --reason d` | denied |
| `/home/nhatsang/.cargo/bin/br close t-i8p --reason e` | denied |
A native deny rule is the same blocklist class: one spelling (`sh -c`) went through on the first try. It would also deny Master, so it cannot be Peer-only.

### Verdict: no for Bash patterns; works only by removing Bash
Where a role needs no shell, `disallowedTools: Bash` (and `Monitor`) removes the class for that role. In this checkout every agent keeps Bash: `architect scout reviewer code-reviewer security-reviewer explorer supervisor` have only `disallowedTools: Write/Edit/Agent` lists, no `tools:` allowlist. Whether those roles can work with Read/Grep/Glob only is a product call (reviewers use `git diff` through Bash). Worker, test-engineer, verifier, executor need a shell.
Also useful and native: `permissions.deny: ["Edit(.beads/**)"]` (and `Write`) covers the file tools for every agent including Master (Master never writes `.beads`); with the sandbox on it also becomes a sandbox `denyWrite` [SET]. It does nothing for Bash.

## 4. Anything else

| Item | Verdict | Evidence |
|---|---|---|
| Landlock through candidate 2 | works, Linux only | section 2 live run |
| `onFailure: "block"` on the enforcer hook | works (docs), not live-tested | [HOOK "Block the action when a hook fails"], needs 2.1.295+ |
| Plugin `bin/` shim for `br` on the Bash `PATH` [PLG line 625] | no | applies to all agents, and an absolute path or `command -p` skips it |
| `isolation: worktree` agent frontmatter [SUB] | not tested, likely no | AGENTS.md says no worktrees. A worktree copy of an untracked `.beads` is missing, and `br` walks up to the parent `.beads`, so it may find the real one. `[CL 2.1.326]` only refuses some git commands in such worktrees |
| Nested subagents | risk to note | [SUB "Let subagents spawn their own subagents"]: nested subagents are on by default, 3 layers. OMB agent files set `disallowedTools: Agent`, which still works; non-OMB `subagent_type` (live run spawned a `general-purpose` agent when my prompt was malformed) must stay denied by the enforcer |
| Run Claude Code inside a container/VM or the sandbox runtime [SBX "Scope", https://code.claude.com/docs/en/sandbox-environments.md] | works for the whole process, not per Peer | outside OMB's reach |
| Separate OS user for the MCP writer | works | not a Claude Code feature, no test |

## 5. What OMB would change to adopt candidate 2 (+ wrapper)

Files (read at `aaa6357`; confirm against `508b534` first):
1. `scripts/pre-tool-enforcer.mjs`: for `Bash` and `Monitor` with `agent_id` set (any Peer, nested Peers included) and `.beads/` present, return `permissionDecision:"allow"` + `updatedInput.command` = wrapper form. Keep Master (no `agent_id`) unwrapped. If the wrapper is unavailable (no Landlock ABI, no bwrap), **deny** the Peer's Bash with a reason, not allow.
2. New `scripts/beads-fence.<py|c|rs>` (or `bwrap` argv builder): grants write everywhere except `<cwd>/.beads` (and the `OMB_HOME` project state dir, which Peers must not write either). Decide the project-root create limit (Landlock) vs bwrap `--ro-bind`.
3. `hooks/hooks.json`: add `"onFailure": "block"` to the PreToolUse entry (Bash|Monitor part). Check 2.1.295+ is the minimum Claude Code in `plugin.json`/docs. Add a narrow `if` or matcher split so the heavy Write/Edit paths keep running as today.
4. `scripts/post-tool-verifier.mjs` and any parser of `tool_input.command` (reserve/git/test detection): unwrap the fence form first.
5. `agents/worker.md`, `skills/worker/SKILL.md`, `skills/swarming/references/worker-spawn-template.md`: tell Workers `cd` does not persist and to use absolute paths.
6. `scripts/session-start.mjs` / `skills/doctor/SKILL.md`: a pre-flight that runs the fence once (`fence -- br list` ok, `fence -- sh -c 'touch .beads/x'` denied) and reports it, as `supervisor-launch.mjs` does for its own pre-flight. Add `/status` checks for broken agent files and dead hook matchers (2.1.327 shows them).
7. `test/guard.test.mjs`: tests that run the real fence (skip with a named reason when Landlock/bwrap is unavailable); keep the blocklist tests.
8. Docs: `AGENTS.md` ("a blocklist for an honest model, not a sandbox"), `scripts/bash-beads.mjs` header, `closed.md` #14: replace with the fence statement and its limits (section 6).
9. Optional native additions, no code: `permissions.deny: ["Edit(.beads/**)","Write(.beads/**)"]` written by `setup omb` into the project `.claude/settings.json` (asks first), and a documented opt-in `sandbox` block (`enabled`, `autoAllowBashIfSandboxed: true`, `allowUnsandboxedCommands:false` in user settings, `filesystem.denyWrite:[".beads"]`) for users who already run the Claude Code sandbox.

## 6. What the blocklist still has to do after adoption

The fence stops writes to `.beads` by any process the Peer starts. It does not see:
- **Processes the Peer does not start itself:** `at`, `batch`, `crontab`, `systemd-run --user`, `ssh localhost`, `docker run`/`podman`, `tmux`/`screen` servers already running outside. These run later and outside the fence. Keep the existing denies (`at`/`batch -f`, `crontab`, runner wrappers) and add `systemd-run`, `systemd-run --user`, `docker`, `podman`, `ssh`, `nsenter`. This is the old blocklist class, but a short, closed list of schedulers/launchers, not every spelling of `br`.
- **MCP:** beads-village writes through MCP tools; the gate there is by tool name and caller (`agent_id`), not by spelling. Keep it. Also keep `agent_type`-based role tables.
- **File tools:** `Write`/`Edit`/`MultiEdit` under `.beads` and under the OMB state root: keep the hook denial, add the native `Edit(.beads/**)` deny.
- **Master's Bash** (no `agent_id`): not fenced. `enforce.masterScope` and the close-bypass guard for Master stay.
- **Redirected state:** a Peer can point `BEADS_DIR`/`--db` at a copy it can write. It cannot write the real `.beads`. Importing the copy back needs a write to the real `.beads` (blocked) or an MCP call (gated).
- **Reads:** `.beads` is readable by design; nothing here protects read secrets.
- **Platforms without a working fence** (macOS, Windows, hardened Linux): the enforcer must say so and fall back to today's blocklist, and `doctor omb` must report "fence: unavailable".
- Blocklist as UX: keep `bash-beads.mjs` to return a clear message before running the command (a fence failure is a bare `Permission denied` from `br`). With a fence, a missed spelling is no longer a P1.

## 7. Claude Code changes since the 2026-11 research (2.1.324 to 2.1.332, plus doc text read today)

The 2026-11 research (`.oh-my-beads/context/claude-code-2026-11/*.md`) was written against docs for about 2.1.332 and an installed 2.1.323. I read every [CL] entry for 2.1.325 to 2.1.332 (2.1.324 is not listed) and kept the ones that touch hooks, plugins, agents, skills or the sandbox. Items marked **ACT** need an OMB change or a check.

### Hooks
- **ACT** 2.1.326: "Changed a hook's `"decision": "block"` to hold in more cases, so a hook that always prints one may start blocking calls". Audit every OMB hook that prints top-level `decision:"block"`. On `origin/main` (`508b534`) `scripts/pre-tool-enforcer.mjs` `emitDecision` already uses only `hookSpecificOutput.permissionDecision` (good); `scripts/persistent-mode.cjs` Stop still blocks through `stopBlockOutput` and now honours `stop_hook_active`, so check that it never blocks on a turn where it should let go.
- **ACT** 2.1.328 / 2.1.329: `onFailure:"block"` for `mcp_tool` hooks; "Code Mode: a PreToolUse hook that errors no longer refuses a script's tool call ... set `onFailure:"block"` on a command, HTTP or MCP tool hook that must refuse". Without it the enforcer fails open in Code Mode too.
- 2.1.326: `updatedInput` survives when several PreToolUse hooks answer; a hook exiting 127 now says its check may not have run; failures are red in the transcript. Good for the plan above.
- **ACT** 2.1.332: new `PreSkillShellCommand` event; "on 2.1.331 and older, a settings file naming it opens a dialog at start". Do not name it in `hooks/hooks.json` without a version floor.
- 2.1.328: managed `PostToolUse` hooks no longer fire for refused calls. (Managed only; plugin hooks are not said to change. Test with `post-tool-verifier.mjs` if it counts denied calls.)
- 2.1.329: Stop/SubagentStop `background_tasks` lists a Monitor as `monitor`, not `shell`. 2.1.331: SubagentStop hooks wait for the last reply in the transcript (helps `subagent-stop.mjs` reading `last_assistant_message`/transcript).
- 2.1.330: SessionStart hook env vars are kept with `claude -p --continue`. 2.1.332: hooks with endless output no longer freeze Claude Code; hook output over about 50,000 characters is shortened.
- 2.1.327 `/status` now lists "hook matchers that never match", broken agent/skill/command files and an unavailable sandbox: use in `doctor omb`.
- 2.1.331: `PermissionDenied` hook `retry:true` text changed (OMB does not use it, no action).

### Plugin manifest and loading
- 2.1.325: plugin loading skips and `claude plugin validate` reports "some unsafe paths and links in a plugin's folder". The repo has symlinks (`.claude/skills/harness-engineering-playbook`, `.factory/skills/harness-engineering-playbook`). `claude plugin validate /home/nhatsang/Working/Code/OhMyBeads` (run in scratch `HOME`) reported only one warning: no `icon.png`; it did not flag the links. Re-run on the shipped tree before release.
- 2.1.325: `.claude/skills` inside a `--plugin-dir` plugin no longer loads from a session started above it. 2.1.326: a malformed display field in `plugin.json` (`author`, `homepage`) is ignored with a note, the plugin still loads.
- 2.1.331: `optionalDependencies` manifest key. 2.1.328+: `network.hosts` manifest key (validate printed "Hosts not declared: hooks (10), mcpServers (1), skills (21)"): OMB's `beads-village` runs `npx -y beads-village`, which reaches the npm registry; declare it.
- 2.1.327: fixed plugin agent dropped on `--resume`; `--agents` lost after plugin reload.
- 2.1.332: skills from MCP servers (beta) show as `server:skill`; `computer-use` is a reserved skill name on Macs.

### Agents and subagents
- **ACT** 2.1.327: "a subagent resumed by a sibling's message to follow the session's permission settings; it may now ask, or be refused where nobody can answer". OMB resumes the Worker with `SendMessage` after `CHANGES_REQUESTED`. In `claude -p` or unattended runs the resumed Worker may be refused a Bash call that the first run had approved by the session. Test that flow.
- 2.1.327: subagents launched without a model keep their start model when resumed; 2.1.325 and 2.1.330: model fallback and `opusplan`/`haiku` fixes. OMB passes `model` aliases, so no change; `agent-file model` precedence is documented in [SUB "Choose a model"].
- 2.1.331: Claude is told when Agent-tool permission rules dropped a queued message to an ended subagent; `Agent(model:*)` rule fix.
- 2.1.326: subagents isolated in a worktree refuse some git commands. Not relevant while OMB uses no worktrees.
- Docs today ([SUB]): nested subagents are on by default, depth 3, `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` to change. OMB's rule "only Master spawns" rests on `disallowedTools: Agent` in each agent file plus the enforcer; both still apply. Keep the enforcer's non-OMB `subagent_type` denial (live: a non-peer `general-purpose` agent ran when the prompt was malformed).
- Docs today: `agent_type` for plugin agents is `plugin:agent`; project agents are the bare name (live).

### Sandbox and permissions (affects any adoption)
- **ACT** 2.1.325: sandboxed Bash now follows the normal permission flow by default; set `sandbox.autoAllowBashIfSandboxed: true` to keep auto-run. 2.1.326: sandboxed commands write to fewer folders; the sandbox sets aside unexpected entries in `.git`; "ask before some lines that set environment variables when auto-allow is off".
- 2.1.328: sandbox that cannot start is reported and the next sandboxed Bash is refused, unless `sandbox.failIfUnavailable` is set (live-confirmed: command refused with the bwrap error).
- 2.1.326: PreToolUse/permission-hook rewritten commands stay in the sandbox if the original was checked as sandboxed; the approver can add `dangerouslyDisableSandbox:true`.
- 2.1.326/2.1.327: `permissions.blockReadsOutsideWorkingDirectories` refuses more Bash commands; relative `Read(./.env)` rules keep covering the project after `cd` (2.1.325).
- 2.1.327: `/status` shows an unavailable sandbox.

### Things I checked and found unchanged
- `PreToolUse` output shape, `agent_id`/`agent_type` input, `updatedInput` semantics, `Bash|Monitor` matcher rule: as in the 2026-11 hooks note.
- The PreToolUse matcher OMB registers (`Write|Edit|MultiEdit|NotebookEdit|Bash|Monitor|Agent|AskUserQuestion|mcp__.*beads.*`) is accepted by `claude plugin validate`.

## 8. Not done / not checked / risks
- A working bwrap (and so the real Claude Code sandbox boundary) could not run on this machine; candidate 1 rests on docs, the failure-mode runs, and the `chmod` semantic test of `br`. Run `claude -p` with the sandbox on a normal desktop session before relying on it.
- The Landlock wrapper is a Python prototype, not hardened (no `execve` allow-list, no ABI fallback below Landlock v1, no check for symlink or `O_PATH` races, `bash -c` only). Not tested on macOS, Windows, or with Claude Code `Monitor`, very long commands, Task/background Bash, or PowerShell (Windows).
- Not tested live: `onFailure:"block"`, `Bash|Monitor` rewrite, nested Peers' `agent_id`, plugin-scoped `agent_type` (`oh-my-beads:worker`) in a real plugin session, `claude-ocp` with the real OMB plugin.
- Backend is a cheaper model behind `claude-ocp`; model behaviour (it sometimes launched a background agent, sometimes ignored "foreground") does not change what the hooks and sandbox did, which I read from hook logs and the `br` state.
- Changelog scan was by keyword on the 2.1.325-2.1.332 entries; a relevant bullet without those words may be missing.

## Appendix: Landlock prototype (`/tmp/spike/ll/llwrap.py`, scratch, not in the repo)

```python
#!/usr/bin/env python3
# usage: llwrap.py <deny-dir> -- <cmd...>   (deny writes under <deny-dir>; allow-list everywhere else)
import ctypes,os,sys
libc=ctypes.CDLL(None,use_errno=True)
WRITE=(1<<1)|(1<<4)|(1<<5)|(1<<6)|(1<<7)|(1<<8)|(1<<9)|(1<<10)|(1<<11)|(1<<12)  # ABI1 write rights
deny=os.path.realpath(sys.argv[1]); cmd=sys.argv[3:]
class RS(ctypes.Structure): _fields_=[("handled",ctypes.c_uint64)]
class PB(ctypes.Structure): _pack_=1; _fields_=[("allowed",ctypes.c_uint64),("fd",ctypes.c_int32)]
fd=libc.syscall(444,ctypes.byref(RS(WRITE)),ctypes.sizeof(RS),0)   # landlock_create_ruleset
def allow(path):
    p=os.open(path,os.O_PATH|os.O_CLOEXEC)
    assert libc.syscall(445,fd,1,ctypes.byref(PB(WRITE,p)),0)==0; os.close(p)   # landlock_add_rule
def walk(d):  # grant write on each sibling on the path to deny, never on a parent of deny
    for e in sorted(os.listdir(d)):
        c=os.path.join(d,e)
        if c==deny: continue
        if deny.startswith(c+"/"): walk(c); continue
        try: allow(c)
        except (OSError,AssertionError): pass
walk("/")
libc.prctl(38,1,0,0,0)                       # PR_SET_NO_NEW_PRIVS
assert libc.syscall(446,fd,0)==0             # landlock_restrict_self
os.execvp(cmd[0],cmd)
```

Hook side (project hook used in the live run): for `tool_name=="Bash"` and `agent_id` set, output
`{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{...tool_input,"command":"python3 -W ignore /tmp/spike/ll/llwrap.py '<cwd>/.beads' -- bash -c '<cmd with ' escaped as '\\''>'"}}}`.

Scratch files: `/tmp/spike/` (`proj/`, `ll/`, `log/hook.jsonl`, `log/post.jsonl`, `log/dbg.txt`, `docs/`). They are not durable.
