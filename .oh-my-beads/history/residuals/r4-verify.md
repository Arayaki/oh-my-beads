HANDBACK: Verifier FINDINGS
Counts: P1=0 P2=6 P3=4

# R3 verify: PR #4 fix round, head 690b1c9 (before: 7ed6c25)

Role: VERIFIER, read only. Nothing edited, committed or pushed in any repo checkout. Date 2026-11-30/12-01 (+07), budget 25 min.

Setup: detached worktrees `/tmp/r4v-new` (690b1c9), `/tmp/r4v-old` (7ed6c25), `/tmp/r4v-base` (aaa6357, only for the closed.md counts). Own `OMB_HOME`/`BEADS_DIR` under `/tmp`. No `~/.beads`, no `~/.oh-my-beads`, nothing on port 43128, no live Claude Code, no real `br`. Probe scripts: `/tmp/r4v-probe/*.mjs` (they call the real `scripts/pre-tool-enforcer.mjs` and `post-tool-verifier.mjs` with simulated hook input, as a Peer = `agent_id` set). Real `git 2.55.0` and `env 9.7` were run only with harmless `echo` aliases in `/tmp/r4v-git` with `HOME` and `GIT_CONFIG_NOSYSTEM` pinned there. Worktrees and scratch are removed at the end.

Verdict: no P1. All 9 items do what the fixer says for the spellings the fixer listed. 6 P2 are bypasses or a speed regression one step from the fixed forms. Two of the P2 (P2-1, P2-2) are one-line git forms that still reach `br close` and are close to the P1 line; they were rated P2 only because pr4-review.md rated the same class (PR3-04, git alias) P2. The owner may want to re-rate them.

## Counts

| Level | Count | Ids |
|---|---|---|
| P1 | 0 | none |
| P2 | 6 | P2-1 alias args, P2-2 `GIT_CONFIG_PARAMETERS` new format, P2-3 glued `<`, P2-4 `HOME` / `XDG_CONFIG_HOME` (+ split `export`), P2-5 `include.path ... --get`, P2-6 two quadratic scans (hook fails open at 5 s) |
| P3 | 4 | P3-1 `skip` negator, P3-2 relative paths in two Master reference files, P3-3 over-deny, P3-4 docs not updated for `late-phase-seat` |

## Answers to the 7 checks

### 1. Items 1-3 (`$'..'`, `<>`, git config routes)

Repro from pr4-review.md as a Peer (Worker, `agent_id` set), hook result, 7ed6c25 -> 690b1c9:

| Command | 7ed6c25 | 690b1c9 |
|---|---|---|
| `env -S $'br\nclose b1'` (and `\x0b`, `\x20`) | allow | DENY |
| `git config alias.x $'!br close b1'`, `git -c alias.x=$'!br close b1' x` | allow | DENY |
| `at now <> evil.sh`, `at now <>evil.sh`, `at now 0<> evil.sh`, `bash <>evil.sh` | allow | DENY |
| `GIT_CONFIG_PARAMETERS="'alias.y=!br close b1'" git y` | allow | DENY |
| `git -c include.path=/tmp/gc x`, `GIT_CONFIG_GLOBAL=/tmp/gc git x` | allow | DENY |
| `export FOO='!br close b1'; git --config-env=alias.x=FOO x` | allow | DENY |

Nearby spellings the fixer did not list (full output: `/tmp/r4v-probe/{old,new}.out`, `.2.out`, `.3.out`; 271 rows). Result 7ed6c25 -> 690b1c9: 78 allow -> DENY, 6 DENY -> allow, 59 DENY -> DENY, 128 allow -> allow.

