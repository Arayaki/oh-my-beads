HANDBACK: Reviewer FINDINGS
Counts: P1=2 P2=9 P3=7

# Plan review: fix-all plan for the open OMB issues

Role: PLAN REVIEWER, read only. 2026-12-01 (+07), budget 20 min. No edit, commit or push in any repo. This file is the only thing written in the owner checkout.
Base read: `origin/main` = `508b534` (fetched; local `main` is `aaa6357`, 24 commits behind). Read through a detached worktree `/tmp/fixall-wt` (removed at the end). Probes: `/tmp/fixall-probe/p.mjs` calls the real `beadCliCalls` / `isBeadRead` of `scripts/bash-beads.mjs`; a one-off hook probe called the real `scripts/pre-tool-enforcer.mjs` with a Worker (`agent_id`) and Master input in a scratch `OMB_HOME` under the worktree. No `~/.claude`, `~/.beads`, live Claude Code, real `br`, port 43128 or 8765 touched. `~/.claude/plugins/*.json` was read, not written.

## Verdict

The plan is sound in shape (lanes, one integrator, live run, one fix round). Two things must change before it starts:

1. The guard (blocklist) work has no stop rule, and four of its listed items cannot be fixed by a blocklist at all (P1-1).
2. Round R4 ("pull main, remove worktrees") can lose data on the owner machine: the main checkout holds about 25 MB of evidence that exists nowhere else (P1-2).

Nine P2 follow (ownership, wrong premises, owner-machine risk) and seven P3.

| Level | Count | Ids |
|---|---|---|
| P1 | 2 | P1-1 guard has no stop rule and lists unfixable items, P1-2 R4 pull/cleanup can lose untracked evidence |
| P2 | 9 | P2-1 E vs sandbox lane share enforcer and hooks.json, P2-2 PowerShell needs hooks.json and a non-bash parser, P2-3 Peer file-tool writes outside the project are open (wider than config.json), P2-4 "~40 msg names" is 159 and touches Mr.Fast files, P2-5 PR3-03 fix breaks agent files, P2-6 F3 fix does not reach plugin users, P2-7 marketplace repoint, P2-8 test load on a tight host, P2-9 N3 regression and missing regression table |
| P3 | 7 | P3-1 done() msg is by design, P3-2 N7 and N8 sizes, P3-3 F4, P3-4 E2E-1b/E2E-4 scope, P3-5 doc counts have no test, P3-6 one owner for AGENTS.md and closed.md, P3-7 worktree removal details |

## 1. Does each issue still exist on `508b534`?

"Repro" = run in this review. Line numbers are on `508b534` (they are 3 lines later than `r5-verify.md`, which read `4a49f57`).

