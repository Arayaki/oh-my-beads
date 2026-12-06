---
name: validating
description: >-
  Critical pre-execution gate with configurable depth. Verifies plan, beads, and
  dependencies across 8 structural dimensions. Adapts verification intensity based
  on feature size and Master-set depth (light/standard/deep). Monitors context budget
  at 65% threshold with handoff. Phase 4 of the 7-phase workflow.
---

<Purpose>
The Validator ensures execution-readiness by verifying structural integrity of the plan,
beads, and their dependencies. It prevents the most expensive failure in agentic delivery:
launching execution against a plan that was never clear enough to deserve execution.

Validation depth adapts to feature complexity: small features (<= 5 beads) get a lighter,
faster path; large or critical features get deep verification with extended spike analysis.
</Purpose>

<Use_When>
- Invoked by Master at Phase 4 (after decomposition, before execution). Every spawn below is made by Master from this skill's text, in Master's context. The plan-checker and the bead-reviewer are Reviewer Peers (`DISPOSITION: Reviewer`, `MODE: validate`); they cannot spawn or call `add()`.
- All beads for the current phase have been created by Master (single-pass after `GATE 2` approval for Phase 1 when `<= 5` beads and `<= 10` files, or from the Architect's Phase 3 decomposition on `deferred` / Phase `k >= 2`)
- Plan is persisted at `.oh-my-beads/plans/plan.md`
</Use_When>

<Do_Not_Use_When>
- Beads haven't been created yet (Master creates them from the Architect's decomposition first)
- Plan hasn't been approved by user (Gate 2 must pass)
</Do_Not_Use_When>

<HARD-GATE>
**Post-`GATE 2` validation is mandatory on ALL Complex runs. NEVER skip it.** Every Complex
feature — regardless of size, complexity, or user request — must run Phase 4 validation
(`bead-reviewer` enforcing `P1 Patterns 1–8` in parallel with `graph()` + `bv_insights()`)
after `GATE 2` plan persistence and bead creation, before any Worker is spawned. If a user
asks to skip validation, explain that it is a non-negotiable quality gate and proceed with
the appropriate depth level instead.

**Stage 5 (`GATE 3 <phase>`) is conditional and blocking whenever triggered:**
- **Auto-proceed to Phase 5** on Phase 1 when ALL 4 hold: (a) Phase-1 beads were already
  approved at `GATE 2`, (b) `bead-reviewer` passed with `0` structural bead changes
  (`split`/`merge`/`spike`), (c) `graph()` has `0` cycles, and (d) `0` prior-round Supervisor `P1`.
- **Trigger `GATE 3 <phase>`** (blocking — no execution without explicit user approval) whenever
  ANY of these 4 holds: (a) entering Phase `k >= 2` of a multi-phase plan, OR (b) prior round
  had `Supervisor P1 > 0`, OR (c) Phase 4 `bead-reviewer` required structural bead changes
  (`split`/`merge`/`spike`), OR (d) Phase-1 beads were `deferred` to Phase 3 (`> 5` beads / `> 10` files).
</HARD-GATE>

## Depth Configuration

Choose the validation depth in Master's context (or auto-detect from bead count).

| Depth | When Used | Dimensions (`plan-checker`) | Max Iterations | Spikes | Polishing | Fresh-Eyes (`bead-reviewer`) |
|-------|-----------|-----------------------------|----------------|--------|-----------|------------------------------|
| **light (streamlined)** | `<= 5` beads AND `0` Gate 2 revision cycles | Skip `plan-checker` | 0 | Skip | `graph()` + `bv_insights()` + dedup (in parallel with `bead-reviewer`) | Single-pass (P1 Patterns 1–8) |
| **light (revised)** | `<= 5` beads AND `>= 1` Gate 2 revision cycle | 4 key dimensions (2, 4, 5, 7) | 2 | Skip | `graph()` + `bv_insights()` + dedup | Single-pass (P1 Patterns 1–8) |
| **standard** | 6-15 beads, typical features | All 8 dimensions | 3 | HIGH-risk only | Full (6 rounds) | Yes (P1 Patterns 1–8) |
| **deep** | > 15 beads or critical/high-risk features | All 8 dimensions | 4 | All risk levels | Full + cross-phase coherence | Yes + second pass (P1 Patterns 1–8) |

