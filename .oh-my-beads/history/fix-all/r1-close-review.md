# R1 close review (reviewer, report only)

Checked: origin/main 508b534, fa-g4 ceb16ef, fa-f 8d6ba41 (holds fa-e), `f-bash-beads.patch`, the R2-R4 plan. Temp worktrees in `/tmp`, removed. Repo not edited.

**Count: P1=0, P2=8, P3=8.** Every P2 is a small fix.

## What I ran

| Step | Result |
|---|---|
| Trial merge 508b534 + fa-g4 + fa-f | Clean, no conflict. |
| `git apply f-bash-beads.patch` on G4's `scripts/bash-beads.mjs` | **Fails** (`patch failed: scripts/bash-beads.mjs:625`). `git apply --3way` leaves one conflict (P2-1). |
| `npm test` once, merge + patch, one line resolved | 699/699 in 105 s (630 base + 14 E + 32 G4 + 23 F). |
| `claude-ocp plugin validate --strict .` | Passed (only ICON_MISSING warning). |
| New tests run on 508b534 | e-enforcer 6/11 fail, g4 29/32 fail, docs 3/12 fail, f-fence cannot load. The passing ones are "stays allowed" controls. |

## 1. Trial merge and the patch

**P2-1 `scripts/bash-beads.mjs:778` (G4 head), the patch hunk at `beadCliCalls`.** G4 added `bareShell: false, stdinFiles: null` to the `ctx` literal. The patch edits the same line. The other hunks apply. Fix: the integrator keeps G4's line and appends one field:

```js
const ctx = { cwd: opts.cwd || process.cwd(), files: new Set(), reads: 0, full: false, runsFile: false, envDoubt: false, sawGit: false, bareShell: false, stdinFiles: null, launchers: opts.launchers || null };
```

I probed the patched `fenceEscapeLaunchers` on 24 spellings: it finds `sudo podman`, `timeout 5 tmux`, `sh -c 'ssh h'`, `env -S`, `(docker ps)`, here-strings, `xargs`, `find -exec`, and ignores `echo docker`. It misses run-time names (`a=docker; $a ps`); see P3-3.

