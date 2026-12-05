# AUD-19: Fix replacement/checkpoint/sequential Worker bare claim() hazard, [CHECKPOINT] handback & worker doc drift

- **Ticket ID:** `AUD-19`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.19`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `D — Mr.Beads Workflow & Agent Definitions Drift`
- **Labels:** `audit, mr-beads, worker`
- **Depends On:** `none`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Multiple gaps across Worker and Swarming instructions cause claim collisions, Stop-hook blocks, and conflicting verification behavior:
1. **Bare `claim()` hazard on replacement / post-checkpoint / sequential Workers:** `claim()` takes no bead ID (claims next `ready` bead). When Master spawns a fresh replacement Worker for an already-`in_progress` bead (`phase-6-review.md:51-52`, `swarming/SKILL.md:206-207`, `worker/SKILL.md:236`) or picks a specific `<bead-id>` in Sequential Mode (`phase-5-execution.md:8-14`), the Worker runs `ls(status="ready")` → `claim()` (`worker/SKILL.md:65`, `agents/worker.md:55`, `worker-spawn-template.md:60`), claiming the wrong bead or failing when none are ready.
2. **`[CHECKPOINT]` stop blocked by `subagent-stop.mjs`:** `skills/worker/SKILL.md:232-248` tells a Worker hitting ~75% context to message `[CHECKPOINT] <id>`, call `release()`, and stop **without a `HANDBACK:` block** — which `scripts/core/subagent-stop.mjs:221-228` blocks.
3. **Unloaded skill reference in `agents/worker.md:91,109`:** `agents/worker.md:109` tells Workers *"Other results: `HANDBACK: Engineer BLOCKED|REOPEN_REQUEST|DEPENDENCY_REQUEST` with the fields in the skill"*, but `worker.md` has no `skills:` preload and Master never pastes `skills/worker/SKILL.md` — so spawned Workers never see the W1 fields or W2 message subjects (`[REOPEN_REQUEST]`, `[DEPENDENCY_REQUEST]`, `[CHECKPOINT]`).
4. **Direct contradictions between `agents/worker.md` and `skills/worker/SKILL.md`:**
   - `skills/worker/SKILL.md:255` still puts `ls` in `NEVER:`, contradicting `agents/worker.md:45,54,74`, `AGENTS.md:518`, and `pre-tool-enforcer.mjs:142`.
   - `agents/worker.md:77` instructs running full builds/tests/linters, contradicting `skills/worker/SKILL.md:127-141,225,265,296` (*"Do NOT run `npm test`, `npm run build`"*).
   - `agents/worker.md:78` `NEVER:` omits `add`, `update`, `reclaim`, `batch`.
5. **Swarming & review-resume drift:**
   - `phase-6-review.md:49` & `swarming/SKILL.md:204` `CHANGES_REQUESTED` `SendMessage` omits instructing the resumed Worker to re-reserve files (Worker already ran `release()`).
   - `skills/swarming/SKILL.md` & `worker-spawn-template.md` omit the `worker-{bead-id}.md` HARD-GATE (`master/SKILL.md:238-253`); `swarming/SKILL.md:191-197` hardcodes `oh-my-beads:reviewer` without R2/R3 seats; `:232` converts conflicts to `mode="shared"` without noting Risk **R2**; `:58` vs `:61` contradict on whether `region` is required; `:84` vs `:341` contradict on polling loops (`AP-6`); `:412` and `validating/SKILL.md:238` still use `ls(status="open")` (U18 hazard).

## Scope
### In Scope
- `agents/worker.md`
- `skills/worker/SKILL.md`
- `skills/master/references/phase-5-execution.md`, `skills/master/references/phase-6-review.md`
- `skills/swarming/SKILL.md`, `skills/swarming/references/worker-spawn-template.md`
- `skills/validating/SKILL.md:238` (`ls(status="open")` → `br list --json`)

### Out of Scope
- Glob reservation hashing (`AUD-07`)
- `test-engineer` routing (`AUD-18`)

## Locked Design Decision
For replacement/checkpoint Workers on already-`in_progress` beads, pass `BEAD: <id>` and `MODE: resume` so Worker skips `claim()` and calls `show(<id>)` + `reserve()` directly (in Sequential mode, verify claimed ID or pass `MODE: resume` when already `in_progress`). Require `[CHECKPOINT] <id>` stops to end with `HANDBACK: Engineer BLOCKED` (recording checkpoint state). Inline W1 non-DONE handback fields and W2 messages into `agents/worker.md`. Remove `ls` from `NEVER:` in `skills/worker/SKILL.md:255` and align `agents/worker.md:77` to scoped changed-file checks (no project-wide `npm test`/`npm run build`). Add re-reserve instruction to `CHANGES_REQUESTED` `SendMessage`, add `worker-{bead-id}.md` + R2/R3 seat & shared-mode R2 notes to `swarming`, and replace `ls(status="open")` with `br list --json`.

## Implementation Plan
1. Define explicit replacement/resume/sequential protocol: when a bead is already `in_progress` (replacement/checkpoint), pass `BEAD: <id>` and `MODE: resume` so the Worker skips `claim()` and calls `show(<id>)` + `reserve()` directly; in Sequential mode, either claim first or verify the claimed bead matches.
2. Require `[CHECKPOINT] <id>` stops to end with `HANDBACK: Engineer BLOCKED` (recording checkpoint state) so `subagent-stop.mjs` allows the stop cleanly.
3. Inline the W1 non-DONE handback fields and W2 message formats into `agents/worker.md` so Workers do not depend on an unloaded skill.
4. Reconcile `ls` allowance (`skills/worker/SKILL.md:255`), scoped-vs-full test rule (`agents/worker.md:77`), and full `NEVER:` list (`add`, `update`, `reclaim`, `batch`).
5. Add re-reserve instruction to `CHANGES_REQUESTED` `SendMessage`, add `worker-{bead-id}.md` + R2/R3 seat & shared-mode R2 notes to `swarming`, resolve `region` and polling contradictions, and replace `ls(status="open")` with `br list --json`.

## Invariants & Guardrails
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Preserve 2.1.0 reserve path rule:** `test/npm210.test.mjs:126-131` checks that `agents/worker.md` & `skills/worker/SKILL.md` state reserve paths start at a literal directory (never `**/*.py`, `**`, `*/x`).

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/docs.test.mjs`, `test/npm210.test.mjs:126-131`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Worker hits ~75% context and sends `[CHECKPOINT] bd-1` | Ends with `HANDBACK: Engineer BLOCKED` (passes `subagent-stop.mjs`) |
| Replacement Worker spawned with `BEAD: bd-1` + `MODE: resume` | Skips `claim()`, calls `show("bd-1")` + `reserve()` directly |

## Verify Commands
```bash
node test/docs.test.mjs && node test/npm210.test.mjs
npm test
```

## Acceptance Criteria
- [ ] Replacement/checkpoint Workers have an explicit non-`claim()` resume path and `[CHECKPOINT]` ends with a valid `HANDBACK: Engineer BLOCKED`.
- [ ] `agents/worker.md` is self-contained for all W1 handback results and agrees with `skills/worker/SKILL.md` on `ls` and scoped verification.
- [ ] `CHANGES_REQUESTED` resume templates remind the Worker to re-reserve paths.
- [ ] Zero `ls(status="open")` calls remain in `swarming/SKILL.md` or `validating/SKILL.md`.
- [ ] `node test/docs.test.mjs` and `npm test` pass.

Risk: R2
Disposition: Engineer
