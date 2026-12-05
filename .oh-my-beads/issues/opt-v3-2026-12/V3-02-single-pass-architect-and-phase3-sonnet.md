# V3-02: Single-Pass Architect (<=5 Beads / <=10 Files Cap), `planning-revision` Sync & Phase 3 `sonnet` Fix

- **Bead ID:** `ohmybeads-yc1.2`
- **Parent Epic:** `ohmybeads-yc1`
- **Priority:** `P1`
- **Type:** `feature`
- **Risk:** `R2`
- **Disposition:** `Engineer`
- **Prerequisite Deps:** `V3-01` (`ohmybeads-yc1.1`) — runs in `Wave 2` in parallel with `V3-05` (do **NOT** edit `skills/master/SKILL.md`!)

---

## 1. Context & Baseline
In `OMB v2`, Phase 2 spawns `Architect` (`MODE: planning`, `opus`) and Phase 3 spawns a second `Architect` (`MODE: decomposition`) that re-reads `CONTEXT.md`, `plan.md`, and codebase context just to slice Phase 1 into beads. Worse, `skills/master/references/phase-3-decomposition.md:16` still hardcodes `model="opus"` (contradicting `scripts/config.mjs` `balanced` profile which routes decomposition to `sonnet`), and `skills/architect/SKILL.md:58-63` still tells Architect to re-grep `learnings/` even when Phase 0 injected `LEARNINGS_CONTEXT`.

## 2. Locked Design Decision
1. **Size-Capped Single-Pass `MODE: planning` (`opus`):**
   - When Phase 1 fits within **`<= 5` beads AND `<= 10` files**, `Architect` (`MODE: planning`) returns **both** the architecture draft plan AND Phase-1 execution-ready bead proposals (full 9-section schema + `Beads-Proposed: <n>` + `Is-Final-Phase: true|false`) in one spawn.
   - When Phase 1 exceeds `5` beads or `10` files, `Architect` outputs the architecture draft + Story Map + `Phase-1-Beads: deferred` and hands off to Phase 3 (`MODE: decomposition`, `sonnet`) to avoid output truncation/compression.
2. **Synchronized `MODE: planning-revision`:**
   - Update `skills/master/references/plan-revision.md:16-24`, `skills/architect/SKILL.md`, and `agents/architect.md` so `MODE: planning-revision` receives `## Original Plan` AND `## Original Phase-1 Bead Proposals` (when present) and returns both the revised plan and revised Phase-1 bead proposals (with updated `Beads-Proposed` and `Is-Final-Phase`), preventing stale beads after a `GATE 2` `Revise`.
3. **Preserve `B7` No-Pre-Approval Persistence:**
   - Neither `MODE: planning` nor `MODE: planning-revision` writes `plan.md` or calls `add()` before `GATE 2` approval (`subagent-stop.mjs` already exempts both modes). Master persists `plan.md` and creates approved Phase-1 beads via `init()` + `add()` ONLY after `GATE 2` approval.
4. **Fix Phase 3 Hardcoded `model="opus"` Drift:**
   - Change `skills/master/references/phase-3-decomposition.md:16` from `model="opus"` → `model="sonnet"` (aligned with `scripts/config.mjs` `balanced` profile).
5. **Architect `LEARNINGS_CONTEXT` Dedup:**
   - Update `skills/architect/SKILL.md:58-63` to consume injected `LEARNINGS_CONTEXT` directly unless it explicitly says `unloaded`.

## 3. Affected Files
- `skills/master/references/phase-2-planning.md`
- `skills/master/references/plan-revision.md`
- `skills/master/references/phase-3-decomposition.md` (line `16` `model="sonnet"` + deferred/Phase-2+ note)
- `skills/architect/SKILL.md` (lines `58-63`, `MODE: planning`, `MODE: planning-revision`, `Beads-Proposed`/`Is-Final-Phase`/`Phase-1-Beads: deferred`)
- `agents/architect.md` (handback & mode contracts)
- `test/e2e-fix.test.mjs` (`B7` assertions — add coverage verifying single-pass cap + `planning-revision` sync + Phase 3 `sonnet`)
- **DO NOT edit `skills/master/SKILL.md`** (owned by `V3-05` in Wave 2 and `V3-03` in Wave 3).

