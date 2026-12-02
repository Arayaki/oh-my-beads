/**
 * oh-my-beads pi extension — per-call host context (P2.2, CONTRACTS.md C1 and C3).
 *
 * `scripts/core/host.mjs` (`piHost`) is the host object the shared core takes.
 * This module builds one of those for every tool call and adds what the pi side
 * needs around it:
 *
 *  - `roleSource`: who is calling. Only process markers the pinned runner sets and
 *    the adapter's own acknowledgement are read; nothing the model supplies.
 *    A caller that is neither a clean root nor a fully marked child has no role
 *    and runs nothing.
 *  - `createCallContext`: the local (physical) cwd and session of the process kept
 *    apart from the workflow identity (`projectRoot`, `workflowId`, issuer,
 *    generation). Child identity is keyed by peer + generation + child session,
 *    never by run id.
 *  - `prepareCall` / `dispatchChecked`: the checked dispatch. A pi tool name that
 *    is not in `toolmap.ts`, a tool outside the caller's allowlist, or input that
 *    does not canonicalize is refused before anything runs, and a refused call
 *    leaves no side effect and no receipt.
 *  - `PermitStore`: the exact, single-use, host-issued permit a nested call (the
 *    pinned runner's `subagent`, which stays active but hidden) needs. No permit,
 *    no dispatch.
 *
 * Nothing here reads `process`, the clock or the filesystem: env, clock and paths
 * come in through options, and the host is `piHost()` from the core.
 *
 * Only erasable TypeScript is used so Node's type stripping can load this file.
 */

import { isAbsolute, resolve } from "node:path";
import { piHost } from "../../scripts/core/host.mjs";
import {
  ROOT_ROLE_BY_MODE,
  canonicalKey,
  classify,
  isToolAllowed,
  normalizeMode,
  normalizeRole,
  spawnableRoles,
  toCanonicalInput,
  toolSetFor,
} from "./toolmap.ts";
import type { Classification, Mode, Tier } from "./toolmap.ts";

export type Env = Readonly<Record<string, string | undefined>>;

/** Stable reason codes of a refusal (C3 "refusals as tool errors with stable reason codes"). */
export type RefusalCode =
  | "UNCLASSIFIED_TOOL"
  | "TOOL_NOT_ALLOWED"
  | "BAD_INPUT"
  | "SPAWN_TARGET"
  | "NO_PERMIT"
  | "IDENTITY"
  | "UNSUPPORTED_CALLER";

export interface Refusal {
  ok: false;
  code: RefusalCode;
  reason: string;
  /** Always true: a refusal is reported to the model as a tool error. */
  isError: true;
}

const refuse = (code: RefusalCode, reason: string): Refusal => ({ ok: false, code, reason, isError: true });

/** Environment variables only a spawned pi child carries (mirrors scripts/core/workflow.mjs). */
export const CHILD_ENV_MARKERS: ReadonlyArray<string> = Object.freeze([
  "PI_SUBAGENT_CHILD",
  "PI_SUBAGENT_PARENT_SESSION",
  "PI_SUBAGENT_CHILD_AGENT",
  "PI_SUBAGENT_RUN_ID",
  "PI_SUBAGENT_CHILD_INDEX",
]);

const present = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const truthy = (v: unknown): boolean => present(v) && !["0", "false", "no", "off"].includes(v.trim().toLowerCase());
const isGeneration = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

// ------------------------------------------------------------------ roleSource

/** What the adapter learned from the child's own acknowledgement (never from the model). */
export interface ChildAck {
  peerId?: string;
  localSessionId?: string;
  generation?: number;
  role?: string;
  sessionFile?: string;
}

export interface RoleSourceInput {
  env: Env;
  mode: unknown;
  ack?: ChildAck | null;
}

export type RoleResult =
  | { ok: true; kind: "root"; role: string; mode: Mode }
  | { ok: true; kind: "child"; role: string; mode: Mode; runId: string | null; parentSession: string | null; index: number }
  | Refusal;

/**
 * The role of the caller in one mode.
 *
 *  - no child marker at all: the root, running as the mode's root role;
 *  - `PI_SUBAGENT_CHILD` plus a child agent that names a listed, non-root role of
 *    the mode: that child;
 *  - anything else (a Supervisor run, a half-marked child, an unknown agent, an
 *    agent that names the root role, an ack that disagrees): refused.
 *
 * pi-subagents rotates the run id on `resume`, so the run id is reported but is
 * never part of the role decision.
 */
