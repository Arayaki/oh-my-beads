# AUD-13: Fix Fence Landlock ABI 1/2 truncate + config.mjs fail-open on bad JSON, bwrap realpath & DeprecationWarning

- **Ticket ID:** `AUD-13`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.13`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `C — Hook Fail-Closed, Role Authority, Bash Guard, Fence & Supervisor`
- **Labels:** `audit, fence, security`
- **Depends On:** `none`
- **Risk:** `R3`
- **Disposition:** `Engineer`

## Problem & Evidence
Five concrete security and reliability issues exist in the OS fence (`scripts/beads-fence.py`, `scripts/fence.mjs`) and config loader (`scripts/config.mjs`):
1. **Landlock ABI 1/2 `truncate(2)` escape + `config.mjs` fail-open on corrupted JSON:**
   - `scripts/beads-fence.py:79,161-162` accepts `landlock_abi() >= 1` (Linux 5.13–6.1), where `TRUNCATE` is only handled on `abi >= 3` (Linux 6.2+) and `truncate`/`ftruncate` are not in seccomp `CHMOD_FAMILY`.
   - A fenced Peer on Linux 5.13–6.1 can run `truncate -s 0 ~/.oh-my-beads/config.json`.
   - `scripts/config.mjs:115-125,137-139` fails closed (`fence: "on"`, `doneGate: "deny"`) on read errors (`EACCES`), but **fails OPEN to `defaults()` (`fence: "off"`) on JSON parse errors** (including an empty 0-byte `config.json`)!
2. **Ignored `deny_chmod_family()` return value (`scripts/beads-fence.py:206`):** Silently runs without seccomp if `prctl` fails.
3. **`bwrap` symlink gap (`scripts/beads-fence.py:57-62`):** `bwrap_argv()` does not `os.path.realpath()` deny targets (unlike `landlock_exec` at `L182`), so a symlinked target can leave the real path writable.
4. **Python 3.14+ stderr noise (`scripts/beads-fence.py:88-89`):** `class PB(ctypes.Structure): _pack_ = 1` emits `DeprecationWarning` to stderr on every `--probe` and every fenced command run.
5. **Per-call synchronous `probeFence` overhead & missing `host` (`scripts/core/pre-tool-enforcer.mjs:655-660`):** Calls `fenceTargets(cwd)`, `probeFence(targets)`, `wrapFence(...)` without forwarding `host`, spawning Python + `bwrap ... -- true` (up to 3s `spawnSync` timeout) synchronously on **every** Peer Bash call inside a 5s `onFailure: "block"` hook.
6. **`--plugin-dir <this repo>` inconsistency (`scripts/fence.mjs:86` vs `scripts/core/pre-tool-enforcer.mjs:389`):** `fence.mjs:86` skips `CLAUDE_PLUGIN_ROOT` when cwd is inside the plugin repo (allowing Peer Bash writes), whereas `pre-tool-enforcer.mjs:389` denies Peer `Write`/`Edit` on `CLAUDE_PLUGIN_ROOT`.

## Scope
### In Scope
- `scripts/beads-fence.py`
- `scripts/config.mjs:110-145`
- `scripts/fence.mjs`
- `scripts/core/pre-tool-enforcer.mjs:640-670`

### Out of Scope
- `perm-rules.mjs` user-rule matching (`AUD-14`)
- `test/f-fence.test.mjs` `bwrap` seccomp test assertion (`AUD-24`)

## Locked Design Decision
Make `scripts/config.mjs` fail closed (`fence: "on"`, `doneGate: "deny"`) on JSON parse/truncation errors just like read errors. Add `truncate`/`ftruncate` (`76, 77` on x86-64; `45, 46` on aarch64) to Landlock seccomp when `landlock_abi() < 3`, and exit `126` if `deny_chmod_family()` fails on supported arches. Bind-mount both original path and `os.path.realpath()` in `bwrap_argv()`. Set `_layout_ = "ms"` on `PB` struct to eliminate Python 3.14+ stderr `DeprecationWarning`. Forward `host` into `fence.mjs` and cache `probeFence` per `(backend, targets)` with a 30s TTL. In `--plugin-dir <this repo>` dev mode (`resolve(cwd) === resolve(CLAUDE_PLUGIN_ROOT)`), skip `CLAUDE_PLUGIN_ROOT` consistently in BOTH `fence.mjs:86` AND `pre-tool-enforcer.mjs:389` (keeping installed plugins outside `cwd` strictly denied).

## Implementation Plan
1. In `scripts/config.mjs`, fail closed (`fence: "on"`, `doneGate: "deny"`) when `config.json` exists but fails `JSON.parse` (same as non-`ENOENT` read errors), logging a clear reason.
2. In `scripts/beads-fence.py`:
   - Add `truncate` and `ftruncate` syscall numbers to `CHMOD_FAMILY` when `landlock_abi() < 3` (x86-64: `76, 77`; aarch64: `45, 46`).
   - Check the return value of `deny_chmod_family()` on supported arches (`x86_64`/`aarch64`) and exit `126` if `prctl` fails.
   - Resolve `os.path.realpath(d)` in `bwrap_argv()` (bind-mounting both the original path if it exists and its realpath when different).
   - Add `_layout_ = "ms"` (or Python-version-safe struct layout) on `PB` so zero `DeprecationWarning` is emitted on Python 3.14+.
3. Forward `host` into `fenceTargets`/`probeFence`/`wrapFence`, cache/bound `probeFence` within hook timeout budget, and align `--plugin-dir <this repo>` dev-mode behavior consistently between `fence.mjs:86` and `pre-tool-enforcer.mjs:389`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Never run unfenced:** If no backend works when `enforce.fence: "on"`, exit `126` / deny with `FENCE:` reason — never fall back to unfenced execution.

## Impacted Tests & Fixtures
- **Update intentionally:** None expected.
- **Must stay green:** `test/f-fence.test.mjs`, `test/e-enforcer.test.mjs` (P2-3 uses separate plugin dir != `cwd`).

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Empty 0-byte or corrupted `~/.oh-my-beads/config.json` | `loadConfig()` fails closed (`fence: "on"`, `doneGate: "deny"`) |
| `python3 scripts/beads-fence.py --probe --deny /tmp` on Python 3.14+ | Prints `bwrap` or `landlock` with ZERO stderr output |
| Symlinked deny target under `bwrap` | Both symlink and `realpath` are read-only inside fence |

## Verify Commands
```bash
node test/f-fence.test.mjs && node test/e-enforcer.test.mjs
npm test
```

## Acceptance Criteria
- [ ] Truncating or corrupting `config.json` causes `loadConfig()` to fail closed (`fence: "on"`, `doneGate: "deny"`).
- [ ] `python3 scripts/beads-fence.py --probe --deny /tmp` prints `bwrap` or `landlock` with zero stderr warnings on Python 3.14+.
- [ ] `bwrap_argv()` protects both symlink and `realpath` targets.
- [ ] Landlock ABI < 3 blocks `truncate`/`ftruncate` via seccomp and exits `126` if seccomp installation fails on x86-64/aarch64.
- [ ] `--plugin-dir <this repo>` behavior is consistent between `fence.mjs` and `pre-tool-enforcer.mjs`.
- [ ] `node test/f-fence.test.mjs` and `npm test` pass.

Risk: R3
Disposition: Engineer
