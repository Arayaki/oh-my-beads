# Lane G3 report: guard residuals of PR #3

Branch `feat/res-g3` (worktree `/home/nhatsang/Working/Code/OhMyBeads-res-g3`), base `aaa6357`, pushed head `4b97922b879e7ea53a09559dec3ff3600b3d8000`.
Commits (author Arayaki, no trailer):
- `91de712` items 1-8 (code + tests)
- `4bd419f` two holes the break test found (git alias case, group read word)
- `4b97922` single-pass git alias scan (hook speed)

Files touched: `scripts/bash-beads.mjs`, `scripts/pre-tool-enforcer.mjs` (not the `stateBridgeWrite` branch), `test/guard.test.mjs` (a comment above the FU-G #19 tests only, outside lines 1137-1262), new `test/g3-residuals.test.mjs` (12 tests).

## 1. Items

All tests are in `test/g3-residuals.test.mjs`. "Fails on aaa6357" was run by copying that file into a detached worktree of `aaa6357` (`/tmp/g3-old`): 9 of 12 fail, 3 pass on purpose (listed below).

| ID | Result | Commit | Test name (prefix) | Fails on aaa6357 | Note |
|----|--------|--------|--------------------|------------------|------|
| F1 | fixed | `91de712` | `F1: env -S splits on a real LF, VT, FF or CR ...` | yes (`env -S 'br<LF>close b1'` allowed) | `envSplitLine`: `[\n\v\f\r]` becomes a blank after the `\_` step. `env -S 'A=1<LF>br list'` stays allowed |
| F2 | fixed | `91de712` | ``F2: `crontab -- file` reads the file after `--` `` | yes | for crontab `--` takes the next word as the file (at keeps `break`) |
| PR3V-06 (`< f` form) | fixed | `91de712` | `PR3V-06: a job read from stdin with `< file` ...` | yes | new `stdinSplit`: `at now < f`, `<f`, `0<f`, `crontab -`, `crontab <`, `batch <`. Also `sh <f` (attached form) which was not read before |
| PR3V-06 (rest) | closed | n/a | n/a | n/a | `cat f \| at now`, `at -f $PWD/f now`, a path with a space, `at now < $PWD/f`: same text without at/crontab (`bash $PWD/evil.sh`) also passes on aaa6357. Class of closed #14 |
| PR3-04 | fixed | `91de712`, `4bd419f` | `PR3-04: a git alias that runs a bead write is denied ...` | yes | `-c alias.x=!..`, `-calias.x=`, `config [--global/--add] alias.x '!..'`, `NAME='!..' git --config-env=alias.x=NAME x`, section name any case (`ALIAS.x`, found by the break test). Plain `git commit`, `git -c user.name=x commit`, `git config alias.co checkout`, `!echo` and `!br list` stay allowed |
| PR3-05 | fixed | `91de712`, `4bd419f` | three `PR3-05:` tests | yes | Confirmed read-only first (see 2.). `vcs-status` is in the read list; `gate` is a group so `gate list/show` read, `gate report`, `gate`, `audit` denied. Master: `br close --help` / `-h` allowed |
| PR3-05 extra bug | fixed | `91de712`, `4bd419f` | `PR3-05: for a Peer a help word that is an option value ...` | yes | Found while checking: `br close b1 --reason -h` really closes b1 in br 0.7.6 (value `-h`), and the Peer help rule allowed it on aaa6357. Help now counts only when no option precedes it (`isHelpCall`). Also `br gate --actor list report ...` (the `--actor` value read as the sub-subcommand; same hole for `dep`, `label`, `coordination`): `secondWord()` skips values of `--db/--actor/--lock-timeout` and a group read needs only known no-value flags before it |
| PR3-06 | fixed | `91de712` | `PR3-06: a Peer file tool is denied on a path that resolves through a symlink ...` | yes | `realResolve` (realpath of the deepest existing ancestor, plus a hand-followed dangling link, 40 hops) and `insideReal` (lexical or real). Used for the `.beads` check and the STATE-OWNER check. Real symlinks in the test: direct, chain, dangling, state root, cwd that is itself a symlink. Bash guard stays lexical: **closed** (`echo x > lnk/issues.jsonl` still passes; a Peer cannot make the link because `ln` with `.beads` is denied) |
| PR3-07 | closed | `91de712` | `PR3-07: hook-level pins for #18/#19 ...` | no (code was right; no fail-before possible) | Comment above the two FU-G #19 tests in `guard.test.mjs`, two hook-level pins in the new file. The `#9 isSupervisorChild` wording lives in `test/supervisor.test.mjs` (not mine): comment-only patch in `g3-other-files.patch` |
| B1 warn | fixed | `91de712` | `B1: a switched-off live Mr.Beads session warns ...` | yes (no warning on aaa6357) | `OMB-STATE` warning (additionalContext) when session.json exists, mode `mr.beads`, phase not terminal, `active === false`, reason not a cancel, and the call is a bead write (Bash non-read call, or a Master-only MCP tool). Never a deny |
| B1 negatives | pin | `91de712` | `B1: no session file, a Mr.Fast session, a cancelled or finished ...` | no (must pass on both) | 8 cases: no file, Mr.Fast active/inactive, cancelled by phase, cancelled by reason, complete, no phase, unknown mode: no warning, no deny |
| F3 | closed | n/a | n/a | n/a | Check gap: no real `at`/`crontab` binary usable on this machine (lockfile, PAM). Not a plugin defect. Expected results come from the `at(1)`/`crontab(1)` option rules |
| Peer Monitor in `disallowedTools` | closed | n/a | `Monitor: ... is denied for a Worker and a verifier` | no (pin; enforcer already treats Monitor like Bash) | No agent file edited. Adding it to frontmatter would also stop a Worker from watching a test run |

## 2. PR3-05 read-only check (br 0.7.6, scratch `/tmp/g3-br/w`, `--db` pinned, HOME and BEADS_DIR under /tmp)

`br vcs-status`, `br vcs-status --runtime-files`, `br gate list <id>`: before and after, sha256 of `beads.db`, `issues.jsonl`, `issues.history.jsonl`, `config.yaml`, `metadata.json`, `last-touched`, mtimes, `.br_history` count, file count in `.beads`, `git status` lines: all identical. `br gate` in 0.7.6 has only `report` and `list` (no `show`; allowing `gate show` only makes br print an error). `~/.beads` not touched (no such dir under the scratch HOME).

## 3. Nearby spellings tried (parse level, old -> new; Peer)

Run with `/tmp/g3-probe/probe.mjs` against `/tmp/g3-old` (aaa6357) and the head. Plus the hook tests above (about 250 rows).

| Rule | Denied now (allowed before) | Still allowed, on purpose |
|------|-----------------------------|---------------------------|
| F1 | LF, VT, FF, CR, LF LF, CR LF; single/double quotes, `--split-string=`, `-S'..'`, `-iS`, `sudo`/`nohup`/`/usr/bin/env` prefix, `sh -c "env -S '..'"`, `\_` mixed with LF, `sh<LF>evil.sh` | `env -S 'A=1<LF>br list'`, `env -S 'br\nclose b1'` and `\t` as backslash text (real env does not split on them), unquoted `env -S br<LF>close b1` (the shell splits it into two commands) |
| F2 | `crontab -- f`, `-u me -- f`, `nohup`/`sudo`/`sudo -u root`/`timeout`/`env FOO=1`/`/usr/bin/crontab`, `-- ./f`, `-- "f"`, `-- -weird.cron`, `-- < f` | `crontab -- safe.cron`, `crontab -l`, `crontab -e`, `at -- now`, `crontab -- $PWD/f`, a path with a space (closed class) |
| PR3V-06 | `at now < f`, `<f`, `<./f`, `< "f"`, `0<f`, `at -q a now < f`, `batch < f`, `crontab - < f`, `crontab <f`, `crontab -u me - < f`, `sudo at now < f`, `nohup crontab - < f`, `sh <f`, `bash <f`, two redirects (last wins) | the closed tail (above), `at now <<< 'echo hi'` |
| PR3-04 | `git -c`, `-c "alias.x=!.."`, `-calias.x=`, `config`, `--global`, `--local --add`, `&& git x`, `sudo`/`env`/`nohup /usr/bin/git`, `-C /tmp -c`, `GIT_CONFIG_VALUE_0=!..`, `FOO='!..' git --config-env=alias.x=FOO x`, `!sh evil.sh`, `!f() { br close b1; }; f`, `ALIAS.x`, `Alias.X`, Master too (CLOSE-BYPASS) | `git commit`, `git -c user.name=x commit -m 'br close b1'`, `git config alias.co checkout`, `git config --get alias.x`, `!echo hi`, `!br list`. Not done: `core.pager`, `core.editor`, `credential.helper`, `GIT_PAGER` (same class: a config key that runs a string; the brief names aliases only) |
| PR3-05 | `br close b1 --reason -h`, `--reason --help`, `-r -h`, `create x -d -h`, `br gate --actor list report ..`, `--db list report`, `--actor show/status report`, `dep/label --actor list add`, `coordination --actor status reclaim`, `gate report`, `gate`, `audit`, `vcs-status; br close b1` | `br vcs-status [--runtime-files]`, `br --json vcs-status`, `/usr/bin/br gate list x`, `br gate --json list x`, `br gate --actor me list x`, `br close --help`, `br close b1 --help`, `br dep --json tree b1` |
| PR3-06 | Write/Edit/MultiEdit/NotebookEdit through `lnk/x`, `lnk/new`, `lnk/deep/new/x`, chain of links, `./lnk/../lnk/x`, dangling link into `.beads`, absolute path, cwd under a symlink (real name, relative, link in tree); STATE-OWNER through a link, also for Master | `src/a.txt`, `ok/a.txt` (link to src), new dirs, `.beadsx/a`, Master writes to `.beads` |

## 4. Fresh subagent break test (only the diff + a harness)

Subagent `ae042c9868b02914` got `/tmp/g3-break/diff.patch` and `peer.mjs` (real hook, active mr.beads session, Peer = Worker), told what is out of scope (#14 class). 8 breaks, found and fixed in `4bd419f`, all re-run denied:
- 4 x git alias section name case: `git -c ALIAS.x='!br close b1' x`, `git config ALIAS.x/Alias.X/--global ALIAS.x '!br close b1'`.
- 4 x group read word: `br gate --actor list report ...`, `--db list`, `--actor show`, `--actor status`. Same root cause was open before for `dep`, `label`, `coordination` (`--actor <read word> <write word>`); fixed with the same change.

Held: F1, F2, PR3V-06, PR3-06 (up to a 45-link chain). Ruled out of scope by the subagent with a reason: `env -S 'br\<VT>close b1'` (real env 9.7 errors), `crontab -- -- f` (real crontab errors), `f=job.sh; sh < $f` (variable path).

## 5. Hook speed (5 MB command through `pre-tool-enforcer.mjs`, active session, Peer, 7 runs, ms; `/tmp/g3-probe/perf.mjs`)

| Shape | aaa6357 (typical) | head (typical) |
|-------|------------------|----------------|
| one 5 MB quoted word | 75-95 | 70-100 |
| 5 MB of words after `nohup` | 1080-1340 | 950-1040 |
| 5 MB of segments | 1720-2160 | 1440-1610 |
| 5 MB git words (`git commit -m x ab ab ...`) | 440-460 | 450-560 (about +40 ms, +8%) |
| 5 MB git `FOO=bar` words | 360-400 | 370-410 |
| 5 MB at/crontab words | 970-1370 | 1040-1190 |
| 5 MB `<f` redirects after `sh` | 2470-2870 | 2740-2940 |

Only the git shape is slower, by one pass over 1.7 M tokens (about 25 ns a token). All other shapes are within noise. Parse stays linear (the PR3V-05 test passes).

## 6. Checks

- `npm test` at head `4b97922`, 3 runs: 597/597, 597/597, 597/597 (6 files: docs 8, e2e-fix 28, g3-residuals 12, guard 133, run-tests 388, supervisor 28), 102.7 s / 103.6 s / 101.8 s. Before the last two small commits: 3 more runs 597/597.
- Baseline on aaa6357 was 585 tests; +12 is the new file.
- `claude-ocp plugin validate --strict .`: Validation passed (on `91de712` and again at `4b97922`).
- No assert in a file I do not own went red, so nothing needed a patch to stay green. `g3-other-files.patch` holds one comment-only hunk for `test/supervisor.test.mjs` (the #9 wording). `npm test` is the same with and without it (597/597); `git apply --check` passes on the head.

## 7. Patch file

`/home/nhatsang/Working/Code/OhMyBeads/.oh-my-beads/history/residuals/g3-other-files.patch` (comment only, for the integrator).

## 8. Not done / not checked

- Bash guard stays lexical for symlinks (closed, above). Git config keys other than `alias.*` that run a command (closed with #14).
- `NAME=!x` words are read as a command only when `git` is a word of the segment; the loose spelling `git` built at run time is the #14 class.
- No real `at`, `crontab`, `git` alias run against the guard on this machine except as noted by the subagent (it ran real git for the case check). Nothing live in Claude Code (Monitor, hook run).
- `docs`, `AGENTS.md` and `closed.md` rows for the integrator: new test count 597 (12 in `test/g3-residuals.test.mjs`), PR3V-06 tail, F3, Monitor, PR3-07 as closed.
- Risk: the stricter help rule and the stricter group read word can deny a harmless Peer command that put an unknown option before the read word (`br dep --format x tree`). Deny on doubt.
