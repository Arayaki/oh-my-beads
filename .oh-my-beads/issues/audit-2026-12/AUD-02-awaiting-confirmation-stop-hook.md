# AUD-02: Clear awaiting_confirmation zombie and fix dead Stop-hook flags in persistent-mode.mjs

- **Ticket ID:** `AUD-02`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.2`
- **Priority:** `P0`
- **Type:** `bug`
- **Workstream:** `A — Runtime State, Stop Hook & Routing`
- **Labels:** `audit, hooks, persistent-mode`
- **Depends On:** `AUD-01`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
The autonomy Stop hook (`scripts/core/persistent-mode.mjs`) is silently bypassed for every keyword-started session and contains dead/mismatched flags:
1. **`awaiting_confirmation: true` zombie:** `scripts/core/keyword-detector.mjs:175` initializes every Mr.Beads and Mr.Fast session with `awaiting_confirmation: true`. `scripts/state-tools/state-bridge.cjs:126-148` copies it forward on writes. Grep across the entire repository confirms **zero** places ever set `awaiting_confirmation: false`. `scripts/core/persistent-mode.mjs:295` unconditionally returns `allow("awaiting_confirmation", phase, count)`, neutering the Stop hook for the entire session.
2. **Dead `bv_server_down` flag:** `scripts/core/post-tool-use-failure.mjs:7,126-135` writes `session.bv_server_down = true` with the comment *"so persistent-mode allows stops"*, but `persistent-mode.mjs` never reads `bv_server_down`.
3. **Dead `cancel_requested` flag:** `scripts/core/persistent-mode.mjs:283` checks `state.cancel_requested`, which nothing in the codebase ever sets.
4. **Misleading `blockReason()` text:** `scripts/core/persistent-mode.mjs:209-212` tells the model `set session.json active=false or say "cancel omb"` even in Mr.Fast mode, without naming `state-bridge.cjs` (direct `Write` to `session.json` is denied by `STATE-OWNER`).

## Scope
### In Scope
- `scripts/core/keyword-detector.mjs:166-185` (`writeSessionState`)
- `scripts/core/persistent-mode.mjs:202-213,280-296` (`blockReason`, `stopDecision`)
- `scripts/state-tools/state-bridge.cjs:134-153` (`cmdWrite`)
- `scripts/core/post-tool-use-failure.mjs:126-135` (coordinate `bv_server_down` lifecycle)

### Out of Scope
- Session directory unification (`AUD-01`)
- Checkpoint handoff legacy path text at `persistent-mode.mjs:183` (`AUD-21`)

## Locked Design Decision
**KEEP** `awaiting_confirmation: true` on initial `keyword-detector.mjs` bootstrap write (preserving all 5 existing unit tests!). Automatically clear `existing.awaiting_confirmation = false` in `scripts/state-tools/state-bridge.cjs` `cmdWrite()` whenever `args.phase` is provided and `args.phase !== "bootstrap" && args.phase !== "fast_bootstrap"` (unless `--data` explicitly sets `awaiting_confirmation: true`). In `scripts/core/persistent-mode.mjs:stopDecision()`, honor `if (state.bv_server_down) return allow("bv_server_down", phase, count)` (and clear `bv_server_down: false` in `post-tool-verifier.mjs` on next successful beads tool call). Set `cancel_requested: true` in `keyword-detector.mjs` cancel handler. Make `blockReason()` mode-aware (`cancel mrfast` vs `cancel omb`) and name `state-bridge.cjs write --active false`.

## Implementation Plan
1. Remove `awaiting_confirmation: true` from auto-routed `writeSessionState()` in `keyword-detector.mjs` (or automatically clear `awaiting_confirmation: false` in `state-bridge.cjs write` whenever `phase` advances past `bootstrap` / `fast_bootstrap`).
2. Honor `if (state.bv_server_down) return allow("bv_server_down", phase, count)` in `persistent-mode.mjs` (and clear `bv_server_down` when a beads tool succeeds, or document its recovery).
3. Either remove dead `state.cancel_requested` or set it in `keyword-detector.mjs` cancel handler for clarity.
4. Update `blockReason()` in `persistent-mode.mjs:209-212` to use mode-aware cancel hint (`cancel mrfast` for `mr.fast`, `cancel omb` for `mr.beads`) and instruct deactivating via `state-bridge.cjs write --active false`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Preserve bootstrap contract:** Do NOT remove `awaiting_confirmation: true` from `keyword-detector.mjs:175` — 5 tests across 4 files assert it at bootstrap.
- **No direct `session.json` write advice:** `blockReason()` must instruct `state-bridge.cjs write --active false`, never raw file edits.

## Impacted Tests & Fixtures
- **Update intentionally:** Any `blockReason()` string assertion in `test/run-tests.mjs` or `test/pi/core-stop.test.mjs` if exact wording changed.
- **Must stay green:** `test/run-tests.mjs:111,245-251,2061-2065,4732-4745,5040`, `test/e2e-fix.test.mjs:31,57`, `test/f-fence.test.mjs:687`, `test/pi/core-stop.test.mjs:190`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `keyword-detector` bootstrap → `state-bridge.cjs write --phase phase_1_exploration --session-id s1` | `sessions/s1/session.json` has `awaiting_confirmation: false`; `persistent-mode.mjs` blocks premature Stop |
| `session.json` has `bv_server_down: true` | `persistent-mode.mjs` returns `allow("bv_server_down")`; cleared on next successful beads MCP call |
| Active `mr.fast` at `fast_execution` (`awaiting_confirmation: false`) stops early | Blocked with `cancel mrfast` and `state-bridge.cjs write --active false` hint |

## Verify Commands
```bash
node --test test/pi/core-stop.test.mjs
node test/e2e-fix.test.mjs && node test/run-tests.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] A keyword-started `omb` or `mr.fast` session in an active non-terminal phase is actually blocked by `persistent-mode.mjs` on premature Stop (not bypassed by `awaiting_confirmation`).
- [ ] Setting `bv_server_down: true` via `post-tool-use-failure.mjs` allows Stop in `persistent-mode.mjs`.
- [ ] `blockReason()` references `state-bridge.cjs` and uses `cancel mrfast` when `mode === "mr.fast"`.
- [ ] `npm test` and `npm run test:pi` pass with regression tests covering end-to-end `keyword-detector` → `persistent-mode` Stop blocking.

Risk: R2
Disposition: Engineer
