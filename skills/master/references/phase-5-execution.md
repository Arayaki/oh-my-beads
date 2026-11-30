# Phase 5: Execution

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   **Sequential Mode:**
   ```
   Loop until all beads for current phase are closed:
     1. mcp__beads-village__ls(status="ready") → pick first
     2. Write worker prompt to .oh-my-beads/plans/worker-{bead-id}.md
     3. Spawn Worker with single bead context and keep its agent ID:
        Agent(description="Worker: <bead-id>", subagent_type="oh-my-beads:worker",
              prompt="DISPOSITION: Engineer\nFEATURE: <slug>\nBEAD: <bead-id>\n\nStartup hint: <bead-id> (read .oh-my-beads/plans/worker-<bead-id>.md)",
              model="sonnet")
     4. Worker: claim → reserve(..., reason="bead:<bead-id>") → implement → HANDBACK: Engineer DONE + [DONE] <bead-id> → release.
        After [DONE] the Worker makes no further writes until resumed (the candidate is paused).
     5. → Phase 6 review for this bead
     6. ACCEPT → mcp__beads-village__done(id="<bead-id>", msg="ACCEPT <candidate>")
     7. CHANGES_REQUESTED → resume the same Worker (see Phase 6; max 2 retries)
   ```
   A Worker `REOPEN_REQUEST`, `DEPENDENCY_REQUEST` or `BLOCKED` is answered by Master: fix the premise, spawn the missing
   owner, or decide. A tests-for-bead need is a `test-engineer` spawn (`DISPOSITION: TestEngineer`, `BEAD`), before
   `[REVIEW-PLAN]`, so its test files are part of the frozen candidate. A test-engineer write into a reserved path after
   `[REVIEW-PLAN]` voids the candidate and needs `[REVIEW-PLAN]` with `Round + 1`.

   **Parallel Mode (Swarming):**
   Invoke the swarming skill for orchestrated parallel execution:
   ```
   Skill: oh-my-beads:swarming
   ```
   Even in parallel mode, write `worker-{bead-id}.md` for each bead before Workers claim them.

   See the `oh-my-beads:swarming` skill for full protocol and reference files.
