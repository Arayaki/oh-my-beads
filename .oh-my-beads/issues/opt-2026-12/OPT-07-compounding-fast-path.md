# OPT-07: Compounding Fast-Path (4 Analysts → 1 Consolidated Analyst / 0 on Clean Runs)

- **Ticket ID:** `OPT-07`
- **Bead ID:** `ohmybeads-opt-2026-12-omb-flow-uu8.7`
- **Priority:** `P2`
- **Type:** `feature`
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 7)
- **Labels:** `optimization, mr-beads, compounding`
- **Depends On:** `AUD-23`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Phase 7 (`skills/compounding/SKILL.md:87-180`) unconditionally spawns 4 parallel `oh-my-beads:explorer` (`model="sonnet"`) analysts even for small or completely clean sessions, multiplying cold-start context duplication by 4×.

## Scope
### In Scope
- modify: `skills/compounding/SKILL.md` (replace 4-analyst Phase 2 with Clean Fast Wrap-Up / 1 Consolidated Analyst)
- modify: `skills/master/references/phase-7-summary.md` (align Phase 7 instructions)
- modify: `skills/master/SKILL.md:103` (update Spawn Table row text: `1 consolidated compounding analyst` — 0 net lines added)

### Out of Scope
- `AUD-23` pruning order (`critical-patterns.md` after Phase 4), `debug-notes.md` + `learnings-candidate` ingestion, and `sessions/{session_id}/` path fix

## Locked Design Decision
Replace Phase 7's 4-analyst fan-out with a 2-tier fast-path while keeping both `<HARD-GATE>` blocks intact (learnings ALWAYS written):
1. **Clean Fast Wrap-Up (0 analyst subagents):** When the session had `0` P1 findings, `0` Worker `CHANGES_REQUESTED` retries, `0` debug notes, and `<= 3` beads, Master writes `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` (noting clean run + key decisions) and `WRAP-UP.md` directly — zero subagent spawns.
2. **Consolidated Single Analyst (1 subagent):** When the session had `>= 1` P1 finding, retry, debug note, or `> 3` beads, Master spawns **1** `oh-my-beads:explorer` (`model="sonnet"`, `MODE: analysis`) covering all 4 sections (Patterns, Decisions, Failures, Exit Audit) in one structured `HANDBACK: Scout DONE` pass (optional 2-analyst split only if `>= 3` phases AND `>= 10` beads).

## Implementation Plan
1. Update `skills/compounding/SKILL.md` Phase 2 to implement the Clean Fast Wrap-Up (0 spawns) vs 1 Consolidated Analyst (1 spawn) rule.
2. Update `skills/master/references/phase-7-summary.md` to reference the 2-tier compounding rule.
3. Update `skills/master/SKILL.md:103` Spawn Table row (`1 consolidated compounding analyst`, 0 net lines).

## Invariants & Guardrails
- **Preserve HARD-GATEs:** Both `<HARD-GATE>` blocks in `skills/compounding/SKILL.md:46-63` MUST remain intact (learnings file is always written; 3-gate skill promotion unchanged).
- **Docs lint (`test/docs.test.mjs`):** `skills/master/SKILL.md <= 380` lines; no relative `skills/<name>/...` paths.

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/docs.test.mjs` (12/12).

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Clean 2-bead session (0 P1s, 0 retries, 0 debug notes) | 0 analyst spawns; Master writes `YYYYMMDD-<slug>.md` + `WRAP-UP.md` directly |
| 5-bead session with 1 P1 finding | 1 consolidated `explorer` (`sonnet`, `MODE: analysis`) covers all 4 categories |
| `node test/docs.test.mjs` | `12/12 PASSED` |

## Verify Commands
```bash
node test/docs.test.mjs
npm test
```

## Acceptance Criteria
- [ ] Clean sessions (`<= 3` beads, 0 P1s/retries/debug notes) complete Phase 7 with 0 analyst spawns while still writing the learnings file.
- [ ] Non-trivial sessions run 1 consolidated `explorer` (`sonnet`) analyst instead of 4 separate spawns.
- [ ] `skills/master/SKILL.md:103` updated with `<= 380` total lines and `node test/docs.test.mjs` passes `12/12`.

Risk: R1
Disposition: Engineer
