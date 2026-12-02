#!/usr/bin/env node

/**
 * oh-my-beads review state: one file per bead, `<S>/reviews/<id>.json` (spec W3, W4).
 *
 * Pure transition functions (applyReserve, applyWrite, applyPlan, applyVerdict,
 * applyAccept, applyChangesRequested, applyBlock) mutate a bead record in memory.
 * updateReview() wraps read-modify-write in a `mkdir` lock and writes atomically.
 * evaluateDoneGate() is the read side used by pre-tool-enforcer.mjs (spec 4.3).
 *
 * Hooks own these files. A failure here must never strand a session: callers
 * allow and continue when updateReview() reports { ok: false }.
 */

import { createHash } from "crypto";
import { execFileSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync } from "fs";
import { join, relative, resolve, isAbsolute, sep } from "path";
import { readJson, writeJsonAtomic } from "./helpers.mjs";
import { readOnlySet } from "./readonly-set.mjs";

export const STATUS = Object.freeze(["open", "frozen", "reviewed", "accepted", "changes_requested", "rewriting", "blocked"]);
export const CANDIDATE_RE = /^sha256:[0-9a-f]{64}$/;

const LOCK_TRIES = 5;
const LOCK_WAIT_MS = 20;
const LOCK_STALE_MS = 5000;

/**
 * Why the lock, the candidate budget and the git subprocess never read the ambient
 * clock (review P1-4): a caller that passes ``host`` (pi) gets the injected clock and
 * an explicitly bounded subprocess; without a host the CC code path is byte-identical.
 */
function clockOf(options) {
  if (typeof options?.now === "function") return options.now;
  // The host owns the clock (R2-P2-2): a pi caller passes `host` and the budget
  // must be measured by that clock, not by the ambient one.
  if (typeof options?.host?.now === "function") return options.host.now;
  return Date.now;
}
const HASH_MAX_MS = 2000;
const HASH_MAX_FILES = 200;

export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

// --- Paths ---

export function reviewsDir(S) { return join(S, "reviews"); }

function safeId(id) { return String(id).replace(/[^A-Za-z0-9._-]/g, "_"); }

export function reviewPath(S, id) { return join(reviewsDir(S), `${safeId(id)}.json`); }

export function readReview(S, id) { return readJson(reviewPath(S, id)); }

/** All bead records of the session (for facts and totals). */
export function readAllReviews(S) {
  const dir = reviewsDir(S);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const rec = readJson(join(dir, f));
    if (rec && rec.bead) out.push(rec);
  }
  return out;
}

export function blankReview(id) {
  return {
    version: 1, bead: id,
    bead_risk: null, risk: null, seats: [], plan_reason: "", downgrade_reason: "",
    reservations: [], writes: [],
    round: 1, status: "open",
    candidate: null, frozen_at: null,
    seats_returned: {},
    decision: null, decision_round: null, decision_candidate: null, decided_at: null,
    review_voided: false, void: null,
    ignored: [], ap: [], facts: [],
  };
}

// --- Lock (mkdir) ---

export function sleepMs(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* best effort */ }
}

/**
 * Run fn while holding a mkdir lock. 5 tries 20 ms apart; a lock older than 5 s is
 * stale and taken over. Returns { ok: true, value } or { ok: false }.
 */
export function withLock(lockDir, fn, opts = {}) {
  const tries = opts.tries ?? LOCK_TRIES;
  const waitMs = opts.waitMs ?? LOCK_WAIT_MS;
  const staleMs = opts.staleMs ?? LOCK_STALE_MS;
  const now = clockOf(opts);
  let held = false;
  for (let i = 0; i < tries && !held; i++) {
    try {
      mkdirSync(join(lockDir, ".."), { recursive: true });
      mkdirSync(lockDir);
      held = true;
    } catch (err) {
      if (err.code !== "EEXIST") return { ok: false };
      try {
        if (now() - statSync(lockDir).mtimeMs > staleMs) {
          rmdirSync(lockDir);
          continue; // take over without waiting
        }
      } catch { /* lock vanished: retry */ }
      sleepMs(waitMs);
    }
  }
  if (!held) return { ok: false };
  try {
    return { ok: true, value: fn() };
  } finally {
    try { rmdirSync(lockDir); } catch { /* already gone */ }
  }
}

