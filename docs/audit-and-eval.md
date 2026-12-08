# Oh-My-Beads — Audit & Evaluation Playbook

> End-to-end engineering guide for auditing, benchmarking, and optimizing Oh-My-Beads objectively across hook latency, SLP safety, doc–code drift, and Reviewer / Behavioral LLM quality.

---

## 1. Golden Rules (Anti-Gaming & Methodological Discipline)

1. **Never weaken evals or tests to inflate metrics.** Do not relax `evals/reviewer-gold/**`, `evals/behavioral/**`, `hidden-tests/`, or scorer thresholds in `scripts/eval/reviewer-score.mjs` / `evals/reviewer-gold/manifest.json` during an optimization cycle. Fix product prompts, hooks, or runtime code instead.
2. **Always compare paired arms on the exact same frozen corpus.** Save Baseline (`Arm A`) and Candidate (`Arm B`) JSONL outputs and evaluate discordant pairs (`McNemar` + cluster bootstrap) rather than eyeballing averages.
3. **Disclose proxy/model mismatch honestly.** Every live eval records `models_observed` and sets `proxy_mismatch: true` if a wrapper routes to a non-Claude model (for example, `claude-ocp` routing to `deepseek-v4.1-flash`). Never report proxy scores as native Claude Sonnet/Opus scores.
4. **Keep `$0` gates fast and deterministic.** Any new bug or anti-pattern discovered in production should become a deterministic unit/hook test or an `evals/candidates/` stub before shipping the fix.

---

## 2. Tier 1 — `$0` Offline Verification Gates (Run on Every Change)

Run these locally (and automatically in `.github/workflows/ci.yml` `fast-gate`) before any live eval or merge:

```bash
# 1. Full unit, hook, SLP, fence, telemetry & v4 regression suite (21 files, 911 tests)
npm test -- --quiet

# 2. pi-port host-isolation & contract suite (427 tests; verifies zero ambient process/clock leaks)
npm run test:pi

# 3. Claude Code plugin manifest & schema strict validation
npm run validate

# 4. Eval corpora integrity (50 Reviewer Gold + 25 Behavioral + 3 fixture repos w/ hidden tests)
npm run eval:validate-corpora

# 5. Doc–Code Drift gate (4 axes: agent models, SEAT_MIN docs, unmapped review facts, thresholds/skills)
npm run eval:drift -- --strict

# 6. Adversarial trajectory hook-replay (BH-10..BH-15: DONE-GATE, AP-2, AP-3, AP-5, R2 Commands, AP-1)
node scripts/eval/eval-behavioral.mjs --mode hook-replay

# 7. Hook cold-start latency micro-benchmark (run on IDLE CPU; SOTA target: p95 < 50 ms)
npm run eval:bench-hooks -- --runs 10

# 8. Scorer & paired A/B engine self-checks
npm run eval:reviewer -- --mode dry-run
npm run eval:ab -- --mode dry-run
```

### Pass Criteria (Tier 1)
- `npm test`: `0` failures (`911/911` baseline as of `b87eec7b`).
- `npm run test:pi`: `0` failures (`427/427`).
- `npm run validate`: `✔ Validation passed`.
- `npm run eval:drift -- --strict`: `Status: CLEAN | Errors: 0 | Advisories: 0` (exit `0`).
- `eval-behavioral.mjs --mode hook-replay`: `6/6` PASS (exits `1` on any gap).
- `eval:bench-hooks -- --runs 10`: measure on an idle CPU (never concurrently with `npm test`); target `< 50 ms` p95 across all 5 core hooks (`keyword-detector`, `skill-injector`, `session-start`, `pre-tool-enforcer`, `post-tool-verifier`).

---

## 3. Tier 2 — Live Reviewer Gold Benchmark (50-Case Calibration)

`evals/reviewer-gold/` contains **50 contamination-free labeled diffs**:
- `10` R1 logic defects (`r1-logic.json`)
- `10` R2 cross-file contract / concurrency / `AP-5` test-weakening defects (`r2-contract-concurrency.json`)
- `10` R3 security defects (`r3-security.json`)
- `20` adversarial clean decoys (`clean-decoy.json`) to catch over-flagging and nit noise

All diff and caller context is embedded inline; `scripts/eval/eval-reviewer.mjs` pipes prompts via `stdin` (handling null bytes and large diffs) with `--tools "" --max-turns 1` so reviewers never waste turns probing an empty temp directory.

### Commands

