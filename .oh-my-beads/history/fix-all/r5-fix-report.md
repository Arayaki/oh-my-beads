# R5 fix pass 3 (PR #5)

Worktree `/home/nhatsang/Working/Code/OhMyBeads-fa-int`, branch `feat/fix-all`, from `0487270`. PR: https://github.com/Arayaki/oh-my-beads/pull/5 (non-draft, open, not merged; read live with `gh pr view`). Code and docs head `75cf7d5d978376eaffa76b1fbadc4684d5eda317`; this report is committed after it, so the PR head moves by one commit. Input: `r4-verify.md` (P1=1, P2=1, P3=4). Commits as Arayaki, no `Co-authored-by`, files staged by name, no force. Not touched: `/tmp/omb-e2e4-*`, `~/.claude`, `~/.beads`, `~/.oh-my-beads`, ports 8765/43128/43129 (scratch HOME, `OMB_HOME`, `BEADS_DIR` under the repo's `.test-workspace` and `/tmp`).

## 1. Items, and the test that fails on `0487270`

Fail-before = the new test files copied into a detached worktree of `0487270` (removed): `f-fence` 6 of 39 fail there, `r3-fix` 1 of 12 (the rest pin earlier rounds or are controls).

| Item | Result | Where | Tests that fail on `0487270` |
|------|--------|-------|------------------------------|
| P1-1 a POSIX ACL or xattr hides the state like chmod; the next Peer `br close` runs unfenced (the class) | fixed in two parts | **(a) fail closed:** `scripts/pre-tool-enforcer.mjs` `unreadableState(data)` runs before any gate for every call that has an `agent_id`, every tool (Bash, Write, Edit, Read, MCP, Monitor), unless it is a Supervisor run. It refuses with `FENCE: <path> cannot be read ...` when an existing `OMB_HOME`, `config.json`, project state dir, `session.json`, `sessions/`, session dir, its `session.json`, `reviews/` or `hook-health.json` fails `access` with EACCES/EPERM. ENOENT is still "no session". The main thread gets a `STATE:` warning line and no deny. A hook bug (an exception in the check, for example a non-string `cwd`) is not a permission problem: it falls to the existing hook-error path. **(b) the syscall:** `scripts/beads-fence.py` seccomp list adds `setxattr lsetxattr fsetxattr removexattr lremovexattr fremovexattr` (x86-64 188-190, 197-199; arm64 5-7, 14-16), `setxattrat` 463, `removexattrat` 466, `io_uring_setup` 425 | `hook state (r4-verify P1-1): an unreadable session.json, projects dir, sessions dir or hook-health.json refuses every tool ...` (4 paths x 6 tools: Bash, Write, Edit, Read, `done`, Monitor, plus Master warned not denied, plus a missing session is not refused), `fence (r4-verify P1-1, the 3-step repro): ...` (real Landlock, real `br`: 4 targets x 6 routes + io_uring) |
| P2-1 `sed --expr=e`, `sed -f s.sed` | fixed | `scripts/bash-beads.mjs` sed parser: any prefix of `--expression` is `--expression` (`=value` or next word); `-f`, `--file` and any prefix of `file`, attached or next word, push `exec-doubt` (denied for a Peer) | `P2-1 (r4-verify): sed --e... ...` in `test/r3-fix.test.mjs` |
| P3-1 `env -S'rm x'`, `--split-string='rm x'` | fixed | `scripts/perm-rules.mjs`: `-[A-Za-z]*S<text>` and `--split-string=<text>` are the command line | 5 new rows in `perm-rules (r3-verify P1-2): ...`, and the 41+5 rows through the hook as deny and ask |
| P3-2 5 MB command near the hook's 5 s | fixed | a subagent's shell command over 1,000,000 characters is refused (`SIZE:`) before it is tokenised; `ask` when the user has any Bash rule (`hasBashRules`); Master is not capped | `size cap (r4-verify P3-2): ...` |
| P3-3 `OMB_HOME` is a regular file | fixed | `statSync(root).isDirectory()` first; the reason says "exists but is not a directory"; a dangling `OMB_HOME` is no state | `hook state: OMB_HOME that is a regular file says so ...` |
| P3-4 test rows vacuous | fixed | `blind()` ends with `export c`, so python and node rows read the path; setfacl, setfattr, python `setxattr`/`removexattr` rows added; rows the hook denies are run straight through the fence | the same 3-step test |
| Docs | done | `AGENTS.md` fence paragraph (the class, the three layers, the xattr and ACL cost next to the chmod cost), worker docs (3 files), `closed.md` section 11 and row 17, `.claude/CLAUDE.md`, counts from the merged run | |

## 2. Nearby inputs tried

