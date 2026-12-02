/**
 * oh-my-beads core — protected PreToolUse evaluation (pi port, P1.7, C6).
 *
 * On pi the policy must not run in the host process: a hang or a throw inside a gate
 * would stall or crash the agent, and CC's "a hook error allows the call" is the wrong
 * answer for a Peer. So the pi shell evaluates a call in a child process through the
 * abortable `host.exec` (deadline + abort signal, the process group is reaped) and maps
 * every failure to a deny:
 *
 *   - the child throws or exits non-zero          -> GUARD_ERROR
 *   - the child passes the deadline               -> GUARD_TIMEOUT
 *   - the call was cancelled (abort signal)       -> GUARD_ABORTED
 *   - the child cannot be started / bad output    -> GUARD_ERROR / GUARD_UNAVAILABLE
 *
 * The child runs `handle(input, host, {strict: true})`, so an error inside a gate, the
 * fence step or the master-scope check is thrown instead of swallowed the way the CC
 * shell swallows it. `guardedDispatch` is the one place a tool call is forwarded: it is
 * called only after an `allow` decision, so a guard failure produces zero dispatches
 * (and therefore zero receipts).
 *
 * Authority: the workflow identity is the adapter's trusted `options.workflow`, serialised apart from the tool payload;
 * the worker rebuilds the selector input from it alone. The reply is a versioned envelope that is validated
 * (protocol, a complete PreToolUse output shape, an explicit allow|ask|deny that agrees with it); anything else is
 * GUARD_ERROR and never dispatches.
 * The evaluation is read-only: state writes come back as `effects` proposals. Without a `coordinator` option
 * `guardedDispatch` does not commit them (the caller does). With `options.coordinator = {stateDir, key}` it commits them under
 * the workflow lease (scripts/workflow-lease.mjs) in the same critical section that records the durable dispatch intent
 * (scripts/dispatch-journal.mjs) BEFORE the effect, and settles the intent under the lease afterwards. A pending intent
 * whose owner died, a late or rejected dispatch, and a failed settle all leave the key quarantined: no second dispatch and
 * no credit until `reconcileIntent` has an authoritative outcome plus local teardown. The deadline is rechecked right before
 * dispatch and again when the dispatch settles.
 *
 * Core rules: no stdin/stdout/process.exit and no ambient process.env/cwd. The node
 * binary comes from `options.execPath`, the child's environment from `host.env`.
 */

import { fileURLToPath } from "node:url";
import { withLeaseAsync } from "../workflow-lease.mjs";
import { beginIntent, settleIntent, quarantineIntent, abandonIntent } from "../dispatch-journal.mjs";

/** The worker the child runs (the stdin/stdout side lives outside core). */
export const DEFAULT_WORKER = fileURLToPath(new URL("../pre-tool-guard-worker.mjs", import.meta.url));

/** The reply protocol the worker prints and the parent accepts. */
export const GUARD_PROTOCOL = "omb-guard/1";
/** Budget when the caller gives neither a deadline nor a timeout, and the longest budget accepted. */
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 120_000;

export const GUARD = Object.freeze({
  ERROR: "GUARD_ERROR",
  TIMEOUT: "GUARD_TIMEOUT",
  ABORTED: "GUARD_ABORTED",
  UNAVAILABLE: "GUARD_UNAVAILABLE",
  LEASE: "GUARD_LEASE",
  QUARANTINED: "GUARD_QUARANTINED",
});

/** Budget for taking the workflow lease when the coordinator names none (the lease is held only for the short commit/settle writes). */
const LEASE_BUDGET_MS = 2000;

/** Host fields the child needs to rebuild an equivalent pi host. */
const HOST_ENVELOPE = ["projectDir", "configDir", "pluginRoot", "homeDir", "localRoot"];
const DECISIONS = new Set(["allow", "ask", "deny"]);
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

function deny(code, detail) {
  return {
    ok: false,
    code,
    decision: "deny",
    effects: [],
    output: {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `[oh-my-beads] ${code}: ${detail}`,
      },
    },
  };
}

