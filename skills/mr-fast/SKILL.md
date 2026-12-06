---
name: mr-fast
description: >-
  Mr.Fast mode reference — lightweight tiered workflow for quick fixes and small changes.
  Two execution lanes: Turbo (single Executor, haiku/sonnet) and Standard (read-only
  Fast Scout returning inline brief → Executor → CC-only Conditional Light Verify).
  beads_village used only for file locking when concurrent sessions/locks exist.
argument-hint: "[quick fix description]"
---

<Purpose>
Mr.Fast is the lightweight mode of Oh-My-Beads. While Mr.Beads provides a thorough
multi-phase workflow with HITL gates for complex features, Mr.Fast targets quick fixes:
bug fixes, small code changes, root cause analysis, and minor refactors.

**Routing:** The keyword-detector routes both execution tiers to this skill (`oh-my-beads:mr-fast`) with `Intent: turbo|standard`:
- **Turbo** intent (1 file) → Turbo Lane (spawns 1 `oh-my-beads:executor` directly: `haiku` for `<10`-line trivial edits, `sonnet` low effort for scoped 1-file logic fixes; zero `beads_village` init, zero `BRIEF.md`)
- **Standard** intent (2–4 files) → Standard Lane (spawns strictly read-only `oh-my-beads:fast-scout` (`haiku`) returning an inline brief → `oh-my-beads:executor` (`sonnet`) → CC-only Conditional Light Verify via `oh-my-beads:verifier` on retry or high-risk paths)
- **Complex** intent (`>5` files or architectural change) → Suggests `omb <request>` without mutating active session state

This skill (`oh-my-beads:mr-fast`) is the unified entry point for both automatic keyword routing (`mr.fast` / `mrfast`) and manual invocation (`/oh-my-beads:mr-fast`, which defaults to `standard`).
</Purpose>

<Use_When>
- User says "mr.fast", "mrfast", or invokes `/oh-my-beads:mr-fast`
- Task is a bug fix, small code change, or root cause investigation
- Task touches 1–4 files and doesn't need architectural planning
</Use_When>

<Do_Not_Use_When>
- Task touches `>5` files or requires architectural planning / multi-story decomposition → suggest `omb <request>` without mutating active session state
- Intent classified as `complex` by keyword-detector → user already received Mr.Beads suggestion
</Do_Not_Use_When>

<Execution_Policy>
- No HITL gates — user approved by triggering Mr.Fast
- No mandatory review agent — Executor self-verifies; CC-only Conditional Light Verify (`verifier`) runs only on retry or high-risk paths in Standard Lane
- No `BRIEF.md` written to disk — `fast-scout` is strictly read-only and returns a structured inline brief
- Session state tracked at system-level with `mode: "mr.fast"`
- Autonomous until completion — Stop hook enforces continuation
- Max 1 Executor retry on failure, then escalate to user
- Total target time: under 5 minutes
</Execution_Policy>

<Steps>

## Step 0: Read Intent & Session ID

Read the intent from keyword-detector output (passed in the routed prompt):
- `Intent: turbo` → go to **Turbo Lane** (1 file)
- `Intent: standard` → go to **Standard Lane** (2–4 files)
- `>5` files or architectural change detected → cancel the active Mr.Fast session (`node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase cancelled --active false --session-id <id>`), then suggest `omb <request>` and stop

If intent is missing or unclear (e.g., manual `/oh-my-beads:mr-fast` invocation), default to **Standard Lane**.

Read `<id>` from the `OMB-STATE: session_id=<id> dir=<S>` line injected at SessionStart. Pass `--session-id <id>` to every `state-bridge.cjs` call below (omit `--session-id` only if no `OMB-STATE` line was injected). Always update session state through `state-bridge.cjs` — never edit `session.json` directly with `Write`/`Edit`.

---

## Turbo Lane (1 file)

For explicit 1-file prompts (e.g., "mr.fast fix typo on line 42 of auth.ts" or a scoped 1-file logic fix).
Single Executor, no Fast Scout, zero `beads_village` `init()` or file locking, zero `BRIEF.md`.

