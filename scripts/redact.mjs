#!/usr/bin/env node

/**
 * Privacy-by-default secret & PII redactor for oh-my-beads telemetry, logs,
 * and Supervisor transcript copies.
 *
 * Host-pure: zero top-level mutable state, deeply frozen rule tables.
 */

export const REDACT_RULES = Object.freeze([
  Object.freeze({
    name: "pem_private_key",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED:PEM_KEY]",
  }),
  Object.freeze({
    name: "anthropic_key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
    replacement: "[REDACTED:ANTHROPIC_KEY]",
  }),
  Object.freeze({
    name: "openai_key",
    pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: "[REDACTED:API_KEY]",
  }),
  Object.freeze({
    name: "github_token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  }),
  Object.freeze({
    name: "aws_access_key",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED:AWS_KEY]",
  }),
  Object.freeze({
    name: "google_api_key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replacement: "[REDACTED:GOOGLE_KEY]",
  }),
  Object.freeze({
    name: "slack_token",
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replacement: "[REDACTED:SLACK_TOKEN]",
  }),
  Object.freeze({
    name: "stripe_key",
    pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
    replacement: "[REDACTED:STRIPE_KEY]",
  }),
  Object.freeze({
    name: "jwt_token",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[REDACTED:JWT]",
  }),
  Object.freeze({
    name: "bearer_token",
    pattern: /(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
    replacement: "$1[REDACTED:BEARER]",
  }),
  Object.freeze({
    name: "basic_auth_url",
    pattern: /\b(https?:\/\/)([^:\s/@"']{1,64}):([^@\s/"']{1,128})@/gi,
    replacement: "$1[REDACTED:USER]:[REDACTED:PASS]@",
  }),
  Object.freeze({
    name: "env_secret_assignment",
    pattern: /(["']?(?:[A-Za-z0-9_]*?(?:API_?KEY|SECRET_?KEY|SECRET|ACCESS_?TOKEN|AUTH_?TOKEN|REFRESH_?TOKEN|PRIVATE_?KEY|PASSWORD|PASSWD|CLIENT_?SECRET))["']?\s*[:=]\s*["']?)([^\s"',;}\n]{6,})(["']?)/gi,
    replacement: "$1[REDACTED:SECRET]$3",
  }),
]);

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SECRET_KEY_RE = /(?:api_?key|secret_?key|secret|access_?token|auth_?token|refresh_?token|private_?key|password|passwd|client_?secret)/i;

/**
 * Scrub secrets (and optionally email PII) from a string.
 * Non-string inputs are returned unchanged.
 * @param {string} text
 * @param {{ redactEmails?: boolean }} [opts]
 * @returns {string}
 */
export function redactString(text, opts = {}) {
  if (typeof text !== "string" || text.length === 0) return text;
  const redactEmails = opts.redactEmails !== false;
  let out = text;
  for (const rule of REDACT_RULES) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  if (redactEmails) {
    out = out.replace(EMAIL_RE, "[REDACTED:EMAIL]");
  }
  return out;
}

/**
 * Deeply clone and redact all string leaves in a JSON-like value.
 * Guards against circular references via a call-local WeakSet.
 * @param {unknown} val
 * @param {{ redactEmails?: boolean }} [opts]
 * @returns {unknown}
 */
export function redactObject(val, opts = {}) {
  const seen = new WeakSet();
  const walk = (node) => {
    if (typeof node === "string") return redactString(node, opts);
    if (!node || typeof node !== "object") return node;
    if (seen.has(node)) return "[CIRCULAR]";
    seen.add(node);
    if (Array.isArray(node)) return node.map(walk);
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === "string" && SECRET_KEY_RE.test(k) && v.length >= 4 && !/^\[REDACTED:|^\[CIRCULAR\]$/.test(v)) {
        out[k] = "[REDACTED:SECRET]";
      } else {
        out[k] = walk(v);
      }
    }
    return out;
  };
  return walk(val);
}

/**
 * Redact a JSONL text blob line-by-line, preserving non-secret lines byte-for-byte
 * and keeping JSONL validity intact.
 * @param {string} content
 * @param {{ redactEmails?: boolean }} [opts]
 * @returns {string}
 */
export function redactJsonlContent(content, opts = {}) {
  if (typeof content !== "string" || content.length === 0) return content;
  const lines = content.split("\n");
  const out = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) {
      out[i] = line;
      continue;
    }
    const scrubbed = redactString(line, opts);
    if (scrubbed === line) {
      out[i] = line;
      continue;
    }
    try {
      const parsed = JSON.parse(line);
      out[i] = JSON.stringify(redactObject(parsed, opts));
    } catch {
      out[i] = scrubbed;
    }
  }
  return out.join("\n");
}
