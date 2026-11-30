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
    if (c === "<" && has && src[i + 1] !== "(" && src[i + 1] !== "<" && !/^\d+$/.test(tok)) pushTok();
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

// #18: programs that hand a quoted argument to a shell (`npm test -- --grep 'br close'` only passes text, so it is not here).
const STDIN_RUNNERS = new Set(["at", "batch", "crontab", "parallel"]);
const STRING_RUNNERS = new Set(["tmux", "screen", "ssh", "mosh", "at", "batch", "su", "sg", "runuser", "parallel", "watch", "script", "flock", "systemd-run", "dtach", "abduco", "crontab"]);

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
    const f = m[1] || toks[++k];
    if (f !== undefined) file = f;
  }
  return { args, file };
}

// P2-3: git reads a config file named by `include.path`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `HOME` or `XDG_CONFIG_HOME`, and an alias in it
// runs as a shell command. A Peer can write such a file with a file tool, so naming one is a doubt (deny); `/dev/null` is not.
const GIT_INCLUDE_KEY_RE = /^(?:-c)?include(?:if\..*)?\.path(?:=|$)/i;
const GIT_FILE_ENV_RE = /^(?:GIT_CONFIG_(?:GLOBAL|SYSTEM)|HOME|XDG_CONFIG_HOME)=(?!(?:\/dev\/null)?$)/;
const GIT_CONFIG_HINT_RE = /nclude|onfig/i;
const ENV_SETTERS = new Set(["export", "declare", "typeset", "readonly", "local"]);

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
// A head that runs the words after it as a command whatever else follows (`!env FOO=1 br` gets `close b1` appended to `br`, `!tmux new` runs what follows).
const isArgRunner = (b) => WRAPPERS.has(b) || STRING_RUNNERS.has(b);
function aliasTakesArgs(cmd) {
  // Fast path for the plain `word [-flag ...]` alias (most of them): no tokenizing.
  const plain = /^\s*([\w./+-]+)((?:\s+-[\w-]*)*)\s*$/.exec(cmd);
  if (plain) return isRunnerWord(base(plain[1]));
  const segs = tokenize(cmd);
  const last = segs[segs.length - 1];
  if (!last) return false;
  let i = 0;
  while (i < last.length && (/^[A-Za-z_]\w*=/.test(last[i]) || KEYWORDS.has(last[i]))) i++;
  if (i >= last.length) return false;
  const b = base(last[i]);
  if (!isRunnerWord(b)) return false;
  if (isArgRunner(b)) return true;
  // `npm exec`, `find ... -exec`: the word that takes the command is the last one.
  const pk = PKG_RUNNERS.get(b);
  const tail = last[last.length - 1];
  if ((pk && pk.includes(tail)) || (b === "find" && EXEC_FLAGS.has(tail))) return true;
  for (let k = i + 1; k < last.length; k++) if (last[k].charCodeAt(0) !== 45 && !/^[A-Za-z_]\w*=/.test(last[k])) return false;
  return true;
}

/**
 * PR3-04: the shell command lines a segment gives to git as an alias: `git -c alias.x='!br close b1' x`,
 * `git config [--global] alias.x '!br close b1'`, `GIT_CONFIG_PARAMETERS="'alias.x=!br close b1'" git x` (also git's own `'alias.x'='!..'`),
 * `GIT_CONFIG_VALUE_0='!br close b1'` (any segment, so also after `export`) and `FOO='!...' git --config-env=alias.x=FOO x`.
 * Only a value that starts with `!` runs a command. One pass over the words, linear. Returns `{ cmds, doubt }`: `doubt` is true for a route that
 * cannot be read here (`--config-env=alias.*` with a variable set earlier, `include.path`, an alias that is only a program name).
 * `ctx.envDoubt` is set when GIT_CONFIG_GLOBAL|SYSTEM, HOME or XDG_CONFIG_HOME is set before a command, and `ctx.sawGit` when a segment has `git`;
 * `beadCliCalls` denies when both happened (the two can sit in different segments: `export HOME=/tmp/x; git x`).
 * shortcut: an alias set by editing `.git/config` or `~/.gitconfig` with a file tool is not seen here (Peers have no Write there; the Bash
 * writes are the #14 class); neither is a repository chosen with `-C`, `--git-dir` or `GIT_DIR`.
 */
