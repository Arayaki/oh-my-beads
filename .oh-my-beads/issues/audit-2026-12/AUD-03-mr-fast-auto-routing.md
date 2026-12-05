# AUD-03: Fix broken Mr.Fast automatic routing for Turbo and Standard tiers

- **Ticket ID:** `AUD-03`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.3`
- **Priority:** `P0`
- **Type:** `bug`
- **Workstream:** `A — Runtime State, Stop Hook & Routing`
- **Labels:** `audit, mr-fast, routing`
- **Depends On:** `AUD-01`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Automatic keyword routing for Mr.Fast (`scripts/core/keyword-detector.mjs:504-513`) is broken for **both** execution tiers:
1. **Turbo tier broken:** `keyword-detector.mjs:507,510` emits `Skill: oh-my-beads:executor`, which **does not exist** (`agents/executor.md` is a subagent definition only; there is no `skills/executor/SKILL.md`). The `Skill` tool call fails immediately.
2. **Standard tier dead-ends:** `keyword-detector.mjs:507,510` routes directly to `Skill: oh-my-beads:fast-scout`, bypassing `skills/mr-fast/SKILL.md`. `skills/fast-scout/SKILL.md:15,27-29,97` is strictly read-only, forbids `Edit` and `Agent`, never calls `beads_village__init`, never spawns `oh-my-beads:executor`, never transitions `current_phase`, and never deactivates `session.json`. Worse, invoking `fast-scout` as a Skill on the main thread leaves `agent_type` empty and bypasses `ROLE_RESTRICTIONS["fast-scout"]`.
3. **Orchestrator skill drift:** `skills/mr-fast/SKILL.md:21-22` claims it is no longer the automatic entry point; `:257` instructs raw `Write` to session files instead of `state-bridge.cjs`; on second Executor failure (`L94,L170`), it sets `current_phase: "failed"` without setting `active: false`.
4. **Session lifecycle gaps for Mr.Fast:** `scripts/core/session-start.mjs:359` suppresses `OMB-STATE: session_id=<id>` for `mr.fast` (so `mr-fast`/`cancel` cannot discover `<id>`), `:488` advertises an unimplemented `"mr.fast restart"` command, and `scripts/core/session-end.mjs:46` omits `fast_scout` from `CRITICAL_PHASES`.

## Scope
### In Scope
- `scripts/core/keyword-detector.mjs:500-514` (route Turbo and Standard through `oh-my-beads:mr-fast`)
- `skills/mr-fast/SKILL.md` (restore as unified automatic entry point for `Intent: turbo|standard`, use `state-bridge.cjs`, set `active: false` on completion and on failure)
- `scripts/core/session-start.mjs:359,488` (emit `OMB-STATE` for active Mr.Fast sessions; fix `"mr.fast restart"` message or wire it)
- `scripts/core/session-end.mjs:45-47` (align `CRITICAL_PHASES` with Mr.Fast resume policy)

### Out of Scope
- `fast-scout.md` / `executor.md` internal prompt contradictions & `BRIEF.md` cleanup (`AUD-05`)
- `classifyFastIntent()` / `isInformational()` regex bugs (`AUD-04`)

## Locked Design Decision
Route BOTH Mr.Fast Turbo and Standard in `scripts/core/keyword-detector.mjs:507` to `Skill: oh-my-beads:mr-fast` with `Intent: turbo|standard` (never non-existent `oh-my-beads:executor` or read-only `oh-my-beads:fast-scout`). Update `skills/mr-fast/SKILL.md` as the unified orchestrator using `state-bridge.cjs write --session-id <id>` (transitioning phase immediately to clear `awaiting_confirmation`, and setting `--active false` on both `fast_complete` and second-failure `failed`). Emit `OMB-STATE: session_id=<id> dir=<S>` in `session-start.mjs:359` for active Mr.Fast sessions. **Replace** unimplemented `"mr.fast restart"` in `session-start.mjs:488` with `"cancel mrfast"` (do NOT invent a new restart keyword). Add `fast_scout` to `CRITICAL_PHASES` in `session-end.mjs:46`.

## Implementation Plan
1. Change `keyword-detector.mjs:507` so both `turbo` and `standard` route to `Skill: oh-my-beads:mr-fast` with `Intent: ${intent}` passed clearly in the prompt.
2. Update `skills/mr-fast/SKILL.md` to accept `Intent: turbo|standard` (defaulting to `standard` on manual `/oh-my-beads:mr-fast`), use `state-bridge.cjs write --session-id <id>` for phase transitions, and pass `--active false` on both `fast_complete` and second-failure `failed` exit paths.
3. Emit `OMB-STATE: session_id=<id> dir=<S>` in `session-start.mjs` when an active `mr.fast` session exists, and replace the unimplemented `"mr.fast restart"` prompt (`L488`) with `"cancel mrfast"` (or implement `mr.fast restart` cleanly).
4. Align `session-end.mjs` `CRITICAL_PHASES` and `session-start.mjs` resume messaging for `fast_scout`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **CC golden fixture sync:** Updating `keyword-detector.mjs:507` and `session-start.mjs:488` intentionally changes bytes pinned in `test/pi/fixtures/context/cc-golden.json:12,18,202` — update those exact fixture lines in the same bead.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/run-tests.mjs:723` (`oh-my-beads:fast-scout` → `oh-my-beads:mr-fast`), `test/pi/fixtures/context/cc-golden.json:12,18,202`.
- **Must stay green:** `test/e2e-fix.test.mjs:129-134` (B1 Mr.Fast restore policy), `test/e-enforcer.test.mjs:40-44`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `mr.fast remove console.log in auth.ts:42` | Routes to `Skill: oh-my-beads:mr-fast` with `Intent: turbo` |
| `mr.fast fix the login validation bug` | Routes to `Skill: oh-my-beads:mr-fast` with `Intent: standard` |
| SessionStart with active `mr.fast` session | Emits `OMB-STATE: session_id=<id> dir=<S>` and lists `cancel mrfast` (no `mr.fast restart`) |
| SessionEnd during `fast_scout` | Preserves `active: true` (`fast_scout` in `CRITICAL_PHASES`) |

## Verify Commands
```bash
node --test test/pi/core-context.test.mjs
node test/run-tests.mjs && node test/e2e-fix.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `mr.fast` Turbo prompts emit `Skill: oh-my-beads:mr-fast` with `Intent: turbo` (never non-existent `oh-my-beads:executor`).
- [ ] `mr.fast` Standard prompts emit `Skill: oh-my-beads:mr-fast` with `Intent: standard`, which spawns `oh-my-beads:fast-scout` followed by `oh-my-beads:executor` and closes `session.json` via `state-bridge.cjs`.
- [ ] Second Executor failure sets `active: false` and `current_phase: "failed"` via `state-bridge.cjs`.
- [ ] No unimplemented `"mr.fast restart"` command is advertised without working handling.
- [ ] `npm test` and `npm run test:pi` pass with updated routing tests.

Risk: R2
Disposition: Engineer
