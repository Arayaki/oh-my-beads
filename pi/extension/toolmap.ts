/**
 * oh-my-beads pi extension — tool map (P2.2, CONTRACTS.md C3 "Exact sets").
 *
 * One table translates between the pi-side OMB tool names/fields and the CC
 * names/fields the shared core (scripts/core/*) understands, and it is also the
 * only source of two other facts:
 *
 *  - which tools exist at all. A pi tool name that is not in `TOOL_TABLE` is
 *    "unclassified" and is refused: raw `bash`/`edit`/`write`, the pinned runner's
 *    `subagent`, `task`, `intercom`, `codemode`, `mcp__*`, `omb_beads_batch`, a
 *    later beads operation. Nothing is allowed by default.
 *  - the exact model tool allowlist per mode and role (C3 table), and the
 *    authoritative effect class of a call. The class comes from this table and the
 *    canonicalized input, never from a field the model supplied.
 *
 * Field conversion is strict and fail-closed. A pi input key that the table does
 * not name is an error (this includes a CC spelling such as `old_string`: the
 * pi side speaks `oldText`, and accepting both would let two spellings reach the
 * core). An input of the wrong type is an error. Nothing here touches the process,
 * the filesystem or a clock.
 *
 * Only erasable TypeScript is used (no enums, namespaces or parameter
 * properties), so Node's built-in type stripping can load this file in tests.
 */

export type Mode = "mr.beads" | "mr.fast";
export type Tier = "turbo" | "standard";
export type FieldType = "string" | "number" | "boolean";

export interface FieldSpec {
  /** pi-side key. */
  pi: string;
  /** CC-side key. */
  cc: string;
  type: FieldType;
  required?: boolean;
}

export type EffectKind =
  | "none"
  | "file-write"
  | "shell"
  | "reserve"
  | "protocol"
  | "close"
  | "bead-state"
  | "spawn";

export interface ToolEntry {
  /** pi tool name. */
  pi: string;
  /** CC tool name the core sees. */
  cc: string;
  /** Strict field list, or "passthrough" for a plain JSON object copied as is. */
  fields: FieldSpec[] | "passthrough";
  /** Authoritative effect class. */
  effect: EffectKind;
  /** Beads operation, for the `omb_beads_*` wrappers. */
  op?: string;
}

export type MapResult<T> = { ok: true; value: T } | { ok: false; code: "BAD_INPUT"; reason: string };

const f = (pi: string, cc: string, type: FieldType, required = false): FieldSpec => ({ pi, cc, type, required });

/** Prefix of a beads-village MCP tool as the CC core names it. */
export const BEADS_CC_PREFIX = "mcp__beads-village__";
/** Prefix of the typed beads wrappers on pi. */
export const BEADS_PI_PREFIX = "omb_beads_";

/**
 * Beads operations the pi wrappers expose, with their effect class. This is the
 * union of every `B(...)` in the C3 table; any other operation (`init`, `batch`,
 * `search_messages`, `village_tui`, a later release) has no wrapper.
 */
export const BEADS_OPS: Readonly<Record<string, EffectKind>> = Object.freeze({
  ls: "none",
  show: "none",
  find: "none",
  search: "none",
  inbox: "none",
  reservations: "none",
  status: "none",
  graph: "none",
  bv_insights: "none",
  bv_plan: "none",
  bv_priority: "none",
  reserve: "reserve",
  release: "reserve",
  msg: "protocol",
  ack_message: "protocol",
  done: "close",
  claim: "bead-state",
  add: "bead-state",
  assign: "bead-state",
  reclaim: "bead-state",
  update: "bead-state",
  defer: "bead-state",
  undefer: "bead-state",
  cleanup: "bead-state",
  sync: "bead-state",
  doctor: "bead-state",
});

