# Review — ohmybeads-rv3 (P2.1)

Scope: uncommitted `package.json` and `test/pi/package-manifest.test.mjs`. No review of `pi/extension/*` implementation.

## Findings

### P2 — the pinned runner is an npm dependency, but is not included in the tarball

- **Evidence:** `package.json:6–17,31–33` includes the OMB `pi/` tree and pins `pi-subagents` to `0.34.0`, but does not declare it in `bundleDependencies`. Pi 1.7.0 `docs/packages.md:102–116` requires Pi package dependencies used as resources to be included in the published tarball and referenced through `node_modules`. Here the runner is an explicitly loaded extension resource under the controlled profile (`.oh-my-beads/history/pi-port/CONTRACTS.md:31,53`), not just an imported library. npm 11.19.1 `npm-packlist/lib/index.js:364–390` only includes installed dependency trees named in `bundleDependencies` at the package root.
- **Failing case:** Pack the release with this manifest after installing the exact dependency. The OMB archive still has no `package/node_modules/pi-subagents/src/extension/index.ts`. A launcher resolving the canonical runner relative to the installed OMB package root cannot use that path when npm instead hoists the dependency beside OMB. This is a packaging gap, not a failure to parse the manifest or fetch the exact pin.
- **Exact fix:** Keep `dependencies["pi-subagents"]` at `"0.34.0"` and add `"bundleDependencies": ["pi-subagents"]` in `package.json`. Assert it in `test/pi/package-manifest.test.mjs:50`. In the release/packed-install check, install the bundle input with Pi's peer-suppressed npm mode and require `node_modules/pi-subagents/src/extension/index.ts` inside the archive and the installed package. Have `omb-pi` explicitly load that path; do not add the runner to `pi.extensions` or add host Pi packages to `dependencies`.

## AC table

| AC | Status | Evidence |
|---|---|---|
| 1. Pack, install and execute outside the source tree on a clean profile | Deferred, not met here | `package.json:20,23,28` declares future assets. The root entry, frontend, and generated agent/skill directories are absent. `CONTRACTS.md:31,53` requires testing the actual installed paths. |
| 2. `npm test` green | Not independently run | `package.json:34–37` is unchanged; no changes to CC hooks, manifests, scripts, skills or agents. Review rules reserve the full CC suite for the parent. |
| 3. `files` includes `pi/` | Met | `package.json:6–17`; static test at `test/pi/package-manifest.test.mjs:27`. The directory entry will include the frontend and isolated Supervisor once present; neither is claimed as packed now. |
| 4. `pi-subagents.agents` discovery | Met statically | `package.json:26–30`; pi-subagents 0.34.0 `src/agents/agents.ts:314–342` reads the top-level object and resolves its `agents` array relative to the package root. |
| 5. Packed-package clean-profile install | Deferred, not met here | Same missing inputs as AC 1; `test/pi/package-manifest.test.mjs:6–8` explicitly limits its coverage to static checks. |
| 6. `package.test.mjs`, installed allowlists and preserved CC discovery | Partial | `test/pi/package-manifest.test.mjs:27–67` verifies static CC fields and resource declarations; `test/pi/package.test.mjs` is absent. No installed root/child allowlist or CC discovery result. |

`pi.extensions` and `pi.skills` use the documented package-relative arrays (`package.json:18–24`, Pi 1.7.0 `docs/packages.md:61–78`). The exact dependency matches pi-subagents 0.34.0 `package.json:3,44–47`; its canonical `src/extension/index.ts` exists. No default runner or Supervisor autoload is declared. `files` controls the pack list and `pi` / `pi-subagents` are custom metadata; the absent resources do not make plain `npm install` reject the manifest. That is a static conclusion, not an install result. Plain npm may auto-install the runner's required peers (`pi-subagents/package.json:55–71`), unlike Pi's managed npm mode; legacy Node/strict-engine install compatibility was not exercised.

**Split decision:** Yes. Transfer AC 1/5 and the installed portion of AC 6 to a named release-blocking follow-up, e.g. under P7.1 (`ohmybeads-qrr`), after the root extension, frontend, generated agents/skills, and isolated Supervisor are available. Require the real tarball, an outside-tree clean install, exact loaded extension/runner/frontend paths, generated assets and isolated Supervisor placement, effective root/child allowlists, and preserved CC discovery. Do not mark the current installed ACs as passed. No CC runtime change was found in this diff; the parent still owns AC 2.

```acceptance-report
{
  "criteriaSatisfied": [
    {"id":"criterion-1","status":"satisfied","evidence":"Review restricted to package.json and test/pi/package-manifest.test.mjs; only this report was written."},
    {"id":"criterion-2","status":"satisfied","evidence":"AC-by-AC static evidence, focused test exit status, explicit packed-install gap and exact proposed fix are recorded above."}
  ],
  "changedFiles": ["package.json (candidate)",".oh-my-beads/history/pi-port/review-rv3.md (review artifact)"],
  "testsAddedOrUpdated": ["test/pi/package-manifest.test.mjs (candidate; not edited by reviewer)"],
  "commandsRun": [
    {"command":"br show ohmybeads-rv3 --json","result":"passed","summary":"Read six ACs and dependency relationships."},
    {"command":"git diff -- package.json; git diff --stat -- hooks/; git diff --cached --name-only","result":"passed","summary":"Manifest-only additions; no hook diff and no staged files."},
    {"command":"git diff --check -- package.json","result":"passed","summary":"No whitespace errors."},
    {"command":"node --test test/pi/package-manifest.test.mjs","result":"passed","summary":"7 passed, 0 failed."},
    {"command":"npm run test:pi","result":"passed","summary":"361 passed, 0 failed."}
  ],
  "validationOutput": ["7/7 focused tests; 361/361 deterministic pi tests; no staged files.","Full CC suite and packed-install verification not run by this review."],
  "residualRisks": ["Packed runner/front end/entrypoint resolution, resource discovery and installed root/child allowlists remain unproved.","Legacy Node/strict-engine behavior with npm's automatic peer installation was not exercised."],
  "noStagedFiles": true,
  "diffSummary": "Candidate adds the pi tree, resource declarations and exact runner dependency, preserving CC fields and scripts; static tests exercise the new declarations.",
  "reviewFindings": ["P2: package.json:31–33 — the runner is not bundled into the published archive; declare bundleDependencies and verify its canonical installed path."],
  "manualNotes": "Deferring the outside-tree pack/install check is acceptable only with ownership and a release gate. The review does not mark deferred ACs met."
}
```

REVIEW RESULT: FINDINGS P1=0 P2=1 P3=0
