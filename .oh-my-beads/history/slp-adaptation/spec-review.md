# Spec review: SLP adaptation (`.oh-my-beads/plans/slp-adaptation.md` @ 8c2db1a)

Reviewer: fresh read-only worker, did not write the spec. Date: 2026-11-30.
Method: read spec (796 lines) and `plan-review.md` in full. Checked Appendix W against `scripts/pre-tool-enforcer.mjs`, `subagent-stop.mjs`, `subagent-tracker.mjs`, `helpers.mjs`, `keyword-detector.mjs`, `session-end.mjs`, `state-tools/*`, `hooks/hooks.json`, `agents/*.md` frontmatter, `skills/*` grep, `test/run-tests.mjs`, the beads-village reference server (`mcp-beads-village-ref/`), and the notes in `.oh-my-beads/context/claude-code-2026-11/`. Ran one local script (Appendix O path/duplicate check) and the local `keyword-detector.mjs` on a slash-command prompt in `/tmp`. No `claude -p` call, no network, no edit, no commit.
Not tested: any live Claude Code behaviour. Every such claim below is "per the notes" or "unverified".

## Verdict summary

The spec is thorough and most plan-review items are answered soundly. One defect blocks coding: the frozen-candidate lifecycle has a single trigger (a reviewer `Agent` spawn) that never fires on the R0 skip path or on the re-review path the spec itself prescribes (`SendMessage`). The done gate would deadlock or pass stale. Ten P2 items need fixing before the PR. Appendix O is sound: 61 paths, 0 in two lanes, integrator files not given to a lane.

Verdict: FINDINGS (1 P1, 10 P2, 8 P3). The verdict line is repeated at the end.

---

## 1. Plan-review coverage (every P1 and P2, plus P3)

| Plan-review item | Answered at | Sound? |
|---|---|---|
| P1-1 Supervisor runtime | 2.1-2.3, W9, W13 | Mostly. Out-of-process run is independent of Master. Flaws: default `supervisor.at=["gate"]` never observes execution (S-05); deny/retry handshake is unverified (S-06); user skill has no tool limit and no way to find the Master's state dir (S-09). |
| P1-2 R3 split not disjoint | Appendix O | Yes. I re-ran the cross-check: 61 paths, 0 duplicates, 4 new, 57 exist. Integrator files (`AGENTS.md`, `.claude/CLAUDE.md`, `plugin.json`, `marketplace.json`, `package.json`, `README.md`) appear only in O.4. See S-10, S-11 for acceptance-check problems. |
| P1-3 Vocabulary collision | W1-W3, W11 | Mostly. One vocabulary is defined and the old to new map is complete for the files I grepped. Gaps: seat verdict record carries no candidate (S-02), `[REVIEW-PLAN]` is missing fields the text relies on (S-07), a few detector names do not match W1 (S-16). |
| P1-4 R3 moving scope | O.0 | Yes. Worktree per lane, merge order A,B,C, disjoint files, tree hash in reports. |
| P2-1 Only Master spawns | 5, W7, W10, O.1-O.3 | Yes. `Agent` added to `disallowedTools` of scout, architect, reviewer, supervisor (file) and to the enforcer table (hook). Current frontmatter confirms scout/architect/reviewer lack `Agent` today. U5 keeps the honored-or-not question open, with a hook as second layer. |
| P2-2 Frozen candidate | 4.2, W3, W4 | **No.** Hash definition is sound. Lifecycle trigger is not (S-01). Verdict-to-candidate binding is missing (S-02). Concurrent state writes are unsafe (S-04). |
| P2-3 Done gate and tool name | 4.3, W7 | Yes on the hook design (runs before `detectRole`, both prefixes already handled by `beadsVillageCommand`). Tool name evidence comes from a gitignored local clone, not the npm package `.mcp.json` actually runs (S-14). |
| P2-4 Spec review before R3 | 12 step 2 | This document. |
| P2-5 Reviewer selection | 4.4 | Table exists. Enforcement is thinner than the text (S-07). |
| P2-6 Supervisor relay vs gates | 2.1, 2.3, W2 `[RELAY]` | Yes in principle. Tool limits and state discovery for the user skill are open (S-09). |
| P2-7 Test churn | O.3, section 8 | Yes. I confirmed `test/run-tests.mjs` reads only `scripts/` and `hooks/hooks.json`, nothing from `agents/` or `skills/`. |
| P3-1 to P3-5 | O.4, O.0, O.3 | Yes. `package.json` and `marketplace.json` are also covered in O.4. |
| Plan-review D cuts | 1, 6, 7 | Applied: 8 anti-patterns, no monitoring, no governance, no JSON report records, protocol.md optional. TestcaseAuthor was supposed to be cut unless a flow uses it. It was kept (S-12). |
| Plan-review "unverified" 1-4 | 10, 11 | 2 resolved from source (S-14 caveat). 1 and 4 remain open as U1, U5. Both are honestly listed. |

