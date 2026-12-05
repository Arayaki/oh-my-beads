---
name: debugging
description: >-
  Systematic debugging for blocked Workers, test failures, build errors, runtime crashes,
  and integration issues. Invoked standalone ("debug this error") or by other skills
  (Master invokes it after FINDINGS or BLOCKED, Workers invoke it on self-verify failure).
  Splits strictly by SLP role: Master diagnoses via Scout/Explorer and delegates fixes to
  Workers via Agent; Workers debug within reserved scope with scoped checks only and report
  learnings in handback. Reads critical-patterns.md to avoid re-solving known issues.
---

<Purpose>
Resolve blockers and failures systematically. Do not guess — triage first, then reproduce,
then diagnose, then fix. This skill is the debugger-of-last-resort for the OMB ecosystem:
when a Worker fails, a build breaks, a test goes red, or an integration snaps, debugging
provides the structured protocol to find and fix the root cause.

This skill operates in two distinct SLP modes (plus standalone user invocation outside an active Mr.Beads session):
- **Master-mode**: Master triages, checks `critical-patterns.md` and `CONTEXT.md`, delegates codebase investigation to a read-only `explorer`/`scout` via `Agent`, delegates all code edits to a `worker` via `Agent` (resuming with `CHANGES_REQUESTED` or creating a fix bead via `add()`), escalates locked-decision conflicts to the Human via `AskUserQuestion`, and writes `.oh-my-beads/history/debug-notes.md` (and `critical-patterns.md` flags). Master NEVER edits source code or calls `reserve`/`release`/`claim`.
- **Worker-mode**: A Worker debugging a failure on its claimed bead investigates and edits strictly within its reserved paths, runs only scoped checks/tests (NEVER the full test suite such as `npm test`), sends `[REOPEN_REQUEST]` / `[BLOCKED]` / `[DEPENDENCY_REQUEST]` if a locked decision or external dependency blocks it, and reports new or outdated patterns in its `HANDBACK` block instead of writing `.oh-my-beads/history/debug-notes.md` or `critical-patterns.md`. Workers NEVER call `Agent`, `AskUserQuestion`, `add()`, or `done()`.

Reviewers and other read-only Peers never spawn or invoke this skill; they return `FINDINGS` or `BLOCKED` and Master decides.

The compounding flywheel matters here too: 30-40% of recurring failures are already documented
in `critical-patterns.md`. Check before investigating.
</Purpose>

<Use_When>
- A build fails (compilation, type error, missing dependency)
- A test fails (assertion mismatch, flaky test, timeout)
- A runtime crash or exception occurs
- An integration breaks (API mismatch, env config, auth)
- A Worker is stuck (circular dependency, conflicting changes, unresolvable blocker)
- Master invokes it after a Reviewer returned FINDINGS or a Peer returned BLOCKED (or after 3 consecutive findings of the same class on one bead)
- Worker invokes it when a scoped self-verify check fails on its assigned bead
- User says "debug this", "why is this failing", "fix this error" (standalone mode)
</Use_When>

<Do_Not_Use_When>
- The issue is a requirements question (use Scout)
- The issue is a planning problem (use Architect)
- The fix is obvious and trivial within your allowed scope (just fix it directly)
</Do_Not_Use_When>

<Why_This_Exists>
Unstructured debugging wastes time. Developers (and agents) jump to solutions before understanding
the problem, fix symptoms instead of root causes, and don't check if the failure is already known.
This skill enforces: triage → reproduce → diagnose → fix → learn, while respecting SLP authority boundaries.
</Why_This_Exists>

<Execution_Policy>
- Follow the 5 steps in order. Do not skip to Fix before Diagnose.
- Respect your SLP role boundary (Master-mode vs Worker-mode) in every step.
- Check `critical-patterns.md` FIRST — before any investigation.
- Write a one-sentence root cause before implementing or delegating any fix.
- Verify the fix with the exact command that originally failed.
- Report decision violations — do not silently patch around locked decisions.
</Execution_Policy>

<Steps>
## Step 1: Triage — Classify the Issue (Both Modes)

Classify before investigating. Misclassifying wastes time.

