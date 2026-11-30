# Lane H report: flow residuals (R1)

Branch `feat/res-h` from `aaa6357`, worktree `/home/nhatsang/Working/Code/OhMyBeads-res-h`. Pushed head: `8acb94d3fc7b49614219384a921fbcb833197e54`. No PR opened.

## 1. Items

All six items are fixed. "Fails on aaa6357" was checked by copying `test/h-residuals.test.mjs` into a detached worktree at `aaa6357` and running it there (16 of 18 tests fail; the 2 that pass there are controls, see section 3).

| ID | Result | Commit | Test (in `test/h-residuals.test.mjs`) | Fails on aaa6357 |
|---|---|---|---|---|
| BUG-2 keyword in a negation | fixed | `67aa049` | `BUG-2: the four rows of the ruling`; `BUG-2: the earliest invoke keyword wins (spellings and case)`; `BUG-2: a negated keyword is ignored, a keyword after a negation is taken`; control `BUG-2: cancel, setup, doctor and update keep their place` | yes (3 of 4; the control passes on both) |
| BUG-3 seat verdict via SendMessage | fixed (part a: 4 agent files; part b: SubagentStop block) | `b0e7b1f` | `BUG-3: a seat handback with Bead: and no recorded verdict is blocked once, with both msg spellings`; `BUG-3: no block without Bead:, without a plan naming the seat, or for the other seats' verdicts`; `BUG-3: the four seat agent files name both msg spellings and forbid SendMessage for a verdict` | yes (all 3) |
| BUG-4 Phase 6.5 / batch never checked | fixed (warn only) | `ac4fa3f` | `BUG-4: complete without [ROUND-REVIEW] warns and still succeeds`; `BUG-4: [ROUND-CLOSE] before [ROUND-REVIEW] warns`; `BUG-4: all beads R0 skips with a reason need no [ROUND-REVIEW]; an R0 skip without a reason does`; `BUG-4: the check is for mr.beads at phase complete only; round 2 needs its own [ROUND-REVIEW]`; control `BUG-4: a [ROUND-REVIEW] for the round, sent before [ROUND-CLOSE], clears the warning` | yes (4 of 5; the control passes on both, there is never a warning on aaa6357) |
| BUG-5 deliverable check reads the wrong file | fixed (subagent-stop and statusline) | `d0ab6b4` | `BUG-5: a Worker passes when the session-scoped tool-tracking.json shows writes`; `BUG-5: a project-level tool-tracking.json does not stand in for the session's`; `BUG-5: the real tracker output (post-tool-verifier with session_id) satisfies the check`; `BUG-5: statusline reads the session-scoped tracking files` | yes (all 4) |
| PR3-03 master phase-file pointers | fixed (8 pointers); other relative mentions closed | `407fc3d` | `PR3-03: the 8 phase-file pointers in master SKILL.md use ${CLAUDE_SKILL_DIR}`; `test/docs.test.mjs` lines 44-51 now assert the `${CLAUDE_SKILL_DIR}` form | yes |
| doctor Step B1 | fixed | `541ad8b` | `doctor Step B1: lists sessions/*/session.json newest first and keeps the project-level file as the last fallback` | yes |
| (tests) | all new tests | `8acb94d` | `test/h-residuals.test.mjs`, 18 tests | n/a |

### What each fix does

