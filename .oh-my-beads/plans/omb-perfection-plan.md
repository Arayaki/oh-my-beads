# OMB Perfection Plan — v2.0

> Goal: Make Oh-My-Beads production-ready, on par with oh-my-claudecode (OMC) in UX,
> then benchmark OMB vs bare Claude Code across models.

## Phase 1: Core Improvements (Beads Issues)

### Epic 1: Installation & Onboarding

**E1-1: Install Wizard Skill** (`skills/setup/SKILL.md`)
- Interactive 3-phase setup: pre-check → install → configure
- Phase A: Detect existing hooks, CLAUDE.md, beads_village MCP availability
- Phase B: Wire hooks.json into user's `.claude/settings.json` (or guide them)
- Phase C: Append OMB section to project CLAUDE.md with keyword triggers + workflow overview
- Reference: OMC's `/omc-setup` pattern (4-phase wizard)
- Deliverable: New `skills/setup/SKILL.md`

**E1-2: Install Doctor Upgrade** (`skills/doctor/SKILL.md`)
- Expand from session-only diagnostics to full installation health:
  - Check hooks.json registered in Claude Code settings
  - Check beads_village MCP server reachable (init test)
  - Check .oh-my-beads/ directory structure exists
  - Check CLAUDE.md has OMB section
  - Check all scripts executable and parseable (syntax check)
  - Check plugin.json/marketplace.json version sync
- Self-repair for common issues (create missing dirs, re-wire hooks)
- Deliverable: Updated `skills/doctor/SKILL.md`

**E1-3: README.md** (user-facing)
- Quickstart: "Say `omb build me X` or `mr.fast fix Y`"
- Two-mode overview with ASCII workflow diagram
- Installation: marketplace install + `/oh-my-beads:setup`
- Configuration: env vars (OMB_MAX_OUTPUT_CHARS, etc.)
- Troubleshooting: `/oh-my-beads:doctor`
- Deliverable: `README.md`

### Epic 2: Status Line / HUD

**E2-1: Status Line Skill** (`skills/statusline/SKILL.md`)
- Configure Claude Code status line to show OMB session state:
  - Mode (Mr.Beads / Mr.Fast / idle)
  - Current phase (e.g., "Phase 2: Planning")
  - Active agent count
  - Failure count / reinforcement count
- Use `statusline-setup` agent pattern from Claude Code
- Read .oh-my-beads/state/session.json for live data
- Deliverable: New `skills/statusline/SKILL.md`

**E2-2: Session Banner Enhancement** (`scripts/session-start.mjs`)
- Richer startup banner: version, active mode, phase, time elapsed
- On resume: show what was in-progress + handoff summary
- Show keyword reminders: "Say 'omb', 'mr.fast', or 'cancel omb'"
- Deliverable: Updated `scripts/session-start.mjs`

### Epic 3: Mr.Beads Workflow Tweaks

**E3-1: Master Learnings Injection**
- Master reads critical-patterns.md at Phase 0
- Injects relevant patterns into Scout and Architect spawn prompts
- Prevents known anti-patterns from recurring
- Deliverable: Updated `skills/master/SKILL.md` Phase 0

**E3-2: Phase 2 Structured Revision**
- HITL Gate 2: if user says "revise", track feedback explicitly
- Architect re-enters planning with user feedback as constraints
- Max 3 revision cycles, then escalate
- Deliverable: Updated `skills/master/SKILL.md` Phase 2 + `skills/architect/SKILL.md`

**E3-3: Phase 4 Bead Conflict Detection**
- After decomposition, scan bead file_scope for overlaps
- If 2+ beads claim same file: merge or add dependency
- Emit warning if >30 beads created (suggest grouping)
- Deliverable: Updated `skills/architect/SKILL.md` Phase 4

**E3-4: Phase 5 Spike Failure Fallback**
- If spike returns NO: offer user "Reduce scope" or "Accept risk" or "Revise plan"
- Track spike outcomes for compounding learnings
- Deliverable: Updated `skills/validating/SKILL.md`

**E3-5: Phase 7 Review Specialist Tie-Breaking**
- If specialists disagree: most-severe-wins (security > code-quality > architecture)
- Master aggregates verdicts with priority ranking
- Deliverable: Updated `skills/reviewer/SKILL.md` + `skills/master/SKILL.md`

**E3-6: Critical-Patterns Pruning**
- After compounding writes new patterns, check total count
- If >50 entries: archive oldest 20 to critical-patterns-archive.md
- Keep signal-to-noise ratio in learnings flywheel
- Deliverable: Updated `skills/compounding/SKILL.md`

### Epic 4: Mr.Fast Workflow Tweaks

**E4-1: Lightweight Review Step**
- After Executor completes, spawn a quick code review (haiku model)
- Check: no obvious bugs, no security issues, tests pass
- If FAIL: one retry with review feedback
- Keeps Mr.Fast lightweight (<5 min total) while adding quality gate
- Deliverable: Updated `skills/mr-fast/SKILL.md`

