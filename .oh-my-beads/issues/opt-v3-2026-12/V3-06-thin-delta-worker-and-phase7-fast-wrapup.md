# V3-06: Thin-Delta `worker-{bead-id}.md` & Phase 7 Clean Fast Wrap-Up Threshold Removal

- **Bead ID:** `ohmybeads-yc1.6`
- **Parent Epic:** `ohmybeads-yc1`
- **Priority:** `P2`
- **Type:** `feature`
- **Risk:** `R1`
- **Disposition:** `Engineer`
- **Prerequisite Deps:** `V3-05` (`ohmybeads-yc1.5`) — runs in `Wave 3` in parallel with `V3-03` (do **NOT** edit `skills/master/SKILL.md`!)

---

## 1. Context & Baseline
Two easy token/spawn wastes remain in Phases 5 and 7:
1. **Double Bead Spec Input Tokens (`phase-5-execution.md:9-19`, `worker-spawn-template.md`):** Master writes the entire 9-section execution-ready bead description into `.oh-my-beads/plans/worker-{bead-id}.md`, and the Worker then immediately calls `show(<id>)` which returns the exact same verbatim text — paying ~2× input tokens on every bead.
2. **Unnecessary Compounding Analyst on Clean Complex Runs (`phase-7-summary.md:22`, `compounding/SKILL.md`):** Phase 7 Clean Fast Wrap-Up currently requires `<= 3` beads, forcing a `sonnet` `explorer (MODE: analysis)` spawn on every 4+ bead Complex run even when `P1 == 0`, `retries == 0`, and `debug_notes == 0`.

## 2. Locked Design Decision (Expert Levers #2 & #4)
1. **Thin-Delta `worker-{bead-id}.md`:**
   - Keep `skills/master/SKILL.md:231-243` `<HARD-GATE>` (`"persist the full assignment to disk"`) untouched so `test/docs.test.mjs:113` stays green and `V3-06` remains 100% file-disjoint from `V3-03` in Wave 3.
   - Update `skills/master/references/phase-5-execution.md`, `skills/swarming/references/worker-spawn-template.md`, and `agents/worker.md` so `worker-{bead-id}.md` acts as a **compact recovery & phase-local delta file** containing:
     - `Bead ID`, `Title`, `Risk`, `Disposition`, `Reserved Paths`
     - `Canonical Spec`: `Run show(<bead-id>)` (do **NOT** paste the full 9-section bead body verbatim into `worker-{bead-id}.md`!)
     - `Phase-Local Deltas / Newly Discovered Gotchas`: only invariants, interface adjustments, or pinned test findings learned from earlier beads in the same phase (or `none`).
2. **Phase 7 Clean Fast Wrap-Up (Drop `<= 3` Bead Cap):**
   - Update `skills/master/references/phase-7-summary.md:22-23` and `skills/compounding/SKILL.md`:
     - **Clean Fast Wrap-Up (0 analyst subagents):** Trigger whenever `P1 == 0 && retries == 0 && debug_notes == 0` **regardless of bead count** (removing the `<= 3` bead cap!). Master writes `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` (recording clean run + key locked decisions) and `WRAP-UP.md` directly.
     - **Consolidated Single Analyst (1 `explorer`, `MODE: analysis`, `sonnet`):** Trigger whenever `P1 >= 1 || retries >= 1 || debug_notes >= 1` (or multi-phase runs with `>= 2` phases where architectural pivots occurred).

## 3. Affected Files
- `skills/master/references/phase-5-execution.md`
- `skills/swarming/references/worker-spawn-template.md`
- `agents/worker.md`
- `skills/master/references/phase-7-summary.md`
- `skills/compounding/SKILL.md`
- **DO NOT edit `skills/master/SKILL.md`** (owned by `V3-03` in Wave 3).

## 4. Implementation Plan
1. Update `skills/master/references/phase-5-execution.md`:
   - Clarify step 2 (`Write .oh-my-beads/plans/worker-{bead-id}.md`) uses the thin-delta format referencing `show(<bead-id>)` as the canonical spec instead of copy-pasting the full bead description verbatim.
2. Update `skills/swarming/references/worker-spawn-template.md` and `agents/worker.md`:
   - Align with thin-delta `worker-{bead-id}.md` + canonical `show(<bead-id>)` contract (ensuring replacement/resume Workers still read both `worker-{bead-id}.md` for phase-local deltas and `show(<bead-id>)` for the canonical bead spec).
3. Update `skills/master/references/phase-7-summary.md:21-24` and `skills/compounding/SKILL.md`:
   - Remove the `and <= 3 beads` / `or > 3 beads` clauses from Clean Fast Wrap-Up vs Consolidated Single Analyst conditions; gate strictly on `P1 == 0 && retries == 0 && debug_notes == 0` (plus multi-phase architectural pivots).

## 5. Invariants & Guardrails
- `test/docs.test.mjs` (`12/12`) and `test/npm210.test.mjs` (`25/25`) MUST stay green.
- Compaction recovery MUST remain intact: `worker-{bead-id}.md` still exists on disk before every Worker spawn and carries `Bead ID`, `Reserved Paths`, and phase-local deltas while `show(<id>)` holds the canonical persisted spec in `.beads/`.
- Learnings file `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` is STILL ALWAYS written in Phase 7 (never skipped).

## 6. Impacted Tests & Fixtures
- `test/docs.test.mjs`
- `test/npm210.test.mjs`

## 7. Concrete Test Cases
- `node test/docs.test.mjs` passes (`12/12`).
- `node test/npm210.test.mjs` passes (`25/25`).
- Verify `phase-7-summary.md` and `skills/compounding/SKILL.md` no longer impose a `<= 3` bead limit on Clean Fast Wrap-Up.
- Verify `phase-5-execution.md`, `worker-spawn-template.md`, and `agents/worker.md` consistently specify thin-delta `worker-{bead-id}.md` + canonical `show(<bead-id>)`.

## 8. Verify Commands
```bash
node test/docs.test.mjs && node test/npm210.test.mjs
npm test
```

## 9. Acceptance Criteria
- [ ] Thin-delta `worker-{bead-id}.md` contract documented across `phase-5-execution.md`, `worker-spawn-template.md`, and `agents/worker.md`
- [ ] Phase 7 Clean Fast Wrap-Up removes the `<= 3` bead cap on clean runs (`P1=0, retries=0, debug_notes=0`)
- [ ] `skills/master/SKILL.md` untouched; `docs.test.mjs`, `npm210.test.mjs`, and `npm test` 100% green

Risk: R1 | Disposition: Engineer
