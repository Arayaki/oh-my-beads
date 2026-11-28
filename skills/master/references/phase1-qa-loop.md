# Phase 1 Step 2 — Master-Managed Q&A Loop

**Step 2 — Master-Managed Q&A Loop:**

Master parses the questions from Scout's exploration output, then asks them one at a time
at the top level (where interactive dialogue with the user works).

```
DECISIONS = []
decision_counter = 1

For each question in Scout's output (highest impact first):
  Present to user via AskUserQuestion:
    "<Question title>\n<Context>\nOptions:\n<options list>"
  
  Record answer as locked decision:
    D{N}: <decision>. Rejected: <other options>.
  
  If user says "proceed", "skip", "that's enough":
    → Stop asking remaining questions
    → Note skipped questions as "Deferred to planning"
```

**Decision format:** `D1: Auth uses JWT (stateless). Rejected: sessions, OAuth2.`
Decision IDs (D1, D2...) are permanent — never reuse or renumber.

**"Just decide" response** — if user delegates a question:
Make a reasonable default, note as `D{N}: <decision> (Scout-defaulted: <rationale>)`.

**Contradiction handling** — if an answer contradicts an earlier decision:
Flag explicitly: "This conflicts with D{X}. Which takes priority?" before recording.
