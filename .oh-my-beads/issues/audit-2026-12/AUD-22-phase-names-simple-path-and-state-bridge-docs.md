# AUD-22: Canonicalize Mr.Beads phase names, add Simple-path fallbacks & fix state-bridge / cancel doc races

- **Ticket ID:** `AUD-22`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.22`
- **Priority:** `P2`
- **Type:** `bug`
- **Workstream:** `D — Mr.Beads Workflow & Agent Definitions Drift`
- **Labels:** `audit, mr-beads, workflow`
- **Depends On:** `AUD-01`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Phase names, Simple-path handling, and state-mutation examples have drifted across Mr.Beads skills:
1. **Non-canonical / skipped phases:**
   - `skills/validating/SKILL.md:347` emits `phase_4_validated`; `skills/swarming/SKILL.md:284` emits `phase_5_complete` (neither is in `PHASE_CONTINUATIONS` in `persistent-mode.mjs:68-87` or `advanced.md:18-23`).
   - `skills/master/SKILL.md:194,208,228,293-294` never transitions `phase_1_exploration`, `gate_*_pending`, or `phase_6_5_full_review` (`session-end.mjs:46` depends on `phase_6_5_full_review` as a `CRITICAL_PHASE`).
   - `skills/using-oh-my-beads/SKILL.md:81` sets `phase_1_exploration`, then `phase-0-memory.md:45` moves backward to `bootstrap`; `using-oh-my-beads/SKILL.md:156-158` has stale pre-7-phase registry numbers; `phase-6-review.md:98` says `(increment phase counter)` without naming a `session.json` key; `validating/SKILL.md:33,199,361-364` mixes internal Phases 0–5 with Master Phases 0–7.
2. **Simple path breaks downstream contracts (`skills/master/SKILL.md:159-165`, `phase-2-planning.md:20-22`):** Skips Phase 0 (missing `.oh-my-beads/protocol.md` `risk_floor` & learnings) and Phase 1 (no `CONTEXT.md`), breaking `plan-revision.md:12-20`, `skills/architect/SKILL.md:28` (`<Do_Not_Use_When>`), `plan-checker-prompt.md` (Dimension 2 requires Story Map), `reviewer/SKILL.md:94,200`, and `compounding/SKILL.md:69`.
3. **Unhandled gate branches & risk-table drift:** Gate 1 `Revise` (`phase-1-requirements.md:62`) and Gate 2 `Start over` (`phase-2-planning.md:27`) lack defined protocols; `reviewer/SKILL.md:73`, `swarming/SKILL.md:188,309,349`, and `approach-template.md:121-122` omit the 20-char `Reason` rule / `review.skipMaxFiles` cap / R0 container / R2 shared-mode rules.
4. **Raw `session.json` JSON blocks & cancel lock race:** `validating/SKILL.md:344-354,390-397`, `swarming/SKILL.md:112-119,281-289`, `compounding/SKILL.md:389-397`, `master/SKILL.md:157`, and `plan-revision.md:10,30` show raw JSON mutations without `state-bridge.cjs write --session-id <id>`. `skills/cancel/SKILL.md:65` writes `supervisor.json` via `fs.writeFileSync` without `supervisor.lock` (racing `supervisor-launch.mjs:80-90`) and `:83` asks the model to edit `subagent-tracking.json` without a Bash command. `validating/SKILL.md` and `compounding/SKILL.md` still carry stale subagent framing ("from Master's spawn prompt").
5. **`omb` bypasses `using-oh-my-beads` pre-flight (`scripts/core/keyword-detector.mjs:533` vs `skills/master/SKILL.md:25`):** `keyword-detector.mjs:533` routes `omb` directly to `Skill: oh-my-beads:master`, skipping `using-oh-my-beads`'s `status()` pre-flight and directory creation, while `skills/master/SKILL.md:25` still states *"Never invoked directly by users (always via bootstrap)"*.

## Scope
### In Scope
- `skills/master/SKILL.md`, `skills/master/references/{phase-0-memory,phase-1-requirements,phase-2-planning,phase-6-review,plan-revision}.md`
- `skills/using-oh-my-beads/SKILL.md`, `skills/validating/SKILL.md`, `skills/validating/references/{plan-checker-prompt,handoff-template}.md`
- `skills/swarming/SKILL.md`, `skills/architect/references/approach-template.md`, `skills/cancel/SKILL.md`

### Out of Scope
- `compounding` pruning/flywheel (`AUD-23`), `handoffs/` code (`AUD-21`)

## Locked Design Decision
Replace `phase_4_validated` / `phase_5_complete` with canonical phases (`phase_4_validation`, `phase_6_5_full_review`, etc.) and define `current_phase_number` in `phase-6-review.md:98`. On the Simple path, keep `.oh-my-beads/protocol.md` check and write a 5-line minimal inline `CONTEXT.md` so downstream skills work without brittle special-case branches. Move minimal `status()` pre-flight into `skills/master/references/phase-0-memory.md` and update `skills/master/SKILL.md:25` to reflect direct `keyword-detector` routing (keeping `master/SKILL.md <= 380` lines!). Define Gate 1 `Revise` / Gate 2 `Start over` steps, sync R0/R2 rules, replace raw `session.json` doc snippets with `state-bridge.cjs write --session-id <id>`, and use locked `supervisor-launch.mjs` kill + Bash update in `skills/cancel/SKILL.md:65,83`.

## Implementation Plan
1. Replace `phase_4_validated` / `phase_5_complete` with canonical phases (`phase_4_validation` → `gate_3_pending` → `phase_5_execution` → `phase_6_review` → `phase_6_5_full_review` → `phase_7_summary`), fix `using-oh-my-beads` initial phase & registry table, and name `current_phase_number` in `phase-6-review.md:98`.
2. On the Simple path, keep `.oh-my-beads/protocol.md` check and add explicit Simple-path fallback notes in `plan-revision.md`, `architect`, `plan-checker-prompt.md`, and `reviewer` (or generate a minimal 5-line inline `CONTEXT.md`).
3. Define Gate 1 `Revise` and Gate 2 `Start over` steps and sync R0/R2 rules across `reviewer`, `swarming`, and `approach-template.md`.
4. Replace raw `session.json` edit snippets with `state-bridge.cjs write --session-id <id>`, update `cancel/SKILL.md:65,83` to use locked `supervisor-launch.mjs` kill / Bash update, and remove stale subagent framing from `validating` & `compounding`.
5. Move minimal `status()` / directory bootstrap check into Phase 0 of `skills/master` (or clarify the exact boundary between `keyword-detector` → `master` and manual `/oh-my-beads:using-oh-my-beads`) and update `skills/master/SKILL.md:25`.

## Invariants & Guardrails
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Cancel force cleanup rule:** Preserve `cleanup(days=30)` (never bare `cleanup()`) in `skills/cancel/SKILL.md` (`test/npm210.test.mjs:120`).

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/docs.test.mjs` (12/12), `test/npm210.test.mjs:120`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Grep `skills/` for `phase_4_validated` or `phase_5_complete` | Zero matches |
| `skills/master/SKILL.md` line count | `<= 380` lines, all 9 HARD-GATE needles preserved |

## Verify Commands
```bash
node test/docs.test.mjs && node test/npm210.test.mjs
npm test
```

## Acceptance Criteria
- [ ] Zero non-canonical phase names (`phase_4_validated`, `phase_5_complete`) remain in `skills/`.
- [ ] Master transitions explicitly to `phase_6_5_full_review` before Phase 6.5.
- [ ] Simple path has documented compatibility with `architect`, `validating`, `reviewer`, and `compounding`.
- [ ] All `session.json` updates in skills use `state-bridge.cjs write --session-id <id>`, and `cancel/SKILL.md` does not write `supervisor.json` unlocked.
- [ ] `skills/master/SKILL.md:25` and Phase 0 accurately reflect direct `keyword-detector` → `master` routing with `status()` pre-flight.
- [ ] `node test/docs.test.mjs` passes (`master/SKILL.md` <= 380 lines, all HARD-GATE lines intact).

Risk: R1
Disposition: Engineer
