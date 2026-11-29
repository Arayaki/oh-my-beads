# R4 integration report: SLP adaptation (Mr.Beads)

Integrator: R4 worker. Branch `feat/slp-workflow`. Spec: `.oh-my-beads/plans/slp-adaptation.md` @ 2679fa7. Date 2026-11-30.
PR: https://github.com/Arayaki/oh-my-beads/pull/2. Head sha: last section.

## 1. Merges

Order as in spec section 12 step 4, all `--no-ff`, run on `feat/slp-workflow` @ 2679fa7.

| Merge | Commit | Result |
|---|---|---|
| `feat/slp-a` (dc7f31b) | 461a0a9 | clean, 20 files, no conflict |
| `feat/slp-b` (2636436) | bfc3e5c | clean, 16 files, no conflict |
| `feat/slp-c` (6465948) | 2f09973 | clean, 17 files, no conflict |

Conflicts: none. The lanes owned disjoint files, so O held. All commits are authored by `Arayaki <nhatsang.dev@gmail.com>`; `git log 2679fa7..HEAD --format=%B | grep -ci co-authored` = 0.

Commits after the merges (all on `feat/slp-workflow`):

| Commit | Subject |
|---|---|
| 27ddf72 | fix(slp): read reserve grants from content-block arrays; never reuse an existing supervisor report number |
| e701cbf | docs: SLP roles, verdict flow, Supervisor and config in AGENTS.md, CLAUDE.md, README.md; version 1.4.0 (also `agents/master.md` one-word fix, section 3) |
| 590cf54 | docs: lane A, B, C reports for the SLP adaptation |
| (this report) | docs: integration report |

## 2. O.4 files (integrator)

| File | Change |
|---|---|
| `AGENTS.md` | Mr.Beads agents row; new "Supervisor-Lead-Peer (SLP) Roles" section (roles table, dispositions, handback block, verdict flow, review selection R0-R3, Supervisor, config keys); flow diagrams and Phase 3, 4, 5, 6, 6.5, 7 text; `[ROUND-CLOSE]` loop-back with `Is-Final-Phase`; Phase 7 closure check uses `br list --json` or `.beads/issues.jsonl` (R-18, U18); agent table now 13 rows (Supervisor added, Master lists `add`, Architect and Reviewer no `add`); spawning bullets (only Master spawns); skills table (+ Supervise); context isolation rows; lifecycle; Concurrency Rule 4 and 5; HITL gate text (`GATE <n>` first line); error recovery rows; directory tree (new scripts, `agents/supervisor.md`, `skills/supervise`, `sessions/{id}/reviews`, `supervisor.json`, test count 482); config JSON (`supervisor`, `enforce`, `review`, `models.supervisor`). `region_hint` is gone. PASS/MINOR/FAIL lines removed. |
| `.claude/CLAUDE.md` | overview, agent list (13), skill list (+ supervise, count 21, was wrongly 22), flow, session state files, hook table (enforcer order and 5s timeout, post-tool review state, handback check, session-end kill), safety mechanisms (done gate, spawn rule, handback, recursion guard), role matrix (Master, Architect, Reviewer rows, Supervisor row), test count 482 and new suite bullets. |
| `.claude-plugin/plugin.json` | `description` (roles, handbacks, done gate, Supervisor); `version` 1.4.0. |
| `.claude-plugin/marketplace.json` | `description` (was "8-step workflow", now 7-phase SLP). |
| `package.json` | `version` 1.4.0. |
| `README.md` | Mr.Beads text renumbered to 7 phases (it said 8), verdict flow, review selection table, Supervisor usage and config, diagram, agent table (13), skills table (+ supervise, phase numbers fixed), hooks paragraph (Supervisor process), state location, test count. |

## 3. Cross-lane gaps fixed now

Method: read the three gap lists, then checked each against the other lanes' text and parsers (grep of W strings in `agents/`, `skills/`, `scripts/`; read of `scripts/post-tool-verifier.mjs`, `scripts/supervisor-launch.mjs`, `skills/master`, `skills/swarming`, `agents/worker.md`). Real server shape of `reserve` read from the beads-village source (`beads_village/tools/reservations.py`, package 1.6.4 and 1.6.5 in the npx cache).

