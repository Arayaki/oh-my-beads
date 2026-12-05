# AUD-21: Fix pre-compact.mjs worker-${agent_id} bug, stale state paths & Handoffs directory split

- **Ticket ID:** `AUD-21`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.21`
- **Priority:** `P2`
- **Type:** `bug`
- **Workstream:** `D — Mr.Beads Workflow & Agent Definitions Drift`
- **Labels:** `audit, mr-beads, compaction`
- **Depends On:** `AUD-01`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Compaction recovery and handoff persistence are broken in three concrete ways:
1. **`pre-compact.mjs` builds `worker-${agent_id}.md` using `agent_id` instead of bead ID (`scripts/core/pre-compact.mjs:99-116`):** Sets `checkpoint.worker_prompt_file = ".oh-my-beads/plans/worker-${activeWorker.id}.md"`, where `activeWorker.id` is an opaque subagent ID rather than a bead ID. Because `checkpoint.worker_prompt_file` is now truthy, line `114` (`if (!checkpoint.worker_prompt_file)`) skips the fallback scan of `.oh-my-beads/plans/worker-*.md`, breaking `skills/worker/SKILL.md:54` compaction recovery!
2. **Handoffs directory split (`resolve-state-dir.mjs:109-112` vs skills):**
   - Hooks read/write handoffs at system-level `~/.oh-my-beads/projects/<hash>/handoffs/` (`pre-compact.mjs:65,154`, `session-start.mjs:264,405`), where Master is **denied** writing (`pre-tool-enforcer.mjs:128,374`).
   - Skills (`using-oh-my-beads/SKILL.md:74`, `validating/SKILL.md:385`, `handoff-template.md:3`, `swarming/SKILL.md:262,410`, `message-templates.md:128`) write handoffs to project-level `.oh-my-beads/handoffs/`, which `session-start.mjs:405` never reads.
3. **Obsolete `.oh-my-beads/state/` paths & mode-blind resume prompts:** `scripts/core/pre-compact.mjs:172` and `scripts/core/persistent-mode.mjs:183` print legacy `.oh-my-beads/state/checkpoint.json` / `.oh-my-beads/state/session.json` paths; `pre-compact.mjs:149` and `session-start.mjs:459` tell Mr.Fast sessions to run `beads_village ls(status="ready")`.

## Scope
### In Scope
- `scripts/core/pre-compact.mjs`
- `scripts/core/persistent-mode.mjs:174-186`
- `scripts/core/session-start.mjs:400-465`
- `skills/validating/references/handoff-template.md`, `skills/master/references/advanced.md:7`

### Out of Scope
- Session state store unification (`AUD-01`)
- Phase name canonicalization & Simple-path fallbacks (`AUD-22`)

## Locked Design Decision
In `scripts/core/pre-compact.mjs:99-116`, check `existsSync(join(directory, ".oh-my-beads", "plans", \`worker-${activeWorker.id}.md\`))` FIRST (preserving `test/run-tests.mjs:3462-3488` where the test fixture passes `id: "bd-3"`!), and when that file does NOT exist (real opaque `agent_id`), fall through to scanning `.oh-my-beads/plans/worker-*.md` (newest first). Update `session-start.mjs` compaction re-injection to read BOTH system-level `handoffsDir` and project-level `.oh-my-beads/handoffs/` (newest first). Replace obsolete `.oh-my-beads/state/` text in `pre-compact.mjs:172` and `persistent-mode.mjs:183` with `state-bridge.cjs` / `<stateDir>`, and make post-compaction resume guidance mode-aware (`mr.fast` omits `beads_village ls(status="ready")`).

## Implementation Plan
1. In `pre-compact.mjs:99-116`, check if `.oh-my-beads/plans/worker-${activeWorker.beadId}.md` exists (if tracked), otherwise always fall back to scanning `.oh-my-beads/plans/worker-*.md` (choosing most recently modified) instead of setting a non-existent `worker-${agent_id}.md` path.
2. Update `session-start.mjs` compaction re-injection to read handoffs from both system-level `handoffsDir` and project-level `.oh-my-beads/handoffs/` (newest first), so skill-written handoffs survive compaction.
3. Replace obsolete `.oh-my-beads/state/` references in `pre-compact.mjs:172` and `persistent-mode.mjs:183` with `state-bridge.cjs read` / actual `<stateDir>`, and make resume instructions mode-aware (`mr.fast` vs `mr.beads`).

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Preserve `test/run-tests.mjs:3462-3488`:** When `worker-${activeWorker.id}.md` genuinely exists on disk, return it before scanning.

## Impacted Tests & Fixtures
- **Update intentionally:** None expected.
- **Must stay green:** `test/run-tests.mjs:3462-3610`, `test/pi/core-stop.test.mjs:292`, `test/pi/core-lifecycle.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `activeWorker.id = "agent-abc123"` + `.oh-my-beads/plans/worker-bd-7.md` exists | `checkpoint.worker_prompt_file === ".oh-my-beads/plans/worker-bd-7.md"` |
| `activeWorker.id = "bd-3"` + `.oh-my-beads/plans/worker-bd-3.md` exists | `checkpoint.worker_prompt_file === ".oh-my-beads/plans/worker-bd-3.md"` |
| Skill writes `.oh-my-beads/handoffs/phase-4.md` → `SessionStart(source="compact")` | Handoff content re-injected into context |

## Verify Commands
```bash
node test/run-tests.mjs && node --test test/pi/core-stop.test.mjs test/pi/core-lifecycle.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `pre-compact.mjs` sets `worker_prompt_file` to an existing `.oh-my-beads/plans/worker-<bead-id>.md` file (never a bogus `worker-<agent_id>.md`).
- [ ] Handoff files written to `.oh-my-beads/handoffs/` are discovered and re-injected by `session-start.mjs` on `source=compact`.
- [ ] Zero obsolete `.oh-my-beads/state/` paths remain in `pre-compact.mjs` or `persistent-mode.mjs`.
- [ ] Post-compaction resume guidance for `mr.fast` does not reference `beads_village ls(status="ready")`.
- [ ] `npm test` and `npm run test:pi` pass.

Risk: R2
Disposition: Engineer
