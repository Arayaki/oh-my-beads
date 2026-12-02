/**
 * pi port P1.10 — the core seam: one static check over scripts/core, the CC shells
 * against the cores, the CC failure-path fixtures, and where the pi tests are run.
 *
 *   node --test test/pi/core.test.mjs
 *   npm run test:pi
 *
 * What is pinned here (the per-hook purity and isolation checks stay in
 * core-results, core-enforcer, core-isolation, core-handback, ...; this file is
 * the single cross-core view and does not repeat their cases):
 *  - a tokenizing audit of every .mjs/.cjs/.js under scripts/core (nested too): no
 *    core file other than host.mjs names `process`, `console` or `require`, host.mjs
 *    touches only process.env/cwd/pid/stdout/stderr;
 *  - each CC shell is a thin wrapper: its imports are the host, the output
 *    printer and its own core, and it calls that core's `handle`;
 *  - `handle(event, ccHost)` and the shell, run on the same event in two
 *    separate workspaces, give the same bytes for one sample event per hook;
 *  - the CC failure paths (empty, text, truncated, `null`, `[]`, `{}` on stdin)
 *    give the pinned P0 stdout and exit code; a clean exit has an empty stderr, and
 *    the P0 crash on a parsed `null` (exit 1, no stdout, TypeError on stderr) is kept
 *    in post-tool-use-failure, post-tool-verifier, pre-compact, session-end,
 *    subagent-stop, subagent-tracker, pre-tool-enforcer and session-start;
 *  - the pi tests are not discovered by `npm test`: test/run-all.mjs reads
 *    test/ non-recursively, `npm run test:pi` is test/pi/run.mjs, and that
 *    runner fails on an empty or missing directory, runs nested files and skips
 *    test/pi/live unless asked for.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ccHost } from "../../scripts/core/host.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const scriptsDir = join(repo, "scripts");
const coreDir = join(scriptsDir, "core");

// --- the eleven CC entry points and the core each one wraps -----------------

const SHELLS = [
  ["keyword-detector.mjs", "keyword-detector"],
  ["persistent-mode.cjs", "persistent-mode"],
  ["post-tool-use-failure.mjs", "post-tool-use-failure"],
  ["post-tool-verifier.mjs", "post-tool-verifier"],
  ["pre-compact.mjs", "pre-compact"],
  ["pre-tool-enforcer.mjs", "pre-tool-enforcer"],
  ["session-end.mjs", "session-end"],
  ["session-start.mjs", "session-start"],
  ["skill-injector.mjs", "skill-injector"],
  ["subagent-stop.mjs", "subagent-stop"],
  ["subagent-tracker.mjs", "subagent-tracker"],
];

// --- fixtures ---------------------------------------------------------------

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "omb-core-seam-"));
  const project = join(root, "project");
  const ombHome = join(root, "omb-home");
  mkdirSync(project, { recursive: true });
  mkdirSync(ombHome, { recursive: true });
  return { root, project, ombHome, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** The env a CC hook sees: no inherited OMB/CLAUDE/test state, one OMB_HOME, one project. */
function shellEnv(ws) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("OMB_") || k.startsWith("CLAUDE_") || k === "NODE_TEST_CONTEXT") delete env[k];
  }
  return { ...env, OMB_HOME: ws.ombHome, CLAUDE_PROJECT_DIR: ws.project };
}