| Gap | Fix | File |
|---|---|---|
| Lane C: `reserve` grant parsing was a guess | Real response is `{"granted":[...],"conflicts":[...],"expires":...}`. The parser already read `granted`. One gap remained: a `tool_response` that is a bare MCP content-block array fell to the `unverified-grant` fallback. `parseResponse` now accepts the array. Test added (fails on the base script). | `scripts/post-tool-verifier.mjs`, `test/run-tests.mjs` |
| Lane B gap 4: manual `/oh-my-beads:supervise` picks `max(supervisor-<n>.md)+1`, the launcher picks `supervisor.json next_n`; a hook run could overwrite a manual report | `startRun` skips any `n` whose report file already exists. Test added (fails on the base script). | `scripts/supervisor-launch.mjs`, `test/run-tests.mjs` |
| Master `add()` missing from Master's own tool list (Master now creates beads; the enforcer allows it; `skills/master` calls it) | added `add` to the `beads_village:` line | `agents/master.md` |

Checked and found consistent (no edit):

| Item | Evidence |
|---|---|
| Worker self-routing vs void rule (lane A gap 1, lane B gap 1) | `agents/worker.md:40,65`, `skills/worker/SKILL.md` Step 7, `skills/swarming/SKILL.md:77`, `worker-spawn-template.md:1-7,41` all say one bead per Worker, stop after `[DONE]`. AGENTS.md now says the same (it still said "self-routing pool ... loop"). |
| `GATE <n> [<k>]` first line | `skills/master/SKILL.md:99-100` vs `W7` regex in the enforcer (C): same shape, Gate 2 revision and Gate 3 phase counter. |
| `[REVIEW-PLAN]` / `[APPROVE]` / `[ACCEPT]` body keys | Master's examples (`skills/master/SKILL.md:450-486`) vs `post-tool-verifier.mjs` `bodyField` reads (`Round`, `Seats`, `Bead-Risk`, `Risk`, `Downgrade-Reason`, `Reason`, `Seat`, `Candidate`, `Counts`): same names. |
| Seat spawn labels `BEAD:` `MODE:` `CANDIDATE:` `ROUND:` `PHASE-REVIEW:` | Master spawn examples, `skills/swarming/SKILL.md:190-200`, `skills/validating/SKILL.md` (`MODE: validate`), `review-agent-prompts.md:182-186` vs the review-spawn regexes: same. |
| `bead:<id>` in `reserve(reason=...)` | worker agent, skill, spawn template vs `post-tool-verifier.mjs` `/^bead:(\S+)/`: same. |
| Architect `Proposal <n>` block and `Is-Final-Phase` (lane A gaps 3-4, lane B gap 9) | `skills/architect/SKILL.md:148-180,242-267` and `skills/master/SKILL.md:326-341`: Master creates beads from the proposal, reads `Is-Final-Phase`. |
| Cancel must kill the Supervisor (lane C note) | `skills/cancel/SKILL.md` Step 2 kills the process group from `supervisor/<n>.pid`; `session-end.mjs` also kills. |
| W2 subject labels outside W2 | subject check below: every hit is a non-subject label (health banners, `[YYYYMMDD]`, `[REVISED]`, `[TYPE]`), all pre-existing. |

## 4. Gaps deferred (follow-ups, none breaks cross-lane behaviour)

