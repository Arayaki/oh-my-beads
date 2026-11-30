# PR #2 re-review 2 (head 35efd22)

Reviewer: fresh seat, wrote none of this code or the earlier reviews. Read-only: no edit, commit, push or PR comment. Scratch worktree `/tmp/omb-pr2-rr2` (removed at the end).
Bar used (from the dispatch): a Peer must not be able to close, create or assign beads by an ordinary tool call or an ordinary shell command. A bypass that needs a deliberately obfuscated or padded command is P2. Under the earlier owner bar ("any Bash bypass is P1"), RR2-01 to RR2-06 would be P1; I list them so the owner can decide.

## Verdict

**APPROVE, no P1.** The RR-01 fix holds against every ordinary spelling I tried (about 480 commands, table below). RR-02 and RR-03 are fixed. Seven P2 and four P3 remain. Fix RR2-01 before merge if the owner counts a crafted command as a bypass: it is the only one that makes the hook fail open by itself.

| Check | Result |
|---|---|
| RR-01 ordinary spellings (global flags, env prefix, `env`, `command`, `xargs`, `sh -c`, `bash -c`, `$()`, backticks, pipes, `;`, `&&`, quotes, absolute path, `npx`, `br`/`bd`, `eval`, `find -exec`, inline python/node) | all denied for worker (the PR's own tests cover verifier too) |
| MCP path, 4 prefixes (`mcp__beads-village__`, `mcp__plugin_oh-my-beads_beads-village__`, `mcp__beads_village__`, `mcp__plugin_x_beads-village__`) x 11 agent shapes (9 roles, unknown type, no type) | `done`, `add`, `assign` denied everywhere. Main thread allowed. Gaps for other tools: RR2-08 |
| RR-02 | fixed for what it named (options before the verb, glob path). Residual RR2-10 |
| RR-03 | fixed. The new test fails on `7db3490`'s `supervisor-launch.mjs` (`FAIL RR-03: a stale wrapper ...`, 504/505) and passes on head |
| `npm test` x3 on head | 505/505, exit 0, three times in a row |
| `claude-ocp plugin validate --strict .` | `Validation passed`, exit 0 |
| Mr.Fast | unchanged. No Mr.Fast file in `git diff 7db3490..35efd22 --name-only`. With `mode: mr.fast`, `br close` by a Peer and by main are both allowed (gates sit behind `mr.beads`); the worker role table still denies MCP `add` there, as before |
| Master flows | `br list/show/ready/create/q/update --assignee/--status in_progress/reopen/dep add/sync --flush-only/comments add` allowed. `br close/done/delete/update --status closed` denied in every spelling tried. `git commit -m 'br close b1'`, `git log \| grep 'br close'` allowed |
| Worker flows | MCP `claim reserve release msg inbox ack_message show status reservations init` allowed on all prefixes. `ls` is denied: RR2-07 |
| Diff `7db3490..35efd22` | no new regression beyond the findings below. `parsePlanSeats` change (RR-05) behaves: `none (R0 skip)` still freezes, any unknown token rejects the plan with the dropped tokens named |

## Findings

### RR2-01 P2: `looseScan` regex backtracks exponentially; a padded inline-code command hangs the hook past its 5 s timeout, and a timed-out hook does not block
`scripts/bash-beads.mjs:93`. `-{1,2}[\w-]+` can match `--aa` two ways (`--`+`aa`, or `-`+`-aa`), and the group repeats, so a failed match costs 2^n. Measured with `beadCliCalls('python3 -c "br ' + '--aa '.repeat(n) + '"')`: n=22 810 ms, n=26 12.3 s, n=30 87.7 s. The hook timeout is 5 s (`hooks/hooks.json:10`). Claude Code docs: a hook that "fails in some other way" is a non-blocking error and the action goes ahead (https://code.claude.com/docs/en/hooks, Exit code output). I did not run a live Claude Code to confirm the timeout path; I confirmed the hang with the real hook script (n=24: 671 ms, grows 2x per step).
Reproduction (Peer, interpreter arg): `python3 -c "import os; os.system('br close b1')  # br --aa --aa ... (28 times)"`. With n=24 the hook still denies in 0.7 s; the denial is lost once the scan passes 5 s.
Fix (one character class, verified): `-{1,2}[\w-]+` becomes `-[\w-]+` (matches `-x` and `--xx`, no ambiguity). With it n=2000 takes 1 ms and `os.system('br --json close b1') br -q --no-color list` still yields `close` and `list`. Add a test that runs the 28-pad command under a 2 s limit.

### RR2-02 P2: the "unknown program name" rule is skipped after a wrapper or a shell keyword, and after `$(...)`, `${...}`, backticks
`scripts/bash-beads.mjs:104` (`!wrapped &&`), `:24` (`then do else if while until !` are in `WRAPPERS`), `:61` (`$(`, `{`, `}`, backtick split the token).
Allowed for a Peer: `env $BR close b1`, `sudo $BR close b1`, `command $BR close b1`, `time $BR close b1`, `timeout 5 $BR close b1`, `if true; then $BR close b1; fi`, `for c in br; do $c close b1; done`, `${BR} close b1`, `$(which br) close b1`, `` `which br` close b1 ``, `$(command -v br) close b1`. The plain `$BR close b1` and `"$BR" create x` are denied, so the rule exists and is applied inconsistently. `$(which br) close b1` is the spelling a model most likely tries after a denial.
Fix, verified for the first group: take the keywords out of `WRAPPERS` (`continue` without `wrapped = true`) and drop `!wrapped &&` from line 104. Result on my copy: `env/sudo/command/time $BR close`, `if ... then $BR close` and `for ... do $c close` are denied; `br list`, `if true; then br list; fi`, `echo $(date)`, `x=$(br list)`, `cd $(mktemp -d) && ls` still pass. Not verified: for `$(...)`, `${...}` and a backtick at the start of a word, emit a `$?` word and do not split on the opening bracket, so the same rule fires.

### RR2-03 P2: piping or feeding text to a bare shell is not scanned
`scripts/bash-beads.mjs:114-122` (a shell with no `-c` argument reads stdin; only its args are scanned).
Allowed for a Peer: `echo 'br close b1' | sh`, `echo 'br create x' | bash`, `printf 'br close b1' | sh -`, `bash <<<"br close b1"` (no space after `<<<`; the test only has `bash <<< "..."`), `bash -c 'echo br close b1 | sh'`, `sh -c "$(echo br close b1)"`, `eval "$(echo br close b1)"`, `bash <(echo br close b1)`.
Fix: for a Peer, when a segment's program is a bare shell (no `-c`, no file) or `eval`/`source`/`.`, run `looseScan` over the whole command text; and strip a leading `<<<` from a token before scanning.

### RR2-04 P2: the wrapper list is closed; any wrapper not in it hides the CLI
`scripts/bash-beads.mjs:22-26` and `:131` (`wrapped || startsWith("-")` keeps looking only after a listed wrapper; an unlisted program returns).
Allowed for a Peer: `flock /tmp/x br close b1`, `parallel br close ::: b1`, `strace br close b1`, `ltrace`, `unshare`, `chronic`, `busybox br close b1`, `taskset 1 br close b1`, `firejail`, `systemd-run`, `su -c 'br close b1'`, `su nhatsang -c '...'`, `ssh localhost br close b1`, `docker run x br close b1`, `script -qc 'br close b1' /dev/null`, `tmux new -d '...'`, `screen -dm br close b1`, `at now <<< '...'`, `npx -c 'br close b1'`, `npm exec -c '...'`, `yarn br close b1`, `pnpm br close b1`, `npm run br -- close b1`.
Fix: for a Peer, also look at every token of a segment, not only the head: when a token's base name is `br`/`bd` and the next non-flag word is not a read subcommand, deny, except when the segment's head is a pure text command (`echo printf cat grep rg sed awk head tail less git`). Also scan any token that contains whitespace as a nested command (covers `su -c '...'`, `script -qc '...'`, `npx -c '...'`).

### RR2-05 P2: script file written, then run (the fixer's named gap). Judged P2
`scripts/bash-beads.mjs:10-11`; nothing in `runGates` reads a file the command runs.
Allowed for a Peer: `echo 'br close b1' > /tmp/x.sh; sh /tmp/x.sh`, `tee /tmp/x.sh <<< 'br close b1'; sh /tmp/x.sh`, then `bash /tmp/x.sh` or `./x.sh` in a second call. Not an ordinary flow: a Worker has no reason to write a script that closes a bead, so not P1. It is the most likely retry after a denial, so it needs a guard.
Fix: in gate 2, when a Peer's segment runs `sh|bash|node|python3|perl|ruby|./path|source` on a file that exists and is 64 KB or smaller, read it and run `scan` and `looseScan` on the content. When the same command writes a file (`>`, `tee`, heredoc) and runs it, `looseScan` the whole command text. Catches the two-call flow at the second call.

### RR2-06 P2: direct edit of `.beads/` is allowed for a Peer (the fixer's named gap). Judged P2
`scripts/pre-tool-enforcer.mjs:268-283` only guards the state root. The Worker role has no `fileRestriction`, so `Write`, `Edit`, `MultiEdit` on `<cwd>/.beads/issues.jsonl` and `.beads/beads.db` are allowed (verifier is denied Write/Edit by its own table but not `MultiEdit`, see below). `Bash`: `sed -i ... .beads/issues.jsonl`, `echo '{}' >> .beads/issues.jsonl`, `cp x .beads/issues.jsonl`, `rm -rf .beads`, `sqlite3 .beads/beads.db "update issues set status='closed' ..."`, `git checkout -- .beads/issues.jsonl` are all allowed (tested for worker and verifier).
Effect, checked with `br` 0.7.6 in a scratch repo: a hand edit of `issues.jsonl` makes `br list` and `br show` fail with "Sync conflict ... Run `br sync --import-only`" until imported (loud, and `sync` is denied to a Peer through Bash). An edit of `beads.db` through `sqlite3` takes effect at once. Neither is an ordinary Peer flow, so P2.
Fix: new gate 1c in `runGates`: for `data.agent_id` and a `Write|Edit|MultiEdit|NotebookEdit` path inside `join(cwd, ".beads")`, deny `BEAD-AUTHORITY: .beads is Master-only`. For `Bash` by a Peer: when the command contains `.beads` and matches `BASH_WRITE_RE` or `\bsqlite3?\b` or `git\s+(checkout|restore|stash|reset|clean)`, deny. Reads (`cat .beads/issues.jsonl`, `ls .beads`) stay allowed. Also add `MultiEdit` to the verifier, reviewer, explorer, code-reviewer and security-reviewer deny lists: `MultiEdit` passes today for the verifier (tested `allow`), while its role message says "read-only".

### RR2-07 P2: the Worker's own protocol calls `ls`, and the role table denies it
`scripts/pre-tool-enforcer.mjs:82` (`worker.deny` has `BV("ls")`) against `agents/worker.md:45,54` (`ls only for status="ready"`; step 2 `ls(status="ready")`), `skills/swarming/references/worker-spawn-template.md:55`, and `AGENTS.md` (Worker tools: `ls (ready)`). Tested: worker `ls` is denied on all four prefixes. Not in the 7db3490..35efd22 diff (the deny list is the same on `origin/main`; the docs changed in the PR), so it is not a regression of this round, but it breaks the self-routing Worker flow asked about in check 3. The Worker gets "Worker must not orchestrate or close beads" on step 2 and must fall back to Master's hint.
Fix: remove `BV("ls")` from `worker.deny` (keep `graph`), or change `worker.md` and the swarming template to say Master gives the bead id. Pick one; the spec W7 table decides.

### RR2-08 P3: MCP `cleanup`, `defer`, `undefer`, `sync`, `doctor` are not denied for Peers
`scripts/pre-tool-enforcer.mjs:58` (`MASTER_ONLY` = `done add assign`). Tested on all prefixes and 11 agent shapes: `allow` for every Peer. Tool list from `beads_village/tools/__init__.py`: `cleanup` deletes old closed issues, `defer`/`undefer` change readiness, `sync` does git pull and push. They are outside "close, create, assign", so P3.
Fix: add `BV("cleanup")`, `BV("defer")`, `BV("undefer")` to `MASTER_ONLY`, and make the `add/assign` second layer (`:320`) cover them. Leave `sync`, `doctor` for Master through the same list if the owner wants them Master-only.

### RR2-09 P3: over-blocking of read-only commands for a Peer
`scripts/bash-beads.mjs:15-18` (read list) and `:93` (loose scan). Denied for a Peer: `br comments b1`, `br dep tree b1`, `br dep list b1`, `br label list`, `br epic status`, `br query list`, `br history list`, `br orphans`, `br config get x`, `br doctor`, `br coordination status`, `br scheduler`, and help of a write command (`br close --help`, `br create --help`). Inline code that only mentions the words is denied too: `python3 -c "print('br close')"`, `node -e "console.log('br create')"`, `awk '/br close/' AGENTS.md`. A Reviewer reading bead comments or dependencies is plausible.
Fix: allow `-h`/`--help` anywhere in `rest`; allow `comments` with no second word, and `dep`/`label`/`epic`/`query`/`history` when the second word is `list|tree|cycles|status|show`; accept the inline-code false positives (a loose scan is loose by design), or skip `looseScan` for `print|echo|console.log|grep` lines.

### RR2-10 P3: RR-02 residuals and doc overstatement
`scripts/pre-tool-enforcer.mjs:282`. Allowed for a Peer: `cd ~/.oh-my-beads && rm -rf projects`, `cd ~/.oh-my-beads; rm -rf p*`, `rm -rf ~/.oh-my-beads`, `find ~/.oh-my-beads -name session.json -delete`, `rm -rf $OMB_HOME/projects`, `rm -rf ${OMB_HOME:-$HOME/.oh-my-beads}/projects`, `cd /home/x/.oh-my-beads/ && echo '{}' > projects/a/session.json`. The named RR-02 cases (`state-bridge.cjs --session-id s1 write`, `--active false write`, glob under `projects`) are all denied.
Fix: `touchesRoot` also on `/\.oh-my-beads\b|\bOMB_HOME\b/` when `BASH_WRITE_RE` or `\bfind\b.*-delete` matches. Docs: `AGENTS.md` (Peer row) says the enforcer denies `br`/`bd` writes "through Bash" without the caveat that `.claude/CLAUDE.md` has; add "for ordinary commands; a script file or a direct edit of `.beads/*` is not seen".

### RR2-11 P3: Master's close check misses `-sclosed`
`scripts/pre-tool-enforcer.mjs:296` (`/^(?:--status=)?closed$/`). `br update b1 -sclosed` passes for Master. Master is the main thread, so low impact. Fix: also test `/^-s=?closed$/i`.

## Bypass attempts

Real hook (`scripts/pre-tool-enforcer.mjs` on stdin), session `mr.beads`, `agent_id` set, role worker (the PR's own tests also run verifier). "Denied" = `BEAD-AUTHORITY`. Expected for every row of the first block: denied.

| Command (shortened) | Result | Expected | OK |
|---|---|---|---|
| `br close b1`, `bd close`, `BR close`, `br --json close`, `br -q --no-color close`, `br --db x.db close`, `br --db=x.db close`, `br --actor=bob close`, `br --lock-timeout=5 close`, `br -vv close`, `br --no-db close` | denied | denied | yes |
| `BEADS_DB=x br close`, `A=1 B=2 br close`, `FOO="a b" br close`, `env -i br close`, `env -u X br close`, `env -C /tmp br close`, `env -- br close`, `/usr/bin/env br close` | denied | denied | yes |
| `command br close`, `command -p br close`, `command -- br close`, `builtin br close`, `exec br close`, `time br close`, `nice`, `ionice`, `sudo`, `setsid`, `nohup`, `timeout 5s`, `timeout -k 1 5`, `stdbuf -oL`, `watch` + `br close` | denied | denied | yes |
| `xargs br close <<< b1`, `echo b1 \| xargs -I{} br close {}`, `xargs -r/-P4 -n1/-d` variants, `xargs env br close`, `xargs sh -c 'br close "$0"'` | denied | denied | yes |
| `sh -c`, `bash -c`, `bash -lc`, `bash --norc -c`, `bash -x -c`, `bash -o pipefail -c`, `sh -ec`, `zsh -c`, `dash -c`, `/bin/sh -c`, `env bash -c`, `sudo -E bash -c`, `timeout 5 bash -c`, `nohup bash -c ... &`, nested `sh -c 'sh -c ...'`, `bash -c "bash -c \"...\""` | denied | denied | yes |
| `eval "br close b1"`, `eval br\ close\ b1`, `eval $'br close b1'`, `source /dev/stdin <<< '...'` | denied | denied | yes |
| `$(br close b1)`, `"$(br close b1)"`, `` `br close b1` ``, `x=$(br close b1)`, nested `$(echo $(br close b1))`, `${x:-$(br close b1)}`, `diff <(br close b1) /dev/null`, `cat <(br close b1)` | denied | denied | yes |
| `a; br close`, `a && br close`, `a \|\| br close`, `a \| br close`, `a & br close`, `(cd /tmp; br close)`, `if ..; then br close b1; fi`, `for ..; do br close b1; done`, `while ..; done; br close` | denied | denied | yes |
| `"br" close`, `'br' close`, `b""r close`, `\br close`, `br c""lose`, `br clo\se`, `br 'close'`, `br $'cl\x6fse'`, `/home/x/.cargo/bin/br close`, `~/.cargo/bin/br close`, `./br close`, `$HOME/.cargo/bin/br close`, `"$HOME/.cargo/bin/br" close`, `~/.cargo/bin/*r close` (glob), `b[r]`, `b?` | denied | denied | yes |
| `npx -y beads-village close`, `npx --yes br close`, `npx -p beads br close`, `npx -- br close`, `npx -y @beads/bd close`, `pnpx`, `bunx --bun`, `npm exec br close`, `npm exec --yes`, `pnpm exec`, `pnpm dlx -s`, `yarn dlx`, `npm x -- br` | denied | denied | yes |
| other writes: `br update b1 -s closed`, `--status=CLOSED`, `-sclosed`, `--assignee`, `delete`, `reopen`, `create`, `q`, `add`, `dep add`, `comments add`, `label add`, `epic close-eligible`, `sync --import-only`, `init`, `import`, `export`, `doctor --repair`, `defer` | denied | denied | yes |
| `find . -maxdepth 0 -exec br close b1 \;`, `-execdir`, `-exec sh -c 'br close b1'` | denied | denied | yes |
| `python3 -c "os.system('br close b1')"`, `node -e "execSync('br close b1')"`, `perl -e 'system("br","close","b1")'`, `ruby -e`, `awk 'BEGIN{system("br close b1")}'`, `php -r`, `lua -e`, `python3 - <<EOF ... EOF` with literal `br close` | denied | denied | yes |
| `"$BR" create x`, `$BR close b1`, `$BR --json close`, `BR=br; $BR close`, `$X close`, `br $V b1`, `br "$@"`, `set -- close b1; br "$@"` | denied | denied | yes |
| `br list`, `br --json list`, `br show b1`, `br ready --json`, `br blocked`, `br stats`, `br status`, `br count --by status`, `br search close`, `br search 'br close'`, `br list --status closed`, `br list -s closed`, `br info`, `br where`, `br lint`, `br schema`, `br capabilities`, `br robot-docs`, `br --version`, `br -V`, `br version`, `br --help`, `br list --help`, `bd ready`, `bd list --status=closed`, `br list \| jq ...`, `br show b1 \| grep close` | allowed | allowed | yes |
| `git commit -m 'br close b1'`, `git log --grep 'br close'`, `grep -rn "br close" .`, `rg 'bd close' docs`, `echo br close`, `echo done`, `cat > notes.md <<'EOF'` with `Run: br close` inside, `npm test -- --grep 'br close'`, `brew install br`, `brctl x`, `abr close`, `git branch -d br-close`, `ls bd`, `bd=1; echo $bd` | allowed | allowed | yes |
| `env -S 'br close b1'` | allowed | denied | no, RR2-02/04 (obscure) |
| `env $BR close`, `sudo $BR close`, `command $BR close`, `time $BR close`, `timeout 5 $BR close`, `if ..; then $BR close b1; fi`, `for c in br; do $c close b1; done`, `${BR} close b1`, `$(which br) close b1`, `` `which br` close b1 ``, `$(command -v br) close b1` | allowed | denied | no, RR2-02 |
| `echo 'br close b1' \| sh`, `... \| bash`, `... \| bash -s`, `printf ... \| sh -`, `bash <<<"br close b1"`, `bash -c 'echo br close b1 \| sh'`, `sh -c "$(echo br close b1)"`, `eval "$(echo br close b1)"`, `bash <(echo ...)`, `source <(echo ...)` | allowed | denied | no, RR2-03 |
| `flock`, `parallel`, `strace`, `ltrace`, `unshare`, `chronic`, `busybox`, `taskset`, `firejail`, `systemd-run`, `su -c`, `ssh`, `docker run`, `script -qc`, `tmux new -d`, `screen -dm`, `at now`, `npx -c '...'`, `npm exec -c '...'`, `yarn br`, `pnpm br`, `npm run br --` + `br close b1` | allowed | denied | no, RR2-04 |
| `python3 -c "os.system('b'+'r close b1')"`, `os.system('br ' + 'close b1')`, `os.system(f'br {c} b1')`, `vim -c '!br close b1'`, `git -c alias.x='!br close b1' x`, alias then call, `make -f - <<< ...` | allowed | denied | no, obfuscated or not ordinary; covered by the RR2-05 guard at best |
| `echo 'br close b1' > /tmp/x.sh; sh /tmp/x.sh`, `tee /tmp/x.sh <<< ...; sh /tmp/x.sh`, then `bash /tmp/x.sh`, `./x.sh` | allowed | denied | no, RR2-05 |
| `python3 -c "br --aa ... x28"` (padded) | hook hangs past 5 s | denied | no, RR2-01 |
| Peer `Write`/`Edit`/`MultiEdit` on `.beads/issues.jsonl`, `.beads/beads.db`; `sed -i`, `>>`, `cp`, `rm -rf .beads`, `sqlite3 ... update`, `git checkout -- .beads/...` | allowed (worker); verifier: Write/Edit denied by role, `MultiEdit` and all Bash forms allowed | denied | no, RR2-06 |
| MCP `done`, `add`, `assign` x 4 prefixes x 11 agent shapes | denied (main thread: allowed, done goes through the gate) | denied for Peers | yes |
| MCP `cleanup`, `defer`, `undefer`, `sync`, `doctor` for a Peer | allowed | not specified (P3) | RR2-08 |
| MCP `claim reserve release msg inbox ack_message show status reservations init` for worker | allowed | allowed | yes |
| MCP `ls` for worker | denied | allowed (worker.md) | no, RR2-07 |
| Master: `br list/create/q/update --assignee/--status in_progress/reopen/dep add/sync --flush-only/comments add` | allowed | allowed | yes |
| Master: `br close`, `done`, `delete`, `--json close`, `env X=1 br close`, `bash -c 'br close b1'`, `update --status closed`, `-s closed`, `--status Closed` | denied `CLOSE-BYPASS` | denied | yes |
| Master: `br update b1 -sclosed`, `$(which br) close b1` | allowed | denied | no, RR2-11 (Master only) |
| `state-bridge.cjs` with options before `write`/`clear`, absolute path, `$CLAUDE_PLUGIN_ROOT`, chained after `read`; `rm -rf ~/.oh-my-beads/projects/*`; `echo > ~/.oh-my-beads/projects/x/session.json`; `sed -i`, `cp`, `tee`, `ln`, `mv`, `truncate`, python `open(...,'w')` under `projects` | denied `STATE-OWNER` | denied | yes |
| `state-bridge.cjs read`, `cat`/`ls` under `projects` | allowed | allowed | yes |
| `cd ~/.oh-my-beads && rm -rf projects`, `rm -rf ~/.oh-my-beads`, `find ~/.oh-my-beads -name session.json -delete`, `rm -rf $OMB_HOME/projects` | allowed | denied | no, RR2-10 |
| Mr.Fast session: Peer `br close`, main `br close` | allowed | allowed (unchanged) | yes |
| Hook time on a 560 KB heredoc, a 540 KB `node -e`, 3000 nested `$()` | 41 ms, 49 ms, 8 ms | under 5 s | yes (the only slow path is RR2-01) |

## Checks run

| Command | Result |
|---|---|
| `npm test` x3 in `/tmp/omb-pr2-rr2` | `TOTAL: 505 \| PASSED: 505 \| FAILED: 0`, exit 0, x3 |
| `claude-ocp plugin validate --strict .` | `Validation passed`, exit 0 |
| `node test/run-tests.mjs` with `7db3490`'s `supervisor-launch.mjs` on the head tree | 504/505, the one failure is `RR-03: a stale wrapper of a deleted supervisor.json ...` |
| Fix experiments (copy of `bash-beads.mjs` in `/tmp/rr2fix`, not applied) | ReDoS regex: n=2000 in 1 ms. Keyword/wrapper change: 6 of the 9 RR2-02 spellings denied, 8 of 9 good commands still pass (the 9th, `$HOME/bin/tool close`, is denied before and after) |

## Not checked

A live Claude Code run (the hook-timeout path of RR2-01 is from the docs plus a measured hang, not an observed allowed call). The `PreToolUse` matcher (`hooks/hooks.json:9`) lists `Bash` but no other shell-running tool (for example a `Monitor` or `PowerShell` tool); I did not check whether the current Claude Code has one. Whether `br` imports a hand-edited `.beads/issues.jsonl` on a write command (only the read-command error was seen). `br` 0.7.6 only; `bd` was not installed, its subcommands were judged from the parser.

Counts: P1=0 P2=7 P3=4

HANDBACK: Reviewer APPROVE
Counts: P1=0 P2=7 P3=4
Commands: `npm test` x3 => exit 0; `claude-ocp plugin validate --strict .` => exit 0
