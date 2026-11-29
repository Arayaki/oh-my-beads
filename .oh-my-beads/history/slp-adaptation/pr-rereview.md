# PR #2 re-review: SLP adaptation, head 7db3490 (fresh reviewer)

PR: https://github.com/Arayaki/oh-my-beads/pull/2. Head `7db3490b59635cadd722d760214b7cc7b15058e7`, base `update/claude-code-2026-11`. Fix range `c936184..7db3490` (6 fix commits + docs).
I wrote none of this code or of the first review. Read-only: scratch worktrees `/tmp/omb-pr2-rereview` (head) and `/tmp/omb-pr2-old` (c936184 plus the new test file), simulations in `/tmp/rr-sim`. No edit, commit, push or PR comment. Worktrees removed at the end.
Paths are relative to the repo root; line numbers are at the head.

## Verdict: FINDINGS (1 P1, 2 P2, 4 P3)

The tool-level PR-01 fix is solid: every role is denied `done`/`add`/`assign` through every MCP prefix. The same effect through `Bash` (`br`/`bd` CLI) is still open for every Peer, and the owner asked that this count as P1 (RR-01). The PR-07 fix has a one-argument bypass (RR-02). The flaky test is real (RR-03).

## Result table

| Check | Result |
|---|---|
| PR-01, tool calls, 12 roles x 2 agent_type forms x with/without `agent_id` x 4 prefixes x 3 tools (576 hook runs, session `mr.beads`, msg seen) | every Peer role denied in every combination. Only `executor` / `fast-scout` without `agent_id` can `add`/`assign`; a real subagent always has `agent_id`, so the second layer denies them (`BEAD-AUTHORITY`). Master (main thread, with or without `agent_type`) still `add`/`assign`; `done` goes through the gate |
| PR-01, Bash `br`/`bd` | **bypass found** (RR-01) |
| PR-02 | fixed, test present, fails on c936184 |
| PR-03 | fixed, tests present, fail on c936184 |
| PR-04 | fixed, 3 tests, fail on c936184 (see RR-05 for a residual) |
| PR-05 | fixed, 2 tests, fail on c936184 (see RR-04 for a residual) |
| PR-06 | fixed, test present, fails on c936184 |
| PR-07 | partly fixed (RR-02) |
| PR-08 | fixed (docs). AGENTS.md and `.claude/CLAUDE.md` now say the Master write limit is a prompt rule |
| New tests on old head | `node test/run-tests.mjs` with the new test file against `c936184` scripts: 482 pass, **18 fail** (all 18 new tests: PR-01 x3, PR-02, PR-03 x2, PR-04 x3, PR-05 x2, PR-07 x2, PR-06, PR-14/15, PR-19, plus `R-05` and `W9` through the PARTIAL stub). Both PR-04 and PR-05 tests fail on the old head, as required |
| `npm test` x3 on head | 500/500, 500/500, 500/500, exit 0 each, worktree clean afterwards. A 4th run with 16 busy loops on 16 cores: 500/500 |
| `claude-ocp plugin validate --strict .` | "Validation passed", exit 0 |
| Mr.Fast | unchanged. No Mr.Fast file in the diff (`agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout`, `keyword-detector`, `prompt-leverage`). Every new gate sits behind `session.mode == "mr.beads"`; `executor` and `fast-scout` keep their deny lists. The PR-02 fall-through gives the same output for Mr.Fast (warn, then no role table hit) |
| Done gate / review flow deadlock | none found. A Peer `done` gets the gate's own reason or `only Master closes beads`; Master's path is unchanged. The swarming orchestrator is Master, so the new `agent_id` checks do not hit it. All `subagent_type` values the skills use (`explorer worker reviewer architect scout executor fast-scout security-reviewer code-reviewer`) are in the role table, so the PR-03 strict spawn check does not strand Master |
| Supervisor launcher | safer than before. argv array, no shell; allow list is exact git commands; slug and timeout bounded. `br list *` / `br show *` stay wildcards; `br list --help` shows no write-to-path flag. One launcher weakness in RR-03 |

## P1

### RR-01 P1: a Peer can close, create and reassign beads through Bash (`br` / `bd` CLI); only `br close` and two `update` spellings are denied
`scripts/pre-tool-enforcer.mjs:242` (`CLOSE_BYPASS_RE`), `:283-287` (the only Bash bead check; no add/assign check at all). The PR-17 "honest model" comment (`:240-241`) was accepted as a doc fix, but the owner's bar is "any bypass through Bash is P1", and the plugin's own rule is that the same effect by another spelling is the same action.

Reproduced with the real hook (session `mr.beads`, `agent_type: oh-my-beads:verifier`, `agent_id` set); each one is `ALLOW`:

