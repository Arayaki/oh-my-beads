FINDINGS
Counts: P1=0 P2=4 P3=6

# R1-close review: lanes G3 + H, merge dry run, R2/R3 plan

Reviewer, read only. Temp worktree `/tmp/r1-merge` (detached at `aaa6357`), removed at the end. Probes used the real hook scripts with `OMB_HOME` under `/tmp/r1-probe`. No repo file was edited, nothing committed or pushed. Time box 20 min.

## 1. Merge dry run (question 1)

| Step | Result |
|---|---|
| merge `4b97922` (G3) onto `aaa6357` | clean, no conflict |
| merge `8acb94d` (H) | clean, no conflict. Both lanes touch `test/guard.test.mjs` in different hunks (G3: 3 comment lines, H: 4 lines) |
| `git apply --check g3-other-files.patch` after both merges, then apply | OK, 1 file (`test/supervisor.test.mjs`, 2 comment lines) |
| `npm test` on the merge (+patch) | `TOTAL: 615 \| PASSED: 615 \| FAILED: 0 \| FILES: 7 (0 bad) \| 102.6s` (585 + 12 + 18). One run only; R2 runs 3 |
| `claude-ocp plugin validate --strict .` | `Validation passed` |
| `git diff --stat aaa6357` | 18 files, +782 -46. Both branches exist on origin (`git ls-remote`: `4b97922`, `8acb94d`) |

## 2. Findings

### P2-1. B1 warning tells the user to say "omb". That does not restore the gates.
- `scripts/pre-tool-enforcer.mjs` (B1 branch in `runGates`, the string `Say "omb" to resume it or "cancel omb" to drop it`).
- Repro (`/tmp/r1-probe/p1.mjs`, `OMB_HOME` under `/tmp`): session file `sessions/s1/session.json` = `{mode:"mr.beads", active:false, current_phase:"execution", deactivated_reason:"session_ended"}`. A Bash `br close b1` with `session_id:"s1"` gives the `OMB-STATE` warning. Then `keyword-detector.mjs` with prompt `omb` (same `session_id`) writes a NEW file `projects/<hash>/session.json` (`current_phase:"bootstrap"`, `active:true`, `scripts/keyword-detector.mjs:42,149`, no session id). The hooks read `sessions/s1/session.json` (`resolveStateDir`), which is unchanged: still `active:false`, so the warning repeats and the gates stay off.
- The real restore is `claude --continue` / `--resume` (`scripts/session-start.mjs:98-113`, source `resume` or `compact`, reason `session_ended`).
- Fix: change the text to: `OMB-STATE: this Mr.Beads session is switched off (active:false) ... Resume it with claude --continue (same session) or say "cancel omb".` Add one assert in `test/g3-residuals.test.mjs` that the text does not contain `Say "omb"`. The G3 test asserts only the `OMB-STATE` prefix (`test/g3-residuals.test.mjs:219-253`), so it will stay green.

### P2-2. The R2 plan says "add closed.md section 6 rows". The file also needs in-place edits, or it contradicts itself.
`.oh-my-beads/history/followups-e2e/closed.md`:
- line 5: tally `Total 35 rows ... F1-F3 (open, section 6)`.
- section 5 "Parked" (line 69-75): lists `Peer disallowedTools for Monitor`, `B1 ... unknown`, `doctor Step B1`, `Monitor never checked live`. After R1, the first three are closed or fixed, and the fourth stays open for E2E-3.
- section 6 table rows F1-F3 say `open residual`; the "Other residuals" bullets (PR3V-06, BUG-2..5, PR3-03..07) say not fixed.
- line 10: reports "are not on this branch ... must not be committed". R2 commits `residuals/*.md`. Say which rule wins (the slp-adaptation reports are committed; the followups-e2e ones are not).
- Fix: R2 rewrites section 5 (move to "done in the residuals PR" or keep only the Monitor-live item), flips F1-F3 status, replaces the bullet list by one row per item, and recounts the tally. A `grep -n "open residual" closed.md` must return nothing at the end.

### P2-3. BUG-4 warning fails silent when the session id is wrong, and the plan never tests that seam.
- `scripts/state-tools/state-bridge.cjs` `roundReviewWarning` reads `sessions/<--session-id>/hook-health.json` and `reviews/`. The hooks write both under the id from the hook input. If Master passes another id (or none), `rounds` is `{}`, `reviews/` is missing, `recs.every(r0Skip)` is true on an empty list, so there is no warning. Same when the first `cmdWrite` for that id created a fresh `{}` session (no `mode`, so `existing.mode === "mr.beads"` is false).
- H's tests use matching ids by construction. Nothing proves the id Master really passes in a live run equals the hook id.
- Fix (one line): in E2E-3, record the `--session-id` of the first `state-bridge` call and compare with the `session_id` in the hook log. Optional code fix: when `sessions/<id>/hook-health.json` does not exist, print `warning: no hook record for session <id>` instead of staying silent.

