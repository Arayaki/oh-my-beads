# AUD-20: Fix Scout discovery-template.md (D1: regex) and architect/master/explorer/external-context contradictions

- **Ticket ID:** `AUD-20`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.20`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `D — Mr.Beads Workflow & Agent Definitions Drift`
- **Labels:** `audit, mr-beads, agents`
- **Depends On:** `none`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Several agent definitions and reference templates contradict each other or fail runtime hook regexes:
1. **Scout `discovery-template.md` fails `subagent-stop.mjs` locked-decision regex:** `skills/scout/references/discovery-template.md:49,53` formats locked decisions as `- **D1** [Specific, concrete decision]` (asterisks immediately after `D1`, no `:`, `—`, `–`, or `-`). `scripts/core/subagent-stop.mjs:113` checks `/D\d+\s*[:—–-]/m` and **blocks Scout** if it follows its own template (contradicting `skills/scout/SKILL.md:210` `### D1:`). Also stale phase numbers in `discovery-template.md:3` ("Phase 4") and `gray-area-probes.md:3` ("Phase 3"), unresolvable bare `discovery-template.md` ref in `agents/scout.md:73`, and `skills/compounding/references/learnings-retrieval-protocol.md:14,42,48` uses Bash `cat`/`grep` while `skills/scout/SKILL.md:295-303` omits `Bash` and `master/SKILL.md:107` omits `LEARNINGS-PROTOCOL:` for Scout.
2. **`agents/architect.md` internal contradictions:** `:156` (`Final_Checklist`) says *"Plan written to correct location"*, directly contradicting `:59,77` (*"Do not write plan.md: Master persists it after Gate 2"*); `:24` and `skills/architect/SKILL.md:34,49` say *"creates dependency-aware beads"* (Master creates beads); TestcaseAuthor handback is omitted from `<Output_Format>` (`:107-125`) and `<Final_Checklist>` (`:158`); `LEARNINGS-PROTOCOL:` and AI-Slop Detection (`skills/architect/SKILL.md:58,84-103`) are missing from `agents/architect.md`.
3. **`agents/master.md` severe drift from `skills/master/SKILL.md`:** `:62-68` omits `Bash` (required for `state-bridge.cjs` and `br list` at `:108`), `SendMessage`, `reclaim`, `update`, `inbox(all=true)`, and `batch` prohibition; `:66` says `Write: state files` (denied by `STATE-OWNER`); `:71` omits Phase 0, Phase 6.5, loop, and Simple path; `:99` uses bare `done(id)` instead of `done(id, msg="ACCEPT <candidate>")`; `:111` names non-existent `learnings.md`. Also `skills/master/SKILL.md:304`, `validating/SKILL.md:401-413`, and `AGENTS.md:514` omit `update` (and `swarming/SKILL.md:296` omits `add`).
4. **`external-context` vs `agents/explorer.md` mismatch:** `skills/external-context/SKILL.md:77-92` spawns `oh-my-beads:explorer` without `DISPOSITION: Scout`/`MODE:` and instructs calling `WebSearch` and invalid tool `FetchUrl`, whereas `agents/explorer.md:25-62` lists only local tools (`Glob`, `Grep`, `Read`, `Bash`), requires `MODE: map|research|spike|analysis` + `HANDBACK: Scout DONE`, and omits `REOPEN_REQUEST`/`DEPENDENCY_REQUEST` at `:61`. Note: `scripts/core/subagent-stop.mjs:187` lists `explorer` in `HANDBACK_EXEMPT`, so `explorer`'s handback is prompt-only (coordinate with `AUD-08`).
5. **Minor W1 vs §3.3 spec drift:** `.oh-my-beads/plans/slp-adaptation.md:131` vs Appendix W1 (`:416-421`) disagree on whether `Assumptions`/`Risks`/`Dependencies` belong on `Scout`/`TestEngineer`/`TestcaseAuthor` (spec reconciliation tracked in `AUD-27`).

## Scope
### In Scope
- `skills/scout/references/discovery-template.md`, `skills/scout/references/gray-area-probes.md`, `agents/scout.md`, `skills/compounding/references/learnings-retrieval-protocol.md`
- `agents/architect.md`, `skills/architect/SKILL.md`
- `agents/master.md`, `skills/master/SKILL.md:304`, `skills/validating/SKILL.md:401-413`, `skills/swarming/SKILL.md:296`, `AGENTS.md:514`
- `agents/explorer.md`, `skills/external-context/SKILL.md:77-92`