---

## 2. Findings

### P1

**S-01 | P1 | 4.2 steps 3-6, W4 transitions, W2 `[REVIEW-PLAN]`, W7 "Review spawn" | The freeze has one trigger, a reviewer `Agent` spawn. Two paths the spec requires never reach it.**
Problem:
1. R0 skip (4.4): no reviewer is spawned, so nothing is frozen and `candidate` stays `null`. The done gate then checks "recomputed hash equals the stored candidate" and `[ACCEPT]` `Candidate: sha256:<hex>`. Master has no hash to quote (the hash is only handed out by the spawn hook's `additionalContext`, which does not occur). Every R0 and container bead is stuck.
2. Re-review (4.2 last paragraph): "continues the same seat (SendMessage to its agent ID) with the new candidate". `SendMessage` is not an `Agent` call. `hooks.json` PreToolUse matcher has no `SendMessage`, and the spec says "no matcher change". Status stays `rewriting`, the candidate stays the old hash, the new `[APPROVE]` arrives in status `rewriting` (no defined transition), and the done gate then denies "candidate changed after review". Master's only exit is a fresh spawn, which defeats the same-seat rule.
3. Second seat in the same round when a write happened between seat 1 and seat 2 spawns: W4 gives `round + 1`, but seat 1's verdict stays in `seats_returned` (see S-02).
Fix: move the freeze trigger from the `Agent` spawn to Master's `[REVIEW-PLAN] <id>` message, which exists on every path (R0, first review, re-review). Add `Round: <n>` to the W2 body. PostToolUse on that `msg` computes and stores the candidate, sets status `frozen`, clears the void, and returns the hash as PostToolUse `additionalContext` (documented in the notes, hooks.md:170) and in `reviews.json`. The `Agent` PreToolUse hook then only checks that the plan exists, status is `frozen`, and the seat is in the plan. For R0, `[ACCEPT]` follows the plan directly. Write the W4 transition table with one row per (status, event) including `[APPROVE]` while `rewriting`.

### P2

**S-02 | P2 | 4.3 done-gate row 4, W4 `seats_returned`, W1 Reviewer `Candidate:` | "Verdict for this candidate" cannot be evaluated, and the reviewer cannot report a candidate.**
Problem: `seats_returned.<seat>` stores `verdict, p1, p2, p3, at`, with no candidate or round. A verdict from round 1 survives into round 2. Also the hook computes the candidate at the moment of the spawn call, after Master wrote the prompt, so the prompt cannot carry `CANDIDATE: sha256:...` (W10 lists it as an optional label), and the reviewer's `Candidate:` is always `unreported` unless the hook rewrites the prompt (`updatedInput`, not in the notes).
Fix: store `round` (and the candidate at record time) in every seat record; clear `seats_returned` when a new round starts. Say in W1 that `Candidate:` is optional for Reviewers and binding is by round and state, or add an explicit `updatedInput` step marked unverified.

**S-03 | P2 | W7 "State owner", 4.3 last paragraph, 5 Phase 0, W4 | Hook-owned-state rule conflicts with how Master writes `session.json`, and the state location is inconsistent.**
Problem: (a) Master today writes session state with `Write` (master skill: "Read/Write: State files"; the master `fileRestriction` regex matches `~/.oh-my-beads/...`). The new rule denies every `Write/Edit/MultiEdit` under `getSystemRoot()` for all roles. Phase 0 says "Master writes `session.json`: feature_slug". The spec never says how. `scripts/state-tools/state-bridge.cjs write --feature` exists but no skill uses it, and `skills/cancel` still edits the legacy `.oh-my-beads/state/session.json`. (b) W4 puts `reviews.json` under `getProjectStateRoot(cwd)`, but `resolveStateDir(cwd, data)` returns `projects/<hash>/sessions/<session_id>/` whenever `session_id` is present, and `session.json` lives there. `reviews.json` at the project root outlives sessions and is shared by a second terminal, while `session.json` is per session.
Fix: state that Master updates session state through `node scripts/state-tools/state-bridge.cjs write ...` via Bash (lane B, `skills/master`, `skills/cancel`), or exempt `session.json` from STATE-OWNER. Put `reviews.json` and `supervisor.json` in `resolveStateDir(...).stateDir`. Make `skills/cancel` and the launcher pass that exact directory.

**S-04 | P2 | 4.2, W4, O.3 `review-state.mjs` | `reviews.json` read-modify-write is not safe under parallel hooks.**
Problem: PostToolUse fires on every tool call (matcher `""`), concurrently across 2-4 swarm Workers. `writeJsonAtomic` is tmp+rename: no torn file, but last writer wins. A lost `writes[]` entry or a lost `review_voided=true` breaks the shared-path digest and the void rule silently.
Fix: one file per bead (`reviews/<id>.json`), plus a lock for the few cross-bead fields (`mkdir`-style lock with a short retry), or append-only JSONL per bead folded on read. Add a two-process test to lane C.

**S-05 | P2 | 2.2 defaults, 6 | Default `supervisor.at = ["gate"]` leaves execution unobserved.**
Problem: the three gates all sit before Phase 5. The shipped anti-patterns AP-2 to AP-8 and the "R0 skips", "ACCEPT without seats" facts only exist after Phase 5-6. Gate 3 runs once per phase (validating skill, phase-at-a-time loop), so phase k is first observed at Gate 3 of phase k+1. For a one-phase feature the Supervisor never sees execution. That does not meet "flags anti-patterns, stalls, weak evidence".
Fix: default `supervisor.at = ["gate","round"]` and make round close fire for the final phase too, with the report shown in the Phase 7 summary. Cost stays at gates + phases, still bounded by `maxBudgetUsd`. State the call count honestly in Goal 4 (it is 3 + number of phases, not "at most 3").

**S-06 | P2 | 2.3, W7 "Supervisor gate", section 11 | Gate handshake is load-bearing and unverified, and 2.3 and W7 disagree on the match.**
Problem: (a) The deny and retry loop (up to 9 denials, 20 s sleeps) assumes Claude Code keeps retrying an `AskUserQuestion` that a hook denied, and does not escalate or stop. Nothing in the notes covers this. Not in the U list. (b) 2.3 says the text "starts" with `GATE <n>`; W7 matches `\bGATE ([123])\b` anywhere in `JSON.stringify(tool_input)`. A non-gate question that quotes "GATE 2" triggers a run. (c) `FAILED` infra (this machine: `claude auth status` shows `loggedIn: false`, spike S4) still costs one deny, a 20 s sleep, and a retry at every gate.
Fix: add U11 "hook-denied AskUserQuestion is retried by Claude, no stop". Match the first line only: `^GATE [123]\b` on `tool_input.questions[0].question` (U3 shape check). Make the launcher run a synchronous pre-flight (`claude auth status`, binary present, at most 2 s) and write the `FAILED` stub and allow immediately on failure.

**S-07 | P2 | 4.4, W2 `[REVIEW-PLAN]`, W4, W7 done-gate table | Risk selection is described as enforced but the hook has no rule for it.**
Problem: (a) The done gate checks only that every seat Master chose returned. Nothing denies `Risk` below the minimum seats of 4.4, or `Risk` below `Bead-Risk`; Master can pick `R1` for an R3 bead. (b) 4.4 says lowering needs `Downgrade-Reason`; the frozen `[REVIEW-PLAN]` body has no such field. (c) 4.4 says R0 skip needs a reason of at least 20 characters; the done gate row says "non-empty". (d) `review.skipMaxFiles` has no deny string. (e) The hook has no source for `Bead-Risk`: nothing says it parses `Risk:` out of `add()` input or `show()` output. A coder cannot fill W4 `bead_risk`.
Fix: either add hook rules and W7 strings for (a), (c), (d) and a capture point for (e) (PostToolUse on `add`, `tool_input.desc` `^Risk: R[0-3]$`), or state plainly that selection is advisory and listed by the Supervisor (then drop "hook-enforced" wording for it). Add `Downgrade-Reason:` to the W2 `[REVIEW-PLAN]` body.

**S-08 | P2 | 1 Non-goals, 3.1, O.1 (`executor`, `fast-scout`, `mr-fast`), W11, O.5 #2 | "Mr.Fast unchanged" is contradicted.**
Problem: the goal says Mr.Fast is unchanged. Lane A edits `agents/executor.md`, `agents/fast-scout.md`, `skills/fast-scout/SKILL.md` and `skills/mr-fast/SKILL.md` (handback wording, `Build: PASS/FAIL` to exit codes, "Engineer handback", "Scout handback"). W1 also lists `executor` and `fast-scout` as header users. These are Mr.Fast agents and output formats.
Fix: remove those four files from lane A (and `agents/executor.md` from the Engineer row of the handback rules for Mr.Beads). Keep `Build: PASS/FAIL` as a command result, which also resolves S-10. If shared wording matters, change only the agents Mr.Beads spawns (`worker`, `explorer`).

**S-09 | P2 | 2.1 mechanism 4, W12 `skills/supervise`, W5, W9 | The user-run skill has no tool limit and no way to locate the Master's state.**
Problem: `skills/supervise` carries only `disable-model-invocation: true`. In a second terminal it runs with the user's full tool set; the enforcer sees no `agent_type` and no role, so it is unrestricted. "Supervisor writes only its report" is then only a prompt. The skill also reads `session.json`, `reviews.json` and facts files, but its own session id differs from the Master's, so `resolveStateDir` points at an empty directory. The launcher passes the exact directory in W9, the skill has no equivalent.
Fix: use `context: fork` with `agent: oh-my-beads:supervisor` (supported skill fields, `skills-memory.md:16`) or `allowed-tools`, so limits come from the agent file. Say how the skill finds the Master's directory: newest `sessions/*/session.json` with `active: true` under the project state root, or an argument.

**S-10 | P2 | O.5 #2, O.1 #1, O.2 #1, W11 last row | Acceptance greps cannot pass as written.**
Problem: `grep -rnE '\b(PASS|MINOR|FAIL)\b' agents skills AGENTS.md README.md .claude/CLAUDE.md scripts hooks` must hit only doctor/setup. It will also hit `skills/learner/SKILL.md:63` (`| FAIL → Do not save |`, a gate table, not owned by any lane), `scripts/post-tool-verifier.mjs:30` (`/\bFAIL\b/` test-runner detection, must stay), and `skills/mr-fast/SKILL.md:182` (see S-08). The integrator cannot satisfy O.5 #2 and O.5 #4 ("only files named in O") together.
Fix: narrow the grep to review-verdict patterns (`Verdict: (PASS|MINOR|FAIL)`, `PASS \| MINOR \| FAIL`, `On (PASS|FAIL)`, `If (PASS|FAIL)`), or list `skills/learner`, `post-tool-verifier.mjs:30`, and the Mr.Fast lines as allowed in W11's keep list.

**S-11 | P2 | 2.2, W7, W9, 11 U-list | Load-bearing hook input shapes missing from the unverified list.**
Problem: several hooks depend on fields no note confirms. (a) PreToolUse `Agent`: `tool_input.subagent_type` and `tool_input.prompt` (review-spawn gate, AP-1, W7 rows 3-6). The notes document the Agent call parameters, not the hook input. (b) W7 lists `subagent_type` values both prefixed (`oh-my-beads:reviewer`) and bare (`verifier`); normalise with `stripAgentPrefix`. (c) PostToolUse `tool_input` for `msg`, `reserve`, `Edit/Write` including `old_string`/`new_string`, and `tool_response` for the `reserve` grant. (d) `agent_id` absent on the main thread: the notes (`hooks.md:22`) quote "present when ... the hook fires inside a subagent" with the middle elided. A `--agent` main-thread session may also carry `agent_type`, which is why 4.3 should test `agent_id`, not `agent_type` (W2 mixes the two). (e) `maxTurns` and `model` from an agent file applied to a main-thread `--agent` session are subagent-doc fields.
Fix: add U11-U14 for (a), (c), (d), (e) with a one-line log-and-compare check each. Use `agent_id` absence for "main thread" everywhere. In W9 add `--max-turns 25` (S5 showed the flag is accepted) and `--model` (W9 prose mentions the override but argv omits it).

### P3

**S-12 | P3 | 3.1, W10 rows "3 test cases", "5 tests for a bead", W1 `TestcaseAuthor` | Scope beyond the goal.** `test-engineer` is referenced by no skill today, and the plan-review (B) said cut TestcaseAuthor unless a flow uses it. The spec adds spawn rows, a handback, and a mode for both. Fix: keep the dispositions in the vocabulary table, drop the W10 rows and the `MODE: testcases` flow until a bead type needs them.

**S-13 | P3 | W9, 2.2 | Child process claims not verified.** `--strict-mcp-config` is said to keep the beads MCP out of the child, but it is not shown to exclude plugin-bundled servers (the plugin's own `.mcp.json` loads beads-village). Nested `claude -p` under a Claude Code hook (env markers such as `CLAUDECODE`) is untested. A `$1` cap on opus reading a multi-MB main transcript will often end `PARTIAL`. Fix: add to U1; make the facts file the primary input and tell the brief to grep transcripts, not read them whole.

**S-14 | P3 | 4.3 | Tool-name source is a gitignored clone.** `mcp-beads-village-ref/` is in `.gitignore`; `.mcp.json` runs `npx -y beads-village`. Fix: one-time check that the published package lists `done`, `reserve`, `msg` with the same input names (`tools/list`), recorded next to U3.

**S-15 | P3 | W4/W3 `reserve` capture | The hook should not trust the call.** The server can refuse or partly grant a reservation (`tool_reserve` returns conflicts and errors). Record only granted paths from `tool_response`. `reserve` paths are free strings (files, maybe directories); say what the manifest does for a directory or a glob (suggest: hash the sorted file list of a directory, reject globs).

**S-16 | P3 | 6 detectors vs W1/W7 | A few detectors are not checkable as written.** AP-3 "same finding class" (no class field in W1 Findings). AP-5 "all criteria checked with only lint/syntax run" (no parseable field). AP-7 uses `Files` but W1 has `Candidate-Paths`. AP-1 "names the Worker" is not in the W7 regex. AP-6 "no state change" has no definition. Fix: either add the field or move the item to "Supervisor reads transcript".

**S-17 | P3 | W1, W2 | Small vocabulary overlaps.** `BLOCKED` means two things (Peer cannot proceed; Master marks the bead blocked); the hook tells them apart by sender, so say so in 4.1. A `Reviewer` in `MODE: validate` has neither `Bead:` nor `Phase-Review:`, which the Reviewer row requires. The `[APPROVE]` msg and the handback both carry counts; say which one records the seat (W2 says the msg) and let SubagentStop compare them.

**S-18 | P3 | W7 "Review spawn", "Close bypass" | Mode gate missing.** Only the done gate says "session `mr.beads` only". Add the same condition to the review-spawn, spawn-rule, close-bypass and supervisor-gate rows so Mr.Fast sessions cannot be denied.

**S-19 | P3 | `statusline` | New role not in the agent-letter map** (`scripts/statusline.mjs:210`). Optional; assign to lane C or leave as known gap.

---

## 3. Specific checks requested

### 3.1 Appendix W (wire format)

- One vocabulary: yes after S-01/S-02/S-07 fixes. Review result words `APPROVE|FINDINGS`; Master `ACCEPT|CHANGES_REQUESTED|BLOCKED`; Peer `REOPEN_REQUEST|DEPENDENCY_REQUEST|BLOCKED`; command results as exit codes. Two overloads (S-17).
- Parseable by hooks: header regex is anchored and multiline; "last matching line" removes quoting risk. `Counts: P1=<n> P2=<n> P3=<n>` is fixed-format. Message labels are the first token of `subj`; `thread` carries the bead id.
- Matches hook input: SubagentStop fields (`last_assistant_message`, `agent_transcript_path`, `stop_hook_active`, `agent_type`) match the notes (`hooks.md:85`) and the current script. PreToolUse deny output shape (`hookSpecificOutput.permissionDecision`) matches `emitDecision`. Unconfirmed shapes are in S-11.
- `reserve` uses `region`, not `region_hint`: confirmed in the server schema. `msg` parameters match the server. `done` takes `id` and `msg`: confirmed.
- State path: S-03.

### 3.2 Appendix O (ownership)

- Script check: 61 distinct paths, 0 in two lanes, all existing paths exist, 4 new files. Matches O.6.
- Integrator-only files are in O.4 only. No lane lists `AGENTS.md`, `.claude/CLAUDE.md`, `plugin.json`, `marketplace.json`, `package.json`, `README.md`.
- No lane needs another lane's file to pass its checks, with one exception to fix: A's check 6 and B's check 5 run `claude plugin validate --strict .` and plugin details. They work because agents and skills are auto-discovered (`plugin.json` has no `agents` or `skills` array, I checked). OK.
- Lane C does not read `agents/` or `skills/` in tests: true today.
- Hand-offs between lanes only through W strings: true, except the shared `[REVIEW-PLAN]` fields (S-01, S-07) which touch A (`reviewer`), B (`master`) and C (hooks) and so must be fixed in W before R3.
- Not covered by any lane but touched by the change: `skills/learner` (S-10 only), `scripts/statusline.mjs` (S-19). Everything else listed as "deliberately untouched" is consistent with my grep.

### 3.3 Claude Code claims

| Claim | Status |
|---|---|
| `agent_id`, `agent_type` in hook input inside subagents; plugin names `oh-my-beads:<role>` | Supported by notes (`hooks.md:22`). Main-thread absence: U6, fine, but use `agent_id` (S-11d). |
| SubagentStop fields and block-once with `stop_hook_active` | Supported (`hooks.md:33-35,85`). |
| PreToolUse deny via `hookSpecificOutput`; `additionalContext` on allow | Deny: supported. Allow context: U4 (honest). |
| `-p --agent oh-my-beads:<name>` resolves plugin agents | Verified by spike S6 (error lists all 12). |
| Flag set (`--permission-mode dontAsk`, `--permission-prompts none`, `--strict-mcp-config`, `--no-session-persistence`, `--max-budget-usd`, `--plugin-dir`, `--add-dir`) | Verified present in help (S2). Effects (dontAsk refuses Edit; scoped `Write(...)`; strict MCP vs plugin MCP) unverified: U9, S-13. |
| Real headless run from a hook, OAuth | Unverified, login expired (U1). Honest. |
| Hook-denied `AskUserQuestion` is retried | Unverified and missing from the U list (S-06). |
| `PreToolUse` `Agent` input shape | Unverified, missing (S-11). |
| `SendMessage` resume | Supported by notes (`agents.md:88`). Hook coverage of it: none (S-01). |
| `disallowedTools: Agent` honored for plugin agents once `subagent_type` is set | U5, plus the hook layer. |
| Write rule `Write(.oh-my-beads/history/*/supervisor-*.md)` | U9. |
| SessionEnd 1.5 s budget | In notes; spec handles it (kills PID in `session-end.mjs`) but a PID kill plus `FAILED` write inside 1.5 s should be the only work done there. |
| Gate hashing within hook timeout 3 to 5 s | Plausible; add a test with a large reserved file. |

### 3.4 Premises, hand-offs, scope, gaps

- Premises checked and true: AGENTS.md line numbers 236-237, 257-258, 286-288, 428; `.claude/CLAUDE.md:68`; `doctor/SKILL.md:54`; KNOWN_ROLES omission; matcher coverage; the keyword detector does not fire on `/oh-my-beads:supervise` (path stripping, tested locally); the headless child is guarded by `OMB_SUPERVISOR_RUN`.
- Premise wrong or shaky: "Master has no `agent_type`" (S-11d); "hook-owned state" (S-03); "at most 3 model calls per feature" (S-05).
- Items that hand work across lanes: none by file. By meaning: the `[REVIEW-PLAN]`, `Round`, `Downgrade-Reason` fields (S-01, S-07).
- Scope creep: TestcaseAuthor / test-engineer flow (S-12); Mr.Fast edits (S-08).
- Missing for the goal: execution-phase coverage by the Supervisor (S-05); a defined re-review path (S-01); concurrency control on hook state (S-04).

## 4. Order of fixes

1. S-01, S-02, S-07 (W2/W4 changes; they touch all three lanes).
2. S-03, S-04 (state location and locking; lane C and B).
3. S-05, S-06, S-09, S-11 (Supervisor runtime and unverified list).
4. S-08, S-10 (scope and acceptance checks).
5. P3 items at the integrator's convenience.

Skipped / not checked: any live Claude Code behaviour; the `skills/doctor` and `skills/setup` counts of "36 PASS hits"; the contents of `skills/validating/references/*` beyond grep; SLP upstream source (read via the spec's quotes only).

**Verdict: FINDINGS** (1 P1: S-01).
