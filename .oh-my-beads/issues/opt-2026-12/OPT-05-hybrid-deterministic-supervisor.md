# OPT-05: Hybrid Supervisor ($0 Deterministic Rule-Engine + Conditional LLM Escalation)

- **Ticket ID:** `OPT-05`
- **Bead ID:** `ohmybeads-opt-2026-12-omb-flow-uu8.5`
- **Priority:** `P1`
- **Type:** `feature`
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 5)
- **Labels:** `optimization, supervisor, slp`
- **Depends On:** `AUD-15`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Every `[ROUND-CLOSE]` currently spawns a detached headless `claude -p --agent oh-my-beads:supervisor` (`opus / high`, up to `$1` and 180s), even when `facts.json` and `reviews/*.json` show a 100% clean round with zero anomalies.

## Scope
### In Scope
- create: `scripts/supervisor-audit.mjs` (pure Node.js host-injected deterministic SLP rule-engine)
- modify: `scripts/config.mjs` (add `mode: "hybrid"` to `DEFAULT_SUPERVISOR`; validate `"hybrid" | "always" | "deterministic"`)
- modify: `scripts/supervisor-launch.mjs` (for `round-*` with `mode !== "always"`, run `buildFacts()` + persist `supervisor/<n>.facts.json` + run `supervisor-audit.mjs` **BEFORE `preflight()`**; write W5 `Status: COMPLETE` report on clean round; escalate to `preflight()` + headless LLM on anomalies)
- modify: `AGENTS.md`, `skills/doctor/SKILL.md` (document `supervisor.mode`)

### Out of Scope
- `AUD-15` fixes (`TIMEOUT` vs `PARTIAL`, `killRuns()` PID race, `GATE_RE`, manual `/supervise` P1 gate)
- Model profiles (`OPT-06`)

## Locked Design Decision
1. **Config:** Add `mode: "hybrid"` (valid: `"hybrid" | "always" | "deterministic"`) to `DEFAULT_SUPERVISOR` in `scripts/config.mjs`.
2. **Deterministic Rule-Engine (`scripts/supervisor-audit.mjs`):** Pure Node.js, host-injected (`<50ms`, `$0`), checks the **exact** emitted identifiers and fields from `scripts/supervisor-launch.mjs:216-243`, `scripts/review-state.mjs`, `scripts/core/subagent-stop.mjs`, `scripts/core/post-tool-verifier.mjs`, and `scripts/core/pre-tool-enforcer.mjs`:
   - Any `AP-1..AP-8` tag in `b.ap`
   - Any `riskFacts()` anomaly: `risk-below-bead-risk`, `missing-downgrade-reason`, `seats-below-minimum:*`, `r0-reason-shorter-than-20`, `r0-skip-over-max-files` (plus `risk-invalid`/`risk-missing` from `AUD-15`)
   - Any review/hook fact anomaly: `forged-verdict`, `late-phase-seat`, `candidate-mismatch`, `counts-mismatch`, `out-of-scope-write`, `round-mismatch`, `malformed-counts` (from `AUD-06`), or `gate-blind` in `hook_health.facts`
   - Any bead with boolean `b.review_voided === true`, `b.ignored.length > 0`, or closed without recorded `ACCEPT` / missing planned seat
   - Any Peer stop with missing handback or `hook-health.json` errors
3. **Hybrid Dispatch (`scripts/supervisor-launch.mjs`):**
   - For `round-*` triggers when `cfg.mode !== "always"`, `startRun()` runs `buildFacts()` (still persisting `supervisor/<n>.facts.json` on disk!) + `supervisor-audit.mjs` **BEFORE `preflight()`** so clean rounds succeed at `$0` even without `claude` CLI auth.
   - On 0 anomalies (or `mode === "deterministic"`): write `.oh-my-beads/history/<slug>/supervisor-<n>.md` with full W5 headers (`Supervisor-Report: <n>`, `Trigger:`, `Feature:`, `Engine: deterministic`, `Status: COMPLETE`, `P1-Count:`, `P2-Count:`, `P3-Count:`, canonical `S<n>-F<k>` IDs if any, facts table, `END-OF-REPORT`), and record `status: "COMPLETE", engine: "deterministic"` in `supervisor.json` (using `"COMPLETE"` from `TERMINAL`, NEVER `"DONE"`!).
   - On `>= 1` anomaly AND `mode === "hybrid"`: run `preflight()` and escalate to headless `claude -p --agent oh-my-beads:supervisor` with deterministic findings attached in `facts.json`.
   - When `mode === "always"` OR user runs `/oh-my-beads:supervise`: always run LLM Supervisor.

