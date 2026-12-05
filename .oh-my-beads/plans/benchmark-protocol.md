# Oh-My-Beads A/B Benchmark Protocol

- **Ticket:** `OPT-08` (`ohmybeads-opt-2026-12-omb-flow-uu8.8`)
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 8)
- **Purpose:** Reproducible 3-scenario A/B evaluation comparing Baseline (**Arm A**: `profile: "max"` + `supervisor.mode: "always"`) against Optimized (**Arm B**: `profile: "balanced"` + `supervisor.mode: "hybrid"`) using lazy session telemetry from `scripts/state-tools/state-bridge.cjs status`.

---

## 1. Benchmark Arms & Configuration

Each scenario is executed twice from an identical clean git commit (`git status --short` empty) in separate sessions (`--session-id`):

### Arm A — Baseline (`max` + `always`)
`~/.oh-my-beads/config.json` (or `$OMB_HOME/config.json`):
```json
{
  "profile": "max",
  "supervisor": {
    "at": ["round"],
    "mode": "always"
  }
}
```

### Arm B — Optimized (`balanced` + `hybrid`)
`~/.oh-my-beads/config.json` (or `$OMB_HOME/config.json`):
```json
{
  "profile": "balanced",
  "supervisor": {
    "at": ["round"],
    "mode": "hybrid"
  }
}
```

---

## 2. Standard 3-Scenario Suite

### Scenario A — 1-File Bug Fix (Mr.Fast Turbo)
- **Mode / Lane:** `mr.fast` (Turbo Lane, `OPT-01`)
- **Scope:** 1 source file + 1 targeted unit test, explicit file path and fix approach (`< 15` lines changed).
- **Example Prompt:** `mr.fast fix <specific bug> in <path/to/file> and verify with <narrow test command>`
- **Expected Behavior:**
  - Single `executor` spawn (no `fast-scout`, no `beads_village` init, no `BRIEF.md` file written).
  - Target wall-clock latency: `15s–3m`.
  - Zero regressions in targeted verify command.

### Scenario B — 3-File Feature (Mr.Beads Lite)
- **Mode / Lane:** `omb` (Mr.Beads Lite 1-Gate Path, `OPT-02`)
- **Scope:** 2–5 files, 1–3 beads, clear requirements with no architectural unknowns (`R1` beads).
- **Example Prompt:** `omb add <scoped 3-file feature> with unit tests`
- **Expected Behavior:**
  - Intent classified as `simple` → Phase 0 Lite → single `architect` (`MODE: lite`, `sonnet`) draft → `GATE 1` → persist + `init()`/`add()` → Workers → per-bead `[REVIEW-PLAN]` + seat review + `[ACCEPT]` + `done()` → Batch Verifier → `[ROUND-REVIEW]` (`Mode: skipped-r0-r1`) → `[ROUND-CLOSE]` → clean wrap-up (`OPT-07`).
  - Target subagent spawns (Arm B): `~6–8` (vs `~22–28` baseline).
  - Target Supervisor engine on clean round (Arm B): `deterministic: 1, llm: 0`.

### Scenario C — 8-File Complex Feature (Mr.Beads Full)
- **Mode / Lane:** `omb` (Mr.Beads Full 7-Phase Path, `OPT-03` + `OPT-04` + `OPT-05` + `OPT-06` + `OPT-07`)
- **Scope:** ~8 files, 4+ beads across multiple modules, including at least one `R2` or `R3` bead with shared interfaces.
- **Example Prompt:** `omb build <multi-module feature> across <modules> with full test coverage`
- **Expected Behavior:**
  - Discovery reuse via `.oh-my-beads/plans/research.md`, Master-written `CONTEXT.md` when `<= 6` decisions, pipelined per-bead review in Swarming, conditional Phase 6.5 (scoped to cross-bead integration), Hybrid Supervisor, and consolidated compounding (`<= 1` analyst).
  - Target subagent spawns (Arm B): `~12–16` (vs `~22–28` baseline).
  - Target `opus` sessions (Arm B): `1–2` (`architect` Planning + optional `R3` `code-reviewer`) vs `7–9` in Arm A.

---

## 3. Telemetry Capture Procedure

1. Record the session ID from the `OMB-STATE: session_id=<id>` banner (or `CLAUDE_SESSION_ID`).
2. After the session completes (or stops at final closeout), capture the lazy metrics snapshot with zero additional hook overhead:
   ```bash
   node scripts/state-tools/state-bridge.cjs status --session-id <session-id>
   ```
3. Record the `metrics` object from stdout alongside session USD cost from Claude Code (`/cost` or billing telemetry):
   - `metrics.spawns_by_role` — subagent count per role
   - `metrics.spawns_by_model` — subagent count per model alias (`opus`, `sonnet`, `haiku`)
   - `metrics.wall_clock_ms` — total session wall-clock elapsed milliseconds
   - `metrics.per_bead_retries` — retry count per bead (`round - 1`)
   - `metrics.first_pass_accept_rate` — fraction of beads accepted on Round 1 (`0.00..1.00`, or `null` if 0 beads)
   - `metrics.supervisor_engines` — `{ deterministic, llm }` Supervisor run breakdown
4. Inspect `subagent-tracking.json` in the session state directory if per-spawn `duration_ms` distributions are needed.

---

## 4. KPI Comparison Template

| Scenario | Arm | Total Spawns | `opus` Spawns | `sonnet` Spawns | `haiku` Spawns | Wall Clock (`wall_clock_ms`) | First-Pass ACCEPT Rate | Total Bead Retries | Supervisor (`det` / `llm`) | Est. Cost (USD) | SLP Gate / Test Pass |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| **A (Mr.Fast Turbo)** | Arm A (`max`+`always`) | | | | | | N/A | N/A | `0 / 0` | | |
| **A (Mr.Fast Turbo)** | Arm B (`balanced`+`hybrid`) | | | | | | N/A | N/A | `0 / 0` | | |
| **B (Mr.Beads Lite)** | Arm A (`max`+`always`) | | | | | | | | | | |
| **B (Mr.Beads Lite)** | Arm B (`balanced`+`hybrid`) | | | | | | | | | | |
| **C (Mr.Beads Full)** | Arm A (`max`+`always`) | | | | | | | | | | |
| **C (Mr.Beads Full)** | Arm B (`balanced`+`hybrid`) | | | | | | | | | | |

---

## 5. Regression Guardrails & Reversal Thresholds

Arm B (`balanced` + `hybrid`) passes the benchmark only if ALL of the following hold:
1. **Zero SLP Safety Regressions:** Every bead in Scenarios B and C closes via frozen candidate + planned seat verdict + `[ACCEPT]` + hook-gated `done()`. Zero forged verdicts, zero unverified closes.
2. **Quality Parity:** `first_pass_accept_rate` does not drop by more than `0.15` relative to Arm A, and all project verification tests pass cleanly.
3. **Mr.Beads Lite Reversal Trigger (`OPT-02`):** If Lite `CHANGES_REQUESTED` retry rate exceeds `25%` across benchmark runs, require Scout for `> 3` files.
4. **Mr.Fast Compaction Trigger (`OPT-01`):** If `> 5%` of Standard Lane runs compact between `fast-scout` and `executor`, persist the inline brief to `<stateDir>/fast-brief.md`.
5. **Hybrid Supervisor Auditability (`OPT-05`):** Clean rounds record `supervisor_engines.deterministic >= 1` with `Status: COMPLETE` reports and `supervisor/<n>.facts.json` artifacts; any seeded anomaly escalates to `supervisor_engines.llm >= 1`.
