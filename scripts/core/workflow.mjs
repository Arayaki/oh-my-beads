/**
 * oh-my-beads core — the one workflow selector (pi port, C1 / review P1-1).
 *
 * CONTRACTS.md "Identity" keys a workflow by canonical checkout + the root
 * session id, and that is exactly the pair the state bridge scopes with
 * `--session-id`. Every migrated core resolves its state directory through this
 * module so SessionStart, UserPromptSubmit, PreCompact and SessionEnd can never
 * disagree about which workflow they are touching:
 *
 *  - On pi the canonical key is `workflow.projectRoot` + `workflow.workflowId`.
 *    `workflowId` is the durable root session id the state bridge uses as
 *    `sessions/<id>`, so it is the only field that selects a directory. The
 *    event's `cwd`/`session_id` belong to the event owner (a peer's own physical
 *    session) and are used for transcript and issuer data only.
 *  - An identity that is present but incomplete (no project root, no workflow
 *    id, no role) or contradictory (a verified root whose canonical session id
 *    disagrees with its workflow id) selects nothing: the cores do nothing
 *    rather than falling back to the CC environment or to project/legacy state.
 *  - A root with no identity at all is a *fresh* unbound root: it may use its
 *    own local root context, and it never reads or mutates another session.
 *  - On CC the payload is all there is, exactly as before.
 *
 * Only a verified root may change workflow state (`isWorkflowRoot`). A peer is
 * recognized by its markers and never by the absence of a role.
 */
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { stripAgentPrefix } from "../helpers.mjs";
import { readOnlySet } from "../readonly-set.mjs";
import { getProjectStateRoot, resolveStateDir } from "../state-tools/resolve-state-dir.mjs";

/** Roles that own the workflow (C1). Anything else with an identity is a peer. */
export const ROOT_ROLES = readOnlySet(["master", "lead", "root"]);

/** Identity fields that prove a peer even when the role looks like a root's. */
export const PEER_MARKERS = Object.freeze(["peerId", "parentId", "runId"]);

/** Environment variables only a spawned pi child carries (CONTRACTS.md C1). */
const PI_SUBAGENT_ENV = Object.freeze([
  "PI_SUBAGENT_CHILD",
  "PI_SUBAGENT_PARENT_SESSION",
  "PI_SUBAGENT_CHILD_AGENT",
  "PI_SUBAGENT_RUN_ID",
  "PI_SUBAGENT_CHILD_INDEX",
]);

/** The optional C1 identity object, or null when the shell supplies none. */
export function workflowIdentityOf(input) {
  const identity = input?.workflow;
  return identity && typeof identity === "object" ? identity : null;
}

const nonEmptyString = (value) => typeof value === "string" && value.trim().length > 0;

/** True when the identity carries any peer marker or a non-zero peer index. */
export function hasPeerMarkers(identity) {
  if (!identity || typeof identity !== "object") return false;
  for (const marker of PEER_MARKERS) {
    if (identity[marker] !== undefined && identity[marker] !== null) return true;
  }
  return typeof identity.index === "number" && identity.index > 0;
}

/**
 * May this caller change workflow state (end the workflow, route a prompt,
 * bootstrap, inject skills)?
 *
 * CC keeps the old behavior byte for byte: a CC hook never fires in a sub-agent
 * and supplies no identity, so "no identity" is the root there. On pi the root
 * role must be *verified*: an identity with no marker and no root role is not
 * the root. A payload with no identity at all is a *fresh* root only when the
 * caller is a trusted local root (R2-P2-1): the same representation the selector
 * accepts, so a first pi startup or first prompt is not refused before it runs.
 *
 * @param {object|null} input
 * @param {object} host
 * @returns {boolean}
 */
export function isWorkflowRoot(input, host) {
  const identity = workflowIdentityOf(input);
  if (!identity) return host?.kind === "claude" || Boolean(freshLocalRoot(input, host));
  // A peer marker wins over `isRoot: true` and over any role spelling.
  if (hasPeerMarkers(identity)) return false;
  if (identity.isRoot === false) return false;
  const role = stripAgentPrefix(identity.role);
  return Boolean(role) && ROOT_ROLES.has(role);
}

/** Adapter-supplied local context, not optional fields in an event payload. */
function freshLocalRoot(data, host) {
  const local = host?.localRoot;
  if (host?.kind !== "pi" || !local || data?.workflow != null || data?.agent_id || data?.agent_type) return null;
  const env = host.env ?? {};
  if (env.OMB_SUPERVISOR_RUN === "1" || PI_SUBAGENT_ENV.some(name => env[name] != null && env[name] !== "")) return null;
  if (!validSessionId(local.sessionId) || !nonEmptyString(local.projectRoot) || !nonEmptyString(host.projectDir)) return null;
  if ([data?.session_id, data?.sessionId].some(id => id != null && id !== local.sessionId)) return null;
  try {
    const realpath = host.realpath ?? realpathSync;
    const dir = realpath(local.projectRoot);
    if (dir !== local.projectRoot || dir !== realpath(host.projectDir)) return null;
    if ([data?.cwd, data?.directory].some(cwd => cwd != null && realpath(cwd) !== dir)) return null;
    return { dir, sessionId: local.sessionId };
  } catch { return null; }
}

const validSessionId = (id) => nonEmptyString(id) && !/[\\/\\\\\0]/.test(id) && ![".", "..", "root", "legacy"].includes(id);

