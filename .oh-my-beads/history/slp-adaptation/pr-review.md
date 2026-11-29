# PR #2 review: SLP adaptation (fresh reviewer)

PR: https://github.com/Arayaki/oh-my-beads/pull/2. Head `c9361844b9b4565f19467113ace72c709d545892`, base `update/claude-code-2026-11`.
Reviewer wrote none of this code. Read-only: scratch worktree `/tmp/omb-pr2-review` (detached at the head), mutation copy `/tmp/omb-mut`, hook simulations in `/tmp/pr2sim` (all removed at the end). No commit, push, PR comment or paid/networked `claude` call.

Paths below are relative to the repo root. Line numbers are at the head.

## Result in one table

| Area | Result |
|---|---|
| `npm test` x2 | 482/482 both runs, worktree clean afterwards, no stray process |
| `claude-ocp plugin validate --strict .` | passes |
| Mutation spot-check (4 mutations: Peer ACCEPT accepted, forged-verdict check removed, close-bypass removed, review-spawn plan check removed) | 7 tests failed, so the new tests do bite |
| Mr.Fast | no change found (`agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout`, `keyword-detector`, `prompt-leverage` untouched; every new gate returns early unless `session.mode == "mr.beads"`) |
| Done / spawn authority | **P1 found** (PR-01) |
| Docs counts (13 agents, 21 skills, 10 hooks, 482 tests, 1.4.0) | match the tree |

## P1

### PR-01 P1: five OMB roles can call `done()` (and `add`/`assign`); `done()` is not Master-only
`scripts/pre-tool-enforcer.mjs:84-115` (role table), `:272-283` (done gate).

Problem. The role table denies `done` only for scout, architect, worker, reviewer, supervisor, fast-scout. `explorer`, `verifier`, `code-reviewer`, `security-reviewer` and `test-engineer` have no `done` deny, and the agent files set no `tools:` allow-list, so they inherit the beads-village tools. `verifier`, `code-reviewer` and `security-reviewer` also have no `add`/`assign` deny (only `reviewer` got it). The done gate only checks the bead record, not who calls.

Reproduced with the real hooks (`/tmp/pr2sim`, session `mr.beads`, bead b1 with a valid plan, seat verdict and Master `[ACCEPT]`):
- `agent_type: oh-my-beads:verifier`, tool `done` id b1 => `allow`.
- `agent_type: oh-my-beads:code-reviewer`, same => `allow`.
- `agent_type: oh-my-beads:verifier`, tool `done` id b1 with no plan and no msg seen yet (`msg_seen == 0`, "gate-blind" path, `:276-281`) => `allow` with a warning, so a seat can close an unplanned, unaccepted bead.
- `agent_type: oh-my-beads:verifier`, tool `add` => `allow`.
This contradicts AGENTS.md ("Peers ... never call `done()`", roles table "Never") and `.claude/CLAUDE.md` role matrix (Verifier/Code Reviewer/Security Reviewer "beads_village mutations: none").

Fix. In `runGates` step 3 (and for `add`/`assign`/`reserve`/`claim`/`release`) deny when the hook input has an `agent_id` (only the main thread has none, spike U6), before the config mode check:
```js
if (toolName === BV("done") && data.agent_id) return { type: "deny", reason: "DONE-GATE: only Master closes beads" };
```
and, as a second layer, add `BV("done"), BV("add"), BV("assign"), BV("reserve"), BV("release"), BV("claim")` to the deny lists of `verifier`, `code-reviewer`, `security-reviewer`, `explorer`, and `done/add/assign` to `test-engineer`. Add one test per role.

## P2

### PR-02 P2: a Bash safety "warn" returns early and skips the close-bypass gate
`scripts/pre-tool-enforcer.mjs:349-364` (early `return` after `emitDecision("warn")`), gate at `:266-269`.
Reproduced: `br close b9` => deny; `git reset --hard && br close b9` => allow (warning only). The same early return skips the role tables for that call.
Fix: do not return on a warn. Store it as `pendingWarn` and continue to the gates (the code already has `pendingWarn`). Test: a close command chained after a `BASH_WARNINGS` match is still denied.