const NATIVE: ToolEntry[] = [
  { pi: "read", cc: "Read", effect: "none", fields: [f("path", "file_path", "string", true), f("offset", "offset", "number"), f("limit", "limit", "number")] },
  {
    pi: "grep", cc: "Grep", effect: "none",
    fields: [f("pattern", "pattern", "string", true), f("path", "path", "string"), f("glob", "glob", "string"),
      f("ignoreCase", "-i", "boolean"), f("context", "-C", "number"), f("limit", "head_limit", "number")],
  },
  { pi: "find", cc: "Glob", effect: "none", fields: [f("pattern", "pattern", "string", true), f("path", "path", "string")] },
  { pi: "ls", cc: "LS", effect: "none", fields: [f("path", "path", "string"), f("limit", "limit", "number")] },
  {
    pi: "omb_edit", cc: "Edit", effect: "file-write",
    fields: [f("path", "file_path", "string", true), f("oldText", "old_string", "string", true), f("newText", "new_string", "string", true)],
  },
  { pi: "omb_write", cc: "Write", effect: "file-write", fields: [f("path", "file_path", "string", true), f("content", "content", "string", true)] },
  { pi: "omb_bash", cc: "Bash", effect: "shell", fields: [f("command", "command", "string", true), f("timeout", "timeout", "number")] },
  { pi: "omb_ask", cc: "AskUserQuestion", effect: "none", fields: "passthrough" },
  { pi: "omb_spawn", cc: "Agent", effect: "spawn", fields: "passthrough" },
  { pi: "omb_resume", cc: "SendMessage", effect: "spawn", fields: "passthrough" },
  { pi: "omb_wait", cc: "TaskOutput", effect: "none", fields: "passthrough" },
];

const BEADS: ToolEntry[] = Object.keys(BEADS_OPS).map((op) => ({
  pi: BEADS_PI_PREFIX + op,
  cc: BEADS_CC_PREFIX + op,
  effect: BEADS_OPS[op] as EffectKind,
  fields: "passthrough" as const,
  op,
}));

/** The translation table. Frozen: nothing may add a tool at run time. */
export const TOOL_TABLE: ReadonlyArray<Readonly<ToolEntry>> = Object.freeze([...NATIVE, ...BEADS].map((e) => Object.freeze(e)));

const BY_PI = new Map<string, Readonly<ToolEntry>>(TOOL_TABLE.map((e) => [e.pi, e]));
const BY_CC = new Map<string, Readonly<ToolEntry>>(TOOL_TABLE.map((e) => [e.cc, e]));

export const entryForPi = (name: unknown): Readonly<ToolEntry> | null => (typeof name === "string" ? BY_PI.get(name) ?? null : null);
export const entryForCc = (name: unknown): Readonly<ToolEntry> | null => (typeof name === "string" ? BY_CC.get(name) ?? null : null);

/** pi tool name → CC tool name, or null when the tool is not in the table. */
export const toCanonicalTool = (name: unknown): string | null => entryForPi(name)?.cc ?? null;
/** CC tool name → pi tool name, or null when the tool is not in the table. */
export const toPiTool = (name: unknown): string | null => entryForCc(name)?.pi ?? null;

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

function mapFields(entry: Readonly<ToolEntry>, input: unknown, direction: "toCc" | "toPi"): MapResult<Record<string, unknown>> {
  const bad = (reason: string): MapResult<Record<string, unknown>> => ({ ok: false, code: "BAD_INPUT", reason });
  if (!isPlainObject(input)) return bad(`${entry.pi}: input must be a plain object`);
  if (entry.fields === "passthrough") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input)) {
      if (key === "__proto__") return bad(`${entry.pi}: forbidden key __proto__`);
      out[key] = input[key];
    }
    return { ok: true, value: out };
  }
  const from = direction === "toCc" ? "pi" : "cc";
  const to = direction === "toCc" ? "cc" : "pi";
  const specs = new Map(entry.fields.map((s) => [s[from], s]));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    const spec = specs.get(key);
    if (!spec) return bad(`${entry.pi}: unknown ${direction === "toCc" ? "pi" : "canonical"} field '${key}'`);
    const value = input[key];
    // An explicit undefined means "not given"; null is never a valid value.
    if (value === undefined) continue;
    if (typeof value !== spec.type || (spec.type === "number" && !Number.isFinite(value))) {
      return bad(`${entry.pi}: field '${key}' must be a ${spec.type}`);
    }
    out[spec[to]] = value;
  }
  for (const spec of entry.fields) {
    if (spec.required && !(spec[to] in out)) return bad(`${entry.pi}: missing required field '${spec[from]}'`);
  }
  return { ok: true, value: out };
}

