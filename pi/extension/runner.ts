/**
 * oh-my-beads pi extension — authenticated runner attempts (bead ohmybeads-0lz.7, C1, C6, S12 amendments).
 *
 * Drives the stock, pinned pi-subagents 0.34.0 `subagent` tool through a single exact
 * permit (`checkNested`) and binds every attempt in the workflow ledger (`workflow.ts`):
 *
 *  - foreground: the parent allocates a private `sessionDir`, derives
 *    `<sessionDir>/run-<index>/session.jsonl`, persists the pending attempt, then runs the
 *    runner. The child's own `session_start` acknowledgement (`onChildSessionStart`) binds
 *    and readies the attempt while the parent tool is still pending; the terminal result is
 *    only a join and never supplies readiness;
 *  - detached: the result file `async-subagent-results/<id>.json` is copied before the runner
 *    unlinks it, digest-checked on read and joined by `id ?? runId` + canonical parent
 *    session path + child `sessionFile`. `subagent-notify` text and `subagent:async-*` events
 *    are never read for credit and this module subscribes to neither;
 *  - revival (`action:"resume"`) gets generation + 1 on the same physical child session. The
 *    runner ignores a model override and drops `turnBudget`, so the selection is compared
 *    before the call, the revival's own acknowledgement is re-validated, and OMB enforces
 *    its own turn cap from the revival's `status.json` turn count;
 *  - `omb_wait` reads the durable ledger receipt, never the runner's `wait` text.
 *
 * Cross-process safety: every ledger mutation is its own leased transaction (`leaseLock` over
 * scripts/workflow-lease.mjs, injected so this file imports nothing outside the extension). The runner
 * and child I/O is awaited between transactions, never under the lease.
 *
 * No first-model barrier is claimed: a child that never loads OMB simply never acknowledges
 * and receives no credit. The real private beads transport belongs to ohmybeads-0lz.8; here
 * readiness takes a fixture init receipt or an explicit transport-free mode.
 *
 * Only erasable TypeScript is used so Node's type stripping can load this file.
 */

import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { checkNested, type CallContext } from "./host.ts";
import { normalizeRole } from "./toolmap.ts";
import { WorkflowLedger, type AckInput, type LedgerLock, type LedgerRefusal, type RootGrant, type TurnStatus } from "./workflow.ts";

export const PINNED_RUNNER = Object.freeze({ name: "pi-subagents", version: "0.34.0" });

export interface RunnerIo {
  mkdirSync(path: string, options: { recursive: boolean; mode: number }): void;
  existsSync(path: string): boolean;
  readFileSync(path: string): Uint8Array;
  writeFileSync(path: string, data: Uint8Array, options: { mode: number; flag: string }): void;
  renameSync(from: string, to: string): void;
  /** Publish without replacement (EEXIST when the target exists). Optional: without it a stage is published by a checked rename. */
  linkSync?(existing: string, target: string): void;
  unlinkSync?(path: string): void;
}

export const nodeRunnerIo: RunnerIo = {
  mkdirSync: (p, o) => {
    nodeFs.mkdirSync(p, o);
  },
  existsSync: (p) => nodeFs.existsSync(p),
  readFileSync: (p) => nodeFs.readFileSync(p),
  writeFileSync: (p, d, o) => nodeFs.writeFileSync(p, d, o),
  renameSync: (a, b) => nodeFs.renameSync(a, b),
  linkSync: (a, b) => nodeFs.linkSync(a, b),
  unlinkSync: (a) => nodeFs.unlinkSync(a),
};

export type Failure = LedgerRefusal;
const fail = (code: string, reason: string): Failure => ({ ok: false, code, reason, isError: true });
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

// ------------------------------------------------------- context-bound root grant

const CONTEXT_GRANTS = new WeakMap<object, Readonly<RootGrant>>();

/** Bind the immutable root grant to ONE root host context, at bind or rebind. A rebind needs a fresh context. */
export function bindContextGrant(ctx: CallContext, grant: RootGrant | null | undefined): { ok: true } | Failure {
  if (!ctx?.isRoot) return fail("ROOT_ONLY", "only a root context carries a root grant");
  if (!grant) return fail("NO_GRANT", "no grant to bind");
  if (CONTEXT_GRANTS.has(ctx)) return fail("GRANT_BOUND", "this context already carries its grant: a rebind needs a new context");
  CONTEXT_GRANTS.set(ctx, Object.freeze({ ...grant }));
  return { ok: true };
}
/** The grant of this context, or undefined. Runner entrypoints use only this, never a caller-supplied grant. */
export const contextGrant = (ctx: CallContext | undefined): RootGrant | undefined => (ctx ? CONTEXT_GRANTS.get(ctx) : undefined);

/** One `tool_call` / `tool_result` event the host saw (pinned fields: `toolCallId`, `toolName`, `parentToolCallId`). */
export interface NestedEvent { kind: "call" | "result"; id: string; name: string; parent: string | null }
/** The host's record of nested calls. The host extension feeds it from `pi.on("tool_call" | "tool_result")`. */
export interface NestedLog {
  record(event: NestedEvent): void;
  mark(): number;
  since(mark: number): NestedEvent[];
}
export function createNestedLog(): NestedLog {
  const events: NestedEvent[] = [];
  return {
    record: (e) => {
      events.push({ ...e });
      if (events.length > 512) events.shift();
    },
    mark: () => events.length,
    since: (m) => events.slice(Math.max(0, m)).map((e) => ({ ...e })),
  };
}

/**
 * The exact nested call the host emitted for this dispatch: exactly one `subagent` call whose parent is the outer call
 * since `mark`, the outcome naming that very id, and its `tool_result` seen with the same parent. A sibling, a
 * descendant (`outer/7/1`) or an unobserved id is refused; nothing is guessed from the id's shape.
 */
