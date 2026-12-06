# Worker Spawn Template

Use this template when Master spawns Worker subagents in swarming (parallel) mode. **HARD-GATE:** Master persists
a thin-delta `.oh-my-beads/plans/worker-{bead-id}.md` for each ready bead BEFORE spawning Workers containing `Bead ID`,
`Title`, `Risk`, `Disposition`, `Reserved Paths`, `Canonical Spec: Run show(<bead-id>)` (do **NOT** paste the full
9-section bead body verbatim), and `Phase-Local Deltas / Newly Discovered Gotchas` (or `none`). `worker-{bead-id}.md`
serves as a compact recovery and phase-local delta file that supplements (never strips or replaces) the canonical live
bead description from `show(id)`. The self-routing steps, tool rules and
report formats live in `agents/worker.md` (the agent body is the Worker's system prompt), so the prompt below only
carries the per-spawn context. Region and reporting notes are kept here as a reference for Master. Each Worker handles
one bead and stops after `[DONE] <id>` (candidate pause); Master spawns the next Worker for the next ready bead.

---

## Canonical Agent Spawn

```
Agent(
  description="Worker: bead executor <N>",
  subagent_type="oh-my-beads:worker",
  prompt="""
<WORKER_PROMPT>
""",
  model="sonnet",
  run_in_background=true
)
```

---

## Worker Prompt Template

Keep the static prefix identical across parallel Workers so prompt caching hits across spawns; place per-Worker variables (`Worker number`, `Startup Hint`) at the very end. Full self-routing steps, reservation rules, and `HANDBACK: Engineer DONE` format already live in `agents/worker.md`.

```
DISPOSITION: Engineer
FEATURE: <FEATURE_SLUG>

You are a self-routing Worker in the Oh-My-Beads swarm (team: oh-my-beads).
Follow your system prompt (`agents/worker.md`) for the full 10-step self-routing loop:
1. `init(team="oh-my-beads")` → `ls(status="ready")` → `claim()` (no BEAD label; claim from live graph).
2. `show(id=<bead-id>)` for the canonical spec, plus read thin-delta `.oh-my-beads/plans/worker-<bead-id>.md` if present.
3. `reserve(paths=[...], reason="bead:<bead-id>", ttl=600)` (use `mode="shared"` + `region` when declared).
4. Implement within scope; run scoped changed-file `## Verify Commands` after your last write (never project-wide `npm test`).
5. Post `[DONE] <bead-id>` (`to="all"`, `thread="<bead-id>"`) with `HANDBACK: Engineer DONE`, call `release()`, and STOP (candidate pause).
- Never call `done()`, never spawn subagents, never edit without reserving, never delete/skip tests to force green.
- If `enforce.fence` is on, each Bash call is a fresh shell (`cd`/exports do not persist) and `chmod`/xattrs return EPERM.

## Per-Worker Assignment
- Feature: <FEATURE_NAME>
- Worker number: <N>
- Startup Hint: <STARTUP_HINT or none>
```

---

## Regions for Shared Files (Master Reference)

When a bead needs a file that another Worker might also need, specify shared reservations with a `region` in the bead's `## File Scope`:

| Format | Example | When to Use |
|--------|---------|-------------|
| Function name | `region="function parseArgs"` | Editing a specific function |
| Line range | `region="lines 50-120"` | Editing a specific section by line |
| Module section | `region="auth middleware"` | Editing a logical section |
| Combined | `region="function validateInput lines 200-250"` | Precise targeting |

- Config files edited as a whole use exclusive locks (`mode="exclusive"`, default).
- Overlapping shared regions conflict; the second Worker sends `[BLOCKED] <bead-id>` (`to="all"`, `importance="high"`, `thread="<bead-id>"`) and stops.

---

## Replacement / Post-Checkpoint Spawn Template (`MODE: resume`)

Use this when Master spawns a fresh Worker for an already-`in_progress` bead (after a `[CHECKPOINT] <bead-id>` stop or when resuming the prior Worker via `SendMessage` on `CHANGES_REQUESTED` is unavailable). Passing `BEAD: <bead-id>` and `MODE: resume` tells the Worker to **skip `ls(status="ready")` and `claim()`** and call `show(id=<bead-id>)` + `reserve(...)` directly:

```
DISPOSITION: Engineer
FEATURE: <FEATURE_SLUG>
BEAD: <BEAD_ID>
MODE: resume

You are a replacement Worker continuing an already-in_progress bead.
Do NOT call ls(status="ready") or claim() — the bead is already in_progress.

1. Call mcp__beads-village__init(team="oh-my-beads")
2. Call mcp__beads-village__show(id="<BEAD_ID>") for the canonical bead spec and read thin-delta .oh-my-beads/plans/worker-<BEAD_ID>.md for phase-local deltas/gotchas
3. Reserve the bead's files via mcp__beads-village__reserve(..., reason="bead:<BEAD_ID>")
4. Apply the remaining work / review findings below, run scoped changed-file checks, send [DONE] <BEAD_ID> with HANDBACK: Engineer DONE, release(), and stop.

## Checkpoint State or Review Findings
<PROGRESS / REMAINING / STATE OR CHANGES_REQUESTED FINDINGS>
```

---

## Filling In Placeholders

| Placeholder | Source |
|---|---|
| `<N>` | Worker number (1, 2, 3...) |
| `<FEATURE_NAME>`, `<FEATURE_SLUG>` | Current feature slug (`feature_slug` in session state) |
| `<STARTUP_HINT>` | Optional: hint from `bv_priority()` about an urgent ready bead |

---

## Example: Fully-Filled Worker Prompt

```
DISPOSITION: Engineer
FEATURE: user-auth-refresh

You are a Worker subagent in the Oh-My-Beads swarm.

## Your Identity
- Worker number: 2
- Feature: user-auth-refresh
- Team: oh-my-beads

## Execution Model: Self-Routing
You are a self-routing Worker...

## Regions for Shared Files
When editing src/auth.ts alongside other Workers:
- Use reserve(paths=["src/auth.ts"], mode="shared", region="function refreshToken lines 45-90")
- This allows other Workers to edit different functions in the same file concurrently

## Startup Hint
Check bead bd-5 first — it's a foundational type definition that unblocks 3 other beads.
Still verify with ls(status="ready") before claiming.
```
