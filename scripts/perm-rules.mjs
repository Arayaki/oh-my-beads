#!/usr/bin/env node

/**
 * oh-my-beads: the user's own Bash permission rules (`permissions.deny` / `permissions.ask` in the Claude Code settings),
 * read by the hook itself.
 *
 * Why: with `enforce.fence: "on"` the hook rewrites a Peer's Bash command into the fence form. Claude Code evaluates permission
 * rules against the REWRITTEN command (hooks docs, PreToolUse `updatedInput`), so `Bash(rm *)` in `deny` never sees `rm`: it sees
 * `python3 -W ignore '<fence>' ... -- bash -c 'rm ...'`. There is no way to pass `updatedInput` and keep the rules on the original
 * text. So the hook applies the deny and ask rules to the original command first and answers `deny` or `ask` itself.
 *
 * What it reads (a settings file that is missing or not JSON is skipped):
 *   user     `$CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`
 *   project  `<project>/.claude/settings.json` and `settings.local.json`
 *   managed  `/etc/claude-code/managed-settings.json`, `/etc/claude-code/managed-settings.d/*.json`,
 *            `/Library/Application Support/ClaudeCode/managed-settings.json`
 * shortcut: not read: command-line rules (`--disallowedTools`, `--settings`, SDK `canUseTool`), rules in `~/.claude.json`,
 * the Windows managed path. Matching follows the permissions docs (wildcards, `:*`, compound commands, stripped wrappers) and
 * errs towards matching: a deny or ask rule that is read too wide costs a prompt, one read too narrow is a skipped rule.
 */

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";

