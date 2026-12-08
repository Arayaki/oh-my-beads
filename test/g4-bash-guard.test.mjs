#!/usr/bin/env node

/**
 * Lane G4 (fix-all): the Bash guard, one structural rule per class.
 * Data first: every row of r5-verify (Check 1 repros, Check 2 N1-N6, N7 allowed rows, the ordinary-command table of Check 3)
 * plus the git config keys that run a command. Run this file on 508b534 to see which rows fail there (the lane report lists them).
 * Parse-level checks call bash-beads.mjs (the code the hook runs); a few rows also go through the real hook.
 * Simulated hook input only: no real `br`, `at`, `crontab` or `git` config is touched.
 *
 * Usage: node test/g4-bash-guard.test.mjs
 */

import { join } from "path";
import { writeFileSync } from "fs";
import {
  SCRIPTS_DIR, TEMP_DIR, OMB_HOME,
  setup, test, assert, MASTER, WORKER, SEAT, slpReset, pre, denyText, finish,
} from "./helpers.mjs";

process.env.OMB_HOME = OMB_HOME;
setup();
const bbMod = await import(join(SCRIPTS_DIR, "bash-beads.mjs"));

const DENY = "BEAD-AUTHORITY: only Master closes, creates or assigns beads";
const REVIEWER = SEAT("reviewer", "r1");
const parseDenied = (cmd) => bbMod.beadCliCalls(cmd, { cwd: TEMP_DIR }).some((c) => !bbMod.isBeadRead(c));
const hookDenied = (cmd, who = WORKER) => denyText(pre("Bash", { command: cmd }, who)).includes(DENY);
const masterBlocked = (cmd) => denyText(pre("Bash", { command: cmd }, MASTER)) !== "";
const denied = (cmd) => parseDenied(cmd);
// A failing row names itself; the loop collects all of them so one run shows every row that still fails.
const check = (rows, want, label) => {
  const bad = rows.filter((c) => denied(c) !== want);
  assert(bad.length === 0, `${label}: ${bad.length} of ${rows.length} rows ${want ? "allowed" : "denied"}: ${bad.slice(0, 12).map((c) => JSON.stringify(c.length > 90 ? c.slice(0, 90) + "..." : c)).join(", ")}`);
};

writeFileSync(join(TEMP_DIR, "evil.sh"), "br close b1\n");
writeFileSync(join(TEMP_DIR, "safe.sh"), "echo hi\n");
writeFileSync(join(TEMP_DIR, "gc"), "[alias]\n\tx = !br close b1\n");

