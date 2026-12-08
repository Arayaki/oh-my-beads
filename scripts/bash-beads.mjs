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
import { readOnlySet } from "./readonly-set.mjs";

/** Subcommands that only read. Everything else is a write or unknown, so a Peer is denied (deny on doubt). */
export const BEAD_READ_SUBS = readOnlySet([
  "list", "show", "ready", "blocked", "search", "stats", "status", "count", "graph", "version",
  "where", "info", "stale", "lint", "changelog", "capabilities", "robot-docs", "schema", "help", "orphans",
  "scheduler", // #21: ranks ready work, writes nothing
  "vcs-status", // PR3-05: reads the git index and the JSONL; checked with br 0.7.6: db and JSONL bytes unchanged
]);
// RR2-09: read-only second words of command groups (`br dep tree b1`, `br comments b1`).
const READ_SECOND = new Set(["list", "tree", "cycles", "status", "show", "get"]);
// PR3-05: `br gate list|show` only reads recorded gate results; `br gate report` writes and stays denied.
const GROUPS = new Set(["dep", "label", "epic", "query", "history", "config", "gate"]);
// #21: `br doctor` is read-only only without a repair flag and with no subcommand or a read one (`br doctor --help`:
// `undo`, `migrate-schema` and `unblock` write). `br coordination` reads only with `status` (`reclaim` writes).
const DOCTOR_READ = new Set(["capabilities", "robot-docs", "health", "ls", "explain", "help"]);
const DOCTOR_WRITE_FLAG_RE = /^--(?:repair|repair-indexes|fix|unsafe-auto-fix|allow-repeated-repair|only|skip)(?:=|$)/;

/**
 * True when the call only asks for help: a `-h` / `--help` that no option precedes. After an option the word is its value
 * (checked with br 0.7.6: `br close b1 --reason -h` closes b1 with the reason "-h"), so `br close b1 --reason --help` is not help.
 */
export function isHelpCall(c) {
  if (c.loose || c.doubt) return false;
  const k = c.rest.findIndex((x) => x === "-h" || x === "--help");
  return k >= 0 && c.rest.slice(0, k).every((x) => !x.startsWith("-"));
}

/** True when a parsed call only reads beads. A loose (inline-code) call never gets the group/help allowances. */
export function isBeadRead(c) {
  if (c.sub === null || BEAD_READ_SUBS.has(c.sub)) return true;
  if (c.loose || c.doubt) return false;
  if (isHelpCall(c)) return true;
  const { word: second, plain } = secondWord(c.rest);
  if (c.sub === "doctor") return !c.rest.some((x) => DOCTOR_WRITE_FLAG_RE.test(x)) && (second === undefined || DOCTOR_READ.has(String(second).toLowerCase()));
  if (c.sub === "coordination") return String(second).toLowerCase() === "status";
  if (c.sub === "comments") return second === undefined || !/^(?:add|delete|rm|remove|edit|update)$/i.test(second);
  // A group read needs the read word to follow the group directly (only global flags and their values may sit between):
  // `br gate --actor list report ...` has the value `list` and the sub-subcommand `report` (a write).
  return GROUPS.has(c.sub) && plain && READ_SECOND.has(String(second).toLowerCase());
}

const BOOL_FLAGS = new Set(["--json", "-q", "--quiet", "--no-color", "-v", "-vv", "--verbose", "--no-daemon", "--no-auto-flush", "--no-auto-import", "--allow-stale", "--no-db"]);

/**
 * The first word of `rest` that is not a flag, skipping the value of `--db`, `--actor`, `--lock-timeout` (separate word).
 * `plain` is true when every flag before it is a known no-value flag or one of those three with a value, so no unknown option can hold the word as its value.
 */
function secondWord(rest) {
  let plain = true;
  for (let k = 0; k < rest.length; k++) {
    const t = rest[k];
    if (!t.startsWith("-")) return { word: t, plain };
    if (GLOBAL_VALUE_FLAGS.has(t)) { k++; continue; }
    if (!BOOL_FLAGS.has(t) && !/^--(?:db|actor|lock-timeout)=/.test(t)) plain = false;
  }
  return { word: undefined, plain };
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
// #21: also the write forms of `br doctor` / `br coordination` / `br sync`, so `$(which br) doctor --repair` is a doubt too.
const WRITE_VERB_RE = /^(?:close|done|create|add|assign|update|delete|reopen|q|sync|undo|reclaim|migrate-schema|unblock|--repair)$/i;
// RR2-05: a command that also writes a file (redirect, tee, heredoc, cp ...) and runs one gets a whole-text scan.
const WRITES_FILE_RE = /(?<![0-9&>])>|\btee\b|<<|\b(?:cp|mv|install|ln|dd|touch|chmod|sed\s+-[a-z]*i)\b/;
const MAX_DEPTH = 25;
const MAX_FILES = 8;
const MAX_FILE_BYTES = 64 * 1024;

// A heredoc whose command is not a shell or interpreter carries data (`cat > notes.md <<'EOF'`, a commit message).
// #18: `at`, `batch`, `tmux`, `screen`, `ssh`, `su` and `parallel` also run their text as a command.
const HEREDOC_CODE_RE = /\b(?:sh|bash|zsh|dash|ksh|ash|fish|eval|source|python[23]?|node|nodejs|deno|perl|ruby|php|lua|awk|gawk|xargs|env|at|batch|tmux|screen|ssh|su|parallel|crontab)\b|\|\s*\.\s*$/;
const SHELL_HEREDOC_RE = /\b(?:sh|bash|zsh|dash|ksh|ash|fish|eval|source|xargs|env|at|batch|tmux|screen|ssh|su|parallel|crontab)\b|\|\s*\.\s*$/;
const INTERP_HEREDOC_RE = /\b(?:python[23]?|node|nodejs|deno|perl|ruby|php|lua|awk|gawk)\b/;

/** Remove data heredocs and extract non-shell interpreter heredocs (python3/node/ruby...) so they are not tokenized as shell syntax. */
function splitHeredocs(src, interpBodies, { keepData = false } = {}) {
  if (!src.includes("<<")) return src;
  const lines = src.split("\n");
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
    if (!m || SHELL_HEREDOC_RE.test(lines[i])) continue;
    const isInterp = INTERP_HEREDOC_RE.test(lines[i]);
    if (keepData && !isInterp) continue;
    const j = nextEnd(m[3], i + 1, m[1] === "-");
    if (j >= 0) {
      if (isInterp) {
        interpBodies.push({ body: lines.slice(i + 1, j).join("\n"), unquoted: !m[2] });
      }
      i = j;
    }
  }
  return out.join("\n");
}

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

/** Index of the `)` / `}` that closes the opener at `i` (or the end of `src`), respecting quotes and nested `$(...)`. */
function matchClose(src, i, open, close) {
  const stack = [close];
  for (let k = i + 1; k < src.length; k++) {
    const c = src[k];
    const top = stack[stack.length - 1];
    if (top === '"') {
      if (c === "\\") { k++; continue; }
      if (c === '"') { stack.pop(); continue; }
      if (c === "$" && src[k + 1] === "(") { stack.push(")"); k++; continue; }
      if (c === "$" && src[k + 1] === "{") { stack.push("}"); k++; continue; }
      continue;
    }
    if (c === "\\") { k++; continue; }
    if (c === "'") {
      const e = src.indexOf("'", k + 1);
      if (e < 0) return src.length;
      k = e; continue;
    }
    if (c === '"') { stack.push('"'); continue; }
    if (c === "(") { stack.push(")"); continue; }
    if (c === "{" && open === "{") { stack.push("}"); continue; }
    if (c === top) {
      stack.pop();
      if (stack.length === 0) return k;
    }
  }
  return src.length;
}