const readJson = (p) => { try { return JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { return null; } }; // Claude Code reads a file with a BOM

export function settingsFiles(projectDir) {
  const cfg = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const files = [join(cfg, "settings.json")];
  if (projectDir) files.push(join(projectDir, ".claude", "settings.json"), join(projectDir, ".claude", "settings.local.json"));
  files.push("/etc/claude-code/managed-settings.json", "/Library/Application Support/ClaudeCode/managed-settings.json");
  try {
    for (const f of readdirSync("/etc/claude-code/managed-settings.d").sort()) if (f.endsWith(".json")) files.push(join("/etc/claude-code/managed-settings.d", f));
  } catch { /* none */ }
  return files;
}

/** @returns {{deny: {rule:string, pattern:string|null, file:string}[], ask: {rule:string, pattern:string|null, file:string}[]}} pattern null = the whole tool */
export function bashRules(projectDir, files = settingsFiles(projectDir)) {
  const out = { deny: [], ask: [] };
  for (const file of files) {
    const perm = readJson(file)?.permissions;
    if (!perm || typeof perm !== "object") continue;
    for (const kind of ["deny", "ask"]) {
      if (!Array.isArray(perm[kind])) continue;
      for (const r of perm[kind]) {
        if (typeof r !== "string") continue;
        const m = /^(Bash|Monitor)(?:\((.*)\))?$/s.exec(r.trim());
        if (m) out[kind].push({ rule: r.trim(), pattern: m[2] === undefined || m[2] === "*" ? null : m[2], file });
      }
    }
  }
  return out;
}

/** One `Bash(<pattern>)` pattern against one command text (docs: wildcard patterns). Linear two-pointer glob, no regex (a rule with many `*` cannot hang the hook). */
export function matchBashPattern(pattern, text) {
  if (pattern === null) return true;
  let p = pattern.replace(/\s+/g, " ");
  if (p.endsWith(":*")) p = `${p.slice(0, -2)} *`;
  if (p.endsWith(" *") && !p.slice(0, -2).includes("*")) {
    const base = p.slice(0, -2);
    return text === base || text.startsWith(`${base} `);
  }
  let i = 0, j = 0, star = -1, mark = 0;
  while (i < text.length) {
    if (j < p.length && p[j] === "*") { star = j++; mark = i; }
    else if (j < p.length && p[j] === text[i]) { i++; j++; }
    else if (star >= 0) { j = star + 1; i = ++mark; }
    else return false;
  }
  while (j < p.length && p[j] === "*") j++;
  return j === p.length;
}

const SEP = new Set(["&", "|", ";", "\n", "(", ")", "{", "}"]);

/** True when any settings file has a Bash deny or ask rule. */
export function hasBashRules(projectDir, files) {
  const r = bashRules(projectDir, files);
  return r.deny.length + r.ask.length > 0;
}

/** Split on unquoted separators; return the pieces plus the bodies of `$(...)` and backticks (also inside double quotes). */
function pieces(cmd, depth = 0) {
  const out = [];
  let cur = "", q = null;
  const flush = () => { if (cur.trim()) out.push(cur.trim()); cur = ""; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\" && q !== "'") { cur += c + (cmd[i + 1] ?? ""); i++; continue; }
    if (q) { if (c === q) q = null; cur += c; continue; } // substitutions inside double quotes are read below
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === "&" && (cmd[i - 1] === ">" || cmd[i - 1] === "<" || cmd[i + 1] === ">")) { cur += c; continue; } // `2>&1`, `>&2`, `&>file` are redirections
    if (SEP.has(c)) { flush(); continue; }
    cur += c;
  }
  flush();
  if (depth < 4 && cmd.includes("$(") || cmd.includes("`")) {
    for (const m of cmd.matchAll(/\$\(([^()]*(?:\([^()]*\)[^()]*)*)\)|`([^`]*)`/g)) out.push(...pieces(m[1] ?? m[2], depth + 1));
  }
  return out;
}

/** The words of one piece the way the shell sees them: quotes and backslashes removed, any whitespace (space, tab) a separator. `ec""ho`, `"echo"`, `\echo` are `echo`. */
function words(piece) {
  const out = [];
  let cur = null, q = null;
  for (let i = 0; i < piece.length; i++) {
    const c = piece[i];
    if (q) {
      if (c === q) q = null;
      else if (c === "\\" && q === '"' && i + 1 < piece.length) { if ("$`\"\\\n".includes(piece[i + 1])) cur += piece[++i]; else cur += c; } // inside "...": only \$ \` \" \\ and \newline are escapes; `\_` keeps its backslash for env -S
      else cur += c;
      continue;
    }
    if (c === "\\") { if (i + 1 < piece.length) { cur = (cur ?? "") + piece[++i]; } continue; }
    if (c === "'" || c === '"') { q = c; cur ??= ""; continue; }
    if (c === "$" && piece[i + 1] === "'") continue; // $'..' : the shell runs what is inside
    if (c === " " || c === "\t" || c === "\n" || c === "\r") { if (cur !== null) out.push(cur); cur = null; continue; }
    cur = (cur ?? "") + c;
  }
  if (cur !== null) out.push(cur);
  return out;
}

const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "coproc"]);
const REDIR = /^[0-9]*(?:>>?|<<?<?|&>>?|>&|<&|<>)/;
const SAFE_ENV = /^[A-Za-z_][A-Za-z0-9_]*=/;
// wrapper -> options that take a value (`-u root`); the other options are one word. Each runs its argument as the actual command.
const WRAPPER_OPTS = {
  env: new Set(["-u", "-C", "-S", "--unset", "--chdir", "--split-string"]), sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U", "--user", "--group", "--host", "--prompt", "--chdir"]),
  doas: new Set(["-u", "-C"]), exec: new Set(["-a"]), time: new Set(["-f", "-o", "--format", "--output"]), command: new Set(), builtin: new Set(), noglob: new Set(),
  nice: new Set(["-n", "--adjustment"]), nohup: new Set(), stdbuf: new Set(["-i", "-o", "-e"]), timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  setsid: new Set(), ionice: new Set(["-c", "-n", "-p", "-P", "-u"]), xargs: new Set(),
};

const envSplitWords = (v) => words(v.replace(/\\_/g, " "));