**Auto-detection rules (when depth is not explicitly set):**
- Bead count `<= 5` AND `revision_count == 0` at Gate 2 → `light` (streamlined: skip `plan-checker`, run single-pass `bead-reviewer` in parallel with `graph()` + `bv_insights()`)
- Bead count `<= 5` AND `revision_count >= 1` at Gate 2 → `light` (revised: run 4-dimension `plan-checker` + `bead-reviewer`)
- Bead count 6-15 → `standard`
- Bead count > 15 → `deep`

Log the chosen depth in session.json via `state-bridge.cjs`.

<Steps>

*(Internal validation steps below are numbered **Stage 0–Stage 5** so they are distinct from Master Workflow Phases 0–7.)*

## Stage 0: Context Budget Baseline

<HARD-GATE>
**Monitor context budget throughout validation.** Before starting, note the current
context usage. If context usage reaches 65% at any point during validation, immediately
trigger the context budget handoff protocol (see Context Budget Monitoring section below).
Do NOT continue validation past 65% — write a handoff and stop.
</HARD-GATE>

Establish context baseline:
1. Note current context consumption estimate
2. Set 65% as the hard ceiling for validation work
3. If starting above 50%, prefer `light` depth

## Stage 1: Structural Verification

**Streamlined skip (`<= 5` beads AND `0` Gate 2 revision cycles):** When the plan passed Gate 2 with `0` revision cycles (`revision_count == 0`) AND Phase 3 produced `<= 5` beads, **skip redundant `plan-checker`** and proceed directly to Stage 3 (where single-pass `bead-reviewer` enforcing P1 Patterns 1–8 runs in parallel with `graph()` + `bv_insights()`).

**Full `plan-checker` (`> 5` beads OR `>= 1` Gate 2 revision cycle):** Maximum iterations determined by depth level. Nothing advances until this passes.

### Step 1.1 — Determine Dimensions to Check

**Light depth (<= 5 beads):** Check 4 key dimensions only:

| # | Dimension | Question |
|---|-----------|----------|
| 2 | **Story coverage** | Does every story map to at least one bead? |
| 4 | **Dependency correctness** | Is the graph acyclic with no missing or dangling deps? |
| 5 | **File scope isolation** | Can parallel-ready beads execute without file collisions? |
| 7 | **Verification completeness** | Does every bead have concrete acceptance criteria, a `Risk:` line (R0-R3) and a `Disposition:` line? |

**Standard/deep depth:** Check all 8 dimensions:

| # | Dimension | Question |
|---|-----------|----------|
| 1 | **Plan coherence** | Does the plan have clear stories with verifiable acceptance criteria? |
| 2 | **Story coverage** | Does every story map to at least one bead? |
| 3 | **Decision coverage** | Do locked decisions (D1, D2...) from CONTEXT.md map to beads? |
| 4 | **Dependency correctness** | Is the graph acyclic with no missing or dangling deps? |
| 5 | **File scope isolation** | Can parallel-ready beads execute without file collisions? |
| 6 | **Context budget** | Is each bead scoped to a single concern (`<= 5` files, soft `~4000` char budget for 9-section execution-ready specs)? |
| 7 | **Verification completeness** | Does every bead have concrete acceptance criteria, a `Risk:` line (R0-R3) and a `Disposition:` line? |
| 8 | **Exit-state completeness** | If all beads close, is the feature actually delivered? |

### Step 1.2 — Spawn plan-checker

Load `${CLAUDE_SKILL_DIR}/references/plan-checker-prompt.md`. Master spawns an isolated Reviewer (labels per the Master spawn table):

```
Agent(
  description="Plan checker verification",
  subagent_type="oh-my-beads:reviewer",
  prompt="DISPOSITION: Reviewer\nFEATURE: <slug>\nMODE: validate\n\n<plan-checker-prompt.md content>\n\n## Depth: <light|standard|deep>\n## Dimensions to check: <list>\n\n## Inputs\n<all bead descriptions from br list --json or show()>\n<CONTEXT.md>\n<plan.md>",
  model="sonnet"
)
```

