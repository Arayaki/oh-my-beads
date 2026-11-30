# Plan review: SLP adaptation for Mr.Beads

Reviewer: independent worker (report only). Date: 2026-11-30.
Read: AGENTS.md, `.claude/CLAUDE.md`, `agents/*.md`, `scripts/{pre-tool-enforcer,subagent-stop,subagent-tracker}.mjs`, context notes `agents.md` / `hooks.md`, SLP clone (`/tmp/rv/slp`: `src/roles/*`, `references/{anti-patterns,review-gates,monitoring}.md`, `docs/architecture.md`).
Not tested live: every Claude Code behavior below is from the Nov 2026 notes in `.oh-my-beads/context/claude-code-2026-11/`, not run on 2.1.323. Items marked (unverified) need a 5-minute live test.

## Verdict

The target model is sound. The plan is not ready for R3. Four P1 flaws: the Supervisor has no independent run mechanism, the R3 split is not disjoint, the handback wire format has no owner, and R3 breaks the plan's own frozen-candidate rule. Fix those in R2 and the rest is polish.

## Findings

### P1

**P1-1. Supervisor has no concrete runtime, and the obvious one is not independent.**
Trigger: Supervisor is "an agent file Master spawns", like the other 12.
Consequence: it is Master's child. Master picks its prompt, its inputs and when it runs. That is SLP's authority gradient #1 inside the plugin. It also cannot "relay user decisions": a subagent has no user channel. The plan never says how the user talks to it.
Evidence: Master is the main thread, `agents/master.md` is only a prompt carrier (`agents.md:185`). SLP Supervisor "inspect[s] Lead, not each Peer", "Address Lead", on a separate session (`src/roles/supervisor.md`; `docs/architecture.md` "Split control planes").
Detail in Section A.

**P1-2. R3 split is not disjoint. Lanes edit the same concern, and three docs have no owner.**
Trigger: "only Master spawns" and "handback format" are cross-cutting but sliced by file type.
Consequence: lanes diverge on wording and strings, then fail in R4.
Evidence in Section C. Examples: `.claude/CLAUDE.md` (491 lines, committed; the plan names a root `CLAUDE.md` that does not exist), `skills/using-oh-my-beads`, `skills/mr-fast`, `skills/setup`, `skills/doctor` ("Agents = 12", `doctor/SKILL.md:54`), `skills/scout`, `skills/cancel`, `scripts/config.mjs`.

**P1-3. Handback/verdict strings are parsed by hooks, and three vocabularies collide.**
Trigger: the SLP table says Reviewer returns APPROVE or FINDINGS, Master records ACCEPT/CHANGES_REQUESTED/BLOCKED. The repo uses PASS/MINOR/FAIL and `[DONE]` / `[BLOCKED]` beads messages.
Consequence: `subagent-stop.mjs` ROLE_DELIVERABLES (reviewer "PASS/MINOR/FAIL", worker `msg()`) keeps checking the old words while skills (lane B) and agent files (lane A) say the new ones. Hook (lane C) blocks every reviewer stop, or checks nothing.
Evidence: `scripts/subagent-stop.mjs:25-47,139`; `scripts/subagent-tracker.mjs:25`; `skills/swarming/references/{worker-spawn-template.md:96,message-templates.md:32-41}`; `skills/master/SKILL.md:307,345`; SLP `src/roles/peer.md` table.
Fix: one frozen wire-format appendix in the R2 spec (exact strings, exact JSON/msg subject lines, mapping old to new). All three lanes copy from it; C's tests assert it.

