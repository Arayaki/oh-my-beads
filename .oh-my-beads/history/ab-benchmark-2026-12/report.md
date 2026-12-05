# Oh-My-Beads A/B Benchmark Report (`2026-12-05`)

- **Protocol:** `.oh-my-beads/plans/benchmark-protocol.md` (`OPT-08`)
- **Optimization Epic:** `ohmybeads-opt-2026-12-omb-flow-uu8`
- **Plugin Baseline Commit:** `c59efed5` (`oh-my-beads@1.4.0`)
- **CLI & Runtime:** `claude-ocp` (`2.1.332 (Claude Code)`), `br 0.7.6`, `node v24.22.1`, Linux
- **Sandbox Fixture:** `/tmp/omb-ab-bench/base-repo` (`taskflow-lib`, Node ESM, `node --test`, isolated per-run `OMB_HOME`)

---

## 1. Environment & Methodology Notes (Transparency)

1. **Backend Model Routing (`claude-ocp`):**
   - `claude-ocp` routes `haiku`, `sonnet`, and `opus` aliases to backend model `deepseek-v4.1-flash` (`~$0.0005`/turn).
   - Therefore, **raw `claude-ocp` USD** reflects token/turn volume on `deepseek-v4.1-flash`, while **`metrics.spawns_by_model`** captures OMB's true Anthropic-tier routing (`opus` / `sonnet` / `haiku`) emitted by `scripts/config.mjs` (`MODEL_PROFILES`).
2. **Execution Modes per Scenario:**
   - **Scenario A (Mr.Fast Turbo):** **100% Live End-to-End `claude-ocp` LLM** (both Arm A and Arm B executed sequentially with 10s cooldown to avoid proxy rate-limiting).
   - **Scenarios B & C (Mr.Beads Lite & Full):** **Real OMB Hook-Engine + Real `state-bridge.cjs status` Telemetry + Live `claude-ocp` Supervisor** (`Arm A` runs the real detached `claude-ocp -p --agent oh-my-beads:supervisor` subprocess; `Arm B` runs the real `$0` `scripts/supervisor-audit.mjs` before `preflight()`).
   - **Why Scenarios B & C used Hook-Engine for MCP calls:** During live Scenario B testing, `oh-my-beads:master` loaded cleanly, classified intent as `Simple -> Mr.Beads Lite`, and read `skills/master/references/lite-path.md` + `phase-0-memory.md`. Although `beads-village` MCP connected on the Claude Code client side (`system/init` listed 30 `mcp__beads-village__*` tools), a dedicated probe (`ENABLE_TOOL_SEARCH=false --strict-mcp-config`) proved that the `claude-ocp` (`deepseek-v4.1-flash`) proxy strips all MCP tool definitions and only forwards 9 built-in tools (`Bash, Edit, Write, Read, Skill, Agent, CronCreate, CronDelete, read`) to the LLM. Full live end-to-end LLM runs of Scenarios B & C therefore require native Claude auth (`claude auth login` / `ANTHROPIC_API_KEY`) or an MCP-forwarding proxy.
   - **Section 5 Rule #5 Seeded Anomaly Escalation:** **100% Live `claude-ocp` LLM Supervisor** escalation triggered through real `post-tool-verifier.mjs` (`[ROUND-CLOSE]`) under Arm B (`profile: "balanced"`, `supervisor.mode: "hybrid"`, `bin: "claude-ocp"`).

---

## 2. KPI Comparison Table (Section 4 of `benchmark-protocol.md`)

| Scenario | Execution Mode | Arm | Total Spawns | `opus` Spawns | `sonnet` Spawns | `haiku` Spawns | Wall Clock (`wall_clock_ms`) | Supervisor Elapsed (`ms`) | First-Pass ACCEPT Rate | Total Bead Retries | Supervisor (`det` / `llm`) | Est. Cost (USD) | SLP Gate / Test Pass |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| **A (Mr.Fast Turbo)** | **Live `claude-ocp`** | Arm A (`max`+`always`) | 1 | 0 | 1 | 0 | 10,866 ms *(harness 74.1s)* | N/A | N/A | N/A | `0 / 0` | `$0.0065` | PASS (`3/3` tests, `0` `BRIEF.md`) |
| **A (Mr.Fast Turbo)** | **Live `claude-ocp`** | Arm B (`balanced`+`hybrid`) | 1 | 0 | 1 | 0 | 8,842 ms *(harness 78.8s)* | N/A | N/A | N/A | `0 / 0` | `$0.0075` | PASS (`4/4` tests, `0` `BRIEF.md`) |
| **B (Mr.Beads Lite, 2 R1 beads)** | Hook-Engine + **Live `claude-ocp` Sup** | Arm A (`max`+`always`) | 18 | 4 | 10 | 4 | 95,764 ms | **93,298 ms** (`COMPLETE`) | `1.00` | 0 | `0 / 1` | Live LLM Sup (`1` run) | PASS (`2/2` neg denied, `2/2` pos allowed) |
| **B (Mr.Beads Lite, 2 R1 beads)** | Hook-Engine + **`$0` Det Sup** | Arm B (`balanced`+`hybrid`) | **6** (`-66.7%`) | **0** (`-100%`) | 6 | 0 | **1,415 ms** | **45 ms** (`COMPLETE`, **2,073× faster**) | `1.00` | 0 | **`1 / 0`** | **`$0.00` Sup** | PASS (`2/2` neg denied, `2/2` pos allowed) |
| **C (Mr.Beads Full, 4 beads R1–R3)** | Hook-Engine + **Live `claude-ocp` Sup** | Arm A (`max`+`always`) | 26 | 4 | 17 | 5 | 137,496 ms | **133,388 ms** (`COMPLETE`) | `1.00` | 0 | `0 / 1` | Live LLM Sup (`1` run) | PASS (`4/4` neg denied, `4/4` pos allowed) |
| **C (Mr.Beads Full, 4 beads R1–R3)** | Hook-Engine + **`$0` Det Sup** | Arm B (`balanced`+`hybrid`) | **19** (`-26.9%`) | **2** (`-50%`) | 16 | 1 | **3,628 ms** | **42 ms** (`COMPLETE`, **3,176× faster**) | `1.00` | 0 | **`1 / 0`** | **`$0.00` Sup** | PASS (`4/4` neg denied, `4/4` pos allowed) |

