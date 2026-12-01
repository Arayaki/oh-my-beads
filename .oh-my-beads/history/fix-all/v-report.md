# Lane V report: e2e-3 F3 (`init(team, leader)` error)

## Verdict
**F3 closed with proof. Already fixed in the fork. No code changed, no PR.**
The bug is still live in the npm package the plugin runs (`beads-village` 1.6.4).

## Repro (2026-12-01, scratch dirs under `/tmp/vf-f3`, `BEADS_DIR`, `BEADS_DB`, `BEADS_WORKING_DIR` pinned to the scratch dir, `--db` pinned by the server; `~/.beads` mtimes unchanged)
Client: `/tmp/vf-f3/client.py` (stdio JSON-RPC: `initialize`, then `tools/call init {}`, then `tools/call init {"team":"oh-my-beads","leader":true}`).

| Target | `init {}` | `init {"team":"oh-my-beads","leader":true}` |
|---|---|---|
| Fork `origin/main` `4a5669f` (server 1.6.5), fresh dir | `{"ok":1,...,"team":"default",...,"hint":"Workspace ready..."}` | `{"ok":1,...,"team":"oh-my-beads","is_leader":true,...}` |
| Fork, dir already holds a `br init` DB (first call hits "already initialized") | ok | ok |
| npm `beads-village` 1.6.4 via `npx -y beads-village` (server reports "2.0"), fresh dir | `{"ok":1,...,"team":"default",...}` | `{"error":"command failed","hint":"Ensure beads CLI is installed. Recommended: br (Rust) via cargo install --git https://github.com/Dicklesworthstone/beads_rust ; alternative: bd (Go) via go install github.com/steveyegge/beads/cmd/bd@latest"}` |

Same dir, plain br: `br init --db <ws>/.beads/beads.db` prints `Error: Already initialized at '/tmp/vf-f3/wsB/.beads/beads.db'` / `Hint: Use --force to reinitialize`. So npm 1.6.4 turns "already initialized" into "install br". This is exactly e2e-3 F3.

## Why the fork passes
`beads_village/tools/lifecycle.py` `tool_init` accepts br's already-initialized error (`_ALREADY_INIT_RE`) and continues. It came in with `b9d9f71` ("dual-era MCP protocol, pin br DB to workspace..."). Tests already cover it: `tests/test_tools_lifecycle.py::test_init_accepts_already_initialized` and `::test_init_reports_unrelated_error_containing_already`. Ran `pytest tests/test_tools_lifecycle.py -k init`: 7 passed. Full suite not run (no code change; host memory critical).

## Notes
- Brief said fork main is `4f61649`. That is the local checkout. `origin/main` is `4a5669f` (2 commits ahead: drop bd backend, br-only docs). Repro used `4a5669f`. The main checkout was not changed. Worktree `fa-v` and branch `fix/f3-init` were created, then removed (no changes).
- The "fork-only" error text `Ensure beads CLI is installed` is not in the fork source any more (the hint is now `INSTALL_HINT`).

## How plugin users could get the fork (owner decides)
Today `.mcp.json:4` = `npx -y beads-village` -> npm 1.6.4, maintainer `kurumi2905` (LNS2905, repo `LNS2905/mcp-beads-village`). Nobody here can publish under that name.

| Option | What to do | Cost | Risk |
|---|---|---|---|
| A. Owner publishes the fork to npm under a new name (for example `@arayaki/beads-village`; the bare name is taken) | `npm publish` by the owner; change `args` in `.mcp.json`, plus every doc, hook and test that names `beads-village` (about 20 tracked files in OMB: `scripts/*.mjs`, agents, skills, `README`, `AGENTS.md`) | Highest: an npm account, a name, a release routine; tool names look like `mcp__...beads-village__*` and hooks match on them, so a server-name change needs a hook and test sweep | Low at run time (npm cache, versions pinned). Supply-chain duty moves to the owner. Server key can stay `beads-village` to keep tool names |
| B. Point `.mcp.json` at the git fork: `"args": ["-y","github:Arayaki/mcp-beads-village#<tag-or-sha>"]` (or `git+https://github.com/Arayaki/mcp-beads-village`) | One line in `.mcp.json`; the package has no build step, only `.py` plus `bin/` | Low. Slower first start (git clone + npm pack). Needs `git` on the user's PATH and a public repo (not tested here: I did not run it, to keep memory and network use small) | A moving branch is a supply-chain risk, so pin a tag or commit. Cold start may exceed the MCP start timeout. Private repo breaks it for everyone else |
| C. Ask the npm maintainer to take the fork's changes (PR to `LNS2905/mcp-beads-village` or add Arayaki as npm owner) | One PR, or an owner invite | Low for us, slow, not in our control | Maintainer may refuse or lag. Fixes F3 for all users without any plugin change |
| D. Do nothing in OMB, document F3 as known | Add a line to the OMB docs: second `init` returns "command failed"; Master should ignore it, since the first `init` already worked | Zero | Users and agents still see a wrong "install br" hint. In e2e-3 Master carried on, so impact is small (P3) |

Recommendation: B with a pinned tag now, A or C later. Both A and B change `.mcp.json`, which also touches E2E and `doctor`, so this is the owner's call (P2-6). No edits were made to the OMB repo.

## Not checked
Option B was not run end to end. Full fork suite not run. Windows not tried.
