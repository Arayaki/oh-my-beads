---
name: prompt-leverage
description: >-
  Automatically strengthens raw user prompts into execution-ready instruction sets.
  Runs transparently on every keyword-triggered invocation (both Mr.Beads and Mr.Fast).
  Detects task type (coding/research/writing/review/planning/analysis), infers effort
  intensity (Light/Standard/Deep), and injects structured framework blocks: Objective,
  Context, Work Style, Tool Rules, Output Contract, Verification, Done Criteria.
  Can also be invoked manually for standalone prompt improvement.
disable-model-invocation: true
---

<Purpose>
Turn raw user prompts into stronger working prompts without changing the underlying intent.
Preserve the task, fill in missing execution structure, and add only enough scaffolding to
improve reliability. Runs automatically on every oh-my-beads keyword detection.
</Purpose>

<Use_When>
- Automatically on every Mr.Beads/Mr.Fast invocation (built into keyword-detector)
- Manually when the user wants to improve an existing prompt
- When building reusable prompt templates
</Use_When>

<Do_Not_Use_When>
- The user has already provided a fully structured prompt with all framework blocks
- The prompt is a one-word command or trivial request
</Do_Not_Use_When>

<Why_This_Exists>
Raw prompts often lack execution structure — missing verification criteria, vague output
expectations, no tool rules. Prompt-leverage adds just enough scaffolding to guide agents
toward correct, useful results instead of merely plausible ones. The key insight from
research: prompts that include explicit verification steps and done criteria produce
measurably better outputs.
</Why_This_Exists>

<Execution_Policy>
- Preserve the user's objective, constraints, formatting (newlines and fenced code blocks), and tone
- Prefer adding missing structure over rewriting everything
- Keep prompts proportional — don't over-specify simple tasks
- Mr.Fast mode caps intensity at Light (speed over thoroughness)
</Execution_Policy>

<Steps>
1. **Task Detection**
   Classify the prompt using word-boundary (`\b...\b`) keyword matching so substrings like `"prefix"` or `"rapid"` do not false-match `"fix"` or `"api"`:
   | Task Type | Trigger Words |
   |-----------|--------------|
   | coding | code, bug, fix, implement, api, endpoint, refactor, test |
   | research | research, compare, find, investigate, sources |
   | writing | write, draft, email, memo, document, readme |
   | review | review, audit, critique, evaluate, assess |
   | planning | plan, roadmap, strategy, design, architect |
   | analysis | analyze, explain, diagnose, root cause, debug |

2. **Intensity Inference**
   | Level | Trigger |
   |-------|---------|
   | Deep | Word-boundary match on "careful", "deep", "thorough", "high stakes", "production", "critical", "complex", "security", "architecture" |
   | Standard | coding, research, review, analysis tasks (default) |
   | Light | writing, planning, simple tasks |

   Mr.Fast mode: caps at Light (never Standard or Deep).

3. **Guardrail Injection**
   Preserve the trimmed user prompt verbatim (including newlines, stack traces, and fenced code blocks), then append natural-prose guardrails with no visible framework labels:
   - **Tool Rules** — task-specific tool guidance
   - **Reasoning Depth** — `Standard` adds first-principles reasoning; `Deep` additionally requires enumerating edge cases, failure modes, and rollback/security implications; `Light` omits both
   - **Output Contract** — expected result format
   - **Verification** — task-specific correctness checks

4. **Output**
   `upgradePrompt(rawPrompt, options)` returns `{ augmented, task, intensity }`. `augmented` embeds the original prompt followed by the guardrails; `keyword-detector.mjs` injects `augmented` directly into `additionalContext` (no separate duplicate original section).
</Steps>

<Tool_Usage>
- This skill has NO tool requirements — it operates on text only
- Implementation: `scripts/prompt-leverage.mjs` (zero-dependency ESM module)
- Integration point: `scripts/keyword-detector.mjs` imports and applies it automatically
</Tool_Usage>

<Examples>
<Good>
Input: "fix the login validation bug"
Output task: coding, intensity: Standard
Augmented adds: file inspection rules, lint/test verification, regression check criteria
Why good: Original intent preserved, useful structure added for coding work
</Good>

<Good>
Input: "mr.fast analyze why the API returns 500 errors"
Output task: analysis, intensity: Light (capped from Standard by mr.fast)
Augmented adds: systematic tracing guidance, root cause verification, evidence requirements (omitting Standard/Deep reasoning blocks for speed)
Why good: Analysis task correctly detected, intensity capped at Light for fast mode
</Good>

<Bad>
Input: "fix typo in README"
If prompt-leverage adds Deep intensity + 6 framework blocks:
Why bad: Over-specified. A simple fix needs Light intensity with minimal scaffolding.
</Bad>
</Examples>

<Advanced>
## Framework Reference

The framework blocks follow the synthesis from `${CLAUDE_SKILL_DIR}/references/framework.md`:

```
Goal → Context → Work Style → Tool Rules → Output Contract → Verification → Done
```

### Intensity Levels

- **Light**: simple edits, formatting, quick rewrites, and all Mr.Fast runs — minimal scaffolding (omits deep-reasoning and edge-case guardrails)
- **Standard**: typical coding, research, review, analysis in Mr.Beads — adds first-principles reasoning guardrail
- **Deep**: high-stakes, production, security, architecture in Mr.Beads — adds first-principles reasoning plus explicit edge-case, failure-mode, and rollback/security verification guardrail

### Task-Specific Tool Rules

| Task | Tool Guidance |
|------|--------------|
| coding | Inspect files/deps first, validate narrowly before broadening |
| research | Retrieve evidence from reliable sources, don't guess checkable facts |
| review | Read context for intent before critiquing, distinguish confirmed vs plausible |
| analysis | Trace systematically, read actual code/data before hypothesizing |
| planning | Explore existing structure before proposing new architecture |

### Integration Architecture

```
User prompt → keyword-detector.mjs
                  ↓
              prompt-leverage.mjs (upgradePrompt)
                  ↓
              Augmented prompt (original prompt verbatim + woven guardrails) → additionalContext
                  ↓
              Skill invocation (mr-fast or master)
                  ↓
              Agent receives the augmented prompt
```

The augmented prompt is advisory — agents use it to guide their execution style but
the original user request remains the source of truth for what to build.
</Advanced>