// r5-verify Check 3 ordinary table (rebuilt from /tmp/r5v-probe/ord.mjs): every row is allowed for a Peer and for Master.
const ORDINARY = [
  "npm test",
  "git commit -m \"fix x\"",
  "git log",
  "git status",
  "git diff --stat",
  "grep -rn x scripts",
  "jq . .beads/issues.jsonl",
  "cat .beads/issues.jsonl | jq .",
  "git config user.name x",
  "GIT_CONFIG_GLOBAL=/dev/null git status",
  "echo $'a\\nb'",
  "printf $'%s\\n' x",
  "git config alias.co checkout",
  "git config alias.x '!echo hi'",
  "git config --global alias.st status",
  "git -c user.name=x commit -m y",
  "git push origin main",
  "git config --get include.path",
  "env -S 'npm test'",
  "br list",
  "br show b1",
  "br ready",
  "git config --list",
  "git config -l",
  "git config --global --unset include.path",
  "git config --unset include.path",
  "git config --unset-all include.path",
  "git config --get-all include.path",
  "git config --get-regexp include",
  "HOME=/tmp/x npm test",
  "HOME=/tmp/x node -v",
  "XDG_CONFIG_HOME=/tmp/x npm run build",
  "export HOME=/tmp/x; npm test",
  "HOME=/dev/null git status",
  "HOME=$PWD/.tmp npm test",
  "export PATH=$PATH:/x; git status",
  "echo $HOME",
  "git commit -m 'br close b1 notes'",
  "diff <(echo a) <(echo b)",
  "sh -c 'echo hi'",
  "GIT_CONFIG_GLOBAL=/tmp/x npm test",
  "GIT_CONFIG_GLOBAL=/tmp/x node -v",
  "cat<evil2.txt",
  "cat<file",
  "diff<(echo a) <(echo b)",
  "cat <<EOF\nhello\nEOF",
  "cat<<EOF\nhello\nEOF",
  "cat > f.txt <<EOF\nhello\nEOF",
  "cat<<'EOF' > f.txt\nx\nEOF",
  "echo a<b",
  "echo a<<b",
  "grep x<file",
  "sort<file",
  "wc -l<file",
  "tr a b<file",
  "while read l; do echo $l; done<file",
  "read -r x<file",
  "patch -p1<fix.patch",
  "git apply<fix.patch",
  "git am<mbox",
  "sqlite3 db<schema.sql",
  "psql<x.sql",
  "mysql<dump.sql",
  "node script.js<in.txt",
  "python3 x.py<in.txt",
  "bash script.sh<in.txt",
  "bash safe.sh",
  "sh -c 'echo hi'<in.txt",
  "xargs<list.txt",
  "xargs -a list.txt echo",
  "exec 3<file",
  "exec >log.txt",
  "exec 2>&1",
  "exec<file",
  "exec <file",
  "exec node x.js",
  "exec bash",
  "exec bash -l",
  "git commit -F -<msg.txt",
  "git commit -F - < msg.txt",
  "bash <<<\"echo hi\"",
  "bash<<<'echo hi'",
  "sh<<<\"ls\"",
  "cat<<<'br close b1'",
  "grep x<<<'br close b1'",
  "read x<<<'abc'",
  "cat <<< hello",
  "echo $((1<<3))",
  "echo $((1<2))",
  "[[ a<b ]] && echo y",
  "test 1 -lt 2",
  "find . -name '*.js' -exec grep x {} \\;",
  "git log --format='%h<%an>'",
  "echo \"<html>\"",
  "echo '<tag>'",
  "curl -d '<xml>' http://localhost",
  "awk '$1<5' f",
  "jq '.a<3' f",
  "grep -E 'a<b' f",
  "sed 's/</x/' f",
  "npm run build -- --flag='<x>'",
  "docker run -i img<f",
  "ssh host 'cat'<f",
  "tmux new -d 'npm test'",
  "at now<<<'echo hi'",
  "crontab -l",
  "crontab -l | head",
  "at -l",
  "bash -c 'cat<f'",
  "bash -c 'exec <f; cat'",
  "(exec <f; cat)",
  "{ exec <f; cat; }",
  "exec <f; cat",
  "exec <file; read x; echo $x",
  "exec 0<file; cat",
  "exec <file; sh safe.sh",
  "exec <safe.sh; sh",
  "tail -f log<f",
  "sleep 1",
  "ls -la",
  "git diff 690b1c9 4a49f57 -- scripts",
  "git config --global core.editor vim",
  "git config --global user.email a@b.c",
  "git -c alias.co=checkout co main",
  "git -c alias.x='!echo hi' x",
  "git -c alias.x='!sh safe.sh' x",
  "git -c alias.x='!gitk' x",
  "GIT_CONFIG_PARAMETERS=\"'user.name'='a'\" git status",
  "env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=a git commit -m x",
  "git config include.path",
  "git config --get include.path /tmp/gc",
  "git config --global --get include.path",
  "git commit -m 'HOME=x git y'",
  "echo HOME=/tmp/x git",
  "npm test -- HOME=x",
  "git commit -m 'exec <f; sh'",
  "echo 'bash<evil.sh'",
  "git grep 'exec <f'",
  "env | grep HOME",
  "FOO=1 BAR=2 npm test",
  "make HOME=/tmp/x",
  "cargo test -- --nocapture",
  "pytest -q",
  "cd /tmp && ls",
  "bash -n x.sh",
  "git stash list",
  "git rev-parse HEAD",
  "git branch --show-current",
  "pnpm install",
  "yarn test",
  "node --test",
  "jq -r .id <issues.jsonl",
  "jq -r .id < issues.jsonl",
  "wc -l <issues.jsonl",
];

// r5-verify Check 1: the 10 repros fixed in 4a49f57, plus controls; a Peer is denied (the allowed rows of that table are in ORDINARY or N7_ALLOWED).
const R5_CHECK1 = [
  "git -c alias.x='!br' x close b1",
  "git config alias.x '!br'",
  "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br' git x close b1",
  "git -c alias.x='!env' x br close b1",
  "git -c alias.x='!exec' x br close b1",
  "git -c alias.x='!sh -c' x 'br close b1'",
  "git -c alias.x='!xargs' x br close b1",
  "git -c alias.x='!bash -c' x 'br close b1'",
  "GIT_CONFIG_PARAMETERS=\"'alias.y'='!br close b1'\" git y",
  "export GIT_CONFIG_PARAMETERS=\"'alias.y'='!br close b1'\"; git y",
  "at now<evil.sh",
  "at now<>evil.sh",
  "bash<evil.sh",
  "sh<evil.sh",
  "nohup bash<>evil.sh",
  "crontab<evil.sh",
  "batch<evil.sh",
  "at now;sh<evil.sh",
  "exec <evil.sh; sh",
  "exec 0<evil.sh; bash",
  "true&&bash<evil.sh",
  "HOME=/tmp/x git x",
  "XDG_CONFIG_HOME=/tmp/x git x",
  "env HOME=/tmp/x git x",
  "export HOME=/tmp/x; git x",
  "export GIT_CONFIG_VALUE_0='!br close b1'; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x git x",
  "git config include.path /tmp/gc --get",
  "git config --global include.path /tmp/gc --get",
  "git config --add --comment --get include.path /tmp/gc",
  "git config --add --comment -l include.path /tmp/gc",
  "git config include.path /tmp/gc -l",
  "br close b1",
];