### PR-03 P2: spawn rule lets non-OMB subagent types through, and any non-OMB subagent can spawn
`scripts/pre-tool-enforcer.mjs:289-291` (only missing or `general-purpose` is denied), `:126` (`NO_SPAWN_ROLES`), `detectRole` returns `null` for unknown `agent_type`.
Reproduced: Master spawn with `subagent_type: "Explore"` and `"my-custom:writer"` => allow. A subagent with `agent_type: "Explore"` calling `Agent(oh-my-beads:worker)` => allow (no role, no table). So "only Master spawns" and "every spawn maps to a disposition" hold only for OMB types. Master spawning `oh-my-beads:supervisor` is also allowed (`master spawn supervisor => allow`), against "never spawned by Master" (AGENTS.md).
Fix: in the Agent gate, deny a `subagent_type` that is not `oh-my-beads:<known role>` (or a bare known role), deny `supervisor`, and deny any `Agent` call that has an `agent_id` (a subagent) in a Mr.Beads session.

### PR-04 P2: `[REVIEW-PLAN]` seat list is not validated; a garbled `Seats:` line strands the bead until Round+1, with no feedback
`scripts/post-tool-verifier.mjs:192-194`, `scripts/review-state.mjs:362-365`.
Reproduced: `Seats: none (R0 skip)` stores seats `["(r0","skip)"]`, status `frozen`, hook prints `Candidate frozen` as if fine. Then `REVIEW-SPAWN: seat reviewer not in plan seats for b7`, and `[ACCEPT]` is ignored (seats non-empty, none can return). Only a new round recovers. Same for a bad `Round:` (NaN is silently ignored, no message).
Fix: keep only tokens in `{reviewer, verifier, code-reviewer, security-reviewer}`; treat `none` with trailing text as `none` when it is the first token; if any token is dropped or `Round` is invalid, put the reason into `slpContext` (`REVIEW-PLAN ignored: ...`). Test for each.

### PR-05 P2: a reserved directory hashes everything on disk, so a verifier run can flip the candidate and block `done()`
`scripts/review-state.mjs:157-168, 205-209` and `evaluateDoneGate` `:412-418`.
`computeCandidate` hashes every file under a reserved directory (no ignore list). A `verifier`/test run that writes build output, `__pycache__`, snapshots or lockfile changes inside that directory changes the hash after the freeze. `done()` then fails `candidate changed after review`, though nobody edited code (Bash writes are not logged as voids). Recovery is a new round and a full re-review, which can repeat. Above 200 files the hash becomes `unhashed` (`HASH_MAX_FILES`), which turns the frozen-candidate guarantee into a warning for any bead that reserves a large directory.
Fix: skip `.git`, `node_modules`, `__pycache__`, `dist`, `build`, `*.pyc`, `.pytest_cache` and files ignored by git in `listFiles`, count the cap over remaining files, and name the cause (changed paths) in the deny text so Master can see it is a side effect.

### PR-06 P2: Supervisor child can write any file through `git diff --output` / `git log --output`
`scripts/supervisor-launch.mjs:209` (`Bash(git diff *)`, `Bash(git log *)`).
`git diff --output=<path>` and `git log --output=<path>` write a file. I confirmed git accepts the option and creates the file. The child reads untrusted transcript text; a prompt-injected transcript can steer it to overwrite a file the user can write. This breaks "no write path except its own report" (AGENTS.md, README "read-only tools").
Fix: drop the wildcard Bash rules and give the Supervisor the diffstat and log in the facts file (the launcher can run `git diff --stat` and `git log -n 20` itself, with `--no-ext-diff`), or allow only exact commands: `Bash(git diff --stat)`, `Bash(git log --oneline -n 30)`, `Bash(git status --short)`. Do the same in `skills/supervise/SKILL.md` Step 3.

### PR-07 P2: Peers can forge or erase hook-owned state through Bash
`scripts/pre-tool-enforcer.mjs:258-263` (state-owner covers `Write`/`Edit`/`MultiEdit` only; W7 notes Bash is not matched).
Any Peer with Bash (worker, verifier, test-engineer, executor in a Mr.Beads session) can `echo > .../reviews/<id>.json`, run `node state-bridge.cjs write --data '{"mode":"mr.fast"}'` (it does `Object.assign` on `session.json`, `scripts/state-tools/state-bridge.cjs:~136`), or `rm` the session dir. A write of `mode` turns every gate off. This is the same trust level as the rest of the plugin (a cooperative model), but the PR text presents the files as "hook-owned".
Fix (small): in the Bash branch of `runGates`, when `data.agent_id` is set and the command text contains `getProjectStateRoot(cwd)` or `state-bridge.cjs`, deny `STATE-OWNER`. Also make the bridge refuse `mode`, `active` and `slp` keys in `--data` unless `--allow-mode` is passed. If you decide not to enforce, say so in AGENTS.md "Safety".

