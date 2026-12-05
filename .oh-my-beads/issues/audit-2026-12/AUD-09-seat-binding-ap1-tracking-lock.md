# AUD-09: Bind Reviewer seat agent_id to bead, fix AP1_RE false positives & lock subagent-tracking.json

- **Ticket ID:** `AUD-09`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.9`
- **Priority:** `P1`
- **Type:** `bug`
- **Workstream:** `B — SLP Review-State & Handback Integrity`
- **Labels:** `audit, slp, review-state`
- **Depends On:** `AUD-06`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Three concurrency and review-integrity bugs affect seat verification and subagent tracking:
1. **Unbound Reviewer seat `agent_id` & mid-round overwrite (`scripts/review-state.mjs:549-580`):** `applyVerdict()` checks `ev.agent_id && normSeat(ev.agent_type) === seat && rec.seats.includes(seat) && !agentIds(rec).has(ev.agent_id)`, but never binds `ev.agent_id` to the bead. Any `oh-my-beads:reviewer` (e.g., Phase 4 `MODE: validate`, Phase 6.5 `MODE: learnings`, or a reviewer spawned for a different bead) can send `[APPROVE] <id>` and satisfy the seat. Additionally, while `rec.status === "frozen"` (multi-seat bead where seat 2 has not yet returned), seat 1 can overwrite its own `[FINDINGS] P1=1` with `[APPROVE] P1=0`.
2. **`AP1_RE` false positives & fragile `ROUND:`/`PHASE-REVIEW:` parsing (`scripts/core/pre-tool-enforcer.mjs:334,534-541`):**
   - `AP1_RE = /expected verdict|should (?:pass|approve)|prior findings:/i` blocks legitimate Round 1 review spawns when pasted `## Acceptance Criteria` contains normal English like `"tests should pass"` or `"admin should approve"`.
   - `roundM = /^ROUND: (\d+)$/m` fails on CRLF (`\r`) or extra whitespace, and `if (beadM)` runs even when `PHASE-REVIEW:` is present (falsely rejecting a phase review brief that references `BEAD: <id>`).
3. **Unlocked `subagent-tracking.json` lost-update race (`scripts/core/subagent-tracker.mjs:122-137`, `scripts/core/subagent-stop.mjs:532-539`):** Parallel Worker or Reviewer spawns/stops read-modify-write `subagent-tracking.json` without a lock, clobbering sibling entries, dropping `transcript_path` (needed by Supervisor), and leaking phantom `"running"` rows. On resume (`SubagentStart` with existing `agent_id`), `L135` discards prior `started_at` and `transcript_path`; if `SubagentStart` missed/raced, `subagent-stop.mjs:533-539` never upserts the stopped entry.

## Scope
### In Scope
- `scripts/review-state.mjs:549-580` (seat `agent_id` binding & disallowing mid-round `P1 > 0` overwrite)
- `scripts/core/pre-tool-enforcer.mjs:334,530-555` (`AP1_RE` narrowing, `ROUND:`/`PHASE-REVIEW:` parsing)
- `scripts/core/subagent-tracker.mjs:120-145` & `scripts/core/subagent-stop.mjs:530-545` (lock `subagent-tracking.json`, preserve fields on resume, upsert on stop)

### Out of Scope
- `parseCounts` / `parsePlanSeats` (`AUD-06`)
- Pi `workflow.lease` integration (`AUD-25`)

## Locked Design Decision
Record seat `(bead, round, mode)` binding in `subagent-tracking.json` when Master spawns a review seat, and reject verdicts in `applyVerdict()` whose `agent_id` belongs to `mode !== "review"` or a different bead. Disallow overwriting an already-recorded `P1 > 0` verdict in the same round while `status === "frozen"`. In `pre-tool-enforcer.mjs`, strip the `## Acceptance Criteria` section before testing `AP1_RE` (preserving bias detection elsewhere in the brief!), trim `\r`/whitespace in `ROUND:` regex, and skip per-bead `ROUND:` check when `PHASE-REVIEW:` is present. Protect `subagent-tracking.json` with `withLock` in both `subagent-tracker.mjs` and `subagent-stop.mjs`, preserve `started_at`/`transcript_path` on resume, and upsert missing entries on `SubagentStop`.

## Implementation Plan
1. Record seat-to-bead binding (or reject verdicts from `subagent-tracking.json` entries whose `mode !== "review"` or whose assigned bead differs) and disallow overwriting an already-recorded seat verdict in the same round once `P1 > 0` is recorded.
2. In `pre-tool-enforcer.mjs`, strip/ignore `## Acceptance Criteria` (or tighten `AP1_RE` to explicit reviewer-bias instructions like `expected verdict|you should (?:pass|approve)|prior findings:`), trim `\r`/whitespace in `ROUND:` regex, and skip per-bead `ROUND` check when `PHASE-REVIEW:` is present.
3. Wrap `subagent-tracking.json` read-modify-write in `withLock` in both `subagent-tracker.mjs` and `subagent-stop.mjs`, preserve prior `started_at`/`transcript_path` on resume, and upsert a stopped row if `SubagentStart` was missed.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Preserve `AP1_RE` test assertions:** `"you should pass this"` and `"Prior findings: the worker did x"` outside `## Acceptance Criteria` MUST stay blocked (`test/guard.test.mjs:567`).

## Impacted Tests & Fixtures
- **Update intentionally:** None expected.
- **Must stay green:** `test/guard.test.mjs:567`, `test/pi/core-lifecycle.test.mjs`, `test/pi/review-r2.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| Round 1 review brief with `## Acceptance Criteria\n- All tests should pass` | Allowed (not falsely blocked by `AP1_RE`) |
| Round 1 review brief with `you should pass this` in instructions | Blocked by `AP1_RE` |
| Seat 1 sends `[FINDINGS] bd-1` (`P1=1`), then tries `[APPROVE] bd-1` (`P1=0`) in same round while `frozen` | Rejected (overwrite blocked) |
| `reviewer` spawned with `MODE: validate` sends `[APPROVE] bd-1` | Rejected (`forged-verdict`) |
| 4 parallel `SubagentStart`/`SubagentStop` calls | All 4 entries & `transcript_path` preserved in `subagent-tracking.json` |

## Verify Commands
```bash
node test/guard.test.mjs && node --test test/pi/core-lifecycle.test.mjs test/pi/review-r2.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] A Reviewer seat cannot overwrite its own `P1 > 0` `[FINDINGS]` with `[APPROVE]` in the same round while `status === "frozen"`.
- [ ] A Reviewer spawned in `validate`/`learnings` mode or for bead B cannot satisfy bead A's seat.
- [ ] Round 1 review briefs containing `"tests should pass"` in Acceptance Criteria are NOT falsely blocked by `AP1_RE`.
- [ ] Parallel `SubagentStart`/`SubagentStop` calls do not drop entries or `transcript_path` from `subagent-tracking.json`.
- [ ] `npm test` and `npm run test:pi` pass.

Risk: R2
Disposition: Engineer