**P1-4. R3 repeats SLP anti-pattern #6 (moving-scope collision) and has no frozen candidate.**
Trigger: three writers in one checkout on one branch, then an integrator commits.
Consequence: `npm test` in lane C runs against half-written A/B files, so C cannot prove done. Lanes share one git index and one working tree; no review of any lane's candidate is possible until all three stop. The plan's own rule ("review bound to a frozen candidate; a write after review voids it") cannot be applied to R3 itself.
Evidence: SLP `anti-patterns.md` row 6 ("Writer paths/times, owner map and review snapshots ... Isolate/serialize and restart stale review"); `docs/architecture.md` "Unsafe parallelism: two agents sharing one checkout overwrite the same moving files".
Fix options, cheapest first: (a) one `git worktree` per lane (this is dev work on the plugin, the "no worktrees" rule is for the runtime), each lane commits to `feat/slp-workflow-{a,b,c}`, integrator merges; (b) serialize C after A+B; (c) keep shared checkout, but only the integrator commits and C is told `npm test` failures in A/B files are out of scope until R4.

### P2

**P2-1. "Only Master spawns" touches 10+ files across all three lanes, and the enforcement layer is permissive by default.**
Trigger: remove `Agent` from scout, architect, reviewer.
Consequence: Scout can spawn Explorer today (`pre-tool-enforcer.mjs` scout `msg`), architect has no `Agent` deny at all, reviewer full-review spawns 3 agents (`skills/reviewer/SKILL.md:188-209`), validating spawns 3 (`validating/SKILL.md:104,164,247`), compounding spawns 4 (`compounding/SKILL.md:94-170`). Those flows must move into Master's skill (lane B) while agents files (A) add `disallowedTools: Agent` and the enforcer table (C) adds the deny. Unknown roles are unrestricted: `detectRole` returns only names present in ROLE_RESTRICTIONS (`pre-tool-enforcer.mjs:139`), so a new `supervisor` agent is unrestricted at hook level until C adds an entry.
Evidence: `agents.md:89` (nested subagents allowed, default depth 3, "unless `Agent` is withheld"). So yes, subagents can spawn subagents today; "only Master spawns" is a rule you must enforce by withholding `Agent` in 3 agent files plus 3 hook entries.
Also: validating and compounding spawn from Master's context already (fine). Master cannot spawn 3 reviewers "inside" a Reviewer, so the full-review (Phase 6.5) fan-out becomes Master calling 3 `Agent`s directly. State this in the spec.

**P2-2. Frozen-candidate mechanism is unspecified, and OMB never commits mid-phase.**
Trigger: "review is bound to a candidate (diff/commit sha)". Workers edit the primary checkout and do not commit; swarming lets two Workers share one file with region hints.
Consequence: a file-level hash voids Worker A's review when Worker B edits another region. A sha needs a commit nobody makes.
Evidence: `post-tool-verifier.mjs` already tracks files modified (AGENTS.md "tool-tracking.json"); swarming region hints (`swarming/SKILL.md`).
Fix: candidate = hash of the bead's reserved paths/regions, recorded at review start; PostToolUse (`agent_id` is in hook input, `hooks.md` common fields) logs writes per bead; a later write to those paths by that bead's `agent_id` sets `review_voided`. `done()` hook refuses if voided. Say this explicitly in R2.

**P2-3. Gate enforcement before `done()` needs a hook on an MCP tool, and the tool name is unconfirmed.**
Trigger: "verdict recorded before beads_village done()".
Consequence: a rule in a skill is advice. The deterministic check is a PreToolUse matcher on `mcp__.*beads-village.*done`.
Evidence: `hooks.md:120` ("confirm the real tool name"); plugin-bundled prefix `mcp__plugin_oh-my-beads_beads-village__*` (AGENTS.md "Spawning and enforcement"). `canonicalToolName` already normalizes both forms (`pre-tool-enforcer.mjs:~40`), reuse it. Master is main thread, so the existing "master" role entry does not fire for it (no `agent_type`): `enforcer: "Main thread (no agent_type) → no role → unrestricted"` (`pre-tool-enforcer.mjs:238`). The done-gate must not depend on role detection.

