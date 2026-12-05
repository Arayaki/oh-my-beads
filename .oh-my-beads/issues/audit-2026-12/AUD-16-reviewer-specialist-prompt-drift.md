# AUD-16: Fix Reviewer/Specialist prompts (code-reviewer forged-verdict, Phase-Review: handback, 6-vs-8 dims & Phase 6.5 diff)

- **Ticket ID:** `AUD-16`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.16`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `D — Mr.Beads Workflow & Agent Definitions Drift`
- **Labels:** `audit, agents, reviewer`
- **Depends On:** `none`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Several contradictions across the 4 reviewer agent files and reviewer skill references actively trigger hook blocks and phantom `forged-verdict` records:
1. **`agents/code-reviewer.md:46` triggers `forged-verdict` / `late-phase-seat`:** `code-reviewer` is Phase 6.5 only (`MODE: specialist`, `PHASE-REVIEW: <slug> <k>`), never a per-bead seat. Yet `:46` copies the per-bead seat rule verbatim (*"send `[APPROVE] <id>` or `[FINDINGS] <id>` with the beads-village msg tool"*), which creates bogus `reviews/<slug>.json` files with `forged-verdict` (`scripts/review-state.mjs:554-567`). Similarly, `agents/security-reviewer.md:47` and `agents/verifier.md:48` state the `msg` rule unqualified in `<Tool_Usage>` without restricting it to per-bead `MODE: review` only.
2. **Missing `Phase-Review:` in specialist templates:** `skills/reviewer/references/review-agent-prompts.md:8-9,85-92,132-142,168-172,181-187` omit `Phase-Review: <slug> <k>` from all 3 specialist output blocks (blocked by `scripts/core/subagent-stop.mjs:238-242`), and omit `FEATURE:` and `SEAT-INSTRUCTIONS:`.
3. **`security-reviewer.md` self-contradiction & missing `show`:** `:25` says *"Focus on security-relevant findings only"*, contradicting `:3,15-18` (`Security+Tests` seat) and `review-agent-prompts.md:140` (`Mandate: Security+Tests` vs `:76` `Mandate: Security`); `<Tool_Usage>` (`:43-48`) omits `show`.
4. **`agents/reviewer.md` 6-vs-8 validation dimensions conflict & `code-reviewer.md` 6-vs-12 dimension conflict:** `agents/reviewer.md:18,36,65-72,142-152,194` defines 6 validation dimensions and `## Bead Validation Report`, conflicting with `skills/validating/SKILL.md:90-97` and `skills/validating/references/plan-checker-prompt.md:48-93` (8 dimensions, `PLAN VERIFICATION REPORT`). Similarly, `agents/code-reviewer.md:33-40` lists only 6 `<Review_Dimensions>`, diverging from `skills/reviewer/references/review-agent-prompts.md:61-92` (12 dimensions + 3-level `EXISTS / SUBSTANTIVE / WIRED` check).
5. **Tool table, Phase 6.5 diff, `[ROUND-REVIEW]` & template drift:**
   - `AGENTS.md:522-524` lists `beads_village Tools: (none)` for Verifier, Code Reviewer, and Security Reviewer (contradicting `verifier.md` and `security-reviewer.md`); `:519` lists `search` for Reviewer which `agents/reviewer.md:91-95` omits.
   - `skills/reviewer/SKILL.md:200` passes `git diff <pre-execution-commit>..HEAD` to Phase 6.5 seats, but `<pre-execution-commit>` is never recorded and Workers never commit → empty diff and misses untracked files.
   - `skills/reviewer/SKILL.md` Step 4 (`L230-263`) omits `[ROUND-REVIEW] <slug> <k>` (required by `state-bridge.cjs:181-203` before `--phase complete`).
   - `skills/reviewer/references/review-bead-template.md:89-96,131-138` omits `Risk:`/`Disposition:` in P1 `add()` and omits `review-p3` tag in Learnings Candidate.

## Scope
### In Scope
- `agents/code-reviewer.md`, `agents/security-reviewer.md`, `agents/verifier.md`, `agents/reviewer.md`
- `skills/reviewer/SKILL.md`, `skills/reviewer/references/review-agent-prompts.md`, `skills/reviewer/references/review-bead-template.md`
- `AGENTS.md:519-525`

