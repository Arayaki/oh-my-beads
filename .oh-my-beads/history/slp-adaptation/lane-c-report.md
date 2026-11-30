# Lane C report: hooks, scripts, config, health skills, tests

Branch `feat/slp-c`, worktree `/home/nhatsang/Working/Code/OhMyBeads-slp-c`, base `2679fa7`. No push.
Spec: `.oh-my-beads/plans/slp-adaptation.md` @ 2679fa7 (O.3, W3, W4, W6, W7, W9, W13).

## Result

- HEAD `6465948`, tree `036974e05ce6593f02c93a7daf246b90bdfd0b00` (`git write-tree` and `git rev-parse HEAD^{tree}` agree; the checks below ran on this tree, index clean).
- `npm test`: 388 before, 480 after (92 new, 0 failed). Run three times on this tree: 480/480 each time.
- `claude-ocp plugin validate --strict .`: `✔ Validation passed`.
- `node --check` ok on all 12 changed scripts and `test/run-tests.mjs`; `node -e "import('./scripts/review-state.mjs')"` loads.
- Every new test fails without the change: the final test file run against the base-commit scripts (`git archive 2679fa7 scripts hooks`, only the two new-module imports made tolerant) gives `92 of 92 SLP tests FAIL`. (First version had 13 pass-through tests that passed on base; each got a positive control that fails on base, commit `6465948`.)
- Commits (all Arayaki, no Co-authored-by trailer, checked with `git log --format=%B | grep -ci co-authored` = 0):

| sha | subject |
|---|---|
| bdb31e7 | feat(config): supervisor, enforce and review keys with getSupervisorConfig/getEnforceConfig (W6) |
| ac46d51 | feat(scripts): review-state module with candidate hash, mkdir lock and W4 transitions (W3, W4) |
| d47eb0a | feat(scripts): supervisor launcher, pre-flight, gate handshake and detached wrapper (W9) |
| af6f438 | feat(hooks): enforcer gates (state owner, close bypass, done gate, review spawn, spawn rule, supervisor gate) and supervisor role (W7) |
| 72f805a | feat(hooks): handback checks in subagent-stop, complete role lists, Supervisor-child guards, OMB-STATE line, session-end kill, statusline code |
| 7774f90 | feat(hooks): post-tool-verifier records reserve, writes and W2 messages into review state; AP-2/6/7 counters; round-close launch |
| 4b5c1d4 | test: SLP hook rules, review-state transitions, done gate, spawn gates, supervisor handshake and guards (92 new tests) |
| f83b928 | docs(skills): doctor Supervisor pre-flight check and Agents = 13; setup agent table, Phase 6/6.5 wording and config keys |
| 6465948 | test: add a positive control to every pass-through SLP test so each fails on the base scripts |

`git diff --stat 2679fa7..HEAD`: 17 files changed, 2736 insertions, 53 deletions. `git diff --name-only 2679fa7..HEAD` lists only O.3 files (16 paths, below). Nothing outside O.3 was touched. `skills/supervise/` is Lane B's (steering message): not created, not edited, and no Lane C code reads or needs it.

## Files vs O.3

