# OPT-06: Model & Effort Profiles (balanced / max / economy) + Mode-Aware Role Routing

- **Ticket ID:** `OPT-06`
- **Bead ID:** `ohmybeads-opt-2026-12-omb-flow-uu8.6`
- **Priority:** `P1`
- **Type:** `feature`
- **Plan Reference:** `.oh-my-beads/plans/omb-flow-optimization.md` (Track 6)
- **Labels:** `optimization, config, cost`
- **Depends On:** `AUD-26`, `OPT-05`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
`scripts/config.mjs:30-44` hardcodes `opus` on 5 roles (`master`, `scout`, `architect`, `code-reviewer`, `supervisor`) with no profile switcher and no mode-level routing (`architect` Planning vs Decomposition both burn `opus`).

## Scope
### In Scope
- modify: `scripts/config.mjs` (`MODEL_PROFILES`, `DEFAULT_PROFILE = "balanced"`, `DEFAULT_MODELS`, internal `loadConfigWithMeta(host)`, `loadConfig(host)`, `getModelForRole(role, hostOrOpts?)`)
- modify: `scripts/core/keyword-detector.mjs:88-102` (`buildModelConfigSection` returns `""` on default `balanced` with no overrides; displays non-default profile/overrides)
- modify: `scripts/core/session-start.mjs:380-388` (profile-aware custom model banner)
- modify: `skills/master/SKILL.md` (Spawn Table model column notes `balanced` defaults — 0 net lines added, stays `<= 365/380`)
- modify: `skills/setup/SKILL.md`, `AGENTS.md`

### Out of Scope
- `pi/extension/toolmap.ts` (unchanged)
- `AUD-26` prompt bloat & `/tasks` color cleanup

