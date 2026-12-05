# AUD-04: Fix keyword-detector.mjs isInformational() false negatives, sanitize() order, cancel symmetry & classifyFastIntent()

- **Ticket ID:** `AUD-04`
- **Bead ID:** `ohmybeads-audit-2026-12-omb-5um.4`
- **Priority:** `P0`
- **Type:** `bug`
- **Workstream:** `A — Runtime State, Stop Hook & Routing`
- **Labels:** `audit, routing, keyword-detector`
- **Depends On:** `AUD-01`
- **Risk:** `R2`
- **Disposition:** `Engineer`

## Problem & Evidence
Multiple regex and parsing bugs in `scripts/core/keyword-detector.mjs` cause silent false negatives, accidental cancellations, and wrong intent routing:
1. **`isInformational()` false negatives (`L124`):** Lacks leading `\b` and makes the auxiliary verb group optional (`?`). Any imperative prompt containing `why `, `how `, `where `, `can `, `does `, or suffix-matching words like `show ` (`how `), `scan ` (`can `), `throw ` (`how `) within ±80 chars of the keyword is silently suppressed — including `skills/prompt-leverage/SKILL.md:95`'s own `<Good>` example (`"mr.fast analyze why the API returns 500 errors"`). Also omits space variants `"mr fast"`, `"mr. fast"`, `"mr beads"`, `"mr. beads"` (`L390-392,L406-412`), so `"what is mr fast?"` triggers Mr.Fast.
2. **Cancel vs Invoke asymmetry (`L40-42` vs `L54-56`):** `"cancel mr. fast"`, `"cancel mr. beads"`, and `"stop oh-my-beads"` miss the cancel regexes and fall through to `invoke-fast` / `invoke`, **starting** a session instead of cancelling it.
3. **Unguarded `cancel` (`L414-422`):** `cancel` has neither `isInformational()` nor `NEGATOR`, so `"what does cancel omb do?"` and `"don't cancel omb"` immediately deactivate `session.json` and write `cancel-signal.json`.
4. **Non-invoke keyword hijacking (`L38-57,L401-462`):** `NEGATOR` and `firstEffectiveIndex` apply only to `invoke`/`invoke-fast`. Prompts like `"mr.fast fix the fetch docs button"` or `"mr.fast don't save this to localStorage"` get hijacked by `external-context` / `learn`.
5. **`sanitize()` ordering bug (`L108-109`):** Inline backtick stripping (`/`[^`]+`/g`) runs before fenced code block stripping (`/```[\s\S]*?```/g`). A fenced JS block containing a template literal (e.g. ``const s = `omb`;``) leaks `omb`/`mr.fast`/`cancel omb` to keyword detection.
6. **`classifyFastIntent(raw)` bugs (`L192-239,L476-498`):** Runs on unsanitized `raw` so URLs with ports (`https://api.example.com:8080/users`) and stack traces (`at foo (src/app.js:12)`) falsely trigger Turbo; `"mr.fast fix bug, don't redesign"` triggers Complex; and `L490` overwrites an already-active Mr.Fast session with `active: false` when a Complex match occurs.
7. **Command-variant gaps (`L56,L408-410`):** `"supervise omb"` hits `L56` (`invoke`, starting Mr.Beads instead of ignoring or pointing to `/oh-my-beads:supervise`), and `isInformational()` for `update` (`L408`), `setup` (`L409`), and `doctor` (`L410`) misses `"upgrade omb"`, `"update oh-my-beads"`, `"updateomb"`, `"setup oh-my-beads"`, and `"doctor oh-my-beads"`.

## Scope
### In Scope
- `scripts/core/keyword-detector.mjs` (`KEYWORDS`, `sanitize`, `isInformational`, `classifyFastIntent`, precedence & cancel guards)
- Regression tests in `test/run-tests.mjs` and `test/e-enforcer.test.mjs`

### Out of Scope
- Session state directory unification (`AUD-01`)
- Mr.Fast Turbo/Standard target skill name (`AUD-03`)

## Locked Design Decision
In `sanitize()`, strip fenced code blocks BEFORE inline backticks. Rewrite `isInformational()` with `\b` and explicit meta-inquiry phrasing directed at the keyword (e.g. `what is <kw>`, `how does <kw> work`, `explain <kw>`, `when to use <kw>`, trailing `?` when not an imperative command), covering space variants (`mr fast`, `mr. fast`, `mr beads`, `mr. beads`) and command variants (`upgrade omb`, `update/setup/doctor oh-my-beads`). Symmetrize cancel regexes (`cancel\s*mr\.?\s*fast`, `stop\s*mr\.?\s*fast`, `cancel\s*mr\.?\s*beads`, `stop\s*oh-my-beads`) and guard `cancel` with `isInformational()` + `NEGATOR`. Give explicit leading `omb`/`mr.fast` invoke precedence over incidental `"fetch docs"`/`"save this"` in task text. Exclude `"supervise omb"` from `invoke`. Run `classifyFastIntent(clean)` with URL/stack-trace exclusion and `NEGATOR` guard, never overwriting an active Mr.Fast session on Complex advice.

## Implementation Plan
1. In `sanitize()` (`L108-109`), strip fenced code blocks (` ```...``` `) **before** inline backticks.
2. Rewrite `isInformational()` with word boundaries (`\b`) and require genuine inquiry phrasing directed at the keyword (not imperative prompts like `"mr.fast analyze why..."` or `"mr.fast show..."`), and pass all space variants (`mr fast`, `mr. fast`, `mr beads`, `mr. beads`).
3. Symmetrize cancel regexes (`cancel\s*mr\.?\s*fast`, `stop\s*mr\.?\s*fast`, `cancel\s*mr\.?\s*beads`, `stop\s*oh-my-beads`) and apply both `isInformational()` and `NEGATOR` to `cancel` and non-invoke keywords; give explicit leading `omb`/`mr.fast` commands precedence over incidental `"fetch docs"` / `"save this"` substrings in the task body.
4. Run `classifyFastIntent()` on sanitized text (stripped of URLs/code blocks), respect negation for `COMPLEX_PATTERNS`, avoid treating bare stack traces as Turbo, and never overwrite an active Mr.Fast session with `active: false` on a Complex suggestion.
5. Exclude `"supervise omb"` from `invoke` (or point to `/oh-my-beads:supervise`) and pass all matched command variants (`upgrade omb`, `update oh-my-beads`, `updateomb`, `setup oh-my-beads`, `doctor oh-my-beads`) to `isInformational()`.

## Invariants & Guardrails
- **Host purity (`scripts/core/*.mjs`):** Statically verified by `test/pi/core*.test.mjs`. Never read `process.env`, `Date.now()`, `process.cwd()`, `os.homedir()`, stdin, or stdout directly inside `scripts/core/*.mjs` — always use `host.env`, `host.now()`, `host.projectDir`, `host.homeDir`.
- **Negator parity:** Preserve `skip ahead|right|directly|over|straight to omb` positive match vs `skip omb` negation (`test/e-enforcer.test.mjs` N8).
- **Complex state contract:** When no Mr.Fast session is active, preserve existing Complex suggestion behavior pinned in `test/run-tests.mjs:2025-2033`.

## Impacted Tests & Fixtures
- **Update intentionally:** None expected unless an old test asserted a broken false negative.
- **Must stay green:** `test/e-enforcer.test.mjs` (N8), `test/run-tests.mjs:2025-2033`, `test/pi/core-context.test.mjs`.

## Concrete Test Cases (Input → Expected)
| Input / Scenario | Expected Outcome |
|---|---|
| `mr.fast analyze why the API returns 500 errors` | Triggers `invoke-fast` (NOT suppressed by `isInformational`) |
| `mr.fast show the bug in router.ts` / `mr.fast scan for leaks` | Triggers `invoke-fast` |
| `what is mr fast?` / `what does cancel omb do?` / `don't cancel omb` | Returns `null` (no invoke, no cancel mutation) |
| `cancel mr. fast` / `cancel mr. beads` / `stop oh-my-beads` | Triggers `cancel` (NOT `invoke`) |
| ```` ```js\nconst s = `omb`;\n``` ```` | Ignored (`null`) |
| `mr.fast fix the fetch docs button` | Routes to Mr.Fast (NOT `external-context`) |
| `supervise omb` | Does NOT trigger `invoke` |
| `mr.fast fix https://api.example.com:8080/users` | `standard` (NOT `turbo`); `mr.fast fix bug, don't redesign` → `standard` (NOT `complex`) |

## Verify Commands
```bash
node test/e-enforcer.test.mjs && node --test test/pi/core-context.test.mjs
node test/run-tests.mjs
npm test && npm run test:pi
```

## Acceptance Criteria
- [ ] `"mr.fast analyze why the API returns 500 errors"`, `"mr.fast show the bug in router.ts"`, and `"mr.fast scan for leaks"` all trigger `invoke-fast`.
- [ ] `"what is mr fast?"`, `"what does cancel omb do?"`, and `"don't cancel omb"` do NOT trigger invoke or mutate session state.
- [ ] `"cancel mr. fast"`, `"cancel mr. beads"`, and `"stop oh-my-beads"` trigger `cancel`, not `invoke`.
- [ ] Keywords inside fenced JS template literals are ignored by `sanitize()`.
- [ ] `"mr.fast fix the fetch docs button"` routes to Mr.Fast, not `external-context`.
- [ ] URLs with ports do not trigger Turbo; `"don't redesign"` does not trigger Complex; Complex suggestions do not deactivate an active Mr.Fast session.
- [ ] `"supervise omb"` does not trigger `invoke`, and `"what does upgrade omb / doctor oh-my-beads do?"` is treated as informational.
- [ ] `npm test` and `npm run test:pi` pass.

Risk: R2
Disposition: Engineer