/** The decision a PreToolUse output carries: deny | ask | allow. */
export function decisionOf(output) {
  const d = output?.hookSpecificOutput?.permissionDecision;
  if (d === "deny" || d === "ask") return d;
  return "allow";
}

/**
 * Is `output` a complete PreToolUse hook output? Both sides check it: the worker before it prints, the parent before it
 * trusts the reply. deny needs a reason; ask needs `continue: true` and a reason; allow (explicit or the implicit
 * `{continue:true, hookSpecificOutput:{hookEventName}}`) needs `continue: true`. `{}` or `continue: false` is never an allow.
 */
export function validOutputShape(output) {
  if (!isPlainObject(output)) return false;
  const h = output.hookSpecificOutput;
  if (!isPlainObject(h) || h.hookEventName !== "PreToolUse") return false;
  const d = h.permissionDecision;
  const reason = typeof h.permissionDecisionReason === "string" && h.permissionDecisionReason !== "";
  if (d === "deny") return reason;
  if (d === "ask") return output.continue === true && reason;
  if (d === undefined || d === "allow") return output.continue === true;
  return false;
}

/**
 * Validate the worker's printed reply. Returns the envelope, or null when it is not a complete, consistent reply.
 * @param {string} stdout
 */
function parseReply(stdout) {
  let reply;
  try { reply = JSON.parse(stdout); } catch { return null; }
  if (!isPlainObject(reply) || reply.protocol !== GUARD_PROTOCOL) return null;
  if (typeof reply.decision !== "string" || !DECISIONS.has(reply.decision)) return null;
  if (!validOutputShape(reply.output)) return null;
  if (decisionOf(reply.output) !== reply.decision) return null;
  if (!Array.isArray(reply.effects)) return null;
  return reply;
}

/**
 * Evaluate one PreToolUse input in a child process.
 * @param {object} input — the parsed hook payload: a plain object with a tool name (no unparseable allow on pi)
 * @param {object} host — a pi host (needs `exec` and `now`)
 * @param {{execPath?: string, worker?: string, workflow?: object, deadline?: number, timeoutMs?: number,
 *          signal?: AbortSignal, killGraceMs?: number}} [options] — `workflow` is the adapter-verified identity
 * @returns {Promise<{ok: boolean, code?: string, decision: "allow"|"ask"|"deny", output: object, effects: object[], deadline?: number}>}
 */
