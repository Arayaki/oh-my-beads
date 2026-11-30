# Closed list: PR #2 follow-ups #1-#23 and E2E-1 bugs B1-B8

Branch `feat/followups-e2e` (PR #3, base `main`). Code head before this docs commit: `6aee810`.
PR #2 is merged, so its follow-up list is not edited. This file replaces it.

**Tally.** 23 follow-up rows: 17 fixed, 2 part fixed + rest closed (#6, #16), 4 closed (#14, #20, #22, #23). 8 bug rows: 7 fixed (B1, B2, B4-B8), 1 closed (B3). Plus 1 E2E-2 blocker, BUG-1 (fixed, below the B8 row). Plus 3 residual rows found by the last check, F1-F3 (open, section 6). Total 35 rows, none missing.

**How the evidence was checked.** The test files `e2e-fix`, `docs`, `guard` and `supervisor` were run against the code of `3ebb526` (the base of the lanes) in a detached worktree. Result on that old code: `e2e-fix` 18 of 28 FAIL, `docs` 7 of 8 FAIL, `guard` 13 of 128 FAIL, `supervisor` 9 of 27 FAIL. Every test name below was found with `grep` in `test/*.mjs`. A name ending in `...` is a prefix of a longer name (the full name has a backtick or a `|` that does not fit a table cell). A test named as "pin" passes on the old code on purpose: it holds a behavior that must not change.

Report names below (`lane-g-report.md` and the like) are in the owner checkout, folder `.oh-my-beads/history/followups-e2e/`. They are not on this branch (they sit beside `e2e-1/` and `model-probe/`, which must not be committed).

## 1. PR #2 follow-ups

| # | Item | Status | Commit | Test that fails on the old code, or reason |
|---|------|--------|--------|--------------------------------------------|
| 1 | Close spike/duplicate beads through the R0 skip path | fixed (docs) | `1ead44b` | `docs: master documents the R0 spike/duplicate path (Seats: none, Reason, ACCEPT, done)`. Hook side already worked; pin: `FU-G #1: a bead with no reserved path closes through the R0 skip ...` (passes on old code) |
| 2 | `using-oh-my-beads` still used legacy `state/session.json` | fixed | `1ead44b` | `docs: using-oh-my-beads has no legacy .oh-my-beads/state/session.json` |
| 3 | `skills/master/SKILL.md` 637 lines | fixed (343 lines, detail in `references/`) | `1ead44b` | `docs: master SKILL.md is at most ${MASTER_LINE_CAP} lines` (cap 380), `docs: every references/*.md named by master SKILL.md exists, and every file there is named`, `docs: master SKILL.md has a 'Before Phase N read references/<file>.md' pointer for phases 0-7`. Live check is E2E-2: if Master skips a step, revert #3 |
| 4 | Master write scope only when the role is known | fixed | `d72547a` | `FU-G #4: masterScope=deny: an active mr.beads main thread cannot Edit/MultiEdit, or Write outside .oh-my-beads/`, `FU-G #4: masterScope default is warn: the call is allowed with a warning`, `FU-G #4: masterScope=off, inactive session, Mr.Fast, stale session: nothing happens`, `FU-G #4: config: enforce.masterScope defaults to warn, ...` |
| 5 | `/oh-my-beads:supervise` report number races a hook run | fixed | `d50ddd1` | `#5: --reserve under the supervisor.json lock: 8 racing reservations get 8 different numbers; a gate run and a later reserve never reuse one` |
| 6 | `npm test` takes about 2 minutes | part fixed + rest closed (infra) | `0a68133`, `3ebb526` | No test fails before: this is infrastructure. Evidence: wall time 164.5 s to about 100 s (`t0-report.md`, 5 runs 98.1 to 100.4 s; 579 tests still about 100 s in `r2a-report.md`), and the sorted names diff of the 519 tests before and after was empty. Rest closed: `test/run-tests.mjs` alone (388 tests, about 99 s) is now the bottleneck; splitting it further is not worth a lane |
| 7 | `doctor` should flag `gate-blind` | fixed | `1ead44b` | `docs: doctor flags the gate-blind fact and says where hook-health.json lives` |
| 8 | Supervisor gate-wait cap counts denials, not time | fixed | `d50ddd1` | `#8: the gate-wait cap is elapsed time since started_at (timeoutSec + 5 s grace), not a count of denials`, `#8: an unreadable started_at counts as elapsed, so the gate is never stranded` |
| 9 | Check `/proc/<pid>/cmdline` before `killChild` | fixed | `d50ddd1` | `#9: a pid that is not our Supervisor child (reused by a foreign process) is never killed; ours is`, `#9: isSupervisorChild reads /proc, falls back to ps, and says no when neither can be read` |
| 10 | Narrow the Supervisor `--add-dir` | fixed | `d50ddd1` | `#10: --add-dir gets only <S>/supervisor/<n>/transcripts, a copy of the .jsonl transcripts, never the real transcript directory`, `W9: the wrapper runs the child with the frozen argv and env` |
| 11 | Cache the Supervisor pre-flight 60 s | fixed | `d50ddd1` | `#11: an ok pre-flight is cached 60 s in supervisor.json (per bin); a failed probe is never cached` |
| 12 | Candidate hash skips a static dir list, not `.gitignore` | fixed (one change with #13) | `d72547a` | `FU-G #12: in a git work tree a gitignored file does not change the candidate; untracked files count, node_modules stays out` |
| 13 | Hash skips `build`, `dist`, `coverage` at any depth | fixed (one change with #12) | `d72547a` | `FU-G #13: in a git work tree a real src/build/ and src/dist/ edit changes the candidate` |
| 14 | Bash guard residual bypasses (RR-01) | closed | n/a | The Bash guard is a blocklist for an honest model, not a sandbox. Full cover needs an OS sandbox (named in `scripts/bash-beads.mjs` header and in `AGENTS.md`). Two residuals from #14 are now fixed, not closed. (1) `env -S`: the guard reads the -S value the way GNU env does (attached `-Sbr` or separate, any `--split-string` prefix, `\_` and `\c` escapes, the words after it appended), so `env -Sbr close b1` and `env --s='br close b1'` are denied for a Peer (PR3-01, PR3V-01, PR3V-02). (2) `at`/`batch -f <file>` and `crontab <file>` are read like `bash <file>`, also behind a wrapper and in flag clusters (`at -mf f`) (PR3-02, PR3V-03, PR3V-04). The Bash parse is linear again (PR3V-05). Tests: `PR3-01`, `PR3-02`, `PR3V-01/02`, `PR3V-03/04`, `PR3V-05` in `test/guard.test.mjs`. The other residuals (base64, `${IFS}`, `"b"+"r"`, `cp $(which br)`, `ln -s`) stay closed with no test |
| 15 | `doctor` check for a beads server name without `beads` | fixed | `1ead44b` | `docs: doctor checks that a beads MCP server name matches the hook matcher mcp__.*beads.*` |
| 16 | RR2 items not checked live (three parts) | part fixed + rest closed | `d72547a` (16b) | See the table in section 3 |
| 17 | MCP `sync` and `doctor` stay allowed for a Peer | fixed | `d72547a` | `FU-G #17: MCP sync and doctor are Master-only on every prefix and every Peer shape` |
| 18 | `tmux new -d 'br close b1'`, `at now <<< ...` pass the guard | fixed | `d72547a` | `FU-G #18: a Peer cannot hide ...` (full name: `br close` in a quoted command for tmux, at, ssh, screen; `echo 'br close'` stays allowed) |
| 19 | `.beads` rule denies read-only commands | fixed (also closes a base bug: `echo x &> .beads/issues.jsonl` was allowed) | `d72547a` | `FU-G #19: read-only use of .beads is allowed for a Peer`, `FU-G #19: every write target of .beads is still denied for a Peer (br imports a hand-edited issues.jsonl)` |
| 20 | Inline text with `br close`-like words is denied for a Peer | closed | n/a | Loose by design. The loose scan is the deny-on-doubt layer that took three review rounds to settle (`scripts/bash-beads.mjs`); parsing the command position is a rewrite of it. The existing tests pin it |
| 21 | `br doctor`, `br coordination status`, `br scheduler` denied for a Peer | fixed | `d72547a` | `FU-G #21: br scheduler, doctor (read forms) and coordination status are allowed for a Peer; repair, undo, reclaim are not` |
| 22 | `node scripts/bash-beads.mjs` denied for a Peer (script scan) | closed | n/a | Accepted. Exempting the plugin's own `scripts/` by path is a bypass: a Worker can edit those files, plant `br close`, and run them as exempt. Peers rarely run these scripts |
| 23 | Mr.Fast `worker`-role `add` denied by the role table | closed | `d72547a` (pin test only) | Mr.Fast does not use the `worker` role (its Executor may call `add`; gates are off outside Mr.Beads). Pinned by `FU-G #23: pin: a Mr.Fast executor may call add ...` (passes on old code) |

## 2. E2E-1 bugs (`e2e-1-report.md`, section 5)

| # | Bug | Status | Commit | Test that fails on the old code, or reason |
|---|-----|--------|--------|--------------------------------------------|
| B1 | Resumed session not re-activated, every gate off (P1) | fixed on the start side | `a9440f8`, seam tests `283b847` | `B1: after SessionEnd, source=resume (same session_id) restores active:true with the phase intact`, `B1: source=startup and source=clear do not restore, and print a loud OMB-STATE: INACTIVE line`, `seam: end then resume, a main-thread Edit with masterScope=deny is denied (MASTER-SCOPE)`, `seam: a session last touched 13 h ago is enforced again once resumed`. The enforcer-side deny on an unknown mode is parked |
| B2 | Failure detector flags successful output | fixed | `a9440f8`, `80de49f` | `B2: a successful Bash call whose stdout mentions ENOENT / FAIL / exit code 1 is not a failure`, `B2: stderr text on a successful call (no error flag) is not a failure either`. `80de49f` gives one old `run-tests` test the `exit_code: 2` a real failing `tsc` reports |
| B3 | `.beads` made by `br init`, not MCP `init` | closed (no code change), rechecked by the E2E-2 live run | n/a | E2E-1 could not judge it: the model never emitted one MCP call, so the first `init` ran after `br init`. Nothing to fix without a result. E2E-2 records `ls -a` before the first MCP `init` and its exact answer. If `init` fails in a fresh repo with `br` present, that is a new bug |
| B4 | Banner shows hard-coded `v1.3.0` | fixed | `a9440f8`, `80de49f` | `B4: the banner prints the version of .claude-plugin/plugin.json, not a hard-coded v1.3.0`, `B4: no hard-coded version string is left in session-start.mjs`. `80de49f` updates two old `run-tests` asserts that expected `v1.3.0` |
| B5 | Gate 1 asks 4 questions per `AskUserQuestion` | fixed (Scout rule "one at a time" kept; Master text aligned) | `a9440f8` | `B5: master SKILL.md and the phase-1 references forbid batching AskUserQuestion` |
| B6 | Deliverable check blocks Scout exploration mode | fixed | `a9440f8` | `B6: a Scout spawned with ...` (full name: `MODE: exploration` is not asked for CONTEXT.md), `B6: the Scout skill's own ...` (full name: `## Mode: Exploration` heading is read the same way) |
| B7 | Architect writes `plan.md` before Gate 2 | fixed (Architect returns the draft; Master writes `plan.md`) | `a9440f8` | `B7: an Architect in planning / planning-revision mode may finish without writing plan.md`, `B7: skills/agents say the Architect returns the draft and Master writes plan.md after Gate 2` |
| B8 | `bv` missing, `bv_insights` unusable | fixed (doctor step A12 warns) | `a9440f8` | `B8: doctor checks that bv is on PATH and names the tools that need it` |
| E2E-2 BUG-1 | The hook-started Supervisor cannot write `supervisor-<n>.md`: `--allowedTools "Write(<glob>)"` is denied by Claude Code 2.1.332 under `dontAsk` (P1, blocking) | fixed | pass-2 commit (sha in `r2d-fix-report.md`) | `scripts/supervisor-launch.mjs` `buildArgv` now allows `Edit(.oh-my-beads/history/*/supervisor-*.md)` and no `Write` rule. Test `BUG-1: the report write is allowed by an Edit rule on the supervisor-<n>.md glob only ...` in `test/supervisor.test.mjs`. Live run with the real argv: report written; `Write` to another path, `Write` to `notes.md` in the same dir and `Bash echo x > f` denied; the old `Write(<glob>)` rule denied the report (`r2d-fix-report.md`, BUG-1) |

## 3. #16 in three parts

| Part | Question | Status | Commit | Evidence |
|------|----------|--------|--------|----------|
| 16a | A PreToolUse hook that hits its 5 s timeout: does the call still run? | closed, documented | n/a | Yes, it runs. Seen live in E2E-1 (hook `timeout: 3`, `sleep 15`: no `end` line in the log, the Bash call ran). It is Claude Code behavior. The done gate and the Bash guard fail open under load, so hooks must stay fast. Now stated in `AGENTS.md` (Peer row) and `.claude/CLAUDE.md` (PreToolUse row) |
| 16b | Does `Monitor` bypass the `Bash` matcher? | fixed | `d72547a` | `FU-G #16b: the PreToolUse matcher covers Monitor, and a Monitor command goes through the Bash bead checks`, `hooks.json: PreToolUse timeout is 5 (the done gate hashes files); matcher adds Monitor (#16b)` (both FAIL on old code). Not seen live (see Parked) |
| 16c | Does `br` import a hand-edited `.beads/issues.jsonl`? | closed, by design | n/a | Yes. Tested in `r1-close-review.md` section 3 with `br` 0.7.6: a read command refuses with `SYNC_CONFLICT`, the next write command (`br create`) imports the edit, `br sync --import-only` then says "JSONL is current". Not an `npm test` case (needs the `br` binary). The write-target rule of #19 and the `Write`/`Edit` denial under `.beads` are what stop a Peer. Repro: `git init; br init; br create "t one"`; append one JSON line with a new id to `.beads/issues.jsonl`; `br list --json`; `br create "t two" --json` |

## 4. Where the facts and the rulings differed

- #1: `lane-g-report.md` says "closed, test only"; `lane-d-report.md` says fixed by docs. Both are true. The docs test fails on the old code and the hook test does not, so the row is "fixed (docs)" with the hook pin.
- #6: ruling and facts agree (164.5 s to about 100 s). The row says what is not fixed.
- Commit `80de49f` has the subject "(B2, B6)". Its diff and `fix-f-report.md` show the three edited asserts belong to B4 (two) and B2 (one). The rows follow the diff.
- `plan-review.md` planned "fix 17, fix-by-documentation 1, close 4, split 1" (the plan counted #6 as a fix and #16 as the split). Under the rulings #6 and #16 are both "part fixed + rest closed". Total still 23.

## 5. Parked (not done in this PR)

- E2E-1b: a short run with `supervisor.at = ["gate","round"]` to see the `AskUserQuestion` input shape (U3) and the retry after a hook deny (U11).
- Peer `disallowedTools` for `Monitor`.
- B1: the enforcer denies `br close` / `done` when the session mode is unknown (today an inactive session is only announced by the `OMB-STATE: INACTIVE` line).
- `doctor` Step B1 still reads the legacy `{cwd}/.oh-my-beads/state/session.json`.
- `Monitor` was never checked in a live Claude Code run. The fix (#16b) rests on the docs and on simulated hook input.

## 6. Residuals after the last fix pass (no more fix rounds)

The check of pass 2 (`pr3-fix2-verify.md`, head `6aee810`) found P1=0, P2=2, P3=1. By the owner's rule, anything found after this pass is a residual: it is listed here and in the PR body, and not fixed in PR #3. None is a regression: F1 and F2 also allow on `2c856ec`.

| ID | Residual | Rating | Status | Where |
|----|----------|--------|--------|-------|
| F1 | `env -S` value split on a real LF, VT, FF or CR inside the quotes (`env -S 'br<LF>close b1'`) is not read as one command line. `$'...'` escapes (`env -S $'br\nclose b1'`) are the closed #14 class (`bash -c $'br\x20close b1'` also passes on `2c856ec`). A real TAB or space is denied; `\t` as backslash text is correctly allowed. Fix when reopened: in `envSplitLine` turn `[\n\v\f\r]` in the value into a blank before the scan. | P2 | open residual | `pr3-fix2-verify.md`, Findings, F1; code `scripts/bash-beads.mjs` `envSplitLine` |
| F2 | `crontab -- evil.cron`, `crontab -u me -- evil.cron`, `nohup crontab -- evil.cron` are allowed. The option loop stops at `--`, but for `crontab` the file comes after it. Fix when reopened: on `--` take the next word as the file. | P2 | open residual | `pr3-fix2-verify.md`, Findings, F2; code `scripts/bash-beads.mjs` crontab/at option loop |
| F3 | The real `at`, `batch` and `crontab` binaries cannot be used as an oracle on the check host (lockfile permission, PAM). Their expected results come from the `at(1)` and `crontab(1)` option rules, not from a run. A check gap, not a plugin defect. | P3 | open (check gap) | `pr3-fix2-verify.md`, Findings, F3, and "What I could not check" |

Other residuals, not counted in the tally above:

- PR3V-06 (P3): stdin and variable-path forms of the at/crontab file checks (`crontab - < f`, `cat f | at now`, `at -f $PWD/f now`, a path with a space). Same class as the closed #14. `pr3-fix-verify.md`, PR3V-06.
- E2E-2 BUG-2 to BUG-5 (not blocking): `omb` keyword overridden by "Mr.Fast" in a negation; a seat verdict sent with `SendMessage` is not counted; nothing checks that Phase 6.5 and the batch verifier ran before Phase 7; the Worker deliverable check reads the wrong `tool-tracking.json`. `e2e-2-report.md`, section 5.
- PR3-03 to PR3-07 from the PR review: Master skill points at phase files by a project-relative path (P2); git alias carries a command line past the guard (P3); read-only `br vcs-status` and `br gate list` still denied (P3); the `.beads` file-tool guard is lexical, so an existing symlink passes (P3); two fail-before tests fail only because an export is missing (P3). `pr3-review.md`, Findings.
- The parked items in section 5.