**P2-4. No review of the R2 spec before R3.**
Trigger: R2 one worker writes the spec, R3 three writers build from it.
Consequence: any flaw in the spec (P1-2, P1-3) is built three times. The plan reviews only the final PR.
Fix: a fresh reviewer on the spec (read-only, 1 round) between R2 and R3. Cheap, and it is what SLP's own gate would require for a design owned by one writer.

**P2-5. Reviewer-selection policy replaces two existing reviews without saying so.**
Trigger: "default one Reviewer, skip only with a recorded reason".
Consequence: today every bead gets a review and Phase 6.5 runs 3 specialists. The plan does not say whether per-bead review stays, whether 6.5 becomes risk-selected, or what a "skip" does to AGENTS.md's HARD-GATE ("Review before close: `done()` only after Reviewer approves", Concurrency Rule 5). Lane B will pick one answer, lane C's hook another.
Fix: spec a table: risk level to reviewer set, and what `done()` accepts for each (including "skipped, reason X").

**P2-6. Supervisor "relays user decisions" has no channel and may fight HITL gates.**
Trigger: the 3 gates stay with Master; the Supervisor also "relays".
Consequence: two voices to the user, or a Supervisor that holds a gate hostage. SLP's own Supervisor is "Human owns product ... Lead owns technical decisions", relay verbatim only.
Fix: Supervisor never talks to the user mid-gate. It writes findings to a file Master must show at each gate (see A, option 3). Drop "relays user decisions" unless the user runs it in its own session.

**P2-7. Test churn is unowned and large.** `test/run-tests.mjs` is 5365 lines in one file, owned by lane C, but its assertions depend on A and B content (agent count, role names, skill text). Adding 1-2 agents also breaks "Agents = 12" in `skills/doctor/SKILL.md:54` and the setup skill. Assign the count and doctor strings to C or to the integrator, or avoid new agent files (see B).

### P3

- **P3-1.** Version bump and `plugin.json` description ("Scout, Architect, Worker, Reviewer") unowned; assign to integrator.
- **P3-2.** `config.mjs DEFAULT_MODELS` needs `supervisor` (and any new role) or `getModelForRole` falls back silently (`scripts/config.mjs:25-35`). Lane C.
- **P3-3.** PR "stacked on PR #1": GitHub stacks fine, but PR #1 is unmerged and still moving; pin its head sha in the R4 prompt, and rebase if it changes.
- **P3-4.** "R2/R3 prove done with report files" is weak for C. Require the lane to attach `npm test` output with the exact commit/tree hash it ran on.
- **P3-5.** `.gitnexus`/AGENTS.md rule "run impact before editing a symbol" applies to lane C (`detectRole`, ROLE_RESTRICTIONS); mention it in the lane prompt or the writer will skip it.

---

## A. How a Supervisor can run (answer to question 1)

What Claude Code gives (from the context notes):
- Subagents can spawn subagents unless `Agent` is withheld; default depth 3 (`agents.md:89`).
- A finished subagent resumes via `SendMessage` (`agents.md:88`).
- Non-`web-fetch` subagents start in background by default; with fork mode on, Claude "can't wait" in interactive terminals (`agents.md:87`). The Stop hook (`persistent-mode.cjs`) does not read `background_tasks` yet.
- `claude --bg` / `claude --agent <name> --bg` runs a separate session, but the session is moved into its own worktree before editing, unless `worktree.bgIsolation: "none"` (`agents.md:98`). It cannot see Master's uncommitted files, only what is on disk in its worktree (unverified for read-only runs).
- Agent teams: experimental, one team per session, teammates cannot spawn background subagents, "significantly more tokens"; enabling the env flag turns named subagents into teammates and breaks Peer spawning (`agents.md:104-116`, `doctor/SKILL.md:92`).
- Hooks get `transcript_path` (common input, plus `agent_transcript_path` on SubagentStop; `hooks.md:85`). State is plain files: `~/.oh-my-beads/projects/{hash}/session.json`, `tool-tracking.json`, `.beads/`.