## Implementation Plan
1. Create `scripts/supervisor-audit.mjs` exporting `auditFacts(facts)` returning `{ clean, findings, p1Count, p2Count, p3Count }` and `renderDeterministicReport({ n, trigger, feature, audit, facts })` emitting exact W5 format.
2. Add `mode: "hybrid"` to `DEFAULT_SUPERVISOR` + `mergeSupervisor()` in `scripts/config.mjs`.
3. Update `startRun()` in `scripts/supervisor-launch.mjs` to branch on `trigger.startsWith("round-") && cfg.mode !== "always"`, running `buildFacts()` + `writeJsonAtomic(factsPath)` + `auditFacts()` BEFORE `preflight()`.
4. Document `supervisor.mode` in `AGENTS.md` and `skills/doctor/SKILL.md`.

## Invariants & Guardrails
- **Host purity:** All fs/clock/env access in `scripts/supervisor-audit.mjs` and `scripts/config.mjs` goes through `host`.
- **`TERMINAL` contract:** `supervisor.json` status MUST be in `TERMINAL = ["COMPLETE", "PARTIAL", "FAILED", "TIMEOUT"]` (`scripts/supervisor-launch.mjs:60`, pinned by `test/pi/core-isolation.test.mjs:351`).
- **W5 parser contract:** `classifyReport()` (`:196`) requires `Supervisor-Report: <n>` + `Status:` + `END-OF-REPORT`; `gateCheck()` (`:530`) requires `S<n>-F<k>` IDs for P1s.
- **Immutability:** `DEFAULT_SUPERVISOR` remains `Object.freeze`'d (`test/pi/core-isolation.test.mjs:328-348`).

## Impacted Tests & Fixtures
- **Update intentionally:**
  - `test/supervisor.test.mjs:407` (`[ROUND-CLOSE]` clean round produces deterministic `Status: COMPLETE` report under default `mode: "hybrid"`, plus add explicit tests for anomaly escalation under `"hybrid"` and unconditional launch under `mode: "always"`).
  - `test/supervisor.test.mjs:443,462` (exact `JSON.stringify(c.supervisor)` assertions updated to include `"mode":"hybrid"`).
- **Must stay green:** `test/supervisor.test.mjs` (all 28 existing assertions + new hybrid cases), `test/pi/core-isolation.test.mjs:328-351`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `[ROUND-CLOSE]` with 0 anomalies (`mode: "hybrid"`, no `claude` binary on PATH) | Writes `supervisor/<n>.facts.json` + W5 `supervisor-<n>.md` (`Status: COMPLETE`, `P1-Count: 0`), records `status: "COMPLETE", engine: "deterministic"`, ZERO `claude -p` spawn |
| `[ROUND-CLOSE]` with `b.review_voided === true` or `missing-downgrade-reason` (`mode: "hybrid"`) | Escalates to `preflight()` + headless `claude -p` with findings in `facts.json` |
| `[ROUND-CLOSE]` with `mode: "deterministic"` + 1 P1 (`forged-verdict`) | Writes W5 report with `P1-Count: 1` and `S<n>-F1` ID; `gateCheck()` enforces `SUPERVISOR-P1-RESPONSE` |
| `[ROUND-CLOSE]` with `mode: "always"` | Launches headless `claude -p` unconditionally |

## Verify Commands
```bash
node test/supervisor.test.mjs && node --test test/pi/core-isolation.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `scripts/supervisor-audit.mjs` detects all exact emitted anomaly facts + `b.review_voided` + `b.ignored` in `<50ms` at `$0`.
- [ ] Clean `[ROUND-CLOSE]` under default `supervisor.mode: "hybrid"` writes `supervisor/<n>.facts.json` and a W5-compliant `Status: COMPLETE` `supervisor-<n>.md` BEFORE `preflight()`, with zero LLM spawn.
- [ ] Any anomaly under `"hybrid"` escalates to headless LLM Supervisor; `"always"` always launches LLM.
- [ ] `node test/supervisor.test.mjs`, `test/pi/core-isolation.test.mjs`, `npm test`, and `npm run test:pi` pass.

Risk: R3
Disposition: Engineer
