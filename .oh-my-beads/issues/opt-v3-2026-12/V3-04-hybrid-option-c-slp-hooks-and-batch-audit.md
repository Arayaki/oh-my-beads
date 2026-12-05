# V3-04: Hybrid Option C SLP Hook Enforcement (`R2` `reviewer` `Commands:`, `SEAT_MIN` & Round-Keyed Batch Verifier Audit)

- **Bead ID:** `ohmybeads-yc1.4`
- **Parent Epic:** `ohmybeads-yc1`
- **Priority:** `P1`
- **Type:** `feature`
- **Risk:** `R3`
- **Disposition:** `Engineer`
- **Prerequisite Deps:** None (`Wave 1`, parallel with `V3-01`)

---

## 1. Context & Baseline
In `OMB v2`, `SEAT_MIN` (`scripts/supervisor-launch.mjs:210`) requires both `reviewer` and `verifier` on every `R2` bead, even though `agents/reviewer.md:81,108` already has read-only `Bash` and `Commands:` support, and Phase 6 immediately runs `Batch Verifier` (`verifier`, `MODE: batch`) on the full phase test suite. However, `Batch Verifier` currently has **zero hook tracking or audit enforcement** in `hook-health.json` or `scripts/supervisor-audit.mjs`, and `subagent-stop.mjs:293-297` only requires `Commands: <cmd> => exit <n>` on `role === "verifier"`.

## 2. Locked Design Decision (Hybrid Option C — Resolves Round 1 P1-1 & Round 2 P1-1/P1-2)
1. **Update `SEAT_MIN` (`scripts/supervisor-launch.mjs:210`):**
   ```js
   const SEAT_MIN = { R0: [], R1: ["reviewer"], R2: ["reviewer"], R3: ["reviewer", "verifier", "security-reviewer"] };
   ```
   (`R3` retains full 3-seat per-bead enforcement; `R2` drops the redundant second per-bead `verifier` spawn while keeping command-verified proof below.)
2. **Pure `validateHandback()` `R2` `Commands:` Enforcement (`scripts/core/subagent-stop.mjs`):**
   - **CRITICAL (`CONTRACTS C6` & `test/pi/core-handback.test.mjs`):** Keep `validateHandback(text, assignedRole, verifiedMode, binding)` and `handbackProblems()` **100% pure** (ZERO `stateDir`, ZERO filesystem I/O!).
   - Pass `beadRisk` through `binding?.risk` (or an optional parameter `{ beadRisk }`).
   - Populate `beadRisk` in `handleCc()` (and `handlePi()` for pi parity) by reading `readReview(stateDir, bead)?.risk` before calling `validateHandback()`.
   - When `role === "reviewer"` (`MODE: review`) returns `APPROVE` or `FINDINGS` AND `beadRisk === "R2"`, require at least one `"Commands:"` line matching `CMD_LINE_RE` (`<cmd> => exit <n>`). If missing, push:
     `'HANDBACK: R2 reviewer needs at least one "Commands:" line "<cmd> => exit <n>".'`
3. **Round-Keyed `verifier (MODE: batch)` Hook Tracking (`scripts/core/subagent-stop.mjs`):**
   - In `handleCc()` (and `handlePi()` if applicable), when `role === "verifier"` completes with `verifiedMode === "batch"` (or `MODE: batch`), extract the trailing round/phase key `<k>` from `hb.field("Phase-Review")` (e.g. `my-slug 2` → `"2"`, default `"1"`).
   - Record into `hook-health.json` via `updateHealth(stateDir, ...)`:
     ```js
     h.batch_verifiers = h.batch_verifiers || {};
     h.batch_verifiers[k] = {
       result: hb.result,
       commands_ok: CMD_LINE_RE.test(hb.block("Commands") || ""),
       phase_review: hb.field("Phase-Review") || "",
       ts: new Date(host.now()).toISOString(),
     };
     ```
   - Keying by round `<k>` guarantees Phase 1's `APPROVE` NEVER satisfies Phase 2's `[ROUND-CLOSE] <slug> 2`!
