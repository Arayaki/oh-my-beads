# P1.10 review — ohmybeads-ic3, round 1

Candidate: `test/pi/core.test.mjs` only (untracked). The index is empty; no tracked script, test runner, package command, or hook configuration changed in the candidate. The checkout has an out-of-scope plan edit and unrelated untracked files.

## Findings

### P1-1 — The required green CC baseline and current green CC run are not established

`.oh-my-beads/history/pi-port/bead-changes.json:105` and `CONTRACTS.md:120` require a recorded **green** P0 baseline and a later independent green `npm test`. The recorded baseline is 758/760 (`.oh-my-beads/history/pi-port/review-p1a-r4.md:35`), and the parent’s current run was also 758/760 with the same two known failures. That supports “no new failures,” not the literal acceptance gate. The existing CC assertions appear unchanged: the only CC test delta since P0 is copying the new core modules into the test sandbox (`test/r2-int.test.mjs:116`).

**Exact fix:** Record exit-0 `npm test` results for `0e4f758b` and the candidate on a supported test profile, without modifying CC expectations. If this gate is intended to accept an unchanged non-green baseline instead, obtain and record an explicit owner amendment to AC3; do not mark the existing wording satisfied on 758/760.

### P2-1 — The fixture blesses six CC error-to-success changes

At `0e4f758b`, `JSON.parse("null")` succeeded; the first following property read threw. The current shells feed `null` into a fallback that returns normally. The fixture (`test/pi/core.test.mjs:223–242`) expects the new exit 0 and empty stderr, including bare stdout JSON in three cases that formerly had no stdout:

| CC event (shell) | First fault at P0 (`0e4f758b:scripts/…`) | Current fallback (`scripts/core/…`) | Current result on `null` |
|---|---|---|---|
| PostToolUseFailure | `post-tool-use-failure.mjs:80` | `post-tool-use-failure.mjs:80` | 0, bare event JSON |
| PostToolUse | `post-tool-verifier.mjs:328` | `post-tool-verifier.mjs:670` | 0, bare event JSON |
| PreCompact | `pre-compact.mjs:47` | `pre-compact.mjs:49` | 0, no stdout |
| SessionEnd | `session-end.mjs:41` | `session-end.mjs:64` | 0, no stdout |
| SubagentStop | `subagent-stop.mjs:333` | `subagent-stop.mjs:793` | 0, no stdout |
| SubagentStart | `subagent-tracker.mjs:61` | `subagent-tracker.mjs:108` | 0, bare event JSON |

This is a diagnostic/parity regression, not a new way to permit a blocked action. The six events do not use `onFailure: "block"` (`hooks/hooks.json:60–148`); exit 1 is non-blocking and none of the new outputs carries a blocking instruction. Malformed `null` still loses its error signal, contrary to the explicit unchanged-output/failure contract (`.oh-my-beads/history/pi-port/CONTRACTS.md:5`). PreToolUse and SessionStart correctly still exit 1 (`test/pi/core.test.mjs:233–235`; P0 `scripts/pre-tool-enforcer.mjs:633` and `scripts/session-start.mjs:206`); the PreToolUse crash is particularly important because `hooks/hooks.json:41–43` has `onFailure: "block"` for the shell/beads matcher.

**Exact fix:** In the six CC wrappers, distinguish successful parse of literal `null` from parse failure before calling the core. Preserve the old exit-1/no-stdout TypeError on parsed null, following the SessionStart boundary approach (`scripts/session-start.mjs:28–34`); leave malformed-JSON and pi-core fallbacks alone. Set those six `null` rows to `crash` and assert a TypeError on stderr for all eight crash rows (`test/pi/core.test.mjs:259–266` currently ignores crash stderr). If normalizing invalid CC input is desired, amend the parity contract and document these as intentional differences rather than P0 fixtures.

### P2-2 — The static checks miss executable code and some core modules

`test/pi/core.test.mjs:104–124` covers all 14 current files (host tested separately at lines 127–131). A new top-level `.mjs` containing `process.env` fails both the exact inventory and the purity check. But a nested `.mjs` or any `.cjs` containing `process.env` is invisible to both checks, even if loaded by an existing core. The comment stripper also misreads strings: `const markers = ["/*", process.env.OMB_HOME, "*/"];` is executable JS but its ambient read is removed from the scanned text. On shell thinness, lines 139–148 miss bare side-effect imports such as `import "./review-state.mjs";`, and `handle(` in a comment can satisfy the call assertion. The line cap does not repair either hole.

**Exact fix:** Keep the required hook inventory, but recursively enumerate and check JS modules under `scripts/core/` (`.mjs`, `.cjs`, and `.js`), limiting the ambient-environment exemption to the actual `scripts/core/host.mjs`. Use token-/syntax-aware checks so strings do not swallow executable code; check the host's stdin/exit access even when bracket notation is used. For wrappers, cover all static imports (including side effects) and dynamic `import`/`require`, reject nonliteral source specifiers, and require that the imported handler binding is actually called in executable code. Add negative fixture cases for a nested ambient read, the string delimiter example, a disallowed side-effect import, and a comment-only `handle(`.

