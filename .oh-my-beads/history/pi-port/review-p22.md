# Review P2.2 — ohmybeads-0s8 (round 1)

Candidate (untracked): `pi/extension/host.ts`, `pi/extension/toolmap.ts`, `test/pi/toolmap.test.mjs`, `test/pi/pi-host.test.mjs`. `git diff --stat hooks/` empty. No `scripts/core/` or `.beads/` edits. `process.env` / `stdin` / `stdout` / `process.exit` absent from both files.

## Findings

### P1 — spawn target is read from `subagent_type`, which the pinned runner does not use

Evidence: `pi/extension/host.ts:411` reads only `(mapped.value).subagent_type`. `omb_spawn` is `"passthrough"` (`pi/extension/toolmap.ts:120`), so every key is copied. Pinned pi-subagents 0.34.0 `src/extension/schemas.ts:217` names the agent `agent` (`task` at :218). CONTRACTS C3 names no spawn field; C1 says launch via `executeTool('subagent', ...)`.

Failing case: `prepareCall(root, {toolName:"omb_spawn", input:{agent:"worker", task:"p"}})` returns `SPAWN_TARGET` (probe). `{subagent_type:"worker", agent:"scout", prompt:"p"}` returns ok and copies both fields, so the runner starts `scout` while the check passed `worker`. A child `omb_spawn` is still `TOOL_NOT_ALLOWED` before this check (`host.ts:402-404`); the hole is the root.

Exact fix: in `prepareCall`, for `omb_spawn` require `agent` (normalizeRole), refuse when it is missing, not spawnable, or when `subagent_type` is also present. Add that case to `test/pi/pi-host.test.mjs`.

### P2 — `omb_resume` permits any object; `to` is not the runner field

Evidence: `pi/extension/toolmap.ts:121` is passthrough; `prepareCall` (`host.ts:410-415`) special-cases only `omb_spawn`. `schemas.ts:223-238` targets a resume with `action:'resume'` plus `id` or `runId` (and `message`). No `to`. C3 does not name a resume field. `host.ts:421-430` then issues a single-use permit bound to those unchecked args, so a later nested `subagent` call with `{to:...}` would match a permit the runner ignores.

Failing case: `prepareCall(root, {toolName:"omb_resume", input:{to:"peer-a"}})` returns ok (`ccTool` `SendMessage`). Empty `{}` also returns ok.

Exact fix: for `omb_resume` require `action==="resume"` and exactly one of `id`/`runId` (non-empty string); refuse `to` and any other unknown key, same style as native field checks. Test it.

Not a finding: permit single-use and exact-args binding works for the args it stores (`PermitStore.consume`, `host.ts:337-341`, `host.ts:460-472`). Unclassified tools, tools outside the role set, child `omb_spawn`, and raw `subagent` without a permit are refused before execute and record nothing (`host.ts:399-404`, `host.ts:487-491`; tests `pi-host.test.mjs:241-370`). `roleSource` (`host.ts:104-138`) uses env markers plus ack, ignores a payload role, and refuses `OMB_SUPERVISOR_RUN=1` and role/ack conflicts. Edit maps `oldText`/`newText` to `old_string`/`new_string` (`toolmap.ts:113`).

## AC

| AC | Met | Evidence |
|---|---|---|
| toolmap round-trip tests | yes | `test/pi/toolmap.test.mjs:69-106` |
| roleSource root and child | yes | `test/pi/pi-host.test.mjs:65-96` |
| refuse unclassified / disallowed, nesting, no receipt | yes | `pi-host.test.mjs:241-370`; `host.ts:487-491` |
| Edit field names, not only the tool | yes | `toolmap.ts:113`; `toolmap.test.mjs:109-116` |
| node --test host+toolmap; Fast and Mr.Beads sets | yes | 57/57 pass; sets at `toolmap.test.mjs:221-266` |

REVIEW RESULT: FINDINGS P1=1 P2=1 P3=0