| Mechanism | Independent of Master? | Cost | Feasible now | Verdict |
|---|---|---|---|---|
| 1. Subagent Master spawns (`oh-my-beads:supervisor`) | No. Master writes its prompt and chooses when it runs. Authority gradient. | Low (one extra read-only run per gate) | Yes | Fails the requirement. Fine only as a "second reader" of the transcript at gates. |
| 2. Hook-driven checkpoint (script at gates, round close, PreToolUse on `done`) | Yes for facts: it reads files, Master cannot edit its logic. Script checks only what is checkable (verdict present, candidate not voided, bead scope respected, stall age, retries). | Near zero | Yes: existing hooks, `stop_hook_active`, `transcript_path` | **Keep. This is the real Supervisor core.** It cannot judge ("weak evidence") but can flag. |
| 3. Hook launches headless Supervisor (`claude -p --agent oh-my-beads:supervisor`) at gate/round-close, reads transcript + state files, writes `.oh-my-beads/history/<feature>/supervisor-<n>.md`; Master must quote it at the gate | Yes: own process, own context, not Master's child. | One extra model call per gate (3 gates + round closes) | Likely (unverified: hook timeout, `-p` with plugin agents, auth in hook env). SessionStart hook limit 5 s (`hooks.md:105`), so launch async/detached, never inline. | **Recommended with 2.** |
| 4. User-invoked skill (`/oh-my-beads:supervise`) in a second terminal | Yes, fully | One call when the user wants it | Yes, trivially | Cheap escape hatch; also where "relay user decisions" is real, because the user is there. |
| 5. `claude --bg` Supervisor session polling | Yes | Continuous, high; worktree isolation hides uncommitted state | Possible, awkward | Reject: polling debt = SLP anti-pattern #10. |
| 6. Agent teams, Supervisor as teammate | Partly (own session, but team lead is Master) | High, experimental, flag breaks Peers | No (`agents.md:104-116`) | Reject now. |

Recommendation (the owner decides): mechanisms 2 + 3, with 4 as a manual fallback. The `agents/supervisor.md` file is the prompt/tools carrier for 3 and 4, with tools `Read, Grep, Glob, Bash(read-only), beads show/ls/graph/inbox`, and no Write except its own report file.
Master's duty: show the newest supervisor report at each HITL gate and respond to P1 items; the hook blocks Gate approval if a P1 report exists unanswered (Stop `decision` or PreToolUse on `AskUserQuestion`; unverified exact trigger).
Resulting rule for "only Master spawns": Supervisor is not spawned by Master at all, so it does not violate it. Say so in the spec.

## B. Agent file mapping (answer to question 2)

- Dispositions are per-assignment (SLP `peer.md`: "Disposition, scope, phase, authority and handback control work; a role title grants no writes"). Agent files carry `tools`, `model`, `effort`. Keep all 12; do not merge on this change.
  - Engineer = worker, executor. Both write code. `executor` is Mr.Fast only; `agents.md` P3-D already suggests merging it into `worker` later. Out of scope here.
  - Reviewer = reviewer, code-reviewer, security-reviewer, verifier. Different models (sonnet / opus / sonnet / sonnet) and different tools: map is right. But `verifier` runs commands to check, closer to SLP's TestEngineer (executes checks on a pinned candidate). Put `verifier` under "TestEngineer-readonly" or leave under Reviewer and note it runs checks. Small point.
  - Scout = scout, fast-scout, explorer: right. But `scout` writes CONTEXT.md and asks the user questions; SLP Scout is read-only with "sources, facts, inferences, unknowns". The hook-checked deliverable (`history/*/CONTEXT.md`) is OMB-specific; keep it.
  - TestEngineer = test-engineer: right (test-file-only write scope matches `fileRestriction`).
  - Architect = architect: right; in OMB it also decomposes into beads via Master (`add` via Master), keep.