| Command | Effect |
|---|---|
| `br --json close b1`, `br -q close b1` | closes the bead (I ran `br --json close <id>` with br 0.7.6 in a scratch repo: `"status":"closed"`). Skips the whole done gate (plan, seats, ACCEPT, candidate) |
| `br update b1 -s closed`, `br update b1 --status "closed"` | regex misses. br 0.7.6 itself refuses `update --status closed` in my run, so this one is only a regex gap |
| `br delete b1`, `br reopen b1` | removes or reopens a bead |
| `br create "x"`, `br add x`, `br q x`, `bd create x` | creates a bead (`add` authority) |
| `br update b1 --assignee bob` | assigns (`assign` authority) |
| `BR close b1`, `sh -c "br\ close b1"`, `npx beads-village done b1` | same, other spelling |

AGENTS.md now says "the enforcer denies these for every subagent". That is true for the MCP tools only.

Fix (one block in `runGates`, before step 2):
```js
// Peers (agent_id) may only read beads from Bash.
if (toolName === "Bash" && data.agent_id) {
  const c = extractBashCommand(data) || "";
  const m = /(?:^|[\s;&|(`"'])(?:\S*\/)?(?:br|bd)(?:\s+-{1,2}[\w-]+(?:=\S+)?)*\s+([a-z][\w-]*)/i.exec(c);
  const READ = new Set(["list","show","ready","blocked","search","stats","count","graph","version","help","status"]);
  if ((m && !READ.has(m[1].toLowerCase())) || /\bbeads-village\b.*\b(done|add|assign)\b/.test(c))
    return { type: "deny", reason: "BEAD-AUTHORITY: only Master closes, creates or assigns beads" };
}
```
and widen `CLOSE_BYPASS_RE` for Master to `(?:br|bd)(?:\s+-\S+(?:\s+\S+)?)*\s+(?:close|done|delete)\b`. Tests: one per row above, for `verifier` and `worker`. Residual (say it in AGENTS.md): a Peer with `Write`/`Bash` can still edit `.beads/issues.jsonl` or `beads.db` directly (I did not verify that br re-imports an edited JSONL).

## P2

### RR-02 P2: the PR-07 Bash guard misses `state-bridge.cjs` with options before the verb, and a glob path
`scripts/pre-tool-enforcer.mjs:243` (`STATE_BRIDGE_WRITE_RE`), `:278`.
`node .../state-bridge.cjs write --active false` is denied. These are allowed (subagent `worker`, session `mr.beads`):
- `node .../state-bridge.cjs --session-id s1 write --active false` (verb after an option)
- `node .../state-bridge.cjs --active false write`
- `rm -rf ~/.oh-my-beads/projects/*/sessions` (path has no literal state root, so `command.includes(root)` is false)
`--active false` turns every gate off for the session, so this is the switch PR-07 meant to protect. The bridge's own `--data` filter does not cover `--active`.
Fix: `/state-bridge\.cjs\b[^\n;&|]*\b(?:write|clear)\b/`; add `|\.oh-my-beads\/projects\b` to the root test (`command.includes(root) || /\.oh-my-beads\/projects/.test(command)`); in `state-bridge.cjs` ignore `--active` unless `--allow-mode`. Test the three commands above.

### RR-03 P2: the flaky test `gate: denials are capped at ceil(timeoutSec/20)...` is real; a stale wrapper from the previous test races it
Test: `test/run-tests.mjs:6553` (runs directly after `R-04` at `:6542`). Launcher: `scripts/supervisor-launch.mjs:277-292` (`finishRun`, matches only by run number `n`), `:434-448` (`conclude`).
Mechanism: `R-04` starts runs 1 and 2 with a sleeping stub, then `supMod.killRuns(...)` kills the stub children. The detached wrapper processes live on and call `finishRun(S, n, FAILED)` a few ms later. The next test calls `slpReset`, deletes `supervisor.json`, and starts a new run 1. If the old wrapper for `n=1` lands after that, `finishRun` finds the new run 1 (same number, not terminal) and marks it `FAILED`. Then the 2nd `ask` starts run 2, the old wrapper for `n=2` kills that, and the 3rd `ask` starts run 3, so the deny text says `supervisor-3.md` instead of `supervisor-1.md`. This is exactly the failure the fix log recorded (`supervisor-3.md` vs `supervisor-1.md`).
Evidence level: reasoned from code and the logged failure signature. I did not reproduce it: 4 runs here passed, including one under 16 busy loops, because the wrapper normally exits before `slpReset` finishes.
Impact: test-only in practice. In production the state dir is per session and `killRuns` marks the run terminal first, so the late `finishRun` is a no-op; only a deleted and recreated `supervisor.json` is exposed.
Fix: (a) in the test, after `killRuns` in `R-04` (and any test that leaves a sleeping stub) wait until the wrapper PIDs are gone before the next `slpReset`; (b) in the launcher, give each run a `started_at` token, pass it to the wrapper (`--token`), and make `finishRun` require `run.started_at === token`. (b) removes the whole class.

## P3

### RR-04 P3: the PR-05 skip list also skips real source folders named `build`, `dist` or `coverage`
`scripts/review-state.mjs:159` (`HASH_SKIP_DIRS`), `:168`.
The skip applies to any directory with that name at any depth under a reserved directory. A source folder such as `src/build/` or `scripts/dist/` is not hashed. A Bash edit there after the freeze does not change the candidate. (Edit/Write tool events still void through the reservation, so only Bash edits slip.) The Worker and the review would not notice.
Fix: skip those names only for paths that git ignores (`git check-ignore -q`), or only the first level of the reserved directory.

### RR-05 P3: a typo in one seat name silently drops that seat (warning only)
`scripts/review-state.mjs:257-269` (`parsePlanSeats`), `scripts/post-tool-verifier.mjs` (plan handling).
`Seats: reviewer, verifer` gives seats `[reviewer]` and a warning in `additionalContext`. An R2 bead then gets one seat while the plan looks valid, and `done()` passes after one seat. Only an all-unknown list is rejected.
Fix: reject the plan when any token is dropped (the message already names the tokens), or when `Risk` is R2/R3 and the seat set is below the minimum.

### RR-06 P3: all Peer gates assume the beads server name contains `beads`
`hooks/hooks.json:37` (matcher `...|mcp__.*beads.*`), `scripts/helpers.mjs:126` (`beadsVillageCommand`).
A server registered under another name (for example `mcp__bv__done`) never reaches the hook, so neither the role table nor the done gate runs. The shipped `.mcp.json` uses `beads-village`, so this is only a user-config case. Add a `doctor` check or one sentence in AGENTS.md.

### RR-07 P3: items the fix log marks as follow-up are still open (not regressions)
PR-12 (gate-wait cap counts denials, `scripts/supervisor-launch.mjs:377`), PR-13 (`killChild` does not check the process, `:295-305`), PR-20 (pre-flight inside a 5 s hook, `:92-101`), PR-16 (`--add-dir` still the whole transcript directory), PR-09 (`doctor` does not flag `gate-blind`). All off by default or low impact, and they are named in `pr-fix-log.md`. Note for RR-03: the stale-wrapper problem is the same family as PR-13 (a wrapper acting on state it no longer owns).

## What I checked and found fine

- `done`/`add`/`assign`: deny list per role, `MASTER_ONLY` spread, second layer by `agent_id`, both agent_type forms (`oh-my-beads:verifier` and bare `verifier`), prefixes `mcp__plugin_oh-my-beads_beads-village__`, `mcp__beads-village__`, `mcp__beads_village__`, `mcp__plugin_other_beads-village__`. `OMB_AGENT_ROLE`/`OMB_SUPERVISOR_RUN` are env of the hook process, so a Peer's Bash cannot set them.
- With `msg_seen = 0` (gate-blind) the role tables still deny a Peer `done`.
- PR-03: Master spawning `Explore`, `my-custom:writer`, `oh-my-beads:supervisor`, `oh-my-beads:master` is denied; a subagent of an unknown type cannot spawn; bare role names still pass.
- PR-06: argv holds exactly `Bash(git diff --stat)`, `Bash(git log --oneline -n 30)`, `Bash(git status --short)`, `Bash(br list *)`, `Bash(br show *)`; `agents/supervisor.md` and `skills/supervise/SKILL.md` match.
- PR-11, PR-14, PR-15, PR-19: code and tests match the fix log.
- Docs: 500 tests, role text and Master write-scope wording match the tree.

## Not checked

Live `claude -p --agent oh-my-beads:supervisor` run; interactive `AskUserQuestion` gate; whether br re-imports a hand-edited `.beads/issues.jsonl`; `context: fork` on `/oh-my-beads:supervise`. RR-03 not reproduced, only reasoned.

HANDBACK: Reviewer FINDINGS
Feature: slp-adaptation
Phase-Review: PR #2 head 7db3490b59635cadd722d760214b7cc7b15058e7
Candidate: sha256:unreported
Mandate: fresh re-review (PR-01 per role, PR-02..PR-08, regressions, test runs, flaky test)
Counts: P1=1 P2=2 P3=4
Findings: RR-01 (P1) Peer Bash br/bd close/create/assign bypass; RR-02, RR-03 (P2); RR-04..RR-07 (P3)
Commands:
- npm test x3 (/tmp/omb-pr2-rereview) => exit 0, 0, 0 (500/500 each)
- npm test, 16 busy loops => exit 0 (500/500)
- node test/run-tests.mjs in /tmp/omb-pr2-old (c936184 scripts + new tests) => exit 1 (18 failed, 482 passed)
- claude-ocp plugin validate --strict . => exit 0
- node /tmp/rr-sim/sim.mjs, sim2.mjs (hook simulations) => exit 0
Checked: PR-01 roles x prefixes x agent forms, PR-02..PR-08, fix diff c936184..7db3490, Mr.Fast files, spawn types used by skills, Supervisor argv and launcher
Unchecked: live Supervisor run, interactive gate, br re-import of edited JSONL
Unverifiable: model behaviour with the prompts
Assumptions: main thread has no agent_id (spike U6)
Risks: RR-01 lets a Peer with Bash close or create beads and skip the done gate
Dependencies: none
