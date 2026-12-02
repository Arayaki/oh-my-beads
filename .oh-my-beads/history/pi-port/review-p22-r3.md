# Review P2.2 — ohmybeads-0s8 (round 3)

Round-3 scope: `pi/extension/host.ts` and `test/pi/pi-host.test.mjs`. The bead's `pi/extension/toolmap.ts` and `test/pi/toolmap.test.mjs` were inspected as unchanged context for this round. All four candidate files are untracked, so ordinary `git diff` does not show them. The tracker names `test/pi/host.test.mjs`; the actual and requested host test path is `test/pi/pi-host.test.mjs`.

## Prior findings

- **Round-2 P1 — RESOLVED.** `host.ts:436-440,466-475,512-523,541-544` validates the single runner `agent`, derives `subagent_type: "oh-my-beads:<role>"`, and puts that value on the canonical `Agent` hook input. The test exercises the actual core gate in active Mr.Beads state: a worker spawn is allowed, while the unconverted control is denied for missing `subagent_type` (`test/pi/pi-host.test.mjs:355-391`; core consumer `scripts/core/pre-tool-enforcer.mjs:511-527`).
- **Round-2 P2 — RESOLVED.** The same mapping copies `task` to `prompt` (`host.ts:470-475`). The real seat gate reads the mapped label and denies for the missing frozen plan for `bd-9`; the unlabelled control still gets the missing-label denial (`test/pi/pi-host.test.mjs:393-400`; core reader `scripts/core/pre-tool-enforcer.mjs:532-544`). Payload `prompt` and `subagent_type` are rejected during preparation (`host.ts:402,436-437,470,512-516`; `test/pi/pi-host.test.mjs:309-329`).

## Findings

### P1 — canonical spawn permits no longer bind the literal runner target

- **Evidence:** `pi/extension/host.ts:471-475` replaces the literal `agent` with a normalized role (`pi/extension/toolmap.ts:285-290`); `host.ts:523-543,568-582` keys the permit and matches the nested request after the same projection. In pi-subagents 0.34.0, `src/runs/foreground/subagent-executor.ts:1322-1327` compares the runner's actual `params.agent` literally. Before round 3 the spawn permit retained the literal `agent` (round-2 report, P1).
- **Failing case:** Put a live permit in the store for `agent: "worker"` and a given task. A nested `Agent` request with the same task but `agent: "Worker"` matches and spends the permit instead of returning `NO_PERMIT`. The pinned runner treats those as different lookup keys (for a profile containing only `worker`, the changed request reports `Unknown agent`). The current tests cover aliases at preparation and test task drift, but do not vary the literal agent at nested dispatch (`test/pi/pi-host.test.mjs:344-350,433-454`). This violates the exact internal dispatch requirement (`.oh-my-beads/history/pi-port/CONTRACTS.md:31,57,146`).
- **Exact fix:** Keep `hookInput.permit.args = ccInput` for core drift. Additionally bind the validated literal runner args to the live spawn permit's internal lookup key at issue time, and match that raw key as well as the canonical key in `checkNested` before consuming it. Apply the same raw-spawn validation there and refuse wrong shape instead of falling back to matching raw input as canonical input. Add a test that a changed agent spelling returns `NO_PERMIT` without spending the permit, then the original literal args pass once.

## AC and verification

| Check | Result | Evidence |
|---|---|---|
| Tool map and canonical Edit keys | Met | `test/pi/toolmap.test.mjs:65-115,186-193`; `pi/extension/toolmap.ts:113` |
| Root/peer identity and local/workflow ID separation | Met | `test/pi/pi-host.test.mjs:68-125,521-539`; `pi/extension/host.ts:234-260` |
| Refuse disallowed/unclassified calls without a receipt; exact permit for nested dispatch | Partial | Root/child denial and no side effects covered at `test/pi/pi-host.test.mjs:240-274,485-503`; exact nested target binding fails as above. |
| Canonical CC-side drift comparison | Met | `host.ts:523-543` shares `ccInput` with `hookInput.tool_input` and `permit.args`; `scripts/core/post-tool-verifier.mjs:280-285` compares those same forms. `checkNested` projects normal raw spawn args to that form (`host.ts:568-582`), but the projection is lossy for the literal runner target (P1). |
| `tasks` / `chain` fail closed | Met | Valid-looking batch/chain inputs return `SPAWN_TARGET` before issuing a permit (`host.ts:466-470,512-537`; `test/pi/pi-host.test.mjs:301-329`); `dispatchChecked` returns before invoking execute/record (`host.ts:601-604`). This matches C1's single-child contract; callers can later split batches into independently checked calls. |
| Exact Fast/Mr.Beads tool sets | Met | `test/pi/toolmap.test.mjs:229-266` |
| Hook isolation / index | Met | `git diff --stat hooks/`: empty, exit 0; `git diff --cached --name-only`: empty, exit 0. No CC hook code changed or independent live CC run performed. |

`node --test test/pi/toolmap.test.mjs test/pi/pi-host.test.mjs`: 40 passed, exit 0. `npm run test:pi`: 310 passed, exit 0. Full `npm test` left to the parent. The host-to-core integration test exercises gate input but does not launch a live child.

REVIEW RESULT: FINDINGS P1=1 P2=0 P3=0