/** Read-modify-write one bead file under its lock. fn(rec) mutates rec and may return a value. */
export function updateReview(S, id, fn, host) {
  const path = reviewPath(S, id);
  return withLock(`${reviewsDir(S)}/${safeId(id)}.lock`, () => {
    const rec = readJson(path) || blankReview(id);
    const value = fn(rec);
    writeJsonAtomic(path, rec, host);
    return value;
  }, { now: host?.now });
}

// --- hook-health.json (msg_seen, facts) ---

export function healthPath(S) { return join(S, "hook-health.json"); }

export function readHealth(S) {
  return readJson(healthPath(S)) || { msg_seen: 0 };
}

export function updateHealth(S, fn, host) {
  return withLock(`${S}/hook-health.lock`, () => {
    const h = readJson(healthPath(S)) || { msg_seen: 0 };
    const value = fn(h);
    writeJsonAtomic(healthPath(S), h, host);
    return value;
  }, { now: host?.now });
}

// --- Candidate hash (W3) ---

export function toRelPath(cwd, p) {
  const abs = isAbsolute(p) ? p : resolve(cwd, p);
  const rel = relative(cwd, abs);
  return rel.split(sep).join("/");
}

/** Per-write digest used in the edit log (W3). `rel` is the cwd-relative path. */
export function writeDigest(rel, tool, input) {
  if (tool === "Write") return sha256Hex(`${rel}\0${input.content ?? ""}`);
  return sha256Hex(`${rel}\0${input.old_string ?? ""}\0${input.new_string ?? ""}`);
}

const GLOB_RE = /[*?[\]{}]/;

function agentIds(rec) {
  return new Set((rec.reservations || []).map((r) => r.agent_id).filter(Boolean));
}

// PR-05: build output and tool caches inside a reserved directory must not move the candidate.
// #12/#13: in a git work tree the files come from `git ls-files -co --exclude-standard` (what git tracks or
// would track, so `.gitignore` decides and a real `src/build/` counts). The static list below is the fallback
// when cwd is not a git work tree, git is missing or fails, or cwd itself is ignored.
const HASH_SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", "dist", "build", ".pytest_cache", ".mypy_cache", ".next", "coverage"]);
const HASH_SKIP_FILE_RE = /\.pyc$/;
// Kept even in git mode: vendored and VCS directories are never part of a candidate, and an untracked
// `node_modules` without a .gitignore would otherwise overrun the file cap.
const GIT_SKIP_DIRS = new Set([".git", "node_modules", "__pycache__"]);

function walk(abs, out, budget) {
  let entries;
  try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (budget.over) return;
    const p = join(abs, e.name);
    if (e.isDirectory()) { if (!HASH_SKIP_DIRS.has(e.name)) walk(p, out, budget); continue; }
    if (!e.isFile() || HASH_SKIP_FILE_RE.test(e.name)) continue;
    if (out.length >= HASH_MAX_FILES || budget.now() > budget.deadline) { budget.over = true; return; }
    out.push(p);
  }
}

// The CC per-call cap, unchanged: every legacy hash keeps its exact timeout.
const GIT_CALL_TIMEOUT_MS = 1500;

/** What one CC git call may spend: the 1.5 s cap, never more than the remaining budget. */
function ccGitTimeout(budget) {
  return Math.max(50, Math.min(GIT_CALL_TIMEOUT_MS, budget.deadline - budget.now()));
}

/**
 * Record one git call. Both hosts record the same shape, so a CC/pi comparison is
 * a real comparison (R2-P2-2): which command, how much of the request budget was
 * left when it started, what it returned, and whether it hit the timeout.
 */
function recordGit(budget, args, r, startedWithMs) {
  const timedOut = r?.error?.code === "ETIMEDOUT" || r?.signal === "SIGTERM";
  budget.evidence.push({
    git: args.join(" "), status: r?.status ?? null, signal: r?.signal ?? null,
    timedOut, remainingMs: Math.max(0, startedWithMs), timeoutMs: r?.timeoutMs ?? null,
    error: r?.error ? String(r.error.code || r.error.message) : null,
  });
  return timedOut;
}

// CC: unchanged args, stdio and inherited process env, so every legacy hash stays identical.
function ccGit(cwd, args, budget) {
  const timeout = ccGitTimeout(budget);
  const startedWithMs = budget.deadline - budget.now();
  try {
    const stdout = execFileSync("git", ["-C", cwd, ...args], {
      stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
      timeout,
    });
    recordGit(budget, args, { status: 0, timeoutMs: timeout }, startedWithMs);
    return stdout;
  } catch (err) {
    // execFileSync throws with `signal: SIGTERM` + `code: ETIMEDOUT` on a timeout.
    recordGit(budget, args, { status: err?.status ?? null, signal: err?.signal ?? null, error: err, timeoutMs: timeout }, startedWithMs);
    throw err;
  }
}

