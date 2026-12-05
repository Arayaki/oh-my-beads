# V3-01: Adaptive 1-Gate HITL, Smart Batched Q&A & Conditional Phase 1 Discovery

- **Bead ID:** `ohmybeads-yc1.1`
- **Parent Epic:** `ohmybeads-yc1`
- **Priority:** `P1`
- **Type:** `feature`
- **Risk:** `R2`
- **Disposition:** `Engineer`
- **Prerequisite Deps:** None (`Wave 1`, parallel with `V3-04`)

---

## 1. Context & Baseline
Under `OMB v2` (`c59efed5`), Mr.Beads Full forces `6–9` human stops before any code is written: `3–6` serial 1-by-1 Q&A calls (`skills/master/SKILL.md:180-184` forbids batching even independent questions), a redundant `GATE 1` re-confirming the exact `D1..Dn` answers just given, `GATE 2`, and `GATE 3`. Phase 1 also unconditionally spawns `1–2 Explorer (haiku)` before `Scout (sonnet)` even on small/medium repos (`< 100` files), and Scout re-greps `learnings/` despite Phase 0 already injecting `LEARNINGS_CONTEXT`.

## 2. Locked Design Decision
1. **Smart Batched Q&A:** Rewrite the Phase 1 Q&A `<HARD-GATE>` in place in `skills/master/SKILL.md:180-184` (do **not** delete the `<HARD-GATE>` tag so `test/docs.test.mjs:106` keeps `9 >= 8` blocks). Scout tags each question with `Depends-On: none | Q<n>`. Master batches `2–4` independent (`Depends-On: none`) questions into one `AskUserQuestion` call (using its native multi-entry `questions` array), and asks sequentially (1 per call) ONLY when `Depends-On: Q<k>`.
2. **Conditional `GATE 1`:** Skip standalone `GATE 1` on Mr.Beads Full happy path (`<= 6` user-answered decisions; `0`-question clear prompts skip Q&A completely). Retain `GATE 1` conditionally when `> 6` decisions triggered Scout Synthesis OR any `HIGH`-impact decision was `Scout-defaulted` (`phase1-qa-loop.md:30-31`). Keep `GATE 1` active in `lite-path.md` and keep `` `GATE 1` ``, `` `GATE 2` ``, `` `GATE 3 <phase>` `` in `skills/master/SKILL.md`.
3. **Compact `GATE 2`:** Master renders full architecture plan + Phase-1 bead table in normal assistant markdown *before* calling `AskUserQuestion`; the `GATE 2` `AskUserQuestion` stays `<= 15` lines (header `GATE 2`, summary of `D1..Dn` + beads/risks + auto-recommended mode, concise options).
4. **Adaptive Phase 1 Discovery (`< 100` files):** Explicitly authorize metadata-only `git ls-files | wc -l` (or cached `project-memory.json` count) in `skills/master/SKILL.md:302` (`Bash` allowed list) and `phase-1-requirements.md`. Skip `1–2 Explorer (haiku)` pre-step on `< 100` source files / single-package repos and spawn `1 Scout (sonnet)` directly; retain parallel `Explorer (haiku)` fan-out on `>= 100` files or `>= 3` domains.
5. **Scout `LEARNINGS_CONTEXT` Dedup:** Update `skills/scout/SKILL.md:49-54` to consume injected `LEARNINGS_CONTEXT` directly unless it explicitly says `unloaded`.
6. **State Transitions:** Update `skills/master/references/advanced.md:18-23` and `skills/master/SKILL.md:44,300,339` to reflect adaptive 1-gate single-phase transitions and multi-phase loop-back.

## 3. Affected Files
- `skills/master/SKILL.md` (lines `44`, `177-188`, `300-303`, `336-340` — net `<= +4` lines, keep `<= 365/380`)
- `skills/master/references/phase-1-requirements.md`
- `skills/master/references/phase1-qa-loop.md`
- `skills/master/references/advanced.md` (lines `18-35`)
- `skills/scout/SKILL.md` (lines `49-54` and Q&A / `Depends-On` instructions)
- `test/e2e-fix.test.mjs` (lines `347-358`, `B5` test)