4. **Deterministic Batch Verifier Audit (`scripts/supervisor-audit.mjs`):**
   - In `auditFacts(facts)` on any `round-<k>` trigger (`/^round-(\d+)$/.exec(facts.trigger)`): if any bead in `facts.beads` has non-R0 risk (`risk && risk !== "R0"`), check `facts.hook_health?.batch_verifiers?.[k]`:
     - If missing → push P1 finding `missing-batch-verifier` (`ap: "AP-8"`, escalates `hybrid` Supervisor to LLM).
     - If present but `result !== "APPROVE"` or `commands_ok !== true` → push P1 finding `batch-verifier-failed` (`ap: "AP-4"`, escalates `hybrid` Supervisor to LLM).
   - Note: `buildFacts()` in `scripts/supervisor-launch.mjs` already copies `readHealth(S)` into `facts.hook_health`; verify `batch_verifiers` passes through cleanly.
5. **Update Docs & Existing Tests (`test/supervisor.test.mjs`, `AGENTS.md`):**
   - Update `AGENTS.md` `R2` seats table (`reviewer` with targeted `Verify Commands`) and Batch Verifier audit description.
   - Update `test/supervisor.test.mjs` `OPT-05 #1` (line `654`), `#3` (line `688`), and `#5` (line `718`) fixtures to include `batch_verifiers: { "1": { result: "APPROVE", commands_ok: true } }` (and update any `R2` `SEAT_MIN` assertions in `test/supervisor.test.mjs` / `test/guard.test.mjs`).

## 3. Affected Files
- `scripts/supervisor-launch.mjs` (`SEAT_MIN` line `210`, verify `buildFacts` preserves `hook_health.batch_verifiers`)
- `scripts/supervisor-audit.mjs` (`auditFacts`: `missing-batch-verifier` & `batch-verifier-failed` P1 rules keyed by `round-<k>`)
- `scripts/core/subagent-stop.mjs` (pure `binding?.risk` `R2` `Commands:` check; `handleCc()`/`handlePi()` `readReview` lookup & `batch_verifiers[k]` recording via `updateHealth`)
- `AGENTS.md` (R2 seats row & Batch Verifier hook audit note)
- `test/supervisor.test.mjs` (`OPT-05 #1/#3/#5` fixtures + `SEAT_MIN` + new `missing-batch-verifier`, `batch-verifier-failed`, and multi-phase stale Phase-1→Phase-2 tests)
- `test/pi/core-handback.test.mjs` (pure `validateHandback` tests for `R2` `reviewer` `Commands:` required vs `R1` not required)
- `test/guard.test.mjs` (CC hook integration tests for `R2` `reviewer` `Commands:` block/allow & `verifier (MODE: batch)` `hook-health.json` recording)

## 4. Implementation Plan
1. Edit `scripts/supervisor-launch.mjs:210` to update `SEAT_MIN.R2` to `["reviewer"]`. Confirm `buildFacts()` includes `hook_health.batch_verifiers`.
2. Edit `scripts/core/subagent-stop.mjs`:
   - Keep `validateHandback()` / `handbackProblems()` strictly pure; read `beadRisk = binding?.risk || ""` and enforce `CMD_LINE_RE` on `hb.block("Commands")` when `role === "reviewer" && mode === "review" && beadRisk === "R2" && (hb.result === "APPROVE" || hb.result === "FINDINGS")`.
   - In `handleCc()` and `handlePi()`: when `role === "reviewer"` and a `bead` ID is known, pass `risk: readReview(stateDir, bead)?.risk || ""` inside `binding`.
   - In `handleCc()` and `handlePi()`: when `role === "verifier"` and `mode === "batch"`, extract round key `<k>` from `hb.field("Phase-Review")` (trailing integer, fallback `"1"`) and persist `h.batch_verifiers[k]` via `updateHealth`.
3. Edit `scripts/supervisor-audit.mjs`:
   - Add `missing-batch-verifier` (P1) and `batch-verifier-failed` (P1) checks in `auditFacts(facts)` for non-R0 `round-<k>` triggers using `facts.hook_health?.batch_verifiers?.[k]`.
