# Oh-My-Beads Mr.Beads Full v3 Optimization Index (`opt-v3-2026-12`)

- **Approved Plan:** [mr-beads-full-v3-optimization.md](../../plans/mr-beads-full-v3-optimization.md)
- **Locked v2 Baseline:** Commit `c59efed5` ([ab-benchmark-2026-12/report.md](../../history/ab-benchmark-2026-12/report.md))
- **Expert Reviews:** Round 1 (`P1=4, P2=7, P3=2`) → Round 2 (`P1=2, P2=2, P3=0`) — all findings resolved
- **Parent Epic Bead:** `ohmybeads-yc1` (`Epic: Mr.Beads Full v3 Workflow Optimization (V3-01..V3-07)`)

---

## Execution-Ready Tickets (`V3-01` .. `V3-07`)

| Ticket | Bead ID | Pri | Type | Risk | Deps | Wave | Scope Summary |
|---|---|---:|---|---|---|---|---|
| [V3-01](./V3-01-adaptive-hitl-batched-qa-discovery.md) | `ohmybeads-yc1.1` | P1 | feature | R2 | — | Wave 1 | Smart Batched Q&A (`B5`), conditional `GATE 1`, compact `GATE 2`, `<100`-file direct Scout discovery (`git ls-files \| wc -l`), Scout `LEARNINGS_CONTEXT` dedup, `advanced.md` transitions |
| [V3-02](./V3-02-single-pass-architect-and-phase3-sonnet.md) | `ohmybeads-yc1.2` | P1 | feature | R2 | `V3-01` | Wave 2 | Single-pass `Architect` (`MODE: planning` + `planning-revision`, `<=5` beads / `<=10` files cap), Phase 3 `model="sonnet"` fix, Architect `LEARNINGS_CONTEXT` dedup |
| [V3-03](./V3-03-post-gate2-validation-conditional-gate3-dag.md) | `ohmybeads-yc1.3` | P1 | feature | R2 | `V3-01`, `V3-02`, `V3-05` | Wave 3 | Post-`GATE 2` Phase 4 validation (`bead-reviewer` kept on all Complex runs), conditional `GATE 3 <phase>`, deterministic DAG auto-Parallel (`>=3` total, `>=2` ready disjoint) |
| [V3-04](./V3-04-hybrid-option-c-slp-hooks-and-batch-audit.md) | `ohmybeads-yc1.4` | P1 | feature | R3 | — | Wave 1 | Hybrid Option C hook enforcement: `SEAT_MIN` (`R2: [reviewer]`), pure `validateHandback()` `R2` `Commands:` via `binding.risk`, round-keyed `hook_health.batch_verifiers[k]` + `supervisor-audit.mjs` audit |
| [V3-05](./V3-05-review-dedup-parallel-6-5-cache-prefix.md) | `ohmybeads-yc1.5` | P1 | feature | R2 | `V3-04` | Wave 2 | Phase 6/6.5 dedup: drop `MODE: learnings` seat, parallelize `Batch Verifier + code-reviewer`, scoped 6.5 `security-reviewer` + `Test & Verification Adequacy` retention, prompt-cache prefix stability |
| [V3-06](./V3-06-thin-delta-worker-and-phase7-fast-wrapup.md) | `ohmybeads-yc1.6` | P2 | feature | R1 | `V3-05` | Wave 3 | Thin-delta `worker-{bead-id}.md` (dedup `show(id)`) + Phase 7 Clean Fast Wrap-Up (drop `<=3` bead cap when clean) |
| [V3-07](./V3-07-v3-ab-benchmark-verification.md) | `ohmybeads-yc1.7` | P2 | task | R1 | `V3-01`..`V3-06` | Wave 4 | Update `benchmark-protocol.md` + re-run Scenario C A/B benchmark (`v3` vs locked `v2` `c59efed5`) + write `.oh-my-beads/history/ab-benchmark-v3/report.md` |

---

## Parallel Execution Waves (Zero File Overlap — `skills/master/SKILL.md` Single-Owner per Wave)

1. **Wave 1 (2 parallel):** `V3-01` *(owns `SKILL.md`)* \| `V3-04` *(runtime hooks & tests)*
2. **Wave 2 (2 parallel):** `V3-02` *(Architect refs & agent, 0 edits to `SKILL.md`)* \| `V3-05` *(owns `SKILL.md` Spawn Table & R2 table + Phase 6/6.5 docs)*
3. **Wave 3 (2 parallel):** `V3-03` *(owns `SKILL.md` Phase 2/3/4 + `validating/SKILL.md`)* \| `V3-06` *(Phase 5/7 refs & worker/compounding, 0 edits to `SKILL.md`)*
4. **Wave 4 (1 final):** `V3-07` *(v3 A/B benchmark verification against locked `v2` baseline)*
