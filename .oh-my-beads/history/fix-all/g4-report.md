# Lane G4 report: Bash guard, structural rules (N1-N7, git config keys)

Branch `feat/fa-g4` (worktree `/home/nhatsang/Working/Code/OhMyBeads-fa-g4`), base `508b534`, pushed head `ceb16ef4af92e4049028f8c81aa4c633552a66c7`. No PR opened.
Commits (author Arayaki, no trailer):
- `c7ffdd7` test first: `test/g4-bash-guard.test.mjs` (data only, no code change)
- `8ac4297` the fix in `scripts/bash-beads.mjs`, plus one assert in `test/g3-residuals.test.mjs:152`
- `ceb16ef` speed: redirect operands are not scanned as command text

Files touched: `scripts/bash-beads.mjs`, new `test/g4-bash-guard.test.mjs` (32 tests), `test/g3-residuals.test.mjs` (one word of one assert, line 152). `test/guard.test.mjs` is not edited (133/133 pass unchanged). Mr.Fast diff: 0 bytes. AGENTS.md, README.md, `.claude/CLAUDE.md`, `closed.md` untouched.

"Fails on 508b534" = the same test file copied into a detached worktree of `508b534` and run (`/tmp/g4gen/baseline2.txt`): 29 of 32 tests fail there, 3 pass on purpose (Check 1 pins, stdin-allowed pins, speed). On the head: 32/32.

## 1. Rules (one per class, for a Peer; Master is not affected: it is only denied for its own `MASTER_BASH_DENY_SUBS`)