| File | Status | Note |
|---|---|---|
| `scripts/pre-tool-enforcer.mjs` | done | W7 order: Bash safety, state-owner, close-bypass, done gate, spawn rule + review spawn, supervisor gate, then role tables. New `supervisor` role, `Agent` denied for scout/architect, `add` denied for architect/reviewer, `assign` for reviewer, Master `fileRestriction` is now a function (inside `<cwd>/.oh-my-beads/`, outside the state root). `OMB_SUPERVISOR_RUN=1` skips gates and forces the supervisor table. A gate exception allows. A gate warning no longer hides a role-table deny (pendingWarn). |
| `scripts/post-tool-verifier.mjs` | done | reserve (granted paths), Write/Edit/MultiEdit per bead, W2 msg subjects, W4 transitions, void, `msg_seen`, AP-2/AP-6/AP-7, `[ROUND-CLOSE]` launch. Output appends `Candidate frozen: <id> round <n> sha256:...`. |
| `scripts/subagent-stop.mjs` | done | W1 header and field rules, `KNOWN_ROLES` complete (+ supervisor), W1 deliverable text, `agent_transcript_path` stored, candidate/counts mismatch facts. |
| `scripts/subagent-tracker.mjs` | done | role list, W1 deliverable text. |
| `scripts/statusline.mjs` | done | `supervisor: "Sv"` (`S` would collide with scout). |
| `scripts/session-start.mjs` | done | `OMB-STATE: session_id=<id> dir=<S>` (see gap 3). |
| `scripts/session-end.mjs` | done | kills running Supervisor process groups, run -> `FAILED reason=session-end` + stub; silent under `OMB_SUPERVISOR_RUN=1`. |
| `scripts/run.cjs` | done | guard except `pre-tool-enforcer.mjs`. |
| `scripts/persistent-mode.cjs` | done | guard. |
| `scripts/config.mjs` | done | W6 keys, `DEFAULT_MODELS.supervisor`, `getSupervisorConfig()`, `getEnforceConfig()`; invalid values keep defaults. |
| `scripts/review-state.mjs` (new) | done | W3 hash, mkdir lock (5 x 20 ms, stale 5 s), W4 transition functions, `evaluateDoneGate`, hook-health. |
| `scripts/supervisor-launch.mjs` (new) | done | pre-flight, facts file with 4.4 advisory facts, W9 argv, detached wrapper (`--run <n>`), kill at `timeoutSec`, status mapping, stubs, gate handshake, `--preflight` CLI (used by doctor). |
| `hooks/hooks.json` | done | PreToolUse `timeout` 3 -> 5. No matcher change. |
| `skills/doctor/SKILL.md` | done | `Agents = 13`; new Step A10 (pre-flight via `supervisor-launch.mjs --preflight`, shows which test passed, WARN only, reports `supervisor.at`). |
| `skills/setup/SKILL.md` | done | agent list (13), Phase 6/6.5 wording, W6 keys. |
| `skills/setup/references/global-claude-md.md` | done | delegation table, verification wording, config keys. |
| `test/run-tests.mjs` | done | 92 new tests; 3 existing tests rewritten (see below). |

## New tests (92)

