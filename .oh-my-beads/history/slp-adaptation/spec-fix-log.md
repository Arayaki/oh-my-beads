# Spec fix log: slp-adaptation.md after spec-review

Spec: `.oh-my-beads/plans/slp-adaptation.md` (842 lines, was 796). Review: `spec-review.md` (1 P1, 10 P2, 8 P3). Branch `feat/slp-workflow`, base 8c2db1a. Date 2026-11-30. Spec text only; no code written, no `claude -p` call, no network.

Result: P1 S-01 and P2 S-02..S-11 resolved. P3: 7 resolved, 1 deferred (S-12).

## Per finding

| ID | Sev | Status | Spec sections changed | How |
|---|---|---|---|---|
| S-01 | P1 | resolved | 4.2, 4.3, 5 (Phase 6), W2, W4, W7, W10 | Freeze trigger is now Master's `[REVIEW-PLAN] <id>` msg (PostToolUse), not an `Agent` spawn. W2 body gains `Round`. Hash returned in `additionalContext` and stored in `reviews/<id>.json`; seat prompt carries `CANDIDATE:`. R0 goes plan -> `[ACCEPT]`. Re-review: new `[REVIEW-PLAN]` with `Round+1` after `SendMessage`; no hook needs to see the resume. W4 has a full table: 7 statuses x 7 events (`open` replaces `planned`). `[APPROVE]` while `rewriting` is ignored and logged. Agent hook only checks plan exists, status `frozen`, seat in plan. |
| S-02 | P2 | resolved | 4.2 step 6, W1, W2, W4 | `seats_returned.<seat>` stores `round` and `candidate`, cleared on each new round. `[APPROVE]`/`[FINDINGS]` carry `Round`. Done gate checks `round == current round`. Hash is known before the seat prompt is written, so `CANDIDATE:` works. `Candidate:` stays optional for Reviewers (bound by round and state). Better than the review's `updatedInput` idea: no unverified prompt rewrite. |
| S-03 | P2 | resolved | 2 (Lead row), 4.3, 5 Phase 0, W4, W7, O.2 (master, cancel), U16 | Master updates `session.json` with `state-bridge.cjs write` through `Bash` (state-owner rule matches `Write/Edit/MultiEdit` only). `reviews/`, `supervisor.json`, `supervisor/` all live in `resolveStateDir(...).stateDir` (`<S>`), same as `session.json`. `skills/cancel` uses it and drops the legacy path. Assumes subagent hooks share `session_id` (U16, with fallback). |
| S-04 | P2 | resolved | W4, O.3 (review-state, tests), 11 risks | One file per bead `reviews/<id>.json`, `mkdir` lock (5 x 20 ms, stale after 5 s, fail = allow and log). No global file: AP totals are summed on read. Lane C adds a two-process test. |
| S-05 | P2 | resolved | 0, Goal 4, 2.1, 2.2, 2.3 (round close), 5, W6, O.5 #6, 11 risks | Default `supervisor.at = ["gate","round"]`. Round close fires after every phase, final one included, report shown in the Phase 7 summary. Goal 4 now says `3 + <phases>` calls, each capped by `maxBudgetUsd`. |
| S-06 | P2 | resolved | 2.1, 2.3, W7, W9, 11 (U3, U11) | Added U11 (hook-denied `AskUserQuestion` is retried, with fallback `supervisor.at=["round"]`). Match is first line only `^GATE ([123])\b` on `questions[0].question`; a question quoting GATE does not trigger. Synchronous pre-flight (`<bin> auth status`, 2 s): on failure write `FAILED` stub and allow at once, no deny, no sleep. U3 fallback reworded to match. |
| S-07 | P2 | resolved | 0, 4.4, W2, W4, W6, 6 (AP-8) | Chose **advisory**, stated the same everywhere: hook enforces only plan exists + every plan seat returned in the current round with `P1=0` (`seats: none` needs non-empty `Reason`). Risk vs `Bead-Risk`, seat minimums, `Downgrade-Reason`, R0 reason >= 20 chars and `skipMaxFiles` are facts the hook computes and the Supervisor lists, never denies. Reason: hook has no reliable source for the bead's `Risk:`. `Downgrade-Reason` added to `[REVIEW-PLAN]`. `review.skipMaxFiles` marked facts-only. |
| S-08 | P2 | resolved | header, 1, 3.1, 4.1, W1, W11, O.1, O.6 | Removed `agents/executor.md`, `agents/fast-scout.md`, `skills/fast-scout/SKILL.md`, `skills/mr-fast/SKILL.md` from lane A (24 -> 20 paths). They are listed as not edited in O.1 and O.6. W1 exempts `executor` and `fast-scout`; their deliverable text and `Build: PASS/FAIL` stay. 3.1 no longer lists them. |
| S-09 | P2 | resolved | 2.1 row 4, W12, O.2 (supervise), U15 | `skills/supervise` gets `context: fork` + `agent: oh-my-beads:supervisor`, so tool limits come from the agent file and role table. State dir: argument, or newest `sessions/*/session.json` with `active: true`, `mode: mr.beads`, else ask. `relay <text>` sends `[RELAY]`. Fork behaviour is unverified (U15, fallback: headless only). |
| S-10 | P2 | resolved | W11 (VERDICT-GREP), O.1 #1, O.2 #1, O.5 #2 | One shared command, VERDICT-GREP, with an exclusion list: `skills/{doctor,setup,learner,mr-fast,fast-scout}`, `agents/{executor,fast-scout}.md`, `scripts/post-tool-verifier.mjs`. Ran it on the tree (scripts unchanged since 6262c4e): hits in 17 files, all in lane-owned files or `AGENTS.md` (no orphan). Added verifier criterion `PASS/FAIL` and `OVERALL: [PASS \| FAIL]` rows to W11 so lanes know to change them. |
| S-11 | P2 | resolved | 2.2, 4.3, W2, W7, W9, 11 (U4, U6, U11-U17) | New unverified rows: U11 AskUserQuestion retry, U12 `Agent` hook input + prefixed/bare `subagent_type` (normalise with `stripAgentPrefix`), U13 PostToolUse shapes (`msg`, `reserve` grant, Edit/Write), U14 `maxTurns`/`model`/`--max-turns` on `--agent` main thread, U15 skill fork, U16 shared `session_id`, U17 published beads-village tool names. U6 reworded: "main thread" = `agent_id` absent everywhere. W9 adds `--max-turns 25` and `--model`. U4 extended to PostToolUse context. |
| S-12 | P3 | deferred | none | Dropping TestcaseAuthor / W10 rows / `MODE: testcases` touches 3.1, 5, W1, W10, C1, O.1; over 2 lines. Not needed for the done gate. Decide at R3 start. |
| S-13 | P3 | resolved | 2.2, U1 | Facts file is primary input, brief says grep transcripts. U1 now covers nested `claude -p`, `--strict-mcp-config` vs plugin MCP, `$1` cap. |
| S-14 | P3 | resolved | 4.3, U17 | Gitignored clone noted, published-package check added as U17. |
| S-15 | P3 | resolved | 4.2 step 1, W3 | Manifest uses only granted paths from `tool_response`; directory = sorted file list + hashes; glob rejected (fact `glob-reservation`). |
| S-16 | P3 | resolved | 6 | AP-7 uses `Candidate-Paths`; AP-1 "names the Worker" moved to transcript read; one sentence lists AP-3, AP-5, AP-6 fields as Supervisor transcript reads, not hook rules. |
| S-17 | P3 | resolved | 4.1, W1 | One paragraph: `BLOCKED` sender split by `agent_id`; `[APPROVE]`/`[FINDINGS]` msg records the seat, SubagentStop compares `Counts`. W1: `MODE: validate` exempt from `Bead:`/`Phase-Review:`. |
| S-18 | P3 | resolved | W7 intro | One sentence: every W7 row applies only to active `mr.beads` sessions. |
| S-19 | P3 | resolved | O.3 | Added `scripts/statusline.mjs` to lane C (one row), removed it from the untouched list. |

