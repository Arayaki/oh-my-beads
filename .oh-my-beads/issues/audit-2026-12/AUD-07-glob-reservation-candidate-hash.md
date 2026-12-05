# AUD-07: Resolve glob reservation mismatch (empty candidate hash + false AP-7), failed reserve() poisoning & [DONE]/release() tracking

- **Ticket ID:** `AUD-07`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.7`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `B — SLP Review-State & Handback Integrity`
- **Labels:** `audit, slp, review-state`
- **Depends On:** `none`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Reservation tracking and candidate hashing in `scripts/review-state.mjs` and `scripts/core/post-tool-verifier.mjs` have five interacting defects:
1. **Glob reservation mismatch:** `agents/architect.md:42`, `agents/worker.md:57`, and `AGENTS.md:75` present directory-rooted globs (`src/auth/*.ts`, `src/**/*.py`) as valid `reserve()` paths for `beads-village@2.1.0`. However, `computeCandidate()` (`scripts/review-state.mjs:371`) and `writeAffectsBead()` (`L464`) skip every path matching `GLOB_RE` (`/[*?[\]{}]/`) — hashing an empty manifest (`sha256("")`) and disabling exclusive-path voiding — while `scripts/core/post-tool-verifier.mjs:407` uses literal prefix comparison (`rel === q || rel.startsWith(q + "/")`), falsely recording **`AP-7 out-of-scope-write`** when a Worker writes `src/auth/jwt.ts` under `src/auth/*.ts`!
2. **Failed `reserve()` poisons `agentIds(rec)`:** When `grantedPaths()` (`post-tool-verifier.mjs:153`) detects `{ ok: false, error: ... }`, it returns `paths: []`, but `applyReserve()` (`review-state.mjs:487`) still pushes `{ agent_id, paths: [] }` into `rec.reservations`. That rejected agent is now in `agentIds(rec)`, so its writes on other beads void `rec` (`AP-2`) and log `AP-7`. Also `grantedPaths()` (`L149`) compares raw unnormalized paths (`./src/a.ts` vs `src/a.ts` → false `partial-grant`).
3. **`release()` ignored & `NotebookEdit` blind spot:** `bv === "release"` is never handled (`rec.reservations` is append-only, so an accidental >200-file reserve permanently deadlocks `done()` on pi or degrades to warn on CC, and forever cross-voids other beads). `post-tool-verifier.mjs:391` omits `NotebookEdit` from write tracking, and `toRelPath()` (`review-state.mjs:155`) is lexical (no symlink resolution; reserving `"."` yields `""`, failing `startsWith("/")`).
4. **`[DONE]` not tracked:** `post-tool-verifier.mjs:424` does not handle `[DONE]`, so writes between Worker `[DONE]` and Master `[REVIEW-PLAN]` (candidate-pause violations) go unrecorded.
5. **Lock contention drops events silently:** `applyPlan` runs `computeCandidate()` (up to `HASH_MAX_MS = 2000ms`) inside `withLock`, while `withLock` (`review-state.mjs:25-27,95-123`) retries only 5 × 20ms (~100ms) and `post-tool-verifier.mjs` ignores `{ ok: false }` on `applyReserve`/`applyWrite`/`applyVerdict`/`applyAccept`, silently losing concurrent writes/verdicts.
6. **`shared`-mode Bash blind spot (`scripts/review-state.mjs:379-385`):** `shared` reservations hash only `rec.writes` digests from `Write`/`Edit`/`MultiEdit` (`post-tool-verifier.mjs:391`). Editing a `shared` file via `Bash` (`sed -i`, formatters, scripts) or by Master neither voids the review nor changes the `done()` candidate hash.
7. **`listFiles()` `git ls-files` → `walk()` fallback mismatch (`scripts/review-state.mjs:301-312`):** On CC, if `git ls-files` succeeds at `[REVIEW-PLAN]` freeze but times out (>1500ms) at `done()`, falling back to static `walk()` includes `.gitignore`d files and causes a false candidate-mismatch denial.

## Scope
### In Scope
- `scripts/review-state.mjs` (`computeCandidate`, `writeAffectsBead`, `applyReserve`, `applyRelease`, `toRelPath`, `withLock`)
- `scripts/core/post-tool-verifier.mjs` (`grantedPaths`, `AP-7` check, `NotebookEdit`, `[DONE]` & `release()` handling, lock failure handling)
- `agents/architect.md:42`, `agents/worker.md:57`, `AGENTS.md` (align glob guidance with chosen contract)

### Out of Scope
- `parseCounts` / `parsePlanSeats` (`AUD-06`)
- `test-engineer` reservation model (`AUD-18`)

## Locked Design Decision
**Support safe directory-rooted glob expansion/matching** (`src/auth/*.ts`, `src/**/*.py`, while still rejecting workspace-wide `**`, `*/x`, `*`) in `computeCandidate()`, `writeAffectsBead()`, and `post-tool-verifier.mjs` `AP-7`. Skip pushing failed `reserve()` (`paths.length === 0`) into `rec.reservations`; normalize paths in `grantedPaths()` and `toRelPath()` (handling `.` and `realpath` when target exists). Handle `bv === "release"` pruning before freeze, `NotebookEdit` write tracking, and `[DONE]` `done_at` tracking. Compute `computeCandidate()` outside `withLock` (then verify revision under lock with increased retry budget). For `shared`-mode reservations, also hash the reserved file's on-disk digest (flagging drift outside `rec.writes`); record `manifest_source: "git" | "walk"` at freeze and never compare a `git` freeze against a `walk()` fallback at `done()` (return retryable `git-timeout` / `verification-unavailable`).

## Implementation Plan
1. Unify glob handling: support safe directory-rooted glob expansion/matching in `computeCandidate()`, `writeAffectsBead()`, and `post-tool-verifier.mjs` `AP-7` (or explicitly forbid globs across `architect.md`/`worker.md`/`AGENTS.md` to match `skills/worker/SKILL.md:83` — prefer matching globs in code so 2.1.0 directory-rooted globs work cleanly).
2. In `applyReserve()`, skip pushing entries when `paths.length === 0`; normalize paths in `grantedPaths()` and `toRelPath()` (handling `"."` and `realpath` where target exists).
3. Handle `bv === "release"` to prune released paths from active reservations (before freeze) and include `NotebookEdit` in write tracking; handle `[DONE]` to record `done_at` and flag post-`[DONE]` writes before `[REVIEW-PLAN]`.
4. Increase `withLock` retry budget (or compute `computeCandidate()` outside the lock and re-verify revision) and record/warn on lock failure instead of silently dropping events.
5. For `shared`-mode reservations, also detect on-disk drift (or hash/invalidate when a Bash/Master write touches the reserved path); record whether `git` or `walk()` produced the freeze manifest so `done()` never compares a `git`-filtered manifest against an unfiltered `walk()` fallback (retry or emit `git-timeout` cleanly instead).

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Pi async parity:** Keep `computeCandidate` async `piGit()` path intact for `host.kind === "pi"` (`test/pi/review-state-host.test.mjs`).
- **Docs reserve rule:** Keep literal-directory reserve wording in `agents/architect.md` & `agents/worker.md` matching `test/npm210.test.mjs:126-131`.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/guard.test.mjs:64-68` (directory-rooted globs like `src/auth/*.ts` now expand & hash; only workspace-wide globs like `**/*.py` are skipped with `glob-reservation`).
- **Must stay green:** `test/npm210.test.mjs:126-131`, `test/pi/review-state-host.test.mjs`, `test/guard.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `reserve(paths=["src/auth/*.ts"], reason="bead:bd-1")` + Worker writes `src/auth/jwt.ts` | Candidate hash includes `src/auth/jwt.ts`; ZERO `AP-7` recorded |
| `reserve(paths=["**/*.py"], reason="bead:bd-1")` | Skipped with `glob-reservation` fact |
| Failed `reserve()` returning `{ ok: false }` | Caller `agent_id` is NOT added to `agentIds(rec)` |
| `release()` called before `[REVIEW-PLAN]` | Prunes released paths from `rec.reservations` |
| `shared`-mode file edited via `Bash` `sed -i` after freeze | Detected at `done()` (disk drift / candidate mismatch) |

## Verify Commands
```bash
node test/guard.test.mjs && node test/npm210.test.mjs && node --test test/pi/review-state-host.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] Directory-rooted reservations (`src/auth/*.ts` or exact paths) produce non-empty candidate hashes, trigger exclusive voiding, and do NOT emit false `AP-7` on matching file writes.
- [ ] A rejected `reserve()` never adds the caller to `agentIds(rec)`.
- [ ] `release()` prunes released paths so accidental broad reservations do not permanently deadlock `done()`.
- [ ] Post-`[DONE]` writes before `[REVIEW-PLAN]` are recorded as candidate-pause facts; `NotebookEdit` writes void reviews.
- [ ] On-disk edits to `shared`-mode files (via Bash or Master) are detected instead of silently passing `done()`; a `git ls-files` timeout at `done()` never causes a false mismatch against `.gitignore`d files.
- [ ] `npm test` and `npm run test:pi` pass.

Risk: R3
Disposition: Engineer