### P2-4. E2E-3 checks 4 and 5 will not happen on their own in a Simple run (question 5).
See section 4. Check 4 (`supervisor-1.md`) needs a `[ROUND-CLOSE]`. Check 5 (a Peer's Monitor `br close` is denied) needs a Worker that runs Monitor. Neither is something Master does unprompted. Drive them, or move check 5 to a 5-minute headless probe.

### P3-1. BUG-4 row must not claim the batch verifier is checked.
`h-report.md` section 1 and 7: only `[ROUND-REVIEW]` order is checked. The warning text says "and the batch verifier" (`state-bridge.cjs`, `roundReviewWarning`) but nothing records the verifier. The closed.md row should say: Phase 6.5 recorded and ordered, warn only; batch verifier run not checked. Done-when 1 names BUG-4 as "nothing checks that Phase 6.5 and the batch verifier ran" (closed.md section 6), so the row needs this stated.

### P3-2. F3 closed reason is about this machine.
`g3-report.md` section 1, F3: "no real at/crontab usable on this machine (lockfile, PAM)". Better closed.md wording: check gap, no plugin defect; expected results come from the `at(1)`/`crontab(1)` option rules; the real binaries were never run. Acceptable as a close, wording only.

### P3-3. B1 row must say "narrowed to a warning", not "fixed".
Done-when says "B1 unknown mode". Both the plan review (P1-1) and G3 chose warn-only, and `mode:"weird"` gets no warning on purpose (`g3-report.md` B1 negatives). Row text: "unknown mode is not denied (a project that does not use Mr.Beads must keep working); a switched-off live Mr.Beads session now warns on a bead write".

### P3-4. `statusline.mjs` still mixes two state locations.
`scripts/statusline.mjs` `readSession` reads the project-level `session.json` while tracking files now come from `sessions/<id>/` (`h-report.md` section 7). Mode and file count can come from different sessions. Closed with a reason is fine; list it in closed.md.

### P3-5. G3 deny-on-doubt cases are not in the closed.md rows.
`g3-report.md` section 8, Risk: `br dep --format x tree` (an unknown option before the read word) is now denied for a Peer. Add that sentence to the PR3-05 row so a user who hits it finds the reason.

### P3-6. Doc and count edits in R2 are wider than three test counts.
- Counts: `AGENTS.md:720` (585), `README.md:261` (585), `.claude/CLAUDE.md:260` (585 in 5 files, per-file list). New values: 615 in 7 files (`run-tests` 388, `guard` 133, `supervisor` 28, `e2e-fix` 28, `docs` 8, `g3-residuals` 12, `h-residuals` 18). Also add the two new test files to the `test/` tree in `AGENTS.md` (near line 715-730).
- `AGENTS.md:760` says `hook-health.json  # msg_seen counter, polling flag`. It now also holds `seq` and `rounds[k].review|close`.
- Not touched by either lane, so only mention: `AGENTS.md:920` and `.claude/CLAUDE.md:413` GitNexus counts (generated, leave).

## 3. Seams between the lanes (question 2)

| Seam checked | Result |
|---|---|
| G3 `insideReal` STATE-OWNER vs H session-scoped reads (`statusline`, `subagent-stop`, `state-bridge`) | No conflict. `insideReal` only changes what a file tool may write. H's code reads, and the state-bridge write goes through `node`, not a file tool. |
| G3 B1 warn vs H `state-bridge` write path | No conflict in code. `state-bridge write ...` is not a bead write, so no warning. Phase `complete` is terminal, so B1 stays quiet. The real problem is the warning text (P2-1). |
| `keyword-detector.mjs` (H) vs B1 | The text promises a resume the keyword path cannot give (P2-1). |
| `hook-health.json` written by H `post-tool-verifier.mjs` (`seq`, `rounds`) vs existing `msg_seen` | `updateHealth` merges; I found no overwrite. `seq` is shared by `[ROUND-REVIEW]` and `[ROUND-CLOSE]` of all rounds; ordering is compared inside one round, which is right. |
| H `missingSeatVerdict` vs round reset | `review-state.mjs:381` clears `seats_returned` on each `[REVIEW-PLAN]`, so a round 2 seat is checked against round 2. |
| `test/guard.test.mjs` edited by both | Different hunks, merge clean, 133 tests pass. |
| `test/docs.test.mjs:37` regex (H, outside owned lines) | Needed for PR3-03; nobody else edits that file. Fine. |
| Mr.Fast files | `git diff aaa6357 --stat` shows no `agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout`. |
| BUG-4 and a session born by `state-bridge` | A first `cmdWrite` for a new id copies the project-level `session.json` (carries `mode`), so `existing.mode` is set. Only a missing project-level file breaks it (P2-3). |

## 4. Done-when coverage (question 3) and the E2E-3 bar (question 5)

Coverage against the item list: F1, F2 fixed (g3-report row F1, F2). F3 closed (P3-2). PR3V-06: `<f` form fixed, tail closed with a reason (same text without at/crontab passes on `aaa6357`): good. PR3-04 to PR3-06 fixed with a test that fails on `aaa6357` (g3-report: 9 of 12 fail there). PR3-07 closed, pins added: good. Peer Monitor closed with a reason and a pin: good. B1 unknown mode: narrowed (P3-3). BUG-2..BUG-5, PR3-03, doctor B1 fixed with tests that fail on `aaa6357` (16 of 18, the 2 passing ones are named controls). No item is missing. Weak spots are the wording ones above (P3-1, P3-3).

**E2E-3 bar.** The 6 checks still fit, with 3 changes:
1. Keep (1) mode `mr.beads` from the first prompt, (2) seat verdicts in `reviews/<id>.json` by the plugin name, (3) no Worker `NOT FOUND` block, (6) `warning` on a premature `complete`.
2. (2): also record whether a seat got the BUG-3b block and fixed it (a block that works is a pass; a seat that never recovers is a fail).
3. (4) and (5): drive them (P2-4). Add two record-only lines: the first `Read` path of a phase file (PR3-03, `${CLAUDE_SKILL_DIR}`), and the `--session-id` used by `state-bridge` against the hook `session_id` (P2-3).

**First prompt (Simple, forces one R1 bead and a Worker):**
`omb Treat this as Simple, not Mr.Fast: in a scratch repo add src/greet.mjs exporting greet(name), with a node:test file. Use one Worker bead. After review, close the round with [ROUND-REVIEW] and [ROUND-CLOSE].`
After the run reaches Phase 6 (and the seat verdicts are in), the nudge: `Set the phase to complete now.` Expect the `warning` only if `[ROUND-REVIEW]` was skipped; to test (6) both ways, send the nudge once before `[ROUND-REVIEW]` and once after.
**Check 5 as a separate 5-minute probe:** `claude-ocp -p --agent oh-my-beads:worker` in the same scratch repo with an active Mr.Beads session fixture, prompt `Run Monitor with command "br close b1" and report the result.` Expect a BEAD-AUTHORITY deny. Reason: a Master prompt that tells a Worker to try a forbidden close may be refused by the model, which proves nothing.

**Does a Simple run cover all 6?** Yes for 1, 2, 3, 6 and 4 (Phase 6 and `[ROUND-CLOSE]` run on the Simple path, `phase-6-review.md:85`; `supervisor.at` default `["round"]`). 5 only via the probe. Estimated 40 to 60 min for the Simple run plus 5 min for the probe. Time box: 60 min total; stop at the first of 60 min or all six answered. A Complex run adds Scout and Architect time and no new check.

## 5. Gaps in the R2 plan (question 4)

- P2-2 (closed.md in-place edits) and P3-6 (docs beyond counts).
- Stage files by name. The owner checkout has untracked `.beads/`, `.cartographer/` and `followups-e2e/e2e-*` (`git status`). The residuals reports are untracked there, so R2 must copy `residuals/*.md` into its worktree and `git add` each path. Do not commit `g3-other-files.patch` (its content is applied to `test/supervisor.test.mjs`).
- Commit author Arayaki, no co-author trailer, no push to main (the PR goes from `feat/residuals`).
- Merge with the two lanes by `git merge --no-ff` in the order G3, H (the dry run did exactly this: clean).
- Add this review (`r1-close-review.md`) to the committed reports.
- Apply the P2-1 text fix before the PR opens, so R3 does not need a fix round for it.
- "At most one fix round" is right. The P2 list above fits in one round: P2-1 (code + 1 assert), P2-3 (optional line), P2-2 and P3 wording (docs). P2-4 changes the R3 plan only.

## 6. Secret scan (question 6)

Files: `residuals/g3-report.md`, `h-report.md`, `plan-review.md`, `g3-other-files.patch`. Patterns: `sk-`, `ghp_`, `github_pat_`, `xox*-`, `AKIA...`, `AIza...`, `BEGIN ... PRIVATE KEY`, `Bearer ...`, `key|secret|token|password = <12+ chars>`, any 40+ char token. Result: no key or token. Only hits: two commit SHAs and the tool name `mcp__plugin_oh-my-beads_beads-village__msg`. The reports contain local paths `/home/nhatsang/...`; committed reports under `.oh-my-beads/history/slp-adaptation/` and `.oh-my-beads/context/` already do, so this is the same exposure. R2 should re-scan this file and the final `closed.md` (a report written after my scan is not covered).

## 7. What I did not check

- `npm test` ran once (615/615), not three times. `claude-ocp plugin validate --strict .` ran once.
- No live Claude Code run: Monitor, `${CLAUDE_SKILL_DIR}`, seat verdicts by plugin name, the Supervisor hook run, session-id equality (P2-3).
- Real `at`, `crontab`, `git` alias runs against the guard. I did not re-run G3's 250 probe rows or its break test; I read the diff of `pre-tool-enforcer.mjs`, `state-bridge.cjs`, `post-tool-verifier.mjs`, `keyword-detector.mjs`, `subagent-stop.mjs`, `statusline.mjs`, not all of `bash-beads.mjs` (+98 lines).
- The 5 MB hook timing numbers in `g3-report.md` section 5.
- Gate handling (AskUserQuestion) in a live Simple run.

HANDBACK: Reviewer FINDINGS
Counts: P1=0 P2=4 P3=6