**P2-2 silent fail-open if the patch is lost.** `scripts/pre-tool-enforcer.mjs:47` imports `* as BASH_BEADS`, and `:531` does `typeof BASH_BEADS.fenceEscapeLaunchers === "function" ? ... : []`. With no patch, the launcher deny does nothing and no test fails: `test/f-fence.test.mjs:321-333` prints `SKIP launcher patch tests` when the patch does not apply (exactly the case on G4's file), and `npm test` stays green (20 tests run, not 23). Fix: after the patch, make it a named import, drop the `typeof` fallback, and make the 3 launcher tests unconditional (no `skip` path). Then a lost patch fails the build.

## 2. Seams between lanes

No double deny, no renamed function:

- E and F only call `beadCliCalls`, `isBeadRead`, `isHelpCall`, `beadsWriteTarget`; G4 kept all four.
- F's launcher list overlaps G4's `STRING_RUNNERS` (`tmux`, `ssh`, `at`, ...). They act at different times: G4 denies bead commands inside them; F denies the launcher itself, only with `enforce.fence: on` (default off). No path denies twice with two messages.
- `hooks/hooks.json`: E added `PowerShell`, F split the entry. Merges clean; the pins (`test/guard.test.mjs:1346`, `test/run-tests.mjs:5145`, `test/f-fence.test.mjs:236-243`, `test/docs.test.mjs:153`) pass.

**P3-1 docs seam.** E's doc note 3 gives the old single matcher. After F there are two entries (`Bash|Monitor|PowerShell|mcp__.*beads.*` with `onFailure: "block"`, and `Write|Edit|MultiEdit|NotebookEdit|Agent|AskUserQuestion`). AGENTS.md and README must use F's form.

**P2-3 `onFailure: "block"` closes every Bash, Monitor and beads call on a hook failure, for every project that has the plugin enabled** (`hooks/hooks.json:37-47`, hook timeout 5 s). The hook runs before it knows if a Mr.Beads session is active. A slow host (G4: 5 MB shapes take 1.2-1.5 s at load 5-7), a missing `node` or a crash now refuses a plain `ls`. Before it failed open. No test covers the slow case and no doc tells the user. Fix: one test (hook crash: call blocked, cause named) and one README/doctor line. R3 tries it once (section 6).

**P2-4 the fence `allow` with `updatedInput` skips the permission prompt** for every fenced Peer Bash call (`scripts/pre-tool-enforcer.mjs:520-551`). The code comment says ask rules still apply; untested. Fix: R3 checks it live and the PR text states the result. Also run `br show` and `br ready` under the fence: only `br list` was run live (SQLite WAL may write `.beads/*-shm`).

## 3. Fork pin

Scratch HOME and npm cache in `/tmp`; cleaned.

| Check | Result |
|---|---|
| `npx -y github:...#4a5669f --version` | exit 0, **prints nothing** (no flag handling). Cold start 6.6 s. |
| stdio `initialize` | answers: server `beads-village` 1.6.5, protocol 2025-06-18. `tools/list`: 29 tools (no `batch`). |
| `init {team:"oh-my-beads",leader:true}` twice | both `{"ok":1,...}`, same agent id. `ls ready` ok. F3 is fixed on the pin. |
| No `br` on PATH | the server starts and lists tools; every call returns `br CLI not found. Install br (beads_rust)...`. |
| No `git` on PATH | **fails**: `npm error enoent ... spawn git`. |
| Resolved | sha `4a5669f8ebcc1c759ed7de96bcf21dd9ce73996e`, tarball from `codeload.github.com` (https); also `registry.npmjs.org`. |

Needs: `npx`, `git`, `python3` (3.10+), `br` on PATH for tools to work.

**P2-5 `.claude-plugin/plugin.json` `network.hosts`** has only `registry.npmjs.org` (F, line 24). With the pin it must add `github.com` and `codeload.github.com`; extend `test/f-fence.test.mjs:247-249`. See P3-4 for the version floor.

**P2-6 the start check names the wrong package and checks the wrong thing.** Files that name the npm package:

| File:line | Text |
|---|---|
| `.mcp.json:4` | `"args": ["-y", "beads-village"]` |
| `scripts/session-start.mjs:136-146` | `which beads-village`, then `npx beads-village --version`, warning says `npm install -g beads-village` |
| `skills/setup/SKILL.md:111,114,118,261,263,474,495` | `npx -y beads-village --version`, "downloads from npm" |
| `skills/doctor/SKILL.md:85,197` | `Verify npx -y beads-village --version works`; `claude mcp add beads-village -- npx -y beads-village` |
| `README.md:186` | "`npx -y beads-village` ... downloads the `beads-village` package from the npm registry" |
| `package.json:32`, `marketplace.json`, `test/guard.test.mjs:812` | keyword, tag, Peer deny rows: leave |

Keep the server key `beads-village`, so tool names (`mcp__plugin_oh-my-beads_beads-village__*`) and all hooks stay. Fix: (a) `session-start.mjs` would still run the **unpinned npm package** (1.6.4, with the F3 bug) each session; replace with `command -v npx git python3 br`. (b) `--version` is no start check on the fork. Use an `initialize` probe (expect `serverInfo.name == "beads-village"`, 29 tools, 30 s timeout) in doctor and in R2. (c) Update the rows above; README says "from GitHub, pinned to a commit".

**P3-2** use the full 40-char sha in `.mcp.json`. The package has no `scripts`; re-check on each bump (npm runs `prepare` for git deps).

## 4. Done-when coverage

| # | Met by branches and plan? | Gap |
|---|---|---|
| 1 | Yes for N1-N7 (G4, tests above), N8, F4, PowerShell, P2-3 Peer file writes (E), core.pager, core.editor, sshCommand, fsmonitor, credential.helper, diff.external, hooksPath, include.path and 8 more keys, r5-verify Check 2 (48 rows, 36 allowed on 508b534), PR3-03 per file type (3 docs tests fail on 508b534). | The closed-with-reason items have no test by design. They need `closed.md` s8 rows (below). |
| 2 | Yes: fence, `fenceStep`, `unwrapFence`, `onFailure`, doctor A13, 23 tests, live `br list` passed, `.beads` write denied. | P2-2 (launcher tests can skip), P2-4 (live checks). bwrap cannot run on this host; only Landlock is exercised. |
| 3 | Plan covers it (699 now). | R2 pastes the 3 totals. |
| 4 | R3. | See section 6. |
| 5 | R3. | P2-7. |
| 6 | R3. | P3-7 merge method. |
| 7 | R2. | P2-5, P2-6, P3-2. The "start check" must be the initialize probe. |
| 8 | R4. | P2-8 (untracked collision). |

N-items and rows with no test that fails on 508b534: **none among the fixed ones.** Rows needing `closed.md` s8: `done(msg=...)` (E note 7), msg-name sweep (E note 8), `GIT_DIR`, `git -C`, `--git-dir`, `.git/config` written by a program, `PATH`, `GIT_EXEC_PATH`, Bash-side `.beads` symlink, run-time path forms (`at now < $PWD/f`), `cat f | sh`, a program the Peer writes and runs, PowerShell not live-testable on Linux. Also update s7 rows N1-N8 (fixed, commit ids, test names) and s6 rows PR3-03, PR3-04 ("Not done: core.pager ..." is now fixed by `8ac4297`).

## 5. Secret scan

Scanned both branch diffs and the 7 report files (275 KB) for AWS, GitHub, `sk-`, Slack, PEM, JWT, npm, Google, Bearer and `key|token|password = value` patterns. **No secret found.** No `.env` or key file in the diffs.

**P3-5** The fa-f commits are `Arayaki` with a second address (see `git log --format=%ae`); fa-g4 and main use `Arayaki <nhatsang.dev@gmail.com>`. Two private emails will sit in a public PR. No `Co-authored-by` trailer anywhere. Decide one before the PR (the integrator's own commits too).

**P3-6** Reports hold 9 `/home/nhatsang/...` paths (not secrets); `plan-review.md` and `spike-sandbox.md` are 31 KB each. Commit only what the PR needs. AGENTS.md test counts are stale (585): use the merged run.

## 6. R2 and R3 flaws

**P2-7 order of R3.** "E2E-4 on the PR head, a fresh review in parallel, one fix round, then merge": the fix round changes the head, so the merged code was not the code E2E-4 ran. Fix: say in the plan that after the fix round R3 reruns `npm test` x3 and validate, and the E2E questions whose code changed (name them from the fix diff), or accept the old run in writing in the PR.

**P2-8 R4 pull will fail, and a forced one loses evidence.** Local `main` is aaa6357 (24 behind) with 303 untracked files. 8 share a path with tracked files on `origin/main` (`.oh-my-beads/history/residuals/{e2e-3-report,g3-report,h-report,plan-review,pr4-review,r1-close-review,r4-verify,r5-verify}.md`); `fix-all/f-bash-beads.patch` joins them after fa-f merges. `git pull` stops with "untracked working tree files would be overwritten". Fix: R4 backs up `.oh-my-beads/history/` and `.beads/` to `~/.kiro/crew/workspace/reports/...`, removes only the 9 colliding files after a `cmp` with the tracked copy, then `git pull --ff-only`. Never `reset --hard` or `clean -fd`. The 11 worktrees are clean; 8 (fu-*, followups-e2e, res-*, residuals) are ancestors of `origin/main`, so `git worktree remove` works without `--force`. fa-e, fa-f, fa-g4 only after the PR merges.

**P3-7** With a squash merge `git branch -d` refuses the fa-* branches. Name the merge method.

**E2E-4 checks the plan misses** (add to the question list):

1. Fence on: Peer `br list`/`show`/`ready`; a `.beads` write denied; Peer `docker`/`tmux` denied (P2-2, P2-4). Landlock only on this host.
2. A Peer permission prompt with fence on (P2-4).
3. Hook failure under `onFailure: block`, also in a non-OMB project (P2-3).
4. `init` twice on the pinned fork through the plugin MCP name (stdio: both ok); Master carries on.
5. PowerShell does not exist on Linux: the Peer deny is simulated only. Say so.
6. Peer file tool on `<cwd>/.mcp.json`, `.claude/settings.json`, OMB_HOME: denied. If the E2E project is this repo under `--plugin-dir`, E's `CLAUDE_PLUGIN_ROOT` rule blocks a Worker from editing `scripts/` (P3-8); use a separate project.
7. Cold start of the pinned server inside the MCP timeout (6.6 s here), then warm.
8. E2E-1b (U3, U11) with `supervisor.at = ["gate","round"]`.
9. `village_tui` is not in `MASTER_ONLY` (`scripts/pre-tool-enforcer.mjs:62`): a Peer may start the TUI. Add or close in s8.

## Other P3

- **P3-3** `FENCE_LAUNCHERS` is a name blocklist: run-time names pass, and so do `kubectl`, `unshare`, `bwrap`, `curl --unix-socket` to a daemon. Write "a boundary for an honest model" next to the list in s8 and in the AGENTS.md fence paragraph.
- **P3-4** `network` in `plugin.json` is stripped (warning) before Claude Code 2.1.328; `engines` says `>=2.1.323`. Raise the floor or note it.

**Final count: P1=0, P2=8, P3=8.**

Not checked: live Claude run, bwrap, Windows, fork test suite, `npm test` x3 (ran once).
