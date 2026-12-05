# Oh-My-Beads Flow & Cost Optimization Plan — Mr.Beads v2 + Mr.Fast v2

- **Status:** Approved (`Independent Plan Reviewer — Round 3`: `VERDICT: APPROVE`, `P1=0, P2=0, P3=0`)
- **Date:** `2026-12-05`
- **Baseline Commit:** `7b3e74b2` (`oh-my-beads@1.4.0`)
- **Prerequisite Audit Epic:** `ohmybeads-audit-2026-12-omb-5um` (`AUD-01`..`AUD-27`, `.oh-my-beads/issues/audit-2026-12/README.md`)
- **Non-Overlapping Pi-Port Epic:** `ohmybeads-0lz` (`pi-port`)

---

## 1. Executive Summary & Quantified Targets

### Current Cost & Latency Bottlenecks (Baseline `v1.4.0`)
A modest 1-phase, 4-bead Mr.Beads Complex feature currently spawns **~22–28 subagents**, including **7–9 `opus / high` sessions** (`master`, `scout` Exploration + Synthesis, `architect` Planning + Decomposition, `code-reviewer`, headless `supervisor` up to `$1`/round), **12+ serial synchronization barriers**, duplicate codebase scans (Phase 1 `explorer(map)` + Phase 2 `explorer(research)`), 3 overlapping review tiers (Per-Bead → Batch Verifier → Phase 6.5 3-seat), and 4 parallel compounding analysts in Phase 7. Meanwhile, Mr.Fast is frozen/broken (`AUD-01..05`), forcing routine 2–4 file tasks onto the 7-phase Mr.Beads pipeline.

### Optimization Targets (With Zero SLP Regression)
| Metric | Baseline (4-bead feature) | Target (Optimized) | Mechanism |
|---|---:|---:|---|
| **Subagent spawns (Mr.Beads Lite, 1–3 beads)** | ~22–28 | **~6–8** | 1-Gate Lite Path (`OPT-02`), 0-analyst clean wrap-up (`OPT-07`) |
| **Subagent spawns (Mr.Beads Full, 4+ beads)** | ~22–28 | **~12–16** | Discovery reuse + Master Synthesis (`OPT-03`), Conditional 6.5 (`OPT-04`), 1-analyst Compounding (`OPT-07`) |
| **`opus / high` sessions per feature** | 7–9 | **1–2** (`architect` Planning + optional R3 `code-reviewer`) | Model Profiles (`OPT-06`), Hybrid Supervisor (`OPT-05`) |
| **Clean-round Supervisor cost / latency** | up to `$1` / 30–180s | **`$0` / `<50ms`** | Deterministic Node.js Rule-Engine (`OPT-05`) |
| **Routine 1–4 file fix latency (Mr.Fast v2)** | Broken / falls back to Mr.Beads | **15s–3m** | Tiered Fast Lanes (`OPT-01`) |
| **SLP Safety Guarantee** | Writer ≠ Acceptor; `done()` hook-gated | **100% preserved** | Every bead still closes via frozen candidate + verdict + hook gate |

### Scope Boundary & Zero Duplication
1. **`ohmybeads-audit-2026-12-omb-5um` (`AUD-01..27`)** fixes correctness, security, state split-brain, hook bypasses, and existing doc contradictions. Every `OPT-*` track below declares explicit `br dep add` links onto its prerequisite `AUD-*` beads and never duplicates their scope.
2. **`ohmybeads-0lz` (`pi-port`)** owns unbuilt pi host wiring (`pi/extension/index.ts`, `pi/skills`, `pi/agents`, receipt promotion, pi fence). Every `OPT-*` track touching `scripts/core/` or `scripts/config.mjs` MUST preserve host purity (`host.env`, `host.now()`, `host.projectDir`, `host.homeDir` — zero direct `process.env`/`Date.now()`/`homedir()`) and MUST NOT alter `pi/extension/toolmap.ts:252-272` C3 Exact sets.
3. **`skills/master/SKILL.md` line cap:** Currently `365 / 380` lines (`test/docs.test.mjs:19,30`). All detailed workflow additions MUST live in `skills/master/references/*.md`, and every new file in `skills/master/references/` MUST be explicitly named in `skills/master/SKILL.md` via `${CLAUDE_SKILL_DIR}/references/<file>.md` (`test/docs.test.mjs:35-46`).

---

## 2. Optimization Tracks (`OPT-01` .. `OPT-08`)

### Track 1 (`OPT-01`): Mr.Fast v2 — Tiered Fast Lanes (Turbo / Standard / Conditional Light Verify)
- **Prerequisite Beads:** `AUD-01`, `AUD-03`, `AUD-04`, `AUD-05`, `AUD-11`
- **Priority:** `P1` | **Risk:** `R2` | **Labels:** `optimization, mr-fast`

**Problem & Waste:**
After `AUD-01..05` and `AUD-11` restore Mr.Fast routing, contracts, and role restrictions, Mr.Fast still hardcodes `sonnet` for trivial 1-file fixes, writes a temporary `BRIEF.md` file to the repo root (extra file I/O + cleanup), and has zero conditional verification when a fix retries or touches sensitive paths.

