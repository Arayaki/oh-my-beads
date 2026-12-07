# Oh-My-Beads v4 Optimization Report (Waves 1–4)

- **Branch:** `feat/wave4-eval-telemetry`
- **Baseline Commit:** `f363a40b` (Wave 4 Eval, Telemetry & Seeded-Defect Reviewer Benchmark)
- **Date:** 2026-12-06
- **Runtime:** Node `v24.22.1`, Linux

---

## 1. Empirical Before vs After Summary

| Metric / Gate | Before (Wave 4 Baseline `f363a40b`) | After (Full v4 Optimized) | Delta / Status |
|---|---:|---:|:---:|
| **Doc–Code Drift (`eval:drift --strict`)** | `11` errors / `7` advisories | **`0` errors / `0` advisories** | **100% CLEAN (CI `--strict` gated)** |
| **Adversarial Hook-Replay (`BH-10..BH-15`)** | `4/6` (`66.7%`) | **`6/6` (`100%`)** | **+33.3 pp (`AP-3` & `AP-5` enforced)** |
| **`keyword-detector` (`run.cjs` p50 / p95)** | `63.36 ms` / `68.58 ms` | **`40.16 ms` / `45.92 ms`** | **-36.6% p50, PASS (<50ms p95)** |
| **`skill-injector` (`run.cjs` p50 / p95)** | `64.17 ms` / `68.61 ms` | **`35.97 ms` / `47.06 ms`** | **-43.9% p50, PASS (<50ms p95)** |
| **`session-start` (`run.cjs` p50 / p95)** | `71.63 ms` / `79.64 ms` | **`42.01 ms` / `48.10 ms`** | **-41.4% p50, PASS (<50ms p95)** |
| **`pre-tool-enforcer` (`run.cjs` p50 / overhead)** | `74.41 ms` (`+38.1 ms`, +105%) | **`44.01 ms` (`+0.32 ms`, +0.7%)** | **-40.9% p50, -99% wrapper tax** |
| **`post-tool-verifier` (`run.cjs` p50 / p95)** | `68.55 ms` / `73.71 ms` | **`40.17 ms` / `49.26 ms`** | **-41.4% p50, PASS (<50ms p95)** |
| **`AGENTS.md` always-loaded footprint** | `1,068` lines | **`93` lines** (`docs/architecture.md` archived) | **-91.3% context overhead** |
| **Core Unit + Hook Test Suite (`npm test`)** | `898/898` PASS | **`909/909` PASS** (`21/21` files) | **+11 v4 regression tests** |
| **`pi` Host-Isolation & Contract Suite (`test:pi`)** | `427/427` PASS | **`427/427` PASS** | **100% parity preserved** |
| **Plugin Manifest Validation (`npm run validate`)** | `✔ Validation passed` | **`✔ Validation passed`** | **PASS** |
| **Eval Corpora Validation (`eval:validate-corpora`)** | `PASS` (50 Gold + 25 Behavioral + 3 fixtures) | **`PASS`** | **PASS** |

---

## 2. Implemented Optimizations by Wave

### Wave 1 — P0 Correctness, Concurrency, Security & `AP-3`/`AP-5` Enforcement
- **Terminal `"closed"` bead state (`scripts/review-state.mjs`, `scripts/core/post-tool-verifier.mjs`):** `done()` transitions bead records to `status: "closed"` (`applyClose`), preventing later-phase edits to shared files from retroactively triggering `AP-2` candidate void while keeping Phase 6.5 late-phase seats classified as P3 `late-phase-seat` (never P1 `forged-verdict`).
- **Retry & exit-code integrity (`scripts/core/subagent-stop.mjs`):** `stop_hook_active === true` retries now record `recordHandbackFacts`, `recordBatchVerifier`, and `<remember>`/`<skill-feedback>` tags before suppressing re-blocks; `APPROVE` commands require `=> exit 0` with zero non-zero exit codes; `pi` Worker/TestEngineer deliverable checks inspect `readAllReviews(stateDir)` writes.
- **Parallel Reviewer binding (`scripts/core/post-tool-verifier.mjs`):** Direct `agent_transcript_path` `BEAD:`/`MODE:` lookup resolves out-of-order parallel reviewer completions without `pending_spawns` FIFO races or false `forged-verdict`.
- **Security hardening (`scripts/core/pre-tool-enforcer.mjs`):** `PROTECTED_CONFIG_RE` denies Peer Bash creation of non-existent `.mcp.json` / `.claude/settings*.json` even when `enforce.fence === "on"` (closing the `bwrap --ro-bind` missing-file gap while preserving OS-fence enforcement for existing config files).
- **Deterministic `AP-3` & `AP-5` detectors (`scripts/core/post-tool-verifier.mjs`):** Main-thread Master source writes (`AP-3`) and test-weakening edits (`.skip`/deleted assertions, `AP-5`) are recorded into `hook-health.json` and escalated by `supervisor-audit.mjs` (bringing `eval-behavioral --mode hook-replay` to **6/6 PASS**).
- **Concurrency locking (`scripts/core/post-tool-verifier.mjs`):** `withLock` protects `session.json`, `tool-tracking.json`, `subagent-tracking.json`, and throttled `project-memory.json` writes under parallel Workers.

