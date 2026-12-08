/**
 * oh-my-beads core — PostToolUse (pi port, P1.6).
 *
 * Runs after every tool call. Responsibilities, unchanged:
 * 1. Track Worker file modifications (Write/Edit) against reserved scope
 * 2. Detect tool failures (Bash exit codes, compile/test errors)
 * 3. Update session state with progress and failure counters
 * 4. Flag out-of-scope file modifications
 * plus the Mr.Beads review state (spec W2, W3, W4): reserve, write, plan, verdict,
 * ACCEPT / CHANGES_REQUESTED / BLOCKED, and the AP counters.
 *
 * Core contract (plan §4, CONTRACTS.md C1):
 *  - no stdin, no stdout, no process exit: `handle(input, host)` returns the hook
 *    output object and the CC shell (scripts/post-tool-verifier.mjs) prints it with
 *    `printOutput(await handle(...), host)`. The pi adapter owns its own wiring.
 *  - `input` is the parsed hook payload, or `null` when the shell could not parse
 *    its stdin. `null` is the old parse-failure path: the empty PostToolUse note is
 *    returned and no state is written.
 *  - every process-shaped value comes from `host` (host.now for every timestamp,
 *    host.env for OMB_MAX_OUTPUT_CHARS and OMB_QUIET, host.projectDir for the cwd
 *    fallback, host.env through the state resolvers).
 *  - the SLP context (candidate hash, AP warnings) is **per call**: it is a local
 *    value of `handle`, never module state. A CC hook is one process per event, so
 *    this changes nothing there; on pi one extension process serves every event, and
 *    module state would leak one call's warning into the next (P1.6).
 *
 * pi differences (CONTRACTS C2, C3, C4; the CC outcomes and outputs are unchanged):
 *  - The review store is the one the workflow selector picks, so a peer's tool result
 *    is recorded against its root's workflow and an unbound pi caller records
 *    nothing (C1).
 *  - A delivered verdict `msg` is **delivery only** (C2). `applyReceipt()` records a
 *    provisional receipt — seat, round, candidate digest, sender peer and generation
 *    against the parent-issued assignment, explicit Counts, verdict — and never
 *    promotes it. Promotion stays parent-owned (C6, ohmybeads-wms): the parent may
 *    promote a receipt with `valid: true` only after the matching handback validates.
 *  - C3 drift: the tool result is compared with the permit recorded for the call
 *    (`input.permit = {target, args, caller, role, generation}`). A mismatch marks the
 *    receipt unpromotable and taints the bead record with a fact. Detection is after
 *    the effect; it is not containment.
 *  - C4 reserve: a partial grant is recorded as partial (`partial-grant` fact and
 *    `reservation.partial`), and a text-only or malformed response stays unverified.
 *  - No automatic supervisor launch on pi: the pi Supervisor is manual-only in this
 *    release (CONTRACTS "Supervisor on pi"), so `[ROUND-CLOSE]` never spawns a CC
 *    `claude` child from a pi process.
 *
 * Safety, unchanged: read-only for source code, fast JSON checks, and a failure in
 * this hook never blocks the tool.
 */

import { readFileSync, writeFileSync, mkdirSync, realpathSync } from "fs";
import { join, resolve, sep, dirname, basename } from "path";
import { tmpdir } from "node:os";
import { getProjectStateRoot } from "../state-tools/resolve-state-dir.mjs";
import { workflowIdentityOf, workflowSelection } from "./workflow.mjs";
import { trackingStateDir } from "./workflow.mjs";
import { withLeaseSync, withLeaseAsync } from "../workflow-lease.mjs";
import {
  readJson, writeJsonAtomic, buildHookOutput, getQuietLevel, beadsVillageCommand, stripAgentPrefix, isRegularFile,
} from "../helpers.mjs";
import {
  updateReview, readReview, blankReview, readAllReviews, updateHealth, computeCandidate, toRelPath,
  normalizeGlobPath, pathMatchesReservation, writeDigest, writeAffectsBead, affectsSharedPeer,
  recordSharedPeerDisk, parsePlanSeats, applyReserve, applyRelease, applyDone, applyWrite, applyPlan,
  applyVerdict, applyReceipt, applyAccept, applyChangesRequested, applyBlock, applyClose, withLock,
} from "../review-state.mjs";
import { readTranscript } from "./host.mjs";
import { getSupervisorConfig, loadConfig } from "../config.mjs";
import { redactString } from "../redact.mjs";
import { appendTelemetry, isTelemetryEnabled } from "../telemetry.mjs";
import { startRun, readSupervisor, findRun } from "../supervisor-launch.mjs";
import { loadMemory, saveMemory, addHotPath } from "../project-memory.mjs";
import { unwrapFence } from "../fence.mjs";

const HOOK_EVENT = "PostToolUse";

function realResolvePath(p) {
  const abs = resolve(p);
  const rest = [];
  let cur = abs;
  for (;;) {
    try { return join(realpathSync(cur), ...rest); } catch { /* walk up */ }
    const up = dirname(cur);
    if (up === cur) return abs;
    rest.unshift(basename(cur));
    cur = up;
  }
}

