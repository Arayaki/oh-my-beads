# OMB Hub — Incremental OMC Pattern Adoption Plan

## What OMC Hub Does (That OMB Doesn't Yet)

| Pattern | OMC | OMB Today |
|---------|-----|-----------|
| Context Injection | Priority-based collector (critical/high/normal/low) | None — relies on CLAUDE.md only |
| Session Manager | .omc/state/sessions/ + project-memory.json | .oh-my-beads/state/session.json (basic) |
| Skill Injector | Separate skill-injector.mjs hook | Bundled in keyword-detector |
| Magic Keywords | 15+ keyword triggers | 4 triggers (omb, mr.fast, mr.beads, cancel) |
| CLAUDE.md Template | Generated with OMC:START/END markers | Static, manually maintained |
| Hub Skill | omc-reference auto-loaded as context | None |
| External Context | external-context skill (parallel WebSearch agents) | None |
| Project Memory | Persistent cross-session JSON store | None |
| Model Routing | haiku/sonnet/opus per agent type | Defined in agent frontmatter |
| HUD/Statusline | omc-hud.mjs statusline integration | statusline skill exists |

## Incremental Adoption Tiers

### Tier 1: Foundation (Low risk, high value)
1. **OMB Reference Skill** — Auto-loaded skill with agent catalog, tool reference, protocol summary
2. **Project Memory** — Cross-session JSON store at .oh-my-beads/project-memory.json
3. **Marketplace.json** — Verify format matches OMC schema

### Tier 2: Context Enhancement (Medium effort)
4. **Skill Injector Hook** — Separate from keyword-detector
5. **CLAUDE.md Generator** — Setup skill generates CLAUDE.md with markers
6. **More Magic Keywords** — debug, review, validate, etc.

### Tier 3: Advanced Hub (Higher effort)
7. **Context Collector** — Priority-based context injection
8. **External Context Skill** — Parallel WebSearch for SDK/API docs
9. **Session Dashboard** — Enhanced statusline + session overview

## Recommended: Start with Tier 1