For **light** depth, instruct the plan-checker to only verify dimensions 2, 4, 5, 7.

### Step 1.3 — Triage results

**If every checked dimension is `OK` (result `APPROVE`):** proceed to Stage 2.

**If any dimension is `ISSUE` (result `FINDINGS`):**

1. Fix the specific issue:
   - Story/bead mapping → update beads via Master (`add()` or close duplicates)
   - Dependencies → add/remove deps via Master
   - File scope → split beads or add dependency ordering
   - Verification → add acceptance criteria to beads
   - (Standard/deep only) Plan coherence → revise `plan.md`
   - (Standard/deep only) Decision coverage → update bead descriptions
   - (Standard/deep only) Context budget → split oversized beads
   - (Standard/deep only) Exit-state → revise plan or add missing beads
2. Re-run the checker (counts as next iteration)

**Iteration limits by depth:**
- **light:** max 2 iterations → escalate after 2
- **standard:** max 3 iterations → escalate after 3
- **deep:** max 4 iterations → escalate after 4

After max iterations with any `ISSUE` still present: stop, escalate to user, explain which
dimension is still failing and why. Do not attempt further iterations.

## Stage 2: Spike Execution

**Light depth: skip entirely.** Proceed to Stage 3.

**Standard depth:** Run for HIGH-risk items only from the plan's Risk Assessment.

**Deep depth:** Run for all identified risk items (HIGH and MEDIUM).

**If no applicable risk items exist, skip to Stage 3.**

### Step 2.1 — Create spike beads

```
mcp__beads-village__add(
  title="Spike: <specific yes/no question>",
  typ="task", pri=0,
  desc="## Spike Question\n<yes/no question>\n## Time Box\n30 minutes\n## Success: YES means...\n## Failure: NO means...\n\nRisk: R0\nDisposition: Scout"
)
```

### Step 2.2 — Execute spikes

For each spike, Master spawns an isolated Explorer:

```
Agent(
  description="Spike: <question>",
  subagent_type="oh-my-beads:explorer",
  prompt="DISPOSITION: Scout\nFEATURE: <slug>\nMODE: spike\n\nInvestigate this specific question within 30 minutes. Report findings inline (you are read-only). Conclude with YES or NO, then end with HANDBACK: Scout DONE.",
  model="sonnet"
)
```

### Step 2.3 — Act on results and close the spike bead

**Always close the spike bead** (after either YES or NO) via the R0 skip path before Phase 5 starts, so it is never left open at `pri=0` for Phase 5 Workers:
1. Call `reclaim()` if needed for `beads-village@2.x` ownership (Master never `claim()`s code beads).
2. Send `[REVIEW-PLAN] <id>` with `Round: 1`, `Bead-Risk: R0`, `Risk: R0`, `Seats: none`, and a `Reason` of at least 20 characters (e.g. `spike: finding recorded in the bead, no files changed`).
3. Send `[ACCEPT] <id>` bound to the frozen candidate (`Seats-Returned: SKIPPED`).
4. Call `mcp__beads-village__done(id="<id>", msg="ACCEPT <candidate>")`. Never use `br close`.

**YES:** Embed spike findings into affected bead descriptions, update plan if constraints tightened, and close the spike bead via the R0 skip path above.

**NO:** Close the spike bead via the R0 skip path above, then proceed to Spike Failure Protocol (Step 2.4).

### Step 2.4 — Spike Failure Protocol

When a spike returns NO (risk not mitigated):

1. **Record the failure.** Write the spike question, findings, and NO conclusion into
   `plan.md` Risk Assessment section as a documented blocker.

2. **Track spike outcome in session state.**

3. **Present 3 options to the user:**
   ```
   AskUserQuestion: "Spike failed: '<spike question>' returned NO. How do you want to proceed?"
   Options:
     1. "Reduce scope" — Remove the risky story/bead and proceed without it
     2. "Accept risk" — Proceed despite the unmitigated risk (documented in plan)
     3. "Revise plan" — Return to Master Phase 2 (Architect planning) with spike findings
   ```