## 4. Implementation Plan
1. Update `skills/master/SKILL.md`:
   - Rewrite lines `180-184` `<HARD-GATE>` in place for Smart Batched Q&A (`2–4` independent `Depends-On: none` questions per `AskUserQuestion`; dependent questions 1-by-1).
   - Update line `185` (`GATE 1` conditional on `> 6` decisions / `Scout-defaulted` `HIGH`; skipped on happy path) and line `198` (compact `<= 15`-line `GATE 2` after markdown summary).
   - Add `git ls-files | wc -l` (metadata-only repo size check) to `Bash` allowed list at line `302`.
   - Update lines `44`, `300`, `339` to describe adaptive gates (`GATE 2` mandatory; `GATE 1` and `GATE 3 <phase>` conditional).
2. Update `skills/master/references/phase-1-requirements.md`:
   - Add Step 0 repo-size check (`git ls-files | wc -l`): `< 100` files & single-package → skip `Explorer(map)` and spawn `Scout (sonnet)` directly; `>= 100` files or `>= 3` domains → spawn `1–2 Explorer (haiku)` in parallel.
   - Require Scout to tag each question with `Depends-On: none | Q<n>`.
   - Update Step 2 (Smart Batched Q&A) and Step 3/Gate 1 (skip `GATE 1` on `<= 6` user-answered decisions; fire `GATE 1` only when `> 6` or any `HIGH` decision is `Scout-defaulted`).
3. Update `skills/master/references/phase1-qa-loop.md`:
   - Replace `"One question per AskUserQuestion call. Never batch."` with Smart Batching rules (`Depends-On: none` batched `2–4` per call; `Depends-On: Q<k>` serialized 1 per call).
4. Update `skills/scout/SKILL.md`:
   - Add `Depends-On: none | Q<n>` to Exploration Mode question format and align Q&A guidance with Smart Batching.
   - Instruct Scout to use injected `LEARNINGS_CONTEXT` directly unless it says `unloaded`.
5. Update `skills/master/references/advanced.md`:
   - Document v3 single-phase transition path (`phase_1_exploration` → `phase_2_planning` → `gate_2_pending` → `phase_4_validation` → `phase_5_execution`) alongside multi-phase loop-back (`phase_6_review` → `phase_3_decomposition` → `phase_4_validation` → `gate_3_pending`).
6. Update `test/e2e-fix.test.mjs:347-358` (`B5`):
   - Update `B5` to assert Smart Batched Q&A rules (`Depends-On`, batch `2–4` independent questions, serialize dependent questions, inside `<HARD-GATE>` in `skills/master/SKILL.md`).

## 5. Invariants & Guardrails
- `skills/master/SKILL.md <= 380` lines (`test/docs.test.mjs:30`).
- `skills/master/SKILL.md` keeps `>= 8` `<HARD-GATE>` blocks (`9` expected) and keeps `` `GATE 1` ``, `` `GATE 2` ``, `` `GATE 3 <phase>` `` (`test/docs.test.mjs:103-125`).
- Master STILL never calls `Read`, `Glob`, or `Grep` on source code.
- Zero project-relative `skills/<name>/` paths (`test/docs.test.mjs:69-74`).

## 6. Impacted Tests & Fixtures
- `test/e2e-fix.test.mjs` (`B5` updated)
- `test/docs.test.mjs` (`12/12` must stay green)
- `test/npm210.test.mjs` (must stay green)

## 7. Concrete Test Cases
- `B5` asserts `skills/master/SKILL.md` `<HARD-GATE>` specifies batching `2–4` independent (`Depends-On: none`) questions and serializing dependent follow-ups.
- `B5` asserts `phase1-qa-loop.md`, `phase-1-requirements.md`, and `skills/scout/SKILL.md` all reference `Depends-On` and Smart Batching consistently.
- `docs.test.mjs` confirms `SKILL.md <= 380` lines, `>= 8` HARD-GATE blocks, and all Phase `0..7` pointers intact.

## 8. Verify Commands
```bash
node test/docs.test.mjs && node test/e2e-fix.test.mjs && node test/npm210.test.mjs
npm test
```

## 9. Acceptance Criteria
- [ ] Smart Batched Q&A (`Depends-On: none | Q<n>`) documented across `SKILL.md`, `phase-1-requirements.md`, `phase1-qa-loop.md`, `scout/SKILL.md`, and verified by updated `B5` test
- [ ] Conditional `GATE 1` + compact `<= 15`-line `GATE 2` + `< 100`-file metadata-only `git ls-files | wc -l` discovery documented
- [ ] Scout `LEARNINGS_CONTEXT` dedup and `advanced.md` transitions updated
- [ ] `node test/docs.test.mjs`, `node test/e2e-fix.test.mjs`, and `npm test` 100% green

Risk: R2 | Disposition: Engineer