- **BUG-2** (`scripts/keyword-detector.mjs`): before the keyword loop, the three invoke groups (mr.fast, mr.beads, omb) are ranked by the index of their first match that is not informational and not negated. Only the earliest one routes; the other invoke entries `continue`. A match is negated when the text before it ends in `not|no|without|don't|instead of` plus at most 2 words; a `, ; : ! ?` or a word ending in `.` ends that window. `cancel`, `update`, `setup`, `doctor`, `learn` and `external-context` keep their order and are untouched.
- **BUG-3a**: one bullet in the `Tool_Usage` of `agents/reviewer.md`, `verifier.md`, `code-reviewer.md`, `security-reviewer.md`: names `mcp__plugin_oh-my-beads_beads-village__msg` (plugin) and `mcp__beads-village__msg` (project `.mcp.json`) and says a verdict is never sent with SendMessage. `code-reviewer.md` had no msg line; it has one now.
- **BUG-3b** (`scripts/subagent-stop.mjs`, new `missingSeatVerdict`): for a Reviewer handback with result APPROVE or FINDINGS and a `Bead:` line, reads `reviews/<bead>.json`. If the plan lists the seat and `seats_returned[seat]` is empty, it adds one problem to the existing block. `stop_hook_active` already stops a second block. The message names both tool spellings.
- **BUG-4** (`scripts/post-tool-verifier.mjs`, `scripts/state-tools/state-bridge.cjs`): Master's `[ROUND-REVIEW] <slug> <k>` and `[ROUND-CLOSE] <slug> <k>` are written to `hook-health.json` as `rounds[k].review|close = {seq, ...}` (a shared counter `seq` orders them). This is recorded before the supervisor `at` check, so it also works with `supervisor.at = []`. `state-bridge.cjs write --phase complete` in a `mr.beads` session prints `warning` when the highest round has no review, or its close has a lower `seq` than its review. It still writes and prints `success: true`. No review is fine only when every bead record is an R0 skip (`bead_risk` or `risk` R0, no seats, non-empty `plan_reason`). `pre-tool-enforcer.mjs` is untouched.
- **BUG-5**: `subagent-stop.mjs` passes the `stateDir` resolved in `main` to the Worker check (`ctx.stateDir`); `statusline.mjs` reads `tool-tracking.json` and `subagent-tracking.json` from `sessions/<stdin session_id>/` first, then the project file, then the legacy dir. `shortcut:` comment in `subagent-stop.mjs`: tracker is session-wide, not per agent.
- **PR3-03**: the 8 `Before Phase N read ...` lines in `skills/master/SKILL.md` use `${CLAUDE_SKILL_DIR}/references/...`.
- **doctor B1**: lists `~/.oh-my-beads/projects/{hash}/sessions/*/session.json` with `ls -t`, then the project-level file and the legacy file as last fallbacks.

## 2. Nearby inputs tried

BUG-2 (real `keyword-detector.mjs`, fresh `OMB_HOME` each time; script `/tmp/omb-h-probe/probe.mjs`):

| Prompt | Routes to |
|---|---|
| `omb Treat this as Complex (do not shortcut to simple or Mr.Fast)` | Mr.Beads |
| `omb, not mr.fast, please build` | Mr.Beads |
| `mr.fast fix y, not omb` | Mr.Fast |
| `what is mr.fast` | no keyword (informational) |
| `MR.FAST fix y; no omb` | Mr.Fast |
| `omb. Not mr.fast.` | Mr.Beads |
| `Mr Fast: fix it, not oh-my-beads` | Mr.Fast |
| `omb without mr.fast please` | Mr.Beads |
| `mrfast, don’t use omb` (curly apostrophe) | Mr.Fast |
| `not mr.fast, use omb to build x` | Mr.Beads (the comma ends the negation window) |
| `do not use mr.fast, omb build x` | Mr.Beads |
| `without omb, mr.fast fix the typo` | Mr.Fast |
| `mr.fast fix it instead of omb` | Mr.Fast |
| `not really a good idea omb build x` | Mr.Beads (negator more than 3 words away) |
| `mr.beads build x, not mr.fast` | Mr.Beads |
| `OMB build a thing, mr.fast is too small` | Mr.Beads |
| `Mr.Fast fix x, then omb later` / `mrfast fix x and omb` | Mr.Fast |
| `cancel omb (not mr.fast)`, `setup omb, not mr.fast`, `doctor omb`, `update omb` | cancel, setup, doctor, update (order unchanged) |
| `how does omb work, not mr.fast`; `what is omb? mr.fast fix x` | no keyword (informational window, same as on aaa6357) |

BUG-3 (real `subagent-stop.mjs`):

| Handback | Result |
|---|---|
| reviewer APPROVE, `Bead: bd-1`, plan names `reviewer`, no verdict | blocked once (text names SendMessage and both msg spellings) |
| same with `stop_hook_active: true` | passes |
| same after `[APPROVE] bd-1` recorded by the real post hook | passes |
| reviewer FINDINGS, `Bead: bd-1`, no verdict | blocked |
| `Phase-Review: f 1` instead of `Bead:` | passes |
| no `Bead:` line (validate, batch) | passes |
| verifier with `Bead: bd-1` when the plan lists only `reviewer` | passes |
| `Bead: bd-9` with no review record | passes |

BUG-4 (real `state-bridge.cjs`, session-scoped `--session-id s9` probe `/tmp/omb-h-probe/p2.mjs`, and the hook-driven tests):

| Situation | `warning` |
|---|---|
| Simple path, no bead records at all, no `[ROUND-REVIEW]` | none (every bead of zero is an R0 skip). See "Not done" |
| R1 bead (reviewer seat), no `[ROUND-REVIEW]` | yes |
| `[ROUND-CLOSE]` seq before `[ROUND-REVIEW]` seq | yes, names the order |
| review then close | none |
| R0 skip with reason, no review | none |
| R0 skip with empty `Reason`, no review | yes |
| round 1 reviewed and closed, round 2 closed with no review | yes, names round 2 |
| phase other than `complete`; `mr.fast` session | none |
| corrupt `hook-health.json` | treated as no rounds; write still succeeds |