const ANSI_C_SIMPLE = { n: "\n", t: "\t", v: "\v", f: "\f", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", "\\": "\\", "'": "'", '"': '"', "?": "?" };

/**
 * P2-1 (F1): decode the body of a bash `$'...'` word that starts at `src[i]` (the first char after the opening quote).
 * Escapes: `\n \t \v \f \r \a \b \e \\ \' \" \? \xHH \nnn (octal) \uHHHH \UHHHHHHHH \cX`. Anything else keeps its backslash.
 * Like bash, a NUL ends the string. One pass, linear. Returns `{ text, end }`, `end` = index after the closing quote (or the end of `src`).
 */
function decodeAnsiC(src, i) {
  let out = "";
  let cut = false;
  while (i < src.length && src[i] !== "'") {
    if (src[i] !== "\\" || i + 1 >= src.length) {
      // a run of plain characters up to the next backslash or quote, in one slice
      let e = i + 1;
      while (e < src.length && src[e] !== "\\" && src[e] !== "'") e++;
      if (!cut) out += src.slice(i, e);
      i = e; continue;
    }
    const n = src[i + 1];
    let add = null;
    let used = 2;
    if (ANSI_C_SIMPLE[n] !== undefined) add = ANSI_C_SIMPLE[n];
    else if (n === "x" || n === "u" || n === "U") {
      const max = n === "x" ? 2 : n === "u" ? 4 : 8;
      let h = "";
      while (h.length < max && /[0-9a-fA-F]/.test(src[i + 2 + h.length] ?? "")) h += src[i + 2 + h.length];
      if (h) { add = String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)); used = 2 + h.length; } else add = "\\" + n;
    } else if (/[0-7]/.test(n)) {
      let o = n;
      while (o.length < 3 && /[0-7]/.test(src[i + 1 + o.length] ?? "")) o += src[i + 1 + o.length];
      add = String.fromCharCode(parseInt(o, 8) & 255); used = 1 + o.length;
    } else if (n === "c" && i + 2 < src.length) { add = String.fromCharCode(src.charCodeAt(i + 2) & 31); used = 3; }
    else add = "\\" + n;
    if (add === "\0") cut = true;
    if (!cut) out += add;
    i += used;
  }
  return { text: out, end: Math.min(i + 1, src.length) };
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
    if (c === "$" && src[i + 1] === "'") {
      // P2-1: `$'...'` is ANSI-C quoting: the shell decodes `\n`, `\x0b` ... before the program sees the word.
      const d = decodeAnsiC(src, i + 2);
      tok += d.text; has = true; i = d.end; continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      const end = j < 0 ? src.length : j;
      tok += src.slice(i + 1, end); has = true; i = end + 1; continue;
    }
    if (c === '"') {
      i++; has = true;
      while (i < src.length && src[i] !== '"') {
        // In double quotes a backslash only escapes $ ` " \ and newline; `"br\_close"` keeps the backslash (env -S reads `\_`).
        if (src[i] === "\\" && i + 1 < src.length) {
          const n = src[i + 1];
          if (n === "$" || n === "`" || n === '"' || n === "\\" || n === "\n") tok += n; else tok += "\\" + n;
          i += 2; continue;
        }
        if (src[i] === "$" && src[i + 1] === "(") {
          const end = matchClose(src, i + 1, "(", ")");
          inners.push(src.slice(i + 2, end));
          tok += src.slice(i, Math.min(end + 1, src.length));
          i = end + 1; continue;
        }
        if (src[i] === "`") {
          let end = i + 1;
          while (end < src.length && src[end] !== "`") end += src[end] === "\\" ? 2 : 1;
          inners.push(src.slice(i + 1, Math.min(end, src.length)));
          tok += src.slice(i, Math.min(end + 1, src.length));
          i = end + 1; continue;
        }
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
    // P2-3 (R5): `bash<f`, `at now<>f`, `crontab<f` are `bash <f` ...: break the word before an unquoted `<` that is not `<<` or `<(` (a digit run stays: `0<f`).
    if (c === "<" && src[i + 1] === "<" && src[i + 2] === "<") { pushTok(); seg.push("<<<"); i += 3; continue; } // `sh<<<'br close b1'` is `sh <<< 'br close b1'`
    if (c === "<" && has && tok !== "<" && src[i + 1] !== "(" && src[i + 1] !== "<" && !/^\d+$/.test(tok)) pushTok();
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
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") { i++; continue; }
    if (c === "$" && src[i + 1] === "(") {
      const end = matchClose(src, i + 1, "(", ")");
      out.push(src.slice(i + 2, end));
      i = end;
      continue;
    }
    if (c === "`") {
      let end = i + 1;
      while (end < src.length && src[end] !== "`") end += src[end] === "\\" ? 2 : 1;
      out.push(src.slice(i + 1, Math.min(end, src.length)));
      i = end;
    }
  }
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
const CODE_NON_SUBS = new Set([
  "else", "elif", "if", "in", "is", "not", "and", "or", "for", "while", "as", "with", "from",
  "then", "do", "of", "to", "by", "end", "elsif", "unless", "until", "when", "return", "pass", "break", "continue",
]);

function looseScan(text, out, depth, opts = {}) {
  const re = /(?:^|[^\w./-])(?:[\w./-]*\/)?(br|bd)(?=[^\w-]|$)((?:[\s'",\[\]]+-[\w-]+)*)[\s'",\[\]]+([A-Za-z][\w-]*)/g;
  for (const m of text.matchAll(re)) {
    const sub = m[3].toLowerCase();
    if (opts.isCode && !m[2] && !/['",\[\]]/.test(m[0]) && CODE_NON_SUBS.has(sub)) continue;
    out.push({ cli: m[1], sub, rest: [], loose: true });
  }
  if (depth < 4) for (const inner of substitutions(text)) looseScan(inner, out, depth + 1, opts);
}

/** RR2-05: scan a script file a segment runs: a regular file of 64 KB or less, at most MAX_FILES per command. */
function scanFile(path, out, depth, ctx, shellSyntax = true) {
  ctx.runsFile = true;
  if (ctx.reads >= MAX_FILES || /[\s\n]/.test(path) || path.length > 4096) return;
  const abs = resolve(ctx.cwd, path.replace(/^~(?=\/|$)/, ctx.home));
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
  looseScan(text, out, depth + 1, { isCode: !shellSyntax });
}

// #18: programs that hand a quoted argument to a shell (`npm test -- --grep 'br close'` only passes text, so it is not here).
const STDIN_RUNNERS = new Set(["at", "batch", "crontab", "parallel"]);
const STRING_RUNNERS = new Set(["tmux", "screen", "ssh", "mosh", "at", "batch", "su", "sg", "runuser", "parallel", "watch", "script", "flock", "systemd-run", "dtach", "abduco", "crontab"]);

// Lane F: programs that start work OUTSIDE the OS fence (a service manager, a container runtime, a scheduler, a remote or
// already running multiplexer, the user's D-Bus: `busctl --user call org.freedesktop.systemd1 ... StartTransientUnit`). With `enforce.fence: "on"` a Peer may not run them: the fence only covers processes the
// Peer's own shell starts. Read by the enforcer through `fenceEscapeLaunchers`, only when the fence is on.
export const FENCE_LAUNCHERS = readOnlySet(["systemd-run", "systemctl", "machinectl", "docker", "podman", "nerdctl", "ctr", "runc", "lxc", "nsenter",
  "ssh", "mosh", "at", "batch", "crontab", "tmux", "screen", "dtach", "abduco", "busctl", "gdbus", "dbus-send"]);

/**
 * PR3V-01/02: the command line `env -S` builds, read the way GNU env parses its options. Options stop at the first
 * word that is not an option (a `NAME=VAL` word too), so `env FOO=1 -S 'x'` is not an -S for env. -S takes its value
 * attached (`-Sbr`) or as the next word, and `--split-string` is also matched by any prefix (`--s`, `--split`, `--s=...`).
 * The value is split by env and the words after it are appended, so `br` and `close` can sit in different tokens.
 * Returns `{ line, end }` (the command line text and the last token index it used) or `{ line: null, end }`.
 */
function envSplitLine(toks, i) {
  let j = i + 1;
  while (j < toks.length) {
    const x = toks[j];
    if (x === "--" || x === "-" || x[0] !== "-") break;
    let value = null;
    let end = j;
    if (x.startsWith("--")) {
      const eq = x.indexOf("=");
      const name = x.slice(2, eq < 0 ? undefined : eq);
      if (name && "split-string".startsWith(name)) {
        if (eq < 0) { value = toks[j + 1] ?? ""; end = j + 1; } else value = x.slice(eq + 1);
      } else if (eq < 0 && name && ["argv0", "unset", "chdir"].some((o) => o.startsWith(name))) j++;
    } else {
      for (let k = 1; k < x.length; k++) {
        const c = x[k];
        if (c === "S") {
          if (k + 1 < x.length) value = x.slice(k + 1); else { value = toks[j + 1] ?? ""; end = j + 1; }
          break;
        }
        if (c === "u" || c === "C" || c === "a") { if (k === x.length - 1) j++; break; }
      }
    }
    if (value !== null) {
      // env's own escapes: `\_` is a blank, `\c` ends the string.
      let v = "";
      for (let k = 0; k < value.length; k++) {
        if (value[k] !== "\\" || k + 1 >= value.length) { v += value[k]; continue; }
        const n = value[++k];
        if (n === "c") break;
        v += n === "_" ? " " : "\\" + n;
      }
      // F1: env splits on any whitespace, so a real LF, VT, FF or CR in the value is a blank too (after the `\_` step).
      v = v.replace(/[\n\v\f\r]/g, " ");
      const rest = toks.slice(end + 1).map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, "'\\''")}'`));
      return { line: [v, ...rest].join(" "), end };
    }
    j++;
  }
  return { line: null, end: j - 1 };
}

/**
 * PR3V-06: split a segment's tokens after `from` into the words and the file of a stdin redirect (`< f`, `<f`, `0<f`).
 * `<<` (heredoc), `<<<` (here-string), `<(` and `<&` are not a file. The last file wins, as in the shell.
 */
function stdinSplit(toks, from) {
  const args = [];
  let file = null;
  for (let k = from; k < toks.length; k++) {
    const m = /^\d*<(?:>|(?![<(&]))(.*)$/s.exec(toks[k]); // `<>f` opens f read/write as stdin (P2-2)
    if (!m) { args.push(toks[k]); continue; }
    let f = m[1] || toks[++k];
    if (f !== undefined) {
      const gt = f.indexOf(">"); // G4 N4: `bash<evil.sh>/dev/null` is the file `evil.sh` and a redirect of stdout
      if (gt >= 0) f = f.slice(0, gt);
      if (f !== "") file = f;
    }
  }
  return { args, file };
}

// ---------------------------------------------------------------------------------------------
// G4: git config, one structural rule per class (a Peer cannot be made to run a bead write through git).
//
// git runs a command for a long list of config keys (`alias.*` with `!`, `core.pager`, `core.editor`, `core.sshCommand`, `core.fsmonitor`,
// `credential.helper`, `diff.external`, `core.hooksPath`, `*.textconv`, `filter.*.clean` ...) and reads config from `-c`, `git config`,
// `--config-env`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_KEY_<n>`, `include.path`, `GIT_CONFIG_GLOBAL|SYSTEM`, `HOME`, `XDG_CONFIG_HOME`, and runs
// `GIT_PAGER`, `GIT_EDITOR`, `GIT_SSH_COMMAND` ... directly. Naming one spelling at a time never ends (R4 and R5 each found six more), so the rule is
// the inverse: every key set for git is a doubt (deny) unless it is on a short allowlist, with three narrow exceptions:
//   - `alias.<name>` with a plain value (a value that starts with `!` is a command line: it is scanned, and `aliasUnsafe` decides);
//   - the keys that name a program (`core.pager`, `core.editor`, `core.askpass`, `sequence.editor`, `credential.helper`) and the env words that
//     do the same (`GIT_PAGER`, `EDITOR` ...) when the value is one bare program name that is not a runner (`less`, `vim`, `store`, `cat`);
//   - `/dev/null` or an empty value for the files git reads (`GIT_CONFIG_GLOBAL=/dev/null`).
// shortcut: a blocklist for an honest model. Closed by boundary, not here: `GIT_DIR`, `git -C`, `--git-dir`, a `.git/config` or `~/.gitconfig` written
// by a file tool or by a program the Peer runs, `PATH`, `GIT_EXEC_PATH`, and a program the Peer writes and then runs. Only an OS sandbox closes those.
// ---------------------------------------------------------------------------------------------

// P2-3: git reads a config file named by `include.path`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `HOME` or `XDG_CONFIG_HOME`, and an alias in it
// runs as a shell command. A Peer can write such a file with a file tool, so naming one is a doubt (deny); `/dev/null` is not.
const GIT_INCLUDE_KEY_RE = /^(?:-c)?include(?:if\..*)?\.path(?:=|$)/i;
const GIT_CONFIG_HINT_RE = /nclude|onfig/i;
const ENV_SETTERS = new Set(["export", "declare", "typeset", "readonly", "local"]);
// The allowlist: keys that only hold a name, a colour or a yes/no choice. A key is added here only when no value of it can name a program or a file.
const CFG_KEY_OK_RE = /^(?:user\.(?:name|email)|color\..+|core\.(?:quotepath|autocrlf|safecrlf|filemode|ignorecase)|advice\..+|init\.defaultbranch|pull\.rebase|pull\.ff|merge\.ff|merge\.conflictstyle|push\.default|push\.autosetupremote|fetch\.prune|rebase\.autostash|rerere\.enabled|commit\.gpgsign|diff\.renames|diff\.algorithm|protocol\.version|core\.abbrev|status\.short|log\.date)$/i;
const CFG_INERT_KEY_RE = /^(?:core\.(?:pager|editor|askpass)|sequence\.editor|credential\.helper)$/i;
const CFG_PAIR_RE = /^[A-Za-z][\w-]*\.[^=]+=/; // `section.key=value` (a `-c` word of another git command, `--format=%h`, is not one)
const BARE_WORD_RE = /^(?:[A-Za-z][\w+-]*|:)$/;
// An env word git (or a program it starts) reads. First letters G H X P E V S only, so a word costs one compare.
const ENV_WATCH_RE = /^(?:GIT_(?:CONFIG_(?:GLOBAL|SYSTEM|PARAMETERS|KEY_\d+)|PAGER|EDITOR|SEQUENCE_EDITOR|ASKPASS|SSH|SSH_COMMAND|EXTERNAL_DIFF|PROXY_COMMAND)|HOME|XDG_CONFIG_HOME|PAGER|EDITOR|VISUAL|SSH_ASKPASS)=/;
const CFG_VALUE_OPTS = new Set(["-f", "--file", "--blob", "--type", "--default", "--comment", "--url"]); // `git config` options that take the next word
const CFG_READ_OPT_RE = /^(?:-l|-e|--(?:get|list|unset|remove-section|rename-section|edit|help))/;
const GIT_GLOBAL_VALUE_OPTS = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source"]);
const NOT_A_KEY_FLAG = new Set(["-m", "--message", "--grep", "-S", "-G", "-e", "--author", "-F", "--format", "--pretty"]);

const NO_ALIAS = Object.freeze({ cmds: Object.freeze([]), doubt: false });

/** A word that can sit before the command of a segment: an assignment, an option, an `export`-like word or a wrapper. Cheap tests first. */
function isLeadWord(t) {
  return /^[A-Za-z_]\w*=/.test(t) || t.charCodeAt(0) === 45 || ENV_SETTERS.has(t) || WRAPPERS.has(base(t));
}

/**
 * P2-1 (R5): git runs `sh -c '<alias> "$@"'`, so the arguments after the alias name are appended to the alias command. An alias that is only a
 * program that runs its arguments (`!br`, `!sh -c`, `!env`, `!exec`, `!xargs`, `!node`) then runs whatever follows `git x`.
 */
const isRunnerWord = (b) => BEAD_CLI_RE.test(b) || SHELLS.has(b) || INTERPRETERS.has(b) || WRAPPERS.has(b) || PKG_RUNNERS.has(b) || STRING_RUNNERS.has(b) || b === "find";
/** One bare program name that is not a runner (`less`, `vim`, `cat`, `store`) or an empty value: it cannot take a command line from git. */
const inertWord = (v) => v === "" || (BARE_WORD_RE.test(v) && !isRunnerWord(base(v)));
/** Safe display-only pager invocations (`less -R`, `less -FRX`, `cat -n`). Never allows `+cmd`, `-o`, metacharacters or positional args. */
const SAFE_PAGER_RE = /^(?:less(?:\s+(?:-[RFXSiIMmNnQqrseEcCgGwW~]+|--(?:RAW-CONTROL-CHARS|raw-control-chars|quit-if-one-screen|no-init|chop-long-lines|ignore-case|no-lessopen)))*|more(?:\s+-[dflpcsu]+)*|cat(?:\s+-[AbeEnstTuv]+)*)$/;
const GIT_NON_CONFIG_SUBS = new Set([
  "grep", "log", "diff", "show", "blame", "status", "add", "commit", "checkout", "switch", "restore",
  "branch", "tag", "stash", "fetch", "pull", "push", "merge", "rebase", "cherry-pick", "revert",
  "reset", "rev-parse", "rev-list", "ls-files", "ls-tree", "cat-file", "describe", "shortlog",
  "reflog", "clean", "rm", "mv", "apply", "am", "format-patch", "remote", "clone", "init", "help",
]);

/**
 * G4 (N1, N2): can the words git appends to this alias (`"$@"`) reach a program that runs them? Deny on doubt: only a known read command is safe, so a
 * runner name nobody listed (`fakeroot`, `strace`), a `br` flag with a value (`--db /tmp/x`), `"$@"` or `$1` all deny by the same rule, not one by one.
 * Safe: the head of the last command is a text/read program (`echo`, `gitk`, `git` ...), `br <read verb>`, or a shell or interpreter that runs a script
 * file or `-c` text (scanned elsewhere). The text itself is scanned by the caller for a bead write.
 */
const SAFE_ALIAS_HEADS = new Set(["echo", "printf", "cat", "ls", "pwd", "true", "false", ":", "date", "whoami", "id", "uname", "hostname", "head", "tail", "wc", "sort", "grep", "egrep", "fgrep", "rg", "diff", "less", "more",
  "gitk", "tig", "git", "man", "which", "type", "stat", "file", "basename", "dirname", "tree", "code", "open", "xdg-open"]);
function aliasUnsafe(cmd) {
  if (/\$(?:[@*1-9]|\{[@*1-9])/.test(cmd)) return true; // the appended arguments are used as a command
  // Fast path for the plain `word [-flag ...]` alias (most of them): no tokenizing.
  const plain = /^\s*([\w./+-]+)((?:\s+-[\w-]*)*)\s*$/.exec(cmd);
  if (plain) return !SAFE_ALIAS_HEADS.has(base(plain[1]));
  const segs = tokenize(cmd);
  const last = segs[segs.length - 1];
  if (!last) return false;
  let i = 0;
  while (i < last.length && (/^[A-Za-z_]\w*=/.test(last[i]) || KEYWORDS.has(last[i]))) i++;
  if (i >= last.length) return false;
  const b = base(last[i]);
  if (SAFE_ALIAS_HEADS.has(b)) return false;
  if (BEAD_CLI_RE.test(b)) {
    const { sub } = subcommandAfter(last, i);
    return !(sub !== null && BEAD_READ_SUBS.has(sub));
  }
  if (SHELLS.has(b) || INTERPRETERS.has(b)) {
    for (let k = i + 1; k < last.length; k++) if (last[k].charCodeAt(0) !== 45 && !/^[A-Za-z_]\w*=/.test(last[k])) return false; // a script file or `-c` text comes first
    return true;
  }
  return true;
}

/** G4: is setting `key` (to `value`, or to an unknown value when `undefined`) a doubt? `alias.<name>` values that start with `!` are read as commands by the caller. */
// P3-1: the git key (or env word) that made the last doubt lives on the per-call `ctx` (`ctx.badKey`), so a deny reason can name it and no call sees another call's key.
function cfgBad(ctx, key, value) {
  if (CFG_KEY_OK_RE.test(key)) return false;
  if (/^alias\./i.test(key)) return value !== undefined && value.charCodeAt(0) === 45; // an alias that starts with an option can carry `-c core.pager=..`
  if (value !== undefined && CFG_INERT_KEY_RE.test(key) && (inertWord(value) || (/^core\.pager$/i.test(key) && SAFE_PAGER_RE.test(value.trim())))) return false;
  ctx.badKey ??= key.length > 60 ? `${key.slice(0, 60)}...` : key;
  return true;
}

// One entry of GIT_CONFIG_PARAMETERS: `'key'='value'` or the old `'key=value'` (git quotes a `'` inside as `'\''`). Sticky, so each entry is read once.
const PARAM_ENTRY_RE = /\s*'([^'=]*)(?:'(?:='((?:[^']|'\\'')*)')?|=((?:[^']|'\\'')*)')/y;
/** G4 (N3): read GIT_CONFIG_PARAMETERS entry by entry (no key length bound). Alias commands go to `cmds`; returns true for a key that is a doubt, or for text that does not parse. */
function gitParams(ctx, v, cmds) {
  let pos = 0;
  let n = 0;
  let bad = false;
  while (pos < v.length) {
    PARAM_ENTRY_RE.lastIndex = pos;
    const m = PARAM_ENTRY_RE.exec(v);
    if (!m) return bad || /\S/.test(v.slice(pos));
    pos = PARAM_ENTRY_RE.lastIndex;
    if (++n > 256) return true; // shortcut: more than 256 entries is not a hand-set environment; deny on doubt
    const val = (m[2] ?? m[3])?.replace(/'\\''/g, "'");
    if (val !== undefined && val.charCodeAt(0) === 33 && /^alias\./i.test(m[1])) cmds.push(val.slice(1));
    else if (cfgBad(ctx, m[1], val)) bad = true;
  }
  return bad;
}

/** G4: is this `NAME=value` env word one that makes git read a file or run a program? */
function envWordBad(ctx, t, cmds) {
  const eq = t.indexOf("=");
  const name = t.slice(0, eq);
  const v = t.slice(eq + 1);
  if (name === "GIT_CONFIG_PARAMETERS") return gitParams(ctx, v, cmds);
  if (name.startsWith("GIT_CONFIG_KEY_")) return cfgBad(ctx, v, undefined);
  if (name === "GIT_CONFIG_GLOBAL" || name === "GIT_CONFIG_SYSTEM" || name === "HOME" || name === "XDG_CONFIG_HOME") {
    if (v === "" || v === "/dev/null") return false;
    ctx.badKey ??= name;
    return true;
  }
  if (inertWord(v) || ((name === "PAGER" || name === "GIT_PAGER") && SAFE_PAGER_RE.test(v.trim()))) return false;
  ctx.badKey ??= name;
  return true;
}

/** Index of the git subcommand: the first word after git's global options (`-c k=v`, `-C dir`, `--git-dir=..`, `--no-pager`), or -1. */
function gitSubcommand(toks, g) {
  for (let k = g + 1; k < toks.length; k++) {
    const t = toks[k];
    if (t.charCodeAt(0) !== 45) return k;
    if (GIT_GLOBAL_VALUE_OPTS.has(t)) k++;
  }
  return -1;
}

/** `git config` words after the subcommand: `{ key, value }` when it writes (two words, `--add`, `--replace-all`, `set`) and no read action is there, else null. */
function configWrite(toks, from) {
  let write = false;
  let read = false;
  let key;
  let value;
  let n = 0;
  let dashes = false; // after `--` every word is a key or a value, also one that starts with `-`
  for (let k = from; k < toks.length; k++) {
    const t = toks[k];
    if (t === "--" && !dashes) { dashes = true; continue; }
    if (!dashes && t.charCodeAt(0) === 45) {
      if (CFG_VALUE_OPTS.has(t)) k++;
      else if (t === "--add" || t === "--replace-all") write = true;
      else if (CFG_READ_OPT_RE.test(t)) read = true;
      continue;
    }
    if (n === 0 && (t === "set" || t === "get" || t === "list" || t === "unset" || t === "edit")) { if (t === "set") write = true; else read = true; continue; }
    if (n === 0) key = t; else if (n === 1) value = t;
    n++;
  }
  return !read && key !== undefined && (write || n >= 2) ? { key, value } : null;
}

/**
 * PR3-04, G4: the shell command lines a segment gives to git as an alias (`cmds`), and whether anything else in the segment makes git run a program
 * or read a config file we cannot see (`doubt`). Routes: `git -c alias.x='!br close b1' x`, `git config [--global] alias.x '!br close b1'`,
 * `GIT_CONFIG_PARAMETERS="'alias.x'='!..'" git x`, `GIT_CONFIG_VALUE_0='!..'`, `FOO='!..' git --config-env=alias.x=FOO x`; and every key rule above
 * (`-c`, `git config` writes, `--config-env`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_KEY_<n>`, `include.path`, the env words). One pass over the words, linear.
 * An env word counts when it sits in the command prefix: after assignments, `export`, wrappers, and (once a wrapper was seen) the wrapper's options (N5).
 * `ctx.envDoubt` is set when such an env word is in a segment that only assigns, or that runs a shell (the value outlives the segment or reaches a
 * nested `git`); `ctx.sawGit` when a segment has `git`; `beadCliCalls` denies when both happened (`export HOME=/tmp/x; git x`). An env word on a plain
 * command (`HOME=/tmp/x npm test && git status`) is no doubt (N7).
 * shortcut: see the block comment above (`GIT_DIR`, `-C`, `.git/config`, `PATH`, `GIT_EXEC_PATH` are closed by boundary).
 */
function gitAliasCommands(toks, ctx) {
  let git = false;
  let gitIdx = -1;
  let cfgEnv = false;
  let doubtGit = false; // needs git in the segment
  let badEnv = false;
  let keyIdx = -1; // a bare `include.path` word: index of the key word
  let readAtKey = false; // a read action (`--get`, `-l`, `--unset`) came before the key
  let writeOpt = false; // `--add`, `--replace-all`, `--comment`, `set`: a write whatever else is there
  let leadOk = true; // every word before `leadIdx` is an assignment, option, wrapper, wrapper option or `export`-like word; advanced only when asked, so the walk is linear
  let afterWrap = false;
  let leadIdx = 0;
  let bang = null;
  let pairs = null; // `-c key=value` words
  let cmds = null;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    const c0 = t.charCodeAt(0);
    if (t.indexOf("!") >= 0) (bang ??= []).push(k);
    if ((c0 === 71 || c0 === 72 || c0 === 88 || c0 === 80 || c0 === 69 || c0 === 86 || c0 === 83) && ENV_WATCH_RE.test(t)) {
      if (envWordBad(ctx, t, cmds ??= [])) {
        while (leadOk && leadIdx < k) {
          const w = toks[leadIdx];
          if (afterWrap || isLeadWord(w)) { if (!afterWrap && WRAPPERS.has(base(w))) afterWrap = true; leadIdx++; } else leadOk = false;
        }
        if (leadOk) badEnv = true;
      }
    }
    // every other word that matters is longer than 9 characters (`include.path`, `--config-env`, `GIT_CONFIG_KEY_0=x`); the length test keeps a short word cheap
    if (t.length > 9 && GIT_CONFIG_HINT_RE.test(t)) {
      if (t.startsWith("--config-env")) {
        cfgEnv = true;
        const v = t === "--config-env" ? toks[k + 1] ?? "" : t.startsWith("--config-env=") ? t.slice(13) : null;
        // `--config-env=key=NAME`: NAME holds the value, which we cannot read, so only an allowlisted key is no doubt.
        if (v !== null && !CFG_KEY_OK_RE.test(v.slice(0, Math.max(v.indexOf("="), 0)))) { doubtGit = true; ctx.badKey ??= v.slice(0, Math.max(v.indexOf("="), 0)) || "--config-env"; }
      } else if (keyIdx < 0 && GIT_INCLUDE_KEY_RE.test(t) && !NOT_A_KEY_FLAG.has(toks[k - 1])) keyIdx = k;
      else if (/^GIT_CONFIG_KEY_\d+=include(?:if\..*)?\.path$/i.test(t)) { doubtGit = true; ctx.badKey ??= "include.path"; }
    }
    if (t === "set") writeOpt = true;
    else if (c0 === 45) {
      if (t === "-c") { if (toks[k + 1] !== undefined && CFG_PAIR_RE.test(toks[k + 1])) (pairs ??= []).push(toks[k + 1]); }
      else if (t.charCodeAt(1) === 99 && t.length > 2 && CFG_PAIR_RE.test(t.slice(2))) (pairs ??= []).push(t.slice(2)); // `-ckey=value`
      if (keyIdx < 0 && toks[k - 1] !== "--comment" && (t.startsWith("--get") || t === "--list" || t === "-l" || t.startsWith("--unset"))) readAtKey = true;
      else if (t === "--add" || t === "--replace-all" || t === "--comment") writeOpt = true;
    }
    if (!git && t.endsWith("git") && base(t) === "git") { git = true; gitIdx = k; }
  }
  if (git) ctx.sawGit = true;
  if (badEnv) {
    if (git) doubtGit = true;
    else {
      // the value outlives the segment (only assignments, or `export` / `declare` ... whose words are names and assignments), or it reaches a nested `git` (`sh -c 'git x'`)
      const first = toks.find((w) => !/^[A-Za-z_]\w*=/.test(w));
      if (first === undefined || ENV_SETTERS.has(first) || toks.some((w) => SHELLS.has(base(w)))) ctx.envDoubt = true;
    }
  }
  if (git) {
    const sub = gitSubcommand(toks, gitIdx);
    const subName = sub >= 0 ? toks[sub] : null;
    // `git config include.path <file>` (or the same word through an alias of `config`, N6) writes; only a read action before the key and at most one word after it
    // (a value pattern), or no word after it (`git config include.path` reads), is a read. Known non-config subcommands (`git grep include.path src/`) are not config writes.
    if (keyIdx >= 0 && !GIT_NON_CONFIG_SUBS.has(subName)) {
      let after = 0;
      for (let k = keyIdx + 1; k < toks.length; k++) if (toks[k].charCodeAt(0) !== 45) after++;
      if (writeOpt || (!readAtKey && after > 0) || after > 1) { doubtGit = true; ctx.badKey ??= "include.path"; }
    }
    if (subName === "config") {
      const w = configWrite(toks, sub + 1);
      if (w) {
        if (w.value !== undefined && w.value.charCodeAt(0) === 33 && /^alias\./i.test(w.key)) (cmds ??= []).push(w.value.slice(1));
        else if (cfgBad(ctx, w.key, w.value)) doubtGit = true;
      }
    }
    if (pairs) for (const p of pairs) {
      const eq = p.indexOf("=");
      const key = p.slice(0, eq);
      const val = p.slice(eq + 1);
      if (val.charCodeAt(0) === 33 && /^alias\./i.test(key)) (cmds ??= []).push(val.slice(1));
      else if (cfgBad(ctx, key, val)) { doubtGit = true; break; }
    }
  }
  if (!bang && !cmds && !doubtGit) return NO_ALIAS;
  for (const k of bang ?? []) {
    const t = toks[k];
    // GIT_CONFIG_VALUE_<n>=!cmd is an alias value whatever the segment (`export GIT_CONFIG_VALUE_0='!..'; GIT_CONFIG_COUNT=1 ... git x`).
    if (/^GIT_CONFIG_VALUE_\d+=!/.test(t)) { (cmds ??= []).push(t.slice(t.indexOf("=") + 2)); continue; }
    if (!git) continue;
    // `NAME=!cmd` is read only where git can take it from the environment: with `--config-env` (P3-1).
    if (cfgEnv) { const m = /^[A-Za-z_]\w*=!(.*)$/s.exec(t); if (m) { (cmds ??= []).push(m[1]); continue; } }
  }
  if (!cmds) return { cmds: NO_ALIAS.cmds, doubt: doubtGit && git };
  return { cmds, doubt: cmds.some(aliasUnsafe) || (doubtGit && git) };
}

// P2-1 (PR #5 review): `sed` and `git` print or read text, so their arguments are not scanned (TEXT_CMDS). Some of their options
// and subcommands run a command line, though. One rule for the class: when a segment headed by `sed` or `git` uses one of them,
// the command text it carries is scanned like any other command line, and a text built at run time sets `ctx.full` (deny on doubt).
//   sed: an `e` command (`1e CMD`, `e`) or the `e` flag of `s` (`s/x/CMD/e`): denied for a Peer (the command can come from the pattern space or an escape).
//   git: `--exec`, `--upload-pack`, `--receive-pack`, `--extcmd`, `--open-files-in-pager` and any prefix of 2+ characters (`--exe=CMD`, `=CMD` or next word), `-x CMD` of rebase and
//        difftool, `-O<CMD>` of grep, `-u CMD` of clone, the `--*-filter` options of filter-branch, and the words `bisect run CMD`,
//        `submodule foreach CMD`, `filter-branch`.
// shortcut: `sed -f script.sed` (the file is not read), a sed or git program reached by a name built at run time, and git config
// keys that run a program (G4 allowlist). `git rebase main`, `git grep foo`, `sed -n`, `sed -i` on a normal file are not affected.
/**
 * c-verify P1-1: does this sed script run a command: an `e` command, or the `e` flag of `s`, after ANY address (`1s/x/CMD/e`, `1~2e`, `0~2e`, `1,+2e`, `1,~2e`,
 * `/re/Ie`, `\,re,e`, `x;1s...`, `2s|x|CMD|e`)? One reader of the script instead of one regex per spelling: it walks the commands the way sed does (optional address,
 * `!`, command letter), skips the text of `s`, `y`, `a`, `i`, `c`, `r`, `w` and labels (and `[...]` bracket expressions in regexes) so an `e` inside them is not a
 * command, and answers true on doubt (an unterminated `s`, a bad delimiter). Linear in the script length.
 * shortcut: `sed -f` files and a script built at run time are not read here.
 */
function sedRunsCommand(s) {
  const n = s.length;
  let i = 0;
  const ws = () => { while (i < n && /\s/.test(s[i])) i++; };
  const digits = () => { while (i < n && s[i] >= "0" && s[i] <= "9") i++; };
  const eol = () => { while (i < n && s[i] !== "\n") i++; };
  const body = (d, isRegex = false) => {
    while (i < n) {
      const c = s[i++];
      if (c === "\\") { i++; continue; }
      if (isRegex && c === "[") {
        // POSIX BRE bracket expression: delimiter inside `[...]` does not end the pattern.
        if (i < n && s[i] === "^") i++;
        if (i < n && s[i] === "]") i++;
        while (i < n && s[i] !== "]") {
          if (s[i] === "[" && (s[i + 1] === ":" || s[i + 1] === "." || s[i + 1] === "=")) {
            const tag = s[i + 1];
            i += 2;
            while (i < n && !(s[i] === tag && s[i + 1] === "]")) i++;
            if (i < n) i += 2;
            continue;
          }
          i++;
        }
        if (i >= n) return false;
        i++;
        continue;
      }
      if (c === d) return true;
    }
    return false;
  }; // up to and past the closing delimiter
  /** one address: `N`, `N~M`, `$`, `/re/IM`, `\cREc`; with `second`, also `+N` and `~N`. null: unreadable (doubt); false: none here. */
  const addr = (second) => {
    const c = s[i];
    if (c >= "0" && c <= "9") { digits(); if (s[i] === "~") { i++; digits(); } return true; }
    if (second && (c === "+" || c === "~")) { i++; digits(); return true; }
    if (c === "$") { i++; return true; }
    if (c === "/" || c === "\\") {
      i++;
      let d = c;
      if (c === "\\") { d = s[i++]; if (d === undefined || d === "\n" || d === "\\") return null; }
      if (!body(d, true)) return null;
      while (s[i] === "I" || s[i] === "M") i++;
      return true;
    }
    return false;
  };
  while (i < n) {
    const c = s[i];
    if (/[\s;{}]/.test(c)) { i++; continue; }
    if (c === "#") { eol(); continue; }
    const a1 = addr(false);
    if (a1 === null) return true;
    if (a1) {
      ws();
      if (s[i] === ",") { i++; ws(); if (addr(true) === null) return true; }
    }
    ws();
    while (s[i] === "!") { i++; ws(); }
    const cmd = s[i++];
    if (cmd === undefined) break;
    if (cmd === "e") return true;
    if (cmd === "s") {
      const d = s[i++];
      if (d === undefined || d === "\n" || d === "\\") return true;
      if (!body(d, true) || !body(d, false)) return true;
      while (i < n && /[A-Za-z0-9]/.test(s[i])) { if (s[i] === "e") return true; if (s[i] === "w") { eol(); break; } i++; }
    } else if (cmd === "y") {
      const d = s[i++];
      if (d === undefined || d === "\n" || d === "\\") return true;
      if (!body(d, false) || !body(d, false)) return true;
    } else if (cmd === "a" || cmd === "i" || cmd === "c") {
      while (i < n && s[i] !== "\n") { if (s[i] === "\\") i++; i++; } // text to the end of the line; a backslash continues it
    } else if (cmd === "r" || cmd === "R" || cmd === "w" || cmd === "W") eol();
    else if (cmd === ":" || cmd === "b" || cmd === "t" || cmd === "T") { while (i < n && !/[\s;]/.test(s[i])) i++; }
    else if (cmd === "q" || cmd === "Q" || cmd === "l" || cmd === "L") { ws(); digits(); }
  }
  return false;
}
const GIT_EXEC_NAMES = ["exec", "upload-pack", "receive-pack", "extcmd", "open-files-in-pager", "tree-filter", "env-filter", "msg-filter", "index-filter", "commit-filter", "tag-name-filter", "parent-filter"];
/** r3-verify P2-1: git accepts any unambiguous prefix of a long option (`--exe=cmd`, `--upl=cmd`), so any prefix of 2+ characters counts. `{ value }` (undefined when it is the next word) or null. */
function gitExecOpt(x) {
  if (x.charCodeAt(0) !== 45 || x.charCodeAt(1) !== 45) return null;
  const eq = x.indexOf("=");
  const name = x.slice(2, eq < 0 ? undefined : eq);
  if (name.length < 2 || !GIT_EXEC_NAMES.some((n) => n.startsWith(name))) return null;
  return { value: eq < 0 ? undefined : x.slice(eq + 1) };
}
const DYN_RE = /\$[A-Za-z_{(]|`|<\(/;
const GIT_EXEC_SUBS_X = new Set(["rebase", "difftool"]);

function execClass(b, toks, i, out, depth, ctx) {
  let runs = 0;
  const run = (text) => { // a command line the program will run
    if (typeof text !== "string" || !text) return;
    if (++runs > 64) { if (runs === 65) out.push({ cli: b, sub: "exec-doubt", rest: [], doubt: true }); return; } // a flood of them: deny on doubt, stay linear
    if (DYN_RE.test(text)) { ctx.full = true; out.push({ cli: b, sub: "exec-doubt", rest: [], doubt: true }); } // built at run time: deny on doubt
    scan(text, out, depth + 1, ctx);
  };
  const args = toks.slice(i + 1);
  if (b === "sed") {
    const scripts = [];
    let haveE = false;
    let sandbox = false;
    let hasFile = false;
    for (let k = 0; k < args.length; k++) {
      const x = args[k];
      if (x === "--") { if (!haveE && args[k + 1] !== undefined) scripts.push(args[k + 1]); break; }
      if (x === "--sandbox") { sandbox = true; continue; } // GNU sed refuses e, w and r with --sandbox (only before `--`)
      const lo = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(x); // GNU sed takes any unambiguous prefix of a long option: --e, --expr=, --fi
      if (lo && "expression".startsWith(lo[1])) { if (lo[2] !== undefined) scripts.push(lo[2]); else if (args[k + 1] !== undefined) scripts.push(args[++k]); haveE = true; continue; }
      // r5-verify row 20: `--line-length N` (any prefix, `--l` too) takes the next word as its value, so that word is not the script: `sed --l 5 e f` runs `e`.
      if (lo && "line-length".startsWith(lo[1])) { if (lo[2] === undefined) k++; continue; }
      // r4-verify P2-1: a script file (`--file=s.sed`, `--fi s.sed`) may hold an `e` command and is not read here: deny on doubt.
      if (lo && "file".startsWith(lo[1])) {
        hasFile = true;
        haveE = true;
        if (lo[2] === undefined) k++;
        continue;
      }
      // A short cluster (`-n`, `-nes/x/y/e`, `-nl 5`, `-nf s.sed`): the first of e, f, l takes the rest of the cluster (`i` ends the scan: its rest is a suffix) as its value, or the next word when
      // the rest is empty. e: a script. f: a script file, deny on doubt. l: a line length, not the script.
      if (/^-[A-Za-z]/.test(x) && !x.startsWith("--")) {
        const at = x.search(/[iefl]/);
        if (at > 0) {
          const c = x[at], rest = x.slice(at + 1);
          if (c === "i") continue; // -i[SUFFIX]: the rest of the cluster is the backup suffix (`-i.new`, `-ni.before`), never an option or a value word
          const value = rest || (args[k + 1] !== undefined ? args[++k] : undefined);
          if (c === "e") { if (value !== undefined) scripts.push(value); haveE = true; }
          else if (c === "f") { hasFile = true; haveE = true; }
          continue;
        }
      }
      if (x.startsWith("-")) continue;
      if (!haveE) { scripts.push(x); haveE = true; } // the first word that is not an option is the script
    }
    if (sandbox) return;
    if (hasFile) out.push({ cli: b, sub: "exec-doubt", rest: [], doubt: true });
    for (const sc of scripts) {
      if (sc.length > 20000) { out.push({ cli: b, sub: "exec-doubt", rest: [], doubt: true }); continue; } // too long to read with these patterns: deny on doubt
      if (sedRunsCommand(sc)) {
        // r3-verify P2-1: the text it runs can come from the pattern space (`echo 'br close b1' | sed e`) or be written with \xHH, \oNNN, \dNNN
        // escapes (`s/x/t\x6fuch f/e`), so it cannot be read here: deny any sed with an `e` command or flag for a Peer.
        out.push({ cli: b, sub: "exec-doubt", rest: [], doubt: true });
        if (DYN_RE.test(sc)) ctx.full = true;
        looseScan(sc.replace(/[\/|#,;{}\\]/g, " "), out, depth + 1);
      }
    }
    return;
  }
  // git: the subcommand is the first word that is not an option (`-c k=v`, `-C dir`, `--attr-source`, `--config-env` ... take a value)
  let sub = null;
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (GIT_GLOBAL_VALUE_OPTS.has(x)) { k++; continue; }
    if (x.startsWith("-")) continue;
    sub = x;
    break;
  }
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (x === "-c" || x === "-C") { k++; continue; }
    const m = gitExecOpt(x);
    if (m) { run(m.value !== undefined ? m.value : args[k + 1]); continue; }
    if (sub === "grep" && /^-O./.test(x)) { run(x.slice(2)); continue; }
    if (GIT_EXEC_SUBS_X.has(sub) && /^-x/.test(x)) { run(x.length > 2 ? x.slice(2) : args[k + 1]); continue; }
    if (sub === "clone" && x === "-u") { run(args[k + 1]); continue; }
    if (sub === "bisect" && x === "run") { scanSegment(args.slice(k + 1), out, depth + 1, ctx); if (args.slice(k + 1).some((y) => DYN_RE.test(y))) { ctx.full = true; out.push({ cli: b, sub: "exec-doubt", rest: [], doubt: true }); } return; }
    if (sub === "submodule" && x === "foreach") { run(args.slice(k + 1).filter((y) => y !== "--recursive").join(" ")); return; }
    if (sub === "filter-branch" && /\s/.test(x)) run(x);
  }
}

function scanSegment(toks, out, depth, ctx) {
  // G4 N4: a short segment that only redirects stdin (`{ sh; } <f`, `(bash)<f`, `fi <f`, `done<f`) feeds a shell of another segment. Remember the file;
  // `beadCliCalls` reads it when a bare shell (no script, no `-c`) ran anywhere in the command. Short segments only: one `stdinSplit` per word would be a second pass.
  if (toks.length <= 4 && (ctx.stdinFiles?.length ?? 0) < 8) {
    const f = stdinSplit(toks, 0).file;
    if (f) (ctx.stdinFiles ??= []).push(f);
  }
  const alias = gitAliasCommands(toks, ctx);
  for (const cmd of alias.cmds) scan(cmd, out, depth + 1, ctx);
  if (alias.doubt) out.push({ cli: "git", sub: "config-doubt", rest: [], doubt: true, key: ctx.badKey });
  // verbAfter[k]: some token at index >= k is a bead write verb (suffix scan, so the loop stays linear).
  const verbAfter = new Array(toks.length + 1).fill(false);
  for (let k = toks.length - 1; k >= 0; k--) verbAfter[k] = verbAfter[k + 1] || WRITE_VERB_RE.test(toks[k]);
  let wrapped = false;
  let runnerSeen = false;
  let envEnd = 0; // tokens before this index are env options and values, not commands
  let schedDone = false;
  let head = null; // the ordinary program that heads this segment; after it only argument scanning remains
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    // #18: a quoted argument of a program that runs it (`tmux new -d 'br close b1'`, `at now <<< 'br close b1'`,
    // `ssh host 'cd x && br close b1'`) is a command line of its own.
    // Only after a program that runs its argument (STRING_RUNNERS); `echo 'br close'` and `npm test -- --grep 'br close'` stay allowed.
    // PR3V-05: `runnerSeen` is kept while walking, so this stays linear (a `toks.slice(0, i).some(...)` per token was O(n^2)).
    const runnerBefore = runnerSeen;
    if (STRING_RUNNERS.has(base(t))) runnerSeen = true;
    if (runnerBefore && /\s/.test(t)) { scan(t, out, depth + 1, ctx); continue; }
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
        if (x.charCodeAt(0) === 60 && x !== "<<<") continue; // `<file`, `<>file`: a redirect operand, not command text (its file is read below); 1.7 M of them made a 5 MB command slow
        if (shell) scan(x, out, depth + 1, ctx);
        else looseScan(x, out, depth + 1, { isCode: true });
        // RR2-03: command text built by a substitution (`sh -c "$(echo br close b1)"`) is only visible whole.
        if (shell && /\$\(|`|<\(|\$\{/.test(x)) ctx.full = true;
      }
      if (b === "eval") scan(args.join(" "), out, depth + 1, ctx);
      const hasC = args.some((x) => /^-[A-Za-z]*c[A-Za-z]*$/.test(x));
      const files = nonFlag.filter((x) => !/^[<>]/.test(x) && !/\s/.test(x) && !/^\/dev\//.test(x));
      const stdinFile = stdinSplit(args, 0).file; // `sh <job.sh` (attached) is read like `sh < job.sh`
      if (stdinFile && !files.includes(stdinFile)) files.push(stdinFile);
      if (shell && b === "eval") {
        if (/\$|`/.test(args.join(" "))) ctx.full = true;
      } else if (shell && !hasC) {
        // RR2-03: a bare shell reads text from a pipe, here-string or process substitution: look at the whole command.
        if (!files.length || nonFlag.some((x) => /^\/dev\//.test(x))) ctx.full = true;
        if (files.every((x) => x === stdinFile)) ctx.bareShell = true; // reads stdin: a redirect on a group around it is its input (N4)
        for (const f of files.slice(0, 2)) scanFile(f, out, depth, ctx);
      } else if (!shell) {
        // RR2-05; `node --check f` only parses the file, it does not run it.
        if (!args.includes("--check")) for (const f of files.slice(0, 3)) scanFile(f, out, depth, ctx, false);
      }
      return;
    }
    if (head === null && b === "env" && i >= envEnd) {
      // PR3-01, PR3V-01/02: the -S value (attached or separate, any `--split-string` prefix) plus the words after it is a command line.
      const { line, end } = envSplitLine(toks, i);
      envEnd = end + 1;
      if (line !== null) { scan(line, out, depth + 1, ctx); return; }
    }
    if (head === null && b === "exec") {
      // R5 P2-3: `exec <job.sh; sh` hands the file to the next shell as stdin: read it like `sh < job.sh`.
      const f = stdinSplit(toks, i + 1).file;
      if (f) scanFile(f, out, depth, ctx);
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
      if (ctx.launchers && FENCE_LAUNCHERS.has(b)) ctx.launchers.add(b); // lane F: also behind a wrapper (`sudo podman`, `timeout 5 tmux`)
      // PR3-02, PR3V-03/04: `at -f job.sh now`, `at -mf job.sh now`, `batch -f job.sh`, `crontab job.cron`, also behind a wrapper
      // (`sudo at -f ...`): the job runs the file later, so read it like `bash job.sh`. Once per segment.
      if (!schedDone && !t.startsWith("-") && (b === "at" || b === "batch" || b === "crontab")) {
        schedDone = true;
        ctx.full = true; // the job text may also come from stdin
        ctx.bareShell = true;
        // PR3V-06: `at now < job.sh`, `crontab - < f`, `crontab < f` read the job from stdin: scan that file too.
        const { args, file: stdinFile } = stdinSplit(toks, i + 1);
        let f = null;
        for (let k = 0; k < args.length && f === null; k++) {
          const x = args[k];
          if (x === "--") { if (b === "crontab") f = args[k + 1] ?? null; break; } // F2: for crontab the file comes after `--`
          if (b === "crontab") { if (x === "-u") k++; else if (!x.startsWith("-")) f = x; continue; }
          if (!x.startsWith("-") || x.startsWith("--")) continue;
          // at's option letters; -f takes the file, -q and -t take a value (attached or next word)
          for (let c = 1; c < x.length; c++) {
            if (x[c] === "f") { f = c + 1 < x.length ? x.slice(c + 1) : args[k + 1] ?? null; break; }
            if (x[c] === "q" || x[c] === "t" || x[c] === "u") { if (c + 1 === x.length) k++; break; }
          }
        }
        if (f && f !== "-") scanFile(f, out, depth, ctx);
        if (stdinFile) scanFile(stdinFile, out, depth, ctx);
      }
      if (wrapped || t.startsWith("-")) { // wrapper options and their values: keep looking
        if (wrapped && !t.startsWith("-") && (b === "git" || b === "sed")) execClass(b, toks, i, out, depth, ctx); // `sudo git rebase -x ...`
        continue;
      }
      // An ordinary program. A path (`./x.sh`, `/tmp/x`) is a script to read (RR2-05).
      if (TEXT_CMDS.has(b)) { if (b === "git" || b === "sed") execClass(b, toks, i, out, depth, ctx); return; }
      if (STDIN_RUNNERS.has(b)) ctx.full = true; // #18: `echo 'br close b1' | at now` runs text from stdin: look at the whole command
      if (/\//.test(t)) scanFile(t, out, depth, ctx);
      head = b; // RR2-04: any other program may wrap a bead CLI in its arguments (`flock f br close`, `yarn br close`).
      continue;
    }
  }
}

function scan(src, out, depth, ctx) {
  if (typeof src !== "string" || !src) return;
  if (depth > MAX_DEPTH) { ctx.full = true; return; } // too deep to parse: fall back to the whole-text scan
  const interpBodies = [];
  src = splitHeredocs(src, interpBodies);
  const inners = [];
  for (const seg of tokenize(src, inners)) scanSegment(seg, out, depth, ctx);
  const seen = new Set();
  for (const inner of inners) {
    if (seen.has(inner)) continue;
    seen.add(inner);
    scan(inner, out, depth + 1, ctx);
  }
  for (const inner of substitutions(src)) {
    if (seen.has(inner)) continue;
    seen.add(inner);
    scan(inner, out, depth + 1, ctx);
  }
  for (const { body, unquoted } of interpBodies) {
    looseScan(body, out, depth + 1, { isCode: true });
    if (unquoted) {
      for (const inner of substitutions(body)) {
        if (seen.has(inner)) continue;
        seen.add(inner);
        scan(inner, out, depth + 1, ctx);
      }
    }
  }
}

/**
 * All bead CLI calls found in `command`: `[{ cli, sub, rest }]`. `sub` is null for `br` or `br --help`.
 * `opts.cwd` resolves relative script paths; `opts.host` (the core host) supplies `projectDir`
 * as the default for it, so a pi shell never has to read process.cwd() itself.
 * `opts.launchers` collects FENCE_LAUNCHERS instead of calls (fenceEscapeLaunchers).
 * Parser errors fall back to the loose whole-text scan.
 */
export function beadCliCalls(command, opts = {}) {
  const out = [];
  const text = String(command || "");
  const ctx = { cwd: opts.cwd ?? opts.host?.projectDir ?? process.cwd(), home: (typeof opts.host?.homeDir === "string" && opts.host.homeDir) || homedir(), files: new Set(), reads: 0, full: false, runsFile: false, envDoubt: false, sawGit: false, bareShell: false, stdinFiles: null, launchers: opts.launchers || null, badKey: null };
  try {
    scan(text, out, 0, ctx);
    // R5 P2-4: HOME, XDG_CONFIG_HOME or GIT_CONFIG_GLOBAL|SYSTEM was set and git runs somewhere in the command (maybe in another segment): deny on doubt.
    if (ctx.envDoubt && ctx.sawGit) out.push({ cli: "git", sub: "config-doubt", rest: [], doubt: true, key: ctx.badKey });
    // G4 N4: a shell read stdin and a group around it redirects a file into it: read that file like `sh < f`.
    if (ctx.bareShell && ctx.stdinFiles) for (const f of ctx.stdinFiles) scanFile(f, out, 0, ctx);
    if (ctx.full || (ctx.runsFile && WRITES_FILE_RE.test(text))) {
      const interpBodies = [];
      const stripped = splitHeredocs(text, interpBodies, { keepData: true });
      looseScan(stripped, out, 0);
      for (const { body } of interpBodies) looseScan(body, out, 0, { isCode: true });
    }
  } catch {
    try { looseScan(text, out, 0); } catch { /* the caller denies or allows on its own rule */ }
  }
  return out;
}

/**
 * Lane F: the FENCE_LAUNCHERS this command runs (in command position, also inside `sh -c '...'`, `env -S`, a script file the
 * parser reads), as a sorted array. `echo docker` and `grep ssh f` run nothing and are not listed.
 */
export function fenceEscapeLaunchers(command, opts = {}) {
  const launchers = new Set();
  beadCliCalls(command, { ...opts, launchers });
  return [...launchers].sort();
}

// ---------------------------------------------------------------------------------------------
// #19: is `.beads` (the bead database) a WRITE TARGET of this command?
//
// A Peer may read `.beads` (`jq ... .beads/issues.jsonl`, `cat .beads/issues.jsonl > /tmp/f`,
// `cp -r .beads /tmp/bk`, `echo .beads/ >> .gitignore`, `node script.mjs .beads/issues.jsonl`) but
// not write it: `br` imports a hand-edited `.beads/issues.jsonl`, so a write there is a bead write.
// Denied: a redirect target; an operand of tee/rm/touch/mv/ln/...; the last operand (or -t value) of
// cp/install/rsync; `dd of=`; `sed -i`; `curl -o`; `tar -C`; `find ... -delete|-exec`; `sqlite3` without
// `-readonly`; an interpreter with inline code (`node -e`, `python3 -c`) or a heredoc that mentions it;
// any write after `cd .beads`; a quoted shell command (`sh -c '...'`, `tmux new '...'`) that does one of these.
// Deny on doubt: a target built with `$`, a backtick or a glob while the command mentions `.beads`.
// shortcut: a blocklist for an honest model. Not seen: a path built at run time without a `$`, `sed 'w file'`,
// `awk 'print > f'`, a program that writes by itself (`vim`, `git apply`, `patch`). Upgrade only with a sandbox.
// ---------------------------------------------------------------------------------------------

const BEADS_RE = /\.beads(?![\w-])/;

/** Glob match of one path component against `str`, without RegExp (linear, no backtracking blow-up). A `[...]` matches any one character (conservative). */
function globMatches(pat, str) {
  const t = [];
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === "*") { if (t[t.length - 1] !== "*") t.push("*"); }
    else if (c === "?") t.push("?");
    else if (c === "[" && pat.indexOf("]", i + 2) > 0) { i = pat.indexOf("]", i + 2); t.push("?"); }
    else t.push(c);
  }
  let pi = 0, si = 0, star = -1, mark = 0;
  while (si < str.length) {
    if (pi < t.length && (t[pi] === "?" || t[pi] === str[si])) { pi++; si++; }
    else if (pi < t.length && t[pi] === "*") { star = pi++; mark = si; }
    else if (star >= 0) { pi = star + 1; si = ++mark; }
    else return false;
  }
  while (pi < t.length && t[pi] === "*") pi++;
  return pi === t.length;
}

/**
 * True when a single path component of `w` starts with a literal `.` and could
 * expand (via glob or `$`/`\``) to `.beads` — e.g. `.bea*`, `.b?ads`, `.$D`, `.be$X`, `./.$D`.
 * Avoids false positives on `$D/word/document.xml` or `$R/foo.docx` where `.` is only an
 * extension in another component and `.beads` is never mentioned anywhere in the command.
 */
function dotComponentCouldBeBeads(w) {
  for (const c of w.split("/")) {
    if (!c.startsWith(".")) continue;
    if (/[*?[]/.test(c) && globMatches(c, ".beads")) return true;
    const di = c.search(/[$`]/);
    if (di >= 0 && ".beads".startsWith(c.slice(0, di))) return true;
  }
  return false;
}

/** Could the word name `.beads` once the shell expands it? (a `$VAR` or `$(...)` at the start of a path, or a dot-component that could expand to `.beads`) */
function doubtful(w) {
  const i = w.search(/[$`]/);
  if (i >= 0) {
    const pre = w.slice(0, i);
    if (pre === "" || /^(?:\.{1,2}\/)+$/.test(pre) || (!/^[/~]/.test(pre) && pre.endsWith("/"))) return true;
  }
  return dotComponentCouldBeBeads(w);
}

// Every operand is written (or removed, or aliased).
const WRITE_ALL = new Set(["rm", "touch", "truncate", "shred", "unlink", "mv", "chmod", "chown", "mkdir", "rmdir", "tee", "sponge", "ln"]);
const WRITE_LAST = new Set(["cp", "install", "rsync", "scp"]);
const INLINE = new Map([
  ["node", /^(?:-[A-Za-z]*[ep]|--eval|--print)/], ["nodejs", /^(?:-[A-Za-z]*[ep]|--eval|--print)/], ["bun", /^(?:-[ep]|--eval|--print)/],
  ["deno", /^eval$/], ["python", /^-[A-Za-z]*c/], ["python2", /^-[A-Za-z]*c/], ["python3", /^-[A-Za-z]*c/],
  ["perl", /^-[A-Za-z]*[eEi]/], ["ruby", /^-[A-Za-z]*[ei]/], ["php", /^-[A-Za-z]*r/], ["lua", /^-[A-Za-z]*e/],
]);
const NO_RECURSE = new Set(["echo", "printf", "cat", "grep", "egrep", "fgrep", "rg", "git", "jq", "head", "tail", "less", "more", "wc", "sort", "diff", "ls", "stat", "file", "which", "man", "awk", "gawk", "sed"]);

/** Split into segments of words. A word is { w, q: had quotes, target: follows an unquoted redirect operator }. */
function shellWords(src, inners) {
  const segs = [];
  let seg = [];
  let w = "", has = false, quoted = false, nextTarget = false, sepBefore = "";
  const pushW = () => { if (has) { seg.push({ w, q: quoted, target: nextTarget }); nextTarget = false; } w = ""; has = false; quoted = false; };
  const pushSeg = (sep) => { pushW(); if (seg.length) { segs.push({ words: seg, sepBefore }); seg = []; } sepBefore = sep; };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") { if (src[i + 1] === "\n") { i += 2; continue; } if (i + 1 < src.length) { w += src[i + 1]; has = true; quoted = true; i += 2; } else i++; continue; }
    if (c === "$" && src[i + 1] === "'") {
      const d = decodeAnsiC(src, i + 2);
      w += d.text; has = true; quoted = true; i = d.end; continue;
    }
    if (c === "'") { const j = src.indexOf("'", i + 1); const e = j < 0 ? src.length : j; w += src.slice(i + 1, e); has = true; quoted = true; i = e + 1; continue; }
    if (c === '"') {
      i++; has = true; quoted = true;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < src.length) { w += src[i + 1]; i += 2; continue; }
        if (src[i] === "$" && (src[i + 1] === "(" || src[i + 1] === "{")) {
          const open = src[i + 1];
          const end = matchClose(src, i + 1, open, open === "(" ? ")" : "}");
          inners.push(src.slice(i + 2, end)); w += "$?"; i = end + 1; continue;
        }
        if (src[i] === "`") {
          let end = i + 1;
          while (end < src.length && src[end] !== "`") end += src[end] === "\\" ? 2 : 1;
          inners.push(src.slice(i + 1, Math.min(end, src.length))); w += "$?"; i = end + 1; continue;
        }
        w += src[i++];
      }
      i++; continue;
    }
    if (c === "$" && (src[i + 1] === "(" || src[i + 1] === "{")) {
      const open = src[i + 1];
      const end = matchClose(src, i + 1, open, open === "(" ? ")" : "}");
      inners.push(src.slice(i + 2, end)); w += "$?"; has = true; i = end + 1; continue;
    }
    if (c === "`") {
      let end = i + 1;
      while (end < src.length && src[end] !== "`") end += src[end] === "\\" ? 2 : 1;
      inners.push(src.slice(i + 1, Math.min(end, src.length))); w += "$?"; has = true; i = end + 1; continue;
    }
    if (c === "#" && !has) { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === " " || c === "\t") { pushW(); i++; continue; }
    if (c === ">" || (c === "&" && src[i + 1] === ">")) {
      // redirect: `>`, `>>`, `>|`, `&>`, `N>`; `>&N` duplicates a descriptor and has no target
      if (has && !quoted && /^\d+$/.test(w)) { w = ""; has = false; } else pushW();
      if (c === "&") i++;
      i++;
      while (src[i] === ">" || src[i] === "|") i++;
      if (src[i] === "&" && /\d|-/.test(src[i + 1] || "")) { i += 2; continue; }
      if (src[i] === "&") i++;
      nextTarget = true; continue;
    }
    if (c === "\n" || c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "{" || c === "}") {
      pushSeg(c === "|" ? "|" : ""); i++; continue;
    }
    w += c; has = true; i++;
  }
  pushSeg("");
  return segs;
}

function heredocMentionsBeads(segs, si, args, mentions, inBeads) {
  for (let k = 0; k < args.length; k++) {
    const a = args[k].w;
    if (!a.startsWith("<<")) continue;
    if (inBeads) return true;
    if (a.startsWith("<<<")) { if (mentions) return true; continue; }
    const delim = a.replace(/^<<-?/, "") || args[k + 1]?.w || "";
    for (let j = si + 1; j < segs.length; j++) {
      const ws = segs[j].words;
      if (delim && ws.length === 1 && ws[0].w === delim) break;
      if (ws.some((x) => BEADS_RE.test(x.w))) return true;
    }
  }
  return false;
}

function writesBeads(src, depth, any, st) {
  if (typeof src !== "string" || !src || depth > 6) return depth > 6;
  const inners = [];
  let pipeBeads = false;
  const segs = shellWords(src, inners);
  for (let si = 0; si < segs.length; si++) {
    const { words, sepBefore } = segs[si];
    if (sepBefore !== "|") pipeBeads = false;
    const hit = (x) => BEADS_RE.test(x.w) || st.inBeads || doubtful(x.w);
    const mentions = words.some((x) => BEADS_RE.test(x.w));
    // a redirect target
    if (words.some((x) => x.target && hit(x))) return true;
    // the program: after env assignments and wrappers
    let h = 0;
    let wrapped = false;
    while (h < words.length) {
      const x = words[h].w;
      if (/^[A-Za-z_]\w*=/.test(x)) { h++; continue; }
      if (WRAPPERS.has(base(x)) || KEYWORDS.has(x)) { wrapped = wrapped || WRAPPERS.has(base(x)); h++; continue; }
      if (wrapped && (x.startsWith("-") || /^\d+$/.test(x))) { h++; continue; }
      break;
    }
    if (h >= words.length) { pipeBeads = pipeBeads || mentions; continue; }
    const cmd = base(words[h].w);
    const args = words.slice(h + 1);
    const flags = args.filter((x) => x.w.startsWith("-") && !x.target).map((x) => x.w);
    const ops = args.filter((x) => !x.w.startsWith("-") && !x.target);
    const hasFlag = (re) => flags.some((f) => re.test(f));
    const valueOf = (re) => { for (let k = 0; k < args.length; k++) { const a = args[k].w; const m = re.exec(a); if (m) { return m[1] !== undefined && m[1] !== "" ? { w: m[1] } : args[k + 1]; } } return null; };

    if (cmd === "cd" || cmd === "pushd") { if (ops.some((x) => BEADS_RE.test(x.w))) st.inBeads = true; }
    else if (/^sqlite3?$/.test(cmd)) { if ((mentions || st.inBeads || any) && (!hasFlag(/^-readonly$/) || args.some((x) => /^\.(?:shell|system|output|once|import|backup|save|restore|read)\b/.test(x.w)))) return true; }
    else if (INLINE.has(cmd)) {
      if ((mentions || st.inBeads) && args.some((x) => INLINE.get(cmd).test(x.w))) return true;
      if (pipeBeads && !ops.length) return true; // `echo '...unlinkSync(".beads/...")' | node`
      if (heredocMentionsBeads(segs, si, args, mentions, st.inBeads)) return true;
    }
    else if (SHELLS.has(cmd)) {
      if (pipeBeads && !ops.length) return true; // `echo 'rm -rf .beads' | sh`
      if (cmd === "eval" && writesBeads(args.map((x) => x.w).join(" "), depth + 1, any, st)) return true;
      for (const x of args) if (!x.w.startsWith("-") && /\s/.test(x.w) && writesBeads(x.w, depth + 1, any, st)) return true;
    }
    else if (WRITE_ALL.has(cmd)) {
      if (ops.some(hit)) return true;
      if (wrapped && pipeBeads && !ops.length) return true; // `ls .beads | xargs rm`
    }
    else if (WRITE_LAST.has(cmd)) {
      if (ops.length && hit(ops[ops.length - 1])) return true;
      const t = valueOf(/^(?:-t|--target-directory=?)(.*)$/);
      if (t && hit(t)) return true;
    }
    else if (cmd === "dd") { if (args.some((x) => /^of=/.test(x.w) && hit({ w: x.w.slice(3) }))) return true; }
    else if (cmd === "sed" || cmd === "gsed") { if ((hasFlag(/^-[A-Za-z]*i/) || hasFlag(/^--in-place/)) && ops.some(hit)) return true; }
    else if (cmd === "curl" || cmd === "wget") { const o = valueOf(/^(?:-[oO]|--output(?:-document)?=?)(.*)$/); if (o && hit(o)) return true; }
    else if (cmd === "tar") { const o = valueOf(/^(?:-C|--directory=?)(.*)$/); if (o && hit(o)) return true; }
    else if (cmd === "unzip") { const o = valueOf(/^-d(.*)$/); if (o && hit(o)) return true; }
    else if (cmd === "find") { if (mentions && (args.some((x) => x.w === "-delete") || args.some((x) => EXEC_FLAGS.has(x.w)) && args.some((x) => WRITE_ALL.has(base(x.w)) || WRITE_LAST.has(base(x.w)) || SHELLS.has(base(x.w))))) return true; }
    // a quoted command line handed to a program that runs it (`tmux new '...'`, `ssh h '...'`): look inside
    if (!NO_RECURSE.has(cmd) && !SHELLS.has(cmd) && !INLINE.has(cmd)) {
      for (const x of args) if (x.q && /\s/.test(x.w) && (BEADS_RE.test(x.w) || st.inBeads) && writesBeads(x.w, depth + 1, any, st)) return true;
    }
    pipeBeads = pipeBeads || mentions;
  }
  for (const inner of inners) if (writesBeads(inner, depth + 1, any, st)) return true;
  return false;
}

function mentionsBeads(text, depth = 0) {
  if (BEADS_RE.test(text)) return true;
  if (!/[.\\]|beads/i.test(text)) return false;
  if (depth > 6) return true;
  const probe = [];
  if (shellWords(text, probe).some((s) => s.words.some((x) => BEADS_RE.test(x.w) || dotComponentCouldBeBeads(x.w)))) return true;
  return probe.some((inner) => mentionsBeads(inner, depth + 1));
}

/** True when `.beads` is (or may be) a write target of the Bash command. See the block comment above. */
export function beadsWriteTarget(command) {
  const text = String(command || "");
  try {
    // `any`: the unquoted words mention `.beads` somewhere (a `.be""ads` or `$'\x2ebeads'` spelling counts too).
    if (!mentionsBeads(text)) return false;
    return writesBeads(dropHeredocData(text), 0, true, { inBeads: false });
  } catch {
    return BEADS_RE.test(text); // parser error: deny on doubt
  }
}
