# V3-03: Post-`GATE 2` Phase 4 Validation, Conditional `GATE 3 <phase>` & Deterministic DAG Mode

- **Bead ID:** `ohmybeads-yc1.3`
- **Parent Epic:** `ohmybeads-yc1`
- **Priority:** `P1`
- **Type:** `feature`
- **Risk:** `R2`
- **Disposition:** `Engineer`
- **Prerequisite Deps:** `V3-01` (`ohmybeads-yc1.1`), `V3-02` (`ohmybeads-yc1.2`), `V3-05` (`ohmybeads-yc1.5`) — runs in `Wave 3` in parallel with `V3-06`

---

## 1. Context & Baseline
In `OMB v2`, `skills/validating/SKILL.md:30-36, 306-311` enforces `GATE 3 <phase>` as mandatory on every run, even after the user already approved the plan & Phase-1 beads at `GATE 2` and `bead-reviewer` found zero structural issues. Users are also forced to manually pick `Sequential` vs `Parallel`, even though file-disjoint DAG readiness is deterministic. Meanwhile, `test/e2e-fix.test.mjs:310-319` (`OPT-03`) pins that `bead-reviewer` (`P1 Patterns 1–8`) runs on `< 5` beads in parallel with `graph()`/`bv_insights()`.

## 2. Locked Design Decision
1. **Sub-option 2a — Validate AFTER `GATE 2` on ALL Complex Runs:**
   - After `GATE 2` approval, Master persists `plan.md` and `add()`s the approved Phase-1 beads, then enters Phase 4 validation.
   - `bead-reviewer` (`sonnet`, full `P1 Patterns 1–8`) **ALWAYS runs on Complex runs** in parallel with `graph()` + `bv_insights()` (preserving `OPT-03` in `test/e2e-fix.test.mjs:310-319` and catching subtle bead flaws before Workers start).
2. **Conditional `GATE 3 <phase>`:**
   - Update `skills/validating/SKILL.md:30-36, 306-311` and `skills/master/references/phase-4-validation.md`:
     - **Auto-proceed to Phase 5** on Phase 1 when: (a) Phase-1 beads were already approved at `GATE 2`, (b) `bead-reviewer` passed with `0` structural bead changes (`split`/`merge`/`spike`), (c) `graph()` has `0` cycles, and (d) `0` prior-round Supervisor `P1`.
     - **Trigger `GATE 3 <phase>`** whenever: (a) entering Phase `k >= 2` of a multi-phase plan, OR (b) prior round had `Supervisor P1 > 0`, OR (c) Phase 4 `bead-reviewer` required structural bead changes (`split`/`merge`/`spike`), OR (d) Phase-1 beads were `deferred` to Phase 3 (`> 5` beads / `> 10` files).
3. **Deterministic DAG Execution Mode Selection:**
   - Auto-recommend **`Parallel (Swarming)`** ONLY when **`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths** (aligned with `skills/swarming/SKILL.md:32`), else auto-recommend **`Sequential`**. Pre-selected at `GATE 2` (or `GATE 3` when triggered) with user override option.
4. **Sync `skills/master/SKILL.md` Phase 2/3/4 Pointers:**
   - Reflect single-pass Phase 2 → post-`GATE 2` Phase 4 → conditional `GATE 3 <phase>` while keeping ALL Phase `0..7` `'Before Phase N read ...'` pointers, `"NEVER decompose tasks"` HARD-GATE, `` `GATE 3 <phase>` `` string, and `<= 365/380` line count.

## 3. Affected Files
- `skills/validating/SKILL.md` (lines `30-36`, `306-330`, Stage 5 conditional `GATE 3` + deterministic DAG mode)
- `skills/master/references/phase-4-validation.md`
- `skills/master/SKILL.md` (lines `197-222`, staying `<= 365/380` lines)
- `skills/swarming/SKILL.md` (align auto-select threshold `>= 3` total, `>= 2` ready disjoint with line `32`)
- `test/e2e-fix.test.mjs` (keep `OPT-03` assertions green + add v3 conditional `GATE 3` & DAG threshold assertions)

## 4. Implementation Plan
1. Update `skills/validating/SKILL.md`:
   - Revise Stage 5 `<HARD-GATE>` blocks (`30-36`, `306-311`) to mandate `GATE 3 <phase>` on the 4 trigger conditions (Phase `k >= 2`, prior Supervisor `P1 > 0`, structural bead changes `split`/`merge`/`spike`, or `deferred` Phase-1 beads) and permit clean auto-proceed on single-phase `GATE 2`-approved beads with zero structural changes.
   - Keep `bead-reviewer` (`P1 Patterns 1–8`) mandatory on all Complex runs in parallel with `graph()`/`bv_insights()`.
   - Document the deterministic DAG mode rule (`>= 3` total beads AND `>= 2` ready beads with `0` overlapping paths → Parallel; else Sequential).
2. Update `skills/master/references/phase-4-validation.md` to mirror the exact post-`GATE 2` flow, conditional `GATE 3 <phase>`, and deterministic DAG mode rule.
3. Update `skills/master/SKILL.md` lines `197-222` (concise in-place edits; verify line count `<= 365/380` and all `test/docs.test.mjs` assertions pass).
4. Update `skills/swarming/SKILL.md` to reference the matching `>= 3` total / `>= 2` ready disjoint auto-selection rule.
5. Add assertions in `test/e2e-fix.test.mjs` verifying conditional `GATE 3` and preserving `OPT-03` (`bead-reviewer` on `< 5` beads).

## 5. Invariants & Guardrails
- `test/docs.test.mjs:30,48-56,103-125` MUST pass 100% (`skills/master/SKILL.md <= 380` lines, Phase `0..7` pointers intact, `"NEVER decompose tasks"` HARD-GATE intact, `` `GATE 3 <phase>` `` preserved).
- `test/e2e-fix.test.mjs:310-319` (`OPT-03`) MUST stay green (`bead-reviewer` never skipped on `< 5` beads).

## 6. Impacted Tests & Fixtures
- `test/docs.test.mjs`
- `test/e2e-fix.test.mjs`
- `test/npm210.test.mjs`

## 7. Concrete Test Cases
- Assert `skills/validating/SKILL.md` and `phase-4-validation.md` document conditional `GATE 3 <phase>` (auto-proceed on clean Phase 1; mandatory on Phase `k >= 2`, Supervisor `P1 > 0`, structural changes, or deferred beads).
- Assert `OPT-03` tests in `test/e2e-fix.test.mjs` continue passing (`bead-reviewer` + `P1 Patterns 1–8` on `< 5` beads).
- Assert `skills/master/SKILL.md` line count `<= 380` and all `test/docs.test.mjs` checks pass.

## 8. Verify Commands
```bash
node test/docs.test.mjs && node test/e2e-fix.test.mjs && node test/npm210.test.mjs
npm test
```

## 9. Acceptance Criteria
- [ ] Post-`GATE 2` Phase 4 validation runs `bead-reviewer` on all Complex runs in parallel with `graph()`/`bv_insights()`
- [ ] Conditional `GATE 3 <phase>` and deterministic DAG mode (`>= 3` total, `>= 2` ready disjoint) aligned across `validating/SKILL.md`, `phase-4-validation.md`, `master/SKILL.md`, and `swarming/SKILL.md`
- [ ] `docs.test.mjs`, `e2e-fix.test.mjs`, `npm210.test.mjs`, and `npm test` 100% green

Risk: R2 | Disposition: Engineer
