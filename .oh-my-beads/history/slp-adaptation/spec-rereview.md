# Spec re-review: SLP adaptation (`.oh-my-beads/plans/slp-adaptation.md` @ 4042d50)

Reviewer: fresh read-only worker. I did not write the spec, the first review, the fix log or the spike. Date 2026-11-30.
Read in full: the spec (842 lines, via `git show feat/slp-workflow:`), `spec-review.md`, `spec-fix-log.md`, `spike-results.md`.
Checked against the tree at `feat/slp-workflow` (`git archive` copy in a temp dir): `scripts/pre-tool-enforcer.mjs`, `hooks/hooks.json`, `scripts/state-tools/*`, `scripts/session-start.mjs`, `scripts/subagent-stop.mjs`, `agents/*.md` frontmatter, `skills/master`, `skills/swarming`, `skills/worker`, `skills/validating`, `test/run-tests.mjs`.
Ran locally (no network, no `claude` call, no edit, no commit): an Appendix O parser script, VERDICT-GREP, and `npm test` on the clean archive (388 passed, 0 failed).
Not tested: any live Claude Code behaviour. I rely on the spike log for that and say so where it matters.

## Verdict summary

- All P1 and P2 items from the first review are fixed in the spec text. The frozen-candidate lifecycle (old S-01) now works on the R0, first-review and re-review paths. I walked R0, R1 happy path, `CHANGES_REQUESTED` and re-review through the W4 table. I found no deadlock and no stale pass.
- No open P1. No spike result that was REFUTED or INCONCLUSIVE breaks the design without a fallback.
- The spec was written before the spike ran, so it still carries values the spike refuted (U10) and fallbacks the spike made necessary. Ten P2 items need a text patch before three lanes copy Appendix W "verbatim". None needs a redesign.
- Appendix O is clean: 58 paths, 0 in two lanes, the six integrator files only in O.4.

Verdict: APPROVE (no P1). Readiness for lanes A, B, C: yes after the pre-start patch in section 5 (R-01 to R-11, R-18). Lane C is the most affected.

---

## 1. First-review P1/P2 items: are they really fixed?

| ID | Fix log says | Check in spec text | Result | New problem found |
|---|---|---|---|---|
| S-01 P1 | freeze on `[REVIEW-PLAN]` | 4.2 steps 3, 6; W2 `Round`; W4 table 7 x 7; W7 spawn rows | Fixed. R0: `open` + `PLAN(1)` -> `frozen` -> `ACCEPT` (seats `none`) -> `accepted`. Re-review: `PLAN(round+1)` from `changes_requested` or `rewriting`. No hook needs to see `SendMessage`. | R-02 (seat cannot learn `Round`), R-03 (no sender check on verdicts), R-14 (small table gaps) |
| S-02 P2 | round and candidate in `seats_returned` | W4 JSON + `VERDICT` row; W2 `[APPROVE]` body `Round` | Fixed in the state model. | R-02: the prompt labels in W10 do not carry `Round`, so a seat cannot write it |
| S-03 P2 | Master uses `state-bridge.cjs`; one `<S>` dir | 4.3 last para, W4 head, O.2 master/cancel | Mostly fixed. State location is consistent now. | R-09: the `--session-id <id>` value has no source |
| S-04 P2 | per-bead file + `mkdir` lock | W4 concurrency para; O.3 test | Fixed. | R-13: W8 still says `reviews.json` |
| S-05 P2 | default `["gate","round"]`, round close for final phase | 0, Goal 4, 2.2 defaults, 2.3 round close, risk table | Fixed in intent. | R-04: Gate 3 runs once per phase, so the `gate-N` dedupe and the `3 + phases` count are wrong |
| S-06 P2 | first-line match, pre-flight, U11 | 2.3 steps 2-5, W7 gate row | Fixed in text. Pre-flight is synchronous and never denies. | R-06 (default ships the unverified deny loop), R-16, R-17 |
| S-07 P2 | advisory selection, stated once | 0, 4.4 (bold para), W2, W4, W6 | Fixed. Same word "advisory" in all places. | R-15 (one hook rule still depends on risk) |
| S-08 P2 | four Mr.Fast files out of lane A | header, 1, 3.1, W1 exempt list, O.1, O.6 | Fixed. I confirmed no Mr.Fast path in any lane. Mr.Fast text keeps `Build: PASS/FAIL` (`agents/executor.md:87-89`, `skills/mr-fast/SKILL.md:182`). | none |
| S-09 P2 | `context: fork` + `agent:` | 2.1 row 4, W12, O.2 | Fixed in text. Unverified (U15, not run). | R-17 |
| S-10 P2 | one VERDICT-GREP with exclusions | W11 end, O.1 #1, O.2 #1, O.5 #2 | Fixed. I re-ran it: 17 files with hits (list in section 4). All are lane-owned or `AGENTS.md`. Exclusions cover `learner`, `post-tool-verifier`, Mr.Fast, `doctor`, `setup`. | none |
| S-11 P2 | U11-U17 added | section 11 | Fixed (items listed). The spike has since answered most of them, and the spec does not show that. | R-10 |

