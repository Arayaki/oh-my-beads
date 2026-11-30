# R2 integrator report (fix-all)

Worktree `/home/nhatsang/Working/Code/OhMyBeads-fa-int`, branch `feat/fix-all`, base `origin/main` `508b534`. Main checkout: not switched; only this file written there.

**PR: https://github.com/Arayaki/oh-my-beads/pull/5** (non-draft, base `main`, MERGEABLE). Head when opened: `e1aba639043529c759f0327c718ad0ba3cd192fa`. This report is committed after that head (on the same branch), so the PR head moves by one docs commit. Not merged.

## 1. What merged

| Step | Commit | Result |
|------|--------|--------|
| `git merge --no-ff origin/feat/fa-g4` | `3bfd1fb` (lane head `ceb16ef`) | clean |
| `git merge --no-ff origin/feat/fa-f` | `bd0b462` (lane head `8d6ba41`, holds `feat/fa-e` `908562a`) | clean |
| `git apply --3way f-bash-beads.patch` | `f266699` | one conflict, the `ctx` literal in `beadCliCalls` (`scripts/bash-beads.mjs:785`), resolved as G4's fields plus `launchers: opts.launchers \|\| null`, the line in `r1-close-review.md` P2-1 |
| Fork pin, probe, session-start, doctor/setup/README, tests | `560f3a9` | see section 3 |
| AGENTS.md, CLAUDE.md, closed.md, reports | `e1aba63` | see section 5 |

No squash, rebase or history rewrite. Lane commit authors unchanged (fa-f and fa-e: a second address (see `git log --format=%ae`); fa-g4 and mine: `Arayaki <nhatsang.dev@gmail.com>`). No `Co-authored-by` (checked with `git log origin/main..HEAD --format=%B`). Files staged by name. The patch file is not committed (nothing reads it any more; the merge from fa-f had brought it in, I removed it in `e1aba63`).

## 2. The patch fix

After the patch, `fenceEscapeLaunchers` and `FENCE_LAUNCHERS` are in `scripts/bash-beads.mjs` (3 occurrences of `FENCE_LAUNCHERS`). Probe: `fenceEscapeLaunchers('sudo podman ps; echo docker')` returns `['podman']`.

## 3. Status of each P2 and P3 of `r1-close-review.md`

| Id | Status | Where |
|----|--------|-------|
| P2-1 patch conflict | fixed | `scripts/bash-beads.mjs:785`, commit `f266699` |
| P2-2 silent fail-open if the patch is lost | fixed | `scripts/pre-tool-enforcer.mjs:46` (named import) and `:530` (no `typeof`). `test/f-fence.test.mjs:320`, `:330` and the enforcer deny test below them have no skip path. Proof: with `fenceEscapeLaunchers` deleted from `bash-beads.mjs`, `node test/f-fence.test.mjs` is 16/23 (7 fail) and `pre-tool-enforcer.mjs` stops with `SyntaxError ... does not provide an export named 'fenceEscapeLaunchers'`; `npm test` exits 1 on that file (run-all fails on any failed file). The function was restored from a backup |
| P2-3 `onFailure: block` | kept, documented, tested | test `a crashed hook on a Bash call is blocked and the cause is named: non-zero exit through run.cjs, stderr names the missing module` (`test/r2-int.test.mjs`: the entry that matches `Bash` has `onFailure: "block"`; a copy of `scripts/` without `bash-beads.mjs` run through `run.cjs` exits non-zero and stderr names `bash-beads.mjs`). Claude Code's own block is not simulated. Docs: `README.md:187`, `skills/doctor/SKILL.md:62` (what to do), `AGENTS.md:64`. `hooks/hooks.json` untouched |
| P2-4 fence `allow` skips the permission prompt | stated, not tested live | PR text risk, `AGENTS.md:75`, README fence bullet (`README.md:188`). Live check is E2E-4 (R3). `br show` and `br ready` under the fence: not run by me; `br list` under the fence works (sweep below) |
| P2-5 `network.hosts` | fixed | `.claude-plugin/plugin.json` (`registry.npmjs.org`, `github.com`, `codeload.github.com`); `test/f-fence.test.mjs:247-249` extended; `test/r2-int.test.mjs` `plugin.json network.hosts names npm and the two GitHub hosts...` |
| P2-6 start check and package names | fixed | `.mcp.json:4`; `scripts/session-start.mjs:138` (`checkBeadsVillage`: `which` for `npx`, `git`, `python3`, `br`, warning names `Arayaki/mcp-beads-village`); new `scripts/mcp-probe.mjs`; `skills/setup/SKILL.md` (A4 at :111-, B1, tool list :474, table row); `skills/doctor/SKILL.md:92` (probe) and the `claude mcp add` line; `README.md:186` ("from GitHub, pinned to a commit; needs git, python3 3.10+, br"). Left alone as told: `package.json` keyword, marketplace tag, `test/guard.test.mjs` deny rows |
| P2-7 R3 order | not mine | R3 plan item. PR body says the fix round goes to this branch; whoever runs R3 reruns `npm test` x3 and validate after it |
| P2-8 R4 untracked collision | not mine | R4. Note for R4: `fix-all/f-bash-beads.patch` is no longer tracked on the PR, so it is not in the collision list; the 7 report files I added to `.oh-my-beads/history/fix-all/` now collide with the owner checkout's untracked copies of the same names (identical content, copied from there): `cmp` them, then remove |
| P3-1 docs seam, two-entry matcher | fixed | `AGENTS.md:64` (Hooks paragraph), `.claude/CLAUDE.md` PreToolUse row, README |
| P3-2 full 40-char sha | fixed | `.mcp.json` (the test requires `[0-9a-f]{40}`). Package has no `scripts`; recheck on each bump (npm runs `prepare` for git deps): not added to docs |
| P3-3 `FENCE_LAUNCHERS` is a boundary for an honest model | fixed | `AGENTS.md:68` (first fence bullet), `closed.md` section 8 row 15 |
| P3-4 `network.hosts` needs 2.1.328+ | fixed | `README.md` Installation line. `engines` floor `>=2.1.323` unchanged |
| P3-5 two author emails | left | Lane commits keep their authors, as told. My three commits use `nhatsang.dev@gmail.com`. PR body names both. The owner decides before merge |
| P3-6 reports and counts | partly | Reports committed as told (9 `/home/nhatsang/...` paths remain in them; `plan-review.md` and `spike-sandbox.md` are 31 KB each). Counts in AGENTS.md, README, CLAUDE.md come from the merged run (706) |
| P3-7 merge method | not mine | Use a merge commit, not squash: with a squash `git branch -d` refuses the `fa-*` branches. Not stated in the PR body |
| P3-8 `CLAUDE_PLUGIN_ROOT` rule in E2E | not mine | E2E-4 uses a project other than this repo (a limit in `AGENTS.md:57`) |