| Class | Rule | Where |
|-------|------|-------|
| git config keys | Every key set for git is a doubt (deny) unless on the allowlist: `user.name`, `user.email`, `color.*`, `core.quotepath/autocrlf/safecrlf/filemode/ignorecase`, `advice.*`, `init.defaultBranch`, `pull.rebase`, `push.default` (the last six are my additions: yes/no or name keys, no value of them names a program or file). Same rule for `-c k=v` (also `-ck=v`), `git config` writes (found by position: global options skipped, `--file`/`--comment` values skipped, `set`/`--add`/`--replace-all`/two words, no read action), `--config-env=k=VAR`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_KEY_<n>`. Three narrow exceptions: `alias.<n>` with a plain value; the program-name keys (`core.pager`, `core.editor`, `core.askpass`, `sequence.editor`, `credential.helper`) and env words (`GIT_PAGER`, `GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`, `GIT_ASKPASS`, `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_EXTERNAL_DIFF`, `GIT_PROXY_COMMAND`, `PAGER`, `EDITOR`, `VISUAL`, `SSH_ASKPASS`) when the value is one bare non-runner program name or empty (`less`, `vim`, `:`); `/dev/null` or empty for `GIT_CONFIG_GLOBAL/SYSTEM/HOME/XDG_CONFIG_HOME` | `cfgBad`, `envWordBad`, `configWrite`, `gitSubcommand`, `gitAliasCommands` |
| N3 | `GIT_CONFIG_PARAMETERS` is read entry by entry with a sticky regex (`'k'='v'`, old `'k=v'`, `'\''` inside a value). No key length bound, linear. Text that does not parse, or more than 256 entries, is a doubt | `gitParams`, `PARAM_ENTRY_RE` |
| N1, N2 | An alias value that starts with `!` is denied unless it is a known read command: the last command's head is in a short list (`echo`, `cat`, `gitk`, `git` ...), or `br <read verb>`, or a shell/interpreter with a script file or `-c` text. Any `"$@"`, `$@`, `$*`, `$1..` in the alias is a doubt. No runner names are probed any more | `aliasUnsafe`, `SAFE_ALIAS_HEADS` |
| N4 | The stdin file is cut at the first `>` (`bash<f>/dev/null`). A short segment that only redirects stdin (`{ sh; } <f`, `(bash)<f`, `fi <f`, `done<f`) gives its file to a bare shell (no script, no `-c`) or `at`/`batch`/`crontab` elsewhere in the command: that file is scanned like `sh < f`. I scan the file instead of denying on any `<`, because the ordinary table needs `bash script.sh<in.txt`, `bash<<<'echo hi'`, `exec <safe.sh; sh` allowed | `stdinSplit`, `scanSegment`, `beadCliCalls` |
| N5 | An env word counts in the command prefix: after assignments, `export`-like words, wrappers, and (once a wrapper was seen) everything up to git, so the value of `-u FOO`, `-C dir`, `-n 5` is skipped | lead walk in `gitAliasCommands` |
| N6 | The bare `include.path` / `includeIf.*.path` word is a key in any git segment (no `config` word needed). A read is: a read action before it and at most one word after, or no word after (`git config include.path`). Exempt when the previous word is `-m`, `--message`, `--grep`, `-S`, `-G`, `-e`, `--author`, `-F`, `--format`, `--pretty` | `keyIdx` logic |
| N7 | `ctx.envDoubt` only when the segment has git (direct doubt), only assigns/`export`s, or runs a shell word (`HOME=/tmp/x sh -c 'git x'`, pinned at `test/g3-residuals.test.mjs:210`) | `gitAliasCommands` |
| speed | `<file` words after a shell are redirect operands, not command text: skipped in the argument scan | `scanSegment` |

## 2. Item table (N1-N7, Check 2 rows, git keys)

Evidence column = rows denied/allowed wrongly on `508b534` for that test. Rows are in `test/g4-bash-guard.test.mjs`. "closed" = documented boundary, no code.

| Item | Result | Commit | Test (fails on 508b534) | Evidence |
|------|--------|--------|-------------------------|----------|
| N1 `!br --db /tmp/x`, `--actor`, `--lock-timeout`, config form | fixed | 8ac4297 | `G4 N1` | 6 of 7 rows allowed on 508b534, 0 now |
| N2 alias heads not in the sets (`fakeroot`, `strace`, `taskset`, `unshare`, `nsenter`, `chroot`, `gosu`, `tini`, `setpriv`, `pkexec`, `numactl`, `firejail`, `busybox`), `"$@"`, `$@`, `$1 $2 $3 #`, `f() { exec "$@"; }; f`, `command "$@"` | fixed | 8ac4297 | `G4 N2` | 22 of 22 allowed on 508b534, 0 now |
| N3 long key (150, 101, 5000 `a`) both formats, `'\''` in value, with other entries, after `export` | fixed | 8ac4297 | `G4 N3` | 8 of 8 allowed on 508b534, 0 now. Speed: key of 500 KB and 5 MB stay under 0.5 s |
| N4 `bash<f>/dev/null`, `bash<f>out`, `sh<f>out`, `{ sh; } <f`, `{ sh; }<f`, `(bash)<f`, `(sh)<f`, `if ..; fi <f`, `while ..; done<f`, `{ at now; } <f`, `{ crontab; } <f`, `< f` with space, `</dev/null<f` | fixed | 8ac4297 | `G4 N4` | 13 of 14 allowed on 508b534, 0 now (the 14th, `bash </dev/null<evil.sh`, was already denied: the last `<` file wins) |
| N5 `env -u FOO HOME=`, `env -C`, `-u A -u B XDG_CONFIG_HOME=`, `timeout 5 env HOME=`, `sudo -u nobody env HOME=`, `nice -n 5 env`, `env -u FOO GIT_CONFIG_GLOBAL=`, `GIT_CONFIG_SYSTEM`, `timeout 5 HOME=` | fixed | 8ac4297 | `G4 N5` | 9 of 9 allowed on 508b534, 0 now |
| N6 `git -c alias.c=config c include.path /tmp/gc`, `git c include.path ..`, `--add`, `includeif.*.path` | fixed | 8ac4297 | `G4 N6` | 4 of 4 allowed on 508b534, 0 now |
| N7 `HOME=/tmp/x npm test && git status` and 6 more | fixed (over-deny removed) | 8ac4297 | `G4 N7` | 7 of 7 denied on 508b534, 0 now. Pinned denies still denied: `HOME=/tmp/x; git x`, `HOME=/tmp/x sh -c 'git x'`, `export HOME=/tmp/h; npm test; git status`, `HOME=/tmp/x git status`, `HOME=/tmp/x git --version`, and 8 more |
| Check 1 (the 10 repros of r4-verify, 32 rows) | pinned, unchanged | n/a | `G4 data: ... Check 1` | passes on 508b534 and on the head |
| Check 2, all rows as one table (48 rows) | fixed | 8ac4297 | `G4 data: ... Check 2` | 36 of 48 allowed on 508b534, 0 now |
| Check 2 rows with a variable path: `at now<$PWD/evil.sh`, `at now < $PWD/evil.sh`, `at now<${PWD}/evil.sh`, `exec <$PWD/evil.sh; sh`, `exec < $PWD/evil.sh; sh` | closed by boundary | n/a | none (left out of the data, noted in the test) | a name built at run time, r5-verify "Seen, not counted" |
| `core.pager` | fixed | 8ac4297 | `G4 git key core.pager` | 18 of 18 spellings allowed on 508b534 (`-c`, quoted, `-C`, sudo/env prefix, `git config` x5 forms, `GIT_CONFIG_PARAMETERS` x3, `GIT_CONFIG_KEY_n` x2, `--config-env` x2), 0 now. The same 18 with the value `/tmp/evil` also denied |
| `core.editor`, `core.sshCommand`, `core.fsmonitor`, `credential.helper`, `diff.external` | fixed | 8ac4297 | one test each | 18 of 18 allowed on 508b534, 0 now |
| extra keys: `core.hooksPath`, `core.askpass`, `sequence.editor`, `gpg.program`, `diff.x.textconv`, `filter.x.clean`, `uploadpack.packObjectsHook`, `protocol.ext.allow` | fixed | 8ac4297 | one test each | 18 of 18 allowed on 508b534, 0 now |
| `include.path` through all 18 spellings | fixed | 8ac4297 | `G4 git key include.path` | 4 of 18 allowed on 508b534 (the `GIT_CONFIG_PARAMETERS` and `GIT_CONFIG_KEY_n` forms), 0 now |
| env words `GIT_PAGER`, `GIT_EDITOR`, `GIT_SSH_COMMAND`, `GIT_SSH`, `GIT_SEQUENCE_EDITOR`, `GIT_EXTERNAL_DIFF`, `GIT_ASKPASS`, `SSH_ASKPASS`, `GIT_PROXY_COMMAND`, `PAGER`, `EDITOR`, `VISUAL` with 4 values x 4 spellings (plain, `env`, `env -u`, `export;`), plus HOME/XDG/GIT_CONFIG_GLOBAL/SYSTEM | fixed | 8ac4297 | `G4 git env words ...` | 192 of 197 allowed on 508b534, 0 now. Inert values (`GIT_PAGER=cat`, `EDITOR=vim`, `GIT_EDITOR=:`, `GIT_CONFIG_GLOBAL=/dev/null`) stay allowed (13 rows) |
| keys not on the allowlist, harmless value (`http.sslVerify=false`, `core.hooksPath=hooks`, `safe.directory=*`, `http.proxy`, `include.x=y`, `core.fsmonitor=true`) | denied on purpose | 8ac4297 | `G4 a key that is not on the allowlist ...` | 6 of 6 allowed on 508b534, 0 now. This is the contract change of the allowlist rule |
| unsafe vs safe alias values (14 deny, 10 allow rows) | fixed | 8ac4297 | `G4 an alias value that starts with !` | 10 of 14 allowed on 508b534, 0 now |
| allowlisted git (50 rows: user/color/quotepath, `git commit -c HEAD~1`, `git log -c`, `git config alias.co checkout`, reads, `--unset`) | allowed | 8ac4297 | `G4 git keys on the allowlist ...` | on 508b534 1 of 50 denied (`git config include.path`), 0 now |
| hook wiring: 12 deny rows x Worker and Reviewer seat, 14 ordinary rows x Worker, Reviewer, Master | fixed | 8ac4297 | `G4 hook wiring` | fails on the first row on 508b534; passes now |
| `GIT_DIR`, `git -C`, `--git-dir`, `.git/config` / `~/.gitconfig` written by a program, `PATH`, `GIT_EXEC_PATH`, Bash-side lexical `.beads` symlink, `cat f \| sh`, a program the Peer writes and runs | closed by boundary | n/a | none | written in the block comment above `gitAliasCommands` and in Doc notes |

