# PR #2 fix 2: RR-01..RR-07

Base: `7db3490` (reviewed in `pr-rereview.md`). Author Arayaki, no co-author trailer. Mr.Fast files, `keyword-detector`, `prompt-leverage` are not in the diff. W strings are unchanged.

## Rows

| ID | Sev | Result | Files | Test | How |
|---|---|---|---|---|---|
| RR-01 | P1 | fixed | `scripts/bash-beads.mjs` (new), `scripts/pre-tool-enforcer.mjs` (gate 2 replaces `CLOSE_BYPASS_RE`) | `RR-01: a Peer cannot close, create, ...` (74 commands x worker, verifier), `RR-01: read-only ...` (35 Peer reads, 4 Master allows, 6 Master denies), `RR-01: Mr.Fast is untouched`; the old `close bypass` test now expects `BEAD-AUTHORITY` for a Worker | A small shell tokenizer, not a regex over the text. It strips quotes and escapes, splits at `; & \| ( ) { } newline` and backticks, skips env assignments and wrappers (`env sudo nohup time timeout xargs npx pnpm dlx npm exec ...`), skips the CLI's global flags (`--json -q --db X --actor X ...`), and looks inside `sh -c`, `eval`, here-strings, `$(...)`, backticks, `find -exec` and inline `python -c` / `node -e`. A Peer (hook `agent_id`) is denied any `br`/`bd`/`beads-village` call whose subcommand is not in the read list (`list show ready blocked search stats status count graph version where info stale lint changelog capabilities robot-docs schema help`), so an unknown or new subcommand is denied on doubt. A program name held in a variable (`$BR close`) followed by a write verb is denied. Master keeps `CLOSE-BYPASS` for `close`, `done`, `delete` and `update ... closed`, now in any spelling. |
| RR-02 | P2 | fixed | `scripts/pre-tool-enforcer.mjs` (`STATE_BRIDGE_WRITE_RE`, gate 1b) | `RR-02: state-bridge write/clear with options before the verb, ...` | The verb may follow options: `/state-bridge\.cjs\b[^\n;&\|]*\b(?:write\|clear)\b`. A path containing `.oh-my-beads/projects` counts as the state root (globs, `~`). `state-bridge.cjs` itself is unchanged: `--active false` is the Master cancel flow (`skills/cancel`, `skills/master`), so the hook is the guard. |
| RR-03 | P2 | fixed (cause) | `scripts/supervisor-launch.mjs` | `RR-03: a stale wrapper of a deleted supervisor.json ...` (fails before: "new run 1 must stay running, got FAILED") | Each run gets a random `token` (stored in `supervisor.json`, passed to the wrapper as `OMB_RUN_TOKEN`). `finishRun` and the wrapper's pid write ignore a run whose token differs, and the wrapper exits at start when its run is gone or has another token. A wrapper that outlives a deleted and recreated `supervisor.json` can no longer end the new run with the same number. No retry or longer sleep. |
| RR-04 | P3 | follow-up | `scripts/review-state.mjs` (`HASH_SKIP_DIRS`) | | Over 5 lines: needs a `git check-ignore` call per candidate directory and a git fixture in the tests. In the PR body. |
| RR-05 | P3 | fixed | `scripts/review-state.mjs` (`parsePlanSeats`) | `PR-04/RR-05: any unknown seat token rejects the plan ...` | Any unknown seat token now rejects the plan (was: only all-unknown). Text in parentheses (`verifier (R2)`) is ignored so a comment is not a typo. |
| RR-06 | P3 | fixed (doc) | `.claude/CLAUDE.md` (PreToolUse row) | | One sentence: a beads server registered without `beads` in its name never reaches the hook. |
| RR-07 | P3 | follow-up | | | PR-09, PR-12, PR-13, PR-16, PR-20 were already follow-ups 7-11 in the PR body. |

Also changed: `AGENTS.md` (Peer row: the denial covers `br`/`bd` through Bash; enforcer description; script list; 505 tests), `.claude/CLAUDE.md` (test count 505, the same PreToolUse row). Residual named in `bash-beads.mjs`, `.claude/CLAUDE.md`: a script file (`node x.js`), a direct edit of `.beads/issues.jsonl` or `beads.db`, and a variable program name without a write verb are not seen.

## Bypass variants tested (RR-01), all denied for a Peer