/**
 * Pi must never replace interrupted Git enumeration with a wider filesystem walk.
 */
const GIT_MAX_OUTPUT = 32 * 1024 * 1024;

async function piGit(cwd, args, budget) {
  const remaining = budget.deadline - budget.now();
  let r;
  if (!piBudgetSpent(budget)) {
    try {
      r = await budget.host.exec("git", ["-C", cwd, ...args], {
        cwd, env: { ...budget.host.env, LC_ALL: "C" }, deadline: budget.deadline,
        signal: budget.signal, maxBuffer: GIT_MAX_OUTPUT,
      });
    } catch (error) { r = { error }; }
  }
  const timedOut = Boolean(r?.timedOut || budget.now() >= budget.deadline);
  const aborted = Boolean(r?.aborted || budget.signal?.aborted);
  const error = r?.error || r?.inputError;
  const capped = r?.stdoutTruncated || r?.stderrTruncated;
  budget.evidence.push({
    git: args.join(" "), status: r?.code ?? null, signal: r?.signal ?? null,
    timedOut, aborted, remainingMs: Math.max(0, remaining), timeoutMs: Math.max(0, remaining),
    error: error ? String(error.code || error.message) : capped ? "ENOBUFS" : null,
  });
  if (!r || error || r.signal || timedOut || aborted || capped) return null;
  return r;
}

function piBudgetSpent(budget) {
  return budget.signal?.aborted || budget.now() >= budget.deadline;
}

async function listPiFiles(abs, out, budget, cwd) {
  if (budget.git === undefined) {
    const probe = await piGit(cwd, ["rev-parse", "--is-inside-work-tree"], budget);
    if (probe?.code === 128 && probe.stderr?.startsWith("fatal: not a git repository")) budget.git = false;
    else if (probe?.code === 0 && probe.stdout?.trim() === "false") budget.git = false;
    else if (probe?.code === 0 && probe.stdout?.trim() === "true") {
      const ignore = await piGit(cwd, ["check-ignore", "-q", "--", "."], budget);
      if (ignore?.code === 0 || ignore?.code === 1) budget.git = ignore.code === 1;
    }
  }
  if (budget.git === false) { walk(abs, out, budget); return; }
  if (budget.git !== true) { budget.over = budget.gitIncomplete = true; return; }
  const result = await piGit(cwd, ["--literal-pathspecs", "ls-files", "-co", "--exclude-standard", "-z", "--", relative(cwd, abs) || "."], budget);
  if (result?.code !== 0 || (result.stdout && !result.stdout.endsWith("\0"))) {
    budget.over = budget.gitIncomplete = true;
    return;
  }
  appendGitFiles((result.stdout ?? "").split("\0").filter(Boolean), cwd, out, budget);
}

/** True once per computeCandidate when cwd is inside a git work tree and is not itself ignored. */
function gitUsable(cwd, budget) {
  if (budget.git === undefined) {
    try {
      budget.git = ccGit(cwd, ["rev-parse", "--is-inside-work-tree"], budget).trim() === "true";
      if (budget.git) { try { ccGit(cwd, ["check-ignore", "-q", "--", "."], budget); budget.git = false; } catch { /* exit 1: not ignored */ } }
    } catch { budget.git = false; }
  }
  return budget.git;
}

/** Files of a reserved directory (absolute paths). Throws nothing; falls back to the static walk. */
function listFiles(abs, out, budget, cwd) {
  if (cwd && gitUsable(cwd, budget)) {
    try {
      const rel = relative(cwd, abs) || ".";
      const names = ccGit(cwd, ["--literal-pathspecs", "ls-files", "-co", "--exclude-standard", "-z", "--", rel], budget).split("\0").filter(Boolean);
      appendGitFiles(names, cwd, out, budget);
      return;
    } catch { /* git failed or timed out: use the static list */ }
  }
  walk(abs, out, budget);
}

function appendGitFiles(names, cwd, out, budget) {
  for (const n of names) {
    if (budget.over) return;
    if (n.split("/").some((seg) => GIT_SKIP_DIRS.has(seg))) continue;
    const p = resolve(cwd, n);
    if (n.endsWith("/")) { walk(p, out, budget); continue; } // Git lists nested repositories as directories.
    if (out.length >= HASH_MAX_FILES || budget.now() > budget.deadline) { budget.over = true; return; }
    out.push(p);
  }
}