## 3. Ordinary-command table (r5-verify Check 3)

Rebuilt from `/tmp/r5v-probe/ord.mjs` (still there) into `ORDINARY` in the test: 154 distinct rows (the 157 of r5-verify have 3 repeated rows) plus the allowlist, stdin and hook rows of the other tests.
- Parse level, Peer (= Worker = Reviewer seat, same code path): 154 of 154 allowed. On 508b534: 153 allowed, 1 denied (`git config include.path`, the old bare-read over-deny that r5-verify noted; now allowed).
- One row left out on purpose: `HOME=/tmp/x git --version` is denied (r5-verify: "intended P2-4 rule"); it is in the N7 pinned-deny list.
- Hook level: 14 ordinary rows through the real hook for Worker, Reviewer seat and Master: all allowed. Master has no new deny path: the new doubt is a non-read bead call, which only a Peer is denied for.
- Contract changes to existing asserts: `test/g3-residuals.test.mjs:152` listed `git -c include.x=y log` as allowed; it is now `git -c user.name=x log` (an unknown key is denied by the allowlist rule). No other old assert changed. `test/guard.test.mjs` untouched.

## 4. Speed

Hook level, whole process, 3 runs each, host load 5-7 (g3-report measured at a quiet host: 2.7-2.9 s for the redirect shape). Old = 508b534, new = head. ms.

