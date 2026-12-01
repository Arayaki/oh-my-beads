# Phase 1: Requirements & Clarification (Two-Spawn Pattern)

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   Phase 1 pattern: Explorers map → Scout explores → Master runs Q&A → Scout synthesizes. The Scout cannot spawn;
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
     model="opus"
   )
   ```

   Scout returns: exploration findings (codebase patterns, architecture notes, domain classification)
   + a prioritized questions list (max 8 questions, each with impact level, context, and options), ending with `HANDBACK: Scout DONE`.

   **Parallel Scouts (complex, multi-domain requests):**
   For requests that span multiple distinct domains or areas (e.g., backend API + frontend UI + infrastructure),
   Master MAY spawn 2-3 Scout subagents in Exploration Mode in parallel, each with a different `## Focus Area`
   (and its own Explorer Findings). Master merges all exploration outputs (dedup overlaps, combine question lists)
   before Step 2. For single-domain or straightforward requests, one Scout is sufficient.

   **Step 2 — Master-Managed Q&A Loop:** Master asks Scout's questions one at a time via AskUserQuestion
   (highest impact first), recording each answer as a permanent locked decision `D{N}`. One question per AskUserQuestion call (the `questions` array has one entry); never batch several questions into one call. Follow the full protocol
   (decision format, "just decide", contradiction handling) in `phase1-qa-loop.md` (the same folder as this file).

   **Step 3 — Spawn Scout (Synthesis Mode):**

   Scout receives all exploration findings + locked decisions, writes CONTEXT.md.

   ```
   Agent(
     description="Scout synthesis",
     subagent_type="oh-my-beads:scout",
     prompt="DISPOSITION: Scout\nFEATURE: <slug>\n\n## Mode: Synthesis\n\n## Exploration Findings\n<exploration output from Step 1>\n\n## Locked Decisions\n<D1, D2, D3...>",
     model="opus"
   )
   ```

   Scout writes `.oh-my-beads/history/<feature>/CONTEXT.md` and returns `HANDBACK: Scout DONE`.

   **HITL Gate 1:** Present locked decisions to user. User approves or revises. First line is `GATE 1`;
   follow the Gates rules (show the newest Supervisor report path if one exists).
   ```
   AskUserQuestion: "GATE 1\nReview decisions D1-DN in CONTEXT.md. Approve to proceed to planning?"
   Options: [Approve, Revise (re-run Scout with feedback)]
   ```
