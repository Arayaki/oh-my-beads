#!/usr/bin/env node

/**
 * Wave 4 Telemetry, Redaction, Shadow Mode & Transcript Harvester tests.
 * Usage: node test/telemetry.test.mjs
 */

import { spawnSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { setup, test, assert, finish, ROOT } from "./helpers.mjs";
import { redactString, redactObject, redactJsonlContent } from "../scripts/redact.mjs";
import { appendTelemetry, computePercentiles, extractRuleId, summarizeTelemetry } from "../scripts/telemetry.mjs";
import { estimateCostUsd, harvestSession, harvestTranscript } from "../scripts/telemetry-harvest.mjs";
import { queryTranscript } from "../scripts/transcript-query.mjs";
import { ccHost } from "../scripts/core/host.mjs";
import { handle as enforceHandle } from "../scripts/core/pre-tool-enforcer.mjs";
import { handle as postHandle } from "../scripts/core/post-tool-verifier.mjs";
import { handle as failHandle } from "../scripts/core/post-tool-use-failure.mjs";
import { copyTranscripts } from "../scripts/supervisor-launch.mjs";
import { getProjectStateRoot } from "../scripts/state-tools/resolve-state-dir.mjs";

setup();

test("redactString scrubs API keys, Bearer, JWT, PEM, basic-auth URLs, .env secrets, and emails", () => {
  const sample = [
    "ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
    "OPENAI=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    "GH=ghp_1234567890abcdefghijklmnopqrstuv",
    "AWS=AKIAIOSFODNN7EXAMPLE",
    "Authorization: Bearer super_secret_bearer_token_999",
    "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi789",
    "url=https://admin:s3cr3tp4ss@internal.example.com/db",
    "contact=alice.smith@example.com",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAnotsafe\n-----END RSA PRIVATE KEY-----",
  ].join("\n");

  const scrubbed = redactString(sample);
  assert(!scrubbed.includes("sk-ant-api03"), "Anthropic key leaked");
  assert(!scrubbed.includes("sk-proj-"), "OpenAI key leaked");
  assert(!scrubbed.includes("ghp_123456"), "GitHub token leaked");
  assert(!scrubbed.includes("AKIAIOSFODNN7EXAMPLE"), "AWS key leaked");
  assert(!scrubbed.includes("super_secret_bearer_token"), "Bearer token leaked");
  assert(!scrubbed.includes("eyJhbGciOiJIUzI1NiJ9"), "JWT leaked");
  assert(!scrubbed.includes("s3cr3tp4ss"), "Basic auth pass leaked");
  assert(!scrubbed.includes("alice.smith@example.com"), "Email leaked");
  assert(!scrubbed.includes("MIIEpAIBAAKCAQEAnotsafe"), "PEM key leaked");
  assert(scrubbed.includes("[REDACTED:PEM_KEY]"), "PEM placeholder missing");

  const clean = "normal log line: npm test => exit 0 (12ms)";
  assert(redactString(clean) === clean, "clean text altered unexpectedly");
});

test("redactObject handles nested objects, JSON secret keys, and circular references safely", () => {
  const obj = { nested: { token: "Bearer abcdefghijklmnop", api_key: "secret123456", password: "mysecretpass" } };
  obj.self = obj;
  const out = redactObject(obj);
  assert(!out.nested.token.includes("abcdefghijklmnop"), "nested token not redacted");
  assert(out.nested.api_key === "[REDACTED:SECRET]", `api_key leaked: ${out.nested.api_key}`);
  assert(out.nested.password === "[REDACTED:SECRET]", `password leaked: ${out.nested.password}`);
  assert(out.self === "[CIRCULAR]", "circular ref not guarded");
  const jsonStr = redactString('{"api_key":"secret123456","password":"mysecretpass"}');
  assert(!jsonStr.includes("secret123456") && !jsonStr.includes("mysecretpass"), `JSON secret string leaked: ${jsonStr}`);
});

test("extractRuleId & computePercentiles & summarizeTelemetry work end-to-end", () => {
  assert(extractRuleId("[oh-my-beads] DONE-GATE: missing plan") === "DONE-GATE", "DONE-GATE parse");
  assert(extractRuleId("SPAWN-RULE: only Master spawns Peers") === "SPAWN-RULE", "SPAWN-RULE parse");
  assert(extractRuleId("Reviewer is read-only") === "TOOL-DENY", "TOOL-DENY parse");

  const p = computePercentiles([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert(p.count === 10 && p.p50 === 50 && p.p95 === 100 && p.max === 100, `bad percentiles: ${JSON.stringify(p)}`);

  const dir = mkdtempSync(join(tmpdir(), "omb-tel-sum-"));
  try {
    appendTelemetry(dir, { "gen_ai.operation.name": "hook.evaluate", "hook.name": "pre-tool-enforcer", "hook.decision": "deny", "hook.rule_id": "DONE-GATE", "hook.latency_ms": 12.5 });
    appendTelemetry(dir, { "gen_ai.operation.name": "hook.evaluate", "hook.name": "pre-tool-enforcer", "hook.decision": "allow", "hook.rule_id": null, "hook.latency_ms": 4.5 });
    appendTelemetry(dir, { "gen_ai.operation.name": "hook.evaluate", "hook.name": "pre-tool-enforcer", "hook.decision": "shadow_deny", "hook.rule_id": "STATE-OWNER", "hook.latency_ms": 8.0 });
    appendTelemetry(dir, { "gen_ai.operation.name": "execute_tool", "hook.name": "post-tool-verifier", "tool.name": "Bash", "error.type": "exit 1" });
    appendTelemetry(dir, { "gen_ai.operation.name": "execute_tool", "hook.name": "post-tool-verifier", "tool.name": "Bash", "error.type": null });
    const s = summarizeTelemetry(dir);
    assert(s.present === true && s.total_events === 5, "total_events mismatch");
    assert(s.deny_by_rule["DONE-GATE"] === 1, "deny_by_rule mismatch");
    assert(s.shadow_by_rule["STATE-OWNER"] === 1, "shadow_by_rule mismatch");
    assert(s.block_rate === Number((1 / 3).toFixed(4)), `block_rate mismatch: ${s.block_rate}`);
    assert(s.tool_failure_rate === 0.5, `tool_failure_rate mismatch: ${s.tool_failure_rate}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pre-tool-enforcer shadowRules converts matching deny into silent allow and logs shadow_deny", () => {
  const root = mkdtempSync(join(tmpdir(), "omb-shadow-"));
  try {
    const project = join(root, "proj");
    const ombHome = join(root, "omb");
    mkdirSync(project, { recursive: true });
    mkdirSync(ombHome, { recursive: true });
    writeFileSync(join(ombHome, "config.json"), JSON.stringify({
      enforce: { shadowRules: ["SPAWN-RULE"] },
      telemetry: { enabled: true },
    }));
    const host = ccHost({ projectDir: project, homeDir: root, env: { OMB_HOME: ombHome } });
    const stateDir = join(getProjectStateRoot(project, host), "sessions", "s1");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "session.json"), JSON.stringify({ active: true, mode: "mr.beads", started_at: new Date().toISOString() }));

    const out = enforceHandle({
      tool_name: "Agent",
      tool_input: { subagent_type: "oh-my-beads:worker", prompt: "hi" },
      cwd: project,
      session_id: "s1",
      agent_id: "w-1",
      agent_type: "oh-my-beads:worker",
    }, host);
    assert(out.continue === true && !out.hookSpecificOutput.permissionDecision, "shadowed rule should silently allow");
    const sum = summarizeTelemetry(stateDir);
    assert(sum.shadow_by_rule["SPAWN-RULE"] === 1, `expected shadow_deny SPAWN-RULE, got ${JSON.stringify(sum)}`);

    // Pre-merge security invariant: shadowRules:["*"] MUST NEVER shadow BASH-BLOCKLIST, DONE-GATE, STATE-OWNER, or FENCE
    writeFileSync(join(ombHome, "config.json"), JSON.stringify({
      enforce: { shadowRules: ["*"], fence: "off" },
      telemetry: { enabled: true },
    }));
    const hostStar = ccHost({ projectDir: project, homeDir: root, env: { OMB_HOME: ombHome } });
    const blockedRm = enforceHandle({
      tool_name: "Bash",
      tool_input: { command: "rm -rf /" },
      cwd: project,
      session_id: "s1",
    }, hostStar);
    assert(blockedRm?.hookSpecificOutput?.permissionDecision === "deny", `BASH-BLOCKLIST must never be shadowed: ${JSON.stringify(blockedRm)}`);
    writeFileSync(join(stateDir, "hook-health.json"), JSON.stringify({ msg_seen: 1 }));
    const blockedDone = enforceHandle({
      tool_name: "mcp__beads-village__done",
      tool_input: { id: "bd-nope", msg: "ACCEPT sha256:000" },
      cwd: project,
      session_id: "s1",
    }, hostStar);
    assert(blockedDone?.hookSpecificOutput?.permissionDecision === "deny", `DONE-GATE must never be shadowed: ${JSON.stringify(blockedDone)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("post-tool-verifier, post-tool-use-failure & copyTranscripts redact secrets by default", async () => {
  const root = mkdtempSync(join(tmpdir(), "omb-red-"));
  try {
    const project = join(root, "proj");
    const ombHome = join(root, "omb");
    mkdirSync(project, { recursive: true });
    mkdirSync(ombHome, { recursive: true });
    const host = ccHost({ projectDir: project, homeDir: root, env: { OMB_HOME: ombHome } });
    const stateDir = join(getProjectStateRoot(project, host), "sessions", "s2");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "session.json"), JSON.stringify({ active: true, mode: "mr.beads", started_at: new Date().toISOString() }));

    const secret = "sk-ant-api03-topsecretvalue1234567890";
    await postHandle({
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      tool_response: { stdout: `FAIL: invalid key ${secret}`, exit_code: 1 },
      cwd: project,
      session_id: "s2",
    }, host);
    const tracking = JSON.parse(readFileSync(join(stateDir, "tool-tracking.json"), "utf8"));
    assert(!JSON.stringify(tracking).includes(secret), "secret leaked into tool-tracking.json");

    failHandle({
      tool_name: "Bash",
      error: `Exit code 1 with Bearer ${secret}`,
      cwd: project,
      session_id: "s2",
    }, host);
    const errFile = JSON.parse(readFileSync(join(stateDir, "last-tool-error.json"), "utf8"));
    assert(!errFile.error_snippet.includes(secret), "secret leaked into last-tool-error.json");

    const srcTr = join(root, "raw.jsonl");
    writeFileSync(srcTr, `${JSON.stringify({ type: "assistant", message: { role: "assistant", content: `key=${secret}` } })}\n`);
    const copied = copyTranscripts(stateDir, 1, [srcTr], host);
    assert(copied.length === 1, "copyTranscripts failed");
    const copiedText = readFileSync(copied[0], "utf8");
    assert(!copiedText.includes(secret), "secret leaked into Supervisor transcript copy");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("telemetry-harvest deduplicates streaming message.id, computes cache_hit_ratio, USD & proxy_mismatch", () => {
  const root = mkdtempSync(join(tmpdir(), "omb-harv-"));
  try {
    const trMain = join(root, "main.jsonl");
    const trSub = join(root, "sub.jsonl");
    // Same message.id appears twice (streaming chunk 1 with output=10, final chunk with output=200) -> must count ONCE (200)
    writeFileSync(trMain, [
      JSON.stringify({ type: "assistant", message: { id: "msg_1", model: "claude-sonnet-4-6", usage: { input_tokens: 1000, output_tokens: 10, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 } } }),
      JSON.stringify({ type: "assistant", message: { id: "msg_1", model: "claude-sonnet-4-6", usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 } } }),
    ].join("\n") + "\n");
    writeFileSync(trSub, `${JSON.stringify({ type: "assistant", message: { id: "msg_2", model: "deepseek-v4.1-flash", usage: { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 500 } } })}\n`);

    const h1 = harvestTranscript(trMain);
    assert(h1.api_turns === 1 && h1.output_tokens === 200, `dedup failed: ${JSON.stringify(h1)}`);
    assert(h1.cache_hit_ratio === 0.9, `expected 0.9 cache_hit_ratio, got ${h1.cache_hit_ratio}`);
    const expectedUsd = estimateCostUsd({ input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 }, "claude-sonnet-4-6");
    assert(h1.est_cost_usd === expectedUsd && expectedUsd > 0, `USD mismatch: ${h1.est_cost_usd} vs ${expectedUsd}`);

    const stateDir = join(root, "state");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "subagent-tracking.json"), JSON.stringify({
      agents: [{ id: "a1", role: "architect", model: "opus", transcript_path: trSub }],
    }));
    const sess = harvestSession(stateDir, { mainTranscript: trMain });
    assert(sess.proxy_mismatch === true, "expected proxy_mismatch for deepseek-v4.1-flash");
    assert(sess.tokens.api_turns === 2, `expected 2 api turns, got ${sess.tokens.api_turns}`);

    // transcript-query CLI helper
    const q = queryTranscript(trMain, { usage: true });
    assert(q.ok === true && q.usage.api_turns === 1, "transcript-query failed");

    // state-bridge.cjs status returns telemetry field
    const statusRes = spawnSync(process.execPath, [
      join(ROOT, "scripts", "state-tools", "state-bridge.cjs"),
      "status", "--session-id", "nonexistent-test-sid",
    ], { cwd: ROOT, encoding: "utf8" });
    assert(statusRes.status === 0, `state-bridge status exited ${statusRes.status}`);
    const parsedStatus = JSON.parse(statusRes.stdout);
    assert("telemetry" in parsedStatus && parsedStatus.telemetry !== null, "state-bridge status missing telemetry object");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

finish();