/** pi input → CC input (e.g. `oldText/newText` → `old_string/new_string`). */
export const toCanonicalInput = (piName: unknown, input: unknown): MapResult<Record<string, unknown>> => {
  const entry = entryForPi(piName);
  return entry ? mapFields(entry, input, "toCc") : { ok: false, code: "BAD_INPUT", reason: `unclassified tool '${String(piName)}'` };
};

/** CC input → pi input, the exact inverse of `toCanonicalInput`. */
export const toPiInput = (ccName: unknown, input: unknown): MapResult<Record<string, unknown>> => {
  const entry = entryForCc(ccName);
  return entry ? mapFields(entry, input, "toPi") : { ok: false, code: "BAD_INPUT", reason: `unclassified tool '${String(ccName)}'` };
};

/** Stable JSON with sorted keys: the canonical args key a permit is bound to. */
export type CanonicalJson = null | boolean | number | string | undefined | CanonicalJson[] | { [key: string]: CanonicalJson };

export function canonicalKey(value: unknown): string {
  const norm = (v: unknown): CanonicalJson => {
    if (Array.isArray(v)) return v.map(norm);
    if (isPlainObject(v)) {
      const out: { [key: string]: CanonicalJson } = {};
      for (const k of Object.keys(v).sort()) out[k] = norm(v[k]);
      return out;
    }
    return v as CanonicalJson;
  };
  return JSON.stringify(norm(value)) ?? "null";
}

export interface Classification {
  tool: string;
  cc: string;
  effect: EffectKind;
  /** True for anything that can change a frozen candidate; only `none` and `spawn` do not. */
  candidateAffecting: boolean;
  op?: string;
}

/** Authoritative classification of a pi tool call, or null when unclassified. */
export function classify(piName: unknown): Classification | null {
  const entry = entryForPi(piName);
  if (!entry) return null;
  const out: Classification = {
    tool: entry.pi,
    cc: entry.cc,
    effect: entry.effect,
    candidateAffecting: entry.effect !== "none" && entry.effect !== "spawn",
  };
  if (entry.op) out.op = entry.op;
  return out;
}

// ---------------------------------------------------------------- allowlists

const R = ["read", "grep", "find", "ls"];
const B = (...ops: string[]): string[] => ops.map((op) => BEADS_PI_PREFIX + op);

const MASTER_BEADS = [
  "ls", "show", "find", "claim", "add", "assign", "reclaim", "update", "defer", "undefer", "cleanup", "sync",
  "doctor", "done", "msg", "inbox", "ack_message", "reservations", "status", "graph", "bv_insights", "bv_plan", "bv_priority",
];
const SEAT = [...R, ...B("ls", "show", "search", "msg")];
const WORK = ["omb_edit", "omb_write", "omb_bash"];

const freeze = (list: string[]): ReadonlyArray<string> => Object.freeze([...new Set(list)].sort());

