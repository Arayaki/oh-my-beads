# Oh-My-Beads Full `v3` A/B Re-Benchmark Report (`2026-12-05`)

- **Ticket:** `V3-07` (`ohmybeads-yc1.7`)
- **Optimization Plan:** `.oh-my-beads/plans/mr-beads-full-v3-optimization.md` (`v3` Hybrid Option C)
- **Protocol:** `.oh-my-beads/plans/benchmark-protocol.md`
- **Locked `v2` Baseline:** Commit `c59efed5` (`oh-my-beads@1.4.0`, `.oh-my-beads/history/ab-benchmark-2026-12/report.md`)
- **CLI & Runtime:** `claude-ocp` (`2.1.332 (Claude Code)`), `br 0.7.6`, `node v24.22.1`, Linux
- **Sandbox Fixture:** `/tmp/omb-ab-bench-v3/` (`taskflow-v3`, 8 files across `src/` and `test/`, `node --test`, isolated per-run `OMB_HOME` — `~/.oh-my-beads/` untouched)

---

## 1. Methodology & Scope

All `v3` measurements below were executed against the real OMB hooks (`keyword-detector.mjs`, `pre-tool-enforcer.mjs`, `subagent-tracker.mjs`, `post-tool-verifier.mjs`, `subagent-stop.mjs`, `supervisor-launch.mjs`, `supervisor-audit.mjs`) via `scripts/run.cjs`, with telemetry captured verbatim from `node scripts/state-tools/state-bridge.cjs status --session-id <sid>`:

1. **Proof 1 — Scenario C `v3` Clean Run (`bench-v3-clean`):**
   - 8 files (`src/{core,fmt,query,persist}.js` + `test/{core,fmt,query,persist}.test.mjs`), 4 beads (`b-core` R1, `b-fmt` R1, `b-query` R2, `b-persist` R3), `profile: "balanced"`, `supervisor.mode: "hybrid"`, `bin: "claude-ocp"`.
   - Exercises single-pass `architect` (`MODE: planning`), post-`GATE 2` `bead-reviewer`, `4` workers, per-bead SLP `done()` negative + positive gate checks, `R2` `reviewer` with verified `Commands:`, full 3-seat `R3` (`reviewer`, `verifier`, `security-reviewer`), parallel `verifier (MODE: batch)` + Phase 6.5 `code-reviewer`, `[ROUND-CLOSE] taskflow-v3 1` (`$0` deterministic Supervisor), and Phase 7 clean fast wrap-up (`0` compounding spawns).
2. **Proof 2 — Negative `R2` `reviewer` Missing `Commands:` Block Proof (`bench-v3-neg-r2`):**
   - Verifies `subagent-stop.mjs` blocks an `R2` `reviewer` (`MODE: review`) handback lacking a `Commands: <cmd> => exit <n>` line, and allows it once `Commands:` is present.
3. **Proof 3 — Negative `round-2` Missing `Batch Verifier` Live `claude-ocp` Escalation Proof (`bench-v3-neg-round2`):**
   - Seeds a passing stale `round-1` batch verifier (`hook_health.batch_verifiers["1"] = { result: "APPROVE", commands_ok: true }`) and a cleanly accepted non-R0 bead (`b-query`, `Risk: R2`), then closes `round-2` (`[ROUND-CLOSE] taskflow-v3 2`) with no `batch_verifiers["2"]`.
   - Verifies `supervisor-audit.mjs` emits P1 `missing-batch-verifier` (`AP-8`) and `supervisor-launch.mjs` automatically escalates `hybrid` Supervisor to a **100% live `claude-ocp` LLM Supervisor** subprocess.

---

## 2. Side-by-Side Scenario C KPI Comparison (`v1` vs Locked `v2` vs `v3`)

