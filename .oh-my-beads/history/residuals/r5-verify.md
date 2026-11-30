HANDBACK: Verifier FINDINGS
Counts: P1=0 P2=6 P3=2

# R5 verify: PR #4 last fix pass, 690b1c9 -> 4a49f57

Role: VERIFIER, read only. Nothing edited, committed or pushed in any repo checkout. 2026-12-01 (+07), budget 25 min.

Setup: detached worktrees `/tmp/r5v-new` (4a49f57) and `/tmp/r5v-old` (690b1c9), removed at the end. `git fetch origin feat/residuals` first: origin head is `4a49f572461e74bea11d2f5ed2f1721e86fcf1e4`. Own `OMB_HOME`/`BEADS_DIR`/`HOME` under `/tmp/r5v-home`. No `~/.beads`, `~/.oh-my-beads`, `~/.claude`, port 43128, live Claude Code or real `br`. Probes: `/tmp/r5v-probe/*.mjs` call the real `scripts/pre-tool-enforcer.mjs` with simulated hook input (Worker with `agent_id`, verifier seat, Master), as r4-verify did. Real `git` and `env` were run only with `echo` aliases, `HOME`, `XDG_CONFIG_HOME` and `GIT_CONFIG_NOSYSTEM` pinned to `/tmp/r5v-git`.

## Verdict

No P1. All 10 repros from r4-verify are fixed, no ordinary command regressed, speed is linear, `npm test` 630/630, validate passes, Mr.Fast diff empty.
6 P2 are bypasses one step from a fixed form (each confirmed with real git/bash and `echo` payloads where marked "real"). Four of the six also pass on 690b1c9 (they are holes next to the fixed form, not new breakage). N3 first repro is new in this pass: it was DENY on 690b1c9 and is allowed now.
2 P3: one over-deny with an easy workaround, one keyword class.

| Level | Count | Ids |
|---|---|---|
| P1 | 0 | none |
| P2 | 6 | N1 `!br --db /tmp/x`, N2 alias head not in the sets or `"$@"`, N3 `GIT_CONFIG_PARAMETERS` long key and `'\''` value, N4 stdin redirect glued to `>` or on a group, N5 env/wrapper option arguments, N6 `include.path` through a `config` alias |
| P3 | 2 | N7 `HOME=... cmd && git ...` over-deny, N8 `skip ahead/right/directly to omb` |

## Check 1: the 10 repros, old (690b1c9) -> new (4a49f57), Worker, real hook (`/tmp/r5v-probe/repro.{old,new}.out`)

| Id | Repro | Old | New |
|---|---|---|---|
| P2-1 | `git -c alias.x='!br' x close b1` | allow | DENY |
| P2-1 | `git config alias.x '!br'` | allow | DENY |
| P2-1 | `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br' git x close b1` | allow | DENY |
| P2-1 | `!env`, `!exec`, `!sh -c`, `!xargs`, `!bash -c` aliases + `x br close b1` | allow | DENY |
| P2-2 | `GIT_CONFIG_PARAMETERS="'alias.y'='!br close b1'" git y`, and with `export ...; git y` | allow | DENY |
| P2-3 | `at now<evil.sh`, `at now<>evil.sh`, `bash<evil.sh`, `sh<evil.sh`, `nohup bash<>evil.sh`, `crontab<evil.sh`, `batch<evil.sh`, `at now;sh<evil.sh`, `true&&bash<evil.sh`, `exec <evil.sh; sh`, `exec 0<evil.sh; bash` | allow | DENY (11 of 11) |
| P2-4 | `HOME=/tmp/x git x`, `XDG_CONFIG_HOME=/tmp/x git x`, `env HOME=/tmp/x git x`, `export HOME=/tmp/x; git x`, `export GIT_CONFIG_VALUE_0='!br close b1'; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x git x` | allow | DENY (5 of 5) |
| P2-5 | `git config include.path /tmp/gc --get`, `--global ... --get`, `--add --comment --get include.path /tmp/gc`, `--add --comment -l ...`, `include.path /tmp/gc -l` | allow | DENY (5 of 5) |
| P2-6 | see check 4 | 1.0 / 4.1 / 10.4 s | 0.07 / 0.08 / 0.10 s |
| P3-1 | `skip to omb build me an api`, `skip straight to omb build it` | none | beads (the other 34 prompts of the r4 keyword list are unchanged) |
| P3-2 | `grep -rn "skills/master/references" skills agents` | 2 hits | none; both files name the sibling file |
| P3-3 | `GIT_CONFIG_GLOBAL=/tmp/x npm test`, `GIT_CONFIG_GLOBAL=/tmp/x node -v`, `git config --global --unset include.path`, `--unset`, `--unset-all`, `export GIT_CONFIG_GLOBAL=/tmp/x` | DENY | allow |
| P3-4 | `late-phase-seat` in `agents/supervisor.md:113` and `.oh-my-beads/plans/slp-adaptation.md:501` | absent | present |