export function roleSource(input: RoleSourceInput): RoleResult {
  const env = input?.env ?? {};
  const mode = normalizeMode(input?.mode);
  if (!mode) return refuse("UNSUPPORTED_CALLER", "unknown mode: no role table applies");
  const rootRole = ROOT_ROLE_BY_MODE[mode];
  const ack = input?.ack ?? null;
  if (env.OMB_SUPERVISOR_RUN === "1") {
    return refuse("UNSUPPORTED_CALLER", "a Supervisor run has its own isolated set and no model tool here");
  }
  const marked = CHILD_ENV_MARKERS.some((name) => present(env[name]));
  if (!marked) {
    if (ack?.role !== undefined && normalizeRole(ack.role) !== rootRole) {
      return refuse("IDENTITY", `the acknowledged role is not the ${mode} root`);
    }
    return { ok: true, kind: "root", role: rootRole, mode };
  }
  if (!truthy(env.PI_SUBAGENT_CHILD) || !present(env.PI_SUBAGENT_CHILD_AGENT)) {
    return refuse("UNSUPPORTED_CALLER", "incomplete child markers: a child needs PI_SUBAGENT_CHILD and PI_SUBAGENT_CHILD_AGENT");
  }
  const role = normalizeRole(env.PI_SUBAGENT_CHILD_AGENT);
  if (!role || role === rootRole || role === "master" || role === "root" || !toolSetFor(mode, role)) {
    return refuse("UNSUPPORTED_CALLER", `child agent '${String(env.PI_SUBAGENT_CHILD_AGENT)}' is not a listed ${mode} peer role`);
  }
  if (ack?.role !== undefined && normalizeRole(ack.role) !== role) {
    return refuse("IDENTITY", "the acknowledged role disagrees with the child agent marker");
  }
  const rawIndex = env.PI_SUBAGENT_CHILD_INDEX;
  const index = present(rawIndex) && /^\d+$/.test(rawIndex.trim()) ? Number(rawIndex.trim()) : 0;
  return {
    ok: true,
    kind: "child",
    role,
    mode,
    runId: present(env.PI_SUBAGENT_RUN_ID) ? env.PI_SUBAGENT_RUN_ID : null,
    parentSession: present(env.PI_SUBAGENT_PARENT_SESSION) ? env.PI_SUBAGENT_PARENT_SESSION : null,
    index,
  };
}

// ------------------------------------------------------------- call context

export interface CallContextOptions {
  mode: unknown;
  tier?: Tier;
  env: Env;
  /** Canonical checkout of the workflow. */
  projectRoot: string;
  /** Workflow id: the root's session id. */
  workflowId: string;
  /** This process's own session (physical). */
  localSessionId: string;
  /** This process's own cwd (physical). */
  localCwd: string;
  /** This process's own transcript, when known. */
  transcriptPath?: string | null;
  /** The child's acknowledgement: peer id, generation, child session. */
  ack?: ChildAck | null;
  now?: () => number;
  homeDir?: string;
  configDir?: string;
  pluginRoot?: string | null;
  /** Anything else `piHost()` accepts (spawn, spawnSync, io, transcript, context ...). */
  hostOverrides?: Record<string, unknown>;
  permits?: PermitStore;
}

export interface WorkflowIdentity {
  projectRoot: string;
  workflowId: string;
  role: string;
  isRoot: boolean;
  index: number;
  generation: number;
  localSessionId: string;
  localCwd: string;
  peerId?: string;
  parentId?: string;
  runId?: string;
  sessionFile?: string;
}

export interface CallContext {
  mode: Mode;
  tier: Tier | undefined;
  role: string;
  isRoot: boolean;
  /** `piHost()` for this call: fresh, with a frozen copy of the env. */
  host: any;
  /** The workflow identity the core's selector receives (C1). */
  workflow: Readonly<WorkflowIdentity>;
  /** The process's own session and cwd; never replaced by workflow values. */
  physical: Readonly<{ sessionId: string; cwd: string; transcriptPath: string | null }>;
  permits: PermitStore;
}

/**
 * One call's context. The local cwd and session are physical and stay in
 * `physical` (and become `session_id`/`cwd` of the hook input); the workflow
 * identity is a separate object. A root's own session is the workflow id; a child
 * needs a peer id and a child session from its acknowledgement.
 */