## 4. Implementation Plan
1. Update `skills/master/references/phase-2-planning.md`:
   - Instruct `Architect` (`MODE: planning`, `opus`) to include Phase-1 execution-ready bead proposals (`<= 5` beads and `<= 10` files) or emit `Phase-1-Beads: deferred` if larger.
   - Document compact `GATE 2` presentation (render plan + bead table in markdown first, then compact `<= 15`-line `AskUserQuestion`) and post-`GATE 2` persistence (`plan.md` + `init()` + `add()` when Phase-1 beads were proposed, skipping Phase 3 spawn).
2. Update `skills/master/references/plan-revision.md`:
   - Pass both `## Original Plan` and `## Original Phase-1 Bead Proposals` (if present) into `MODE: planning-revision`, requiring synchronized plan + bead revisions.
3. Update `skills/master/references/phase-3-decomposition.md`:
   - Change line `16` `model="opus"` → `model="sonnet"`.
   - Clarify Phase 3 runs when `Phase-1-Beads: deferred` (`> 5` beads / `> 10` files) OR on Phase `k >= 2` of a multi-phase plan.
4. Update `skills/architect/SKILL.md` and `agents/architect.md`:
   - Document the `<= 5` beads / `<= 10` files single-pass cap and `Phase-1-Beads: deferred` fallback in both `MODE: planning` and `MODE: planning-revision`, including `Beads-Proposed` and `Is-Final-Phase` handback lines.
   - Update `LEARNINGS-PROTOCOL` instructions to reuse injected `LEARNINGS_CONTEXT` unless `unloaded`.
5. Add regression assertions in `test/e2e-fix.test.mjs` confirming `phase-3-decomposition.md` uses `model="sonnet"` (not `opus`), `plan-revision.md` carries Phase-1 bead proposals, and `B7` pre-approval exemptions remain green.

## 5. Invariants & Guardrails
- `B7` (`test/e2e-fix.test.mjs:286-345`) MUST stay 100% green: Architect in `MODE: planning` / `planning-revision` NEVER writes `plan.md` on disk.
- Do NOT edit `skills/master/SKILL.md` in this ticket (Wave 2 file-disjointness with `V3-05`).
- Zero project-relative `skills/<name>/` paths (`test/docs.test.mjs:69-74`).

## 6. Impacted Tests & Fixtures
- `test/e2e-fix.test.mjs` (`B7` + new assertions)
- `test/docs.test.mjs` (`12/12` must stay green)
- `test/npm210.test.mjs`

## 7. Concrete Test Cases
- Assert `skills/master/references/phase-3-decomposition.md` specifies `model="sonnet"` and no longer hardcodes `model="opus"`.
- Assert `skills/master/references/plan-revision.md` includes `Original Phase-1 Bead Proposals` and synchronized revision output.
- Assert `skills/architect/SKILL.md` and `agents/architect.md` document the `<= 5` beads / `<= 10` files cap and `Phase-1-Beads: deferred`.
- Existing `B7` `subagent-stop.mjs` tests for `MODE: planning`, `MODE: planning-revision`, and `MODE: decomposition` all pass.

## 8. Verify Commands
```bash
node test/docs.test.mjs && node test/e2e-fix.test.mjs && node test/npm210.test.mjs
npm test
```

## 9. Acceptance Criteria
- [ ] `MODE: planning` and `MODE: planning-revision` both support `<= 5` beads / `<= 10` files single-pass + `Phase-1-Beads: deferred`
- [ ] `phase-3-decomposition.md:16` fixed to `model="sonnet"`
- [ ] `skills/architect/SKILL.md` deduplicates `LEARNINGS_CONTEXT` re-grepping
- [ ] `skills/master/SKILL.md` untouched; `docs.test.mjs`, `e2e-fix.test.mjs`, and `npm test` 100% green

Risk: R2 | Disposition: Engineer
