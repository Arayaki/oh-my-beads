# OPT-02: Mr.Beads Lite — First-Class 1-Gate Path for 1–3 Bead / 2–5 File Tasks

- **Ticket ID:** `OPT-02`
- **Bead ID:** `ohmybeads-opt-2026-12-omb-flow-uu8.2`
- **Priority:** `P1`
- **Type:** `feature`
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 2)
- **Labels:** `optimization, mr-beads, workflow`
- **Depends On:** `AUD-01`, `AUD-22`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Tasks touching 2–5 files with clear requirements currently pay the full 7-phase / 3-gate / ~22–28 subagent tax of Mr.Beads Complex because the Simple compressed path is underspecified.

## Scope
### In Scope
- create: `skills/master/references/lite-path.md`
- modify: `skills/master/SKILL.md` (line `143` Intent Classification row + lines `159–166` pointer to `${CLAUDE_SKILL_DIR}/references/lite-path.md` — net `<= 0` lines added, staying `<= 365/380`)
- modify: `agents/architect.md`, `skills/architect/SKILL.md` (add `MODE: lite` combined mini-plan + 1–3 execution-ready bead proposals contract)
- modify: `scripts/core/subagent-stop.mjs` (recognize `MODE: lite` in `draftPlan` so Architect is not blocked for missing `plan.md` before `GATE 1`)

### Out of Scope
- Mr.Beads Full Phase 1–4 optimizations (`OPT-03`)
- Conditional Phase 6.5 specialist skip mechanics (`OPT-04`)

## Locked Design Decision
Implement **Mr.Beads Lite** in `skills/master/references/lite-path.md` for `simple` intent (`2–5` files, `1–3` beads, clear requirements):
1. **Phase 0 (Lite):** Read `.oh-my-beads/protocol.md` + `critical-patterns.md`; run `state-bridge.cjs write --phase phase_2_planning --feature <slug> --session-id <id> --data '{"intent":"simple","lite":true,"slp":true}'`.
2. **Single Combined Draft Spawn (No Pre-Approval Persistence):** Spawn `oh-my-beads:architect` ONCE (`model="sonnet"`, `MODE: lite`, `DISPOSITION: Architect`) returning draft 5-line `CONTEXT.md`, draft mini-plan, and 1–3 execution-ready bead proposals in its final message (no `plan.md` write and no `add()` before approval!). If Architect detects real ambiguity, it returns `HANDBACK: Architect REOPEN_REQUEST` and Master upgrades to Mr.Beads Full.
3. **Single HITL Gate (`GATE 1`) → Persist & Init After Approval:** Present draft mini-plan + bead proposals + execution mode (`Sequential` vs `Parallel`) in ONE `AskUserQuestion` (`GATE 1` header). ONLY AFTER approval: Master writes `CONTEXT.md` & `plan.md`, calls `mcp__beads-village__init(team="oh-my-beads", leader=true)` + `add()` verbatim for each bead + `graph()`, and advances phase.
4. **Full SLP Execution & Review:** Workers implement → per-bead `[REVIEW-PLAN]` → seat(s) per `Risk: R0–R3` → Master `[ACCEPT]` → `done(id, msg="ACCEPT <candidate>")` → 1× Batch Verifier → `[ROUND-REVIEW]` (`Seats: none`, `Mode: skipped-r0-r1` if all R0/R1, else Phase 6.5) → `[ROUND-CLOSE]` → fast wrap-up (`OPT-07`).

## Implementation Plan
1. Create `skills/master/references/lite-path.md` specifying all 6 steps above with exact `state-bridge.cjs` and `beads_village` calls.
2. Update `skills/master/SKILL.md:143` (`Simple` row: `2–5 files, 1–3 beads`) and replace lines `159–166` with a concise pointer to `${CLAUDE_SKILL_DIR}/references/lite-path.md` (net `<= 0` lines).
3. Add `MODE: lite` to `agents/architect.md` and `skills/architect/SKILL.md`.
4. Add `"lite"` to `draftPlan` mode check in `scripts/core/subagent-stop.mjs:419-423` (so `MODE: lite` does not require `plan.md` on disk before `GATE 1`).

## Invariants & Guardrails
- **Host purity (`scripts/core/subagent-stop.mjs`):** Never read `process.env`, `Date.now()`, `process.cwd()`, or `os.homedir()` directly.
- **Docs lint (`test/docs.test.mjs`):** `skills/master/SKILL.md` MUST stay `<= 380` lines; `lite-path.md` MUST be named via `${CLAUDE_SKILL_DIR}/references/lite-path.md` (`test/docs.test.mjs:35-46`); preserve all 9 `<HARD-GATE>` needles.
- **No pre-approval persistence (B7):** Never write `plan.md` or call `add()` before `GATE 1` approval (`test/e2e-fix.test.mjs:309`).

## Impacted Tests & Fixtures
- **Update intentionally:** None (add new unit test in `test/e2e-fix.test.mjs` verifying `architect` `MODE: lite` does not require `plan.md`).
- **Must stay green:** `test/docs.test.mjs` (12/12), `test/e2e-fix.test.mjs` (B7), `test/pi/core-handback.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `architect` spawned with `MODE: lite` stops without writing `plan.md` | Allowed by `subagent-stop.mjs` (Master persists after `GATE 1`) |
| `node test/docs.test.mjs` after adding `skills/master/references/lite-path.md` | `12/12 PASSED` (`lite-path.md` referenced, `master/SKILL.md <= 380` lines) |
| Lite session Phase 0 `state-bridge.cjs write` | Sets `--feature <slug>` and `"slp": true` so `resolveSlug()` never returns `"unknown"` |

## Verify Commands
```bash
node test/docs.test.mjs && node test/e2e-fix.test.mjs && node --test test/pi/core-handback.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `skills/master/references/lite-path.md` defines the full 1-Gate Mr.Beads Lite flow with post-`GATE 1` persistence and full SLP `done()` enforcement.
- [ ] `skills/master/SKILL.md` line `143` and lines `159–166` reference `${CLAUDE_SKILL_DIR}/references/lite-path.md` with total lines `<= 380`.
- [ ] `subagent-stop.mjs` recognizes `MODE: lite` for `architect` without demanding `plan.md`.
- [ ] `node test/docs.test.mjs`, `node test/e2e-fix.test.mjs`, `npm test`, and `npm run test:pi` pass.

Risk: R2
Disposition: Engineer
