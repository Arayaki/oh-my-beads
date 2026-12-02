/**
 * oh-my-beads pi extension — workflow ledger (bead ohmybeads-0lz.7, CONTRACTS.md C1, C6, S12 amendments).
 *
 * The ledger is the durable parent-side record of one workflow's root epoch and of every
 * child attempt. It is the only place that decides whether a child counts:
 *
 *  - an attempt is persisted as `pending` BEFORE the runner is invoked;
 *  - the child's own `session_start` acknowledgement binds it (`bound`), a later
 *    `commitReadiness` that re-checks epoch and generation makes it `ready`;
 *  - only a `ready` attempt may dispatch a protected call or receive a terminal join;
 *  - a terminal join (foreground result or the copied detached result file) writes the
 *    attempt's receipt once; an exact replay is a no-op, a conflicting one is quarantined.
 *
 * The stable child identity is the child session plus the generation. The runner handle
 * (`runId`) rotates on `resume`, so it is only a routing handle and never part of the key
 * (`peerId#generation`). `subagent:async-*` events and `subagent-notify` text are not
 * evidence: `observeNotify` always refuses.
 *
 * This module does not claim a first-model barrier. A child that never loads OMB simply never
 * acknowledges, and gets no credit. Cross-process serialization is the workflow lease
 * (ohmybeads-0lz.6): a ledger over a shared store requires a `lock` (the transaction seam).
 * Every mutating method then runs as ONE transaction: take the lease, reload, decide, save,
 * release. Nothing slow (runner call, bootstrap) runs inside it; callers recheck epoch and
 * generation on reacquisition because each mutator revalidates against the reloaded state.
 *
 * Nothing here reads `process`, the clock or the filesystem except through the injected
 * store, clock and `canon` function. Only erasable TypeScript is used.
 */

import { dirname, join, resolve, sep } from "node:path";

export type AttemptMode = "foreground" | "async";
export type AttemptKind = "fresh" | "revival";
export type AttemptState = "pending" | "bound" | "ready" | "completed" | "quarantined" | "stale";
export type RootState = "active" | "suspended" | "ended";

export interface LedgerRefusal {
  ok: false;
  code: string;
  reason: string;
  isError: true;
}

const refuse = (code: string, reason: string): LedgerRefusal => ({ ok: false, code, reason, isError: true });

/** What a write is scoped to; the grant and the attempt epoch are compared under the lease. */
export interface TxScope {
  grant?: RootGrant | undefined;
  key?: string | undefined;
}
const grantOf = (v: unknown): RootGrant | undefined => (v !== null && typeof v === "object" ? (v as RootGrant) : undefined);

interface AckProblem {
  kind: "diag" | "quarantine" | "refuse";
  code: string;
  detail: string;
  key: string | null;
}
const ackProblem = (kind: AckProblem["kind"], code: string, detail: string, key: string | null): AckProblem => ({ kind, code, detail, key });

export interface AckRecord {
  sessionFile: string;
  localSessionId: string;
  cwd: string;
  profile: string;
  index: number;
  role: string;
  /** The literal runner agent name the child reported. */
  agent: string | null;
  model: string | null;
  thinking: string | null;
  runIdHint: string | null;
  parentHint: string | null;
  at: number;
}

export interface Receipt {
  source: "foreground" | "detached";
  runId: string | null;
  sessionFile: string;
  state: string | null;
  exitCode: number | null;
  turns: number | null;
  credit: boolean;
  at: number;
}

/** Verified terminal status evidence of a revival (persisted so an exact replay compares against it). */
export interface TerminalEvidence {
  runId: string;
  state: string;
  sessionFile: string;
  sessionId: string;
  turns: number;
}

export interface Attempt {
  key: string;
  peerId: string;
  generation: number;
  kind: AttemptKind;
  mode: AttemptMode;
  role: string;
  agent: string;
  index: number;
  callId: string;
  rootEpoch: number;
  state: AttemptState;
  cwd: string;
  profile: string;
  /** Selection snapshot the child must report (null: not pinned). */
  model: string | null;
  thinking: string | null;
  sessionDir: string | null;
  /** Expected (foreground, revival) or acknowledged (async fresh) canonical child session file. */
  sessionFile: string | null;
  /** The physical child session id; revival must match the prior attempt's. */
  expectChildSession: string | null;
  childSession: string | null;
  runId: string | null;
  handles: string[];
  priorKey: string | null;
  turnCap: number | null;
  ack: AckRecord | null;
  /** True once the guarded launch mapping and pinned status evidence agree with the ack (foreground: at registration). */
  corroborated: boolean;
  /** True once the child's non-model bootstrap finished. Ready needs both. */
  bootstrapped: boolean;
  receipt: Receipt | null;
  terminal: TerminalEvidence | null;
  calls: Array<{ callId: string; tool: string; at: number }>;
  exited: boolean;
  reasons: string[];
  createdAt: number;
}

export interface QuarantineEntry {
  id: number;
  key: string | null;
  code: string;
  detail: string;
  retained: boolean;
  at: number;
}

export interface LedgerState {
  version: 1;
  projectRoot: string;
  workflowId: string;
  rootSessionFile: string | null;
  sessionRoot: string | null;
  rootEpoch: number;
  rootState: RootState;
  attempts: Record<string, Attempt>;
  quarantine: QuarantineEntry[];
  copies: Record<string, { digest: string; path: string }>;
  seq: number;
}

export interface LedgerStore {
  load(): LedgerState | null;
  save(state: LedgerState): void;
  /** A store other processes can write: the ledger then needs a lock and a physical `canon`. */
  shared?: boolean;
}

/** The transaction seam, backed by the workflow lease (`withLeaseSync`). `fn` is not run on a failure. */
export type LedgerLock = <T>(fn: () => T) => { ok: true; value: T } | { ok: false; code: string };

/** The root a launch, revival or wait was authorized under. Compared under the lease. */
export interface RootGrant {
  projectRoot: string;
  workflowId: string;
  rootSessionFile: string | null;
  epoch: number;
}

export interface LedgerOptions {
  store?: LedgerStore;
  lock?: LedgerLock;
  now?: () => number;
  /** Canonical path (realpath-like). Defaults to `path.resolve`. */
  canon?: (p: string) => string;
}

export const createMemoryStore = (): LedgerStore => {
  let saved: string | null = null;
  return {
    load: () => (saved === null ? null : (JSON.parse(saved) as LedgerState)),
    save: (state) => {
      saved = JSON.stringify(state);
    },
  };
};

export interface StoreIo {
  readFileSync(path: string, encoding: "utf8"): string;
  writeFileSync(path: string, data: string, options?: unknown): void;
  renameSync(from: string, to: string): void;
  mkdirSync(path: string, options?: unknown): void;
}

