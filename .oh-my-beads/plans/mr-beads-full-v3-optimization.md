# Oh-My-Beads — Mr.Beads Full v3 Optimization Plan

- **Status:** `Approved — Round 2 Findings Resolved (Ready for Execution)`
- **Date:** `2026-12-05`
- **Baseline Commit:** `c59efed5` (`oh-my-beads@1.4.0`, post `AUD-01..27` + `OPT-01..08`)
- **Baseline Report:** `.oh-my-beads/history/ab-benchmark-2026-12/report.md`
- **Prior Optimization Plan:** `.oh-my-beads/plans/omb-flow-optimization.md` (`v2`, Approved)
- **Expert Reviews:** Round 1 (`P1=4, P2=7, P3=2`) → Round 2 (`P1=2, P2=2, P3=0` — pure `validateHandback` `beadRisk` passing, round-keyed `hook_health.batch_verifiers[k]` + `OPT-05` test fixtures, file-disjoint `SKILL.md` ownership per wave, and `.oh-my-beads/issues/opt-v3-2026-12/` created) — **all resolved**.

---

## 1. Locked Current Performance & Cost Baseline (`OMB v2`, Commit `c59efed5`)

Recorded from `.oh-my-beads/history/ab-benchmark-2026-12/report.md` (`claude-ocp 2.1.332` / `deepseek-v4.1-flash`, `br 0.7.6`, `node v24.22.1`, isolated per-run `OMB_HOME`):

### 1.1 Measured Benchmark Metrics (`Arm A: max + always` vs `Arm B: balanced + hybrid`)

| Scenario | Mode / Measurement | Arm | HITL Gates | Total Spawns | `opus` | `sonnet` | `haiku` | Wall Clock (`wall_clock_ms`) | Supervisor Latency & Engine | Est. Cost / SLP Status |
|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
| **A (Mr.Fast Turbo, 1-file fix)** | Live `claude-ocp` | Arm A (`max`+`always`) | 0 | 1 | 0 | 1 | 0 | `10,866 ms` *(harness `74.1s`)* | `0 / 0` (N/A) | `$0.0065` · PASS (`3/3`, `0` `BRIEF.md`) |
| **A (Mr.Fast Turbo, 1-file fix)** | Live `claude-ocp` | Arm B (`balanced`+`hybrid`) | 0 | 1 | 0 | 1 | 0 | `8,842 ms` *(harness `78.8s`)* | `0 / 0` (N/A) | `$0.0075` · PASS (`4/4`, `0` `BRIEF.md`) |
| **B (Mr.Beads Lite, 3 files, 2 R1 beads)** | Hook-Engine + Live `claude-ocp` Sup | Arm A (`max`+`always`) | 3 | 18 | 4 | 10 | 4 | `95,764 ms` | `93,298 ms` (`llm: 1`, `COMPLETE`) | Live LLM Sup · SLP `2/2` neg+pos PASS |
| **B (Mr.Beads Lite, 3 files, 2 R1 beads)** | Hook-Engine + `$0` Det Sup | Arm B (`balanced`+`hybrid`) | **1** | **6** (`-66.7%`) | **0** (`-100%`) | 6 | 0 | `1,415 ms` | **`45 ms`** (`det: 1, llm: 0`, `COMPLETE`, **2,073× faster**) | `$0.00` Sup · SLP `2/2` neg+pos PASS |
| **C (Mr.Beads Full, 8 files, 4 beads: 2 R1, 1 R2, 1 R3)** | Hook-Engine + Live `claude-ocp` Sup | Arm A (`max`+`always`) | 3 (+ Q&A) | 26 *(27 w/ 6.5 learnings)* | 4 | 17 *(18)* | 5 | `137,496 ms` | `133,388 ms` (`llm: 1`, `COMPLETE`) | Live LLM Sup · SLP `4/4` neg+pos PASS |
| **C (Mr.Beads Full, 8 files, 4 beads: 2 R1, 1 R2, 1 R3)** | Hook-Engine + `$0` Det Sup | Arm B (`balanced`+`hybrid`) | **3 (+ Q&A)** | **19** *(20 w/ 6.5 learnings)* | **2** (`-50%`) | 16 *(17)* | 1 | `3,628 ms` | **`42 ms`** (`det: 1, llm: 0`, `COMPLETE`, **3,176× faster**) | `$0.00` Sup · SLP `4/4` neg+pos PASS |

