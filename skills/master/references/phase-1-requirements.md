# Phase 1: Requirements & Clarification (Two-Spawn Pattern)

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   On entry, update session.json via `state-bridge.cjs`:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_1_exploration --session-id <id>
   ```

   Phase 1 pattern: Explorers map → Scout explores → Master persists `research.md` & runs Q&A → Master writes `CONTEXT.md` directly (`<= 6` decisions) or Scout synthesizes (`> 6` decisions). The Scout cannot spawn;
   Master spawns the Explorers and passes their findings.

   **Step 0 — Spawn Explorers (1-2, in parallel, haiku):**
   ```
   Agent(description="Explorer: map <area>", subagent_type="oh-my-beads:explorer",
         prompt="DISPOSITION: Scout\nFEATURE: <slug>\nMODE: map\n\n## Request\n<request>\n\n## Area\n<area to map>",
         model="haiku")
   ```
   Explorers return facts, inferences and unknowns. Collect them as `## Explorer Findings`.

   **Step 1 — Spawn Scout (Exploration Mode):**

   Scout explores the codebase, classifies the domain, identifies gray areas, and returns
   a structured list of prioritized questions with concrete options — but does NOT ask them.

   ```
   Agent(
     description="Scout exploration",
     subagent_type="oh-my-beads:scout",
     prompt="DISPOSITION: Scout\nFEATURE: <slug>\n\n## Mode: Exploration\n\n## User Request\n<request>\n\n## Explorer Findings\n<findings>\n\n<LEARNINGS_CONTEXT>",
     model="sonnet"
   )
   ```

   Scout returns: exploration findings (codebase patterns, architecture notes, domain classification)
   + a prioritized questions list (max 8 questions, each with impact level, context, and options), ending with `HANDBACK: Scout DONE`.

   **Parallel Scouts (complex, multi-domain requests):**
   For requests that span multiple distinct domains or areas (e.g., backend API + frontend UI + infrastructure),
   Master MAY spawn 2-3 Scout subagents in Exploration Mode in parallel, each with a different `## Focus Area`
   (and its own Explorer Findings). Master merges all exploration outputs (dedup overlaps, combine question lists)
   before Step 1.5. For single-domain or straightforward requests, one Scout is sufficient.

   **Step 1.5 — Persist Discovery for Reuse (`research.md`):**
   Master writes the Phase 1 `explorer(map)` output and Scout Exploration codebase findings into `.oh-my-beads/plans/research.md`
   via `Write` (permitted under `<cwd>/.oh-my-beads/`). Master still NEVER calls `Read`, `Glob`, or `Grep` on source code —
   only persists the Peer findings returned in Steps 0–1. Phase 2 passes `.oh-my-beads/plans/research.md` directly to the Architect
   so the codebase is not scanned twice.

   **Step 2 — Master-Managed Q&A Loop:** Master asks Scout's questions one at a time via AskUserQuestion
   (highest impact first), recording each answer as a permanent locked decision `D{N}`. One question per AskUserQuestion call (the `questions` array has one entry); never batch several questions into one call. Follow the full protocol
   (decision format, "just decide", contradiction handling) in `phase1-qa-loop.md` (the same folder as this file).

   **Step 3 — Write `CONTEXT.md` (Master-Written for `<= 6` Decisions / Scout Synthesis Fallback for `> 6`):**

   - **When Q&A produced `<= 6` locked decisions (default fast path):** Master writes `.oh-my-beads/history/<slug>/CONTEXT.md`
     directly via `Write` (permitted under `<cwd>/.oh-my-beads/`), recording the locked decisions (`D1..DN`), scope, constraints,
     and key exploration takeaways from Step 1 — saving 1 full Scout Synthesis spawn.
   - **When Q&A produced `> 6` locked decisions (or complex cross-domain trade-offs):** Master spawns `oh-my-beads:scout`
     in Synthesis Mode (`model="sonnet"`) to consolidate the findings and locked decisions into `CONTEXT.md`:

   ```
   Agent(
     description="Scout synthesis",
     subagent_type="oh-my-beads:scout",
     prompt="DISPOSITION: Scout\nFEATURE: <slug>\n\n## Mode: Synthesis\n\n## Exploration Findings\n<exploration output from Step 1>\n\n## Locked Decisions\n<D1, D2, D3...>",
     model="sonnet"
   )
   ```

   Scout writes `.oh-my-beads/history/<slug>/CONTEXT.md` and returns `HANDBACK: Scout DONE`.

   **HITL Gate 1:** Update session.json to `gate_1_pending` (`state-bridge.cjs write --phase gate_1_pending --session-id <id>`), then present locked decisions to user. User approves or revises. First line is `GATE 1`;
   follow the Gates rules (show the newest Supervisor report path if one exists).
   ```
   AskUserQuestion: "GATE 1\nReview decisions D1-DN in CONTEXT.md. Approve to proceed to planning?"
   Options: [Approve, Revise (re-run Scout with feedback)]
   ```

   **Gate 1 `Revise` Protocol:**
   If the user chooses `Revise`:
   1. Transition back to `phase_1_exploration` (`state-bridge.cjs write --phase phase_1_exploration --session-id <id>`) and capture the user's specific corrections or unresolved questions.
   2. If new codebase facts are needed, spawn an Explorer (`MODE: map`) for the targeted area and append its findings to `.oh-my-beads/plans/research.md`; otherwise reuse prior `research.md` / Explorer Findings.
   3. Re-spawn Scout in Exploration Mode with the user's feedback (or run targeted Q&A per `phase1-qa-loop.md`) to lock updated decisions `D1..DN`.
   4. Overwrite `.oh-my-beads/history/<slug>/CONTEXT.md` with the revised decisions: Master writes it directly if `<= 6` decisions, or re-spawns Scout in Synthesis Mode (`model="sonnet"`) if `> 6` decisions.
   5. Transition to `gate_1_pending` and re-present `GATE 1` for approval.
