---
name: compounding
description: >-
  Capture learnings from completed features to make future work faster.
  Invoke after Phase 6 review completes and all beads are closed. Uses a 2-tier fast-path:
  Clean Fast Wrap-Up (0 analysts) for clean runs (any bead count), or 1 consolidated read-only analyst
  (patterns/decisions/failures/exit-audit), synthesizes into
  .oh-my-beads/history/learnings/YYYYMMDD-[slug].md, promotes critical items to
  critical-patterns.md. Trigger: Phase 7 of Master workflow, or manual invocation.
  Key output: critical-patterns.md is read by Scout and Architect at session start —
  this is the flywheel that makes the ecosystem smarter over time.
---

<Purpose>
Close the loop on completed features. Every session that runs compounding makes the next one
cheaper by capturing reusable patterns, recording decisions that worked (or didn't), and
preventing repeat failures. Skip this step and the ecosystem stays flat; run it and it compounds.
</Purpose>

<Use_When>
- Phase 7 of Master workflow (all beads closed, review complete)
- After debugging sessions that surfaced non-obvious root causes
- After any cancelled session that produced useful learnings
- Manual invocation: "compound", "capture learnings", "what did we learn"
</Use_When>

<Do_Not_Use_When>
- Trivial one-line changes where nothing reusable emerged
- Session cancelled before any meaningful work was done
</Do_Not_Use_When>

<Why_This_Exists>
Teams who systematically capture and re-inject learnings reduce time-to-complete on subsequent
features by 30-50%. This skill closes the loop. Each feature that runs through compounding makes
the next one cheaper. Skip this step and the ecosystem stays flat. Run it and it gets smarter
every cycle.
</Why_This_Exists>

<Execution_Policy>
- Complete all phases in order
- Phase 2 uses a 2-tier fast-path: Clean Fast Wrap-Up (0 analyst subagents on clean runs with `P1=0`, `retries=0`, `debug_notes=0`, regardless of bead count) or 1 consolidated read-only analyst (`oh-my-beads:explorer`, haiku-class and read-only, run with `model="sonnet"`, `MODE: analysis`; optional 2-analyst split only if `>= 3` phases AND `>= 10` beads). `executor` is a Mr.Fast Engineer with write tools and is not used here.
- Only the orchestrator (Master) writes the final learnings file — analysts are read-only and return their tables in the handback
- Be specific — "test more carefully" is worthless; name the file, the function, the scenario
- Do NOT fabricate findings — if the feature ran smoothly, write that
</Execution_Policy>

<HARD-GATE>
**Learnings MUST be written before closing the feature.** The Master MUST invoke compounding
and wait for the learnings file to be written before marking the feature as complete. Closing
a feature without running compounding breaks the flywheel — future sessions lose the benefit
of this session's experience. This is non-negotiable for any feature that completes Phase 5
execution. The only exception is trivial one-line changes where nothing reusable emerged.
</HARD-GATE>

<HARD-GATE>
**Skill Promotion: Only promote genuinely reusable knowledge.** Never promote project-specific
one-time fixes into skill files. A promoted skill must pass ALL three gates:
1. **Reusable** — The knowledge applies to future features, not just the one that produced it.
2. **Actionable** — The skill contains a concrete fix (code change, config adjustment, command)
   with enough context that a future agent can apply it without further investigation.
3. **Triggerable** — The skill has identifiable error messages, file patterns, or symptom keywords
   that the skill-injector can match against future prompts.
If ANY gate fails, do NOT create the skill file. Log the skip reason and move on.
</HARD-GATE>

<Steps>
1. **Phase 1: Gather Context**
   Resolve the active session state directory `<S>` = `~/.oh-my-beads/projects/{hash}/sessions/{session_id}` (from `OMB-STATE: dir=<S>` printed at SessionStart, or via `state-bridge.cjs status`).

   Read all artifacts from the completed feature:
   ```
   .oh-my-beads/history/<feature>/CONTEXT.md     — locked decisions
   .oh-my-beads/plans/plan.md                    — implementation plan
   .oh-my-beads/history/<feature>/WRAP-UP.md     — Phase 7 summary (if exists)
   .oh-my-beads/history/debug-notes.md           — failure patterns captured by debugging skill (if exists)
   <S>/session.json                              — runtime state (sessions/{session_id}/session.json)
   <S>/tool-tracking.json                        — files modified, failures (if exists)
   <S>/subagent-tracking.json                    — agent lifecycle (if exists)
   ```

   Also run:
   ```bash
   git log --oneline -20                         # recent feature commits
   br list --label learnings-candidate --json    # candidate learnings flagged by Reviewers (if any)
   ```

   Build internal summary: what was built, what risks were flagged, what debug notes or `learnings-candidate` beads surfaced, and what surprises emerged.

   **If no history files exist:** fall back to reading the session summary, `debug-notes.md` / `learnings-candidate` beads (if any), and recent git diff.
   Compounding is still valuable even with partial context.

2. **Phase 2: Analysis (2-Tier Fast-Path)**

   Choose the analysis tier from Phase 1 session metrics (never spawn 4 separate analysts):

   **Tier 1 — Clean Fast Wrap-Up (0 analyst subagents):**
   Use whenever ALL of the following hold — **regardless of bead count** (no bead-count cap):
   - `0` P1 findings across the session
   - `0` Worker `CHANGES_REQUESTED` retries
   - `0` debug notes (no entries for this feature in `.oh-my-beads/history/debug-notes.md` and no `learnings-candidate` beads)
   - No multi-phase (`>= 2` phases) architectural pivots occurred

   When Tier 1 applies:
   - Spawn **0** analyst subagents.
   - Master writes `.oh-my-beads/history/learnings/YYYYMMDD-<slug>.md` (recording the clean run + key locked decisions from `CONTEXT.md` / `plan.md`) and `WRAP-UP.md` directly.
   - Proceed directly to Phase 3 (triage/frontmatter), Phase 4 (critical promotion check), Phase 5 (skill promotion check), and Phase 6 (session state update). Both `<HARD-GATE>` blocks still apply — the learnings file is ALWAYS written.

   **Tier 2 — Consolidated Single Analyst (1 subagent):**
   Use whenever ANY of the following hold:
   - `>= 1` P1 finding
   - `>= 1` Worker `CHANGES_REQUESTED` retry
   - `>= 1` debug note or `learnings-candidate` bead
   - Multi-phase run (`>= 2` phases) where architectural pivots occurred

   Master spawns **1** `oh-my-beads:explorer` (`model="sonnet"`, `MODE: analysis`) covering all four categories (**Patterns**, **Decisions**, **Failures**, **Exit-State Audit**) in a single structured `HANDBACK: Scout DONE` pass. The analyst is read-only (no temp files; do NOT have the analyst write the final learnings file). Pass `DISPOSITION: Scout`, `FEATURE: <slug>`, `MODE: analysis`, `STATE_DIR: <S>` (where `<S>` is the resolved `~/.oh-my-beads/projects/{hash}/sessions/{session_id}` path), any `learnings-candidate` bead summaries from Phase 1, and point to `.oh-my-beads/history/debug-notes.md` (if present).

   ```
   Agent(
     description="Consolidated compounding analysis (patterns, decisions, failures, exit-audit)",
     subagent_type="oh-my-beads:explorer",
     prompt="DISPOSITION: Scout\nFEATURE: <slug>\nMODE: analysis\nSTATE_DIR: <S>\n\nRead the feature artifacts — CONTEXT.md, plan.md, WRAP-UP.md (if exists), .oh-my-beads/history/debug-notes.md (if exists), any learnings-candidate beads provided below, and <S>/session.json, <S>/tool-tracking.json, <S>/subagent-tracking.json (under sessions/{session_id}/). Cover all four analysis sections in one pass:

## 1. Reusable Patterns
Identify code, architecture, process, and integration patterns worth standardizing. Be specific (actual files, functions, modules). If fewer than 2 patterns found, state that explicitly.

| Name | Description | File/Location | Applicable-when | Reusability |
|------|-------------|---------------|-----------------|-------------|
| <concise name> | <what it does, why valuable> | <specific file path> | <condition for future use> | High / Medium / Low |

## 2. Key Decisions
Identify good calls, bad calls, surprises, and conscious trade-offs.

| Decision | Choice Made | Alternatives Rejected | Outcome | Tag | Recommendation |
|----------|-------------|----------------------|---------|-----|----------------|
| <what was decided> | <what was chosen> | <what was rejected> | <how it played out> | GOOD_CALL / BAD_CALL / SURPRISE / TRADEOFF | <imperative advice> |

## 3. Failures, Blockers & Waste
Identify bugs/root causes, wrong assumptions, blockers, wasted effort, missing prerequisites, and test gaps (including debug-notes.md and learnings-candidate beads). If the feature ran smoothly, write that honestly — do not fabricate failures.

| What Happened | Root Cause | Time Blocked (est.) | Prevention Rule |
|---------------|-----------|---------------------|-----------------|
| <specific description> | <why it happened> | <minutes/hours> | <Always.../Never.../When X, do Y...> |

## 4. Exit-State Audit (Planned vs Actual)
Compare plan.md acceptance criteria and CONTEXT.md locked decisions (D1, D2...) against what was delivered.

### Planned vs Actual
| Story/Item | Planned | Actual | Status |
|------------|---------|--------|--------|
| <story from plan> | <what was planned> | <what was delivered> | DELIVERED / PARTIAL / DROPPED / EMERGED |

### Decision Compliance
| Decision | Honored? | Notes |
|----------|----------|-------|
| D1: <title> | Yes / No / Partially | <explanation> |

### Scope Assessment & Exit-State Summary
- **Scope creep items**: work that emerged unplanned
- **Dropped items**: planned work not delivered
- **Scope fidelity score**: High (>90%) / Medium (70-90%) / Low (<70%)
- **Planned vs actual exit state & gap**: <concise summary>

Return all four sections in your handback `Facts:` field (with `Inferences:` and `Unknowns:`) and end with `HANDBACK: Scout DONE`.",
     model="sonnet"
   )
   ```

   **Optional 2-Analyst Split (large multi-phase sessions only):**
   Only if the session spanned `>= 3` phases **AND** `>= 10` beads, Master may split Tier 2 into **2** parallel `oh-my-beads:explorer` (`model="sonnet"`, `MODE: analysis`, `STATE_DIR: <S>`) spawns:
   - **Analyst A:** Sections 1–2 (Reusable Patterns + Key Decisions)
   - **Analyst B:** Sections 3–4 (Failures/Blockers/Waste + Exit-State Audit)

3. **Phase 3: Synthesis & Triage**

   After Phase 2 completes:

   **Step 3.1 — Gather findings:**
   - **Tier 1 (Clean Fast Wrap-Up):** Synthesize directly from the Phase 1 artifacts (`CONTEXT.md`, `plan.md`, `WRAP-UP.md`, `session.json`, `git log`).
   - **Tier 2 (Consolidated Analyst or optional 2-analyst split):** Read the analyst handback(s) (`Facts:` tables).

   **Step 3.2 — Triage each finding:**
   - `domain`: which technical area — use one of the standard domain tags:
     `security`, `architecture`, `testing`, `performance`, `database`, `auth`,
     `api`, `ui`, `devops`, `agent-coordination`, `bead-decomposition`, or a custom tag
   - `severity`: `critical` (affects multiple features, prevents serious waste) vs `standard` (valuable but specific)
   - `applicable-when`: concise condition for when future agents should apply this
   - `category`: `pattern` | `decision` | `failure` | `exit-audit`
   - `anti_patterns`: which of the shipped anti-pattern ids (`AP-1`..`AP-8`) the feature hit. Take them from
     `reviews/<id>.json` `ap[]` under the session state dir, from the `supervisor-<n>.md` reports in
     `.oh-my-beads/history/<feature>/`, and from the analysts' findings. Use `[]` when none were hit.

   **Step 3.3 — Create slug:** `<primary-topic>-<secondary-topic>` (e.g., `auth-token-refresh`)

   **Step 3.4 — Write learnings file:**
   ```
   .oh-my-beads/history/learnings/YYYYMMDD-<slug>.md
   ```
   Use the format from `${CLAUDE_SKILL_DIR}/references/learnings-template.md`. Include distilled entries from `.oh-my-beads/history/debug-notes.md` and `learnings-candidate` beads where applicable.

4. **Phase 4: Promote Critical Learnings & Prune**

   **Step 4.1 — Append critical learnings:**

   For every finding tagged `severity: critical`, check promotion criteria:
   - Affects more than one potential future feature
   - Would cause meaningful wasted effort if unknown
   - Is generalizable, not implementation-specific

   If criteria met, append to `.oh-my-beads/history/learnings/critical-patterns.md`:
   ```markdown
   ## [YYYYMMDD] <Learning Title>
   **Category:** pattern | decision | failure
   **Feature:** <feature-name>
   **Tags:** [tag1, tag2]

   <2-4 sentence summary and what to do differently>

   **Full entry:** history/learnings/YYYYMMDD-<slug>.md
   ```

   If `critical-patterns.md` doesn't exist, create it with header:
   ```markdown
   # Critical Patterns

   Promoted learnings from completed features. Read this file at the start of every
   exploration (Scout) and planning (Architect) phase. These are the lessons that cost
   the most to learn and save the most by knowing.

   ---
   ```

   **Step 4.2 — Prune `critical-patterns.md` AFTER appending new critical entries:**

   **Threshold: 50 entries. Archive count: 20 oldest entries.**

   After Step 4.1 finishes appending all new critical entries, count total entries in `critical-patterns.md`
   (each entry starts with `## [`):
   ```
   Grep pattern="^## \[" path=".oh-my-beads/history/learnings/critical-patterns.md" output_mode="count"
   ```

   If total entries exceed **50**:
   1. Read `critical-patterns.md` and identify the **oldest 20** entries (by date prefix in headers)
   2. Append those **20** entries to the archive file:
      ```
      .oh-my-beads/history/learnings/critical-patterns-archive.md
      ```
      If the archive file does not exist, create it with header:
      ```markdown
      # Critical Patterns Archive

      Archived entries from critical-patterns.md. These are older learnings that have been
      rotated out to maintain signal-to-noise ratio in the active patterns file.
      Entries are appended, never overwritten.

      ---
      ```
      Append the **20** oldest entries to the archive (do NOT overwrite existing archive content).
   3. Remove the **20** archived entries from `critical-patterns.md`
   4. Log: `"Archived 20 oldest patterns to maintain signal-to-noise ratio (threshold: 50, archived: 20)"`
   5. Record `"patterns_archived": 20` and `"archive_path": ".oh-my-beads/history/learnings/critical-patterns-archive.md"` for Phase 6 (otherwise `"patterns_archived": 0, "archive_path": null`).

5. **Phase 5: Skill Promotion**

   After writing the learnings file and promoting critical findings, check whether any
   learnings should be promoted into learned skill files that the skill-injector can
   auto-discover and inject into future prompts.

   **Step 5.1 — Identify Promotion Candidates**

   Scan the learnings file written in Phase 3 (YYYYMMDD-<slug>.md). A learning qualifies
   for skill promotion if it meets EITHER condition:

   - **P1/Critical severity:** Any finding tagged `severity: critical`
   - **Actionable pattern match:** The learning content contains ALL of:
     - Specific error messages OR file paths (identifiable trigger material)
     - An actionable fix (concrete code change, config adjustment, or command)

   Look for these signals in the learning content:
   - `error:` or exact error message text (quoted strings, stack traces)
   - File paths (e.g., `scripts/foo.mjs`, `src/auth/token.ts`)
   - `fix:` or imperative fix instructions ("Always...", "Never...", "Change X to Y")

   **Step 5.2 — Apply Quality Gates (HARD-GATE)**

   For each candidate, apply all three promotion gates:

   | Gate | Question | Gate fails → Skip |
   |------|----------|-------------|
   | **Reusable** | Does this apply to future features, not just this one? | One-time migration fix, environment-specific issue → skip |
   | **Actionable** | Does it contain a concrete fix an agent can apply? | Vague advice like "be more careful" → skip |
   | **Triggerable** | Can the skill-injector match it via error messages, file names, or symptoms? | No identifiable trigger keywords → skip |

   If ANY gate fails, log: `"Skipped skill promotion for '<learning-title>': failed <gate-name> gate"`
   and move to the next candidate.

   **Step 5.3 — Generate Skill File**

   For each candidate that passes all three gates, create a skill file at:
   ```
   {cwd}/.oh-my-beads/skills/<slug>.md
   ```

   The skill file MUST use the same format as the Learner skill (inline template below):

   ```yaml
   ---
   name: <slug>
   description: <one-line summary — what goes wrong and how to fix it>
   triggers:
     - <exact error message fragment>
     - <file or module name>
     - <symptom keyword>
   source: compounding
   tags:
     - <domain tag from learning>
   ---

   # Problem

   <What goes wrong — extracted from the learning's "What Happened" and
   "Root Cause / Key Insight" sections. Include exact error messages and
   file paths.>

   # Solution

   <The exact fix — extracted from the learning's "Recommendation for Future Work"
   section. Include specific file changes, config adjustments, or commands.>
   ```

   **Slug rules:** Same as Learner — lowercase, hyphens only, 3–5 words.
   Pattern: `<domain>-<specific-problem>` (e.g., `auth-token-refresh-race`).

   **Trigger derivation:** Extract triggers from:
   - Error message fragments (verbatim, not paraphrased)
   - File names or module names mentioned in the learning
   - Symptom keywords from the "What Happened" section
   - At least 2 triggers per skill, ideally 3–5

   **Source field:** Use `source: compounding` (not `learned`) to distinguish
   auto-promoted skills from manually created ones.

   **Step 5.4 — Report Promotions**

   Track the number of skills promoted for the final report. Log each promotion:
   ```
   Promoted skill: <slug> → .oh-my-beads/skills/<slug>.md (triggers: <trigger1>, <trigger2>)
   ```

6. **Phase 6: Update Session State**
   Update `<S>/session.json` (via `state-bridge.cjs write`):
   ```json
   {
     "compounding_complete": true,
     "learnings_file": "history/learnings/YYYYMMDD-<slug>.md",
     "critical_promotions": N,
     "patterns_archived": 0,
     "archive_path": null,
     "skills_promoted": M
   }
   ```
   (When Step 4.2 pruned `critical-patterns.md`, set `"patterns_archived": 20` and `"archive_path": ".oh-my-beads/history/learnings/critical-patterns-archive.md"`.)

   Report to Master:
   ```
   Compounding complete.
   - Learnings: .oh-my-beads/history/learnings/YYYYMMDD-<slug>.md
   - Critical promotions: N findings added to critical-patterns.md
   - Patterns archived: K (archive: .oh-my-beads/history/learnings/critical-patterns-archive.md, if K > 0)
   - Skills promoted: M learned skill files created in .oh-my-beads/skills/
   - Total accumulated learnings: <count of files in history/learnings/>
   ```
</Steps>

<Tool_Usage>
- **Read, Glob, Grep** — Gather artifacts from feature history, `.oh-my-beads/history/debug-notes.md`, and `<S>` (`sessions/{session_id}/`)
- **Agent** — Master spawns 0 analysts on Clean Fast Wrap-Up, or 1 consolidated analyst (`oh-my-beads:explorer`, `model="sonnet"`, `MODE: analysis`, passing `STATE_DIR: <S>`; optional 2-analyst split only if `>= 3` phases AND `>= 10` beads)
- **Write** — Learnings file, `critical-patterns.md`, `critical-patterns-archive.md`, and promoted skill files (`.oh-my-beads/skills/*.md`)
- **Bash** — `git log`, `br list --label learnings-candidate --json`, and `state-bridge.cjs`
- **NEVER:** Edit source code, reserve, claim, done, spawn the Supervisor
</Tool_Usage>

<Examples>
<Good>
After completing a REST API feature, compounding captures:
- Pattern: "API route + Zod schema + test triad" (reusable for all CRUD endpoints)
- Decision: "D3 chose JWT over sessions — correct call, simplified horizontal scaling"
- Failure: "Missing database index on user_id caused 500ms queries under load"
  Prevention: "Always add indexes for foreign keys used in WHERE clauses"
Why good: Specific, actionable, names files and scenarios. Future agents can apply these.

The failure learning gets promoted to a skill file because it has:
- Specific error: "500ms queries under load"
- File context: database index on user_id
- Actionable fix: "Always add indexes for foreign keys used in WHERE clauses"
→ Created `.oh-my-beads/skills/db-missing-fk-index.md` with triggers: ["500ms queries", "user_id", "foreign key index"]
</Good>

<Bad>
Compounding writes: "We should test more" and "The architecture was good."
Why bad: Vague. Names no files, no functions, no scenarios. Future agents learn nothing.
Cannot be promoted to a skill — no error messages, no file paths, no actionable fix.
</Bad>
</Examples>

<Escalation_And_Stop_Conditions>
- If no artifacts exist (cancelled before Phase 1): write minimal learnings from git diff only
- If feature ran smoothly with no surprises: write short file noting what worked. Don't invent problems.
</Escalation_And_Stop_Conditions>

<Final_Checklist>
- [ ] All feature artifacts read (`CONTEXT.md`, `plan.md`, `debug-notes.md`, `learnings-candidate` beads, and `<S>` under `sessions/{session_id}/`)
- [ ] Phase 2 completed via Clean Fast Wrap-Up (0 spawns) or 1 consolidated analyst (patterns, decisions, failures, exit-audit) with `STATE_DIR: <S>` passed (or optional 2-analyst split if `>= 3` phases AND `>= 10` beads)
- [ ] Learnings file written with YAML frontmatter, domain tags and `anti_patterns:`
- [ ] Critical findings promoted to `critical-patterns.md` (if any)
- [ ] `critical-patterns.md` pruned AFTER Phase 4 appends if >50 entries (oldest 20 archived to `critical-patterns-archive.md`)
- [ ] Skill promotion: qualifying learnings promoted to `.oh-my-beads/skills/` (HARD-GATE quality gates applied)
- [ ] Learnings written before feature close (HARD-GATE)
- [ ] Session state updated (including `skills_promoted`, `patterns_archived`, and `archive_path`)
- [ ] Report sent to Master
</Final_Checklist>

<Advanced>
## The Flywheel

```
Feature N → compounding → critical-patterns.md
                        → .oh-my-beads/skills/*.md (promoted skills)
                              ↓
Feature N+1 → Scout reads critical-patterns.md → asks better questions
            → Architect reads critical-patterns.md → avoids known pitfalls
            → skill-injector matches triggers → injects relevant skills into prompts
            → Worker applies known patterns → fewer failures
                              ↓
Feature N+1 → compounding → critical-patterns.md grows
                           → more skill files promoted
                              ↓
Feature N+2 starts even smarter...
```

## Red Flags

- Do NOT skip compounding because "we're in a hurry" — the flywheel only works if it runs every cycle
- Do NOT promote everything as critical — critical-patterns.md is read at session start; automated pruning archives the oldest 20 entries when count exceeds 50, but keep promotions genuinely critical to avoid dilution
- Do NOT write generic learnings — "test more carefully" is worthless; name the specific file, function, and scenario
- Do NOT fabricate findings — if the feature ran smoothly, write that honestly
- Do NOT promote one-time fixes as skills — "fixed typo in config.json" is not reusable knowledge; skill files must pass all three quality gates (Reusable, Actionable, Triggerable)
- Do NOT paraphrase error messages in skill triggers — use EXACT error text for reliable matching
</Advanced>
