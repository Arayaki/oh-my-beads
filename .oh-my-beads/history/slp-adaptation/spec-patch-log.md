# Spec patch log: re-review R-01..R-11, R-18 (and the other P2/P3 items)

Spec: `.oh-my-beads/plans/slp-adaptation.md` (842 -> 866 lines). Input: `spec-rereview.md` (APPROVE, no P1), `spike-results.md`. Date 2026-11-30. Only the spec was edited; no code, no network, no `claude` call.

Section = section of the spec after the patch.

| R-ID | Sev | Result | Section | How (one line) |
|---|---|---|---|---|
| R-01 | P2 | applied | W2, W11, 2.1 row 4, section 11 U10 | Every `to` value is `all`; note under W2 (routing by `thread` and label, hooks never read `to`); W11 row for worker and message-templates lines; row 4 duty reads `inbox(thread=...)` or `inbox(unread=true)`; U10 marked REFUTED, outcome adopted. U10 text elsewhere (`[RELAY]`, `[BLOCKED]`, `[ACCEPT]`...) all `all`. |
| R-02 | P2 | applied | W10 labels, 4.2 step 3, W2 (SendMessage), W7 review-spawn | Added `ROUND: <n>` label; seat prompt carries `CANDIDATE` and `ROUND`; re-review first line `RE-REVIEW <id> ROUND <n> CANDIDATE sha256:<hex>`; optional `ROUND:` check in W7 (fact only, no deny). |
| R-03 | P2 | applied | W4 Events (+ W4 `frozen` row) | `VERDICT` counts only with `agent_id`, `agent_type` = `Seat:`, seat in `seats`, sender not in `reservations`; else `ignored` + fact `forged-verdict`. Lane C tests added in O.3. |
| R-04 | P2 | applied (deviation) | 2.3 step 2, W5 `Trigger`, W4 `supervisor.json`, W7 gate row, W11, Goal 4, risk row | Regex `^GATE ([123])(?: (\d+))?\b`; run key `gate-<N>-<k>` (Gate 3: `k` = phase; Gate 2: `k` = revision); same key reuses the run. Counts: default `<phases>`, with gate `2 + 2 x <phases>`. Deviation: the re-review proposed "reuse if plan hash unchanged" for Gate 2; the hook has no reliable plan hash, so the counter in the question line is used. |
| R-05 | P2 | applied | W9, 2.3 step 3, O.3 (launcher row + tests) | Hook starts a detached `node scripts/supervisor-launch.mjs --run <n>` wrapper (no new file); wrapper kills the process group at `timeoutSec`, maps child exit to `COMPLETE`/`PARTIAL`/`FAILED`, writes the `TIMEOUT` stub after the kill. Two stub-binary tests added. No GNU `timeout`. |
| R-06 | P2 | applied | 0, Goal 4, 2.1 row 3, 2.2, 2.3, C2, C3, W6, risk table, O.5 #6 | Default `supervisor.at = ["round"]`; `gate` is opt-in; flip to `["gate","round"]` only after U11 and U1 are seen once in a logged-in TUI run (owner action). |
| R-07 | P2 | applied | 4.3 (fail-open), W3, W4 (`hook-health.json`), O.3 | `msg_seen` counter in `<S>/hook-health.json`; `msg_seen == 0` at `done()` -> warn + `gate-blind`; hash cap 2 s / 200 files -> `unhashed` + `hash-overrun`, gate warns; O.3 acceptance check 4 (capture real `msg`, `reserve`, `Write` payload fixtures). Capture itself is lane C work. |
| R-08 | P3 | applied | W7 Done gate row, 4.2 step 3 | Three deny reasons end with ` (current candidate sha256:<hex>, round <n>)`; prefixes exact. |
| R-09 | P2 | applied | W4 (`session_id` source), 4.3 last para, O.3 table and header, O.6 | `scripts/session-start.mjs` moves into lane C and adds `OMB-STATE: session_id=<id> dir=<S>`; Master passes it to `state-bridge.cjs`; launcher slug fallback. O.3 `Files (15 existing, 2 new)`; O.6 counts 59 (C 17), file removed from the untouched list. |
| R-10 | P2 | applied | section 11 (status column), 10 heading and last bullet, 4.2 step 3, U12/U14/U1/U3 cells, C-table | Status column added to section 11 for U1..U17 (CONFIRMED / REFUTED / PARTIAL / INCONCLUSIVE with the fallback); U4, U12, U14, U1, U3 text from the re-review added; section 10 marked partly superseded. U1 is written as PARTIAL as the re-review says (the spike file says INCONCLUSIVE with parts confirmed). |
| R-11 | P2 | applied | W7 Spawn rule rows, O.3 tests | New row: `Agent` with `subagent_type` missing or `general-purpose`, active `mr.beads` -> `SPAWN-RULE: subagent_type required (oh-my-beads:<role>)`. Lane C test added. |
| R-12 | P3 | applied | 4.3, C4, W7 State owner | State-owner deny scoped to `getProjectStateRoot(cwd)`, not all of `getSystemRoot()` (`config.json`, `setup.json`, global `skills/` stay writable). |
| R-13 | P3 | applied | W8 | Now `<S>/reviews/<id>.json` `ap[]`; totals summed on read. |
| R-14 | P3 | applied | W4 events, W4 transitions | (a) `frozen` + `CR` -> `changes_requested`; (b) `reviewed` + `VERDICT` -> ignore; (c) `PLAN` creates the bead file if absent; (d) "bead's agent" = any `agent_id` in `reservations`. |
| R-15 | P3 | applied | W1 Reviewer row, 4.4 R2 row | Every `verifier` handback needs a `<cmd> => exit <n>` line, no risk condition. |
| R-16 | P3 | applied | 2.3 step 2, W9 pre-flight, O.3 doctor row | Pre-flight passes on `auth status` logged in, or `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN` set; doctor shows which test passed. Third-party-provider env vars are not listed (not checked). |
| R-17 | P3 | applied | 2.3 step 2, U3 and U15 cells, W12 `skills/supervise`, W2 `[RELAY]` | (a) one fallback order: `questions[0].question`, `tool_input.question`, first string value; (b) fork-ignored case stated as best-effort prompt rule; (c) `[RELAY]` is `to="all"`. |
| R-18 | P2 | applied | section 5 Phase 7 row, section 11 U18, O.4 `AGENTS.md` row | Closure verified with `br list --json` or `.beads/issues.jsonl`; U18 row added; lane B edits `skills/master` 394/460 and `skills/swarming` 247, R4 edits `AGENTS.md` 326. |

