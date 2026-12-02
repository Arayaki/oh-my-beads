# Review P2.2 — ohmybeads-0s8 (round 2)

Candidate (untracked): `pi/extension/host.ts`, `pi/extension/toolmap.ts`, `test/pi/pi-host.test.mjs`, `test/pi/toolmap.test.mjs`. `git diff --stat hooks/` empty. No `scripts/core/` or `.beads/` edits. `process.env` / `stdin` / `stdout` / `process.exit` absent (`host.ts:30-43`). `node --test test/pi/toolmap.test.mjs test/pi/pi-host.test.mjs`: 38/38 pass.

## Prior findings

- P1 spawn target read from `subagent_type`: RESOLVED. `checkSpawnTargets` (`host.ts:435-454`) requires exactly one of `agent`/`tasks`/`chain` and `checkAgentName` (`host.ts:404-407`) against `spawnableRoles`. `subagent_type` is a foreign key (`host.ts:402`, refused at `host.ts:437`). Tests: `pi-host.test.mjs:297-322`.
- P2 `omb_resume` keyed on `to`: RESOLVED. `checkResumeShape` (`host.ts:461-472`) requires `action==="resume"` and exactly one non-empty `id`|`runId`; unknown keys including `to` are `BAD_INPUT`. Test: `pi-host.test.mjs:326-354`.

## Findings

### P1 — `ccInput` for `omb_spawn` is still the pi payload, so the core denies every spawn

Evidence: `omb_spawn` is passthrough (`toolmap.ts:121`). `canonicalizeInput` returns that object unchanged for `Agent` (`host.ts:379-388`; `PATH_FIELDS_BY_CC` has no `Agent`). `prepareCall` stores it as `ccInput` and `hookInput.tool_input` (`host.ts:500`, `host.ts:518-521`). The core reads only `tool_input.subagent_type` (`scripts/core/pre-tool-enforcer.mjs:511-514`) and denies when it is missing. Nothing in `pi/extension/` sets `subagent_type`.

Failing case: `prepareCall(root, {toolName:"omb_spawn", input:{agent:"worker", task:"p"}})` returns ok with `ccTool==="Agent"` and `ccInput` `{agent, task}` and no `subagent_type`. `handle(hookInput, piHost, {workflow})` hits `runGates` and returns `SPAWN-RULE: subagent_type required`. The runner would start `worker`; the core never sees that role. Same for `tasks[]` and `chain[]` (no top-level agent at all).

Exact fix: after `checkSpawnTargets`, build the CC input from the verified targets, do not pass the pi object through. A single spawn maps to one `Agent` input: `subagent_type: "oh-my-beads:" + normalizeRole(agent)` (the role `checkAgentName` already accepted), `prompt` from the runner `task`. `tasks`/`chain` are not one CC `Agent` call: refuse them here (`SPAWN_TARGET`) until a later bead splits them into one prepared call per child. Bind the permit to that CC input. Assert `ccInput.subagent_type` in `test/pi/pi-host.test.mjs`.

### P2 — a review-seat spawn still has no `prompt`, so the seat gate denies it once P1 is fixed

Evidence: the runner field is `task` (`host.ts:395-397`); the review gate reads `input.prompt` (`pre-tool-enforcer.mjs:538-544`). `canonicalizeInput` does not rename `task`.

Failing case: `{agent:"reviewer", task:"BEAD: bd-1\nROUND: 1\n..."}` becomes an `Agent` input whose `prompt` is `""`, so `REVIEW-SPAWN: missing label` even with `subagent_type` set. `worker` has no brief gate, so this is not what blocks every spawn.

Exact fix: same mapping as the P1 fix — copy `task` to `prompt` and drop `task`/`agent` from `ccInput`.

## AC

| AC | Met | Evidence |
|---|---|---|
| toolmap round-trip | yes | `toolmap.test.mjs` table/fields tests; 38/38 |
| roleSource root and child | yes | `pi-host.test.mjs:1-3` cases; `host.ts:104-138` |
| refuse unclassified / disallowed, nesting, no receipt | yes | `pi-host.test.mjs:241-274`, `:407-420`; `host.ts:487-491` |
| Edit field names | yes | `toolmap.ts:113`; `toolmap.test.mjs` Edit case |
| node --test host+toolmap; Fast and Mr.Beads sets | yes | 38/38; sets in `toolmap.test.mjs` exact-set tests |

REVIEW RESULT: FINDINGS P1=1 P2=1 P3=0
