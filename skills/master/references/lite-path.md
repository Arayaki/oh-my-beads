# Mr.Beads Lite — 1-Gate Path (Simple Intent)

Moved from the master skill's SKILL.md. Read this before running a `simple` intent task (`2–5` files, `1–3` beads, clear requirements, no major architectural unknowns).

Mr.Beads Lite compresses Phases 1–4 into a single combined Architect draft and a single HITL gate (`GATE 1`), while preserving **full SLP execution, per-bead review, and `done()` gate enforcement**.

---

## Step 1: Phase 0 (Lite)

1. Validate `beads_village` MCP: call `mcp__beads-village__status()`. If it fails, STOP and tell the user to install or start `beads_village`.
2. Ensure runtime directories exist (create silently if missing): `.oh-my-beads/plans/`, `.oh-my-beads/handoffs/`, `.oh-my-beads/history/`.
3. Read `.oh-my-beads/protocol.md` (if present) and `.oh-my-beads/history/learnings/critical-patterns.md` (if present). Skip domain learnings grep and Phase 1 (Scout).
4. Record the Lite session in `session.json` via `state-bridge.cjs` (always pass `--feature <slug>` so `resolveSlug()` never returns `"unknown"`, and set `"slp": true`):
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_2_planning --active true --allow-mode --feature <slug> --session-id <id> --data '{"mode":"mr.beads","intent":"simple","lite":true,"current_phase_number":1,"slp":true}'
   ```

---

## Step 2: Single Combined Draft Spawn (No Pre-Approval Persistence)

Spawn `oh-my-beads:architect` **once** with `model="sonnet"` and `MODE: lite`:

```
Agent(
  description="Architect lite draft",
  subagent_type="oh-my-beads:architect",
  model="sonnet",
  prompt="DISPOSITION: Architect\nFEATURE: <slug>\nMODE: lite\n\n## User Request\n<original + augmented prompt>\n\n## Protocol / Critical Patterns\n<excerpts if present, else none>\n\nReturn in your final message (do NOT write CONTEXT.md or plan.md, and do NOT call add()):\n1. Draft 5-line CONTEXT.md\n2. Draft mini-plan (approach, key decisions with Strongest-Counterargument and Reversal-Conditions, risk assessment, scope boundary check)\n3. 1–3 execution-ready bead proposals (full schema with Locked Design Decision, File Scope, Invariants & Guardrails, Impacted Tests & Fixtures, Acceptance Criteria, Verify Commands, inline Locked Decisions, Risk: R0|R1|R2|R3, Disposition, deps, Is-Final-Phase: true)\nIf requirements are genuinely ambiguous, exceed 5 files / 3 beads, or require architectural exploration, stop and return HANDBACK: Architect REOPEN_REQUEST."
)
```

- **No pre-approval persistence (B7):** Neither Architect nor Master writes `CONTEXT.md` or `plan.md`, and Master does NOT call `add()`, before `GATE 1` approval. `subagent-stop.mjs` exempts `MODE: lite` from the on-disk `plan.md` check.
- **Upgrade on ambiguity:** If Architect returns `HANDBACK: Architect REOPEN_REQUEST`, inform the user and upgrade cleanly to Mr.Beads Full (Phase 0 learnings → Phase 1 Scout → full 3-gate flow).

---

## Step 3: Single HITL Gate (`GATE 1`)

1. Advance `session.json` to `gate_1_pending`:
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase gate_1_pending --session-id <id>
   ```
2. Satisfy Supervisor gate duties per `<Gates>` in `SKILL.md` (check the unread Supervisor relay and show the newest report path if one exists).
3. Present the draft mini-plan, the 1–3 proposed beads (title, file scope, risk, acceptance criteria, deps), and execution mode (`Sequential` vs `Parallel`) in **one** `AskUserQuestion` whose first line is `GATE 1`:
   ```
   AskUserQuestion: "GATE 1\nReview the Mr.Beads Lite plan and proposed beads (<N> beads, <M> files). Approve execution mode, revise, or upgrade to full workflow?"
   Options: [Approve (Sequential), Approve (Parallel), Revise, Upgrade to Full]
   ```
   - **Revise:** Re-spawn `oh-my-beads:architect` (`MODE: lite`, `model="sonnet"`) with the user's feedback and re-present `GATE 1`.
   - **Upgrade to Full:** Discard the draft (do not persist) and enter Phase 1 (`phase-1-requirements.md`).