export async function evaluateProtected(input, host, options = {}) {
  if (typeof host?.exec !== "function") return deny(GUARD.UNAVAILABLE, "the host has no abortable exec");
  if (typeof host?.now !== "function") return deny(GUARD.UNAVAILABLE, "the host has no clock");
  if (typeof options.execPath !== "string" || !options.execPath) return deny(GUARD.UNAVAILABLE, "no node executable was given");
  if (options.signal?.aborted) return deny(GUARD.ABORTED, "the call was cancelled before evaluation");
  if (!isPlainObject(input) || typeof input.tool_name !== "string" || !input.tool_name) {
    return deny(GUARD.ERROR, "the request is missing or malformed (a plain object with a tool name is required)");
  }
  const workflow = options.workflow ?? null;
  if (workflow !== null && !isPlainObject(workflow)) return deny(GUARD.ERROR, "the adapter workflow identity is malformed");

  const startedAt = host.now();
  let deadline;
  if (options.deadline !== undefined) {
    if (!Number.isFinite(options.deadline)) return deny(GUARD.ERROR, "the deadline is not a finite time");
    deadline = options.deadline;
  } else {
    const t = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    deadline = startedAt + Math.min(t, MAX_TIMEOUT_MS);
  }
  if (!(deadline > startedAt)) return deny(GUARD.TIMEOUT, "the deadline had already passed");

  // The worker is a separate process on the real wall clock, whatever clock the host injects. The absolute deadline sent to it
  // is therefore translated onto the host's transport clock immediately before the exec; the worker consumes it as is and guesses nothing.
  const remainingMs = deadline - host.now();
  if (!(remainingMs > 0)) return deny(GUARD.TIMEOUT, "the deadline had already passed");
  // No transport clock means no deadline the worker can trust: fail closed instead of guessing from the logical clock.
  if (typeof host.transportNow !== "function") return deny(GUARD.UNAVAILABLE, "the host has no transport clock (host.transportNow), so no deadline can be sent to the evaluator");
  const transportNow = host.transportNow;
  const envelope = { input: { value: input }, context: { workflow, remainingMs, deadline: transportNow() + remainingMs }, host: {} };
  for (const key of HOST_ENVELOPE) envelope.host[key] = host[key] ?? null;

  let result;
  try {
    result = await host.exec(options.execPath, [options.worker ?? DEFAULT_WORKER], {
      input: JSON.stringify(envelope),
      signal: options.signal,
      deadline,
      killGraceMs: options.killGraceMs,
    });
  } catch (err) {
    return deny(GUARD.ERROR, `the evaluator could not run (${err?.message ?? err})`);
  }

  if (result.aborted) return deny(GUARD.ABORTED, "the call was cancelled during evaluation");
  if (result.timedOut) return deny(GUARD.TIMEOUT, "the evaluator passed its deadline");
  if (result.error || result.spawned === false) return deny(GUARD.ERROR, `the evaluator did not start (${result.error?.message ?? "spawn failed"})`);
  if (result.inputError) return deny(GUARD.ERROR, "the evaluator did not take its input");
  if (result.code !== 0) {
    const tail = String(result.stderr || "").trim().split("\n").slice(-2).join(" | ").slice(0, 300);
    return deny(GUARD.ERROR, `the evaluator exited ${result.code ?? result.signal}${tail ? `: ${tail}` : ""}`);
  }
  if (result.stdoutTruncated) return deny(GUARD.ERROR, "the evaluator reply was truncated");

  const reply = parseReply(result.stdout);
  if (!reply) return deny(GUARD.ERROR, "the evaluator printed no valid decision");
  return { ok: true, decision: reply.decision, output: reply.output, effects: reply.effects, deadline };
}

/**
 * Evaluate, then forward the call only on `allow`. `ask` and `deny` never dispatch; a call cancelled or past its deadline
 * is not dispatched either (checked again right before the dispatch). The planned state effects are returned as proposals
 * and are not applied here. When the dispatch settles after cancellation or expiry the outcome is ambiguous: the call was
 * forwarded, so `dispatched` stays true, but no receipt is returned as authoritative and nothing is retried here.
 * @param {object} input
 * @param {object} host
 * @param {(ctx: {deadline: number, signal?: AbortSignal}) => Promise<any>|any} dispatch — forwards the tool call (the only side effect)
 * @param {object} [options] — see evaluateProtected
 * @returns {Promise<{dispatched: boolean, ambiguous?: boolean, decision: string, code?: string, output: object, effects?: object[], receipt?: any}>}
 */