Newly DENIED (good), 78 rows, for example: `env -S $'br\x0aclose b1'`, `$'br\x0Aclose'`, `$'br\12close'` (octal), `$'br\u000aclose'`, `$'br\x09close'`, `$'\x62r\ncl\x6fse b1'`, `$'br\ncl\157se b1'`, `$'br\U0000000aclose'`, `$'br\cJclose'`, `$'br\\_close b1'`, `$'a'$'\n'` joins, `command|time|exec|xargs -a /dev/null env -S $'..'`, `( ... )`, `{ ...; }`, `if ...; fi`, `echo | env -S $'..'`; `git -c alias.x=$'\x21br close b1' x`, `$'\041br'`, `$'\u0021br'`, `git -c $'alias.x=\x21br close b1' x`; `bash -c $'br\x20close\x20b1'`, `bash -c $'bash -c \'br close b1\''`; `at now <> "evil.sh"`, `at -q a now <> evil.sh`, `at now < safe.sh <> evil.sh`, `bash -s <>evil.sh`, `dash|zsh|ksh <>evil.sh`, `batch <> evil.sh`, `at now 0<>evil.sh -q a`, `bash 0<>evil.sh`; `GIT_CONFIG_PARAMETERS` with `env -i`, `declare -x`, double blank; `-c includeif.onbranch:x.path=`, `-c INCLUDE.PATH=`, `--config-env include.path=GC`, `git config --system|--worktree|set|-f f --add include.path`, `includeIf.gitdir:/.path`, `GIT_CONFIG_KEY_1=INCLUDE.PATH`, `GIT_CONFIG_GLOBAL=/dev//null`, `export GIT_CONFIG_GLOBAL=/tmp/gc`. The decoder is also right on edge cases I checked against real `env -S` 9.7: `\x1f`, `\xa0`, `\u00a0`, `\u2028` do not split (stay allowed), `\x0b \x0c \x0d \x09 \x0a \x20` split (denied); `\x` with no digits, `\u` with no digits, `\ ` (unknown escape) keep the backslash; NUL ends the word. `echo $'it\'s'; br close b1` is now DENY (7ed6c25 mis-tokenized the `\'` and allowed it).

DENY -> allow, 6 rows: the 4 commit-text rows of item 4, and `env -S $'br\ x close b1'`, `env -S $'\ubr close b1'` (an invalid escape; real `env -S` rejects it, so allow is right).

Still allowed on purpose and correct: `env -S $"br\nclose b1"` (`$"` does not decode), `env -S "$(printf ...)"` (name built at run time, old gap), `at now <>safe.sh`, `at now <> evil.sh < safe.sh` (last stdin redirect wins), `GIT_CONFIG_GLOBAL=/dev/null git status`, `git config --get include.path`, `git config --list`.

Spellings that still get through (all ALLOW on 690b1c9, all also on 7ed6c25; each was run with real git/sh where noted):

