# Phase 1: Requirements & Clarification (Two-Spawn Pattern)

Moved from the master skill's SKILL.md. Read it before you start this phase. The HARD-GATE lines and the pointer stay in SKILL.md.

   On entry, update session.json via `state-bridge.cjs`:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase phase_1_exploration --session-id <id>
   ```

   Phase 1 pattern: Repo-size check (`< 100` skips Explorers, else Explorers map) → Scout explores → Master persists `research.md` & runs Smart Batched Q&A → Master writes `CONTEXT.md` directly (`<= 6` decisions) or Scout synthesizes (`> 6` decisions) → conditional `GATE 1`. The Scout cannot spawn; Master spawns Explorers when needed and passes their findings.

   **Step 0 — Adaptive Discovery Check & Optional Explorers (1–2, in parallel, haiku):**
   Run a metadata-only repo size check via Bash (`git ls-files | wc -l`) or read the cached count from `project-memory.json`:
   - **`< 100` source files and single-package repo:** Skip the `Explorer (haiku)` pre-step and spawn `1 Scout (sonnet)` directly in Step 1 (pass `## Explorer Findings\nSkipped (< 100 files, single-package); use targeted Glob/Grep/Read directly.`).
   - **`>= 100` source files OR `>= 3` distinct domains:** Spawn `1–2 Explorer (haiku)` subagents in parallel to map the codebase:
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
   + a prioritized questions list (max 8 questions, each with impact level, `Depends-On: none | Q<n>`, context, and options), ending with `HANDBACK: Scout DONE`.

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

   **Step 2 — Master-Managed Smart Batched Q&A Loop:** If Scout returns `0` questions (clear prompt), skip Q&A completely. Otherwise, Master batches `2–4` independent (`Depends-On: none`) questions into one `AskUserQuestion` call (using its native multi-entry `questions` array, highest impact first) and asks dependent (`Depends-On: Q<k>`) questions sequentially (1 per call, after `Q<k>` is answered), recording each answer as a permanent locked decision `D{N}`. Follow the full protocol (Smart Batching, decision format, "just decide", contradiction handling) in `phase1-qa-loop.md` (the same folder as this file).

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

   **HITL Gate 1 (Conditional):**
   - **Happy path (`<= 6` user-answered decisions and no `HIGH`-impact decision was `Scout-defaulted`):** Skip standalone `GATE 1` and transition directly to `phase_2_planning` (`D1..DN` are summarized in the compact `GATE 2` prompt).
   - **Conditional trigger (`> 6` decisions triggered Scout Synthesis OR any `HIGH`-impact decision was `Scout-defaulted`):** Update session.json to `gate_1_pending` (`state-bridge.cjs write --phase gate_1_pending --session-id <id>`), then present locked decisions to user. User approves or revises. First line is `GATE 1`; follow the Gates rules (show the newest Supervisor report path if one exists).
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