function runShell(script, stdin, ws) {
  const r = spawnSync(process.execPath, [join(scriptsDir, script)], {
    input: stdin,
    encoding: "utf8",
    timeout: 20_000,
    cwd: ws.project,
    env: shellEnv(ws),
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

/** Drop what legitimately differs between two workspaces and two runs. */
function normalize(text, ws) {
  return String(text ?? "")
    .split(ws.root).join("<ROOT>")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<TS>")
    .replace(/\d{13}/g, "<MS>")
    .replace(/\/projects\/[0-9a-f]{8}\//g, "/projects/<H>/")
    .replace(/oh-my-beads v[^\s\\"]+ loaded/g, "oh-my-beads <V> loaded");
}

/** What a shell prints for a value its core returned. */
function serialize(out) {
  if (out === undefined || out === null || out === "") return "";
  return typeof out === "string" ? out : JSON.stringify(out);
}

// --- 1. static check over scripts/core --------------------------------------

/**
 * Tokenize JS source into two index-aligned strings of the same length:
 *  - `code`: comments removed, string/template/regex contents blanked (delimiters kept),
 *    so only executable tokens remain;
 *  - `lit`: comments removed, string contents kept (to read import specifiers).
 * Handles `//`, block comments, quotes, template literals with nested `${}`, and
 * regex literals (decided from the previous token). Throws on unterminated input.
 */
function scan(src) {
  let code = "";
  let lit = "";
  const stack = []; // open `${` expressions: the brace depth inside each
  const n = src.length;
  const blank = (s) => s.replace(/[^\n]/g, " ");
  const put = (c, l = c) => { code += c; lit += l; };
  const REGEX_AFTER = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
    "throw", "case", "do", "else", "yield", "await"]);
  let i = 0;
  let prev = "";
  let word = "";

  if (src.startsWith("#!")) {
    const e = src.indexOf("\n");
    const end = e < 0 ? n : e;
    put(blank(src.slice(0, end)));
    i = end;
  }

  const template = () => {
    while (i < n) {
      const c = src[i];
      if (c === "\\") {
        const s = src.slice(i, i + 2);
        put(blank(s), s);
        i += 2;
      } else if (c === "`") {
        put("`"); i++; prev = "`"; word = "";
        return;
      } else if (c === "$" && src[i + 1] === "{") {
        put("${"); i += 2; stack.push(0); prev = "{"; word = "";
        return;
      } else {
        put(c === "\n" ? c : " ", c); i++;
      }
    }
    throw new Error("unterminated template literal");
  };

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      let e = i;
      while (e < n && src[e] !== "\n") e++;
      put(blank(src.slice(i, e)));
      i = e;
      continue;
    }
    if (c === "/" && d === "*") {
      const e = src.indexOf("*/", i + 2);
      if (e < 0) throw new Error("unterminated block comment");
      put(blank(src.slice(i, e + 2)));
      i = e + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "\n") throw new Error("newline in string");
        j++;
      }
      if (j >= n) throw new Error("unterminated string");
      put(c + blank(src.slice(i + 1, j)) + c, src.slice(i, j + 1));
      i = j + 1; prev = c; word = "";
      continue;
    }
    if (c === "`") {
      put("`"); i++;
      template();
      continue;
    }
    if (c === "/") {
      const regexAllowed = prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev) || REGEX_AFTER.has(word);
      if (regexAllowed) {
        let j = i + 1;
        let cls = false;
        while (j < n) {
          const e = src[j];
          if (e === "\\") { j += 2; continue; }
          if (e === "\n") throw new Error("newline in regex");
          if (cls) { if (e === "]") cls = false; }
          else if (e === "[") cls = true;
          else if (e === "/") break;
          j++;
        }
        if (j >= n) throw new Error("unterminated regex");
        let k = j + 1;
        while (k < n && /[a-z]/i.test(src[k])) k++;
        put("/" + blank(src.slice(i + 1, j)) + "/" + blank(src.slice(j + 1, k)), src.slice(i, k));
        i = k; prev = ")"; word = "";
        continue;
      }
    }
    if (c === "{") {
      if (stack.length) stack[stack.length - 1]++;
    } else if (c === "}" && stack.length) {
      if (stack[stack.length - 1] === 0) {
        stack.pop();
        put("}"); i++;
        template();
        continue;
      }
      stack[stack.length - 1]--;
    }
    put(c); i++;
    if (/\s/.test(c)) continue;
    prev = c;
    word = /[A-Za-z0-9_$]/.test(c) ? word + c : "";
  }
  if (stack.length) throw new Error("unterminated template expression");
  return { code, lit };
}