### 1.2 Scenario C (`v2` Arm B) Spawn Breakdown (Reconciled w/ `phase-6-review.md:85-87`)
- **Total spawns:** `19` in hook harness / **`20` per full `v2` spec** (`2 opus`, `17 sonnet`, `1 haiku`; `3 opus` if `phase-3-decomposition.md:16` hardcoded `model="opus"` is followed):
  - Discovery & Planning (Phases 1–4): `1 scout (sonnet)` + `1 architect planning (opus)` + `1 architect decomposition (sonnet)` + `1 reviewer bead-reviewer (sonnet)` = **4 spawns**
  - Implementation (Phase 5): `4 worker (sonnet)` = **4 spawns**
  - Per-Bead Review (Phase 6): `4 reviewer (sonnet)` + `2 verifier (sonnet)` + `1 security-reviewer (sonnet)` = **7 spawns**
  - Batch Verify & Phase 6.5 Specialists: `1 batch verifier (sonnet)` + `1 code-reviewer (opus)` + `1 security-reviewer (sonnet)` + `1 reviewer (MODE: learnings, sonnet)` = **4 spawns** *(11 review/verify spawns total, `2.75:1` Review/Code ratio)*
  - Compounding (Phase 7): `1 consolidated analyst (explorer/sonnet)` = **1 spawn**
- **Mandatory human stops before first code edit:** `3–6` serial 1-by-1 Q&A turns + `GATE 1` + `GATE 2` + `GATE 3` = **`6–9` stops**.
- **Rule #5 Seeded Anomaly Escalation (Live `claude-ocp`):** Verified `done_without_accept` escalated `hybrid` → live LLM Supervisor (`103,383 ms`, `Status: COMPLETE`, `p1: 2`).

---

## 2. Locked Full v3 Design Decisions (Resolving All Round 1 Findings)

### 2.1 Adaptive 1-Gate HITL + Smart Batched Q&A + Adaptive Discovery (`V3-01`)
- **Smart Batched Q&A (resolves `P1-3`, `test/e2e-fix.test.mjs:349-357` `B5`):**
  - **Keep the Phase 1 Q&A `<HARD-GATE>` block** in `skills/master/SKILL.md:180-184` (preserving `9 >= 8` `<HARD-GATE>` blocks for `test/docs.test.mjs:106`), rewritten to enforce **Smart Batching**:
    - Scout tags every clarifying question with `Depends-On: none | Q<n>`.
    - Master batches `2–4` genuinely independent (`Depends-On: none`) questions into **1 `AskUserQuestion` call** using its native multi-entry `questions` array.
    - Master MUST ask sequentially (1 question per call) whenever question `N+1` depends on the answer to question `N` (`Depends-On: Q<k>`).
  - Update `skills/master/SKILL.md:180-184`, `skills/master/references/phase-1-requirements.md`, `skills/master/references/phase1-qa-loop.md`, `skills/scout/SKILL.md`, and `test/e2e-fix.test.mjs` (`B5`).
- **Conditional `GATE 1` (resolves `P2-1`):**
  - **Skip standalone `GATE 1`** on the happy path when `<= 6` decisions were directly answered by the user (or `0` clarifying questions were needed). Write `CONTEXT.md` directly and enter Phase 2.
  - **Retain `GATE 1` conditionally** when `> 6` decisions triggered Scout Synthesis OR any `HIGH`-impact decision was `Scout-defaulted` (`phase1-qa-loop.md:30-31`) — preventing an expensive `opus` Architect turn from planning on unverified assumptions.
  - *Compatibility:* `GATE 1` stays active in `lite-path.md`, and `` `GATE 1` ``, `` `GATE 2` ``, `` `GATE 3 <phase>` `` remain in `skills/master/SKILL.md` (`test/docs.test.mjs:122`, `GATE_RE` in `scripts/supervisor-launch.mjs:563`).
- **Compact `GATE 2` Presentation (resolves `P2-2`):**
  - Master renders the full architecture plan and Phase-1 bead table in normal assistant markdown **before** calling `AskUserQuestion`.
  - The `AskUserQuestion` call itself stays compact (`<= 15` lines): first line `GATE 2`, summary of locked decisions `D1..Dn` + Phase-1 bead count/risks + auto-recommended execution mode (`Sequential` vs `Parallel`), and concise options (`Approve (Recommended Mode)`, `Approve (Other Mode)`, `Revise`, `Start over`).
