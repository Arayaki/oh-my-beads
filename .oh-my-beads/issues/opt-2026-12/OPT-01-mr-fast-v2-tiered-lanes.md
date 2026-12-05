# OPT-01: Mr.Fast v2 — Tiered Fast Lanes (Turbo / Standard / CC-only Conditional Light Verify)

- **Ticket ID:** `OPT-01`
- **Bead ID:** `ohmybeads-opt-2026-12-omb-flow-uu8.1`
- **Priority:** `P1`
- **Type:** `feature`
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 1)
- **Labels:** `optimization, mr-fast`
- **Depends On:** `AUD-01`, `AUD-03`, `AUD-04`, `AUD-05`, `AUD-11`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Even after `AUD-01..05` and `AUD-11` restore Mr.Fast routing, contracts, and role restrictions, Mr.Fast still hardcodes `sonnet` for trivial 1-file fixes, writes a temporary `BRIEF.md` file to the repo root, and has no conditional verification when a fix retries or touches high-risk paths.

## Scope
### In Scope
- modify: `skills/mr-fast/SKILL.md`
- modify: `agents/fast-scout.md`, `skills/fast-scout/SKILL.md`
- modify: `agents/executor.md`
- modify: `scripts/core/subagent-stop.mjs` (verify structured inline brief or `Root cause:` in `last_assistant_message` for `fast-scout`)
- modify: `scripts/core/pre-tool-enforcer.mjs` (`ROLE_RESTRICTIONS["fast-scout"]` adds `"Write"` to `deny` and removes `fileRestriction`)

### Out of Scope
- `pi/extension/toolmap.ts:267-271` C3 Exact sets (`spawnableRoles("mr.fast") = ["fast-scout", "executor"]` — tracked under `ohmybeads-0lz`)
- Keyword routing regexes (`AUD-04`) and session store split-brain (`AUD-01`)

## Locked Design Decision
1. **Turbo Lane (1 file):** Spawn 1 `oh-my-beads:executor` (`haiku` for `<10`-line trivial typo/rename/comment; `sonnet` low effort for scoped 1-file logic fix), zero `beads_village` init, zero `BRIEF.md`, run the single narrowest verify command.
2. **Standard Lane (2–4 files):** Spawn `oh-my-beads:fast-scout` (`haiku`, strictly read-only) returning a **structured inline brief** (`## Brief` / `## Analysis` or `Root cause:`) in its final message — no `BRIEF.md` disk write (supersedes `AUD-05`'s `BRIEF.md` file check in `subagent-stop.mjs` and makes `fast-scout` strictly read-only in `pre-tool-enforcer.mjs`). Pass the inline brief to `oh-my-beads:executor` (`sonnet`), reserving locks via `beads_village` only when concurrent sessions/locks exist.
3. **Conditional Light Verify (CC-only):** After `executor` succeeds in Standard Lane on Claude Code, spawn 1 `oh-my-beads:verifier` (`sonnet`) ONLY when (a) `executor` failed once and succeeded on retry, OR (b) modified paths match high-risk patterns (`auth|security|hook|migration|config|crypto|permission`). Explicitly CC-only to preserve `pi/extension/toolmap.ts:267-271` C3 Exact sets.
4. **Complex Escalation:** `>5` files or architectural change → suggest `omb <request>` without mutating active session state.

## Implementation Plan
1. Update `skills/mr-fast/SKILL.md` with Turbo (`haiku`/`sonnet`), Standard (inline brief `fast-scout` → `executor` → CC-only Conditional Light Verify), and clean Complex escalation.
2. Update `agents/fast-scout.md` and `skills/fast-scout/SKILL.md` to strictly read-only inline brief output (remove `BRIEF.md` write instructions; add `Write` to `disallowedTools`).
3. Update `agents/executor.md` to accept inline brief input and `haiku` trivial / `sonnet` scoped tiering.
4. In `scripts/core/pre-tool-enforcer.mjs`, add `"Write"` to `ROLE_RESTRICTIONS["fast-scout"].deny` and remove its `fileRestriction`.
5. In `scripts/core/subagent-stop.mjs`, check `EXPECTATIONS["fast-scout"]` for non-empty `last_assistant_message` matching `/##\s*(?:Brief|Analysis)|Root cause:/i` (no `BRIEF.md` file check).

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Never read `process.env`, `Date.now()`, `process.cwd()`, or `os.homedir()` directly — always use `host.*`.
- **Docs lint (`test/docs.test.mjs`):** No relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` if referencing skill files.
- **Pi C3 Exact sets:** Do NOT modify `pi/extension/toolmap.ts:267-271`.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/run-tests.mjs:808-810` (`fast-scout` `Write BRIEF.md` → denied as strictly read-only), `test/run-tests.mjs:2393` (`fast-scout` stop-hook asserts structured inline brief / `Root cause:`).
- **Must stay green:** `test/guard.test.mjs:1231` (`stop("fast-scout", "Root cause: x")`), `test/e-enforcer.test.mjs:40-44`, `test/f-fence.test.mjs:95`, `test/docs.test.mjs`, `test/pi/toolmap.test.mjs:297-302`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `fast-scout` calls `Write` on `BRIEF.md` | Denied by `ROLE_RESTRICTIONS["fast-scout"]` |
| `fast-scout` stops with `"Root cause: x"` or `"## Brief\n..."` | Allowed by `subagent-stop.mjs` (`test/guard.test.mjs:1231` green) |
| `fast-scout` stops with empty message or no brief/root-cause | Blocked by `subagent-stop.mjs` |
| Standard `executor` modifies `src/auth/jwt.ts` or succeeds on retry #2 (CC) | Mr.Fast spawns 1 `verifier` (`sonnet`) |
| Standard `executor` modifies `src/utils/format.ts` on first try | Completes without `verifier` spawn |

## Verify Commands
```bash
node test/docs.test.mjs && node test/guard.test.mjs && node test/run-tests.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `fast-scout` is strictly read-only (`Write` denied in hook + frontmatter) and returns a structured inline brief (no `BRIEF.md` written to repo root).
- [ ] Turbo Lane uses `haiku` for trivial `<10`-line fixes and `sonnet` for scoped 1-file edits with zero `beads_village` init.
- [ ] Standard Lane triggers CC-only Conditional Light Verify (`verifier`) only on retry or high-risk file edits, leaving `pi/extension/toolmap.ts:267-271` untouched.
- [ ] `test/guard.test.mjs:1231`, `test/docs.test.mjs`, `npm test`, and `npm run test:pi` pass.

Risk: R2
Disposition: Engineer
