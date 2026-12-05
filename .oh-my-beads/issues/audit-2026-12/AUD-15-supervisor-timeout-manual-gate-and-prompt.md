# AUD-15: Fix Supervisor TIMEOUT overwriting PARTIAL reports, manual /supervise P1 blindness, GATE_RE & prompt contracts

- **Ticket ID:** `AUD-15`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.15`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `C — Hook Fail-Closed, Role Authority, Bash Guard, Fence & Supervisor`
- **Labels:** `audit, supervisor`
- **Depends On:** `none`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Audit of `scripts/supervisor-launch.mjs`, `agents/supervisor.md`, and `skills/supervise/SKILL.md` found 8 concrete defects:
1. **Data-loss bug on `TIMEOUT` (`scripts/supervisor-launch.mjs:614-623` + `:398-400`):** In `conclude()`, `else if (timedOut)` runs BEFORE `else if (cls.status === "PARTIAL")`. If Supervisor wrote a valid partial report containing P1 findings and hit `timeoutSec` before writing `END-OF-REPORT`, `finishRun(..., status: "TIMEOUT")` calls `writeStub()`, **overwriting the partial report on disk with a `P1-Count: 0` stub**!
2. **Spawn-failure retry loop (`L375-379`):** `startRun()` sets `run.status = "FAILED"` inside `catch` yet still returns `{ run, started: true }`, causing `gateCheck()` (`L499-502`) to deny the gate with `retry in 20s`.
3. **Manual `/oh-my-beads:supervise` P1s never gate-enforced (`L526,546-559`):** `reserveNumber()` increments `sup.next_n` without adding a run record to `sup.runs`, so `gateCheck()` never checks user-run reports for P1s (contradicting `skills/supervise/SKILL.md:115-116`).
4. **Weak P1 response check & premature `answered = true` (`L529-535`):** Counts regex hits without deduplicating finding IDs or matching report numbers (`S1-F1: REJECT - x` repeated satisfies `need = 2`), and permanently marks `r.answered = true` in `PreToolUse` before `AskUserQuestion` executes.
5. **`GATE_RE` fragility (`L449`):** `/^GATE ([123])(?: (\d+))?\b/` fails on markdown headings (`**GATE 1**`, `## GATE 1`) and collapses `GATE 3 A`/`B`/`C` or `GATE 3 Phase 2` into `gate-3-1`.
6. **Hygiene & scoping bugs:** 6 call sites (`L368,501,512,514,534,550`) omit `host`; `runWrapper()` (`L605,629-634`) leaks `logFd` on sync spawn error; `riskFacts()` (`L212-233`) returns `[]` on missing/invalid `Risk:`; `buildArgv()` (`L313-314`) passes `Edit(.oh-my-beads/history/*/supervisor-*.md)` allowing run `n` to overwrite prior reports instead of pinning `supervisor-<n>.md`.
7. **Prompt contradictions in `agents/supervisor.md`:** `:53,87` mandates mapping anomalies to `AP-1..AP-8` without defining `AP-1..AP-8` in the file (headless runs do not load `skills/supervise/SKILL.md`); `:61` lists exact Bash commands (`git diff --stat`, `git log`, `git status`, `br list`, `br show`) that contradict `skills/supervise/SKILL.md:49,60,77` (`state-bridge.cjs list`, `supervisor-launch.mjs --reserve`).
8. **`killRuns()` PID race (`scripts/supervisor-launch.mjs:353,422-445,595,646`):** Between `startRun()` recording `pid: 0` and `runWrapper()` writing `<n>.pid`, `SessionEnd`/`cancel` cannot kill the wrapper; if `runWrapper()` already read `run` at `L595`, `claude -p` still spawns orphaned and can still write `supervisor-<n>.md`.

## Scope
### In Scope
- `scripts/supervisor-launch.mjs`
- `agents/supervisor.md`
- `skills/supervise/SKILL.md`
- Tests in `test/supervisor.test.mjs`

### Out of Scope
- `ROLE_RESTRICTIONS.supervisor` `batch`/`NotebookEdit`/`fileRestriction` (`AUD-11`)