### T0. Confirm Phase (Clears `awaiting_confirmation`)

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase fast_turbo --active true --allow-mode --data '{"mode":"mr.fast"}' --session-id <id>
```

### T1. Spawn Executor Directly

No analysis phase. The user's prompt IS the brief. Select the model tier by edit size (user override via `~/.oh-my-beads/config.json` → `models.executor` takes precedence):
- **Trivial (`<10`-line typo, rename, comment):** `model="haiku"`
- **Scoped 1-file logic fix:** `model="sonnet"` (low effort)

```
Agent(
  description="Mr.Fast turbo executor",
  subagent_type="oh-my-beads:executor",
  prompt="## Mode: Mr.Fast Turbo
## Task Classification: Trivial | Scoped (1-file)
The user provided explicit file and approach. Execute mechanically.
beads_village init() was skipped in Turbo Lane — do not call reserve() or release().

## User Request
<original request>

## Instructions
1. Read the target file mentioned in the request
2. Apply the specific change described
3. Verify: run the single narrowest verify command (lint/build/test) for the changed file
4. Report results with file:line citations

Do NOT re-analyze or expand scope. Execute exactly what was requested.",
  model="haiku | sonnet"
)
```

### T2. Handle Result

- **Success:** go to Completion
- **Failure (first attempt):** re-spawn Executor with error context (1 retry; escalate `haiku` → `sonnet` if the trivial attempt failed)
- **Failure (second attempt):** deactivate the session as `failed` and report to user:
  ```bash
  node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase failed --active false --session-id <id>
  ```

---

## Standard Lane (2–4 files)

For moderate 2–4 file fixes where analysis is needed before implementation.
Strictly read-only Fast Scout (inline brief) → Executor → CC-only Conditional Light Verify.

### S1. Check Concurrent Sessions / Init beads_village (Only When Needed)

Reserve locks via `beads_village` ONLY when concurrent sessions or active locks exist. If concurrent sessions/locks are present, initialize in lite mode using the active `beads-village` MCP tool prefix:
- Plugin install: `mcp__plugin_oh-my-beads_beads-village__init(team="oh-my-beads-fast")`
- Project `.mcp.json`: `mcp__beads-village__init(team="oh-my-beads-fast")`

If init fails: WARN and continue without locking.

### S2. Update Phase (Clears `awaiting_confirmation`)

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase fast_scout --active true --allow-mode --data '{"mode":"mr.fast"}' --session-id <id>
```

### S3. Spawn Fast Scout (Strictly Read-Only, Inline Brief)

Model defaults to `haiku` (or `~/.oh-my-beads/config.json` → `models.fast-scout`).

```
Agent(
  description="Fast Scout analysis",
  subagent_type="oh-my-beads:fast-scout",
  prompt="## User Request
<original request>

Return a structured inline brief (`## Brief` / `## Analysis` with `Root cause:`, Affected Files, Fix Plan, and Risk). Do NOT write any files to disk.",
  model="haiku"
)
```

Fast Scout is strictly read-only (`Write` denied) and returns a **structured inline brief** (`## Brief` / `## Analysis` or `Root cause:`) in its final message (verified by `SubagentStop`; no `BRIEF.md` is written to disk).
- If Fast Scout reports `>5` files or an architectural change, cancel the active Mr.Fast session (`node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase cancelled --active false --session-id <id>`), then suggest `omb <request>` and stop.
- If Fast Scout returns 1–2 clarifying questions in its text response (subagents cannot call `AskUserQuestion`), ask the user from this top-level orchestrator and include the answers in the Executor prompt below.

### S4. Update Phase to Execution

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase fast_execution --active true --allow-mode --data '{"mode":"mr.fast"}' --session-id <id>
```

### S5. Spawn Executor

Model defaults to `sonnet` (or `~/.oh-my-beads/config.json` → `models.executor`). Pass Fast Scout's inline brief directly in the prompt.

```
Agent(
  description="Mr.Fast executor",
  subagent_type="oh-my-beads:executor",
  prompt="## Mode: Mr.Fast
## Task Classification: Scoped
Analysis was performed by Fast Scout. Follow the inline Fix Plan below.

## Inline Brief (from Fast Scout)
<fast-scout structured inline brief>

## User Request
<original request>

## Clarifications (if any)
<answers from user, or 'None'>

## Instructions
1. Follow the Fix Plan in the Inline Brief above step by step — apply each edit mechanically
2. Reserve locks via beads-village ONLY if concurrent sessions/locks exist (`mcp__plugin_oh-my-beads_beads-village__reserve` for plugin install, `mcp__beads-village__reserve` for project `.mcp.json`).
   beads-village@2.1.0 rule: every path in `reserve(paths=[...])` MUST start with a literal directory or file path (e.g., `src/auth.ts`, `src/**/*.py`) — NEVER leading wildcards (`**/*.py`, `**`, `*/x`).
3. Self-verify: run targeted build/lint/test on changed files
4. ALWAYS release any reserved locks before exiting — including on build/test failure or before returning an error for retry (`mcp__plugin_oh-my-beads_beads-village__release()` or `mcp__beads-village__release()`)
5. Report results with file:line citations

IMPORTANT: Follow the Inline Brief's Fix Plan. Do not re-derive the fixes.",
  model="sonnet"
)
```

### S6. Handle Executor Result & Conditional Light Verify (CC-only)

- **Failure (first attempt):** ensure any held locks are released (`release()`), then re-spawn Executor with error context (1 retry). Record that a retry occurred.
- **Failure (second attempt):** release any remaining locks (`release()`), deactivate the session as `failed`, and report to user:
  ```bash
  node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase failed --active false --session-id <id>
  ```
- **Success:** check whether **Conditional Light Verify (CC-only)** applies:
  - **Claude Code only** (skip on Pi to preserve `pi/extension/toolmap.ts` C3 Exact sets where `spawnableRoles("mr.fast") = ["fast-scout", "executor"]`).
  - Trigger `oh-my-beads:verifier` (`sonnet`) ONLY when:
    1. `executor` failed once and succeeded on retry, **OR**
    2. any modified file path matches high-risk patterns: `/auth|security|hook|migration|config|crypto|permission/i`.
  - If neither condition holds → go directly to **Completion** (no `verifier` spawn).
  - If triggered (CC-only), spawn 1 read-only verifier:
    ```
    Agent(
      description="Mr.Fast conditional light verify",
      subagent_type="oh-my-beads:verifier",
      prompt="## Mode: Mr.Fast Light Verify
Verify the Mr.Fast Standard Lane fix (triggered by: <retry | high-risk path match>).

## User Request
<original request>

## Modified Files
<files reported by Executor>

## Instructions
1. Read the modified files and check for regressions, security/config hazards, or incomplete fixes
2. Run the targeted verification commands and report `<cmd> => exit <n>`
3. Report PASS (no P1 issues) or FINDINGS (list concrete P1 issues with file:line)",
      model="sonnet"
    )
    ```
  - If verifier reports no P1 issues → go to **Completion**.
  - If verifier reports P1 findings → report the findings to the user (do not silently hide them) and close out cleanly.

---

## Completion (Both Paths)

### C1. Report Results

```
Mr.Fast complete.
- Path: Turbo | Standard
- Files modified: <list>
- Verification: Build PASS/FAIL, Tests PASS/FAIL
- Mode: mr.fast | Total time: <elapsed>
```

### C2. Post-Execution Learning (Mini-Compounding)

After the Executor reports results, assess whether the fix is worth learning from.
This must be lightweight — under 5 seconds of agent time, not a full compounding analysis.

**Skip learning entirely if:**
- The fix was a trivial typo, formatting, or obvious one-liner
- No debugging or investigation was needed
- The root cause was immediately obvious from the error message

**Write a brief learnings entry if:**
- The root cause was non-obvious or required investigation
- A pattern emerged (specific error → specific fix)
- The fix involved a gotcha, edge case, or codebase-specific quirk
- Debugging steps were needed to find the issue

**Learnings entry** — write to `.oh-my-beads/history/learnings/YYYYMMDD-fast-<slug>.md`:

```yaml
---
type: fast-fix
date: YYYY-MM-DD
domain: <detected domain tag — e.g., api, auth, testing, config, build, ui>
---
## Pattern
<1-2 sentence description of the root cause or non-obvious behavior>

