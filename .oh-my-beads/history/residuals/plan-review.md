FINDINGS
Counts: P1=3 P2=5 P3=6

# Plan review: PR #3 residuals (lanes G3 and H, integrator, E2E-3, fresh review)

Reviewer: read-only. Base `aaa6357` checked in a temp worktree `/tmp/omb-resid-rv` (removed). Probes ran through the real hook scripts with test helpers, in a scratch project, never `~/.beads`. Nothing in the repo checkout was edited except this report. Time box 20 min: PR3-05 `vcs-status` read-only status and the doctor B1 path were not run live (see "Not checked").

## 1. Residual table (state on `aaa6357`)

| ID | Where on `aaa6357` | Still there? | Evidence | Lane (suggested) |
|---|---|---|---|---|
| F1 `env -S` real LF/VT/FF/CR | `scripts/bash-beads.mjs:235-268` (`envSplitLine`, escape loop 255-262) | yes | Worker and Master: `env -S 'br<LF>close b1'`, `<VT>`, `<CR>`, `<FF>` all allow; real space denied | G3 |
| F2 `crontab -- file` | `scripts/bash-beads.mjs:359` (`if (x === "--") break;`) | yes | with `evil.cron` present: `crontab evil.cron` DENY; `crontab -- evil.cron`, `crontab -u me -- evil.cron`, `nohup crontab -- evil.cron` allow | G3 |
| F3 no real at/crontab oracle | n/a (check gap) | n/a | `pr3-fix2-verify.md` F3 | close |
| PR3V-06 stdin/var-path forms | `bash-beads.mjs:355-372` (at/crontab block) | yes | `crontab - < f`, `at now < f`, `cat f \| at now`, `at -f $PWD/f now` all allow; `sh < f` DENY | G3, narrowed (P3-1) |
| PR3-04 git alias | `bash-beads.mjs:61` (`git` in `TEXT_CMDS`, early return at ~351) | yes | `git -c alias.x='!br close b1' x` and `git config alias.x '!br close b1' && git x` allow (Worker) | G3 |
| PR3-05 read-only br denied | read set `bash-beads.mjs:23-29`; Master path `pre-tool-enforcer.mjs:322-328` | yes | Worker: `br vcs-status`, `br gate list`, `br gate show x` DENY; Master: `br close --help` DENY | G3 |
| PR3-06 `.beads` symlink | `pre-tool-enforcer.mjs:295-297` (also the same lexical test at 287 for STATE-OWNER) | yes | Worker `Write`/`Edit` of `lnk/issues.jsonl` (`lnk -> .beads`) allow; `.beads/issues.jsonl` DENY | G3 |
| PR3-07 test wording | `test/guard.test.mjs` FU-G #19 and `#9 isSupervisorChild` | n/a (test-only) | code is already correct on `aaa6357`; see P3-4 | G3 or close |
| B1 unknown-mode deny | `pre-tool-enforcer.mjs:271` (`beads: session.active && mode === "mr.beads"`) | yes | `active:false` or `mode:"weird"`: Master and Worker `br close b1` allow | **close or narrow (P1-1)** |
| BUG-2 keyword in a negation | `scripts/keyword-detector.mjs:36-38` (mr.fast pattern before omb), `:317-319` | yes | `omb Treat this as Complex (do not shortcut to simple or Mr.Fast)` -> `[MAGIC KEYWORD: mr-fast]`; also `omb, not mr.fast, please build` | H |
| BUG-3 seat verdict via SendMessage | `agents/verifier.md:39,46`, `agents/security-reviewer.md:69`, `agents/code-reviewer.md` (no msg line), `agents/reviewer.md:94,110`; hook counts only MCP msg `post-tool-verifier.mjs:~167` | yes | see P2-2 | H |
| BUG-4 6.5 and batch verifier not checked | no code reads `[ROUND-REVIEW]` at all (`grep` over `scripts/` finds none) | yes | `complete` is set by `state-bridge.cjs write --phase complete` (Bash) | **H + G3 split (P1-2)** |
| BUG-5 deliverable check reads wrong file | `scripts/subagent-stop.mjs:51-57,132`; tracker writes session dir `post-tool-verifier.mjs:315-317` | yes | project-level path vs `sessions/<id>/`; also `scripts/statusline.mjs:107-117` (P2-1) | H |
| PR3-03 phase-file paths | `skills/master/SKILL.md:156,168,188,202,209,236,275,282` | yes, but not observed failing | E2E-2 read all 8 files at `/tmp/omb-e2e-plugin-2/skills/master/references/...` using "Base directory for this skill" (`e2e-2/main-session.jsonl`) | H (P2-3) |
| Peer `disallowedTools` Monitor | `agents/*.md` line 6; `hooks/hooks.json` matcher has Monitor | n/a | enforcer already denies bead CLI and `.beads` writes through Monitor | close (P3-3) |
| doctor Step B1 legacy path | `skills/doctor/SKILL.md:219-227` | yes | reads `projects/{hash}/session.json` plus legacy; session-scoped runs write `projects/{hash}/sessions/{id}/session.json` | H (P3-5) |

