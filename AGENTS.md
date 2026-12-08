# Oh-My-Beads — AGENTS.md

> Multi-agent orchestration plugin for Claude Code & `pi`.
> Uses **beads_village** (`beads-village@2.1.0`) as single source of truth for task tracking, dependency management, and concurrency safety.
> Full deep-dive architecture, hook security model, fence internals, and historical specs: see `docs/architecture.md`.

## Quick Start

```bash
omb <feature request>        # Mr.Beads — full/lite SLP workflow
mr.fast <quick bug fix>      # Mr.Fast — Turbo (1-file) or Standard (2-4 files)
cancel omb | cancel mrfast   # Cancel active session cleanly
setup omb | doctor omb       # Configure or diagnose workspace
/oh-my-beads:supervise       # Independent Supervisor report
```

## Execution Modes

| Mode | Keyword | Agents | HITL Gates | beads_village | Use For |
|------|---------|--------|------------|---------------|---------|
| **Mr.Beads Full** | `omb`, `oh-my-beads`, `mr.beads` | Master (Lead) → Peers (`scout`, `architect`, `worker`, `reviewer`, `verifier`, `security-reviewer`, `code-reviewer`, `test-engineer`); external `supervisor` | Adaptive: **1 mandatory (`GATE 2`)** + conditional `GATE 1` / `GATE 3 <phase>` | Full (tasks + locks) | Complex features, multi-module changes |
| **Mr.Beads Lite** | `omb` (Simple intent: 2–5 files, 1–3 beads) | Master → `architect` (`MODE: lite`, `sonnet`) → Workers → Review → Batch Verifier | **1 gate (`GATE 1`)** | Full | Scoped features with clear requirements |
| **Mr.Fast** | `mr.fast`, `mrfast`, `/oh-my-beads:mr-fast` | Turbo: `executor` only / Standard: `fast-scout` → `executor` | 0 gates | Turbo: none / Standard: locks only if concurrent | Bug fixes, small changes |

## Supervisor–Lead–Peer (SLP) Authority Model

The party that accepts work is never the party that wrote it, and the observer is not a child of Master.

| Role | Authority | Never |
|------|-----------|-------|
| **Human** | HITL gates, scope, cost, cancel | — |
| **Supervisor** (`agents/supervisor.md`) | Read state, transcripts & `.beads/`; write only `supervisor-<n>.md`. Hybrid `$0` deterministic pre-audit (`scripts/supervisor-audit.mjs`) runs first on `[ROUND-CLOSE]` and escalates to headless LLM only on P1/P2 anomalies | Spawn, edit code, call `reserve`/`claim`/`done`/`add`/`assign`, accept, or issue verdicts |
| **Master (Lead)** (`agents/master.md`) | Spawn Peers, create beads (`add`), record `[REVIEW-PLAN]` / `[ACCEPT]` / `[CHANGES_REQUESTED]` / `[BLOCKED]`, call `done()`, update `session.json` via `state-bridge.cjs` | Write source code (`AP-3`), review code, spawn Supervisor, close via `br close` |
| **Peers** (`worker`, `architect`, `scout`, `reviewer`, `verifier`, `code-reviewer`, `security-reviewer`, `test-engineer`, `explorer`) | Bounded outcome per spawn ending in `HANDBACK: <Disposition> <RESULT>` | Spawn agents, call `done()`/`add()`/`assign()`/`batch()`, accept own work, weaken tests (`AP-5`) |

### beads-village 2.1.0 tool authority

| Tool(s) | Authority |
|---------|-----------|
| `batch` | Denied for Master and every Peer in active Mr.Beads sessions (bypasses hooks) |
| `reclaim`, `update` | Master-only (denied for Peers) |
| `village_tui` & unknown tools | Denied for Peers (fail-closed outside `PEER_BV_ALLOW`); Master allowed |

## Per-Bead Verdict & Review Risk Matrix

1. Worker sends `[DONE] <id>` with `HANDBACK: Engineer DONE` (`Commands:` + `Checks-After-Last-Write: yes|no`) and stops writing.
2. Master sends `[REVIEW-PLAN] <id>` (`Round`, `Bead-Risk`, `Risk`, `Seats`, `Reason`). Hook freezes SHA-256 candidate.
3. Planned seats inspect candidate neutrally. Seats send `[APPROVE]` whenever `P1=0` (listing any non-blocking P2/P3 observations under Findings) and `[FINDINGS]` ONLY when `P1 > 0`.
4. Master records `[ACCEPT] <id>` and calls `done(id, msg="ACCEPT <candidate>")` (hook verifies frozen candidate, clean seats, no `AP-2` void, then marks bead `"closed"`).