## Locked Design Decision
1. **Model Profiles (`scripts/config.mjs`):**
   - `MODEL_PROFILES` (`Object.freeze`'d) with `DEFAULT_PROFILE = "balanced"` and `DEFAULT_MODELS = MODEL_PROFILES.balanced`:
     - `balanced`: `master: "sonnet"`, `scout: "sonnet"`, `fast-scout: "haiku"`, `architect: "opus"`, `worker: "sonnet"`, `reviewer: "sonnet"`, `explorer: "haiku"`, `executor: "sonnet"`, `verifier: "sonnet"`, `code-reviewer: "sonnet"`, `security-reviewer: "sonnet"`, `test-engineer: "sonnet"`, `supervisor: "sonnet"`.
     - `max`: `master/scout/architect/code-reviewer/supervisor: "opus"`, `explorer: "haiku"`, others `"sonnet"`.
     - `economy`: `architect: "sonnet"`, `explorer/fast-scout: "haiku"`, others `"sonnet"`.
2. **Explicit Precedence via `loadConfigWithMeta(host)`:**
   - `loadConfig(host)` returns `{ profile, models, supervisor, enforce, review }`.
   - Internal `loadConfigWithMeta(host)` returns `{ config, explicitModels }` capturing the exact map of valid `models[role]` keys explicitly set in `config.json` (distinguishing an explicit user `models: { architect: "opus" }` from the merged `balanced` default!).
   - `getModelForRole(role, hostOrOpts?)` (backward-compatible: accepts `host` OR `{ host, mode, risk }`) resolves strictly in order:
     1. `explicitModels[role]` (explicit user override ALWAYS wins)
     2. Profile mode/risk rule:
        - `balanced`: `architect` with `mode` in `["decomposition", "testcases", "lite"]` → `"sonnet"` (`"planning"`/`"planning-revision"` → `"opus"`); `code-reviewer` with `risk === "R3"` → `"opus"`; `executor` with `mode === "trivial"` → `"haiku"`.
        - `max`: no downgrades (`architect` & `code-reviewer` stay `"opus"`).
        - `economy`: no `opus` escalations (`R3` stays `"sonnet"`; `executor` with `mode === "trivial"` → `"haiku"`).
     3. `MODEL_PROFILES[profile][role]`
     4. Fallback `"sonnet"`.
3. **Silent Default Formatting:** `buildModelConfigSection()` (`keyword-detector.mjs:88-102`) returns `""` when `profile === DEFAULT_PROFILE` and no custom `models` overrides differ from `DEFAULT_MODELS` (preserving all `kd-*` fixtures in `cc-golden.json`).

## Implementation Plan
1. Implement `MODEL_PROFILES`, `DEFAULT_PROFILE`, `loadConfigWithMeta(host)`, updated `loadConfig(host)`, and mode/risk-aware `getModelForRole(role, hostOrOpts?)` in `scripts/config.mjs`.
2. Update `buildModelConfigSection()` in `scripts/core/keyword-detector.mjs:88-102` and custom model banner in `scripts/core/session-start.mjs:380-388`.
3. Update `skills/master/SKILL.md` Spawn Table model column (0 net lines), `skills/setup/SKILL.md`, and `AGENTS.md`.
4. Update the exact pinned config tests & golden fixture listed below and add new precedence tests.

## Invariants & Guardrails
- **Host purity (`scripts/config.mjs`, `scripts/core/*.mjs`):** Read only `host.env`/`host.homeDir`, never `process.env`/`homedir()`.
- **Frozen exports:** `DEFAULT_MODELS`, `MODEL_PROFILES`, `DEFAULT_SUPERVISOR`, `DEFAULT_ENFORCE`, `DEFAULT_REVIEW` remain `Object.freeze`'d (`test/pi/core-isolation.test.mjs:328-348`).
- **Docs lint:** `skills/master/SKILL.md <= 380` lines.

## Impacted Tests & Fixtures
- **Update intentionally:**
  - `test/run-tests.mjs:4171,4174,4187` (`balanced` defaults: `master === "sonnet"`, `fast-scout === "haiku"`, `scout === "sonnet"`, plus explicit `profile: "max"` test)
  - `test/run-tests.mjs:4595-4609,4639-4652` (change override fixture from `master: "sonnet"` to `master: "opus"` so both `master` and `worker` override `balanced` defaults)
  - `test/supervisor.test.mjs:439-456` (`balanced` default `models.supervisor === "sonnet"`, plus `profile: "max"` → `"opus"`)
  - `test/pi/core-isolation.test.mjs:236,347` (`balanced` default `models.master === "sonnet"` + `MODEL_PROFILES` immutability)
  - `test/pi/fixtures/context/cc-golden.json:263-269` (`ss-model-config` fixture updated for `balanced` `DEFAULT_MODELS`)
- **Must stay green:** All `kd-*` fixtures in `test/pi/fixtures/context/cc-golden.json`, `test/pi/host-helpers.test.mjs:130`, `test/docs.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| No `config.json` → `getModelForRole("architect", { mode: "planning" })` vs `{ mode: "decomposition" }` | `"opus"` vs `"sonnet"` (`balanced` default) |
| `config.json` `{ "models": { "architect": "opus" } }` → `getModelForRole("architect", { mode: "decomposition" })` | `"opus"` (Tier 1 explicit user override beats Tier 2 mode rule!) |
| No `config.json` → `getModelForRole("code-reviewer", { risk: "R3" })` vs `{ risk: "R2" }` | `"opus"` vs `"sonnet"` |
| `config.json` `{ "profile": "max" }` → `getModelForRole("master")` / `getModelForRole("supervisor")` | `"opus"` / `"opus"` |
| `config.json` `{ "profile": "economy" }` → `getModelForRole("code-reviewer", { risk: "R3" })` | `"sonnet"` (no Opus escalation in `economy`) |
| No `config.json` → `buildModelConfigSection(host)` | `""` (`kd-*` golden fixtures unchanged) |

## Verify Commands
```bash
node --test test/pi/core-isolation.test.mjs test/pi/core-context.test.mjs
node test/supervisor.test.mjs && node test/run-tests.mjs && node test/docs.test.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `scripts/config.mjs` supports `profile: "balanced" | "max" | "economy"` (default `"balanced"`) and `getModelForRole(role, { host, mode, risk })` with exact 4-tier precedence via `loadConfigWithMeta(host)`.
- [ ] `buildModelConfigSection()` stays silent on default `balanced` with no overrides (`kd-*` golden fixtures untouched).
- [ ] All 5 impacted test sites & `cc-golden.json` `ss-model-config` are updated cleanly and pass.
- [ ] `npm test`, `npm run test:pi`, and `node test/docs.test.mjs` pass.

Risk: R2
Disposition: Engineer