4. **Act on user choice:**
   - **Reduce scope:** Close affected bead(s) via the R0 skip path (zero reserved paths, no code changed), re-run `bv_insights()`, continue
   - **Accept risk:** Add risk notice to beads, update plan, continue
   - **Revise plan:** Clean up obsolete Phase 3 beads for the current phase via the R0 skip path (with a `Reason` noting plan revision so stale beads do not linger into the next Phase 3 decomposition), then update session.json via `state-bridge.cjs write --phase phase_2_planning --session-id <id>` and pass findings to Architect

5. **Multiple spike failures:** Present each independently. User may choose different
   options for different spikes.

## Stage 3: Bead Polishing

**Light depth (`< 5` beads):** Run `mcp__beads-village__graph()` + `mcp__beads-village__bv_insights()` (Round 1) **in parallel** with a single-pass `bead-reviewer` (Round 5, enforcing P1 Patterns 1–8), then run deduplication (Round 4). Skip Rounds 2, 3, and 6. Fix all `P1` flags before proceeding to Stage 4.

**Standard depth:** Run all 6 rounds.

**Deep depth:** Run all 6 rounds + extra cross-phase coherence check.

### Round 1: Graph health

```
mcp__beads-village__graph()
mcp__beads-village__bv_insights()
```

Fix cycles, bottlenecks, disconnected beads, and orphaned work. On light depth, issue `graph()` + `bv_insights()` in the same parallel turn as the Round 5 `bead-reviewer` spawn.

### Round 2: Priority sanity (standard/deep only)

```
mcp__beads-village__bv_priority()
```

Adjust priorities if foundational work is buried below dependent work.

### Round 3: Execution plan review (standard/deep only)

```
mcp__beads-village__bv_plan()
```

Verify parallel execution tracks make sense and no track is overloaded.

### Round 4: Deduplication

Read all bead titles/descriptions from `br list --json`:
- Same story + same file scope + same goal → close redundant
- Same outcome expressed as two beads → merge

### Round 5: Fresh-eyes review (all depths; parallel with Round 1 on light depth)

Load `${CLAUDE_SKILL_DIR}/references/bead-reviewer-prompt.md` (enforcing P1 Patterns 1–8). Master spawns a Reviewer:

```
Agent(
  description="Fresh-eyes bead review",
  subagent_type="oh-my-beads:reviewer",
  prompt="DISPOSITION: Reviewer\nFEATURE: <slug>\nMODE: validate\n\n<bead-reviewer-prompt.md content>\n\n## All Beads\n<all bead descriptions>",
  model="sonnet"
)
```

Fix all `P1` flags before proceeding. `P3` flags are judgment calls.

**Deep depth only — second pass:** If `P1` flags were fixed, re-run fresh-eyes review
to confirm fixes are adequate.

### Round 6: Story-to-bead coherence (standard/deep only)

Cross-check plan stories against beads:
- Every story should map to at least one bead
- Every bead should belong to a story
- If a story has too many beads (> 5), flag for splitting
- If a bead spans multiple unrelated stories, flag for cleanup

**Deep depth bonus — Cross-phase coherence:**
If this is not the first phase in a phase-at-a-time flow, verify:
- Beads from the current phase don't duplicate work from completed phases
- Dependencies on completed-phase artifacts are explicit
- No regression risk from current-phase changes to completed-phase files

## Stage 4: Exit-State Readiness Review

**Light depth:** Ask questions 1 and 4 only.

**Standard/deep depth:** Ask all 4 questions.

1. If all beads close successfully, will all plan stories actually be done?
2. Does the plan's verification strategy still hold after polishing changes?
3. Are all risk items resolved (spikes passed or items descoped)?
4. Would a fresh Worker understand each bead without external context?

If any answer is "no" or "not sure", route back:
- Story completeness → add missing beads or update plan
- Verification gaps → add acceptance criteria
- Risk gaps → add spikes or descope
- Bead clarity → update bead descriptions

## Stage 5: Deterministic DAG Mode & Conditional Approval Gate (`GATE 3 <phase>`)