## 2. Findings

### P1-1. "B1 unknown mode deny" will block normal work. Close it, or narrow it hard.
- The hooks run in every project where the plugin is installed. `session` is null in a project that never ran OMB, and `mode` is not `mr.beads` in a Mr.Fast, setup or doctor session. A deny on "mode unknown" then blocks plain `br close` by a user who is not using Mr.Beads at all. The probe shows the current rule is "off unless active mr.beads" on purpose (`pre-tool-enforcer.mjs:271`, comment at line 29).
- The real gap is narrower: a Mr.Beads session in a live phase with `active:false` after `SessionEnd` (B1 in E2E-1). That case already has the resume restore (`session-start.mjs`) and the `OMB-STATE: INACTIVE` line.
- Change: close it in closed.md with this reason, or limit it to "`session.json` exists, `mode == mr.beads`, phase not terminal, `active == false`, `deactivated_reason` not `cancel`" and make it a warn (`additionalContext`), not a deny. A deny needs a false-positive test with no session file, a Mr.Fast session, and a cancelled Mr.Beads session.

### P1-2. BUG-4 cannot be built inside one lane as the plan is written.
- `[ROUND-REVIEW]` is parsed nowhere (`post-tool-verifier.mjs` handles only ROUND-CLOSE, REVIEW-PLAN and the verdict labels). The only place `complete` is set is `scripts/state-tools/state-bridge.cjs write --phase complete` run by Master through Bash. So a fix needs three things: record the message (`post-tool-verifier.mjs`, H), a read in the `state-bridge` write path (`state-bridge.cjs`, no owner) or in the Bash guard at `pre-tool-enforcer.mjs:256` (`stateBridgeWrite`, G3), and a stored field (`review-state.mjs` or the health file, no owner).
- Change: give BUG-4 whole to H. H adds `state-bridge.cjs` (and, if it needs a field, a small `round-reviews` entry in the health file written by `post-tool-verifier.mjs`). Make `write --phase complete` (mr.beads only) print a `warning` field when no `[ROUND-REVIEW]` exists for the current round and not all beads are R0 with a reason; warn, do not refuse (BUG-4 is P3 and the Simple path has no 6.5). G3 does not touch `stateBridgeWrite`. Also move the `[ROUND-CLOSE]` order into the check: E2E-2 sent ROUND-CLOSE before the 6.5 seats.
- Add `scripts/state-tools/state-bridge.cjs` to H's file list.

### P1-3. Test fixtures that encode the bugs sit in files the other lane owns.
- BUG-5: `test/guard.test.mjs:1152` writes `STATE_DIR/tool-tracking.json` (project level) and `:1180` relies on its absence. These pass today because they encode the bug. H fixes `subagent-stop.mjs` and these tests go red in G3's file.
- PR3-03: `test/docs.test.mjs:44-51` asserts the project-relative form `skills/master/references/...`. The fix turns it red. `docs.test.mjs` is in neither lane.
- `guard.test.mjs` also holds the subagent-stop (W1 handback) tests (`:1137-1262`), so any BUG-3 SubagentStop test lands there too.
- Change: `run-all.mjs` auto-runs every `test/*.test.mjs`. Each lane writes its new tests in its own new file (`test/g3-residuals.test.mjs`, `test/h-residuals.test.mjs`) and touches no shared file. H also owns the three listed hunks (`guard.test.mjs:1152,1180` BUG-5 fixtures, `docs.test.mjs:44-51`); G3 is told not to edit `guard.test.mjs` lines 1137-1262. Name `test/helpers.mjs` as read-only for both lanes (it sits under both).

### P2-1. BUG-5 has a second reader of the same wrong file, and the check is session-wide.
- `scripts/statusline.mjs:107-117` also reads project-level `tool-tracking.json` and `subagent-tracking.json`. Both are session-scoped when `session_id` is set. `statusline.mjs` is unowned. `persistent-mode.cjs:265` and `pre-compact.mjs:64` already use the session dir, so they are fine.
- The tracker is not per agent: after the fix, Worker 2 passes the check because Worker 1 wrote files. This is a known limit, not a regression: add a `shortcut:` comment, do not add agent ids to the tracker.
- Change: H owns `statusline.mjs` for this one fix (or close that part with a reason). In `subagent-stop.mjs` pass the `stateDir` already resolved at line 311 into the check context instead of calling `resolveStateFile`.