/** What a process-free core must not contain; host.mjs may touch only the listed process members. */
const HOST_PROCESS_MEMBERS = "env|cwd|pid|stdout|stderr|kill|platform";

/** Problems in one core module's source (empty when clean). `host` relaxes only what host.mjs owns. */
function auditSource(src, { host = false } = {}) {
  const { code, lit } = scan(src);
  const problems = [];
  const bare = new RegExp(`\\bprocess\\b(?!\\s*\\.\\s*(?:${HOST_PROCESS_MEMBERS})\\b)`);
  if (host) {
    if (bare.test(code)) problems.push("host.mjs uses process beyond env, cwd, pid, kill, platform, stdout and stderr");
    return problems;
  }
  for (const [re, text] of [
    [/\bprocess\b/, "names process"],
    [/\bconsole\b/, "names console"],
    [/\brequire\b/, "names require"],
  ]) {
    if (re.test(code)) problems.push(text);
  }
  for (const [re, text] of [
    [/\b(?:globalThis|global|self)\s*(?:\.\s*|\[\s*["'`])\s*(?:process|console|require)\b/, "reaches process/console/require through the global object"],
    [/\[\s*["'`](?:process|console|require)["'`]\s*\]/, "bracket access to process/console/require"],
    [/\bfrom\s*["'](?:node:)?(?:process|module)["']|\bimport\s*\(\s*["'](?:node:)?(?:process|module)["']/, "imports node:process or node:module"],
  ]) {
    if (re.test(lit)) problems.push(text);
  }
  return problems;
}

/** Every .mjs/.cjs/.js file under `dir`, as "/"-separated relative paths, sorted. */
function jsFiles(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...jsFiles(p, base));
    else if (/\.(?:mjs|cjs|js)$/.test(e.name)) out.push(relative(base, p).split(sep).join("/"));
  }
  return out.sort();
}

/** `rel: problem` for every core file under `dir`. */
function auditTree(dir) {
  const out = [];
  for (const rel of jsFiles(dir)) {
    const problems = auditSource(readFileSync(join(dir, rel), "utf8"), { host: rel === "host.mjs" });
    for (const p of problems) out.push(`${rel}: ${p}`);
  }
  return out;
}

const coreFiles = jsFiles(coreDir);

test("static: scripts/core holds the eleven hook cores plus host, pre-tool-guard and workflow, and nothing nested", () => {
  const expected = [...SHELLS.map(([, c]) => `${c}.mjs`), "host.mjs", "pre-tool-guard.mjs", "workflow.mjs"].sort();
  assert.deepEqual(coreFiles, expected);
});

test("static: no core file except host.mjs names process, console or require; host.mjs touches only env, cwd, pid, kill, platform and the two streams", () => {
  assert.deepEqual(auditTree(coreDir), []);
});

test("static: the audit sees executable syntax and nested modules, and ignores comments and strings", () => {
  const bad = [
    'process["exit"](1);',
    'globalThis["process"].exit(1);',
    'const g = globalThis; g.console["log"](1);',
    'console["log"]("x");',
    'const r = require ("node:fs");',
    'const { exit } = process;',
    'const p = process;',
    'import { exit } from "node:process";',
    'const m = await import("node:module");',
    "const x = `${process.exit(1)}`;",
    "const y = `a${`b${require('x')}`}`;",
  ];
  for (const src of bad) assert.notDeepEqual(auditSource(src), [], src);
  for (const src of ['const p = "process";', "// process.exit(1)", "/* require('x') */", "const t = `process ${1}`;",
    'const r = /process"/; const s = "console";', "const a = 1 / 2; const b = a / 3; // process"]) {
    assert.deepEqual(auditSource(src), [], src);
  }
  assert.notDeepEqual(auditSource("process.exit(1)", { host: true }), []);
  assert.notDeepEqual(auditSource("const s = process.stdin;", { host: true }), []);
  assert.notDeepEqual(auditSource('process["exit"](1);', { host: true }), []);
  assert.notDeepEqual(auditSource("const { exit } = process;", { host: true }), []);
  assert.deepEqual(auditSource("const e = process.env; process.stdout.write('x');", { host: true }), []);

  const root = mkdtempSync(join(tmpdir(), "omb-core-audit-"));
  try {
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "ok.mjs"), "export const a = 1;\n");
    writeFileSync(join(root, "sub", "deep.mjs"), "export const b = process.exit;\n");
    writeFileSync(join(root, "sub", "w.cjs"), "module.exports = 1;\n");
    assert.deepEqual(jsFiles(root), ["ok.mjs", "sub/deep.mjs", "sub/w.cjs"]);
    assert.deepEqual(auditTree(root), ["sub/deep.mjs: names process"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- 2. the shells are thin --------------------------------------------------

/** Problems in one CC shell's source (empty when it is a thin wrapper around `core`). */
function shellProblems(core, src) {
  const { code, lit } = scan(src);
  const problems = [];
  // The match holds the blanked string: opening quote, spaces, closing quote of the same kind.
  const specAt = (m) => {
    const open = m[0].search(/["']/);
    const close = m[0].indexOf(m[0][open], open + 1);
    return lit.slice(m.index + open + 1, m.index + close);
  };
  const specs = [];
  const collect = (re) => { for (const m of code.matchAll(re)) specs.push(specAt(m)); return [...code.matchAll(re)].length; };

  collect(/\bfrom\s*(["'])\s*\1/g);
  const sideEffect = collect(/\bimport\s*(["'])\s*\1/g);
  const dynLiteral = collect(/\bimport\s*\(\s*(["'])\s*\1\s*\)/g);
  const reqLiteral = collect(/\brequire\s*\(\s*(["'])\s*\1\s*\)/g);
  if (sideEffect) problems.push("side-effect import");
  if ([...code.matchAll(/\bimport\s*\(/g)].length !== dynLiteral) problems.push("import() with a non-literal specifier");
  if ([...code.matchAll(/\brequire\s*\(/g)].length !== reqLiteral) problems.push("require() with a non-literal specifier");

  const allowed = new Set(["./core/host.mjs", `./core/${core}.mjs`, "./helpers.mjs", "./helpers.cjs"]);
  for (const s of specs) if (!allowed.has(s)) problems.push(`imports ${s}`);
  if (!specs.includes(`./core/${core}.mjs`)) problems.push("does not import its core");

  // `handle` must be bound from the core's own specifier and then called.
  let called = false;
  const binding = /\{([^{}]*)\}\s*(?:from|=\s*(?:await\s+)?(?:import|require)\s*\()\s*(["'])\s*\2/g;
  for (const m of code.matchAll(binding)) {
    if (specAt(m) !== `./core/${core}.mjs`) continue;
    for (const part of lit.slice(m.index + 1, m.index + m[0].indexOf("}")).split(",")) {
      const mm = part.trim().match(/^handle(?:\s+as\s+([A-Za-z_$][\w$]*)|\s*:\s*([A-Za-z_$][\w$]*))?$/);
      if (!mm) continue;
      const local = mm[1] ?? mm[2] ?? "handle";
      if (new RegExp(`(?<![\\w$.])${local.replace(/\$/g, "\\$")}\\s*\\(`).test(code)) called = true;
    }
  }
  if (!called) problems.push("never calls the core's handle(");
  if (src.split("\n").length > 40) problems.push("longer than 40 lines");
  return problems;
}

test("shell seam: each CC shell imports only the host, the printer and its own core, and calls its handle", () => {
  for (const [file, core] of SHELLS) {
    const src = readFileSync(join(scriptsDir, file), "utf8");
    assert.deepEqual(shellProblems(core, src), [], file);
  }
});

test("shell seam: the check rejects comments, strings, side-effect, aliased and non-literal imports", () => {
  const ok = 'import { handle } from "./core/x.mjs";\nawait handle(1);\n';
  assert.deepEqual(shellProblems("x", ok), []);
  assert.deepEqual(shellProblems("x", 'import { handle as h } from "./core/x.mjs";\nh(1);\n'), []);
  assert.deepEqual(shellProblems("x", 'const { handle } = await import("./core/x.mjs");\nhandle(1);\n'), []);
  const bad = {
    "comment only": '// import { handle } from "./core/x.mjs"; handle(1)\n',
    "string only": "const s = 'import { handle } from \"./core/x.mjs\"; handle(1)';\n",
    "never called": 'import { handle } from "./core/x.mjs";\n// handle(1)\n',
    "side effect": ok + 'import "node:child_process";\n',
    "other core": ok + 'import { z } from "./core/y.mjs";\n',
    "dynamic non-literal": ok + "await import(name);\n",
    "dynamic template": ok + "await import(`./core/${name}.mjs`);\n",
    "require non-literal": ok + "require(name);\n",
    "handle from elsewhere": 'import { handle } from "./helpers.mjs";\nhandle(1);\nimport { q } from "./core/x.mjs";\n',
    "too long": ok + "\n".repeat(45),
  };
  for (const [name, src] of Object.entries(bad)) assert.notDeepEqual(shellProblems("x", src), [], name);
});

// --- 3. handle() against the shell, one sample event per hook ---------------

const SAMPLES = [
  ["keyword-detector.mjs", "keyword-detector", { prompt: "hello there", session_id: "s-kw" }],
  ["keyword-detector.mjs", "keyword-detector", { prompt: "mr.fast fix the typo in a.js line 3", session_id: "s-kw2" }],
  ["persistent-mode.cjs", "persistent-mode", { session_id: "s-stop", stop_hook_active: true }],
  ["post-tool-use-failure.mjs", "post-tool-use-failure", {
    session_id: "s-fail", tool_name: "Bash", tool_input: { command: "false" }, error: "exit 1",
  }],
  ["post-tool-verifier.mjs", "post-tool-verifier", {
    session_id: "s-post", tool_name: "Read", tool_input: { file_path: "a.js" }, tool_response: "ok",
  }],
  ["pre-compact.mjs", "pre-compact", { session_id: "s-compact", trigger: "manual" }],
  ["pre-tool-enforcer.mjs", "pre-tool-enforcer", {
    session_id: "s-pre", tool_name: "Bash", tool_input: { command: "ls" },
  }],
  ["session-end.mjs", "session-end", { session_id: "s-end", reason: "other" }],
  ["session-start.mjs", "session-start", { session_id: "s-start", source: "startup" }],
  ["skill-injector.mjs", "skill-injector", { prompt: "hello there", session_id: "s-skill" }],
  ["subagent-stop.mjs", "subagent-stop", { session_id: "s-sstop", agent_id: "a1", agent_type: "oh-my-beads:worker" }],
  ["subagent-tracker.mjs", "subagent-tracker", {
    session_id: "s-track", agent_id: "a1", agent_type: "oh-my-beads:worker",
  }],
];

for (const [file, core, event] of SAMPLES) {
  test(`seam: ${core} handle() and ${file} give the same output (${JSON.stringify(event).slice(0, 40)}...)`, async () => {
    const direct = workspace();
    const viaShell = workspace();
    try {
      const { handle } = await import(pathToFileURL(join(coreDir, `${core}.mjs`)).href);
      const host = ccHost({
        env: shellEnv(direct),
        projectDir: direct.project,
        ...(core === "session-start" ? { runtime: { nodeVersion: process.versions.node } } : {}),
      });
      const out = serialize(await handle(event, host));
      const sh = runShell(file, JSON.stringify(event), viaShell);
      assert.equal(sh.status, 0, sh.stderr);
      assert.equal(sh.stderr, "");
      assert.equal(normalize(sh.stdout, viaShell), normalize(out, direct));
    } finally {
      direct.cleanup();
      viaShell.cleanup();
    }
  });
}

// --- 4. CC failure-path fixtures ---------------------------------------------

const BARE = (event) => `{"continue":true,"hookSpecificOutput":{"hookEventName":"${event}"}}`;
const WITH_CTX = (event) => `{"continue":true,"hookSpecificOutput":{"hookEventName":"${event}","additionalContext":`;
const ALLOW_STOP = '{"continue":true,"suppressOutput":true}';
const FIRST_RUN = '{"continue":true,"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":' +
  '"[FIRST RUN] Oh-My-Beads is installed but not configured. Run \'setup omb\' to complete installation.\\n' +
  'oh-my-beads <V> loaded.\\nModes: Mr.Beads (\'omb\') | Mr.Fast (\'mr.fast\') | Cancel: \'cancel omb\'"}}';

const INPUTS = {
  empty: "",
  text: "not json",
  truncated: '{"hook_event_name":',
  null: "null",
  array: "[]",
  object: "{}",
};

const exact = (stdout) => ({ stdout, status: 0 });
const prefix = (p) => ({ prefix: p, status: 0 });
const crash = { stdout: "", status: 1 };
const all = (want) => Object.fromEntries(Object.keys(INPUTS).map((k) => [k, want]));

const FAILURES = {
  "keyword-detector.mjs": all(exact(BARE("UserPromptSubmit"))),
  "persistent-mode.cjs": all(exact(ALLOW_STOP)),
  "post-tool-use-failure.mjs": {
    ...all(exact(BARE("PostToolUseFailure"))),
    null: crash,
    array: prefix(WITH_CTX("PostToolUseFailure")),
    object: prefix(WITH_CTX("PostToolUseFailure")),
  },
  "post-tool-verifier.mjs": { ...all(exact(BARE("PostToolUse"))), null: crash },
  "pre-compact.mjs": { ...all(exact("")), null: crash },
  "pre-tool-enforcer.mjs": { ...all(exact(BARE("PreToolUse"))), null: crash },
  "session-end.mjs": { ...all(exact("")), null: crash },
  "session-start.mjs": { ...all(exact(FIRST_RUN)), null: crash },
  "skill-injector.mjs": all(exact(BARE("UserPromptSubmit"))),
  "subagent-stop.mjs": { ...all(exact("")), null: crash },
  "subagent-tracker.mjs": {
    ...all(exact(BARE("SubagentStart"))),
    null: crash,
    array: prefix(WITH_CTX("SubagentStart")),
    object: prefix(WITH_CTX("SubagentStart")),
  },
};

test("failure fixtures: every shell has a pinned row for every bad input", () => {
  assert.deepEqual(Object.keys(FAILURES).sort(), SHELLS.map(([f]) => f).sort());
  for (const [file, rows] of Object.entries(FAILURES)) {
    assert.deepEqual(Object.keys(rows).sort(), Object.keys(INPUTS).sort(), file);
  }
});

for (const [file] of SHELLS) {
  test(`failure fixtures: ${file} on empty, text, truncated, null, [] and {} stdin`, () => {
    for (const [name, stdin] of Object.entries(INPUTS)) {
      const ws = workspace();
      try {
        const want = FAILURES[file][name];
        const got = runShell(file, stdin, ws);
        const stdout = normalize(got.stdout, ws);
        assert.equal(got.status, want.status, `${file} ${name}: exit ${got.status}: ${got.stderr.slice(0, 200)}`);
        if (want.status === 0) assert.equal(got.stderr, "", `${file} ${name}: stderr`);
        else assert.match(got.stderr, /TypeError: Cannot read properties of null/, `${file} ${name}: stderr`);
        if (want.prefix !== undefined) {
          assert.ok(stdout.startsWith(want.prefix), `${file} ${name}: ${stdout.slice(0, 200)}`);
        } else {
          assert.equal(stdout, want.stdout, `${file} ${name}`);
        }
      } finally {
        ws.cleanup();
      }
    }
  });
}

// --- 5. where the pi tests run -----------------------------------------------

test("discovery: npm test and npm run test:pi are the two commands, and test/ has no pi bridge", () => {
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  assert.equal(pkg.scripts.test, "node test/run-all.mjs");
  assert.equal(pkg.scripts["test:pi"], "node test/pi/run.mjs");
  assert.ok(!existsSync(join(repo, "test", "pi-suite.test.mjs")));
  const top = readdirSync(join(repo, "test"));
  assert.ok(!top.some((n) => /^pi[-.]/.test(n)), `unexpected pi bridge: ${top.join(",")}`);
});

test("discovery: test/run-all.mjs reads test/ non-recursively and never names test/pi", () => {
  const src = readFileSync(join(repo, "test", "run-all.mjs"), "utf8");
  assert.match(src, /readdirSync\(dir\)\.filter\(/);
  assert.ok(!/recursive/.test(src));
  assert.ok(!/test\/pi|\bpi\b/.test(src));
  const picked = readdirSync(join(repo, "test"))
    .filter((f) => f === "run-tests.mjs" || f.endsWith(".test.mjs"));
  assert.ok(picked.length > 0 && picked.every((f) => !f.startsWith("pi")));
});

/**
 * A scratch tree with its own copy of run.mjs, so a fixture file is never visible to another
 * concurrent pi run and the real test/pi/ tree is not touched. `files` maps a path under the
 * tree to its source.
 */
function runnerTree(files) {
  const root = mkdtempSync(join(tmpdir(), "omb-pi-runner-"));
  copyFileSync(join(here, "run.mjs"), join(root, "run.mjs"));
  for (const [rel, src] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), src);
  }
  const run = (arg) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const args = [join(root, "run.mjs"), ...(arg === undefined ? [] : [arg])];
    return spawnSync(process.execPath, args, { encoding: "utf8", env, timeout: 60_000 });
  };
  return { root, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const PASSING = (name) => `import test from "node:test";\ntest("${name}", () => {});\n`;
const FAILING = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("fails", () => assert.equal(1, 2));\n';

test("discovery: test/pi/run.mjs fails on an empty or a missing directory and runs nested files", () => {
  const t = runnerTree({ "ok/a/b/deep.test.mjs": PASSING("deep-nested-ran"), "bad/x/fail.test.mjs": FAILING });
  try {
    mkdirSync(join(t.root, "empty"));
    assert.equal(t.run("empty").status, 1, "empty directory");
    assert.equal(t.run("missing").status, 1, "missing directory");
    const ok = t.run("ok");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /deep-nested-ran/);
    assert.notEqual(t.run("bad").status, 0, "a failing nested file");
  } finally {
    t.cleanup();
  }
});

test("discovery: test/pi/run.mjs skips test/pi/live unless it is asked for, and a live-only tree is not green", () => {
  const t = runnerTree({
    "unit.test.mjs": PASSING("det-ran"),
    "sub/more.test.mjs": PASSING("det-nested-ran"),
    "live/real.test.mjs": PASSING("live-ran"),
    "live/deeper/real2.test.mjs": PASSING("live-deep-ran"),
  });
  const liveOnly = runnerTree({ "live/real.test.mjs": PASSING("live-ran") });
  try {
    const det = t.run();
    assert.equal(det.status, 0, det.stdout + det.stderr);
    assert.match(det.stdout, /det-ran/);
    assert.match(det.stdout, /det-nested-ran/);
    assert.ok(!/live-ran|live-deep-ran/.test(det.stdout), "the default run must not run live tests");

    for (const arg of ["live", "live/"]) {
      const live = t.run(arg);
      assert.equal(live.status, 0, live.stdout + live.stderr);
      assert.match(live.stdout, /live-ran/);
      assert.match(live.stdout, /live-deep-ran/);
      assert.ok(!/det-ran/.test(live.stdout), `"${arg}" must run only the live tests`);
    }

    const none = liveOnly.run();
    assert.equal(none.status, 1, "only live files under the default scope is an empty run");
    assert.equal(liveOnly.run("live").status, 0);
  } finally {
    t.cleanup();
    liveOnly.cleanup();
  }
});
