# V3-05: Phase 6/6.5 Review Deduplication, Parallel `Batch Verifier + code-reviewer` & Prompt-Cache Prefix Stability

- **Bead ID:** `ohmybeads-yc1.5`
- **Parent Epic:** `ohmybeads-yc1`
- **Priority:** `P1`
- **Type:** `feature`
- **Risk:** `R2`
- **Disposition:** `Engineer`
- **Prerequisite Deps:** `V3-04` (`ohmybeads-yc1.4`) — runs in `Wave 2` in parallel with `V3-02` (`V3-05` owns `skills/master/SKILL.md` in Wave 2)

---

## 1. Context & Baseline
In `OMB v2`, Scenario C (4 beads: 2 R1, 1 R2, 1 R3) spawns `10–11` review/verify agents (`2.5–2.75:1` Review/Code ratio):
- `phase-6-review.md:85-87` and `review-agent-prompts.md:4-5` mandate a sequential `reviewer (MODE: learnings, sonnet)` spawn after `code-reviewer`/`security-reviewer` that duplicates Phase 7 compounding.
- `Batch Verifier` runs sequentially *before* Phase 6.5 even on `R2`/`R3` phases that always run Phase 6.5 anyway (wasting 15–45s wall-clock).
- Phase 6.5 `security-reviewer` runs unconditionally on every `R2`/`R3` phase even when `R3` beads already passed per-bead `security-reviewer` — yet naively skipping it would drop `Test & Verification Adequacy` (`review-agent-prompts.md:99-120`).
- Parallel Phase 6/6.5 seats place seat-specific `Mandate` *before* shared `CONTEXT.md` / `plan.md` / diff, busting prompt-cache prefixes across parallel seats.

## 2. Locked Design Decision (Resolves Round 1 P1-2 + Expert Levers #1, #3, #6)
1. **Sync `R2` Per-Bead Review Docs (`skills/master/SKILL.md:269`, `agents/reviewer.md`, `skills/reviewer/SKILL.md`):**
   - `R2` minimum seat is `reviewer` (matching `V3-04` `SEAT_MIN`), required to execute the bead's targeted `Verify Commands` and include `Commands: <cmd> => exit <n>` in its handback. `R3` retains `reviewer`, `verifier`, `security-reviewer`.
