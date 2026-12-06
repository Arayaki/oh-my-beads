# Phase 4: Validation & Approval

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   Invoke the validating skill for post-`GATE 2` pre-execution verification on **ALL Complex runs** (after `plan.md` persistence and `add()` of approved Phase-1 beads, or after Phase 3 decomposition for `deferred` / Phase `k >= 2`):
   ```
   Skill: oh-my-beads:validating
   ```
   The validating skill runs (all spawns are Master's, per the Spawn Table):
   - **Deterministic pre-lint (`$0`):** Optionally run `node "${CLAUDE_PLUGIN_ROOT}/scripts/workflow/bead-lint.mjs"` before spawning `bead-reviewer` to mechanically verify the 9-section bead template, `Risk`/`Disposition` headers, non-overlapping file scopes, and auto-recommend `Sequential` vs `Parallel`.
   - **Streamlined path (`<= 5` beads AND `0` Gate 2 revision cycles):** Skip redundant `plan-checker`; run single-pass `bead-reviewer` (`sonnet`, enforcing P1 Patterns 1–8) **ALWAYS in parallel** with `graph()` + `bv_insights()`, plus deduplication
   - **Full path (`> 5` beads OR `>= 1` Gate 2 revision cycle):**
     - **Structural verification** — `plan-checker` (4 dimensions on revised light, 8 dimensions on standard/deep, max 2–4 iterations), statuses `OK|ISSUE`, result `APPROVE|FINDINGS`
     - **Spike execution** — time-boxed investigation of HIGH-risk items (standard/deep)
     - **Bead polishing** — graph analytics (`graph()`, `bv_insights()`), deduplication, fresh-eyes `bead-reviewer` (`sonnet`, P1 Patterns 1–8)
   - **Exit-state readiness** — confirms phase will be delivered if all beads close
   - **Deterministic DAG execution mode:** Auto-recommend **`Parallel (Swarming)`** ONLY when **`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths**, else auto-recommend **`Sequential`** (pre-selected at `GATE 2` or `GATE 3 <phase>` with user override).
   - **Conditional approval gate (`GATE 3 <phase>`):**
     - **Auto-proceed to Phase 5** on Phase 1 when ALL 4 hold: (a) Phase-1 beads were already approved at `GATE 2`, (b) `bead-reviewer` passed with `0` structural bead changes (`split`/`merge`/`spike`), (c) `graph()` has `0` cycles, and (d) `0` prior-round Supervisor `P1`.
     - **Trigger `GATE 3 <phase>`** (blocking; first line `GATE 3 <phase>`) whenever ANY of these 4 holds: (a) entering Phase `k >= 2` of a multi-phase plan, OR (b) prior round had `Supervisor P1 > 0`, OR (c) Phase 4 `bead-reviewer` required structural bead changes (`split`/`merge`/`spike`), OR (d) Phase-1 beads were `deferred` to Phase 3 (`> 5` beads / `> 10` files).

   See the `oh-my-beads:validating` skill for full protocol and reference files.
