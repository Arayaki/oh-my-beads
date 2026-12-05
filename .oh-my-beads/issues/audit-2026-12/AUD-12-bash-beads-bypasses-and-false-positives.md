# AUD-12: Close live-verified bash-beads.mjs bypasses and fix http.sslverify contradiction & false positives

- **Ticket ID:** `AUD-12`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.12`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `C — Hook Fail-Closed, Role Authority, Bash Guard, Fence & Supervisor`
- **Labels:** `audit, hooks, bash-guard`
- **Depends On:** `none`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Live verification against `scripts/bash-beads.mjs` and `scripts/core/pre-tool-enforcer.mjs` confirmed 6 concrete bypasses (outside `AGENTS.md`'s documented OS-sandbox boundaries), 1 doc contradiction, and 5 workflow-breaking false positives:

**Confirmed bypasses:**
1. **`sed --sandbox` after `--` (`scripts/bash-beads.mjs:743`):** `args.includes("--sandbox")` checks anywhere in `args`, including positional filenames after `--`: `sed -e "1e br close b1" -- --sandbox` returns `[]`.
2. **Missing `git` global options in `execClass` (`L792` vs `L413`):** `--super-prefix`, `--config-env`, and `--attr-source` are in `GIT_GLOBAL_VALUE_OPTS` (`L413`) but omitted from `execClass` (`L792`), so `git --attr-source HEAD rebase -x "br close b1" HEAD~1` and `git --config-env user.name=USER rebase -x "br close b1" HEAD~1` pass (`bad: null`).
3. **Nested `$(...)` inside double quotes (`L216-228,255-259`):** `echo "$( (br close b1) )"` bypasses both Master `CLOSE-BYPASS` and Peer `BEAD-AUTHORITY`.
4. **`beadsWriteTarget` blind to `$(...)` in double quotes (`L1058-1062`):** `echo "$(rm -rf .beads)"` returns `false`.
5. **`beadsWriteTarget` lacks `$'...'` ANSI-C decoding (`L1054-1089,1160`):** `rm -rf $'\x2ebeads'` returns `false`.
6. **`beadsWriteTarget` blind to piped stdin to interpreters (`L1124`):** `echo 'require("fs").unlinkSync(".beads/issues.jsonl")' | node` (or `| python3`) returns `false`.
7. **Default (`fence: off`) Bash state-owner gap (`pre-tool-enforcer.mjs:416-431`):** File tools deny Peers on `.claude/settings*.json` and `.mcp.json`, but Bash guard only checks `OMB_HOME` and `.beads`.

**Doc contradiction & false positives:**
- `AGENTS.md:38` states `http.sslVerify=false` is denied, yet `CFG_KEY_OK_RE` (`bash-beads.mjs:405`) includes `http\.sslverify` (allows `git -c http.sslVerify=false status`).
- False positives: `git grep include.path src/` (`L590,614-618`), `PAGER="less -R" git diff` / `git -c core.pager="less -FRX" log` (`L429,500-507,603-609`), `sed 's/[a/b]/echo/g' f.txt` (`L672` ignores `[...]`), `OMB_HOME=/tmp/test node test.mjs` (`pre-tool-enforcer.mjs:332,422-426`), and `cat .beads/issues.jsonl > /dev/null && python3 << 'EOF'\nprint(1)\nEOF` (`bash-beads.mjs:1124`).

## Scope
### In Scope
- `scripts/bash-beads.mjs`
- `scripts/core/pre-tool-enforcer.mjs:332,416-431`
- `AGENTS.md:38` (keep doc & code in sync)
- Regression tests in `test/g4-bash-guard.test.mjs`

### Out of Scope
- OS Fence (`AUD-13`)
- `perm-rules.mjs` (`AUD-14`)

## Locked Design Decision
Stop `sed --sandbox` check at `--`; reuse `GIT_GLOBAL_VALUE_OPTS` in `execClass`; implement balanced parenthesis scanning for nested `$(...)` (including inside `"..."`) in both `tokenize`/`substitutions` and `shellWords`/`beadsWriteTarget`; decode `
- [ ] All 6 verified bypasses (`sed -- --sandbox`, `git --attr-source`/`--config-env`, `echo "$( (br close b1) )"`, `echo "$(rm -rf .beads)"`, `rm -rf $'\x2ebeads'`, `echo '...' | node`) are denied.
- [ ] `git -c http.sslVerify=false status` is denied (matching `AGENTS.md:38`).
- [ ] `git grep include.path src/`, `PAGER="less -R" git diff`, `sed 's/[a/b]/echo/g' f.txt`, and `cat .beads/issues.jsonl > /dev/null && python3 << 'EOF' ...` are allowed.
- [ ] `node test/g4-bash-guard.test.mjs` and `npm test` pass.

