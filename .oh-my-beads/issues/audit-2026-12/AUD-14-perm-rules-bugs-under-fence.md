# AUD-14: Fix perm-rules.mjs operator precedence, Monitor-into-Bash bleed & user deny/ask bypasses under fence

- **Ticket ID:** `AUD-14`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.14`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `C — Hook Fail-Closed, Role Authority, Bash Guard, Fence & Supervisor`
- **Labels:** `audit, fence, security`
- **Depends On:** `none`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
When `enforce.fence: "on"`, `pre-tool-enforcer.mjs` returns `permissionDecision: "allow"` with `updatedInput`, bypassing Claude Code's native `Bash(...)` permission rules and delegating them to `scripts/perm-rules.mjs`. Live testing confirmed six concrete bugs in `scripts/perm-rules.mjs`:
1. **Operator precedence bug (`L100`):** `if (depth < 4 && cmd.includes("$(") || cmd.includes("`"))` parses as `(depth < 4 && ...) || cmd.includes("`")`, bypassing the `depth < 4` recursion guard whenever backticks appear.
2. **`Monitor` rule bleeds into `Bash` (`L49`):** `permissions.deny: ["Monitor"]` matches `^(Bash|Monitor)` with `pattern: null`, falsely blocking **all** fenced Peer `Bash` calls.
3. **Verified user `Bash(rm *)` deny/ask bypasses:**
   - 2-level nested `$(...)`: `echo "$( ( (rm -rf /tmp/x) ) )"` → `hit: false` (`L101` only handles 1 level of inner parens).
   - ANSI-C quoting: `$'\x72m' -rf /tmp/x` → `hit: false` (`L120` strips `$` without decoding `\xHH`).
   - `xargs` with value-taking options: `xargs -n 1 rm -rf`, `xargs -I % rm -rf %`, `xargs -P 4 rm -rf` → `hit: false` (`L136` has `xargs: new Set()` with no value-taking flags).
   - Shell wrapper: `sh -c 'rm -rf /tmp/x'` (or `bash -c`) → `hit: false`.
4. **FIFO & host-isolation gaps:** `readJson()` (`L26`) lacks `isRegularFile()` guard against FIFO/device files; `settingsFiles()` (`L29`) reads `process.env` / `homedir()` directly instead of accepting `host`.

## Scope
### In Scope
- `scripts/perm-rules.mjs`
- `scripts/core/pre-tool-enforcer.mjs` (pass `toolName` and `host` into `perm-rules.mjs`)
- Regression tests in `test/f-fence.test.mjs`

### Out of Scope
- `beads-fence.py` and `config.mjs` (`AUD-13`)
- `bash-beads.mjs` (`AUD-12`)

## Locked Design Decision
Parenthesize `L100` (`depth < 4 && (cmd.includes("$(") || cmd.includes("`"))`); match `Bash(...)` rules only against `Bash` calls and `Monitor(...)` rules only against `Monitor` calls; add balanced nested `$(...)` extraction, ANSI-C `\xHH` decoding, `xargs` value-taking flags (`-n,-I,-L,-P,-s,-E,-d,-a`), and `sh/bash/dash/zsh -c` inner-command extraction; add `isRegularFile()` guard in `readJson()` and accept optional `host` in `settingsFiles()`.

## Implementation Plan
1. Fix operator precedence at `L100`: `if (depth < 4 && (cmd.includes("$(") || cmd.includes("`")))`.
2. Match `Bash(...)` rules against `Bash` calls and `Monitor(...)` rules against `Monitor` calls so bare `"Monitor"` never blocks `Bash`.
3. Add balanced nested `$(...)` extraction, ANSI-C `\xHH`/`\uXXXX` decoding, `xargs` value-taking flags (`-n`, `-I`, `-L`, `-P`, `-s`, `-E`, `-d`, `-a`), and `sh`/`bash`/`dash`/`zsh -c` inner-command extraction.
4. Guard `readJson()` with `isRegularFile()` and accept optional `host` in `settingsFiles()`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Err toward match:** Keep perm-rules conservative (a false ask costs a prompt; a missed deny rule leaks past user settings under `updatedInput`).

## Impacted Tests & Fixtures
- **Update intentionally:** None expected.
- **Must stay green:** `test/f-fence.test.mjs` (all existing perm-rules rows).

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `permissions.deny: ["Monitor"]` + Peer `Bash("echo hi")` | Allowed (Monitor rule does NOT bleed into Bash) |
| `permissions.deny: ["Bash(rm *)"]` + `echo "$( ( (rm -rf /tmp/x) ) )"` | Denied (`PERMISSION-RULE:`) |
| `permissions.deny: ["Bash(rm *)"]` + `
- [ ] `permissions.deny: ["Monitor"]` does NOT block fenced Peer `Bash` commands.
- [ ] User rule `Bash(rm *)` catches `echo "$( ( (rm -rf /tmp/x) ) )"`, `$'\x72m' -rf /tmp/x`, `xargs -n 1 rm -rf`, `xargs -I % rm -rf %`, and `sh -c 'rm -rf /tmp/x'`.
- [ ] Deeply nested backticks respect the `depth < 4` recursion cap.
- [ ] `readJson()` ignores FIFOs and `settingsFiles()` uses injected `host` when provided.
- [ ] `node test/f-fence.test.mjs` and `npm test` pass.

Risk: R3
Disposition: Engineer
\x72m' -rf /tmp/x` / `xargs -n 1 rm -rf` / `sh -c 'rm -rf /tmp/x'` | Denied (`PERMISSION-RULE:`) |

## Verify Commands
```bash
node test/f-fence.test.mjs
npm test
```

## Acceptance Criteria
- [ ] `permissions.deny: ["Monitor"]` does NOT block fenced Peer `Bash` commands.
- [ ] User rule `Bash(rm *)` catches `echo "$( ( (rm -rf /tmp/x) ) )"`, `$'\x72m' -rf /tmp/x`, `xargs -n 1 rm -rf`, `xargs -I % rm -rf %`, and `sh -c 'rm -rf /tmp/x'`.
- [ ] Deeply nested backticks respect the `depth < 4` recursion cap.
- [ ] `readJson()` ignores FIFOs and `settingsFiles()` uses injected `host` when provided.
- [ ] `node test/f-fence.test.mjs` and `npm test` pass.

Risk: R3
Disposition: Engineer