function gitAliasCommands(toks, ctx) {
  let git = false;
  let cfgEnv = false;
  let configWord = false; // `git config ...`: a bare `include.path` word is then a key
  let doubtGit = false; // needs git in the segment
  let keyIdx = -1; // `git config include.path ...`: index of the key word
  let readAtKey = false; // a read action (`--get`, `-l`, `--unset`) came before the key
  let writeOpt = false; // `--add`, `--replace-all`, `--comment`, `set`: a write whatever else is there
  let leadOk = true; // every word before `leadIdx` is an assignment, option, wrapper or `export`-like word; advanced only when asked, so the walk is linear
  let leadIdx = 0;
  let bang = null;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    const c0 = t.charCodeAt(0);
    if (t.indexOf("!") >= 0) (bang ??= []).push(k);
    // HOME, XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL|SYSTEM set before the command: git reads a config file from there (`H`, `X`, `G` first letters only, so a word costs one compare)
    if ((c0 === 72 || c0 === 88 || c0 === 71) && GIT_FILE_ENV_RE.test(t)) {
      while (leadOk && leadIdx < k) { if (isLeadWord(toks[leadIdx])) leadIdx++; else leadOk = false; }
      if (leadOk) ctx.envDoubt = true;
    }
    // every other word that matters is longer than 9 characters (`include.path`, `--config-env`, `GIT_CONFIG_KEY_0=x`); the length test keeps a short word cheap
    if (t.length > 9 && GIT_CONFIG_HINT_RE.test(t)) {
      if (t.startsWith("--config-env")) {
        cfgEnv = true;
        const v = t === "--config-env" ? toks[k + 1] ?? "" : t.startsWith("--config-env=") ? t.slice(13) : null;
        // `--config-env=alias.x=NAME`: NAME may hold a command set by an earlier `export`, so it is read as a doubt.
        if (v !== null && (/^alias\./i.test(v) || GIT_INCLUDE_KEY_RE.test(v))) doubtGit = true;
      } else if (GIT_INCLUDE_KEY_RE.test(t) && (toks[k - 1] === "-c" || t.startsWith("-c") || toks[k - 1] === "--config-env")) doubtGit = true;
      else if (configWord && keyIdx < 0 && GIT_INCLUDE_KEY_RE.test(t)) { keyIdx = k; }
      else if (/^GIT_CONFIG_KEY_\d+=include(?:if\..*)?\.path$/i.test(t)) doubtGit = true;
    }
    if (t === "config") configWord = true;
    else if (t === "set") writeOpt = true;
    else if (c0 === 45) {
      if (keyIdx < 0 && toks[k - 1] !== "--comment" && (t.startsWith("--get") || t === "--list" || t === "-l" || t.startsWith("--unset"))) readAtKey = true;
      else if (t === "--add" || t === "--replace-all" || t === "--comment") writeOpt = true;
    }
    if (!git && t.endsWith("git") && base(t) === "git") git = true;
  }
  if (git) ctx.sawGit = true;
  // `git config include.path <file>` writes; only a read action before the key and at most one word after it (a value pattern) is a read.
  if (keyIdx >= 0) {
    let after = 0;
    for (let k = keyIdx + 1; k < toks.length; k++) if (toks[k].charCodeAt(0) !== 45) after++;
    if (writeOpt || !readAtKey || after > 1) doubtGit = true;
  }
  if (!bang && !doubtGit) return NO_ALIAS;
  const cmds = [];
  for (const k of bang ?? []) {
    const t = toks[k];
    // GIT_CONFIG_PARAMETERS holds `'alias.y=!cmd'` or git's own `'alias.y'='!cmd'`; read them from any segment. The key is bounded: no rescan of a long word.
    const p = /^GIT_CONFIG_PARAMETERS=(.*)$/s.exec(t);
    if (p) { for (const m of p[1].matchAll(/alias\.[^=\s']{0,100}'?=+'?!([^']*)/gi)) cmds.push(m[1]); continue; }
    // GIT_CONFIG_VALUE_<n>=!cmd is an alias value whatever the segment (`export GIT_CONFIG_VALUE_0='!..'; GIT_CONFIG_COUNT=1 ... git x`).
    if (/^GIT_CONFIG_VALUE_\d+=!/.test(t)) { cmds.push(t.slice(t.indexOf("=") + 2)); continue; }
    if (!git) continue;
    // `-c alias.x=!cmd` / `-calias.x=!cmd` only; a commit message that looks like `alias.x=!cmd` is not one (P3-1).
    const m = /^-calias\.[^=\s]+=!(.*)$/is.exec(t) || (toks[k - 1] === "-c" ? /^alias\.[^=\s]+=!(.*)$/is.exec(t) : null)
      // `NAME=!cmd` is read only where git can take it from the environment: with `--config-env` (P3-1).
      || (cfgEnv ? /^[A-Za-z_]\w*=!(.*)$/s.exec(t) : null);
    if (m) cmds.push(m[1]);
    else if (t[0] === "!" && k > 0 && /^alias\.[^=\s]+$/i.test(toks[k - 1])) cmds.push(t.slice(1));
  }
  const doubtAlias = cmds.some(aliasTakesArgs);
  return { cmds, doubt: doubtAlias || (doubtGit && git) };
}

