# Oh-My-Beads Flow & Cost Optimization Index (`opt-2026-12`)

- **Approved Plan:** [omb-flow-optimization.md](../../plans/omb-flow-optimization.md)
- **Independent Plan Review:** Approved on Round 3 (`VERDICT: APPROVE`, `P1=0, P2=0, P3=0` — after resolving `3 P1 + 5 P2 + 3 P3` in Round 1 and `3 P2 + 1 P3` in Round 2)
- **Parent Epic Bead:** `ohmybeads-opt-2026-12-omb-flow-uu8`
- **Prerequisite Audit Epic:** `ohmybeads-audit-2026-12-omb-5um` ([audit-2026-12/README.md](../audit-2026-12/README.md))
- **Non-Overlapping Pi-Port Epic:** `ohmybeads-0lz` (`pi-port`)

---

## Execution-Ready Optimization Tickets (`OPT-01` .. `OPT-08`)

| Ticket | Bead ID | Pri | Type | Risk | Prerequisite Deps (`AUD-*` / `OPT-*`) | Scope Summary |
|---|---|---:|---|---|---|---|
| [OPT-01](./OPT-01-mr-fast-v2-tiered-lanes.md) | `ohmybeads-opt-2026-12-omb-flow-uu8.1` | P1 | feature | R2 | `AUD-01`, `AUD-03`, `AUD-04`, `AUD-05`, `AUD-11` | Mr.Fast v2: Turbo (`haiku`/`sonnet`), Standard (read-only inline brief `fast-scout` → `executor`), CC-only Conditional Light Verify (`verifier`) |
| [OPT-02](./OPT-02-mr-beads-lite-1-gate.md) | `ohmybeads-opt-2026-12-omb-flow-uu8.2` | P1 | feature | R2 | `AUD-01`, `AUD-22` | Mr.Beads Lite: 1-Gate fast path (`skills/master/references/lite-path.md`, `architect` `MODE: lite`, post-`GATE 1` persistence, full SLP `done()` hook) |
| [OPT-03](./OPT-03-discovery-reuse-master-synthesis.md) | `ohmybeads-opt-2026-12-omb-flow-uu8.3` | P1 | feature | R1 | `AUD-17`, `AUD-20`, `AUD-22` | Mr.Beads Full: Phase 1 `research.md` reuse, Master-written `CONTEXT.md` (`<= 6` decisions), streamlined Phase 4 validation |
| [OPT-04](./OPT-04-pipelined-review-conditional-6-5.md) | `ohmybeads-opt-2026-12-omb-flow-uu8.4` | P1 | feature | R2 | `AUD-16`, `AUD-19` | Pipelined per-bead Swarming review (`[DONE]` → immediate background review) + Conditional Phase 6.5 (`Seats: none`, `Mode: skipped-r0-r1` on R0/R1) |
| [OPT-05](./OPT-05-hybrid-deterministic-supervisor.md) | `ohmybeads-opt-2026-12-omb-flow-uu8.5` | P1 | feature | R3 | `AUD-15` | Hybrid Supervisor: `$0` `<50ms` `scripts/supervisor-audit.mjs` before `preflight()`, W5 `Status: COMPLETE` on clean rounds, LLM escalation on anomalies |
| [OPT-06](./OPT-06-model-effort-profiles.md) | `ohmybeads-opt-2026-12-omb-flow-uu8.6` | P1 | feature | R2 | `AUD-26`, `OPT-05` | Model/Effort Profiles (`balanced` default / `max` / `economy`) + mode/risk-aware `getModelForRole()` with `loadConfigWithMeta(host)` Tier 1 precedence |
| [OPT-07](./OPT-07-compounding-fast-path.md) | `ohmybeads-opt-2026-12-omb-flow-uu8.7` | P2 | feature | R1 | `AUD-23` | Compounding Fast-Path: 0 analyst subagents on clean runs (`<= 3` beads, 0 P1/retries/debug), 1 consolidated analyst otherwise (4→1/0) |
| [OPT-08](./OPT-08-telemetry-and-benchmark-protocol.md) | `ohmybeads-opt-2026-12-omb-flow-uu8.8` | P2 | task | R1 | `OPT-01`, `OPT-02`, `OPT-05`, `OPT-06` | Session telemetry (`model`, `duration_ms`, `state-bridge.cjs status` `metrics` JSON) + 3-scenario A/B benchmark protocol |

---

## Recommended Rollout Waves
1. **Wave 1 (after Audit `AUD-15`):** `OPT-05` (Hybrid `$0` Supervisor).
2. **Wave 2 (after Audit Waves 1–3 prerequisites):** `OPT-01`, `OPT-02`, `OPT-03`, `OPT-04`, `OPT-06`, `OPT-07` in parallel.
3. **Wave 3 (Measurement):** `OPT-08` (Telemetry & 3-scenario A/B benchmark).