### Out of Scope
- `subagent-stop.mjs` validation code (`AUD-08`)
- Batch Verification failure fix-bead flow (`AUD-17`)

## Locked Design Decision
Remove per-bead `msg` verdict instruction from `agents/code-reviewer.md:46` (Phase 6.5 reports via handback only) and scope `msg` verdicts explicitly to `MODE: review` only in `agents/security-reviewer.md:47` & `agents/verifier.md:48`. Add `Phase-Review: <slug> <k>`, `FEATURE: <slug>`, and `SEAT-INSTRUCTIONS:` to all 3 specialist templates in `review-agent-prompts.md`. Align `agents/code-reviewer.md` to defer dimension specifics to `SEAT-INSTRUCTIONS:` (resolving 6-vs-12 dim conflict); align `agents/security-reviewer.md` to `Security+Tests` + `show`; align `agents/reviewer.md` to 8 validation dims + `search`; update `AGENTS.md:519-524`; replace `git diff <pre-execution-commit>..HEAD` in `skills/reviewer/SKILL.md:200` with `git status --short` + `git diff HEAD` + untracked file list; add `[ROUND-REVIEW] <slug> <k>` to `skills/reviewer/SKILL.md` Step 4 and missing `Risk:`/`Disposition:`/`review-p3` to `review-bead-template.md`.

## Implementation Plan
1. Remove the per-bead `msg` verdict instruction from `agents/code-reviewer.md:46` (Phase 6.5 reports via handback only) and explicitly scope `msg` verdicts to `MODE: review` only in `agents/security-reviewer.md:47` and `agents/verifier.md:48` (plus list `add, assign, reserve, release, claim, done` in `NEVER:`).
2. Add `Phase-Review: <slug> <k>`, `FEATURE: <slug>`, and `SEAT-INSTRUCTIONS:` to all 3 templates in `review-agent-prompts.md`.
3. Reconcile `agents/security-reviewer.md` (`Security+Tests` mandate + `show` tool), `agents/reviewer.md` (8 validation dimensions matching `plan-checker-prompt.md` + `search` tool), `agents/code-reviewer.md` (align `<Review_Dimensions>` with `review-agent-prompts.md`'s 12 dims + `EXISTS/SUBSTANTIVE/WIRED` or defer cleanly to `SEAT-INSTRUCTIONS:`), and `AGENTS.md:519-524`.
4. Replace `git diff <pre-execution-commit>..HEAD` in `skills/reviewer/SKILL.md:200` with working-tree diff (`git status --short` + `git diff HEAD` + untracked files, or captured pre-execution commit).
5. Add `[ROUND-REVIEW] <slug> <k>` to `skills/reviewer/SKILL.md` Step 4 and missing `Risk:`/`Disposition:`/`review-p3` fields to `review-bead-template.md`.

## Invariants & Guardrails
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Preserve `SEAT-INSTRUCTIONS` references:** `test/docs.test.mjs:92` asserts both `agents/code-reviewer.md` and `agents/security-reviewer.md` name `SEAT-INSTRUCTIONS`.

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/docs.test.mjs:86-94`, `test/npm210.test.mjs:92-109`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `agents/code-reviewer.md` grep for `[APPROVE] <id>` / `beads-village msg` | Zero per-bead `msg` verdict instructions |
| `review-agent-prompts.md` specialist handback blocks | All 3 include `Phase-Review: <slug> <k>` (matching `subagent-stop.mjs:238-242`) |

## Verify Commands
```bash
node test/docs.test.mjs && node test/npm210.test.mjs
npm test
```

## Acceptance Criteria
- [ ] `agents/code-reviewer.md` no longer instructs sending per-bead `msg` verdicts.
- [ ] Every Phase 6.5 template in `review-agent-prompts.md` includes `Phase-Review: <slug> <k>` (passing `subagent-stop.mjs:238-242`).
- [ ] `agents/reviewer.md` and `plan-checker-prompt.md` agree on 8 validation dimensions; `agents/code-reviewer.md` aligns with `review-agent-prompts.md`.
- [ ] `AGENTS.md:519-524` matches actual reviewer/verifier/security-reviewer/code-reviewer `beads_village` tool usage.
- [ ] `node test/docs.test.mjs` and `npm test` pass.

Risk: R2
Disposition: Engineer