1. Spike or duplicate beads closed by `skills/validating` go through the done gate. Lane B used the R0 path (`[REVIEW-PLAN]` `Seats: none` with a reason, `[ACCEPT]` `Seats-Returned: SKIPPED`) and `Disposition: Engineer` for a spike bead. Decide whether a lighter close path is wanted.
2. `skills/using-oh-my-beads` Steps 2-4 still read and write the legacy `.oh-my-beads/state/session.json`. Hooks and `state-bridge.cjs` use the system-level session directory. Harmless duplication today; should move to `state-bridge.cjs`.
3. `skills/master/SKILL.md` is 636 lines (was 479), ~9.4k tokens on invoke (`plugin details`). Move the spawn table or Phase 6 text to `references/advanced.md` if the size matters.
4. Master write scope (W7) applies when `agent_type` is `master` or `OMB_AGENT_ROLE=master`. A plain main thread with no role stays unrestricted for source writes (existing behaviour; the done gate and state-owner rule still apply). Enforce only if Master runs as `--agent oh-my-beads:master`.
5. `skills/supervise` report numbering still reads files, not `supervisor.json`; the launcher now avoids collisions, but a manual run started while a hook run is in flight can still pick the same `n` for a moment.
6. No W2 subject for phase-level seats (`PHASE-REVIEW`, `MODE: validate`): they return the handback only. Accepted by design.
7. Artifact verification (EXISTS, SUBSTANTIVE, WIRED) is assigned to the `code-reviewer` seat (lane A choice). Master may also do it.
8. Hook-side details from lane C, all additive: `facts` array in `reviews/<id>.json` and `hook-health.json`, `--transcript` argument for the wrapper, `HANDBACK:` message texts beyond the W7 header, `Bead:`/`Phase-Review:` read from the agent transcript `MODE:` line (no transcript means the check is skipped), `[ACCEPT]` in `frozen` needs `Round == round`, directory reservations hash one line per file.
9. `npm test` takes about 2 minutes (the Supervisor stub tests wait on child processes).
10. `claude plugin validate --strict` prints one plugin-directory warning, `ICON_MISSING`. It does not change the result.

## 5. Unverified (U-list status)

Live behaviour needs a logged-in interactive TUI session with a real model. This machine has only `claude-ocp` (model `deepseek-v4.1-flash`, which emitted empty tool names in earlier runs).

| Id | Status after R4 |
|---|---|
| U1 headless Supervisor from a hook, nested `claude -p`, `--strict-mcp-config`, `$1` cap | not verified. A smoke call `claude-ocp --plugin-dir . -p --agent oh-my-beads:supervisor --max-turns 2 --max-budget-usd 0.05 "Reply with the single word ok"` printed `[claude-code:unrecognized_model] {"model":"deepseek-v4.1-flash",...}` and did not finish in 110 s (killed by `timeout`, rc 124). Model-dependent, not a plugin result. |
| U3 `AskUserQuestion` input shape, U11 retry after a hook deny | not verified (tool absent headless). `gate` stays opt-in; default `supervisor.at = ["round"]` never denies a gate. |
| U9 path-scoped `Write(...)` allow rule, U15 `context: fork` on `/oh-my-beads:supervise` | not verified (need a real run). |
| U13 `PostToolUse` shapes | `reserve` response shape now read from the server source (`granted`, `conflicts`, `expires`); `msg` and `Write` shapes still hand-made from spec. |
| U2, U4-U8, U10, U12, U16, U17 | CONFIRMED in `spike-results.md`, unchanged. |
| U14 | PARTIAL, unchanged (launcher passes `--max-turns 25`). |
| U18 `ls(status="open")` returns nothing for an open issue | handled: AGENTS.md, `skills/master`, `agents/master.md` use `br list` / `.beads/issues.jsonl`. |
| Agent resolution | `claude-ocp --plugin-dir . -p --agent oh-my-beads:nosuch ...` lists `oh-my-beads:supervisor` among the available agents (13 plugin agents). |
| O.5 check 5 (fresh reviewer, not the integrator, returns `HANDBACK: Reviewer APPROVE\|FINDINGS`) | not done by this item. Pending for the conductor. |
| O.5 check 6 (live end-to-end with `supervisor.at = ["gate","round"]`) | not done (optional, model-dependent, see U1). |

## 6. Checks (O.5 1-4 and 7) with output

Run in `/home/nhatsang/Working/Code/OhMyBeads` at the commit before this report (590cf54), tree clean except untracked `.beads/` and `.cartographer/`.