### PR-08 P2: Master is unrestricted on the default main thread, but the docs say Write is limited to `.oh-my-beads/`
`scripts/pre-tool-enforcer.mjs:156-159` (`detectRole` returns `null` for a plain main thread), `.claude/CLAUDE.md` role matrix row "Master: `<cwd>/.oh-my-beads/` only, Edit NO", AGENTS.md "Lead ... Never: write source code".
The integration report (section 4, item 4) already knows this; the docs do not say it. A Master that edits source is only caught afterwards by the candidate void (if the path is reserved) and by the Supervisor.
Fix: reword both docs to "prompt rule; hook-enforced only when Master runs as `--agent oh-my-beads:master`", or make the plugin start Master that way.

## P3

- PR-09 P3: `done` gate "blind" mode (`scripts/pre-tool-enforcer.mjs:276-281`). While `msg_seen == 0` a `done()` is only a warning. A session where no `msg()` ever runs has no done gate. By design (R-07), but say it in AGENTS.md and let `doctor` flag `gate-blind`.
- PR-10 P3: `Seats: none` is accepted for any risk. The hook checks only that `Reason` is non-empty (`scripts/review-state.mjs:424`), not 20 chars, not `R0`, not `skipMaxFiles`. By design (facts for the Supervisor), but the master skill text ("Reason of at least 20 characters") reads as enforced.
- PR-11 P3: `classifyReport` calls any report with `END-OF-REPORT` `COMPLETE` (`scripts/supervisor-launch.mjs:131`). `skills/supervise/SKILL.md` and `agents/supervisor.md` tell a short-budget run to write `Status: PARTIAL` and still end with `END-OF-REPORT`; the launcher never records `PARTIAL` for that case. Read the `Status:` line.
- PR-12 P3: gate-wait cap counts denials, not time (`scripts/supervisor-launch.mjs:372-378`). A Master that retries at once spends the 9 denials in seconds, the run is killed as `TIMEOUT` and the gate opens. Only with `supervisor.at` containing `gate` (off by default). Record `started_at` and open the cap on elapsed time.
- PR-13 P3: `killChild` kills `-pid` from `supervisor.json`/`.pid` without checking the process (`:289-300`). After a crashed wrapper the pid can belong to another process group. Check `/proc/<pid>/cmdline` for `--agent` and `oh-my-beads:supervisor` before the kill.
- PR-14 P3: `feature_slug` is model-supplied and goes into `join(cwd, ".oh-my-beads/history", slug, ...)` for stub and report paths (`scripts/supervisor-launch.mjs:78, 105-121`). `../` in the slug writes a fixed-name stub file elsewhere. Reject slugs not matching `^[A-Za-z0-9._-]+$` in `resolveSlug`.
- PR-15 P3: `supervisor.timeoutSec` has no upper bound; above 2147483 s `setTimeout` overflows and fires at once (`:465`). Clamp in `scripts/config.mjs` `mergeSupervisor`.
- PR-16 P3: the child may read `--add-dir <dirname(transcript)>` = the whole project transcript directory, and the report is written under `.oh-my-beads/history/` (committed). Transcripts can hold secrets. Add to `agents/supervisor.md` "never quote credentials, tokens or env values; write `[redacted]`", and consider a `--add-dir` of only the listed transcript files.
- PR-17 P3: `CLOSE_BYPASS_RE` is easy to dodge: `br --json close x`, `br update x --status "closed"`, `-s closed`, `br delete`. It is a guard for an honest model, not a boundary; say so in the W7 table comment.
- PR-18 P3: a replacement Worker that gets `CHANGES_REQUESTED` and a test-engineer that writes into a reserved path after `[REVIEW-PLAN]` void the candidate (correct), but `skills/master/SKILL.md` says to spawn the test-engineer "after the Worker's `[DONE]`, on the same candidate". Say "before `[REVIEW-PLAN]`" or the test files must be outside the reserved paths.
- PR-19 P3: `worker` SubagentStop check "Tool tracking shows file modifications" (`scripts/subagent-stop.mjs:124-134`) blocks once for a Worker that returns a valid `HANDBACK: Engineer BLOCKED` or `REOPEN_REQUEST` without having written anything. Skip this check when the handback result is not `DONE`.
- PR-20 P3: `ROUND-CLOSE` and gate runs call `preflight()` (`spawnSync claude auth status`, up to 2 s) inside a 5 s hook (`:92-101`). A slow CLI start can eat most of the hook budget. Cache the pre-flight result for 60 s in `supervisor.json`.

## Walks that found no defect (so the next reviewer can skip them)