export function authorizeNested(proof: { log: NestedLog; mark: number }, outerCallId: string, outcomeId: string): Failure | null {
  const seen = proof.log.since(proof.mark);
  const calls = seen.filter((e) => e.kind === "call" && e.name === "subagent" && e.parent === outerCallId);
  if (calls.length === 0) return fail("NESTED_UNOBSERVED", "the host emitted no nested subagent call for the guarded outer call");
  if (calls.length > 1) return fail("NESTED_AMBIGUOUS", "more than one nested subagent call ran under the guarded outer call");
  if (calls[0].id !== outcomeId) return fail("NESTED_ID", "the outcome is not the exact nested call the host emitted for this dispatch");
  if (!seen.some((e) => e.kind === "result" && e.id === outcomeId && e.parent === outerCallId)) return fail("NESTED_UNOBSERVED", "no tool_result of the nested call was observed");
  return null;
}

/**
 * Normalize the native pi `executeTool` outcome `{ toolCall, result, isError }` into the flat value the extractors read.
 * The nested call must be the `subagent` tool and its id the exact one the host emitted (`authorizeNested`).
 */
export function normalizeNative(outcome: unknown, outerCallId: string, proof: { log: NestedLog; mark: number }): { ok: true; value: Record<string, unknown> } | Failure {
  if (!isObj(outcome) || !isObj(outcome.toolCall) || !("result" in outcome)) return fail("NATIVE_OUTCOME", "the runner outcome is not a native tool outcome");
  const call = outcome.toolCall;
  if (call.name !== "subagent") return fail("NESTED_TOOL", "the nested call is not the subagent tool");
  const id = typeof call.id === "string" ? call.id : "";
  if (!str(outerCallId) || !id.startsWith(`${outerCallId}/`) || id.length === outerCallId.length + 1) {
    return fail("NESTED_PARENT", "the nested call id does not belong to the guarded outer call");
  }
  const bad = authorizeNested(proof, outerCallId, id);
  if (bad) return bad;
  const result = isObj(outcome.result) ? outcome.result : {};
  const details = isObj(result.details) ? result.details : {};
  return { ok: true, value: { details, isError: outcome.isError === true || result.isError === true } };
}

/** Physical canonical path: the realpath of the deepest existing ancestor plus the unborn tail. */
export function physicalCanon(p: string): string {
  const abs = resolve(p);
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = nodeFs.realpathSync(cur);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch {
      const up = dirname(cur);
      if (up === cur) return abs;
      tail.push(cur.slice(up.length).replace(/^[\\/]+/, ""));
      cur = up;
    }
  }
}

/** The ledger's transaction seam over the workflow lease (`withLeaseSync` of scripts/workflow-lease.mjs). */
export function leaseLock(
  withLease: (stateDir: string, fn: () => unknown, opts?: { budgetMs?: number; create?: boolean }) => { ok: true; value: unknown } | { ok: false; code: string },
  stateDir: string,
  opts: { budgetMs?: number } = {},
): LedgerLock {
  return <T>(fn: () => T) => {
    const r = withLease(stateDir, fn, { create: true, ...(opts.budgetMs !== undefined ? { budgetMs: opts.budgetMs } : {}) });
    return r.ok ? { ok: true, value: r.value as T } : { ok: false, code: r.code };
  };
}

/** Fields only the host sets on the runner call. A model-supplied one is refused. */
export const HOST_OWNED_FIELDS: ReadonlyArray<string> = Object.freeze([
  "sessionDir", "context", "async", "turnBudget", "toolBudget", "worktree", "chainDir", "share",
  "clarify", "cwd", "timeoutMs", "maxRuntimeMs", "model", "output", "outputMode",
]);
/** The only model-owned fields of a single-child spawn. */
export const ALLOWED_SPAWN_FIELDS: ReadonlyArray<string> = Object.freeze(["agent", "task"]);

/** The canonical session file the pinned runner derives for a single foreground child. */
export const expectedSessionFile = (sessionDir: string, index = 0): string => join(sessionDir, `run-${index}`, "session.jsonl");

export interface ExecuteOptions { signal?: AbortSignal; deadline?: number }
export type ExecuteTool = (name: string, params: Record<string, unknown>, opts?: ExecuteOptions) => Promise<unknown> | unknown;

export interface RunnerDeps {
  ledger: WorkflowLedger;
  executeTool: ExecuteTool;
  /** Private directory below which each foreground attempt gets its own session dir. */
  sessionBase: string;
  /** Profile the child must report (the pinned profile id). */
  profile: string;
  /** Selection snapshot the child must report; null pins nothing. */
  model?: string | null;
  thinking?: string | null;
  turnCap?: number | null;
  io?: RunnerIo;
  /** The host's nested-call record; a launch needs it to authorize the exact nested call. */
  nested?: NestedLog;
  newId?: () => string;
  /** The host call's signal and absolute deadline (ms); rechecked on return and at the lease commit. */
  signal?: AbortSignal;
  deadline?: number;
  clock?: () => number;
  /** The pre-unlink result ingestion; a detached dispatch needs it installed. */
  ingest?: ResultIngest;
  /** Pinned `async-subagent-status` directory: a revival needs it for its turn monitor. */
  statusDir?: string;
  /** Timer seam of the turn monitor (default `setInterval`, unref'd). */
  schedule?: Schedule;
  pollMs?: number;
}

const defaultId = (): string => randomBytes(8).toString("hex");
const safe = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "x";

const guardOf = (deps: { signal?: AbortSignal; deadline?: number; clock?: () => number }): (() => string | null) => () => {
  if (deps.signal?.aborted) return "the host signal aborted the call";
  if (deps.deadline !== undefined && (deps.clock ?? Date.now)() >= deps.deadline) return "the call deadline passed";
  return null;
};
const execOpts = (deps: RunnerDeps): ExecuteOptions => ({
  ...(deps.signal ? { signal: deps.signal } : {}),
  ...(deps.deadline !== undefined ? { deadline: deps.deadline } : {}),
});

/** Spawn accepts only the model-owned `agent` and `task`; anything else is refused before a permit is consumed. */
function spawnShapeRefusal(input: Record<string, unknown>): Failure | null {
  for (const k of HOST_OWNED_FIELDS) if (k in input) return fail("HOST_FIELD", `'${k}' is set by the host, not by the caller`);
  if ("tasks" in input || "chain" in input) return fail("SPAWN_SHAPE", "only a single child per call is supported");
  for (const k of Object.keys(input)) if (!ALLOWED_SPAWN_FIELDS.includes(k)) return fail("SPAWN_FIELD", `'${k}' is not a spawn field: only agent and task are accepted`);
  if (input.task !== undefined && typeof input.task !== "string") return fail("SPAWN_FIELD", "task must be a string");
  return null;
}
const spawnParams = (input: Record<string, unknown>): Record<string, unknown> => ({
  agent: input.agent,
  ...(typeof input.task === "string" ? { task: input.task } : {}),
});

