# Lane A report: agents and Peer skills

Branch `feat/slp-a`, worktree `/home/nhatsang/Working/Code/OhMyBeads-slp-a`, based on `feat/slp-workflow` @ 2679fa7.
HEAD: `dc7f31b06a8453435837b9bdbc283d7cc843d81c`. Working tree clean at check time.
`git write-tree` at check time: `dac14f4f720155e3f1ea43f7a8c70e1ede801bc5`.
No push. All commits by `Arayaki <nhatsang.dev@gmail.com>`, no `Co-authored-by` trailer (0 matches).

## Commits (7, oldest first)

| sha | subject |
|---|---|
| 79b3bab | feat(agents): add supervisor agent, align master with SLP Lead role |
| 133acd6 | feat(worker): Engineer handback, W2 subjects, bead: reservation reason, candidate pause |
| a73fef6 | feat(scout): Scout handback, Explorer findings arrive in prompt, Agent denied |
| bf398b5 | feat(architect): Architect handback, no Agent/add, research via Master, Risk and Disposition per bead, TestcaseAuthor mode |
| 70c140c | feat(debugging): Master invokes after FINDINGS or BLOCKED, W2 subjects, to=all |
| e043783 | feat(agents): Reviewer and TestEngineer handbacks, APPROVE/FINDINGS with P1-P3, verifier lists commands with exit codes |
| dc7f31b | feat(reviewer): APPROVE/FINDINGS seats spawned by Master, risk-based seat selection, handback block, Master creates review beads |

## Files vs O.1 (20 changed = 19 existing + 1 new; no file outside O.1 touched)

| File | Status |
|---|---|
| `agents/supervisor.md` (new) | done. Frontmatter per W12 (`maxTurns: 25`, `disallowedTools: Edit, MultiEdit, Agent, AskUserQuestion`); W5 report format verbatim; no verdicts. |
| `agents/master.md` | done. Only Master spawns; records ACCEPT/CHANGES_REQUESTED/BLOCKED; never spawns the Supervisor; "8 phases" fixed to 7 (3 places). No subject strings repeated. |
| `agents/worker.md` | done. Engineer handback, `reason="bead:<id>"`, `[DONE] <id>`, no writes after `[DONE]`. |
| `agents/scout.md` | done. `Agent` in `disallowedTools`; "can spawn Explorers" removed; Scout handback. |
| `agents/explorer.md` | done. Scout handback block. |
| `agents/architect.md` | done. `Agent` in `disallowedTools`; `DEPENDENCY_REQUEST` for research; `Risk:`/`Disposition:`; TestcaseAuthor mode; no `add()`. |
| `agents/reviewer.md` | done (rewritten). `Agent` in `disallowedTools`; modes `review`, `validate`, `learnings`; no `add()`; PASS/MINOR/FAIL removed. |
| `agents/code-reviewer.md`, `agents/security-reviewer.md` | done. P1-P3 and `APPROVE`/`FINDINGS` replace CRITICAL..LOW and APPROVE/REQUEST_CHANGES/BLOCK, SECURE/CONCERNS/BLOCK. Reviewer handback. |
| `agents/verifier.md` | done. Reviewer handback; `Commands` with `<cmd> => exit <n>`; `Build: PASS\|FAIL` removed. |
| `agents/test-engineer.md` | done. TestEngineer handback. |
| `skills/worker/SKILL.md` | done. Steps 2, 6, checkpoint use W2 subjects, W1 block, `reason="bead:<id>"`, `to="all"`. |
| `skills/scout/SKILL.md` | done. `## Explorer Findings` in the prompt; no `Agent`; Scout handback; Tool_Usage updated. |
| `skills/architect/SKILL.md` | done. Research via Master; no `Agent`; `Risk`/`Disposition`; Architect and TestcaseAuthor handbacks; bead proposals instead of `add()`. |
| `skills/architect/references/approach-template.md`, `phase-contract-template.md` | done. `Strongest-Counterargument`, `Reversal-Conditions`, `Risk:`, `Disposition:` lines. |
| `skills/debugging/SKILL.md` | done. Master invokes after FINDINGS or BLOCKED; hand-off table updated; messages use W2 subjects and `to="all"`. |
| `skills/reviewer/SKILL.md` | done (rewritten). 4.1 verdicts, 4.4 seat table, "full-review spawns" flow deleted, per-bead HARD-GATE is "Risk of R1 or higher", batch verification moved to the `verifier` seat. |
| `skills/reviewer/references/review-agent-prompts.md`, `review-bead-template.md` | done. Specialist prompts are seat instructions Master spawns; findings go in the handback; Master creates beads. |

## Checks (run in the worktree at HEAD dc7f31b, tree dac14f4)

1. VERDICT-GREP, lane directories only. Command:
   `grep -rnE '\b(PASS|MINOR|FAIL)\b' agents skills/worker skills/scout skills/architect skills/debugging skills/reviewer | grep -vE '^(skills/(doctor|setup|learner|mr-fast|fast-scout)/|agents/(executor|fast-scout)\.md:|scripts/post-tool-verifier\.mjs:)'`
   Output: nothing.