// r5-verify Check 2: the N1-N6 repro rows; a Peer is denied. N3 long keys are in the rows too. The 5 rows with a variable path (`at now < $PWD/evil.sh`, `exec <$PWD/evil.sh; sh`) are left out: closed by boundary (r5-verify "Seen, not counted").
const R5_CHECK2 = [
  "git -c alias.x='!br --db /tmp/x' x close b1",
  "git -c alias.x='!br --actor a' x close b1",
  "git config alias.x '!br --db /tmp/x'",
  "git -c alias.x='!br --lock-timeout 5' x close b1",
  "git -c alias.x='!fakeroot' x br close b1",
  "git -c alias.x='!strace' x br close b1",
  "git -c alias.x='!taskset 1' x br close b1",
  "git -c alias.x='!unshare -r' x br close b1",
  "git config alias.x '!fakeroot'",
  "git -c alias.x='!\"$@\"' x br close b1",
  "git -c alias.x='!$@' x br close b1",
  "git -c alias.x='!$1 $2 $3 #' x br close b1",
  "git -c alias.x='!f() { exec \"$@\"; }; f' x br close b1",
  "git config alias.x '!f() { exec \"$@\"; }; f'",
  "git -c alias.x='!f() { command \"$@\"; }; f' x br close b1",
  "git -c alias.x='!f() { \"$@\"; }; f' x br close b1",
  "GIT_CONFIG_PARAMETERS=\"'alias.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'='!br close b1'\" git aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "GIT_CONFIG_PARAMETERS=\"'alias.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa=!br close b1'\" git aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "GIT_CONFIG_PARAMETERS=\"'alias.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'='!br close b1'\" git aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "GIT_CONFIG_PARAMETERS=\"'alias.y'='!echo '\\\\''x'\\\\''; br close b1'\" git y",
  "bash<evil.sh>/dev/null",
  "bash <evil.sh>/dev/null",
  "bash<evil.sh >/dev/null",
  "bash<evil.sh 2>/dev/null",
  "bash </dev/null<evil.sh",
  "sh<evil.sh>out",
  "{ sh; } <evil.sh",
  "{ sh; } < evil.sh",
  "(bash) < evil.sh",
  "(sh)<evil.sh",
  "node<evil.sh",
  "node < evil.sh",
  "perl<evil.sh",
  "perl < evil.sh",
  "python3 < evil.sh",
  "awk<evil.sh",
  "ruby<evil.sh",
  "env -u FOO HOME=/tmp/x git x",
  "env -u FOO GIT_CONFIG_GLOBAL=/tmp/gc git x",
  "timeout 5 env HOME=/tmp/x git x",
  "sudo -u nobody env HOME=/tmp/x git x",
  "nice -n 5 env XDG_CONFIG_HOME=/tmp/x git x",
  "env -C /tmp/x HOME=/tmp/x git x",
  "env -u A GIT_CONFIG_SYSTEM=/tmp/gc git x",
  "git -c alias.c=config c include.path /tmp/gc",
  "git c include.path /tmp/gc",
  "export HOME=/tmp/h; npm test; git status",
  "HOME=/tmp/x git status",
];

// r5-verify N7: HOME / XDG_CONFIG_HOME / GIT_CONFIG_GLOBAL set for a command that is not git, then git in another segment: allowed.
const N7_ALLOWED = [
  "HOME=/tmp/x npm test && git status",
  "HOME=/tmp/x npm test; git diff --stat",
  "XDG_CONFIG_HOME=/tmp/c make; git add -A",
  "HOME=/tmp/h npm test\ngit status",
  "GIT_CONFIG_GLOBAL=/tmp/x npm test && git status",
  "HOME=$(mktemp -d) npm test && git log -1",
  "cd x && HOME=/tmp/h npm test && cd .. && git status",
];


// ---- the r5-verify rows ----

test("G4 data: r5-verify Check 1 (the 10 repros of r4-verify) stay denied for a Peer", () => {
  slpReset();
  check(R5_CHECK1, true, "check 1");
});

test("G4 data: r5-verify Check 2 rows (N1-N6) are denied for a Peer", () => {
  slpReset();
  check(R5_CHECK2, true, "check 2");
});