P3 items S-13 to S-19 are applied as the fix log says. S-12 (TestcaseAuthor scope) stays deferred; I agree it is not a blocker.

---

## 2. Spike results: which REFUTED or INCONCLUSIVE rows are load-bearing?

| Row | Spike | Load-bearing for | Fallback in spec? | Rating |
|---|---|---|---|---|
| U10 `to="master"` | REFUTED | `[RELAY]` delivery (mechanism 4), swarm inbox traffic. Not the done gate: hooks never read `to`. | Yes in U10 row (`to="all"`), but W2, 2.1 and W11 still use the refuted values | R-01 P2 |
| U3 AskUserQuestion shape | INCONCLUSIVE (tool absent in `-p`) | gate trigger (2.3) | Yes: `tool_input.question` fallback in 2.3, scan fallback in U3 row. The two fallbacks differ. | R-17 P3 |
| U11 deny is retried | INCONCLUSIVE | the whole gate wait. Default config turns it on. | Named: `supervisor.at = ["round"]`. Default is the unverified path. | R-06 P2 |
| U1 nested headless run | PARTIAL (starts, `mcp_servers: []` confirmed, never reached `result` because of 503; OAuth untested) | every Supervisor run | Named: `supervisor.at = []`, user-run skill. No wall-clock kill, no exit detection (a 503 stall lasted the full 170 s). | R-05 P2 |
| U13 PostToolUse shapes for `msg`/`reserve` | INCONCLUSIVE | freeze, seat verdicts, ACCEPT, void: the entire done gate | Shape fallback named (whole `tool_input` string). No fallback if the record is never written: `done()` is then denied (missing file) and Master cannot recover. | R-07 P2 |
| U9 path-scoped `Write(...)` allow | INCONCLUSIVE | Supervisor report write | Named (plain `Write`, enforcer limits path). Test needed once. | covered by O.5 #6; no finding |
| U15 skill `context: fork` | INCONCLUSIVE | `/supervise` tool limits | Named (best-effort). If fork is ignored the skill runs unrestricted. | R-17 P3 |
| S-01 SendMessage hook visibility | INCONCLUSIVE | none: the spec moved the trigger to `[REVIEW-PLAN]` | n/a | none |
| U14 agent-file `maxTurns` | not honored/inconclusive | cost cap | Yes: W9 passes `--max-turns 25` and `--model` | R-10 (text only) |
| U4 additionalContext | CONFIRMED, model may ignore | Master learns the hash | file fallback exists, but Master must `Read` outside cwd | R-08 P3 |
| U12 `Agent` input | CONFIRMED; missing `subagent_type` = `general-purpose`; spawn is async | spawn gates | spec has no rule for the missing case | R-11 P2 |
| U17 tool names | CONFIRMED; `ls(status="open")` returned empty for an open issue | Phase 7 "all beads closed" check | none | R-18 P2 |

No row is "refuted, load-bearing, no fallback". So no P1 from this check.

---

## 3. Findings

Format: ID | severity | spec section | problem | fix.

### P2 (fix before the lanes start)