## Appendix O re-check (after edits)

Script `/tmp/ocheck.py` reads the first column of the O.1-O.4 tables (also pasted below), then checks duplicates, existence and integrator files.

```
{'A': 20, 'B': 16, 'C': 16, 'R4': 6}
distinct 58 dups [] exist 54 new ['agents/supervisor.md', 'skills/supervise/SKILL.md', 'scripts/review-state.mjs', 'scripts/supervisor-launch.mjs']
integrator files in lanes: []
R4 set==integ: True
```

Before: 61 paths (A 24, B 16, C 15, R4 6). After: 58 paths. Change: -4 Mr.Fast files from A, +1 `scripts/statusline.mjs` in C. No Mr.Fast path in any lane. O.6 text updated to these counts.

VERDICT-GREP on the tree (hits per file): agents/master 1, AGENTS.md 8, agents/reviewer 14, agents/verifier 5, scripts/subagent-stop 1, scripts/subagent-tracker 1, skills/compounding 1, skills/master/references/examples 1, skills/master 6, skills/reviewer 15, skills/swarming/references/message-templates 3, skills/swarming 4, skills/validating/references/bead-reviewer-prompt 10, skills/validating/references/handoff-template 1, skills/validating/references/plan-checker-prompt 37, skills/validating 6, skills/worker 1. Every file is in lane A, B, C or the integrator list.

## Checks run

- Fence balance: 24 code fences (even).
- Ownership script above: 0 duplicates.
- VERDICT-GREP hit list above.
- Not run: any live Claude Code behaviour; every new assumption is in section 11 (U11-U17, U1, U3, U4, U6 edits).

## Left open for the re-review

- S-12 deferred (scope, not a blocker).
- `[REVIEW-PLAN]` PostToolUse `additionalContext` delivery is unverified (U4). Fallback is in the spec: Master `Read`s `reviews/<id>.json`.
- U11 is load-bearing for gate waits; fallback `supervisor.at=["round"]` removes the dependency.