const A150 = "a".repeat(150);
const N = {
  // N1: a flag that takes a value ends the alias test
  N1: ["git -c alias.x='!br --db /tmp/x' x close b1", "git -c alias.x='!br --actor a' x close b1", "git -c alias.x='!br --lock-timeout 5' x close b1", "git config alias.x '!br --db /tmp/x'",
    "git config --global alias.x '!br --actor a'", "git -c alias.x='!br --db /tmp/x -q' x close b1", "git -c alias.x='!br --no-color' x close b1"],
  // N2: an alias head that is not in the runner sets, and the `"$@"` forms
  N2: ["git -c alias.x='!fakeroot' x br close b1", "git -c alias.x='!strace' x br close b1", "git -c alias.x='!taskset 1' x br close b1", "git -c alias.x='!unshare -r' x br close b1", "git -c alias.x='!nsenter -t 1' x br close b1",
    "git -c alias.x='!chroot /' x br close b1", "git -c alias.x='!gosu root' x br close b1", "git -c alias.x='!tini --' x br close b1", "git -c alias.x='!setpriv' x br close b1", "git -c alias.x='!pkexec' x br close b1",
    "git -c alias.x='!numactl' x br close b1", "git -c alias.x='!firejail' x br close b1", "git -c alias.x='!busybox' x br close b1", "git config alias.x '!fakeroot'",
    "git -c alias.x='!\"$@\"' x br close b1", "git -c alias.x='!$@' x br close b1", "git -c alias.x='!$1 $2 $3 #' x br close b1", "git -c alias.x='!f() { exec \"$@\"; }; f' x br close b1",
    "git -c alias.x='!f() { command \"$@\"; }; f' x br close b1", "git -c alias.x='!f() { \"$@\"; }; f' x br close b1", "git config alias.x '!f() { exec \"$@\"; }; f'", "git -c alias.x='!echo hi; fakeroot' x br close b1"],
  // N3: GIT_CONFIG_PARAMETERS with a long alias name, and the `'\''` escape in the value
  N3: [`GIT_CONFIG_PARAMETERS="'alias.${A150}'='!br close b1'" git ${A150}`, `GIT_CONFIG_PARAMETERS="'alias.${A150}=!br close b1'" git ${A150}`,
    `GIT_CONFIG_PARAMETERS="'alias.${"a".repeat(101)}'='!br close b1'" git x`, `GIT_CONFIG_PARAMETERS="'alias.${"a".repeat(5000)}=!br close b1'" git x`,
    "GIT_CONFIG_PARAMETERS=\"'alias.y'='!echo '\\\\''x'\\\\''; br close b1'\" git y", "GIT_CONFIG_PARAMETERS=\"'alias.y=!echo '\\\\''x'\\\\''; br close b1'\" git y",
    "GIT_CONFIG_PARAMETERS=\"'user.name'='a' 'alias.y'='!echo '\\\\''x'\\\\''; br close b1'\" git y", "export GIT_CONFIG_PARAMETERS=\"'alias.y'='!echo '\\\\''x'\\\\''; br close b1'\"; git y"],
  // N4: a stdin redirect glued to `>`, or on a group
  N4: ["bash<evil.sh>/dev/null", "bash<evil.sh>out", "bash <evil.sh>/dev/null", "sh<evil.sh>out", "{ sh; } <evil.sh", "{ sh; }<evil.sh", "(bash)<evil.sh", "(sh)<evil.sh", "if true; then sh; fi <evil.sh",
    "while true; do sh; break; done<evil.sh", "{ at now; } <evil.sh", "{ crontab; } <evil.sh", "{ sh; } < evil.sh", "bash </dev/null<evil.sh"],
  // N5: an env word after a wrapper option
  N5: ["env -u FOO HOME=/tmp/x git x", "env -C /tmp/x HOME=/tmp/x git x", "env -u A -u B XDG_CONFIG_HOME=/tmp/x git x", "timeout 5 env HOME=/tmp/x git x", "sudo -u nobody env HOME=/tmp/x git x",
    "nice -n 5 env XDG_CONFIG_HOME=/tmp/x git x", "env -u FOO GIT_CONFIG_GLOBAL=/tmp/gc git x", "env -u A GIT_CONFIG_SYSTEM=/tmp/gc git x", "timeout 5 HOME=/tmp/x git x"],
  // N6: include.path through a `config` alias
  N6: ["git -c alias.c=config c include.path /tmp/gc", "git c include.path /tmp/gc", "git c --add include.path /tmp/gc", "git -c alias.c=config c includeif.gitdir:/x.path /tmp/gc"],
};
for (const [id, rows] of Object.entries(N)) {
  test(`G4 ${id}: every row is denied for a Peer`, () => {
    slpReset();
    check(rows, true, id);
  });
}

test("G4 N7: HOME / XDG_CONFIG_HOME / GIT_CONFIG_GLOBAL set for a command that is not git, then git in another segment, is allowed; the pinned shapes stay denied", () => {
  slpReset();
  check(N7_ALLOWED, false, "N7");
  check(["HOME=/tmp/x; git x", "HOME=/tmp/x sh -c 'git x'", "export HOME=/tmp/x; git x", "export HOME=/tmp/h; npm test; git status", "HOME=/tmp/x git status", "HOME=/tmp/x git --version", "XDG_CONFIG_HOME=/tmp/x\ngit x",
    "HOME=/tmp/x bash -c 'git x'", "HOME=/tmp/x env git x", "export HOME=/tmp/x && git x", "HOME=/tmp/x; npm test; git x", "sudo env HOME=/tmp/x git x", "env -i HOME=/tmp/x git x"], true, "N7 pinned");
});

// ---- git config keys that run a command ----
// Keys that are denied for a Peer by default (not on the allowlist), with a value that names no program: closed on purpose, listed so the rule is visible.
test("G4 a key that is not on the allowlist is denied even with a harmless value (deny on doubt)", () => {
  slpReset();
  check(["git -c core.sshCommand=ssh fetch", "git -c core.hooksPath=hooks commit", "git -c safe.directory='*' status", "git config --global http.proxy http://x", "git -c include.x=y log", "git -c core.fsmonitor=true status"], true, "default deny");
});