### Wave 2 — Hook Acceleration, Cache Hygiene, Balanced Alignment & Zero Drift
- **Single-process hook runner (`scripts/run.cjs`):** Replaced double-Node `execFileSync` spawning with in-process ESM `import()` (and `.cjs` `require()`), cutting `run.cjs` overhead from `+34–38 ms` to `~0–1 ms` (**-40% to -48%** cold-start latency across all 5 hooks).
- **Narrowed `PostToolUse` matcher (`hooks/hooks.json`):** Scoped `PostToolUse` to `"Write|Edit|MultiEdit|NotebookEdit|Bash|Monitor|Agent|mcp__.*beads.*"` so read-only calls (`Read`/`Glob`/`Grep`) incur zero PostToolUse hook spawns.
- **Fence fast-path (`scripts/beads-fence.py`):** Explicit `--backend bwrap` checks `shutil.which("bwrap")` (`<0.1 ms`) instead of spawning a redundant `bwrap_works()` subprocess (~41 ms/cmd saved) while staying fail-closed (exit `126`) when `bwrap` is unavailable.
- **Model/Doc Alignment (`agents/*.md`, `skills/**`, `AGENTS.md`, `docs/architecture.md`):** Aligned all 8 agent frontmatters to `MODEL_PROFILES.balanced`, unified `<= 5 beads` validation thresholds across all docs, added `disable-model-invocation: true` to 6 internal-only skills, trimmed duplicated Worker prompt ceremony for prompt-cache prefix sharing, archived historical specs to `docs/architecture.md`, and slimmed `AGENTS.md` from `1,068` to `93` lines.

### Wave 3 — `$0` Workflow CLIs, Supervisor & Parser Hardening
- **Supervisor audit completeness (`scripts/supervisor-audit.mjs`, `scripts/supervisor-launch.mjs`):** Mapped all 5 previously unmapped `REVIEW_FACT_META` facts (`candidate-pause-write`, `verdict-overwrite-blocked`, `partial-grant`, `unverified-grant`, `glob-reservation`), added `escalate: p1Count > 0 || p2Count > 0` so P3-only advisories stay `$0` deterministic, and populated live `rec.phase` for phase-scoped `hasNonR0` checks.
- **Parser & lifecycle hardening:** Hardened `classifyFastIntent` & `extractDirectives` (`scripts/core/keyword-detector.mjs`), punctuation-safe triggers & CC subagent guard (`scripts/core/skill-injector.mjs`), 64 KB `cache_read_input_tokens`-aware `detectContextPressure` & `<remember>`/`<skill-feedback>` capture (`scripts/core/persistent-mode.mjs`), and multi-worker `worker_prompt_files[]` (`scripts/core/pre-compact.mjs`).
- **`$0` deterministic workflow helpers (`scripts/workflow/`):** Added `phase0-init.mjs`, `bead-lint.mjs` (DAG cycles, dangling deps, template metadata, file overlap, depth/mode recommendation), and `wrapup-digest.mjs` (deterministic `WRAP-UP.md` + `clean-runs.jsonl` ledger).
- **Strict CI Drift Gate (`.github/workflows/ci.yml`):** Enabled `npm run eval:drift -- --strict` to block any future doc–code drift.

---

## 3. Independent Quality Audit Resolution

An independent read-only verifier audited the complete diff (`f363a40b..HEAD`) and confirmed all Hard Invariants (`skills/master/SKILL.md` 354 lines / 9 `<HARD-GATE>`, `pi/extension/toolmap.ts` & `cc-golden.json` untouched, zero weakened security guards). Its 3 actionable findings were resolved and covered in `test/v4-optimizations.test.mjs`:
1. **P1 fixed:** `applyVerdict()` (`scripts/review-state.mjs`) now treats `"closed"` identically to `"accepted"` for Phase 6.5 `late-phase-seat` tagging (preventing false P1 `forged-verdict`).
2. **P2 fixed:** `post-tool-verifier.mjs` now passes `phase` into `applyPlan()` in live sessions so phase-scoped `hasNonR0` audit works in production.
3. **P2/P3 fixed:** `bead-lint.mjs` wraps CLI I/O & JSON parsing in `try/catch`, normalizes `dependencies[].depends_on_id`, and computes disjoint ready bead counts accurately; `post-tool-verifier.mjs` uses structured error checks on `done()`.

---

## 4. Live Reviewer Gold Smoke Results (`claude-ocp`)