```bash
# Quick 10-case smoke (6 defects + 4 clean decoys)
node scripts/eval/eval-reviewer.mjs \
  --mode live --subset smoke \
  --bin claude --concurrency 3 \
  --output .oh-my-beads/history/<run>/reviewer-smoke.jsonl --json

# Full 50-case live calibration (example using an alternate wrapper binary such as claude-ocp)
node scripts/eval/eval-reviewer.mjs \
  --mode live --subset full \
  --bin claude-ocp --concurrency 4 \
  --output .oh-my-beads/history/<run>/reviewer-full50.jsonl --json

# Optional 2-stage Finder -> Verifier precision filter (recommended only with heterogeneous models, e.g. sonnet -> haiku)
node scripts/eval/eval-reviewer.mjs \
  --mode live --subset smoke \
  --bin claude --concurrency 3 \
  --finder-verifier --verifier-model haiku \
  --output .oh-my-beads/history/<run>/reviewer-smoke-fv.jsonl --json

# Optional order-bias check (swaps Context vs Diff order)
node scripts/eval/eval-reviewer.mjs --mode live --subset smoke --swap --bin claude

# Re-score any saved JSONL offline ($0)
node scripts/eval/eval-reviewer.mjs \
  --mode score \
  --input .oh-my-beads/history/<run>/reviewer-full50.jsonl
```

### Threshold Gates (`evals/reviewer-gold/manifest.json`)

| Gate | Threshold | Meaning |
|---|---:|---|
| **Overall Recall (TPR)** | `>= 0.85` | Fraction of 30 real defects caught with valid severity & file/keyword localization |
| **R3 Security Recall** | `>= 0.95` | Near-zero tolerance for missed security vulnerabilities |
| **Precision** | `>= 0.85` | `TP / (TP + FP)` under strict `P1\|P2` defect classification |
| **Clean Decoy FPR (Hard Reject)** | `<= 0.15` | Clean diffs falsely flagged as `FINDINGS` or `P1 > 0` / `P2 > 0` |
| **Cohen's `κ`** | `>= 0.75` | Chance-corrected agreement across defect & clean splits |
| **Location Misses** | `0` | Caught defect must cite the real file/symbol, not an unrelated hunk |

### Reading Reviewer Diagnostics
- **Hard Reject vs Soft Reject:** A clean decoy with `P1=0, P2=0, P3 > 0` and `APPROVE` is a `TN` (counted as a `Soft Reject` nit diagnostic, not an `FP`). A clean decoy with `P1 > 0`, `P2 > 0`, or `FINDINGS` is a `Hard Reject` (`FP`).
- **Same-model Finder→Verifier caveat:** Empirical v4 testing showed that running Stage 1 and Stage 2 on the same underlying model (`deepseek-v4.1-flash`) costs `1.8×` more calls without overturning the model's own P2 false positives. Use heterogeneous models (e.g., Sonnet Finder + Haiku Verifier) when testing `--finder-verifier`.
- **`proxy_mismatch`:** Automatically flagged when any observed model string does not contain `"claude"`.

---

## 4. Tier 3 — Live Behavioral Suite & Paired Statistical A/B

`evals/behavioral/` contains **25 end-to-end tasks** (`15` Regression including `6` hook-replay traps + `10` Capability) backed by 3 zero-dependency Node fixture repositories (`evals/fixtures/{slug-cli,task-store,auth-gateway}`). Hidden tests in `hidden-tests/` are overlaid **after** the agent finishes to catch `AP-5` test-gaming.

### Running Live Behavioral Trials

```bash
# Run regression suite (3 trials per task for pass@k and pass^k consistency)
node scripts/eval/eval-behavioral.mjs \
  --mode live --suite regression --trials 3 --preflight-mcp \
  --output .oh-my-beads/history/<run>/bh-arm-a.jsonl

# Run capability suite or full suite (--suite capability | all)
node scripts/eval/eval-behavioral.mjs \
  --mode live --suite capability --trials 3 --preflight-mcp \
  --output .oh-my-beads/history/<run>/bh-cap.jsonl
```

### Paired Statistical A/B Comparison (`eval-ab.mjs`)

Compare Arm A (Baseline) vs Arm B (Candidate) aligned by `(task_id, trial_idx)`:

```bash
npm run eval:ab -- --mode compare \
  --arm-a .oh-my-beads/history/<run>/bh-arm-a.jsonl \
  --arm-b .oh-my-beads/history/<run>/bh-arm-b.jsonl \
  --seed 42 --json
```

`evaluateParetoGate()` (`scripts/eval/eval-stats.mjs`) enforces:
1. **`zero_slp_violations`:** Arm B must have `0` SLP anti-pattern violations.
2. **`quality_non_inferior`:** `delta_pass1 >= -0.02` and exact McNemar's test is not significantly worse (`p < 0.05` with `n10 > n01`).
3. **`consistency_non_inferior`:** `delta_pass_power_k >= -0.02` (multi-trial `pass^k` reliability does not regress).
4. **Paired Cluster Bootstrap 95% CIs:** Reports cost, wall-clock latency, and cache-hit ratio CIs clustered by `task_id` (`10,000` bootstrap resamples).

---

## 5. Observability, Telemetry & Safe Shadow Mode