---

## 3. Key Deltas Measured (Arm B vs Arm A)

- **Scenario A (100% Live `claude-ocp`):** Both arms completed in 1 single `executor` (`sonnet`) spawn with **0 `fast-scout`**, **0 `BRIEF.md`**, `current_phase: "fast_complete"`, `active: false`, and `100%` test pass (`$0.0065` vs `$0.0075`; session `wall_clock_ms` `10.9s` vs `8.8s`).
- **Scenario B (Mr.Beads Lite vs Full Baseline):**
  - Total subagent spawns: **18 → 6** (**-66.7%**)
  - `opus` spawns: **4 → 0** (**-100%**)
  - Clean-round Supervisor latency: **93.30 s → 45 ms** (**2,073× faster**, `$0` LLM spend)
- **Scenario C (Mr.Beads Full Optimized vs Full Baseline):**
  - Total subagent spawns: **26 → 19** (**-26.9%**)
  - `opus` spawns: **4 → 2** (**-50.0%**, restricted to `architect` Planning + `R3` `code-reviewer`)
  - Clean-round Supervisor latency: **133.39 s → 42 ms** (**3,176× faster**, `$0` LLM spend)

---

## 4. Section 5 Regression Guardrails Evaluation

| # | Guardrail (`benchmark-protocol.md` §5) | Verdict | Measured Evidence |
|---|---|---|---|
| **1** | **Zero SLP Safety Regressions** | **PASS** | Every bead in Scenarios B (`2/2`) and C (`4/4`) froze a real SHA-256 candidate, **denied** `done()` before seats + `[ACCEPT]` (`6/6` negative gate checks denied), and **allowed** `done()` only after planned seats returned `P1=0` + `[ACCEPT]` (`6/6` positive checks allowed). |
| **2** | **Quality Parity** | **PASS** *(Scenario A live; B/C hook-level)* | Live Scenario A passed `verifyCmd` on both arms (`3/3` Arm A, `4/4` Arm B). Full live LLM `first_pass_accept_rate` parity for Scenarios B & C remains to be measured on an MCP-forwarding Claude endpoint. |
| **3** | **Mr.Beads Lite Reversal Trigger (`OPT-02`)** | **PENDING LIVE MCP** | Requires live MCP-enabled LLM runs across multiple Scenario B tasks to measure real `CHANGES_REQUESTED` retry rate (`<= 25%` threshold). |
| **4** | **Mr.Fast Compaction Trigger (`OPT-01`)** | **PASS** | `0%` compaction in Scenario A; `BRIEF.md` was never written (`brief_md_left_behind: false` on both arms). |
| **5** | **Hybrid Supervisor Auditability (`OPT-05`)** | **PASS (100% LIVE)** | Clean rounds (`B-B`, `C-B`) recorded `supervisor_engines: { deterministic: 1, llm: 0 }`, `Status: COMPLETE` reports, and `supervisor/1.facts.json` in `42–45 ms`. Seeded anomaly (`done_without_accept` on `b-bad`) under Arm B `hybrid` **automatically escalated to live `claude-ocp` LLM Supervisor** (`supervisor_engines: { deterministic: 0, llm: 1 }`, `Status: COMPLETE`, `p1: 2`, `103.4 s`, `facts.json` + `supervisor-1.md` written). |

---

## 5. Live Field Findings from `claude-ocp`

1. **Proxy Concurrency Rate-Limiting:** Running Arm A and Arm B concurrently (`--parallel-arms`) caused `claude-ocp` (`deepseek-v4.1-flash`) subagents to hit 8 consecutive HTTP retries (`25s → 81s` backoff). Running sequentially with a 10s cooldown resolved it completely.
2. **Proxy MCP Tool Stripping:** `claude-ocp` drops `mcp__*` tool schemas and `ToolSearch` `tool_reference` blocks before sending requests to `deepseek-v4.1-flash`, even with `ENABLE_TOOL_SEARCH=false --strict-mcp-config`. Mr.Fast (no MCP required) and Headless Supervisor (`Read`/`Grep`/`Glob`/`Bash`/`Write` only) run 100% live on `claude-ocp`, whereas Mr.Beads Master/Worker MCP workflows require native Claude auth (`claude auth login` / `ANTHROPIC_API_KEY`).
3. **Scenario A Intent Classification Note:** Mentioning both `src/slug.js:5` and `test/slug.test.mjs` caused `keyword-detector.mjs` to record `intent: "standard"` in `session.json`, though `mr-fast` still executed cleanly via Turbo lane (`1 executor`, `0 fast-scout`, `fast_complete`).