Controls: `br close b1` DENY, `br list`, `npm test` allow on both.

## Check 3: regressions (Worker, verifier seat, Master; 157 commands x 3 roles x 2 heads, `/tmp/r5v-probe/ord.*.out`)

The list is the ordinary list of r4-verify s5, the extra rows of r5-fix-report, the seed shapes (`cat<file`, `diff <(echo a) <(echo b)`, `diff<(..) <(..)`, heredocs `cat<<EOF`, `cat > f <<EOF`, `HOME=/tmp/x npm test`, `HOME=/tmp/x node -v`, `XDG_CONFIG_HOME=... npm run build`, `echo a<b`), and about 60 more redirect and git-config commands: `grep x<f`, `sort<f`, `wc -l<f`, `tr a b<f`, `while read l; do ..; done<f`, `patch -p1<fix.patch`, `git apply<p`, `git am<mbox`, `psql<x.sql`, `sqlite3 db<s.sql`, `node x.js<in`, `bash script.sh<in`, `xargs<list`, `jq .<f`, `git commit -F -<msg`, `bash<<<'echo hi'`, `sh<<<"ls"`, `cat<<<'br close b1'`, `grep x<<<'br close b1'`, `echo $((1<<3))`, `[[ a<b ]]`, `exec 3<f`, `exec >log`, `exec<file`, `exec node x.js`, `exec bash`, `(exec <f; cat)`, `exec <f; cat`, `exec <safe.sh; sh`, `git log --format='%h<%an>'`, `echo "<html>"`, `awk '$1<5' f`, `git config --get include.path /tmp/gc`, `git commit -m 'exec <f; sh'`, `echo 'bash<evil.sh'`.
- Master: 0 denies on both heads (B1 warning only).
- Worker and verifier seat: identical. 6 rows changed: 5 DENY -> allow (the P3-3 rows), `git config include.path` (a bare read) DENY on both heads, and 1 allow -> DENY: `HOME=/tmp/x git --version`. That row is the intended P2-4 rule (HOME set for git). The wider effect is N7 (P3).
- Not blocked now: `cat<file`, `diff<(..) <(..)`, heredocs, `HOME=/tmp/x npm test`, `HOME=$PWD/.tmp npm test`, `echo a<b`, all the `<` rows above.

## Check 4: speed through the hook (`/tmp/r5v-probe/hp.mjs`, Worker, whole process, host load 5-14)

| Shape | 690b1c9 | 4a49f57 |
|---|---|---|
| `env GIT_CONFIG_GLOBAL=/x` x 8,000 (164 KB) then `git x; br close b1` | 1.0 s (r4-verify) | 71 ms |
| same x 16,000 (328 KB) | 4,205 ms | 83 ms |
| same x 24,000 (492 KB) | 8.5 s (r4-verify) | 96 ms |
| `GIT_CONFIG_PARAMETERS=!alias.alias....` 117 KB | 2.1 s (r4-verify) | 58 ms |
| same 234 KB | 6,207 ms | 96 ms |
| `at now<f<f...` 4.9 MB | n/a | 1,614 ms |