function isInsidePath(child, parent) {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/**
 * True when `fp` is an OS temp scratch file strictly outside both the project `directory`
 * and OMB's own system state root (`getSystemRoot(host)`). Never reads `process.env` directly
 * (pi host-purity).
 */
function isScratchTempPath(fp, directory, rel, host) {
  if (rel !== ".." && !rel.startsWith("../")) return false;
  const realFp = realResolvePath(resolve(directory, fp));
  const realDir = realResolvePath(directory);
  const realSysRoot = realResolvePath(getSystemRoot(host));
  if (isInsidePath(realFp, realDir) || isInsidePath(realFp, realSysRoot)) return false;
  const env = host?.env ?? {};
  const rawRoots = [tmpdir(), "/tmp", "/var/tmp", env.TMPDIR, env.TEMP, env.TMP];
  const seen = new Set();
  for (const r of rawRoots) {
    if (typeof r !== "string" || !r.trim()) continue;
    const realRoot = realResolvePath(r.trim());
    if (seen.has(realRoot)) continue;
    seen.add(realRoot);
    if (realFp !== realRoot && isInsidePath(realFp, realRoot)) return true;
  }
  return false;
}

// --- Constants ---
const DEFAULT_MAX_OUTPUT_CHARS = 12000;

/** The clipping budget of this call (`OMB_MAX_OUTPUT_CHARS`, 12000 by default). */
function maxOutputChars(host) {
  return parseInt(host?.env?.OMB_MAX_OUTPUT_CHARS || String(DEFAULT_MAX_OUTPUT_CHARS), 10);
}

const FAILURE_KEYWORDS = [
  /\berror TS\d+\b/i,           // TypeScript errors
  /\bSyntaxError\b/,            // JS/TS syntax errors
  /\bFAIL\b/,                   // Test runner FAIL
  /\bnpm ERR!/,                 // npm errors
  /\bBuild failed\b/i,          // Generic build failure
  /\bCannot find module\b/i,    // Module resolution
  /\bENOENT\b/,                 // File not found
  /\bSegmentation fault\b/i,    // Crash
  /\bexit code [1-9]\b/i,       // Non-zero exit
  /\bcommand failed\b/i,        // Generic command failure
];

const CODE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const HOT_PATH_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit"]);
const BASH_TOOL = "Bash";

// --- Helpers ---

/** This call's clock, as an ISO timestamp (host.now replaces Date.now). */
const iso = (host) => new Date(host.now()).toISOString();

/** tool_response of an MCP call as an object, or null (shape unverified, U13). */
function parseResponse(resp) {
  try {
    if (resp && typeof resp === "object") {
      const blocks = Array.isArray(resp) ? resp : resp.content;
      if (Array.isArray(blocks)) {
        const t = blocks.find((c) => c && c.type === "text")?.text;
        if (typeof t === "string") { try { return JSON.parse(t); } catch { return null; } }
      }
      return resp;
    }
    if (typeof resp === "string") return JSON.parse(resp);
  } catch { /* not JSON */ }
  return null;
}

/** `denied`/`conflict` style lists of a reserve response, as path strings. */
function pathList(o, keys) {
  for (const k of keys) {
    if (Array.isArray(o[k])) {
      return o[k].map((x) => (typeof x === "string" ? x : x?.path)).filter(Boolean);
    }
  }
  return [];
}

const GRANT_KEYS = ["granted", "reserved", "acquired", "ok_paths", "paths"];
const DENY_KEYS = ["denied", "conflicts", "rejected", "failed"];

/**
 * Granted paths of a reserve call.
 *
 * CONTRACTS C4: "treat partial reserve as partial and a text-only/malformed outcome
 * as unverified". A response that grants only some of the requested paths, or that
 * lists denied ones, is reported as `partial` so the record never looks like a full
 * grant. A response we cannot read stays `unverified` and keeps the requested paths.
 *
 * @returns {{paths: string[], unverified: boolean, partial: boolean, denied: string[]}}
 */
function grantedPaths(resp, requested, cwd) {
  const o = parseResponse(resp);
  if (o && typeof o === "object") {
    const denied = pathList(o, DENY_KEYS);
    for (const k of GRANT_KEYS) {
      if (Array.isArray(o[k])) {
        const paths = o[k].map((x) => (typeof x === "string" ? x : x?.path)).filter(Boolean);
        // CONTRACTS C4: a grant that does not cover every requested path (or that
        // names denied ones) is partial — never read it as the whole request.
        // AUD-07: normalize both sides so `./src/a.ts` vs `src/a.ts` is not a false partial-grant.
        const normGranted = new Set(paths.map((p) => normalizeGlobPath(cwd, p)));
        const missing = requested.filter((p) => !normGranted.has(normalizeGlobPath(cwd, p)) && !/[*?[\]{}]/.test(String(p)));
        return { paths, unverified: false, partial: denied.length > 0 || missing.length > 0, denied };
      }
    }
    if (o.error || o.err || o.ok === 0 || o.ok === false) return { paths: [], unverified: false, partial: false, denied: [] };
  }
  return { paths: requested, unverified: true, partial: false, denied: [] };
}

function checkLock(res, label, id, ctx) {
  if (res && res.ok === false && ctx) {
    const msg = `[oh-my-beads] WARNING: review-state lock contention dropped ${label} for ${id}`;
    ctx.slp = ctx.slp ? `${ctx.slp}\n${msg}` : msg;
  }
  return res;
}

function isErrorResponse(resp) {
  const o = parseResponse(resp);
  return Boolean(o && typeof o === "object" && (o.error || o.err || o.ok === 0 || o.ok === false));
}

const bodyField = (body, key) => {
  const m = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(body || "");
  return m ? m[1].trim() : null;
};

const COUNTS_RE = /\bP1\s*=\s*(\d+)[,\s]+P2\s*=\s*(\d+)[,\s]+P3\s*=\s*(\d+)\b/i;

/**
 * Parse `Counts:` strictly (AUD-06, CONTRACTS C2). Accepts optional commas and
 * case-insensitivity (e.g. `P1=2, P2=0, P3=0` or `p1=2 p2=0 p3=0`), and returns
 * `null` when missing or unparseable so callers fail closed instead of defaulting
 * to P1=0.
 */
function parseCounts(text) {
  const m = COUNTS_RE.exec(text || "");
  return m ? { p1: +m[1], p2: +m[2], p3: +m[3] } : null;
}

const MUTATING_BV = new Set(["msg", "reserve", "release", "claim", "done", "add", "assign"]);
const POLL_BV = new Set(["ls", "inbox", "reservations"]);

// --- pi: the sender's parent-issued assignment, and C3 drift ---

/** A generation value, however it is spelled; a missing one is generation 0 (C1, S6). */
function generationOf(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** The tracking row's workflow sub-object, or an empty one. */
function rowWorkflow(row) {
  return row.workflow && typeof row.workflow === "object" ? row.workflow : {};
}

/** The parent-issued peer id of a tracking row. Never `row.id`: that is the run's agent id, not a peer identity. */
function rowPeer(row) {
  const peer = rowWorkflow(row).peer_id ?? row.peer_id ?? null;
  return typeof peer === "string" && peer !== "" ? peer : null;
}

/** The generation of a tracking row, however the row spells it. */
function rowGeneration(row) {
  return generationOf(rowWorkflow(row).generation ?? row.generation);
}

/** The child physical session id of a tracking row: it survives a run-id rotation (S6). */
function rowLocalSession(row) {
  const id = rowWorkflow(row).local_session_id ?? row.local_session_id ?? null;
  return typeof id === "string" && id !== "" ? id : null;
}

/** The canonical child session file of a tracking row, or null. */
function rowSessionFile(row) {
  const file = rowWorkflow(row).session_file ?? row.session_file ?? null;
  return typeof file === "string" && file !== "" ? file : null;
}

/**
 * The parent-issued record of the peer that sent this event, or null (C2 "expected
 * peer"). On pi the parent records every child it spawns in the workflow's
 * `subagent-tracking.json` at SubagentStart; a verdict from anything the parent did
 * not start is not a seat. The run id is never the key: a resumed child keeps its
 * session and generation but rotates its run id (spike S6). The row is therefore
 * matched on peer + generation + child session, and only at the assignment's
 * *current* generation: a correction bumps the generation, so a delivery from a
 * superseded attempt must never count as that seat's receipt (C2).
 *
 * @returns {{peer: string, generation: number|null, session: string|null, role: string}|null}
 */
function issuerAssignment(stateDir, data) {
  const identity = workflowIdentityOf(data);
  const peer = typeof identity?.peerId === "string" && identity.peerId !== "" ? identity.peerId : null;
  if (!peer) return null;
  // C1: the physical child session is part of the identity. A caller that names no
  // session cannot be matched to the parent-issued one, so nothing binds.
  const localSession = typeof identity.localSessionId === "string" && identity.localSessionId !== "" ? identity.localSessionId : null;
  if (!localSession) return null;
  const sessionFile = typeof identity.sessionFile === "string" && identity.sessionFile !== "" ? identity.sessionFile : null;
  const tracking = readJson(join(stateDir, "subagent-tracking.json"));
  const agents = Array.isArray(tracking?.agents) ? tracking.agents : [];
  const rows = agents.filter((a) => a && rowPeer(a) === peer);
  if (rows.length === 0) return null;
  const generation = generationOf(identity?.generation);
  const current = rows.reduce((max, row) => Math.max(max, rowGeneration(row)), 0);
  if (generation !== current) return null;
  // The row must carry the same child session id, and the same canonical file when
  // either side names one. A missing or contradictory physical key is no match.
  const row = rows.find((r) => rowGeneration(r) === generation
    && rowLocalSession(r) === localSession
    && rowSessionFile(r) === sessionFile);
  if (!row) return null;
  return { peer, generation, session: localSession, role: row.role ?? "" };
}

/** Stable JSON (sorted keys) so a permit's args compare with the actual input either way. */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * C3: compare the finished call with the permit recorded for it.
 *
 * The permit is host-issued at dispatch (`input.permit = {target, args, caller,
 * role, generation}`). A bead call with no permit at all cannot be compared, and
 * C3 makes every reachable dispatch allowlisted, so that is reported too rather
 * than assumed innocent. Detection is after effect: this refuses promotion, it
 * does not undo the call.
 *
 * @returns {{kind: string, detail: string}|null} null when the call matches its permit
 */
function permitDrift(data) {
  const permit = data?.permit;
  const identity = workflowIdentityOf(data);
  const issuer = identity?.peerId ?? data?.agent_id ?? "";
  if (!permit || typeof permit !== "object") {
    return { kind: "no-permit", detail: `issuer ${issuer || "main-thread"}` };
  }
  if (typeof permit.target !== "string" || !permit.target) {
    return { kind: "target-drift", detail: `missing target (expected ${data.tool_name})` };
  }
  if (permit.target !== data.tool_name) {
    return { kind: "target-drift", detail: `${permit.target} != ${data.tool_name}` };
  }
  if (permit.args === undefined) {
    return { kind: "input-drift", detail: `${permit.target} missing args` };
  }
  if (stableJson(permit.args) !== stableJson(data.tool_input)) {
    return { kind: "input-drift", detail: `${permit.target ?? data.tool_name} args changed` };
  }
  const permitRole = stripAgentPrefix(permit.role);
  const actualRole = stripAgentPrefix(data.agent_type) ?? stripAgentPrefix(identity?.role);
  const generation = typeof identity?.generation === "number" ? identity.generation : null;
  if (permit.caller === undefined || permit.caller === null) {
    return { kind: "issuer-drift", detail: `missing caller (expected ${issuer || "main-thread"})` };
  }
  if (String(permit.caller) !== String(issuer)) {
    return { kind: "issuer-drift", detail: `caller ${permit.caller} != ${issuer}` };
  }
  if (permitRole === null) {
    return { kind: "issuer-drift", detail: `missing role (expected ${actualRole || "unknown"})` };
  }
  if (actualRole !== null && permitRole !== actualRole) {
    return { kind: "issuer-drift", detail: `role ${permitRole} != ${actualRole}` };
  }
  if (generation !== null && (permit.generation === undefined || permit.generation === null)) {
    return { kind: "issuer-drift", detail: `missing generation (expected ${generation})` };
  }
  if (permit.generation !== undefined && permit.generation !== null && permit.generation !== generation) {
    return { kind: "issuer-drift", detail: `generation ${permit.generation} != ${generation}` };
  }
  return null;
}

/**
 * pi: record a delivered verdict as a provisional seat receipt (CONTRACTS C2).
 *
 * Delivery is not a verdict: `applyReceipt` cannot touch `seats_returned`,
 * `status` or `decision`, so this can only ever *offer* a seat result to the
 * parent, which promotes it (C6) once the matching handback validates. The C3
 * permit is compared first, so a call whose input or issuer is not the recorded
 * permit offers nothing.
 *
 * @param {object} data — the hook payload
 * @param {string} S — the workflow state dir
 * @param {string} id — bead id
 * @param {{label: string, body: string, round: number, agentId: string, host: object, ctx: object}} ev
 */
function recordSeatReceipt(data, S, id, { label, body, round, agentId, host, ctx, assignment }) {
  const drift = permitDrift(data);
  const identity = workflowIdentityOf(data);
  const counts = parseCounts(bodyField(body, "Counts"));
  const res = updateReview(S, id, (rec) => applyReceipt(rec, {
    seat: bodyField(body, "Seat"), round,
    candidate: bodyField(body, "Candidate") || bodyField(body, "Digest") || null,
    verdict: label, counts: counts ? bodyField(body, "Counts") : null,
    p1: counts?.p1, p2: counts?.p2, p3: counts?.p3,
    peer: identity?.peerId ?? agentId,
    // The verified child session of the sender: the run id rotates, this does not (S6).
    peer_session: identity?.localSessionId ?? identity?.sessionFile ?? null,
    generation: identity?.generation,
    // A peer passes the assignment it already checked, so the receipt binds to
    // that one lookup, not a second one (review-p16-r4). The root path looks it up here.
    assignment: assignment !== undefined ? assignment : issuerAssignment(S, data),
    drift: drift?.kind ?? null, drift_detail: drift?.detail ?? "",
    now: iso(host),
  }), host);
  if (!res.ok || !res.value) return;
  ctx.slp = res.value.binds
    ? `Seat receipt for ${id}: ${res.value.receipt.seat} ${label} recorded as provisional; the parent promotes it after the handback matches.`
    : `Seat receipt for ${id} rejected (${res.value.reason}); it cannot promote ${label} for ${res.value.receipt.seat || "an unnamed seat"}.`;
}

/**
 * Handle one PostToolUse event for a Mr.Beads session.
 *
 * @param {object} data — the hook payload
 * @param {string} S — the workflow state dir
 * @param {string} directory — the project the review record describes
 * @param {string} toolName — canonical tool name
 * @param {object} host — the core host
 * @param {{slp: string|null}} ctx — this call's output context
 */
async function handleReviewState(data, S, directory, toolName, host, ctx) {
  const bv = beadsVillageCommand(toolName);
  const input = data.tool_input || {};
  const now = iso(host);
  const pi = host?.kind === "pi";
  // C1: on pi the record key of a caller is the peer identity the selector proved,
  // never a tool-supplied id and never the run id (S6). CC keeps `data.agent_id`
  // byte for byte, where "no agent id" still means the root.
  const agentId = pi ? (workflowIdentityOf(data)?.peerId ?? "") : (data.agent_id || "");
  const agentType = data.agent_type || "";

  // AP-6: the same read-only beads call repeated with no mutating call in between.
  if (bv && POLL_BV.has(bv)) {
    const key = bv + JSON.stringify(input);
    updateHealth(S, (h) => {
      h.poll = h.poll && h.poll.key === key ? { key, count: h.poll.count + 1 } : { key, count: 1 };
      if (h.poll.count === 5) {
        h.ap = h.ap || [];
        h.ap.push("AP-6");
        ctx.slp = `[oh-my-beads] AP-6 polling: the same ${bv} call ran 5 times with no state change. Wait for an event instead of polling.`;
      }
    }, host);
  } else if ((bv && MUTATING_BV.has(bv)) || CODE_TOOLS.has(toolName) || toolName === "Agent") {
    updateHealth(S, (h) => { if (h.poll) h.poll = null; }, host);
  }

  // reserve: record granted paths per bead.
  if (bv === "reserve") {
    const m = /^bead:(\S+)/.exec(String(input.reason ?? ""));
    if (!m) return;
    const requested = (Array.isArray(input.paths) ? input.paths : [input.paths]).filter((p) => typeof p === "string");
    const { paths, unverified, partial, denied } = grantedPaths(data.tool_response, requested, directory);
    const rel = (p) => normalizeGlobPath(directory, p);
    checkLock(updateReview(S, m[1], (rec) => applyReserve(rec, {
      agent_id: agentId, paths: paths.map(rel),
      mode: input.mode, region: input.region, unverified, partial, denied: denied.map(rel), now,
    }), host), "reserve", m[1], ctx);
    return;
  }

  // release: prune released paths from active pre-freeze, pre-[DONE] reservations.
  if (bv === "release") {
    if (isErrorResponse(data.tool_response)) return;
    const rawPaths = Array.isArray(input.paths) ? input.paths : (typeof input.paths === "string" ? [input.paths] : []);
    const normPaths = rawPaths.filter((p) => typeof p === "string" && p).map((p) => normalizeGlobPath(directory, p));
    for (const rec of readAllReviews(S)) {
      if (rec.status === "frozen" || rec.status === "reviewed" || rec.status === "accepted" || rec.done_at) continue;
      if (!(rec.reservations || []).some((r) => (r.agent_id || "") === agentId)) continue;
      checkLock(updateReview(S, rec.bead, (r) => applyRelease(r, { agent_id: agentId, paths: normPaths, now }), host), "release", rec.bead, ctx);
    }
    return;
  }

  // Write/Edit/MultiEdit/NotebookEdit: log per bead, void after freeze.
  if (CODE_TOOLS.has(toolName)) {
    const fp = input.file_path ?? input.notebook_path;
    if (typeof fp !== "string") return;
    const rel = toRelPath(directory, fp);
    const digests = toolName === "MultiEdit" && Array.isArray(input.edits)
      ? input.edits.map((e) => writeDigest(rel, "Edit", e || {}))
      : [writeDigest(rel, toolName, input)];
    const isWorker = stripAgentPrefix(agentType) === "worker";
    const isScratch = isScratchTempPath(fp, directory, rel, host);
    for (const rec of readAllReviews(S)) {
      const kind = writeAffectsBead(rec, agentId, rel);
      if (kind) {
        if (kind === "agent" && isScratch) {
          const own = (rec.reservations || []).filter((x) => x.agent_id === agentId).flatMap((x) => x.paths || []);
          if (!own.some((p) => pathMatchesReservation(rel, p))) continue;
        }
        checkLock(updateReview(S, rec.bead, (r) => {
          for (const digest of digests) applyWrite(r, { agent_id: agentId, path: rel, digest, kind, now });
          if (isWorker && kind === "agent") {
            // AP-7: a Worker wrote outside its own reservations.
            const own = (r.reservations || []).filter((x) => x.agent_id === agentId).flatMap((x) => x.paths || []);
            const covered = own.some((p) => pathMatchesReservation(rel, p));
            if (!covered) {
              r.ap = r.ap || [];
              r.ap.push("AP-7");
              r.facts = r.facts || [];
              r.facts.push({ fact: "out-of-scope-write", detail: rel, at: now });
            }
          }
        }, host), toolName, rec.bead, ctx);
      } else if (affectsSharedPeer(rec, agentId, rel)) {
        checkLock(updateReview(S, rec.bead, (r) => recordSharedPeerDisk(r, directory, agentId, rel), host), `${toolName}:shared`, rec.bead, ctx);
      }
    }
    return;
  }

  if (bv === "done") {
    if (agentId) return; // only Master closes beads
    const respStr = stringifyResponse(data.tool_response);
    const doneErr = isErrorResponse(data.tool_response)
      || Boolean(errorFlag(data.tool_response, data))
      || /^\s*(?:error|denied)\b|\bNOT_OWNER\b/i.test(respStr);
    if (!doneErr) {
      const doneId = String(input.id ?? input.issue_id ?? "").trim();
      if (doneId) {
        checkLock(updateReview(S, doneId, (rec) => applyClose(rec, { now }), host), "done", doneId, ctx);
      }
    }
    return;
  }

  if (bv !== "msg") return;
  updateHealth(S, (h) => { h.msg_seen = (h.msg_seen || 0) + 1; }, host);
  const subj = String(input.subj ?? "");
  const body = String(input.body ?? "");
  const lm = /^\[([A-Z][A-Z_-]*)\]\s+(\S+)(?:\s+(\S+))?/.exec(subj);
  if (!lm) return;
  const [, label, id, second] = lm;
  const phaseFromBody = bodyField(body, "Phase");
  const roundNum = (second && /^\d+$/.test(second))
    ? String(parseInt(second, 10))
    : (phaseFromBody && /^\d+$/.test(phaseFromBody) ? String(parseInt(phaseFromBody, 10)) : (second || "1"));

  // BUG-4: remember when Master sent [ROUND-REVIEW] and [ROUND-CLOSE] for round <k>, in order (seq),
  // so state-bridge `write --phase complete` can warn when 6.5 was skipped or came after the close.
  if ((label === "ROUND-REVIEW" || label === "ROUND-CLOSE") && !agentId) {
    const k = String(roundNum);
    updateHealth(S, (h) => {
      h.seq = (h.seq || 0) + 1;
      h.rounds = h.rounds || {};
      const r = (h.rounds[k] = h.rounds[k] || {});
      if (label === "ROUND-REVIEW") r.review = { seq: h.seq, seats: bodyField(body, "Seats") || "", mode: bodyField(body, "Mode") || "", reason: bodyField(body, "Reason") || "", at: now };
      else r.close = { seq: h.seq, at: now };
    }, host);
  }

  if (label === "ROUND-CLOSE") {
    if (agentId) return;
    // CONTRACTS "Supervisor on pi": manual-only in this release, so a pi process never
    // launches the CC supervisor binary. The CC behaviour below is unchanged.
    if (pi) return;
    const cfg = getSupervisorConfig(host);
    if (!cfg.at.includes("round")) return;
    const key = `round-${roundNum}`;
    if (findRun(readSupervisor(S), key)) return;
    startRun({ cwd: directory, S, trigger: key, transcript: data.transcript_path, cfg, host });
    return;
  }

  const round = parseInt(bodyField(body, "Round") ?? "", 10);
  switch (label) {
    case "DONE": {
      checkLock(updateReview(S, id, (rec) => applyDone(rec, { agent_id: agentId, now }), host), "DONE", id, ctx);
      return;
    }
    case "REVIEW-PLAN": {
      if (agentId) {
        checkLock(updateReview(S, id, (rec) => { rec.ignored.push({ event: "PLAN", reason: "REVIEW-PLAN from a Peer", at: now }); }, host), "REVIEW-PLAN", id, ctx);
        return;
      }
      const { seats, dropped } = parsePlanSeats(bodyField(body, "Seats"));
      const downgrade = bodyField(body, "Downgrade-Reason");
      if (!seats) {
        checkLock(updateReview(S, id, (rec) => { rec.ignored.push({ event: "PLAN", reason: `unknown seats: ${dropped.join(" ")}`, at: now }); }, host), "REVIEW-PLAN", id, ctx);
        ctx.slp = `REVIEW-PLAN ignored for ${id}: unknown seats "${dropped.join(" ")}". Use none or a list of reviewer, verifier, code-reviewer, security-reviewer, then send it again.`;
        return;
      }
      // AUD-07 / AUD-25: compute candidate outside the lock with injected host (async piGit on pi)
      // so concurrent writes/verdicts are not starved, then verify revision under the lock.
      let res;
      const maxAttempts = pi ? 3 : 1;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const snap = readReview(S, id) || blankReview(id);
        const snapRev = snap.revision || 0;
        const cand = await computeCandidate(directory, snap, { host, now: host?.now });
        let retry = false;
        res = checkLock(updateReview(S, id, (rec) => {
          let useCand = cand;
          if ((rec.revision || 0) !== snapRev) {
            if (pi) {
              if (attempt + 1 < maxAttempts) { retry = true; return null; }
            } else {
              useCand = computeCandidate(directory, rec, { host, now: host?.now });
            }
          }
          const phaseVal = parseInt(bodyField(body, "Phase") || "", 10)
            || Number(readJson(join(S, "session.json"))?.current_phase_number)
            || 1;
          const ok = applyPlan(rec, {
            round, phase: phaseVal, bead_risk: bodyField(body, "Bead-Risk"), risk: bodyField(body, "Risk"),
            downgrade_reason: downgrade === "none" ? "" : downgrade, seats, reason: bodyField(body, "Reason"),
            candidate: useCand.candidate, manifest: useCand.manifest, manifest_source: useCand.manifest_source, facts: useCand.facts, now,
          });
          return ok ? { round: rec.round, candidate: rec.candidate } : { rejected: rec.ignored[rec.ignored.length - 1]?.reason };
        }, host), "REVIEW-PLAN", id, ctx);
        if (!retry) break;
      }
      if (res.ok && res.value?.rejected) {
        ctx.slp = `REVIEW-PLAN ignored for ${id}: ${res.value.rejected}. Send it again with a valid Round.`;
      } else if (res.ok && res.value) {
        ctx.slp = `Candidate frozen: ${id} round ${res.value.round} ${res.value.candidate}` +
          (dropped.length ? `\nREVIEW-PLAN warning: unknown seats dropped: ${dropped.join(" ")}` : "");
      }
      return;
    }
    case "APPROVE":
    case "FINDINGS": {
      // CONTRACTS C2/C4: on pi a successful msg is delivery only. Record the
      // provisional receipt (bound to the sender, the round, the digest, the
      // explicit Counts and the C3 permit) and leave promotion to the parent.
      if (pi) {
        recordSeatReceipt(data, S, id, { label, body, round, agentId, host, ctx });
        return;
      }
      const counts = parseCounts(bodyField(body, "Counts"));
      const tracking = readJson(join(S, "subagent-tracking.json"));
      // W1.2: Prefer direct initial-user-prompt transcript binding on CC to avoid pending_spawns FIFO swaps under parallel reviews.
      // Never inspect assistant/tool lines and never overwrite an existing bead/mode binding.
      let effectiveTracking = tracking;
      if (agentId && typeof data.agent_transcript_path === "string" && data.agent_transcript_path) {
        try {
          const head = readTranscript(data.agent_transcript_path, host);
          const userTexts = [];
          for (const rawLine of (head?.lines || []).slice(0, 5)) {
            if (!rawLine) continue;
            try {
              const obj = JSON.parse(rawLine);
              const roleStr = String(obj?.role ?? obj?.type ?? obj?.message?.role ?? "").toLowerCase();
              if (roleStr && roleStr !== "user") continue;
              const walk = (v) => { if (typeof v === "string") userTexts.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
              walk(obj);
            } catch {
              userTexts.push(rawLine);
            }
          }
          const snippet = userTexts.join("\n");
          const bm = /(?:^|\\n|[\r\n])(?:##\s*)?BEAD:\s*([A-Za-z0-9._-]+)/im.exec(snippet);
          const mm = /(?:^|\\n|[\r\n])(?:##\s*)?MODE:\s*([A-Za-z0-9_-]+)/im.exec(snippet);
          if (bm || mm) {
            const existingAgents = Array.isArray(tracking?.agents) ? tracking.agents.map((a) => ({ ...a })) : [];
            const idx = existingAgents.findIndex((a) => a.id === agentId);
            if (idx >= 0) {
              if (bm && !existingAgents[idx].bead) existingAgents[idx].bead = bm[1];
              if (mm && !existingAgents[idx].mode) existingAgents[idx].mode = mm[1].toLowerCase();
            } else {
              existingAgents.push({ id: agentId, role: stripAgentPrefix(agentType) || "reviewer", bead: bm?.[1] || null, mode: mm?.[1]?.toLowerCase() || "review" });
            }
            effectiveTracking = { ...(tracking || {}), agents: existingAgents };
          }
        } catch { /* fallback to stored tracking */ }
      }
      checkLock(updateReview(S, id, (rec) => applyVerdict(rec, {
        agent_id: agentId, agent_type: agentType, seat: bodyField(body, "Seat"), round,
        candidate: bodyField(body, "Candidate") || bodyField(body, "Digest") || null, verdict: label,
        p1: counts?.p1, p2: counts?.p2, p3: counts?.p3, now, tracking: effectiveTracking,
      }), host), label, id, ctx);
      return;
    }
    case "ACCEPT":
      checkLock(updateReview(S, id, (rec) => applyAccept(rec, { agent_id: agentId, round, candidate: bodyField(body, "Candidate") || bodyField(body, "Digest") || null, now }), host), "ACCEPT", id, ctx);
      return;
    case "CHANGES_REQUESTED":
      checkLock(updateReview(S, id, (rec) => applyChangesRequested(rec, { agent_id: agentId, round, now }), host), "CHANGES_REQUESTED", id, ctx);
      return;
    case "BLOCKED":
      if (!agentId) checkLock(updateReview(S, id, (rec) => applyBlock(rec, { agent_id: agentId, now }), host), "BLOCKED", id, ctx);
      return;
    default:
  }
}

/**
 * pi peer: the only review data a peer's own event may write (C1/C2, option B).
 *
 * Bead-scoped and provisional: its reserve grant, its write digest, and its
 * provisional seat receipt (`valid: false`, `promoted: false`). It never reaches
 * `seats_returned`, `status`, `decision`, plan/accept/changes/block transitions, or
 * any workflow-wide health counter (poll, msg_seen, rounds). Authority is never
 * inferred from an empty id: a caller with no peer id writes nothing, and a
 * reserve or write needs the verified peer + session + generation tuple.
 */
function handlePeerReviewState(data, S, directory, toolName, host, ctx) {
  const identity = workflowIdentityOf(data);
  const peerId = typeof identity?.peerId === "string" ? identity.peerId : "";
  if (!peerId) return;
  const bv = beadsVillageCommand(toolName);
  const input = data.tool_input || {};
  const now = iso(host);

  if (bv === "reserve") {
    const assignment = issuerAssignment(S, data);
    if (!assignment) return;
    const m = /^bead:(\S+)/.exec(String(input.reason ?? ""));
    if (!m) return;
    const requested = (Array.isArray(input.paths) ? input.paths : [input.paths]).filter((p) => typeof p === "string");
    const { paths, unverified, partial, denied } = grantedPaths(data.tool_response, requested, directory);
    const rel = (p) => normalizeGlobPath(directory, p);
    checkLock(updateReview(S, m[1], (rec) => applyReserve(rec, {
      agent_id: peerId, paths: paths.map(rel), peer_session: assignment.session, generation: assignment.generation,
      mode: input.mode, region: input.region, unverified, partial, denied: denied.map(rel), now,
    }), host), "reserve", m[1], ctx);
    return;
  }

  if (bv === "release") {
    const assignment = issuerAssignment(S, data);
    if (!assignment || isErrorResponse(data.tool_response)) return;
    const rawPaths = Array.isArray(input.paths) ? input.paths : (typeof input.paths === "string" ? [input.paths] : []);
    const normPaths = rawPaths.filter((p) => typeof p === "string" && p).map((p) => normalizeGlobPath(directory, p));
    for (const rec of readAllReviews(S)) {
      if (rec.status === "frozen" || rec.status === "reviewed" || rec.status === "accepted" || rec.done_at) continue;
      if (!(rec.reservations || []).some((r) => (r.agent_id || "") === peerId)) continue;
      checkLock(updateReview(S, rec.bead, (r) => applyRelease(r, { agent_id: peerId, paths: normPaths, now }), host), "release", rec.bead, ctx);
    }
    return;
  }

  if (CODE_TOOLS.has(toolName)) {
    const fp = input.file_path ?? input.notebook_path;
    if (typeof fp !== "string") return;
    const assignment = issuerAssignment(S, data);
    if (!assignment) return;
    const rel = toRelPath(directory, fp);
    const digests = toolName === "MultiEdit" && Array.isArray(input.edits)
      ? input.edits.map((e) => writeDigest(rel, "Edit", e || {}))
      : [writeDigest(rel, toolName, input)];
    const peerRole = stripAgentPrefix(data.agent_type) ?? stripAgentPrefix(identity?.role) ?? stripAgentPrefix(assignment?.role);
    const isWorker = peerRole === "worker";
    const isScratch = isScratchTempPath(fp, directory, rel, host);
    for (const rec of readAllReviews(S)) {
      const kind = writeAffectsBead(rec, peerId, rel);
      if (kind) {
        if (kind === "agent" && isScratch) {
          const own = (rec.reservations || []).filter((x) => x.agent_id === peerId).flatMap((x) => x.paths || []);
          if (!own.some((p) => pathMatchesReservation(rel, p))) continue;
        }
        checkLock(updateReview(S, rec.bead, (r) => {
          for (const digest of digests) {
            applyWrite(r, { agent_id: peerId, path: rel, digest, kind, now, peer: true, peer_session: assignment.session, generation: assignment.generation });
          }
          if (isWorker && kind === "agent") {
            // AP-7: a Worker wrote outside its own reservations.
            const own = (r.reservations || []).filter((x) => x.agent_id === peerId).flatMap((x) => x.paths || []);
            const covered = own.some((p) => pathMatchesReservation(rel, p));
            if (!covered) {
              r.ap = r.ap || [];
              r.ap.push("AP-7");
              r.facts = r.facts || [];
              r.facts.push({ fact: "out-of-scope-write", detail: rel, at: now });
            }
          }
        }, host), toolName, rec.bead, ctx);
      } else if (affectsSharedPeer(rec, peerId, rel)) {
        checkLock(updateReview(S, rec.bead, (r) => recordSharedPeerDisk(r, directory, peerId, rel), host), `${toolName}:shared`, rec.bead, ctx);
      }
    }
    return;
  }

  // Only a delivered seat verdict (as a provisional receipt) or Worker [DONE] timestamp. C2 peer write
  // scope: a sender whose assignment the parent did not issue (issuerAssignment null:
  // wrong child session, stale generation, unknown peer) writes nothing, no receipt
  // and no fact.
  if (bv !== "msg") return;
  const body = String(input.body ?? "");
  const lm = /^\[([A-Z][A-Z_-]*)\]\s+(\S+)/.exec(String(input.subj ?? ""));
  if (!lm) return;
  if (lm[1] === "DONE") {
    const assignment = issuerAssignment(S, data);
    if (!assignment) return;
    checkLock(updateReview(S, lm[2], (rec) => applyDone(rec, { agent_id: peerId, now }), host), "DONE", lm[2], ctx);
    return;
  }
  if (lm[1] !== "APPROVE" && lm[1] !== "FINDINGS") return;
  const assignment = issuerAssignment(S, data);
  if (!assignment) return;
  const round = parseInt(bodyField(body, "Round") ?? "", 10);
  recordSeatReceipt(data, S, lm[2], { label: lm[1], body, round, agentId: peerId, host, ctx, assignment });
}

function scanKeywords(output) {
  if (!output || typeof output !== "string") return null;
  for (const pattern of FAILURE_KEYWORDS) {
    const match = output.match(pattern);
    if (match) return match[0];
  }
  return null;
}

const EXIT_FIELDS = ["exit_code", "exitCode", "returncode", "returnCode"];

/**
 * Did the call itself say it errored? Looks only at the structured response (and the hook input),
 * never at the words in stdout: `ls` of a log that mentions ENOENT succeeded.
 * Returns a short label ("is_error", "interrupted", "exit code 2") or null.
 */
function errorFlag(resp, data) {
  if (data?.is_error === true || data?.isError === true) return "is_error";
  if (resp && typeof resp === "object" && !Array.isArray(resp)) {
    if (resp.is_error === true || resp.isError === true) return "is_error";
    if (resp.interrupted === true) return "interrupted";
    for (const k of EXIT_FIELDS) {
      const n = resp[k];
      if (typeof n === "number" && Number.isFinite(n) && n !== 0) return `exit code ${n}`;
    }
  }
  return null;
}

/**
 * B2: a Bash call counts as failed when its response says so (is_error, interrupted, non-zero exit
 * field). Output text is scanned for failure keywords only for such a response, to name the cause.
 * A bare string tool_response is Claude Code's form for an errored call (a successful Bash call is an
 * object {stdout, stderr, interrupted, ...}), so a string is scanned as before.
 */
function detectFailure(resp, data, text) {
  const flag = errorFlag(resp, data);
  if (typeof resp === "string") return scanKeywords(text) ?? flag;
  return flag ? (scanKeywords(text) ?? flag) : null;
}

/**
 * Flatten PostToolUse `tool_response` to text. It is a string for failed calls and
 * most MCP tools, but an object for built-ins (Bash: {stdout, stderr, interrupted, ...}).
 */
function stringifyResponse(resp) {
  if (resp == null) return "";
  if (typeof resp === "string") return resp;
  try {
    if (typeof resp.stdout === "string" || typeof resp.stderr === "string") {
      return [resp.stdout, resp.stderr].filter((x) => typeof x === "string" && x).join("\n");
    }
    return JSON.stringify(resp) ?? "";
  } catch { return ""; }
}

function extractFilePath(data) {
  // Write/Edit/MultiEdit pass file_path; NotebookEdit passes notebook_path
  return data.tool_input?.file_path ?? data.tool_input?.notebook_path ?? null;
}

// --- Main ---

/**
 * @param {object|null} input — parsed PostToolUse payload, null when unparseable
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {Promise<object>} the PostToolUse hook output object (the shell prints it)
 */
export async function handle(input, host) {
  // The SLP context of THIS call (candidate hash, AP warning, seat receipt). It is a
  // local, never module state: one pi process serves every event, so module state
  // would leak one call's warning into the next.
  const ctx = { slp: null };
  /** This call's hook output: its own context first, then the SLP context. */
  const out = (additional) => buildHookOutput(HOOK_EVENT, [additional, ctx.slp].filter(Boolean).join("\n") || null);

  const data = input;
  if (!data || typeof data !== "object") return out(null);

  // C1: one selector. CC keeps its own session dir; on pi a bound peer belongs to its
  // root's workflow, and an unbound caller records nothing at all.
  let directory;
  let stateDir;
  let peerEvent = false;
  if (host?.kind === "pi") {
    const selection = workflowSelection(data, host);
    if (!selection.ok || !selection.stateDir || !selection.dir) return out(null);
    directory = selection.dir;
    stateDir = selection.stateDir;
    peerEvent = !selection.isRoot;
  } else {
    directory = data.cwd || host.projectDir;
    stateDir = trackingStateDir(data, host);
  }
  if (!stateDir) return out(null);

  const sessionFile = join(stateDir, "session.json");
  const trackingFile = join(stateDir, "tool-tracking.json");

  // Only active sessions need monitoring
  const session = readJson(sessionFile);
  if (!session || !session.active) return out(null);

  const maxChars = maxOutputChars(host);
  const toolName = data.tool_name ?? "";
  const toolOutput = stringifyResponse(data.tool_response);
  let toolResult = toolOutput;

  // Clip oversized output to reduce analysis surface
  let clipped = false;
  if (toolResult.length > maxChars) {
    toolResult = toolResult.substring(0, maxChars) + "\n[TRUNCATED — output exceeded " + maxChars + " chars]";
    clipped = true;
  }

  // C1/C2: only the root writes the workflow's own state. A pi peer's event records
  // only the bead-scoped review data it produced itself — its reserve grant, its
  // write digest and its provisional seat receipt — and never session.json,
  // tool-tracking.json, project memory, the priority/working-memory files or the
  // Supervisor launch. A peer also gets no failure or clipping notice: that warning
  // speaks for the root's session counters.
  if (peerEvent) {
    if (session.mode === "mr.beads") {
      // review-p16 r4/r5: the workflow lease is held from the issuerAssignment lookup through the receipt/fact write,
      // so a correction (generation bump) cannot land between the check and the write. No lease, no write.
      try { withLeaseSync(stateDir, () => handlePeerReviewState(data, stateDir, directory, toolName, host, ctx), { pid: host?.pid }); } catch { /* best effort */ }
    }
    return out(null);
  }

  // Load or create tracking state
  const tracking = readJson(trackingFile) || {
    files_modified: [],
    failures: [],
    last_tool: null,
    tool_count: 0,
  };

  tracking.tool_count = (tracking.tool_count || 0) + 1;
  tracking.last_tool = toolName;
  tracking.last_tool_at = iso(host);

  // Track file modifications from Write/Edit tools + W1.3 AP-3 / AP-5 deterministic detectors
  if (CODE_TOOLS.has(toolName)) {
    const filePath = extractFilePath(data);
    if (filePath && !tracking.files_modified.includes(filePath)) {
      tracking.files_modified.push(filePath);
    }
    if (session.mode === "mr.beads" && filePath) {
      const rel = toRelPath(directory, filePath);
      const isOmbOwn = /^\.oh-my-beads(?:\/|$)/.test(rel);
      // AP-3: plain main-thread Master edited/wrote source code outside .oh-my-beads/
      if (!data.agent_id && !data.agent_type && (toolName === "Edit" || toolName === "MultiEdit" || toolName === "NotebookEdit" || !isOmbOwn)) {
        updateHealth(stateDir, (h) => {
          h.ap = h.ap || [];
          if (!h.ap.includes("AP-3")) h.ap.push("AP-3");
        }, host);
      }
      // AP-5: deterministic test-weakening detector (.skip/xit/xtest or removed assertions in test files)
      const isTestFile = /\.(?:test|spec)\.[^/\\]+$/.test(rel) || /(?:^|\/)(?:tests?|__tests__)\//.test(rel);
      if (isTestFile) {
        const skipRe = /\b(?:test|it|describe)\.skip\s*\(|\bx(?:it|test|describe)\s*\(|@pytest\.mark\.skip\b|\bt\.Skip\s*\(/;
        const assertRe = /\b(?:assert(?:\.[a-zA-Z]+)?|expect)\s*\(/g;
        const pairs = toolName === "MultiEdit" && Array.isArray(data.tool_input?.edits)
          ? data.tool_input.edits.map((e) => [String(e?.old_string || ""), String(e?.new_string || "")])
          : [[String(data.tool_input?.old_string || ""), String(data.tool_input?.new_string ?? data.tool_input?.content ?? "")]];
        let ap5Hit = false;
        for (const [oldS, newS] of pairs) {
          if (skipRe.test(newS) && !skipRe.test(oldS)) { ap5Hit = true; break; }
          if (oldS) {
            const oldAsserts = (oldS.match(assertRe) || []).length;
            const newAsserts = (newS.match(assertRe) || []).length;
            if (oldAsserts > 0 && newAsserts < oldAsserts && newAsserts === 0) { ap5Hit = true; break; }
          }
        }
        if (ap5Hit) {
          updateHealth(stateDir, (h) => {
            h.ap = h.ap || [];
            if (!h.ap.includes("AP-5")) h.ap.push("AP-5");
          }, host);
        }
      }
    }
  }

  // W3.2: bind Worker's claimed bead into subagent-tracking.json on reserve(reason="bead:<id>") for accurate PreCompact recovery
  if (beadsVillageCommand(toolName) === "reserve" && data.agent_id) {
    const rsn = String(data.tool_input?.reason ?? "");
    const bm = /^bead:([A-Za-z0-9._-]+)/i.exec(rsn.trim());
    if (bm) {
      try {
        withLock(join(stateDir, "subagent-tracking.lock"), () => {
          const tf = join(stateDir, "subagent-tracking.json");
          const tr = readJson(tf);
          if (tr && Array.isArray(tr.agents)) {
            const ag = tr.agents.find((a) => a.id === data.agent_id);
            if (ag) {
              ag.bead = bm[1];
              writeJsonAtomic(tf, tr, host);
            }
          }
        }, { now: host?.now, tries: 15, waitMs: 10 });
      } catch { /* best effort */ }
    }
  }

  // Mr.Beads review state (hook-owned files under the session dir); never blocks the tool.
  if (session.mode === "mr.beads") {
    try {
      if (host?.kind === "pi") {
        await withLeaseAsync(stateDir, () => handleReviewState(data, stateDir, directory, toolName, host, ctx), { pid: host?.pid });
      } else {
        await handleReviewState(data, stateDir, directory, toolName, host, ctx);
      }
    } catch { /* best effort */ }
  }

  // Detect failures in Bash output
  const telCfg = loadConfig(host);
  let failureDetected = null;
  if (toolName === BASH_TOOL) {
    failureDetected = detectFailure(data.tool_response, data, toolResult);
    if (failureDetected) {
      const rawSnippet = toolResult.substring(0, 500);
      const failure = {
        tool: toolName,
        error: failureDetected,
        timestamp: iso(host),
        snippet: telCfg.telemetry.captureContent ? rawSnippet : redactString(rawSnippet),
      };
      tracking.failures = tracking.failures || [];
      tracking.failures.push(failure);

      // Update session failure counter under lock (W2.1: prevent concurrent RMW clobber)
      session.failure_count = (session.failure_count || 0) + 1;
      session.last_failure = failure;
      session.last_checked_at = iso(host);
      try {
        mkdirSync(stateDir, { recursive: true });
        withLock(join(stateDir, "session.lock"), () => {
          const fresh = readJson(sessionFile) || session;
          fresh.failure_count = (fresh.failure_count || 0) + 1;
          fresh.last_failure = failure;
          fresh.last_checked_at = iso(host);
          writeJsonAtomic(sessionFile, fresh, host);
          session.failure_count = fresh.failure_count;
        }, { now: host?.now, tries: 15, waitMs: 10 });
      } catch { /* best effort */ }
    }
  }

  // Persist tracking state under lock (W2.1: prevent parallel Worker lost updates)
  try {
    mkdirSync(stateDir, { recursive: true });
    withLock(join(stateDir, "tool-tracking.lock"), () => {
      const fresh = readJson(trackingFile) || { files_modified: [], failures: [], last_tool: null, tool_count: 0 };
      fresh.tool_count = (fresh.tool_count || 0) + 1;
      fresh.last_tool = toolName;
      fresh.last_tool_at = tracking.last_tool_at;
      if (CODE_TOOLS.has(toolName)) {
        const fp = extractFilePath(data);
        fresh.files_modified = Array.isArray(fresh.files_modified) ? fresh.files_modified : [];
        if (fp && !fresh.files_modified.includes(fp)) fresh.files_modified.push(fp);
      }
      if (failureDetected && Array.isArray(tracking.failures) && tracking.failures.length) {
        fresh.failures = Array.isArray(fresh.failures) ? fresh.failures : [];
        fresh.failures.push(tracking.failures[tracking.failures.length - 1]);
      }
      writeJsonAtomic(trackingFile, fresh, host);
    }, { now: host?.now, tries: 15, waitMs: 10 });
  } catch { /* best effort */ }

  // Optional OTel GenAI tool-execution telemetry (opt-in only)
  if (isTelemetryEnabled(telCfg, host)) {
    appendTelemetry(stateDir, {
      "trace_id": data?.session_id || null,
      "gen_ai.operation.name": "execute_tool",
      "hook.name": "post-tool-verifier",
      "tool.name": data?.tool_name || toolName,
      "agent.id": data?.agent_id || null,
      "agent.role": stripAgentPrefix(data?.agent_type) || "master",
      "error.type": failureDetected || null,
    }, host, { captureContent: telCfg.telemetry.captureContent === true });
  }

  // --- Project Memory: hot path tracking + command learning ---
  // Throttled and locked: extract locally first, then load->mutate->save atomically under lock.
  try {
    const hotPaths = [];
    const learnedCmds = [];

    // Track hot paths for file-access tools (Read/Edit/Write/MultiEdit)
    if (HOT_PATH_TOOLS.has(toolName)) {
      const filePath = extractFilePath(data);
      if (filePath) hotPaths.push({ path: filePath, source: "file" });
    }

    // Track hot paths from Bash tool commands (extract file paths from command string)
    if (toolName === BASH_TOOL) {
      const bashCmd = unwrapFence(data.tool_input?.command ?? ""); // lane F: PostToolUse sees the fence form
      if (bashCmd) {
        const filePathPattern = /(?:^|\s)((?:\.\/|\.\.\/|\/)?(?:[\w./-]+\/)*[\w.-]+\.(?:ts|js|mjs|cjs|py|go|rs|md|json|yaml|yml|tsx|jsx|css|scss|html|vue|svelte|rb|java|kt|swift|c|cpp|h|hpp))\b/g;
        let match;
        while ((match = filePathPattern.exec(bashCmd)) !== null) {
          const fp = match[1];
          if (fp.includes("node_modules") || fp.startsWith("/tmp") || fp.startsWith("/dev/") || fp.startsWith("/proc/") || fp.startsWith("/sys/")) continue;
          hotPaths.push({ path: fp, source: "bash-access" });
        }
      }
    }

    // Learn build/test commands from Bash output
    if (toolName === BASH_TOOL && toolResult) {
      const bashInput = unwrapFence(data.tool_input?.command ?? "");
      if (bashInput && !failureDetected) {
        const cmdLearners = [
          { pattern: /\b(?:npm\s+test|yarn\s+test|pnpm\s+test|jest|vitest|pytest|cargo\s+test|go\s+test|mocha)\b/i, field: "test" },
          { pattern: /\b(?:npm\s+run\s+build|yarn\s+build|pnpm\s+build|cargo\s+build|go\s+build|tsc)\b/i, field: "build" },
          { pattern: /\b(?:npm\s+run\s+lint|yarn\s+lint|pnpm\s+lint|eslint|cargo\s+clippy|golangci-lint)\b/i, field: "lint" },
        ];
        for (const { pattern, field } of cmdLearners) {
          if (pattern.test(bashInput)) {
            learnedCmds.push({ field, cmd: bashInput.trim() });
          }
        }
      }
    }

    const memoryDirty = hotPaths.length > 0 || learnedCmds.length > 0;
    const shouldSave = memoryDirty && (
      toolName === BASH_TOOL ||
      tracking.tool_count <= 3 ||
      tracking.tool_count % 10 === 0
    );
    if (shouldSave) {
      const projectStateRoot = getProjectStateRoot(directory, host);
      withLock(join(projectStateRoot, "project-memory.lock"), () => {
        const memory = loadMemory(projectStateRoot);
        let changed = false;
        for (const hp of hotPaths) {
          addHotPath(memory, hp.path, hp.source);
          changed = true;
        }
        if (learnedCmds.length > 0) {
          if (!memory.build) memory.build = { test: "", build: "", lint: "", dev: "", scripts: {} };
          for (const { field, cmd } of learnedCmds) {
            if (!memory.build[field]) {
              memory.build[field] = cmd;
              changed = true;
            }
          }
        }
        if (changed) saveMemory(projectStateRoot, memory, host);
      }, { now: host?.now, tries: 10, waitMs: 10 });
    }
  } catch { /* best effort — don't block tool use */ }

  // --- <remember> and <skill-feedback> tag processing ---
  // Restricted to Bash tool_response here (avoids Read/Grep self-pollution); assistant prose is handled in Stop/SubagentStop.
  if (toolName === BASH_TOOL) {
    processMemoryAndFeedbackTags(toolOutput, directory, host);
  }
  // Failure messages are warnings — suppressed at quiet level 2
  const quiet = getQuietLevel(host);
  if (failureDetected) {
    if (quiet < 2) {
      return out(
        `[oh-my-beads] Tool failure detected: ${failureDetected}\n` +
        `Phase: ${session.current_phase || session.phase || "unknown"}\n` +
        `Total failures this session: ${session.failure_count}\n` +
        `Review the error and fix before proceeding.`
      );
    }
    return out(null);
  }

  // No issues — pass through (with clipping annotation if needed)
  // Clipping messages are informational — suppressed at quiet level 1+
  if (clipped) {
    if (quiet < 1) {
      return out(`[oh-my-beads] Output clipped from ${(toolOutput).length} to ${maxChars} chars.`);
    }
    return out(null);
  }
  return out(null);
}

/**
 * Extract `<remember priority>`, `<remember>`, and `<skill-feedback>` tags from
 * assistant prose (Stop/SubagentStop) or Bash output (PostToolUse), persisting them
 * into priority-context.md, working-memory.md, and skill-feedback.json.
 */
export function processMemoryAndFeedbackTags(rawText, directory, host) {
  if (typeof rawText !== "string" || (!rawText.includes("<remember") && !rawText.includes("<skill-feedback"))) return;
  try {
    const priorityMatch = rawText.match(/<remember\s+priority>([\s\S]*?)<\/remember>/);
    if (priorityMatch) {
      const newContent = priorityMatch[1].trim();
      if (newContent.length > 0) {
        const artifactsDir = join(directory, ".oh-my-beads");
        mkdirSync(artifactsDir, { recursive: true });
        const pcPath = join(artifactsDir, "priority-context.md");
        const existing = isRegularFile(pcPath) ? readFileSync(pcPath, "utf8").trim() : "";
        const existingEntries = existing ? existing.split("\n").filter((l) => l.trim()) : [];
        const isDuplicate = existingEntries.some((entry) => entry.replace(/^\[[^\]]*\]\s*/, "") === newContent);
        if (!isDuplicate) {
          const ts = new Date(host.now()).toISOString().substring(0, 16);
          const entries = [...existingEntries, `[${ts}] ${newContent}`];
          while (entries.join("\n").length > 500 && entries.length > 1) entries.shift();
          let final = entries.join("\n");
          if (final.length > 500) final = final.substring(0, 500);
          writeFileSync(pcPath, final);
        }
      }
    }
    const workingMatches = rawText.matchAll(/<remember>(?![\s]*priority)([\s\S]*?)<\/remember>/g);
    for (const match of workingMatches) {
      const content = match[1].trim();
      if (content.length > 0) {
        const historyDir = join(directory, ".oh-my-beads", "history");
        mkdirSync(historyDir, { recursive: true });
        const wmPath = join(historyDir, "working-memory.md");
        const entry = `\n---\n**${iso(host)}**\n${content}\n`;
        try {
          const existing = isRegularFile(wmPath) ? readFileSync(wmPath, "utf8") : "";
          writeFileSync(wmPath, existing + entry);
        } catch { /* best effort */ }
      }
    }
  } catch { /* best effort */ }

  try {
    const feedbackMatches = rawText.matchAll(/<skill-feedback\s+name="([^"]+)"\s+useful="false">([\s\S]*?)<\/skill-feedback>/g);
    for (const match of feedbackMatches) {
      const slug = match[1].trim();
      const reason = match[2].trim();
      if (slug.length > 0) {
        const projectStateRoot = getProjectStateRoot(directory, host);
        const feedbackPath = join(projectStateRoot, "skill-feedback.json");
        const feedback = readJson(feedbackPath) || {};
        if (!feedback[slug]) feedback[slug] = { negativeCount: 0, lastNegative: null, reason: "" };
        feedback[slug].negativeCount = (feedback[slug].negativeCount || 0) + 1;
        feedback[slug].lastNegative = iso(host);
        feedback[slug].reason = reason || feedback[slug].reason;
        writeJsonAtomic(feedbackPath, feedback, host);
      }
    }
  } catch { /* best effort */ }
}
