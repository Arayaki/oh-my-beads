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
Phase-at-a-time: Architect decomposes Phase A (data models), Workers execute, Reviewer approves.
is_final_phase=false. Master loops back to Phase 3, Architect decomposes Phase B (API endpoints).
Why good: Focused decomposition per phase keeps bead count manageable.
</Good>

<Good>
Phase 5 (Sequential): Master writes worker-bd-3.md, spawns Worker with isolated context,
waits for completion, spawns Reviewer, gets PASS verdict, calls done().
Why good: Worker prompt persisted for recovery, strict single-bead-per-Worker pattern.
</Good>

<Bad>
Master reads a file and directly edits code to fix a bead.
Why bad: Master NEVER writes code. Workers implement. Reviewers verify.
</Bad>

<Bad>
Master spawns Workers for all phases at once without decomposing phase-by-phase.
Why bad: Violates phase-at-a-time principle. Only current phase beads should exist.
</Bad>