- TestcaseAuthor: **no new agent file.** It is a disposition (requirement-linked cases, no code). Run it as `architect` or `test-engineer` with a Write limit to `plans/` or the test folder. A new file costs: description tokens every session (`agents.md` P3-D), a ROLE_RESTRICTIONS entry, a DEFAULT_MODELS entry, a doctor count change, tests. No existing flow needs it, so cut it unless a bead type actually uses it.
- Supervisor: **yes, one new file** `agents/supervisor.md`, if mechanism 3 or 4 is used (`--agent` needs a file). Mandatory companions: ROLE_RESTRICTIONS entry (deny Write/Edit except its report path, deny `Agent`, deny beads mutations), `DEFAULT_MODELS.supervisor` (suggest opus, high effort, small `maxTurns`), doctor/setup count 12 to 13, tests.
- Caution from the notes: with `subagent_type` unset today, agent-file frontmatter is not applied to any spawn (`agents.md:38-43`, P1-A). The PR #1 branch fixes this. Make sure the SLP branch is stacked on that fix, or all disposition tool limits are paper.

## C. R3 file ownership (answer to question 3)

Not disjoint in meaning. Concrete collisions and orphans:

| Item | Problem | Proposed owner |
|---|---|---|
| `AGENTS.md` (B) | Has the agent table (A's content), hook list and directory tree (C's content). B writes it before A and C settle. | Integrator R4, from the three lane reports |
| `.claude/CLAUDE.md` (not root; 491 lines, lists agents, skills, hook tables, test count) | Unowned; plan names a nonexistent root `CLAUDE.md`. | Integrator R4 |
| `skills/using-oh-my-beads/SKILL.md` (registry, `:131`) | Unowned | B |
| `skills/mr-fast/SKILL.md` | Uses executor/fast-scout; "Peer" wording and handback format apply | A (peer skills) |
| `skills/scout/SKILL.md`, `skills/prompt-leverage`, `skills/cancel` | Plan lists only `scout` in A (named "scout") but not `cancel` (must cancel the Supervisor run) | A: scout. B: cancel |
| `skills/setup`, `skills/doctor` | Hard-coded counts (12 agents, 10 hooks) | C (with tests) |
| `skills/reviewer` (B) vs `agents/reviewer.md` (A) | Same role, two lanes. The reviewer skill defines the verdict words that the A agent file repeats. | One lane. Move `skills/reviewer` to A, or both reviewer files to B and have A own only the others |
| `skills/validating`, `skills/compounding`, `skills/swarming` (B) | They spawn agents (P2-1). | B, but spec lists the exact new spawn rule |
| `scripts/config.mjs`, `scripts/keyword-detector.mjs` (skill-name list) | `config.mjs` model table not named in lane C's list ("scripts/*" does cover it; fine) | C |
| `plugin.json` description/version, `README*` | Unowned | Integrator R4 |
| Handback format text (the strings hooks parse) | Spread over A (agent files), B (swarming templates, master) and C (`subagent-stop.mjs`, tests) | One R2 appendix, copied verbatim by all lanes (P1-3) |
| `test/run-tests.mjs` | One 5365-line file; only C edits it, but it asserts A/B text. | C, last in time |

Also: lane A holds "Peer skills (worker, scout, fast-scout, architect, debugging)" while the Reviewer skill (a Peer skill) sits in B. Split by role, not by "peer vs orchestration".
Order matters even if files are disjoint: spec (R2) -> A and B in parallel -> C reads A/B outputs -> integrator. Running C truly in parallel only works if the R2 spec freezes every string C asserts.

## D. SLP ideas that cost more than they give in a Claude Code plugin (answer to question 4)