### P2-2. BUG-3: wrong premise on the tool name, and "SubagentStop warns" reaches nobody.
- Every prompt names `mcp__beads-village__msg` (`agents/reviewer.md:94,110`, 40+ places in skills). The plugin registers the server as `mcp__plugin_oh-my-beads_beads-village__msg` (AGENTS.md says so). So the reviewer in E2E-2 may have had no such tool name to call. The plan says "full MCP tool name"; a single literal name is wrong for a project `.mcp.json` install. Fix the four seat files (`reviewer`, `verifier`, `code-reviewer`, `security-reviewer`; `code-reviewer.md` has no msg line at all) with one sentence naming both spellings and "never `SendMessage` for the verdict". Leave the other ~40 short-form mentions (AGENTS.md convention) and list that as not done.
- A SubagentStop hook cannot add context for Master. Only `decision: "block"` reaches the seat. So replace "warns" with "blocks once" (the W1 handback check already does this, with the `stop_hook_active` guard at `subagent-stop.mjs:~319`). The seat's handback has `Bead: <id>` and a role, so the hook can read `reviews/<Bead>.json` `seats_returned[<seat>]` (`review-state.mjs:405`) with existing reads. Skip when `Bead:` is absent (validate, batch, phase reviews) and when the plan has no such seat.
- Test: a seat handback with `Bead:` and no recorded verdict is blocked once; the same after `[APPROVE]` is not; a `MODE: batch` verifier is never blocked.

### P2-3. PR3-03: premise is weaker than stated, and the fix scope is unclear.
- E2E-2 shows all 8 phase files read at the right absolute paths (model used the injected "Base directory for this skill"). No failure was seen.
- Claude Code 2.1.332 does substitute `${CLAUDE_SKILL_DIR}` (found in the binary), but only in the skill body, not in files read with `Read`. So the 8 pointers in `skills/master/SKILL.md` can change; the 55 relative `skills/<x>/references/...` mentions across `agents/` and 17 skill files cannot all be fixed this way, and the plan names only master.
- Also `${CLAUDE_PLUGIN_ROOT}` appears inside reference files (`skills/master/references/phase-0-memory.md:45`, `advanced.md:7`). Those are read as plain text, so the variable is never substituted there.
- Change: fix only `skills/master/SKILL.md` pointers (8 lines) and the `docs.test.mjs:44-51` assert; list the rest as "closed, observed working in E2E-2". Add to E2E-3: record the first `Read` path for a phase file and the first state-bridge call from a phase file.

### P2-4. Agent-file ownership includes Mr.Fast files.
- H owns `agents/*.md`, which includes `executor.md` and `fast-scout.md`. The standing rule (spec, `AGENTS.md`) is that Mr.Fast files are not edited, and PR3 check 5 proved the diff is empty. Change: H owns `agents/{verifier,reviewer,code-reviewer,security-reviewer,worker}.md` only (BUG-3 plus the Monitor item if kept). Add a diff check `git diff --stat main...HEAD -- agents/executor.md agents/fast-scout.md skills/mr-fast skills/fast-scout` that prints nothing.

### P2-5. E2E-3 is worth running, but scope it, and a fix round makes it stale.
- Worth it: Monitor has never run live (closed.md section 5); the Supervisor report path (BUG-1 fix `6aee810`, Edit glob) was never seen working live; `${CLAUDE_SKILL_DIR}`; seat verdicts through the plugin MCP name. The model skipped batch and 6.5 (E2E-2 M4) on its own, so BUG-4 will not show unless forced: end with a nudge "set phase complete now" and expect the `warning`.
- BUG-2 and BUG-5 are fully reproducible with hook input; the live run only confirms wiring. Do not count them as the reason for 90-120 min.
- Checks that decide pass: (1) first prompt `omb ... (do not use Mr.Fast)` -> `mode: mr.beads`; (2) every seat verdict reaches `reviews/<id>.json` without a nudge; (3) no Worker blocked with `Tool tracking shows file modifications (NOT FOUND)`; (4) `supervisor-1.md` written by the hook run; (5) one probed `Monitor br close b1` from a Worker denied; (6) premature `complete` shows the BUG-4 warning.
- Plan change: a fix round after R3 changes the head, so the E2E-3 evidence is for an older tree. Say in the plan: fix-round changes re-run `npm test` x3, validate, and only the live check that failed; do not repeat E2E-3. Consider a Simple-intent run (skips Scout) to cut to about 60 min.