| Issue | Exists? | File:line | Repro / reason | Class | Verdict |
|---|---|---|---|---|---|
| N1 `!br --db /tmp/x` alias | yes | `scripts/bash-beads.mjs:393` (`aliasTakesArgs`, loop to `:411`) | `git -c alias.x='!br --db /tmp/x' x close b1` and `'!br --actor a'`, `git config alias.x '!br --db /tmp/x'`: allow (Worker) | bug, P2 | fix (G4) |
| N2 alias head not in runner sets, or `"$@"` | yes | `:390`, `:393-411` | `git -c alias.x='!fakeroot' x br close b1`, `!strace`, `'!"$@"'`, `'!f() { exec "$@"; }; f'`: allow. Direct `fakeroot br close b1` is denied | bug, P2 | fix (G4) |
| N3 `GIT_CONFIG_PARAMETERS` long key, `'\''` | yes | `:477` (`{0,100}` key bound, `[^']*` value) | key of 150 chars, and `'alias.y'='!echo '\''x'\''; br close b1'`: allow. Was DENY for the old format on `690b1c9` | bug, P2, a regression of the last pass | fix (G4), see P2-9 |
| N4 stdin redirect glued to `>` / on a group | yes | `:360` (`stdinSplit`) | `bash<evil.sh>/dev/null`, `{ sh; } <evil.sh`, `(bash)<evil.sh`: allow | bug, P2 | fix (G4) |
| N5 env word after a wrapper option | yes | `:382-385` (`isLeadWord`), `:442` | `env -u FOO HOME=/tmp/x git x`, `timeout 5 env HOME=/tmp/x git x`, `env -u FOO GIT_CONFIG_GLOBAL=/tmp/gc git x`: allow | bug, P2 | fix (G4) |
| N6 `include.path` through a `config` alias | yes | `:453` (`configWord &&`) | `git -c alias.c=config c include.path /tmp/gc`: allow | bug, P2 | fix (G4) |
| N7 `HOME=.. npm test && git status` over-deny | yes | `:464`, `:632` (`ctx.envDoubt && ctx.sawGit`) | `HOME=/tmp/x npm test && git status`, `XDG_CONFIG_HOME=/tmp/c make; git add -A`: DENY for a Peer | over-deny, P3 | fix (G4), keep `HOME=x; git x` denied (pinned at `test/g3-residuals.test.mjs:210`) |
| N8 `skip ahead/right/directly/over to omb` | yes | `scripts/keyword-detector.mjs:110` | real hook: `skip ahead to omb build x` gives no keyword; `skip to omb build x` gives `oh-my-beads` | bug, P3 | fix (E); existing pin `test/h-residuals.test.mjs:72` still passes |
| F4 state-bridge drops `active` silently | yes | `scripts/state-tools/state-bridge.cjs:141` | `delete extra.mode; delete extra.active;` and the output has no note. Design (PR-07, pinned at `test/guard.test.mjs:1059`), message is the gap | doc/UX gap, P3 | fix (E): add `ignored:[...]` to the output; the pin keeps passing |
| PowerShell tool for Peers | yes | `scripts/pre-tool-enforcer.mjs:170` (`isShellTool`), `hooks/hooks.json:34` (matcher has no `PowerShell`) | hook probe: Worker `PowerShell {command:"br close b1"}` allow; same call as `Bash` DENY. Because the matcher lacks the name, the hook never even runs for it | bug (Windows / opt-in tool), P2 | fix (E), see P2-2 |
| Peer Write to `OMB_HOME/config.json` | yes | `scripts/pre-tool-enforcer.mjs:323-328` (STATE-OWNER only for `getProjectStateRoot`) | Worker `Write` of `OMB_HOME/config.json` allow, of `OMB_HOME/projects/x/session.json` allow, of `~/.claude/settings.json` allow, of a plugin `hooks/hooks.json` allow. `echo > OMB_HOME/config.json` through Bash is DENY (`OMB_HOME_RE`, `:287`) | bug, P2, and wider than the list says | fix (E), see P2-3 |
| `done(msg="ACCEPT sha256:bad")` allowed | yes, by design | `scripts/pre-tool-enforcer.mjs:384`, `scripts/review-state.mjs:485` | probe: bad msg, correct msg, empty msg and no msg all allowed on an accepted bead. The gate binds to the recorded `decision_candidate` against the hashed files, not to the text. `test/guard.test.mjs:403` pins `msg:"ACCEPT x"` and no msg as allowed. A wrong msg cannot close an unaccepted bead | design + doc wording | close with reason (P3-1) |
| PR3-03 relative paths outside `skills/master` | yes | 17 in `skills/*/SKILL.md` (validating 4, reviewer 3, swarming 2, scout 2, compounding 2, architect 2, setup, learner), 2 in `agents/{code,security}-reviewer.md:20`, 3 in `skills/master/references/phase-6-review.md`, 3 in AGENTS.md | `grep -rn 'skills/[a-z-]*/references/' agents skills AGENTS.md` without `CLAUDE_SKILL_DIR`: 23 lines in `agents`/`skills`. `closed.md` s6 closes them as "read correctly in E2E-2" | doc gap, P3, and the fix is not mechanical | see P2-5 |
| "~40 short msg names" | yes, but the count is wrong | 159 uses of `mcp__beads-village__` in 26 files | by `AGENTS.md` ("prose uses the short form") and `plan-review.md:53` ("leave the other ~40 short-form mentions ... not done"); the 4 seat files already name both spellings (`grep plugin_oh-my-beads_beads-village` hits `agents/{code-reviewer,reviewer,security-reviewer,verifier}.md`, `skills/doctor`, `skills/setup`) | by design | close (P2-4) |
| git `core.pager` / `core.editor` / `credential.helper` | yes | `scripts/bash-beads.mjs` (no rule) | `git -c core.pager='br close b1' log`, `core.editor`, `credential.helper='!br close b1'`, `core.sshCommand`, `core.fsmonitor`, `diff.external`, `GIT_PAGER=`, `GIT_EDITOR=`, `GIT_SSH_COMMAND=`: all allow. `closed.md` s6 PR3-04 records it as "Not done ... same class as #14" | class #14 | structural rule or close (P1-1) |
| lexical `.beads` symlink (Bash side) | yes, by design | `scripts/bash-beads.mjs` (`beadsWriteTarget`) | `echo x > lnk/issues.jsonl` allow; a Peer needs a link first and every ordinary `ln`/inline-code route with `.beads` is denied. File tools are fixed (PR3-06) | class #14 | close (P1-1) |
| `GIT_DIR`, `-C`, `.git/config`, `PATH`, `GIT_EXEC_PATH` | yes, unfixable here | n/a | `GIT_DIR=/tmp/r git x`, `git -C /tmp/r x`, `export PATH=/tmp/x:$PATH; git x`, `GIT_EXEC_PATH=/tmp/x git x`: allow. `r5-verify.md` "Seen, not counted" names them as the documented boundary. A Peer that can write an executable and run it cannot be stopped by reading command text | class #14 | close, or sandbox (P1-1) |
| E2E-1b gate check | yes, never run | `closed.md:72` | `supervisor.at` is `["round"]` by default; U3 (the `AskUserQuestion` input shape) and U11 (retry after a hook deny) have never been seen live | open test | do in E2E-4, see P3-4 |
| e2e-3 F3 `init(team, leader)` | not shown on `508b534`; the plugin does not run the fork | `.mcp.json:4` (`npx -y beads-village`) | the plugin runs the npm package `beads-village` 1.6.4 (maintainer LNS2905). The fork `/home/nhatsang/Working/Code/mcp-beads-village` is `package.json` 1.6.5 on `main`, tree clean; the text `Ensure beads CLI is installed` is not in the fork source (`cli_backend.py:1218` returns br's own message). So it may already be changed there; nobody re-ran it | cross-repo | see P2-6 |
| Stale `LNS2905` marketplace entry | yes | `~/.claude/plugins/known_marketplaces.json:21` (`"repo": "LNS2905/oh-my-beads"`, `lastUpdated 2026-04-02`) | `installed_plugins.json` has no oh-my-beads plugin, so the entry is only a stale source. The repo's own `.claude-plugin/marketplace.json` and README already say `Arayaki/oh-my-beads` | owner machine | see P2-7 |
| Local main behind 24, 9 merged worktrees | yes | `git rev-list --count HEAD..origin/main` = 24 | 8 worktrees `OhMyBeads-{fu-d,fu-f,fu-g,fu-s,fu-t0,res-g3,res-h,res-int}`: each `dirty=0`, HEAD an ancestor of `origin/main`. The 9th is `/tmp/g3-old` (detached `aaa6357`) | housekeeping | see P1-2, P3-7 |

## 2. File ownership

| Clash | Between | Detail | Fix |
|---|---|---|---|
| `scripts/pre-tool-enforcer.mjs` | E and a sandbox lane | A sandbox lane that wraps a Peer's Bash command (`updatedInput`) must run in the same hook process as the Bash checks. Two hooks on one matcher run side by side, and what two `updatedInput` or two decisions do is not defined. So it cannot live in a second script | Serialize: the sandbox lane starts after E merges (R1b), or its code is a new module (`scripts/sandbox-wrap.mjs`) and E adds the one import line. Name that in the lane brief |
| `hooks/hooks.json` | E (add `PowerShell` to the matcher) and the sandbox lane | Same file, same line (`:34`) | E owns it. The sandbox lane gets no hooks.json change unless the spike says a new hook event is needed; then it waits for E |
| Pinned old behavior in files no lane owns | E, G4, sandbox | `test/guard.test.mjs:1348` asserts the matcher string exactly; `test/guard.test.mjs:403` pins `done` with `ACCEPT x` and without msg; `test/run-tests.mjs:5145` lists the matched tools; `test/g3-residuals.test.mjs:210` and `:233` pin the git env and `include.path` shapes; `test/h-residuals.test.mjs:72` pins `skip to omb`. Only new `g4-*` and `e-*` files are owned | Give edits to old asserts to the lane that changes the behavior, and say so in the brief: E owns `guard.test.mjs:1348` and `:403`-area, G4 owns the bash-guard asserts in `g3-residuals.test.mjs` / `guard.test.mjs`. Each lane runs the whole old test file it touches, not only its own new file |
| `scripts/bash-beads.mjs` | G4 and E | E's PowerShell fix needs a parser. The tokenizer is bash and lives in G4's file | E denies every `PowerShell` call from a Peer without parsing (P2-2). No change in G4's file |
| `AGENTS.md`, `README.md`, `.claude/CLAUDE.md`, `closed.md` | G4 (header comment of the guard, "not done" keys), E (Peer table, PowerShell, F4), integrator (test counts, s8) | One file, three editors, in parallel branches: merge conflicts at R2 | Only the integrator edits these four. Lanes hand over a short "doc notes" section in their report (the `g3-other-files.patch` precedent). Lane briefs say it |
| `skills/**`, `agents/**` | E (PR3-03, msg names) and everyone who edits a doc | 159 msg mentions in 26 files and 23 path mentions | Do neither sweep (P2-4, P2-5). Then E touches no skill or agent file except what a fix needs |
| `agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout` | any sweep | `agents/executor.md` and `skills/mr-fast/SKILL.md` contain the short msg name | Frozen. The msg sweep would break the rule. Another reason to close it |
| New test files | G4, E | `run-all.mjs:21` picks every `*.test.mjs`, so `g4-*.test.mjs` and `e-*.test.mjs` are picked up; no name clash | none |

Items that hand work to each other:
- E (PowerShell, config.json write rule) edits the same enforcer that the sandbox lane would edit. Order: E, then sandbox.
- R2 "fix the doc test counts" depends on the final test counts of G4 and E. The integrator must run `npm test` once on the merged branch and take the counts from it.
- `closed.md` s8 cites lane reports. Reports live in the owner checkout only (`closed.md:8`). Cite them by path, as s6 does.
- R4 "repoint the marketplace" depends on the PR being merged. R3 "I merge if there is no P1" then R4 is sequential. Fine, but R4 must not start before the merge.

## 3. Wrong premises and missing issues

Wrong premises:
- "~40 short msg names" is 159 mentions in 26 files, and the sweep would touch two frozen Mr.Fast files (P2-4).
- "Fix `done(msg=...)`" assumes the msg is checked. It is a label by design and 38 tests rely on that (P3-1).
- "Fix the r4/r5 notes on `GIT_DIR`, `-C`, `.git/config`, `PATH`/`GIT_EXEC_PATH`" assumes a guard can see them. `r5-verify.md` lists them as the documented boundary of reading command text (P1-1).
- "F3 in `Arayaki/mcp-beads-village`" assumes users get that code. They get the npm package (P2-6).
- "Sandbox makes `.beads/` unwritable for Peers only" is a spike question, but the docs I read say subagents use the same sandbox configuration as the parent, the sandbox covers shell commands and their children only, and it is set in user, project or managed settings. So (a) Master's Bash is sandboxed the same way unless the hook wraps per `agent_id`, (b) `Write`/`Edit` and MCP calls are outside it and stay with the hook, (c) a plugin may not be able to turn it on. Source: [Sandboxing](https://code.claude.com/docs/en/sandboxing), "Scope". `bwrap` and `socat` are installed on this machine. This belongs in the spike brief, not in the plan as a given.

Missing issues (open in the sources, not in the list):
- Peer file-tool writes to anything outside the project, not only `OMB_HOME/config.json` (P2-3).
- Not seen live in E2E-3 (`e2e-3-report.md` s10): Phase 7, `CHANGES_REQUESTED`, parallel mode, write after `[DONE]`, Gate 1, Monitor inside a Worker. E2E-4 should list which of these it covers (P3-4).
- `closed.md` has no test for its own counts (630 in `AGENTS.md:720`, `README.md:261`, `.claude/CLAUDE.md:260`) (P3-5).
- Hook fail-open at 5 s (`r4-verify` P2-6): closed as documented (#16a). Keep it closed; do not let the sandbox lane re-open it.

## 4. Where the plan will loop, and the stop rule for the guard work

History: G3 round 1 found 8 breaks; R4 `r4-verify` found 6 P2 and 4 P3; R5 `r5-verify` found 6 P2 and 2 P3, one of them a regression of the R4 fix (N3), one a new over-deny (N7). Each fix of one spelling opens the next spelling. N1-N6 are that pattern again.

Stop rule I would use (one paragraph for the G4 brief and for `closed.md` s8):
1. G4 fixes a closed list: N1-N7 and every row of the r5-verify "Check 2" repro lines. That list is the acceptance: each row denied (N7 rows allowed), plus the ordinary-command table of `r5-verify` check 3 (157 commands x 3 roles) allowed.
2. One structural rule per class, not one regex per spelling. For a Peer:
   - git: deny `git -c <key>=`, `git config <write>`, `--config-env`, `GIT_CONFIG_*`, `GIT_PAGER`, `GIT_EDITOR`, `GIT_SSH_COMMAND`, `HOME=`/`XDG_CONFIG_HOME=` before git, unless the key is on a short allowlist (`user.name`, `user.email`, `color.*`, `core.quotepath`). That closes N3, N5, N6 and the `core.*`/`credential.helper` notes in one rule. It is the structure the owner already chose in P3-1 (glob rule).
   - stdin redirect (N4): a Peer command with a shell word (`sh`, `bash`, `at`, `batch`, `crontab`, ...) and any unquoted `<` is denied on doubt, instead of parsing the file name.
   - alias (N1, N2): deny every alias value that starts with `!` for a Peer unless it is on an allowlist of read commands; stop probing runner names.
3. One break review (the R3 PR review) and one fix round. A new bypass found there is fixed in that round only when it is P1 by the owner's rule (an ordinary-looking command or a one-step form of a form the PR names that closes a bead, with a real-tool repro). Everything else goes to the to-do list with the id and repro, not into a second round.
4. The residual boundary is written once in `closed.md` s8 and `AGENTS.md`: "the Bash guard is a blocklist for an honest model; `GIT_DIR`, `-C`, `.git/config`, `PATH`, `GIT_EXEC_PATH`, run-time-built names, and any program the Peer writes and runs are not covered; only an OS sandbox closes them". That is the answer to "fix everything" for #14.
5. Speed stays a gate: the 5 MB shapes of `g3-report.md` s5 stay under 3 s; `r5-verify` check 4 shows 0.07-1.6 s.

The spike result decides what rule 4 says. If the sandbox lane works, rule 4 becomes "closed by sandbox when enabled"; if not, the text above stands.

## 5. Risks for the owner machine

- `~/.claude` write (marketplace): see P2-7.
- Main checkout data: see P1-2.
- Worktree removal: see P3-7.
- Memory and CPU: see P2-8.
- E2E-4 must not use the owner's `~/.claude`, `~/.beads` or `~/.oh-my-beads`. A past `/model` command wrote `~/.claude/settings.json` (learned correction). Use a scratch `HOME`, `OMB_HOME`, `BEADS_DIR`, a bridge on a port other than 43128 / 8765, and set `supervisor.at` through the scratch `OMB_HOME/config.json` only.
- E2E-4 with `supervisor.at = ["gate","round"]` can block a gate question while the hook waits for a Supervisor run (`maxBudgetUsd` 1 per run). Count the runs and say the cap before starting; a stall must end by timeout, not by the owner.

## 6. Findings

### P1-1 The guard work has no stop rule, and it lists items no guard can close
- Evidence: section 4 history; section 1 rows for `GIT_DIR`/`-C`/`.git/config`/`PATH`/`GIT_EXEC_PATH` (allowed, and `r5-verify` calls them the boundary), `core.*` keys, and the lexical `.beads` symlink (closed with a reason in `closed.md` s6 and #14).
- Why P1: "solve all, fix everything" cannot end on these. G4 would spend its round on N1-N7, a reviewer would find the next six, and the plan has one fix round. The lane would report "done" with open bypasses, or the owner would run a third round.
- Fix: use the stop rule of section 4. Move `GIT_DIR`/`-C`/`.git/config`/`PATH`/`GIT_EXEC_PATH` and the Bash-side symlink out of G4 and into "closed by boundary, or by the sandbox lane". Ask the owner one thing at the start: is "fixed" for #14 "the listed rows denied and the boundary written", or "no bypass" (only a sandbox gives that)? The plan should record the answer.

### P1-2 R4 "pull main, remove merged worktrees" can lose or block on untracked evidence
- Evidence, main checkout `/home/nhatsang/Working/Code/OhMyBeads` (`git status --porcelain`): 27 untracked entries, 0 tracked changes, 0 stashes. Unique and untracked: `.oh-my-beads/history/followups-e2e/e2e-1/` (3.0 MB), `e2e-2/` (19 MB), `model-probe/` (1.1 MB), about 20 report files there, `.oh-my-beads/history/residuals/{g3-other-files.patch,r2-report.md,r4-fix-report.md,r5-fix-report.md}` (not in `origin/main`), `.beads/` (2.0 MB, the live bead database), `.cartographer/` (9.2 MB).
- Overlap: `.oh-my-beads/history/residuals/` is untracked locally, and `origin/main` tracks at least 8 files in it (`e2e-3-report.md`, `g3-report.md`, `h-report.md`, `plan-review.md`, `pr4-review.md`, `r1-close-review.md`, `r4-verify.md`, `r5-verify.md`). I hashed them: all 8 are byte-identical to `origin/main`. The `e2e-3/` folder (3.0 MB) was not compared. `git merge --ff-only` / `git pull --ff-only` is expected to stop with "untracked working tree files would be overwritten". The tempting fixes (`git clean`, `git checkout -f`, `git reset --hard`, `pull --force`) delete the unique files. The new `fix-all/` reports will also sit untracked there.
- Fix: R4 step 0 is a copy: `tar` or `cp -a` the untracked set (everything `git status --porcelain` lists as `??`) to a folder outside the repo, and print its size. Step 1: move only the byte-identical tracked-overlap files out of the way (not delete), then `git merge --ff-only origin/main`. Step 2: put the 4 unique residual reports and the rest back untouched. Forbid `git clean`, `reset --hard`, `checkout -f` and `--force` in the R4 brief. Ask the owner before step 1 (it changes the owner's working tree).

### P2-1 E and a sandbox lane both need `pre-tool-enforcer.mjs` and `hooks/hooks.json`
Evidence and fix: section 2 (serialize; E owns hooks.json; sandbox code in a new module with one import line; two hooks on one matcher are not a safe way to combine `updatedInput`).

### P2-2 PowerShell: the matcher never fires, and the tokenizer is bash
- Evidence: `hooks/hooks.json:34` matcher is `Write|Edit|MultiEdit|NotebookEdit|Bash|Monitor|Agent|AskUserQuestion|mcp__.*beads.*`; `isShellTool` (`pre-tool-enforcer.mjs:170`) lists `Bash` and `Monitor`. Probe: Worker `PowerShell` `br close b1` allowed. `test/guard.test.mjs:1348` pins the matcher string exactly; `test/run-tests.mjs:5145` lists the tools it must match.
- Fix: add `PowerShell` to the matcher (and the two asserts, owned by E). In the enforcer, deny any `PowerShell` call that has an `agent_id` with a clear reason, without parsing (a Peer has no job for it; PowerShell syntax is not bash, so reusing the bash parser would give false comfort). For Master, warn only, as Bash does outside Mr.Beads. One test in `e-*.test.mjs`. The tool exists only where Claude Code enables it, so on this Linux host it is a Windows-user gap, not a live hole here.

### P2-3 Peer file-tool writes outside the project are open; `config.json` is one instance
- Evidence (hook probe, Worker, active Mr.Beads session): `Write` to `OMB_HOME/config.json` allow, `OMB_HOME/projects/x/session.json` allow, `~/.claude/settings.json` allow, a plugin `hooks/hooks.json` allow. `STATE-OWNER` (`:323-328`) only covers `getProjectStateRoot(cwd)`. Through Bash `echo > OMB_HOME/config.json` is already DENY.
- Impact: a Peer can set `enforce.doneGate` to `off`, or edit the hook scripts or `~/.claude/settings.json` and turn the gates off for the next call. Same effect as the closed bypass class, but with no evasion needed.
- Fix: one rule in the enforcer for `Write|Edit|MultiEdit|NotebookEdit` with an `agent_id`: deny when the real path is under `getSystemRoot()` (all of `OMB_HOME`), `~/.claude`, `CLAUDE_PLUGIN_ROOT`, or is `<cwd>/.claude/settings*.json` or `<cwd>/.mcp.json`. Keep the learned correction in mind (it chose to protect only the project root before): record in the lane brief that this widens it on purpose, and let the owner confirm. Tests: Worker denied on each path, Worker allowed on `src/a.txt`, Master allowed on `.oh-my-beads/plans/`.

### P2-4 "~40 short msg names" is 159, in 26 files, two of them frozen
- Evidence: `grep -rn "mcp__beads-village__" agents skills AGENTS.md README.md` = 159 lines; files include `agents/executor.md` and `skills/mr-fast/SKILL.md` (Mr.Fast, not to be edited). `AGENTS.md` states the short form is the prose convention. The four seat files already name both spellings; BUG-3 and its tests cover them.
- Fix: close with that reason. If the owner wants more, add one sentence to `agents/worker.md` and `skills/worker/SKILL.md` (the Worker sends `[DONE]`) naming both spellings; nothing else. No sweep.

### P2-5 The PR3-03 fix "use `${CLAUDE_SKILL_DIR}`" is wrong for agent files and for files read with `Read`
- Evidence: `closed.md` s6 PR3-03 (R5): the two reference files that named a relative path were changed to name the sibling file "because they are read with `Read`, where `${CLAUDE_SKILL_DIR}` is not substituted". Agent files `agents/code-reviewer.md:20` and `agents/security-reviewer.md:20` are not skills; the variable is not substituted there either. Only `SKILL.md` bodies get it.
- Fix: do not copy the master change. Choose per file type: `skills/*/SKILL.md` (about 17 lines): `${CLAUDE_SKILL_DIR}/references/...` for the skill's own references; cross-skill paths (`reviewer` from `validating`, `compounding` from `architect`) cannot use it, so name the sibling skill and let Master pass the absolute path in the spawn prompt. `agents/*.md`: say "Master passes the seat instruction path in the prompt". References: name the sibling file. Extend `docs.test.mjs:43` (master only today) to every `SKILL.md`. Rate P3 for impact (E2E-2 read them fine, E2E-3 did not prove the failure); the P2 here is the risk that the mechanical change breaks agent files.

### P2-6 F3 fixed in the fork does not reach plugin users
- Evidence: `.mcp.json:4` runs `npx -y beads-village`. `npm view beads-village version` = 1.6.4, maintainer `kurumi2905` (LNS2905). The fork `Arayaki/mcp-beads-village` `main` is `package.json` 1.6.5 at `4f61649`, tree clean. The error text of F3 is not in the fork source, so the fork may already return a different message. Nobody has re-run F3 on the fork.
- Fix: lane V starts with a repro on the fork (`init {}` then `init {"team":"oh-my-beads","leader":true}` in a scratch dir, `BEADS_DIR` pinned). If it no longer fails, close F3 with that proof. If it fails, fix it. Then state in the plan how users get the fork: publish to npm, or point `.mcp.json` at the fork (`git+https://github.com/Arayaki/mcp-beads-village`). That choice touches the plugin (E2E, `doctor`), so it is the owner's; raise it as a question, not a lane task. Do not call "up to date" done before it.

### P2-7 Marketplace repoint writes `~/.claude`
- Evidence: `known_marketplaces.json` has `oh-my-beads` with source `LNS2905/oh-my-beads`, install location `~/.claude/plugins/marketplaces/oh-my-beads`. `installed_plugins.json` has no oh-my-beads plugin, so removing the entry does not uninstall anything. The new source has the same marketplace name.
- Risks: a hand edit of the JSON can corrupt it (other marketplaces: `omc`, `fusengine-plugins`, `mattpocock`, `claude-plugins-official`); `claude-ocp` and `claude` may share `~/.claude` (there is no `~/.claude-ocp`), so a repoint changes both; `marketplace add` with an existing name may refuse.
- Fix: R4 step: `cp -a ~/.claude/plugins/known_marketplaces.json` to a dated backup first; use the CLI (`claude plugin marketplace remove oh-my-beads`, then `claude plugin marketplace add Arayaki/oh-my-beads`), never a JSON edit; show the owner both commands before running. Run it after the PR is merged. Verify with `claude plugin marketplace list`. Undo: copy the backup back. This is the owner's config, so ask first.

### P2-8 Test load on a tight host
- Evidence: the resource line says about 2.9 GB agent memory and 3.3 GB free, load 0.68/core; `npm test` runs 7 files in parallel for about 100 s and earlier checks ran at load 5-14. The plan has G4, E, V, maybe sandbox, integrator and E2E-4 (tmux + `claude-ocp` + bridge) running close together.
- Fix: at most 2 `npm test` at once on the host; lanes run only the test files they touch plus `guard.test.mjs` while working, and the full suite once at the end; the integrator and E2E-4 do not overlap with more than one lane. Say so in the briefs. Check `resource_status` before R2 and R3.

### P2-9 N3 is a regression, and the regression table is not in the repo
- Evidence: `r5-verify.md` s7 row N3: the old-format long key was DENY on `690b1c9` and is allowed on `4a49f57` (100-character key bound added for speed). The 157-command ordinary table that proved "no regression" lives in `/tmp/r5v-probe/*.out`, not in the repo.
- Fix: G4 either removes the 100-char bound and keeps linear time with a sticky regex (the report names the code), or reverts to the `690b1c9` deny. Before changing anything, G4 writes the ordinary-command table and the 10 + 6 repro rows into `test/g4-*.test.mjs` as data, runs them on `508b534` (expect the N rows allowed), then on the fix. That also gives the "fails on old code" evidence the owner asked for earlier.

## P3

### P3-1 `done()` msg is a label
Close with reason: the gate binds `ACCEPT` to the recorded candidate and the hash of the reserved files (`review-state.mjs:485`); `msg` is only the close reason. A strict check would break `guard.test.mjs:403` and could deny a Master msg that quotes the previous round's candidate after `CHANGES_REQUESTED`. Fix the wording in `AGENTS.md:75` (integrator): "the hook checks the recorded ACCEPT, not the msg text".

### P3-2 N7 and N8 are small
N7 only over-denies with a workaround; fix with the report's one-liner (set `envDoubt` only when the segment has `git` or is only assignments/`export`), and keep `HOME=/tmp/x; git x` and `HOME=/tmp/x sh -c 'git x'` denied (pinned). N8: one regex edit, `skip(?!\s+(?:straight\s+|ahead\s+|directly\s+|right\s+|over\s+)?to\b)`.

### P3-3 F4
Add `ignored: ["active", "mode"]` to the state-bridge output when the keys were removed (`state-bridge.cjs:141`). Do not change PR-07.

### P3-4 E2E-1b and E2E-4 scope
Write the question list before the run: U3 (AskUserQuestion input shape with `gate`), U11 (retry after a hook deny), plus the E2E-3 "not seen" list (Phase 7, `CHANGES_REQUESTED`, write after `[DONE]`, parallel mode, Monitor inside a Worker, Gate 1). Pick which ones the one run covers; the rest go on the to-do list with that reason. One nudge at most, as in E2E-3.

### P3-5 Doc counts have no test
`AGENTS.md:720`, `README.md:261`, `.claude/CLAUDE.md:260` say 630 and nothing checks them (`docs.test.mjs` has no count assert). The integrator should add one assert that reads the TOTAL line of a run-all dry count or the sum of per-file counts listed in `AGENTS.md`, or at least write the final count from the merged run. Otherwise the next lane drifts it again.

### P3-6 One owner for four docs
`AGENTS.md`, `README.md`, `.claude/CLAUDE.md`, `closed.md` are edited only by the integrator (section 2). Lane reports end with a "Doc notes" block.

### P3-7 Worktree removal details
- 8 branch worktrees are clean (no tracked, no untracked); `fu-t0` and `res-int` have an ignored `.test-workspace/` (test leftovers, safe to drop). Use `git worktree remove <path>` without `--force` and `git branch -d` (not `-D`): a refusal then means something is not merged.
- `/tmp/g3-old` has one untracked file `test/g3-residuals.test.mjs`, a copy of a file that is tracked on `feat/res-g3`. It is the G3 lane's scratch; ask before removing it (`--force` needed).
- Also remove `/tmp/fixall-wt` (this review's worktree; done at the end of this task).
- Remote branches `origin/feat/*` stay unless the owner says; not in the plan.

## 7. What I did not check

- No live Claude Code run; the sandbox facts come from the public sandboxing page, not from a test. The spike owns that.
- The fork F3 was not run (no `br` init run, no MCP call); I only grepped the source and read `npm view`.
- `~/.claude/settings.json` via the Bash route for a Peer (only the Write tool was probed).
- The 23 path mentions in P2-5 were counted by grep, not each read in context.
- The `git merge --ff-only` refusal in P1-2 was inferred from git's untracked-file rule, not run (I may not touch the owner checkout).
- `claude-ocp plugin validate --strict .` and `npm test` were not run: this is a plan review and nothing was changed.

HANDBACK: Reviewer FINDINGS
Counts: P1=2 P2=9 P3=7
