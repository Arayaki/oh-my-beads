# P1.10 review — ohmybeads-ic3, round 2

Candidate: the six CC shells `scripts/{post-tool-use-failure,post-tool-verifier,pre-compact,session-end,subagent-stop,subagent-tracker}.mjs`, `test/pi/core.test.mjs` (untracked), `test/pi/run.mjs`, `.oh-my-beads/history/pi-port/baseline-p110.md` (untracked). Index empty. `git diff hooks/` empty. HEAD `61c4bf3a`.

## Prior findings

- P1-1 RESOLVED. AC3 amendment is "no new failures" against the recorded 758/760 at `0e4f758b`. `baseline-p110.md:7-18` records the candidate as `npm test` exit 1, 760/758/2, and names exactly the two allowed failures (f-fence r4-verify P1-1; npm210 P2-1 inbox), plus `npm run test:pi` exit 0, 256/256. It also records why a clean export of `0e4f758b` scores 759 (`baseline-p110.md:20-29`). This review did not rerun `npm test`.
- P2-1 RESOLVED. Each shell parses into `data`, sets `parsed`, and reads `data.cwd` only after a good parse (`scripts/post-tool-use-failure.mjs:22-26`, `post-tool-verifier.mjs:32-36`, `pre-compact.mjs:22-26`, `session-end.mjs:26-30`, `subagent-stop.mjs:31-35`, `subagent-tracker.mjs:27-31`). Probed: stdin `null` is exit 1, empty stdout, `TypeError: Cannot read properties of null`; the message and top frame match an export of `0e4f758b` on all six (0 diffs). `test/pi/core.test.mjs:491-501` pins `null: crash` for the six, and `:519` asserts the TypeError.
- P2-2 RESOLVED. `test/pi/core.test.mjs:152-160` walks `scripts/core` recursively and `node --check`s every `.mjs`; `:106-148` `scan()` blanks comments, strings and templates before matching. Probed: a string holding `process.env` and `` `pre ${process.env.X}` `` both report "names process".
- P2-3 RESOLVED. `test/pi/run.mjs:22-23` sets `wantLive` only for `test/pi/live` itself or a path inside it, and `:34` skips that dir otherwise. Probed: a sibling `live-extra/` runs on the default scope and is not treated as live; `live` runs only the live file.

## Findings

None.

## AC table

| AC | Verdict | Evidence |
|---|---|---|
| 1 core.test.mjs passes | met | `node --test test/pi/core.test.mjs`: 33 pass, 0 fail |
| 2 static check passes | met | `test/pi/core.test.mjs:152-169`; the two static tests passed |
| 3 no new CC failures; green test:pi | met | `baseline-p110.md:9-18`; this review: `npm run test:pi` exit 0, 256/256 |
| 4 git diff hooks/ empty | met | `git diff --numstat -- hooks/` is empty |
| 5 CC failure-path fixtures | met | `test/pi/core.test.mjs:477-532`; all 11 shells, 6 inputs, pinned and executed |
| 6 no runner change | met | `git status` shows no `test/run-all.mjs` or `package.json` change |
| 7 seam + no pi discovery + hooks | met | seam tests passed; `test/pi/core.test.mjs:537-548`; hooks diff empty |
| non-null CC output == HEAD | met | 36 rows over the six shells vs `git archive HEAD`: 33 byte-identical; the 3 `subagent-tracker` rows differ only by the `unknown-<ms>` timestamp |

REVIEW RESULT: APPROVE P1=0 P2=0 P3=0