function fileHash(abs) {
  try { return sha256Hex(readFileSync(abs)); } catch { return "MISSING"; }
}

/**
 * Candidate for a bead record (W3). Only granted paths enter the manifest.
 * Returns { candidate, facts, manifest, git } (a Promise when given a pi host).
 * A pi caller may supply an absolute deadline and AbortSignal. The candidate
 * is "unhashed" when hashing or enumeration cannot finish within that budget.
 */
export function computeCandidate(cwd, rec, opts = {}) {
  const now = clockOf(opts);
  const pi = opts.host?.kind === "pi";
  const deadline = pi && opts.deadline != null ? opts.deadline : now() + (opts.maxMs ?? HASH_MAX_MS);
  const budget = { deadline, over: false, now, host: pi ? opts.host : null, signal: opts.signal, evidence: [] };
  const steps = hashCandidate(cwd, rec, budget);
  if (pi) return hashPiCandidate(cwd, steps, budget);
  let step = steps.next();
  while (!step.done) {
    const files = [];
    listFiles(step.value, files, budget, cwd);
    step = steps.next(files);
  }
  return step.value;
}

async function hashPiCandidate(cwd, steps, budget) {
  let step = steps.next();
  while (!step.done) {
    const files = [];
    await listPiFiles(step.value, files, budget, cwd);
    step = steps.next(files);
  }
  return step.value;
}

function* hashCandidate(cwd, rec, budget) {
  const spent = () => budget.host ? piBudgetSpent(budget) : budget.now() > budget.deadline;
  const facts = [];
  const ids = agentIds(rec);
  const lines = [];
  const manifest = {}; // rel -> file hash (exclusive paths), for naming what changed
  const seen = new Map(); // rel -> mode (exclusive wins)
  for (const r of rec.reservations || []) {
    for (const p of r.paths || []) {
      if (typeof p !== "string" || !p) continue;
      if (GLOB_RE.test(p)) { facts.push("glob-reservation"); continue; }
      const rel = toRelPath(cwd, p);
      const mode = r.mode === "shared" ? "shared" : "exclusive";
      if (seen.get(rel) !== "exclusive") seen.set(rel, mode);
    }
  }
  for (const [rel, mode] of seen) {
    if (budget.over || spent()) { budget.over = true; break; }
    if (mode === "shared") {
      const digests = (rec.writes || [])
        .filter((w) => ids.has(w.agent_id) && (w.path === rel || w.path.startsWith(rel + "/")))
        .map((w) => w.digest);
      lines.push(`${rel}\0shared\0${sha256Hex(digests.join("\n"))}\n`);
      continue;
    }
    const abs = resolve(cwd, rel);
    let isDir = false;
    try { isDir = statSync(abs).isDirectory(); } catch { /* missing */ }
    if (isDir) {
      const files = yield abs;
      for (const f of files) {
        if (budget.host && (budget.over || spent())) break;
        const p = toRelPath(cwd, f);
        const h = fileHash(f); manifest[p] = h; lines.push(`${p}\0${h}\n`);
      }
    } else {
      const h = fileHash(abs); manifest[rel] = h;
      lines.push(`${rel}\0${h}\n`);
    }
  }
  if (budget.evidence.some((e) => e.timedOut)) facts.push("git-timeout");
  if (budget.host && budget.signal?.aborted) facts.push("hash-aborted");
  if (budget.host && budget.gitIncomplete) facts.push("git-incomplete");
  const result = (candidate) => ({ candidate, facts: [...new Set(facts)], manifest, git: budget.evidence });
  if (!budget.over && (!budget.host || !spent())) {
    lines.sort();
    const candidate = "sha256:" + sha256Hex(lines.join(""));
    if (!budget.host || !spent()) return result(candidate);
  }
  facts.push("hash-overrun");
  return result("unhashed");
}

// --- Transition helpers ---

const nowIso = (ev) => ev?.now || new Date().toISOString();

function addFact(rec, fact, detail, now) {
  rec.facts = rec.facts || [];
  rec.facts.push({ fact, detail: detail || "", at: now });
}

function ignore(rec, event, reason, now) {
  rec.ignored = rec.ignored || [];
  rec.ignored.push({ event, reason, at: now });
}

function addAp(rec, id) {
  rec.ap = rec.ap || [];
  rec.ap.push(id);
}