export function createCallContext(options: CallContextOptions): { ok: true; ctx: CallContext } | Refusal {
  const who = roleSource({ env: options.env, mode: options.mode, ack: options.ack ?? null });
  if (!who.ok) return who;
  const need = (name: string, v: unknown): string | null => (present(v) ? null : `${name} is required`);
  const missing =
    need("projectRoot", options.projectRoot) ?? need("workflowId", options.workflowId) ??
    need("localSessionId", options.localSessionId) ?? need("localCwd", options.localCwd);
  if (missing) return refuse("IDENTITY", missing);
  if (!isAbsolute(options.projectRoot) || !isAbsolute(options.localCwd)) {
    return refuse("IDENTITY", "projectRoot and localCwd must be absolute paths");
  }

  const base = {
    projectRoot: options.projectRoot,
    workflowId: options.workflowId,
    role: who.role,
    localSessionId: options.localSessionId,
    localCwd: options.localCwd,
  };
  let workflow: WorkflowIdentity;
  if (who.kind === "root") {
    if (options.localSessionId !== options.workflowId) {
      return refuse("IDENTITY", "the root's own session must be the workflow id");
    }
    if (resolve(options.localCwd) !== resolve(options.projectRoot)) {
      return refuse("IDENTITY", "the root's own cwd must be the workflow checkout");
    }
    workflow = { ...base, isRoot: true, index: 0, generation: 0 };
  } else {
    const ack = options.ack ?? {};
    const generation = ack.generation === undefined ? 0 : ack.generation;
    if (!present(ack.peerId)) return refuse("IDENTITY", "a child needs a peer id from its acknowledgement");
    if (!isGeneration(generation)) return refuse("IDENTITY", "the child generation must be a non-negative integer");
    if (ack.localSessionId !== undefined && ack.localSessionId !== options.localSessionId) {
      return refuse("IDENTITY", "the acknowledged child session is not this process's session");
    }
    if (options.localSessionId === options.workflowId) {
      return refuse("IDENTITY", "a child session cannot be the workflow session");
    }
    workflow = { ...base, isRoot: false, index: Math.max(1, who.index), generation, peerId: ack.peerId };
    if (who.parentSession) workflow.parentId = who.parentSession;
    if (who.runId) workflow.runId = who.runId;
    if (present(ack.sessionFile)) workflow.sessionFile = ack.sessionFile;
  }

  const env = Object.freeze({ ...options.env });
  const overrides: Record<string, unknown> = {
    ...(options.hostOverrides ?? {}),
    env,
    projectDir: options.localCwd,
    // Only a root is a fresh local root; a child never selects a workflow by its own say-so.
    localRoot: who.kind === "root" ? { sessionId: options.localSessionId, projectRoot: options.projectRoot } : null,
  };
  if (options.now) overrides.now = options.now;
  if (options.homeDir !== undefined) overrides.homeDir = options.homeDir;
  if (options.configDir !== undefined) overrides.configDir = options.configDir;
  if (options.pluginRoot !== undefined) overrides.pluginRoot = options.pluginRoot;
  const host = piHost(overrides);

  const ctx: CallContext = {
    mode: who.mode,
    tier: options.tier,
    role: who.role,
    isRoot: who.kind === "root",
    host,
    workflow: Object.freeze(workflow),
    physical: Object.freeze({
      sessionId: options.localSessionId,
      cwd: options.localCwd,
      transcriptPath: options.transcriptPath ?? null,
    }),
    permits: options.permits ?? new PermitStore({ now: host.now }),
  };
  return { ok: true, ctx };
}

// ------------------------------------------------------------------- permits

export interface Permit {
  target: string;
  args: unknown;
  caller: string;
  role: string;
  generation: number;
  /**
   * The literal `agent` string the runner will resolve (pi-subagents 0.34.0 matches the agent
   * name literally, not by role). Set on an `omb_spawn` permit; a nested call must carry the
   * identical string, so another spelling or alias of the same role cannot spend it.
   */
  runnerAgent?: string;
}

export interface PermitStoreOptions {
  now?: () => number;
  ttlMs?: number;
  max?: number;
}

const permitKey = (p: Permit): string =>
  canonicalKey({
    target: p.target,
    args: p.args,
    caller: p.caller,
    role: p.role,
    generation: p.generation,
    runnerAgent: p.runnerAgent ?? null,
  });

/**
 * Live, exact, single-use permits. A permit names the target tool, the canonical
 * args, the caller, its role and its generation; any difference is no permit.
 */