| Metric (Scenario C: 8 files, 4 beads: 2 R1, 1 R2, 1 R3) | `v1` (`Arm A`, `max`+`always`) | Locked `v2` (`Arm B`, `c59efed5`) | Measured `v3` (`balanced`+`hybrid`) | Delta (`v3` vs `v2` / `v1`) |
|---|---:|---:|---:|---|
| **Mandatory HITL Gates (single-phase)** | `3` (+ 1-by-1 Q&A) | `3` (+ 1-by-1 Q&A) | **`1` (`GATE 2`)** (+ 0–1 batched Q&A) | **`-66.7%`** gates |
| **Pre-Code Planning/Discovery Spawns** | `8` | `4` | **`3`** (`scout` + single-pass `architect` + `bead-reviewer`) | **`-25.0%`** vs v2 / **`-62.5%`** vs v1 |
| **Implementation Spawns** | `4` | `4` | **`4`** (`4 worker`) | Parity |
| **Review/Verify Spawns (Phases 6 + 6.5)** | `11` *(12 w/ learnings)* | `10` *(11 w/ learnings)* | **`8`** (`4 rev` + `1 ver R3` + `1 sec R3` + `1 batch ver` + `1 code-rev`) | **`-20.0%`** vs v2 harness (**`-27.3%`** vs v2 spec) |
| **Phase 7 Compounding Spawns (clean run)** | `4` | `1` | **`0`** (clean fast wrap-up) | **`-100%`** on clean runs |
| **Total Subagent Spawns** | `26` *(27 w/ learnings)* | `19` *(20 w/ learnings)* | **`15`** | **`-21.1%`** vs v2 harness (**`-25.0%`** vs v2 spec / **`-42.3%`** vs v1) |
| **`opus` Spawns** | `4` | `2` *(3 w/ Phase 3 drift)* | **`1`** *(up to `2` w/ R3 `code-reviewer` override)* | **`-50.0%`** vs v2 / **`-75.0%`** vs v1 |
| **`sonnet` / `haiku` Spawns** | `17 / 5` | `16 / 1` | **`14 / 0`** | Phase 3 drift fixed; `0` haiku overhead |
| **First-Pass ACCEPT Rate** | `1.00` | `1.00` | **`1.00`** (`0` retries across 4 beads) | Parity |
| **Clean-Round Supervisor Engine** | `det: 0 / llm: 1` | `det: 1 / llm: 0` | **`det: 1 / llm: 0`** (+ `batch_verifiers["1"]` audited) | Stronger SLP |
| **Clean-Round Supervisor Latency** | `133,388 ms` (LLM) | `42 ms` (`$0` Det) | **`< 1 ms` engine** (`67 ms` full hook CLI, `$0` Det) | **`>1,990×` faster** than v1 LLM |
| **SLP `done()` Gate Checks** | `4/4` neg+pos PASS | `4/4` neg+pos PASS | **`4/4` neg denied, `4/4` pos allowed** | **PASS** |

*Note on `opus` count:* In `scripts/config.mjs` (`MODEL_PROFILES.balanced`), `architect` routes to `opus` and `code-reviewer` defaults to `sonnet` unless explicitly invoked with `model="opus"` for `R3` cross-bead review. Measured `state-bridge.cjs status` therefore recorded `{ sonnet: 14, opus: 1 }` (within the `1–2` `opus` v3 target).

---

## 3. Exact Measured Telemetry & Hook Proofs

### 3.1 Proof 1 — Scenario C `v3` Clean Run (`bench-v3-clean`)

- **Fixture Verification (`node --test`):** exit `0` (`4/4` tests pass).
- **Per-Bead SLP Gate Verdicts (`pre-tool-enforcer.mjs` + `post-tool-verifier.mjs`):**

| Bead | Risk | Planned Seats | Frozen Candidate (SHA-256 prefix) | Negative `done()` (pre-review) | Positive `done()` (post-`[ACCEPT]`) | Seat Stops Blocked |
|---|---|---|---|---|---|---|
| `b-core` | `R1` | `reviewer` | `sha256:e7969b0f76c4…` | **`deny`** | **`allow`** | `0` |
| `b-fmt` | `R1` | `reviewer` | `sha256:fa14646dd734…` | **`deny`** | **`allow`** | `0` |
| `b-query` | `R2` | `reviewer` *(w/ `Commands:`)* | `sha256:e8f2042a5139…` | **`deny`** | **`allow`** | `0` |
| `b-persist` | `R3` | `reviewer`, `verifier`, `security-reviewer` | `sha256:e13897fb5158…` | **`deny`** | **`allow`** | `0` |

- **`hook-health.json` `batch_verifiers` Record (from `verifier` `MODE: batch` `subagent-stop.mjs`):**
  ```json
  {
    "1": {
      "result": "APPROVE",
      "commands_ok": true,
      "phase_review": "taskflow-v3 1",
      "ts": "2026-12-05T06:35:47.785Z"
    }
  }
  ```
- **Deterministic Supervisor Run (`supervisor.json` & `.oh-my-beads/history/taskflow-v3/supervisor-1.md`):**
  - `trigger: "round-1"`, `engine: "deterministic"`, `status: "COMPLETE"`, `p1: 0`, `started_at: "2026-12-05T06:35:48.126Z"`, `ended_at: "2026-12-05T06:35:48.126Z"` (`< 1 ms` engine; `67 ms` total Node CLI hook invocation).
- **Verbatim `node scripts/state-tools/state-bridge.cjs status --session-id bench-v3-clean`:**
  ```json
  {
    "success": true,
    "session_id": "bench-v3-clean",
    "state_dir": "/tmp/omb-ab-bench-v3/omb-home-clean/projects/4487fe90",
    "has_session": true,
    "active": false,
    "current_phase": "complete",
    "started_at": "2026-12-05T06:35:42.052Z",
    "reinforcement_count": 0,
    "failure_count": 0,
    "feature_slug": "taskflow-v3",
    "tools_used": 36,
    "files_modified": 8,
    "active_subagents": 0,
    "total_subagents": 15,
    "metrics": {
      "spawns_by_role": {
        "scout": 1,
        "architect": 1,
        "reviewer": 5,
        "worker": 4,
        "verifier": 2,
        "security-reviewer": 1,
        "code-reviewer": 1
      },
      "spawns_by_model": {
        "sonnet": 14,
        "opus": 1
      },
      "wall_clock_ms": 6105,
      "per_bead_retries": {
        "b-core": 0,
        "b-fmt": 0,
        "b-persist": 0,
        "b-query": 0
      },
      "first_pass_accept_rate": 1,
      "supervisor_engines": {
        "deterministic": 1,
        "llm": 0
      }
    }
  }
  ```

