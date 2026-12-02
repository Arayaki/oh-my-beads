# Pi port — Phase 1A re-review, round 4

**Verdict: APPROVE.**

Scope: uncommitted working tree over the landed P1a commits, including tracked changes under `scripts/` and `test/pi/` plus untracked `scripts/core/workflow.mjs`, `test/pi/host-exec.test.mjs`, `test/pi/review-r2.test.mjs`, `test/pi/review-state-host.test.mjs`, and `test/pi/workflow-scope.test.mjs`. Authority: `CONTRACTS.md`, then `pi-port.md` §§4 and 6.

## Disposition

| Finding | Status | Evidence |
|---|---|---|
| F1 — unbound pi calls without verified root | **RESOLVED** | `workflowSelection()` returns `stateDir: null` and reason `unbound pi caller has no verified local root` unless a fresh caller has affirmative local-root proof (`scripts/core/workflow.mjs:149-160`). Session start, prompt, tracking, Stop, compact, and end all return before writing when selection fails. Direct probe below. |
| F2 — pi Git deadline / incomplete comparison | **RESOLVED** | `piGit()` marks a late result incomplete before accepting output (`scripts/review-state.mjs:350-365`). A pi incomplete listing returns `unhashed` with facts rather than falling back to a wider listing (`scripts/review-state.mjs:390-410`). `finishDoneGate()` refuses that result with `verification-unavailable` (`scripts/review-state.mjs:644-648`). |
| F3 — Stop handoff to checkout store | **RESOLVED** | Pi Stop uses `workflowSelection()` and `join(stateDir, "handoffs")`; the checkout resolver is only the CC branch (`scripts/core/persistent-mode.mjs:229-232`, `305`). |
| F4 — late close / post-spawn exec errors | **RESOLVED** | `settleFromExit()` checks the deadline even when close arrives first (`scripts/core/host.mjs:372-385`). Spawn and post-spawn errors enter `cleanup()` before settling (`scripts/core/host.mjs:447-475`). |
| F5 — CC SessionStart / SkillInjector payload rules | **RESOLVED** | CC SessionStart still derives cwd/source/session from `cwd` and `session_id` (`scripts/core/session-start.mjs:240-248`). SkillInjector still accepts `cwd ?? directory` on CC (`scripts/core/skill-injector.mjs:329`). The null SessionStart shell preserves the old TypeError (`scripts/session-start.mjs:27-31`). |
| F6 — fence preflight ignores injected roots | **RESOLVED** | `fenceTargets()` uses `host.pluginRoot` and `host.configDir` when a host is supplied (`scripts/fence.mjs:75-83`), and SessionStart passes that host (`scripts/core/session-start.mjs:395`). |

No earlier row remains PARTIAL or OPEN. Rounds 1 and 2 remain closed by the same workflow selector, bounded exec, host-clock plumbing, and CC shell boundary.

## Verification

- `npm run test:pi`: **135/135 passed**, exit 0.
- `node test/g3-residuals.test.mjs`: **22/22 passed**.
- `node test/h-residuals.test.mjs`: **22/22 passed**.
- `node test/r2-int.test.mjs`: **7/7 passed**.
- Direct identity-less pi probe: all eight handlers returned without context or mutation; decoy `session.json` was byte-identical and no tracking/handoff file was created.
- `hooks/` and all pre-port tests are unchanged. Six CC shells are unchanged; `scripts/session-start.mjs` adds only the five-line null-payload compatibility read.

## New findings

None.

## Residual risk

Full `npm test` was not rerun. The known baseline remains **758/760**, with `f-fence` r4-verify P1-1 and `npm210` P2-1 as environment failures. This review covers the focused pi suite and adjacent CC residual suites, not a fresh full-suite run.

REVIEW RESULT: APPROVE P1=0 P2=0 P3=0
