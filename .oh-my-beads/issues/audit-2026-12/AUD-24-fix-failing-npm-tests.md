# AUD-24: Fix the 2 failing npm test suites (f-fence.test.mjs on bwrap hosts & npm210.test.mjs untracked dir scan)

- **Ticket ID:** `AUD-24`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.24`
- **Priority:** `P2`
- **Type:** `bug`
- **Workstream:** `E — Test Suite & Shared Core / Pi-Extension Bugs`
- **Labels:** `audit, tests`
- **Depends On:** `none`
- **Risk:** `R1`
- **Disposition:** `Engineer`

## Problem & Evidence
Running `npm test` currently fails 2 out of 760 tests on a Linux host with user namespaces enabled and local reference/subagent directories present:
1. **`test/f-fence.test.mjs:534-558` (`r4-verify P1-1`):** Line `554` runs `syscall(425, 1, 0)` (`io_uring_setup`) and asserts exit code `7` (`EPERM` from Landlock's seccomp filter). On Linux hosts where user namespaces work, `scripts/beads-fence.py` selects `bwrap` (`--ro-bind` enforces read-only chmod/xattr natively without installing seccomp). Under `bwrap`, `io_uring_setup` returns `EFAULT` instead of `EPERM`, so line `554` exits `0` and fails the test (`AGENTS.md:88` noted `bwrap` was previously tested with a stub only).
2. **`test/npm210.test.mjs:82-109` (`P2-1`):** `docFiles()` walks the entire repository root excluding only `node_modules`, `.git`, `.test-workspace`, `.oh-my-beads`, `test`, and `.beads*`. It therefore scans untracked `.pi-subagents/artifacts/*.md` and gitignored reference repo `mcp-beads-village-ref/AGENTS.md`, failing `P2-1: inbox(unread=true) without all=true`.

## Scope
### In Scope
- `test/f-fence.test.mjs:534-565`
- `test/npm210.test.mjs:81-91`

### Out of Scope
- Fence production code changes (`AUD-13`)

## Locked Design Decision
In `test/f-fence.test.mjs:554`, run the `io_uring_setup` seccomp row explicitly via `--backend landlock` (when `landlock_abi() >= 1`), keeping `setfacl`/`setfattr`/`os.setxattr` on the auto-picked backend (`bwrap` on userns-enabled hosts) so BOTH backends are verified. In `test/npm210.test.mjs:82-90`, exclude `.pi-subagents`, `*-ref`, `.cartographer`, `.omc`, `.agents`, `.factory` from `docFiles()`.

## Implementation Plan
1. In `test/f-fence.test.mjs:554`, run the `io_uring_setup` seccomp row explicitly via `--backend landlock` (when `landlock_abi() >= 1`), while keeping the `setfacl`/`setfattr`/`os.setxattr` rows running against the default auto-picked backend — verifying **both** `bwrap` and `landlock` cleanly on userns-enabled hosts.
2. In `test/npm210.test.mjs:82-90`, exclude non-plugin / gitignored directories (`.pi-subagents`, `*-ref`, `.cartographer`, `.omc`, `.agents`, `.factory`) — or scan only the shipped plugin docs (`skills/`, `agents/`, `AGENTS.md`, `README.md`).

## Invariants & Guardrails
- **Test-only change:** Do NOT relax production fence or `npm210` rules in this bead — only fix the test harness backend selection and untracked-dir filter.

## Impacted Tests & Fixtures
- **Update intentionally:** `test/f-fence.test.mjs:554`, `test/npm210.test.mjs:82-90` (turns both from FAIL to PASS).
- **Must stay green:** All 758 already-passing tests in `npm test` (total `760/760`).

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `node test/f-fence.test.mjs` on Linux host with `bwrap` | `40/40` passed (both `bwrap` and `--backend landlock` verified) |
| `node test/npm210.test.mjs` with `.pi-subagents/` and `mcp-beads-village-ref/` present | `25/25` passed |

## Verify Commands
```bash
node test/f-fence.test.mjs && node test/npm210.test.mjs
npm test
```

## Acceptance Criteria
- [ ] `node test/f-fence.test.mjs` passes `40/40` on Linux hosts where `bwrap` is active (AND continues to pass on Landlock-only hosts).
- [ ] `node test/npm210.test.mjs` passes `25/25` even when `.pi-subagents/` and `*-ref/` directories exist in the workspace.
- [ ] `npm test` exits `0` (`760/760` passed).

Risk: R1
Disposition: Engineer