<HARD-GATE>
**`GATE 3 <phase>` is conditional and blocking whenever triggered.**
- **Trigger `GATE 3 <phase>`** whenever ANY of the following 4 conditions holds:
  1. Entering **Phase `k >= 2`** of a multi-phase plan, OR
  2. Prior round had **`Supervisor P1 > 0`**, OR
  3. Phase 4 `bead-reviewer` required **structural bead changes** (`split`/`merge`/`spike`), OR
  4. Phase-1 beads were **`deferred`** to Phase 3 (`> 5` beads / `> 10` files).
  When triggered, present the structured summary and wait for the user's explicit decision.
  Do NOT auto-approve, do NOT skip, do NOT proceed on timeout.
- **Auto-proceed to Phase 5** on Phase 1 ONLY when ALL 4 hold: (a) Phase-1 beads were already
  approved at `GATE 2` (single-pass), (b) `bead-reviewer` passed with `0` structural bead
  changes (`split`/`merge`/`spike`), (c) `graph()` has `0` cycles, and (d) `0` prior-round
  Supervisor `P1`.
</HARD-GATE>

### Deterministic DAG Execution Mode Selection

Compute the recommended execution mode deterministically from the validated bead graph:
- Auto-recommend **`Parallel (Swarming)`** ONLY when **`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths** (aligned with `oh-my-beads:swarming`).
- Otherwise, auto-recommend **`Sequential`**.
- The recommended mode is pre-selected at `GATE 2` (for clean Phase-1 auto-proceed) or at `GATE 3 <phase>` (when triggered), always with a user override option.

### Clean Phase-1 Auto-Proceed Path (when none of the 4 `GATE 3 <phase>` triggers fired)

1. Emit the concise validation summary in assistant markdown (depth, `bead-reviewer` `P1=0` with `0` structural changes, `graph()` `0` cycles, and the selected execution mode).
2. Transition `session.json` directly to `phase_5_execution` via `state-bridge.cjs`:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_5_execution --session-id <id> --data '{"validation_passed":true,"validation_depth":"<light|standard|deep>","execution_mode":"<sequential|parallel>","gate_3_skipped":true,"stories_count":N,"beads_count":N}'
   ```
3. Handoff: `Validation complete (depth: <level>; clean Phase-1 auto-proceed). Proceed to Master Phase 5 execution (<sequential|parallel>).`

### Triggered `GATE 3 <phase>` Path (when any of the 4 trigger conditions holds)

Present structured summary to user:

```
VALIDATION COMPLETE — APPROVAL REQUIRED BEFORE EXECUTION

Validation Depth: <light|standard|deep>
Bead Count: <N> (threshold: <= 5 beads → light path)
Gate 3 Trigger: <Phase k >= 2 | Supervisor P1 > 0 | structural bead changes (split/merge/spike) | deferred Phase-1 beads>
Recommended Execution Mode: <Parallel (Swarming) (>= 3 total beads & >= 2 ready disjoint) | Sequential>

Plan Summary:
- Feature: <name>
- Stories: <N>
- Beads: <N>

Structural Verification:
- Dimensions checked: <skipped (light, <= 5 beads & 0 Gate 2 revisions) | 4 | 8> (depth: <light|standard|deep>)
- Result: <SKIPPED (streamlined light) | APPROVE (after <N> iterations)>

Spike Results: <skipped (light) | N items checked | no HIGH-risk items>

Polishing Results:
- Graph issues fixed: <N> (`graph()` + `bv_insights()`)
- Duplicates removed: <N>
- Fresh-eyes review (`bead-reviewer`, P1 Patterns 1–8): <N P1 fixed; structural changes: none | split/merge/spike>

Exit-State Readiness:
- Key questions verified: <2 or 4>

Unresolved concerns:
- <none | list>

Execution mode (pre-selected from DAG; override allowed):
```

Before presenting Gate 3, transition session.json to `gate_3_pending`:
```
node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase gate_3_pending --session-id <id>
```

```
AskUserQuestion: "GATE 3 <phase>\nAll beads validated. Recommended mode: <Sequential|Parallel>. Approve or override mode?"
Options: [<Recommended mode> (Recommended), <Other mode> (Override), Reject / revise]
```