/** Strip leading redirections, assignments, shell keywords, a directory on the command word and wrappers; every intermediate form is a candidate. */
function forms(piece) {
  const out = new Set();
  let w = words(piece);
  const add = () => { if (w.length) out.add(w.join(" ")); };
  add();
  for (let guard = 0; guard < 24 && w.length; guard++) {
    const before = w.length;
    const first = w[0];
    if (REDIR.test(first)) { w = w.slice(/^[0-9]*(?:>>?|<<?<?|&>>?|>&|<&|<>)$/.test(first) ? 2 : 1); add(); continue; }
    if (SAFE_ENV.test(first) || KEYWORDS.has(first)) { w = w.slice(1); add(); continue; }
    if (first.includes("/") && !first.startsWith("-")) { w = [first.slice(first.lastIndexOf("/") + 1), ...w.slice(1)]; add(); continue; }
    const opts = WRAPPER_OPTS[first];
    if (opts) {
      let k = 1;
      while (k < w.length) {
        const x = w[k];
        if (x === "--") { k++; break; }
        if (x === "-v" || x === "-V") { if (first === "command") { k = w.length; break; } }
        if (x.startsWith("-") && x.length > 1) {
          // The -S value is a command line; env reads `\_` in it as a blank. GNU env takes any prefix of --split-string (`--s`, `--split`, `--split-str`), in `--s=VALUE` or `--s VALUE` form.
          const long = first === "env" ? /^--(s[a-z-]*)(?:=(.*))?$/s.exec(x) : null;
          const isLong = !!long && "split-string".startsWith(long[1]);
          if (first === "env" && (/^-[A-Za-z]*S$/.test(x) || (isLong && long[2] === undefined)) && w[k + 1] !== undefined) { w = [first, ...envSplitWords(w[k + 1]), ...w.slice(k + 2)]; k = 1; continue; }
          const att = first === "env" ? /^-[A-Za-z]*S(.+)$/s.exec(x) ?? (isLong && long[2] !== undefined ? [x, long[2]] : null) : null; // `-S'rm x'`, `-iS'rm x'`, `--split-string='rm x'`, `--s='rm x'`
          if (att) { w = [first, ...envSplitWords(att[1]), ...w.slice(k + 1)]; k = 1; continue; }
          if (opts.has(x)) { k += 2; continue; }
          k++;
          continue;
        }
        if (first === "timeout" && /^\d/.test(x)) { k++; break; }
        if (first === "env" && SAFE_ENV.test(x)) { k++; continue; }
        break;
      }
      if (first === "command" && w[1] && (w[1] === "-v" || w[1] === "-V")) break; // `command -v x` only looks a name up
      w = w.slice(k);
      add();
      continue;
    }
    if (w.length === before) break;
  }
  return out;
}

/** Every text a rule is tried on: the whole command (raw and normalised), each sub-command, and each of those with wrappers stripped. No here-document stripping: a body line that looks like a command is tried too (a false match costs a prompt, a skipped one a leak). */
export function candidates(command, limit = 5000) {
  const set = new Set([command.trim()]);
  const variants = command.includes("\\\n") ? [command.replace(/\\\n/g, ""), command.replace(/\\\n/g, " ")] : [command];
  let n = 0;
  for (const text of variants) {
    for (const p of pieces(text)) {
      if (++n > limit) return null; // too many pieces to check against the rules
      set.add(p);
      for (const f of forms(p)) set.add(f);
    }
  }
  return [...set].filter(Boolean);
}

/**
 * The user's rule that decides this Bash command: deny wins over ask (Claude Code's own order). A command with more than 5000 pieces is
 * not read: with any rule present it is an `ask` (the answer is "I could not check it").
 * @returns {null | {decision:"deny"|"ask", rule:string, file:string}}
 */
export function userBashVerdict(command, projectDir, files) {
  const rules = bashRules(projectDir, files);
  if (!rules.deny.length && !rules.ask.length) return null; // no Bash rule: nothing to parse
  const texts = candidates(command);
  if (texts === null) return { decision: "ask", rule: "(command too long to check against your rules)", file: "" };
  for (const kind of ["deny", "ask"]) {
    for (const r of rules[kind]) {
      if (texts.some((t) => matchBashPattern(r.pattern, t))) return { decision: kind, rule: r.rule, file: r.file };
    }
  }
  return null;
}