export class PermitStore {
  private live: Map<string, number>;
  private now: () => number;
  private ttlMs: number;
  private max: number;

  constructor(options: PermitStoreOptions = {}) {
    this.live = new Map();
    this.now = options.now ?? (() => 0);
    this.ttlMs = options.ttlMs ?? 60_000;
    this.max = options.max ?? 256;
  }

  issue(permit: Permit): Permit {
    const t = this.now();
    for (const [k, exp] of this.live) if (exp <= t) this.live.delete(k);
    if (this.live.size >= this.max) throw new Error("permit store is full");
    this.live.set(permitKey(permit), t + this.ttlMs);
    return permit;
  }

  /** True once, when an identical unexpired permit was issued. */
  consume(permit: Permit): boolean {
    const k = permitKey(permit);
    const exp = this.live.get(k);
    if (exp === undefined) return false;
    this.live.delete(k);
    return exp > this.now();
  }

  get size(): number {
    return this.live.size;
  }
}

// ------------------------------------------------------------ checked dispatch

export interface CallRequest {
  toolName: unknown;
  input: unknown;
  toolCallId?: string;
}

export interface PreparedCall {
  ok: true;
  /** pi tool name. */
  tool: string;
  classification: Classification;
  /** Canonical CC tool name and input the core sees. */
  ccTool: string;
  ccInput: Record<string, unknown>;
  /** The permit issued for this exact call (also on `hookInput.permit`). */
  permit: Permit;
  /** CC-shaped hook payload: physical session/cwd, plus the workflow identity. */
  hookInput: Record<string, unknown>;
  /** The trusted identity for the enforcer's `options.workflow`. */
  workflow: Readonly<WorkflowIdentity>;
}

const PATH_FIELDS_BY_CC: Readonly<Record<string, ReadonlyArray<string>>> = Object.freeze({
  Read: ["file_path"],
  Edit: ["file_path"],
  Write: ["file_path"],
  Grep: ["path"],
  Glob: ["path"],
  LS: ["path"],
});

function canonicalizeInput(ctx: CallContext, ccTool: string, input: Record<string, unknown>): Record<string, unknown> {
  const fields = PATH_FIELDS_BY_CC[ccTool];
  if (!fields) return input;
  const out = { ...input };
  for (const k of fields) {
    const v = out[k];
    if (typeof v === "string" && v !== "") out[k] = isAbsolute(v) ? resolve(v) : resolve(ctx.physical.cwd, v);
  }
  return out;
}

// pi-subagents 0.34.0 (src/extension/schemas.ts) names the launch target `agent`
// (single), `tasks[].agent` (parallel) and `chain[].agent` or `chain[].parallel`
// (chain); a resume is `action: "resume"` plus `id` or `runId`. These checks read the
// fields the pinned runner reads, so what is checked is what is launched.

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Target keys the pinned runner ignores (or that turn the call into a management call). */
const FOREIGN_TARGET_KEYS: ReadonlyArray<string> = ["subagent_type", "subagent", "action", "config", "chainName"];

function checkAgentName(mode: unknown, where: string, v: unknown): string | null {
  const role = typeof v === "string" ? normalizeRole(v) : null;
  return role && spawnableRoles(mode).includes(role) ? null : `omb_spawn ${where} is not a ${String(mode)} spawnable role`;
}

function checkChainStep(mode: unknown, where: string, step: unknown): string | null {
  if (!isObj(step)) return `omb_spawn ${where} must be an object`;
  const hasAgent = "agent" in step;
  const hasParallel = "parallel" in step;
  if (hasAgent === hasParallel) return `omb_spawn ${where} needs exactly one of agent or parallel`;
  for (const k of FOREIGN_TARGET_KEYS) if (k in step) return `omb_spawn ${where} carries unknown target field '${k}'`;
  if (hasAgent) return checkAgentName(mode, `${where}.agent`, step.agent);
  const par = step.parallel;
  if (Array.isArray(par)) {
    if (par.length === 0) return `omb_spawn ${where}.parallel is empty`;
    for (let i = 0; i < par.length; i++) {
      const e = par[i];
      if (!isObj(e)) return `omb_spawn ${where}.parallel[${i}] must be an object`;
      for (const k of FOREIGN_TARGET_KEYS) if (k in e) return `omb_spawn ${where}.parallel[${i}] carries unknown target field '${k}'`;
      const r = checkAgentName(mode, `${where}.parallel[${i}].agent`, e.agent);
      if (r) return r;
    }
    return null;
  }
  if (isObj(par)) {
    for (const k of FOREIGN_TARGET_KEYS) if (k in par) return `omb_spawn ${where}.parallel carries unknown target field '${k}'`;
    return checkAgentName(mode, `${where}.parallel.agent`, par.agent);
  }
  return `omb_spawn ${where}.parallel must be an array or an object`;
}

