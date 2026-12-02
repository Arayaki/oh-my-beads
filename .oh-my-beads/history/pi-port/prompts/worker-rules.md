## Worker rules (pi port)

Repo: /home/nhatsang/Working/Code/OhMyBeads (cwd). You implement ONE bead.

Read only what you need:
- The CONTRACTS.md sections the bead names (`.oh-my-beads/history/pi-port/CONTRACTS.md`; use `grep -n '^## C'` and read only those sections; do not read the whole file).
- The files you change and the callers of any symbol you change (`rg -n <symbol> scripts test`).
- Patterns to reuse: `scripts/core/workflow.mjs` (one workflow selector, root proof), `scripts/core/host.mjs` (host env/cwd/clock/exec), `scripts/core/subagent-stop.mjs` (a finished core + CC shell).

Known facts (do not rediscover):
- pi-subagents `resume` issues a NEW run id; the child session id and generation are stable. Key anything per-child by child session + generation, never by run id or parentId.
- Only the root writes workflow-level state (session.json, tool-tracking.json, memory). A peer may write only the bead-scoped review record its own event owns.
- CC output must stay byte-identical; `hooks/` must not change.

Rules:
- Change only what the bead needs. ESM `.mjs`, no new dependencies, follow existing style.
- Do not edit `hooks/`, existing `test/*.mjs`, or `.beads/`. New tests go in `test/pi/`.
- No git commit/reset/checkout/stash, no br/bd writes.
- While iterating run only the focused test: `node --test test/pi/<file>.test.mjs`.
- Run the full suites ONCE, after your last edit: `npm run test:pi` and `npm test` (about 100 s; baseline 758/760, the 2 known failures are f-fence "r4-verify P1-1" and npm210 "P2-1 inbox", not yours).
- No mutation/revert experiments unless a review finding asks for proof.
- Budget: aim for under 60 tool calls. If blocked by a design conflict, stop and ask the supervisor once with options.

Final message, nothing else after it:
HANDBACK: Engineer DONE|BLOCKED
Bead: <id>
Files: <changed files>
Commands: <cmd> => exit <n> (totals)
AC: <n> MET|NOT MET <one line each>
Notes: <max 5 lines>
