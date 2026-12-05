# AUD-08: Bind HANDBACK <Disposition> to role, validate TestEngineer/TestcaseAuthor & fix readSpawnMode() truncation

- **Ticket ID:** `AUD-08`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.8`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `B — SLP Review-State & Handback Integrity`
- **Labels:** `audit, slp, subagent-stop`
- **Depends On:** `none`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Several validation gaps and false positives exist in `scripts/core/subagent-stop.mjs`:
1. **`<Disposition>` never checked against `role` (`L221-256,508`):** `handbackProblems()` accepts any valid disposition string regardless of the subagent's actual `role`. A `worker` returning `HANDBACK: Scout DONE` bypasses `Commands:` and `Checks-After-Last-Write:`; a `reviewer`/`verifier` returning `HANDBACK: Scout DONE` bypasses `Counts:`, `Commands:`, AND `missingSeatVerdict()` (`L508` returns early when `hb.disposition !== "Reviewer"`).
2. **`TestEngineer` & `TestcaseAuthor` unvalidated (`L130-141,221-256,419-423`):** `TestEngineer DONE` (`agents/test-engineer.md:57-66`) and `TestcaseAuthor DONE` (`agents/architect.md:72`) have zero field validation, and `MODE: testcases` is not recognized in `draftPlan`, causing `subagent-stop.mjs` to check `plans/plan.md` instead of `plans/testcases-<id>.md`.
3. **Non-`DONE` results blocked on `scout` & `architect` (`L86-141,423`):** Unlike `EXPECTATIONS.worker` (`L149-150`), `scout` and `architect` do not exempt `BLOCKED`, `REOPEN_REQUEST`, or `DEPENDENCY_REQUEST` — blocking a Scout/Architect that legitimately stops with `BLOCKED` before writing `CONTEXT.md`/`plan.md`.
4. **`readSpawnMode()` 64 KB truncation bug (`L355-368`, `scripts/core/host.mjs:70,222-233`):** Reads only the first 64 KB of `agent_transcript_path`. When Master pastes large `LEARNINGS_CONTEXT`/`CONTEXT.md`/`plan.md` (>64 KB) into line 1, `JSON.parse` fails → `spawnMode` returns `null` → falsely blocks Exploration Scout (demanding `CONTEXT.md`) and Planning Architect (demanding `plan.md`).
5. **Additional deliverable/fact bugs:** `recordHandbackFacts()` (`L478-499`) compares `Counts` against `Object.values(rec.seats_returned).some(...)` (any seat) instead of the calling seat and omits `host` on `updateReview()`; `EXPECTATIONS.scout` (`L104,426`) scans `history/*/CONTEXT.md` across old features; `EXPECTATIONS.worker` (`L154`) passes vacuously because Master writes `.oh-my-beads/plans/worker-*.md` into session-wide `tool-tracking.json`, while `scripts/core/post-tool-verifier.mjs:92` omits `MultiEdit`/`NotebookEdit` from `CODE_TOOLS`.

## Scope
### In Scope
- `scripts/core/subagent-stop.mjs` (`handbackProblems`, `EXPECTATIONS`, `ROLE_DELIVERABLES`, `readSpawnMode`, `recordHandbackFacts`, `missingSeatVerdict`)
- `scripts/core/host.mjs:70,222-233` (head-read helper if larger buffer or regex scan needed)
- `scripts/core/post-tool-verifier.mjs:92` (add `MultiEdit`, `NotebookEdit` to `CODE_TOOLS`)

### Out of Scope
- `subagent-tracking.json` locking (`AUD-09`)
- Pi-only `bindingProblems` `Round:`/`Seat:` contract (`AUD-25`)

## Locked Design Decision
Enforce a `ROLE_ALLOWED_DISPOSITIONS` map in `handbackProblems()` (`worker -> ["Engineer"]`, `scout/explorer -> ["Scout"]`, `architect -> ["Architect", "TestcaseAuthor"]`, `reviewer/verifier/code-reviewer/security-reviewer -> ["Reviewer"]`, `test-engineer -> ["TestEngineer"]`). Validate `TestEngineer DONE` (`Commands:`, `Coverage:`) and `TestcaseAuthor DONE` (`Bead:`, `Cases:`), and recognize `MODE: testcases` checking `.oh-my-beads/plans/testcases-*.md`. Exempt `BLOCKED`, `REOPEN_REQUEST`, `DEPENDENCY_REQUEST` from `CONTEXT.md`/`plan.md` deliverable checks on `scout` and `architect`. In `readSpawnMode()`, increase head read window to 256 KB AND add raw regex fallback (`MODE:\s*(\S+)` / `## Mode:\s*(\S+)`) when line 1 JSON is truncated. Scope `scout` deliverable check to `session.feature_slug` when present. In `recordHandbackFacts()`, check calling seat only and forward `host`. Exclude `.oh-my-beads/plans/worker-*.md` from `EXPECTATIONS.worker` modified-files check and add `MultiEdit`/`NotebookEdit` to `CODE_TOOLS`.

## Implementation Plan
1. Add a `ROLE_ALLOWED_DISPOSITIONS` map (`worker: ["Engineer"]`, `scout: ["Scout"]`, `explorer: ["Scout"]`, `architect: ["Architect", "TestcaseAuthor"]`, `reviewer`/`verifier`/`code-reviewer`/`security-reviewer`: `["Reviewer"]`, `test-engineer: ["TestEngineer"]`) and reject mismatched dispositions in `handbackProblems()`.
2. Validate `TestEngineer DONE` (`Commands:`, `Coverage:`) and `TestcaseAuthor DONE` (`Bead:`, `Cases:`), and recognize `MODE: testcases` to check `.oh-my-beads/plans/testcases-*.md`.
3. Exempt `BLOCKED`, `REOPEN_REQUEST`, and `DEPENDENCY_REQUEST` from `CONTEXT.md` / `plan.md` deliverable checks on `scout` and `architect`.
4. Fix `readSpawnMode()` to fall back to regex-scanning the raw head bytes (`MODE:\s*(\S+)` / `## Mode:\s*(\S+)`) when line 1 exceeds 64 KB and `JSON.parse` fails (or increase head read window).
5. Scope `scout` deliverable check to `session.feature_slug` when present; compare `recordHandbackFacts()` against the calling seat only and pass `host`; exclude `.oh-my-beads/plans/worker-*.md` from `EXPECTATIONS.worker` modified-files check and add `MultiEdit`/`NotebookEdit` to `CODE_TOOLS`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Preserve B6/B7 exemptions:** Exploration-mode Scout (`MODE: exploration`) and Planning-mode Architect (`MODE: planning`) must continue passing without `CONTEXT.md`/`plan.md` (`test/e2e-fix.test.mjs:252`).

## Impacted Tests & Fixtures
- **Update intentionally:** None expected unless a test deliberately sent mismatched disposition/role.
- **Must stay green:** `test/e2e-fix.test.mjs` (B6/B7), `test/pi/core-handback.test.mjs`, `test/guard.test.mjs`, `test/run-tests.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `worker` emitting `HANDBACK: Scout DONE` | Blocked: disposition `Scout` not allowed for role `worker` |
| `reviewer` emitting `HANDBACK: Scout DONE` | Blocked (cannot bypass `Counts:` or `missingSeatVerdict`) |
| `scout` in `MODE: synthesis` returning `HANDBACK: Scout BLOCKED` without `CONTEXT.md` | Allowed (non-`DONE` exempt from file deliverable) |
| `architect` with >64 KB line-1 prompt containing `MODE: planning` | `readSpawnMode()` detects `planning`; not falsely blocked for `plan.md` |
| `architect` with `MODE: testcases` + `HANDBACK: TestcaseAuthor DONE` | Checks `.oh-my-beads/plans/testcases-*.md` + `Bead:` + `Cases:` |

## Verify Commands
```bash
node --test test/pi/core-handback.test.mjs
node test/e2e-fix.test.mjs && node test/guard.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] A `worker` emitting `HANDBACK: Scout DONE` or a `reviewer`/`verifier` emitting `HANDBACK: Scout DONE` is blocked with a disposition-mismatch error.
- [ ] `TestEngineer DONE` and `TestcaseAuthor DONE` (`MODE: testcases`) are validated properly.
- [ ] `scout` and `architect` returning `BLOCKED` / `REOPEN_REQUEST` / `DEPENDENCY_REQUEST` are not blocked for missing `CONTEXT.md` / `plan.md`.
- [ ] A >64 KB line-1 transcript prompt still detects `MODE: exploration` / `MODE: planning` accurately.
- [ ] `recordHandbackFacts()` checks the calling seat only and passes `host`.
- [ ] `npm test` and `npm run test:pi` pass.

Risk: R3
Disposition: Engineer