interface RunFacts { ok: boolean; runId: string | null; sessionFile: string | null; exitCode: number | null; nonterminal: string | null }

/**
 * Read the structured foreground result (never the display text). Exactly one `mode:"single"` child row with a
 * numeric exit code and no interrupted/detached/timed-out/aborted/paused flag is terminal; anything else is not.
 */
export function extractRun(result: unknown): RunFacts {
  const top = isObj(result) ? result : {};
  const details = isObj(top.details) ? top.details : top;
  const list = Array.isArray(details.results) ? details.results : [];
  const first = list.length === 1 && isObj(list[0]) ? list[0] : null;
  const exitCode = first && typeof first.exitCode === "number" ? first.exitCode : null;
  let nonterminal: string | null = null;
  if (details.mode !== "single") nonterminal = "the result is not a single-child result";
  else if (!first) nonterminal = "the result does not carry exactly one child row";
  else if (exitCode === null) nonterminal = "the child row has no exit code";
  else {
    for (const flag of ["interrupted", "detached", "timedOut", "aborted", "paused"]) {
      if (first[flag] === true || details[flag] === true) nonterminal = `the child ${flag}: this is not a terminal result`;
    }
  }
  return {
    ok: nonterminal === null && top.isError !== true && exitCode === 0,
    runId: str(details.runId) ?? (first ? str(first.runId) : null),
    sessionFile: first ? str(first.sessionFile) : null,
    exitCode,
    nonterminal,
  };
}

/** The async launch handle: where the runner reports its run id for a detached start. */
export function extractHandle(result: unknown): string | null {
  const top = isObj(result) ? result : {};
  const details = isObj(top.details) ? top.details : top;
  const ids = Array.isArray(details.newRunIds) ? details.newRunIds : Array.isArray(top.newRunIds) ? top.newRunIds : [];
  return str(ids[0]) ?? str(details.asyncId) ?? str(details.runId) ?? str(details.id);
}

// ------------------------------------------------------------------ launches

/** Foreground `omb_spawn`: pending persisted, then the runner, then the terminal join. */
export async function launchForeground(
  ctx: CallContext,
  deps: RunnerDeps,
  req: { input: Record<string, unknown>; callId: string },
): Promise<{ ok: true; key: string; credit: boolean; sessionFile: string; runId: string | null } | Failure> {
  if (!ctx.isRoot) return fail("ROOT_ONLY", "only the root launches runner attempts");
  const bad = spawnShapeRefusal(req.input);
  if (bad) return bad;
  const agent = str(req.input.agent);
  const role = normalizeRole(agent);
  if (!agent || !role) return fail("SPAWN_TARGET", "agent is required");
  const grant = contextGrant(ctx);
  if (!grant) return fail("NO_GRANT", "a launch needs the root grant bound to its context");
  if (!deps.nested) return fail("NESTED_LOG_MISSING", "a dispatch needs the host nested-call record to authorize the exact nested call");
  const guard = guardOf(deps);
  const early = guard();
  if (early) return fail("ABORTED_OR_LATE", early);
  const io = deps.io ?? nodeRunnerIo;
  const params = spawnParams(req.input);
  deps.ledger.reload();
  const nested = checkNested(ctx, { target: "Agent", args: params });
  if (!nested.ok) return fail(nested.code, nested.reason);

  const peerId = `${safe(role)}-${(deps.newId ?? defaultId)()}`;
  const sessionDir = join(deps.sessionBase, peerId);
  try {
    io.mkdirSync(deps.sessionBase, { recursive: true, mode: 0o700 });
    if (io.existsSync(sessionDir)) return fail("SESSION_DIR_EXISTS", "the private session dir is already taken");
    io.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    return fail("SESSION_DIR", `cannot allocate the private session dir: ${String((error as Error)?.message ?? error)}`);
  }
  const sessionFile = expectedSessionFile(sessionDir, 0);
  const pending = deps.ledger.registerPending({
    callId: req.callId, peerId, generation: 0, role, agent, mode: "foreground", index: 0, cwd: ctx.workflow.projectRoot,
    profile: deps.profile, model: deps.model ?? null, thinking: deps.thinking ?? null, sessionDir, sessionFile, turnCap: deps.turnCap ?? null,
    grant,
  });
  if (!pending.ok) return pending;

  const mark = deps.nested.mark();
  let result: unknown;
  try {
    result = await deps.executeTool("subagent", { ...params, sessionDir, context: "fresh", async: false }, execOpts(deps));
  } catch (error) {
    return deps.ledger.quarantine(pending.key, "EXECUTE_ERROR", `the runner call failed, so its effects are unknown: ${String((error as Error)?.message ?? error)}`, grant);
  }
  deps.ledger.reload();
  const late = guard();
  if (late) return deps.ledger.quarantine(pending.key, "ABORTED_OR_LATE", late, grant);
  const nat = normalizeNative(result, req.callId, { log: deps.nested, mark });
  if (!nat.ok) return deps.ledger.quarantine(pending.key, nat.code, nat.reason, grant);
  const facts = extractRun(nat.value);
  if (facts.nonterminal) return deps.ledger.quarantine(pending.key, "NONTERMINAL", facts.nonterminal, grant);
  const joined = deps.ledger.joinForeground(pending.key, { ...facts, grant, guard });
  if (!joined.ok) return joined;
  return { ok: true, key: pending.key, credit: joined.credit, sessionFile, runId: facts.runId };
}