export async function guardedDispatch(input, host, dispatch, options = {}) {
  const co = options.coordinator;
  if (co !== undefined && (!isPlainObject(co) || typeof co.stateDir !== "string" || !co.stateDir || typeof co.key !== "string" || !co.key)) {
    const d = deny(GUARD.ERROR, "the dispatch coordinator is malformed (a stateDir and a key are required)");
    return { dispatched: false, decision: d.decision, code: d.code, output: d.output };
  }
  const evaluated = await evaluateProtected(input, host, options);
  if (evaluated.decision !== "allow") {
    return { dispatched: false, decision: evaluated.decision, code: evaluated.code, output: evaluated.output };
  }
  const refuse = (code, detail) => {
    const d = deny(code, detail);
    return { dispatched: false, decision: d.decision, code: d.code, output: d.output };
  };
  if (options.signal?.aborted) return refuse(GUARD.ABORTED, "the call was cancelled before dispatch");
  if (!(host.now() < evaluated.deadline)) return refuse(GUARD.TIMEOUT, "the deadline passed before dispatch");

  // Coordinator: lease -> recheck -> durable intent -> commit the adapter effects -> release, all before the effect.
  let attempt = null;
  let effectsApplied;
  if (co) {
    const budgetMs = Math.max(1, Math.min(co.leaseBudgetMs ?? LEASE_BUDGET_MS, evaluated.deadline - host.now()));
    const begun = await withLeaseAsync(co.stateDir, async () => {
      if (options.signal?.aborted) return { stop: GUARD.ABORTED, detail: "the call was cancelled before the dispatch intent" };
      if (!(host.now() < evaluated.deadline)) return { stop: GUARD.TIMEOUT, detail: "the deadline passed before the dispatch intent" };
      const b = beginIntent(co.stateDir, co.key, { pid: host.pid, now: host.now(), alive: co.alive });
      if (!b.ok) return { stop: GUARD.QUARANTINED, detail: `${b.code}${b.reason ? ` (${b.reason})` : ""}: the key is not dispatchable until it is reconciled` };
      try {
        if (typeof co.commit === "function") effectsApplied = await co.commit(evaluated.effects, host);
        else effectsApplied = (await import("./pre-tool-enforcer.mjs")).applyEffects(evaluated.effects, host);
      } catch (err) {
        abandonIntent(co.stateDir, co.key, b.attempt, "effect-commit-failed", { now: host.now() });
        return { stop: GUARD.ERROR, detail: `the adapter effects could not be committed: ${err?.message ?? err}` };
      }
      if (options.signal?.aborted || !(host.now() < evaluated.deadline)) {
        abandonIntent(co.stateDir, co.key, b.attempt, "deadline-after-commit", { now: host.now() });
        return { stop: options.signal?.aborted ? GUARD.ABORTED : GUARD.TIMEOUT, detail: "the call ended while the effects were committed" };
      }
      return { attempt: b.attempt };
    }, { budgetMs, signal: options.signal, create: true, pid: host.pid });
    if (!begun.ok) return refuse(begun.code === "LEASE_ABORTED" ? GUARD.ABORTED : GUARD.LEASE, `the workflow lease was not taken (${begun.code})`);
    if (begun.value.stop) return refuse(begun.value.stop, begun.value.detail);
    attempt = begun.value.attempt;
  }
  // Settle under a fresh lease with its own budget: a cancelled or expired call must still record what it left behind.
  const settle = (fn) => withLeaseAsync(co.stateDir, () => fn(), { budgetMs: co.leaseBudgetMs ?? LEASE_BUDGET_MS, create: true, pid: host.pid });
  const extra = co ? { intent: { key: co.key, attempt }, effectsApplied } : {};

  let receipt;
  let failure;
  let failed = false;
  try {
    receipt = await dispatch({ deadline: evaluated.deadline, signal: options.signal });
  } catch (err) {
    failed = true;
    failure = err;
  }
  const late = options.signal?.aborted ? GUARD.ABORTED : !(host.now() < evaluated.deadline) ? GUARD.TIMEOUT : null;
  // A rejection that arrives in time is a plain transport error and propagates. After cancellation or expiry the call may
  // have executed, so a rejection is as ambiguous as a fulfilment: no receipt, no retry.
  if (failed && !late) {
    // With a coordinator the effect may still have happened (a transport error is not an outcome): keep the key blocked.
    if (co) await settle(() => quarantineIntent(co.stateDir, co.key, attempt, "dispatch-rejected", { now: host.now() }));
    throw failure;
  }
  if (late) {
    if (co) await settle(() => quarantineIntent(co.stateDir, co.key, attempt, `outcome-unknown:${late}`, { now: host.now() }));
    return { dispatched: true, ambiguous: true, decision: "allow", code: late, output: evaluated.output, effects: evaluated.effects, ...extra };
  }
  if (co) {
    const done = await settle(() => settleIntent(co.stateDir, co.key, attempt, { receipt, now: host.now() }));
    if (!done.ok || !done.value?.ok) {
      // Not recorded as completed: the intent stays pending (blocked), and no receipt is offered as authoritative.
      return { dispatched: true, ambiguous: true, decision: "allow", code: GUARD.LEASE, output: evaluated.output, effects: evaluated.effects, ...extra };
    }
  }
  return { dispatched: true, decision: "allow", output: evaluated.output, effects: evaluated.effects, receipt, ...extra };
}