4. Update `AGENTS.md` to document Hybrid Option C `R2` seats & Batch Verifier auditability.
5. Update `test/supervisor.test.mjs`, `test/pi/core-handback.test.mjs`, and `test/guard.test.mjs` with all concrete test cases below.

## 5. Invariants & Guardrails
- `scripts/core/subagent-stop.mjs` MUST remain **100% host-pure** (`test/pi/core-isolation.test.mjs` & `test/pi/core-handback.test.mjs` MUST pass with zero direct `fs`/`process`/`Date.now` calls in pure helpers).
- `pi/extension/toolmap.ts` MUST NOT be modified.
- Keep `"learnings"` in `subagent-stop.mjs:288` so `test/guard.test.mjs:1240,1947` stays green.
- `R3` MUST keep full 3-seat minimum `["reviewer", "verifier", "security-reviewer"]`.

## 6. Impacted Tests & Fixtures
- `test/supervisor.test.mjs` (`OPT-05 #1`, `#3`, `#5` fixtures + `SEAT_MIN` + new batch verifier tests)
- `test/pi/core-handback.test.mjs` + `test/pi/core-isolation.test.mjs`
- `test/guard.test.mjs`
- Full `npm test && npm run test:pi`

## 7. Concrete Test Cases
1. Pure `validateHandback()` in `test/pi/core-handback.test.mjs`:
   - `reviewer` (`MODE: review`) with `binding.risk = "R2"` and NO `Commands:` → blocked with `R2 reviewer needs at least one "Commands:"`.
   - `reviewer` (`MODE: review`) with `binding.risk = "R2"` and `Commands:\n- npm test => exit 0` → allowed.
   - `reviewer` (`MODE: review`) with `binding.risk = "R1"` and NO `Commands:` → allowed (unchanged).
2. `test/guard.test.mjs`:
   - CC `subagent-stop.mjs` reads `reviews/<id>.json` (`risk: "R2"`), blocks `reviewer` missing `Commands:`, allows when present.
   - CC `subagent-stop.mjs` on `verifier` (`MODE: batch`, `Phase-Review: feat 2`, `APPROVE`, valid `Commands:`) writes `hook_health.batch_verifiers["2"]` with `{ result: "APPROVE", commands_ok: true }`.
3. `test/supervisor.test.mjs`:
   - `R2` bead with `seats: ["reviewer"]` emits ZERO `seats-below-minimum` facts; `R3` bead missing `verifier` still emits `seats-below-minimum:verifier`.
   - Non-R0 `round-1` with no `batch_verifiers["1"]` emits P1 `missing-batch-verifier` and escalates `hybrid` Supervisor.
   - Non-R0 `round-2` with ONLY `batch_verifiers["1"]` (`APPROVE`) STILL emits P1 `missing-batch-verifier` (no stale Phase 1 carry-over!).
   - Non-R0 `round-1` with `batch_verifiers["1"] = { result: "FINDINGS", commands_ok: true }` emits P1 `batch-verifier-failed`.
   - R0-only round with no `batch_verifiers` stays `clean: true` (`0` P1s).

## 8. Verify Commands
```bash
node test/supervisor.test.mjs && node test/guard.test.mjs && node --test test/pi/core-handback.test.mjs test/pi/core-isolation.test.mjs
npm test && npm run test:pi
```

## 9. Acceptance Criteria
- [ ] `SEAT_MIN.R2` is `["reviewer"]`; `SEAT_MIN.R3` remains `["reviewer", "verifier", "security-reviewer"]`
- [ ] Pure `validateHandback()` enforces `Commands:` on `R2` `reviewer` via `binding.risk` (CC + pi parity, host-pure)
- [ ] Round-keyed `hook_health.batch_verifiers[k]` recorded on `verifier (MODE: batch)` and audited as P1 by `supervisor-audit.mjs` on non-R0 rounds
- [ ] `test/supervisor.test.mjs`, `test/guard.test.mjs`, `test/pi/core-handback.test.mjs`, `npm test`, and `npm run test:pi` 100% green

Risk: R3 | Disposition: Engineer
