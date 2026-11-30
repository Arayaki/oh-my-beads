# PR #2 fix log

PR: https://github.com/Arayaki/oh-my-beads/pull/2. Branch `feat/slp-workflow`, base of this round `c936184`. Review: `.oh-my-beads/history/slp-adaptation/pr-review.md` (FINDINGS: 1 P1, 7 P2, 12 P3).
Paths are relative to the repo root. Test names are in `test/run-tests.mjs`.

## Result per finding

| ID | Sev | Status | File | Test name | How |
|---|---|---|---|---|---|
| PR-01 | P1 | fixed | `scripts/pre-tool-enforcer.mjs` | `PR-01: every Peer role is denied done, add and assign (...)`, `PR-01: role table alone denies ...`, `PR-01: a seat cannot close a gate-blind ... bead`, `PR-01: Master (main thread) still closes, adds and assigns; Worker keeps claim, reserve, release, msg` | New `MASTER_ONLY = [done, add, assign]` spread into the deny list of scout, architect, worker, reviewer, explorer, verifier, code-reviewer, security-reviewer, test-engineer, supervisor. Second layer in `runGates`: any call with `agent_id` (only the main thread has none) is denied for `done` (still returns the gate's own `DONE-GATE: no ACCEPT ...` reason first when the gate denies) and for `add`/`assign` (`BEAD-AUTHORITY: only Master creates or assigns beads`). Reproduced first: 3 of the 4 new tests failed on `c936184`. |
| PR-02 | P2 | fixed | `scripts/pre-tool-enforcer.mjs` | `PR-02: a close chained after a Bash warning is still denied ...`, `PR-02: with no session a Bash warning still warns and allows` | A `BASH_WARNINGS` match sets `pendingWarn` and falls through to the gates instead of returning. |
| PR-03 | P2 | fixed | `scripts/pre-tool-enforcer.mjs` | `PR-03: Master may not spawn a non-OMB type, the Supervisor or Master ...`, `PR-03: a subagent of an unknown type cannot spawn; Mr.Fast untouched` | Master may spawn only `oh-my-beads:<role>` or a bare role in the role table; other types, `master` and `supervisor` are denied. A subagent whose type has no role table is denied `Agent` (`SPAWN-RULE: only Master spawns Peers (role <x>)`). New strings only; the two W7 spawn strings are unchanged. |
| PR-04 | P2 | fixed | `scripts/review-state.mjs`, `scripts/post-tool-verifier.mjs` | `PR-04: ``Seats: none (R0 skip)`` ...`, `PR-04: unknown seat tokens are dropped ...`, `PR-04: an invalid Round is reported, not silent` | New `parsePlanSeats`: `none` as first token means no seats; unknown tokens dropped with a warning; all-unknown rejects the plan (a typo can never become a silent R0 skip). A rejected plan or bad `Round` puts `REVIEW-PLAN ignored for <id>: ...` into `additionalContext`. |
| PR-05 | P2 | fixed | `scripts/review-state.mjs` | `PR-05: build output, caches and node_modules ...`, `PR-05: a real edit still voids it, and the deny text names the changed path` | `listFiles` skips `.git node_modules __pycache__ dist build .pytest_cache .mypy_cache .next coverage` and `*.pyc`, so the 200-file cap counts only real files. Freeze stores a per-file `manifest`; the `candidate changed` deny text ends with `[changed paths: ...]`. The hash format is unchanged (fixed-fixture test still passes). Not done: `.gitignore` parsing (shortcut comment in code). |
| PR-06 | P2 | fixed | `scripts/supervisor-launch.mjs`, `skills/supervise/SKILL.md`, `agents/supervisor.md` | `PR-06: the Supervisor child gets exact git commands ...` | Allow list is now `Bash(git diff --stat)`, `Bash(git log --oneline -n 30)`, `Bash(git status --short)` (plus `br list *`, `br show *`: `br` has no write-to-path flag). Skill and agent text say so. |
| PR-07 | P2 | fixed | `scripts/pre-tool-enforcer.mjs`, `scripts/state-tools/state-bridge.cjs`, `.claude/CLAUDE.md` | `PR-07: a subagent cannot write or clear state through Bash; reads and Master pass`, `PR-07: state-bridge write ignores mode and active in --data unless --allow-mode` | A subagent `Bash` that runs `state-bridge.cjs write\|clear`, or names the project state root with a write verb or redirect, gets `STATE-OWNER`. Reads (`list`, `read`, `cat`) pass. The bridge drops `mode` and `active` from `--data` unless `--allow-mode`. Differs from the review: `slp` is NOT blocked, because Master's own bootstrap writes `{"slp":{"version":1}}`. The Bash check is a guard for an honest model; the doc says so. |
| PR-08 | P2 | fixed (docs) | `AGENTS.md`, `.claude/CLAUDE.md` | n/a (text) | Both docs now say the Master write limit is a prompt rule, hook-enforced only when Master runs as `--agent oh-my-beads:master`. |
| PR-09 | P3 | fixed (docs); follow-up (doctor flag) | `AGENTS.md` | n/a | Documents the gate-blind mode. `doctor` flagging `gate-blind` is not done. |
| PR-10 | P3 | fixed (docs) | `AGENTS.md`, `skills/master/SKILL.md` | n/a | Says the 20-character `Reason` rule is Master's; the hook checks only non-empty. |
| PR-11 | P3 | fixed | `scripts/supervisor-launch.mjs` | `W9 ... PARTIAL` test extended (stub mode `partial-end`) | `classifyReport` reads the `Status:` line; `Status: PARTIAL` plus `END-OF-REPORT` is `PARTIAL`. |
| PR-12 | P3 | follow-up | `scripts/supervisor-launch.mjs:372-378` | | Gate-wait cap counts denials, not time. Needs a `started_at` plus an elapsed-time cap and a rewrite of the cap test. Off by default (`supervisor.at` has no `gate`). |
| PR-13 | P3 | follow-up | `scripts/supervisor-launch.mjs:289-300` | | Check `/proc/<pid>/cmdline` before `killChild`. The wrapper's own cmdline is not yet known to carry `oh-my-beads:supervisor`, so a wrong check would stop the kill working. |
| PR-14 | P3 | fixed | `scripts/supervisor-launch.mjs` | `PR-14: a feature slug with a path segment is rejected ...` | `resolveSlug` accepts only `[A-Za-z0-9._-]+` without `..` from the session and `OMB_FEATURE`. |
| PR-15 | P3 | fixed | `scripts/config.mjs` | same test as PR-14 | `timeoutSec` clamped to 86400. |
| PR-16 | P3 | fixed (prompt part); follow-up (`--add-dir`) | `agents/supervisor.md` | n/a | Added "never quote credentials, tokens or env values; write `[redacted]`". Narrowing `--add-dir` to listed transcripts is not done. |
| PR-17 | P3 | fixed (comment) | `scripts/pre-tool-enforcer.mjs` | n/a | `shortcut:` comment on `CLOSE_BYPASS_RE`: a guard for an honest model, not a boundary. |
| PR-18 | P3 | fixed (docs) | `skills/master/SKILL.md` | n/a | test-engineer is spawned before `[REVIEW-PLAN]`; a later write voids the candidate and needs Round + 1. |
| PR-19 | P3 | fixed | `scripts/subagent-stop.mjs` | `PR-19: a Worker handing back REOPEN_REQUEST or BLOCKED without writing is not blocked; DONE without writes still is` | The "Tool tracking shows file modifications" check passes when the handback result is not `DONE`. |
| PR-20 | P3 | follow-up | `scripts/supervisor-launch.mjs:92-101` | | Cache the pre-flight result for 60 s in `supervisor.json`. Needs a new field and a test. |

Other edits: test count in `AGENTS.md` and `.claude/CLAUDE.md` is now 500 (was 482; 18 tests added).

## Invariants

- Mr.Fast: no Mr.Fast file changed (`agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout`, `keyword-detector`, `prompt-leverage`). Every new gate sits behind `session.mode == "mr.beads"` or applies to OMB Peer roles only. The existing Mr.Fast tests are part of `npm test` and pass. `executor` and `fast-scout` keep their old deny lists.
- W strings: no existing W1/W2/W7 string changed. New strings: `DONE-GATE: only Master closes beads`, `BEAD-AUTHORITY: only Master creates or assigns beads`, `SPAWN-RULE: unknown subagent_type <x> (use oh-my-beads:<role>)`, `SPAWN-RULE: Master never spawns the Supervisor`, `REVIEW-PLAN ignored ...`, `[changed paths: ...]` (appended after the existing `(current candidate ..., round n)`).
- HITL gates: unchanged (Gate 1, 2, 3 text and the Supervisor gate handshake untouched).

## Checks

All run on this branch, repo root `/home/nhatsang/Working/Code/OhMyBeads`.

| Command | Result |
|---|---|
| `npm test` (run 1) | `TOTAL: 500 \| PASSED: 500 \| FAILED: 0`, exit 0 |
| `npm test` (run 2) | `TOTAL: 500 \| PASSED: 500 \| FAILED: 0`, exit 0 |
| `claude-ocp plugin validate --strict .` | `Validation passed`, exit 0 |
| `node --check scripts/{pre-tool-enforcer,post-tool-verifier,review-state,supervisor-launch,config,subagent-stop}.mjs scripts/state-tools/state-bridge.cjs` | all ok |
| Tests fail without the fix | PR-01: 3 failed on `c936184`. PR-02/03/07: 5 failed with `scripts/` stashed, passed with it. |

Note: one earlier full run (after the PR-04 change) failed once in `gate: denials are capped at ceil(timeoutSec/20) ...` (`supervisor-3.md` vs `supervisor-1.md`), then passed on 4 reruns. It is timing-dependent (real child processes). The suite now takes about 2 minutes.

## Pushed head

Code head (last commit before this log): `2b89c147720bb157d5baef8dcb23491ad38d9170`. The log and `pr-review.md` are committed on top of it; the final pushed head is in the PR (`git rev-parse origin/feat/slp-workflow`).