BUG-5: session-scoped file with writes passes; project-level file only (session has none) blocks; the real tracker (post-tool-verifier with `session_id`) writes the file the check reads; statusline shows `files:3` and `agents:` only when `session_id` is in stdin.

## 3. Controls that pass on aaa6357 (so the table says "3 of 4" and "4 of 5")

- `BUG-2: cancel, setup, doctor and update keep their place`: guards the "do not reorder" rule.
- `BUG-4: a [ROUND-REVIEW] for the round, sent before [ROUND-CLOSE], clears the warning`: on aaa6357 there is never a warning, so it passes trivially.

## 4. Proof

`npm test`, three runs in a row on head `8acb94d` (6 files: docs 8, e2e-fix 28, guard 133, h-residuals 18, run-tests 388, supervisor 28):

| Run | Result |
|---|---|
| 1 | TOTAL: 603 \| PASSED: 603 \| FAILED: 0 \| FILES: 6 (0 bad) \| 102.3s |
| 2 | TOTAL: 603 \| PASSED: 603 \| FAILED: 0 \| FILES: 6 (0 bad) \| 101.2s |
| 3 | TOTAL: 603 \| PASSED: 603 \| FAILED: 0 \| FILES: 6 (0 bad) \| 101.1s |

Baseline before my change: 585 (docs 8, e2e-fix 28, guard 133, run-tests 388, supervisor 28). Delta is the 18 new tests.

`claude-ocp plugin validate --strict .` (in the worktree): `Validation passed`.

Mr.Fast check, `git diff --stat aaa6357...HEAD -- agents/executor.md agents/fast-scout.md skills/mr-fast skills/fast-scout` prints nothing (checked on the working tree before the commits too).

All scratch is under `/tmp` (`/tmp/omb-h-probe`, `/tmp/omb-h-home`, a detached base worktree `/tmp/omb-h-base`, now removed). Tests use `OMB_HOME` under `.test-workspace/`. `~/.beads`, `~/.claude` and `~/.oh-my-beads` were not used.

## 5. Patch file for other files

None. No assert turned red in a file I do not own. `test/guard.test.mjs` stayed green with my change because `stop()` sends no `session_id`, so the state dir is the project root and the fixtures at ~1152 and ~1180 were already valid for that case. I only added comments there (`slpStopSetup` and the PR-19 test) and put the session-scoped cases in `test/h-residuals.test.mjs`.

## 6. Deviation to review

- `test/docs.test.mjs` line 37 (outside the owned lines 44-51) changed too. The test `every references/*.md named by master SKILL.md exists, and every file there is named` matched only `master/references/<file>`. After the PR3-03 fix, the Phase 1-7 files are named only as `${CLAUDE_SKILL_DIR}/references/<file>`, so that test went red. The regex now matches `(?:master|CLAUDE_SKILL_DIR\})/references/`. Nobody else edits this file in this round.

## 7. Closed or not done

- Other relative `skills/<x>/references/...` mentions (the 5 remaining ones in `skills/master/SKILL.md`, lines 144, 169, 190, 310, 348, plus those in `agents/` and 17 skill files): closed, they were read correctly in E2E-2. `${CLAUDE_SKILL_DIR}` is substituted only in the skill body, not inside files read with `Read`.
- The other short-form `mcp__beads-village__msg` mentions in skills and phase files (about 40): not done, as ruled.
- BUG-4 limits: the current round is the highest round number the hooks saw. A round with no `[ROUND-REVIEW]` and no `[ROUND-CLOSE]` at all is invisible (marked `shortcut:` in `state-bridge.cjs`). A session with no bead records raises no warning. It is a warning only, as ruled.
- BUG-3b only blocks a seat whose handback has `Bead:` and whose plan lists that seat. A seat that sends neither a verdict nor `Bead:` is caught only by the existing handback rules.
- BUG-5: the tracker is session-wide, not per agent (`shortcut:` comment); a second Worker passes when the first one wrote files. `statusline.mjs` `readSession` still reads the project-level `session.json` (not in the brief).
- BUG-2 limits: lexical negation window (`shortcut:` comment); `not only omb` counts as a negation.
- Not run live: the real Claude Code run (E2E-3). `${CLAUDE_SKILL_DIR}` use by the model, and seat verdicts under the plugin MCP name, are only checkable there.
- AGENTS.md test counts (585, per-file list) are the integrator's.