## Locked Design Decision
In `conclude()`, check `cls.status === "PARTIAL"` BEFORE `timedOut` so valid partial reports are preserved on timeout (never overwritten with `P1-Count: 0` stub). Return `{ run, started: false }` on spawn error in `startRun()`. Have `reserveNumber()` append a `{ n, status: "MANUAL", ... }` entry scanned by `gateCheck()` for unanswered P1s. Deduplicate `SUPERVISOR-P1-RESPONSE` by `(report_n, finding_id)` and mark `answered = true` in `post-tool-verifier.mjs` after `AskUserQuestion` succeeds. Broaden `GATE_RE` to strip leading `#`/`*` markdown and capture alphanumeric/phase tokens (`GATE 3 Phase 2`, `GATE 3 A`). Pin `--allowedTools` `Edit(...)` to exact `.oh-my-beads/history/${slug}/supervisor-${n}.md`. Record wrapper PID immediately from `spawn()` in `startRun()` and re-check cancel in `runWrapper()` before spawning `claude -p` and before writing the report. Propagate `host`, close `logFd` in `catch`/`finally`, emit `risk-invalid`/`risk-missing` in `riskFacts()`. Inline `AP-1..AP-8` table into `agents/supervisor.md` and document headless vs interactive Bash commands.

## Implementation Plan
1. In `conclude()`, preserve any valid `PARTIAL` report on `timedOut` (record `TIMEOUT`/`PARTIAL` status in `supervisor.json` without calling `writeStub()` to clobber the report).
2. Return `{ run, started: false }` from `startRun()` on spawn error.
3. Have `reserveNumber()` record a manual run entry (or have `gateCheck()` scan existing `supervisor-<n>.md` files for unanswered P1s).
4. Deduplicate `SUPERVISOR-P1-RESPONSE` IDs by report number (`S<n>-F<k>`) and avoid setting `answered = true` until `AskUserQuestion` succeeds (or validate all required IDs are present).
5. Broaden `GATE_RE` to strip leading markdown (`#`, `*`) and capture alphanumeric/phase tokens (`GATE 3 Phase 2`, `GATE 3 A`); pin `--allowedTools` `Edit(...)` to `.oh-my-beads/history/${slug}/supervisor-${n}.md`; propagate `host`, close `logFd` on error, and emit a `risk-missing`/`risk-invalid` fact in `riskFacts()`.
6. Inline the `AP-1..AP-8` definitions table into `agents/supervisor.md` and clarify the headless vs interactive (`/oh-my-beads:supervise`) Bash commands.
7. Close the `killRuns()` PID race: record the wrapper's own PID immediately from `spawn()` in `startRun()`, and re-check `supervisor.json` cancellation status inside `runWrapper()` right before spawning `claude -p` and right before writing the report.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Keep `forged-verdict` + `late-phase-seat`:** `test/docs.test.mjs:96-101` asserts both strings appear in `agents/supervisor.md`.
- **Keep BUG-1 `Edit(...)` rule:** Do NOT switch `--allowedTools` back to `Write(...)` (pinned by `test/supervisor.test.mjs` BUG-1).

## Impacted Tests & Fixtures
- **Update intentionally:** None expected.
- **Must stay green:** `test/supervisor.test.mjs` (28/28), `test/docs.test.mjs:96-101`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Supervisor writes `PARTIAL` report with `P1-Count: 1` then hits `timeoutSec` | Report file stays intact on disk; `P1-Count: 1` still enforced at gate |
| `spawn` throws synchronously in `startRun()` | Returns `{ started: false }`; `gateCheck()` does not stall |
| Manual `/oh-my-beads:supervise` writes `supervisor-3.md` with `P1-Count: 2` | `gateCheck()` requires 2 distinct `S3-F<k>` responses (`S3-F1` repeated twice is denied) |
| `**GATE 3 A**` vs `**GATE 3 B**` | Distinct gate keys (`gate-3-a` vs `gate-3-b`) |

## Verify Commands
```bash
node test/supervisor.test.mjs && node test/docs.test.mjs
npm test
```

## Acceptance Criteria
- [ ] A Supervisor run that writes a `PARTIAL` report with P1 findings and then times out keeps its report intact (not overwritten with `P1-Count: 0` stub).
- [ ] Spawn errors return `started: false` and do not stall `gateCheck()`.
- [ ] Manual `/oh-my-beads:supervise` reports with P1 findings are enforced at the next gate; duplicate finding IDs do not satisfy `need`.
- [ ] `GATE 3 A` and `GATE 3 B` (and `**GATE 1**`) produce distinct gate keys.
- [ ] `agents/supervisor.md` defines `AP-1..AP-8` inline and matches `skills/supervise/SKILL.md`.
- [ ] `killRuns()` reliably cancels a just-started Supervisor run without leaving an orphaned `claude -p` child.
- [ ] `node test/supervisor.test.mjs` and `npm test` pass.

Risk: R2
Disposition: Engineer
