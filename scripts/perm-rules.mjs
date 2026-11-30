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

const readJson = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };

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

const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** One `Bash(<pattern>)` pattern against one command text (docs: wildcard patterns). */
export function matchBashPattern(pattern, text) {
  if (pattern === null) return true;
  const p = pattern.endsWith(":*") ? `${pattern.slice(0, -2)} *` : pattern;
  if (p.endsWith(" *") && !p.slice(0, -2).includes("*")) return new RegExp(`^${esc(p.slice(0, -2))}(?: .*)?$`, "s").test(text);
  return new RegExp(`^${p.split("*").map(esc).join(".*")}$`, "s").test(text);
}

const SEP = new Set(["&", "|", ";", "\n", "(", ")", "{", "}"]);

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
    if (SEP.has(c)) { flush(); continue; }
    cur += c;
  }
  flush();
  if (depth < 4) {
    for (const m of cmd.matchAll(/\$\(([^()]*(?:\([^()]*\)[^()]*)*)\)|`([^`]*)`/g)) out.push(...pieces(m[1] ?? m[2], depth + 1));
  }
  return out;
}

const KEYWORD = /^(?:do|then|else|elif|if|while|until|!)\s+/;
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S*)\s+/;
const WRAPPERS = [/^timeout\s+(?:-[sk]\s+\S+\s+|--?[A-Za-z][\w-]*(?:=\S+)?\s+)*\d\S*\s+/, /^time\s+/, /^nice\s+(?:-n\s*-?\d+\s+|-\d+\s+)?/, /^nohup\s+/, /^stdbuf\s+(?:-\S+\s+)*/, /^(?:command|builtin|noglob)\s+(?!-v)/, /^xargs\s+(?!-)/];

/** The command text a rule can match: leading assignments and the fixed wrapper set stripped (deny and ask rules match past any assignment). */
function stripped(piece) {
  let s = piece;
  for (let i = 0; i < 12; i++) {
    const before = s;
    s = s.replace(KEYWORD, "");
    s = s.replace(ENV_ASSIGN, "");
    for (const w of WRAPPERS) s = s.replace(w, "");
    if (s === before) break;
  }
  return s.trim();
}

/** Every text a rule is tried on: the whole command, each sub-command, and each of those with wrappers stripped. */
export function candidates(command) {
  const set = new Set([command.trim()]);
  // a here-document body is data, not commands (`git commit -F - <<EOF ... EOF`)
  const text = command.replace(/(<<-?[ \t]*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3(?=\n|$)/g, "$1");
  for (const p of pieces(text)) { set.add(p); set.add(stripped(p)); }
  return [...set].filter(Boolean);
}

/**
 * The user's rule that decides this Bash command: deny wins over ask (Claude Code's own order).
 * @returns {null | {decision:"deny"|"ask", rule:string, file:string}}
 */
export function userBashVerdict(command, projectDir, files) {
  const rules = bashRules(projectDir, files);
  const texts = candidates(command);
  for (const kind of ["deny", "ask"]) {
    for (const r of rules[kind]) {
      if (texts.some((t) => matchBashPattern(r.pattern, t))) return { decision: kind, rule: r.rule, file: r.file };
    }
  }
  return null;
}