**R-01 | P2 | W2 (all `to` values), 2.1 row 4, W11, U10 | The frozen appendix still routes by `to="master"` / `to="supervisor"`; the spike refuted that.**
Problem: with one shared beads-village process the identity is `agent-<pid>` (spike U10, `state.py:7`). A message sent `to="master"` is never in Master's `inbox()`. In W2, 11 rows use `master` or `supervisor`. The `[RELAY]` channel (the only way the Supervisor reaches Master, decision P2-6) and swarm status messages written by lanes A and B would be silent. Existing `skills/worker/SKILL.md:87,146,193` and `skills/swarming/references/message-templates.md:43,61,80` already use `to="master"`, so lane A/B will copy the same dead route. Hooks are not affected (they read `subj`, `body`, `thread`).
Fix:
1. W2: replace every value in the `to` column with `all`. Add under the table: "`to` is always `all`. Routing is by `thread` (bead id) and the subject label. Hooks never read `to`. Reason: `to="<role>"` only reaches a reader whose `BEADS_AGENT` equals it, and the plugin sets none (spike U10)."
2. W11: add a row: `to="master"`, `to="supervisor"`, `to="<requester-id>"` -> `to="all"` (worker skill, message-templates).
3. 2.1 row 4 duty: "Read `inbox(thread=...)` or `inbox(unread=true)` at every gate" (the server has `thread` and `unread`).
4. Section 11: mark U10 REFUTED, outcome adopted.

**R-02 | P2 | W10 (labels), W2 `[APPROVE]`/`[FINDINGS]`, 4.2 step 3 | A review seat is never told the round, but must write `Round: <n>` in its message.**
Problem: W10 lists labels `DISPOSITION`, `FEATURE`, `BEAD`, `MODE`, `PHASE-REVIEW`, `CANDIDATE`. No `ROUND`. W4 ignores a verdict whose `Round` is not current. A seat that guesses `Round: 1` after a re-review is silently ignored (event goes to `ignored`), and `done()` then denies "seat missing". Lanes A (reviewer text) and B (master prompts) would each invent a way.
Fix: W10 label list: add `ROUND: <n>` ("seat spawns and `SendMessage` re-review text: the `Round` from the `[REVIEW-PLAN]`"). 4.2 step 3: "Master puts `CANDIDATE: sha256:<hex>` and `ROUND: <n>` in the seat prompt." W2 SendMessage rule: first line of a re-review message `RE-REVIEW <id> ROUND <n> CANDIDATE sha256:<hex>`. Add `ROUND: <n>` to the W7 review-spawn label check as optional (no deny).

**R-03 | P2 | W2, W4 `VERDICT` row, 4.1 | The hook does not check who sent `[APPROVE]` / `[FINDINGS]`.**
Problem: `[ACCEPT]` is required to come from the main thread (4.3). The seat verdict has no matching rule. Master (no `agent_id`) or the Worker could send `[APPROVE] <id>` with `Seat: reviewer` and satisfy the seat check. That is the self-acceptance case the design exists to block (goal 1, AP-4). The hook has the data: `agent_id` and `agent_type` (U6, U7 confirmed).
Fix: W4, under "Events": "`VERDICT(seat, r)` counts only if the sender has an `agent_id`, `stripAgentPrefix(agent_type)` equals `Seat:`, and `Seat` is in `seats`; the sender's `agent_id` is not in the bead's `reservations`. Otherwise the event goes to `ignored` and sets fact `forged-verdict`." Lane C adds two test cases (main-thread sender, Worker sender).