### Out of Scope
- Reviewer/specialist agents (`AUD-16`), Worker (`AUD-19`), Fast-Scout/Executor (`AUD-05`)

## Locked Design Decision
Change `skills/scout/references/discovery-template.md:49,53` to `- **D1:** [Decision]` (matching `subagent-stop.mjs:113` `/D\d+\s*[:—–-]/m`); fix stale phase labels & switch `learnings-retrieval-protocol.md` from Bash `cat`/`grep` to `Read`/`Grep`. Fix `agents/architect.md:24,156` (`Plan draft returned; beads proposed`) + TestcaseAuthor output/checklist + AI-slop/`LEARNINGS-PROTOCOL`. Sync `agents/master.md` with `skills/master/SKILL.md` (`Bash` + `state-bridge.cjs`, `SendMessage`, `reclaim`, `update`, `inbox(all=true)`, `batch` prohibition, `done(id, msg="ACCEPT <candidate>")`, real learnings path) and add `update`/`add` to tool tables. Fix `skills/external-context/SKILL.md` (`WebFetch` instead of `FetchUrl`, pass `DISPOSITION: Scout` + `MODE: research`) and document web-research tools + `REOPEN_REQUEST`/`DEPENDENCY_REQUEST` in `agents/explorer.md`.

## Implementation Plan
1. Change `discovery-template.md:49,53` to `- **D1:** [Decision]` / `### D1: <title>` (matching `subagent-stop.mjs:113`), fix stale phase labels, and use `Read`/`Grep` instead of Bash `cat`/`grep` in `learnings-retrieval-protocol.md`.
2. Fix `agents/architect.md:24,156` (`Plan draft returned; beads proposed`), add TestcaseAuthor to `<Output_Format>`/`<Final_Checklist>`, and add concise AI-Slop / `LEARNINGS-PROTOCOL` guidance.
3. Sync `agents/master.md` with `skills/master/SKILL.md` (`Bash` + `state-bridge.cjs`, `SendMessage`, `reclaim`, `update`, `inbox(all=true)`, `batch` prohibition, `done(id, msg="ACCEPT <candidate>")`, real learnings path, 7-phase + 6.5 + Simple summary); add `update`/`add` to tool tables.
4. Fix `skills/external-context/SKILL.md` (`WebFetch` instead of `FetchUrl`, pass `DISPOSITION: Scout` + `MODE: research`) and note optional web-research tools + `REOPEN_REQUEST`/`DEPENDENCY_REQUEST` in `agents/explorer.md`.

## Invariants & Guardrails
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Preserve `LEARNINGS-PROTOCOL` & `B7` doc checks:** `test/docs.test.mjs:93` checks `skills/architect/SKILL.md` names `LEARNINGS-PROTOCOL`; `test/e2e-fix.test.mjs` B7 checks `agents/architect.md` says Architect returns draft and Master writes `plan.md` after Gate 2.

## Impacted Tests & Fixtures
- **Update intentionally:** None.
- **Must stay green:** `test/docs.test.mjs`, `test/e2e-fix.test.mjs` (B6/B7), `test/npm210.test.mjs:92-109`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Scout writes `CONTEXT.md` using `discovery-template.md` | Passes `/D\d+\s*[:—–-]/m` in `subagent-stop.mjs:113` |
| `skills/external-context/SKILL.md` grep for `FetchUrl` | Zero occurrences (`WebFetch` used instead) |

## Verify Commands
```bash
node test/docs.test.mjs && node test/e2e-fix.test.mjs && node test/npm210.test.mjs
```

## Acceptance Criteria
- [ ] `discovery-template.md` locked-decision lines match `/D\d+\s*[:—–-]/m`.
- [ ] `agents/architect.md` has zero contradictions on who writes `plan.md` or creates beads.
- [ ] `agents/master.md` accurately lists `Bash`, `SendMessage`, `reclaim`, `update`, `inbox(all=true)`, and `state-bridge.cjs` (never `Write: state files` or `learnings.md`).
- [ ] `skills/external-context/SKILL.md` uses valid `WebFetch` (no `FetchUrl`) and passes `DISPOSITION`/`MODE`.
- [ ] `node test/docs.test.mjs` passes.

Risk: R1
Disposition: Engineer