- **Adaptive Phase 1 Discovery (resolves `P2-5`):**
  - Explicitly authorize a **metadata-only repo size check** in `skills/master/SKILL.md:302` (`Bash` allowed list) and `phase-1-requirements.md`: `git ls-files | wc -l` (or cached file count in `project-memory.json`). Master still NEVER reads/greps source code.
  - When `< 100` source files and single-package layout → skip the `1–2 Explorer (haiku)` pre-step and spawn `1 Scout (sonnet)` directly. When `>= 100` source files or multi-domain (`>= 3` areas) → retain parallel `Explorer (haiku)` fan-out.
- **Deduplicate `LEARNINGS-PROTOCOL` Re-Grepping (Lever #5):**
  - Update `skills/scout/SKILL.md:49-54` and `skills/architect/SKILL.md:58-63` so Peers consume Phase 0's injected `LEARNINGS_CONTEXT` directly unless it explicitly states `unloaded`, avoiding 4–8 redundant `Read`/`Grep` tool calls.
- **State Transition Alignment (resolves `P2-3`):**
  - Update `skills/master/references/advanced.md:18-23` and `skills/master/SKILL.md:44,300,339` to document both the single-phase v3 path (`phase_1_exploration` → `phase_2_planning` → `gate_2_pending` → `phase_4_validation` → `phase_5_execution`) and multi-phase loop-back (`phase_6_review` → `phase_3_decomposition` → `phase_4_validation` → `gate_3_pending`).

### 2.2 Single-Pass Architect (`<= 5` Beads / `<= 10` Files Cap) + Phase 3 `sonnet` Fix (`V3-02`)
- **Size-Capped Single-Pass `MODE: planning` (resolves `P1-4`, `P2-4`):**
  - In `MODE: planning` (`opus`), when Phase 1 fits within **`<= 5` beads AND `<= 10` files**, Architect returns **both** the architecture draft plan AND Phase-1 execution-ready bead proposals (full 9-section schema + `Beads-Proposed: <n>` + `Is-Final-Phase: true|false`) in a single spawn.
  - When Phase 1 exceeds `5` beads or `10` files, Architect emits the architecture draft + Story Map + `Phase-1-Beads: deferred` and hands off to Phase 3 (`MODE: decomposition`, `sonnet`) to avoid output compression/degradation.
  - Preserves `B7` (no pre-approval persistence: `MODE: planning` and `MODE: planning-revision` remain exempt in `subagent-stop.mjs`; Master writes `plan.md` and calls `init()`/`add()` only AFTER `GATE 2` approval).
- **Synchronized `MODE: planning-revision` (resolves `P1-4`):**
  - Update `skills/master/references/plan-revision.md:16-24`, `skills/architect/SKILL.md`, and `agents/architect.md` so `MODE: planning-revision` receives both `## Original Plan` and `## Original Phase-1 Bead Proposals` (when present) and returns revised plan + revised Phase-1 bead proposals + `Beads-Proposed` + `Is-Final-Phase`.
- **Phase 3 Opus Drift Fix (`P2-7`):**
  - Fix hardcoded `model="opus"` at `skills/master/references/phase-3-decomposition.md:16` → `model="sonnet"` (aligned with `scripts/config.mjs` `balanced` profile). Keep Phase 3 `<HARD-GATE>` (`"NEVER decompose tasks"`) intact in `skills/master/SKILL.md:205` (`test/docs.test.mjs:111`).

### 2.3 Post-`GATE 2` Phase 4 Validation, Conditional `GATE 3 <phase>` & DAG Mode (`V3-03`)
- **Sub-option 2a — Validate AFTER `GATE 2` on ALL Complex Runs (resolves `P1-3`):**
  - After `GATE 2` approval, Master persists `plan.md`, calls `init()` + `add()` for every approved Phase-1 bead, then runs Phase 4 validation: `bead-reviewer` (`sonnet`, full `P1 Patterns 1–8`) **always runs on Complex runs** in parallel with `graph()` + `bv_insights()` (preserving `OPT-03` in `test/e2e-fix.test.mjs:310-319`!).
- **Conditional `GATE 3 <phase>` (resolves `P1-3`):**
  - Update `skills/validating/SKILL.md:30-36, 306-311` and `skills/master/references/phase-4-validation.md`:
    - **Auto-proceed to Phase 5** on Phase 1 when `bead-reviewer` passes with `0` structural bead changes (`split`/`merge`/`spike`), `0` cycles, and `0` prior-round Supervisor `P1`.
    - **Trigger `GATE 3 <phase>`** whenever: (a) entering Phase `k >= 2` of a multi-phase plan, OR (b) prior round had `Supervisor P1 > 0`, OR (c) Phase 4 `bead-reviewer` required structural changes (`split`/`merge`/`spike`) or Phase 1 beads were `deferred` to Phase 3.
- **Deterministic DAG Execution Mode Selection (resolves `P2-6`):**
  - Auto-recommend **`Parallel (Swarming)`** ONLY when **`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths** (aligned with `skills/swarming/SKILL.md:32`); otherwise auto-recommend **`Sequential`**. Pre-selected at `GATE 2` (or `GATE 3` when triggered) with user override option.

### 2.4 Hybrid Option C — Hook-Enforced SLP Review & Batch Verifier Audit (`V3-04` + `V3-05`)
- **Runtime Hook Enforcement (`V3-04` — resolves Round 1 `P1-1` & Round 2 `P1-1`/`P1-2`):**
  1. Update `SEAT_MIN` in `scripts/supervisor-launch.mjs:210`:
     `{ R0: [], R1: ["reviewer"], R2: ["reviewer"], R3: ["reviewer", "verifier", "security-reviewer"] }`.
  2. Keep `validateHandback()` / `handbackProblems()` in `scripts/core/subagent-stop.mjs` **100% pure** (`CONTRACTS C6`, zero filesystem I/O): pass `beadRisk` via `binding?.risk` (or options `{ beadRisk }`), populated in `handleCc()` (and `handlePi()` for pi parity) via `readReview(stateDir, bead)?.risk` before calling `validateHandback()`. When `role === "reviewer"` (`MODE: review`) returns `APPROVE` or `FINDINGS` with `beadRisk === "R2"`, require at least one `"Commands:"` line matching `CMD_LINE_RE` (`<cmd> => exit <n>`).
  3. In `scripts/core/subagent-stop.mjs` (`handleCc()` / `handlePi()`): when `role === "verifier"` completes with `MODE: batch`, extract the trailing round number `<k>` from `hb.field("Phase-Review")` (default `"1"`) and record it keyed by round in `hook-health.json` via `updateHealth`: `hook_health.batch_verifiers[k] = { result: hb.result, commands_ok: CMD_LINE_RE.test(hb.block("Commands") || ""), phase_review: hb.field("Phase-Review") || "", ts }` — preventing Phase 1's `APPROVE` from satisfying Phase 2's `[ROUND-CLOSE]`.
  4. In `scripts/supervisor-audit.mjs` (`auditFacts`): on any non-R0 `round-<k>` trigger (`beads.some(b => b.risk && b.risk !== "R0")`), look up `hook_health.batch_verifiers?.[k]` and emit a P1 anomaly (`missing-batch-verifier` or `batch-verifier-failed`) if missing or not `result === "APPROVE" && commands_ok === true`. Update the 3 existing `OPT-05` fixtures (`#1`, `#3`, `#5`) in `test/supervisor.test.mjs:652-763` to include `batch_verifiers: { "1": { result: "APPROVE", commands_ok: true } }`.
- **Phase 6 / 6.5 Review Deduplication & Parallelism (`V3-05` — resolves `P1-2` + Levers #1, #3, #6):**
  1. **Remove sequential Phase 6.5 `reviewer (MODE: learnings)`** from `phase-6-review.md:85-89` and `review-agent-prompts.md:4-5` (folded into Phase 7 compounding — saves 1 `sonnet` + 1 sequential hop).
  2. **Parallelize `Batch Verifier` + Phase 6.5 `code-reviewer`** on `R2`/`R3` phases (launched in parallel right after the last bead's `[ACCEPT]` — saves 15–45s sequential wall-clock).
  3. **Scoped Phase 6.5 `security-reviewer` + `Test & Verification Adequacy` retention:** keep Phase 6.5 `security-reviewer` when any `R2` bead touches external boundaries OR `>= 2` beads cross an `R3` boundary; when skipped on isolated `R3` phases, explicitly fold `Test & Verification Adequacy` into Phase 6.5 `code-reviewer` (`review-agent-prompts.md`).
  4. **Prompt-Cache Prefix Stability (Lever #6):** Keep the 5-line label header (`DISPOSITION`, `FEATURE`, `BEAD`/`PHASE-REVIEW`, `MODE`, `CANDIDATE`, `ROUND` — required by `subagent-stop.mjs:437` & `pre-tool-enforcer.mjs:701-705`), then immediately place the immutable shared context block (`CONTEXT.md` + `plan.md` + diff) *before* seat-specific `Mandate`/`Questions` so parallel seats share a cacheable prefix.

### 2.5 Thin-Delta `worker-{bead-id}.md` & Phase 7 Clean Fast Wrap-Up (`V3-06` — Levers #2, #4)
- **Thin-Delta `worker-{bead-id}.md`:** Keep `skills/master/SKILL.md:231` `<HARD-GATE>` untouched (`test/docs.test.mjs:113`), and update `phase-5-execution.md`, `worker-spawn-template.md`, and `agents/worker.md` so `worker-{bead-id}.md` stores compact recovery metadata + phase-local deltas/gotchas (`Bead ID`, `Title`, `Risk`, `Disposition`, `Reserved Paths`, `Delta Invariants`, `Canonical Spec: show(<id>)`) instead of duplicating the full 9-section bead spec verbatim alongside `show(id)`.
- **Phase 7 Clean Fast Wrap-Up:** Remove the `<= 3` bead cap in `phase-7-summary.md:22` and `skills/compounding/SKILL.md` — whenever `P1 == 0 && retries == 0 && debug_notes == 0`, Master writes learnings & `WRAP-UP.md` directly with **0 analyst spawns** regardless of bead count (even on 4–10 bead Complex runs).

---

## 3. Target KPIs (`Full v3` vs Locked `v2` Baseline — Scenario C: 8 files, 4 beads)

| Metric (Scenario C: 2 R1, 1 R2, 1 R3) | Baseline `v1` (`Arm A`) | Locked `v2` (`Arm B`) | Target `v3` (Hybrid Option C) | Delta (`v3` vs `v2` / `v1`) |
|---|---:|---:|---:|---|
| Mandatory HITL Gates (single-phase) | 3 (+ 1-by-1 Q&A) | 3 (+ 1-by-1 Q&A) | **1 (`GATE 2`)** (+ 0–1 batched Q&A) | **-67%** gates |
| Pre-code Planning/Discovery Spawns | 8 | 4 | **3** (`scout` + single-pass `architect` + `bead-reviewer`) | **-25%** vs v2 / **-62.5%** vs v1 |
| Review/Verify Spawns (Phases 6 + 6.5) | 11 *(12 w/ learnings)* | 10 *(11 w/ learnings)* | **8** (`4 rev` + `1 ver R3` + `1 sec R3` + `1 batch ver` + `1 code-rev`) | **-27%** vs v2 spec |
| Phase 7 Compounding Spawns (clean run) | 4 | 1 | **0** | **-100%** on clean runs |
| **Total Subagent Spawns** | **26–27** | **19–20** | **15** *(12–14 on R1/R2)* | **-25% vs v2 / -44% vs v1** |
| `opus` Spawns | 4 | 2 *(3 w/ drift)* | **2** (`architect planning` + `R3 code-rev`; **1** on R2-only) | Drift fixed |
| Supervisor (clean round) | 1 LLM (~133s) | `$0` Det (~42ms) | **`$0` Det (~42ms)** + Batch Verifier audit | Stronger SLP |

---

## 4. Execution-Ready 7-Ticket Breakdown (`V3-01` .. `V3-07`)

Detailed specs live in `.oh-my-beads/issues/opt-v3-2026-12/`:

| Ticket | Pri | Risk | Deps | Parallel Wave | Exclusive File Ownership (`skills/master/SKILL.md` single-owner per wave) |
|---|---:|---|---|---|---|
| `V3-01` | P1 | R2 | — | Wave 1 | `skills/master/SKILL.md` *(Phase 1 Q&A, `GATE 1`/`GATE 2`, `git ls-files \| wc -l`)*, `skills/master/references/{phase-1-requirements,phase1-qa-loop,advanced}.md`, `skills/scout/SKILL.md`, `test/e2e-fix.test.mjs` (`B5`) |
| `V3-02` | P1 | R2 | `V3-01` | Wave 2 | `skills/master/references/{phase-2-planning,plan-revision,phase-3-decomposition}.md`, `skills/architect/SKILL.md`, `agents/architect.md`, `test/e2e-fix.test.mjs` (`B7`) *(does NOT edit `skills/master/SKILL.md`)* |
| `V3-03` | P1 | R2 | `V3-01, V3-02, V3-05` | Wave 3 | `skills/validating/SKILL.md`, `skills/master/references/phase-4-validation.md`, `skills/master/SKILL.md` *(Phase 2/3/4 single-pass + conditional `GATE 3` pointers)*, `skills/swarming/SKILL.md`, `test/e2e-fix.test.mjs` (`OPT-03` + v3) |
| `V3-04` | P1 | R3 | — | Wave 1 | `scripts/supervisor-launch.mjs`, `scripts/supervisor-audit.mjs`, `scripts/core/subagent-stop.mjs`, `AGENTS.md`, `test/supervisor.test.mjs`, `test/pi/core-handback.test.mjs`, `test/guard.test.mjs` |
| `V3-05` | P1 | R2 | `V3-04` | Wave 2 | `skills/master/SKILL.md` *(Spawn Table + `R2` seats table)*, `skills/master/references/phase-6-review.md`, `agents/reviewer.md`, `skills/reviewer/SKILL.md`, `skills/reviewer/references/review-agent-prompts.md` |
| `V3-06` | P2 | R1 | `V3-05` | Wave 3 | `skills/master/references/{phase-5-execution,phase-7-summary}.md`, `skills/compounding/SKILL.md`, `skills/swarming/references/worker-spawn-template.md`, `agents/worker.md` *(does NOT edit `skills/master/SKILL.md`)* |
| `V3-07` | P2 | R1 | `V3-01..V3-06` | Wave 4 | `.oh-my-beads/plans/benchmark-protocol.md`, `.oh-my-beads/history/ab-benchmark-v3/report.md` |

---

## 5. Complete Hard Repo & Test Invariants Checklist

1. `skills/master/SKILL.md <= 380` lines (target `<= 365`, checked by `test/docs.test.mjs:30`).
2. `test/docs.test.mjs:48-56` — `'Before Phase N read ${CLAUDE_SKILL_DIR}/references/<file>.md'` pointers for Phases `0..7` and `Phase 6 and Phase 6.5`.
3. `test/docs.test.mjs:103-125` — `>= 8` `<HARD-GATE>` blocks (keeping `9` by rewriting Phase 1 Q&A block in place), `"NEVER decompose tasks"`, and frozen strings (`GATE 1`, `GATE 2`, `GATE 3 <phase>`, `APPROVE`, `FINDINGS`, `ACCEPT`, `CHANGES_REQUESTED`, `BLOCKED`, `Only Master spawns Peers`, `subagent_type="oh-my-beads:<role>"`, `"persist the full assignment to disk"`).
4. `test/e2e-fix.test.mjs:349-357` (`B5`) — updated to assert Smart Batched Q&A (`2–4` independent `Depends-On: none` questions batched; dependent questions sequential).
5. `test/e2e-fix.test.mjs:243-345` (`B6`, `B7`, `OPT-03`) — all stay green (`bead-reviewer` kept on all Complex runs; `MODE: planning` / `planning-revision` pre-approval exemptions preserved).
6. `scripts/supervisor-launch.mjs:210,563`, `scripts/supervisor-audit.mjs`, `scripts/core/subagent-stop.mjs`, `AGENTS.md`, `test/supervisor.test.mjs`, `test/pi/core-handback.test.mjs`, `test/guard.test.mjs` — all synced with Hybrid Option C `SEAT_MIN`, `R2` `Commands:`, and `Batch Verifier` audit tracking.
7. `scripts/core/*.mjs` host purity (`test/pi/core*.test.mjs`) and `pi/extension/toolmap.ts` C3 Exact sets (`test/pi/toolmap.test.mjs`) remain untouched.