## Fix
<1-2 sentence description of what was done to resolve it>

## Remember
<1 sentence takeaway for future similar issues>
```

**Skill promotion** — if the pattern is clearly reusable (specific error message → specific fix),
also promote to `.oh-my-beads/skills/<slug>.md` using the learned skill format:

```yaml
---
name: <slug>
description: <one-line — what goes wrong and how to fix it>
triggers:
  - <exact error message fragment>
  - <file or module name>
  - <symptom keyword>
source: learned
tags:
  - <domain tag>
---

# Problem
<What goes wrong — error message, file, conditions>

# Solution
<The exact fix — which file, what change, key insight>
```

Only promote when there is a concrete, repeatable error-to-fix mapping.
Do not promote vague or overly general patterns.

### C3. Cleanup

Deactivate session state via `state-bridge.cjs`:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs" write --phase fast_complete --active false --session-id <id>
```

Release any remaining `beads_village` locks if initialized (`mcp__plugin_oh-my-beads_beads-village__release()` or `mcp__beads-village__release()`).

</Steps>

<Tool_Usage>
- **beads_village `init()`** — Standard Lane ONLY when concurrent sessions/locks exist (NEVER Turbo): `mcp__plugin_oh-my-beads_beads-village__init` (plugin install) or `mcp__beads-village__init` (project `.mcp.json`)
- **beads_village `reserve`/`release`** — Standard Lane file locking via Executor when concurrent sessions/locks exist (`mcp__plugin_oh-my-beads_beads-village__*` or `mcp__beads-village__*`); `beads-village@2.1.0` requires literal-directory paths (no `**/*.py`, `**`, `*/x`) and `release()` on all exit paths including failure/retry
- **Agent** — spawn Fast Scout (Standard only, `haiku`), Executor (Turbo `haiku`/`sonnet`, Standard `sonnet`), and CC-only Conditional Light Verify `verifier` (`sonnet`, Standard retry or high-risk paths only)
- **AskUserQuestion** — top-level orchestrator only, if Fast Scout returned clarifying questions in text (never inside subagents)
- **Bash** — `node "${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs"` for session state reads/writes (never Write/Edit session state files directly)
- **Read** — read learnings as needed
- **Write** — mini-compounding learnings/skills under `.oh-my-beads/` only (single owner — Executor does not write learnings; never Write/Edit session state files)
- **NEVER:** Edit source code directly (Executor does that); never write `BRIEF.md`

**Configurable models:** Agent models (Fast Scout, Executor, Verifier) can be overridden by the user
via `~/.oh-my-beads/config.json`. See `scripts/config.mjs` for `getModelForRole(role)`.
</Tool_Usage>

<Escalation_And_Stop_Conditions>
- Executor fails twice → escalate to user with error details
- Task larger than expected (`>5` files or architectural change) → suggest `omb <request>` without mutating active session state
- beads_village unavailable → continue without file locking (warn user)
</Escalation_And_Stop_Conditions>