1. `npm test`, run twice (each about 2 minutes):
   ```
   run 1:  TOTAL: 482  |  PASSED: 482  |  FAILED: 0
   run 2:  TOTAL: 482  |  PASSED: 482  |  FAILED: 0
   ```
   Baseline 388 at 6262c4e, 480 after the three merges (lane C 92 new), 482 after the two integration tests. Both new tests fail on the unfixed scripts (`FAIL` x2, 480 passed) and pass with the fix.
2. `claude-ocp plugin validate --strict .`:
   ```
   ⚠ Found 1 plugin directory warning: ... ICON_MISSING ...
   ✔ Validation passed
   ```
3. `claude-ocp --plugin-dir . plugin details oh-my-beads`:
   ```
   oh-my-beads 1.4.0
   Skills (21)  architect, cancel, compounding, debugging, doctor, external-context, fast-scout, learner, master, mr-fast, prompt-leverage, reviewer, scout, setup, statusline, supervise, swarming, update-plugin, using-oh-my-beads, validating, worker
   Agents (13)  fast-scout, executor, architect, code-reviewer, explorer, reviewer, scout, security-reviewer, supervisor, test-engineer, verifier, worker, master
   Hooks (10)  UserPromptSubmit, SessionStart, PreToolUse, PostToolUse, PostToolUseFailure, Stop, PreCompact, SubagentStart, SubagentStop, SessionEnd
   ```
4. VERDICT-GREP (W11, exact command from the spec):
   ```
   $ grep -rnE '\b(PASS|MINOR|FAIL)\b' agents skills AGENTS.md README.md .claude/CLAUDE.md scripts hooks | grep -vE '^(skills/(doctor|setup|learner|mr-fast|fast-scout)/|agents/(executor|fast-scout)\.md:|scripts/post-tool-verifier\.mjs:)'
   (no output)
   ```
   After the three merges and before the AGENTS.md edit it printed 8 hits, all in `AGENTS.md` (lines 236, 237, 257, 258, 286, 287, 288, 428).
5. Subject check (O.5 3): `/tmp/subjcheck.py` lists every `[UPPER-CASE]` label in `git ls-files agents skills scripts` that is not in the W2 set. Output: `[A-Z]` (regex text), `[MODE CONFLICT]`, `[WARNING]`, `[FIRST RUN]`, `[UPDATE]`, `[WORKER PROMPT RECOVERY]`, `[OMB]`, `[YYYYMMDD]`, `[TYPE]`, `[REVISED]`. None is a beads message subject; all exist at 6262c4e or are lane notes already accepted.
6. O.6 diff-name check against 2679fa7 (script reads the first column of the O.1-O.4 tables):
   ```
   changed 63   dups []   owned but unchanged: []   by lane: A 20, B 16, C 17, R4 6
   unowned: lane-a-check5.py, lane-a-report.md, lane-b-report.md, lane-c-report.md (all under .oh-my-beads/history/slp-adaptation/; the task asked to commit them, they are not in O)
   ```
   63 files = 53 lane files (A 20, B 16, C 17) + 6 integrator files + 4 history files (`lane-a-report.md`, `lane-b-report.md`, `lane-c-report.md`, `lane-a-check5.py`) that the task asked to commit. No file is in two lanes. No Mr.Fast file (`agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout`) changed.
7. `git worktree remove ../OhMyBeads-slp-{a,b,c}`: all three removed (worktrees were clean). `git worktree list` shows only the main checkout. Branches `feat/slp-a`, `-b`, `-c` still exist locally, all merged into `feat/slp-workflow`, none pushed.

## 7. Result

- PR: https://github.com/Arayaki/oh-my-beads/pull/2 (non-draft, base `update/claude-code-2026-11`, head `feat/slp-workflow`). Not merged.
- Head sha when the PR was opened: `e5751ca377f117ea91cc2dcab6ca5b12366ff305`. A final follow-up commit adds this section; the head sha of the branch after that commit is in the work report.
- Merges: A, B, C clean. Checks 1-4 and 7 green (section 6). Checks 5 and 6 not done (section 5).
