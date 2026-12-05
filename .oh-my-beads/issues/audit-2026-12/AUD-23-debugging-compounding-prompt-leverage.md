# AUD-23: Fix debugging, compounding, and prompt-leverage skill/code contradictions

- **Ticket ID:** `AUD-23`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.23`
- **Priority:** `P2`
- **Type:** `bug`
- **Workstream:** `D — Mr.Beads Workflow & Agent Definitions Drift`
- **Labels:** `audit, mr-beads, skills`
- **Depends On:** `none`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Three supporting skills contradict SLP boundaries, have ordering bugs, or diverge from their runtime scripts:
1. **`skills/debugging/SKILL.md` violates BOTH Master and Worker SLP boundaries:**
   - For Master: `:18-20` says Master delegates fixes to Workers and never edits code, yet `:109-116` instructs direct `Read`/`Grep` of source files, `:166-168,259` instruct `Edit, Write` directly (denied/warned by `pre-tool-enforcer.mjs`), `:260` forbids `Agent` (needed at `:19`), and `:186-194` sends `[REOPEN_REQUEST]` and waits (self-deadlock when Master is caller).
   - For Worker (`:359` allows Worker invocation): `:260` forbids `reserve`/`release`/`claim`, `:205` runs `npm test` (violating Worker HARD-GATE), and `:247` appends to `critical-patterns.md` (outside reservations → `AP-7` in `post-tool-verifier.mjs:405-413`).
2. **`skills/compounding/SKILL.md` pruning-order bug & flywheel dead ends:**
   - `:239-269` (Step 3.5) prunes `critical-patterns.md` (>50 entries) **before** Phase 4 (`:270-298`) appends new critical entries — allowing the file to exceed 50 entries immediately. `:268` references `patterns_archived`/`archive_path` omitted in Phase 6 (`:389-406`).
   - `skills/reviewer/SKILL.md:438-440` claims `compounding` reads `learnings-candidate` beads and `skills/debugging/SKILL.md:236` writes `.oh-my-beads/history/debug-notes.md` for `compounding`, yet `skills/compounding/SKILL.md` reads **neither**.
   - `:72-74` reads project-root `~/.oh-my-beads/projects/{hash}/{session,tool-tracking,subagent-tracking}.json` instead of `sessions/{session_id}/...`, and `:181` tells `explorer` to read them without passing `<S>`.
3. **`skills/prompt-leverage/SKILL.md` vs `scripts/prompt-leverage.mjs` drift & bugs:**
   - `SKILL.md:41,63,96` states Mr.Fast caps at **`Standard`** and `:76,144` states both original and augmented prompts are passed — contradicting `scripts/prompt-leverage.mjs:125-128` (`Light` cap) and `keyword-detector.mjs:510,533` (augmented only).
   - `scripts/prompt-leverage.mjs:121` runs `rawPrompt.replace(/\s+/g, " ").trim()`, flattening multiline code snippets and stack traces into a single line!
   - `detectTask` (`L29`) and `inferIntensity` (`L49`) use naive `.includes(kw)` without word boundaries (`"prefix"` hits `"fix"`, `"rapid"` hits `"api"`, `"explanation"` hits `"plan"`, `"latest"` hits `"test"`).
   - `Standard` and `Deep` emit byte-identical guardrails (`L141-143`).

## Scope
### In Scope
- `skills/debugging/SKILL.md`
- `skills/compounding/SKILL.md`
- `skills/prompt-leverage/SKILL.md` and `scripts/prompt-leverage.mjs`

### Out of Scope
- `keyword-detector.mjs` routing (`AUD-03`/`AUD-04`)

## Locked Design Decision
Split `skills/debugging/SKILL.md` into explicit Master-diagnosis (delegates code edits to Worker via `Agent`) vs Worker-debugging (scoped checks, no `npm test`, no `critical-patterns.md` write) sections. In `skills/compounding/SKILL.md`, move `critical-patterns.md` pruning AFTER Phase 4 appends, ingest `debug-notes.md` and `learnings-candidate` beads (`br list --label learnings-candidate --json`), and use `sessions/{session_id}/`. In `scripts/prompt-leverage.mjs`, preserve newlines/fenced code blocks (trim outer whitespace only, keeping single-line Light output byte-identical to avoid fixture churn!), switch keyword checks to `\b` word-boundary regexes, differentiate `Deep` vs `Standard`, and sync `skills/prompt-leverage/SKILL.md` (`Light` cap for Mr.Fast).

## Implementation Plan
1. Split `skills/debugging/SKILL.md` cleanly into Master-mode (diagnosis via Scout/Explorer + delegate fix to Worker via `Agent`) vs Worker-mode (debug within reserved scope, scoped tests only, report learnings in handback instead of editing `critical-patterns.md`).
2. In `skills/compounding/SKILL.md`, move `critical-patterns.md` pruning to **after** Phase 4 appends, ingest `debug-notes.md` and `learnings-candidate` beads (`br list --label learnings-candidate --json`), pass `<S>` (`sessions/{session_id}/`) to analysts, and align Phase 6 output fields.
3. In `scripts/prompt-leverage.mjs`, preserve newlines/fenced code blocks (trim outer whitespace only), switch keyword checks to `\b` word-boundary regexes, differentiate `Deep` vs `Standard` guardrails, and update `skills/prompt-leverage/SKILL.md` to match (`Light` cap for Mr.Fast).

## Invariants & Guardrails
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Preserve single-line golden output:** Keep single-line `mr.fast` Light output in `scripts/prompt-leverage.mjs` byte-identical where possible so `test/pi/fixtures/context/cc-golden.json` stays stable.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/pi/fixtures/context/cc-golden.json` ONLY if single-line prompt-leverage output changes.
- **Must stay green:** `test/docs.test.mjs`, `test/run-tests.mjs`, `test/pi/core-context.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `upgradePrompt("mr.fast fix:\n```js\nconst a = 1;\n```", { mode: "mr.fast" })` | Preserves newlines & fenced code block |
| `detectTask("add prefix to id")` | Does NOT match `"fix"` via substring `"prefix"` |
| `detectTask("rapid rollout")` | Does NOT match `"api"` via substring `"rapid"` |

## Verify Commands
```bash
node test/docs.test.mjs && node test/run-tests.mjs && node --test test/pi/core-context.test.mjs
```

## Acceptance Criteria
- [ ] `skills/debugging/SKILL.md` has zero SLP contradictions for either Master or Worker.
- [ ] `skills/compounding/SKILL.md` prunes `critical-patterns.md` after Phase 4 appends, reads `debug-notes.md` and `learnings-candidate` beads, and uses `sessions/{session_id}/`.
- [ ] `scripts/prompt-leverage.mjs` preserves multiline code blocks/stack traces and uses word-boundary matching (`"prefix"` does not match `"fix"`).
- [ ] `skills/prompt-leverage/SKILL.md` matches `scripts/prompt-leverage.mjs` (`Light` cap for Mr.Fast).
- [ ] `node test/docs.test.mjs` and `npm test` pass.

Risk: R1
Disposition: Engineer