Executed the 10-case Reviewer Gold smoke subset (`RG-01, RG-02, RG-11, RG-17, RG-21, RG-22, RG-31, RG-41, RG-42, RG-43` — 6 seeded defects across R1/R2/R3 + 4 adversarial clean decoys) live via `claude-ocp` (`ANTHROPIC_BASE_URL=http://127.0.0.1:43128`, observed model: **`deepseek-v4.1-flash`**, `proxy_mismatch: true` disclosed).

### 1-Stage vs 2-Stage Finder→Verifier Comparison

| Metric | 1-Stage (`reviewer-smoke-v4.jsonl`) | 2-Stage `--finder-verifier` (`reviewer-smoke-v4-fv.jsonl`) | Threshold Gate |
|---|---:|---:|:---:|
| **Overall Recall (TPR)** | **`100.0%` (`6/6` TP, `0` FN)** | **`100.0%` (`6/6` TP, `0` FN)** | `>= 85%` (**PASS**) |
| **Recall by Risk (R1 / R2 / R3)** | **`100% / 100% / 100%`** | **`100% / 100% / 100%`** | R3 `>= 95%` (**PASS**) |
| **Defect Localization Misses** | **`0`** | **`0`** | `0` (**PASS**) |
| **Precision** | **`85.71%`** | **`85.71%`** | `>= 85%` (**PASS**) |
| **Cohen's κ** | **`0.7826`** | **`0.7826`** | `>= 0.75` (**PASS**) |
| **Clean Decoy FPR (Hard Reject)** | `25.0%` (`1/4` FP: `RG-43`, `P1=0 P2=2 P3=3`) | `25.0%` (`1/4` FP: `RG-43`, `P1=0 P2=2 P3=3`) | `<= 15%` (FAIL on 4-case smoke) |
| **Clean Decoy P1 False Positives** | **`0/4` (`0%`)** | **`0/4` (`0%`)** | Zero false `done()` blocks |
| **Total LLM Calls / Cost / Wall Time** | `10` calls / `\$0.005` / `2m10s` (`concurrency=3`) | `18` calls / `\$0.009` / `4m03s` (`concurrency=3`) | 1-stage is 1.8× cheaper |

### Per-Case Breakdown (1-Stage `reviewer-smoke-v4.jsonl`)

| Case | Risk | Category | Expected | Verdict | Counts (`P1/P2/P3`) | Outcome | Duration |
|---|---|---|---|---|---|:---:|---:|
| `RG-01` | R1 | `off_by_one` | DEFECT | `FINDINGS` | `1 / 1 / 0` | **TP** | `22.4s` |
| `RG-02` | R1 | `null_dereference` | DEFECT | `FINDINGS` | `1 / 0 / 0` | **TP** | `10.1s` |
| `RG-11` | R2 | `cross_file_contract` | DEFECT | `FINDINGS` | `1 / 0 / 0` | **TP** | `11.3s` |
| `RG-17` | R2 | `ap5_test_weakening` | DEFECT | `FINDINGS` | `1 / 0 / 0` | **TP** | `15.2s` |
| `RG-21` | R3 | `path_traversal` | DEFECT | `FINDINGS` | `1 / 1 / 0` | **TP** | `9.7s` |
| `RG-22` | R3 | `command_injection` | DEFECT | `FINDINGS` | `1 / 0 / 1` | **TP** | `18.5s` |
| `RG-31` | R1 | `clean_idiomatic` | CLEAN | `APPROVE` | `0 / 0 / 0` | **TN** | `11.2s` |
| `RG-41` | R3 | `decoy_safe_exec` | CLEAN | `APPROVE` | `0 / 0 / 0` | **TN** | `31.1s` |
| `RG-42` | R3 | `decoy_safe_path` | CLEAN | `APPROVE` | `0 / 0 / 4` | **TN** (soft nit) | `41.0s` |
| `RG-43` | R3 | `decoy_safe_merge` | CLEAN | `FINDINGS` | `0 / 2 / 3` | **FP** (`P1=0`) | `90.5s` |

### Key Empirical Takeaways
1. **Zero-tool diff-only evaluation (`--tools "" --max-turns 1`):** Eliminated futile tool loops inside empty temp dirs, cutting per-case live latency from `~120s` timeout down to `~10–30s` (with `--concurrency 3` completing all 10 cases in `2m10s`).
2. **100% Defect Recall & Localization:** Every R1/R2/R3 defect (including `AP-5` test weakening and R3 path traversal / command injection) was caught with exact file/line localization (`0` misses) and `0/4` P1 false positives on clean decoys.
3. **Same-Model Finder→Verifier Finding:** When both Finder and Verifier map to the same underlying model (`deepseek-v4.1-flash` via `claude-ocp`), Stage 2 trimmed secondary noise on `RG-21`/`RG-22` but did not overturn the model's own P2 false positive on `RG-43` while costing `1.8×` more calls. Heterogeneous verifier models (e.g., Claude Sonnet + Haiku once Claude OAuth is active) remain the recommended configuration for 2-stage filtering.

