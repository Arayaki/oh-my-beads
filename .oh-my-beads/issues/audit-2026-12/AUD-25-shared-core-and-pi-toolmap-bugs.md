# AUD-25: Fix concrete bugs in shared scripts/core/ and pi/extension/runner.ts (preserving C3 Exact sets in toolmap.ts)

- **Ticket ID:** `AUD-25`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.25`
- **Priority:** `P2`
- **Type:** `bug`
- **Workstream:** `E — Test Suite & Shared Core / Pi-Extension Bugs`
- **Labels:** `audit, pi-core`
- **Depends On:** `AUD-09`, `AUD-11`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Audit of already-merged shared `scripts/core/` modules and `pi/extension/runner.ts` uncovered 7 concrete defects (distinct from unbuilt pi-port tasks tracked under `ohmybeads-0lz`):
1. **Broken `testcase-author` role across layers:** `pi/extension/toolmap.ts:257,276,326` defines `testcase-author` as a spawnable Mr.Beads role, but it is absent from `ROLE_RESTRICTIONS` (`pre-tool-enforcer.mjs:120-188`), `KNOWN_ROLES` (`subagent-stop.mjs:178-181`, `subagent-tracker.mjs:46-49`), and `DEFAULT_MODELS` (`config.mjs:30-44`) → `pre-tool-enforcer.mjs:730` blocks 100% of its tool calls with `IDENTITY` error and `subagent-stop.mjs:693` treats it as `"unknown"`.
2. **Host-isolation & hash-parity bug (`scripts/core/post-tool-verifier.mjs:469`):** `applyPlan` calls `computeCandidate(directory, rec)` synchronously without `{ host }`, running CC's `execFileSync("git", ...)` + `Date.now()` + `walk()` fallback on pi — violating C1 host isolation and diverging from `evaluateDoneGate`'s async `piGit()` (`review-state.mjs:730`).
3. **Pi `AP-7` (`out-of-scope-write`) is dead code (`scripts/core/post-tool-verifier.mjs:556`):** Checks `stripAgentPrefix(data.agent_type || "") === "worker"` without falling back to `identity?.role` / `assignment.role`; `pi/extension/host.ts:556-565` never sets `data.agent_type`, so `isWorker` is always `false`. Also `permitDrift()` (`L280-297`) skips checks for `undefined` permit fields (an empty `{}` permit passes as no drift).
4. **Broken `workflow.lease` mutual exclusion on `subagent-tracking.json`:** `post-tool-verifier.mjs:717-719` holds `withLeaseSync` for peer receipt checks, yet `subagent-tracker.mjs` and `subagent-stop.mjs` write `subagent-tracking.json` without `withLeaseSync` (and root `post-tool-verifier.mjs:746` does not hold `workflow.lease`).
5. **Pi C1 violation in `scripts/core/post-tool-use-failure.mjs:88,126-135`:** Peer tool failures can write `session.bv_server_down = true` directly to `session.json` (violating root-only mutation of `session.json`); `L39` `isPathContained()` lacks a path-separator check.
6. **Missing `args.grant` in `pi/extension/runner.ts:783`:** `startTurnMonitor` catch calls `deps.ledger.quarantine(...)` without `args.grant`.
7. **`bindingProblems` vs W1 mismatch (`scripts/core/subagent-stop.mjs:288-296`):** Checks `hb.field("Round")` and `hb.field("Seat")` inside `HANDBACK: Reviewer`, even though none of the 4 Reviewer agent files or W1 put `Round:`/`Seat:` inside the handback block (only in W2 `msg`).

## Scope
### In Scope
- `pi/extension/runner.ts:780-790` (pass `args.grant` to `quarantine()`)
- `scripts/core/{pre-tool-enforcer,subagent-stop,subagent-tracker,post-tool-verifier,post-tool-use-failure}.mjs`
- `scripts/config.mjs:30-45` (add `testcase-author`)
- Unit tests in `test/pi/`

### Out of Scope
- **`pi/extension/toolmap.ts:252-272` (`BEADS_ROLES` / `FAST_ROLES`):** DO NOT modify — these intentionally implement CONTRACTS.md C3 "Exact sets" (Master has no shell and owns `claim` on pi; Scout/Architect/Fast-Scout omit `omb_write`), pinned by `test/pi/toolmap.test.mjs:41-62` and `test/pi/pi-host.test.mjs:259-276`.
- Unimplemented pi-port tasks tracked under `ohmybeads-0lz` (`ohmybeads-q1a`, `ohmybeads-wms`, `ohmybeads-inv`, `ohmybeads-md4`, `ohmybeads-wdh`, `ohmybeads-93d`).

## Locked Design Decision
Preserve `pi/extension/toolmap.ts` C3 Exact sets untouched. Register `testcase-author` across `ROLE_RESTRICTIONS`, `KNOWN_ROLES`, and `DEFAULT_MODELS`; pass `{ host }` in `post-tool-verifier.mjs:469` `applyPlan` `computeCandidate()`; fall back to `identity?.role || assignment?.role` in `AP-7` and reject empty/missing required permit fields in `permitDrift()`; wrap pi `subagent-tracking.json` mutations in `withLeaseSync`; guard `post-tool-use-failure.mjs` `session.json` mutation with `isWorkflowRoot()` + fix `isPathContained()` separator check; pass `args.grant` in `runner.ts:783`; align `bindingProblems` `Round:`/`Seat:` check with W1/W2 (read from receipt/assignment rather than requiring absent handback lines).

## Implementation Plan
1. Register `"testcase-author"` in `ROLE_RESTRICTIONS` (`pre-tool-enforcer.mjs`), `KNOWN_ROLES` (`subagent-stop.mjs`, `subagent-tracker.mjs`), and `DEFAULT_MODELS` (`config.mjs`).
2. Pass `{ host }` to `computeCandidate()` in `post-tool-verifier.mjs:469` (using async `piGit` path on pi).
3. Fall back to `identity?.role || assignment?.role` in `post-tool-verifier.mjs:556` `AP-7` check and reject empty/missing required permit fields in `permitDrift()`.
4. Acquire `workflow.lease` (`withLeaseSync`) on pi when mutating `subagent-tracking.json` in `subagent-tracker.mjs` / `subagent-stop.mjs`.
5. Guard `post-tool-use-failure.mjs` `session.json` mutation with `isWorkflowRoot()` and fix `isPathContained()` separator check.
6. Pass `args.grant` in `pi/extension/runner.ts:783`, and align `bindingProblems` `Round:`/`Seat:` expectations with W1/W2.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **DO NOT touch `pi/extension/toolmap.ts:252-272`:** C3 Exact sets are intentional and pinned by `test/pi/toolmap.test.mjs` and `test/pi/pi-host.test.mjs`.
- **Root-only `session.json` mutation on pi (C1):** No peer hook path may ever mutate `session.json`.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/pi/core-handback.test.mjs` ONLY if a fixture explicitly expected `Round:`/`Seat:` inside `HANDBACK: Reviewer` instead of W2/receipt.
- **Must stay green:** `test/pi/toolmap.test.mjs:41-62`, `test/pi/pi-host.test.mjs:259-276`, `test/pi/run.mjs` (393/393).

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Pi peer with `role: "testcase-author"` calls `read` / `omb_beads_show` | Admitted by `pre-tool-enforcer.mjs` (no `IDENTITY` denial) |
| Pi worker writes outside reserved paths (`data.agent_type` unset, `identity.role === "worker"`) | `AP-7` (`out-of-scope-write`) recorded |
| `permitDrift()` called with empty `{}` permit | Flagged as drift (never silently passes) |
| Pi peer fails a beads MCP call in `post-tool-use-failure.mjs` | `session.json` is NOT modified (`isWorkflowRoot` guard) |
| `applyPlan` on pi host | Uses injected `host` (zero direct `execFileSync` / `Date.now()`) |

## Verify Commands
```bash
npm run test:pi
npm test
```

## Acceptance Criteria
- [ ] `testcase-author` is admitted by `pre-tool-enforcer.mjs` and recognized by `subagent-stop.mjs` / `subagent-tracker.mjs`.
- [ ] `test/pi/toolmap.test.mjs` and `test/pi/pi-host.test.mjs` remain 100% green (C3 Exact sets preserved).
- [ ] `post-tool-verifier.mjs` `AP-7` fires for pi workers, `permitDrift()` rejects empty permits, and `applyPlan` uses injected `host`.
- [ ] Peer failures in `post-tool-use-failure.mjs` never mutate `session.json` on pi.
- [ ] `npm run test:pi` and `npm test` pass.

Risk: R2
Disposition: Engineer
