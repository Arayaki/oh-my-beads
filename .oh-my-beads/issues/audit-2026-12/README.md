# Oh-My-Beads Audit Remediation Index (`audit-2026-12`)

- **Audit Date:** `2026-12-05`
- **Baseline Commit:** `7b3e74b2` (`oh-my-beads@1.4.0`)
- **Parent Epic Bead:** `ohmybeads-audit-2026-12-omb-5um`
- **Baseline Tests:** `npm test` `758/760` (2 failures: `f-fence.test.mjs`, `npm210.test.mjs`), `npm run test:pi` `393/393`
- **Scope Audited:** All 13 agents (`agents/*.md`), Mr.Beads 7-phase workflow (`skills/*`), Mr.Fast tiered workflow & routing, SLP enforcement engine (`hooks/hooks.json`, `scripts/core/*`, `scripts/review-state.mjs`, `scripts/bash-beads.mjs`, `scripts/beads-fence.py`, `scripts/perm-rules.mjs`, `scripts/supervisor-launch.mjs`), and already-merged shared `scripts/core/` + `pi/extension/{toolmap,runner}.ts`.

> **Non-overlap with `ohmybeads-0lz` (`pi-port`):** Unimplemented pi-port features (`ohmybeads-q1a` `index.ts`, `ohmybeads-wms` receipt promotion, `ohmybeads-inv` done gate on pi, `ohmybeads-md4` fence on pi, `ohmybeads-wdh`/`ohmybeads-93d` `pi/skills` & `pi/agents`) remain owned by `ohmybeads-0lz`. Only concrete bugs already present in merged `scripts/core/` and `pi/extension/{toolmap,runner}.ts` are tracked in `AUD-25`.

---

## Workstream A — Runtime State, Stop Hook & Routing (`P0` / `P1`)

| Ticket | Bead ID | Pri | Risk | Labels | Deps | Scope Summary |
|---|---|---:|---|---|---|---|
| [AUD-01](./AUD-01-session-store-split-brain.md) | `ohmybeads-audit-2026-12-omb-5um.1` | P0 | R3 | `audit, state, routing` | — | Unify CC session state store (`projects/<hash>` vs `sessions/<id>`), fix `[MODE CONFLICT]`, same-mode Mr.Fast resume overwrite, `cancel`, `using-oh-my-beads` mode, `injected-skills`, `statusline` |
| [AUD-02](./AUD-02-awaiting-confirmation-stop-hook.md) | `ohmybeads-audit-2026-12-omb-5um.2` | P0 | R2 | `audit, hooks, persistent-mode` | `AUD-01` | Clear `awaiting_confirmation: true` zombie & fix dead Stop-hook flags (`bv_server_down`, `cancel_requested`) and `blockReason()` |
| [AUD-03](./AUD-03-mr-fast-auto-routing.md) | `ohmybeads-audit-2026-12-omb-5um.3` | P0 | R2 | `audit, mr-fast, routing` | `AUD-01` | Fix Mr.Fast Turbo (missing `oh-my-beads:executor` skill) & Standard (`fast-scout` dead end) auto-routing, `state-bridge.cjs` lifecycle & `mr.fast restart` |
| [AUD-04](./AUD-04-keyword-detector-regexes.md) | `ohmybeads-audit-2026-12-omb-5um.4` | P0 | R2 | `audit, routing, keyword-detector` | `AUD-01` | Fix `isInformational()` false negatives, `sanitize()` backtick order, `cancel` regex asymmetry/guards & `classifyFastIntent()` bugs |
| [AUD-05](./AUD-05-fast-scout-executor-contracts.md) | `ohmybeads-audit-2026-12-omb-5um.5` | P1 | R1 | `audit, mr-fast, agents` | `AUD-03` | Reconcile `fast-scout` & `executor` contracts (`BRIEF.md` 3-way contradiction & cleanup, `AskUserQuestion`, duplicate compounding, 2.1.0 rules, `subagent-tracker`) |

## Workstream B — SLP Review-State & Handback Integrity (`P1`)

| Ticket | Bead ID | Pri | Risk | Labels | Deps | Scope Summary |
|---|---|---:|---|---|---|---|
| [AUD-06](./AUD-06-review-state-counts-seats-bypass.md) | `ohmybeads-audit-2026-12-omb-5um.6` | P1 | R3 | `audit, slp, review-state` | — | Fix fail-open `parseCounts()` (`P1=0`), blank `Seats:` R0 skip, `allSeatsClean()` verdict check & round-bump bypass |
| [AUD-07](./AUD-07-glob-reservation-candidate-hash.md) | `ohmybeads-audit-2026-12-omb-5um.7` | P1 | R3 | `audit, slp, review-state` | — | Resolve glob reservation mismatch (empty hash + false `AP-7`), failed `reserve()` poisoning, `[DONE]`/`release()`/`NotebookEdit`, `shared`-mode Bash blind spot, `git ls-files` → `walk()` mismatch & lock contention |
| [AUD-08](./AUD-08-handback-role-binding-and-stop.md) | `ohmybeads-audit-2026-12-omb-5um.8` | P1 | R3 | `audit, slp, subagent-stop` | — | Bind `HANDBACK` `<Disposition>` to `role`, validate `TestEngineer`/`TestcaseAuthor`, exempt non-`DONE` deliverables & fix `readSpawnMode()` 64 KB truncation |
| [AUD-09](./AUD-09-seat-binding-ap1-tracking-lock.md) | `ohmybeads-audit-2026-12-omb-5um.9` | P1 | R2 | `audit, slp, review-state` | `AUD-06` | Bind Reviewer seat `agent_id` to bead, prevent mid-round `P1>0` overwrite, narrow `AP1_RE` false positives & lock `subagent-tracking.json` |