2. `for f in agents/*.md; do grep -q 'HANDBACK: ' "$f" || echo "$f"; done` printed:
   `agents/executor.md`, `agents/fast-scout.md`, `agents/master.md`, `agents/supervisor.md` (the four allowed).
3. `grep -lE '^disallowedTools:.*\bAgent\b' agents/scout.md agents/architect.md agents/reviewer.md agents/supervisor.md` printed 4 files: scout, architect, reviewer, supervisor.
4. `grep -nE 'Agent\(' skills/scout/SKILL.md skills/architect/SKILL.md skills/reviewer/SKILL.md` printed nothing.
5. W label and field check: `/home/nhatsang/Working/Code/OhMyBeads/.oh-my-beads/history/slp-adaptation/lane-a-check5.py` (extracts `[LABEL] <...>` subjects and `Key:` fields from the 20 changed files and diffs them against Appendix W). Last lines of output: `files checked: 20` / `RESULT OK`. Scope of the script: subjects, keys inside `HANDBACK:` blocks, keys in `msg(body=...)`, and inline backticked `` `Key:` `` tokens. Ordinary prose headings and the W5 report keys are only covered through the W key set.
6. `claude-ocp --plugin-dir . plugin details oh-my-beads` shows `Agents (13)  architect, code-reviewer, executor, explorer, fast-scout, master, reviewer, scout, security-reviewer, test-engineer, verifier, worker, supervisor`.
7. `claude-ocp plugin validate --strict .` output ends `✔ Validation passed` (one warning, ICON_MISSING, pre-existing and not part of the result).
8. `npm test` output ends `TOTAL: 388  |  PASSED: 388  |  FAILED: 0`. Same count as before the lane.

## Skipped or not checked

- No hook, script, `hooks.json`, test or Mr.Fast file touched. Hook behavior (done gate, spawn gate, `subagent-stop` handback check) was not exercised; only W7 strings are referenced.
- The check-5 script is my own reading of "a short script"; it does not parse prose.
- No live spawn of any agent. The 13-agent count and `--strict` validation are static checks.
- The `reviewer`, `architect` frontmatter does not list `mcp__beads-village__add`/`assign`: names depend on the server registration, so that stays in the lane C role table (W7).

## Spec gaps and judgment calls (for the integrator)

1. **Self-routing loop vs candidate pause.** O.1 says the Worker pauses writes after `[DONE]`. The old `agents/worker.md` and `skills/worker` told the Worker to loop and claim the next ready bead. A write after `[DONE]` voids a frozen candidate (4.2 step 4). I removed the loop: the Worker stops after `[DONE]` and Master resumes or spawns it. `skills/swarming` (lane B) and `swarming/references/worker-spawn-template.md` still describe a self-routing pool; Lane B or the integrator must reconcile.
2. **No W2 subject for phase-level seats.** `[APPROVE]`/`[FINDINGS]` are keyed to a bead id. Phase seats (`PHASE-REVIEW`, `MODE: validate`) return the handback only. The old `[BATCH VERIFY]`, `[FULL REVIEW]`, `[REVIEW]` subjects are gone because they are not in W2.
3. **Bead proposal format is not in W.** The Architect no longer calls `add()` (O.1/W7) and "returns" beads (section 5). I defined a free-form `Proposal <n>` block (title, desc ending in `Risk:`/`Disposition:`, typ, pri, tags, deps by proposal number) in `skills/architect/SKILL.md`. Lane B's Master skill must read that format. It is not hook-parsed.
4. **`is_final_phase` renamed.** W1 uses `Is-Final-Phase`. I changed it in `skills/architect/SKILL.md` and `phase-contract-template.md`. The Master skill (lane B) must read `Is-Final-Phase` from the handback.
5. **Debugging skill subjects.** Its old free-text subjects ("Fix applied", "Decision violation found", "Hard blocker", "Blocked: waiting on") are not W2 labels. I mapped them to `[CHECKPOINT]`, `[REOPEN_REQUEST]`, `[BLOCKED]`, `[DEPENDENCY_REQUEST]` on the bead thread with `to="all"`. When Master runs the skill it never edits code: the fix goes to a Worker. This is my reading of "Master invokes after FINDINGS or BLOCKED".
6. **Artifact verification owner.** The old Phase 3 (EXISTS/SUBSTANTIVE/WIRED) had no seat after the "full-review spawns" flow was removed. I assigned it to the Code+Architecture seat (`code-reviewer`). Master may do it too.
7. **Seat message field `Seat:`** uses the agent role (`reviewer`, `verifier`, `security-reviewer`), as W2 says `<agent role>`.
8. `agents/master.md` Final_Checklist now says verify closure with `br list` or `.beads/issues.jsonl` (U18). The Master skill itself is lane B.