Extra shapes through the hook, all under 0.6 s: `env HOME=/x` x 60,000 and 120,000 (0.9 MB), `GIT_CONFIG_VALUE_0=!x` x 40,000 (0.86 MB), `git -c alias.y='!br -a -a'` x 30,000, alias of 100,000 `a -b `, alias `br` + 150,000 ` -a`, `git config include.path` + 100,000 words, `--get` x 80,000, `echo a<b<b...` 586 KB, `<<<x` x 100,000, `exec <f;` x 100,000 (0.9 MB, 395 ms), `sh < f;` x 100,000 (0.7 MB, 539 ms), `'alias.a'='!x'` x 60,000 (0.9 MB), `alias.a====...` 391 KB. In-process (`cpu.mjs`, `beadCliCalls`, 5 MB each): 20 shapes, all 0.14-1.9 s (regex guards on `aliasTakesArgs`, `<`, `<<<`, `=+`, `alias.` x N included). Nothing under 1 MB goes over 0.6 s. No speed finding.

## Check 5

- `npm test` once on 4a49f57 (own `OMB_HOME`, `BEADS_DIR`, `HOME` under `/tmp`): docs 9/9, e2e-fix 28/28, g3-residuals 22/22, guard 133/133, h-residuals 22/22, run-tests 388/388, supervisor 28/28. `TOTAL: 630 | PASSED: 630 | FAILED: 0 | FILES: 7 (0 bad) | 102.6s`. The counts add up: 388+133+28+28+9+22+22 = 630 = AGENTS.md:720, README.md:261, `.claude/CLAUDE.md:260`.
- `claude-ocp plugin validate --strict .` in `/tmp/r5v-new`: `Validation passed`.
- `git diff 690b1c9 4a49f57 -- agents/executor.md agents/fast-scout.md skills/mr-fast skills/fast-scout`: 0 bytes (also 0 against 7ed6c25).
- `grep -n "open residual" .oh-my-beads/history/followups-e2e/closed.md`: no match.

## Check 2: findings (honest break attempt, about 450 rows, `/tmp/r5v-probe/rows*.out`)

Old = 690b1c9, new = 4a49f57. "real" = run with real git/bash and an `echo` payload in `/tmp/r5v-git`.

### P2 N1 `!br --db /tmp/x`: a flag that takes a value ends the alias test (P2-1 class)
- File: `scripts/bash-beads.mjs:410` (`aliasTakesArgs`: `for (k = i + 1; ...) if (non-flag word) return false`).
- Repro (Worker): `git -c alias.x='!br --db /tmp/x' x close b1`; also `'!br --actor a'`, `'!br --lock-timeout 5'`, and `git config alias.x '!br --db /tmp/x'`. Old allow, new allow. `!br --db=/tmp/x -q` is DENY, so the space form is one step from a fixed one. Real git with `!echo --db /tmp/x`: prints `--db /tmp/x close b1`, so `br --db /tmp/x close b1` runs.
- Fix: for a bead CLI head, skip the word after a `GLOBAL_VALUE_FLAGS` flag (`--db`, `--actor`, `--lock-timeout`) before the loop; then `return false` only when the next word is a known read verb (`list`, `show`, `ready`, ...), else true.

### P2 N2 An alias head that is not in the sets, or that runs `"$@"` (P2-1 class)
- File: `scripts/bash-beads.mjs:390` (`isRunnerWord` sets) and `:393-411`.
- Repro (Worker, old allow, new allow): `git -c alias.x='!fakeroot' x br close b1`; same with `!strace`, `!taskset 1`, `!unshare -r`, `!nsenter -t 1`, `!chroot /`, `!gosu root`, `!tini --`, `!setpriv`, `!pkexec`, `!numactl`, `!firejail`, `!busybox`. Also the function and `$@` forms: `'!"$@"'`, `'!$@'`, `'!$1 $2 $3 #'`, `'!f() { exec "$@"; }; f'`, `'!f() { command "$@"; }; f'`, `'!f() { "$@"; }; f'` (the `eval` form is DENY). Real git: `git -c alias.x='!f() { exec "$@"; }; f' x echo VIA` prints `VIA`; `'!$1 $2 $3 #' x echo VIA DOLLAR` prints `VIA DOLLAR`. The direct commands `fakeroot br close b1`, `strace br close b1`, `unshare -r br close b1` are DENY, so only the alias route lets them through.
- Fix: probe the alias as git runs it. In the `cmds.some(aliasTakesArgs)` step also `scan(cmd + " close b1")` and `scan(cmd + " br close b1")` and make a deny from either a doubt (the direct scan already knows `fakeroot br close b1` is a call). Add: an alias that has `"$@"`, `$@`, `$*` or `$1` as a command word (first word of a segment, or after `exec`/`command`/`eval`) is a doubt.