### P2-3 — The deterministic pi runner does not exclude the live subtree

The bead explicitly makes `npm run test:pi -- live` the only live entry (`.oh-my-beads/history/pi-port/bead-changes.json:103`). With no arguments, `test/pi/run.mjs:22–41` recursively enters **every** subdirectory, including `live/`, and would run `test/pi/live/example.test.mjs` once such a file is added. There are no live fixtures in the checkout, and `test/pi/core.test.mjs:301–327` only probes explicitly scoped directories, so both current runs pass without exercising this requirement.

**Exact fix:** In the existing pi-only runner, skip the `live/` subtree unless the explicit scope is `live`; leave `npm test` and `test/run-all.mjs` untouched. Copy the runner into a temporary fixture tree with one nested deterministic and one `live/` test. Assert default discovery runs only the deterministic test and explicit `live` runs only the live test, alongside the existing empty/missing and failing-child checks. This also keeps scratch `.test.mjs` files out of other concurrent pi runs.

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| 1. `core.test.mjs` passes | **Met** | Focused run passed 31/31. All eleven sample shells are compared against `handle` output, with status and stderr checked (`test/pi/core.test.mjs:154–192`). |
| 2. Static check passes | **Partial** | All current static assertions pass, but they miss modules and executable syntax (P2-2). |
| 3. Green P0/current CC; independent green pi | **Not met** | `npm run test:pi` passed 254/254. Parent's CC result matches baseline at 758/760, not green (P1-1). |
| 4. `git diff hooks/` empty | **Met** | Empty both in the working tree and relative to `0e4f758b`. |
| 5. CC failure-path fixtures added | **Met for addition, not parity** | All eleven shells have the six input rows (`test/pi/core.test.mjs:209–267`); six null rows assert changed behavior (P2-1). |
| 6. Existing default runner unchanged | **Met** | `test/run-all.mjs:19–21` discovers only top-level `test/` files; its diff and the package command diff are empty. `test/pi/core.test.mjs` is the correct location: `test/core.test.mjs` would be picked up by `npm test`, contrary to the explicit split. |
| 7. Static/CC fixture comparison and no pi tests newly discovered by `npm test` | **Partial** | Ran the checks, compared P0/current failure paths, and verified the unchanged nonrecursive default discovery and empty hooks diff. Static/failure verification gaps remain (P2-1/P2-2); the separate live-only requirement remains open (P2-3). |

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-1","status":"satisfied","evidence":"Review stayed within the named candidate and its contracts; only the designated report was written."},
    {"id":"criterion-2","status":"satisfied","evidence":"AC-by-AC evidence, P0/current null comparison, both allowed test results, and exact fixes are recorded above."}
  ],
  "changedFiles": ["test/pi/core.test.mjs (candidate, untracked)", ".oh-my-beads/history/pi-port/review-p110.md (review artifact)"],
  "testsAddedOrUpdated": ["test/pi/core.test.mjs (candidate: 31 static, seam, failure, and discovery tests)"],
  "commandsRun": [
    {"command":"br show ohmybeads-ic3 --json","result":"passed","summary":"Read all seven acceptance items and the deterministic/live split."},
    {"command":"node --test test/pi/core.test.mjs","result":"passed","summary":"31 passed, 0 failed; exit 0."},
    {"command":"npm run test:pi","result":"passed","summary":"254 passed, 0 failed; exit 0."},
    {"command":"git show 0e4f758b:scripts/<hook>.mjs (eight hooks)","result":"passed","summary":"Compared the exact P0 post-parse failure sites to the current shells/cores."},
    {"command":"git diff --exit-code -- hooks/ test/run-all.mjs package.json; git diff --cached --exit-code","result":"passed","summary":"No scoped tracked diff and no staged files."}
  ],
  "validationOutput": ["Focused pi: 31/31; all deterministic pi files: 254/254; parent-reported CC run: 758/760 (matches known non-green baseline)."],
  "residualRisks": ["No green CC evidence; nonblocking CC diagnostics changed for six null-input events; static and live-isolation checks are incomplete."],
  "noStagedFiles": true,
  "diffSummary": "A single untracked pi test file; no change to CC runner, hooks configuration, or package commands in this candidate.",
  "reviewFindings": ["P1-1: CONTRACTS.md:120 — green CC gate not met.","P2-1: test/pi/core.test.mjs:223–242 — six null rows pin changed behavior.","P2-2: test/pi/core.test.mjs:104–148 — static checks miss modules and executable syntax.","P2-3: test/pi/run.mjs:22–41 — default pi discovery would run live tests."],
  "manualNotes": "Full npm test was not rerun by this reviewer, as directed. Do not move the candidate into top-level test/."
}
```

REVIEW RESULT: FINDINGS P1=1 P2=3 P3=0