## Workstream C — Hook Fail-Closed, Role Authority, Bash Guard, Fence & Supervisor (`P1`)

| Ticket | Bead ID | Pri | Risk | Labels | Deps | Scope Summary |
|---|---|---:|---|---|---|---|
| [AUD-10](./AUD-10-hook-fail-closed-and-sendmessage.md) | `ohmybeads-audit-2026-12-omb-5um.10` | P1 | R3 | `audit, hooks, security` | — | Fix `run.cjs` signal/spawn fail-open, `pre-tool-enforcer` CC fail-open paths, `SendMessage` hook gap & Peer side-effect before denial |
| [AUD-11](./AUD-11-role-restrictions-and-path-traversal.md) | `ohmybeads-audit-2026-12-omb-5um.11` | P1 | R3 | `audit, hooks, roles` | `AUD-10` | Deny `claim`/`reserve`/`release` on 7 roles, add `MultiEdit`/`NotebookEdit`/`batch`, restrict user-run Supervisor Bash & `scout` `ls`, fix `fileRestriction` path-traversal & symlink escapes |
| [AUD-12](./AUD-12-bash-beads-bypasses-and-false-positives.md) | `ohmybeads-audit-2026-12-omb-5um.12` | P1 | R3 | `audit, hooks, bash-guard` | — | Close 6 live-verified `bash-beads.mjs` bypasses, fix `http.sslverify` contradiction & 5 false positives |
| [AUD-13](./AUD-13-fence-truncate-config-failopen-bwrap.md) | `ohmybeads-audit-2026-12-omb-5um.13` | P1 | R3 | `audit, fence, security` | — | Fix Landlock ABI 1/2 `truncate` + `config.mjs` fail-open on bad JSON, `bwrap` realpath, Python 3.14 `DeprecationWarning` & `probeFence` overhead |
| [AUD-14](./AUD-14-perm-rules-bugs-under-fence.md) | `ohmybeads-audit-2026-12-omb-5um.14` | P1 | R3 | `audit, fence, security` | — | Fix `perm-rules.mjs` operator precedence, `Monitor`-into-`Bash` bleed & user deny/ask bypasses (`xargs`, `sh -c`, ANSI-C, nested `$(...)`) |
| [AUD-15](./AUD-15-supervisor-timeout-manual-gate-and-prompt.md) | `ohmybeads-audit-2026-12-omb-5um.15` | P1 | R2 | `audit, supervisor` | — | Fix Supervisor `TIMEOUT` overwriting `PARTIAL`, manual `/supervise` P1 gate blindness, `killRuns()` PID race, `GATE_RE`, `host`/FD hygiene & `agents/supervisor.md` AP table |

## Workstream D — Mr.Beads Workflow & Agent Definitions Drift (`P1` / `P2`)