| Risk | Typical Scope | Minimum Seats |
|------|---------------|---------------|
| `R0` | Docs/config text/container bead, `<= 1` file | `none` (with `Reason` >= 20 chars) |
| `R1` | Single code bead, no shared interface | `reviewer` |
| `R2` | 3+ files, shared interface, shared lock, data format | `reviewer` (hook-enforced `Commands:` `<cmd> => exit 0`) |
| `R3` | Auth, secrets, crypto, permissions, hooks, external I/O | `reviewer`, `verifier`, `security-reviewer` |

## Repository Map & Progressive Disclosure

- `skills/master/SKILL.md` & `skills/master/references/` — Master 7-phase procedure (`phase-0-memory.md` .. `phase-7-summary.md`, `lite-path.md`, `plan-revision.md`)
- `skills/{mr-fast,swarming,validating,compounding,debugging,cancel,setup,doctor,supervise}/` — Specialized workflow & utility skills
- `agents/*.md` — Role prompts aligned to `MODEL_PROFILES.balanced` (`scripts/config.mjs`)
- `hooks/hooks.json` & `scripts/run.cjs` — Single-process in-memory hook runner (`UserPromptSubmit`, `SessionStart`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PreCompact`, `SubagentStart`, `SubagentStop`), plus standalone `Stop` (`scripts/persistent-mode.cjs`) and `SessionEnd` (`scripts/session-end.mjs`)
- `scripts/core/*.mjs` — Host-pure hook cores shared between Claude Code and `pi` (`test/pi/core-isolation.test.mjs`)
- `scripts/{review-state,supervisor-audit,supervisor-launch,config,fence,beads-fence.py,redact,telemetry,telemetry-harvest,transcript-query}.*` — SLP state machine, `$0` audit, OS fence (`bwrap`/Landlock+seccomp), OTel GenAI telemetry & secret redaction
- `scripts/workflow/{phase0-init,bead-lint,wrapup-digest}.mjs` — `$0` deterministic workflow helpers
- `evals/` & `scripts/eval/` — 50-case Seeded-Defect Reviewer Gold benchmark, 25-task Behavioral Eval suite, Paired Statistical A/B engine (`McNemar` + cluster bootstrap), Drift Detector, and Hook Latency benchmark
- `pi/` — `pi` host adapter (`pi/extension/toolmap.ts` C3 Exact sets)
- `docs/architecture.md` — Full historical architecture, security boundary notes, and fence/hook deep dive
- `docs/audit-and-eval.md` — End-to-end Audit & Eval playbook (Tier 1 `$0` gates, 50-case Reviewer Gold, 25-task Behavioral A/B, telemetry/shadow mode, and 2-axis pre-merge review)

## Configuration (`~/.oh-my-beads/config.json`)

| Key | Values (Default) |
|-----|------------------|
| `profile` | `"balanced"` (default) \| `"max"` \| `"economy"` |
| `supervisor` | `at: ["round"]`, `mode: "hybrid"\|"always"\|"deterministic"`, `timeoutSec: 180`, `maxBudgetUsd: 1` |
| `enforce` | `doneGate: "deny"\|"warn"\|"off"`, `masterScope: "warn"\|"deny"\|"off"`, `fence: "off"\|"on"`, `shadowRules: []` |
| `telemetry` | `enabled: false` (or `OMB_TELEMETRY=1`), `captureContent: false` (secrets redacted by default) |
| `review` | `skipMaxFiles: 1` |

## Verification & Eval Commands

```bash
npm test                        # Unit + hook + eval-harness suite
npm run test:pi                 # pi-port host-isolation & contract suite
npm run validate                # claude plugin validate --strict .
npm run eval:drift -- --strict  # Doc-Code Drift gate (must be 0 errors)
npm run eval:bench-hooks        # Hook cold-start latency p50/p95/p99
npm run eval:validate-corpora   # Validate 50 Reviewer Gold + 25 Behavioral + 3 fixtures
npm run eval:behavioral -- --mode hook-replay  # Deterministic adversarial trajectory suite
npm run eval:reviewer -- --mode dry-run        # Reviewer Gold scorer self-check
npm run eval:ab -- --mode dry-run              # Paired A/B statistical Pareto gate check
```