Deferred: none of the listed IDs. Work that stays with a lane (named in the spec, not left open): payload fixtures for U13 and the two-process, stub-binary and spawn-rule tests are lane C (O.3); the live TUI checks for U3, U11, U15 and U1 with OAuth stay owner actions (O.5 #6).

## Checks run after the patch

Appendix O duplicate-path check (`/tmp/slp/ocheck.py`, same method as the re-review: first column of O.1-O.4 tables, backticked paths):

```
{'A': 20, 'B': 16, 'C': 17, 'R4': 6} distinct 59 dups {}
new/nonexistent ['agents/supervisor.md', 'skills/supervise/SKILL.md', 'scripts/review-state.mjs', 'scripts/supervisor-launch.mjs']
integrator {'AGENTS.md': ['R4'], '.claude/CLAUDE.md': ['R4'], '.claude-plugin/plugin.json': ['R4'], '.claude-plugin/marketplace.json': ['R4'], 'package.json': ['R4'], 'README.md': ['R4']}
mrfast []
```

Before the patch: A 20, B 16, C 16, R4 6, 58 distinct. After: 59 distinct, 0 paths in two lanes, the six integrator files only in R4, no Mr.Fast path in any lane.

Invariants kept: Mr.Fast untouched; 3 HITL gates; Supervisor outside Master; only Master spawns; freeze on `[REVIEW-PLAN]`.

Not checked: live Claude Code behaviour (no `claude` call made); wording of `AGENTS.md`/skill lines named for later lanes; the spec was not re-read by a second reviewer after this patch.
