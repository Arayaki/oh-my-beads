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

export const STATUS = ["open", "frozen", "reviewed", "accepted", "changes_requested", "rewriting", "blocked"];
export const CANDIDATE_RE = /^sha256:[0-9a-f]{64}$/;

const LOCK_TRIES = 5;
const LOCK_WAIT_MS = 20;
const LOCK_STALE_MS = 5000;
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
  let held = false;
  for (let i = 0; i < tries && !held; i++) {
    try {
      mkdirSync(join(lockDir, ".."), { recursive: true });
      mkdirSync(lockDir);
      held = true;
    } catch (err) {
      if (err.code !== "EEXIST") return { ok: false };
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > staleMs) {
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
export function updateReview(S, id, fn) {
  const path = reviewPath(S, id);
  return withLock(`${reviewsDir(S)}/${safeId(id)}.lock`, () => {
    const rec = readJson(path) || blankReview(id);
    const value = fn(rec);
    writeJsonAtomic(path, rec);
    return value;
  });
}

// --- hook-health.json (msg_seen, facts) ---

export function healthPath(S) { return join(S, "hook-health.json"); }

export function readHealth(S) {
  return readJson(healthPath(S)) || { msg_seen: 0 };
}

export function updateHealth(S, fn) {
  return withLock(`${S}/hook-health.lock`, () => {
    const h = readJson(healthPath(S)) || { msg_seen: 0 };
    const value = fn(h);
    writeJsonAtomic(healthPath(S), h);
    return value;
  });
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
    if (out.length >= HASH_MAX_FILES || Date.now() > budget.deadline) { budget.over = true; return; }
    out.push(p);
  }
}

const git = (cwd, args, budget) => execFileSync("git", ["-C", cwd, ...args], {
  stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
  timeout: Math.max(50, Math.min(1500, budget.deadline - Date.now())),
});

/** True once per computeCandidate when cwd is inside a git work tree and is not itself ignored. */
function gitUsable(cwd, budget) {
  if (budget.git === undefined) {
    try {
      budget.git = git(cwd, ["rev-parse", "--is-inside-work-tree"], budget).trim() === "true";
      if (budget.git) { try { git(cwd, ["check-ignore", "-q", "--", "."], budget); budget.git = false; } catch { /* exit 1: not ignored */ } }
    } catch { budget.git = false; }
  }
  return budget.git;
}

/** Files of a reserved directory (absolute paths). Throws nothing; falls back to the static walk. */
function listFiles(abs, out, budget, cwd) {
  if (cwd && gitUsable(cwd, budget)) {
    try {
      const rel = relative(cwd, abs) || ".";
      const names = git(cwd, ["--literal-pathspecs", "ls-files", "-co", "--exclude-standard", "-z", "--", rel], budget).split("\0").filter(Boolean);
      for (const n of names) {
        if (budget.over) return;
        if (n.split("/").some((seg) => GIT_SKIP_DIRS.has(seg))) continue;
        const p = resolve(cwd, n);
        if (n.endsWith("/")) { walk(p, out, budget); continue; } // a nested repository: git lists only the directory
        if (out.length >= HASH_MAX_FILES || Date.now() > budget.deadline) { budget.over = true; return; }
        out.push(p);
      }
      return;
    } catch { /* git failed or timed out: use the static list */ }
  }
  walk(abs, out, budget);
}

function fileHash(abs) {
  try { return sha256Hex(readFileSync(abs)); } catch { return "MISSING"; }
}

/**
 * Candidate for a bead record (W3). Only granted paths enter the manifest.
 * Returns { candidate, facts } where candidate is "unhashed" on overrun.
 */
export function computeCandidate(cwd, rec, opts = {}) {
  const budget = { deadline: Date.now() + (opts.maxMs ?? HASH_MAX_MS), over: false };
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
    if (budget.over || Date.now() > budget.deadline) { budget.over = true; break; }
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
      const files = [];
      listFiles(abs, files, budget, cwd);
      for (const f of files) { const h = fileHash(f); manifest[toRelPath(cwd, f)] = h; lines.push(`${toRelPath(cwd, f)}\0${h}\n`); }
    } else {
      const h = fileHash(abs); manifest[rel] = h;
      lines.push(`${rel}\0${h}\n`);
    }
  }
  if (budget.over) return { candidate: "unhashed", facts: [...new Set([...facts, "hash-overrun"])], manifest };
  lines.sort();
  return { candidate: "sha256:" + sha256Hex(lines.join("")), facts: [...new Set(facts)], manifest };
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