/** Atomic JSON file store. A missing file is no state; a damaged file throws (fail closed). */
export const createFileStore = (path: string, io: StoreIo): LedgerStore => ({
  shared: true,
  load: () => {
    let text: string;
    try {
      text = io.readFileSync(path, "utf8");
    } catch (error) {
      if ((error as { code?: string })?.code === "ENOENT") return null;
      throw error;
    }
    return JSON.parse(text) as LedgerState;
  },
  save: (state) => {
    io.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${state.seq}.tmp`;
    io.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    io.renameSync(tmp, path);
  },
});

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
export const attemptKey = (peerId: string, generation: number): string => `${peerId}#${generation}`;
const LIVE: ReadonlyArray<AttemptState> = ["pending", "bound", "ready"];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export interface PendingInput {
  callId: string;
  peerId: string;
  generation: number;
  role: string;
  agent: string;
  mode: AttemptMode;
  index: number;
  cwd: string;
  profile: string;
  model?: string | null;
  thinking?: string | null;
  sessionDir?: string | null;
  sessionFile?: string | null;
  turnCap?: number | null;
  /** The root epoch the caller observed; a different current epoch refuses. */
  rootEpoch?: number;
  /** The root grant of the launching context; compared under the lease. */
  grant?: RootGrant;
}

export interface AckInput {
  sessionFile: string;
  localSessionId: string;
  cwd: string;
  profile: string;
  index: number;
  role: string;
  /** The literal runner agent (`PI_SUBAGENT_CHILD_AGENT`); must equal the launched agent. */
  agent?: string | null;
  model?: string | null;
  thinking?: string | null;
  runIdHint?: string | null;
  /** The parent session the child reports (canonical root session file or workflow id). */
  parentHint?: string | null;
}

export interface DetachedRecord {
  id?: unknown;
  runId?: unknown;
  sessionId?: unknown;
  sessionFile?: unknown;
  state?: unknown;
  exitCode?: unknown;
}

/** Pinned terminal status evidence for a revival's turn count (read from the handle's status.json). */
export interface TurnStatus {
  runId?: unknown;
  state?: unknown;
  sessionFile?: unknown;
  /** The stock parent `sessionId` (the canonical root session file). */
  sessionId?: unknown;
  /** Number of child steps in the status file; exactly one applies. */
  steps?: unknown;
  turns?: unknown;
}

const SAFE_HANDLE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const isUnder = (child: string, root: string): boolean => child === root || child.startsWith(root.endsWith(sep) ? root : root + sep);

export class WorkflowLedger {
  private store: LedgerStore;
  private now: () => number;
  private canon: (p: string) => string;
  private lock: LedgerLock | null;
  private txDepth = 0;
  private st: LedgerState | null;

  constructor(options: LedgerOptions = {}) {
    this.store = options.store ?? createMemoryStore();
    this.now = options.now ?? (() => Date.now());
    this.lock = options.lock ?? null;
    if (this.store.shared === true && (!options.lock || !options.canon)) {
      throw new Error("a shared ledger store needs a transaction lock and a physical canon function");
    }
    this.canon = options.canon ?? ((p: string) => resolve(p));
    this.st = this.store.load();
  }

  /**
   * The ONE write path. Take the lease, reload, compare the grant and the attempt's epoch against the reloaded state,
   * run `fn` (the only place `commit` may run), release. A re-entrant call runs inline inside the outer transaction.
   * A lease failure or a stale scope refuses and writes nothing. Without a lock (a private memory store) the same
   * steps run without the lease.
   */
  transact<T>(scope: TxScope, fn: () => T): T | LedgerRefusal {
    const run = (): T | LedgerRefusal => {
      this.txDepth += 1;
      try {
        if (this.txDepth === 1) {
          this.reload();
          const stale = this.staleScope(scope);
          if (stale) return stale;
        }
        return fn();
      } finally {
        this.txDepth -= 1;
      }
    };
    if (this.txDepth > 0 || !this.lock) return run();
    const r = this.lock(run);
    return r.ok ? r.value : refuse(r.code, "the workflow lease is unavailable: nothing was written");
  }

  /** Re-read the durable state (another process, usually a child, may have written it). */
  reload(): void {
    this.st = this.store.load();
  }

  // ------------------------------------------------------------------ reads

  rootState(): { rootEpoch: number; rootState: RootState } | null {
    return this.st ? { rootEpoch: this.st.rootEpoch, rootState: this.st.rootState } : null;
  }
  attempt(key: string): Attempt | null {
    const a = this.st?.attempts[key];
    return a ? clone(a) : null;
  }
  /** Stable child identity: child session + generation. */
  findAttempt(id: { childSession: string; generation: number }): Attempt | null {
    for (const a of Object.values(this.st?.attempts ?? {})) {
      if (a.childSession === id.childSession && a.generation === id.generation) return clone(a);
    }
    return null;
  }
  findByHandle(runId: string): Attempt | null {
    for (const a of Object.values(this.st?.attempts ?? {})) if (a.handles.includes(runId)) return clone(a);
    return null;
  }
  quarantineEntries(): QuarantineEntry[] {
    return clone(this.st?.quarantine ?? []);
  }
  /** True while any retained quarantine entry blocks new protected work. */
  protectedWorkBlocked(): boolean {
    return (this.st?.quarantine ?? []).some((q) => q.retained);
  }
  copyDigest(id: string): string | null {
    return this.st?.copies[id]?.digest ?? null;
  }
  snapshot(): LedgerState | null {
    return this.st ? clone(this.st) : null;
  }
  /** The grant of the current root epoch, for a root context that has just bound or rebound. */
  currentGrant(): RootGrant | null {
    const st = this.st;
    return st ? Object.freeze({ projectRoot: st.projectRoot, workflowId: st.workflowId, rootSessionFile: st.rootSessionFile, epoch: st.rootEpoch }) : null;
  }
  /** `omb_wait` read: the attempt's state and credit, never prior-epoch credit and never without a grant. */
  receiptFor(key: string, grant: RootGrant | undefined): { ok: true; state: AttemptState; credit: boolean | null } | LedgerRefusal {
    const st = this.st;
    if (!st) return refuse("NO_ROOT", "no workflow bound");
    if (!grant) return refuse("NO_GRANT", "a wait needs the root grant of its context");
    const g = this.grantRefusal(grant);
    if (g) return g;
    const a = st.attempts[key];
    if (!a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    if (a.state === "stale" || a.rootEpoch !== st.rootEpoch) return refuse("STALE_EPOCH", "a receipt of an earlier root epoch carries no credit");
    return { ok: true, state: a.state, credit: a.state === "completed" && a.receipt ? a.receipt.credit : null };
  }

  /** Pure grant check against the loaded state: a refusal or null. Writes nothing. */
  checkGrant(grant: RootGrant | undefined): LedgerRefusal | null {
    return this.grantRefusal(grant);
  }
  /** Pure status-binding check (handle, child file, parent session, sole step; `terminalOnly` also a terminal state). */
  checkStatus(key: string, status: TurnStatus, terminalOnly = false): LedgerRefusal | null {
    const st = this.st;
    const a = st?.attempts[key];
    if (!st || !a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    return this.statusMismatch(a, st, status, terminalOnly) ? refuse("TURN_STATUS_MISMATCH", "the status is not the revival's own status") : null;
  }

  // ------------------------------------------------------------- internals

  /** The grant and the attempt epoch of a scope, compared with the reloaded state. */
  private staleScope(scope: TxScope): LedgerRefusal | null {
    const st = this.st;
    if (!st) return null;
    if (scope.grant) {
      const g = this.grantRefusal(scope.grant);
      if (g) return g;
    }
    const a = scope.key ? st.attempts[scope.key] : undefined;
    if (a && a.rootEpoch !== st.rootEpoch) return refuse("STALE_EPOCH", "the attempt belongs to an earlier root epoch");
    return null;
  }
  private draft(): LedgerState {
    if (!this.st) throw new Error("no workflow bound");
    return clone(this.st);
  }
  private commit(next: LedgerState): void {
    if (this.txDepth === 0) throw new Error("a ledger write must run inside transact");
    next.seq += 1;
    this.store.save(next);
    this.st = next;
  }
  private grantRefusal(grant: RootGrant | undefined): LedgerRefusal | null {
    const st = this.st;
    if (!st) return refuse("NO_ROOT", "no workflow bound");
    if (!grant) return refuse("NO_GRANT", "a root-only path needs the grant bound to its calling context");
    const file = nonEmpty(grant.rootSessionFile) ? this.canon(grant.rootSessionFile) : null;
    if (!nonEmpty(grant.projectRoot) || this.canon(grant.projectRoot) !== st.projectRoot || grant.workflowId !== st.workflowId || file !== st.rootSessionFile) {
      return refuse("ROOT_MISMATCH", "the root grant is for another checkout, workflow or root session");
    }
    if (grant.epoch !== st.rootEpoch) return refuse("STALE_EPOCH", "the root grant is from an earlier epoch");
    return null;
  }
  private note(s: LedgerState, key: string | null, code: string, detail: string, retained: boolean): void {
    s.quarantine.push({ id: s.seq + s.quarantine.length + 1, key, code, detail, retained, at: this.now() });
  }
  /** Refuse, recording a non-retained diagnostic. */
  private diag(code: string, reason: string, key: string | null = null): LedgerRefusal {
    const s = this.draft();
    this.note(s, key, code, reason, false);
    this.commit(s);
    return refuse(code, reason);
  }
  /** Refuse and quarantine the attempt: it can no longer receive credit. */
  private quarantineAttempt(key: string, code: string, reason: string, retained = false): LedgerRefusal {
    const s = this.draft();
    const a = s.attempts[key];
    if (a) {
      a.state = "quarantined";
      a.reasons.push(code);
    }
    this.note(s, key, code, reason, retained);
    this.commit(s);
    return refuse(code, reason);
  }
  quarantine(key: string, code: string, reason: string, _grant?: RootGrant): LedgerRefusal {
    return this.st?.attempts[key] ? this.quarantineAttempt(key, code, reason, true) : refuse("NO_ATTEMPT", `no attempt ${key}`);
  }

  // --------------------------------------------------------------- root

  /**
   * Bind (or rebind) the root. A rebind of the same checkout and root session always
   * allocates a fresh epoch, even after a crash; every non-terminal attempt of the old
   * epoch becomes `stale` and a retained quarantine entry blocks protected work.
   */
  bindRoot(input: { projectRoot: string; workflowId: string; sessionFile?: string | null; sessionRoot?: string | null }):
    | { ok: true; rootEpoch: number; rebound: boolean }
    | LedgerRefusal {
    if (!nonEmpty(input?.projectRoot) || !nonEmpty(input?.workflowId)) return refuse("BAD_INPUT", "projectRoot and workflowId are required");
    const projectRoot = this.canon(input.projectRoot);
    const sessionFile = nonEmpty(input.sessionFile) ? this.canon(input.sessionFile) : null;
    const cur = this.st;
    if (!cur) {
      const sessionRoot = nonEmpty(input.sessionRoot) ? this.canon(input.sessionRoot) : sessionFile ? dirname(sessionFile) : null;
      const s: LedgerState = {
        version: 1, projectRoot, workflowId: input.workflowId, rootSessionFile: sessionFile, sessionRoot,
        rootEpoch: 1, rootState: "active", attempts: {}, quarantine: [], copies: {}, seq: 0,
      };
      this.commit(s);
      return { ok: true, rootEpoch: 1, rebound: false };
    }
    if (cur.projectRoot !== projectRoot || cur.workflowId !== input.workflowId) {
      return refuse("ROOT_MISMATCH", "another workflow or session is not bound by this ledger");
    }
    if (cur.rootSessionFile && sessionFile && cur.rootSessionFile !== sessionFile) {
      return refuse("ROOT_MISMATCH", "the root session file differs from the stored root");
    }
    if (cur.rootState === "ended") return refuse("ROOT_ENDED", "an ended workflow cannot be revived");
    const s = this.draft();
    s.rootEpoch += 1;
    s.rootState = "active";
    if (!s.rootSessionFile && sessionFile) s.rootSessionFile = sessionFile;
    let rotated = 0;
    for (const a of Object.values(s.attempts)) {
      if (LIVE.includes(a.state)) {
        a.state = "stale";
        a.reasons.push("EPOCH_ROTATED");
        rotated += 1;
      }
    }
    if (rotated > 0) this.note(s, null, "EPOCH_ROTATED", `${rotated} attempt(s) of epoch ${s.rootEpoch - 1} lost readiness`, true);
    this.commit(s);
    return { ok: true, rootEpoch: s.rootEpoch, rebound: true };
  }

  suspendRoot(_grant?: RootGrant): { ok: true } | LedgerRefusal {
    if (!this.st) return refuse("NO_ROOT", "no workflow bound");
    if (this.st.rootState === "ended") return refuse("ROOT_ENDED", "already ended");
    const s = this.draft();
    s.rootState = "suspended";
    this.commit(s);
    return { ok: true };
  }

  endRoot(_grant?: RootGrant): { ok: true } | LedgerRefusal {
    if (!this.st) return refuse("NO_ROOT", "no workflow bound");
    const s = this.draft();
    s.rootState = "ended";
    this.commit(s);
    return { ok: true };
  }

  /** A child's `session_shutdown`: diagnostic only. The root stays exactly as it was. */
  childExited(id: { childSession: string; generation: number }): { ok: true; rootState: RootState | null; rootEpoch: number | null } {
    const found = this.findAttempt(id);
    if (found && this.st && found.rootEpoch === this.st.rootEpoch) {
      const s = this.draft();
      s.attempts[found.key].exited = true;
      this.commit(s);
    }
    return { ok: true, rootState: this.st?.rootState ?? null, rootEpoch: this.st?.rootEpoch ?? null };
  }

  // ------------------------------------------------------------ pending

  /** Persist the exact pending assignment before the runner is invoked. */
  registerPending(p: PendingInput): { ok: true; key: string; rootEpoch: number } | LedgerRefusal {
    const st = this.st;
    if (!st) return refuse("NO_ROOT", "no workflow bound");
    if (st.rootState !== "active") return refuse("ROOT_INACTIVE", `the root is ${st.rootState}`);
    if (p.rootEpoch !== undefined && p.rootEpoch !== st.rootEpoch) return refuse("STALE_EPOCH", "the root epoch changed");
    const gr = this.grantRefusal(p.grant);
    if (gr) return gr;
    if (this.protectedWorkBlocked()) return refuse("PROTECTED_WORK_BLOCKED", "retained quarantine blocks new admission");
    for (const [name, v] of [["callId", p?.callId], ["peerId", p?.peerId], ["role", p?.role], ["agent", p?.agent], ["cwd", p?.cwd], ["profile", p?.profile]] as const) {
      if (!nonEmpty(v)) return refuse("BAD_INPUT", `${name} is required`);
    }
    if (!isInt(p.generation) || !isInt(p.index)) return refuse("BAD_INPUT", "generation and index must be non-negative integers");
    if (p.mode !== "foreground" && p.mode !== "async") return refuse("BAD_INPUT", "mode must be foreground or async");
    const key = attemptKey(p.peerId, p.generation);
    if (st.attempts[key]) return refuse("DUPLICATE", `attempt ${key} already exists`);
    const all = Object.values(st.attempts);
    let sessionFile: string | null = null;
    if (p.mode === "foreground") {
      if (!nonEmpty(p.sessionDir) || !nonEmpty(p.sessionFile)) return refuse("BAD_INPUT", "a foreground attempt needs a private sessionDir and its session file");
      const expected = this.canon(join(this.canon(p.sessionDir), `run-${p.index}`, "session.jsonl"));
      sessionFile = this.canon(p.sessionFile);
      if (sessionFile !== expected) return refuse("WRONG_FILE", "the session file is not <sessionDir>/run-<index>/session.jsonl");
      if (all.some((a) => a.sessionFile === sessionFile && LIVE.includes(a.state))) return refuse("DUPLICATE", "that session file belongs to a live attempt");
    } else {
      if (!st.rootSessionFile) return refuse("NO_ROOT_SESSION_FILE", "a detached attempt needs a canonical root session file");
      if (all.some((a) => a.mode === "async" && a.kind === "fresh" && a.state === "pending" && a.runId === null)) {
        return refuse("UNBOUND_DISPATCH", "one unbound async dispatch at a time");
      }
    }
    const s = this.draft();
    s.attempts[key] = {
      key, peerId: p.peerId, generation: p.generation, kind: "fresh", mode: p.mode, role: p.role, agent: p.agent,
      index: p.index, callId: p.callId, rootEpoch: st.rootEpoch, state: "pending", cwd: this.canon(p.cwd), profile: p.profile,
      model: p.model ?? null, thinking: p.thinking ?? null, sessionDir: p.sessionDir ? this.canon(p.sessionDir) : null,
      sessionFile, expectChildSession: null, childSession: null, runId: null, handles: [], priorKey: null,
      turnCap: p.turnCap ?? null, ack: null, corroborated: p.mode === "foreground", bootstrapped: false,
      receipt: null, terminal: null, calls: [], exited: false, reasons: [], createdAt: this.now(),
    };
    this.commit(s);
    return { ok: true, key, rootEpoch: st.rootEpoch };
  }

  /** Record the runner's rotating routing handle. It never selects or authorizes anything. */
  setHandle(key: string, runId: unknown, _grant?: RootGrant): { ok: true } | LedgerRefusal {
    const a = this.st?.attempts[key];
    if (!a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    if (!nonEmpty(runId)) return refuse("BAD_INPUT", "runId must be a non-empty string");
    if (!LIVE.includes(a.state)) return refuse("NOT_LIVE", `attempt is ${a.state}`);
    for (const o of Object.values(this.st!.attempts)) {
      if (o.key !== key && o.handles.includes(runId)) return this.quarantineAttempt(key, "HANDLE_CONFLICT", `runId ${runId} belongs to ${o.key}`);
    }
    if (a.ack?.runIdHint && a.ack.runIdHint !== runId) return this.quarantineAttempt(key, "HANDLE_MISMATCH", "the launch handle disagrees with the child's runner hint");
    const s = this.draft();
    s.attempts[key].runId = runId;
    if (!s.attempts[key].handles.includes(runId)) s.attempts[key].handles.push(runId);
    this.commit(s);
    return { ok: true };
  }

  // ---------------------------------------------------------------- ack

  /**
   * The child's own `session_start` acknowledgement. Runner env fields only cross-check:
   * the pending record and the preallocated (or prior) session file select the attempt.
   */
  acknowledge(ack: AckInput): { ok: true; key: string; rootEpoch: number; generation: number } | LedgerRefusal {
    const st = this.st;
    if (!st) return refuse("NO_ROOT", "no workflow bound");
    if (st.rootState !== "active") return refuse("ROOT_INACTIVE", `the root is ${st.rootState}`);
    if (!nonEmpty(ack?.sessionFile) || !nonEmpty(ack?.localSessionId)) return refuse("BAD_ACK", "the acknowledgement needs a session file and a session id");
    const file = this.canon(ack.sessionFile);
    const picked = this.ackCandidate(st, ack, file);
    if ("code" in picked) return this.ackOutcome(picked, null);
    const problem = this.ackProblem(st, picked, ack);
    if (problem) return this.ackOutcome(problem, picked.key);
    const hint = nonEmpty(ack.runIdHint) ? ack.runIdHint : null;
    const parent = nonEmpty(ack.parentHint) ? ack.parentHint : null;
    const s = this.draft();
    const t = s.attempts[picked.key];
    t.state = "bound";
    t.childSession = ack.localSessionId;
    t.sessionFile = file;
    t.ack = {
      sessionFile: file, localSessionId: ack.localSessionId, cwd: picked.cwd, profile: ack.profile, index: ack.index, role: ack.role, agent: ack.agent ?? null,
      model: ack.model ?? null, thinking: ack.thinking ?? null, runIdHint: hint, parentHint: parent, at: this.now(),
    };
    this.commit(s);
    return { ok: true, key: picked.key, rootEpoch: st.rootEpoch, generation: picked.generation };
  }

  private ackOutcome(p: AckProblem, key: string | null): LedgerRefusal {
    if (p.kind === "quarantine" && key) return this.quarantineAttempt(key, p.code, p.detail);
    if (p.kind === "diag") return this.diag(p.code, p.detail, p.key);
    return refuse(p.code, p.detail);
  }

  /** The pending attempt this acknowledgement selects (by its pre-allocated file, or the one unbound async dispatch), or why none. */
  private ackCandidate(st: LedgerState, ack: AckInput, file: string): Attempt | AckProblem {
    const all = Object.values(st.attempts);
    const direct = all.find((a) => a.state === "pending" && a.sessionFile === file);
    if (direct) return direct;
    const fresh = all.filter((a) => a.state === "pending" && a.mode === "async" && a.kind === "fresh" && a.sessionFile === null &&
      a.role === ack.role && a.index === ack.index && (a.runId === null || ack.runIdHint == null || a.runId === ack.runIdHint));
    if (fresh.length > 1) return ackProblem("diag", "AMBIGUOUS", "more than one pending async attempt matches this child", null);
    if (fresh.length === 1) {
      const inside = st.sessionRoot !== null && isUnder(file, st.sessionRoot);
      return inside ? fresh[0] : ackProblem("diag", "SESSION_FILE_OUTSIDE_PARENT_ROOT", "the child session is not under the parent session root", null);
    }
    const prior = all.find((a) => a.sessionFile === file);
    if (prior?.state === "stale") return ackProblem("refuse", "STALE_ACK", `attempt ${prior.key} belongs to an earlier root epoch`, prior.key);
    if (prior) return ackProblem("diag", "DUPLICATE", `attempt ${prior.key} is already ${prior.state}`, prior.key);
    return ackProblem("diag", "WRONG_FILE", "no pending attempt expects this session file", null);
  }

  /** The first reason this acknowledgement does not match the selected attempt, or null. */
  private ackProblem(st: LedgerState, a: Attempt, ack: AckInput): AckProblem | null {
    const all = Object.values(st.attempts);
    const q = (code: string, detail: string) => ackProblem("quarantine", code, detail, a.key);
    if (a.rootEpoch !== st.rootEpoch) return q("STALE_ACK", "the attempt belongs to an earlier root epoch");
    const hint = nonEmpty(ack.runIdHint) ? ack.runIdHint : null;
    const parent = nonEmpty(ack.parentHint) ? ack.parentHint : null;
    const asyncBad = a.mode === "async" ? this.ackAsyncProblem(all, a, hint, parent) : null;
    if (asyncBad) return asyncBad;
    const rootFile = st.rootSessionFile;
    const parentOk = parent === null || parent === st.workflowId || (rootFile !== null && this.canon(parent) === rootFile);
    if (!parentOk) return q("WRONG_PARENT", "the child's parent session is not this workflow's root");
    const field = this.ackFieldProblem(a, ack);
    if (field) return q(field[0], field[1]);
    if (all.some((o) => o.key !== a.key && o.childSession === ack.localSessionId && o.generation === a.generation)) {
      return q("DUPLICATE", "this child session already holds this generation");
    }
    return null;
  }

  private ackAsyncProblem(all: Attempt[], a: Attempt, hint: string | null, parent: string | null): AckProblem | null {
    if (hint === null || parent === null) return ackProblem("diag", "MISSING_HINT", "a detached acknowledgement needs the runner agent hint and the parent session hint", a.key);
    const other = all.find((o) => o.key !== a.key && o.handles.includes(hint));
    return other ? ackProblem("diag", "STALE_ACK", `the runner hint belongs to ${other.key}, not to this attempt`, other.key) : null;
  }

  /** Field-by-field comparison of the acknowledgement with the pinned assignment (first mismatch wins). */
  private ackFieldProblem(a: Attempt, ack: AckInput): [string, string] | null {
    const checks: Array<[boolean, string, string]> = [
      [this.canon(ack.cwd) !== a.cwd, "WRONG_CWD", "the child cwd is not the expected checkout"],
      [ack.profile !== a.profile, "WRONG_PROFILE", "the child profile is not the pinned profile"],
      [ack.index !== a.index, "WRONG_INDEX", "the child index is not the expected index"],
      [ack.role !== a.role, "WRONG_ROLE", "the child role is not the assigned role"],
      [ack.agent !== a.agent, "WRONG_AGENT", "the child's literal agent is not the launched agent"],
      [!!a.expectChildSession && ack.localSessionId !== a.expectChildSession, "WRONG_SESSION", "a revival must reuse the physical child session"],
      [a.model !== null && (ack.model ?? null) !== a.model, "MODEL_MISMATCH", "the child model is not the selected model"],
      [a.thinking !== null && (ack.thinking ?? null) !== a.thinking, "MODEL_MISMATCH", "the child thinking level is not the selected level"],
      [a.runId !== null && ack.runIdHint != null && ack.runIdHint !== a.runId, "HANDLE_MISMATCH", "the runner hint disagrees with the launch handle"],
    ];
    const hit = checks.find((c) => c[0]);
    return hit ? [hit[1], hit[2]] : null;
  }

  /**
   * The child's non-model bootstrap finished: re-check epoch and generation. The attempt becomes
   * `ready` only when it is also corroborated; an uncorroborated one stays `bound` (staged) and
   * authorizes no protected call.
   */
  commitReadiness(key: string, expect: { epoch: number; generation: number }): { ok: true; ready: boolean } | LedgerRefusal {
    const st = this.st;
    const a = st?.attempts[key];
    if (!st || !a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    if (st.rootState !== "active") return refuse("ROOT_INACTIVE", `the root is ${st.rootState}`);
    if (a.rootEpoch !== st.rootEpoch || expect.epoch !== st.rootEpoch) return refuse("STALE_EPOCH", "the root epoch changed before readiness");
    if (a.generation !== expect.generation) return refuse("STALE_GENERATION", "the attempt generation changed");
    if (this.protectedWorkBlocked()) return refuse("PROTECTED_WORK_BLOCKED", "retained quarantine blocks readiness");
    if (a.state !== "bound") return refuse("NO_ACK", `attempt is ${a.state}, not bound`);
    const s = this.draft();
    const t = s.attempts[key];
    t.bootstrapped = true;
    // A revival is never ready: its protected dispatch stays locked until its own copied result is joined.
    if (t.corroborated && t.kind !== "revival") t.state = "ready";
    this.commit(s);
    return { ok: true, ready: t.state === "ready" };
  }

  /**
   * The root's corroboration of a staged acknowledgement: the pinned status evidence names the
   * launch handle and the child session file the ack reported, the ack's own runner hint equals the
   * launch handle, and a revival has its copied prior result and a known model and thinking.
   */
  corroborate(key: string, evidence: { runId: string; sessionFile: string }, grant?: RootGrant): { ok: true; ready: boolean } | LedgerRefusal {
    const st = this.st;
    const a = st?.attempts[key];
    if (!st || !a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    if (st.rootState !== "active") return refuse("ROOT_INACTIVE", `the root is ${st.rootState}`);
    const g = this.grantRefusal(grant);
    if (g) return g;
    if (a.rootEpoch !== st.rootEpoch) return refuse("STALE_EPOCH", "the attempt belongs to an earlier root epoch");
    if (this.protectedWorkBlocked()) return refuse("PROTECTED_WORK_BLOCKED", "retained quarantine blocks readiness");
    if (a.state !== "bound" || !a.ack) return refuse("NO_ACK", `attempt is ${a.state}: there is no staged acknowledgement to corroborate`);
    if (a.mode === "async") {
      if (a.runId === null || !nonEmpty(evidence?.runId) || evidence.runId !== a.runId || a.ack.runIdHint !== a.runId) {
        return this.quarantineAttempt(key, "HANDLE_MISMATCH", "the status evidence, launch handle and the child's runner hint do not name one run");
      }
      if (!nonEmpty(evidence.sessionFile) || this.canon(evidence.sessionFile) !== a.sessionFile) {
        return this.quarantineAttempt(key, "WRONG_FILE", "the status evidence names another child session file");
      }
    }
    if (a.kind === "revival") {
      const prior = a.priorKey ? st.attempts[a.priorKey] : undefined;
      if (!prior || prior.state !== "completed" || !prior.receipt || !prior.runId || !st.copies[prior.runId]) {
        return refuse("PRIOR_JOIN_MISSING", "a revival needs the prior generation's copied result and join before any protected call");
      }
      if (a.model === null || a.thinking === null) return this.quarantineAttempt(key, "MODEL_UNKNOWN", "a revival needs a known model and thinking level");
    }
    const s = this.draft();
    const t = s.attempts[key];
    t.corroborated = true;
    if (t.bootstrapped && t.kind !== "revival") t.state = "ready";
    this.commit(s);
    return { ok: true, ready: t.state === "ready" };
  }

  /**
   * May this child make a protected (checked) call now? Only a `ready` attempt of the
   * current epoch may, and the answer does not depend on the runner's terminal result.
   */
  checkDispatch(id: { childSession: string; generation: number }, call?: { callId: string; tool: string }):
    | { ok: true; key: string }
    | LedgerRefusal {
    const st = this.st;
    if (!st) return refuse("NO_ROOT", "no workflow bound");
    if (st.rootState !== "active") return refuse("ROOT_INACTIVE", `the root is ${st.rootState}`);
    const a = this.findAttempt(id);
    if (!a) return refuse("NO_ACK", "no acknowledged attempt for this child session and generation");
    if (a.state === "stale" || a.rootEpoch !== st.rootEpoch) return refuse("STALE_ACK", "the attempt belongs to an earlier root epoch");
    if (a.kind === "revival") return refuse("REVIVAL_LOCKED", "a revival makes no protected call until its own copied result and acknowledgement are validated");
    if (a.state !== "ready") return refuse("NO_ACK", `attempt is ${a.state}, not ready`);
    if (this.protectedWorkBlocked()) return refuse("PROTECTED_WORK_BLOCKED", "retained quarantine blocks protected dispatch");
    if (call) {
      const s = this.draft();
      const calls = s.attempts[a.key].calls;
      calls.push({ callId: call.callId, tool: call.tool, at: this.now() });
      if (calls.length > 64) calls.shift();
      this.commit(s);
    }
    return { ok: true, key: a.key };
  }

  /**
   * A revival's observed turn count (from the pinned status while it runs). Over the OMB-side cap
   * revokes the attempt at once: it can no longer dispatch or be credited. A malformed count does too.
   */
  observeTurns(key: string, turns: unknown): { ok: true } | LedgerRefusal {
    const a = this.st?.attempts[key];
    if (!a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    if (a.kind !== "revival" || a.turnCap === null) return refuse("WRONG_KIND", "only a revival with a turn cap is counted");
    if (!LIVE.includes(a.state)) return refuse("NOT_LIVE", `attempt is ${a.state}`);
    if (typeof turns !== "number" || !Number.isSafeInteger(turns) || turns < 0) {
      return this.quarantineAttempt(key, "TURN_STATUS_INVALID", "the turn count is not a non-negative safe integer");
    }
    if (turns > a.turnCap) return this.quarantineAttempt(key, "TURN_CAP_EXCEEDED", `${turns} turns exceed the cap ${a.turnCap}`);
    return { ok: true };
  }

  /**
   * A revival's status observed while it runs. It must be this revival's own status (handle, child file, parent
   * session, sole step) before its turn count is used; an absent count on a running status is zero.
   */
  observeStatus(key: string, status: TurnStatus, _grant?: RootGrant): { ok: true } | LedgerRefusal {
    const st = this.st;
    const a = st?.attempts[key];
    if (!st || !a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    if (a.kind !== "revival" || a.turnCap === null) return refuse("WRONG_KIND", "only a revival with a turn cap is counted");
    if (!LIVE.includes(a.state)) return refuse("NOT_LIVE", `attempt is ${a.state}`);
    const bad = this.statusBinding(a, st, status, false, true);
    if (bad) return bad;
    const running = status.state === "running" || status.state === "queued";
    return this.observeTurns(key, status.turns === undefined && running ? 0 : status.turns);
  }

  // -------------------------------------------------------------- joins

  private replayOrConflict(a: Attempt, next: Receipt): { ok: true; replayed: true; credit: boolean } | LedgerRefusal | null {
    if (a.state !== "completed" || !a.receipt) return null;
    const strip = (r: Receipt) => JSON.stringify({ ...r, at: 0 });
    if (strip(a.receipt) === strip(next)) return { ok: true, replayed: true, credit: a.receipt.credit };
    return this.quarantineAttempt(a.key, "CONFLICT", "a conflicting terminal result arrived for a completed attempt", true);
  }

  /**
   * Foreground terminal join. The attempt must already be `ready` from the child's own
   * acknowledgement: a terminal result alone never supplies readiness.
   */
  joinForeground(key: string, result: { runId?: string | null; sessionFile?: string | null; ok: boolean; exitCode?: number | null; grant?: RootGrant; guard?: () => string | null }):
    | { ok: true; credit: boolean; replayed?: true }
    | LedgerRefusal {
    const st = this.st;
    const a = st?.attempts[key];
    if (!st || !a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    if (a.mode !== "foreground") return refuse("WRONG_MODE", "not a foreground attempt");
    if (a.state === "stale" || a.rootEpoch !== st.rootEpoch) return refuse("STALE_EPOCH", "late completion from an earlier root epoch gets no credit");
    const g = this.grantRefusal(result?.grant);
    if (g) return g;
    const file = nonEmpty(result?.sessionFile) ? this.canon(result.sessionFile) : null;
    if (a.state === "completed" && a.receipt) {
      const next: Receipt = { source: "foreground", runId: result.runId ?? null, sessionFile: file ?? "", state: null, exitCode: result.exitCode ?? null, turns: null, credit: a.receipt.credit, at: 0 };
      const r = this.replayOrConflict(a, { ...a.receipt, runId: next.runId, sessionFile: next.sessionFile, exitCode: next.exitCode });
      if (r) return r;
    }
    if (a.state !== "ready") return refuse("NO_ACK", `attempt is ${a.state}: a terminal result does not supply readiness`);
    if (st.rootState !== "active") return refuse("ROOT_INACTIVE", `the root is ${st.rootState}`);
    const stop = result.guard ? result.guard() : null;
    if (stop) return this.quarantineAttempt(key, "ABORTED_OR_LATE", stop, true);
    if (!file || file !== a.sessionFile) return this.quarantineAttempt(key, "WRONG_FILE", "the terminal result names another session file");
    // The terminal row must carry a run handle that equals the child's own runner hint (and the launch handle, when known).
    if (!nonEmpty(result.runId)) return this.quarantineAttempt(key, "HANDLE_MISSING", "the terminal result carries no run handle");
    if (!a.ack?.runIdHint) return this.quarantineAttempt(key, "HANDLE_UNVERIFIED", "the child acknowledgement has no runner hint to match the terminal handle");
    if (a.ack.runIdHint !== result.runId || (a.runId !== null && a.runId !== result.runId && !a.handles.includes(result.runId))) {
      return this.quarantineAttempt(key, "HANDLE_MISMATCH", "the terminal result carries another run handle");
    }
    const s = this.draft();
    const t = s.attempts[key];
    if (!t.handles.includes(result.runId)) {
      for (const o of Object.values(s.attempts)) if (o.key !== key && o.handles.includes(result.runId)) return this.quarantineAttempt(key, "HANDLE_CONFLICT", "handle owned by another attempt");
      t.handles.push(result.runId);
      t.runId = result.runId;
    }
    const credit = result.ok === true && result.exitCode === 0;
    t.receipt = { source: "foreground", runId: t.runId, sessionFile: file, state: null, exitCode: result.exitCode ?? null, turns: null, credit, at: this.now() };
    t.state = "completed";
    this.commit(s);
    return { ok: true, credit };
  }

  /** Exact `id ?? runId`, canonical parent path, child path and root containment. Null when all hold. */
  private detachedIdentity(a: Attempt, st: LedgerState, id: string, record: DetachedRecord, file: string | null): LedgerRefusal | null {
    const keep = a.state === "completed";
    if (a.runId === null || id !== a.runId) return this.quarantineAttempt(a.key, "WRONG_RUN_ID", `result id ${id} is not this attempt's handle`, keep);
    if (!st.rootSessionFile) return this.quarantineAttempt(a.key, "NO_ROOT_SESSION_FILE", "no canonical root session file is bound for a detached join", keep);
    const parent = typeof record.sessionId === "string" && record.sessionId !== "" ? this.canon(record.sessionId) : null;
    if (!parent || parent !== st.rootSessionFile) return this.quarantineAttempt(a.key, "WRONG_SESSION_ID", "the result's parent session is not this workflow's root", keep);
    if (!file || file !== a.sessionFile) return this.quarantineAttempt(a.key, "WRONG_FILE", "the result names another child session file", keep);
    if (!st.sessionRoot || !isUnder(file, st.sessionRoot) && !(a.sessionDir && isUnder(file, a.sessionDir))) {
      return this.quarantineAttempt(a.key, "SESSION_FILE_OUTSIDE_PARENT_ROOT", "the child session is outside the parent session root", keep);
    }
    return null;
  }

  /** True when the status is NOT the revival's own: handle (not the prior's), child file, stock parent session, sole step. */
  private statusMismatch(a: Attempt, st: LedgerState, status: TurnStatus, terminalOnly: boolean): boolean {
    const prior = a.priorKey ? st.attempts[a.priorKey] : undefined;
    const terminal = status.state === "complete" || status.state === "failed";
    const fileOk = nonEmpty(status.sessionFile) && this.canon(status.sessionFile) === a.sessionFile;
    const parentOk = nonEmpty(status.sessionId) && st.rootSessionFile !== null && this.canon(status.sessionId) === st.rootSessionFile;
    return !prior || a.runId === null || status.runId !== a.runId || status.runId === prior.runId || (terminalOnly && !terminal) || !fileOk || !parentOk || status.steps !== 1;
  }

  /** Quarantine on a status mismatch (kept when the attempt already completed, unless the status is a live observation). */
  private statusBinding(a: Attempt, st: LedgerState, status: TurnStatus, terminalOnly: boolean, live: boolean): LedgerRefusal | null {
    if (!this.statusMismatch(a, st, status, terminalOnly)) return null;
    const keep = a.state === "completed";
    return this.quarantineAttempt(a.key, "TURN_STATUS_MISMATCH", "the status is not the revival's own status for its handle, child file and parent session", live ? false : keep);
  }

  /** The verified terminal tuple of a revival. Replay compares the whole tuple, not only the count. */
  private terminalOf(a: Attempt, st: LedgerState, status: TurnStatus): TerminalEvidence {
    return { runId: String(status.runId), state: String(status.state), sessionFile: String(a.sessionFile), sessionId: String(st.rootSessionFile), turns: status.turns as number };
  }

  /** Exactly `id ?? runId`: a present but malformed id is refused, never replaced by the other. */
  private detachedHandle(record: DetachedRecord): string | LedgerRefusal {
    const rawId = record?.id ?? record?.runId;
    if (rawId === undefined || rawId === null) return refuse("MISSING_RESULT_ID", "the result file has neither id nor runId");
    if (typeof rawId !== "string" || !SAFE_HANDLE.test(rawId)) return refuse("BAD_RESULT_ID", "the result id is not a plain, non-empty handle");
    return rawId;
  }

  /** A completed attempt's exact replay (or conflict). Null when the attempt is not completed. */
  private replayDetached(a: Attempt, st: LedgerState, id: string, file: string | null, rec: { state: string | null; exit: number | null; base: boolean }, status: TurnStatus | null):
    | { ok: true; replayed: true; credit: boolean }
    | LedgerRefusal
    | null {
    if (a.state !== "completed" || !a.receipt) return null;
    if (a.kind === "revival") {
      if (!status) return refuse("TURN_STATUS_MISSING", "a revival replay needs its pinned terminal status");
      const badStatus = this.statusBinding(a, st, status, true, false);
      if (badStatus) return badStatus;
      if (JSON.stringify(this.terminalOf(a, st, status)) !== JSON.stringify(a.terminal)) {
        return this.quarantineAttempt(a.key, "CONFLICT", "the replayed status differs from the verified terminal evidence", true);
      }
    }
    const over = a.reasons.includes("TURN_CAP_EXCEEDED");
    const next: Receipt = { source: "detached", runId: id, sessionFile: file ?? "", state: rec.state, exitCode: rec.exit, turns: a.receipt.turns, credit: rec.base && !over, at: 0 };
    return this.replayOrConflict(a, next);
  }

  /** A revival's own copy, pinned terminal status and cap. Returns its count and evidence, or a refusal. */
  private reviveTerminal(a: Attempt, st: LedgerState, id: string, status: TurnStatus | null): { turns: number; evidence: TerminalEvidence } | LedgerRefusal {
    if (a.turnCap === null) return this.quarantineAttempt(a.key, "TURN_CAP_REQUIRED", "a revival needs an OMB-side turn cap");
    if (!st.copies[id]) return refuse("OWN_COPY_MISSING", "a revival is joined only from its own copied result, not the prior generation's");
    if (!status) return this.quarantineAttempt(a.key, "TURN_STATUS_MISSING", "the revival's pinned status is unknown, so its cap cannot be proved");
    const badStatus = this.statusBinding(a, st, status, true, false);
    if (badStatus) return badStatus;
    if (typeof status.turns !== "number" || !Number.isSafeInteger(status.turns) || status.turns < 0) {
      return this.quarantineAttempt(a.key, "TURN_STATUS_INVALID", "the turn count is not a non-negative safe integer");
    }
    return { turns: status.turns, evidence: this.terminalOf(a, st, status) };
  }

  /**
   * Detached terminal join from the COPIED result file (S12). `record` is the parsed copy, already digest-checked by
   * the caller. Identity is exactly `id ?? runId`, the canonical parent session file and the child `sessionFile`, and
   * is checked before any replay. A revival also needs its OWN copied result and the pinned terminal `status` of its
   * own handle; a replay compares the whole terminal tuple.
   */
  joinDetached(key: string, record: DetachedRecord, extra: { status?: TurnStatus | null; grant?: RootGrant; guard?: () => string | null } = {}):
    | { ok: true; credit: boolean; replayed?: true }
    | LedgerRefusal {
    const st = this.st;
    const a = st?.attempts[key];
    if (!st || !a) return refuse("NO_ATTEMPT", `no attempt ${key}`);
    if (a.mode !== "async") return refuse("WRONG_MODE", "not a detached attempt");
    if (a.state === "stale" || a.rootEpoch !== st.rootEpoch) return refuse("STALE_EPOCH", "late completion from an earlier root epoch gets no credit");
    const gr = this.grantRefusal(extra?.grant);
    if (gr) return gr;
    const id = this.detachedHandle(record);
    if (typeof id !== "string") return id;
    const file = nonEmpty(record.sessionFile) ? this.canon(record.sessionFile) : null;
    const status = extra?.status ?? null;
    const exit = typeof record.exitCode === "number" ? record.exitCode : null;
    const state = typeof record.state === "string" ? record.state : null;
    const base = state === "complete" && exit === 0;
    const joinable = a.state === "ready" || (a.kind === "revival" && a.state === "bound" && a.corroborated && a.bootstrapped);
    if (a.state === "completed" || joinable) {
      const bad = this.detachedIdentity(a, st, id, record, file);
      if (bad) return bad;
    }
    const replay = this.replayDetached(a, st, id, file, { state, exit, base }, status);
    if (replay) return replay;
    if (!joinable) return refuse("NO_ACK", `attempt is ${a.state}: the result file does not supply readiness`);
    if (st.rootState !== "active") return refuse("ROOT_INACTIVE", `the root is ${st.rootState}`);
    const stop = extra?.guard ? extra.guard() : null;
    if (stop) return this.quarantineAttempt(key, "ABORTED_OR_LATE", stop, true);
    const dup = Object.values(st.attempts).find((o) => o.key !== key && o.state === "completed" && o.receipt?.source === "detached" && o.receipt.runId === id);
    if (dup) return this.quarantineAttempt(key, "DUPLICATE_RESULT", `result ${id} already closed ${dup.key}`, true);
    let turns: number | null = null;
    let evidence: TerminalEvidence | null = null;
    if (a.kind === "revival") {
      const rv = this.reviveTerminal(a, st, id, status);
      if ("ok" in rv) return rv;
      turns = rv.turns;
      evidence = rv.evidence;
    }
    const capped = turns !== null && a.turnCap !== null && turns > a.turnCap;
    const credit = base && !capped;
    const s = this.draft();
    const t = s.attempts[key];
    t.receipt = { source: "detached", runId: id, sessionFile: file ?? "", state, exitCode: exit, turns, credit, at: this.now() };
    t.terminal = evidence;
    t.state = "completed";
    if (capped) {
      t.reasons.push("TURN_CAP_EXCEEDED");
      this.note(s, key, "TURN_CAP_EXCEEDED", `${turns} turns exceed the cap ${a.turnCap}`, false);
    }
    this.commit(s);
    return { ok: true, credit };
  }

  /**
   * One controlled correction of a completed detached attempt. The revival reuses the
   * physical child session, gets generation + 1 and its own (rotating) handle. The runner
   * silently ignores a model override and drops `turnBudget` on resume, so OMB checks
   * the selection here (before the call) and the revival's own ack later.
   */
  registerRevival(input: { callId: string; priorKey: string; model: string | null; thinking: string | null; turnCap: number; grant?: RootGrant }):
    | { ok: true; key: string; rootEpoch: number; generation: number }
    | LedgerRefusal {
    const st = this.st;
    if (!st) return refuse("NO_ROOT", "no workflow bound");
    if (st.rootState !== "active") return refuse("ROOT_INACTIVE", `the root is ${st.rootState}`);
    const prior = st.attempts[input?.priorKey];
    if (!prior) return refuse("NO_ATTEMPT", `no attempt ${String(input?.priorKey)}`);
    if (!nonEmpty(input.callId)) return refuse("BAD_INPUT", "callId is required");
    if (prior.mode !== "async") return refuse("WRONG_MODE", "only a detached attempt is revived");
    if (prior.state === "stale" || prior.rootEpoch !== st.rootEpoch) return refuse("STALE_EPOCH", "the prior attempt belongs to an earlier root epoch");
    const gr = this.grantRefusal(input.grant);
    if (gr) return gr;
    if (this.protectedWorkBlocked()) return refuse("PROTECTED_WORK_BLOCKED", "retained quarantine blocks a revival");
    if (prior.state !== "completed" || !prior.ack || !prior.sessionFile || !prior.childSession) return refuse("NOT_REVIVABLE", "only a completed, acknowledged attempt can be revived");
    if (Object.values(st.attempts).some((a) => a.peerId === prior.peerId && a.kind === "revival")) return refuse("REVIVAL_LIMIT", "one controlled correction per assignment");
    if (!(typeof input.turnCap === "number" && Number.isInteger(input.turnCap) && input.turnCap > 0)) return refuse("TURN_CAP_REQUIRED", "an OMB-side turn cap is required for a revival");
    if (prior.ack.model !== (input.model ?? null) || prior.ack.thinking !== (input.thinking ?? null)) {
      return refuse("MODEL_MISMATCH", "the runner ignores a model override on resume: the current selection must equal the child's acknowledged model and thinking");
    }
    if (prior.ack.model === null || prior.ack.thinking === null) return refuse("MODEL_UNKNOWN", "a revival needs a pinned model and thinking level, so its own acknowledgement can be compared");
    const generation = prior.generation + 1;
    const key = attemptKey(prior.peerId, generation);
    if (st.attempts[key]) return refuse("DUPLICATE", `attempt ${key} already exists`);
    const s = this.draft();
    s.attempts[key] = {
      key, peerId: prior.peerId, generation, kind: "revival", mode: "async", role: prior.role, agent: prior.agent, index: prior.index,
      callId: input.callId, rootEpoch: st.rootEpoch, state: "pending", cwd: prior.cwd, profile: prior.profile,
      model: prior.ack.model, thinking: prior.ack.thinking, sessionDir: prior.sessionDir, sessionFile: prior.sessionFile,
      expectChildSession: prior.childSession, childSession: null, runId: null, handles: [], priorKey: prior.key,
      turnCap: input.turnCap, ack: null, corroborated: false, bootstrapped: false, receipt: null, terminal: null, calls: [], exited: false, reasons: [], createdAt: this.now(),
    };
    this.commit(s);
    return { ok: true, key, rootEpoch: st.rootEpoch, generation };
  }

  // ------------------------------------------------------------- copies

  /**
   * Remember the digest of a result-file copy. A second registration of the same digest is a duplicate; a different
   * digest for the same id is a conflict: it is refused, and with a valid grant the owning attempt is quarantined.
   */
  recordCopy(id: string, digest: string, path: string, grant?: RootGrant): { ok: true } | LedgerRefusal {
    const st = this.st;
    if (!st) return refuse("NO_ROOT", "no workflow bound");
    const known = st.copies[id];
    if (!known) {
      const s = this.draft();
      s.copies[id] = { digest, path };
      this.commit(s);
      return { ok: true };
    }
    if (known.digest === digest) return refuse("DUPLICATE_RESULT_FILES", `a copy of ${id} was already taken`);
    const owner = Object.values(st.attempts).find((a) => a.handles.includes(id) && a.rootEpoch === st.rootEpoch);
    if (grant && owner) return this.quarantineAttempt(owner.key, "COPY_CONFLICT", `a second payload for ${id} differs from the registered digest`, true);
    return refuse("COPY_CONFLICT", `a second payload for ${id} differs from the registered digest`);
  }

  /** `subagent-notify` text is a wake-up and never evidence: this never credits or closes anything. */
  observeNotify(_text: unknown): LedgerRefusal {
    return refuse("NOTIFY_NOT_EVIDENCE", "notify text is a wake-up only; the copied result file is the record");
  }
}

/**
 * Every public method is classified: a read, a write (runs in `transact`), the transaction entry, or an internal helper
 * that only runs inside one. A method that is in none of the lists throws at load, so a new method cannot be left
 * outside the single write path.
 */
export const LEDGER_METHODS = Object.freeze({
  reads: ["rootState", "attempt", "findAttempt", "findByHandle", "quarantineEntries", "protectedWorkBlocked", "copyDigest", "snapshot", "currentGrant", "receiptFor", "reload", "observeNotify", "checkGrant", "checkStatus"],
  entry: ["transact"],
  internal: [
    "draft", "commit", "grantRefusal", "note", "diag", "quarantineAttempt", "staleScope", "replayOrConflict", "detachedIdentity", "statusMismatch", "statusBinding",
    "terminalOf", "detachedHandle", "replayDetached", "reviveTerminal", "ackOutcome", "ackCandidate", "ackProblem", "ackAsyncProblem", "ackFieldProblem",
  ],
  writes: [
    "bindRoot", "suspendRoot", "endRoot", "childExited", "registerPending", "setHandle", "acknowledge", "commitReadiness", "corroborate", "checkDispatch",
    "observeTurns", "observeStatus", "joinForeground", "joinDetached", "registerRevival", "recordCopy", "quarantine",
  ],
} as const);

/** What a write is scoped to: the grant and attempt compared under the lease before it runs. */
const SCOPES: Record<string, (args: unknown[]) => TxScope> = {
  registerPending: (a) => ({ grant: grantOf((a[0] as { grant?: unknown })?.grant) }),
  setHandle: (a) => ({ key: a[0] as string, grant: grantOf(a[2]) }),
  commitReadiness: (a) => ({ key: a[0] as string }),
  corroborate: (a) => ({ key: a[0] as string, grant: grantOf(a[2]) }),
  observeTurns: (a) => ({ key: a[0] as string }),
  observeStatus: (a) => ({ key: a[0] as string, grant: grantOf(a[2]) }),
  joinForeground: (a) => ({ key: a[0] as string, grant: grantOf((a[1] as { grant?: unknown })?.grant) }),
  joinDetached: (a) => ({ key: a[0] as string, grant: grantOf((a[2] as { grant?: unknown })?.grant) }),
  registerRevival: (a) => ({ grant: grantOf((a[0] as { grant?: unknown })?.grant) }),
  recordCopy: (a) => ({ grant: grantOf(a[3]) }),
  quarantine: (a) => ({ key: a[0] as string, grant: grantOf(a[3]) }),
  suspendRoot: (a) => ({ grant: grantOf(a[0]) }),
  endRoot: (a) => ({ grant: grantOf(a[0]) }),
};

{
  // SAFETY: names come from the fixed lists of own methods, so the lookups and calls are well formed.
  const proto = WorkflowLedger.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const known = new Set<string>([...LEDGER_METHODS.reads, ...LEDGER_METHODS.entry, ...LEDGER_METHODS.internal, ...LEDGER_METHODS.writes]);
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name !== "constructor" && !known.has(name)) throw new Error(`WorkflowLedger.${name} is not classified in LEDGER_METHODS`);
  }
  for (const name of LEDGER_METHODS.writes) {
    const inner = proto[name];
    proto[name] = function (this: WorkflowLedger, ...args: unknown[]) {
      return this.transact(SCOPES[name]?.(args) ?? {}, () => inner.apply(this, args));
    };
  }
}