/** Detached `omb_spawn`: one unbound async dispatch at a time; the handle is recorded on return. */
export async function launchDetached(
  ctx: CallContext,
  deps: RunnerDeps,
  req: { input: Record<string, unknown>; callId: string },
): Promise<{ ok: true; key: string; runId: string } | Failure> {
  if (!ctx.isRoot) return fail("ROOT_ONLY", "only the root launches runner attempts");
  const bad = spawnShapeRefusal(req.input);
  if (bad) return bad;
  const agent = str(req.input.agent);
  const role = normalizeRole(agent);
  if (!agent || !role) return fail("SPAWN_TARGET", "agent is required");
  const grant = contextGrant(ctx);
  if (!grant) return fail("NO_GRANT", "a launch needs the root grant bound to its context");
  if (!deps.nested) return fail("NESTED_LOG_MISSING", "a dispatch needs the host nested-call record to authorize the exact nested call");
  if (!deps.ingest?.installed()) return fail("INGEST_NOT_INSTALLED", "the pre-unlink result ingestion must be installed before a detached dispatch");
  const guard = guardOf(deps);
  const early = guard();
  if (early) return fail("ABORTED_OR_LATE", early);
  const params = spawnParams(req.input);
  deps.ledger.reload();
  const nested = checkNested(ctx, { target: "Agent", args: params });
  if (!nested.ok) return fail(nested.code, nested.reason);

  const peerId = `${safe(role)}-${(deps.newId ?? defaultId)()}`;
  const pending = deps.ledger.registerPending({
    callId: req.callId, peerId, generation: 0, role, agent, mode: "async", index: 0, cwd: ctx.workflow.projectRoot,
    profile: deps.profile, model: deps.model ?? null, thinking: deps.thinking ?? null, turnCap: deps.turnCap ?? null, grant,
  });
  if (!pending.ok) return pending;
  const mark = deps.nested.mark();
  let result: unknown;
  try {
    result = await deps.executeTool("subagent", { ...params, context: "fresh", async: true }, execOpts(deps));
  } catch (error) {
    return deps.ledger.quarantine(pending.key, "EXECUTE_ERROR", `the runner call failed, so its effects are unknown: ${String((error as Error)?.message ?? error)}`, grant);
  }
  deps.ledger.reload();
  const late = guard();
  if (late) return deps.ledger.quarantine(pending.key, "ABORTED_OR_LATE", late, grant);
  const nat = normalizeNative(result, req.callId, { log: deps.nested, mark });
  if (!nat.ok) return deps.ledger.quarantine(pending.key, nat.code, nat.reason, grant);
  const handle = extractHandle(nat.value);
  if (!handle) return deps.ledger.quarantine(pending.key, "HANDLE_MISSING", "the runner returned no run handle", grant);
  const set = deps.ledger.setHandle(pending.key, handle, grant);
  if (!set.ok) return set;
  return { ok: true, key: pending.key, runId: handle };
}

/**
 * One controlled detached correction. The selection must equal the child's acknowledged
 * model and thinking (the runner ignores an override), and an OMB-side turn cap is required.
 */
export async function resumeDetached(
  ctx: CallContext,
  deps: RunnerDeps,
  req: { input: Record<string, unknown>; callId: string },
): Promise<{ ok: true; key: string; runId: string; generation: number; monitor: TurnMonitor } | Failure> {
  if (!ctx.isRoot) return fail("ROOT_ONLY", "only the root revives a child");
  const input = req.input;
  for (const k of Object.keys(input)) {
    if (k !== "action" && k !== "id" && k !== "runId" && k !== "message") return fail("HOST_FIELD", `'${k}' cannot be set on a resume: the runner would ignore it`);
  }
  const target = str(input.id) ?? str(input.runId);
  if (input.action !== "resume" || !target) return fail("BAD_INPUT", "resume needs action 'resume' and one run id");
  const grant = contextGrant(ctx);
  if (!grant) return fail("NO_GRANT", "a revival needs the root grant bound to its context");
  if (!deps.nested) return fail("NESTED_LOG_MISSING", "a dispatch needs the host nested-call record to authorize the exact nested call");
  if (!deps.ingest?.installed()) return fail("INGEST_NOT_INSTALLED", "the pre-unlink result ingestion must be installed before a revival dispatch");
  if (!deps.statusDir) return fail("TURN_CONTROL_UNAVAILABLE", "a revival needs the pinned status directory for its OMB-side turn monitor");
  const guard = guardOf(deps);
  const early = guard();
  if (early) return fail("ABORTED_OR_LATE", early);
  deps.ledger.reload();
  const prior = deps.ledger.findByHandle(target);
  if (!prior) return fail("NO_ATTEMPT", "no attempt owns that run handle");
  const nested = checkNested(ctx, { target: "SendMessage", args: input });
  if (!nested.ok) return fail(nested.code, nested.reason);
  const rev = deps.ledger.registerRevival({
    callId: req.callId, priorKey: prior.key, model: deps.model ?? null, thinking: deps.thinking ?? null, turnCap: deps.turnCap ?? 0, grant,
  });
  if (!rev.ok) return rev;
  const params: Record<string, unknown> = { action: "resume" };
  if ("id" in input) params.id = input.id; else params.runId = input.runId;
  if (typeof input.message === "string") params.message = input.message;
  const mark = deps.nested.mark();
  let result: unknown;
  try {
    result = await deps.executeTool("subagent", params, execOpts(deps));
  } catch (error) {
    return deps.ledger.quarantine(rev.key, "EXECUTE_ERROR", `the resume call failed, so its effects are unknown: ${String((error as Error)?.message ?? error)}`, grant);
  }
  deps.ledger.reload();
  const late = guard();
  if (late) return deps.ledger.quarantine(rev.key, "ABORTED_OR_LATE", late, grant);
  const nat = normalizeNative(result, req.callId, { log: deps.nested, mark });
  if (!nat.ok) return deps.ledger.quarantine(rev.key, nat.code, nat.reason, grant);
  const handle = extractHandle(nat.value);
  if (!handle) return deps.ledger.quarantine(rev.key, "HANDLE_MISSING", "the runner returned no run handle for the revival", grant);
  const set = deps.ledger.setHandle(rev.key, handle, grant);
  if (!set.ok) return set;
  const monitor = startTurnMonitor(
    { ledger: deps.ledger, executeTool: deps.executeTool, ...(deps.io ? { io: deps.io } : {}), ...(deps.schedule ? { schedule: deps.schedule } : {}) },
    { key: rev.key, grant, statusDir: deps.statusDir, ...(deps.pollMs !== undefined ? { pollMs: deps.pollMs } : {}) },
  );
  return { ok: true, key: rev.key, runId: handle, generation: rev.generation, monitor };
}