| Ticket | Bead ID | Pri | Risk | Labels | Deps | Scope Summary |
|---|---|---:|---|---|---|---|
| [AUD-16](./AUD-16-reviewer-specialist-prompt-drift.md) | `ohmybeads-audit-2026-12-omb-5um.16` | P1 | R2 | `audit, agents, reviewer` | — | Fix `code-reviewer.md` forged-verdict, `review-agent-prompts.md` `Phase-Review:`, `reviewer.md` 6-vs-8 dims, `security-reviewer.md` & Phase 6.5 diff |
| [AUD-17](./AUD-17-batch-verify-spike-testcase-lifecycle.md) | `ohmybeads-audit-2026-12-omb-5um.17` | P1 | R2 | `audit, mr-beads, workflow` | — | Fix Batch Verification failure (create P1 fix bead), Phase 4 Spike & `TestcaseAuthor` closing lifecycle & Master R0 `claim()`/`done()` rule |
| [AUD-18](./AUD-18-test-engineer-contract.md) | `ohmybeads-audit-2026-12-omb-5um.18` | P1 | R2 | `audit, mr-beads, agents` | `AUD-07`, `AUD-11` | Formalize `test-engineer` as standalone `Disposition: TestEngineer` bead owner (resolving empty candidate hash & `AP-2` collision) |
| [AUD-19](./AUD-19-worker-claim-checkpoint-and-drift.md) | `ohmybeads-audit-2026-12-omb-5um.19` | P1 | R2 | `audit, mr-beads, worker` | — | Fix replacement/checkpoint/sequential Worker bare `claim()`, `[CHECKPOINT]` handback, `worker.md` vs `worker/SKILL.md` drift & Swarming gaps |
| [AUD-20](./AUD-20-scout-architect-master-explorer-drift.md) | `ohmybeads-audit-2026-12-omb-5um.20` | P1 | R1 | `audit, mr-beads, agents` | — | Fix `discovery-template.md` (`D1:` regex), `architect.md` checklist, `master.md` tools & `explorer.md` / `external-context` mismatch |
| [AUD-21](./AUD-21-compaction-and-handoffs-unification.md) | `ohmybeads-audit-2026-12-omb-5um.21` | P2 | R2 | `audit, mr-beads, compaction` | `AUD-01` | Fix `pre-compact.mjs` `worker-${agent_id}` bug, obsolete `.oh-my-beads/state/` paths & Handoffs directory split (`session-start.mjs` vs skills) |
| [AUD-22](./AUD-22-phase-names-simple-path-and-state-bridge-docs.md) | `ohmybeads-audit-2026-12-omb-5um.22` | P2 | R1 | `audit, mr-beads, workflow` | `AUD-01` | Canonicalize phase names, reconcile `omb` → `master` pre-flight, add Simple-path fallbacks, replace raw `session.json` doc snippets with `state-bridge.cjs` & fix `cancel` lock race |
| [AUD-23](./AUD-23-debugging-compounding-prompt-leverage.md) | `ohmybeads-audit-2026-12-omb-5um.23` | P2 | R1 | `audit, mr-beads, skills` | — | Fix `debugging` SLP contradictions, `compounding` pruning order & dead ends, and `prompt-leverage` newline destruction / `Light` cap drift |

## Workstream E — Test Suite & Shared Core / Pi-Extension Bugs (`P2`)

| Ticket | Bead ID | Pri | Risk | Labels | Deps | Scope Summary |
|---|---|---:|---|---|---|---|
| [AUD-24](./AUD-24-fix-failing-npm-tests.md) | `ohmybeads-audit-2026-12-omb-5um.24` | P2 | R1 | `audit, tests` | — | Fix the 2 failing `npm test` tests (`f-fence.test.mjs` on real `bwrap` hosts & `npm210.test.mjs` untracked dir scan) |
| [AUD-25](./AUD-25-shared-core-and-pi-toolmap-bugs.md) | `ohmybeads-audit-2026-12-omb-5um.25` | P2 | R2 | `audit, pi-core` | `AUD-09`, `AUD-11` | Fix concrete bugs in merged `scripts/core/` & `pi/extension/runner.ts` (`testcase-author`, `applyPlan` `{ host }`, pi `AP-7`, `permitDrift`, C1 — preserving `toolmap.ts` C3 Exact sets) |

## Workstream F — P3 Architecture, Cost & Hygiene Cleanup (`P3`)

| Ticket | Bead ID | Pri | Risk | Labels | Deps | Scope Summary |
|---|---|---:|---|---|---|---|
| [AUD-26](./AUD-26-agent-frontmatter-skills-dedup-and-cost.md) | `ohmybeads-audit-2026-12-omb-5um.26` | P3 | R1 | `audit, agents, optimization` | — | Optimize agent frontmatter (`skills:` preload/dedup, distinct `/tasks` colors, model/effort/budget tuning, MCP prefix consistency & unused `SKILL-TEMPLATE:`) |
| [AUD-27](./AUD-27-dead-code-and-spec-cleanup.md) | `ohmybeads-audit-2026-12-omb-5um.27` | P3 | R1 | `audit, cleanup, docs` | — | Remove dead hook helpers (`NO_SPAWN_ROLES`, deprecated `helpers.mjs`/`helpers.cjs` exports) & sync `slp-adaptation.md` spec (`Write`/git wildcards & §3.3 vs W1) |

---

## Recommended Execution Waves

1. **Wave 1 (P0 Runtime Recovery):** `AUD-01` → then `AUD-02`, `AUD-03`, `AUD-04` in parallel (and `AUD-24` anytime to get `npm test` green).
2. **Wave 2 (P1 SLP & Hook Hardening):** `AUD-06`, `AUD-07`, `AUD-08`, `AUD-10`, `AUD-12`, `AUD-13`, `AUD-14`, `AUD-15` in parallel → then `AUD-05`, `AUD-09`, `AUD-11`.
3. **Wave 3 (P1/P2 Workflow, Agent Prompts & Core Alignment):** `AUD-16`, `AUD-17`, `AUD-18`, `AUD-19`, `AUD-20`, `AUD-21`, `AUD-22`, `AUD-23`, `AUD-25`.
4. **Wave 4 (P3 Optimization & Cleanup):** `AUD-26`, `AUD-27`.