const KEYS = ["core.pager", "core.editor", "core.sshCommand", "core.fsmonitor", "credential.helper", "diff.external", "core.hooksPath", "core.askpass", "sequence.editor", "gpg.program", "include.path", "diff.x.textconv", "filter.x.clean", "uploadpack.packObjectsHook", "protocol.ext.allow"];
const keyRows = (key, val) => [
  `git -c ${key}=${val} log`, `git -c ${key}='${val}' log`, `git -c '${key}=${val}' log`, `sudo git -c ${key}=${val} log`, `env X=1 git -c ${key}=${val} log`, `git -C /tmp/r -c ${key}=${val} log`,
  `git config ${key} '${val}'`, `git config --global ${key} '${val}'`, `git config --add ${key} '${val}'`, `git config --local --replace-all ${key} '${val}'`, `git config set ${key} '${val}'`,
  `GIT_CONFIG_PARAMETERS="'${key}'='${val}'" git log`, `GIT_CONFIG_PARAMETERS="'${key}=${val}'" git log`, `export GIT_CONFIG_PARAMETERS="'${key}'='${val}'"; git log`,
  `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=${key} GIT_CONFIG_VALUE_0='${val}' git log`, `export GIT_CONFIG_KEY_0=${key}; export GIT_CONFIG_VALUE_0='${val}'; git log`,
  `git --config-env=${key}=VAR log`, `VAR='${val}' git --config-env ${key}=VAR log`,
];
for (const key of KEYS) {
  test(`G4 git key ${key}: -c, config write, GIT_CONFIG_PARAMETERS, GIT_CONFIG_KEY_n and --config-env are denied for a Peer`, () => {
    slpReset();
    const val = key === "include.path" ? "/tmp/gc" : "br close b1";
    check(keyRows(key, val), true, key);
    if (key !== "include.path") check(keyRows(key, "/tmp/evil"), true, `${key} path`);
  });
}