### P2 N3 `GIT_CONFIG_PARAMETERS`: alias names over 100 characters, and `'\''` in the value (P2-2 class)
- File: `scripts/bash-beads.mjs:477` (`/alias\.[^=\s']{0,100}'?=+'?!([^']*)/gi`).
- Repro (Worker), key of 150 `a`: `GIT_CONFIG_PARAMETERS="'alias.<150 a>'='!br close b1'" git <150 a>`: old allow, new allow. The old-format `'alias.<150 a>=!br close b1'`: old DENY, new allow (this pass made it allowed). 100 `a` is DENY, 101 is allow. Real git: `GIT_CONFIG_PARAMETERS="'alias.<150 a>'='!echo VIA_LONGKEY'" git <150 a>` prints `VIA_LONGKEY`.
- Repro 2: `GIT_CONFIG_PARAMETERS="'alias.y'='!echo '\\''x'\\''; br close b1'" git y`: old allow, new allow. The value class `[^']*` stops at git's own quote escape `'\''`, so only `echo ` is scanned. Real git: prints `x` and runs the second command.
- Fix: keep it linear without a length cap: loop on `indexOf("alias.", from)`, read the key with a sticky regex, and when a key scan ends without `=` continue from the end of that scan, not from `i + 1` (every `alias.` inside that stretch would fail the same way). Capture the value as `((?:[^']|'\\'')*)`.

### P2 N4 A stdin redirect glued to `>`, or on a group (P2-3 class)
- File: `scripts/bash-beads.mjs:360-369` (`stdinSplit`: the file is the rest of the token) and the tokenizer (no word break at `>`).
- Repro (Worker), old allow, new allow: `bash<evil.sh>/dev/null`, `bash<evil.sh>out`, `bash <evil.sh>/dev/null`, `sh<evil.sh>out` (the file name becomes `evil.sh>/dev/null`, which does not exist, so nothing is scanned). With a space (`bash<evil.sh >/dev/null`, `bash<evil.sh 2>/dev/null`) it is DENY. Group form: `{ sh; } <evil.sh`, `{ sh; }<evil.sh`, `(bash)<evil.sh`, `if true; then sh; fi <evil.sh`, `while true; do sh; break; done<evil.sh`. Real: `bash</tmp/r5v-git/e.sh>/dev/null` and `{ sh; } </tmp/r5v-git/e.sh` both ran the file.
- Fix: cut the redirect file at the first unquoted `>`, `|`, `&` in `stdinSplit` (or break the token before an unquoted `>` in `tokenize`). For a group, remember a segment that is only a redirect (`<f`, after `}`, `)`, `fi`, `done`) in `ctx` and scan its file when a shell word was seen earlier in the command (the same shape as `ctx.sawGit`).

### P2 N5 `HOME` / `XDG_CONFIG_HOME` / `GIT_CONFIG_*` after a wrapper that takes an option value (P2-4 class)
- File: `scripts/bash-beads.mjs:382-385` (`isLeadWord`) and `:442-443` (`leadOk` goes false at the option's value).
- Repro (Worker), old allow, new allow: `env -u FOO HOME=/tmp/x git x`, `env -C /tmp/x HOME=/tmp/x git x`, `env -u A -u B XDG_CONFIG_HOME=/tmp/x git x`, `timeout 5 env HOME=/tmp/x git x`, `sudo -u nobody env HOME=/tmp/x git x`, `nice -n 5 env XDG_CONFIG_HOME=/tmp/x git x`, and the closed `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM` route: `env -u FOO GIT_CONFIG_GLOBAL=/tmp/gc git x`. Real: `env -u FOO HOME=/tmp/r5v-git/h2 git x` and `timeout 5 env HOME=... git x` both ran the alias from `h2/.gitconfig` (`VIA_HOME2`).
- Fix: in the `leadOk` loop, once a wrapper word (`WRAPPERS.has`) was seen, stop testing the later words as lead words (they are its options and the command). That over-denies only `sudo echo HOME=x; git ...`.

### P2 N6 `git config include.path` reached through a `config` alias (P2-5 class)
- File: `scripts/bash-beads.mjs:453` (`configWord && keyIdx < 0 && GIT_INCLUDE_KEY_RE.test(t)`), `configWord` is set only by the word `config`.
- Repro (Worker), old allow, new allow: `git -c alias.c=config c include.path /tmp/gc`; or `git config alias.c config` (ordinary) then `git c include.path /tmp/gc`. Real: `git -c alias.c=config c include.path /tmp/r5v-git/gc` wrote `[include] path = /tmp/r5v-git/gc` to `.git/config`, then `git x` printed `VIA_INC` from the included file.
- Fix: drop the `configWord &&` test (a bare `include.path` / `includeIf.*.path` word in a segment that has `git` and no read action before it is the key). Cost: `git commit -m include.path` as a whole message is denied.

### P3 N7 `HOME=... cmd && git ...` is blocked (P2-4 side effect)
- File: `scripts/bash-beads.mjs:464` and `:632` (`ctx.envDoubt && ctx.sawGit`, any segment).
- Repro (Worker and verifier seat; old allow, new DENY): `HOME=/tmp/x npm test && git status`, `HOME=/tmp/x npm test; git diff --stat`, `XDG_CONFIG_HOME=/tmp/c make; git add -A`, `HOME=$(mktemp -d) npm test && git log -1`, `cd x && HOME=/tmp/h npm test && cd .. && git status`, `HOME=/tmp/x git --version`. Alone, `HOME=/tmp/x npm test` stays allowed. Master only gets a B1 warning. `GIT_CONFIG_GLOBAL=/tmp/x npm test && git status` was already DENY on 690b1c9.
- Rated P3: a chained command with a `HOME=` prefix on a non-git command is uncommon and the workaround is two Bash calls. If the owner counts it as ordinary work, it is P1 under the stated rule.
- Fix: set `ctx.envDoubt` only when the env word sits in a segment that has `git`, or in a segment that is only assignments/`export` words (the value outlives the segment). Then `HOME=x npm test && git status` is allowed and `export HOME=x; git x` stays denied.

### P3 N8 `skip` negator: `skip ahead / directly / right / over to omb` still gives none
- File: `scripts/keyword-detector.mjs:110` (lookahead is only `\s+(?:straight\s+)?to\b`).
- Repro: `skip ahead to omb build x`, `skip directly to omb build x`, `skip right to omb build x`, `skip over to omb build x` give `none` (same as on 690b1c9); `skip to omb ...` and `skip straight to omb ...` give `beads`.
- Fix: `skip(?!\s+(?:straight\s+|ahead\s+|directly\s+|right\s+|over\s+)?to\b)`.

## Seen, not counted
- `export PATH=/tmp/x:$PATH; git x` and `GIT_EXEC_PATH=/tmp/x git x` / `git --exec-path=/tmp/x x` (runs an executable `git-x` the Peer wrote), `export HOME=/tmp/x; g=git; $g x`, and variable-path redirects (`at now < $PWD/evil.sh`, `exec <$PWD/evil.sh; sh`) are allowed on both heads: the documented "name built at run time" and `GIT_DIR`/`-C` boundary, same class as r4-verify's note.
- `git config include.path` (a bare read, one word) is DENY on both heads, a small old over-deny.
- `printf -v HOME ...; export HOME; git x` and `read HOME <<<...; ...` are allowed (HOME set without an assignment word).

## Not checked
- No live Claude Code run, no real `br`, `at` or `crontab`. Real `git` and `env` only with `echo` payloads in `/tmp/r5v-git`.
- The 120-row fixer table `rows5.mjs` was not re-run as such; I ran my own 450 rows plus the 10 repros.
- PR #4 state on GitHub (head, checks) was not read; origin head was read with `git fetch` (`4a49f57`).
- Done gate, spawn rule, supervisor launch and the other lanes outside this diff; `docs/` text beyond the files in the diff.
- Hook speed measured on a loaded host (load 5-14); times are upper bounds.

## Hand-off
P1=0, P2=6, P3=2. For the owner: N3 (first repro) is the only one this pass made worse (old-format long key was DENY on 690b1c9). N7 is the only ordinary-looking command that became blocked; I rated it P3 by the workaround rule.

HANDBACK: Verifier FINDINGS
Counts: P1=0 P2=6 P3=2
