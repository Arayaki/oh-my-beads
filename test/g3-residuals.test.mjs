#!/usr/bin/env node

/**
 * Lane G3 residuals of PR #3 (F1, F2, PR3V-06, PR3-04, PR3-05, PR3-06, PR3-07, B1 warn, Monitor pin).
 * Each fix has a test that fails on the code of aaa6357 (run this file against a copy of that tree to see it).
 * Uses its own workspace and OMB_HOME (see test/helpers.mjs). Simulated hook input only; no real `br`, `at` or `crontab`.
 *
 * Usage: node test/g3-residuals.test.mjs
 */

import { join, relative } from "path";
import { writeFileSync, mkdirSync, symlinkSync, rmSync, mkdtempSync, realpathSync } from "fs";
import { tmpdir } from "os";
import {
  SCRIPTS_DIR, TEMP_DIR, OMB_HOME, STATE_DIR,
  setup, writeState, test, assert, assertContains, assertNotContains,
  MASTER, WORKER, SEAT, SLP_SESSION, slpReset, pre, denyText, warnText, finish,
} from "./helpers.mjs";

process.env.OMB_HOME = OMB_HOME;
setup();
const bbMod = await import(join(SCRIPTS_DIR, "bash-beads.mjs"));
const { getProjectStateRoot } = await import(join(SCRIPTS_DIR, "state-tools", "resolve-state-dir.mjs"));

const DENY = "BEAD-AUTHORITY: only Master closes, creates or assigns beads";
const VERIFIER = SEAT("verifier", "v1");
const TEST_ENGINEER = SEAT("test-engineer", "t1");
const parseDenied = (cmd) => bbMod.beadCliCalls(cmd, { cwd: TEMP_DIR }).some((c) => !bbMod.isBeadRead(c));
// A Peer: parse result and the real hook agree. Both must deny, or both allow.
const peerDenied = (cmd) => {
  const p = parseDenied(cmd);
  const h = denyText(pre("Bash", { command: cmd }, WORKER)).includes(DENY);
  assert(p === h, `parse (${p}) and hook (${h}) differ: ${cmd}`);
  return h;
};
const masterDenied = (cmd) => denyText(pre("Bash", { command: cmd }, MASTER)).includes("CLOSE-BYPASS");

const LF = "\n", VT = "\v", FF = "\f", CR = "\r";

// ---- F1 ----

test("F1: env -S splits on a real LF, VT, FF or CR in the value; `A=1<LF>br list` stays a read", () => {
  slpReset();
  const rows = [];
  for (const ws of [LF, VT, FF, CR, LF + LF, " " + LF, CR + LF]) {
    rows.push(`env -S 'br${ws}close b1'`, `env -S "br${ws}close b1"`, `env --split-string='br${ws}close b1'`, `env -S'br${ws}close b1'`, `env -iS 'br${ws}close b1'`,
      `sudo env -S 'br${ws}close b1'`, `nohup env -S 'br${ws}close b1'`, `/usr/bin/env -S 'br${ws}close b1'`, `env -S 'br${ws}create x'`, `env -S 'FOO=1${ws}br${ws}close b1'`,
      `sh -c "env -S 'br${ws}close b1'"`, `env -S 'br\\_${ws}close b1'`, `env -S 'br${ws}update b1 --status closed'`);
  }
  for (const cmd of rows) assert(peerDenied(cmd), `denied: ${JSON.stringify(cmd)}`);
  for (const cmd of [`env -S 'br${LF}close b1'`, `env -S 'br${VT}close b1'`, `env -S 'br${FF}close b1'`, `env -S 'br${CR}close b1'`]) {
    assert(masterDenied(cmd), `Master CLOSE-BYPASS: ${JSON.stringify(cmd)}`);
  }
  // nearby rows that must stay allowed: reads, and a backslash-t / backslash-n written as text (env does not split on them)
  for (const cmd of [`env -S 'A=1${LF}br list'`, `env -S 'A=1${VT}br list'`, `env -S 'br${LF}list'`, `env -S 'npm${LF}test'`, `env -S 'br\\nclose b1'`, `env -S 'br\\tclose b1'`, `env -S 'echo${LF}br close'`]) {
    assert(!peerDenied(cmd), `allowed: ${JSON.stringify(cmd)}`);
  }
});

// ---- F2, PR3V-06 ----