2. **Remove Sequential Phase 6.5 `reviewer (MODE: learnings)` (Lever #1):**
   - Remove `reviewer (MODE: learnings)` from `skills/master/SKILL.md:102,106` (Spawn Table), `skills/master/references/phase-6-review.md:85-89`, `skills/reviewer/SKILL.md`, and `skills/reviewer/references/review-agent-prompts.md:4-5` (learnings capture belongs solely in Phase 7 compounding).
   - Keep `"learnings"` accepted in `scripts/core/subagent-stop.mjs:288` (no hook edit here) so legacy tests stay green.
3. **Parallelize `Batch Verifier` + Phase 6.5 `code-reviewer` on `R2`/`R3` Phases (Lever #3):**
   - On `R0`/`R1` phases (where Phase 6.5 is skipped): run `Batch Verifier` (`verifier`, `MODE: batch`) alone, then `[ROUND-REVIEW]` (`Seats: none`, `Mode: skipped-r0-r1`).
   - On `R2`/`R3` phases (where Phase 6.5 always runs): launch `Batch Verifier` (`MODE: batch`) AND Phase 6.5 `code-reviewer` (`MODE: specialist`, `sonnet` on `R2`, `opus` on `R3`) **in parallel** immediately after the last bead's `[ACCEPT]`.
4. **Scoped Phase 6.5 `security-reviewer` + `Test & Verification Adequacy` Retention (Resolves `P1-2`):**
   - Run Phase 6.5 `security-reviewer` (`MODE: specialist`, `Security+Tests`) **when** any `R2` bead touches external boundaries (auth, I/O, network, permissions, user input parsing) OR `>= 2` beads cross an `R3` boundary.
   - When Phase 6.5 `security-reviewer` is skipped (isolated single-bead `R3` already verified by per-bead `security-reviewer`, or internal-only `R2`), explicitly **fold `Test & Verification Adequacy`** (`review-agent-prompts.md:99-120`) into Phase 6.5 `code-reviewer` so zero test-adequacy coverage is lost!
5. **Prompt-Cache Prefix Stability (Lever #6):**
   - In `phase-6-review.md` and `review-agent-prompts.md`, keep the required 5-line label header (`DISPOSITION`, `FEATURE`, `BEAD`/`PHASE-REVIEW`, `MODE`, `CANDIDATE`, `ROUND` — required in first 5 lines by `subagent-stop.mjs:437` and `pre-tool-enforcer.mjs:701-705`), then immediately place the **immutable shared context block** (`## Shared Context` — `CONTEXT.md` / `plan.md` / `Acceptance Criteria` / phase diff) **BEFORE** seat-specific `## Mandate` and `## Questions`.

## 3. Affected Files
- `skills/master/SKILL.md` (lines `100-107` Spawn Table + line `269` R2 seats table — net `<= 0` lines, keep `<= 365/380`)
- `skills/master/references/phase-6-review.md`
- `agents/reviewer.md` (document mandatory `Commands:` on `R2` beads)
- `skills/reviewer/SKILL.md` (remove `MODE: learnings` specialist seat, sync `R2` targeted verification & scoped Phase 6.5)
- `skills/reviewer/references/review-agent-prompts.md` (remove Seat 3 learnings, fold `Test & Verification Adequacy` into `code-reviewer` when `security-reviewer` is skipped, reorder prompt template for cache-prefix stability)

## 4. Implementation Plan
1. Edit `skills/master/SKILL.md`:
   - Remove the `6.5 | Learnings | reviewer | MODE: learnings` row from the Spawn Table (`lines 100-107`).
   - Update the Risk/Seats table (`line 269`) for `R2`: `reviewer` (runs targeted `Verify Commands`, emits `<cmd> => exit <n>`).
2. Edit `skills/master/references/phase-6-review.md`:
   - Update Per-Bead Step 2 prompt template to place the 5-line label header → `## Shared Context` (`Acceptance Criteria` + `Facts`) → seat-specific `## Mandate` + `## Questions` (cache-prefix stability).
   - Update Batch Verification + Phase 6.5 section: launch `Batch Verifier` + `code-reviewer` (and scoped `security-reviewer` when applicable) **in parallel** on `R2`/`R3` phases; remove `reviewer (MODE: learnings)` from the table (`lines 82-90`); state `Test & Verification Adequacy` folds into `code-reviewer` when `security-reviewer` is skipped.
3. Edit `agents/reviewer.md` and `skills/reviewer/SKILL.md`:
   - Require `Commands: <cmd> => exit <n>` for `R2` bead reviews (matching `V3-04` hook enforcement).
   - Update Specialist Seats section (2 seats max: `code-reviewer` + conditional `security-reviewer`; learnings handled by Phase 7 compounding).
4. Edit `skills/reviewer/references/review-agent-prompts.md`:
   - Remove Seat 3 (`MODE: learnings`) section.
   - Add conditional `Test & Verification Adequacy` checklist block to `code-reviewer` instructions (active when `security-reviewer` is skipped).
   - Put shared context (`CONTEXT.md`, `plan.md`, build commands, git diff) before seat-specific `Mandate`/`Checklist` right after the 5-line header.

## 5. Invariants & Guardrails
- `test/docs.test.mjs` (`12/12`) MUST stay green: `skills/master/SKILL.md <= 380` lines, `SEAT-INSTRUCTIONS` cross-skill path intact (`test/docs.test.mjs:88-93`), `Phase 6 and Phase 6.5` pointer intact (`test/docs.test.mjs:55`).
- `test/npm210.test.mjs` (`25/25`) MUST stay green (all `inbox(thread=..., all=true)` rules preserved).
- First 5 lines of every review spawn prompt MUST still contain `DISPOSITION`, `FEATURE`, `BEAD`/`PHASE-REVIEW`, `MODE`, `CANDIDATE`, `ROUND`.

## 6. Impacted Tests & Fixtures
- `test/docs.test.mjs`
- `test/npm210.test.mjs`
- `test/guard.test.mjs`

## 7. Concrete Test Cases
- `node test/docs.test.mjs` passes (`12/12`, `SKILL.md <= 380` lines, `SEAT-INSTRUCTIONS` valid).
- `node test/npm210.test.mjs` passes (`25/25`).
- Manual grep confirms `MODE: learnings` is removed from `skills/master/SKILL.md`, `phase-6-review.md`, and `review-agent-prompts.md`, while `Test & Verification Adequacy` is explicitly retained in `code-reviewer` fallback instructions.

## 8. Verify Commands
```bash
node test/docs.test.mjs && node test/npm210.test.mjs
npm test
```

## 9. Acceptance Criteria
- [ ] Sequential Phase 6.5 `reviewer (MODE: learnings)` removed; `Batch Verifier` + `code-reviewer` parallelized on `R2`/`R3` phases
- [ ] Scoped Phase 6.5 `security-reviewer` preserves `Test & Verification Adequacy` via `code-reviewer` fallback
- [ ] `R2` `reviewer` targeted `Verify Commands` contract and prompt-cache prefix ordering documented
- [ ] `docs.test.mjs`, `npm210.test.mjs`, and `npm test` 100% green

Risk: R2 | Disposition: Engineer