export const SEAT_NAMES = new Set(["reviewer", "verifier", "code-reviewer", "security-reviewer"]);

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
  rec.reservations.push({
    agent_id: ev.agent_id || "", paths: ev.paths || [], mode: ev.mode === "shared" ? "shared" : "exclusive", region: ev.region || "",
  });
  if (ev.unverified) addFact(rec, "unverified-grant", (ev.paths || []).join(","), nowIso(ev));
  if ((ev.paths || []).some((p) => GLOB_RE.test(String(p)))) addFact(rec, "glob-reservation", "", nowIso(ev));
  return true;
}

/** WRITE already known to affect the bead (see writeAffectsBead). */
export function applyWrite(rec, ev) {
  const now = nowIso(ev);
  rec.writes = rec.writes || [];
  rec.writes.push({ agent_id: ev.agent_id || "", path: ev.path, at: now, digest: ev.digest || "" });
  const st = rec.status;
  if (st === "frozen" || st === "reviewed" || st === "accepted") {
    if (!rec.review_voided) {
      rec.review_voided = true;
      rec.void = { by: ev.agent_id || "", path: ev.path, at: now };
      addAp(rec, "AP-2");
    }
    return "voided";
  }
  if (st === "changes_requested" && agentIds(rec).has(ev.agent_id)) {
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
export function evaluateDoneGate(S, cwd, id) {
  const rec = readReview(S, id);
  const cur = (r) => ` (current candidate ${r?.candidate}, round ${r?.round})`;
  if (!rec || rec.status === "open") return { ok: false, reason: `DONE-GATE: no REVIEW-PLAN for ${id}` };
  if (rec.decision !== "ACCEPT") return { ok: false, reason: `DONE-GATE: no ACCEPT for ${id}${cur(rec)}` };
  let unverified = rec.candidate === "unhashed";
  if (rec.review_voided) return { ok: false, reason: `DONE-GATE: candidate changed after review for ${id}${cur(rec)}` };
  if (!unverified) {
    const now = computeCandidate(cwd, rec);
    if (now.candidate === "unhashed") unverified = true; // overrun now: cannot compare, warn
    else if (now.candidate !== rec.candidate) {
      // PR-05: name the paths so Master can tell a side effect (build output) from an edit.
      const was = rec.manifest || {};
      const changed = [...new Set([...Object.keys(was), ...Object.keys(now.manifest || {})])]
        .filter((p) => was[p] !== now.manifest?.[p]).sort();
      const named = changed.length ? ` [changed paths: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", ..." : ""}]` : "";
      return { ok: false, reason: `DONE-GATE: candidate changed after review for ${id}${cur(rec)}${named}` };
    }
  }
  const bad = (rec.seats || []).find((s) => {
    const r = rec.seats_returned?.[s];
    return !r || r.round !== rec.round || r.p1 !== 0;
  });
  if (bad) return { ok: false, reason: `DONE-GATE: seat ${bad} missing or P1>0 for ${id}` };
  if ((rec.seats || []).length === 0 && !String(rec.plan_reason || "").trim()) {
    return { ok: false, reason: `DONE-GATE: seat none missing or P1>0 for ${id}` };
  }
  if (rec.decision_candidate !== rec.candidate) {
    return { ok: false, reason: `DONE-GATE: ACCEPT bound to a different candidate for ${id}${cur(rec)}` };
  }
  if (unverified) {
    return { ok: true, warn: `DONE-GATE: candidate for ${id} is unhashed (hash-overrun); not verified`, facts: ["hash-overrun"] };
  }
  return { ok: true };
}
