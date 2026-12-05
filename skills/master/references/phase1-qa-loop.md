# Phase 1 Step 2 — Master-Managed Smart Batched Q&A Loop

**Step 2 — Master-Managed Smart Batched Q&A Loop:**

Master parses the questions from Scout's exploration output (each tagged `Depends-On: none | Q<n>`), then asks them
at the top level (where interactive dialogue with the user works). If Scout returned `0` questions, skip Q&A completely.

**Smart Batching (`Depends-On`):**
- **Independent questions (`Depends-On: none`):** Batch `2–4` questions into a single `AskUserQuestion` call using its native multi-entry `questions` array (highest impact first).
- **Dependent questions (`Depends-On: Q<k>`):** Serialize — ask sequentially (1 question per `AskUserQuestion` call) ONLY after `Q<k>` is answered, dropping or adjusting the follow-up if `Q<k>`'s answer makes it moot.

```
DECISIONS = []
decision_counter = 1

If Scout returned 0 questions:
  → Skip Q&A completely (proceed to Step 3)

Partition questions (highest impact first):
  1. Independent batch(es) (`Depends-On: none`): group 2–4 questions per AskUserQuestion call
     (native multi-entry `questions` array; each entry has "<Question title>\n<Context>" + options).
  2. Dependent follow-ups (`Depends-On: Q<k>`): ask 1 per AskUserQuestion call after Q<k> is answered.

For each answer received:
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