The first line of the question is exactly `GATE 3 <phase>` (`<phase>` is the phase number, so each phase gets its own
Supervisor run). Gate rules (newest Supervisor report path in the question, `SUPERVISOR-P1-RESPONSE:` block, retry after
`GATE-SUPERVISOR: ... retry in 20s`, continue on `Status: FAILED` or `TIMEOUT`) are in the Gates section of the `oh-my-beads:master` skill.

### If user approves

Update session.json via `state-bridge.cjs` (canonical phase `phase_5_execution`):
```
node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_5_execution --session-id <id> --data '{"validation_passed":true,"validation_depth":"<light|standard|deep>","execution_mode":"<sequential|parallel>","stories_count":N,"beads_count":N}'
```

Handoff: `Validation complete (depth: <level>). Proceed to Master Phase 5 execution.`

### If user rejects

Ask what concerns them and route back:
1. Story coverage → Stage 3 Round 6
2. Risk/spike concern → Stage 2
3. Bead quality → Stage 3 Round 5
4. Fundamental approach → clean up obsolete Phase 3 beads for the current phase via the R0 skip path (with a `Reason` noting Gate 3 rejection so stale beads are not left open), then escalate to Master Phase 2 (Architect replanning via `state-bridge.cjs write --phase phase_2_planning --session-id <id>`)

</Steps>

## Context Budget Monitoring

<HARD-GATE>
**Hard ceiling: 65% context usage.** If context consumption reaches 65% at any point
during validation, stop current work and execute the handoff protocol immediately.
Do NOT attempt to "finish quickly" — write the handoff and stop.
</HARD-GATE>

**Monitoring checkpoints:** Check context usage at:
- Start of each Stage (0-5)
- After each structural verification iteration
- After each spike execution
- After each polishing round

**When 65% threshold is crossed:**

1. **Stop current work** — do not start new subagents or verification rounds
2. **Write handoff** to `.oh-my-beads/handoffs/validation-handoff.md`:

Use the handoff template in `${CLAUDE_SKILL_DIR}/references/handoff-template.md`.

3. **Update session.json via `state-bridge.cjs`:**
```
node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_4_validation --session-id <id> --data '{"validation_paused":true,"validation_resume_point":"<Stage N, Step X.Y>","context_budget_exceeded":true}'
```

4. **Pause and report:** `Validation paused at 65% context. Handoff written to .oh-my-beads/handoffs/validation-handoff.md. Resume with fresh context.`

<Tool_Usage>
- **Agent** — Master spawns plan-checker, bead-reviewer (`reviewer`, `MODE: validate`) and spike (`explorer`, `MODE: spike`) subagents
- **mcp__beads-village__ls, show** — Read bead state
- **mcp__beads-village__bv_insights** — Graph health analysis
- **mcp__beads-village__bv_priority** — Priority recommendations (standard/deep)
- **mcp__beads-village__bv_plan** — Parallel execution tracks (standard/deep)
- **mcp__beads-village__graph** — Dependency visualization
- **mcp__beads-village__add** — Create spike beads (via Master)
- **mcp__beads-village__update** — Refine bead descriptions, priorities, or metadata during polishing (via Master)
- **mcp__beads-village__reclaim, done** — Close duplicate, spike, or superseded Phase 3 beads (via Master). Under `beads-village@2.x`, call `reclaim()` if needed for ownership on a Master-closed R0 non-code bead; then record an R0 plan (`[REVIEW-PLAN] <id>` with `Seats: none` and a `Reason` of at least 20 characters), `[ACCEPT] <id>` (`Seats-Returned: SKIPPED`), and `done(id="<id>", msg="ACCEPT <candidate>")`
- **Read, Glob, Grep** — Read plan, CONTEXT.md, bead content
- **AskUserQuestion** — Conditional `GATE 3 <phase>` approval (HARD-GATE: mandatory & blocking when triggered)
- **NEVER:** Write/Edit source code, reserve, release, or `claim()` implementation/code beads (use `reclaim()` only when needed for Master-closed R0 non-code beads)
</Tool_Usage>

<Red_Flags>

## Red Flags

