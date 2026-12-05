# V3-07: Mr.Beads Full v3 A/B Re-Benchmark Against Locked `v2` Baseline (`c59efed5`)

- **Bead ID:** `ohmybeads-yc1.7`
- **Parent Epic:** `ohmybeads-yc1`
- **Priority:** `P2`
- **Type:** `task`
- **Risk:** `R1`
- **Disposition:** `Engineer`
- **Prerequisite Deps:** `V3-01`..`V3-06` (`ohmybeads-yc1.1`..`ohmybeads-yc1.6`) — `Wave 4` (final verification)

---

## 1. Context & Baseline
Locked `OMB v2` baseline (commit `c59efed5`, `.oh-my-beads/history/ab-benchmark-2026-12/report.md`):
- **Scenario C (8 files, 4 beads: 2 R1, 1 R2, 1 R3):**
  - `v1` (`Arm A`, `max+always`): `26–27` spawns, `4 opus`, `3` HITL gates (+ 1-by-1 Q&A), `11–12` review/verify spawns, LLM Supervisor `133,388 ms`.
  - `v2` (`Arm B`, `balanced+hybrid`): `19–20` spawns, `2 opus` (`3` w/ Phase 3 drift), `3` HITL gates (+ 1-by-1 Q&A), `10–11` review/verify spawns, `$0` Deterministic Supervisor `42 ms`.

## 2. Locked Design Decision
1. Update `.oh-my-beads/plans/benchmark-protocol.md` to record the locked `v2` baseline (`c59efed5`) and `v3` target KPIs for Scenario C (`1` HITL gate + `0–1` batched Q&A, `12–15` total spawns, `7–8` review/verify spawns, `1–2` `opus`, `$0` `<50ms` deterministic Supervisor + Batch Verifier auditability).
2. Run the isolated Hook-Engine + Live Supervisor (`claude-ocp` or `claude` if authenticated) A/B harness for **Scenario C (`v3`)** comparing directly against locked `v2` (`c59efed5`) and `v1` (`Arm A`), verifying:
   - `R2` bead (`b-query`) passes `done()` gate with `1 reviewer` (verified `Commands:` enforced by `subagent-stop.mjs` — negative test without `Commands:` MUST block!).
   - `R3` bead (`b-persist`) retains full 3-seat enforcement (`reviewer`, `verifier`, `security-reviewer`).
   - Clean round with `verifier (MODE: batch)` (`Phase-Review: <slug> 1`, `APPROVE`, valid `Commands:`) records `hook_health.batch_verifiers["1"]` and passes `$0` deterministic Supervisor (`<50ms`, `Status: COMPLETE`, `P1-Count: 0`).
   - Seeded missing/failed `Batch Verifier` on non-R0 `round-2` (even when `round-1` passed!) triggers `missing-batch-verifier` / `batch-verifier-failed` P1 anomaly and escalates `hybrid` Supervisor to LLM!
3. Record complete measured results & deltas in `.oh-my-beads/history/ab-benchmark-v3/report.md`.

## 3. Affected Files
- `.oh-my-beads/plans/benchmark-protocol.md`
- `.oh-my-beads/history/ab-benchmark-v3/report.md` *(create)*

## 4. Implementation Plan
1. Update `.oh-my-beads/plans/benchmark-protocol.md` with `v3` Scenario C targets and the `Batch Verifier` auditability guardrail.
2. Execute the isolated `/tmp/omb-ab-bench-v3/` benchmark run exercising all `v3` hooks (`subagent-stop.mjs`, `pre-tool-enforcer.mjs`, `post-tool-verifier.mjs`, `supervisor-launch.mjs`, `supervisor-audit.mjs`, `state-bridge.cjs status`) for:
   - Scenario C `v3` clean run (4 beads: 2 R1, 1 R2, 1 R3)
   - Negative `R2` `reviewer` missing `Commands:` block proof
   - Negative `round-2` missing `Batch Verifier` (with stale `round-1` `APPROVE`) escalation proof
3. Write `.oh-my-beads/history/ab-benchmark-v3/report.md` with side-by-side `v1` vs `v2` (`c59efed5`) vs `v3` KPI comparison table and guardrail verdicts.
4. Run full repository verification (`npm test && npm run test:pi && node test/docs.test.mjs && br dep cycles`).

## 5. Invariants & Guardrails
- Do NOT fabricate metrics; record exact `state-bridge.cjs status` JSON outputs and actual hook decisions.
- Never touch `~/.oh-my-beads/` (always use isolated `OMB_HOME` under `/tmp/`).

## 6. Impacted Tests & Fixtures
- Full `npm test`, `npm run test:pi`, `node test/docs.test.mjs`, `br dep cycles`.

## 7. Concrete Test Cases
- Scenario C `v3` records `<= 15` total spawns (`<= 8` review/verify, `0` compounding on clean run, `<= 2` `opus`), `deterministic: 1, llm: 0` (`< 50ms`), `4/4` SLP `done()` negative+positive gate checks passing.
- `R2` `reviewer` without `Commands:` is blocked by `subagent-stop.mjs`.
- `round-2` without `batch_verifiers["2"]` (despite `batch_verifiers["1"]` `APPROVE`) emits P1 `missing-batch-verifier` and escalates `hybrid` Supervisor.

## 8. Verify Commands
```bash
npm test && npm run test:pi && node test/docs.test.mjs && br dep cycles
```

## 9. Acceptance Criteria
- [ ] `.oh-my-beads/plans/benchmark-protocol.md` updated with `v3` targets
- [ ] `.oh-my-beads/history/ab-benchmark-v3/report.md` records measured `v3` vs `v2` (`c59efed5`) vs `v1` KPIs and negative/positive SLP + Batch Verifier escalation proofs
- [ ] `npm test`, `npm run test:pi`, `node test/docs.test.mjs`, and `br dep cycles` 100% green

Risk: R1 | Disposition: Engineer