/** A rejected selection carries the reason instead of a directory. */
const rejected = (reason) => ({ ok: false, reason, dir: null, sessionId: null, stateDir: null, identity: null, isRoot: false, fresh: false });

/**
 * The state directory the CC branch selects, exactly as each old wrapper had it.
 * `"session"` is the default (session-start, pre-compact, session-end: the
 * session-scoped dir the old shells computed), `"project"` is a prompt hook
 * (keyword-detector and skill-injector always read the project-level store, with
 * no `sessions/<id>`) — R2-P1-3.
 */
function ccStateDir(dir, sessionId, host, scope) {
  const root = getProjectStateRoot(dir, host);
  return scope === "project" || !sessionId ? root : join(root, "sessions", sessionId);
}

/**
 * Resolve the workflow this call belongs to.
 *
 * @param {object|null} input — the hook payload
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @param {{ccDir?: string, ccSessionId?: string|null, ccState?: "session"|"project"}} [options] —
 *   resolved CC fields from each wrapper's original payload policy.
 * @returns {{ok: boolean, reason?: string, dir: string|null, sessionId: string|null,
 *   stateDir: string|null, identity: object|null, isRoot: boolean, fresh: boolean}}
 */
export function workflowSelection(data, host, options = {}) {
  if (host?.kind !== "pi") {
    const dir = options.ccDir ?? (data?.cwd || host.projectDir);
    const sessionId = options.ccSessionId === undefined ? (data?.session_id || null) : options.ccSessionId;
    return {
      ok: true,
      dir,
      sessionId,
      stateDir: ccStateDir(dir, sessionId, host, options.ccState),
      identity: null,
      isRoot: true,
      fresh: false,
    };
  }

  const identity = workflowIdentityOf(data);
  if (!identity) {
    // Fresh unbound root only from trusted local-root context; anything a pi
    // child carries is not authority and never selects a workflow.
    const local = freshLocalRoot(data, host);
    if (!local) return rejected("unbound pi caller has no verified local root");
    return {
      ok: true,
      ...local,
      stateDir: null,
      identity: null,
      isRoot: true,
      fresh: true,
    };
  }

  // A bound workflow needs the two canonical values, and nothing else selects it.
  if (!nonEmptyString(identity.projectRoot)) return rejected("workflow identity has no projectRoot");
  if (!validSessionId(identity.workflowId)) return rejected("workflow identity has no valid workflowId");
  const role = stripAgentPrefix(identity.role);
  const root = isWorkflowRoot(data, host);
  if (!role && !hasPeerMarkers(identity)) return rejected("workflow identity has no role");

  // Contradiction: a verified root whose canonical session id is not its workflow id.
  if (root && [data?.session_id, data?.sessionId].some(id => id != null && id !== identity.workflowId)) {
    return rejected("canonical session disagrees with the workflow id");
  }
  if (root && nonEmptyString(identity.localSessionId) && identity.localSessionId !== identity.workflowId) {
    return rejected("root local session must be the workflow id");
  }
  if (root && nonEmptyString(identity.localCwd) && resolve(identity.localCwd) !== resolve(identity.projectRoot)) {
    return rejected("root local cwd must be the workflow checkout");
  }

  const dir = identity.projectRoot;
  const sessionId = identity.workflowId;
  return {
    ok: true,
    dir,
    sessionId,
    stateDir: join(getProjectStateRoot(dir, host), "sessions", sessionId),
    identity,
    isRoot: root,
    fresh: false,
  };
}

/**
 * Where a call stores per-workflow transient state that must not cross
 * workflows (skill dedup, compaction handoffs). The selector already applies the
 * per-host policy, so this is that value.
 * @param {{ok: boolean, dir: string|null, stateDir?: string|null}} selection
 * @param {object} host
 * @returns {string|null}
 */
export function workflowStateDir(selection, host) {
  if (!selection?.ok || !selection.dir) return null;
  // CC keeps the project-level dir (the old `resolveHandoffsDir(cwd)`), never the
  // session-scoped one: a compaction handoff is checkout-wide there.
  if (host?.kind !== "pi") return getProjectStateRoot(selection.dir, host);
  return selection.stateDir ?? null;
}

/**
 * The state directory a tracking core (subagent-tracker, post-tool-use-failure)
 * writes to. On pi a bound peer's entry belongs to its root's workflow, not to
 * the peer's own physical session, so the selector decides; CC keeps its own
 * session dir (R2-P1-2). `null` means the pi caller has no workflow and nothing
 * may be recorded.
 *
 * @param {object|null} data — the hook payload
 * @param {object} host
 * @returns {string|null}
 */
export function trackingStateDir(data, host) {
  if (host?.kind !== "pi") {
    return resolveStateDir(data?.cwd || host?.projectDir, data, host).stateDir;
  }
  const selection = workflowSelection(data, host);
  return selection.ok ? selection.stateDir : null;
}

/**
 * Handoffs directory for this workflow: below the canonical pi workflow dir, the
 * project-level dir on CC.
 * @param {{ok: boolean, dir: string|null, sessionId: string|null}} selection
 * @param {object} host
 * @returns {string|null}
 */
export function workflowHandoffsDir(selection, host) {
  const root = workflowStateDir(selection, host);
  return root ? join(root, "handoffs") : null;
}