Cut:
1. **The full 20-pattern anti-pattern catalog as Supervisor input.** SLP itself calls them "hypotheses, not validated detectors" and says "Peer assignments receive relevant guards, not this whole catalog" (`anti-patterns.md` header). Ship 6-8 that a hook or a transcript read can check: self-acceptance (#7), test-shaped proof (#8), moving-scope collision (#6), polling/loop debt (#10), overengineering (#9), authority-gradient in briefs (#1), parachute patches (#3), ceremony capture (#11). Leave the rest.
2. **Monitoring/heartbeat/wake/receipts machinery** (`monitoring.md`, 7 KB): it exists because Paseo has no event bridge ("No background lifecycle runner", "Record the coverage gap"). Claude Code has Stop/SubagentStop/PostToolUse hooks and `transcript_path`. Keep one rule: "Master must not idle past N minutes with open beads"; the Stop hook already does the nearest thing.
3. **Governance / causal notebook / policy evolution** (`governance.md`, 5 KB): OMB already has compounding + learnings + `<remember>`. Do not add a second memory.
4. **Report-records `slp-record` JSON** (`report-records.md`): needs a validator CLI that does not exist here. Plain-text handback fields are enough; hook can grep a few labels.
5. **Provider routing, Jev routing, peer pool presets, desk tools `slp_*`**: already dropped. Do not recreate under other names (the "desk round" in `review-gates.md` is a tool protocol; beads_village `msg` + a verdict file is the replacement).
6. **Per-repo `.oh-my-beads/protocol.md`** overlaps `AGENTS.md`, `.claude/CLAUDE.md`, project-memory directives and `priority-context.md` (500 chars). Keep only if it holds something none of those can: review-selection thresholds for this repo. Otherwise it is a fourth place to put rules. Make it optional, 1 page, read by Master at Phase 0.
7. **TestcaseAuthor** as a new agent (see B).
8. **Three-verdict vocabularies.** Do not keep PASS/MINOR/FAIL, APPROVE/FINDINGS and ACCEPT/CHANGES_REQUESTED/BLOCKED all live. Pick: Reviewer returns APPROVE | FINDINGS(P1..P3) (maps: P1 = FAIL, P2/P3 = MINOR); Master records ACCEPT | CHANGES_REQUESTED | BLOCKED. Delete PASS/MINOR/FAIL everywhere in one pass (P1-3).

Keep (cheap, high value): disposition handback table, REOPEN/DEPENDENCY/BLOCKED returns (use `msg` subjects), frozen candidate + void-on-write (via PostToolUse hook), Master-recorded verdict before `done()` (PreToolUse hook), independent Reviewer (not the writer), risk-based review selection with a recorded reason, only-Master-spawns.

## E. Smaller observations

- R4 "fresh reviewer reviews the PR head; fixes go to the integrator": good, matches SLP "Reviewer stays independent of writer and accepting owner". Make the integrator not the same session that wrote lane C.
- Supervisor reports are claims, not acceptance (SLP `supervisor.md`: "Contact grants no write, verdict, integration or acceptance"). Hook should enforce: supervisor role denied `done`, `claim`, `reserve`, `add`.
- Background-by-default and fork mode (`agents.md:87`) already threaten Master's synchronous steps. The SLP change adds more Master-spawned Peers (Scout/Architect no longer spawn Explorers), so Master's turn count and waiting rise. Run the P2-C live test from the PR #1 notes first.
- No part of the plan says what happens on `cancel omb` for a running Supervisor session (mechanism 3/5). Add to `skills/cancel` and `session-end.mjs`.

## Unverified, needs a live test before R3 writes code

1. `claude -p --agent oh-my-beads:supervisor` from a hook: plugin agent resolution, timeout, auth.
2. Exact name of the beads-village `done` tool for the PreToolUse matcher (`hooks.md:120`).
3. A `claude --bg` session's view of uncommitted files (only if mechanism 5 is considered).
4. Whether withholding `Agent` in `scout.md`/`architect.md`/`reviewer.md` frontmatter is honored for plugin agents once `subagent_type` is used (`agents.md:185` open item 2).
