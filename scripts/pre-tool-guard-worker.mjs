#!/usr/bin/env node

/**
 * oh-my-beads protected PreToolUse worker (pi port, P1.7).
 *
 * Child side of scripts/core/pre-tool-guard.mjs. Reads `{input, context, host}` from stdin,
 * rebuilds a pi host, runs the enforcer core in strict mode and prints a versioned reply
 * envelope `{protocol, decision, output, effects}`. `context.workflow` is the adapter's
 * trusted identity; the tool payload never carries authority. State writes are not made
 * here: they come back as `effects` for the root to apply after an allow. Any throw or
 * rejection exits non-zero and the parent maps that to GUARD_ERROR.
 */

import { spawn as nodeSpawn } from "node:child_process";
import { piHost } from "./core/host.mjs";
import { handle } from "./core/pre-tool-enforcer.mjs";
import { decisionOf, GUARD_PROTOCOL, validOutputShape } from "./core/pre-tool-guard.mjs";

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", async () => {
  try {
    const envelope = JSON.parse(raw);
    const h = envelope.host ?? {};
    const overrides = {};
    for (const key of ["projectDir", "configDir", "pluginRoot", "homeDir"]) {
      if (typeof h[key] === "string" && h[key]) overrides[key] = h[key];
    }
    // localRoot is the adapter's trusted fresh-root context: {sessionId, projectRoot}.
    if (h.localRoot && typeof h.localRoot === "object") overrides.localRoot = h.localRoot;
    // A nested child (the done-gate rehash runs git) stays in this worker's process group, so the parent's TERM/KILL of
    // the group covers it; `abortableExec` would otherwise start it detached, in a group of its own that outlives the reap.
    overrides.spawn = (command, args, options) => nodeSpawn(command, args, { ...options, detached: false });
    const host = piHost(overrides);
    const context = envelope.context ?? {};
    const remaining = Number(context.remainingMs);
    // One absolute deadline. The parent already translated it onto the wall clock this process shares, so it is used as sent;
    // the relative budget (measured from now) is only the fallback for a caller that sent none. Nested work is bound to it.
    const abs = Number(context.deadline);
    const deadline = Number.isFinite(abs) ? abs : Number.isFinite(remaining) && remaining > 0 ? host.now() + remaining : undefined;
    const effects = [];
    const output = await handle(envelope.input?.value, host, {
      strict: true,
      workflow: context.workflow ?? undefined,
      effects,
      deadline,
    });
    if (!validOutputShape(output)) throw new Error("the enforcer returned an incomplete PreToolUse output");
    process.stdout.write(JSON.stringify({ protocol: GUARD_PROTOCOL, decision: decisionOf(output), output, effects }));
  } catch (err) {
    process.stderr.write(`${err?.stack ?? err}\n`);
    process.exitCode = 1;
  }
});