**E4-2: Mr.Fast Resume Path**
- If Mr.Fast session interrupted, offer Resume option on next startup
- Read last state + executor progress → continue from where left off
- Deliverable: Updated `scripts/session-start.mjs` + `skills/mr-fast/SKILL.md`

### Epic 5: Plugin Metadata & Polish

**E5-1: Version Sync**
- Align marketplace.json to 1.1.0 (matches plugin.json)
- Add detailed feature list and onboarding keywords to marketplace.json
- Deliverable: Updated `.claude-plugin/marketplace.json`

**E5-2: Plugin Manifest Enhancement**
- Add `hooks` field pointing to hooks/hooks.json
- Add `setup` field pointing to skills/setup/SKILL.md
- Deliverable: Updated `.claude-plugin/plugin.json`

## Phase 2: Benchmark Design

### Benchmark Architecture

Two isolated sandbox directories, same Claude Code base URL/config:
```
/tmp/omb-benchmark/
  sandbox-bare/          # Claude Code without OMB plugin
    .claude/settings.json  # base config, NO plugin hooks
    project/               # test project files
  sandbox-omb/           # Claude Code WITH OMB plugin
    .claude/settings.json  # base config + OMB hooks wired
    project/               # identical test project files
```

### Test Task Set (8 tasks, increasing complexity)

| # | Task | Category | Complexity | Expected Time |
|---|------|----------|------------|---------------|
| T1 | Fix a typo in README.md | Trivial fix | 1/5 | <30s |
| T2 | Add input validation to a form handler | Small feature | 2/5 | 1-3 min |
| T3 | Debug a failing test (wrong mock setup) | Debugging | 2/5 | 1-3 min |
| T4 | Refactor authentication middleware to use JWT | Medium refactor | 3/5 | 5-10 min |
| T5 | Add REST API endpoint with DB CRUD + tests | Feature | 3/5 | 5-15 min |
| T6 | Build user registration flow (frontend + backend + DB) | Full-stack | 4/5 | 10-20 min |
| T7 | Implement rate limiting middleware with Redis + tests + docs | Complex feature | 4/5 | 15-25 min |
| T8 | Multi-service integration: auth + billing + notification | System design | 5/5 | 20-40 min |

### Benchmark Matrix

| Configuration | Model | Plugin | Runs |
|---------------|-------|--------|------|
| A1 | claude-sonnet-4-6 | None (bare) | 1x each task |
| A2 | claude-sonnet-4-6 | OMB (Mr.Fast for T1-T3, Mr.Beads for T4-T8) | 1x each task |
| B1 | claude-haiku-4-5 | None (bare) | 1x each task |
| B2 | claude-haiku-4-5 | OMB (Mr.Fast for T1-T3, Mr.Beads for T4-T8) | 1x each task |

### Metrics per Task

| Metric | How to Measure |
|--------|----------------|
| **Completion** | Did the task complete successfully? (PASS/PARTIAL/FAIL) |
| **Quality Score** | Code review: correctness, style, tests, security (0-10) |
| **Time to Complete** | Wall clock from prompt to final output |
| **Token Usage** | Input + output tokens consumed |
| **Agent Spawns** | Number of subagent invocations (OMB only) |
| **Tool Calls** | Total tool invocations |
| **Errors Encountered** | Build/test/lint failures during execution |
| **Retries** | How many times agent retried failed operations |
| **Files Modified** | Count of files created/edited |

## Phase 3: Benchmark Execution

1. Create sandbox directories with identical starter project
2. Configure Claude Code settings for each sandbox
3. Run bare benchmarks (A1, B1) — record all metrics
4. Run OMB benchmarks (A2, B2) — record all metrics
5. Collect results into structured data

## Phase 4: Report

Generate `benchmark-report.md` with:
- Executive summary (1 paragraph)
- Methodology description
- Per-task comparison tables
- Aggregate metrics (average quality, time, tokens)
- Model comparison (sonnet vs haiku)
- Plugin impact analysis (bare vs OMB)
- Strengths and weaknesses identified
- Conclusions and recommendations

## Implementation Order

```
Batch 1 (parallel, foundation):
  E1-1: Install wizard
  E1-3: README.md
  E2-1: Status line skill
  E5-1: Version sync
  E5-2: Plugin manifest

Batch 2 (parallel, workflow tweaks):
  E1-2: Doctor upgrade
  E2-2: Session banner
  E3-1: Master learnings injection
  E3-2: Phase 2 revision
  E3-3: Bead conflict detection
  E3-6: Critical-patterns pruning
  E4-1: Mr.Fast review step
  E4-2: Mr.Fast resume

Batch 3 (depends on Batch 2):
  E3-4: Spike failure fallback
  E3-5: Review tie-breaking

Batch 4 (benchmark, depends on Batch 1-3):
  Benchmark setup
  Benchmark execution
  Report generation
```
