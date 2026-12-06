#!/usr/bin/env node

/**
 * Read-only JSONL transcript query helper for Supervisor and Eval debugging.
 * Solves Claude Grep `[Omitted long matching line]` truncation on single-line JSONL records.
 *
 * Usage:
 *   node scripts/transcript-query.mjs --file <path> [--grep <regex>] [--role assistant|user|tool] [--usage] [--limit 50] [--max-chars 400] [--raw] [--json]
 */

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { isRegularFile } from "./helpers.mjs";
import { redactString } from "./redact.mjs";
import { harvestTranscript } from "./telemetry-harvest.mjs";

function extractText(entry) {
  if (!entry || typeof entry !== "object") return "";
  const msg = entry.message && typeof entry.message === "object" ? entry.message : entry;
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part?.type === "text" && typeof part.text === "string") return part.text;
        if (part?.type === "tool_use") return `[tool_use:${part.name}] ${JSON.stringify(part.input || {})}`;
        if (part?.type === "tool_result") return `[tool_result] ${typeof part.content === "string" ? part.content : JSON.stringify(part.content || "")}`;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (typeof entry.content === "string") return entry.content;
  return JSON.stringify(entry);
}

function entryRole(entry) {
  const r = entry?.message?.role || entry?.role || entry?.type || "unknown";
  return String(r).toLowerCase();
}

/**
 * Query a JSONL transcript safely with optional role filter, regex grep, truncation, and redaction.
 * @param {string} filePath
 * @param {{ grep?: string, role?: string, limit?: number, maxChars?: number, raw?: boolean, usage?: boolean }} [opts]
 */
export function queryTranscript(filePath, opts = {}) {
  if (!filePath || !isRegularFile(filePath)) {
    return { ok: false, error: `Transcript not found or not a regular file: ${filePath}` };
  }
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 50;
  const maxChars = Number.isInteger(opts.maxChars) && opts.maxChars > 0 ? opts.maxChars : 400;
  const roleFilter = opts.role ? String(opts.role).toLowerCase() : null;
  let re = null;
  if (opts.grep) {
    try { re = new RegExp(opts.grep, "i"); } catch (e) {
      return { ok: false, error: `Invalid --grep regex: ${e.message}` };
    }
  }

  const text = readFileSync(filePath, "utf8");
  const lines = text.split("\n");
  const matches = [];
  let totalLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    totalLines += 1;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const role = entryRole(entry);
    if (roleFilter && role !== roleFilter) continue;
    const rawContent = extractText(entry);
    const content = opts.raw ? rawContent : redactString(rawContent);
    if (re && !re.test(content)) continue;
    matches.push({
      line: i + 1,
      role,
      model: entry?.message?.model || entry?.model || null,
      snippet: content.length > maxChars ? `${content.slice(0, maxChars)}...` : content,
    });
    if (matches.length >= limit) break;
  }

  const out = {
    ok: true,
    file: filePath,
    total_lines: totalLines,
    matched: matches.length,
    matches,
  };
  if (opts.usage) {
    out.usage = harvestTranscript(filePath);
  }
  return out;
}

function parseCli(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        out[k] = next;
        i += 1;
      } else {
        out[k] = true;
      }
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseCli(process.argv.slice(2));
  const res = queryTranscript(args.file, {
    grep: args.grep,
    role: args.role,
    limit: args.limit ? parseInt(args.limit, 10) : 50,
    maxChars: args["max-chars"] ? parseInt(args["max-chars"], 10) : 400,
    raw: Boolean(args.raw),
    usage: Boolean(args.usage),
  });
  if (!res.ok) {
    console.error(res.error);
    process.exit(1);
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else {
    for (const m of res.matches) {
      console.log(`L${m.line} [${m.role}${m.model ? `/${m.model}` : ""}] ${m.snippet.replace(/\n/g, " ")}`);
    }
    if (res.usage) {
      console.log(`\nUSAGE: turns=${res.usage.api_turns} in=${res.usage.input_tokens} out=${res.usage.output_tokens} cache_read=${res.usage.cache_read_input_tokens} cache_write=${res.usage.cache_creation_input_tokens} hit=${res.usage.cache_hit_ratio ?? "n/a"} est_usd=$${res.usage.est_cost_usd}`);
    }
  }
}
