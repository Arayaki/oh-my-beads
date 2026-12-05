# AUD-01: Unify CC session state store (project root vs sessions/<id>) and fix MODE CONFLICT / cancel split-brain

- **Ticket ID:** `AUD-01`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.1`
- **Priority:** `P0`
- **Type:** `bug`
- **Workstream:** `A — Runtime State, Stop Hook & Routing`
- **Labels:** `audit, state, routing`
- **Depends On:** `none`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Claude Code runtime hooks currently split state across two incompatible locations:
- `scripts/core/keyword-detector.mjs:570` and `scripts/core/skill-injector.mjs:329` pass `{ ccState: "project" }` to `workflowSelection()`, reading/writing `~/.oh-my-beads/projects/<hash>/session.json`, `cancel-signal.json`, and `injected-skills.json`.
- All lifecycle hooks (`scripts/core/pre-tool-enforcer.mjs:740`, `post-tool-verifier.mjs:686`, `persistent-mode.mjs:226`, `subagent-stop.mjs:525`, `session-start.mjs:248`, `session-end.mjs:83`, `pre-compact.mjs:64`) and `scripts/state-tools/state-bridge.cjs:121-153` use `sessions/<session_id>/session.json` via `scripts/state-tools/resolve-state-dir.mjs:76-89`, with no fallback to project root.

Observed breakages:
1. **Mr.Fast invisible to hooks:** `persistent-mode`, `post-tool-verifier`, `session-end`, `pre-compact`, and `subagent-stop` never see a keyword-started Mr.Fast session.
2. **Permanent `[MODE CONFLICT]` deadlocks:** `keyword-detector.mjs:467,520` checks only `currentSession?.active && currentSession.mode === "..."` with no staleness or terminal-phase check. When Mr.Beads finishes Phase 7 (`skills/master/references/phase-7-summary.md:32`), redirects Trivial → Mr.Fast (`skills/master/SKILL.md:151-157`), or cancels via `/oh-my-beads:cancel` (`skills/cancel/SKILL.md:75`), `state-bridge.cjs` updates `sessions/<id>/session.json` and leaves project-root `session.json` `active: true`, permanently blocking `mr.fast` (and vice versa).
3. **Broken keyword cancel:** `keyword-detector.mjs:320-345,414-422` clears only project-root `session.json` and writes project-root `cancel-signal.json`, leaving `sessions/<id>/session.json` active (while `skills/cancel/SKILL.md:7` has `disable-model-invocation: true`).
4. **Manual bootstrap disables all gates:** `skills/using-oh-my-beads/SKILL.md:79-94` calls `state-bridge.cjs write` without `--allow-mode` / `"mode": "mr.beads"`, leaving `session.mode === undefined` so `pre-tool-enforcer.mjs:345` disables all Mr.Beads gates.
5. **Additional store inconsistencies:** `keyword-detector.mjs:570` passes `ccDir: host.projectDir` (ignoring `data.cwd`) and uses raw `writeFileSync` (`L180,331,340,490`) instead of `writeJsonAtomic`; `session-end.mjs:119` clears `sessions/<id>/injected-skills.json` while `skill-injector.mjs:329` uses root `injected-skills.json`; `scripts/statusline.mjs:98-104` reads only root `session.json`.
6. **Same-mode overwrite breaks Mr.Fast Resume:** `scripts/core/session-start.mjs:487` tells the user to say `"mr.fast"` to resume from `<phase>`, but `keyword-detector.mjs:466-501` only checks cross-mode conflict (`mr.beads`) and unconditionally overwrites `session.json` when `"mr.fast"` is invoked on an active Mr.Fast session, wiping `current_phase`, `failure_count`, and `feature_slug`.

## Scope
### In Scope
- `scripts/core/keyword-detector.mjs` (CC state dir selection, atomic writes, `data.cwd` resolution, staleness/terminal checks on `[MODE CONFLICT]`, cancel dual cleanup)
- `scripts/core/skill-injector.mjs` (align `injected-skills.json` & `session.json` store with session dir)
- `scripts/state-tools/resolve-state-dir.mjs` (consistent CC session/root resolution helper if needed)
- `scripts/state-tools/state-bridge.cjs` (sync/clear root `session.json` when deactivating a session)
- `scripts/core/session-end.mjs` (clear `injected-skills.json` in the same store `skill-injector.mjs` uses)
- `scripts/statusline.mjs` (read `sessions/<id>/session.json` before project root)
- `skills/using-oh-my-beads/SKILL.md` (pass `--allow-mode` with `"mode": "mr.beads"`)
- `skills/cancel/SKILL.md` (sync cancel cleanup across session and project root)

### Out of Scope
- `awaiting_confirmation` Stop-hook zombie and dead flags (`AUD-02`)
- Mr.Fast Turbo/Standard skill routing (`AUD-03`)
- Keyword regex & `classifyFastIntent()` bugs (`AUD-04`)

## Locked Design Decision
When Claude Code supplies `session_id`, `keyword-detector.mjs` and `skill-injector.mjs` read/write `~/.oh-my-beads/projects/<hash>/sessions/<session_id>/` (falling back to project root ONLY when `session_id` is absent). KEEP `ccDir: host.projectDir` in `keyword-detector.mjs` (do NOT switch to `data.cwd`, preserving intentional CC shell-cwd parity). Mirror-deactivate any matching project-root `session.json` whenever `state-bridge.cjs write --active false`, `keyword-detector.mjs` cancel, or `session-end.mjs` runs. Add >2h staleness and terminal-phase (`complete|completed|failed|cancelled|canceled|fast_complete`) checks to `[MODE CONFLICT]`, preserve active same-mode state on bare `"mr.fast"`/`"omb"` resume, use `writeJsonAtomic()`, pass `--allow-mode` + `"mode": "mr.beads"` in `skills/using-oh-my-beads/SKILL.md`, and read `sessions/<id>/session.json` first in `scripts/statusline.mjs`.

## Implementation Plan
1. When CC supplies `session_id`, store `session.json`, `cancel-signal.json`, and `injected-skills.json` under `sessions/<session_id>/` in `keyword-detector.mjs` and `skill-injector.mjs`, falling back to project root only when `session_id` is absent.
2. In `state-bridge.cjs write --active false`, `keyword-detector.mjs` cancel, and `session-end.mjs`, deactivate both `sessions/<id>/session.json` and any matching project-root `session.json` so stale root files can never cause ghost `[MODE CONFLICT]`s.
3. Add staleness (>2h) and terminal-phase (`complete`, `completed`, `failed`, `cancelled`, `canceled`, `fast_complete`) checks to `[MODE CONFLICT]` in `keyword-detector.mjs:467,520`.
4. Use `data?.cwd || host.projectDir` and `writeJsonAtomic()` in `keyword-detector.mjs`.
5. Update `skills/using-oh-my-beads/SKILL.md:79-94` to pass `--allow-mode` with `"mode": "mr.beads"`.
6. Update `scripts/statusline.mjs` to check `sessions/<id>/session.json` first and fall back to root.
7. Preserve existing active same-mode session state when bare `"mr.fast"` (or `"omb"`) is invoked to resume an active non-stale session, instead of clobbering `current_phase`, `failure_count`, and `feature_slug`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **CC shell-cwd parity:** Keep `ccDir: host.projectDir` in `scripts/core/keyword-detector.mjs` (pinned by `test/pi/core-context.test.mjs:484` and `test/pi/host-exec.test.mjs:210`).
- **Atomic writes:** Always use `writeJsonAtomic(path, data, host)` instead of raw `writeFileSync`.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/pi/core-context.test.mjs` / `test/pi/fixtures/context/cc-golden.json` ONLY where a CC fixture supplies `session_id` and previously expected project-root `session.json`.
- **Must stay green:** `test/pi/core-context.test.mjs:484` (`shell cwd`), `test/pi/host-exec.test.mjs:210`, `test/e2e-fix.test.mjs` (B1 resume), `test/e-enforcer.test.mjs` (F4 `state-bridge`).

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `omb build x` with `session_id: "s1"` | Writes `sessions/s1/session.json` (`active: true, mode: "mr.beads"`); visible to `pre-tool-enforcer` & `persistent-mode` |
| Phase 7 `state-bridge.cjs write --active false --phase complete --session-id s1` → next `mr.fast fix y` | No `[MODE CONFLICT]`; project-root `session.json` is also deactivated |
| Stale `session.json` (`last_checked_at` 3h ago, `active: true, mode: "mr.beads"`) → `mr.fast fix y` | Allowed (no `[MODE CONFLICT]`) |
| Active Mr.Fast at `fast_execution` → bare `"mr.fast"` | Preserves `current_phase: "fast_execution"`, `failure_count`, `feature_slug` |
| `cancel omb` with `session_id: "s1"` | Deactivates BOTH `sessions/s1/session.json` and project-root `session.json`, writes `sessions/s1/cancel-signal.json` |