**Locked Design Decision:**
Standardize Mr.Fast v2 inside `skills/mr-fast/SKILL.md`, `agents/fast-scout.md`, and `agents/executor.md` as 2 fast execution lanes + clean escalation:
1. **Turbo Lane** (explicit 1-file change): spawn 1 `oh-my-beads:executor` using `haiku` for trivial changes (`<10` lines typo/rename/comment) or `sonnet` (low effort) for scoped 1-file logic edits; zero `beads_village` init, zero `BRIEF.md`, run the single narrowest verify command.
2. **Standard Lane** (2–4 files, investigation needed): spawn `oh-my-beads:fast-scout` (`haiku`, strictly read-only) returning a **structured inline brief** in its final message (no `BRIEF.md` disk write — supersedes `AUD-05`'s `BRIEF.md` file check in `subagent-stop.mjs`). `subagent-stop.mjs` verifies that `fast-scout`'s `last_assistant_message` is non-empty and contains either a structured brief heading (`## Brief` / `## Analysis`) OR `Root cause:` (preserving `test/guard.test.mjs:1231`!). Pass that inline brief to `oh-my-beads:executor` (`sonnet`), reserving locks via `beads_village` only when another active session/lock is detected.
3. **Conditional Light Verify (CC-only):** After `executor` succeeds in Standard Lane on Claude Code, spawn 1 `oh-my-beads:verifier` (`sonnet`) ONLY if (a) `executor` failed once and succeeded on retry, OR (b) modified paths match high-risk patterns (`auth|security|hook|migration|config|crypto|permission`). Otherwise self-verification completes immediately. *(Explicitly CC-only to preserve `pi/extension/toolmap.ts:267-271` C3 Exact sets where `spawnableRoles("mr.fast")` is `["fast-scout", "executor"]`; pi-port follow-up belongs under `ohmybeads-0lz`.)*
4. **Complex Escalation:** >5 files or architectural change → suggest `omb <request>` without modifying any active session state.

- **Strongest-Counterargument:** Dropping `BRIEF.md` loses an on-disk artifact if compaction occurs between `fast-scout` and `executor`.
- **Reversal-Conditions:** If telemetry (`OPT-08`) shows >5% of Standard runs compact between `fast-scout` and `executor`, persist the inline brief to `<stateDir>/fast-brief.md` via `state-bridge.cjs` instead of repo root.
- **File Scope:**
  - modify: `skills/mr-fast/SKILL.md`
  - modify: `agents/fast-scout.md`, `skills/fast-scout/SKILL.md`
  - modify: `agents/executor.md`
  - modify: `scripts/core/subagent-stop.mjs` (verify structured inline brief or `Root cause:` in `last_assistant_message` for `fast-scout` instead of `BRIEF.md` disk file)
  - modify: `scripts/core/pre-tool-enforcer.mjs` (`ROLE_RESTRICTIONS["fast-scout"]` adds `"Write"` to `deny` and removes `fileRestriction`, making `fast-scout` strictly read-only after `AUD-11` has already added `MultiEdit`, `NotebookEdit`, `...MASTER_ONLY`)
- **Invariants & Guardrails:** Host purity in `scripts/core/*`; zero `AskUserQuestion` inside subagents; `docs.test.mjs` compliance (no relative `skills/` paths); do NOT alter `pi/extension/toolmap.ts:267-271` C3 Exact sets.
- **Impacted Tests & Fixtures:**
  - Update intentionally: `test/run-tests.mjs:808-810` (`fast-scout` `Write BRIEF.md` → denied as strictly read-only), `test/run-tests.mjs:2393` (`fast-scout` stop-hook checks structured inline brief / `Root cause:`).
  - Must stay green: `test/guard.test.mjs:1231` (`stop("fast-scout", "Root cause: x")`), `test/e-enforcer.test.mjs:40-44`, `test/f-fence.test.mjs:95`, `test/docs.test.mjs`, `test/pi/toolmap.test.mjs:297-302`.

---

### Track 2 (`OPT-02`): Mr.Beads Lite — First-Class 1-Gate Path for 1–3 Bead / 2–5 File Tasks
- **Prerequisite Beads:** `AUD-01`, `AUD-22`
- **Priority:** `P1` | **Risk:** `R2` | **Labels:** `optimization, mr-beads, workflow`

**Problem & Waste:**
Tasks touching 2–5 files with clear requirements currently either fail on the underspecified Simple path or pay the full 7-phase / 3-gate / 22-spawn tax of Mr.Beads Complex.

**Locked Design Decision:**
Replace the ad-hoc Simple compressed path with **Mr.Beads Lite** documented in a new reference file `skills/master/references/lite-path.md` (referenced in `skills/master/SKILL.md` in place of the existing Simple paragraph, keeping `skills/master/SKILL.md <= 380` lines):
1. **Trigger:** Intent classified as `simple` (`2–5` files, `1–3` beads, clear requirements, no architectural unknowns).
2. **Phase 0 (Lite):** Read `.oh-my-beads/protocol.md` (repo `risk_floor`) + `.oh-my-beads/history/learnings/critical-patterns.md`; initialize `session.json` via `state-bridge.cjs write --phase phase_2_planning --feature <slug> --session-id <id> --data '{"intent":"simple","lite":true,"slp":true}'` (ensuring `resolveSlug()` and SLP gates resolve `<slug>` cleanly).
3. **Single Combined Draft Spawn (No Pre-Approval Persistence):** Master spawns `oh-my-beads:architect` ONCE (`model="sonnet"`, `MODE: lite`, `DISPOSITION: Architect`) to return in its final message: (a) a 5-line draft `CONTEXT.md` (locked decisions `D1..Dn`), (b) a concise draft mini-plan, and (c) 1–3 execution-ready bead proposals (`Locked Design Decision`, `File Scope`, `Invariants`, `Impacted Tests`, `Verify Commands`, `Risk:`, `Disposition:`). Neither Architect nor Master writes `plan.md` or calls `add()` before user approval (preserving B7 `test/e2e-fix.test.mjs:309` and preventing orphan beads on rejection/revision!).
4. **Single HITL Gate (`GATE 1`) → Persist & Init After Approval:** Present the draft mini-plan + bead proposals + execution mode choice (`Sequential` vs `Parallel`) in ONE `AskUserQuestion` (`GATE 1` header). ONLY AFTER user approves `GATE 1`: Master writes `.oh-my-beads/history/<slug>/CONTEXT.md` and `.oh-my-beads/plans/plan.md`, calls `mcp__beads-village__init(team="oh-my-beads", leader=true)` + `add()` for each approved bead + `graph()`, and advances phase via `state-bridge.cjs`.
5. **Execution & Full SLP Review:** Workers implement → per-bead `[REVIEW-PLAN]` → seat(s) per `Risk: R0–R3` → Master `[ACCEPT]` → `done(id, msg="ACCEPT <candidate>")` (100% identical SLP hook enforcement!) → 1× Batch Verifier (`verifier`, `MODE: batch`).
6. **Closeout:** If all beads are `R0`/`R1`, send `[ROUND-REVIEW] <slug> 1` with `Mode: skipped-r0-r1` + `Reason:` (skips Phase 6.5 `code-reviewer`); if any bead is `R2`/`R3`, run Phase 6.5 per `OPT-04`. Send `[ROUND-CLOSE] <slug> 1`, write `WRAP-UP.md` + learnings (`OPT-07`), and set `--phase complete --active false`.

- **Strongest-Counterargument:** Skipping Scout Q&A risks building on an unclarified assumption if requirements were subtly ambiguous.
- **Reversal-Conditions:** If `architect` (`MODE: lite`) detects ambiguity, it returns `HANDBACK: Architect REOPEN_REQUEST` and Master automatically upgrades the session to Mr.Beads Full (Phase 1 Scout). If telemetry (`OPT-08`) shows Lite `CHANGES_REQUESTED` rate >25%, require Scout for `>3` files.
- **File Scope:**
  - create: `skills/master/references/lite-path.md`
  - modify: `skills/master/SKILL.md` (update line `143` Intent Classification table row + replace lines `159–166` Simple bullet with concise pointer to `${CLAUDE_SKILL_DIR}/references/lite-path.md` — net `<= 0` lines added, stays `<= 365/380`!)
  - modify: `agents/architect.md`, `skills/architect/SKILL.md` (add `MODE: lite` combined mini-plan + bead proposal contract)
  - modify: `scripts/core/subagent-stop.mjs` (recognize `MODE: lite` in `draftPlan` so Architect isn't falsely blocked for missing `plan.md` before Gate 1!)
- **Invariants & Guardrails:** `skills/master/SKILL.md <= 380` lines; every file in `skills/master/references/` MUST be named in `skills/master/SKILL.md` (`test/docs.test.mjs:35-46`); all 9 `<HARD-GATE>` needles preserved; `scripts/core/subagent-stop.mjs` host purity.
- **Impacted Tests & Fixtures:**
  - Update intentionally: none (add new test in `test/e2e-fix.test.mjs` for `architect` `MODE: lite` exemption).
  - Must stay green: `test/docs.test.mjs` (12/12), `test/e2e-fix.test.mjs` (B7), `test/pi/core-handback.test.mjs`.

---

### Track 3 (`OPT-03`): Mr.Beads Full — Discovery Reuse, Master-Written Synthesis & Streamlined Validation
- **Prerequisite Beads:** `AUD-17`, `AUD-20`, `AUD-22`
- **Priority:** `P1` | **Risk:** `R1` | **Labels:** `optimization, mr-beads, workflow`

**Problem & Waste:**
Mr.Beads Full scans the codebase twice (Phase 1 `explorer(map)` + Phase 2 `explorer(research)`), spends a second `opus/high` `scout` session purely to format `CONTEXT.md` from Q&A answers Master already holds, and runs redundant `plan-checker` in Phase 4 right after Gate 2 approval.

**Locked Design Decision:**
1. **Persist Phase 1 Discovery for Reuse:** Master writes Phase 1 `explorer(map)` + Scout codebase findings to `.oh-my-beads/plans/research.md`. In Phase 2, Master passes `research.md` directly to `architect` (`MODE: planning`) and spawns targeted `explorer(research)` subagents ONLY for explicit gaps not answered in `research.md` (0–2 Explorers instead of mandatory 2–4).
2. **Master-Written Synthesis (`CONTEXT.md`):** After Phase 1 Q&A completes with `<= 6` locked decisions, Master writes `.oh-my-beads/history/<slug>/CONTEXT.md` directly using `Write` (permitted under `<cwd>/.oh-my-beads/`), eliminating the second `scout` Synthesis spawn! Retain `scout` (`MODE: synthesis`, `model="sonnet"`) ONLY when Q&A produced `> 6` decisions or complex cross-domain trade-offs.
3. **Streamlined Phase 4 Validation:** When the plan passed Gate 2 with `0` revision cycles AND Phase 3 produced `< 5` beads, skip `plan-checker` and run a single-pass `bead-reviewer` (enforcing P1 Patterns 1–8) in parallel with `graph()` + `bv_insights()`. Keep full `plan-checker` + `bead-reviewer` for `>= 5` beads or revised plans.

- **Strongest-Counterargument:** Having Master write `CONTEXT.md` directly increases Master's own output tokens slightly and could omit subtle nuance on huge requirements.
- **Reversal-Conditions:** Threshold stays capped at `<= 6` decisions; above 6 decisions, Synthesis still delegates to `scout` (`sonnet`).
- **File Scope:**
  - modify: `skills/master/references/phase-1-requirements.md` (persist `research.md`; Master writes `CONTEXT.md` for `<= 6` decisions)
  - modify: `skills/master/references/phase-2-planning.md` (pass `research.md`; spawn `explorer(research)` only for gaps)
  - modify: `skills/master/references/phase-4-validation.md`, `skills/validating/SKILL.md` (skip redundant `plan-checker` on `< 5` beads with 0 Gate 2 revisions; run `bead-reviewer` in parallel with `graph()`/`bv_insights()`)
  - modify: `skills/master/SKILL.md:184-185,344` (in-place 0-net-line wording sync so Phase 1 summary & checklist reflect Master-written `CONTEXT.md` for `<= 6` decisions / Scout fallback for `> 6`)
- **Invariants & Guardrails:** Do NOT modify `skills/master/SKILL.md` `<HARD-GATE>` lines (`test/docs.test.mjs:103-119`); Master still NEVER reads/researches source code directly (`Read`/`Glob`/`Grep` on source code remains forbidden — Master only persists `explorer` output into `.oh-my-beads/plans/research.md` and writes `CONTEXT.md` from user Q&A!).
- **Impacted Tests & Fixtures:**
  - Update intentionally: none.
  - Must stay green: `test/docs.test.mjs` (12/12), `test/e2e-fix.test.mjs` (B5, B6).

---

### Track 4 (`OPT-04`): Pipelined Swarming Review + Conditional Phase 6.5
- **Prerequisite Beads:** `AUD-16`, `AUD-19`
- **Priority:** `P1` | **Risk:** `R2` | **Labels:** `optimization, mr-beads, slp`

**Problem & Waste:**
Swarming often waits for multiple Workers to finish before starting per-bead reviews, extending critical-path latency. Then Phase 6.5 unconditionally spawns 3 more seats (`code-reviewer` `opus`, `security-reviewer` `sonnet`, `reviewer` `learnings`) even when every bead was `R0`/`R1` and already passed per-bead review + Batch Verifier.

**Locked Design Decision:**
1. **Pipelined Per-Bead Review in Swarming:** As soon as ANY Worker in Swarming sends `[DONE] <id>` and releases locks, Master immediately freezes the candidate (`[REVIEW-PLAN] <id>`) and spawns its per-bead review seat(s) (`run_in_background=true`) while sibling Workers continue implementing independent beads. `[ACCEPT]` + `done()` happen per-bead as each review finishes, unlocking dependent beads immediately instead of stalling the whole wave.
2. **Conditional Phase 6.5:**
   - **Skip Phase 6.5 specialist spawns** when ALL beads in the current phase have `Risk: R0` or `Risk: R1` AND `< 4` beads share interfaces AND all passed per-bead review + Batch Verifier. Master MUST still send `[ROUND-REVIEW] <slug> <k>` with `Seats: none`, `Mode: skipped-r0-r1`, and a non-empty `Reason:` so `state-bridge.cjs:187-192` (`roundReviewWarning`) and Supervisor facts remain complete.
   - **Run Phase 6.5** whenever `>= 1` bead is `R2` or `R3` OR `>= 4` beads touch shared interfaces. Scope Phase 6.5 `code-reviewer` strictly to **cross-bead integration, shared contracts, and architectural coherence** (do not re-review isolated lines already approved per-bead). Run `code-reviewer` on `sonnet` for `R2` phases and escalate to `opus` ONLY when `>= 1` `R3` bead is present.

- **Strongest-Counterargument:** Skipping Phase 6.5 on `R1` phases could miss a subtle cross-bead interaction between two `R1` beads.
- **Reversal-Conditions:** Batch Verifier (`MODE: batch`) still runs full test/build integration across ALL beads in the phase; any Batch Verifier failure creates a P1 fix bead (`AUD-17`) and automatically triggers Phase 6.5.
- **File Scope:**
  - modify: `skills/swarming/SKILL.md` (pipelined `[DONE]` → immediate `[REVIEW-PLAN]` + background review seat)
  - modify: `skills/master/references/phase-6-review.md` (conditional Phase 6.5 trigger matrix + `[ROUND-REVIEW]` with `Seats: none`, `Mode: skipped-r0-r1`, `Reason:`)
  - modify: `skills/reviewer/SKILL.md` (align Step 4 with conditional Phase 6.5 & cross-bead integration focus)
  - modify: `scripts/core/post-tool-verifier.mjs:436` (record `mode: bodyField(body, "Mode") || ""` on `[ROUND-REVIEW]` so Supervisor facts capture `skipped-r0-r1`; `state-bridge.cjs:187-192` already accepts `cur.review` with no change needed)
- **Invariants & Guardrails:** SLP `done()` gate is untouched (every bead still passes per-bead review + `[ACCEPT]`); Batch Verifier still runs every phase; `docs.test.mjs` and `npm210.test.mjs` (`inbox(..., all=true)`) stay green.
- **Impacted Tests & Fixtures:**
  - Update intentionally: none.
  - Must stay green: `test/docs.test.mjs`, `test/guard.test.mjs`, `test/npm210.test.mjs`.

---

### Track 5 (`OPT-05`): Hybrid Supervisor (`$0` Deterministic Rule-Engine + Conditional LLM Escalation)
- **Prerequisite Beads:** `AUD-15`
- **Priority:** `P1` | **Risk:** `R3` | **Labels:** `optimization, supervisor, slp`

**Problem & Waste:**
Every `[ROUND-CLOSE]` currently launches a detached headless `claude -p --agent oh-my-beads:supervisor` (`opus / high`, up to `$1` and 180s), even when `facts.json` and `reviews/*.json` show a 100% clean round with zero anomalies.

**Locked Design Decision:**
Add a 2-tier Hybrid Supervisor architecture:
1. **Config (`scripts/config.mjs`):** Extend `DEFAULT_SUPERVISOR` with `mode: "hybrid"` (valid values: `"hybrid" | "always" | "deterministic"`).
2. **Deterministic Audit Module (`scripts/supervisor-audit.mjs`, create):** Pure Node.js, host-injected (`<50ms`, `$0`), inspects `facts.json`, `reviews/*.json`, `hook-health.json`, and `subagent-tracking.json` for all objective SLP anomalies using the **exact** emitted identifiers and fields from `scripts/supervisor-launch.mjs:216-241`, `scripts/review-state.mjs`, `scripts/core/subagent-stop.mjs`, `scripts/core/post-tool-verifier.mjs`, and `scripts/core/pre-tool-enforcer.mjs`:
   - Any `AP-1..AP-8` tag in `b.ap`
   - Any `riskFacts()` anomaly: `risk-below-bead-risk`, `missing-downgrade-reason`, `seats-below-minimum:*` (prefix match), `r0-reason-shorter-than-20`, `r0-skip-over-max-files` (plus `risk-invalid`/`risk-missing` once `AUD-15` lands)
   - Any review/hook fact anomaly: `forged-verdict`, `late-phase-seat`, `candidate-mismatch`, `counts-mismatch`, `out-of-scope-write`, `round-mismatch`, `malformed-counts` (from `AUD-06`), or `gate-blind` in `hook_health.facts`
   - Any bead with boolean `b.review_voided === true`, non-empty `b.ignored` (`b.ignored.length > 0`), or closed without recorded `ACCEPT` / missing planned seat
   - Any Peer stop with missing handback or `hook-health.json` errors
3. **Hybrid Dispatch (`scripts/supervisor-launch.mjs`):**
   - For `round-*` triggers when `cfg.mode !== "always"` (`"hybrid"` or `"deterministic"`), `startRun()` MUST run `buildFacts()` (still persisting `supervisor/<n>.facts.json` on disk for full auditability!) + `supervisor-audit.mjs` **BEFORE `preflight()`** (so clean rounds succeed at `$0` even on hosts without `claude` CLI auth; `preflight()` runs ONLY when escalating to headless LLM!).
   - If **0 anomalies/P1s** (or `mode === "deterministic"`): write `.oh-my-beads/history/<slug>/supervisor-<n>.md` immediately using the exact W5 report schema parsed by `classifyReport()` (`:196`) and `gateCheck()` (`:530`):
     `Supervisor-Report: <n>`, `Trigger: <trigger>`, `Feature: <slug>`, `Engine: deterministic`, `Status: COMPLETE`, `P1-Count: <n>`, `P2-Count: <n>`, `P3-Count: <n>`, canonical `S<n>-F<k>` finding IDs (if any), full facts table, and `END-OF-REPORT`. Record `status: "COMPLETE", engine: "deterministic"` in `supervisor.json` (using `"COMPLETE"` from `TERMINAL`, NEVER `"DONE"`, so `gateCheck()` enforces P1s and `killRuns()` never clobbers finished runs!).
   - If **`>= 1` anomaly/P1** AND `mode === "hybrid"`: run `preflight()` and escalate to headless `claude -p --agent oh-my-beads:supervisor` (using `getModelForRole("supervisor")` = `sonnet` under `balanced` profile), pre-attaching the deterministic findings in `facts.json` so LLM focuses only on root-cause synthesis & transcript audit.
   - When `supervisor.mode === "always"` OR user explicitly runs `/oh-my-beads:supervise`: always run LLM Supervisor as before.

- **Strongest-Counterargument:** A purely deterministic pre-filter cannot detect subtle semantic anti-patterns hidden only inside raw `.jsonl` transcripts (e.g., Master subtly steering a Reviewer without triggering `AP1_RE`).
- **Reversal-Conditions:** Users wanting transcript-level LLM auditing on every clean round set `"supervisor": { "mode": "always" }` in `~/.oh-my-beads/config.json`, or run `/oh-my-beads:supervise` manually at any time. Gate runs (when `"gate"` is in `supervisor.at`) continue to work identically.
- **File Scope:**
  - create: `scripts/supervisor-audit.mjs`
  - modify: `scripts/config.mjs` (`DEFAULT_SUPERVISOR.mode = "hybrid"`, merge validation)
  - modify: `scripts/supervisor-launch.mjs` (for `round-*` with `mode !== "always"`, run `buildFacts()` + `supervisor-audit.mjs` BEFORE `preflight()`; write W5-compliant `Status: COMPLETE` deterministic report; escalate to headless LLM on anomalies)
  - modify: `AGENTS.md`, `skills/doctor/SKILL.md` (document `supervisor.mode`)
- **Invariants & Guardrails:** Host purity (all fs/clock/env via `host`); `supervisor.json` terminal status MUST be in `TERMINAL = ["COMPLETE", "PARTIAL", "FAILED", "TIMEOUT"]` (`scripts/supervisor-launch.mjs:60`, pinned by `test/pi/core-isolation.test.mjs:351`); deterministic report MUST carry `Supervisor-Report: <n>`, `Status: COMPLETE`, `P1-Count:`, `S<n>-F<k>` IDs, and `END-OF-REPORT`; Master still NEVER spawns or controls Supervisor.
- **Impacted Tests & Fixtures:**
  - Update intentionally: `test/supervisor.test.mjs:407` (clean `[ROUND-CLOSE]` produces deterministic `Status: COMPLETE` report under default `mode: "hybrid"`, plus add explicit tests for anomaly escalation under `"hybrid"` and unconditional launch under `mode: "always"`), `test/supervisor.test.mjs:443,462` (exact `JSON.stringify(c.supervisor)` assertions updated to include `"mode":"hybrid"`).
  - Must stay green: `test/supervisor.test.mjs` (all 28 existing assertions + new hybrid cases), `test/pi/core-isolation.test.mjs:328-351` (`DEFAULT_SUPERVISOR` & `TERMINAL` immutability).

---

### Track 6 (`OPT-06`): Model & Effort Profiles (`balanced` / `max` / `economy`) + Mode-Aware Role Routing
- **Prerequisite Beads:** `AUD-26` (and coordinates with `OPT-05` for `supervisor` model)
- **Priority:** `P1` | **Risk:** `R2` | **Labels:** `optimization, config, cost`

**Problem & Waste:**
`scripts/config.mjs:30-44` hardcodes `opus` on 5 roles (`master`, `scout`, `architect`, `code-reviewer`, `supervisor`) with no profile switcher and no mode-level routing (`architect` Planning vs Decomposition both burn `opus`).

**Locked Design Decision:**
1. Add `MODEL_PROFILES` (`"balanced"`, `"max"`, `"economy"`) and `DEFAULT_PROFILE = "balanced"` in `scripts/config.mjs`, with `loadConfig()` resolving `profile` first, then merging explicit user `models` overrides key-by-key on top:
   - **`balanced` (new default):**
     - `master: "sonnet"`, `scout: "sonnet"`, `fast-scout: "haiku"`, `architect: "opus"` (Planning) / `"sonnet"` (Decomposition, Testcases, Lite via mode override), `worker: "sonnet"`, `reviewer: "sonnet"`, `explorer: "haiku"`, `executor: "sonnet"`, `verifier: "sonnet"`, `code-reviewer: "sonnet"` (`opus` when `R3` escalated), `security-reviewer: "sonnet"`, `test-engineer: "sonnet"`, `supervisor: "sonnet"`.
   - **`max` (legacy full-Opus):** `master/scout/architect/code-reviewer/supervisor: "opus"`, `explorer: "haiku"`, others `"sonnet"`.
   - **`economy`:** `architect: "sonnet"`, `explorer/fast-scout: "haiku"`, others `"sonnet"`.
2. **Explicit Precedence & `loadConfig()` / `getModelForRole()` Contract:**
   - `loadConfig(host)` returns `{ profile, models, supervisor, enforce, review }`, where `profile` is `"balanced" | "max" | "economy"` (default `"balanced"`).
   - Internally, `scripts/config.mjs` keeps a private helper (e.g., `loadConfigWithMeta(host)` returning `{ config, explicitModels }`) that records the exact map of valid `models[role]` keys explicitly set in `config.json`, so `getModelForRole()` can cleanly distinguish an explicit user override (e.g., `models: { architect: "opus" }`) from a merged `balanced` default!
   - `getModelForRole(role, hostOrOpts?)` (backward-compatible: accepts `host` OR `{ host, mode, risk }`) resolves in strict priority order:
     1. Explicit user `config.json` `explicitModels[role]` override (ALWAYS wins over profile & mode/risk rules).
     2. Profile mode/risk rule:
        - Under `balanced`: `architect` with `mode` in `["decomposition", "testcases", "lite"]` → `"sonnet"` (`"planning"` / `"planning-revision"` → `"opus"`); `code-reviewer` with `risk === "R3"` → `"opus"` (else `"sonnet"`); `executor` with `mode === "trivial"` → `"haiku"`.
        - Under `max`: no downgrades (`architect` & `code-reviewer` stay `"opus"`).
        - Under `economy`: no `opus` escalations (`R3` stays `"sonnet"`; `executor` with `mode === "trivial"` → `"haiku"`).
     3. `MODEL_PROFILES[profile][role]` (with `DEFAULT_MODELS = MODEL_PROFILES[DEFAULT_PROFILE]`).
     4. Fallback `"sonnet"`.
3. **Silent Default Formatting in Prompt Hooks:**
   - `scripts/core/keyword-detector.mjs` (`buildModelConfigSection`, `:88-102`) MUST return `""` when `profile === DEFAULT_PROFILE` AND no explicit user `models` overrides differ from `DEFAULT_MODELS` (preserving all default `kd-*` golden fixtures in `test/pi/fixtures/context/cc-golden.json`). When `profile !== DEFAULT_PROFILE` or custom overrides exist, display active `profile` + overrides.
   - `scripts/core/session-start.mjs:380-388` compares `config.models[role] !== DEFAULT_MODELS[role]` (and shows `profile=<p>` if non-default).

- **Strongest-Counterargument:** Flipping default `master`/`scout`/`supervisor` from `opus` to `sonnet` might slightly reduce orchestration reasoning on ultra-complex ambiguous features.
- **Reversal-Conditions:** `architect` Planning stays `opus` in `balanced` (where architectural reasoning actually happens), `code-reviewer` escalates to `opus` on `R3`, and any user can switch to `"profile": "max"` in `~/.oh-my-beads/config.json` without changing plugin code.
- **File Scope:**
  - modify: `scripts/config.mjs` (`MODEL_PROFILES`, `DEFAULT_PROFILE`, `DEFAULT_MODELS`, `loadConfig`, `getModelForRole`)
  - modify: `scripts/core/keyword-detector.mjs` (`buildModelConfigSection` stays `""` on default `balanced` with no overrides; displays non-default profile/overrides)
  - modify: `scripts/core/session-start.mjs:380-388` (profile-aware custom model banner)
  - modify: `skills/master/SKILL.md` (Spawn Table model column notes `balanced` defaults — zero net line increase, stays `<= 365/380`!)
  - modify: `skills/setup/SKILL.md`, `AGENTS.md`
- **Invariants & Guardrails:** Host purity (`loadConfig(host)` reads only `host.env`/`host.homeDir`); `DEFAULT_MODELS` and `MODEL_PROFILES` remain `Object.freeze`'d (`test/pi/core-isolation.test.mjs:328-339`); backward-compatible `getModelForRole(role, host)` signature when 2nd arg is a host object.
- **Impacted Tests & Fixtures:**
  - Update intentionally:
    - `test/run-tests.mjs:4171,4174,4187` (assert `balanced` defaults: `master === "sonnet"`, `fast-scout === "haiku"`, `scout === "sonnet"`, plus add explicit `profile: "max"` test verifying `opus`)
    - `test/run-tests.mjs:4595-4609,4639-4652` (update test override fixture from `master: "sonnet"` to `master: "opus"` so both `master` and `worker` genuinely override `balanced` defaults)
    - `test/supervisor.test.mjs:439-456` (assert `balanced` default `models.supervisor === "sonnet"`, plus `profile: "max"` → `"opus"`)
    - `test/pi/core-isolation.test.mjs:236,347` (assert `balanced` default `models.master === "sonnet"` and immutability of `MODEL_PROFILES` / `DEFAULT_MODELS`)
    - `test/pi/fixtures/context/cc-golden.json:263-269` (`ss-model-config` fixture updated for `balanced` `DEFAULT_MODELS`)
  - Must stay green: all `kd-*` fixtures in `test/pi/fixtures/context/cc-golden.json`, `test/pi/core-isolation.test.mjs` (immutability), `test/pi/host-helpers.test.mjs:130`, `test/docs.test.mjs`.

---

### Track 7 (`OPT-07`): Compounding Fast-Path (4 Analysts → 1 Consolidated Analyst / 0 on Clean Runs)
- **Prerequisite Beads:** `AUD-23`
- **Priority:** `P2` | **Risk:** `R1` | **Labels:** `optimization, mr-beads, compounding`

**Problem & Waste:**
Phase 7 (`skills/compounding/SKILL.md:87-180`) unconditionally spawns 4 parallel `oh-my-beads:explorer` (`model="sonnet"`) analysts even for small or clean sessions — multiplying cold-start context duplication by 4×.

**Locked Design Decision:**
Replace Phase 7's 4-analyst fan-out in `skills/compounding/SKILL.md` with a 2-tier fast-path that still preserves the compounding HARD-GATE (a learnings file is ALWAYS written):
1. **Clean Fast Wrap-Up (0 analyst subagents):** When the session had `0` P1 findings, `0` Worker `CHANGES_REQUESTED` retries, `0` debug notes, and `<= 3` beads, Master writes `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` (noting clean run + key decisions) and `WRAP-UP.md` directly — zero subagent spawns.
2. **Consolidated Single Analyst (1 subagent):** When the session had `>= 1` P1 finding, retry, debug note, or `> 3` beads, Master spawns **1** `oh-my-beads:explorer` (`model="sonnet"`, `MODE: analysis`) covering all 4 sections (Patterns, Decisions, Failures, Exit Audit) in a single structured `HANDBACK: Scout DONE` pass instead of 4 separate spawns.

- **Strongest-Counterargument:** One analyst reading all 4 categories might be slightly less thorough than 4 dedicated analysts on a massive 20-bead multi-phase feature.
- **Reversal-Conditions:** If a session spans `>= 3` phases AND `>= 10` beads, allow Master to optionally split into 2 analysts (Failures+Exit Audit, Patterns+Decisions).
- **File Scope:**
  - modify: `skills/compounding/SKILL.md` (replace 4-analyst Phase 2 with Clean Fast Wrap-Up / 1 Consolidated Analyst)
  - modify: `skills/master/references/phase-7-summary.md` (align Phase 7 instructions)
  - modify: `skills/master/SKILL.md:103` (update Spawn Table row text: `1 consolidated compounding analyst` — 0 net lines added)
- **Invariants & Guardrails:** Preserve both `<HARD-GATE>` blocks in `skills/compounding/SKILL.md:46-63` (learnings always written; 3-gate skill promotion); keep `skills/master/SKILL.md <= 380` lines.
- **Impacted Tests & Fixtures:**
  - Update intentionally: none.
  - Must stay green: `test/docs.test.mjs` (12/12).

---

### Track 8 (`OPT-08`): Session Cost/Latency Telemetry & Reproducible A/B Benchmark Harness
- **Prerequisite Beads:** `OPT-01`, `OPT-02`, `OPT-05`, `OPT-06`
- **Priority:** `P2` | **Risk:** `R1` | **Labels:** `optimization, telemetry, benchmarks`

**Problem & Waste:**
Without standardized per-session telemetry (spawn counts, model mix, wall-clock duration, first-pass ACCEPT rate, deterministic vs LLM Supervisor ratio), optimization gains cannot be objectively verified or guarded against regression.

**Locked Design Decision:**
1. Record lightweight telemetry fields in `subagent-tracking.json` (`model: input.model ?? getModelForRole(role, host)` in `subagent-tracker.mjs` since CC `SubagentStart` stdin does not include `model`; `duration_ms: host.now() - Date.parse(agent.started_at)` in `subagent-stop.mjs`) and expose a `metrics` JSON summary in `scripts/state-tools/state-bridge.cjs status`: total spawns by role/model, total wall-clock elapsed ms, per-bead retry count, first-pass ACCEPT rate (`beads accepted on Round 1 / total beads`), and Supervisor engine breakdown (`deterministic` vs `llm`).
2. Create a reproducible 3-scenario A/B benchmark protocol at `.oh-my-beads/plans/benchmark-protocol.md` (Scenario A: 1-file bug via Mr.Fast Turbo; Scenario B: 3-file feature via Mr.Beads Lite; Scenario C: 8-file complex feature via Mr.Beads Full), using `state-bridge.cjs status` `metrics` JSON to compare `profile: "max" + supervisor.mode: "always"` vs `profile: "balanced" + supervisor.mode: "hybrid"`.

- **Strongest-Counterargument:** Adding telemetry writes to hooks could add latency if it performs extra fs scans.
- **Reversal-Conditions:** Compute summary metrics lazily on `state-bridge.cjs status` read (zero extra writes on hot PreToolUse/PostToolUse paths; `subagent-tracker.mjs` / `subagent-stop.mjs` only record `model` and `duration_ms` on already-written rows!).
- **File Scope:**
  - modify: `scripts/core/subagent-tracker.mjs`, `scripts/core/subagent-stop.mjs` (record `model` + `duration_ms` on existing tracking rows)
  - modify: `scripts/state-tools/state-bridge.cjs` (compute & display `metrics` summary in `status` subcommand)
  - create: `.oh-my-beads/plans/benchmark-protocol.md` (3-scenario A/B protocol & KPI template)
- **Invariants & Guardrails:** Host purity in `scripts/core/*` (use `host.now()` for `duration_ms`); zero extra disk I/O in `pre-tool-enforcer.mjs`.
- **Impacted Tests & Fixtures:**
  - Update intentionally: none (additive fields in `state-bridge.cjs status` & `subagent-tracking.json`).
  - Must stay green: `test/run-tests.mjs`, `test/pi/core-lifecycle.test.mjs`, `test/pi/core-handback.test.mjs`.

---

## 3. Dependency DAG & Rollout Waves

| Track | Depends On (`AUD-*` prerequisites) | Depends On (`OPT-*`) | Target Wave |
|---|---|---|---|
| `OPT-01` (Mr.Fast v2) | `AUD-01`, `AUD-03`, `AUD-04`, `AUD-05`, `AUD-11` | — | Wave 2 (after Audit Wave 1 + `AUD-11`) |
| `OPT-02` (Mr.Beads Lite) | `AUD-01`, `AUD-22` | — | Wave 2 |
| `OPT-03` (Discovery Reuse + Master Synthesis + Fast Val) | `AUD-17`, `AUD-20`, `AUD-22` | — | Wave 2 |
| `OPT-04` (Pipelined Swarming + Conditional 6.5) | `AUD-16`, `AUD-19` | — | Wave 2 |
| `OPT-05` (Hybrid Supervisor `$0` Rule-Engine) | `AUD-15` | — | Wave 1 (after `AUD-15`) |
| `OPT-06` (Model/Effort Profiles `balanced`/`max`/`economy`) | `AUD-26` | `OPT-05` | Wave 2 |
| `OPT-07` (Compounding Fast-Path 4→1/0) | `AUD-23` | — | Wave 2 |
| `OPT-08` (Telemetry & A/B Benchmark Protocol) | — | `OPT-01`, `OPT-02`, `OPT-05`, `OPT-06` | Wave 3 |

---

## 4. Verification Strategy
- Every `OPT-*` bead must pass its targeted fast unit test(s) plus `node test/docs.test.mjs`, `npm test`, and `npm run test:pi`.
- Final validation runs the 3-scenario A/B benchmark (`OPT-08`) comparing `profile: "max" + supervisor.mode: "always"` against `profile: "balanced" + supervisor.mode: "hybrid"` and records USD cost, wall-clock duration, and First-pass ACCEPT rate.

---

## 5. Independent Review Log

### Round 1 (`Independent Plan Reviewer — Round 1`: `P1=3, P2=5, P3=3`)
All 11 findings fixed before Round 2 re-review:
- **[P1-1] `OPT-05` `TERMINAL` status & W5 headers:** Changed `status: "DONE"` → `status: "COMPLETE"` (valid `TERMINAL` member in `supervisor-launch.mjs:60`, pinned by `test/pi/core-isolation.test.mjs:351`) and required full W5 headers (`Supervisor-Report: <n>`, `Status: COMPLETE`, `P1-Count:`, `S<n>-F<k>`, `END-OF-REPORT`).
- **[P1-2] `OPT-06` `session-start.mjs` & `cc-golden.json`:** Added `scripts/core/session-start.mjs:380-388` and `test/pi/fixtures/context/cc-golden.json:263-269` (`ss-model-config`) to File Scope & Impacted Tests; locked `buildModelConfigSection()` to return `""` on default `balanced` with no overrides (preserving `kd-*` golden fixtures).
- **[P1-3] `OPT-01` `AUD-11` dep & `test/guard.test.mjs:1231`:** Added `AUD-11` prerequisite to `OPT-01` (sequenced after `AUD-11` in DAG) and required inline-brief matcher to accept `Root cause:` (preserving `test/guard.test.mjs:1231`).
- **[P2-1] `OPT-05` `preflight()` order, `test/supervisor.test.mjs:443,462`, exact `riskFacts`:** Added `test/supervisor.test.mjs:443,462`; moved `buildFacts()` + `supervisor-audit.mjs` BEFORE `preflight()`; replaced `r0-skip-invalid` with exact `r0-reason-shorter-than-20` & `r0-skip-over-max-files`.
- **[P2-2] `OPT-02` pre-approval persistence & `--feature`/`slp`:** Moved `CONTEXT.md`/`plan.md` writes and `init()`/`add()` strictly AFTER `GATE 1` approval (preserving B7); added `--feature <slug>` and `"slp": true` to Phase 0 Lite `state-bridge.cjs write`.
- **[P2-3] `OPT-06` `test/run-tests.mjs:4174` & precedence:** Added `test/run-tests.mjs:4174` (`fast-scout`); locked exact 4-tier `getModelForRole()` precedence and `loadConfig()` `profile` field.
- **[P2-4] `OPT-01` CC-only Conditional Verifier:** Explicitly scoped Conditional Light Verify (`verifier`) to CC-only to preserve `pi/extension/toolmap.ts:267-271` C3 Exact sets.
- **[P2-5] `OPT-04` `[ROUND-REVIEW]` `Seats: none` & `post-tool-verifier.mjs:436`:** Required `Seats: none` + `Mode: skipped-r0-r1` + `Reason:`, added `mode` capture in `post-tool-verifier.mjs:436`, dropped unnecessary `state-bridge.cjs`.
- **[P3-1..3]:** Specified `model: input.model ?? getModelForRole(role, host)` & locked `.oh-my-beads/plans/benchmark-protocol.md` only in `OPT-08`; added 0-net-line sync of `skills/master/SKILL.md:184-185,344` in `OPT-03`.

### Round 2 (`Independent Plan Reviewer — Round 2`: `P1=0, P2=3, P3=1`)
All 4 findings fixed before Round 3 re-review:
- **[P2-1] `OPT-05` exact emitted facts & `facts.json` persistence:** Replaced nonexistent fact names with exact codebase identifiers (`risk-below-bead-risk`, `missing-downgrade-reason`, `seats-below-minimum:*`, `r0-reason-shorter-than-20`, `r0-skip-over-max-files`, `forged-verdict`, `late-phase-seat`, `candidate-mismatch`, `counts-mismatch`, `out-of-scope-write`, `round-mismatch`, `gate-blind` in `hook_health.facts`, plus boolean `b.review_voided === true` and `b.ignored.length > 0`) and required `supervisor/<n>.facts.json` to always be written on deterministic runs.
- **[P2-2] `OPT-06` `test/run-tests.mjs:4595-4609,4639-4652`:** Added both override-display tests to Impacted Tests (`Update intentionally`).
- **[P2-3] `OPT-06` Tier 1 vs Tier 2 precedence:** Added internal `loadConfigWithMeta(host)` returning `explicitModels` so `getModelForRole()` cleanly distinguishes explicit user overrides from merged profile defaults.
- **[P3-1] `OPT-02` `skills/master/SKILL.md:143`:** Added line `143` Intent Classification table row (0 net lines) to `OPT-02` File Scope.

### Round 3 (`Independent Plan Reviewer — Round 3`: `VERDICT: APPROVE`, `P1=0, P2=0, P3=0`)
- Verified all Round 1 & Round 2 fixes against the codebase (`scripts/`, `skills/`, `agents/`, `test/`, `test/pi/`, `AUD-01..27`, `ohmybeads-0lz`). Zero remaining defects; approved for bead breakdown.