function scanSegment(toks, out, depth, ctx) {
  const alias = gitAliasCommands(toks, ctx);
  for (const cmd of alias.cmds) scan(cmd, out, depth + 1, ctx);
  if (alias.doubt) out.push({ cli: "git", sub: "config-doubt", rest: [], doubt: true });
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
        if (shell) scan(x, out, depth + 1, ctx);
        else looseScan(x, out, depth + 1);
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
      // PR3-02, PR3V-03/04: `at -f job.sh now`, `at -mf job.sh now`, `batch -f job.sh`, `crontab job.cron`, also behind a wrapper
      // (`sudo at -f ...`): the job runs the file later, so read it like `bash job.sh`. Once per segment.
      if (!schedDone && !t.startsWith("-") && (b === "at" || b === "batch" || b === "crontab")) {
        schedDone = true;
        ctx.full = true; // the job text may also come from stdin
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
      if (wrapped || t.startsWith("-")) continue; // wrapper options and their values: keep looking
      // An ordinary program. A path (`./x.sh`, `/tmp/x`) is a script to read (RR2-05).
      if (TEXT_CMDS.has(b)) return;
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
  const ctx = { cwd: opts.cwd || process.cwd(), files: new Set(), reads: 0, full: false, runsFile: false, envDoubt: false, sawGit: false };
  try {
    scan(text, out, 0, ctx);
    // R5 P2-4: HOME, XDG_CONFIG_HOME or GIT_CONFIG_GLOBAL|SYSTEM was set and git runs somewhere in the command (maybe in another segment): deny on doubt.
    if (ctx.envDoubt && ctx.sawGit) out.push({ cli: "git", sub: "config-doubt", rest: [], doubt: true });
    if (ctx.full || (ctx.runsFile && WRITES_FILE_RE.test(text))) looseScan(text, out, 0);
  } catch {
    try { looseScan(text, out, 0); } catch { /* the caller denies or allows on its own rule */ }
  }
  return out;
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

/** Could the word name `.beads` once the shell expands it? (a `$VAR` or `$(...)` at the start of a path, or a glob that matches `.beads`) */
function doubtful(w) {
  const i = w.search(/[$`]/);
  if (i >= 0) {
    const pre = w.slice(0, i);
    if (pre === "" || /^(?:\.{1,2}\/)+$/.test(pre) || (!/^[/~]/.test(pre) && pre.endsWith("/"))) return true;
  }
  // `*` does not match a leading dot, so only a component that starts with a literal dot can expand to `.beads`
  return w.split("/").some((c) => c.startsWith(".") && /[*?[]/.test(c) && globMatches(c, ".beads"));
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
    if (c === "'") { const j = src.indexOf("'", i + 1); const e = j < 0 ? src.length : j; w += src.slice(i + 1, e); has = true; quoted = true; i = e + 1; continue; }
    if (c === '"') {
      i++; has = true; quoted = true;
      while (i < src.length && src[i] !== '"') { if (src[i] === "\\" && i + 1 < src.length) { w += src[i + 1]; i += 2; } else w += src[i++]; }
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

function writesBeads(src, depth, any, st) {
  if (typeof src !== "string" || !src || depth > 6) return depth > 6;
  const inners = [];
  let pipeBeads = false;
  for (const { words, sepBefore } of shellWords(src, inners)) {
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
    else if (INLINE.has(cmd)) { if (((mentions || st.inBeads) && args.some((x) => INLINE.get(cmd).test(x.w))) || args.some((x) => /^<</.test(x.w))) return true; }
    else if (SHELLS.has(cmd)) {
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

/** True when `.beads` is (or may be) a write target of the Bash command. See the block comment above. */
export function beadsWriteTarget(command) {
  const text = String(command || "");
  try {
    // `any`: the unquoted words mention `.beads` somewhere (a `.be""ads` spelling counts too).
    const probe = [];
    const any = shellWords(text, probe).some((s) => s.words.some((x) => BEADS_RE.test(x.w) || (x.w.includes(".") && doubtful(x.w)))) || BEADS_RE.test(text);
    if (!any) return false;
    return writesBeads(dropHeredocData(text), 0, true, { inBeads: false });
  } catch {
    return BEADS_RE.test(text); // parser error: deny on doubt
  }
}
