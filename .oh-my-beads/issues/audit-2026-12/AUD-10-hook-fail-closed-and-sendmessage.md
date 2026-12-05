# AUD-10: Fix run.cjs signal/spawn fail-open, pre-tool-enforcer CC fail-open paths, SendMessage gap & Peer side-effect before denial

- **Ticket ID:** `AUD-10`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.10`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `C — Hook Fail-Closed, Role Authority, Bash Guard, Fence & Supervisor`
- **Labels:** `audit, hooks, security`
- **Depends On:** `none`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Four hook-level enforcement gaps undermine the fail-closed contract documented in `AGENTS.md`:
1. **`scripts/run.cjs:59-63` breaks `onFailure: "block"`:**
   `const code = err.status ?? 0; process.exit(code);`
   When the child process (`pre-tool-enforcer.mjs`) is terminated by a signal (`SIGKILL`/`SIGTERM`/`SIGSEGV`, `err.status === null`) or fails to spawn (`ENOENT`/`EACCES`/`EMFILE`, `err.status === undefined`), `run.cjs` exits `0`, converting a crash into **fail-open** despite `hooks/hooks.json:43` (`"onFailure": "block"`).
2. **Peer mutates `reviews/<id>.json` before being denied (`scripts/core/pre-tool-enforcer.mjs:518-550`):**
   In `runGates()` for `Agent`, `L519` only denies `if (data.agent_id && !ROLE_RESTRICTIONS[caller])`, deferring known Peers to `L850/L855`. On CC (`ctx.canWrite === true`), a known Peer (e.g. `worker`) calling `Agent(subagent_type="oh-my-beads:reviewer", prompt="BEAD: bd-1\nROUND: 99")` triggers `x.record({ kind: "review-round-mismatch" })` at `L548` and mutates `reviews/bd-1.json` **before** being denied.
3. **`SendMessage` completely unmatched on CC (`hooks/hooks.json:35-59`):**
   Neither PreToolUse matcher includes `SendMessage`, and no `ROLE_RESTRICTIONS` entry denies it — allowing Peers to invoke `SendMessage` on CC (contrast `pi/extension/toolmap.ts:122,253`, which restricts `SendMessage` to `master` only).
4. **Silent CC fail-open catch blocks (`scripts/core/pre-tool-enforcer.mjs:696,757,879-882`):**
   On CC (`strict: false`), exceptions inside `unreadableState()` (`L757`) or `runGates()` (`L879-882`) on protected tools (`Bash|Monitor|PowerShell|mcp__.*beads.*`) are caught and silently return `allow`.

## Scope
### In Scope
- `scripts/run.cjs:53-63`
- `scripts/core/pre-tool-enforcer.mjs:518-555,750-765,875-885`
- `hooks/hooks.json:35-59`
- Tests in `test/guard.test.mjs` and `test/e-enforcer.test.mjs`

### Out of Scope
- `ROLE_RESTRICTIONS` `claim`/`reserve`/`release` & `fileRestriction` (`AUD-11`)
- `bash-beads.mjs` command parsing (`AUD-12`)

## Locked Design Decision
In `scripts/run.cjs:61`, exit `err.status ?? (err.signal ? 128 : 1)` so signal kills and spawn failures trigger `onFailure: "block"`. In `scripts/core/pre-tool-enforcer.mjs:519`, deny ANY subagent (`if (data.agent_id)`) calling `Agent` BEFORE executing `review-round-mismatch` recording logic. Add `SendMessage` to matcher 2 in `hooks/hooks.json` (`Write|Edit|MultiEdit|NotebookEdit|Agent|AskUserQuestion|SendMessage`) and deny `SendMessage` for all Peer subagents (`data.agent_id`). On CC, fail closed (deny or rethrow) on unexpected exceptions inside `unreadableState()` and `runGates()` for protected tools (`Bash|Monitor|PowerShell|mcp__.*beads.*`).

## Implementation Plan
1. In `scripts/run.cjs:61`, exit non-zero on signal/spawn errors: `const code = err.status ?? (err.signal ? 128 : 1); process.exit(code);` (preserving exit `0` only on normal success).
2. In `pre-tool-enforcer.mjs:519`, deny ANY subagent (`if (data.agent_id)`) calling `Agent` immediately before executing `review-round-mismatch` recording logic, so no Peer can write to `reviews/` on a denied call.
3. Add `SendMessage` to the second PreToolUse matcher in `hooks/hooks.json` and deny `SendMessage` for all Peer subagents (`data.agent_id`) in `pre-tool-enforcer.mjs` (Master retains `SendMessage`).
4. On CC, for protected tools (`Bash|Monitor|PowerShell|mcp__.*beads.*`), fail closed (deny with error message or rethrow so `onFailure: "block"` triggers) when `unreadableState()` or `runGates()` throws unexpectedly, instead of silently returning `allow`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Keep CC null-payload parity:** Preserve existing stdin parse error / JSON `null` contract tested by `test/pi/core-enforcer.test.mjs` (`"CC shell: garbage stdin allows, a JSON null exits non-zero"`).

## Impacted Tests & Fixtures
- **Update intentionally:** None expected.
- **Must stay green:** `test/guard.test.mjs`, `test/e-enforcer.test.mjs`, `test/pi/core-enforcer.test.mjs`, `test/pi/guard.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `run.cjs` child killed with `SIGKILL` or missing script (`ENOENT`) | Exits non-zero (`128` or `1`, never `0`) |
| `worker` calls `Agent(subagent_type="oh-my-beads:reviewer", prompt="BEAD: bd-1\nROUND: 99")` | Denied with ZERO writes to `reviews/bd-1.json` |
| `worker` calls `SendMessage` vs Master calls `SendMessage` | Peer denied; Master allowed |

## Verify Commands
```bash
node test/e-enforcer.test.mjs && node test/guard.test.mjs && node --test test/pi/core-enforcer.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `run.cjs` exits non-zero when child process is killed by signal or fails to spawn.
- [ ] A Peer (`worker`, `reviewer`, etc.) calling `Agent` with `BEAD:`/`ROUND:` is denied with ZERO writes to `reviews/<id>.json`.
- [ ] A Peer calling `SendMessage` is denied by `pre-tool-enforcer.mjs`; Master calling `SendMessage` is allowed.
- [ ] Unexpected errors in `runGates()` / `unreadableState()` on `Bash`/`beads-village` tools do not silently fail open.
- [ ] `npm test` and `npm run test:pi` pass.

Risk: R3
Disposition: Engineer