- R0 skip: `[REVIEW-PLAN] Seats: none` + `Reason` freezes the hash; `[ACCEPT]` with `Round` and `Candidate` is taken in `frozen`; `done()` passes; a plan with no reason is denied. ACCEPT without `Candidate:` gives `ACCEPT bound to a different candidate`, and a second correct `[ACCEPT]` is taken (idempotent in `accepted`). Not a deadlock.
- First review: seat spawn needs a `frozen` plan and a planned seat; a verdict from a non-seat, from the main thread or from a reserving Worker is ignored with `forged-verdict`; stale round or wrong candidate is ignored; all seats back gives `reviewed`; a `P1` seat blocks `ACCEPT` (AP-4).
- CHANGES_REQUESTED and re-review: `changes_requested` => Worker write (an `agent_id` in `reservations`) => `rewriting` => `[REVIEW-PLAN] Round+1` is valid and clears seats, void and decision; a replacement Worker's writes are logged without voiding; a write after `[REVIEW-PLAN]` voids and `done()` says `candidate changed`.
- Crash and stuck gates: hook exceptions allow (fail open, documented); `mkdir` lock goes stale after 5 s; a lock failure drops one event but the next `[REVIEW-PLAN]` recovers; a dead wrapper leaves a `running` run that the gate caps after `ceil(timeoutSec/20)` denials (default gate is off anyway); `SessionEnd` kills running children; the child's hooks are silent (`run.cjs`, `persistent-mode.cjs`, `session-end.mjs` guards), so no recursion and no `ROUND-CLOSE` loop.
- Launcher safety: `spawn` with an argv array and no shell (no command injection); `supervisor.bin` comes only from the user-level `config.json`; spend is bounded by `--max-budget-usd`, `--max-turns 25` and the wall-clock kill; the log holds the child's stdout/stderr only; secrets are passed by env only to the child.
- Wire format: `[REVIEW-PLAN]`, `[APPROVE]`, `[FINDINGS]`, `[ACCEPT]`, `[CHANGES_REQUESTED]`, `[ROUND-CLOSE]` subjects and body keys (`Round`, `Seats`, `Bead-Risk`, `Risk`, `Downgrade-Reason`, `Reason`, `Seat`, `Candidate`, `Counts`) match between `skills/master`, `skills/reviewer`, `agents/*.md`, `skills/swarming/references/message-templates.md` and the parsers. `HANDBACK:` regex and field rules match every agent file. `to="all"` everywhere (R-01 fixed). `reserve(reason="bead:<id>")` matches `/^bead:(\S+)/`.

## Not verified (no logged-in interactive run available)

- Real `claude -p --agent oh-my-beads:supervisor` end to end (U1), `Write(.oh-my-beads/history/*/supervisor-*.md)` rule against an absolute path (U9), `AskUserQuestion` input and hook-deny retry (U3, U11), `context: fork` on `/oh-my-beads:supervise` (U15), `SubagentStop` `block` continuing the subagent, MCP `msg` and `Write` `tool_response` shapes (U13; `reserve` read from server source). `--max-turns` is not in `claude-ocp --help` (spike saw it work).
- The wrapper's `--plugin-dir` when the plugin is also installed from a marketplace (possible duplicate agent names): not checked.

HANDBACK: Reviewer FINDINGS
Feature: slp-adaptation
Phase-Review: PR #2 head c9361844b9b4565f19467113ace72c709d545892
Candidate: sha256:unreported
Mandate: independent PR review (behaviour, Mr.Fast, safety, wire, tests, docs)
Counts: P1=1 P2=7 P3=12
Findings: PR-01 (P1) done/add/assign reachable by verifier, code-reviewer, security-reviewer, explorer, test-engineer; PR-02..PR-08 (P2); PR-09..PR-20 (P3), all above
Commands:
- npm test (twice, in /tmp/omb-pr2-review) => exit 0
- claude-ocp plugin validate --strict . => exit 0
- npm test with 4 mutations (in /tmp/omb-mut) => exit 1 (7 expected failures)
- node /tmp/pr2sim/scen.mjs a, t2.mjs, t3.mjs, t4.mjs (hook simulations) => exit 0
Checked: hook paths (R0, first review, CHANGES_REQUESTED, re-review, done), Mr.Fast diff, launcher safety, wire strings W1/W2/W7, tests, docs counts
Unchecked: live Supervisor run, interactive AskUserQuestion gate, context: fork skill, marketplace plus --plugin-dir duplication
Unverifiable: model behaviour with these prompts
Assumptions: Claude Code hook input has no agent_id on the main thread (spike U6)
Risks: PR-01 lets a seat close beads
Dependencies: none