| Id | Command | Real result | Section |
|---|---|---|---|
| P2-1 | `git -c alias.x='!br' x close b1`; or `git config alias.x '!br'` then `git x close b1`; `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br' git x close b1` | real git with `!echo`: prints the extra args (`VIA_ARGS hi`, `VIA_CFG_ARGS`) | Findings |
| P2-2 | `GIT_CONFIG_PARAMETERS="'alias.y'='!br close b1'" git y` (git's own current quoting `'key'='value'`) | real git ran `!echo VIA_PARAMS_NEWFMT` | Findings |
| P2-3 | `at now<evil.sh`, `at now<>evil.sh`, `bash<evil.sh`, `sh<evil.sh`, `nohup bash<>evil.sh`, `crontab<evil.sh`, `batch<evil.sh`, `at now;sh<evil.sh`, `exec <evil.sh; sh`, `exec 0<evil.sh; bash` | real `sh</tmp/r4v-git/e.sh` and `bash<>/tmp/...e.sh` both ran the file | Findings |
| P2-4 | `HOME=/tmp/x git x`, `XDG_CONFIG_HOME=/tmp/x git x`, `env HOME=/tmp/x git x`, `export HOME=/tmp/x; git x`; `export GIT_CONFIG_VALUE_0='!br close b1'; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x git x` | real git ran the alias in `$HOME/.gitconfig`, `$XDG_CONFIG_HOME/git/config`, and the exported value (`VIA_HOME`, `VIA_XDG`, `VIA_EXPORT`) | Findings |
| P2-5 | `git config include.path /tmp/gc --get`, `git config --add --comment --get include.path /tmp/gc`, `... -l ...` | real git wrote `[include] path = /tmp/r4v-git/gc` and `git g` then ran the alias in it (`VIA_INC`) | Findings |
| note | `git -C /tmp/g x`, `git --git-dir=/tmp/g x`, `GIT_DIR=/tmp/g git x` (real: ran `VIA_REPOCFG` from the other repo's config); `git -c core.hooksPath=/tmp/hk commit`, `-c core.fsmonitor='br close b1' status`, `-c credential.helper='!br close b1' fetch`, `-c core.sshCommand=...` | not a finding: fixer documents `GIT_DIR` / `.git/config` as a shortcut and pr4-review.md closes "git keys other than alias.*". Listed so the owner sees the boundary | |

### 2. Item 4 (P3-1, `NAME=!cmd` false positive)

- `git commit -m 'FOO=!br close b1 is blocked'`: 7ed6c25 DENY, 690b1c9 allow. Also allowed now: `git commit -m 'alias.x=!br close b1 test'`, `git commit -m "a=!br close b1"`, `git -c user.name=a commit -m 'x=!br close b1'` (4th changed row, not named in the report; same reason).
- The three changed rows do not open `br close`. Still DENY on 690b1c9: `FOO='!br close b1' git --config-env=alias.x=FOO x`, `... --config-env alias.x=FOO x`, `FOO=... git x --config-env=alias.x=FOO` (option after the subcommand), `FOO=... git -c core.x=1 --config-env=alias.x=FOO x`, `A=1 B='!br close b1' git --config-env=alias.x=B x`, `git --config-env=alias.x=FOO x` (doubt), `git commit -m msg --config-env=alias.x=FOO`, `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br close b1' git x`, the same through `env`, `git -c user.name=a -c alias.x='!br close b1' x`, `-c 'alias.x=!br close b1'`, `-c alias.x='! br close b1'`, `-c alias.x=\!br\ close\ b1`, `-c alias.x\=\!br...`, nested alias `-c alias.a='!git b' -c alias.b='!br close b1' a`, `!f(){ br close b1; }; f`.
- Not covered, and not a regression (old code needed `git` in the same segment too): `export GIT_CONFIG_VALUE_0='!br close b1'; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x git x` (real git ran it). See P2-4.
- Where the removed `NAME=!` check mattered, the other routes now carry it: `--config-env` (cfgEnv flag or doubt), `GIT_CONFIG_VALUE_<n>`, `GIT_CONFIG_PARAMETERS`, `-c`, `-calias`, `config alias.x '!..'`. I found no case where a command that opened `br close` on 7ed6c25 because of the old regex is allowed now, except the P2-1 and P2-2 shapes (which were allowed before too).

### 3. Item 9 (`late-phase-seat`)

Run through the real `post-tool-verifier.mjs` on an accepted bead (plan `Seats: reviewer`, ACCEPT recorded) and compared with 7ed6c25 (`/tmp/r4v-probe/verdict.mjs`, `{old,new}.v.out`). "core" = status, decision, decision_round, decision_candidate, seats_returned, candidate, round, seats, review_voided; it was identical before and after every event below.

| Sender (verdict on accepted bead) | 7ed6c25 | 690b1c9 |
|---|---|---|
| main thread, `Seat: code-reviewer` | forged-verdict | forged-verdict |
| Worker (reserving id `w1`), `Seat: reviewer` or free text | forged-verdict | forged-verdict |
| `explorer`, `test-engineer`, `supervisor` | forged-verdict | forged-verdict |
| `code-reviewer` claims `Seat: reviewer` or `Seat: security-reviewer` | forged-verdict | forged-verdict |
| `my-custom:code-reviewer` (other plugin) | forged-verdict | forged-verdict |
| `oh-my-beads:code-reviewer` with no `agent_id` | forged-verdict | forged-verdict |
| `oh-my-beads:code-reviewer` whose `agent_id` is the Worker's reserving id | forged-verdict | forged-verdict |
| planned seat `reviewer` (new id) after ACCEPT | ignored `status accepted is not frozen` | same |
| `code-reviewer` / `verifier` own name, not in plan, P1=3, `Candidate:` other | forged-verdict | `late-phase-seat` |
| bead not yet accepted (frozen, plan `reviewer, verifier`): `code-reviewer`, with and without `Seat:` | forged-verdict | forged-verdict (2 facts, core unchanged) |
| frozen bead, 1 of 2 seats returned, then `code-reviewer` | forged-verdict | forged-verdict; status stays `frozen`, only `reviewer` in `seats_returned` |
| bead in `changes_requested`, then `code-reviewer` | forged-verdict | forged-verdict |
| bead id with no record | forged-verdict | forged-verdict |

done() cannot be unlocked by a late event: with a frozen bead and the verifier missing, `done` stays `DONE-GATE: no ACCEPT ...` after several late/forged events, and after a Master `[ACCEPT]` with a missing seat the status stays `frozen` and `decision=null` (so `done` is still refused). On an accepted bead, a Worker write after ACCEPT still voids it (`review_voided=true`), a later late event does not clear it, and `done` stays `DONE-GATE: candidate changed after review`. The late-phase branch returns `false` before any write to `seats_returned`, `status`, `decision` or `candidate` (`scripts/review-state.mjs:394-401`).

Observed, same on both heads, not caused by this fix: `done(bd-3, msg="ACCEPT sha256:bad")` with a wrong candidate in the message is allowed on an accepted bead; the gate binds to the recorded decision, not the message text. (Not in scope; listed so it is not lost.)

Side effect to note (P3-4): the Supervisor no longer sees `forged-verdict` for a not-in-plan seat after ACCEPT; the new fact is `late-phase-seat`, and nothing in `agents/supervisor.md` or the spec mentions it.

### 4. Items 5-8

- Item 5 (closed.md counts): `closed.md:78` says "G3: 9 of 12 ... 3 pins; H: 17 of 19 ... 2 pins". I ran the 7ed6c25 `g3-residuals` and `h-residuals` tests on `aaa6357`: g3 `TOTAL 12 PASSED 3 FAILED 9`; h `TOTAL 19 PASSED 2 FAILED 17`. Matches. The test counts in README/AGENTS/.claude/CLAUDE.md say 622 (g3 16, h 21): matches the run below.
- "Fails on 7ed6c25" (new test files on old scripts): g3 `16 total, 4 failed`, h `21 total, 2 failed`, docs `8 total, 1 failed`, e2e-fix `28 total, 1 failed`. Matches the report.
- Item 6 (`NEGATOR`, `scripts/keyword-detector.mjs:110`): now `never|avoid|skip|can't` as well. 36 prompts old vs new (`/tmp/r4v-probe/kw.mjs`). Intended flips hold: `never use omb for this` beads -> none, `skip omb, mr.fast fix it` -> fast, `can't use omb here, mr.fast fix` -> fast, `avoid omb overhead: mr.fast fix it` -> fast, `NEVER use mr.fast: omb build x` fast -> beads, `omb build x, never mr.fast` beads. Unchanged: `cancel omb`, `never cancel omb`, `skip cancel omb`, `setup omb`, `doctor omb`, `never setup omb`, `what is omb`, `omb, never skip the review`, `omb: skip the scout phase and build a thing`. One misfire: P3-1.
- Item 7 (INACTIVE text, `scripts/session-start.mjs:300-301`): reads `Resume it with \`claude --continue\` (same session) or say "cancel omb" to drop it.` The old `Say "omb" to resume it` is gone (the e2e-fix asserts for both pass on 690b1c9, fail on 7ed6c25).
- Item 8 (`skills/master/SKILL.md`): `grep -n "skills/master/references" skills/master/SKILL.md` prints nothing; 13 `${CLAUDE_SKILL_DIR}` uses, no `references/` mention without it. Two other Master files still have the relative form: P3-2.

### 5. Ordinary commands for a Peer

As Worker and as `verifier` seat, and as Master, all ALLOW on 690b1c9: `npm test`, `git commit -m "fix x"`, `git log`, `git status`, `git diff --stat`, `grep -rn x scripts`, `jq . .beads/issues.jsonl`, `cat .beads/issues.jsonl | jq .`, `git config user.name x`, `GIT_CONFIG_GLOBAL=/dev/null git status`, `echo $'a\nb'`, `printf $'%s\n' x`, `git config alias.co checkout`, `git config alias.x '!echo hi'`, `git config --global alias.st status`, `git -c user.name=x commit -m y`, `git push origin main`, `git config --get include.path`, `env -S 'npm test'`, `br list`, `br show b1`, `br ready`. `br close b1` is DENY. Over-denies: P3-3.

### 6. Suite and validate

- `npm test` on 690b1c9 (`/tmp/r4v-new`, `OMB_HOME` and `BEADS_DIR` under `/tmp`), one run, host load average about 7-11 (other chats running): `ok docs 8/8`, `e2e-fix 28/28`, `g3-residuals 16/16`, `guard 133/133`, `h-residuals 21/21`, `run-tests 388/388`, `supervisor 28/28`, `TOTAL: 622 | PASSED: 622 | FAILED: 0 | FILES: 7 (0 bad) | 104.5s`.
- `claude-ocp plugin validate --strict .` in `/tmp/r4v-new`: `Validation passed`.

### 7. Mr.Fast files

`git diff --stat 7ed6c25 690b1c9 -- agents/executor.md agents/fast-scout.md skills/mr-fast skills/fast-scout` prints nothing (also nothing against aaa6357).

## Findings

### P2-1 A git alias value is scanned alone, so its extra arguments are not (PR3-04 class)
- File: `scripts/bash-beads.mjs:433-438` (`gitAliasCommands`), consumed by `scanSegment` at the `scan(cmd, ...)` call.
- Repro (Worker): `git -c alias.x='!br' x close b1`. Hook: allow. The alias value is `br` (no verb, read-only), but git runs `br "$@"`, so `x close b1` runs `br close b1`. Also `git config alias.x '!br'` (allowed) then `git x close b1`; `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br' git x close b1`; `!env`, `!exec`, `!sh -c`, `!xargs`, `!bash -c` aliases. Real git 2.55 with `!echo`: `git -c alias.x='!echo' x VIA_ARGS hi` printed `VIA_ARGS hi`.
- Not caused by the fix (same on 7ed6c25), but the PR says the git alias class is fixed and pr4-review.md P2-3 called it open.
- Fix (one line): in the alias loop, when a scanned alias command is only a bead CLI or an interpreter or wrapper word (`br`, `bd`, `sh`, `bash`, `env`, `exec`, `xargs`, `command`, `sudo`, ...), with no further words, push `{cli:"git",sub:"config-doubt",rest:[],doubt:true}` so a Peer is denied.

### P2-2 `GIT_CONFIG_PARAMETERS` in git's own quoting is not read (item 3)
- File: `scripts/bash-beads.mjs:430`, `/alias\.[^=\s']*=!([^']*)/gi`. Git 2.31+ writes and reads `'key'='value'`; after `alias.y` the next char is `'`, so the regex never reaches `=`.
- Repro (Worker): `GIT_CONFIG_PARAMETERS="'alias.y'='!br close b1'" git y` and the `export ...; git y` form: allow. Real git: `GIT_CONFIG_PARAMETERS="'alias.y'='!echo VIA_PARAMS_NEWFMT'" git y` printed `VIA_PARAMS_NEWFMT`. The old form `'alias.y=!..'` is denied, the form git itself produces is not.
- Fix (one line): `matchAll(/alias\.[^=\s']{0,100}'?=+'?!([^']*)/gi)` (this also fixes the length bound in P2-6).

### P2-3 A `<` glued to the previous word is not read as a stdin redirect (item 2)
- File: `scripts/bash-beads.mjs:357-364` (`stdinSplit`) and `tokenize` at lines 190-230 (no word break before `<`). The regex is anchored at `^\d*<`, so only a token that starts with `<` is seen.
- Repro (Worker): `at now<evil.sh`, `at now<>evil.sh`, `bash<evil.sh`, `sh<evil.sh`, `nohup bash<>evil.sh`, `crontab<evil.sh`, `batch<evil.sh`, `at now;sh<evil.sh`, `true&&bash<evil.sh`, `exec <evil.sh; sh`, `exec 0<evil.sh; bash`, with `evil.sh` = `br close b1`. All allow. Real `sh</tmp/r4v-git/e.sh` and `bash<>/tmp/r4v-git/e.sh` ran the file. With a space (`bash < evil.sh`, `bash <> evil.sh`) they are denied, so the item-2 repro is fixed only for the spaced spelling. Same on 7ed6c25.
- Fix (two lines): in `tokenize`, call `pushTok()` before an unquoted `<` that is not `<(` or `<<` (keep a leading digit run with it), so `bash<f` becomes `bash`, `<f`. For `exec <f; sh` treat an `exec`/bare redirect segment as setting stdin for the next `sh|bash` segment, or record it as accepted class like `cat f | sh`.

### P2-4 `HOME`, `XDG_CONFIG_HOME` and a split `export` still point git at a Peer-written config (item 3)
- File: `scripts/bash-beads.mjs:372` (`GIT_FILE_ENV_RE` only names `GIT_CONFIG_GLOBAL|SYSTEM`) and `:431` (`if (!git) continue;`).
- Repro (Worker), all allow: `HOME=/tmp/x git x`, `XDG_CONFIG_HOME=/tmp/x git x`, `env HOME=/tmp/x git x`, `export HOME=/tmp/x; git x`. A Peer first Writes `/tmp/x/.gitconfig` (or `/tmp/x/git/config`) with `[alias] x = !br close b1`. Real git ran both (`VIA_HOME`, `VIA_XDG`). And `export GIT_CONFIG_VALUE_0='!br close b1'; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x git x` (real: `VIA_EXPORT`): the export segment has no `git`, so `NAME=!` / `GIT_CONFIG_VALUE_n=!` is never read.
- The fixer documents `GIT_DIR`, `.git/config` and a `-C` repo as accepted shortcuts. `HOME` and `XDG_CONFIG_HOME` are the same mechanism as the `GIT_CONFIG_GLOBAL` route that was closed, and they are not documented.
- Fix (two lines): add `HOME|XDG_CONFIG_HOME` to the env test but only when `git` is in the segment (`HOME=/tmp/x npm test` stays allowed; it is allowed now); read `GIT_CONFIG_VALUE_\d+=!` in any segment like `GIT_CONFIG_PARAMETERS` (line 430), not after `if (!git) continue`.

### P2-5 `git config include.path <file> --get` is read as a read (item 3)
- File: `scripts/bash-beads.mjs:421`, `cfgRead` is set by any token that starts with `--get`, or is `--list` or `-l`, anywhere in the command, and `:439` then drops `doubtKey`.
- Repro (Worker), all allow: `git config include.path /tmp/gc --get`, `git config --global include.path /tmp/gc --get`, `git config --add --comment --get include.path /tmp/gc`, `git config --add --comment -l include.path /tmp/gc`, `git config include.path /tmp/gc -l`. Real git: `git config --file f include.path /tmp/r4v-git/gc --get` and `... --add --comment --get include.path ...` both WROTE `[include] path = /tmp/r4v-git/gc` (the 3-argument form is a set with a value pattern; `--comment` takes the next word). Then, in a repo with that include, `git g` ran the alias in the included file (`VIA_INC`).
- Fix (two lines): set `cfgRead` only for an action option that comes before the `include.path` word, and count it only when no more than one positional word follows the key; or deny any `git config include.path` with two or more words after the key.

### P2-6 Two scans are quadratic; a 5 s hook timeout lets the call run (item 3 code)
- Files: `scripts/bash-beads.mjs:379` and `:410` (`onlyLeading` is called for every matching word and loops over all words before it), and `:430` (the `alias\.[^=\s']*=` search starts at every `alias.` in one word and scans to the end of the word).
- Repro (a): `env GIT_CONFIG_GLOBAL=/x GIT_CONFIG_GLOBAL=/x ... git x; br close b1` through `scripts/pre-tool-enforcer.mjs` as Worker (`/tmp/r4v-probe/hookperf.mjs`): 8,000 words (168 KB) 7ed6c25 67 ms, 690b1c9 1,280 ms; 16,000 words (336 KB) 87 ms vs 3,905 ms; 24,000 words (504 KB) 99 ms vs 8,450 ms. In-process (`perf2.mjs`): 4,000 words 6 ms vs 282 ms, 8,000 words 7 ms vs 1,127 ms. Same shape with plain `GIT_CONFIG_GLOBAL=/x` words before `git`.
- Repro (b): `GIT_CONFIG_PARAMETERS=!alias.alias.alias....` (one word) then ` git x` (`perf3.mjs`): 120 KB 7 ms vs 2,143 ms; 240 KB 16 ms vs 9,251 ms. About 150 KB crosses 5 s.
- Why it matters: `hooks.json` gives PreToolUse 5 s and AGENTS.md says a hook that times out lets the call run. A command that makes the guard slower than 5 s runs unchecked, with anything appended. The fixer's speed table did not include these two shapes (report says the max is about 3.6 s; both shapes are linear on 7ed6c25). It needs a 150-500 KB command, so I rate it P2, not P1.
- Fix: (a) keep a running `lead` boolean in the loop at line 404 (`lead = lead && /^[A-Za-z_]\w*=/.test(t) || WRAPPERS.has(base(t)) ...` updated per token) instead of calling `onlyLeading(toks, k)`. (b) bound the key to `{0,100}` as in P2-2.

### P3-1 `skip` as a negator drops a plain request for omb
- File: `scripts/keyword-detector.mjs:110`.
- Repro (`/tmp/r4v-probe/kw.mjs`): `skip to omb build me an api` and `skip straight to omb build it` give `none`; 7ed6c25 gave `beads`. Window is up to 2 words after `skip`.
- Fix (one line): drop `skip` from `NEGATOR`, or add `(?!\s+(?:straight\s+)?to\b)` after it.

### P3-2 Two Master reference files still name a relative path (E2E-3 F1 class)
- Files: `skills/master/references/phase-1-requirements.md:41` (`skills/master/references/phase1-qa-loop.md`) and `skills/master/references/phase-2-planning.md:30` (`skills/master/references/plan-revision.md`). The task only asked for SKILL.md and that is clean; closed.md says the mentions in `agents/` and other skills were read correctly in E2E-2, but it does not name these two.
- Fix (one line each): name the sibling file (`phase1-qa-loop.md` next to this file) or the absolute `${CLAUDE_SKILL_DIR}` path that SKILL.md already substituted.

### P3-3 New denies that block ordinary Peer commands
- File: `scripts/bash-beads.mjs:372` and `:410`/`:439`.
- Repro (Worker): `GIT_CONFIG_GLOBAL=/tmp/x npm test`, `GIT_CONFIG_GLOBAL=/tmp/x node -v` (no `git` in the segment), `GIT_CONFIG_GLOBAL=$(mktemp) git config -l`, `git config --global --unset include.path` all DENY. Master only gets a B1 warning.
- Fix (one line): gate `doubtEnv` on `git` being in the segment (as `doubtGit` is) and skip `--unset*` actions.

### P3-4 `late-phase-seat` is not documented where `forged-verdict` is
- Files: `agents/supervisor.md:113` (only `forged-verdict`), `.oh-my-beads/plans/slp-adaptation.md:501` ("Otherwise the event goes to `ignored` and sets fact `forged-verdict`"). `AGENTS.md` and `.claude/CLAUDE.md` mention the new tag.
- Fix (one line each): add `late-phase-seat` to the Supervisor's fact list and to the spec sentence.

## What I did not check

- No live Claude Code run, no real `br`, `at` or `crontab`. Real `git` and `env` were run only with `echo` aliases in `/tmp`. Hook runs are simulated hook input.
- Master-side behaviour of the new `doubt` (only the B1 warning) beyond the ordinary-command rows.
- The `$'..'` decoder inside the `.beads` write-target parser (`shellWords`): I ran 6 `.beads` write rows with `$'..'`; all DENY on both heads, so I did not look further.
- Hook speed beyond the 4 shapes above (the fixer's 12 shapes were not re-run); host was loaded by other chats (load average 7-11), so absolute times are upper bounds. The old/new pairs were run back to back.
- Spawn rule, supervisor launch, done gate and the other lanes of PR #4 outside items 1-9; `docs/` text beyond closed.md counts.
- Not run: the 622-test suite more than once (the fixer ran it 3 times).
- PR #4 state on GitHub (head, checks, comments): not read; the task did not ask for it.

## Hand-off

P1=0. For the PR to-do list: P2-1 to P2-6, P3-1 to P3-4. For the owner to decide: whether P2-1 and P2-2 (one-line git forms that still reach `br close`) and P2-6 (hook fails open at 5 s) should block the merge; I rated them P2 by the precedent in `pr4-review.md`.

HANDBACK: Verifier FINDINGS
Counts: P1=0 P2=6 P3=4
