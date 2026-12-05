# AUD-05: Reconcile fast-scout and executor agent/skill contracts, BRIEF.md lifecycle & beads-village 2.1.0 rules

- **Ticket ID:** `AUD-05`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.5`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `A — Runtime State, Stop Hook & Routing`
- **Labels:** `audit, mr-fast, agents`
- **Depends On:** `AUD-03`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Because `test/docs.test.mjs:65` froze Mr.Fast files, `fast-scout` and `executor` accumulated multiple internal contradictions and missed plugin-wide `beads-village@2.1.0` fixes:
1. **`agents/fast-scout.md` 3-way contradiction:** `:3` says *"returns inline summary"*, `:36,55,61` mandate *"You MUST write a BRIEF.md file to the working directory"*, and `:94` (`Failure_Modes_To_Avoid`) says *"- Writing files (you are read-only)"*. Also `:15-16` falsely claims full Scout does a 10-question dialogue (cap is 8).
2. **`AskUserQuestion` inside subagent:** `agents/fast-scout.md:38,56` and `skills/fast-scout/SKILL.md:47,96` instruct calling `AskUserQuestion` inside the `fast-scout` subagent, where Claude Code strips `AskUserQuestion`.
3. **`BRIEF.md` lifecycle & verification gap:** Written to project root, not listed in `.gitignore`, never removed by `skills/mr-fast/SKILL.md:246-250` (`C3. Cleanup`), and never checked by `scripts/core/subagent-stop.mjs:121-128` (only checks `hasFinalMessage`).
4. **`agents/executor.md` internal conflicts & duplication:** `<Task_Classification>` (`:29-32`) defines 2 tiers while `<Model_Routing>` (`:96-101`) defines 3 tiers (including Opus for Complex, contradicting Mr.Fast rejecting Complex and `skills/mr-fast/SKILL.md:86` hardcoding `sonnet`). `<Post_Execution_Learning>` (`:116-153`) duplicates `skills/mr-fast/SKILL.md:186-245` (`C2`), causing competing writes to the same learning/skill files.
5. **`beads-village@2.1.0` gaps:** `skills/mr-fast/SKILL.md:80-170` and `agents/executor.md:72` omit the plugin-bundled prefix `mcp__plugin_oh-my-beads_beads-village__*`, omit the 2.x literal-directory reserve rule (no `**/*.py`, `**`, `*/x`), omit `release()` on failure/retry (`L93-94,L169-170`), and Turbo skips `init()` while still mentioning `reserve()`.
6. **Missing tracker entry:** `scripts/core/subagent-tracker.mjs:33-44` omits `"executor"` from `ROLE_DESCRIPTIONS`, logging `Expected: unknown`.

## Scope
### In Scope
- `agents/fast-scout.md`, `skills/fast-scout/SKILL.md`
- `agents/executor.md`, `skills/mr-fast/SKILL.md`
- `.gitignore` (if `BRIEF.md` remains at root, or move `BRIEF.md` under `.oh-my-beads/handoffs/`)
- `scripts/core/subagent-tracker.mjs:33-44` (add `executor` description)
- `scripts/core/subagent-stop.mjs:121-128` (verify `BRIEF.md` deliverable for `fast-scout`)

### Out of Scope
- `keyword-detector.mjs` Mr.Fast routing (`AUD-03`)
- `ROLE_RESTRICTIONS["fast-scout"]` `fileRestriction` / `MultiEdit` / `MASTER_ONLY` hardening (`AUD-11`)

## Locked Design Decision
Keep `BRIEF.md` at `<cwd>/BRIEF.md` (preserving `test/run-tests.mjs:808-810`), add `BRIEF.md` to `.gitignore`, delete `BRIEF.md` in `skills/mr-fast/SKILL.md` C3 cleanup, and verify `BRIEF.md` exists in `subagent-stop.mjs` `EXPECTATIONS["fast-scout"]`. Remove subagent `AskUserQuestion` from `agents/fast-scout.md` and `skills/fast-scout/SKILL.md` (return clarifying questions in text to top-level `mr-fast`). Remove `<Post_Execution_Learning>` from `agents/executor.md` (single owner: `skills/mr-fast/SKILL.md`). Add `beads-village@2.1.0` prefix/literal-directory/failure-`release()` rules. Add `executor` to `ROLE_DESCRIPTIONS` in `subagent-tracker.mjs:33-44`. **Remove `FROZEN` exclusion in `test/docs.test.mjs:65`** after ensuring all 4 Mr.Fast files conform to `${CLAUDE_SKILL_DIR}` and zero relative `skills/` paths.

## Implementation Plan
1. Update `fast-scout` (`agents/fast-scout.md` + `skills/fast-scout/SKILL.md`) to return clarifying questions in text for the top-level Mr.Fast orchestrator to ask (no subagent `AskUserQuestion`), remove the read-only/inline contradiction, and specify a single canonical `BRIEF.md` path cleaned up in `mr-fast/SKILL.md` C3 (and ignored in `.gitignore` if root).
2. Add `BRIEF.md` existence verification to `EXPECTATIONS["fast-scout"]` in `subagent-stop.mjs`.
3. Remove duplicate mini-compounding from `agents/executor.md` (keep single owner in `skills/mr-fast/SKILL.md`), align model routing with `config.mjs`, document both `mcp__plugin_oh-my-beads_beads-village__*` and `mcp__beads-village__*`, add the 2.1.0 literal-directory reserve rule, and require `release()` on error/retry paths.
4. Add `executor` to `ROLE_DESCRIPTIONS` in `subagent-tracker.mjs`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **`BRIEF.md` location:** Keep at `<cwd>/BRIEF.md` so `test/run-tests.mjs:808-810` (`fast-scout Write /project/BRIEF.md`) remains valid.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/docs.test.mjs:65` (remove `FROZEN` skip for Mr.Fast files), `test/run-tests.mjs:2393` (ensure `BRIEF.md` exists in the `fast-scout` stop-hook positive test fixture).
- **Must stay green:** `test/run-tests.mjs:808-810,2409-2433,5079`, `test/docs.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `fast-scout` stops without creating `<cwd>/BRIEF.md` | Blocked by `subagent-stop.mjs` |
| `executor` starts in `subagent-tracker.mjs` | Records concrete `Expected:` description (not `unknown`) |

## Verify Commands
```bash
node test/docs.test.mjs && node test/run-tests.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `agents/fast-scout.md` has zero internal contradictions and does not instruct calling `AskUserQuestion` inside a subagent.
- [ ] `BRIEF.md` is verified by `subagent-stop.mjs` and cleaned up at the end of Mr.Fast execution.
- [ ] Mini-compounding has one single owner (no duplicate writes between `mr-fast` and `executor`).
- [ ] `beads-village@2.1.0` prefix, literal-directory reserve rule, and failure-path `release()` are documented in `mr-fast` and `executor`.
- [ ] `subagent-tracker.mjs` reports a concrete description for `executor` instead of `unknown`.
- [ ] `npm test` passes.

Risk: R1
Disposition: Engineer