Stop and self-correct if you catch yourself doing any of these:
- **Skipping validation** — even for small features, run the light path (HARD-GATE)
- **Ignoring depth level** — running all 8 dimensions for a 3-bead feature wastes context
- **Exceeding 65% context** — stop and handoff, do not try to finish
- **Auto-approving a triggered Gate 3** — whenever any of the 4 `GATE 3 <phase>` trigger conditions holds, the gate is blocking; wait for user
- **Running spikes on light depth** — light skips spikes entirely
- **Skipping fresh-eyes on standard** — standard requires all 6 polishing rounds
- **Continuing after max iterations** — if structural verification fails at the limit, escalate
- **Modifying source code** — validation is read-only; never edit implementation files
</Red_Flags>

<Examples>
<Good>
Feature has 3 beads approved at Gate 2 with 0 revision cycles. Master uses streamlined light depth:
skips redundant plan-checker, skips spikes, and runs single-pass bead-reviewer (P1 Patterns 1–8)
in parallel with graph() + bv_insights() plus dedup. All P1=0, 0 structural changes, 0 cycles,
0 prior-round Supervisor P1. Auto-proceeds to Phase 5 using deterministic DAG mode.
Why good: Appropriate depth for small, unrevised feature. Fast validation without wasting a redundant plan-checker spawn or an unnecessary Gate 3 prompt.
</Good>

<Good>
Feature has 12 beads. Standard depth. Plan-checker finds Dimension 5 ISSUE: beads bd-3 and
bd-5 both modify src/api/routes.ts. Adds dependency, re-runs, all 8 dimensions `OK` on
iteration 2. Full polishing with fresh-eyes review. Presents approval gate.
Why good: Caught file collision. Full verification appropriate for medium feature.
</Good>

<Good>
Context usage reaches 65% during Stage 3 Round 4. Validation stops immediately, writes
handoff with completed dimensions and resume point, and pauses cleanly.
Why good: Respected the hard ceiling. Handoff enables clean resume with fresh context.
</Good>

<Bad>
Feature has 2 beads but validator runs all 8 dimensions, spikes, and full 6-round polishing.
Why bad: Wasted context budget on light-path-eligible feature. Should use depth=light.
</Bad>

<Bad>
Context is at 70% but validation tries to "quickly finish" Stage 3.
Why bad: 65% is the hard ceiling. Stop and handoff immediately.
</Bad>
</Examples>

<Escalation_And_Stop_Conditions>
- Structural verification fails after max iterations (2/3/4 by depth): escalate to user
- Spike returns NO: present 3-option Spike Failure Protocol
- Fresh-eyes review finds > 5 `P1` flags: note plan needs significant rework
- Context budget exceeds 65%: write handoff, stop, and report pause to user
- User rejects at Gate 3: route to specific concern area
</Escalation_And_Stop_Conditions>

<Final_Checklist>
- [ ] Depth determined (light/standard/deep — chosen in Master context or auto-detected from bead count)
- [ ] Context budget baseline established (65% hard ceiling)
- [ ] Structural dimensions verified (skipped `plan-checker` on `< 5` beads with 0 Gate 2 revisions; 4 for revised light; 8 for standard/deep)
- [ ] Iteration limit respected (2/3/4 by depth when `plan-checker` runs)
- [ ] Spikes executed if applicable (skip for light, HIGH-risk for standard, all for deep)
- [ ] Polishing completed at appropriate depth (`bead-reviewer` P1 Patterns 1–8 in parallel with `graph()`/`bv_insights()` on light)
- [ ] Fresh-eyes review (`bead-reviewer`) completed with 0 P1 flags remaining
- [ ] Exit-state readiness confirmed
- [ ] Deterministic DAG execution mode computed (`>= 3` total beads AND `>= 2` ready beads with `0` overlapping reserved file paths → Parallel; else Sequential)
- [ ] Stage 5 `GATE 3 <phase>` either auto-proceeded (clean `GATE 2`-approved Phase 1 with `0` structural changes, `0` cycles, `0` Supervisor P1) or explicitly approved by user when triggered
- [ ] Session state updated with execution mode and validation depth
- [ ] Context budget never exceeded 65% (or handoff written if it did)
</Final_Checklist>

<Advanced>
See `${CLAUDE_SKILL_DIR}/references/advanced.md` for the Depth Decision Matrix, the Old 5-Phase Structure mapping, and the Lightweight Mode Summary (<= 5 beads).
</Advanced>