/** Null when every launch target of the call is a spawnable role; else the refusal reason. */
function checkSpawnTargets(mode: unknown, input: Record<string, unknown>): string | null {
  for (const k of FOREIGN_TARGET_KEYS) if (k in input) return `omb_spawn carries unknown target field '${k}'`;
  const present = (["agent", "tasks", "chain"] as const).filter((k) => k in input);
  if (present.length !== 1) return "omb_spawn needs exactly one of agent, tasks or chain";
  if (present[0] === "agent") return checkAgentName(mode, "agent", input.agent);
  const list = input[present[0]];
  if (!Array.isArray(list) || list.length === 0) return `omb_spawn ${present[0]} must be a non-empty array`;
  for (let i = 0; i < list.length; i++) {
    const where = `${present[0]}[${i}]`;
    if (present[0] === "chain") {
      const r = checkChainStep(mode, where, list[i]);
      if (r) return r;
      continue;
    }
    const e = list[i];
    if (!isObj(e)) return `omb_spawn ${where} must be an object`;
    for (const k of FOREIGN_TARGET_KEYS) if (k in e) return `omb_spawn ${where} carries unknown target field '${k}'`;
    const r = checkAgentName(mode, `${where}.agent`, e.agent);
    if (r) return r;
  }
  return null;
}

/**
 * The one canonical CC `Agent` input for a verified single spawn. `subagent_type` comes from the
 * agent name `checkSpawnTargets` accepted (never from a payload field) and `prompt` is the runner's
 * `task`, so the core's spawn rule and review-seat gate read what the runner launches. `agent` and
 * `task` are not carried on it; the pi payload sent to the runner still has them.
 * `tasks` and `chain` are not one `Agent` call and are refused here until each child is prepared on its own.
 */
function spawnCcInput(input: Record<string, unknown>): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  if ("tasks" in input || "chain" in input) {
    return { ok: false, reason: "omb_spawn tasks and chain are not dispatched as one call; spawn one agent per call" };
  }
  if ("prompt" in input) return { ok: false, reason: "omb_spawn carries unknown target field 'prompt'" };
  const role = typeof input.agent === "string" ? normalizeRole(input.agent) : null;
  if (!role) return { ok: false, reason: "omb_spawn agent is not a role name" };
  if (input.task !== undefined && typeof input.task !== "string") return { ok: false, reason: "omb_spawn task must be a string" };
  const { agent: _agent, task, ...rest } = input;
  return { ok: true, value: { ...rest, subagent_type: `oh-my-beads:${role}`, prompt: typeof task === "string" ? task : "" } };
}

const RESUME_KEYS: ReadonlyArray<string> = ["action", "id", "runId", "message"];

/** Null for `{action: "resume", id|runId, message?}`; anything else is refused. */
function checkResumeShape(input: Record<string, unknown>): string | null {
  for (const k of Object.keys(input)) {
    if (!RESUME_KEYS.includes(k)) return `omb_resume: unknown field '${k}'`;
  }
  if (input.action !== "resume") return "omb_resume: action must be 'resume'";
  const ids = (["id", "runId"] as const).filter((k) => input[k] !== undefined);
  if (ids.length !== 1) return "omb_resume: exactly one of id or runId is required";
  const id = input[ids[0]];
  if (typeof id !== "string" || id.trim() === "") return `omb_resume: ${ids[0]} must be a non-empty string`;
  if (input.message !== undefined && typeof input.message !== "string") return "omb_resume: message must be a string";
  return null;
}

/**
 * Decide one call before anything runs. A refusal has a stable code; nothing is
 * issued, recorded or executed for it.
 *
 * The class of the call (`classification.candidateAffecting`) comes from the tool
 * table, never from a field of the input.
 */