1. review-state.mjs loads and exports the W4 API
2. candidate of an empty manifest is sha256 of the empty string
3. candidate for a fixed exclusive file fixture is a fixed hash
4. candidate: glob reservations are skipped with fact glob-reservation; overrun gives unhashed
5. shared path: digest of that bead's writes only, other agents' writes do not change it
6. hooks: PostToolUse reserve + Write + [REVIEW-PLAN] freeze a candidate and return it as additionalContext
7. hooks: reserve records only paths granted in tool_response; no recognisable grant is flagged unverified-grant
8. hooks: write by the bead's Worker after freeze voids the candidate (exclusive); done gate then denies
9. hooks: write by another agent to an exclusive path voids; to a shared path does not
10. hooks: Bash-edited exclusive file is caught at done()
11. hooks: AP-7 flagged when a Worker writes outside its reservation
12. hooks: AP-6 after 5 identical read-only beads calls with no mutating call between
13. hooks: a Mr.Fast session writes no review state (a Mr.Beads session does)
14. transitions: RESERVE logs and keeps the status in every state
15. transitions: WRITE per status (void in frozen/reviewed/accepted, rewriting after changes_requested, else logged)
16. transitions: PLAN(valid) goes to frozen from every status; invalid rounds are ignored
17. transitions: VERDICT records only while frozen; every seat returned means reviewed
18. transitions: VERDICT with a stale round or wrong candidate is ignored and counted
19. transitions: ACCEPT per status (frozen only with seats none; reviewed needs clean seats; else ignored with AP-4 in reviewed)
20. transitions: CR (changes_requested from frozen/reviewed/accepted, same in rewriting, ignored in open/blocked), BLOCK (blocked everywhere)
21. R-03: [APPROVE] from the main thread or from a Worker in reservations is ignored with fact forged-verdict
22. hooks: R0 path: [REVIEW-PLAN] with Seats none then [ACCEPT] reaches accepted with the plan hash
23. hooks: Round + 1 after CHANGES_REQUESTED: rewriting, [APPROVE] ignored, new plan clears the void
24. hooks: P1 findings forbid ACCEPT (not recorded) and done() is denied
25. hooks: [ACCEPT] from a Peer is ignored (AP-4)
26. two processes write the same reviews/<id>.json and no entry is lost
27. a stale lock (older than 5 s) is taken over; a fresh lock makes updateReview fail without writing
28. done gate allows after plan, seat APPROVE, ACCEPT bound to the candidate (both tool-name prefixes)
29. done gate deny 1: no REVIEW-PLAN
30. done gate deny 2: no ACCEPT
31. done gate deny 3: candidate changed after review (Worker write)
32. done gate deny 4: seat missing or P1>0
33. done gate deny 5: ACCEPT bound to a different candidate
34. done gate: seats none needs a non-empty plan reason
35. done gate: a Worker calling done() gets the DONE-GATE reason, not the role text
36. done gate: enforce.doneGate warn adds context only, off does nothing, deny is the default
37. done gate: Mr.Fast and inactive sessions pass untouched
38. done gate: a hook error allows (non-string cwd)
39. R-07: msg_seen == 0 makes the done gate warn with gate-blind instead of deny
40. R-07: an unhashed candidate (hash overrun) warns instead of denying
41. PostToolUse counts every parsed msg in hook-health.json (msg_seen)
42. review spawn: missing label is denied
43. review spawn: BEAD without a frozen plan is denied; with one it is allowed (prefixed and bare subagent_type)
44. review spawn: a seat not in the plan is denied
45. review spawn: AP-1 brief is denied on a first review, allowed on a re-review (ROUND >= 2)
46. review spawn: MODE: validate and PHASE-REVIEW are exempt from the plan check
47. review spawn: a mismatching ROUND label is recorded as a fact, never denied
48. review spawn: Mr.Fast and inactive sessions pass
49. R-11: Agent without subagent_type or with general-purpose is denied in a Mr.Beads session
50. spawn rule: scout, architect, reviewer and supervisor cannot spawn; Master (main thread) can
51. role table: add denied for architect and reviewer (both prefixes), assign denied for reviewer
52. supervisor role: report file only, no Edit, no beads writes; forced by OMB_SUPERVISOR_RUN
53. state owner: Write/Edit/MultiEdit under the project state root denied for every role, main thread included
54. state owner: the rest of the system root and project files stay writable; Mr.Fast untouched
55. Master write scope: only <cwd>/.oh-my-beads/, never the state root or another project's .oh-my-beads
56. close bypass: br/bd close, done, update --status closed are denied in a Mr.Beads session (any role)
57. close bypass: other br/bd commands and look-alikes pass; Mr.Fast untouched
58. existing Bash safety still runs before the Mr.Beads gates
59. W1: valid Reviewer APPROVE and FINDINGS handbacks pass (printing nothing)
60. W1: missing or malformed header blocks with the exact W7 text
61. W1: result sets per disposition (Reviewer APPROVE/FINDINGS only; others DONE)
62. W1: the last matching header line wins
63. W1: Reviewer APPROVE needs Counts with P1=0; FINDINGS needs Counts
64. W1: Engineer DONE needs a Commands line with exit code and Checks-After-Last-Write
65. W1/R-15: verifier APPROVE or FINDINGS needs at least one `<cmd> => exit <n>` line (AP-5)
66. W1: loop guard: stop_hook_active never blocks again
67. W1: exempt agents and sessions (explorer, executor, fast-scout, Mr.Fast, no mode)
68. W1: Bead:/Phase-Review: required only for MODE review|batch|specialist|learnings (read from the agent transcript)
69. W1: Candidate/Counts mismatch with the stored seat record is recorded as a fact, not blocked
70. subagent-stop stores agent_transcript_path in tracking; tracker knows the full role list with W1 deliverable text
71. gate: first line `GATE n` launches a run and denies with the retry text; questions that only quote GATE do not match
72. gate: the question shape fallbacks (tool_input.question, first string value) are read
73. gate: terminal run allows only when the question names supervisor-<n>.md (P1-Count 0)
74. gate: P1 findings require SUPERVISOR-P1-RESPONSE lines
75. gate: supervisor.at without gate (default [round], or []) never denies or launches
76. gate: missing binary yields a FAILED stub report and an immediate allow (pre-flight)
77. gate: not logged in (auth status fails, no key) is a pre-flight FAILED; an API key env var passes it
78. R-04: `GATE 3 1` and `GATE 3 2` start two runs; the same key reuses one
79. gate: denials are capped at ceil(timeoutSec/20); then the run is TIMEOUT and the path/P1 rules apply
80. R-05: a stub that sleeps past timeoutSec is killed and the run is TIMEOUT; one that exits 1 is FAILED at once
81. W9: the wrapper runs the child with the frozen argv and env
82. facts file: carries bead state and the advisory risk facts (4.4), computed never denied
83. [ROUND-CLOSE] launches a run when round is in supervisor.at, once per key, never from a Peer
84. session-end kills a running Supervisor PID and marks the run FAILED reason=session-end
85. OMB_SUPERVISOR_RUN=1 makes every run.cjs hook silent except the enforcer
86. OMB_SUPERVISOR_RUN=1: the enforcer still runs and applies the supervisor role table
87. OMB_SUPERVISOR_RUN=1: persistent-mode.cjs (Stop) and session-end.mjs (SessionEnd) are silent
88. config: SLP defaults (supervisor.at is [round]) and models.supervisor is opus
89. config: user values merge key by key; invalid values keep the default
90. session-start: OMB-STATE line carries session_id and the session dir; absent in an active Mr.Fast session
91. hooks.json: PreToolUse timeout is 5 (the done gate hashes files); matcher unchanged
92. statusline: supervisor has its own agent code

