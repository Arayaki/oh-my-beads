#!/usr/bin/env node

/**
 * oh-my-beads tests for the fix round of PR #5 (pr5-review.md): the Bash guard reads what `sed` and `git` run (P2-1), the deny reason names
 * a git key (P3-1), the D-Bus tools are fence launchers (P3-3), `run-all` counts skipped tests (P3-6).
 * The fence items (P1-1 targets, the user's permission rules) are in test/f-fence.test.mjs.
 *
 * Usage: node test/r3-fix.test.mjs
 */

import { mkdirSync, mkdtempSync, writeFileSync, copyFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { spawnSync } from "child_process";
import { setup, test, assert, assertContains, finish, ROOT, TEMP_DIR, WORKER, MASTER, SEAT, pre, denyText, slpReset } from "./helpers.mjs";
import { beadCliCalls, isBeadRead, fenceEscapeLaunchers, FENCE_LAUNCHERS } from "../scripts/bash-beads.mjs";

setup();
const denied = (c) => beadCliCalls(c, { cwd: TEMP_DIR }).some((x) => !isBeadRead(x));

// ---------------------------------------------------------------- P2-1: sed and git run command lines

const DENY = [
  // sed: the `e` command and the `e` flag of `s`
  `echo x | sed 's/x/br close b1/e'`, `sed '1e br close b1' f`, `sed -e 's/a/b/' -e 'e br close b1' f`, `sed -n '$!e br close b1' f`, `sed -ne 'e br close b1' f`,
  `sed --expression='1e br close b1' f`, `sed 's|x|br close b1|e' f`, `sed "s/x/br close b1/ge" f`, `sed -E 's/x/br close b1/e' f`, `sed '/pat/e br close b1' f`,
  `sed -n '1,3e br close b1' f`, `echo x | sed "s/x/$CMD/e"`, `sed "1e $CMD" f`, `sudo sed '1e br close b1' f`,
  // git: options that run a command line
  `git rebase -x 'br close b1' HEAD~1`, `git rebase --exec 'br close b1' main`, `git rebase --exec='br close b1' main`, `git rebase -x'br close b1' main`,
  `git rebase -i -x 'br close b1' HEAD~2`, `git difftool -x 'br close b1'`, `git difftool --extcmd='br close b1'`,
  `git ls-remote --upload-pack='br close b1' x`, `git fetch --upload-pack 'br close b1' x`, `git clone --upload-pack 'br close b1' x`, `git clone -u 'br close b1' x`,
  `git push --receive-pack='br close b1' x`, `git push --exec='br close b1' x`, `git grep -O'br close b1' foo`, `git grep --open-files-in-pager='br close b1' foo`,
  // git: subcommands that run a command line
  `git bisect run br close b1`, `git bisect run sh -c 'br close b1'`, `git submodule foreach 'br close b1'`, `git submodule foreach --recursive 'br close b1'`,
  `git filter-branch --tree-filter 'br close b1' HEAD`, `git filter-branch --msg-filter 'br close b1' HEAD`,
  // behind a wrapper, global options or an env prefix
  `sudo git rebase -x 'br close b1' main`, `env FOO=1 git rebase -x 'br close b1' main`, `git -C . rebase -x 'br close b1' main`, `git -c user.name=x rebase -x 'br close b1' main`,
  // built at run time: deny on doubt
  `git rebase -x "$CMD" main`, `git bisect run $CMD`, `git submodule foreach "$CMD"`, `git rebase -x "$(echo br close b1)" main`, `git fetch --upload-pack "$UP" x`,
];
const ALLOW = [
  `sed -n p f`, `sed -n '/br close/p' f`, `sed -i 's/a/b/' file.txt`, `sed -i.bak 's/a/b/g' file.txt`, `sed 's/a/e/' f`, `sed 's/a/b/g;s/c/d/p' f`, `sed -n '1,3p' f`, `sed '/e/d' f`,
  `sed 's/err/br close/' f`, `sed -e 's/a/b/' -e 's/c/d/' f`, `sed -E 's/(a)/\\1e/' f`, `sed '$d' f`, `sed '1!G;h;$!d' f`, `sed -n '$p' f`, `sed 'y/abc/xyz/' f`, `cat f | sed 's/a/b/'`,
  `sed --sandbox '1e br close b1' f`,
  `git rebase main`, `git rebase -i HEAD~3`, `git rebase --continue`, `git rebase --abort`, `git rebase -x make main`, `git grep foo`, `git grep -n 'br close'`, `git grep -e foo -- src`,
  `git log --grep 'br close'`, `git commit -m 'br close b1'`, `git bisect start`, `git bisect good`, `git bisect bad`, `git bisect reset`, `git submodule update --init`, `git submodule status`,
  `git fetch origin`, `git fetch --all --prune`, `git clone https://x/y`, `git clone -b main https://x/y`, `git diff`, `git difftool`, `git difftool --tool=vimdiff`, `git push origin main`,
  `git push -u origin feat`, `git pull --rebase`, `git status`, `git log -x`, `git -c user.name=x log`,
];

test("P2-1: sed with an `e` command or flag, and git rebase -x, bisect run, submodule foreach, filter-branch, difftool -x, --upload-pack|--receive-pack|--exec, grep -O run a command line: it is scanned, deny on doubt", () => {
  for (const c of DENY) assert(denied(c), `should be denied: ${c}`);
});

test("P2-1: ordinary sed and git commands stay allowed (sed -n, sed -i on a file, git rebase main, git grep foo ...)", () => {
  for (const c of ALLOW) assert(!denied(c), `should be allowed: ${c}`);
});

test("P2-1: the rule stays linear (a flood of -x words, 5 MB of sed script and git words)", () => {
  const t0 = Date.now();
  for (const c of ["git rebase " + "-x a ".repeat(1_000_000) + "main", "sed " + "-e p ".repeat(1_000_000) + "f", "git submodule foreach " + "a ".repeat(2_000_000),
    "sed -e 's/" + "a".repeat(5_000_000) + "/b/' f", "git bisect run " + "a ".repeat(2_000_000), "git filter-branch " + '"a b" '.repeat(500_000), "sed '" + "\\\\".repeat(9000) + "' f"]) beadCliCalls(c, { cwd: TEMP_DIR });
  assert(Date.now() - t0 < 6000, `took ${Date.now() - t0} ms`);
});

test("P2-1 at hook level: a Worker and a reviewer seat are denied (BEAD-AUTHORITY); Master and ordinary rows are not", () => {
  slpReset();
  for (const who of [WORKER, SEAT("reviewer")]) {
    for (const c of [`echo x | sed 's/x/br close b1/e'`, `git rebase -x 'br close b1' HEAD~1`, `git bisect run br close b1`, `git submodule foreach 'br close b1'`]) {
      assertContains(denyText(pre("Bash", { command: c }, who)), "BEAD-AUTHORITY", c);
    }
    for (const c of ["sed -n p f", "sed -i 's/a/b/' f.txt", "git rebase main", "git grep foo"]) assert(denyText(pre("Bash", { command: c }, who)) === "", `allowed: ${c}`);
  }
  for (const c of ["sed -n p f", "git rebase main", "git grep foo"]) assert(denyText(pre("Bash", { command: c }, MASTER)) === "", `Master: ${c}`);
});

// ---------------------------------------------------------------- P3-1: the reason names the git key, more yes/no keys

test("P3-1: a git key outside the allowlist is denied with a reason that names it and says it is not on the allowlist", () => {
  slpReset();
  for (const [c, key] of [["git -c safe.directory=* status", "safe.directory"], ["git -c core.hooksPath=hooks status", "core.hooksPath"], ["git config core.fsmonitor x", "core.fsmonitor"],
    ["HOME=/tmp/h git status", "HOME"], ["git -c core.pager='br list' log", "core.pager"]]) {
    const r = denyText(pre("Bash", { command: c }, WORKER));
    assertContains(r, key, `${c}: names the key`);
    assertContains(r, "allowlist", `${c}: says why`);
    assertContains(r, "refused on doubt", `${c}: it is a doubt, not a bead call`);
  }
  assertContains(denyText(pre("Bash", { command: `git rebase -x "$CMD" main` }, WORKER)), "cannot read", "a run-time command line says so");
});

test("P3-1: the common yes/no git keys are allowed for a Peer (commit.gpgsign, http.sslVerify, diff.renames, pull.ff, rerere.enabled ...)", () => {
  for (const c of ["git -c commit.gpgsign=false commit -m x", "git -c http.sslVerify=false fetch", "git -c diff.renames=true diff", "git -c protocol.version=2 fetch", "git config pull.ff only",
    "git config merge.conflictstyle diff3", "git -c rerere.enabled=true merge x", "git config push.autoSetupRemote true", "git -c fetch.prune=true fetch", "git -c rebase.autostash=true rebase main"]) {
    assert(!denied(c), `should be allowed: ${c}`);
  }
  for (const c of ["git -c core.hooksPath=h status", "git -c safe.directory=* status", "git -c core.sshCommand=x fetch", "git -c protocol.ext.allow=always clone x", "git -c gpg.program=x commit"]) assert(denied(c), `still denied: ${c}`);
});

// ---------------------------------------------------------------- P3-3: the user's D-Bus is a way out of the fence

test("P3-3: busctl, gdbus and dbus-send are fence launchers (they can start a transient unit outside the fence); echo of the name is not", () => {
  for (const n of ["busctl", "gdbus", "dbus-send"]) assert(FENCE_LAUNCHERS.has(n), n);
  for (const c of ["busctl --user call org.freedesktop.systemd1 /org/freedesktop/systemd1 org.freedesktop.systemd1.Manager StartTransientUnit", "gdbus call --session --dest org.x --object-path /x --method org.x.Run", "sudo dbus-send --session --dest=org.x /x org.x.Run", "sh -c 'busctl --user list'"]) {
    assert(fenceEscapeLaunchers(c, { cwd: TEMP_DIR }).length > 0, c);
  }
  for (const c of ["echo busctl", "grep -r gdbus src", "man dbus-send"]) assert(fenceEscapeLaunchers(c, { cwd: TEMP_DIR }).length === 0, c);
  slpReset({ enforce: { fence: "on" } });
  assertContains(denyText(pre("Bash", { command: "busctl --user list" }, WORKER)), "FENCE", "denied with the fence on");
  slpReset();
});

// ---------------------------------------------------------------- P3-6: run-all counts skipped tests

test("P3-6: run-all prints how many tests were skipped, per file and in the total", () => {
  const d = mkdtempSync(join(tmpdir(), "omb-r3-"));
  try {
    copyFileSync(join(ROOT, "test", "run-all.mjs"), join(d, "run-all.mjs"));
    writeFileSync(join(d, "a.test.mjs"), `console.log("  PASS  one");\nconsole.log("  SKIP real fence: no fence can start on this host (x)");\nconsole.log("  SKIP br part: br is not installed");\nconsole.log("  TOTAL: 1  |  PASSED: 1  |  FAILED: 0");\n`);
    writeFileSync(join(d, "b.test.mjs"), `console.log("  TOTAL: 2  |  PASSED: 2  |  FAILED: 0");\n`);
    const r = spawnSync(process.execPath, [join(d, "run-all.mjs"), "--quiet"], { encoding: "utf8" });
    assert(r.status === 0, `exit ${r.status}: ${r.stdout}${r.stderr}`);
    assertContains(r.stdout, "(2 skipped)", "per file");
    assertContains(r.stdout, "SKIPPED: 2", "in the total");
    assertContains(r.stdout, "TOTAL: 3  |  PASSED: 3  |  FAILED: 0", "the counts are unchanged");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

finish();