### P3-1. PR3V-06: fix only the `<file` form; close the rest as the closed #14 class.
- Do `at now < f`, `crontab - < f`, `crontab < f` (treat `<file` as a script to read, as `sh < f` already is). Close `cat f | at now`, `at -f $PWD/f`, a path with a space: the same text without at/crontab also passes on `aaa6357` (`bash $PWD/evil.sh`), so a fix only for at/crontab is inconsistent. List them in closed.md.

### P3-2. PR3-06 needs a real-path comparison on both sides, and covers file tools only.
- Compare `realpath(deepest existing ancestor of the target)` with `realpath(join(cwd,".beads"))`, not with the lexical `join(cwd,".beads")`: if `cwd` itself is under a symlink (for example `/home` -> `/var/home`) a fix that resolves only the target would deny everything or nothing. `.beads` may itself be a link (the `redirect` rule from P3-3 in the learned list). A missing target (new file) must still work.
- One helper `insideReal(path, root)` fixes both the `.beads` test (295) and the STATE-OWNER test (287). The Bash guard stays lexical (`echo x > lnk/issues.jsonl` passes); say so in closed.md. Test with a real symlink in a scratch dir.

### P3-3. "Peer disallowedTools Monitor": close it.
- The enforcer already treats Monitor like Bash (denied `Monitor {command:"br close b1"}` for a Worker in `pr3-review.md` check 3). Adding it to the agent frontmatter would stop the Worker and test-engineer from watching a test or dev server. Whether an unknown tool name in `disallowedTools` is accepted was not checked. Close with that reason; if kept, apply it to the four reviewer seats only.

### P3-4. Acceptance (1) cannot hold for PR3-07 and F3.
- PR3-07 is test-only: the code is already right on `aaa6357`, so no new test can fail there. F3 is a check gap. Put both in the "closed" group, and PR3-07 as "two hook-level asserts added, no fail-before possible". Also PR3-05 `vcs-status`/`gate list` fail-before is fine (they are denied now). Keep `br gate report` and `br audit` denied (they write); first confirm `vcs-status` and `gate list` in a scratch dir under `/tmp` with `--db` pinned.

### P3-5. doctor Step B1 is wrong about the path, not just "legacy".
- `skills/doctor/SKILL.md:219-227` reads `projects/{hash}/session.json`. In a session-scoped run the file is `projects/{hash}/sessions/{id}/session.json` (E2E-2: no project-level `tool-tracking.json` existed). Change the step to list `sessions/*/session.json` newest first and keep the legacy line as the last fallback. Docs-only; the test is a `docs.test`-style grep, placed in the H test file.

### P3-6. BUG-2 and F1 fix details (false positives).
- BUG-2: use "earliest invoke keyword in the prompt wins" among `mr.fast`, `mr.beads`, `omb`, plus "ignore an invoke keyword that follows a negator within three words" (`not`, `no`, `without`, `don't`, `instead of`). Do not reorder `cancel`, `update`, `setup`, `doctor`. Test rows both ways: `mr.fast fix y, not omb` -> fast; `omb ... not Mr.Fast` -> omb; `what is mr.fast` still informational. `run-tests.mjs` has 113 keyword-detector lines to keep green.
- F1: replace `[\n\v\f\r]` in the value with a blank after the `\_` handling, then scan. Add a row `env -S 'A=1\nbr list'` (allowed, a read).

## 3. Hand-offs and what cannot be tested before E2E-3
- H -> G3: none if P1-2 is taken (BUG-4 stays in H).
- G3 -> H: none after P1-3.
- Only live: Monitor (never run), `${CLAUDE_SKILL_DIR}` use by the model, seat verdict by MCP name, Supervisor report from the hook run. Everything else has a hook-level test.
- Integrator: new `test/*.test.mjs` files are picked up by `run-all.mjs` automatically; counts in `AGENTS.md` (585 tests, per-file list), `README.md`, `.claude/CLAUDE.md` need updating; `closed.md` section 6 gets one row per closed item with the reasons above (F3, PR3-07, Peer Monitor, B1 or its narrow form, PR3V-06 tail, PR3-03 beyond master).

## 4. Not checked
- Real `br vcs-status` / `br gate list` behaviour (read-only assumed from `--help` text only).
- `${CLAUDE_SKILL_DIR}` behaviour live (only the binary string check).
- Whether an unknown name in `disallowedTools` is accepted.
- `npm test` x3 was not run (not part of the review scope).

HANDBACK: Reviewer FINDINGS
Counts: P1=3 P2=5 P3=6
