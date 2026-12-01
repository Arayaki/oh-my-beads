#!/usr/bin/env node

/**
 * oh-my-beads MCP start check (doctor omb A4, setup omb A4): start the beads-village server exactly as `.mcp.json` says,
 * send `initialize` and `tools/list` over stdio, print ONE JSON line and exit.
 *
 *   node mcp-probe.mjs [--mcp-json <file>] [--timeout <seconds, default 30>]
 *   {"ok":true,"server":"beads-village","version":"<x.y.z>","protocol":"...","tools":<n>}
 *   {"ok":false,"reason":"..."}                      exit 1
 *
 * ok needs serverInfo.name === "beads-village" and a non-empty tools/list. `--version` is not a start check: the server
 * has no flag handling, so it exits 0 and prints nothing. The probe starts the server in its own working directory (cwd) and
 * kills it afterwards. The package comes from the npm registry (`.mcp.json`), so the machine needs npx, python3 3.10+ and br.
 */

import { readFileSync } from "fs";
import { dirname, join } from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; };
const mcpJson = arg("--mcp-json", join(HERE, "..", ".mcp.json"));
const timeoutMs = Math.max(1, Number(arg("--timeout", "30")) || 30) * 1000;

function fail(reason, child) {
  try { child?.kill("SIGKILL"); } catch { /* already gone */ }
  console.log(JSON.stringify({ ok: false, reason }));
  process.exit(1);
}

let server;
try {
  server = JSON.parse(readFileSync(mcpJson, "utf8")).mcpServers?.["beads-village"];
  if (!server?.command) throw new Error("no mcpServers.beads-village.command");
} catch (e) {
  fail(`cannot read ${mcpJson}: ${e.message}`);
}

const env = { ...process.env };
for (const [k, v] of Object.entries(server.env || {})) env[k] = String(v).replace(/\$\{CLAUDE_PROJECT_DIR\}/g, process.cwd());
const child = spawn(server.command, server.args || [], { env, stdio: ["pipe", "pipe", "pipe"] });
let stderr = "";
child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-400); });
child.on("error", (e) => fail(`cannot start ${server.command}: ${e.message}`));
child.on("exit", (code) => { if (!done) fail(`server exited (${code}) before it answered: ${stderr.trim().split("\n").pop() || "no output"}`); });
const timer = setTimeout(() => fail(`no answer within ${timeoutMs / 1000} s: ${stderr.trim().split("\n").pop() || "no output"}`, child), timeoutMs);

let done = false;
let buf = "";
let info = null;
const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
child.stdout.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.id === 1) {
      info = m.result || {};
      send({ method: "notifications/initialized" });
      send({ id: 2, method: "tools/list", params: {} });
    } else if (m.id === 2) {
      const tools = m.result?.tools?.length || 0;
      const name = info?.serverInfo?.name;
      done = true;
      clearTimeout(timer);
      const ok = name === "beads-village" && tools > 0;
      console.log(JSON.stringify(ok
        ? { ok: true, server: name, version: info.serverInfo.version, protocol: info.protocolVersion, tools }
        : { ok: false, reason: `serverInfo.name=${JSON.stringify(name)}, tools=${tools} (want beads-village and more than 0)` }));
      child.kill("SIGKILL");
      process.exit(ok ? 0 : 1);
    }
  }
});
send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "omb-probe", version: "1" } } });
