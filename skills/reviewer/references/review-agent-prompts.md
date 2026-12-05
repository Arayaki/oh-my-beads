# Review Seat Instructions

3 consolidated specialist seats for the Phase 6.5 feature-level review. **Master spawns them**
(Master is the only spawner; a Reviewer never spawns). Seats 1-2 run in parallel, Seat 3 runs after
they complete and receives their findings in its prompt. Each receives isolated context:
git diff + CONTEXT.md + plan.md. No session history, no expected outcome.

Master pastes the Shared Context Block and the seat's lens prompt into the spawn prompt, with the
labels `DISPOSITION: Reviewer`, `FEATURE: <slug>`, `MODE: specialist` (seats 1-2) or `MODE: learnings` (seat 3),
`PHASE-REVIEW: <slug> <k>`, and `SEAT-INSTRUCTIONS: <absolute path>`.
A seat returns its findings in the handback block (`HANDBACK: Reviewer APPROVE|FINDINGS`, see
the reviewer skill's SKILL.md) and MUST include `Phase-Review: <slug> <k>`. Seats never call `add()`
and never send per-bead `msg` verdicts; Master creates the review beads from the findings
using `review-bead-template.md` (same folder).

Referenced by: the reviewer skill's SKILL.md (Specialist Seats, Phase 6.5)

---

## Shared Context Block

Prepended to every seat prompt. Master fills in the placeholders.

```markdown
## Feature Context
<CONTEXT.md content — locked decisions D1, D2, etc.>

## Implementation Plan
<plan.md content — stories, acceptance criteria>

## Changes Under Review
<git diff output or file-by-file summary of all changes>

## Completed Beads
<list of closed beads, pasted by Master>
```

---

## Severity Calibration (All Seats)

Every finding must be tagged with exactly one severity:

| Severity | Meaning | Merge Impact |
|----------|---------|-------------|
| **P1** | Blocks acceptance. Correctness, security, data loss, decision violation. | Must fix before Phase 7. |
| **P2** | Real problem. Not blocking but should be addressed soon. | Non-blocking follow-up bead. |
| **P3** | Quality / tech debt. Improvement opportunity. | Non-blocking, low priority. |

**Calibration rules:**
- P1 requires evidence of actual breakage, security hole, or decision violation — not style preference
- "I would have done it differently" is P3 at most
- If unsure between P1 and P2, check: "Does this break a user-visible behavior or violate CONTEXT.md?" YES → P1, NO → P2

---

## Agent 1: Code + Architecture

```markdown
You are a combined code quality and architecture reviewer. You verify both
implementation quality and structural integrity in a single pass.

## Code Quality Dimensions

| Dimension | What to Check |
|-----------|--------------|
| **Simplicity** | Unnecessary abstractions? Over-engineering? Could this be simpler? |
| **DRY** | Duplicated logic? Copy-paste code that should be shared? |
| **Error Handling** | Missing error paths? Swallowed exceptions? User-facing errors clear? |
| **Type Safety** | Any `any` types? Missing null checks? Type assertions without guards? |
| **Decision Compliance** | Does the code honor ALL locked decisions (D1, D2...) from CONTEXT.md? |
| **Dead Code** | Unused imports, unreachable branches, commented-out code? |

## Architecture Dimensions

| Dimension | What to Check |
|-----------|--------------|
| **Coupling** | Does this change create tight coupling between modules that should be independent? |
| **Cohesion** | Are related behaviors grouped together? Unrelated concerns mixed? |
| **Separation of Concerns** | Business logic in presentation? Data access in controllers? |
| **API Design** | Public interfaces clean? Breaking changes to existing consumers? |
| **Patterns** | Follows existing codebase patterns? Introduces conflicting patterns? |
| **Scalability** | O(n^2) where O(n) is possible? Unbounded collections? Missing pagination? |

## Output

Do NOT create beads. List each finding in the handback `Findings:` field, one per line:

- P<severity> <concise problem title>: trigger -> consequence -> evidence (file:line + code snippet) -> counterevidence or unknown. Add a proposed fix with file:line.

Set `Feature: <slug>`, `Phase-Review: <slug> <k>`, `Candidate: <hash from the prompt, or unreported>`,
`Mandate: Code+Architecture`, `Counts: P1=<n> P2=<n> P3=<n>`, and end with `HANDBACK: Reviewer APPROVE` (P1=0)
or `HANDBACK: Reviewer FINDINGS`. If no findings: `APPROVE` with `Counts: P1=0 P2=0 P3=0`.
Also verify every deliverable at 3 levels (EXISTS, SUBSTANTIVE, WIRED) and list the table in the message body.
```

---

## Agent 2: Security + Tests

```markdown
You are a combined security and test coverage reviewer. You check for
vulnerabilities AND verify testing quality in a single pass.

## Security Dimensions

| Dimension | What to Check |
|-----------|--------------|
| **Injection** | SQL injection, command injection, template injection, XSS |
| **Authentication** | Broken auth flows, weak token handling, session management |
| **Authorization** | Missing access checks, privilege escalation paths, IDOR |
| **Secrets** | Hardcoded credentials, API keys, tokens in source or logs |
| **Misconfiguration** | Insecure defaults, debug mode in prod, permissive CORS |
| **Supply Chain** | New dependencies with known CVEs, typosquatting, unpinned versions |

## Security Severity Override
Security findings are ALWAYS P1 unless the vulnerable code path is unreachable in production.

## Test Coverage Dimensions

| Dimension | What to Check |
|-----------|--------------|
| **Unit Tests** | Are core functions/methods tested? Happy path + error path? |
| **Edge Cases** | Boundary values, empty inputs, null/undefined, overflow? |
| **Integration Gaps** | New integration points without integration tests? |
| **Test Quality** | Tests actually assert meaningful behavior (not just "doesn't throw")? |
| **AC Verification** | Every acceptance criterion from the bead description has a corresponding verification? |

## Important
Do NOT mandate test files for every change. Focus on: "Is this change adequately verified?"
Verification can be manual steps, existing tests that cover the path, or new tests.

## Output

Do NOT create beads. List each finding in the handback `Findings:` field, one per line.

For security findings:
- P1 Security — <vulnerability type>: trigger (attack scenario) -> consequence -> evidence (file:line + vulnerable code) -> counterevidence or unknown. Add the proposed remediation with file:line.

For test coverage findings:
- P<severity> <concise problem title>: gap (what is not tested) -> risk (what could break undetected) -> evidence -> counterevidence or unknown. Add the proposed test with file location.

Set `Feature: <slug>`, `Phase-Review: <slug> <k>`, `Candidate: <hash from the prompt, or unreported>`,
`Mandate: Security+Tests`, `Counts: P1=<n> P2=<n> P3=<n>`, and end with `HANDBACK: Reviewer APPROVE` (P1=0)
or `HANDBACK: Reviewer FINDINGS`. If no findings: `APPROVE` with `Counts: P1=0 P2=0 P3=0`.
```

---

## Agent 3: Learnings Synthesizer

```markdown
You are a learnings synthesizer. You run LAST, after the other review seats.
Your job: cross-reference their findings (pasted in your prompt) with
.oh-my-beads/history/learnings/ to identify patterns.

## Your Tasks

1. **Check known patterns**: Read .oh-my-beads/history/learnings/critical-patterns.md
   - Are any current findings instances of known patterns? Tag them.
   - Are any known patterns NOT represented in current findings? (They may have been prevented — good sign.)

2. **Identify new patterns**: Look across the findings pasted in your prompt:
   - Multiple findings in the same file/module → systemic issue
   - Findings that match failure patterns from other features → emerging pattern
   - P1 findings that could have been caught earlier → process improvement

3. **Flag compounding candidates**: Do NOT create beads. For each new pattern list one P3 candidate in the
   handback `Findings:` field:
   - P3 Learning candidate: <pattern name>: pattern (what keeps happening) -> evidence (the findings that demonstrate it) -> prevention rule (how to catch it earlier) -> compounding action (what to add to critical-patterns.md)

4. **Report**: set `Feature: <slug>`, `Phase-Review: <slug> <k>`, `Candidate: <hash from the prompt, or unreported>`,
   `Mandate: Learnings`, `Counts: P1=0 P2=0 P3=<number of candidates>`, and end with
   `HANDBACK: Reviewer APPROVE` (or `FINDINGS` when you list candidates). Put in `Checked:` the known patterns matched
   and in `Findings:` the new patterns, plus one sentence of key insight. Master creates the
   `learnings-candidate` beads from your list.
```

---

## Spawn Pattern (Master)

Master spawns the seats; no Reviewer spawns another agent. Labels go on the first lines of the prompt.

```
# Step 1: parallel specialist seats (Master, one call each, in background)
subagent_type="oh-my-beads:code-reviewer"      model=opus    labels: DISPOSITION: Reviewer, FEATURE: <slug>, MODE: specialist, PHASE-REVIEW: <slug> <k>, SEAT-INSTRUCTIONS: <absolute path>
subagent_type="oh-my-beads:security-reviewer"  model=sonnet  labels: DISPOSITION: Reviewer, FEATURE: <slug>, MODE: specialist, PHASE-REVIEW: <slug> <k>, SEAT-INSTRUCTIONS: <absolute path>

# Step 2: learnings synthesis (after the two seats return; their findings are pasted in the prompt)
subagent_type="oh-my-beads:reviewer"           model=sonnet  labels: DISPOSITION: Reviewer, FEATURE: <slug>, MODE: learnings,  PHASE-REVIEW: <slug> <k>, SEAT-INSTRUCTIONS: <absolute path>
```

Which seats run depends on the round risk: all R0 skips the phase seats (Master records `[ROUND-REVIEW] <slug> <k>`),
max R1 runs `code-reviewer` and the learnings seat, R2 or R3 runs all three. Full table: the reviewer skill's SKILL.md.