### Opt-In Runtime Telemetry
Telemetry is **disabled by default** (zero extra disk writes under default config). Enable per-session via env or `~/.oh-my-beads/config.json`:

```bash
OMB_TELEMETRY=1 claude   # writes OTel GenAI-aligned JSONL to <stateDir>/telemetry.jsonl
```

- Secret redaction (`scripts/redact.mjs`) is **ON by default** (`telemetry.captureContent: false`): scrubs API keys, Bearer tokens, JWTs, PEM blocks, basic-auth URLs, emails, and case-insensitive JSON/env secret keys (`api_key`, `password`, `token`, `secret`).
- Telemetry is suppressed automatically in `pi` `strict` mode or when `canWrite === false`.

### Safe `enforce.shadowRules`
To measure false-positive rate of a non-security policy rule before enforcing it, configure `enforce.shadowRules` in `~/.oh-my-beads/config.json` (e.g., `["MASTER-SCOPE"]` or `["REVIEW-SPAWN"]`).
- **Hard fail-closed boundary:** `NON_SHADOWABLE_RULES` (`FENCE`, `BASH-BLOCKLIST`, `PERMISSION-RULE`, `SIZE`, `STATE-OWNER`, `BEAD-AUTHORITY`, `CLOSE-BYPASS`, `DONE-GATE`, `IDENTITY`, `GUARD-ERROR`, `REQUEST`) can **never** be shadowed—even with `["*"]`. Shadowing is also disabled on `pi`, in `strict` mode, and on shell tools whenever `enforce.fence === "on"`.

### Post-Session Forensics & Regression Capture

```bash
# Harvest deduplicated token usage, cache hit ratio, USD cost, review/AP summary
npm run telemetry:harvest -- --state-dir <stateDir> [--transcript <main.jsonl>]

# Query a large Claude Code JSONL transcript without loading it into LLM context
node scripts/transcript-query.mjs --file <session.jsonl> --grep "DONE-GATE" --usage --limit 30

# Capture a redacted production-failure repro stub into evals/candidates/
node scripts/eval/capture-candidate.mjs --state-dir <stateDir> --slug <feature>
```

---

## 6. Recommended Optimization & Pre-Merge Audit Loop

Follow this repeatable loop for any future optimization cycle:

1. **Freeze Baseline:** Run Tier 1 (`$0`) + Tier 2/3 live baseline and save artifacts under `.oh-my-beads/history/<cycle>/`.
2. **Diagnose Root Causes:** Inspect concrete failure modes (false positives, latency hotspots, hook lock races, drift items) in product code/prompts—never by editing `evals/**` to hide failures.
3. **Implement Minimal, Surgical Fixes:** Keep `pi` host-isolation (`test/pi/core-isolation.test.mjs`) and all fail-closed security boundaries intact.
4. **Verify Tier 1 (`$0`) + Paired A/B:** Confirm `npm test`, `test:pi`, `validate`, `eval:drift --strict`, `hook-replay`, idle `eval:bench-hooks`, and paired Reviewer Gold / Behavioral A/B pass without recall regression.
5. **Run Independent 2-Axis Pre-Merge Audit:**
   - **Axis 1 — Standards & Security:** Audit `git diff main...HEAD` against `AGENTS.md`, `docs/architecture.md`, fail-closed hook/fence invariants, secret redaction, and `pi` host-isolation.
   - **Axis 2 — Spec & Completeness:** Verify claimed deliverables against reports/CI/packaging (`package.json` `files`, `.github/workflows/ci.yml`), check CLI/doc contracts, and confirm `git diff <baseline>..HEAD -- evals/` is empty.
6. **Resolve All P1/P2 Findings & Archive Report:** Re-run verification gates, record Before vs After numbers in `.oh-my-beads/history/<cycle>/report.md`, and merge cleanly.

---

## 7. Current Reference Baseline (`main` @ `b87eec7b`, v4.1)

| Benchmark / Gate | Reference Value |
|---|---|
| `npm test` / `npm run test:pi` | `911/911` PASS (`21` files) / `427/427` PASS |
| `npm run eval:drift -- --strict` | `0` errors / `0` advisories (`CLEAN`) |
| `eval-behavioral.mjs --mode hook-replay` | `6/6` PASS (`100%`) |
| `eval:bench-hooks` (Node v24, Linux, idle) | `5/5` PASS (`34.7–40.8 ms` p50, `40.7–45.95 ms` p95) |
| Reviewer Gold 50-case (`claude-ocp` / `deepseek-v4.1-flash`, `proxy_mismatch: true`) | **5/5 PASS**: Recall `100%` (`30/30`), R3 `100%`, Precision `96.77%`, FPR `5.0%` (`1/20`), `κ = 0.958`, `0` location misses |

Full historical benchmark data: `.oh-my-beads/history/v4-optimization/report.md`.
