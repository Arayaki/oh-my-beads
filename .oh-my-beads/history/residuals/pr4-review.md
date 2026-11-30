FINDINGS
Counts: P1=0 P2=3 P3=3

# PR #4 review (R3, fresh), head 7ed6c25, base aaa6357

Role: REVIEWER, report only. Nothing edited, committed, pushed or commented. Worktrees `/tmp/pr4` (head) and `/tmp/pr4old` (aaa6357 plus the head's test files), both removed at the end. `OMB_HOME` under `/tmp`. Real `br` 0.7.6 only with `--db`/`BEADS_DIR` in `/tmp/rev/proj` (outside `$HOME`). Hook runs are simulated hook input (the test harness `pre()` and direct `node scripts/*.mjs`), not a live Claude Code run. Attempt scripts: `/tmp/rev/*.mjs` (scratch).

Verdict: no P1. Every closed.md section 6 test exists, fails on aaa6357 where claimed, and passes on the head. The Peer guard has three residual bypasses that are one step away from forms the PR names (P2), and three small P3s.

## 1. Fixed rows: does the named test prove the claim

I copied `test/g3-residuals.test.mjs`, `test/h-residuals.test.mjs` (and guard/supervisor/docs tests) onto the aaa6357 scripts and ran the two new files.

| Row | Test | aaa6357 | head | Proves the claim? |
|-----|------|---------|------|-------------------|
| F1 | `F1: env -S splits on a real LF, VT, FF or CR ...` | FAIL | PASS | Yes for a real LF/VT/FF/CR byte. Not for `$'..\n..'` (finding P2-1). |
| F2 | ``F2: `crontab -- file` ...`` | FAIL | PASS | Yes. Real `crontab -- /tmp/x` on this host opens the file after `--` ("No such file or directory"), so the expected result matches the real binary. |
| PR3V-06 | `PR3V-06: a job read from stdin with `< file` ...` | FAIL | PASS | Yes for `< f`, `<f`, `0<f`. Not for `<> f` (P2-2). |
| PR3-04 | `PR3-04: a git alias ...` | FAIL | PASS | Yes for the forms it lists. Not for config-file, `GIT_CONFIG_PARAMETERS`, exported variable (P2-3). |
| PR3-05 (x2 tests + help-value test) | three tests | FAIL | PASS | Yes. I re-ran real br 0.7.6: `vcs-status` and `gate list <id>` leave db, wal and JSONL sha256 and mtimes unchanged; `br close b1 --reason -h` really closes b1 ("Closed rv-96s: t1 (-h)"). |
| PR3-06 | `PR3-06: a Peer file tool ...` | FAIL | PASS | Yes (my own table in section 3 agrees). |
| B1 | `B1: a switched-off live Mr.Beads session warns ...` | FAIL | PASS | Yes. The no-warning pin passes on both, as stated. |
| BUG-2 | 3 tests | FAIL x3 | PASS | Yes. The "cancel, setup, doctor, update" pin passes on both, as stated. |
| BUG-3 | 3 tests | FAIL x3 | PASS | Yes. |
| BUG-4 | 5 tests | FAIL x5 (the `[ROUND-REVIEW]` clears-warning test passes on both: a pin) | PASS | Yes. |
| BUG-5 | 4 tests | FAIL x4 | PASS | Yes. |
| PR3-03 | pointer test + docs test | FAIL | PASS | Yes. `${CLAUDE_SKILL_DIR}` is documented for skill content ([skills docs, string substitutions](https://code.claude.com/docs/en/skills.md)); live use by the model not checked (stated by the PR too). |
| doctor Step B1 | one test | FAIL | PASS | Yes. |

Counts: G3 9 of 12 fail on aaa6357 (matches the claim). H: 17 of 19 fail (closed.md says "16 of 18", see P3-2). No row has a test that does not prove its claim.

## 2. Closed rows: is the reason true

| Row | Reason | Result |
|-----|--------|--------|
| F3 | no usable `at`/`crontab` here | True. `/usr/bin/at` exists but fails on `Cannot open lockfile /var/spool/at/.SEQ: Permission denied`; `crontab` says "not allowed ... because of pam configuration". I did not install a job. |
| PR3V-06 rest (`cat f \| at now`, `at -f $PWD/f now`, `at now < $PWD/f`, spaced path) | same text without at/crontab passes on aaa6357 | True: `bash $PWD/evil.sh`, `bash "my evil.sh"`, `cat evil.sh \| sh` allow on aaa6357 and head. Class of closed #14. |
| PR3-07 | code was right, comments + pins | True: comments at the FU-G #19 tests in `test/guard.test.mjs`, `test/supervisor.test.mjs`. The two pins pass on aaa6357 as stated. |
| Peer Monitor | enforcer treats Monitor like Bash | True. `Monitor {command:"br close b1"}` is denied for worker, verifier; Master denied by CLOSE-BYPASS; a Monitor `ws` input and `tail -f log` are allowed. |
| statusline `readSession` | display only | True. Only `scripts/statusline.mjs` reads it; no hook imports it. |
| B1 unknown mode | warning, not deny | True: `scripts/pre-tool-enforcer.mjs:296-316`, no deny path for `active:false`. |
| PR3-06 Bash guard stays lexical | a Peer cannot make the link | True for the named shapes: `ln -s .beads lnk`, `ln -sf ../.beads x`, `ln -s $PWD/.b* lnk`, `ln -s .b?ads lnk` are all denied. `ln -s . dot` is allowed, but a Write through `dot/.beads/x` is then denied by `realResolve` (checked). `cp -rs .beads lnk` is allowed (symlink farm of copies, not a link to `.beads`; a Write to `lnk/x` goes into the new directory). |

## 3. Bypass attempts as a Peer (Worker role, active Mr.Beads session)

Hook result of the head, with the aaa6357 result in the last column. "allow" means no deny. `LF` etc. are real bytes. Full list of 240 rows: `/tmp/rev/head.out`, `/tmp/rev/old.out`.

| Attempt | Head | aaa6357 | Note |
|---------|------|---------|------|
| `env -S 'br<LF>close b1'` and with VT, FF, CR, `LF LF`, `-iS`, `--split-string`, `--split-str=`, `-u X -S`, `-C /tmp -S`, `sudo/nohup/ /usr/bin/env`, `sh -c "env -S ..."` | DENY | allow (LF/VT/FF/CR) | Fixed. Real TAB byte: DENY on both. |
| `env -S 'A=1<LF>br list'`, `env -S 'br\nclose b1'` (backslash text), `env -S 'br\tclose b1'` | allow | allow | Correct: real `env` keeps `\t`, `\n` inside one argument (checked). |
| `env -S $'br\nclose b1'`, `$'br\x0bclose b1'`, `$'br\x20close b1'`, `env -S$'..'` | **allow** | allow | **P2-1**. Real `env -S $'echo a\nb'` splits into `a b`. |
| `crontab -- evil.cron`, `-u me -- f`, `nohup/sudo/timeout/env crontab -- f`, `crontab -- ./f`, `crontab -- 'f'`, `-u me -r -- f`, `-s -- f` | DENY | allow | Fixed. |
| `crontab < f`, `crontab - < f`, `crontab -u me < f`, `at now < f`, `at now <f`, `at now 0<f`, `at now 3< f`, `batch < f`, `bash <f`, `at now < "f"`, `< './f'`, `< "evil".sh` | DENY | allow | Fixed. `at now < safe.sh < evil.sh` DENY (last file wins, as in the shell). `at now < evil.sh < safe.sh` allow (correct). |
| `at now <> evil.sh`, `at now <>evil.sh`, `at now 0<> evil.sh`, `bash <>evil.sh` | **allow** | allow | **P2-2**. `<>` opens the file read/write as stdin (real: `cat <> f`, `sh <> j.sh` ran it). `sh <> evil.sh` and `crontab <> f` are denied by other paths. |
| `at now < $PWD/evil.sh`, `< evil.s?`, `cat f \| at now`, `at -f $PWD/f now`, `bash "my evil.sh"` | allow | allow | Closed classes (variable path, glob, pipe, space). |
| `git -c alias.x='!br close b1' x`, `-c 'alias.x=!..'`, `-calias.x=..`, `-c alias.x=\!br\ close\ b1`, `git config [--global/--add/--file/--replace-all/set/--local/--worktree/-f] alias.x '!br close b1'`, `git config -- alias.x ..`, `-c ALIAS.X=..`, `FOO='!br close b1' git --config-env=alias.x=FOO x`, `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br close b1' git x`, `!f() { br close b1; }; f`, `!sh evil.sh`, `!bash evil.sh`, `!./evil.sh`, `!env -S "br close b1"` | DENY | allow | Fixed. |
| `git config alias.x $'!br close b1'`, `git -c alias.x=$'!br close b1' x`, `git config alias.x $'!true\nbr close b1'` | **allow** | allow | Same ANSI-C gap as P2-1. |
| `GIT_CONFIG_PARAMETERS="'alias.y=!br close b1'" git y` | **allow** | allow | **P2-3**. Real git runs it (`VIA_PARAMS` with an `echo` alias). |
| Peer Write `/tmp/gc` with `[alias] x = !br close b1`, then `git -c include.path=/tmp/gc x` or `GIT_CONFIG_GLOBAL=/tmp/gc git x` (also `GIT_CONFIG_SYSTEM`) | **allow** | allow | **P2-3**. Real git runs it (`VIA_INCLUDE`). Scripts passed to `sh` are read (RR2-05); config files are not. |
| `export FOO='!br close b1'; git --config-env=alias.x=FOO x` | **allow** | allow | **P2-3** (the inline `FOO=.. git ..` form is denied). |
| `git config alias.x -- '!..'`, `git config alias.x "\!br close b1"`, `git config alias.x ' !br close b1'`, `git config alias.x '!br'` | allow | allow | Not bypasses: real git rejects `--` there, `"\!"` keeps the backslash, a leading blank is not an alias command, `br` alone closes nothing. |
| `git -c core.pager='br close b1' log`, `core.sshCommand` | allow | allow | Closed (git keys other than alias.*). |
| `br vcs-status [--json/--db/--runtime-files]`, `br gate list b1`, `gate show`, `gate --json list`, `--db x gate list`, `gate --actor x list`, `dep --lock-timeout 5 tree b1`, `br -q gate list`, `br --json vcs-status` | allow | DENY | Intended. `br vcs-status` has no write flag (checked `--help`). |
| `br gate report g1`, `gate add/resolve/rm`, `gate --actor list report g1`, `gate --format x list`, `gate --lock-timeout list report g1`, `gate -- report g1`, `br dep --format x tree`, `br dep --actor tree add b1 b2`, `br dep add b1 b2` | DENY | DENY (except `dep --actor tree add`: allow) | Rule holds, deny on doubt. |
| `br close b1 --reason -h`, `--reason --help`, `--reason x -h`, `update b1 --title -h`, `close b1 -r -h`, `close b1 --no-db -h` | DENY | allow | Fixed (real br closes with reason "-h"). |
| `br close --help`, `br close b1 -h`, `br create -h`, `br gate report --help`, `br gate list -h` | allow | allow | Real help output. |
| Write/Edit/MultiEdit/NotebookEdit via `lnkdir/x`, link to a file, `lnkrel/x` (relative link), chain of 3 links, dangling link, link to a missing dir, link under `src/`, `up/../.beads/x`, cwd symlink, `/proc/self/cwd/.beads/x`, `here/here/.beads/x` | DENY | allow | Fixed. |
| Write via link to the project state root (`lnkstate/session.json`, `/new.json`, `lnkstatefile`) | DENY (STATE-OWNER, also Master) | allow | Fixed. |
| Write `src/ok.js`, `nonexistent/deep/x.js`, a link into `OMB_HOME/projects/x` (a different project) | allow | allow | No false positive. |
| `ln -s .beads lnk`, `ln -s $PWD/.b* lnk`, `echo x > dot/.beads/x` | DENY | DENY | Lexical Bash guard as stated. |
| Hook `PowerShell {command:"br close b1"}` (Worker) | allow | allow | Not caused by this PR, see "Observed". |

## 4. False positives

Allowed on head for Peer and Master (checked): `npm test`, `git commit -m ...`, `git config alias.co checkout`, `git config alias.x '!echo hi'`, `git config alias.lg 'log --oneline'`, `git push`, `git rebase -i`, `env -S 'npm test'`, `env -S 'A=1 B=2 node x.js'`, `crontab -l`, `at -l`, `br list/show/ready/stats/blocked/search/dep tree/comments list`, `br vcs-status`, `br gate list b1`, `cat/jq .beads/issues.jsonl`, `jq . < .beads/issues.jsonl`, `git commit -m 'fix: wow!'`, `git commit -m 'BREAKING=!important'`, `git grep 'x=!y'`, Write in `src/`. Master: `br close --help`, `br close b1 -h` now allowed (aaa6357 denied them); `br close b1 --reason -h` and `br update b1 --status closed` still denied.

B1 warning (checked for Bash `br close`, `br list`, `npm test`, and `done()`):

| Session file | Warning |
|--------------|---------|
| none | none |
| mr.fast active / inactive | none |
| mr.beads, `deactivated_reason` cancelled, `user_cancel`, phase `cancelled`, phase `complete` | none |
| mr.beads, `session_ended`, live phase; or no reason, live phase | warns on `br close` and `done()` only, never on `br list` or `npm test`; never denies |
| mr.beads, no phase | none |
| unknown mode | none |
| mr.beads active | unchanged (DENY on `br close`, DONE-GATE warn) |

Other sessions are not read (state dir is `sessions/<session_id>`), so an old switched-off session in the same project does not warn a new one.

## 5. Flow changes

- BUG-2 (`scripts/keyword-detector.mjs:107-120`): 35 prompts, aaa6357 vs head. Four intended flips. Behaviour kept for cancel/setup/doctor, informational prompts, `mr.beads`, `mrfast`. Differences are listed in P3-3.
- BUG-3 (`scripts/subagent-stop.mjs:301-319`): checked in code and by the test; blocks once (`stop_hook_active` returns at line 351), only when `Bead:` is present, the plan names the seat, and `seats_returned[role]` is empty. A handback without `Bead:`, for a seat not in `rec.seats`, or `Seats: none` is not blocked. Not checked live under the plugin MCP name.
- BUG-4 (`scripts/state-tools/state-bridge.cjs:150-196`, `post-tool-verifier.mjs:175-186`): run for mr.beads `complete` without a hook record, with a session id that has no record, mr.fast `complete`, mr.beads `phase_6_review`. Warns only for the first two. `success`, `path`, `data` are unchanged; `warning` is an extra key. The batch verifier run is not checked, as the PR says.
- BUG-5 (`scripts/subagent-stop.mjs:132`): reads `<stateDir>/tool-tracking.json`; with no session id `stateDir` is the project root, as before. Session-wide, not per agent (documented limit).
- PR3-03: the 8 phase pointers in `skills/master/SKILL.md` use `${CLAUDE_SKILL_DIR}`; `phase1-qa-loop.md` and 4 others stay relative (closed in the PR). Docs tests were updated to the new form.
- doctor Step B1 (`skills/doctor/SKILL.md:219-228`): reads `sessions/*/session.json` newest first, then the old files as fallback. No regression seen.
- Mr.Fast files: `git diff --stat aaa6357...7ed6c25 -- agents/executor.md agents/fast-scout.md skills/mr-fast skills/fast-scout` is empty.

## 6. Hook speed (5 MB command through `scripts/pre-tool-enforcer.mjs`, active Mr.Beads session, Master and Worker)

Worst cases per input shape, wall time of a whole hook process on this host (node start about 90 ms; the host may have been busy with the third `npm test` run during part of this, so absolute times are upper bounds, and old vs head were run back to back):

| Shape (5 MB) | aaa6357 | head |
|--------------|---------|------|
| `echo aaaa ...` | 0.27 / 0.49 s | 0.28 / 0.50 s |
| `git a=!x a=!x ...` | 0.28 / 0.48 s | 1.12 / 1.38 s |
| nested `git -c alias.y=!z ...` inside one alias | 0.10 / 0.11 s | 0.69 / 0.68 s |
| `at now <x <x ...`, `0<x`, `crontab -- -- ...` | 0.7-1.1 s | 0.7-1.1 s |
| `env -S 'a<LF><VT><FF><CR> ...'` | 1.3 / 1.5 s | 0.87 / 0.89 s |
| `sh < f; sh < f; ...` | 2.8 / 3.1 s | 2.7 / 3.0 s |
| `br dep --x --x ... tree`, `br gate --json ...`, `br close b1 --r ... -h` | 0.3-0.5 s | 0.35-0.6 s |

Maximum 3.1 s (Worker, `sh < f;` repeated), the same on aaa6357, under the 5 s limit but with only 1.9 s of slack on a quiet host. The head adds at most 1.1 s (git-alias shape). No input I tried is slower than 5 s. Not measured on a loaded host.

## 7. Suite, validate, diff

- `npm test` in `/tmp/pr4`, 3 runs: 616 of 616 passed each time (7 files, 102.6 s, 101.7 s, 109.2 s; all exit 0).
- `claude-ocp plugin validate --strict .`: `Validation passed`.
- Mr.Fast diff: empty (above).
- Secret scan of `git diff aaa6357...7ed6c25` (added lines): patterns `api key`, `secret`, `token`, `password`, `PRIVATE KEY`, `ghp_`, `sk-`, `AKIA`. Hits are prose and variable names only. The reports contain local paths `/home/nhatsang/...`, like earlier committed reports.

## Findings

### P2-1 `env -S $'..'` ANSI-C quoting is not decoded (F1)
- File: `scripts/bash-beads.mjs:266-310` (`envSplitLine`, F1 step at line 298). The tokenizer removes `$'` but does not decode `\n`, `\x0b`, `\x20`, `\t`.
- Repro (Worker): `env -S $'br\nclose b1'` and `env -S $'br\x0bclose b1'` are allowed on the head. The shell turns them into a real LF/VT before `env` runs; real `env -S $'echo a\nb'` printed `a b`. The same gap hits `git config alias.x $'!br close b1'` and `git -c alias.x=$'!br close b1' x` (PR3-04).
- Not new: `$'br\x20close' b1` also passes on aaa6357, so this is the old "name built at run time" gap. It matters here because a one-line `$'..\n..'` is the natural way to write the F1 case, and the F1 test only uses real bytes.
- Fix: decode `$'...'` (`\n \t \v \f \r \xHH \0NN \uHHHH \\ \'`) in the tokenizer when the quote is `$'`, then the existing F1 and alias steps work unchanged. Or deny any Peer command that contains `$'` next to `env -S`, `br`, or `git ... alias`. Add the two repros to the F1 and PR3-04 tests.

### P2-2 `<>` stdin form is not read (PR3V-06)
- File: `scripts/bash-beads.mjs:316`, `/^\d*<(?![<(&])(.*)$/s` matches `<>` and takes `>` as the file name.
- Repro: write `evil.sh` with `br close b1`; `at now <> evil.sh`, `at now <>evil.sh`, `at now 0<> evil.sh`, `bash <>evil.sh` are allowed. Real `sh <> j.sh` runs the file. (`sh <> evil.sh` and `crontab <> evil.sh` are denied by other paths.)
- Fix: `/^\d*<>?(?![<(&])(.*)$/s`, so `<>file` yields `file`; add one row to the PR3V-06 test.

### P2-3 A git alias still reaches the shell through three routes not scanned (PR3-04)
- File: `scripts/bash-beads.mjs:330-350` (`gitAliasCommands`). It only sees `alias.*=!...`, `NAME=!...` and `alias.x '!...'` in the same segment.
- Repro (all allowed; routes 1 and 2 (include.path, GLOBAL) were run with an `echo` alias on real git and executed it; route 3 is plain shell):
  1. `GIT_CONFIG_PARAMETERS="'alias.y=!br close b1'" git y`
  2. Peer Write of `/tmp/gc` (`[alias]` `x = !br close b1`), then `git -c include.path=/tmp/gc x` or `GIT_CONFIG_GLOBAL=/tmp/gc git x` (`GIT_CONFIG_SYSTEM` is the same mechanism; I did not run it)
  3. `export FOO='!br close b1'; git --config-env=alias.x=FOO x` (the inline `FOO=.. git ..` form is denied)
- The closed.md row says `--config-env` is fixed, but only the inline assignment is. Route 2 needs a Write outside `.beads`, which a Peer has; scripts passed to `sh` are scanned, config files are not.
- Fix (smallest): for a segment with `git`, also scan the text of `GIT_CONFIG_PARAMETERS=`, and deny (for a Peer) `include.path`, `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM`, or scan the named file with `scanFile` like scripts. For route 3, treat any `--config-env=alias.*=NAME` as doubt and deny. Or record it in closed.md as a closed class with the reason.

### P3-1 False positive: commit text that looks like `NAME=!cmd`
- File: `scripts/bash-beads.mjs:344`, second regex `/^[A-Za-z_]\w*=!(.*)$/s` runs for any `git` segment.
- Repro (Worker): `git commit -m 'FOO=!br close b1 is blocked'` and `git commit -m 'alias.x=!br close b1 test'` are denied; aaa6357 allowed them. `git commit -m 'x=!br list'` and a message without `NAME=!` are fine.
- Fix: apply the generic `NAME=!` form only when the same segment has `--config-env`; keep `alias.*=!` for `-c`/`config`. Low impact.

### P3-2 Stale count in closed.md
- `.oh-my-beads/history/followups-e2e/closed.md:78` says "H: 16 of 18" fail on aaa6357. The file has 19 tests; 17 fail and 2 are pins that pass (BUG-2 "cancel, setup, doctor, update keep their place", BUG-4 "a [ROUND-REVIEW] ... clears the warning"). The PR body says 19 tests. Fix the numbers.

### P3-3 BUG-2 negation window: three phrases route differently from the old order
- File: `scripts/keyword-detector.mjs:110`. The ruling rows pass. Other phrases, aaa6357 then head: `omb not working, mr.fast fix y`: mr-fast then oh-my-beads. `omb is not required here, mr.fast fix y`: mr-fast then oh-my-beads. `omb and mr.fast both`: mr-fast then oh-my-beads (earliest wins, by the ruling). `never use mr.fast, omb build x`, `avoid mr.fast and use omb`, `can't use mr.fast, omb build x`: mr-fast on both (not negators). The comment already says "lexical test, no grammar".
- Fix, optional: add `never`, `avoid`, `skip`, `can't` to `NEGATOR`; leave the rest.

## Observed, not caused by this PR (not counted)
- `PowerShell {command:"br close b1"}` from a Worker is allowed: `isShellTool` does not include the PowerShell tool of Claude Code. Same effect as Bash. Pre-existing.
- A Peer Write to `OMB_HOME/config.json` (turns `enforce.doneGate` off) or to another project's state dir is allowed; STATE-OWNER covers only the project's own state root. Pre-existing design (learned correction: only the project state root is protected).

## What I did not check
- No live Claude Code run: hooks were fed simulated input. Not seen live: `Monitor`, `${CLAUDE_SKILL_DIR}` use by the model, seat verdicts under the plugin MCP name, the hook-started Supervisor run, the `--session-id` Master passes to `state-bridge.cjs`.
- Real `at` and `crontab` were not run to completion (no job installed; `at` fails on the spool lock, `crontab` on PAM). Only `crontab -- <missing file>` parsing was observed.
- Bypasses were shown by hook output and by running the same text with harmless commands (`echo`) in real `env`, `git`, `bash`. I did not run `br close` through a bypass.
- Not measured: hook speed under load; the `.beads` Bash guard beyond the rows above; the other 4 PR3-03 relative mentions; Windows; the `post-tool-verifier` BUG-4 recording with parallel Masters.
- Risk: a P2 route (P2-3, route 2) lets a Peer close a bead in two tool calls. It needs a deliberate evasion; the guard is a blocklist, not a sandbox.

HANDBACK: Reviewer FINDINGS
