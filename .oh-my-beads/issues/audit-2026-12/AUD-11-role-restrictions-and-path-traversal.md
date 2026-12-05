# AUD-11: Lock down ROLE_RESTRICTIONS (claim/reserve/release, MultiEdit/NotebookEdit, batch) and fix fileRestriction path traversal

- **Ticket ID:** `AUD-11`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.11`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `C — Hook Fail-Closed, Role Authority, Bash Guard, Fence & Supervisor`
- **Labels:** `audit, hooks, roles`
- **Depends On:** `AUD-10`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Multiple tool and path restrictions in `scripts/core/pre-tool-enforcer.mjs` and `agents/*.md` are incomplete or bypassable:
1. **`claim`/`reserve`/`release` open to 7 non-Worker roles (`scripts/core/pre-tool-enforcer.mjs:132-177`):**
   - `verifier` (`L158`), `code-reviewer` (`L162`), `security-reviewer` (`L166`), `explorer` (`L150`), and `test-engineer` (`L176`) do NOT deny `BV("reserve")`, `BV("release")`, or `BV("claim")` (contradicting `AGENTS.md:72`, `agents/verifier.md:47`, `agents/explorer.md:33`).
   - `scout` (`L132`) and `architect` (`L137`) deny `reserve`/`claim` but omit `BV("release")`. Because CC subagents share Master's MCP agent ID, any of these 7 roles can call `release()` and drop active Worker locks.
2. **Missing file-write & beads tools in `deny` & `disallowedTools`:**
   - `scout`, `architect`, `fast-scout` omit `"MultiEdit"` and `"NotebookEdit"` from `deny` (`L132,137,170`).
   - `supervisor.deny` (`L183-184`) omits `"NotebookEdit"` and `mcp__beads-village__batch` (critical for user-run `/oh-my-beads:supervise` where `runGates` is off!).
   - `fast-scout.deny` (`L170`) omits `...MASTER_ONLY` (`add`, `assign`, `cleanup`, `defer`, `undefer`, `sync`, `doctor`, `reclaim`, `update`).
   - `STATE-OWNER` check #1 (`L372`) omits `"NotebookEdit"`.
   - 12/13 `agents/*.md` frontmatters omit `MultiEdit` and `NotebookEdit` from `disallowedTools` (critical because `hooks/hooks.json:49-57` fails open on file tools).
3. **`fileRestriction` path-traversal & symlink escapes (`L126-187,861-872`):**
   - Regex checks run on raw unnormalized `filePath`: `architect` (`L139`) allows `.oh-my-beads/plans/../../src/evil.ts`; `test-engineer` (`L180`) allows `tests/../src/app.ts`; `fast-scout` (`L173` `/BRIEF\.md$/`) allows `src/NOT_BRIEF.md`; `scout` (`L134` `/CONTEXT\.md$/`) and `supervisor` (`L186`) are not anchored to `.oh-my-beads/history/<slug>/`.
   - `master.fileRestriction` (`L126-129`) uses lexical `inside(resolve(...))` instead of `insideReal()`, allowing writes through a symlink inside `.oh-my-beads/`.
4. **`AskUserQuestion` gaps:** `pre-tool-enforcer.mjs:558-565` does not check `!data.agent_id` before running Supervisor gate checks, and `scout.deny` omits `AskUserQuestion` (contradicting `agents/scout.md:80,85`).
5. **User-run Supervisor Bash, `scout` `ls`/Exploration-write, and `master` lock-tool gaps:**
   - Outside headless `claude -p` (`--allowedTools`), `ROLE_RESTRICTIONS.supervisor` (`L182-187`) imposes **zero Bash restrictions** beyond global `BASH_BLOCKLIST`, leaving user-run `/oh-my-beads:supervise` free to run arbitrary mutating shell commands.
   - `scout.deny` (`L132`) omits `BV("ls")` (forbidden by `agents/scout.md:80,85`) and allows `Write` to `CONTEXT.md` even during `MODE: exploration` (contradicting `agents/scout.md:80`).
   - `ROLE_RESTRICTIONS.master.deny` (`L121-129`) omits `BV("reserve")`, `BV("release")`, `BV("claim")` (currently prompt-only in `agents/master.md:39` and `skills/master/SKILL.md:315`; keep aligned with `AUD-17`'s R0 close decision).

## Scope
### In Scope
- `scripts/core/pre-tool-enforcer.mjs:120-189,370-377,558-565,860-874`
- `agents/*.md` frontmatter `disallowedTools` sync (adding `MultiEdit`, `NotebookEdit` to read-only/restricted agents)
- Tests in `test/guard.test.mjs` and `test/npm210.test.mjs`

### Out of Scope
- `run.cjs` / `SendMessage` (`AUD-10`)
- `test-engineer` full reservation/workflow contract (`AUD-18`)

## Locked Design Decision
Deny `BV("reserve")`, `BV("release")`, `BV("claim")` on `verifier`, `code-reviewer`, `security-reviewer`, `explorer`; deny `BV("release")`, `BV("ls")`, `AskUserQuestion` on `scout`; deny `BV("release")` on `architect`. Add `MultiEdit` and `NotebookEdit` to `scout`, `architect`, `fast-scout`, `supervisor`, `STATE-OWNER` (`L372`), and matching `agents/*.md` `disallowedTools`. Add `BATCH` to `supervisor.deny` and `...MASTER_ONLY` to `fast-scout.deny`. Add a read-only Bash allowlist in `pre-tool-enforcer.mjs` for `role === "supervisor"` (matching `agents/supervisor.md` + `skills/supervise/SKILL.md`: `git diff --stat`, `git log`, `git status`, `br list`, `br show`, `state-bridge.cjs list`, `supervisor-launch.mjs --reserve`). Normalize + `realpath`-resolve `fileRestriction` paths (`master`, `scout`, `architect`, `fast-scout` `<cwd>/BRIEF.md`, `test-engineer`, `supervisor`). Deny `BV("reserve")`, `BV("release")` on `master` (keep `claim` aligned with `AUD-17`). Guard `AskUserQuestion` gate check with `!data.agent_id`.

## Implementation Plan
1. Add `BV("reserve")`, `BV("release")`, `BV("claim")` to `verifier`, `code-reviewer`, `security-reviewer`, `explorer`; add `BV("release")` to `scout` and `architect`.
2. Add `MultiEdit` and `NotebookEdit` to `scout`, `architect`, `fast-scout`, `supervisor`, `STATE-OWNER` (`L372`), and corresponding `agents/*.md` `disallowedTools`.
3. Add `BATCH` (`mcp__beads-village__batch`) to `supervisor.deny` and `...MASTER_ONLY` to `fast-scout.deny`.
4. Normalize paths via `resolve(cwd, filePath)` + `realpathSync` (of parent dir when target doesn't exist yet) before checking `fileRestriction` for `master`, `scout`, `architect`, `fast-scout`, `test-engineer`, and `supervisor`, anchoring each to its allowed directory (`<cwd>/.oh-my-beads/history/...`, `<cwd>/.oh-my-beads/plans/...`, `<cwd>/BRIEF.md`, `<cwd>/(tests|__tests__)/...`).
5. Guard `AskUserQuestion` gate check with `!data.agent_id` and add `AskUserQuestion` and `BV("ls")` to `scout.deny` (and block `CONTEXT.md` writes during `MODE: exploration` when detectable).
6. Add a read-only Bash allowlist check in `pre-tool-enforcer.mjs` for `role === "supervisor"` (matching `agents/supervisor.md` + `skills/supervise/SKILL.md`: `git diff --stat`, `git log`, `git status`, `br list`, `br show`, `state-bridge.cjs list`, `supervisor-launch.mjs --reserve`), and enforce `master` `reserve`/`release` denial consistently with `AUD-17`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Docs lint (`test/docs.test.mjs`, `test/npm210.test.mjs`):** `skills/master/SKILL.md` must stay `<= 380` lines and keep all 9 exact `<HARD-GATE>` substrings; never write project-relative `skills/<name>/...` paths; use `${CLAUDE_SKILL_DIR}/references/...` inside `SKILL.md`; never write `inbox(thread=...)` without `all=true` or `inbox(unread=true)` outside `master`/`supervise`.
- **Preserve `fast-scout` `BRIEF.md`:** `Write` to `<cwd>/BRIEF.md` MUST stay allowed (`test/run-tests.mjs:808-810`).
- **Preserve `supervisor` report write:** `Write`/`Edit` to `<cwd>/.oh-my-beads/history/<slug>/supervisor-<n>.md` MUST stay allowed (`test/supervisor.test.mjs`).

## Impacted Tests & Fixtures
- **Update intentionally:** None expected.
- **Must stay green:** `test/run-tests.mjs:808-810`, `test/npm210.test.mjs:64-72`, `test/guard.test.mjs`, `test/e-enforcer.test.mjs`, `test/supervisor.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `verifier`/`code-reviewer`/`security-reviewer`/`explorer` calls `reserve`/`release`/`claim` | Denied |
| `scout`/`architect` calls `release` (`scout` calls `ls`/`AskUserQuestion`) | Denied |
| `supervisor` (no active session) calls `mcp__beads-village__batch` or `Bash("rm -rf src")` | Denied |
| `architect` writes `.oh-my-beads/plans/../../src/evil.ts` / `fast-scout` writes `src/NOT_BRIEF.md` | Denied |
| `worker` calls `AskUserQuestion("GATE 1")` | Denied (no Supervisor launch) |

## Verify Commands
```bash
node test/guard.test.mjs && node test/e-enforcer.test.mjs && node test/npm210.test.mjs && node test/supervisor.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `verifier`, `code-reviewer`, `security-reviewer`, `explorer` are denied `claim`, `reserve`, and `release`; `scout` and `architect` are denied `release`.
- [ ] `supervisor` is denied `mcp__beads-village__batch` and `NotebookEdit` even outside an active Mr.Beads session.
- [ ] Path traversal inputs (`.oh-my-beads/plans/../../src/a.ts`, `tests/../src/a.ts`, `src/NOT_BRIEF.md`, `/tmp/supervisor-1.md`, symlinks under `.oh-my-beads/`) are all denied.
- [ ] `scout` is denied `AskUserQuestion`; Peers calling `AskUserQuestion("GATE 1...")` never trigger Supervisor gate launches.
- [ ] User-run `/oh-my-beads:supervise` (`role === "supervisor"`) is restricted to read-only observation Bash commands; `scout` is denied `BV("ls")`.
- [ ] `npm test` and `npm run test:pi` pass.

Risk: R3
Disposition: Engineer