Risk: R3
Disposition: Engineer
...'` ANSI-C in `shellWords`; flag piped interpreter stdin when an upstream segment mentions `.beads`; guard `.claude/settings*.json`/`.mcp.json` in default (`fence: off`) Bash state-owner check; remove `http\.sslverify` from `CFG_KEY_OK_RE`; fix all 5 false positives (`git grep include.path`, `PAGER="less -R"`, `sed 's/[a/b]/echo/g'`, `OMB_HOME=/tmp/... node ...`, multi-command `.beads` read + unrelated heredoc).

## Implementation Plan
1. Only honor `--sandbox` in `sed` when it appears before `--`.
2. Reuse `GIT_GLOBAL_VALUE_OPTS` in `execClass` so `--super-prefix`, `--config-env`, and `--attr-source` are skipped identically.
3. Replace regex `/\$\(([^()]*)\)/g` with balanced parenthesis scanning (also inside `"..."`) in both `tokenize`/`substitutions` and `shellWords`/`beadsWriteTarget`, and call `decodeAnsiC` in `shellWords`.
4. Detect piped stdin into interpreters (`node`, `python*`, `ruby`, `perl`, `sh`/`bash`) when an upstream segment references `.beads`, and deny Peer Bash writes targeting `.claude/settings*.json` and `.mcp.json` when fence is off.
5. Remove `http\.sslverify` from `CFG_KEY_OK_RE` (matching `AGENTS.md:38`).
6. Fix false positives: restrict `include.path` check to `git config`/`-c` arguments, track `[...]` character classes in `sedRunsCommand`, allow safe pager flags (`less -R/-FRX`), avoid flagging `OMB_HOME=/tmp/...` read-only env overrides as writes to real `OMB_HOME`, and scope interpreter heredoc checks to segments referencing `.beads`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Keep `beadCliCalls` API stable:** Preserve existing collector contract verified by `test/f-fence.test.mjs:121-122` and `test/g4-bash-guard.test.mjs`.

## Impacted Tests & Fixtures
- **Update intentionally:** None expected (only adds missing deny cases and fixes false positives).
- **Must stay green:** `test/g4-bash-guard.test.mjs`, `test/g3-residuals.test.mjs`, `test/h-residuals.test.mjs`, `test/f-fence.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `sed -e "1e br close b1" -- --sandbox` | Denied |
| `git --attr-source HEAD rebase -x "br close b1" HEAD~1` | Denied |
| `echo "$( (br close b1) )"` / `echo "$(rm -rf .beads)"` / `rm -rf 
- [ ] All 6 verified bypasses (`sed -- --sandbox`, `git --attr-source`/`--config-env`, `echo "$( (br close b1) )"`, `echo "$(rm -rf .beads)"`, `rm -rf $'\x2ebeads'`, `echo '...' | node`) are denied.
- [ ] `git -c http.sslVerify=false status` is denied (matching `AGENTS.md:38`).
- [ ] `git grep include.path src/`, `PAGER="less -R" git diff`, `sed 's/[a/b]/echo/g' f.txt`, and `cat .beads/issues.jsonl > /dev/null && python3 << 'EOF' ...` are allowed.
- [ ] `node test/g4-bash-guard.test.mjs` and `npm test` pass.

Risk: R3
Disposition: Engineer
\x2ebeads'` | Denied |
| `echo 'require("fs").unlinkSync(".beads/issues.jsonl")' \| node` | Denied |
| `git -c http.sslVerify=false status` | Denied (matches `AGENTS.md:38`) |
| `git grep include.path src/` / `PAGER="less -R" git diff` / `sed 's/[a/b]/echo/g' f.txt` | Allowed |

## Verify Commands
```bash
node test/g4-bash-guard.test.mjs && node test/g3-residuals.test.mjs && node test/h-residuals.test.mjs
npm test
```

## Acceptance Criteria
- [ ] All 6 verified bypasses (`sed -- --sandbox`, `git --attr-source`/`--config-env`, `echo "$( (br close b1) )"`, `echo "$(rm -rf .beads)"`, `rm -rf $'\x2ebeads'`, `echo '...' | node`) are denied.
- [ ] `git -c http.sslVerify=false status` is denied (matching `AGENTS.md:38`).
- [ ] `git grep include.path src/`, `PAGER="less -R" git diff`, `sed 's/[a/b]/echo/g' f.txt`, and `cat .beads/issues.jsonl > /dev/null && python3 << 'EOF' ...` are allowed.
- [ ] `node test/g4-bash-guard.test.mjs` and `npm test` pass.

Risk: R3
Disposition: Engineer
