# P1.10 CC baseline vs candidate (ohmybeads-ic3, fix round 2)

AC3 amendment gate: no new failures against the recorded 758/760 at 0e4f758b.
Allowed failures: f-fence "r4-verify P1-1" (needs setfacl/xattr) and npm210 "P2-1 inbox"
(scans the gitignored mcp-beads-village-ref/).

## Candidate (working tree, after the last edit)

| Command | Exit | TOTAL | PASSED | FAILED |
|---|---|---|---|---|
| `npm test` | 1 | 760 | 758 | 2 |
| `npm run test:pi` | 0 | 256 | 256 | 0 |

Failing tests in `npm test` (both on the allowed list):
- f-fence.test.mjs: `fence (r4-verify P1-1, the 3-step repro): setfacl, setfattr and python setxattr ...` (39/40)
- npm210.test.mjs: `P2-1: inbox(unread=true) without all=true appears only where the Supervisor relay is read (master, supervise)` (24/25)

No new failure. `git diff hooks/` is empty.

## Baseline 0e4f758b (clean export)

Export: `git archive 0e4f758b | tar -x -C ~/.cache/omb-p0`, then `node test/run-all.mjs` there.

| Command | Exit | TOTAL | PASSED | FAILED |
|---|---|---|---|---|
| `node test/run-all.mjs` | 1 | 760 | 759 | 1 |

Failing test:
- f-fence.test.mjs: `fence (r4-verify P1-1, the 3-step repro) ...` (39/40)

Why 759 and not the recorded 758: the export omits the gitignored `mcp-beads-village-ref/`,
so npm210 "P2-1 inbox" passes there. In the working repo that directory exists and the test
fails on the candidate. The recorded baseline of 758/760 at 0e4f758b (from the AC3 amendment)
includes that failure; this worker did not rerun 0e4f758b in the working repo. The candidate's
failure set equals the baseline's failure set plus that one environment-dependent test.

## Note on an earlier export

A first export under `/tmp/p0` gave 756/760 (4 f-fence failures: the P1-1 fence tests that
rewrite OMB_HOME, the review repro, r3-verify and r4-verify). The cause was not investigated; the
only difference from the second run is the export location (`/tmp` vs `$HOME`). That run is
recorded for transparency and not used as the baseline; the export was redone under `$HOME`.