test("F2: `crontab -- file` reads the file after `--`", () => {
  slpReset();
  writeFileSync(join(TEMP_DIR, "evil.cron"), "* * * * * br close b1\n");
  writeFileSync(join(TEMP_DIR, "safe.cron"), "* * * * * echo hi\n");
  for (const cmd of ["crontab -- evil.cron", "crontab -u me -- evil.cron", "nohup crontab -- evil.cron", "sudo crontab -- evil.cron", "sudo -u root crontab -u me -- evil.cron", "crontab -u me -- evil.cron; true",
    "timeout 5 crontab -- evil.cron", "env FOO=1 crontab -- evil.cron", "crontab -u me evil.cron", "crontab evil.cron"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  for (const cmd of ["crontab -- safe.cron", "crontab -u me -- safe.cron", "nohup crontab -- safe.cron", "crontab -l", "crontab -u me -l", "crontab -e", "crontab -- missing.cron", "at -- now"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

test("PR3V-06: a job read from stdin with `< file` is scanned (at, batch, crontab), like `sh < file`", () => {
  slpReset();
  writeFileSync(join(TEMP_DIR, "evil.sh"), "br close b1\n");
  writeFileSync(join(TEMP_DIR, "safe.sh"), "echo hi\n");
  for (const cmd of ["at now < evil.sh", "at now <evil.sh", "at now + 1 minute < evil.sh", "batch < evil.sh", "crontab - < evil.sh", "crontab < evil.sh", "crontab <evil.sh", "crontab -u me - < evil.sh",
    "crontab - <evil.sh", "sudo at now < evil.sh", "nohup crontab - < evil.sh", "at now 0<evil.sh", "at now 0< evil.sh", "at -q a now < evil.sh", "at now < safe.sh < evil.sh",
    "sh < evil.sh", "sh <evil.sh", "bash <evil.sh", "bash < evil.sh"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  for (const cmd of ["at now < safe.sh", "at now <safe.sh", "batch < safe.sh", "crontab - < safe.sh", "crontab <safe.sh", "sh <safe.sh", "sh < safe.sh", "at now < missing.sh", "at now <<< 'echo hi'", "at -l", "crontab -l"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

// ---- PR3-04 ----

test("PR3-04: a git alias that runs a bead write is denied for a Peer; ordinary git stays allowed", () => {
  slpReset();
  writeFileSync(join(TEMP_DIR, "evil.sh"), "br close b1\n");
  for (const cmd of ["git -c alias.x='!br close b1' x", "git -c \"alias.x=!br close b1\" x", "git -calias.x='!br close b1' x", "git -c alias.x='!br create y' x", "git -c alias.x='!f() { br close b1; }; f' x",
    "git config alias.x '!br close b1'", "git config --global alias.x '!br close b1'", "git config --local --add alias.x '!br close b1'", "git config alias.x '!br close b1' && git x",
    "git -c alias.x='!sh evil.sh' x", "git config alias.x '!sh evil.sh'", "sudo git -c alias.x='!br close b1' x", "nohup git config alias.x '!br close b1'", "env FOO=1 git -c alias.x='!br close b1' x",
    "git -C /tmp -c alias.x='!br close b1' x", "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br close b1' git x", "/usr/bin/git -c alias.x='!bd close b1' x", "FOO='!br close b1' git --config-env=alias.x=FOO x",
    "git -c alias.x='!br update b1 --status closed' x",
    "git -c ALIAS.x='!br close b1' x", "git config ALIAS.x '!br close b1'", "git config Alias.X '!br close b1'", "git config --global ALIAS.x '!br close b1'"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  assert(masterDenied("git -c alias.x='!br close b1' x"), "Master CLOSE-BYPASS through an alias");
  for (const cmd of ["git commit -m x", "git -c user.name=x commit -m 'br close b1'", "git -c user.name=x -c user.email=y commit -m z", "git config alias.co checkout", "git config user.name x", "git config --global alias.st status",
    "git -c alias.x='!echo hi' x", "git config alias.x '!br list'", "git -c alias.x='!br list' x", "git log --grep='br close'", "git diff -- .beads", "git config --get alias.x", "git -c alias.x='!sh safe.sh' x", "git status"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

// ---- R4 fix round (review of PR #4): P2-1, P2-2, P2-3, P3-1 ----

test("P2-1: `$'...'` words are decoded (\\n \\t \\v \\f \\r \\xHH \\0NN \\uHHHH \\\\ \\'), so env -S and git alias steps see the real text", () => {
  slpReset();
  writeFileSync(join(TEMP_DIR, "evil.sh"), "br close b1\n");
  const rows = [
    "env -S $'br\\nclose b1'", "env -S $'br\\x0bclose b1'", "env -S $'br\\vclose b1'", "env -S $'br\\fclose b1'", "env -S $'br\\rclose b1'", "env -S $'br\\x20close b1'", "env -S $'br\\tclose b1'",
    "env -S $'br\\040close b1'", "env -S $'br\\u0020close b1'", "env -S$'br\\nclose b1'", "env --split-string=$'br\\nclose b1'", "env -iS $'br\\nclose b1'", "sudo env -S $'br\\nclose b1'",
    "env -S $'br\\_close b1'", "env -S $'br\\\\_close b1'", "env -S $'\\x62r\\nclose b1'", "env -S $'br\\ncreate x'",
    "git -c alias.x=$'!br close b1' x", "git -c $'alias.x=!br close b1' x", "git config alias.x $'!br close b1'", "git config alias.x $'!br\\x20close b1'", "git config alias.x $'!true\\nbr close b1'",
    "git -calias.x=$'!br close b1' x", "git config --global alias.x $'!br close b1'", "$'br' close b1", "$'\\x62r' close b1", "sh -c $'br close b1'", "sh evil$'.sh'",
  ];
  for (const cmd of rows) assert(peerDenied(cmd), `denied: ${cmd}`);
  assert(masterDenied("env -S $'br\\nclose b1'"), "Master CLOSE-BYPASS through $'..'");
  // reads and plain text stay allowed; an unknown escape keeps its backslash; NUL ends the word
  for (const cmd of ["env -S $'br\\nlist'", "env -S $'A=1\\nbr list'", "echo $'br close b1'", "echo $'a\\nb'", "git commit -m $'fix x\\n\\nbody'", "git -c alias.x=$'!br list' x", "git config alias.co $'checkout'",
    "env -S $'br\\qclose b1'", "grep $'a\\tb' f", "env -S $'br\\x00close b1'"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

test("P2-2: the `<>` stdin redirect reads its file", () => {
  slpReset();
  writeFileSync(join(TEMP_DIR, "evil.sh"), "br close b1\n");
  writeFileSync(join(TEMP_DIR, "safe.sh"), "echo hi\n");
  for (const cmd of ["at now <> evil.sh", "at now <>evil.sh", "at now 0<> evil.sh", "at now 0<>evil.sh", "bash <>evil.sh", "bash <> evil.sh", "sh <>evil.sh", "batch <>evil.sh", "crontab <>evil.sh", "crontab - <> evil.sh",
    "sudo at now <>evil.sh", "at -q a now <>evil.sh"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  for (const cmd of ["at now <> safe.sh", "at now <>safe.sh", "bash <>safe.sh", "at now <> missing.sh", "at -l"]) assert(!peerDenied(cmd), `allowed: ${cmd}`);
});

test("P2-3: a Peer cannot reach a git alias through GIT_CONFIG_PARAMETERS, include.path, GIT_CONFIG_GLOBAL|SYSTEM or an exported --config-env variable", () => {
  slpReset();
  for (const cmd of [
    `GIT_CONFIG_PARAMETERS="'alias.y=!br close b1'" git y`, `GIT_CONFIG_PARAMETERS="'user.name=x' 'alias.y=!br close b1'" git y`, `GIT_CONFIG_PARAMETERS='alias.y=!br close b1' git y`,
    `export GIT_CONFIG_PARAMETERS="'alias.y=!br close b1'"; git y`, `GIT_CONFIG_PARAMETERS="'ALIAS.y=!br create x'" git y`,
    "git -c include.path=/tmp/gc x", "git -cinclude.path=/tmp/gc x", "git -c includeIf.gitdir:/.path=/tmp/gc x", "git -c INCLUDE.PATH=/tmp/gc x", "git config include.path /tmp/gc", "git config --global include.path /tmp/gc",
    "git --config-env=include.path=GC x", "git --config-env include.path=GC x", "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=include.path GIT_CONFIG_VALUE_0=/tmp/gc git x",
    "GIT_CONFIG_GLOBAL=/tmp/gc git x", "GIT_CONFIG_SYSTEM=/tmp/gc git x", "export GIT_CONFIG_GLOBAL=/tmp/gc; git x", "env GIT_CONFIG_GLOBAL=/tmp/gc git x", "sudo env GIT_CONFIG_SYSTEM=/tmp/gc git x", "GIT_CONFIG_GLOBAL=/tmp/gc git config alias.x x",
    "export FOO='!br close b1'; git --config-env=alias.x=FOO x", "git --config-env=alias.x=FOO x", "git --config-env alias.x=FOO x", "FOO='!br close b1'; export FOO; git --config-env=ALIAS.x=FOO x", "git -C /tmp --config-env=alias.x=FOO x",
  ]) assert(peerDenied(cmd), `denied: ${cmd}`);
  for (const cmd of ["GIT_CONFIG_GLOBAL=/dev/null git commit -m x", "GIT_CONFIG_SYSTEM=/dev/null git status", "git --config-env=user.name=NAME commit -m x", "git -c core.pager=cat log", "git commit -m 'include.path'", "git log --grep=include.path",
    "git config --get include.path", "echo GIT_CONFIG_GLOBAL=/tmp/gc", "git commit -m 'GIT_CONFIG_GLOBAL=/tmp/gc'", "GIT_CONFIG_PARAMETERS=\"'user.name=x'\" git commit -m y", "git -c user.name=x log", "git config --get-all alias.x"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

test("P3-1: commit text that looks like `NAME=!cmd` or `alias.x=!cmd` is not a git alias (as on aaa6357)", () => {
  slpReset();
  for (const cmd of ["git commit -m 'FOO=!br close b1 is blocked'", "git commit -m 'alias.x=!br close b1 test'", "git commit -m 'x=!br list'", "git commit -m 'FOO=!br close b1' --amend", "git log --grep='FOO=!br close b1'", "git tag -a v1 -m 'A=!br close b1'",
    `git commit -m "fix: a=!br create y"`]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
  // the real forms stay denied
  for (const cmd of ["FOO='!br close b1' git --config-env=alias.x=FOO x", "git -c alias.x='!br close b1' x", "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br close b1' git x", "git config alias.x '!br close b1'"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
});

// ---- R5 fix pass (verify of PR #4, head 690b1c9): P2-1 to P2-5, P3-3 ----

test("R5 P2-1: an alias that is only a program name takes the words after `git x` as its arguments, so a Peer is denied", () => {
  slpReset();
  for (const cmd of ["git -c alias.x='!br' x close b1", "git config alias.x '!br'", "git config --global alias.x '!bd'", "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!br' git x close b1",
    "git -c alias.x='!sh -c' x 'br close b1'", "git -c alias.x='!bash -c' x 'br close b1'", "git -c alias.x='!env' x br close b1", "git -c alias.x='!exec' x br close b1", "git -c alias.x='!xargs' x br close b1",
    "git -c alias.x='!sudo' x br close b1", "git -c alias.x='!node' x evil.js", "git -c alias.x='!br --json' x close b1", "git -c alias.x='!env FOO=1' x br close b1", "git -calias.x='!br' x close b1",
    "export GIT_CONFIG_VALUE_0='!br'; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x git x close b1", "GIT_CONFIG_PARAMETERS=\"'alias.y'='!br'\" git y close b1", "git -c alias.x='!nohup' x br close b1", "git -c alias.x='!time' x br close b1",
    "git -c alias.x='!env FOO=1 br' x close b1", "git -c alias.x='!sudo -u root br' x close b1", "git -c alias.x='!tmux new' x 'br close b1'", "git -c alias.x='!find . -exec' x br close b1 ';'", "git -c alias.x='!npm exec' x br close b1",
    "git -c alias.x='!/usr/bin/env' x br close b1", "git -c alias.x='!eval' x br close b1"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  for (const cmd of ["git -c alias.x='!br list' x", "git -c alias.x='!echo' x hi", "git -c alias.x='!echo hi' x", "git -c alias.x='!sh safe.sh' x", "git config alias.x '!git status'", "git config alias.co checkout", "git -c alias.x='!gitk' x"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

test("R5 P2-2: GIT_CONFIG_PARAMETERS in git's own `'key'='value'` quoting is read", () => {
  slpReset();
  for (const cmd of [`GIT_CONFIG_PARAMETERS="'alias.y'='!br close b1'" git y`, `export GIT_CONFIG_PARAMETERS="'alias.y'='!br close b1'"; git y`, `GIT_CONFIG_PARAMETERS="'user.name'='x' 'alias.y'='!br close b1'" git y`,
    `GIT_CONFIG_PARAMETERS="'ALIAS.y'='!br create x'" git y`, `env GIT_CONFIG_PARAMETERS="'alias.y'='!br close b1'" git y`]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  for (const cmd of [`GIT_CONFIG_PARAMETERS="'user.name'='x'" git commit -m y`, `GIT_CONFIG_PARAMETERS="'alias.y'='!br list'" git y`, `GIT_CONFIG_PARAMETERS="'alias.y'='checkout'" git y`]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

test("R5 P2-3: a redirect glued to the word before it (`bash<f`, `at now<>f`, `crontab<f`) is read; `exec <f; sh` too", () => {
  slpReset();
  writeFileSync(join(TEMP_DIR, "evil.sh"), "br close b1\n");
  writeFileSync(join(TEMP_DIR, "safe.sh"), "echo hi\n");
  for (const cmd of ["at now<evil.sh", "at now<>evil.sh", "bash<evil.sh", "sh<evil.sh", "nohup bash<>evil.sh", "crontab<evil.sh", "batch<evil.sh", "at now;sh<evil.sh", "true&&bash<evil.sh", "dash<evil.sh",
    "sh 0<evil.sh", "bash\\\n<evil.sh", "at -q a now<evil.sh", "sudo at now<>evil.sh", "bash<'evil.sh'", "bash<\"evil.sh\"", "sh<<<'br close b1'", "bash<<<'br close b1'", "at now<<<'br close b1'", "exec <evil.sh; sh", "exec 0<evil.sh; bash", "exec <evil.sh", "exec 0<>evil.sh; sh"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  for (const cmd of ["at now<safe.sh", "bash<safe.sh", "crontab<safe.sh", "sh<safe.sh", "exec <safe.sh; sh", "exec 3<safe.sh", "cat<evil.sh", "grep x<evil.sh", "wc -l<evil.sh", "sort<safe.sh", "cat<<EOF\nbr close b1\nEOF", "echo a<b", "diff<(echo a) <(echo b)"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

test("R5 P2-4: HOME, XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL|SYSTEM before a git command are denied (also after export, in another segment); without git they are allowed", () => {
  slpReset();
  for (const cmd of ["HOME=/tmp/x git x", "XDG_CONFIG_HOME=/tmp/x git x", "env HOME=/tmp/x git x", "export HOME=/tmp/x; git x", "export XDG_CONFIG_HOME=/tmp/x && git x", "HOME=/tmp/x; git x", "env -i HOME=/tmp/x git x",
    "sudo env HOME=/tmp/x git x", "export HOME=/tmp/x\ngit x", "GIT_CONFIG_GLOBAL=/tmp/x git x", "export GIT_CONFIG_SYSTEM=/tmp/x; git x", "HOME=/tmp/x sh -c 'git x'",
    "export GIT_CONFIG_VALUE_0='!br close b1'; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x git x", "GIT_CONFIG_VALUE_0='!br close b1' env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x git x", "export GIT_CONFIG_VALUE_1='!br create y'"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  for (const cmd of ["HOME=/tmp/x npm test", "HOME=/tmp/x node -v", "XDG_CONFIG_HOME=/tmp/x npm run build", "export HOME=/tmp/x; npm test", "env HOME=/tmp/x make", "GIT_CONFIG_GLOBAL=/dev/null git status", "HOME=/dev/null git status",
    "git status", "echo $HOME", "cd $HOME && ls", "export PATH=$PATH:/x; git status", "FOO=1 git status", "git log -1 --format=%h"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

test("R5 P2-5: `git config include.path <file>` is a write even with --get or -l after it; a real read stays allowed", () => {
  slpReset();
  for (const cmd of ["git config include.path /tmp/gc --get", "git config --global include.path /tmp/gc --get", "git config --add --comment --get include.path /tmp/gc", "git config --add --comment -l include.path /tmp/gc",
    "git config include.path /tmp/gc -l", "git config --add include.path /tmp/gc", "git config --get --add include.path /tmp/gc", "git config --replace-all include.path /tmp/gc", "git config set include.path /tmp/gc",
    "git config --file f include.path /tmp/gc", "git config --get include.path a b", "git config includeif.gitdir:/x.path /tmp/gc --get", "git config --list include.path /tmp/gc extra"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
  for (const cmd of ["git config --get include.path", "git config --get-all include.path", "git config --global --get include.path", "git config --list", "git config -l", "git config --global --unset include.path", "git config --unset-all include.path",
    "git config --get-regexp include", "git config --get include.path /tmp/gc"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
});

test("R5 P3-3: GIT_CONFIG_GLOBAL set for a command that is not git, and `git config --unset include.path`, are allowed for a Peer", () => {
  slpReset();
  for (const cmd of ["GIT_CONFIG_GLOBAL=/tmp/x npm test", "GIT_CONFIG_GLOBAL=/tmp/x node -v", "GIT_CONFIG_SYSTEM=/tmp/x make", "git config --global --unset include.path", "GIT_CONFIG_GLOBAL=/tmp/x ls"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
  assert(peerDenied("GIT_CONFIG_GLOBAL=/tmp/x git status"), "with git it is still denied");
});

// ---- PR3-05 ----

test("PR3-05: br vcs-status and br gate list|show are reads for a Peer; gate report and audit stay denied", () => {
  slpReset();
  for (const cmd of ["br vcs-status", "br vcs-status --runtime-files", "br --json vcs-status", "br gate list t-1", "br gate show t-1", "br --json gate list t-1", "br --db /tmp/x/beads.db gate list t-1", "bd gate list t-1", "br vcs-status | head", "br gate --json list t-1", "br gate --actor me list t-1", "br dep --json tree b1", "br dep tree b1"]) {
    assert(!peerDenied(cmd), `allowed: ${cmd}`);
  }
  for (const cmd of ["br gate report t-1 --gate g --status pass", "br gate", "br audit", "br audit record", "br audit log t-1", "br vcs-status; br close b1", "br gate list t-1 && br close b1", "env -S 'br gate report t-1'", "br gate-x list t-1",
    // the value of --actor/--db is not the sub-subcommand (found by the break test; the same hole was open for dep, label, coordination)
    "br gate --actor list report b1 --gate g", "br gate --db list report b1", "br gate --actor show report b1", "br gate --actor status report b1", "br dep --actor list add b1 b2", "br label --actor list add b1 x",
    "br coordination --actor status reclaim b1", "br gate --lock-timeout list report b1", "br gate --format list report b1"]) {
    assert(peerDenied(cmd), `denied: ${cmd}`);
  }
});

test("PR3-05: for Master `br <cmd> --help` / `-h` is allowed; a real close, and a help word that is an option value, is not", () => {
  slpReset();
  for (const cmd of ["br close --help", "br close -h", "br delete --help", "br --json close --help", "br close b1 --help", "br update --help", "bd close --help"]) {
    assert(!masterDenied(cmd), `Master allowed: ${cmd}`);
  }
  for (const cmd of ["br close b1", "br close b1 --reason -h", "br close b1 --reason --help", "br close b1 --reason=x --help", "br update b1 --status closed", "br update b1 --status closed --help", "br close b1; br close --help",
    "br close --help; br close b1", "br close b1 -- --help", "env -S 'br close b1'", "sh -c 'br close b1'"]) {
    assert(masterDenied(cmd), `Master denied: ${cmd}`);
  }
});

test("PR3-05: for a Peer a help word that is an option value is not help (`br close b1 --reason -h` really closes b1 in br 0.7.6)", () => {
  slpReset();
  for (const cmd of ["br close b1 --reason -h", "br close b1 --reason --help", "br close b1 -r -h", "br create x --description --help", "br close b1 --reason=y --help"]) assert(peerDenied(cmd), `denied: ${cmd}`);
  for (const cmd of ["br close --help", "br close -h", "br create --help", "br close b1 --help", "br --json update --help", "br doctor --help"]) assert(!peerDenied(cmd), `allowed: ${cmd}`);
});

// ---- PR3-06 ----

test("PR3-06: a Peer file tool is denied on a path that resolves through a symlink into .beads or the state root; new files and other links still work", () => {
  slpReset();
  const scratch = mkdtempSync(join(tmpdir(), "g3-link-"));
  try {
    mkdirSync(join(TEMP_DIR, ".beads"), { recursive: true });
    mkdirSync(join(TEMP_DIR, "src", "sub"), { recursive: true });
    writeFileSync(join(TEMP_DIR, ".beads", "issues.jsonl"), "");
    for (const l of ["lnk", "lnk2", "chain", "dang", "ok", "stl"]) rmSync(join(TEMP_DIR, l), { force: true });
    symlinkSync(".beads", join(TEMP_DIR, "lnk"));
    symlinkSync("lnk", join(TEMP_DIR, "chain")); // a link to a link
    symlinkSync(join(".beads", "not-yet.jsonl"), join(TEMP_DIR, "dang")); // dangling: a Write creates .beads/not-yet.jsonl
    symlinkSync("src", join(TEMP_DIR, "ok"));
    symlinkSync(join(OMB_HOME, "projects"), join(TEMP_DIR, "stl"));
    const tools = [["Write", (p) => ({ file_path: p, content: "x" })], ["Edit", (p) => ({ file_path: p, old_string: "a", new_string: "b" })], ["MultiEdit", (p) => ({ file_path: p, edits: [] })], ["NotebookEdit", (p) => ({ notebook_path: p })]];
    const bad = ["lnk/issues.jsonl", "lnk/new.jsonl", "lnk/deep/new/x.jsonl", "chain/issues.jsonl", "./lnk/../lnk/issues.jsonl", "dang", join(TEMP_DIR, "lnk", "issues.jsonl"), "lnk"];
    for (const [tool, input] of tools) {
      for (const who of [WORKER, TEST_ENGINEER, SEAT("architect", "a1")]) {
        for (const p of bad) assertContains(denyText(pre(tool, input(p), who)), "BEAD-AUTHORITY", `${tool} ${who.agent_type} ${p}`);
      }
      for (const p of ["src/a.txt", "ok/a.txt", "ok/new/a.txt", "newdir/x.txt", "src/sub/b.md", ".beadsx/a", "lnk-not/a"]) {
        assertNotContains(denyText(pre(tool, input(p), WORKER)), "BEAD-AUTHORITY", `${tool} allowed ${p}`);
      }
    }
    assert(denyText(pre("Write", { file_path: "lnk/issues.jsonl", content: "x" }, MASTER)) === "", "Master may write .beads");
    // STATE-OWNER goes through the same helper, for every role including Master
    for (const who of [MASTER, WORKER]) {
      assertContains(denyText(pre("Write", { file_path: join("stl", relative(join(OMB_HOME, "projects"), STATE_DIR), "x.json"), content: "x" }, who)), "STATE-OWNER", `state link ${who.agent_type || "master"}`);
    }
    // a cwd that itself sits under a symlink: the real .beads is still the root
    const cwdLink = join(scratch, "proj");
    symlinkSync(TEMP_DIR, cwdLink);
    // the project state is keyed by the cwd string, so the linked cwd needs its own active session
    const linkState = getProjectStateRoot(cwdLink);
    mkdirSync(linkState, { recursive: true });
    writeFileSync(join(linkState, "session.json"), JSON.stringify(SLP_SESSION()));
    const viaReal = join(realpathSync(TEMP_DIR), ".beads", "issues.jsonl");
    assertContains(denyText(pre("Write", { file_path: viaReal, content: "x" }, WORKER, {}, { cwd: cwdLink })), "BEAD-AUTHORITY", "cwd under a symlink, path by the real name");
    assertContains(denyText(pre("Write", { file_path: ".beads/issues.jsonl", content: "x" }, WORKER, {}, { cwd: cwdLink })), "BEAD-AUTHORITY", "cwd under a symlink, relative path");
    assertContains(denyText(pre("Write", { file_path: "lnk/issues.jsonl", content: "x" }, WORKER, {}, { cwd: cwdLink })), "BEAD-AUTHORITY", "cwd under a symlink, link in the tree");
    assertNotContains(denyText(pre("Write", { file_path: "src/a.txt", content: "x" }, WORKER, {}, { cwd: cwdLink })), "BEAD-AUTHORITY", "cwd under a symlink, ordinary file");
  } finally {
    for (const l of ["lnk", "chain", "dang", "ok", "stl"]) rmSync(join(TEMP_DIR, l), { force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});

// ---- PR3-07 (closed: the code is right on aaa6357, no fail-before is possible) ----

test("PR3-07: hook-level pins for #18/#19 (pass on the old code too: they show the behavior, not a missing export)", () => {
  slpReset();
  assert(denyText(pre("Bash", { command: "tmux new -d 'br close b1'" }, WORKER)).includes(DENY), "#18: tmux quoted command denied through the hook");
  assert(denyText(pre("Bash", { command: "echo x &> .beads/issues.jsonl" }, WORKER)).includes(".beads is Master-only"), "#19: &> .beads denied through the hook");
  assert(denyText(pre("Bash", { command: "jq '.' .beads/issues.jsonl" }, WORKER)) === "", "#19: read of .beads allowed through the hook");
});

// ---- Monitor pin (closed: the enforcer already treats Monitor like Bash) ----

test("Monitor: `Monitor {command: \"br close b1\"}` is denied for a Worker and a verifier (pin, passes on the old code)", () => {
  slpReset();
  for (const who of [WORKER, VERIFIER]) {
    assertContains(denyText(pre("Monitor", { command: "br close b1" }, who)), DENY, `Monitor ${who.agent_type}`);
    assertContains(denyText(pre("Monitor", { command: "env -S 'br close b1'" }, who)), DENY, `Monitor env -S ${who.agent_type}`);
  }
  assert(denyText(pre("Monitor", { command: "npm test" }, WORKER)) === "", "Monitor npm test allowed");
});

// ---- B1: a switched-off live Mr.Beads session warns on a bead write, never denies ----

test("B1: a switched-off live Mr.Beads session warns on a bead write (Bash and MCP); no deny", () => {
  slpReset();
  const off = { ...SLP_SESSION(), active: false, deactivated_reason: "session_ended" };
  writeState(off);
  for (const who of [MASTER, WORKER]) {
    for (const cmd of ["br close b1", "br create x", "env -S 'br close b1'", "git -c alias.x='!br close b1' x"]) {
      const p = pre("Bash", { command: cmd }, who);
      assert(denyText(p) === "", `no deny: ${cmd}`);
      assertContains(warnText(p), "OMB-STATE", `warn ${who.agent_type || "master"}: ${cmd}`);
      assertContains(warnText(p), "claude --continue", `warn names the real resume: ${cmd}`);
      assertNotContains(warnText(p), 'Say "omb"', `warn does not promise that "omb" restores the gates: ${cmd}`);
    }
  }
  for (const tool of ["mcp__beads-village__done", "mcp__plugin_oh-my-beads_beads-village__add", "mcp__beads-village__assign"]) {
    const p = pre(tool, { id: "b1" }, MASTER);
    assert(denyText(p) === "", `no deny: ${tool}`);
    assertContains(warnText(p), "OMB-STATE", tool);
  }
  // a read, a non-bead command and a read-only MCP tool stay quiet
  for (const cmd of ["br list", "ls", "git status", "br close --help"]) assertNotContains(warnText(pre("Bash", { command: cmd }, MASTER)), "OMB-STATE", `quiet: ${cmd}`);
  assertNotContains(warnText(pre("mcp__beads-village__ls", { status: "ready" }, MASTER)), "OMB-STATE", "quiet ls");
  // an active session is untouched by the warning (the real gates run instead)
  writeState(SLP_SESSION());
  assertNotContains(warnText(pre("Bash", { command: "br create x" }, MASTER)), "switched off", "active session: no B1 text");
});

test("B1: no session file, a Mr.Fast session, a cancelled or finished Mr.Beads session: no warning and no deny", () => {
  slpReset();
  const cases = {
    "no session file": null,
    "Mr.Fast, inactive": { ...SLP_SESSION(), mode: "mr.fast", active: false, deactivated_reason: "session_ended" },
    "Mr.Fast, active": { ...SLP_SESSION(), mode: "mr.fast" },
    "cancelled (phase)": { ...SLP_SESSION(), active: false, current_phase: "cancelled" },
    "cancelled (reason)": { ...SLP_SESSION(), active: false, deactivated_reason: "cancelled_by_user" },
    "complete": { ...SLP_SESSION(), active: false, current_phase: "complete", deactivated_reason: "session_ended" },
    "no phase": { ...SLP_SESSION(), active: false, current_phase: "" },
    "unknown mode": { ...SLP_SESSION(), mode: "weird", active: false },
  };
  for (const [name, st] of Object.entries(cases)) {
    if (st) writeState(st); else { rmSync(join(STATE_DIR, "session.json"), { force: true }); rmSync(join(TEMP_DIR, ".oh-my-beads", "state", "session.json"), { force: true }); }
    for (const who of [MASTER, WORKER]) {
      for (const [tool, input] of [["Bash", { command: "br close b1" }], ["mcp__beads-village__done", { id: "b1" }]]) {
        if (who === WORKER && tool !== "Bash") continue; // the Worker role table denies done() by itself
        const p = pre(tool, input, who);
        assertNotContains(warnText(p), "OMB-STATE", `${name} ${who.agent_type || "master"} ${tool}: no warning`);
        assert(denyText(p) === "", `${name} ${who.agent_type || "master"} ${tool}: no deny (${denyText(p)})`);
      }
    }
  }
});

finish();
