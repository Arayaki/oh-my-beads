/**
 * Find every `br` / `bd` (bead CLI) call in a Bash command and the subcommand it runs (RR-01).
 *
 * A small shell tokenizer, not a regex over the raw text: it removes quotes and escapes, splits at
 * `; & | ( ) { } \n`, replaces `$(...)`, `${...}` and backtick words by `$?`, skips env assignments
 * and wrapper commands (`env`, `sudo`, `npx`, ...), skips the CLI's global flags, and looks inside
 * `sh -c "..."`, `eval`, `$(...)`, `find -exec`, inline `python -c` style code, and a script file
 * (64 KB or smaller) that a segment runs. Used by the PreToolUse enforcer so a Peer cannot close,
 * create or assign beads through an ordinary Bash command.
 *
 * shortcut: a blocklist for an honest model, not a sandbox. It does not see a program name built at
 * run time (`b'+'r`), a script file larger than 64 KB or written after the check, an alias or
 * function, a `cd` before a relative script path, a bead write by a tool other than `br`/`bd`
 * (direct `.beads/*` edits are caught separately in the enforcer), or a remote shell. Upgrade only
 * with a real OS sandbox.
 */

import { statSync, readFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";

/** Subcommands that only read. Everything else is a write or unknown, so a Peer is denied (deny on doubt). */
export const BEAD_READ_SUBS = new Set([
  "list", "show", "ready", "blocked", "search", "stats", "status", "count", "graph", "version",
  "where", "info", "stale", "lint", "changelog", "capabilities", "robot-docs", "schema", "help", "orphans",
]);
// RR2-09: read-only second words of command groups (`br dep tree b1`, `br comments b1`).
const READ_SECOND = new Set(["list", "tree", "cycles", "status", "show", "get"]);
const GROUPS = new Set(["dep", "label", "epic", "query", "history", "config"]);

/** True when a parsed call only reads beads. A loose (inline-code) call never gets the group/help allowances. */
export function isBeadRead(c) {
  if (c.sub === null || BEAD_READ_SUBS.has(c.sub)) return true;
  if (c.loose || c.doubt) return false;
  if (c.rest.some((x) => x === "-h" || x === "--help")) return true;
  const second = c.rest.find((x) => !x.startsWith("-"));
  if (c.sub === "comments") return second === undefined || !/^(?:add|delete|rm|remove|edit|update)$/i.test(second);
  return GROUPS.has(c.sub) && READ_SECOND.has(String(second).toLowerCase());
}

const BEAD_CLI_RE = /^(?:br|bd|beads|beads[-_]village(?:[-_]mcp)?)$/;
const GLOBAL_VALUE_FLAGS = new Set(["--db", "--actor", "--lock-timeout"]);
const WRAPPERS = new Set([
  "env", "command", "exec", "builtin", "nohup", "time", "nice", "ionice", "sudo", "doas", "timeout",
  "stdbuf", "xargs", "npx", "pnpx", "bunx", "setsid", "chrt", "unbuffer", "script", "watch",
]);
// RR2-02: shell keywords are skipped but do not make a following unknown program name look wrapped.
const KEYWORDS = new Set(["then", "do", "else", "elif", "if", "while", "until", "!"]);
const PKG_RUNNERS = new Map([["npm", ["exec", "x"]], ["pnpm", ["exec", "dlx"]], ["yarn", ["exec", "dlx"]], ["bun", ["x"]]]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "eval", "source", "."]);
const INTERPRETERS = new Set(["python", "python2", "python3", "node", "nodejs", "deno", "perl", "ruby", "php", "lua", "awk", "gawk"]);
const EXEC_FLAGS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
// RR2-04: programs that only print or read text; a `br close` word in their arguments is not a call.
const TEXT_CMDS = new Set(["echo", "printf", "cat", "grep", "egrep", "fgrep", "rg", "sed", "head", "tail", "less", "more", "git", "man", "wc", "sort", "diff", "ls", "cd", "stat", "file", "which", "type", "whereis"]);
const WRITE_VERB_RE = /^(?:close|done|create|add|assign|update|delete|reopen|q)$/i;
// RR2-05: a command that also writes a file (redirect, tee, heredoc, cp ...) and runs one gets a whole-text scan.
const WRITES_FILE_RE = /(?<![0-9&>])>|\btee\b|<<|\b(?:cp|mv|install|ln|dd|touch|chmod|sed\s+-[a-z]*i)\b/;
const MAX_DEPTH = 25;
const MAX_FILES = 8;
const MAX_FILE_BYTES = 64 * 1024;

// A heredoc whose command is not a shell or interpreter carries data (`cat > notes.md <<'EOF'`, a commit message).
const HEREDOC_CODE_RE = /\b(?:sh|bash|zsh|dash|ksh|ash|fish|eval|source|python[23]?|node|nodejs|deno|perl|ruby|php|lua|awk|gawk|xargs|env)\b|\|\s*\.\s*$/;