| 5 MB shape (g3-report s5) | old | new |
|---|---|---|
| one quoted word | 91-111 | 96-119 |
| words after `nohup` | 1083-1263 | 1134-1533 |
| segments | 1756-2267 | 1778-2352 |
| git words | 719-830 | 565-577 |
| git `FOO=bar` words | 506-516 | 435-450 |
| at/crontab words | 1420-1669 | 1303-1448 |
| `sh <f <f ...` redirects | 4074-4335 | 1209-1299 |

The redirect shape was the one over 3 s on this host; `ceb16ef` skips `<file` operands in the argument scan (1.7 M recursive scans before), 3.5-4.3 s to 1.2-1.3 s. Words after `nohup` and segments are the same code path as old; 4 more runs of both side by side (load 7) gave nohup 1201-1277 old vs 1134-1302 new and segments 1947-2267 old vs 1896-2185 new, so the difference is noise. All 5 MB shapes under 3 s on the head.

150-500 KB and larger shapes of r4/r5-verify, hook level, new / old ms: `env GIT_CONFIG_GLOBAL` x24000 (492 KB) 141 / 133; x16000 116 / 114; `GIT_CONFIG_PARAMETERS=!alias.` x20000 (117 KB) 74 / 73; `env HOME=` x60000 (469 KB) 142 / 123; `GIT_CONFIG_VALUE_0=!x` x40000 (859 KB) 262 / 283; alias args x30000 (850 KB) 318 / 269; alias `br -a` x150000 (439 KB) 116 / 109; `include.path` + 100000 words 101 / 89; `echo a<b` x100000 100 / 102; `exec <f;` x100000 (879 KB) 543 / 493; `sh < f;` x100000 (684 KB) 640 / 902; `'alias.a'='!x'` x60000 (879 KB) 191 / 319; `alias.a====` 391 KB 118 / 104. All well under 1 s. The in-process shapes of the new rules (500 KB key, `-c k=v` x40000, `GIT_CONFIG_KEY_n` x40000, 100000 `'`, 50000 `'\''`, `{ sh; } <f;` x30000, `-u A HOME=` x40000) are in `G4 speed` (each under 900 ms asserted; measured 0.1-0.5 s). In process at 5 MB the new shapes (`PARAMS` entries, long key, `'`, `'\''`, `-c` x N, `KEY_n` x N, `{ sh; } <f;`, `env -u A HOME=`) measured 0.17-0.85 s each; `/tmp/g4gen/cpu.mjs`.

## 5. Checks

- `npm test` on head `ceb16ef`: docs 9, e2e-fix 28, g3-residuals 22, g4-bash-guard 32, guard 133, h-residuals 22, run-tests 388, supervisor 28 = **662/662**, 105.3 s (630 before + 32 new). Also run once on `8ac4297`: 662/662.
- `claude-ocp plugin validate --strict .` in the worktree: Validation passed.
- Mr.Fast diff `508b534..ceb16ef` over `agents/executor.md agents/fast-scout.md skills/mr-fast skills/fast-scout`: 0 bytes.
- Own break probe of 108 rows (`/tmp/g4gen/probe.mjs`: 70 deny spellings including `-ck=v`, `--config-env k=V`, `env -S 'git -c ..'`, nested `sh -c`, `tmux new`, `git config --file`, `--`, `set --append`, wrappers `sudo/time/nohup/setsid/ionice/xargs/find -exec`, `'\!'` escape, group redirects with `>/dev/null`; 38 allow rows): on 508b534 51 mismatches, on the head 1, and that one is a wrong expectation of mine (`export GIT_PAGER='br close b1'` alone, with no git anywhere, runs nothing).
- Real git 2.55 (scratch `HOME`, `echo` payloads only) was used to see how `-c` is written to `GIT_CONFIG_PARAMETERS`: `'alias.y'=''\!'env ...'` (git escapes `!` as `'\!'`). The parser reads `'\''` only; any other form does not parse and is denied.
- No live Claude run, no real `br`, `at` or `crontab`. `~/.claude`, `~/.beads`, `~/.oh-my-beads`, ports 43128 and 8765 untouched. Detached worktree `/tmp/g4-old` (508b534) removed; the main checkout working tree untouched (only this file written there).