export function prepareCall(ctx: CallContext, request: CallRequest): PreparedCall | Refusal {
  const name = request?.toolName;
  const cls = classify(name);
  if (!cls) return refuse("UNCLASSIFIED_TOOL", `tool '${String(name)}' is not classified and is never dispatched`);
  if (!isToolAllowed(ctx.mode, ctx.role, cls.tool, ctx.tier)) {
    return refuse("TOOL_NOT_ALLOWED", `${cls.tool} is not in the ${ctx.mode} ${ctx.role} tool set`);
  }
  const mapped = toCanonicalInput(cls.tool, request.input);
  if (!mapped.ok) return refuse("BAD_INPUT", mapped.reason);
  let coreInput = mapped.value;

  if (cls.tool === "omb_spawn") {
    const bad = checkSpawnTargets(ctx.mode, mapped.value);
    if (bad) return refuse("SPAWN_TARGET", bad);
    const spawn = spawnCcInput(mapped.value);
    if (!spawn.ok) return refuse("SPAWN_TARGET", spawn.reason);
    coreInput = spawn.value;
  } else if (cls.tool === "omb_resume") {
    const bad = checkResumeShape(mapped.value);
    if (bad) return refuse("BAD_INPUT", bad);
  }

  const ccInput = canonicalizeInput(ctx, cls.cc, coreInput);
  const permit: Permit = {
    target: cls.cc,
    args: ccInput,
    caller: ctx.workflow.peerId ?? "",
    role: ctx.role,
    generation: ctx.workflow.generation,
  };
  // The runner resolves `agent` literally, so the permit pins the exact string it will receive.
  if (cls.tool === "omb_spawn" && typeof mapped.value.agent === "string") permit.runnerAgent = mapped.value.agent;
  // Only a call that can reach a nested dispatch (the runner's `subagent`) is stored: a
  // read or an edit never consumes a permit, so storing it would only fill the store.
  // Every call still carries its permit on the hook input for the core's drift check.
  if (cls.effect === "spawn") {
    try {
      ctx.permits.issue(permit);
    } catch {
      return refuse("NO_PERMIT", "the permit store is full: no new dispatch is permitted");
    }
  }
  const hookInput: Record<string, unknown> = {
    tool_name: cls.cc,
    tool_input: ccInput,
    session_id: ctx.physical.sessionId,
    cwd: ctx.physical.cwd,
    workflow: ctx.workflow,
    permit,
  };
  if (ctx.physical.transcriptPath) hookInput.transcript_path = ctx.physical.transcriptPath;
  if (typeof request.toolCallId === "string") hookInput.tool_use_id = request.toolCallId;
  return {
    ok: true,
    tool: cls.tool,
    classification: cls,
    ccTool: cls.cc,
    ccInput,
    permit,
    hookInput,
    workflow: ctx.workflow,
  };
}

/**
 * A nested dispatch (the pinned runner's raw `subagent`, or a beads call made on
 * behalf of an approved OMB tool) runs only with an exact live permit for its
 * caller, target, canonical args, role and generation. The permit is spent.
 */
export function checkNested(ctx: CallContext, request: { target: string; args: unknown }): { ok: true } | Refusal {
  // The runner's raw `subagent` args (`agent`, `task`) are compared in the canonical form the permit was issued in.
  // The literal `agent` string must also match the one the permit was issued for.
  let args = request.args;
  let runnerAgent: string | undefined;
  if (request.target === "Agent" && isObj(args) && "agent" in args) {
    const spawn = spawnCcInput(args);
    if (spawn.ok) {
      runnerAgent = args.agent as string;
      args = spawn.value;
    }
  }
  const permit: Permit = {
    target: request.target,
    args,
    caller: ctx.workflow.peerId ?? "",
    role: ctx.role,
    generation: ctx.workflow.generation,
  };
  if (runnerAgent !== undefined) permit.runnerAgent = runnerAgent;
  return ctx.permits.consume(permit) ? { ok: true } : refuse("NO_PERMIT", `no live permit for ${request.target}`);
}

export interface DispatchResult<T> {
  ok: true;
  value: T;
  prepared: PreparedCall;
}

/**
 * Prepare, and only when allowed run `execute`, then record the receipt. A refusal
 * never calls `execute` or `record`, so it leaves no side effect and no receipt.
 */
export async function dispatchChecked<T>(
  ctx: CallContext,
  request: CallRequest,
  execute: (prepared: PreparedCall) => Promise<T> | T,
  record?: (prepared: PreparedCall, value: T) => Promise<void> | void,
): Promise<DispatchResult<T> | Refusal> {
  const prepared = prepareCall(ctx, request);
  if (!prepared.ok) return prepared;
  const value = await execute(prepared);
  if (record) await record(prepared, value);
  return { ok: true, value, prepared };
}