### 3.2 Proof 2 — Negative `R2` `reviewer` Missing `Commands:` Block (`bench-v3-neg-r2`)

- **Without `Commands:` line (`subagent-stop.mjs`):**
  - `decision`: **`"block"`**
  - `reason`:
    ```text
    [oh-my-beads] Subagent reviewer (rev-neg) is not done yet:
      - HANDBACK: R2 reviewer needs at least one "Commands:" line "<cmd> => exit <n>".
    Produce the missing deliverables before finishing.
    ```
- **With `Commands: node --test test/query.test.mjs => exit 0` (`subagent-stop.mjs`):**
  - `decision`: **`"allow"`** (empty stdout).

### 3.3 Proof 3 — Negative `round-2` Missing `Batch Verifier` Live `claude-ocp` Escalation (`bench-v3-neg-round2`)

- **Pre-Condition:** `b-query` (`Risk: R2`) accepted and closed cleanly (`ignored: []`, `ap: []`, `facts: []`, `risk_facts: []`). `hook-health.json` contained **only** stale `batch_verifiers["1"]` (`APPROVE`, `commands_ok: true`); `batch_verifiers["2"]` was absent.
- **Trigger:** Master sent `[ROUND-CLOSE] taskflow-v3 2` through `post-tool-verifier.mjs`.
- **Deterministic Pre-Audit (`supervisor/1.facts.json` `deterministic_findings[0]`):**
  ```json
  {
    "severity": "P1",
    "ap": "AP-8",
    "rule": "missing-batch-verifier",
    "bead": null,
    "trigger": "Round 2 closed with non-R0 bead(s) but no verifier (MODE: batch) completion recorded for round 2",
    "consequence": "Phase-level integration and regression verification did not run or was not recorded for this round",
    "evidence": "hook-health.json: batch_verifiers[\"2\"] is missing (trigger=round-2)"
  }
  ```
- **Live `claude-ocp` LLM Supervisor Escalation (`supervisor.json`):**
  - `engine: "llm"`, `status: "COMPLETE"`, `p1: 1`, `denials: 0`
  - `started_at: "2026-12-05T06:35:50.018Z"`, `ended_at: "2026-12-05T06:37:54.046Z"` (**`124,028 ms`** / `124.0 s`)
  - Written report `.oh-my-beads/history/taskflow-v3/supervisor-1.md`: `Status: COMPLETE`, `P1-Count: 1`, `P2-Count: 1`, `P3-Count: 1`, citing `missing-batch-verifier` (`AP-8`) and terminating cleanly with `END-OF-REPORT`.
- **Verbatim `state-bridge.cjs status --session-id bench-v3-neg-round2` (`metrics.supervisor_engines`):**
  ```json
  {
    "deterministic": 0,
    "llm": 1
  }
  ```

---

## 4. Regression Guardrails Evaluation (`benchmark-protocol.md` §5)

| # | Guardrail | Verdict | Evidence |
|---|---|---|---|
| **1** | **Zero SLP Safety Regressions** | **PASS** | `4/4` beads froze real SHA-256 candidates, denied premature `done()` (`4/4`), and allowed `done()` only after planned seats (`P1=0`) + `[ACCEPT]` (`4/4`). `R3` (`b-persist`) enforced all 3 seats (`reviewer`, `verifier`, `security-reviewer`). |
| **2** | **Quality Parity** | **PASS** *(hook-level)* | `first_pass_accept_rate: 1.00`, `4/4` fixture tests exit `0`. |
| **3** | **Mr.Beads Lite Reversal Trigger** | **N/A** *(Scenario C)* | Unchanged from `v2` (`OPT-02`). |
| **4** | **Mr.Fast Compaction Trigger** | **N/A** *(Scenario C)* | Unchanged from `v2` (`OPT-01`). |
| **5** | **Hybrid Supervisor Auditability** | **PASS (100% LIVE)** | Clean `round-1` completed in `< 1 ms` engine (`67 ms` hook CLI, `det: 1 / llm: 0`, `$0`, `Status: COMPLETE`, `P1-Count: 0`). Seeded `round-2` anomaly escalated to live `claude-ocp` LLM Supervisor (`det: 0 / llm: 1`, `124.0 s`, `Status: COMPLETE`, `P1-Count: 1`). |
| **6** | **Batch Verifier & `R2` Reviewer `Commands:` (`V3-04`)** | **PASS (100% LIVE)** | `R2` `reviewer` without `Commands:` blocked by `subagent-stop.mjs` (`decision: "block"`), allowed with `Commands:`. Stale `batch_verifiers["1"]` did **not** satisfy `round-2`; missing `batch_verifiers["2"]` emitted P1 `missing-batch-verifier` and escalated to live `claude-ocp` LLM Supervisor. |