/** C3 "Exact sets", Mr.Beads. Keys are canonical role names. */
const BEADS_ROLES: Record<string, ReadonlyArray<string>> = {
  master: freeze([...R, "omb_ask", "omb_spawn", "omb_resume", "omb_wait", "omb_edit", "omb_write", ...B(...MASTER_BEADS)]),
  scout: freeze(R),
  explorer: freeze(R),
  architect: freeze([...R, ...B("ls", "show", "find", "msg")]),
  "testcase-author": freeze([...R, ...B("ls", "show", "find", "msg")]),
  reviewer: freeze(SEAT),
  "code-reviewer": freeze(SEAT),
  "security-reviewer": freeze(SEAT),
  verifier: freeze([...SEAT, "omb_bash"]),
  worker: freeze([...R, ...WORK, ...B("ls", "show", "reserve", "release", "msg")]),
  "test-engineer": freeze([...R, ...WORK]),
};

/** C3 "Exact sets", Mr.Fast. The Standard Executor adds the optional lock wrappers. */
const FAST_ROLES: Record<string, ReadonlyArray<string>> = {
  root: freeze([...R, "omb_spawn", "omb_wait"]),
  "fast-scout": freeze(R),
  executor: freeze([...R, ...WORK]),
};
const FAST_EXECUTOR_STANDARD = freeze([...R, ...WORK, ...B("reserve", "release")]);

const ROLE_ALIASES: Record<string, string> = {
  lead: "master",
  testcaseauthor: "testcase-author",
  testengineer: "test-engineer",
  codereviewer: "code-reviewer",
  securityreviewer: "security-reviewer",
  fastscout: "fast-scout",
  worker: "worker",
};

/** Canonical role name: lower case, plugin prefix and `_` normalized, known aliases folded. */
export function normalizeRole(role: unknown): string | null {
  if (typeof role !== "string" || !role.trim()) return null;
  const lower = role.trim().toLowerCase().replace(/_/g, "-");
  const bare = lower.includes(":") ? (lower.split(":").pop() as string) : lower;
  if (!bare) return null;
  return ROLE_ALIASES[bare.replace(/-/g, "")] ?? bare;
}

export function normalizeMode(mode: unknown): Mode | null {
  if (typeof mode !== "string") return null;
  const m = mode.trim().toLowerCase();
  if (m === "mr.beads" || m === "mrbeads" || m === "mr-beads") return "mr.beads";
  if (m === "mr.fast" || m === "mrfast" || m === "mr-fast") return "mr.fast";
  return null;
}

/** The role a workflow's root runs as in each mode. */
export const ROOT_ROLE_BY_MODE: Readonly<Record<Mode, string>> = Object.freeze({ "mr.beads": "master", "mr.fast": "root" });

/**
 * The exact model tool allowlist for a mode and role, or null when the pair is
 * not listed (an unlisted role or tool grants nothing). The Supervisor has its own
 * isolated set and is deliberately not here.
 */
export function toolSetFor(mode: unknown, role: unknown, tier?: unknown): ReadonlyArray<string> | null {
  const m = normalizeMode(mode);
  const r = normalizeRole(role);
  if (!m || !r) return null;
  if (m === "mr.beads") return BEADS_ROLES[r] ?? null;
  if (r === "executor" && tier === "standard") return FAST_EXECUTOR_STANDARD;
  return FAST_ROLES[r] ?? null;
}

export function isToolAllowed(mode: unknown, role: unknown, piName: unknown, tier?: unknown): boolean {
  const set = toolSetFor(mode, role, tier);
  return Boolean(set && typeof piName === "string" && set.includes(piName));
}

/** Roles `omb_spawn` may target in a mode (never the root itself). */
export function spawnableRoles(mode: unknown): ReadonlyArray<string> {
  const m = normalizeMode(mode);
  if (m === "mr.beads") return Object.freeze(Object.keys(BEADS_ROLES).filter((r) => r !== "master"));
  if (m === "mr.fast") return Object.freeze(["fast-scout", "executor"]);
  return Object.freeze([]);
}

/** Every pi tool name the table can ever expose, in table order. */
export const ALL_PI_TOOLS: ReadonlyArray<string> = Object.freeze(TOOL_TABLE.map((e) => e.pi));
