# Phase 5: Execution

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   **Sequential Mode:**
   ```
   Loop until all beads for current phase are closed:
     1. mcp__beads-village__ls(status="ready") → pick first
     2. Write worker prompt to .oh-my-beads/plans/worker-{bead-id}.md
     3. Route by the bead's `Disposition:` field and keep the spawned agent ID:
        - `Disposition: Engineer` (default) → spawn Worker:
          Agent(description="Worker: <bead-id>", subagent_type="oh-my-beads:worker",
                prompt="DISPOSITION: Engineer\nFEATURE: <slug>\nBEAD: <bead-id>\n\nStartup hint: <bead-id> (read .oh-my-beads/plans/worker-<bead-id>.md)",
                model="sonnet")
        - `Disposition: TestEngineer` → spawn Test Engineer (standalone test bead only):
          Agent(description="TestEngineer: <bead-id>", subagent_type="oh-my-beads:test-engineer",
                prompt="DISPOSITION: TestEngineer\nFEATURE: <slug>\nBEAD: <bead-id>\n\nStartup hint: <bead-id> (read .oh-my-beads/plans/worker-<bead-id>.md). Claim the bead, reserve only your test files (reason=\"bead:<bead-id>\"), write and run tests, send [DONE] <bead-id> with HANDBACK: TestEngineer DONE, then release.",
                model="sonnet")
     4. Peer (`worker` or `test-engineer`): ls(status="ready") → claim() (bare claim() takes no bead ID; verify the claimed ID matches <bead-id>, or work the live claimed bead) → show(<claimed-id>) → reserve(..., reason="bead:<claimed-id>") → implement/test → HANDBACK: <Engineer|TestEngineer> DONE + [DONE] <claimed-id> → release.
        After [DONE] the Peer makes no further writes until resumed (the candidate is paused).
     5. → Phase 6 review for this bead
     6. ACCEPT → mcp__beads-village__done(id="<bead-id>", msg="ACCEPT <candidate>")
     7. CHANGES_REQUESTED → resume the same Worker or Test Engineer (see Phase 6; max 2 retries)
     8. Replacement / post-checkpoint Peer (bead is already `in_progress`, e.g., after `[CHECKPOINT] <bead-id>` + `HANDBACK: Engineer BLOCKED`, or when resuming by ID is unavailable):
        Spawn a fresh `oh-my-beads:worker` (or `oh-my-beads:test-engineer` with `DISPOSITION: TestEngineer` for `Disposition: TestEngineer` beads) with BOTH `BEAD: <bead-id>` AND `MODE: resume` (plus `.oh-my-beads/plans/worker-<bead-id>.md` and the checkpoint/findings) so it skips `claim()` and calls `show(<bead-id>)` + `reserve()` directly:
        Agent(description="Worker (resume): <bead-id>", subagent_type="oh-my-beads:worker",
              prompt="DISPOSITION: Engineer\nFEATURE: <slug>\nBEAD: <bead-id>\nMODE: resume\n\nRead .oh-my-beads/plans/worker-<bead-id>.md. Bead is already in_progress; skip claim() and call show(<bead-id>) + reserve() directly.\n<checkpoint state or findings>",
              model="sonnet")
   ```
   A Worker `REOPEN_REQUEST`, `DEPENDENCY_REQUEST` or `BLOCKED` is answered by Master: fix the premise, spawn the missing
   owner, or decide. Never spawn `test-engineer` as an unreserved side-helper on an Engineer bead (its unreserved writes
   are excluded from the frozen candidate hash, and writing a Worker's reserved file triggers an `AP-2` collision). Dedicated
   test work must be its own standalone bead tagged `Disposition: TestEngineer`, where `test-engineer` claims the bead,
   reserves its own test files (`reason="bead:<id>"`), sends `[DONE] <id>`, and goes through its own Phase 6 review.

   **Parallel Mode (Swarming):**
   Invoke the swarming skill for orchestrated parallel execution:
   ```
   Skill: oh-my-beads:swarming
   ```
   Even in parallel mode, write `worker-{bead-id}.md` for each bead before Workers claim them.
   `worker-{bead-id}.md` supplements (never strips or replaces) the live bead description from `show(id)`, and carries any newly discovered invariants, pinned tests, or verify commands learned from earlier beads in the same phase.

   See the `oh-my-beads:swarming` skill for full protocol and reference files.