Existing tests changed (their old assertion could not fail, or the rule changed by design): `allows Agent for scout/architect (Explorer delegation)` became `blocks Agent for scout/architect (only Master spawns ...)` with a real deny assertion; `master can Write to .oh-my-beads/ state files` became `master can Write to <cwd>/.oh-my-beads/ plan files` and uses a path under `TEMP_DIR` (the spec tightens the regex to `<cwd>`). Test count unchanged by these three (388 + 92 = 480).

Two-process state test: two `node` processes, 25 `updateReview` calls each on `reviews/bd-c.json`, expects 50 entries and 0 lock failures. Stale lock takeover and a fresh-lock failure are in the next test.

## Check commands and output

```
cd /home/nhatsang/Working/Code/OhMyBeads-slp-c
npm test                      -> TOTAL: 480  |  PASSED: 480  |  FAILED: 0   (3 runs)
claude-ocp plugin validate --strict .   -> ✔ Validation passed
node --check <each changed .mjs/.cjs>   -> ok (12 scripts + test/run-tests.mjs)
node -e "import('./scripts/review-state.mjs').then(()=>console.log('review-state loads'))" -> review-state loads
git log 2679fa7..HEAD --format=%B | grep -ci co-authored  -> 0
grep -rnE '\b(PASS|MINOR|FAIL)\b' scripts hooks | grep -v scripts/post-tool-verifier.mjs   -> (no output)
```
Check 3 (no read of the plugin's own `agents/` or `skills/` in the test file): the only added `skills` string is `join(OMB_HOME, "skills", "x.md")`, the global learned-skills dir, not the plugin's.
Impact analysis: GitNexus is not installed here (`npx gitnexus` needs a download, offline). By grep, `detectRole`, `ROLE_RESTRICTIONS`, `emitDecision`, `canonicalToolName` are module-private to `pre-tool-enforcer.mjs` (the other two `detectRole` hits are separate local functions in `subagent-stop.mjs` and `subagent-tracker.mjs`); the only callers are the enforcer's own stdin handler, covered by the existing enforcer tests plus the new ones. Blast radius: this one hook.

## Skipped or not checked

- O.3 check 4 (real payload fixtures for MCP `msg`, `reserve` with `tool_response`, `Write`): two `claude-ocp` runs with a logging plugin and the real `beads-village` MCP server connected produced no MCP or Write calls: the DeepSeek model emitted tool calls with empty names every time (the fault the spike noted). Capture impossible with this model. The whole-`tool_input` fallback is only partly implemented: `msg` reads `subj`/`body`, `reserve` reads `paths`/`mode`/`region`/`reason` (names confirmed by U17 `tools/list`); the `reserve` grant parser is a guess (`granted|reserved|acquired|ok_paths|paths` arrays, else requested paths flagged `unverified-grant`). Fixtures in tests are hand-made from the spec shapes.
- U1/U11/U3/U9/U15: no live Supervisor run, no TUI. Tests use a stub `supervisor.bin`. `<bin> auth status` exit code 0 = logged in is assumed from the CLI docs, not observed with a real login.
- `skills/cancel` (Lane B) still needs a way to kill a running Supervisor; there is no CLI for it in the launcher (only `session-end.mjs` kills). Integrator or Lane B can `kill -- -$(cat <S>/supervisor/<n>.pid)`, or ask for a `--kill` flag.
- AP detectors: AP-1 (spawn deny), AP-2, AP-4, AP-5 (subagent-stop block, no `ap` record), AP-6 (approximate), AP-7 (writes outside reservation only; `Candidate-Paths` excess not checked) are hook-side. AP-3 and AP-8 are Supervisor facts only (no hook rule), as the spec says.
- Not run: the full OMB flow in a real Claude Code session.

## Spec gaps and choices (for the integrator)

1. W4 has no home for "facts" (`forged-verdict`, `unverified-grant`, `glob-reservation`, `hash-overrun`, `round-mismatch`, `candidate-mismatch`, `counts-mismatch`, `out-of-scope-write`). Added an additive `facts: [{fact, detail, at}]` array to `reviews/<id>.json`. Same for `hook-health.json`: `facts`, `poll`, `ap`. Supervisor `runs[]` entries gain `reason` and `answered`. No W string changed.
2. W4 PLAN rule "r == round + 1, or r == 1 and status open": a fresh bead has `round: 1`, so the literal rule also accepts `PLAN(2)` on an open bead. Implemented: an open bead accepts only `r == 1`.
3. R-09: SessionStart fires before the session is activated, so "for a Mr.Beads session" cannot be tested there. The `OMB-STATE` line is added whenever the hook input has a `session_id` and the active session is not Mr.Fast.
4. W7 "Master write scope" is applied to the Master role (agent_type `master` or `OMB_AGENT_ROLE=master`). The plain main thread with no role stays unrestricted for source writes (existing behaviour; the done gate and state-owner rule do apply to it). If Lane A/B run Master as a `--agent` main thread this holds; otherwise the Write scope for Master is not enforced.
5. W1 says `Bead:`/`Phase-Review:` are checked only for `MODE: review|batch|specialist|learnings`, but SubagentStop has no prompt. The hook reads `MODE:` from the first lines of `agent_transcript_path`; no transcript means the field check is skipped.
6. W9 spawn line gives `--run <n>` only; the wrapper needs the main transcript for `--add-dir`, so it also takes `--transcript <path>`.
7. W7 block messages for handback rules other than the header (for example `HANDBACK: Reviewer APPROVE needs "Counts: P1=0 ..."`) are mine, with the `HANDBACK:` prefix; only the header text is in W7.
8. `[ACCEPT]` in `frozen` with seats listed is ignored without AP-4 (W4 table says "Else ignore"); in `reviewed`/`accepted` it adds AP-4. ACCEPT also requires `Round == round` in `frozen` (table only says it in `reviewed`).
9. Candidate hash of a reserved directory: one manifest line per file under it (sorted), same information as "sorted list of its file paths and hashes".
10. `done` while `msg_seen == 0` and a deny would apply: warn with `gate-blind` (as W4/R-07). Under a warn, the role table still runs.

## Notes for the integrator

- `AGENTS.md` still says `region_hint`, 12 agents, hooks list without the new rules; `.claude/CLAUDE.md`, `plugin.json`, `marketplace.json`, `package.json`, `README.md` untouched, as assigned.
- O.5 #1 expects `Agents (13)`: needs Lane A's `agents/supervisor.md`.
- Lane B text that must match my parsers: subject labels `[REVIEW-PLAN] <id>` etc. with `Key: value` body lines (W2), `GATE <N> [<k>]` first line of the gate question, `bead:<id>` in `reserve(reason=...)`, `CANDIDATE:`/`ROUND:`/`BEAD:`/`PHASE-REVIEW:`/`MODE:` labels at line start of seat prompts, `HANDBACK:` header as the last matching line.