/** Remove the body and delimiter line of data heredocs, so words in a note or a message are not read as commands. */
function dropHeredocData(src) {
  if (!src.includes("<<")) return src;
  const lines = src.split("\n");
  // Index of every line that could end a heredoc, by its trimmed text: one pass, then a binary search per heredoc (no quadratic rescans).
  const ends = new Map();
  for (let j = 0; j < lines.length; j++) {
    const w = lines[j].trim();
    if (/^[A-Za-z_]\w*$/.test(w)) (ends.get(w) ?? ends.set(w, []).get(w)).push(j);
  }
  const nextEnd = (name, from, dash) => {
    const idx = ends.get(name);
    if (!idx) return -1;
    let lo = 0, hi = idx.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (idx[mid] < from) lo = mid + 1; else hi = mid; }
    for (; lo < idx.length; lo++) if (dash || lines[idx[lo]] === name) return idx[lo];
    return -1;
  };
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    if (!lines[i].includes("<<")) continue;
    const m = /<<(-?)\s*(['"]?)([A-Za-z_]\w*)\2/.exec(lines[i].replace(/<<</g, "   "));
    if (!m || HEREDOC_CODE_RE.test(lines[i])) continue;
    const j = nextEnd(m[3], i + 1, m[1] === "-");
    if (j >= 0) i = j; // only when the delimiter exists: an unterminated marker hides nothing
  }
  return out.join("\n");
}

/** Index of the `)` / `}` that closes the opener at `i` (or the end of `src`). */
function matchClose(src, i, open, close) {
  let d = 0;
  for (let k = i; k < src.length; k++) {
    if (src[k] === open) d++;
    else if (src[k] === close && --d === 0) return k;
  }
  return src.length;
}

/**
 * Split a command string into segments of tokens (quotes and escapes removed).
 * A `$(...)`, `${...}` or backtick word becomes the token text `$?` (an unknown program name), and its
 * body is pushed to `inners` so the caller scans it as a command of its own.
 */