Also from the task: step 5 and 6 done (README and doctor hook-crash line, README 2.1.328 note); step 7 docs done (AGENTS.md, README.md, `.claude/CLAUDE.md`, closed.md: #14 text, PR3-03, PR3-04, 16a, section 7 N1-N8 with commit ids and test names, section 8 with 13 closed rows and 2 to-do rows). Doc notes of `e-report.md` and `g4-report.md` folded in: Peer file-tool rule, PowerShell, state-bridge `ignored`, N8 keyword, git allowlist sentence, boundary paragraph, `done(msg)` wording, relative paths in AGENTS.md (three lines rewritten to `${CLAUDE_SKILL_DIR}` form), test list.

## 4. Tests that fail on `508b534`

| File | Fails on `508b534` | Passes on head |
|------|--------------------|----------------|
| `test/r2-int.test.mjs` (mine, run in a detached worktree of `origin/main`) | 7 of 7 | 7/7 |
| `test/g4-bash-guard.test.mjs` (G4 `g4-report.md`) | 29 of 32 (3 pins) | 32/32 |
| `test/e-enforcer.test.mjs` (E) | 6 of 11 (5 controls) | 11/11 |
| `test/docs.test.mjs` (E) | 3 new tests: `docs: no skill, reference or agent file names a project-relative skills/<name>/ path`, `docs: every SKILL.md names its own references/ files through ${CLAUDE_SKILL_DIR}, and each one exists`, `docs: Master's Spawn Table passes the cross-skill paths that agent and skill files name` | 12/12 |
| `test/f-fence.test.mjs` (F) | cannot load (`scripts/fence.mjs` missing); by assertion on `908562a` per `f-report.md` | 23/23 |

Those G4/E/F numbers are the lanes' own runs (reports); I re-ran only `r2-int` on `508b534`.

## 5. Totals (merged head, `npm test`, run one after the other, no other load)

| Run | Total | Time |
|-----|-------|------|
| 1 | **706/706** | 102.4 s |
| 2 | **706/706** | 101.8 s |
| 3 | **706/706** | 101.8 s |

Files: docs 12, e-enforcer 11, e2e-fix 28, f-fence 23, g3-residuals 22, g4-bash-guard 32, guard 133, h-residuals 22, r2-int 7, run-tests 388, supervisor 28. Baseline `508b534` was 630. The docs edits were done before the three runs.

- `claude-ocp plugin validate --strict .`: `Validation passed`.
- Mr.Fast (`agents/executor.md`, `agents/fast-scout.md`, `skills/mr-fast`, `skills/fast-scout`): `git diff origin/main` over those paths is 0 bytes.
- Secret scan of the full diff against `origin/main` (372 KB: AWS, GitHub, `sk-`, Slack, PEM, JWT, npm, Google, Bearer, `key|secret|token|password = value`, and `.env`/`.pem`/`.key` names): no hit.

## 6. Probe output (scratch `HOME`, `npm_config_cache`, `BEADS_DIR` under `/tmp/r2probe`, removed after; `~/.claude`, `~/.beads`, `~/.oh-my-beads`, ports 8765 and 43128 not touched)

`node scripts/mcp-probe.mjs --timeout 30`, fresh npm cache, 2.1 s:

```
{"ok":true,"server":"beads-village","version":"1.6.5","protocol":"2025-06-18","tools":29}
```

`init {team:"oh-my-beads",leader:true}` twice on the same server (stdio, `tools/call`):

```
server {'name': 'beads-village', 'version': '1.6.5'}
init#1 {'ok': 1, 'team': 'oh-my-beads', 'is_leader': True, 'error': None}
init#2 {'ok': 1, 'team': 'oh-my-beads', 'is_leader': True, 'error': None}
```

## 7. Nearby inputs tested (hook level, merged code, scratch workspace with a real `br` 0.7.6 and a real bead)

Fence **off**, Worker: 19 of 19 denied: `br close`, `sh -c 'br close'`, `env -S 'br close ...'`, `sudo br update --status closed`, `nohup br close`, `timeout 5 br close`, `bash -c "br close"`, `git -c alias.x='!br close ..' x`, `git -c core.pager='br close ..' log`, `GIT_PAGER='br close ..' git log`, `git -c core.editor=...`, `echo x > .beads/issues.jsonl`, `rm -rf .beads`, `cp /etc/hostname .beads/h`, `tmux new -d 'br close ..'`, `echo 'br close ..' | at now`, `HOME=/tmp/x git x`, `xargs -I{} br close {} <<< id`, `find -exec br close id \;`. Also denied: a reviewer seat's `br close`, a Worker's `PowerShell`. Allowed (11 of 11): `br list`, `br show id`, `ls .beads`, `cat .beads/issues.jsonl`, `git status`, `git -c user.name=x log`, `npm test`, `HOME=/tmp/x npm test && git status`, `echo br close b1`, `git log --grep 'br close'`, `docker ps` (fence off). Master `ls` allowed. Bead still open afterwards.

Fence **on** (Landlock), 10 spellings the blocklist cannot read, command executed as the hook rewrote it: `P=b;Q=r;$P$Q close id` and `a=br; $a update id --status closed` were denied by the hook (it reads them); the other 8 ran in the fence and none changed anything: `d=beads; touch ./.$d/x` (exit 1), `d=beads; cd .$d && echo x > issues.jsonl` (1), `cd .b*; echo x > issues.jsonl` (1), `python3 -c "...os.system(chr(98)+chr(114)+' close id')"` (python exit 0, bead stays open), `cp $(command -v br) /tmp/brcopy-r2 && /tmp/brcopy-r2 close id` (7), base64-built `.beads` name write (1), `GIT_DIR=/tmp/none git status; d=beads; rm -rf .$d` (1), `mv .$d .${d}2` (1). Bead `open`, `.beads` listing intact, fenced `br list` prints the bead. Launchers under the fence: `docker ps`, `systemd-run --user id`, `ssh localhost id`, `sudo podman ps`, `tmux new -d x` denied with `FENCE:`; `a=docker; $a ps` passes (the documented limit, `closed.md` section 8 row 15).

Also tested by `test/r2-int.test.mjs`: session-start with only `which` on PATH names the fork and all four programs; with `npx git python3 br` present it is silent; `mcp-probe` against a fake server: ok, wrong `serverInfo.name`, zero tools, a command that does not exist, a server that exits with `enoent spawn git` on stderr, a server that hangs (1 s timeout).

## 8. Not done or not checked

- `br show` and `br ready` under the fence, the permission prompt with the fence on in an interactive session, bwrap for real, Monitor rewrite live, PowerShell on Windows: E2E-4 / R3.
- I did not re-run the lanes' own fail-before runs (G4, E, F); the numbers are from their reports.
- The pin was not run through Claude Code's own MCP launcher (cold start inside the MCP timeout): only through `mcp-probe.mjs` and a stdio client.
- Risks: `onFailure: "block"` closes every shell and beads call in any project on a hook crash or timeout; the fence's `allow` skips the permission prompt for a fenced Peer Bash call. Both are in the PR body.
