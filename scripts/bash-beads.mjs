/**
 * Find every `br` / `bd` (bead CLI) call in a Bash command and the subcommand it runs (RR-01).
 *
 * A small shell tokenizer, not a regex over the raw text: it removes quotes and escapes, splits at
 * `; & | ( ) { } \n` and backticks, skips env assignments and wrapper commands (`env`, `sudo`,
 * `npx`, ...), skips the CLI's global flags, and looks inside `sh -c "..."`, `eval`, `$(...)`,
 * `find -exec` and inline `python -c` style code. Used by the PreToolUse enforcer so a Peer cannot
 * close, create or assign beads through Bash.
 *
 * shortcut: a guard for an honest model, not a sandbox. A script file (`node x.js`), a variable
 * program name, or a direct edit of `.beads/*` is not seen. Upgrade only with a real OS sandbox.
 */

/** Subcommands that only read. Everything else is a write or unknown, so a Peer is denied (deny on doubt). */
export const BEAD_READ_SUBS = new Set([
  "list", "show", "ready", "blocked", "search", "stats", "status", "count", "graph", "version",
  "where", "info", "stale", "lint", "changelog", "capabilities", "robot-docs", "schema", "help",
]);

const BEAD_CLI_RE = /^(?:br|bd|beads|beads[-_]village(?:[-_]mcp)?)$/;
const GLOBAL_VALUE_FLAGS = new Set(["--db", "--actor", "--lock-timeout"]);
const WRAPPERS = new Set([
  "env", "command", "exec", "builtin", "nohup", "time", "nice", "ionice", "sudo", "doas", "timeout",
  "stdbuf", "xargs", "npx", "pnpx", "bunx", "setsid", "chrt", "unbuffer", "script", "watch", "then", "do", "else", "if", "while", "until", "!",
]);
const PKG_RUNNERS = new Map([["npm", ["exec", "x"]], ["pnpm", ["exec", "dlx"]], ["yarn", ["exec", "dlx"]], ["bun", ["x"]]]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "eval", "source", "."]);
const INTERPRETERS = new Set(["python", "python2", "python3", "node", "nodejs", "deno", "perl", "ruby", "php", "lua", "awk", "gawk"]);
const EXEC_FLAGS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

/** Split a command string into segments of tokens (quotes and escapes removed). */
export function tokenize(src) {
  const segs = [];
  let seg = [];
  let tok = "";
  let has = false;
  let i = 0;
  const pushTok = () => { if (has) { seg.push(tok); tok = ""; has = false; } };
  const pushSeg = () => { pushTok(); if (seg.length) { segs.push(seg); seg = []; } };
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      if (src[i + 1] === "\n") { i += 2; continue; }
      if (i + 1 < src.length) { tok += src[i + 1]; has = true; i += 2; continue; }
      i++; continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      const end = j < 0 ? src.length : j;
      tok += src.slice(i + 1, end); has = true; i = end + 1; continue;
    }
    if (c === '"') {
      i++; has = true;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < src.length) { tok += src[i + 1]; i += 2; continue; }
        tok += src[i++];
      }
      i++; continue;
    }
    if (c === " " || c === "\t") { pushTok(); i++; continue; }
    if (c === "\n" || c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "{" || c === "}" || c === "`") { pushSeg(); i++; continue; }
    tok += c; has = true; i++;
  }
  pushSeg();
  return segs;
}

const base = (t) => t.replace(/^.*\//, "").toLowerCase();

/** Pull `$(...)` and backtick bodies out of the raw text so quoted substitutions are parsed too. */
function substitutions(src) {
  const out = [];
  for (const m of src.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) out.push(m[1] ?? m[2]);
  return out;
}

/** After a bead CLI at toks[i]: the subcommand (first non-flag word), skipping global flags. */
function subcommandAfter(toks, i) {
  for (let k = i + 1; k < toks.length; k++) {
    const t = toks[k];
    if (t === "--") continue;
    if (t.startsWith("-")) {
      if (GLOBAL_VALUE_FLAGS.has(t)) k++;
      continue;
    }
    return { sub: t.toLowerCase(), rest: toks.slice(k + 1) };
  }
  return { sub: null, rest: [] };
}

/** Loose scan of inline interpreter code: `br`/`bd` followed (after flags and quotes) by a word. */
function looseScan(text, out, depth) {
  const re = /(?:^|[^\w./-])(?:[\w./-]*\/)?(br|bd)(?=[^\w-]|$)((?:[\s'",\[\]]+-{1,2}[\w-]+)*)[\s'",\[\]]+([A-Za-z][\w-]*)/g;
  for (const m of text.matchAll(re)) out.push({ cli: m[1], sub: m[3].toLowerCase(), rest: [], loose: true });
  if (depth < 4) for (const inner of substitutions(text)) looseScan(inner, out, depth + 1);
}

function scanSegment(toks, out, depth) {
  let wrapped = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (/^[A-Za-z_]\w*=/.test(t)) continue; // env assignment prefix
    const b = base(t);
    if (!wrapped && /[$*?[]/.test(t) && toks.slice(i + 1).some((x) => /^(?:close|done|create|add|assign|update|delete|reopen|q)$/i.test(x))) {
      // A program name we cannot resolve followed by a write verb: deny on doubt.
      out.push({ cli: t, sub: toks[i + 1]?.toLowerCase() ?? "unknown", rest: [], doubt: true });
      return;
    }
    if (BEAD_CLI_RE.test(b)) {
      const { sub, rest } = subcommandAfter(toks, i);
      out.push({ cli: b, sub, rest });
      return;
    }
    if (SHELLS.has(b) || INTERPRETERS.has(b)) {
      const code = toks.slice(i + 1).filter((x) => !(x.startsWith("-") && x.length < 12 && !/\s/.test(x)));
      for (const x of code) {
        if (SHELLS.has(b)) scan(x, out, depth + 1);
        else looseScan(x, out, depth + 1);
      }
      if (b === "eval") scan(toks.slice(i + 1).join(" "), out, depth + 1);
      return;
    }
    if (WRAPPERS.has(b)) { wrapped = true; continue; }
    const pk = PKG_RUNNERS.get(b);
    if (pk && toks[i + 1] && pk.includes(toks[i + 1])) { wrapped = true; i++; continue; }
    if (b === "find") {
      const k = toks.findIndex((x) => EXEC_FLAGS.has(x));
      if (k >= 0) scanSegment(toks.slice(k + 1), out, depth + 1);
      return;
    }
    if (wrapped || t.startsWith("-")) continue; // wrapper options and their values: keep looking
    return; // an ordinary program: not a bead CLI call
  }
}

function scan(src, out, depth) {
  if (depth > 5 || typeof src !== "string" || !src) return;
  for (const seg of tokenize(src)) scanSegment(seg, out, depth);
  for (const inner of substitutions(src)) scan(inner, out, depth + 1);
}

/** All bead CLI calls found in `command`: `[{ cli, sub, rest }]`. `sub` is null for `br` or `br --help`. */
export function beadCliCalls(command) {
  const out = [];
  try { scan(String(command || ""), out, 0); } catch { /* the caller denies or allows on its own rule */ }
  return out;
}