export function tokenize(src, inners = []) {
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
    if (c === "$" && (src[i + 1] === "(" || src[i + 1] === "{")) {
      const open = src[i + 1];
      const end = matchClose(src, i + 1, open, open === "(" ? ")" : "}");
      inners.push(src.slice(i + 2, end));
      tok += "$?"; has = true; i = end + 1; continue;
    }
    if (c === "`") {
      let end = i + 1;
      while (end < src.length && src[end] !== "`") end += src[end] === "\\" ? 2 : 1;
      inners.push(src.slice(i + 1, Math.min(end, src.length)));
      tok += "$?"; has = true; i = end + 1; continue;
    }
    if (c === " " || c === "\t") { pushTok(); i++; continue; }
    if (c === "\n" || c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "{" || c === "}") { pushSeg(); i++; continue; }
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

/**
 * Loose scan of inline code or a whole command text: `br`/`bd` followed (after flags and quotes) by a word.
 * RR2-01: the flag is `-[\w-]+`, not `-{1,2}[\w-]+`; the two ways to match `--aa` made a failed match cost 2^n.
 */
function looseScan(text, out, depth) {
  const re = /(?:^|[^\w./-])(?:[\w./-]*\/)?(br|bd)(?=[^\w-]|$)((?:[\s'",\[\]]+-[\w-]+)*)[\s'",\[\]]+([A-Za-z][\w-]*)/g;
  for (const m of text.matchAll(re)) out.push({ cli: m[1], sub: m[3].toLowerCase(), rest: [], loose: true });
  if (depth < 4) for (const inner of substitutions(text)) looseScan(inner, out, depth + 1);
}

/** RR2-05: scan a script file a segment runs: a regular file of 64 KB or less, at most MAX_FILES per command. */
function scanFile(path, out, depth, ctx, shellSyntax = true) {
  ctx.runsFile = true;
  if (ctx.reads >= MAX_FILES || /[\s\n]/.test(path) || path.length > 4096) return;
  const abs = resolve(ctx.cwd, path.replace(/^~(?=\/|$)/, homedir()));
  if (ctx.files.has(abs)) return;
  ctx.files.add(abs);
  let text;
  try {
    const st = statSync(abs);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return;
    text = readFileSync(abs, "utf8");
  } catch { return; }
  ctx.reads++;
  // Source of an interpreter (node, python ...) is not shell syntax: parsing it as shell reads `beads_village ls` or `a*b update` as calls.
  if (shellSyntax) scan(text, out, depth + 1, ctx);
  looseScan(text, out, depth + 1);
}

function scanSegment(toks, out, depth, ctx) {
  // verbAfter[k]: some token at index >= k is a bead write verb (suffix scan, so the loop stays linear).
  const verbAfter = new Array(toks.length + 1).fill(false);
  for (let k = toks.length - 1; k >= 0; k--) verbAfter[k] = verbAfter[k + 1] || WRITE_VERB_RE.test(toks[k]);
  let wrapped = false;
  let head = null; // the ordinary program that heads this segment; after it only argument scanning remains
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (/^[A-Za-z_]\w*=/.test(t)) continue; // env assignment prefix
    if (head === null && KEYWORDS.has(t)) continue;
    // A `-c 'cmd'` style option of any other program carries a nested command line (`su -c '...'`, `script -qc '...'`).
    if (/\s/.test(t) && /^(?:-[A-Za-z]*c|--command|--cmd)$/.test(toks[i - 1] ?? "")) { scan(t, out, depth + 1, ctx); continue; }
    const b = base(t);
    if (t === "[" || t === "[[") return;
    if (head === null && /[$*?[]/.test(t) && verbAfter[i + 1]) {
      // RR2-02: a program name we cannot resolve (`$BR`, `$(which br)`, `${BR}`, `br*`) followed by a write verb:
      // deny on doubt, also after a wrapper or a shell keyword.
      out.push({ cli: t, sub: toks.slice(i + 1).find((x) => WRITE_VERB_RE.test(x)).toLowerCase(), rest: [], doubt: true });
      return;
    }
    if (BEAD_CLI_RE.test(b)) {
      const { sub, rest } = subcommandAfter(toks, i);
      out.push({ cli: b, sub, rest });
      return;
    }
    if (head !== null && b === ".") continue; // a lone `.` argument (`cp x .`) is not `source`
    if (SHELLS.has(b) || INTERPRETERS.has(b)) {
      const args = toks.slice(i + 1);
      const nonFlag = args.filter((x) => !(x.startsWith("-") && x.length < 12 && !/\s/.test(x)));
      const shell = SHELLS.has(b);
      for (const x of nonFlag) {
        if (shell) scan(x, out, depth + 1, ctx);
        else looseScan(x, out, depth + 1);
        // RR2-03: command text built by a substitution (`sh -c "$(echo br close b1)"`) is only visible whole.
        if (shell && /\$\(|`|<\(|\$\{/.test(x)) ctx.full = true;
      }
      if (b === "eval") scan(args.join(" "), out, depth + 1, ctx);
      const hasC = args.some((x) => /^-[A-Za-z]*c[A-Za-z]*$/.test(x));
      const files = nonFlag.filter((x) => !/^[<>]/.test(x) && !/\s/.test(x) && !/^\/dev\//.test(x));
      if (shell && b === "eval") {
        if (/\$|`/.test(args.join(" "))) ctx.full = true;
      } else if (shell && !hasC) {
        // RR2-03: a bare shell reads text from a pipe, here-string or process substitution: look at the whole command.
        if (!files.length || nonFlag.some((x) => /^\/dev\//.test(x))) ctx.full = true;
        for (const f of files.slice(0, 2)) scanFile(f, out, depth, ctx);
      } else if (!shell) {
        // RR2-05; `node --check f` only parses the file, it does not run it.
        if (!args.includes("--check")) for (const f of files.slice(0, 3)) scanFile(f, out, depth, ctx, false);
      }
      return;
    }
    if (head === null && WRAPPERS.has(b)) { wrapped = true; continue; }
    const pk = PKG_RUNNERS.get(b);
    if (head === null && pk && toks[i + 1] && pk.includes(toks[i + 1])) { wrapped = true; i++; continue; }
    if (head === null && b === "find") {
      const k = toks.findIndex((x) => EXEC_FLAGS.has(x));
      if (k >= 0) scanSegment(toks.slice(k + 1), out, depth + 1, ctx);
      return;
    }
    if (head === null) {
      if (wrapped || t.startsWith("-")) continue; // wrapper options and their values: keep looking
      // An ordinary program. A path (`./x.sh`, `/tmp/x`) is a script to read (RR2-05).
      if (TEXT_CMDS.has(b)) return;
      if (/\//.test(t)) scanFile(t, out, depth, ctx);
      head = b; // RR2-04: any other program may wrap a bead CLI in its arguments (`flock f br close`, `yarn br close`).
      continue;
    }
  }
}

function scan(src, out, depth, ctx) {
  if (typeof src !== "string" || !src) return;
  if (depth > MAX_DEPTH) { ctx.full = true; return; } // too deep to parse: fall back to the whole-text scan
  src = dropHeredocData(src);
  const inners = [];
  for (const seg of tokenize(src, inners)) scanSegment(seg, out, depth, ctx);
  for (const inner of inners) scan(inner, out, depth + 1, ctx);
  for (const inner of substitutions(src)) scan(inner, out, depth + 1, ctx);
}

/**
 * All bead CLI calls found in `command`: `[{ cli, sub, rest }]`. `sub` is null for `br` or `br --help`.
 * `opts.cwd` resolves relative script paths. Parser errors fall back to the loose whole-text scan.
 */
export function beadCliCalls(command, opts = {}) {
  const out = [];
  const text = String(command || "");
  const ctx = { cwd: opts.cwd || process.cwd(), files: new Set(), reads: 0, full: false, runsFile: false };
  try {
    scan(text, out, 0, ctx);
    if (ctx.full || (ctx.runsFile && WRITES_FILE_RE.test(text))) looseScan(text, out, 0);
  } catch {
    try { looseScan(text, out, 0); } catch { /* the caller denies or allows on its own rule */ }
  }
  return out;
}
