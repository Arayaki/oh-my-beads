# Phase 6: Per-Bead Review, Verdict and Close, and Phase 6.5

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   **Per-bead flow (for every bead after its Worker's `[DONE] <id>`; seats only for Risk R1 or higher):**

   1. **Plan and freeze.** Send the plan; this freezes the candidate (hash of the bead's reserved paths) and returns it:
      ```
      mcp__beads-village__msg(subj="[REVIEW-PLAN] <id>", to="all", thread="<id>",
        body="Round: <n>\nBead-Risk: R<0-3>\nRisk: R<0-3>\nDowngrade-Reason: <text or none>\nSeats: <comma list or none>\nReason: <text, include the protocol.md floor>")
      ```
      `Round` is `1` the first time and `previous + 1` after every `CHANGES_REQUESTED`. The hash arrives as `Candidate frozen: <id> round <n> sha256:...`
      and is stored in `reviews/<id>.json` under the session state dir; `Read` it if the context line is missing.
      For R0 skip the seats: the next step is `[ACCEPT]` with that hash.
   2. **Spawn the seats** (parallel) with a neutral brief: outcome, candidate, mandate, facts, falsifiable questions.
      ```
      Agent(description="Review <id>: <seat>", subagent_type="oh-my-beads:<reviewer|verifier|security-reviewer>",
            prompt="DISPOSITION: Reviewer\nFEATURE: <slug>\nBEAD: <id>\nMODE: review\nCANDIDATE: sha256:<hex>\nROUND: <n>\n\n## Mandate\n<lens>\n\n## Acceptance Criteria\n<bead criteria>\n\n## Facts\n<paths, decisions D#>\n\n## Questions\n<falsifiable questions>",
            model="sonnet")
      ```
      Never name the Worker, never state a verdict you expect, never paste earlier findings into a first-review brief
      (the hook denies `expected verdict`, `should pass`, `should approve`, `prior findings:`).
   3. **Collect** each seat's `[APPROVE] <id>` or `[FINDINGS] <id>` (`inbox(thread="<id>", all=true)`) and its handback.
   4. **Rule.** For each material finding give the reason and the residual risk. `P1 > 0` from any seat forbids `ACCEPT`.
      Missing required proof (for example a `verifier` with no command) is not acceptable as recorded risk: ask for the check.
   5. **Record the verdict** (main thread only; `msg(subj=..., to="all", thread="<id>", body=...)`, one `Key: value` per body line):
      ```
      subj: [ACCEPT] <id>
      body: Verdict: ACCEPT
            Round: <n>
            Candidate: sha256:<hex>
            Seats-Returned: <seat>=<APPROVE|FINDINGS>,...   (or SKIPPED)
            Findings-Ruled: <n or none>
            Evidence: <line>

      subj: [CHANGES_REQUESTED] <id>
      body: Verdict: CHANGES_REQUESTED
            Round: <n>
            Required: <list>

      subj: [BLOCKED] <id>
      body: Verdict: BLOCKED
            Needs: <text>
      ```
      Then, after `[ACCEPT]`: `mcp__beads-village__done(id="<id>", msg="ACCEPT <candidate>")`.
   6. **CHANGES_REQUESTED path (max 2 retries per bead):** resume the existing Worker with `SendMessage` to its agent ID so it keeps context:
      ```
      SendMessage(to="<worker-agent-id>",
                  message="CHANGES_REQUESTED for <id> (round <n>):\n<findings, file:line, required fixes>\nFix only these, re-verify, re-send [DONE], release.")
      ```
      If the ID is unavailable or the resume is refused, spawn a fresh `Agent(subagent_type="oh-my-beads:worker", ...)` whose
      prompt includes `worker-<id>.md` plus the findings. After the Worker's new `[DONE]`, send a new `[REVIEW-PLAN]` with
      `Round: <n+1>`, then re-review by resuming the same seat (`SendMessage`, first line
      `RE-REVIEW <id> ROUND <n+1> CANDIDATE sha256:<hex>`, plus its own prior findings). A replacement seat gets a neutral first brief.
      Prior approval never carries to a new candidate. After 2 failed retries invoke the debugging skill, then escalate to the user.
      Three consecutive findings of the same class mean investigate the mechanism, not a fourth point fix.

   **Batch verification (after all per-bead rulings of the phase):** read project memory for build commands, then spawn a
   `verifier` (`MODE: batch`, `PHASE-REVIEW: <slug> <k>`) on the phase candidate (union of the phase's exclusive paths):
   ```
   Read ~/.oh-my-beads/projects/{hash}/project-memory.json   # build.test, build.build, build.lint if present
   ```
   Result is `APPROVE` or `FINDINGS` plus `Commands` (`<cmd> => exit <n>`). On failure identify the bead(s) and resume the
   Worker(s); max 2 iterations. Skip it only if every bead of the phase was R0 and no source changed.

   **Phase 6.5: Feature-Level Full Review (Master spawns the seats; round risk = highest bead risk of the phase)**

   | Round risk | Seats |
   |------------|-------|
   | all R0 | none: send `[ROUND-REVIEW] <slug> <k>` with body `Seats: none` and `Reason: <text>` |
   | highest R1 | `code-reviewer` (Code+Architecture), `reviewer` with `MODE: learnings` |
   | R2 or R3 | `code-reviewer`, `security-reviewer`, `reviewer` with `MODE: learnings` |

   Spawn them with `PHASE-REVIEW: <slug> <k>`, `MODE: specialist` (or `learnings`), the build commands, CONTEXT.md, plan.md
   and the phase git diff. Specialist prompts live in `review-agent-prompts.md` of the reviewer skill; put `SEAT-INSTRUCTIONS: <absolute path>` in each seat's spawn prompt (path rule in the Spawn Table of SKILL.md).
   Send `[ROUND-REVIEW] <slug> <k>` (`Seats: <list>`, `Reason: <text>`) when done.

   **Findings become beads created by Master** (`add`, template `review-bead-template.md` of the reviewer skill):
   `P1` = fix bead in the same round, blocks Phase 7 (resume or spawn a Worker, then run it through the Phase 6 flow);
   `P2`/`P3` = follow-up beads.

   **Round close and loop-back check:**
   If `supervisor.at` in `~/.oh-my-beads/config.json` contains `round` (default), after EVERY phase (the final one too) send
   ```
   mcp__beads-village__msg(subj="[ROUND-CLOSE] <slug> <k>", to="all", body="Phase: <n>\nIs-Final-Phase: true|false")
   ```
   A hook starts the Supervisor run. Do not wait for it and do not start it yourself.
   ```
   if is_final_phase == false:
     → Loop back to Phase 3 (decomposition) for the next phase
     → Repeat Phase 3 → Phase 4 → Phase 5 → Phase 6 cycle

   if is_final_phase == true:
     → Proceed to Phase 7 (summary & compounding)
   ```

   Update session.json accordingly:
   - Loop back: `current_phase: "phase_3_decomposition"` (increment phase counter)
   - Final: `current_phase: "phase_7_summary"`