| Type | Signals |
|---|---|
| **Build failure** | Compilation error, type error, missing module, bundler failure |
| **Test failure** | Assertion mismatch, snapshot diff, timeout, flaky intermittent pass |
| **Runtime error** | Crash, uncaught exception, segfault, undefined behavior |
| **Integration failure** | HTTP 4xx/5xx, env variable missing, API schema mismatch, auth error |
| **Blocker** | Stuck Worker, circular bead dependency, conflicting file reservations |

**Output of triage:** A one-line classification: `[TYPE] in [component]: [symptom]`

Example: `Build failure in src/auth: TS2345 type mismatch in jwt.ts`

## Step 2: Reproduce — Isolate the Failure

**Check known patterns first** — before any investigation (both modes):

```
Read .oh-my-beads/history/learnings/critical-patterns.md (if exists)
Grep for keywords from classification
```

If a known pattern matches → jump directly to Step 4 (Fix), using the documented resolution.

**If not a known pattern, reproduce it:**

- **Master-mode:** Read the verbatim failure output from the Worker/Verifier handback or bead thread (`inbox(thread="<id>", all=true)`). If a fresh reproduction is needed, delegate it to a `verifier` or `worker` via `Agent` rather than running builds/source investigation directly.
- **Worker-mode (and Standalone):**
  1. Run the exact **scoped** command that failed — do not paraphrase it and do not run the full repo test suite:
     ```bash
     # Whatever scoped check failed — run it verbatim
     node --test tests/specific.test.mjs 2>&1
     # or: pytest tests/specific_test.py -v 2>&1
     ```
  2. Capture error output verbatim. Do not summarize. Exact line numbers and messages matter.
  3. Identify the minimal reproduction case:
     - Can you trigger the failure with one file change? One command?
     - Does it fail in isolation or only in combination with other changes?
     - Is it environment-specific?
  4. Confirm reproducibility:
     - Run twice. If intermittent → classify as **flaky test**, not a deterministic failure.
     - Flaky tests require a different approach: check for shared state, race conditions, test ordering.

## Step 3: Diagnose — Root Cause Analysis

Work through the checks for your mode in order. Stop when you find the cause.

### Master-Mode Diagnosis (Delegated Codebase Inspection)

Master NEVER reads/greps source code directly to investigate bugs. Instead:

1. **Check bead context & messages:**
   ```
   mcp__beads-village__show(id=<bead-id>)
   mcp__beads-village__inbox(thread="<bead-id>", all=true)
   ```
2. **Check `CONTEXT.md` for decision violations:**
   ```
   Read .oh-my-beads/history/<feature>/CONTEXT.md
   ```
   Was a locked decision (`D1`, `D2`...) violated by the implementation?
3. **Delegate source-code diagnosis to a read-only Peer via `Agent`:**
   Spawn `oh-my-beads:explorer` (or `oh-my-beads:scout`) with `DISPOSITION: Scout`, passing the verbatim error output, bead ID, and implicated file paths. Ask it to inspect the implicated files, check `git log` / `git blame`, and return a one-sentence root cause in its `HANDBACK: Scout DONE` block.

### Worker-Mode Diagnosis (Scoped Direct Inspection)

1. **Read the relevant source files** (only the files implicated by the error output — do not scan the entire codebase):
   ```
   Grep for the error symbol or function name in the implicated module
   Read exactly the files implicated by the error output
   ```
2. **Check git blame for recent changes:**
   ```bash
   git log --oneline -20               # What changed recently?
   git blame <file> -L <line>,<line>   # Who changed the failing line?
   git diff HEAD~3 -- <file>           # What did it look like before?
   ```
3. **Check bead context & `CONTEXT.md`:**
   ```
   mcp__beads-village__show(id=<bead-id>)
   Read .oh-my-beads/history/<feature>/CONTEXT.md
   ```
   Verify whether the failure indicates a spec mismatch or a locked-decision violation.
4. **Check beads_village messages for related blockers:**
   ```
   mcp__beads-village__inbox(unread=true, all=true)
   ```
   Another Worker may have already reported the same issue or a related conflict.

### Step 3f: Narrow to Root Cause (Both Modes)

Write (or obtain from the Explorer handback) a one-sentence root cause:

> Root cause: `<file>:<line>` — `<what is wrong and why>`

**If you cannot write this sentence, you do not have the root cause yet. Do not proceed to Fix.**