// ------------------------------------------------------- detached result file

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

const STAGE_DIR = ".stage";
const transient = (code: string): boolean => code.startsWith("LEASE");

/**
 * Copy `<resultsDir>/<id>.json` before the runner unlinks it, and record its digest once. The bytes go to a private
 * atomic staging record FIRST; the ledger registration is retried from that snapshot (a lease timeout leaves the stage
 * in place and a later call recovers from it, even after the runner removed the source). The copy counts as complete
 * only when the digest is registered and the destination is written.
 */
export function copyResultFile(
  deps: { ledger: WorkflowLedger; io?: RunnerIo; grant?: RootGrant },
  args: { id: string; resultsDir: string; copyDir: string },
): { ok: true; path: string; digest: string } | Failure {
  const io = deps.io ?? nodeRunnerIo;
  if (!SAFE_ID.test(args.id)) return fail("BAD_INPUT", "the result id is not a plain file stem");
  deps.ledger.reload();
  const src = join(args.resultsDir, `${args.id}.json`);
  const dest = join(args.copyDir, `${args.id}.json`);
  const stageDir = join(args.copyDir, STAGE_DIR);
  const stage = join(stageDir, `${args.id}.json`);
  const known = deps.ledger.copyDigest(args.id);
  const readStage = (): Uint8Array | null => {
    try {
      return io.readFileSync(stage);
    } catch {
      return null;
    }
  };
  /** A conflicting payload: refuse, and with the root grant quarantine the owner (no state change without one). */
  const conflict = (why: string): Failure => {
    const owner = deps.ledger.findByHandle(args.id);
    if (owner && deps.grant) deps.ledger.quarantine(owner.key, "COPY_CONFLICT", why, deps.grant);
    return fail("COPY_CONFLICT", why);
  };
  const writeDest = (bytes: Uint8Array, digest: string): Failure | null => {
    try {
      io.mkdirSync(args.copyDir, { recursive: true, mode: 0o700 });
      io.writeFileSync(dest, bytes, { mode: 0o600, flag: "wx" });
    } catch (error) {
      if ((error as { code?: string })?.code === "EEXIST") {
        try {
          if (sha256(io.readFileSync(dest)) === digest) return null;
        } catch {
          /* falls through */
        }
        return fail("COPY_CONFLICT", `a different file already sits at the copy path of ${args.id}`);
      }
      return fail("COPY_FAILED", `cannot keep the copy: ${String((error as Error)?.message ?? error)}`);
    }
    return null;
  };
  let staged = readStage();
  if (known) {
    if (staged === null || io.existsSync(dest)) return fail("DUPLICATE_RESULT_FILES", `a copy of ${args.id} was already taken`);
    if (sha256(staged) !== known) return conflict(`the staged bytes of ${args.id} differ from the registered digest`);
    return writeDest(staged, known) ?? { ok: true, path: dest, digest: known };
  }
  let source: Uint8Array | null = null;
  let sourceCode = "MISSING_RESULT_FILE";
  try {
    source = io.readFileSync(src);
    JSON.parse(new TextDecoder().decode(source));
  } catch {
    sourceCode = source === null ? "MISSING_RESULT_FILE" : "PARTIAL_RESULT_FILE";
    source = null;
  }
  if (staged !== null && source !== null && sha256(source) !== sha256(staged)) {
    return conflict(`a different payload for ${args.id} is still readable beside the staged one`);
  }
  if (staged === null) {
    if (source === null) return fail(sourceCode, sourceCode === "MISSING_RESULT_FILE" ? `no result file for ${args.id}` : `the result file for ${args.id} is not complete JSON yet`);
    const published = publishStage(io, { stageDir, stage, bytes: source });
    if (published.code === "COPY_FAILED") return fail("COPY_FAILED", published.reason);
    if (published.code === "EXISTS") {
      staged = readStage();
      if (staged === null || sha256(staged) !== sha256(source)) return conflict(`another writer staged a different payload for ${args.id}`);
    } else staged = source;
  }
  const digest = sha256(staged);
  const rec = deps.ledger.recordCopy(args.id, digest, dest, deps.grant);
  if (!rec.ok) {
    if (rec.code !== "DUPLICATE_RESULT_FILES" || io.existsSync(dest)) return rec;
    // A concurrent writer registered the same digest: finish the same copy.
  }
  return writeDest(staged, digest) ?? { ok: true, path: dest, digest };
}

