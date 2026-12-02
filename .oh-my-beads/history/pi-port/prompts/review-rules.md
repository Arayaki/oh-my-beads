## Review rules (pi port)

Repo: /home/nhatsang/Working/Code/OhMyBeads (cwd). Read-only except your one report file.

Scope: the diff named in your task (`git diff`, plus untracked files under scripts/core and test/pi). Read the bead (`br show <id> --json`, read only) and only the CONTRACTS.md sections it names.

Check, in this order:
1. Each acceptance criterion: met, with file:line evidence.
2. CC unchanged: `git diff --stat hooks/` empty; CC shell output unchanged.
3. Contract violations: workflow selection (root-only writes), identity keyed by child session + generation (resume rotates the run id), host purity (no stdin/stdout/process.exit/ambient process.env in cores).
4. Real regressions in changed signatures and callers.

Do not report style nits. Report a finding only if you can name file:line and a concrete failing case. Run at most: the focused `node --test` file and `npm run test:pi`. Do not run `npm test` (the parent runs it).

Report: under 120 lines. Sections: Prior findings (RESOLVED/PARTIAL/OPEN, only on re-review), Findings (P1 blocking / P2 / P3, each: evidence, failing case, exact fix), AC table.
Last line: REVIEW RESULT: <APPROVE|FINDINGS> P1=<n> P2=<n> P3=<n>
