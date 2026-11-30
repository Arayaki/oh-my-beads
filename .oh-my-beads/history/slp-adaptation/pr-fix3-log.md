# PR #2 fix 3 log (re-review 2, head 35efd22)

Branch `feat/slp-workflow`. Input: `pr-rereview2.md` (APPROVE, P1=0, 7 P2, 4 P3). Fix commit: `bba640d88883fd5d7b65e4d172003f0e86a6b7a3`. The head after the push is the docs commit that adds this log (its sha is in the PR #2 comment and the work report; a file cannot hold the sha of the commit that contains it). Author Arayaki, no Co-authored-by trailer. `.beads/` and `.cartographer/` not committed.

Budget 50 m, started 05:03 +07.

## Findings

| Finding | Result | Files | Tests (all fail on 35efd22, pass now) |
|---|---|---|---|
| RR2-01 P2 looseScan ReDoS | fixed: flag regex `-[\w-]+`. Sweep for the same pattern found two more: the `rm ... /*` blocklist regex (`(-[a-zA-Z]*[rf][a-zA-Z]*\s+)*`, 2^n: 8 padded options = 7.6 s, measured on the old regex) now `(?:-[a-zA-Z]+\s+)*`; `STATE_BRIDGE_WRITE_RE` (`[^\n;&\|]*` tail from every occurrence, quadratic) replaced by a per-segment test. Also: `verbAfter` suffix array (was a `slice().some()` per token), a heredoc scan with a binary search (a naive scan was quadratic), nesting past depth 25 falls back to the whole-text scan, a parser exception falls back to `looseScan` | `scripts/bash-beads.mjs`, `scripts/pre-tool-enforcer.mjs` | `RR2-01: a padded inline-code command is denied within 2 s ...`, `RR2-01: no other backtracking regex in the hook: padded rm options and a repeated state-bridge word ...` (also 3000 nested `$()`) |
| RR2-07 P2 Worker `ls` | fixed: `BV("ls")` removed from `worker.deny`; `graph` and Master-only tools stay denied | `scripts/pre-tool-enforcer.mjs` | `RR2-07: the Worker may call ls ...` (4 prefixes) |
| RR2-02 P2 unknown program after wrapper/keyword/`$(...)` | fixed: shell keywords skipped without `wrapped`; `!wrapped` dropped; tokenizer turns `$(...)`, `${...}`, backticks into the token `$?` and scans their bodies separately; `[` and `[[` are exempt | `scripts/bash-beads.mjs` | `RR2-02: an unknown program name before a write verb ...` (13 deny, 8 allow, Master) |
| RR2-03 P2 text fed to a bare shell | fixed: bare `sh`/`bash`, `eval`/`source`/`.` with substitution, `/dev/*`, process substitution, `<<<` without space: whole command goes to `looseScan` | `scripts/bash-beads.mjs` | `RR2-03: text piped or fed to a bare shell, eval or source is scanned` |
| RR2-05 P2 script file | fixed: a segment that runs sh/bash/source/`.`/node/python/perl/ruby/./path on a regular file of 64 KB or less is read (max 8 files per command, shell syntax parse only for shell files, `node --check` skipped); a command that writes and runs a file gets a whole-text `looseScan` | `scripts/bash-beads.mjs` (+ `cwd` passed from the enforcer) | `RR2-05: a script file a Peer runs is scanned ...` |
| RR2-06 P2 `.beads` edits | fixed: new gate 1a (Peer `Write`/`Edit`/`MultiEdit`/`NotebookEdit` inside `<cwd>/.beads`) and Bash gate (`.beads` plus `BASH_WRITE_RE`, `sqlite3`, `git checkout/restore/stash/reset/clean`); reads allowed. `MultiEdit` and `NotebookEdit` added to reviewer, explorer, verifier, code-reviewer, security-reviewer | `scripts/pre-tool-enforcer.mjs` | `RR2-06: a Peer cannot edit .beads ...`, `RR2-06: MultiEdit and NotebookEdit are denied for every read-only role ...` |
| RR2-08 P3 | fixed: `cleanup`, `defer`, `undefer` in `MASTER_ONLY` and in the subagent second layer. `sync`, `doctor` left allowed (not in the bar) | `scripts/pre-tool-enforcer.mjs` | `RR2-08: cleanup, defer and undefer are Master-only ...` (4 prefixes x 13 shapes) |
| RR2-11 P3 | fixed: `/^(?:--status=\|-s=?)?closed$/i` | `scripts/pre-tool-enforcer.mjs` | `RR2-11: Master br update -sclosed ...` |
| Docs | fixed: AGENTS.md Peer row and `.claude/CLAUDE.md` PreToolUse row say the Bash guard is a blocklist for ordinary commands and list what it does not see | `AGENTS.md`, `.claude/CLAUDE.md` | n/a |
| RR2-04 P2 (if budget) | fixed: after an ordinary program, the other tokens are scanned for `br`/`bd`; text programs (echo, printf, cat, grep, rg, sed, git, ls, cd, ...) and data heredocs are exempt; `-c '...'` style option values are scanned as commands | `scripts/bash-beads.mjs` | `RR2-04: a wrapper that is not in the list ...` (17 deny, 38 allow incl. git/grep/echo/cat/heredoc) |
| RR2-09 P3 (if budget) | fixed: `isBeadRead()`: `-h`/`--help`, `comments` (not `add/delete/...`), `dep/label/epic/query/history/config` with `list/tree/cycles/status/show/get`, `orphans`. Inline code stays loose (`python3 -c "print('br close')"` still denied) | `scripts/bash-beads.mjs`, `scripts/pre-tool-enforcer.mjs` | `RR2-09: help flags and read-only subcommands ...` |
| RR2-10 P3 (if budget) | fixed: Peer Bash on `~/.oh-my-beads`, `$HOME/.oh-my-beads`, `/home/*/.oh-my-beads`, `$OMB_HOME` with a write command or `find -delete` is denied; the project `.oh-my-beads/` is not touched | `scripts/pre-tool-enforcer.mjs` | `RR2-10: a Peer cannot write or delete under the user state home ...` |
| No regression | Master flows, Worker flows (MCP on 4 prefixes) and the allowed rows of the bypass table asserted | `test/run-tests.mjs` | `RR2 no-regression: Master and Worker flows ...` |

Files outside the owned list: none. Mr.Fast files unchanged. `NotebookEdit` was added next to `MultiEdit` in the read-only role lists (same hole, same tool family).

## Known limits (also in the PR body)

- A Peer-run script of 64 KB or less whose text mentions `br close`-like words is denied (in this repo: `node scripts/bash-beads.mjs`, `node scripts/pre-tool-enforcer.mjs`; `node --check` is exempt). Swept every `.mjs/.cjs/.sh` under `scripts`, `hooks`, `skills`: only those two.
- Not seen: `env -S`, a name built at run time, alias or function, `ssh host 'br close'` and other wrappers that take one quoted command without `-c`, a script over 64 KB or changed after the check, a non-`br`/`bd` tool that writes `.beads/*`.
- Not checked: a live Claude Code hook timeout, other shell-running tools outside the `Bash` matcher.

## Commands (cwd `/home/nhatsang/Working/Code/OhMyBeads`)

| Command | Exit | Result |
|---|---|---|
| `npm test` run 1 of 5 | 0 | `TOTAL: 519 \| PASSED: 519 \| FAILED: 0` |
| `npm test` run 2 of 5 | 0 | `TOTAL: 519 \| PASSED: 519 \| FAILED: 0` |
| `npm test` run 3 of 5 | 0 | `TOTAL: 519 \| PASSED: 519 \| FAILED: 0` |
| `npm test` run 4 of 5 | 0 | `TOTAL: 519 \| PASSED: 519 \| FAILED: 0` |
| `npm test` run 5 of 5 | 0 | `TOTAL: 519 \| PASSED: 519 \| FAILED: 0` |
| `claude-ocp plugin validate --strict .` | 0 | `Validation passed` (one ICON_MISSING directory warning, as before) |
| `node --check scripts/bash-beads.mjs` | 0 | |
| `node --check scripts/pre-tool-enforcer.mjs` | 0 | |
| `node --check test/run-tests.mjs` | 0 | |
| `node test/run-tests.mjs` in `/tmp/omb-old` (tree of `35efd22` with the new `test/run-tests.mjs`) | 1 | `TOTAL: 519 \| PASSED: 505 \| FAILED: 14` |

The 14 failing on 35efd22 (all new tests; the 505 old ones pass):

```
FAIL RR2-01: a padded inline-code command is denied within 2 s (looseScan has no exponential backtracking)
FAIL RR2-01: no other backtracking regex in the hook: padded rm options and a repeated state-bridge word finish within 2 s
FAIL RR2-07: the Worker may call ls (status ready) on every beads-village prefix; graph and the Master-only tools stay denied
FAIL RR2-02: an unknown program name before a write verb is denied after a wrapper, a shell keyword, and in $(...), ${...}, backticks
FAIL RR2-03: text piped or fed to a bare shell, eval or source is scanned
FAIL RR2-05: a script file a Peer runs is scanned (64 KB or less); write-and-run in one command is scanned whole
FAIL RR2-06: a Peer cannot edit .beads with a file tool or by Bash; reads, Master and Mr.Fast are untouched
FAIL RR2-06: MultiEdit and NotebookEdit are denied for every read-only role (verifier, reviewer, explorer, code-reviewer, security-reviewer)
FAIL RR2-08: cleanup, defer and undefer are Master-only on every prefix and every Peer shape
FAIL RR2-11: Master `br update -sclosed` and `-s=closed` are denied like `-s closed`
FAIL RR2-04: a wrapper that is not in the list no longer hides the CLI; text commands that only mention it stay allowed
FAIL RR2-09: help flags and read-only subcommands of command groups are allowed for a Peer; their write forms are not
FAIL RR2-10: a Peer cannot write or delete under the user state home (~/.oh-my-beads, $OMB_HOME); reads and the project .oh-my-beads stay allowed
FAIL RR2 no-regression: Master and Worker flows from the re-review stay allowed; Master close forms stay denied
```

Hook time on adversarial inputs (module call, new code): 100 000 `$x` after `env` 33 ms, 20 000 unterminated heredoc markers 25 ms, 100 000 `br ` 9 ms, 50 000 `br list;` 49 ms, `--aa` x5000 padding 2 ms.

Skipped or not checked: RR2-08 `sync`/`doctor`; the live-Claude-Code items above. Risk: the Bash guard stays a blocklist; the new token-wide scan can deny an unusual command that only has `br` or `bd` followed by a write verb as arguments (for example `make br close`).