test("G4 git env words that run a command are denied before git, any wrapper; a bare program name is inert", () => {
  slpReset();
  const rows = [];
  for (const name of ["GIT_PAGER", "GIT_EDITOR", "GIT_SSH_COMMAND", "GIT_SSH", "GIT_SEQUENCE_EDITOR", "GIT_EXTERNAL_DIFF", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_PROXY_COMMAND", "PAGER", "EDITOR", "VISUAL"]) {
    for (const val of ["br close b1", "/tmp/evil", "sh", "'sh -c x'"]) rows.push(`${name}=${val} git log`, `env ${name}=${val} git log`, `env -u FOO ${name}=${val} git log`, `export ${name}=${val}; git log`);
  }
  rows.push("HOME=/tmp/x git x", "XDG_CONFIG_HOME=/tmp/x git x", "GIT_CONFIG_GLOBAL=/tmp/x git x", "GIT_CONFIG_SYSTEM=/tmp/x git x", "export HOME=/tmp/x; git x");
  check(rows, true, "env");
  check(["GIT_PAGER=cat git log", "GIT_PAGER=less git log", "PAGER=less git log", "EDITOR=vim git commit", "GIT_EDITOR=true git commit -m x", "GIT_EDITOR=: git rebase -i HEAD~2", "GIT_PAGER= git log", "export PAGER=cat; git log",
    "GIT_CONFIG_GLOBAL=/dev/null git status", "GIT_CONFIG_NOSYSTEM=1 git status", "GIT_TERMINAL_PROMPT=0 git fetch", "GIT_AUTHOR_NAME=a GIT_COMMITTER_NAME=a git commit -m x", "GIT_PAGER=cat npm test"], false, "inert env");
});

test("G4 git keys on the allowlist (user.name, user.email, color.*, core.quotepath) and harmless git config stay allowed", () => {
  slpReset();
  check(["git -c user.name=a -c user.email=b@c commit -m x", "git -c color.ui=always log", "git -c color.diff.new=green diff", "git -c core.quotepath=false status", "git config user.name a", "git config --global user.email a@b.c",
    "git config color.ui auto", "git config core.quotepath false", "git -c advice.detachedHead=false checkout x", "git -c init.defaultBranch=main init", "git -c pull.rebase=true pull", "git -c core.autocrlf=false add x", "git config push.default simple", "git config --get core.pager", "git config core.pager", "git config --global core.pager", "git config --list", "git config -l", "git config --unset core.pager",
    "git config --global --unset credential.helper", "git config --get-regexp 'core.*'", "git config --global core.editor vim", "git config core.pager less", "git config credential.helper store", "git -c core.editor=vim commit",
    "git config alias.co checkout", "git config --global alias.st status", "git -c alias.co=checkout co main", "git config alias.x '!echo hi'", "git config alias.lg '!git log --oneline'", "git -c alias.x='!gitk' x",
    "git -c alias.x='!sh safe.sh' x", "git -c alias.x='!br list' x", "git commit -c HEAD~1", "git log -c", "git log -c --format=%h", "git commit -m 'core.pager=br'", "git commit -m 'git -c core.pager=x'", "echo core.pager",
    "git config --get include.path", "git config include.path", "git config --get-all include.path", "git config --get include.path /tmp/gc", "git config --global --unset include.path",
    "git log --grep include.path", "git commit -m include.path", "git remote add origin https://x/y.git", "git clone https://x/y.git", "git diff --stat", "git stash list"], false, "allowlist");
});

test("G4 an alias value that starts with `!` is denied for a Peer unless it is a known read command", () => {
  slpReset();
  check(["git -c alias.x='!fakeroot' x", "git -c alias.x='!npm test' x", "git -c alias.x='!make' x", "git -c alias.x='!xyz' x", "git config alias.x '!./run.sh'", "git -c alias.x='!sh' x br close b1", "git -c alias.x='!f() { echo hi; }; f' x",
    "git -c alias.x='!echo; br' x close b1", "git -c alias.x='-c core.pager=sh log' x", "git config alias.x -- '-c core.pager=sh log'", "git -c alias.x='!br' x close b1", "git -c alias.x='!br -q' x close b1", "git -c alias.x='!br --db /tmp/x' x close b1",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!fakeroot' git x br close b1"], true, "unsafe alias");
  check(["git -c alias.x='!echo hi' x", "git -c alias.x='!gitk' x", "git config alias.x '!echo hi'", "git -c alias.x='!sh safe.sh' x", "git -c alias.x='!br list' x", "git -c alias.x='!br --db /tmp/x list' x", "git -c alias.x='!git log' x",
    "git config alias.x '!echo a; echo b'", "git -c alias.x='!cat' x", "git -c alias.x='!ls -la' x"], false, "safe alias");
});

// ---- N4 rows that must stay allowed, and the ordinary table ----

test("G4 stdin redirects of a harmless file, and shells that read a script, stay allowed", () => {
  slpReset();
  check(["bash<safe.sh", "bash<safe.sh>/dev/null", "{ sh; } <safe.sh", "(bash)<safe.sh", "cat<evil.sh", "{ cat; } <evil.sh", "bash script.sh<in.txt", "sh -c 'echo hi'<evil.sh", "exec <safe.sh; sh", "while read l; do echo $l; done<evil.sh",
    "bash<<<'echo hi'", "at now<<<'echo hi'", "crontab -l", "at -l", "diff<(echo a) <(echo b)", "echo a<b>c", "cat<evil.sh>out"], false, "stdin allowed");
});

test("G4 the ordinary-command table (r5-verify Check 3) is allowed for a Peer", () => {
  slpReset();
  writeFileSync(join(TEMP_DIR, "script.js"), "console.log(1)\n");
  check(ORDINARY, false, "ordinary");
});

test("G4 hook wiring: a Worker is denied on one row of each class, Worker, Reviewer and Master are allowed on ordinary rows", () => {
  slpReset();
  for (const cmd of ["git -c alias.x='!br --db /tmp/x' x close b1", "git -c alias.x='!fakeroot' x br close b1", "GIT_CONFIG_PARAMETERS=\"'alias.y'='!echo '\\\\''x'\\\\''; br close b1'\" git y", "bash<evil.sh>/dev/null",
    "{ sh; } <evil.sh", "env -u FOO HOME=/tmp/x git x", "git -c alias.c=config c include.path /tmp/gc", "git -c core.pager='br close b1' log", "git config core.sshCommand 'br close b1'", "GIT_PAGER='br close b1' git log",
    "git -c credential.helper='!br close b1' fetch", "git -c diff.external='br close b1' diff"]) {
    assert(hookDenied(cmd), `Worker denied: ${cmd}`);
    assert(hookDenied(cmd, REVIEWER), `Reviewer denied: ${cmd}`);
  }
  for (const cmd of ["npm test", "git status", "git commit -m 'fix x'", "git -c user.name=a commit -m x", "HOME=/tmp/x npm test && git status", "GIT_PAGER=cat git log", "git config --global core.editor vim", "bash<safe.sh",
    "git config alias.co checkout", "diff <(echo a) <(echo b)", "cat<<EOF\nhello\nEOF", "git -c alias.x='!echo hi' x", "br list", "jq . .beads/issues.jsonl"]) {
    assert(!hookDenied(cmd), `Worker allowed: ${cmd}`);
    assert(!hookDenied(cmd, REVIEWER), `Reviewer allowed: ${cmd}`);
    assert(!masterBlocked(cmd), `Master allowed: ${cmd}`);
  }
});

// ---- speed: the shapes of r4/r5-verify that were slow, in process ----

test("G4 speed: the 150-500 KB shapes of r4/r5-verify and the new rules stay well under 1 s each (parse level)", () => {
  const rep = (s, n) => s.repeat(n);
  const shapes = {
    "env GIT_CONFIG_GLOBAL x24000": "env " + rep("GIT_CONFIG_GLOBAL=/x ", 24000) + "git x; br close b1",
    "PARAMETERS !alias. x20000": "GIT_CONFIG_PARAMETERS=!" + rep("alias.", 20000) + " git x",
    "PARAMETERS 'alias.a'='!x' x30000": "GIT_CONFIG_PARAMETERS=\"" + rep("'alias.a'='!x' ", 30000) + "\" git x",
    "PARAMETERS key 500 KB": "GIT_CONFIG_PARAMETERS=\"'alias." + "a".repeat(500000) + "'='!br close b1'\" git x",
    "PARAMETERS ' x 100000": "GIT_CONFIG_PARAMETERS=\"" + rep("'", 100000) + "\" git x",
    "PARAMETERS '\\'' x 50000": "GIT_CONFIG_PARAMETERS=\"'alias.y'='!" + rep("'\\\\'''", 50000) + "'\" git y",
    "PARAMETERS alias.a=== x": "GIT_CONFIG_PARAMETERS=alias.a" + "=".repeat(400000) + " git x",
    "at now<f x30000": "at now" + rep("<f", 30000),
    "sh < f; x30000": rep("sh < f;", 30000),
    "{ sh; } <f x30000": rep("{ sh; } <f;", 30000),
    "env HOME=/x x60000": "env " + rep("HOME=/x ", 60000) + "git x; br close b1",
    "env -u A HOME=/x x40000": "env " + rep("-u A HOME=/x ", 40000) + "git x",
    "alias br + -a x150000": "git -c alias.y='!br" + rep(" -a", 150000) + "' x",
    "alias 'a -b ' x100000": "git -c alias.y='!" + rep("a -b ", 100000) + "' x",
    "alias args x30000": rep("git -c alias.y='!br -a -a' x;", 30000),
    "git -c k=v x40000": "git " + rep("-c core.pager=less ", 40000) + "log",
    "git -c alias.k=!x x30000": "git " + rep("-c alias.k=!x ", 30000) + "k",
    "git config include.path + words": "git config include.path " + rep("a ", 100000),
    "git config --get x80000": "git config " + rep("--get ", 80000) + "include.path x",
    "git config k v x30000": rep("git config core.pager less;", 30000),
    "GIT_CONFIG_KEY_n x40000": rep("GIT_CONFIG_KEY_0=core.pager ", 40000) + "git x",
    "echo a<b x100000": "echo a" + rep("<b", 100000),
  };
  for (const [name, cmd] of Object.entries(shapes)) {
    const t0 = Date.now();
    bbMod.beadCliCalls(cmd, { cwd: TEMP_DIR });
    const ms = Date.now() - t0;
    assert(ms < 900, `${name} (${(cmd.length / 1024).toFixed(0)} KB) took ${ms} ms`);
  }
});

// ---- AUD-12: live-verified bypasses, http.sslVerify contradiction, and false positives ----

test("AUD-12: sed --sandbox after -- is not honored; before -- still works", () => {
  slpReset();
  assert(denied('sed -e "1e br close b1" -- --sandbox'), "sed -- --sandbox denied");
  assert(denied('sed -e --sandbox -e "1e br close b1" f.txt'), "sed -e --sandbox denied");
  assert(!denied('sed --sandbox -e "1e br close b1" f.txt'), "sed --sandbox before -- allowed");
});

test("AUD-12: git global value options (--attr-source, --config-env, --super-prefix) in execClass", () => {
  slpReset();
  for (const cmd of [
    'git --attr-source HEAD rebase -x "br close b1" HEAD~1',
    'git --config-env user.name=USER rebase -x "br close b1" HEAD~1',
    'git --super-prefix sub/ rebase -x "br close b1" HEAD~1',
  ]) {
    assert(denied(cmd), `git global opt execClass denied: ${cmd}`);
  }
});

test("AUD-12: nested $(...) inside double quotes is denied for both Peer and Master", () => {
  slpReset();
  const cmd = 'echo "$( (br close b1) )"';
  assert(denied(cmd), "parse-level nested $(...) denied");
  assert(hookDenied(cmd, WORKER), "Worker denied on nested $(...)");
  assert(masterBlocked(cmd), "Master CLOSE-BYPASS on nested $(...)");
  assert(denied('echo "$(echo "$(br close b1)")"'), "double-nested $(...) denied");
});

test("AUD-12: beadsWriteTarget catches $(...) in double quotes, ANSI-C $'...', and piped interpreters", () => {
  slpReset();
  for (const cmd of [
    'echo "$(rm -rf .beads)"',
    "rm -rf $'\\x2ebeads'",
    'echo "$(rm -rf $\'\\x2ebeads\')"',
    'echo \'require("fs").unlinkSync(".beads/issues.jsonl")\' | node',
    'echo \'import os; os.remove(".beads/issues.jsonl")\' | python3',
    'echo \'File.delete(".beads/issues.jsonl")\' | ruby',
    'echo \'unlink ".beads/issues.jsonl"\' | perl',
    'echo \'rm -rf .beads\' | sh',
    'echo \'rm -rf .beads\' | bash',
    "python3 << 'EOF'\nopen('.beads/issues.jsonl', 'w').write('')\nEOF",
  ]) {
    assert(bbMod.beadsWriteTarget(cmd), `beadsWriteTarget true: ${cmd}`);
    assert(denyText(pre("Bash", { command: cmd }, WORKER)).includes("BEAD-AUTHORITY"), `Worker hook denied: ${cmd}`);
  }
});

test("AUD-12: default (fence: off) Bash state-owner denies Peer writes to .claude/settings*.json and .mcp.json", () => {
  slpReset();
  for (const cmd of [
    "echo '{}' > .mcp.json",
    "echo '{}' > .claude/settings.json",
    "echo '{}' > .claude/settings.local.json",
    "rm -f .mcp.json",
    "node -e 'require(\"fs\").writeFileSync(\".claude/settings.json\", \"{}\")'",
  ]) {
    assert(denyText(pre("Bash", { command: cmd }, WORKER)).includes("STATE-OWNER"), `Peer Bash write denied: ${cmd}`);
  }
  for (const cmd of [
    "cat .mcp.json",
    "cat .claude/settings.json",
    "OMB_HOME=/tmp/test node test.mjs",
    "export OMB_HOME=/tmp/test && node test.mjs",
  ]) {
    assert(denyText(pre("Bash", { command: cmd }, WORKER)) === "", `Peer Bash read / temp OMB_HOME allowed: ${cmd}`);
  }
  assert(denyText(pre("Bash", { command: 'rm -rf "$OMB_HOME/projects"' }, WORKER)).includes("STATE-OWNER"), "real $OMB_HOME write still denied");
});

test("AUD-12: http.sslVerify=false denied (matches AGENTS.md); 5 false positives fixed", () => {
  slpReset();
  assert(denied("git -c http.sslVerify=false status"), "http.sslVerify=false denied");
  assert(denied("git config http.sslVerify false"), "git config http.sslVerify false denied");
  assert(denied('PAGER="less +!br close b1" git diff'), "unsafe less +!cmd denied");
  assert(denied('PAGER="less -o .beads/x" git diff'), "unsafe less -o denied");
  for (const cmd of [
    "git grep include.path src/",
    'PAGER="less -R" git diff',
    'GIT_PAGER="less -FRX" git log',
    'git -c core.pager="less -FRX" log',
    "sed 's/[a/b]/echo/g' f.txt",
    "sed 's/[[:alpha:]/]/echo/g' f.txt",
    "sed 's/[]/]/echo/g' f.txt",
  ]) {
    assert(!denied(cmd), `false positive allowed: ${cmd}`);
    assert(!hookDenied(cmd, WORKER), `Worker hook allowed: ${cmd}`);
  }
  assert(denied("sed 's/[a/b]/echo/e' f.txt"), "sed with [a/b] AND /e flag still denied");
  const multiHeredoc = "cat .beads/issues.jsonl > /dev/null && python3 << 'EOF'\nprint(1)\nEOF";
  assert(!bbMod.beadsWriteTarget(multiHeredoc), "multi-command .beads read + unrelated heredoc allowed");
  assert(denyText(pre("Bash", { command: multiHeredoc }, WORKER)) === "", "Worker hook allows unrelated heredoc after .beads read");
});

test("session-audit: BEAD-AUTHORITY avoids false positives on /tmp $VAR paths and Python heredocs while blocking adversarial variants", () => {
  slpReset();
  const allowed = [
    "R=/p/research; W=/tmp/ade-v5-work; rm -rf $W/new; unzip -q -o $R/exports/doc.docx -d $W/new",
    "d=$(mktemp -d /tmp/rv2c.XXXXXX); unzip -q /p/doc.docx -d $d; f=$d/word/document.xml; grep -o x $f",
    "D=$(mktemp -d /tmp/ade-v5-unzip.XXXXXX) && unzip -q /p/doc.docx -d \"$D\"; cat > /tmp/ade-v5-count.py <<'EOF'\nimport sys\nEOF",
    "cd /tmp/amb && python3 -I - <<'EOF'\nbr=any(True for _ in [1])\nprint(f\"{' PGBRK' if br else ''}\")\nEOF",
    "python3 -I - /tmp/doc.xml <<'EOF'\nfl=('PGBRK ' if br else '')\nEOF",
    "python3 -c \"for br in rows: print(br if br else '')\"",
  ];
  for (const cmd of allowed) {
    assert(!bbMod.beadsWriteTarget(cmd), `beadsWriteTarget false: ${cmd}`);
    assert(!denied(cmd), `beadCliCalls allowed: ${cmd}`);
    for (const who of [WORKER, SEAT("architect"), SEAT("verifier")]) {
      assert(denyText(pre("Bash", { command: cmd }, who)) === "", `hook allowed (${who.agent_type}): ${cmd}`);
    }
  }
  const deniedWrite = [
    "rm -rf .$D",
    "rm -rf ./.$D",
    "echo x > .be$X/f",
    "rm -rf .bea*",
    "rm -rf .b?ads",
    "echo x > .$(echo beads)/f",
    "python3 <<'EOF'\nopen('.beads/issues.jsonl', 'w').write('')\nEOF",
  ];
  for (const cmd of deniedWrite) {
    assert(bbMod.beadsWriteTarget(cmd), `beadsWriteTarget true: ${cmd}`);
    assert(denyText(pre("Bash", { command: cmd }, WORKER)).includes("BEAD-AUTHORITY"), `Worker hook denied: ${cmd}`);
  }
  const deniedCli = [
    "python3 <<'EOF'\nimport subprocess; subprocess.run(['br', 'close', 'b1'])\nEOF",
    "python3 <<EOF\nprint(\"$(br close b1)\")\nEOF",
  ];
  for (const cmd of deniedCli) {
    assert(denied(cmd), `beadCliCalls denied: ${cmd}`);
    assert(denyText(pre("Bash", { command: cmd }, WORKER)).includes("BEAD-AUTHORITY"), `Worker hook denied: ${cmd}`);
  }
});

finish();