**R-04 | P2 | 2.3 step 2, W5 `Trigger`, W4 `supervisor.json`, Goal 4, section 11 cost row | Gate 3 runs once per phase; "no run exists for `gate-N`" suppresses it after phase 1. The call count is also wrong.**
Problem: Phase 4 and Gate 3 repeat for every phase (phase-at-a-time loop; first review S-05 said so). Gate 2 can also repeat (up to 3 revisions). With the dedupe key `gate-N`, phases 2+ get no Gate 3 run, which is the gate that guards execution. The cost line "`3 + <phases>` calls" is really `2 + <phases> (Gate 3) + <phases> (round)`.
Fix: key a run by `gate-<N>` plus the phase counter from `session.json.current_phase` (or a `k` that Master puts in the question's first line: `GATE 3 <k>`; regex `^GATE ([123])(?: (\d+))?\b`). W5 `Trigger: gate-1|gate-2|gate-3-<k>|round-<k>|manual`. A repeated Gate 2 revision reuses the last report if the plan hash is unchanged, otherwise starts a new run. Goal 4 and the risk table: "`2 + 2 x <phases>` calls by default".

**R-05 | P2 | 2.3 step 3, W9, U1 | No wall-clock kill and no exit detection for the headless child.**
Problem: the spike's nested child hit 503 for the whole 170 s and never produced a result (U1). Spec 2.3 writes a `TIMEOUT` stub after `timeoutSec` but never kills the PID. The child can finish later and overwrite the stub at the same path (its write rule allows exactly that path), so `supervisor.json` says `TIMEOUT` while the report says `COMPLETE`, and it keeps spending up to `$1`. For `round` runs nothing even writes the stub until the next gate. If the child exits at once with an error, the gate still waits the full 180 s because only `END-OF-REPORT` or the timer ends it.
Fix: W9 `spawn`: start the child through a small detached node wrapper in `scripts/supervisor-launch.mjs --run <n>` that (a) spawns the `claude` argv, (b) kills the process group at `timeoutSec` (`process.kill(-pid)`), (c) on child exit writes `supervisor.json` status: `COMPLETE` if the report has `END-OF-REPORT` + header, `PARTIAL` if it has the header only, else `FAILED` with exit code, (d) writes the `TIMEOUT` stub after the kill. Then the gate hook only reads status. Add a lane C test with a stub binary that sleeps and one that exits 1. Do not use GNU `timeout` (not portable).

**R-06 | P2 | 2.2 defaults, W6, 2.3, C3 | The default turns on the two least verified mechanisms.**
Problem: with the default `["gate","round"]` every user gets the deny and retry loop (U11 unverified; AskUserQuestion could not even be called headless, U3) and a nested headless run (U1 partial). The spike says "do not ship the 9-retry deny loop until seen once in the TUI". If U11 fails, each gate wastes up to 9 calls or stops the turn.
Fix: W6 default `supervisor.at = ["round"]`. Keep `"gate"` as opt-in and add to the spec: "Flip the default to `["gate","round"]` only after U11 and U1 are seen once in an interactive logged-in session (owner action)." Update 0, 2.2, 2.3 intro, Goal 4 (`<phases>` calls), C2, risk table. Round-close reports are shown at the next gate question, so goal 1 (observer not a Master child) still holds.

**R-07 | P2 | 4.3 (fail-open sentence), W4, W7 Done gate, U13 | If the PostToolUse record is never written, `done()` is denied for ever; the fail-open rule does not cover it.**
Problem: 4.3 says a hook failure "allows and logs". But a missing `reviews/<id>.json` is a deny (`no REVIEW-PLAN`). The record comes from PostToolUse on MCP `msg`/`reserve` whose `tool_input`/`tool_response` shapes were never logged (U13 INCONCLUSIVE). PostToolUse timeout is 5 s and `[REVIEW-PLAN]` hashes every reserved file (a reserved directory is hashed file by file, W3). A timeout kills the hook before it writes. In both cases Master is stranded and only the user can set `enforce.doneGate`.
Fix:
1. 4.3: "If the session has had no recorded PostToolUse `msg` event (counter `msg_seen` in `session.json`... or in `supervisor.json`) when `done()` is called, the gate runs in `warn` mode for that call and adds fact `gate-blind`."
2. W3: cap hashing at 2 s / 200 files; on overrun record `candidate: "unhashed"` and fact `hash-overrun` (gate warns instead of denying).
3. O.3 acceptance: add check 4: "lane C attaches one real hook payload each for MCP `msg`, MCP `reserve` (with `tool_response`) and `Write`, captured by a logging hook in a scripted run, and uses them as test fixtures." The owner or lane C can capture them; `claude-ocp` runs from the spike are enough.

**R-09 | P2 | 4.3 last para, W4 `session.json` additions, O.2 master, O.3, O.6 | Master has no way to know its `session_id`, and the file that would inject it is in no lane.**
Problem: the spec tells Master to run `state-bridge.cjs write --phase <phase> --session-id <id> ...`. `state-bridge.cjs` falls back to `$CLAUDE_SESSION_ID`, which the notes say is not a documented env var (`hooks.md:90`). `session-start.mjs` reads `data.session_id` but does not tell the model. Without `--session-id` the bridge writes `~/.oh-my-beads/projects/<hash>/session.json` (root), while hooks read `sessions/<id>/session.json` (U16 confirmed one id for all hooks). `feature_slug` and `slp.version` never reach the hook directory, so the launcher cannot build the report path `history/<slug>/supervisor-<n>.md`. `scripts/session-start.mjs` is listed as untouched in O.6.
Fix: add `scripts/session-start.mjs` to lane C: "SessionStart `additionalContext` for Mr.Beads adds one line `OMB-STATE: session_id=<id> dir=<S>`." W4: Master passes that `session_id` to `state-bridge.cjs`. Remove `session-start.mjs` from the O.6 untouched list; adjust counts (C 17, total 59). Fallback: the launcher takes `<slug>` from `session.json` in `<S>` or, if absent, from the newest `.oh-my-beads/history/*/CONTEXT.md` directory.

**R-10 | P2 | sections 4.2, 4.3, 10, 11 | The spec does not carry the spike results; lanes would follow stale text.**
Problem: section 11 still says unverified for rows the spike confirmed, and says nothing for what it learned. Lane C writes tests from this text.
Fix (text edits, no design change):
- Add a status column to section 11 with: U2, U4, U5, U6, U7, U8, U12, U16, U17 CONFIRMED; U10 REFUTED (R-01); U1, U14 PARTIAL; U3, U9, U11, U13, U15 INCONCLUSIVE with the fallback each already names. Point to `spike-results.md`.
- 4.2 step 3 and U4: "delivery confirmed at CLI level (system reminder on the next turn); a model may overlook it, so the file and the deny text carry the hash too" (R-08).
- U14: "agent-file `maxTurns` is not shown to apply on `--agent` main thread; the launcher's `--max-turns 25` is the real cap". Fix the risk-table cost row accordingly.
- U12: add "spawn is async: `PostToolUse(Agent)` fires at launch. Nothing waits on it; seat results come from `[APPROVE]`/`[FINDINGS]` and `SubagentStop`."
- U1: add "a child with no `result` after `timeoutSec` is `FAILED`/`TIMEOUT`; `--strict-mcp-config` excludes the plugin-bundled server (confirmed)".
- U3: "needs an interactive TUI run; headless `-p` has no `AskUserQuestion`, so a headless Master never triggers the gate run, round close still works".
- Section 10 heading: the spike is partly superseded by `spike-results.md`.

**R-11 | P2 | W7 Spawn rule, 3.1 | A spawn with no `subagent_type` is a `general-purpose` agent and escapes every role table and gate.**
Problem: spike U12: when the model omits `subagent_type` the hook input has no `subagent_type` and the subagent runs as `agent_type: "general-purpose"`. W7 only matches named types. A general-purpose "reviewer" gets no review-spawn check, no AP-1 check, no read-only limit, and no file restriction.
Fix: W7 add row: "Spawn rule: `Agent` with `subagent_type` missing or `general-purpose`, active `mr.beads` session, any caller -> `SPAWN-RULE: subagent_type required (oh-my-beads:<role>)`." W10 already says every call passes it; this makes the hook agree. Lane C adds a test.

**R-18 | P2 | 5 Phase 7, `skills/master` lines 394/460, `skills/swarming` 247, AGENTS.md 326 | "All beads closed" is checked with `ls(status="open")`, which the spike saw return nothing for an open issue.**
Problem: spike U8 side note: right after `add`, `ls(status="open")` returned `{"items":[],"total":0}` while the issue was open. The check "must return empty" then passes falsely. That is a false completion, which is goal 2. Lane B rewrites Phase 7 anyway.
Fix: section 11 new row U18 (status filter name). Phase 7 row in section 5: "Verify closure with `br list --json` filtered by status, or `.beads/issues.jsonl`, not only `ls(status="open")`." Lane B edits the three skill lines.

### P3

**R-08 | P3 | W7 Done gate texts, 4.2 step 3 | The deny reason should carry the expected candidate.**
Problem: U4 confirmed delivery, but a model can overlook a system reminder (spike run c3). The fallback is "Master reads `reviews/<id>.json`", a path under `~/.oh-my-beads`, outside cwd. Default permission mode asks before Read outside the working directory, so the fallback can stall on a prompt.
Fix: W7 reasons end with ` (current candidate sha256:<hex>, round <n>)` for `candidate changed`, `ACCEPT bound to a different candidate` and `no ACCEPT`. Reason prefixes stay exact.

**R-12 | P3 | W7 State owner | The deny covers all of `getSystemRoot()`, which also holds `config.json`, `setup.json`, `skills/` (global learned skills).**
Problem: during an active Mr.Beads session `learn this` (learner, global skill write) and any config edit by Write would be denied with a state message.
Fix: restrict to `getProjectStateRoot(cwd)` (the `projects/<hash>/` tree). Rename the reason text to keep the prefix.

**R-13 | P3 | W8 last sentence | Stale `reviews.json` / `beads.<id>.ap[]` / `ap_counts`.**
Fix: "Stored in `<S>/reviews/<id>.json` `ap[]`; totals are summed on read; written in learnings as `anti_patterns: [AP-n, ...]`."

**R-14 | P3 | W4 transition table | Small gaps.**
(a) `frozen` + `CR` is ignored. If one seat returns P1 while another is still running, Master's `[CHANGES_REQUESTED]` is dropped and AP-3 miscounts. Allow `CR` in `frozen`: `changes_requested`, void not set.
(b) `reviewed` + `VERDICT` "record extra seat" cannot happen: the spawn gate denies seats unless status is `frozen` and the seat is in the plan. Either allow extra seats in `reviewed` in W7 or drop the row text.
(c) `PLAN(1)` on a bead with no file (container or R0 docs bead with no `reserve`) has nothing to act on: "PLAN creates the bead file if absent (manifest empty, hash of the empty list)".
(d) "the bead's agent" in `changes_requested` + `WRITE`: define as any `agent_id` in the bead's `reservations`, so a replacement Worker counts.

**R-15 | P3 | W1 rules, 4.4 R2 row | "Commands (H for verifier, R2+)" needs the bead's risk, which the spec says the hook cannot trust.**
Fix: make it unconditional: every `verifier` `APPROVE` or `FINDINGS` handback needs at least one `<cmd> => exit <n>` line.

**R-16 | P3 | 2.3 step 2 pre-flight | `claude auth status` can say not logged in for API-key or token users.**
Problem: the spike's `auth status` output has `authMethod`; a user with `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` or a third-party provider env may report `loggedIn: false` while the run would work (not tested; the spike did not use OAuth). The gate would write a `FAILED` stub for a working setup.
Fix: pre-flight passes when any of those env vars is set, or `auth status` says logged in. Doctor shows which test passed.

**R-17 | P3 | U3, U15, 2.1 row 4 | Fallbacks disagree or leave a gap.**
(a) 2.3 falls back to `tool_input.question`; U3 row says "scan all string values". Pick one (suggest: 2.3 text, plus scan only the first string value).
(b) If U15 is false (fork ignored), `/supervise` runs with the user's full tools and the enforcer cannot see a role. Say so in W12 and add to the skill text "report only; write nothing but `supervisor-<n>.md`" as a prompt rule. Not enforceable, so state it as best-effort.
(c) The `[RELAY]` message from a second terminal also needs R-01 (`to="all"`).

---

## 4. Appendix O re-check

Script: parse the first table column in O.1 to O.4 (stops at "Acceptance checks" / "New tests"), take every backticked path, compare to `git ls-tree -r feat/slp-workflow`.

```
{'A': 20, 'B': 16, 'C': 16, 'R4': 6}
distinct 58  dups {}
new/nonexistent ['agents/supervisor.md', 'skills/supervise/SKILL.md', 'scripts/review-state.mjs', 'scripts/supervisor-launch.mjs']
integrator files: AGENTS.md, .claude/CLAUDE.md, .claude-plugin/plugin.json, .claude-plugin/marketplace.json, package.json, README.md -> each only ['R4']
paths in a lane with a Mr.Fast name: none
```

Result: each path is in one lane. The six integrator files are in no lane. Counts equal O.6 and the section headers (19+1, 15+1, 14+2). 54 exist, 4 are new.

VERDICT-GREP on the tree prints hits in these 17 files, all lane-owned or integrator: `agents/master.md` (A), `AGENTS.md` (R4), `agents/reviewer.md` (A), `agents/verifier.md` (A), `scripts/subagent-stop.mjs` (C), `scripts/subagent-tracker.mjs` (C), `skills/compounding/SKILL.md` (B), `skills/master/references/examples.md` (B), `skills/master/SKILL.md` (B), `skills/reviewer/SKILL.md` (A), `skills/swarming/references/message-templates.md` (B), `skills/swarming/SKILL.md` (B), `skills/validating/references/bead-reviewer-prompt.md` (B), `skills/validating/references/handoff-template.md` (B), `skills/validating/references/plan-checker-prompt.md` (B), `skills/validating/SKILL.md` (B), `skills/worker/SKILL.md` (A). Matches the fix log.

Coverage gap, not a duplicate: `scripts/session-start.mjs` needs a change (R-09). Everything else the spec requires is in a lane. `test/run-tests.mjs` reads nothing from `agents/` or `skills/` (grep: only a comment), so lanes A/B cannot break lane C tests. `npm test` on the clean tree: 388 passed.

## 5. Is the spec ready for lanes A, B, C?

Yes, after one patch to the spec text (no design change, no new spike). Pre-start patch:

| Patch | Findings | Touches |
|---|---|---|
| W2 `to` column and W11 row | R-01 | A, B (worker, swarming text) |
| W10 `ROUND` label, W2 re-review line | R-02 | A (reviewer), B (master), C (spawn gate) |
| W4 sender rule | R-03 | C |
| Gate key + Goal 4 count | R-04 | B (gate text), C (launcher, W5) |
| Wrapper, kill, exit status | R-05 | C |
| Default `["round"]` | R-06 | C (config), B, setup/doctor text |
| Degrade rule, hash cap, fixtures | R-07 | C |
| `session-start.mjs` in lane C, O.6 counts | R-09 | C, integrator |
| Section 11 status column | R-10 | all |
| `subagent_type` rule | R-11 | C |
| Phase 7 closure check | R-18 | B |

P3 items can be done by the integrator in R4 or by each lane when it meets them.

Per lane:
- Lane A: can start after R-01, R-02 (strings in agent and skill text).
- Lane B: can start after R-01, R-02, R-04, R-18.
- Lane C: can start after R-03 to R-07, R-09, R-11 (the most edits land here). R-07's fixtures need one scripted capture run (a `claude-ocp`-style logging hook, as in the spike); the lane can do it in its first hour.

I did not need any new claim to be proven live. Open live checks stay owner/lane work: a logged-in TUI run for U3, U11, U15 and U1 with OAuth, and one SubagentStop `block` run (output not seen in the spike; the existing script already uses it and 388 tests simulate it).

Skipped / not checked: a live run of any hook; SLP upstream source; contents of `skills/validating/references/*` beyond grep; whether `claim()` and `init()` calls in `skills/worker` match the published schema (spike U17 says `claim` takes no args; the lane A text should not pass any). Risk: spike rows were produced on a DeepSeek-backed bridge with 503 stalls, so "CONFIRMED" for model-independent CLI facts (U2, U5, U6, U7, U16) is solid and for model-driven rows is weaker.

**Verdict: APPROVE** (no P1; 10 P2 and 7 P3 to patch as listed, most before lanes start).
