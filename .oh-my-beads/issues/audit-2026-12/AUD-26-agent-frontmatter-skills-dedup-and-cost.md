# AUD-26: Optimize agent frontmatter (skills preload/dedup, /tasks colors, model/effort tuning & MCP prefix consistency)

- **Ticket ID:** `AUD-26`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.26`
- **Priority:** `P3`
- **Type:** `task`
- **Workstream:** `F — P3 Architecture, Cost & Hygiene Cleanup`
- **Labels:** `audit, agents, optimization`
- **Depends On:** `none`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Cross-agent audit of all 13 `agents/*.md` files surfaced four systemic maintenance, cost, and UX issues:
1. **Prompt duplication & bloat (~1,606 lines / 69.5 KB across 13 files):** Zero agents use `skills:` preloading or `tools:` allowlists. Instructions are duplicated across `agents/*.md` and companion `skills/*/SKILL.md` (causing chronic drift):
   - `agents/reviewer.md` (211 lines, 9.1 KB — largest agent file) packs 3 unrelated modes (`validate`, `review`, `learnings`) into every per-bead review spawn.
   - `agents/executor.md` contains 5 nested `<Why_This_Matters>` blocks (`:20,34,47,62,147`) inside a quick-fix agent.
   - `agents/fast-scout.md:62` includes unverified claim `"benchmark-proven: 2.4x faster"`.
2. **`/tasks` UI color collisions across 13 agents:** `red` (`supervisor` + `security-reviewer`), `orange` (`reviewer` + `code-reviewer`), `green` (`worker` + `executor`), `cyan` (`scout` + `fast-scout`), `pink` (`explorer` + `test-engineer`).
3. **Model/effort/budget tuning gaps:**
   - `agents/scout.md` runs `opus` + `effort: high` for mechanical Synthesis formatting (up to 4 `opus/high` spawns per feature).
   - `agents/explorer.md` sets `effort: low` in frontmatter, which persists even when Phase 4 spikes (`skills/validating/SKILL.md:168`) and Phase 7 compounding analysts (`skills/compounding/SKILL.md:40,98-174`) override `model="sonnet"`.
   - `agents/supervisor.md` runs `opus` + `effort: high` (`maxTurns: 25`) under a default `$1` cap (`scripts/config.mjs:48`) every `[ROUND-CLOSE]`.
4. **Minor convention inconsistencies:** `agents/master.md` and `agents/worker.md` name only bare `mcp__beads-village__*` (unlike reviewer agents which document both `mcp__plugin_oh-my-beads_beads-village__*` and `mcp__beads-village__*`); `skills/master/SKILL.md:108` and `skills/compounding/SKILL.md:342` mention passing `SKILL-TEMPLATE:` to "whoever writes the file", yet Master writes promoted skill files itself (`compounding/SKILL.md:41,412`).

## Scope
### In Scope
- `agents/*.md` (frontmatter `skills:`/`tools:` evaluation, trimming bloat, distinct `/tasks` colors, MCP prefix notation)
- `skills/master/SKILL.md:108`, `skills/compounding/SKILL.md:342` (`SKILL-TEMPLATE:` cleanup)
- `scripts/config.mjs:48` (evaluate Supervisor budget/model defaults)

### Out of Scope
- Functional bugs and SLP enforcement fixes tracked in `AUD-01`..`AUD-25`.

## Locked Design Decision
Trim duplicated prose in `agents/reviewer.md`, `agents/executor.md`, and `agents/fast-scout.md:62` while keeping agent prompts self-contained (do NOT rely on `skills:` frontmatter preload unless verified in Claude Code plugin runtime). Assign distinct `/tasks` colors across concurrent Mr.Beads agents (`master`, `worker`, `reviewer`, `verifier`, `security-reviewer`, `code-reviewer`, `supervisor`). Standardize MCP prefix wording across `agents/master.md` and `agents/worker.md`. Remove unused `SKILL-TEMPLATE:` handoff in `skills/master/SKILL.md:108` & `skills/compounding/SKILL.md:342` AND update `test/docs.test.mjs:88` in the same bead.

## Implementation Plan
1. Evaluate `skills:` preloading (where Claude Code supports it for plugin agents) or trim duplicated prose in `agents/reviewer.md`, `agents/executor.md`, and `agents/fast-scout.md` while keeping agent prompts self-contained for all required handback rules.
2. Assign distinct or clearly paired `/tasks` colors so concurrent agents in a Mr.Beads round (`master`, `worker`, `reviewer`, `verifier`, `security-reviewer`, `code-reviewer`, `supervisor`) are visually distinguishable.
3. Document or tune model/effort choices for `scout` Synthesis, `explorer` (`sonnet` overrides), and `supervisor` budget.
4. Standardize MCP prefix wording across `agents/master.md` and `agents/worker.md`, and remove the unused `SKILL-TEMPLATE:` handoff line.

## Invariants & Guardrails
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **`test/docs.test.mjs:88` coupling:** Removing `SKILL-TEMPLATE:` from `skills/master/SKILL.md:108` MUST be paired with removing `["SKILL-TEMPLATE", ...]` from `test/docs.test.mjs:88` in the same commit.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/docs.test.mjs:88` (remove `SKILL-TEMPLATE` assertion when removing the unused handoff).
- **Must stay green:** `test/docs.test.mjs`, `test/npm210.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Color map of `master`, `worker`, `reviewer`, `verifier`, `security-reviewer`, `code-reviewer`, `supervisor` | Zero duplicate colors among concurrent Mr.Beads agents |

## Verify Commands
```bash
node test/docs.test.mjs && node test/npm210.test.mjs
npm test
```

## Acceptance Criteria
- [ ] Concurrent Mr.Beads agents (`master`, `worker`, `reviewer`, `verifier`, `security-reviewer`, `code-reviewer`, `supervisor`) have unambiguous `/tasks` colors.
- [ ] Redundant `<Why_This_Matters>` bloat in `executor.md` and unverified benchmark claim in `fast-scout.md:62` are cleaned up.
- [ ] Unused `SKILL-TEMPLATE:` handoff is removed and MCP tool prefix wording is consistent across agents.
- [ ] `node test/docs.test.mjs` and `npm test` pass.

Risk: R1
Disposition: Engineer