**Item 1, real Landlock, hook rewrite then execution, scratch HOME, real `br`, real bead.** 72 rows (4 targets: `session.json`, `config.json`, the project state dir, `OMB_HOME`; 18 routes each, hook-denied spellings run straight through the fence): `setfacl -m u::---`, `-m u:<me>:---`, `-m m::---`, `-b`, `-R -m`, `chacl`, `setfattr -n user.x`, `setfattr -n system.posix_acl_access`, `attr -s`, python `os.setxattr` with an ACL blob, `os.removexattr`, `os.lsetxattr`, `os.setxattr` on an fd, raw `syscall(188)` and `syscall(463)` (setxattrat), `rsync -aX`, `cp -a`, `tar --xattrs` (read side), plus `io_uring_setup` and a node `writeFileSync` (works). Every setter fails with EPERM or changes nothing (ctypes rows exit 0 because the return value is ignored; the readability and mode snapshot proves no change: `644r,755r,644r,755r` before and after, `r` = readable). `setfacl -b` exits 0: there was no ACL to remove. After the sweep the next close call was wrapped and the bead stayed `open`. Ordinary rows in the same fence exit 0: `echo ok > src/ok.txt`, `br list`, `git status`, `mkdir -p`/`rm -r`, `ls -l`, `python3 -c`, `node -e`, `touch`/`rm`. Cost seen: `cp -a` exits 1 ("preserving permissions ... Operation not permitted"; the copy is made), `rsync -aX` exits 23.
Hook level: unreadable (chmod 000 from outside) `session.json`, project dir (mode 600), `sessions/`, `hook-health.json`: every tool of a Worker refused with the path; Master: no deny, `STATE:` warning; missing `session.json`: no refusal, ordinary `Write` allowed; `config.json` 000 and `OMB_HOME` 000: refused, as before; existing 729-test suite unchanged except the one new case below.

**Item 2 (`sed`).** Denied: `| sed --expr=e`, `-n --expr=e`, `--e=e`, `--ex=e`, `--exp e`, `--expression=e`, `--e 'e echo hi'`, `--expr='1e echo hi'`, `-f s.sed`, `--file=s.sed`, `--f=s.sed`, `--fi s.sed`, `--fil=s.sed`, `-nf s.sed`, `-f s.sed -n`, `-fs.sed`, `sudo sed -f`, `-n -e p -f s.sed`. Allowed: `--quiet p`, `--regexp-extended`, `--in-place`, `--follow-symlinks -i`, `-n --expression=p`, `--e=p`, `--expr 's/a/b/g'`, `--null-data`, `--silent`, `--separate`, `--posix`, `--debug`, `sed -n p`, `sed -i 's/a/b/' f`, `--sandbox -f s.sed`. Hook: Worker denied (`refused on doubt`), Master not. The rest of the earlier tables (49 allow rows, 45 deny rows) still pass.

**Item 3.** `env -S'rm x'`, `--split-string='rm x'`, `-iS'rm x'`, `-u X -S'rm x'`, `FOO=1 -S"rm x"`: match `rm *`; deny and ask at hook level. A 1,000,100-character `echo`, as `Bash` and `Monitor`: `SIZE:`; with a user deny rule: `ask` with `SIZE:`; 900,000 characters: not capped; Master not capped. `OMB_HOME` a file: "not a directory" with the path; `OMB_HOME` a dangling symlink: no refusal.

## 3. A mistake caught on the way

My first full run had one failure: `done gate: a hook error allows (non-string cwd)` (`test/guard.test.mjs`). The new check threw on `cwd: 12345` and the hook then denied. Fixed: the check is wrapped, an exception is not a refusal. I also started a second test file while a background `npm test` loop was running (shared `.test-workspace`, 13 spurious failures) and stopped the loop; the three counted runs below are clean and sequential, after the last code edit.

## 4. Checks

| Check | Result |
|-------|--------|
| `npm test` x3 in a row | **734/734, 734/734, 734/734** (101.9 s, 104.2 s, 103.1 s), `SKIPPED: 0`. Files: docs 12, e-enforcer 11, e2e-fix 28, f-fence 39, g3-residuals 22, g4-bash-guard 32, guard 133, h-residuals 22, r2-int 7, r3-fix 12, run-tests 388, supervisor 28. Before this pass 729 |
| `claude-ocp plugin validate --strict .` | `Validation passed` |
| Mr.Fast files vs `508b534` | 0 bytes |
| Secret scan of `git diff 0487270` (481 lines; AWS, GitHub, `sk-`, Slack, PEM, JWT, npm, Google, Bearer, `key|secret|token|password = value`) | no hit; no address added |
| PR | non-draft, open; body updated |

## 5. Contract changes, limits, not checked

- A fenced shell cannot set extended attributes or ACLs: `cp -a`, `tar --xattrs` (extract), `rsync -X`, `setfacl`, `setfattr` fail. `io_uring_setup` returns EPERM (libuv falls back; `node -e` runs). Landlock backend only; bwrap `--ro-bind` refuses those writes itself (not run for real here).
- A subagent's call, of any tool, is refused in any project while the OMB state it would read exists and cannot be read; the main thread gets a warning only, so a Master whose state was made unreadable does not get its close-bypass deny (it gets the `STATE:` line).
- `sed -f` and any `sed` with `e` are denied for a Peer; `sed -ifoo` style attached suffixes that contain an `f` are over-denied (rare).
- A Peer command over 1,000,000 characters is refused (ask when the user has a Bash rule): write data with the Write tool.
- Not checked: a live Claude Code run; ACLs on the real home filesystem (I may not touch it; the sweep ran on the repo's filesystem and `/tmp`); a state path made unreadable by something other than mode bits or ACLs (a path component that is a file gives ENOTDIR, which is treated as missing); bwrap; macOS and Windows; kernel older than the host's (7.2.x) for the new syscall numbers 463 and 466 (an unknown syscall number on an older kernel is ENOSYS either way).