export function normSeat(s) {
  return String(s || "").trim().toLowerCase().replace(/_/g, "-").replace(/^oh-my-beads:/, "");
}

export const SEAT_NAMES = readOnlySet(["reviewer", "verifier", "code-reviewer", "security-reviewer"]);

/**
 * Parse the `Seats:` line of a [REVIEW-PLAN] (PR-04). `none` as the first token means no
 * seats (trailing text such as "(R0 skip)" is ignored). Unknown tokens are dropped and
 * listed; when any token is unknown the plan is rejected (`seats` is null, RR-05), so a typo
 * can never drop a seat or become a silent R0 skip. Parenthesised text is a comment and ignored.
 * @returns {{ seats: string[]|null, dropped: string[] }}
 */
export function parsePlanSeats(text) {
  const tokens = String(text || "").toLowerCase().replace(/\([^)]*\)/g, " ").split(/[,\s]+/).filter(Boolean);
  if (tokens.length === 0 || tokens[0] === "none") return { seats: [], dropped: [] };
  const seats = [];
  const dropped = [];
  for (const t of tokens) {
    const n = normSeat(t);
    if (SEAT_NAMES.has(n)) { if (!seats.includes(n)) seats.push(n); } else dropped.push(t);
  }
  return { seats: seats.length && !dropped.length ? seats : null, dropped };
}

