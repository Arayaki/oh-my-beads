# OPT-08: Session Cost/Latency Telemetry & Reproducible A/B Benchmark Protocol

- **Ticket ID:** `OPT-08`
- **Bead ID:** `ohmybeads-opt-2026-12-omb-flow-uu8.8`
- **Priority:** `P2`
- **Type:** `task`
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 8)
- **Labels:** `optimization, telemetry, benchmarks`
- **Depends On:** `OPT-01`, `OPT-02`, `OPT-05`, `OPT-06`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Without standardized per-session telemetry (spawn counts by role/model, wall-clock duration, first-pass ACCEPT rate, deterministic vs LLM Supervisor count), optimization gains from `OPT-01..07` cannot be measured objectively or guarded against regressions.

## Scope
### In Scope
- modify: `scripts/core/subagent-tracker.mjs` (record `model: input.model ?? getModelForRole(role, host)` on existing `SubagentStart` tracking row)
- modify: `scripts/core/subagent-stop.mjs` (record `duration_ms: host.now() - Date.parse(agent.started_at)` on existing `SubagentStop` tracking row)
- modify: `scripts/state-tools/state-bridge.cjs` (compute & include `metrics` JSON summary lazily in `status` subcommand)
- create: `.oh-my-beads/plans/benchmark-protocol.md` (3-scenario A/B benchmark protocol & KPI comparison template)

### Out of Scope
- Zero new disk writes in `pre-tool-enforcer.mjs` or `post-tool-verifier.mjs` hot paths
- No separate `scripts/benchmark-summary.mjs` script (metrics JSON lives directly in `state-bridge.cjs status`)

## Locked Design Decision
1. **Zero-overhead telemetry on existing tracking rows:**
   - In `scripts/core/subagent-tracker.mjs`, record `model: input.model ?? getModelForRole(role, host)` (since CC `SubagentStart` stdin only supplies `{ cwd, session_id, agent_id, agent_type }`).
   - In `scripts/core/subagent-stop.mjs`, compute `duration_ms` via `host.now() - Date.parse(agent.started_at)` when stopping the row.
2. **Lazy metrics aggregation in `state-bridge.cjs status`:** Compute `metrics` on read from `session.json`, `subagent-tracking.json`, `reviews/*.json`, and `supervisor.json`: `spawns_by_role`, `spawns_by_model`, `wall_clock_ms`, `per_bead_retries`, `first_pass_accept_rate`, and `supervisor_engines` (`deterministic` vs `llm`).
3. **3-Scenario A/B Benchmark Protocol (`.oh-my-beads/plans/benchmark-protocol.md`):** Standardize Scenario A (1-file bug via Mr.Fast Turbo), Scenario B (3-file feature via Mr.Beads Lite), and Scenario C (8-file complex feature via Mr.Beads Full), comparing `profile: "max" + supervisor.mode: "always"` vs `profile: "balanced" + supervisor.mode: "hybrid"` using `state-bridge.cjs status` output.

## Implementation Plan
1. Add `model: input.model ?? getModelForRole(role, host)` in `scripts/core/subagent-tracker.mjs`.
2. Add `duration_ms` calculation using `host.now()` in `scripts/core/subagent-stop.mjs`.
3. Add lazy `metrics` summary computation to `cmdStatus()` in `scripts/state-tools/state-bridge.cjs`.
4. Write `.oh-my-beads/plans/benchmark-protocol.md` documenting the 3 scenarios and KPI capture table.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Use `host.now()` and `getModelForRole(role, host)` — never `Date.now()` or `process.env`.
- **Backward compatibility:** Additive fields only in `subagent-tracking.json` and `state-bridge.cjs status` JSON output.

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/run-tests.mjs`, `test/pi/core-lifecycle.test.mjs`, `test/pi/core-handback.test.mjs`, `test/docs.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `SubagentStart` without `input.model` for `oh-my-beads:worker` | `subagent-tracking.json` row records `model: "sonnet"` (resolved via `getModelForRole`) |
| `SubagentStop` 12.5s after `started_at` (injected `host.now()`) | Row records `duration_ms: 12500` |
| `state-bridge.cjs status --session-id s1` on session with 2 Round-1 accepts & 1 Round-2 accept | Returns `metrics.first_pass_accept_rate` = `0.67` (2/3) + `spawns_by_model` + `supervisor_engines` |

## Verify Commands
```bash
node --test test/pi/core-lifecycle.test.mjs test/pi/core-handback.test.mjs
node test/run-tests.mjs && node test/docs.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `subagent-tracker.mjs` records `model` (falling back to `getModelForRole(role, host)`) and `subagent-stop.mjs` records `duration_ms` via `host.now()`.
- [ ] `state-bridge.cjs status` outputs `metrics` (`spawns_by_role`, `spawns_by_model`, `wall_clock_ms`, `per_bead_retries`, `first_pass_accept_rate`, `supervisor_engines`).
- [ ] `.oh-my-beads/plans/benchmark-protocol.md` defines the 3-scenario A/B benchmark protocol.
- [ ] `npm test`, `npm run test:pi`, and `node test/docs.test.mjs` pass.

Risk: R1
Disposition: Engineer