- Global flags before the subcommand: `br --json close`, `br -q close`, `br --db x.db close`, `br --actor bob --json close`, unknown flag with value (`br --weird x close`).
- Other writes: `update -s closed`, `update --status closed`, `update --assignee`, `delete`, `reopen`, `create`, `add`, `q`, `bd create`, `dep add`, `comments add`, `sync`, `config set`, `defer`, bare `close`.
- Case and path: `BR close`, `/usr/local/bin/br`, `~/.cargo/bin/br`, `./node_modules/.bin/br`, `'br' close`, `b""r close`, `\br close`.
- Env and wrappers: `env FOO=1 br`, `FOO=1 BAR=2 br`, `sudo -u bob br`, `nohup ... &`, `timeout 5 br`, `time`, `command`, `exec`, `xargs`, `npx br`, `npx -y beads-village done`, `npx beads-village add`, `npm exec -- br`, `pnpm dlx br`.
- Nesting and chaining: `sh -c`, `bash -c`, `bash -lc`, `eval 'br close'`, `eval br close`, `sh -c 'sh -c "br close"'`, `&&`, `;`, `||`, `|`, `( )`, `{ }`, `$( )`, `"$( )"`, backticks, `find -exec`, newline, `bash <<< "..."`, heredoc.
- Inline code: `python3 -c "os.system('br close')"`, `python3 -c "subprocess.run(['br','close','b1'])"`, `node -e "execSync('br create x')"`.
- Variable program: `$BR close b1`, `"$BR" create x`.
- Peer reads that stay allowed: `br list`, `br --json list`, `br list --json`, `br show`, `br ready --json`, `br blocked`, `br stats`, `br count`, `br search`, `br graph`, `br version`, `br --version`, `br --help`, bare `br`, `bd list`, `bd show`, `br --db x.db list`, `br --actor me --json ready`, `npx br list`, `env X=1 br show`, `sh -c 'br list --json'`, pipes to `head` / `jq`, `git log --grep br`, `echo br close`, `grep -rn 'br close' docs`, `npm test`, `cat .beads/issues.jsonl`.
- RR-02: `state-bridge.cjs --session-id s1 write --active false`, `--active false write`, `--session-id s1 clear`, `rm -rf ~/.oh-my-beads/projects/*/sessions`, `echo '{}' > .../.oh-my-beads/projects/abc/sessions/s1/session.json`. Reads (`read`, `list`, `ls ~/.oh-my-beads/projects`) and the Master cancel call pass.

## Reproduction before the fix

Simulated hook stdin (`node scripts/pre-tool-enforcer.mjs`, session `mr.beads`, `agent_type: oh-my-beads:verifier`, `agent_id` set) against `7db3490`: 35 of the 112 RR-01 checks failed (bypasses allowed or reads wrongly handled); against this head: 0. RR-02: 4 of 5 write spellings allowed on `7db3490`, all denied now. New tests run against the `7db3490` scripts: `node test/run-tests.mjs` => 500 passed, 5 failed (`close bypass`, `RR-02`, both `RR-01` tests, `RR-03`).

## Checks

| Command | Result |
|---|---|
| `npm test` (`node test/run-tests.mjs`) run 1..5 in a row | exit 0 x5, each `TOTAL: 505 \| PASSED: 505 \| FAILED: 0` |
| `claude-ocp plugin validate --strict .` | `Validation passed`, exit 0 |
| `node --check` on `scripts/bash-beads.mjs`, `pre-tool-enforcer.mjs`, `supervisor-launch.mjs`, `review-state.mjs`, `test/run-tests.mjs`, and every other `scripts/*.mjs\|cjs` | ok |
| Mr.Fast files in `git diff --name-only` (`executor`, `fast-scout`, `mr-fast`, `keyword-detector`, `prompt-leverage`) | none |

## Not checked

RR-03 is covered by a deterministic stale-wrapper test, not by a load test. Live Supervisor run and `br` re-import of a hand-edited JSONL are still unchecked.

Pushed: fixes, tests and docs in `c5149bc7882eb01c3fe6e296ef4d4a59a9f3ff74` (`origin/feat/slp-workflow`, fast-forward from `7db3490`). This log was added to that commit's successor, which only edits this file; its sha is the PR head and is in the report artifacts.
