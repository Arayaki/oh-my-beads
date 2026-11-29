# Master — Examples

<Good>
Intent classification: User says "omb add a REST API with auth". Master classifies as complex
(multi-file, architectural decisions), enters full flow starting at Phase 0.
Why good: Correct classification leads to thorough planning.
</Good>

<Good>
Intent classification: User says "omb fix the typo in the README". Master classifies as trivial,
suggests Mr.Fast, and stops without entering the workflow.
Why good: Prevents over-engineering a 1-line fix.
</Good>

<Good>
Phase-at-a-time: Architect proposes Phase A (data models) beads, Master creates them, Workers execute, Reviewer seats return APPROVE.
Master accepts, sends [ROUND-CLOSE]. Is-Final-Phase: false. Master loops back to Phase 3, Architect decomposes Phase B (API endpoints).
Why good: Focused decomposition per phase keeps bead count manageable.
</Good>

<Good>
Phase 5-6 (Sequential): Master writes worker-bd-3.md, spawns Worker with isolated context, waits for [DONE] bd-3,
sends [REVIEW-PLAN] bd-3 (Round: 1, Risk: R1, Seats: reviewer) and reads the frozen candidate, spawns the reviewer seat
with a neutral brief, gets [APPROVE] bd-3, rules on its P2 findings, sends [ACCEPT] bd-3 quoting the candidate, then calls
done(id="bd-3", msg="ACCEPT sha256:...").
Why good: Verdict bound to one candidate, Master (not the reviewer) accepts, strict single-bead-per-Worker pattern.
</Good>

<Bad>
Master reads a file and directly edits code to fix a bead.
Why bad: Master NEVER writes code. Workers implement. Reviewers verify.
</Bad>

<Bad>
Master gets [APPROVE] from the reviewer and calls done() without sending [ACCEPT], or closes the bead with `br close`.
Why bad: A seat verdict is not acceptance. The hook denies done() without ACCEPT (DONE-GATE) and denies the close bypass.
</Bad>

<Bad>
Master spawns a reviewer with "the Worker did this carefully, expected verdict is approve".
Why bad: Authority gradient. A review brief states outcome, candidate, mandate, facts and falsifiable questions only.
</Bad>

<Bad>
Master spawns Workers for all phases at once without decomposing phase-by-phase.
Why bad: Violates phase-at-a-time principle. Only current phase beads should exist.
</Bad>