## Step 4: Fix — Apply and Verify

Follow the section for your SLP role.

### Master-Mode Fix & Escalation (Delegated Only)

Master NEVER edits source code (`Edit`/`Write` on source files is denied/warned by `pre-tool-enforcer.mjs`).

- **Small fix on an active bead** (within the bead's existing scope):
  1. Record `[CHANGES_REQUESTED] <id>` on the bead thread with the root cause from Step 3f.
  2. Resume the bead's Worker via `Agent` / `SendMessage` with the root cause and exact verification command.
- **Substantial fix** (cross-cutting change, logic redesign, or outside the original bead's scope):
  1. Create a fix bead with `mcp__beads-village__add`:
     ```
     mcp__beads-village__add(
       title="Fix: <root cause summary>",
       typ="bug", pri=0,
       desc="## Root Cause\n<from Step 3f>\n## Fix\n<approach>\n## Verification\n<command>\nRisk: R1\nDisposition: Engineer"
     )
     ```
  2. Spawn a `worker` via `Agent` for the fix bead.
- **Decision violation** (`CONTEXT.md` locked decision conflicts with reality):
  - Do **NOT** send `[REOPEN_REQUEST]` and wait (Master is the orchestrator — waiting on your own message deadlocks).
  - Escalate directly to the Human via `AskUserQuestion` with the failed premise, evidence (`<file>:<line>`), and options, then update `CONTEXT.md` / create or resume the Worker once the Human decides.
- **Verification (Master-mode):**
  - After the Worker returns `[DONE] <id>` with passing scoped checks, run the standard Phase 6 `[REVIEW-PLAN]` and seat verification (`verifier` / Phase 6.5 runs any broader regression suite).

### Worker-Mode Fix & Verification (Reserved Scope Only)

- **Small fix within your reserved files:**
  1. Edit ONLY files covered by your bead's active reservations.
  2. Run the exact failing **scoped** command verbatim. It must pass cleanly — not "mostly pass":
     ```bash
     # Rerun original failing scoped command ONLY
     <original-failing-scoped-command>
     ```
  3. **NEVER** run the full repository test suite (e.g., `npm test`) — full-suite regression checks violate the Worker HARD-GATE and belong to Master/Verifier.
  4. If verification fails → do not report success. Return to Step 3 with new information.
  5. Report progress if mid-bead:
     ```
     mcp__beads-village__msg(
       subj="[CHECKPOINT] <id>",
       body="Progress: root cause <sentence from 3f>; fix <what was changed>\nRemaining: Master reviews the fix (new REVIEW-PLAN round)\nState: verification command <cmd> => exit 0",
       to="all",
       thread="<id>"
     )
     ```
- **Substantial fix outside your reserved scope:**
  - Workers NEVER call `mcp__beads-village__add()` and NEVER edit unreserved files.
  - Propose the fix bead in your `HANDBACK: Engineer BLOCKED` (or `REOPEN_REQUEST`) with the root cause from Step 3f and stop.
- **Decision violation** (`CONTEXT.md` decision ignored or impossible):
  - Do NOT silently patch around a locked decision.
  - Send `[REOPEN_REQUEST] <id>` via `beads_village` and yield to Master:
    ```
    mcp__beads-village__msg(
      subj="[REOPEN_REQUEST] <id>",
      body="Failed-Premise: bead <id> violated decision <D#>: <what was done vs what was decided>\nConsequence: <what breaks>\nEvidence: <file:line>\nDecision-Needed: <proposed fix: approach>",
      to="all",
      thread="<id>",
      importance="high"
    )
    ```
  - End your turn with `HANDBACK: Engineer REOPEN_REQUEST` so Master can decide or escalate to the Human.

## Step 5: Learn — Capture the Pattern

### Master-Mode (and Standalone)

- **If this is a new failure pattern:** append a debug note to `.oh-my-beads/history/debug-notes.md` (project-level, ingested by `compounding` in Phase 7):
  ```markdown
  ## Debug Note: <date> — <classification>

  **Root cause**: <root cause sentence>
  **Trigger**: <what causes this>
  **Fix**: <what resolves it>
  **Signal**: <how to recognize this pattern in future>
  ```
  Tell the user: "New failure pattern recorded in `.oh-my-beads/history/debug-notes.md`. Run compounding skill to promote this to learnings."
- **If this matched a known pattern from `critical-patterns.md`:**
  - If the documented resolution worked → no action needed.
  - If the documented resolution failed or is outdated → append a flag to `.oh-my-beads/history/learnings/critical-patterns.md`:
    ```
    Pattern '<name>' resolution no longer accurate as of <date> — <what changed>
    ```

### Worker-Mode (Handback Only — No Learning File Writes)

- **NEVER** write to `.oh-my-beads/history/debug-notes.md` or `.oh-my-beads/history/learnings/critical-patterns.md` (they are outside your file reservations and trigger `AP-7` in `post-tool-verifier.mjs`).
- Instead, include a `Debug-Note:` or `Outdated-Pattern:` entry in your final `HANDBACK: Engineer` message (or `[CHECKPOINT]` message) so Master appends it to `.oh-my-beads/history/debug-notes.md` or `critical-patterns.md`.
</Steps>

<Tool_Usage>
### Master-Mode Tools
- **Read** — Read `critical-patterns.md`, `CONTEXT.md`, error logs, handbacks (never read/grep source files directly for investigation)
- **Agent** — Spawn `oh-my-beads:explorer` / `scout` for source-code diagnosis; spawn/resume `oh-my-beads:worker` for fixes; spawn `verifier` for broader verification
- **AskUserQuestion** — Escalate locked-decision conflicts or unresolvable blockers to the Human
- **Write** — Append to `.oh-my-beads/history/debug-notes.md` and `.oh-my-beads/history/learnings/critical-patterns.md` only (never edit source code)
- **mcp__beads-village__show / inbox (with `all=true`) / msg / add / ls / reservations / bv_insights** — Bead inspection, fix-bead creation, and coordination
- **NEVER (Master):** `Edit`/`Write` on source code, `reserve`, `release`, `claim`, sending `[REOPEN_REQUEST]` to yourself

### Worker-Mode Tools
- **Read, Glob, Grep** — Read implicated source files, `CONTEXT.md`, `critical-patterns.md`
- **Edit, Write** — Apply fixes strictly within your bead's active reservations
- **Bash** — Run scoped reproduction and targeted verification commands, `git log` / `git blame`
- **mcp__beads-village__show / inbox (with `all=true`) / msg / reserve / release / claim / reservations / ls / bv_insights** — Manage your bead's reservations and report checkpoints/blockers
- **NEVER (Worker):** `Agent`, `AskUserQuestion`, `mcp__beads-village__add`, `done`, full-suite `npm test`, editing files outside reservations, writing `.oh-my-beads/history/debug-notes.md` or `critical-patterns.md`
</Tool_Usage>

<Examples>
<Good>
**Worker-mode:** Worker hits "Test failure in src/auth/jwt.test.ts: expected 401 got 200" during self-verify.
Checks `critical-patterns.md` — no match. Reproduces with targeted `node --test src/auth/jwt.test.ts`.
Reads `jwt.test.ts` and `jwt.ts` (within reserved paths). `git blame` shows a commit 2 hours ago changed
the token expiry check. Root cause: "`jwt.ts:45` — expiry comparison uses `<` instead of `<=`, allowing
tokens expiring at exactly the current second to pass." Fixes the comparison in `jwt.ts`, reruns the
targeted test (`exit 0`), and includes a `Debug-Note:` in `HANDBACK: Engineer DONE` (does not run `npm test`
and does not edit `critical-patterns.md`).
Why good: Systematic, reproduced, root-caused with file:line, scoped verification, SLP-compliant.
</Good>

<Good>
**Master-mode:** Reviewer returns `FINDINGS` on bead `b-4` after 2 retries. Master checks
`critical-patterns.md` and `CONTEXT.md`, spawns `oh-my-beads:explorer` via `Agent` to diagnose the
failure, gets root cause `src/api/rate.ts:88`, sends `[CHANGES_REQUESTED] b-4`, resumes the Worker via
`Agent`, then appends the new pattern to `.oh-my-beads/history/debug-notes.md` after acceptance.
Why good: Master never touched source files, delegated diagnosis and fix cleanly, captured the learning.
</Good>

<Bad>
Worker sees "test failed", runs full `npm test`, edits a file outside its reservation, and appends directly
to `critical-patterns.md` — or Master edits `jwt.ts` directly instead of delegating to a Worker.
Why bad: Violates SLP boundaries, triggers `AP-7` / `MASTER-SCOPE` hook denials, and risks unreviewed regressions.
</Bad>
</Examples>

<Escalation_And_Stop_Conditions>
- Cannot reproduce after 3 attempts: Worker returns `HANDBACK: Engineer BLOCKED`; Master reports as environment-specific and asks the user via `AskUserQuestion`
- Root cause points to a `CONTEXT.md` decision conflict: Worker sends `[REOPEN_REQUEST]` and stops; Master escalates to the Human via `AskUserQuestion`
- Fix breaks another scoped check: revert, diagnose further
- Stuck after 15 minutes: write what you know and escalate (Worker → Master via `BLOCKED`; Master → Human via `AskUserQuestion`)
</Escalation_And_Stop_Conditions>

<Final_Checklist>
- [ ] Issue classified (Step 1 one-liner)
- [ ] `critical-patterns.md` checked for known patterns
- [ ] Failure reproduced (or confirmed as known pattern)
- [ ] Root cause identified with `file:line` (Step 3f one-sentence)
- [ ] SLP role respected (Master delegated code edits via `Agent`; Worker edited only reserved files and ran scoped checks only — no `npm test`)
- [ ] Fix verified with exact failing scoped command
- [ ] Fix or escalation reported (`msg` on bead thread / `AskUserQuestion` for Master decision conflicts)
- [ ] Learning captured (Master appended to `.oh-my-beads/history/debug-notes.md`; Worker reported in `HANDBACK` without writing learning files)
</Final_Checklist>

<Advanced>
## Blocker-Specific Protocol

When a Worker is stuck (cannot make progress, not a code error):

1. Check bead dependencies:
   ```
   mcp__beads-village__bv_insights()   # Check for cycles
   mcp__beads-village__ls(status="in_progress")   # What's active?
   ```

2. Check file reservations:
   ```
   mcp__beads-village__reservations()   # Who holds what?
   ```

3. Determine: **waiting for another Worker** or **genuinely blocked**?

**Waiting for another Worker** → report to orchestrator and yield:
```
mcp__beads-village__msg(
  subj="[DEPENDENCY_REQUEST] <id>",
  body="Owner: <bead-id that must finish>\nMinimum-Interface: <what must exist>\nEvidence: <bead-id> cannot proceed until <dependency> completes. Pausing.",
  to="all",
  thread="<id>"
)
```

**Genuinely blocked** (circular dep, impossible constraint, conflicting decisions):
```
mcp__beads-village__msg(
  subj="[BLOCKED] <id>",
  body="Missing: <what is impossible and why>\nEvidence: <circular dep, conflicting decisions, file:line>\nDecision-Needed: <A> or <B>; needs human decision",
  to="all",
  thread="<id>",
  importance="high"
)
```

Do not spin. One report, then pause and let the orchestrator escalate.

## Quick Reference

| Situation | First action |
|---|---|
| Build fails | `git log --oneline -10` — check recent changes |
| Test fails | Run targeted test verbatim, capture exact assertion output |
| Flaky test | Run 5x — if intermittent, check shared state/ordering |
| Runtime crash | Read stack trace top-to-bottom, find first line in your code |
| Integration error | Check env vars, then API response body (not just status code) |
| Worker stuck | Check bead deps with `bv_insights()`, then `inbox(all=true)` for conflicts |
| Recurring issue | Check `critical-patterns.md` first |

## Integration Points

| Invoker | Mode | When | What debugging receives |
|---------|------|------|----------------------|
| **Master** (Phase 6) | Master-mode | After FINDINGS from a Reviewer seat, or a Peer's BLOCKED, or 3 consecutive findings of one class | Classification + error output + bead ID |
| **Swarming** (Phase 5) | Master-mode | Worker returns BLOCKED | Blocker description + bead ID |
| **Worker** | Worker-mode | Scoped self-verify fails | Error output + bead context |
| **User** | Standalone | "debug this error" | Error description or output |
| **Master** | Master-mode | Post-execution or batch verification fails | Full error log |
</Advanced>