---

## Step 4: Persist & Init After Approval

**ONLY AFTER `GATE 1` approval:**

1. Write `.oh-my-beads/history/<slug>/CONTEXT.md` from the approved 5-line draft.
2. Write `.oh-my-beads/plans/plan.md` (canonical) and `.oh-my-beads/plan.md` (convenience copy) from the approved mini-plan.
3. Initialize `beads_village`:
   ```
   mcp__beads-village__init(team="oh-my-beads", leader=true)
   ```
4. Create each approved bead verbatim with `mcp__beads-village__add(...)`, mapping proposal numbers in `deps` to the created bead IDs and preserving trailing `Risk:` and `Disposition:` lines.
5. Verify the dependency graph has no cycles with `mcp__beads-village__graph(issue="<first-bead-id>", compact=true)` (required by beads-village unless `--all` is passed).
6. Advance `session.json` to `phase_5_execution`:
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_5_execution --session-id <id> --data '{"is_final_phase":true}'
   ```

---

## Step 5: Full SLP Execution & Per-Bead Review

Run execution and per-bead review with the exact same SLP enforcement as Mr.Beads Full:

1. **Worker persistence (HARD-GATE):** Write `.oh-my-beads/plans/worker-{bead-id}.md` before spawning each Worker (see `phase-5-execution.md`).
2. **Execute:** Run Workers sequentially or in parallel (`oh-my-beads:swarming`) per the mode selected at `GATE 1`.
3. **Per-bead review & close (see `phase-6-review.md`):**
   - Worker sends `[DONE] <id>` with `HANDBACK: Engineer DONE` and stops writing.
   - Master sends `[REVIEW-PLAN] <id>` (`Round`, `Bead-Risk`, `Risk`, `Seats`, `Reason`) → hook freezes candidate.
   - Master spawns planned seat(s) per `Risk: R0–R3` (`reviewer`, `verifier`, `security-reviewer`) with `BEAD`, `CANDIDATE`, `ROUND`.
   - Master rules on every material finding, records `[ACCEPT] <id>` (or `[CHANGES_REQUESTED] <id>` and resumes Worker via `SendMessage`), and calls `done(id, msg="ACCEPT <candidate>")`. Never `br close`.

---

## Step 6: Batch Verification, Round Review & Wrap-Up

1. Transition `session.json` to `phase_6_review` (if not already) and spawn **1× Batch Verifier** (`oh-my-beads:verifier`, `model="sonnet"`, `DISPOSITION: Reviewer`, `MODE: batch`, `PHASE-REVIEW: <slug> 1`).
2. **Round Review (`[ROUND-REVIEW]`):**
   - **All beads R0/R1:** Skip Phase 6.5 specialist seats and send `[ROUND-REVIEW]` with `Seats: none`, `Mode: skipped-r0-r1`, and a non-empty `Reason` (e.g., `All beads in Lite run are R0/R1; per-bead review and batch verifier passed`).
   - **Any bead R2/R3:** Transition to `phase_6_5_full_review` and run the Phase 6.5 specialist seats per `phase-6-review.md`, then send `[ROUND-REVIEW]`.
3. Send `[ROUND-CLOSE] <slug> 1` (triggers Supervisor hybrid audit when configured).
4. Transition `session.json` to `phase_7_summary` and complete wrap-up per `phase-7-summary.md`:
   - Verify closure with `br list --json`.
   - Write `.oh-my-beads/history/<slug>/WRAP-UP.md`.
   - Run fast wrap-up / compounding as applicable.
   - Close session via `state-bridge.cjs`:
     ```bash
     node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase complete --active false --session-id <id>
     ```