/** Publish the staged snapshot WITHOUT replacing another writer's stage (link, or a checked rename). */
function publishStage(io: RunnerIo, a: { stageDir: string; stage: string; bytes: Uint8Array }): { code: "OK" | "EXISTS" | "COPY_FAILED"; reason: string } {
  const tmp = `${a.stage}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    io.mkdirSync(a.stageDir, { recursive: true, mode: 0o700 });
    io.writeFileSync(tmp, a.bytes, { mode: 0o600, flag: "wx" });
    if (io.linkSync) {
      try {
        io.linkSync(tmp, a.stage);
      } catch (error) {
        if ((error as { code?: string })?.code === "EEXIST") return { code: "EXISTS", reason: "" };
        throw error;
      } finally {
        try {
          io.unlinkSync?.(tmp);
        } catch {
          /* the temp name is private */
        }
      }
    } else {
      if (io.existsSync(a.stage)) return { code: "EXISTS", reason: "" };
      io.renameSync(tmp, a.stage);
    }
    return { code: "OK", reason: "" };
  } catch (error) {
    return { code: "COPY_FAILED", reason: `cannot stage the copy: ${String((error as Error)?.message ?? error)}` };
  }
}

export interface IngestIo {
  readdirSync(path: string): string[];
  watch(dir: string, onEvent: (event: string, name: string | null) => void): { close(): void };
}
export const nodeIngestIo: IngestIo = {
  readdirSync: (p) => nodeFs.readdirSync(p),
  watch: (dir, cb) => nodeFs.watch(dir, { persistent: false }, (e, n) => cb(e, n == null ? null : String(n))),
};

export interface ResultIngest {
  /** Start capturing. Must run before the runner is dispatched; only files that appear afterwards are taken. */
  install(): { ok: true } | Failure;
  installed(): boolean;
  captured(id: string): boolean;
  /** Ids staged but not yet registered (a lease timeout); `retry` re-attempts them from the staged bytes. */
  pending(): string[];
  retry(): void;
  errors(): string[];
  stop(): void;
}

/**
 * The pre-unlink ingestion seam for the pinned results directory: a directory watch installed before dispatch stages
 * and copies each new `<id>.json` once (bytes preserved, digest recorded) the moment it appears. The pinned 0.34.0 runner
 * unlinks the file on its own schedule and offers no supported capture-before-delete handoff, so this narrows but does
 * not close the window: a file removed before the watch event is read stays `MISSING_RESULT_FILE`, gets no credit and
 * needs reconciliation. A notify never triggers a copy.
 */
export function createResultIngest(
  deps: { ledger: WorkflowLedger; io?: RunnerIo; ingestIo?: IngestIo; retryMs?: number; grant?: RootGrant },
  args: { resultsDir: string; copyDir: string },
): ResultIngest {
  const io = deps.io ?? nodeRunnerIo;
  const ingestIo = deps.ingestIo ?? nodeIngestIo;
  const pre = new Set<string>();
  const done = new Set<string>();
  const waiting = new Set<string>();
  const errs: string[] = [];
  let watcher: { close(): void } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    if (timer || !watcher) return;
    timer = setTimeout(() => {
      timer = null;
      retry();
      if (waiting.size > 0) arm();
    }, deps.retryMs ?? 100);
    timer.unref?.();
  };
  const take = (name: string | null) => {
    if (!name || !name.endsWith(".json") || pre.has(name)) return;
    const id = name.slice(0, -5);
    if (!SAFE_ID.test(id) || done.has(id)) return;
    try {
      const r = copyResultFile({ ledger: deps.ledger, io, ...(deps.grant ? { grant: deps.grant } : {}) }, { id, resultsDir: args.resultsDir, copyDir: args.copyDir });
      if (r.ok || r.code === "DUPLICATE_RESULT_FILES") {
        done.add(id);
        waiting.delete(id);
      } else if (transient(r.code)) {
        waiting.add(id);
        arm();
      } else if (r.code !== "MISSING_RESULT_FILE" && r.code !== "PARTIAL_RESULT_FILE") errs.push(`${id}: ${r.code}`);
    } catch (error) {
      errs.push(`${id}: ${String((error as Error)?.message ?? error)}`);
    }
  };
  const retry = () => {
    for (const id of [...waiting]) take(`${id}.json`);
  };
  return {
    install() {
      if (watcher) return { ok: true };
      try {
        io.mkdirSync(args.resultsDir, { recursive: true, mode: 0o700 });
        for (const n of ingestIo.readdirSync(args.resultsDir)) pre.add(n);
        watcher = ingestIo.watch(args.resultsDir, (_e, name) => take(name));
        for (const n of ingestIo.readdirSync(args.resultsDir)) take(n);
      } catch (error) {
        watcher = null;
        return fail("INGEST_INSTALL", `cannot watch the results directory: ${String((error as Error)?.message ?? error)}`);
      }
      return { ok: true };
    },
    installed: () => watcher !== null,
    captured: (id) => done.has(id),
    pending: () => [...waiting],
    retry,
    errors: () => [...errs],
    stop() {
      watcher?.close();
      watcher = null;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/** The pinned `<statusDir>/<runId>/status.json`, reduced to what the ledger compares. Null when unreadable. */
function readStatus(io: RunnerIo, statusDir: string, id: string): TurnStatus | null {
  try {
    const raw: unknown = JSON.parse(new TextDecoder().decode(io.readFileSync(join(statusDir, id, "status.json"))));
    if (!isObj(raw)) return null;
    const steps = Array.isArray(raw.steps) ? raw.steps : [];
    const step = steps.length === 1 && isObj(steps[0]) ? steps[0] : null;
    return {
      runId: str(raw.runId), state: str(raw.state), sessionId: str(raw.sessionId), sessionFile: step ? str(step.sessionFile) : null,
      steps: steps.length, turns: step ? step.turnCount : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Root-side corroboration of a staged detached acknowledgement against the pinned status of its handle.
 * Missing or not-yet-written evidence yields, it never authorizes. The grant is the calling context's own.
 */
export function verifyAsyncStart(
  deps: { ledger: WorkflowLedger; io?: RunnerIo; ctx?: CallContext },
  args: { key: string; statusDir: string },
): { ok: true; ready: boolean } | Failure {
  const io = deps.io ?? nodeRunnerIo;
  deps.ledger.reload();
  const a = deps.ledger.attempt(args.key);
  if (!a) return fail("NO_ATTEMPT", `no attempt ${args.key}`);
  if (!a.runId || !SAFE_ID.test(a.runId)) return fail("HANDLE_PENDING", "the launch handle is not recorded yet");
  const status = readStatus(io, args.statusDir, a.runId);
  if (!status || !str(status.runId) || status.steps !== 1 || !str(status.sessionFile)) return fail("STATUS_NOT_READY", "the pinned status for this handle is not readable yet");
  return deps.ledger.corroborate(args.key, { runId: status.runId as string, sessionFile: status.sessionFile as string }, contextGrant(deps.ctx));
}

const interruptFailed = (out: unknown): boolean => isObj(out) && (out.isError === true || (isObj(out.result) && out.result.isError === true));

/**
 * OMB-side turn cap, enforced while the revival runs. The handle's pinned status must be this revival's own (handle,
 * child file, parent session, sole step) and its count is recorded. Over the cap the attempt is revoked and the runner's
 * interrupt control is asked to stop the child; "Interrupt requested" is only a request, so `stopped` is true only when
 * the status afterwards is terminal or paused. Unreadable evidence or a failed interrupt call quarantines (no credit).
 */
export async function enforceTurnCap(
  deps: { ledger: WorkflowLedger; executeTool: ExecuteTool; io?: RunnerIo },
  args: { key: string; statusDir: string; allowMissing?: boolean; grant?: RootGrant },
): Promise<{ ok: true; exceeded: false; missing?: true } | (Failure & { stopped?: boolean; requested?: boolean })> {
  const io = deps.io ?? nodeRunnerIo;
  deps.ledger.reload();
  const a = deps.ledger.attempt(args.key);
  if (!a || a.kind !== "revival" || !a.runId || !SAFE_ID.test(a.runId)) return fail("WRONG_KIND", "only a revival with a handle is counted");
  const capped = a.state === "quarantined" && a.reasons.includes("TURN_CAP_EXCEEDED");
  if (!capped) {
    const status = readStatus(io, args.statusDir, a.runId);
    if (!status) {
      if (args.allowMissing === true) return { ok: true, exceeded: false, missing: true };
      return deps.ledger.quarantine(args.key, "TURN_EVIDENCE_UNAVAILABLE", "the pinned status for the revival is unreadable, so its cap cannot be enforced", args.grant);
    }
    const seen = deps.ledger.observeStatus(args.key, status, args.grant);
    if (seen.ok) return { ok: true, exceeded: false };
    if (seen.code !== "TURN_CAP_EXCEEDED") return seen;
  }
  try {
    const stop = await deps.executeTool("subagent", { action: "interrupt", id: a.runId });
    if (interruptFailed(stop)) throw new Error("the runner refused the interrupt");
  } catch (error) {
    return { ...deps.ledger.quarantine(args.key, "TURN_STOP_FAILED", `the over-cap revival could not be stopped: ${String((error as Error)?.message ?? error)}`, args.grant), stopped: false };
  }
  deps.ledger.reload();
  const after = readStatus(io, args.statusDir, a.runId);
  // `stopped` needs the SAME exact binding as any live status (handle, child file, parent session, sole step), not only a state.
  const bound = after !== null && deps.ledger.checkStatus(args.key, after, false) === null;
  const stopped = bound && after !== null && (after.state === "complete" || after.state === "failed" || after.state === "paused");
  return { ok: false, code: "TURN_CAP_EXCEEDED", reason: "the revival is over its OMB-side turn cap", isError: true, stopped, requested: true };
}

export type Schedule = (fn: () => void, ms: number) => { cancel(): void };
const defaultSchedule: Schedule = (fn, ms) => {
  const h = setInterval(fn, ms);
  h.unref?.();
  return { cancel: () => clearInterval(h) };
};

export interface TurnMonitor { stop(): void; tick(): Promise<void> }

/**
 * The root monitor of one revival: every tick re-reads the handle's status, enforces the cap and keeps asking the runner
 * to stop an over-cap child until its status is terminal. It fails closed: evidence that stays unreadable past the grace
 * ticks, or a control error, quarantines the attempt. It ends when the attempt completes, goes stale or is quarantined.
 */
export function startTurnMonitor(
  deps: { ledger: WorkflowLedger; executeTool: ExecuteTool; io?: RunnerIo; schedule?: Schedule; graceTicks?: number },
  args: { key: string; statusDir: string; pollMs?: number; grant?: RootGrant },
): TurnMonitor {
  let misses = 0;
  let busy = false;
  let off = false;
  let handle: { cancel(): void } | null = null;
  const stop = () => {
    off = true;
    handle?.cancel();
  };
  const tick = async () => {
    if (off || busy) return;
    busy = true;
    try {
      deps.ledger.reload();
      const a = deps.ledger.attempt(args.key);
      const capped = a?.state === "quarantined" && a.reasons.includes("TURN_CAP_EXCEEDED");
      if (!a || a.state === "completed" || a.state === "stale" || (a.state === "quarantined" && !capped)) {
        stop();
        return;
      }
      const r = await enforceTurnCap(deps, { key: args.key, statusDir: args.statusDir, allowMissing: misses < (deps.graceTicks ?? 30), ...(args.grant ? { grant: args.grant } : {}) });
      if (r.ok) {
        if (r.missing) misses += 1;
      } else if (r.code === "TURN_CAP_EXCEEDED") {
        if (r.stopped === true) stop();
      } else stop();
    } catch (error) {
      try {
        deps.ledger.quarantine(args.key, "TURN_MONITOR_ERROR", `the turn monitor failed: ${String((error as Error)?.message ?? error)}`, args.grant);
      } catch {
        /* nothing more can be done */
      }
      stop();
    } finally {
      busy = false;
    }
  };
  handle = (deps.schedule ?? defaultSchedule)(() => {
    void tick();
  }, args.pollMs ?? 1000);
  if (off) handle.cancel();
  return { stop, tick };
}

/** Join an attempt to its copied result file (digest re-checked) and, for a revival, its own pinned terminal status. */
export function joinDetachedFile(
  deps: { ledger: WorkflowLedger; io?: RunnerIo; ctx?: CallContext; guard?: () => string | null },
  args: { key: string; copyDir: string; statusDir?: string },
): { ok: true; credit: boolean; replayed?: true } | Failure {
  const io = deps.io ?? nodeRunnerIo;
  // The context grant is validated BEFORE any read of the copy or any ledger mutation (corrupt-copy path included).
  const grant = contextGrant(deps.ctx);
  if (!grant) return fail("NO_GRANT", "a join needs the root grant bound to its context");
  deps.ledger.reload();
  const refused = deps.ledger.checkGrant(grant);
  if (refused) return refused;
  const a = deps.ledger.attempt(args.key);
  if (!a) return fail("NO_ATTEMPT", `no attempt ${args.key}`);
  const id = a.runId;
  if (!id || !SAFE_ID.test(id)) return fail("MISSING_RESULT_FILE", "the attempt has no run handle to look up");
  const want = deps.ledger.copyDigest(id);
  if (!want) return fail("MISSING_RESULT_FILE", `no copied result file for ${id}`);
  let bytes: Uint8Array;
  try {
    bytes = io.readFileSync(join(args.copyDir, `${id}.json`));
  } catch {
    return fail("MISSING_RESULT_FILE", `the copy of ${id} is gone`);
  }
  if (sha256(bytes) !== want) return deps.ledger.quarantine(args.key, "ALTERED_RESULT_FILE", `the copy of ${id} differs from the digest taken on arrival`, grant);
  let record: unknown;
  try {
    record = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return deps.ledger.quarantine(args.key, "BAD_RESULT_FILE", "the copied result file is not JSON", grant);
  }
  if (!isObj(record)) return deps.ledger.quarantine(args.key, "BAD_RESULT_FILE", "the copied result file is not an object", grant);
  const status = a.kind === "revival" && args.statusDir ? readStatus(io, args.statusDir, id) : null;
  return deps.ledger.joinDetached(args.key, record, { status, grant, ...(deps.guard ? { guard: deps.guard } : {}) });
}

/** `omb_wait`: read the durable validated receipt under the root grant; never the runner's wait text. `PENDING` yields. */
export async function waitForReceipt(
  deps: { ledger: WorkflowLedger; ctx?: CallContext; now?: () => number; sleep?: (ms: number) => Promise<void> },
  args: { key: string; timeoutMs: number; pollMs?: number },
): Promise<{ ok: true; status: "COMPLETE"; credit: boolean } | { ok: true; status: "PENDING" } | Failure> {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const until = now() + Math.max(0, args.timeoutMs);
  for (;;) {
    deps.ledger.reload();
    const r = deps.ledger.receiptFor(args.key, contextGrant(deps.ctx));
    if (!r.ok) return r;
    if (r.state === "completed") return { ok: true, status: "COMPLETE", credit: r.credit === true };
    if (r.state === "quarantined" || r.state === "stale") return fail("NO_CREDIT", `attempt is ${r.state}`);
    if (now() >= until) return { ok: true, status: "PENDING" };
    await sleep(args.pollMs ?? 50);
  }
}

// ------------------------------------------------------------ child side

export interface InitReceipt { ok?: unknown; operation?: unknown; transport?: unknown; modelTurn?: unknown; workspace?: unknown; team?: unknown; connectionId?: unknown }

/** Validate a fixture (or later N3) init receipt: a successful non-model `init` of the expected workspace. */
export function checkInitReceipt(receipt: unknown, expect: { workspace?: string; team?: string } = {}): string | null {
  if (!isObj(receipt)) return "no init receipt";
  if (receipt.ok !== true || receipt.operation !== "init") return "the init receipt is not a successful init";
  if (receipt.modelTurn !== false) return "the bootstrap must not run a model turn";
  if (!str(receipt.connectionId)) return "the init receipt has no connection id";
  if (expect.workspace !== undefined && receipt.workspace !== expect.workspace) return "wrong workspace in the init receipt";
  if (expect.team !== undefined && receipt.team !== expect.team) return "wrong team in the init receipt";
  return null;
}

export interface ChildStart {
  ledger: WorkflowLedger;
  env: Readonly<Record<string, string | undefined>>;
  sessionFile: string;
  localSessionId: string;
  cwd: string;
  profile: string;
  model?: string | null;
  thinking?: string | null;
  /** Non-model bootstrap (runs outside any lease). A fixture init receipt in P1. */
  bootstrap?: () => Promise<unknown> | unknown;
  /** Explicit transport-free readiness (Fast Turbo). Exactly one of bootstrap or transportFree. */
  transportFree?: boolean;
  expectInit?: { workspace?: string; team?: string };
  /** The parent session the child reports; defaults to PI_SUBAGENT_PARENT_SESSION. */
  parentHint?: string | null;
}

/**
 * The child's `session_start`: acknowledge against the parent's pending record, run the
 * non-model bootstrap, then re-check epoch and generation and commit readiness. Runner env
 * fields only cross-check what the pending record already says.
 */
export async function onChildSessionStart(c: ChildStart): Promise<{ ok: true; key: string; generation: number; ready: boolean } | Failure> {
  const env = c.env ?? {};
  if (!str(env.PI_SUBAGENT_CHILD) || ["0", "false", "no", "off"].includes(String(env.PI_SUBAGENT_CHILD).toLowerCase())) {
    return fail("NOT_A_CHILD", "no runner child marker: nothing to acknowledge");
  }
  const role = normalizeRole(env.PI_SUBAGENT_CHILD_AGENT);
  const rawIndex = str(env.PI_SUBAGENT_CHILD_INDEX);
  if (!role || (rawIndex !== null && !/^\d+$/.test(rawIndex))) return fail("BAD_ACK", "incomplete child markers");
  const ack: AckInput = {
    sessionFile: c.sessionFile, localSessionId: c.localSessionId, cwd: c.cwd, profile: c.profile, index: rawIndex === null ? 0 : Number(rawIndex),
    role, agent: str(env.PI_SUBAGENT_CHILD_AGENT), model: c.model ?? null, thinking: c.thinking ?? null, runIdHint: str(env.PI_SUBAGENT_RUN_ID), parentHint: c.parentHint ?? str(env.PI_SUBAGENT_PARENT_SESSION),
  };
  c.ledger.reload();
  const acked = c.ledger.acknowledge(ack);
  if (!acked.ok) return acked;

  // Bootstrap outside any lease; a stale epoch is caught again by commitReadiness.
  let problem: string | null = null;
  if (c.transportFree === true && !c.bootstrap) {
    problem = null;
  } else if (c.bootstrap && c.transportFree !== true) {
    try {
      problem = checkInitReceipt(await c.bootstrap(), c.expectInit);
    } catch (error) {
      problem = `bootstrap failed: ${String((error as Error)?.message ?? error)}`;
    }
  } else {
    problem = "readiness needs exactly one of a bootstrap or the transport-free mode";
  }
  c.ledger.reload();
  if (problem) return c.ledger.quarantine(acked.key, "BOOTSTRAP_FAILED", problem);
  const ready = c.ledger.commitReadiness(acked.key, { epoch: acked.rootEpoch, generation: acked.generation });
  if (!ready.ok) return ready;
  return { ok: true, key: acked.key, generation: acked.generation, ready: ready.ready };
}

/** A checked call inside the child: allowed only once the attempt is ready, before any terminal result. */
export function checkChildDispatch(
  ledger: WorkflowLedger,
  id: { childSession: string; generation: number },
  call: { callId: string; tool: string },
): { ok: true; key: string } | Failure {
  ledger.reload();
  return ledger.checkDispatch(id, call);
}

/** A child's `session_shutdown`: diagnostic only. The root is never deactivated by it. */
export function onChildShutdown(ledger: WorkflowLedger, id: { childSession: string; generation: number }) {
  ledger.reload();
  return ledger.childExited(id);
}