/** Does a write by agentId to relPath belong to this bead? kind: "agent" | "exclusive" | null */
export function writeAffectsBead(rec, agentId, relPath) {
  if (agentId && agentIds(rec).has(agentId)) return "agent";
  for (const r of rec.reservations || []) {
    if (r.mode === "shared") continue;
    for (const p of r.paths || []) {
      if (typeof p !== "string" || GLOB_RE.test(p)) continue;
      // reservation paths are stored as given; compare as relative paths
      const rp = p.replace(/\\/g, "/").replace(/^\.\//, "");
      if (relPath === rp || relPath.startsWith(rp.replace(/\/$/, "") + "/")) return "exclusive";
    }
  }
  return null;
}

// --- Events (W4 transition table) ---

export function applyReserve(rec, ev) {
  rec.reservations = rec.reservations || [];
  const reservation = {
    agent_id: ev.agent_id || "", paths: ev.paths || [], mode: ev.mode === "shared" ? "shared" : "exclusive", region: ev.region || "",
  };
  // CONTRACTS C4: a partial grant is recorded as partial, never as the whole request.
  // The key is written only when the grant really is partial, so a CC record is unchanged.
  if (ev.partial) reservation.partial = true;
  // C2: a peer's grant carries its verified child session and generation. Written
  // only when supplied, so a CC record is unchanged.
  if (ev.peer_session) reservation.peer_session = ev.peer_session;
  if (Number.isFinite(ev.generation)) reservation.generation = ev.generation;
  rec.reservations.push(reservation);
  if (ev.unverified) addFact(rec, "unverified-grant", (ev.paths || []).join(","), nowIso(ev));
  if (ev.partial) addFact(rec, "partial-grant", (ev.denied || []).join(",") || (ev.paths || []).join(","), nowIso(ev));
  if ((ev.paths || []).some((p) => GLOB_RE.test(String(p)))) addFact(rec, "glob-reservation", "", nowIso(ev));
  return true;
}

/** WRITE already known to affect the bead (see writeAffectsBead). */
export function applyWrite(rec, ev) {
  const now = nowIso(ev);
  rec.writes = rec.writes || [];
  const written = { agent_id: ev.agent_id || "", path: ev.path, at: now, digest: ev.digest || "" };
  if (ev.peer_session) written.peer_session = ev.peer_session;
  if (Number.isFinite(ev.generation)) written.generation = ev.generation;
  rec.writes.push(written);
  const st = rec.status;
  if (st === "frozen" || st === "reviewed" || st === "accepted") {
    if (!rec.review_voided) {
      rec.review_voided = true;
      rec.void = { by: ev.agent_id || "", path: ev.path, at: now };
      addAp(rec, "AP-2");
    }
    return "voided";
  }
  // `ev.peer`: a pi peer logs its digest only. The status transition belongs to the root.
  if (st === "changes_requested" && !ev.peer && agentIds(rec).has(ev.agent_id)) {
    rec.status = "rewriting";
    return "rewriting";
  }
  // Two writers on one exclusive path (AP-2) before any freeze.
  if (ev.kind === "exclusive") addAp(rec, "AP-2");
  return "logged";
}

/** PLAN(r): valid when r == round + 1, or r == 1 and status is open. */
export function applyPlan(rec, ev) {
  const now = nowIso(ev);
  const r = ev.round;
  // Spec: r == round + 1, or r == 1 on an open bead. A fresh bead has round 1, so `open` takes only r == 1.
  const valid = Number.isInteger(r) && (rec.status === "open" ? r === 1 : r === rec.round + 1);
  if (!valid) {
    ignore(rec, "PLAN", `invalid round ${r} (current ${rec.round}, status ${rec.status})`, now);
    return false;
  }
  rec.round = r;
  rec.status = "frozen";
  rec.bead_risk = ev.bead_risk ?? null;
  rec.risk = ev.risk ?? null;
  rec.downgrade_reason = ev.downgrade_reason || "";
  rec.seats = ev.seats || [];
  rec.plan_reason = ev.reason || "";
  rec.candidate = ev.candidate;
  rec.manifest = ev.manifest || {};
  rec.frozen_at = now;
  rec.seats_returned = {};
  rec.review_voided = false;
  rec.void = null;
  rec.decision = null; rec.decision_round = null; rec.decision_candidate = null; rec.decided_at = null;
  for (const f of ev.facts || []) addFact(rec, f, "", now);
  return true;
}

export function applyVerdict(rec, ev) {
  const now = nowIso(ev);
  const seat = normSeat(ev.seat);
  const label = `VERDICT(${seat || "?"}, ${ev.round})`;
  const senderSeat = normSeat(ev.agent_type);
  // E2E-3 F2: a Phase 6.5 seat (code-reviewer, security-reviewer ...) names the bead id in its subject, but it is not in this bead's plan.
  // After ACCEPT that is a late phase-review message, not a forgery: tag it apart. A sender that is no seat, a body that names another
  // seat, the main thread, or a bead not yet accepted still goes down the forged path below.
  if (ev.agent_id && rec.status === "accepted" && SEAT_NAMES.has(senderSeat) && (seat === "" || seat === senderSeat)
      && !(rec.seats || []).includes(senderSeat) && !agentIds(rec).has(ev.agent_id)) {
    ignore(rec, label, "late-phase-seat", now);
    addFact(rec, "late-phase-seat", `sender ${ev.agent_id} seat ${senderSeat}`, now);
    return false;
  }
  if (!ev.agent_id || senderSeat !== seat || !(rec.seats || []).includes(seat) || agentIds(rec).has(ev.agent_id)) {
    ignore(rec, label, "forged-verdict", now);
    addFact(rec, "forged-verdict", `sender ${ev.agent_id || "main-thread"} seat ${seat}`, now);
    return false;
  }
  if (rec.status !== "frozen") { ignore(rec, label, `status ${rec.status} is not frozen`, now); return false; }
  if (ev.round !== rec.round) { ignore(rec, label, `stale round ${ev.round} (current ${rec.round})`, now); return false; }
  if (ev.candidate && ev.candidate !== "unreported" && ev.candidate !== rec.candidate) {
    ignore(rec, label, "candidate mismatch", now);
    return false;
  }
  rec.seats_returned[seat] = {
    round: ev.round, candidate: ev.candidate || "unreported", verdict: ev.verdict,
    p1: ev.p1 ?? 0, p2: ev.p2 ?? 0, p3: ev.p3 ?? 0, at: now,
  };
  if ((rec.seats || []).every((s) => rec.seats_returned[s])) rec.status = "reviewed";
  return true;
}

/**
 * Is a delivered verdict receipt promotable? Pure: every field of the receipt is
 * compared with the record and with the parent-issued assignment of its sender.
 * The first failure names the reason; `null` means every field binds.
 *
 * @param {object} rec — review record
 * @param {object} receipt — the receipt being built (see applyReceipt)
 * @param {object} ev — the event, including `drift` and `assignment`
 * @returns {string|null}
 */
function receiptProblem(rec, receipt, ev) {
  // CONTRACTS C3: a call whose actual input or issuer is not the recorded permit is
  // not the call that was allowed, so nothing it delivered may promote.
  if (ev.drift) return ev.drift;
  if (!receipt.verdict) return "verdict-missing";
  if (!receipt.peer) return "no-issuer";
  if (!receipt.seat || !SEAT_NAMES.has(receipt.seat)) return "unknown-seat";
  if (!(rec.seats || []).includes(receipt.seat)) return "seat-not-planned";
  if (receipt.round === null || receipt.round !== rec.round) return "stale-round";
  if (rec.status !== "frozen") return "not-frozen";
  if (!receipt.counts) return "counts-missing";          // C2: explicit, well-formed Counts
  if (!receipt.candidate) return "digest-missing";       // C2: the candidate digest
  if (receipt.candidate !== rec.candidate) return "digest-mismatch";
  if (!ev.assignment) return "unknown-peer";             // no parent-issued record of this sender
  if (normSeat(ev.assignment.role) !== receipt.seat) return "wrong-peer";
  if (receipt.generation !== receipt.expected_generation) return "wrong-generation";
  return null;
}

/**
 * Provisional seat receipt of a delivered verdict (CONTRACTS C2, C4 — pi only).
 *
 * On pi a successful server `msg` is *delivery*, not a verdict: the parent owns
 * promotion (C6). So this records what arrived and whether it binds — bead (the
 * record's own id), seat, round, candidate digest, the sender's peer, child
 * session and generation against the parent-issued assignment, the explicit
 * Counts, and the verdict — and it never writes `seats_returned`, `status` or
 * `decision`. `binds` is therefore only a statement about the delivered fields;
 * `valid` stays false until the parent has validated the matching handback, and
 * `promoted` stays false always. Delivery alone can never promote a verdict.
 *
 * The CC path is untouched: `applyVerdict` still records the verdict itself.
 *
 * @param {object} rec — review record (mutated)
 * @param {object} ev — {seat, round, candidate, verdict, counts, p1, p2, p3, peer,
 *   peer_session, generation, assignment, drift, drift_detail, now}. `assignment` is
 *   the parent-issued record of the sender ({peer, generation, session, role}) or null.
 * @returns {{binds: boolean, valid: boolean, reason: string|null, receipt: object}}
 */
export function applyReceipt(rec, ev) {
  const now = nowIso(ev);
  const seat = normSeat(ev.seat);
  const generation = Number.isFinite(ev.generation) ? ev.generation : null;
  const receipt = {
    seat, round: Number.isInteger(ev.round) ? ev.round : null, verdict: ev.verdict || null,
    candidate: ev.candidate || null, counts: ev.counts || null,
    p1: ev.p1 ?? null, p2: ev.p2 ?? null, p3: ev.p3 ?? null,
    peer: ev.peer || "", peer_session: ev.peer_session || null, generation,
    expected_peer: ev.assignment?.peer || "",
    expected_session: ev.assignment?.session || null,
    expected_generation: Number.isFinite(ev.assignment?.generation) ? ev.assignment.generation : null,
    delivery: "msg", provisional: true, promoted: false,
    valid: false, binds: false, reason: null, at: now,
  };
  receipt.reason = receiptProblem(rec, receipt, ev);
  // C2: the fields bind when every one of them matches the record and the
  // parent-issued assignment. That is still not a promotion — only the parent's
  // handback check (C6) may set `valid`.
  receipt.binds = receipt.reason === null;
  rec.receipts = rec.receipts || [];
  rec.receipts.push(receipt);
  if (!receipt.binds) {
    addFact(rec, receipt.reason, `${seat || "unknown seat"} ${receipt.peer || "no peer"}${ev.drift_detail ? ` ${ev.drift_detail}` : ""}`, now);
  }
  return { binds: receipt.binds, valid: receipt.valid, reason: receipt.reason, receipt };
}

function allSeatsClean(rec) {
  return (rec.seats || []).every((s) => rec.seats_returned?.[s] && rec.seats_returned[s].p1 === 0);
}

export function applyAccept(rec, ev) {
  const now = nowIso(ev);
  if (ev.agent_id) {
    ignore(rec, `ACCEPT(${ev.round})`, "accept from a Peer", now);
    addAp(rec, "AP-4");
    return false;
  }
  const st = rec.status;
  const roundOk = ev.round === rec.round;
  const take = () => {
    rec.decision = "ACCEPT"; rec.decision_round = ev.round;
    rec.decision_candidate = ev.candidate ?? null; rec.decided_at = now;
    rec.status = "accepted";
    return true;
  };
  if (st === "frozen") {
    if ((rec.seats || []).length === 0 && !rec.review_voided && roundOk) return take();
    ignore(rec, `ACCEPT(${ev.round})`, "no matching seat verdicts", now);
    return false;
  }
  if (st === "reviewed" || st === "accepted") {
    if (allSeatsClean(rec) && !rec.review_voided && roundOk) return take();
    ignore(rec, `ACCEPT(${ev.round})`, "seats not clean, voided or wrong round", now);
    addAp(rec, "AP-4");
    return false;
  }
  ignore(rec, `ACCEPT(${ev.round})`, `status ${st}`, now);
  return false;
}

export function applyChangesRequested(rec, ev) {
  const now = nowIso(ev);
  if (ev.agent_id) { ignore(rec, `CR(${ev.round})`, "CHANGES_REQUESTED from a Peer", now); return false; }
  const st = rec.status;
  if (st === "frozen" || st === "reviewed" || st === "accepted") {
    rec.status = "changes_requested";
    rec.decision = "CHANGES_REQUESTED"; rec.decision_round = ev.round;
    rec.decision_candidate = null; rec.decided_at = now;
    return true;
  }
  if (st === "changes_requested" || st === "rewriting") return true; // same
  ignore(rec, `CR(${ev.round})`, `status ${st}`, now);
  return false;
}

export function applyBlock(rec, ev) {
  const now = nowIso(ev);
  if (ev.agent_id) return false; // a Peer's BLOCKED has no hook effect
  rec.status = "blocked";
  rec.decision = "BLOCKED"; rec.decided_at = now;
  return true;
}

// --- Done gate (spec 4.3) ---

/**
 * @returns {{ ok: boolean, reason?: string, warn?: string, facts?: string[] }}
 * `reason` is the exact W7 text (without the "[oh-my-beads] " prefix).
 */
export function evaluateDoneGate(S, cwd, id, host, options = {}) {
  const rec = readReview(S, id);
  const cur = (r) => ` (current candidate ${r?.candidate}, round ${r?.round})`;
  if (!rec || rec.status === "open") return { ok: false, reason: `DONE-GATE: no REVIEW-PLAN for ${id}` };
  if (rec.decision !== "ACCEPT") return { ok: false, reason: `DONE-GATE: no ACCEPT for ${id}${cur(rec)}` };
  if (rec.review_voided) return { ok: false, reason: `DONE-GATE: candidate changed after review for ${id}${cur(rec)}` };
  const compare = (result) => finishDoneGate(rec, id, cur, result, host?.kind === "pi");
  if (rec.candidate === "unhashed") return compare(null);
  const result = computeCandidate(cwd, rec, { ...options, now: host?.now, host });
  return host?.kind === "pi" ? result.then(compare) : compare(result);
}

function finishDoneGate(rec, id, cur, now, pi) {
  const unverified = !now || now.candidate === "unhashed";
  const gitEvidence = now?.git ?? [];
  const evidence = pi ? { facts: now?.facts ?? [], git: gitEvidence } : {};
  if (unverified && pi) {
    return { ok: false, code: "verification-unavailable", reason: `DONE-GATE: candidate verification unavailable for ${id}${cur(rec)}`,
      ...evidence, facts: now?.facts ?? ["candidate-unhashed"] };
  }
  if (!unverified) {
    if (now.candidate !== rec.candidate) {
      // PR-05: name the paths so Master can tell a side effect (build output) from an edit.
      const was = rec.manifest || {};
      const changed = [...new Set([...Object.keys(was), ...Object.keys(now.manifest || {})])]
        .filter((p) => was[p] !== now.manifest?.[p]).sort();
      const named = changed.length ? ` [changed paths: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", ..." : ""}]` : "";
      return { ok: false, reason: `DONE-GATE: candidate changed after review for ${id}${cur(rec)}${named}`, ...evidence };
    }
  }
  const bad = (rec.seats || []).find((s) => {
    const r = rec.seats_returned?.[s];
    return !r || r.round !== rec.round || r.p1 !== 0;
  });
  if (bad) return { ok: false, reason: `DONE-GATE: seat ${bad} missing or P1>0 for ${id}`, ...evidence };
  if ((rec.seats || []).length === 0 && !String(rec.plan_reason || "").trim()) {
    return { ok: false, reason: `DONE-GATE: seat none missing or P1>0 for ${id}`, ...evidence };
  }
  if (rec.decision_candidate !== rec.candidate) {
    return { ok: false, reason: `DONE-GATE: ACCEPT bound to a different candidate for ${id}${cur(rec)}`, ...evidence };
  }
  if (unverified) {
    return { ok: true, warn: `DONE-GATE: candidate for ${id} is unhashed (hash-overrun); not verified`, facts: ["hash-overrun"], git: gitEvidence };
  }
  if (pi) return { ok: true, ...evidence };
  return gitEvidence.length ? { ok: true, git: gitEvidence } : { ok: true };
}
