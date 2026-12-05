# AUD-18: Wire or formalize test-engineer contract to resolve candidate-hash exclusion and AP-2 collision

- **Ticket ID:** `AUD-18`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.18`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `D — Mr.Beads Workflow & Agent Definitions Drift`
- **Labels:** `audit, mr-beads, agents`
- **Depends On:** `AUD-07`, `AUD-11`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
`agents/test-engineer.md` is currently half-wired and structurally incompatible with SLP candidate hashing and `AP-2` collision detection:
1. **Orphaned in spawn & stop hooks:** Zero `Agent(subagent_type="oh-my-beads:test-engineer")` call sites exist in `skills/`, `skills/master/references/phase-5-execution.md:10-13` and `skills/swarming/SKILL.md:137-148` never route `Disposition: TestEngineer` beads to `oh-my-beads:test-engineer`, and `scripts/core/subagent-stop.mjs:46-67,85-170` has no `ROLE_DELIVERABLES` or `EXPECTATIONS` entry for `test-engineer`.
2. **Unresolvable candidate-hash / `AP-2` clash:**
   - `skills/master/references/phase-5-execution.md:21-23` tells Master to spawn `test-engineer` before `[REVIEW-PLAN]` *"so its test files are part of the frozen candidate"*.
   - `agents/test-engineer.md` and `AGENTS.md:525` give `test-engineer` **no `beads_village` tools** (`reserve()` is never called).
   - Per `scripts/review-state.mjs:368-376`, only reserved paths enter the candidate hash. Therefore:
     - If the test file was **not** reserved by the Worker → `test-engineer`'s files are excluded from the frozen candidate hash (and standalone `Disposition: TestEngineer` beads freeze an empty `sha256("")` manifest!).
     - If the test file **was** reserved exclusively by the Worker → `test-engineer` (a different `agent_id`) writing it immediately triggers `writeAffectsBead() === "exclusive"` → **`review-state.mjs:517` tags the bead `AP-2` (moving-scope collision)**!

## Scope
### In Scope
- `agents/test-engineer.md`
- `skills/master/references/phase-5-execution.md:10-25`
- `skills/swarming/SKILL.md:135-155`
- `skills/master/SKILL.md` (Spawn Table if needed)
- `scripts/core/pre-tool-enforcer.mjs:175-181` (align `test-engineer` beads tools with chosen contract)
- `scripts/core/subagent-stop.mjs:46-67,85-170` (add `test-engineer` deliverables/expectations)
- `AGENTS.md:525`

### Out of Scope
- General `ROLE_RESTRICTIONS` hardening (`AUD-11`)
- Glob reservation hashing (`AUD-07`)

## Locked Design Decision
Formalize `test-engineer` strictly as owner of standalone `Disposition: TestEngineer` beads (remove the broken "side-helper before `[REVIEW-PLAN]` on Worker's bead" wording from `phase-5-execution.md:21-23`). Route `Disposition: TestEngineer` beads in `phase-5-execution.md` and `swarming/SKILL.md` to `Agent(subagent_type="oh-my-beads:test-engineer")`. Allow `test-engineer` to call `ls`, `show`, `claim`, `reserve`, `release`, `msg`, `inbox` in `pre-tool-enforcer.mjs` (keeping `fileRestriction` locked to test files only). Add `EXPECTATIONS["test-engineer"]` to `subagent-stop.mjs` and update `AGENTS.md:525`.

## Implementation Plan
Formalize `test-engineer` cleanly as the owner of standalone `Disposition: TestEngineer` beads (never as an unreserved side-helper mutating a Worker's bead):
1. Route beads tagged `Disposition: TestEngineer` in `phase-5-execution.md` and `swarming/SKILL.md` to `Agent(subagent_type="oh-my-beads:test-engineer")` with an explicit spawn prompt template.
2. Allow `test-engineer` to call `ls`, `show`, `claim`, `reserve`, `release`, `msg`, `inbox` (while keeping `fileRestriction` strictly limited to test files under `tests/`/`__tests__/`/`*.test.*`/`*.spec.*` and denying `MASTER_ONLY` + `Agent` + `AskUserQuestion`), so its test files enter `rec.reservations` and its own frozen candidate hash with zero `AP-2` collision.
3. Remove the contradictory "spawn `test-engineer` on a Worker's bead before `[REVIEW-PLAN]`" instruction from `phase-5-execution.md:21-23`.
4. Add `EXPECTATIONS["test-engineer"]` to `subagent-stop.mjs` and update `AGENTS.md:525`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Keep test-file isolation:** `test-engineer` `fileRestriction` must stay strictly limited to `tests/`/`__tests__/`/`*.test.*`/`*.spec.*`.

## Impacted Tests & Fixtures
- **Update intentionally:** None expected.
- **Must stay green:** `test/docs.test.mjs`, `test/guard.test.mjs`, `test/pi/core-handback.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `test-engineer` reserves `tests/auth.test.ts` with `reason="bead:bd-9"` | Non-empty candidate hash; zero `AP-2` collision |
| `test-engineer` attempts `Write` to `src/auth.ts` | Denied by `fileRestriction` |

## Verify Commands
```bash
node test/docs.test.mjs && node test/guard.test.mjs && node --test test/pi/core-handback.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `Disposition: TestEngineer` beads have a concrete spawn path in `phase-5-execution.md` and `swarming/SKILL.md`.
- [ ] `test-engineer` reserves its own test files (`reason="bead:<id>"`), producing a non-empty candidate hash without triggering `AP-2`.
- [ ] `subagent-stop.mjs` validates `test-engineer` deliverables and handback.
- [ ] `node test/docs.test.mjs`, `npm test`, and `npm run test:pi` pass.

Risk: R2
Disposition: Engineer
