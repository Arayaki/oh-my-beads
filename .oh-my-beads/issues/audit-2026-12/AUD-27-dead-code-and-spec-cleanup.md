# AUD-27: Remove dead hook helpers (NO_SPAWN_ROLES, deprecated helpers.mjs exports) and sync slp-adaptation.md spec

- **Ticket ID:** `AUD-27`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.27`
- **Priority:** `P3`
- **Type:** `task`
- **Workstream:** `F — P3 Architecture, Cost & Hygiene Cleanup`
- **Labels:** `audit, cleanup, docs`
- **Depends On:** `none`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Small pockets of dead code and stale spec documentation remain after the SLP adaptation and pi-port refactors:
1. **Redundant `NO_SPAWN_ROLES` (`scripts/core/pre-tool-enforcer.mjs:191`):** Every one of the 11 non-master roles already denies `"Agent"` in `ROLE_RESTRICTIONS[role].deny`; `NO_SPAWN_ROLES` only changes error wording for 4 roles.
2. **Deprecated unused exports in `scripts/helpers.mjs:152-178` & `scripts/helpers.cjs:114-141`:** `hookOutput`, `simpleOutput`, and `stopBlockOutput` are called by zero hooks (only legacy unit tests).
3. **Stale Supervisor rules in `.oh-my-beads/plans/slp-adaptation.md:73,616-617`:** Still documents `Write(.oh-my-beads/history/*/supervisor-*.md)` and overly-broad `Bash(git diff *)` / `git log *` / `git status *` wildcards (which were replaced in `scripts/supervisor-launch.mjs:313-316` by `Edit(...)` for Claude Code 2.1.332 BUG-1 and exact git commands to prevent `--output=`).
4. **Internal spec contradiction in `.oh-my-beads/plans/slp-adaptation.md:131` vs `:416-421`:** Section 3.3 (`:131`) states *"Every handback also carries `Assumptions`, `Risks`, `Dependencies` (may be `none`)"*, whereas Appendix W1 (`:416-421`) includes those 3 keys only on `Engineer`, `Architect`, and `Reviewer` and omits them on `Scout`, `TestEngineer`, and `TestcaseAuthor`.

## Scope
### In Scope
- `scripts/core/pre-tool-enforcer.mjs:191` (and its single usage site)
- `scripts/helpers.mjs:152-178`, `scripts/helpers.cjs:114-141` (and corresponding legacy test references if removed)
- `.oh-my-beads/plans/slp-adaptation.md:73,131,416-421,616-617`

### Out of Scope
- Behavioral enforcement changes (`AUD-06`..`AUD-15`).

## Locked Design Decision
Remove redundant `NO_SPAWN_ROLES` from `scripts/core/pre-tool-enforcer.mjs:191` (preserving denial wording via `ROLE_RESTRICTIONS[role].msg`). Remove deprecated `hookOutput`/`simpleOutput`/`stopBlockOutput` from `scripts/helpers.mjs:152-178` & `scripts/helpers.cjs:114-141` and update BOTH legacy test sites (`test/run-tests.mjs:5168-5172` AND `test/pi/host.test.mjs:42,268,284`). Update `.oh-my-beads/plans/slp-adaptation.md:73,616-617` (`Edit(...)` + exact git commands) and `:131` (align with Appendix W1 `:416-421`).

## Implementation Plan
1. Fold `NO_SPAWN_ROLES` cleanly into `ROLE_RESTRICTIONS` (preserving any asserted denial text in existing tests).
2. Remove deprecated `hookOutput`/`simpleOutput`/`stopBlockOutput` (or migrate remaining legacy tests in `test/run-tests.mjs` to `buildHookOutput`/`buildStopBlockOutput`).
3. Update `.oh-my-beads/plans/slp-adaptation.md:73,616-617` to match `supervisor-launch.mjs:313-316` (`Edit(...)` + exact git commands), and reconcile §3.3 (`:131`) with Appendix W1 (`:416-421`).

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Dual test suite sync:** Removing `simpleOutput`/`stopBlockOutput` impacts BOTH `test/run-tests.mjs:5168` AND `test/pi/host.test.mjs:42,268,284` — update both in the same bead.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/run-tests.mjs:5168-5172`, `test/pi/host.test.mjs:42,268,284`.
- **Must stay green:** `test/guard.test.mjs`, `test/docs.test.mjs`, `test/pi/run.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Grep `scripts/` for `NO_SPAWN_ROLES`, `simpleOutput`, `stopBlockOutput` | Zero occurrences |

## Verify Commands
```bash
node --test test/pi/host.test.mjs && node test/run-tests.mjs && node test/docs.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `NO_SPAWN_ROLES` redundancy is removed without breaking any denial-message test.
- [ ] Deprecated `hookOutput`/`simpleOutput`/`stopBlockOutput` are removed and all tests use the current builders.
- [ ] `.oh-my-beads/plans/slp-adaptation.md` matches `supervisor-launch.mjs:313-316` and is internally consistent between §3.3 and Appendix W1.
- [ ] `node test/docs.test.mjs`, `npm test`, and `npm run test:pi` pass.

Risk: R1
Disposition: Engineer