## Verify Commands
```bash
node --test test/pi/core-context.test.mjs
node test/e2e-fix.test.mjs && node test/e-enforcer.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] Starting `omb` or `mr.fast` with a CC `session_id` writes `sessions/<id>/session.json` visible to `pre-tool-enforcer`, `post-tool-verifier`, `persistent-mode`, `session-end`, and `statusline`.
- [ ] Completing Phase 7, redirecting Trivial → Mr.Fast, or running `cancel omb` / `/oh-my-beads:cancel` never leaves a ghost `[MODE CONFLICT]` on subsequent `mr.fast` or `omb` calls.
- [ ] Stale (>2h) or terminal-phase sessions do not trigger `[MODE CONFLICT]`.
- [ ] Manual `/oh-my-beads:using-oh-my-beads` sets `mode: "mr.beads"` so all Mr.Beads gates are active.
- [ ] `session-end.mjs` clears the exact `injected-skills.json` file used by `skill-injector.mjs`.
- [ ] Saying `"mr.fast"` to resume an active non-stale Mr.Fast session preserves `current_phase`, `failure_count`, and `feature_slug` instead of overwriting `session.json`.
- [ ] `npm test` and `npm run test:pi` pass with new regression tests covering the split-brain cases.

Risk: R3
Disposition: Engineer