## 6. Doc notes (for the integrator; I edited none of these files)

1. Test count: 662 (was 630): +32 in `test/g4-bash-guard.test.mjs`. Update `AGENTS.md` (the `test/` listing and the total), `README.md`, `.claude/CLAUDE.md`. Take the final number from the merged run, not from this one (lane E adds tests).
2. `AGENTS.md` guard text and the header "shortcut" of `scripts/bash-beads.mjs` say the guard does not see "an alias or function". Keep, and add the git-config rule in one sentence: "for git a Peer may set only allowlisted keys (`user.name`, `user.email`, `color.*`, `core.quotepath` and a few yes/no keys); a key that names a program takes one bare program name; every `!` alias must end in a known read command".
3. `closed.md` s6: PR3-04 "Not done: `core.pager`, `core.editor`, `credential.helper`, `GIT_PAGER`" is now fixed by the allowlist rule (`8ac4297`, tests `G4 git key ...`). N1-N7 of r5-verify: fixed (N8 is lane E). `git config include.path` bare read: allowed now (was an old over-deny).
4. `closed.md` s8 / `AGENTS.md` boundary, one paragraph (the stop rule of plan-review s4): "The Bash guard is a blocklist for an honest model. Closed by boundary, not fixed: `GIT_DIR`, `git -C`, `--git-dir`, a `.git/config` or `~/.gitconfig` written by a file tool or by a program the Peer runs, `PATH`, `GIT_EXEC_PATH`, a name or path built at run time (`at now < $PWD/f`, `exec <$PWD/f; sh`), `cat f | sh`, the Bash-side lexical `.beads` symlink, and any program the Peer writes and then runs. Only an OS sandbox closes them."
5. Contract changes to list in the PR text: (a) `git -c <key>=` and `git config <key> <value>` for a key that is not allowlisted is denied for a Peer, also with a harmless value (`http.sslVerify`, `safe.directory`, `core.hooksPath`); (b) an alias value starting with `!` is denied unless it ends in a known read command (`!npm test`, `!make`, a shell function, anything with `"$@"` or `$1` now deny); (c) `EDITOR`, `PAGER`, `GIT_PAGER` ... with a value that is not one bare program name are denied before git (`EDITOR='code -w' git commit`); (d) `git commit -m include.path` and `git log --grep include.path` stay allowed (exempt words), other bare `include.path` words in a git command are a doubt; (e) `HOME=x sh -c 'git y'` and `HOME=x bash script.sh; git y` stay denied (shell word in the segment), `HOME=x npm test && git status` is allowed.
6. One assert changed outside my new file: `test/g3-residuals.test.mjs:152` (`git -c include.x=y log` to `git -c user.name=x log`). Lane E must not touch that line.

## 7. Not done / not checked

- A reviewer break pass (plan-review s4 rule 3 is the integrator's R3). My own 108-row probe found nothing open, but it is my own probe.
- Real `git` was not run against the new deny rows except to read the `GIT_CONFIG_PARAMETERS` format; the other rows are command-text rules.
- The allowlist adds six yes/no keys beyond the lead's four (`core.autocrlf`, `core.safecrlf`, `core.filemode`, `core.ignorecase`, `advice.*`, `init.defaultBranch`, `pull.rebase`, `push.default`). If you want exactly the four, delete them from `CFG_KEY_OK_RE`; 5 rows of `G4 git keys on the allowlist` then need to move to the deny side.
- Risk: the deny-on-doubt rule over-denies some ordinary Peer git commands (`git -c http.sslVerify=false ...`, `!npm test` aliases, `EDITOR='code -w'`). Workaround for the Peer: ask Master. Hook fail-open at 5 s (r4-verify #16a) is unchanged.
