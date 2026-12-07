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
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, statSync } from "fs";
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from "path";
import { readJson, writeJsonAtomic } from "./helpers.mjs";
import { readOnlySet } from "./readonly-set.mjs";

export const STATUS = Object.freeze(["open", "frozen", "reviewed", "accepted", "changes_requested", "rewriting", "blocked", "closed"]);
export const CANDIDATE_RE = /^sha256:[0-9a-f]{64}$/;

const LOCK_TRIES = 25;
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
    candidate: null, frozen_at: null, done_at: null, manifest_source: null,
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
    rec.revision = (rec.revision || 0) + 1;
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

function realOrResolve(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

function realpathNearest(rawAbs) {
  try { return realpathSync(rawAbs); } catch { /* target may not exist yet */ }
  let cur = rawAbs;
  const tail = [];
  while (cur !== dirname(cur)) {
    tail.unshift(basename(cur));
    cur = dirname(cur);
    try { return join(realpathSync(cur), ...tail); } catch { /* walk up */ }
  }
  return rawAbs;
}

export function toRelPath(cwd, p) {
  const base = realOrResolve(cwd);
  const rawAbs = isAbsolute(p) ? p : resolve(cwd, p);
  const abs = realpathNearest(rawAbs);
  const rel = relative(base, abs).split(sep).join("/");
  return rel === "" ? "." : rel;
}

/** Per-write digest used in the edit log (W3). `rel` is the cwd-relative path. */
export function writeDigest(rel, tool, input) {
  if (tool === "Write") return sha256Hex(`${rel}\0${input.content ?? ""}`);
  if (tool === "NotebookEdit") return sha256Hex(`${rel}\0${input.cell_id ?? ""}\0${input.edit_mode ?? ""}\0${input.new_source ?? ""}`);
  return sha256Hex(`${rel}\0${input.old_string ?? ""}\0${input.new_string ?? ""}`);
}

export const GLOB_RE = /[*?[\]{}]/;

/** Normalize a reservation path (literal or glob) to a cwd-relative forward-slash string. */
export function normalizeGlobPath(cwd, p) {
  const raw = String(p || "").replace(/\\/g, "/");
  if (!raw) return "";
  if (!GLOB_RE.test(raw)) return cwd ? toRelPath(cwd, raw) : raw.replace(/^\.\/+/, "").replace(/\/+$/, "") || ".";
  const leadingSlash = raw.startsWith("/");
  const segs = raw.split("/").filter((s, idx) => s !== "" || (idx === 0 && leadingSlash));
  const firstGlob = segs.findIndex((s) => GLOB_RE.test(s));
  if (firstGlob <= 0) return raw.replace(/^\.\/+/, "");
  const litSegs = segs.slice(0, firstGlob);
  const globSegs = segs.slice(firstGlob);
  const litRaw = leadingSlash ? "/" + litSegs.slice(1).join("/") : litSegs.join("/");
  const litRel = cwd ? toRelPath(cwd, litRaw || ".") : litRaw.replace(/^\.\/+/, "").replace(/\/+$/, "") || ".";
  if (litRel === ".") return globSegs.join("/");
  return `${litRel}/${globSegs.join("/")}`;
}

// Parse a normalized relative glob into `{ prefix, pattern }` if and only if it is
// safely rooted at a literal workspace directory (e.g. `src/auth/*.ts`, `src/**/*.py`).
// Workspace-wide globs (`**/*.py`, `**`, `*/x`, `*`, `*.ts`) and escaping patterns (`..`)
// return `null`.
export function parseDirRootedGlob(pattern) {
  const norm = String(pattern || "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!norm || !GLOB_RE.test(norm) || norm.startsWith("/")) return null;
  const segs = norm.split("/").filter(Boolean);
  if (segs.some((s) => s === ".." || s === ".")) return null;
  const firstGlob = segs.findIndex((s) => GLOB_RE.test(s));
  if (firstGlob <= 0) return null;
  const prefix = segs.slice(0, firstGlob).join("/");
  return { prefix, pattern: segs.join("/") };
}

function escapeRegexChar(ch) {
  return /[.+^$|()\\]/.test(ch) ? "\\" + ch : ch;
}

function compileGlobFragment(str) {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "*") {
      if (str[i + 1] === "*") {
        if (str[i + 2] === "/") {
          out += "(?:.+/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "[") {
      const close = str.indexOf("]", i + 1);
      if (close === -1) {
        out += "\\[";
      } else {
        let inner = str.slice(i + 1, close);
        if (inner.startsWith("!")) inner = "^" + inner.slice(1);
        inner = inner.replace(/\//g, "");
        out += inner ? `[${inner}]` : "\\[\\]";
        i = close;
      }
    } else if (ch === "{") {
      const close = str.indexOf("}", i + 1);
      if (close === -1) {
        out += "\\{";
      } else {
        const alts = str.slice(i + 1, close).split(",").map((a) => compileGlobFragment(a));
        out += `(?:${alts.join("|")})`;
        i = close;
      }
    } else {
      out += escapeRegexChar(ch);
    }
  }
  return out;
}

export function globToRegExp(pattern) {
  const norm = String(pattern || "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  return new RegExp(`^${compileGlobFragment(norm)}$`);
}

/** True when cwd-relative `relPath` falls under reservation `resPath` (literal file/dir, `.`, or safe directory-rooted glob). */
export function pathMatchesReservation(relPath, resPath) {
  const rel = String(relPath ?? "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  const rp = String(resPath ?? "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (rp === "" || rp === ".") return rel !== "" && rel !== ".." && !rel.startsWith("../");
  if (!rel) return false;
  if (GLOB_RE.test(rp)) {
    const g = parseDirRootedGlob(rp);
    if (!g) return false;
    return globToRegExp(g.pattern).test(rel);
  }
  return rel === rp || rel.startsWith(rp + "/");
}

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
  if (budget.git === false) { budget.usedWalk = true; walk(abs, out, budget); return; }
  if (budget.git !== true) { budget.over = budget.gitIncomplete = true; return; }
  const result = await piGit(cwd, ["--literal-pathspecs", "ls-files", "-co", "--exclude-standard", "-z", "--", relative(cwd, abs) || "."], budget);
  if (result?.code !== 0 || (result.stdout && !result.stdout.endsWith("\0"))) {
    budget.over = budget.gitIncomplete = true;
    return;
  }
  budget.usedGit = true;
  appendGitFiles((result.stdout ?? "").split("\0").filter(Boolean), cwd, out, budget);
}

/** True once per computeCandidate when cwd is inside a git work tree and is not itself ignored. */
function gitUsable(cwd, budget) {
  if (budget.git === undefined) {
    try {
      budget.git = ccGit(cwd, ["rev-parse", "--is-inside-work-tree"], budget).trim() === "true";
      if (budget.git) {
        try {
          ccGit(cwd, ["check-ignore", "-q", "--", "."], budget);
          budget.git = false;
        } catch (err) {
          if (err?.code === "ETIMEDOUT" || err?.signal === "SIGTERM") {
            budget.gitIncomplete = true;
            budget.git = false;
            if (budget.expectedManifestSource === "git") budget.over = true;
          }
          /* exit 1: not ignored */
        }
      }
    } catch (err) {
      if (err?.code === "ETIMEDOUT" || err?.signal === "SIGTERM") {
        budget.gitIncomplete = true;
        if (budget.expectedManifestSource === "git") budget.over = true;
      }
      budget.git = false;
    }
  }
  return budget.git;
}

/** Files of a reserved directory (absolute paths). Throws nothing; never falls back to walk when expectedManifestSource is "git". */
function listFiles(abs, out, budget, cwd) {
  if (cwd && gitUsable(cwd, budget)) {
    try {
      const rel = relative(cwd, abs) || ".";
      const names = ccGit(cwd, ["--literal-pathspecs", "ls-files", "-co", "--exclude-standard", "-z", "--", rel], budget).split("\0").filter(Boolean);
      budget.usedGit = true;
      appendGitFiles(names, cwd, out, budget);
      return;
    } catch {
      budget.gitIncomplete = true;
      if (budget.expectedManifestSource === "git") {
        budget.over = true;
        return;
      }
    }
  }
  if (budget.over) return;
  budget.usedWalk = true;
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
  const budget = {
    deadline, over: false, now, host: pi ? opts.host : null, signal: opts.signal, evidence: [],
    expectedManifestSource: opts.expectedManifestSource ?? null, usedGit: false, usedWalk: false,
  };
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
  const manifest = {}; // rel -> file hash (exclusive and shared on-disk paths), for naming what changed
  const seen = new Map(); // rel -> mode (exclusive wins)
  const globSeen = new Map(); // pattern -> { prefix, pattern, mode, re } (exclusive wins)
  const hashedExclusive = new Set();

  const sharedDiskHash = (relPath, absPath) => {
    const disk = fileHash(absPath);
    const effective = rec.shared_peer_disk?.[relPath] === disk && rec.manifest?.[relPath] !== undefined
      ? rec.manifest[relPath]
      : disk;
    manifest[relPath] = effective;
    return effective;
  };

  for (const r of rec.reservations || []) {
    const mode = r.mode === "shared" ? "shared" : "exclusive";
    for (const p of r.paths || []) {
      if (typeof p !== "string" || !p) continue;
      if (GLOB_RE.test(p)) {
        const norm = normalizeGlobPath(cwd, p);
        const g = parseDirRootedGlob(norm);
        if (!g) { facts.push("glob-reservation"); continue; }
        const prev = globSeen.get(g.pattern);
        if (!prev || prev.mode !== "exclusive") {
          globSeen.set(g.pattern, { ...g, mode, re: globToRegExp(g.pattern) });
        }
        continue;
      }
      const rel = toRelPath(cwd, p);
      if (seen.get(rel) !== "exclusive") seen.set(rel, mode);
    }
  }
  for (const [rel, mode] of seen) {
    if (budget.over || spent()) { budget.over = true; break; }
    const abs = resolve(cwd, rel);
    let isDir = false;
    try { isDir = statSync(abs).isDirectory(); } catch { /* missing */ }
    if (mode === "shared") {
      const digests = (rec.writes || [])
        .filter((w) => ids.has(w.agent_id) && pathMatchesReservation(w.path, rel))
        .map((w) => w.digest);
      if (isDir) {
        const files = yield abs;
        const diskParts = [];
        for (const f of files) {
          if (budget.host && (budget.over || spent())) break;
          const p = toRelPath(cwd, f);
          diskParts.push(`${p}\0${sharedDiskHash(p, f)}`);
        }
        diskParts.sort();
        lines.push(`${rel}\0shared\0${sha256Hex(digests.join("\n"))}\0${sha256Hex(diskParts.join("\n"))}\n`);
      } else {
        const h = sharedDiskHash(rel, abs);
        lines.push(`${rel}\0shared\0${sha256Hex(digests.join("\n"))}\0${h}\n`);
      }
      continue;
    }
    if (isDir) {
      const files = yield abs;
      for (const f of files) {
        if (budget.host && (budget.over || spent())) break;
        const p = toRelPath(cwd, f);
        if (hashedExclusive.has(p)) continue;
        hashedExclusive.add(p);
        const h = fileHash(f); manifest[p] = h; lines.push(`${p}\0${h}\n`);
      }
    } else {
      if (!hashedExclusive.has(rel)) {
        hashedExclusive.add(rel);
        const h = fileHash(abs); manifest[rel] = h;
        lines.push(`${rel}\0${h}\n`);
      }
    }
  }
  for (const g of globSeen.values()) {
    if (budget.over || spent()) { budget.over = true; break; }
    const abs = resolve(cwd, g.prefix);
    let isDir = false;
    try { isDir = statSync(abs).isDirectory(); } catch { /* missing */ }
    if (g.mode === "shared") {
      const digests = (rec.writes || [])
        .filter((w) => ids.has(w.agent_id) && g.re.test(w.path))
        .map((w) => w.digest);
      const diskParts = [];
      if (isDir) {
        const files = yield abs;
        for (const f of files) {
          if (budget.host && (budget.over || spent())) break;
          const p = toRelPath(cwd, f);
          if (!g.re.test(p)) continue;
          diskParts.push(`${p}\0${sharedDiskHash(p, f)}`);
        }
        diskParts.sort();
      }
      lines.push(`${g.pattern}\0shared\0${sha256Hex(digests.join("\n"))}\0${sha256Hex(diskParts.join("\n"))}\n`);
      continue;
    }
    if (isDir) {
      const files = yield abs;
      for (const f of files) {
        if (budget.host && (budget.over || spent())) break;
        const p = toRelPath(cwd, f);
        if (!g.re.test(p) || hashedExclusive.has(p)) continue;
        hashedExclusive.add(p);
        const h = fileHash(f); manifest[p] = h; lines.push(`${p}\0${h}\n`);
      }
    }
  }
  if (budget.evidence.some((e) => e.timedOut)) facts.push("git-timeout");
  if (budget.host && budget.signal?.aborted) facts.push("hash-aborted");
  if (budget.gitIncomplete) facts.push("git-incomplete");
  const manifest_source = budget.usedGit && !budget.usedWalk ? "git" : budget.usedWalk ? "walk" : null;
  const result = (candidate) => ({ candidate, facts: [...new Set(facts)], manifest, manifest_source, git: budget.evidence });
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
 * Parse the `Seats:` line of a [REVIEW-PLAN] (PR-04, AUD-06). `none` as the sole non-comment
 * token means no seats (parenthesised comments such as "(R0 skip)" are stripped first).
 * Blank/missing `Seats:` returns `{ seats: null, dropped: ["<empty>"] }` so it can never
 * become a silent R0 skip, and any non-comment trailing token after `none` is rejected.
 * Unknown tokens are dropped and listed; when any token is unknown the plan is rejected
 * (`seats` is null, RR-05), so a typo can never drop a seat or become a silent R0 skip.
 * @returns {{ seats: string[]|null, dropped: string[] }}
 */
export function parsePlanSeats(text) {
  const tokens = String(text || "").toLowerCase().replace(/\([^)]*\)/g, " ").split(/[,\s]+/).filter(Boolean);
  if (tokens.length === 0) return { seats: null, dropped: ["<empty>"] };
  if (tokens[0] === "none") {
    return tokens.length === 1 ? { seats: [], dropped: [] } : { seats: null, dropped: tokens.slice(1) };
  }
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
  if (rec?.status === "closed") return null;
  if (agentId && agentIds(rec).has(agentId)) return "agent";
  for (const r of rec.reservations || []) {
    if (r.mode === "shared") continue;
    for (const p of r.paths || []) {
      if (typeof p !== "string") continue;
      if (pathMatchesReservation(relPath, p)) return "exclusive";
    }
  }
  return null;
}

/** True when a non-bead Peer's write hits a `shared`-reserved path of `rec`. */
export function affectsSharedPeer(rec, agentId, relPath) {
  if (!agentId || agentIds(rec).has(agentId)) return false;
  for (const r of rec.reservations || []) {
    if (r.mode !== "shared") continue;
    for (const p of r.paths || []) {
      if (typeof p === "string" && pathMatchesReservation(relPath, p)) return true;
    }
  }
  return false;
}

/** Record the post-write on-disk hash when another Peer edits a `shared`-reserved path via a tracked file tool. */
export function recordSharedPeerDisk(rec, cwd, agentId, relPath) {
  if (!affectsSharedPeer(rec, agentId, relPath)) return false;
  rec.shared_peer_disk = rec.shared_peer_disk || {};
  rec.shared_peer_disk[relPath] = fileHash(resolve(cwd, relPath));
  return true;
}

// --- Events (W4 transition table) ---

export function applyReserve(rec, ev) {
  rec.reservations = rec.reservations || [];
  const paths = Array.isArray(ev.paths) ? ev.paths.filter((p) => typeof p === "string" && p) : [];
  if (ev.unverified) addFact(rec, "unverified-grant", paths.join(","), nowIso(ev));
  if (ev.partial) addFact(rec, "partial-grant", (ev.denied || []).join(",") || paths.join(","), nowIso(ev));
  if (paths.length === 0) return false;
  const reservation = {
    agent_id: ev.agent_id || "", paths, mode: ev.mode === "shared" ? "shared" : "exclusive", region: ev.region || "",
  };
  // CONTRACTS C4: a partial grant is recorded as partial, never as the whole request.
  // The key is written only when the grant really is partial, so a CC record is unchanged.
  if (ev.partial) reservation.partial = true;
  // C2: a peer's grant carries its verified child session and generation. Written
  // only when supplied, so a CC record is unchanged.
  if (ev.peer_session) reservation.peer_session = ev.peer_session;
  if (Number.isFinite(ev.generation)) reservation.generation = ev.generation;
  rec.reservations.push(reservation);
  if (paths.some((p) => GLOB_RE.test(String(p)) && !parseDirRootedGlob(String(p)))) {
    addFact(rec, "glob-reservation", "", nowIso(ev));
  }
  return true;
}

/** RELEASE: prune released paths before freeze / before [DONE] handoff so accidental broad reserves don't stick. */
export function applyRelease(rec, ev) {
  if (rec.status === "frozen" || rec.status === "reviewed" || rec.status === "accepted" || rec.status === "closed" || rec.done_at) {
    return false;
  }
  const agentId = ev.agent_id || "";
  const releasePaths = Array.isArray(ev.paths) ? ev.paths.filter((p) => typeof p === "string" && p) : [];
  const releaseAll = releasePaths.length === 0;
  const normSet = new Set(releasePaths.map((p) => p.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "") || "."));
  let changed = false;
  const next = [];
  for (const r of rec.reservations || []) {
    if ((r.agent_id || "") !== agentId) { next.push(r); continue; }
    if (releaseAll) { changed = true; continue; }
    const kept = (r.paths || []).filter((p) => {
      const np = String(p).replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "") || ".";
      if (normSet.has(np)) { changed = true; return false; }
      return true;
    });
    if (kept.length > 0) next.push({ ...r, paths: kept });
  }
  if (changed) rec.reservations = next;
  return changed;
}

/** DONE: record when Worker sent [DONE] <id> so post-[DONE] writes before [REVIEW-PLAN] are flagged. */
export function applyDone(rec, ev) {
  rec.done_at = nowIso(ev);
  return true;
}

/** WRITE already known to affect the bead (see writeAffectsBead). */
export function applyWrite(rec, ev) {
  if (rec?.status === "closed") return "closed";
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
  // AUD-07: writes between Worker [DONE] and Master [REVIEW-PLAN] violate candidate pause.
  if (rec.done_at) {
    addFact(rec, "candidate-pause-write", `${ev.agent_id || "main-thread"}:${ev.path}`, now);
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
  // AUD-06: after an unclean review (P1 > 0 or non-APPROVE verdict), Master must record
  // [CHANGES_REQUESTED] before bumping the round — never silently wipe findings with a new plan.
  const hasUncleanVerdict = Object.values(rec.seats_returned || {}).some((v) => v && (v.verdict !== "APPROVE" || v.p1 !== 0));
  if ((rec.status === "reviewed" && !allSeatsClean(rec)) || (rec.status === "frozen" && hasUncleanVerdict)) {
    ignore(rec, "PLAN", `cannot re-plan after unclean review without CHANGES_REQUESTED (round ${rec.round})`, now);
    return false;
  }
  rec.round = r;
  rec.status = "frozen";
  if (ev.phase !== undefined && ev.phase !== null) rec.phase = ev.phase;
  rec.bead_risk = ev.bead_risk ?? null;
  rec.risk = ev.risk ?? null;
  rec.downgrade_reason = ev.downgrade_reason || "";
  rec.seats = ev.seats || [];
  rec.plan_reason = ev.reason || "";
  rec.candidate = ev.candidate;
  rec.manifest = ev.manifest || {};
  rec.manifest_source = ev.manifest_source ?? null;
  rec.shared_peer_disk = {};
  rec.done_at = null;
  rec.frozen_at = now;
  rec.seats_returned = {};
  rec.review_voided = false;
  rec.void = null;
  rec.decision = null; rec.decision_round = null; rec.decision_candidate = null; rec.decided_at = null;
  for (const f of ev.facts || []) addFact(rec, f, "", now);
  return true;
}

function lookupSeatBinding(agentId, ev) {
  if (ev?.seat_binding && typeof ev.seat_binding === "object") return ev.seat_binding;
  if (!agentId) return null;
  const tracking = ev?.tracking ?? (ev?.stateDir ? readJson(join(ev.stateDir, "subagent-tracking.json")) : null);
  const agents = Array.isArray(tracking?.agents) ? tracking.agents : [];
  const entry = agents.find((a) => a && a.id === agentId);
  if (!entry) return null;
  if (entry.mode === undefined && entry.bead === undefined && entry.round === undefined) return null;
  return { mode: entry.mode, bead: entry.bead, round: entry.round };
}

export function applyVerdict(rec, ev) {
  const now = nowIso(ev);
  const seat = normSeat(ev.seat);
  const label = `VERDICT(${seat || "?"}, ${ev.round})`;
  const senderSeat = normSeat(ev.agent_type);
  // E2E-3 F2: a Phase 6.5 seat (code-reviewer, security-reviewer ...) names the bead id in its subject, but it is not in this bead's plan.
  // After ACCEPT that is a late phase-review message, not a forgery: tag it apart. A sender that is no seat, a body that names another
  // seat, the main thread, or a bead not yet accepted still goes down the forged path below.
  if (ev.agent_id && (rec.status === "accepted" || rec.status === "closed") && SEAT_NAMES.has(senderSeat) && (seat === "" || seat === senderSeat)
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
  // AUD-09: reject verdicts from a Reviewer seat bound to mode !== "review" or a different bead.
  const binding = lookupSeatBinding(ev.agent_id, ev);
  if (binding) {
    const boundMode = typeof binding.mode === "string" && binding.mode !== "" ? binding.mode.trim().toLowerCase() : null;
    const boundBead = typeof binding.bead === "string" && binding.bead !== "" ? binding.bead.trim() : null;
    if (boundMode && boundMode !== "review") {
      ignore(rec, label, "forged-verdict", now);
      addFact(rec, "forged-verdict", `sender ${ev.agent_id} mode ${boundMode} (not review)`, now);
      return false;
    }
    if (boundBead && rec.bead && boundBead !== rec.bead) {
      ignore(rec, label, "forged-verdict", now);
      addFact(rec, "forged-verdict", `sender ${ev.agent_id} bound to bead ${boundBead} (not ${rec.bead})`, now);
      return false;
    }
  }
  if (rec.status !== "frozen") { ignore(rec, label, `status ${rec.status} is not frozen`, now); return false; }
  if (ev.round !== rec.round) { ignore(rec, label, `stale round ${ev.round} (current ${rec.round})`, now); return false; }
  // CC allows `candidate: "unreported"` (bound by round and frozen state); pi requires an
  // explicit matching candidate digest in receiptProblem() (CONTRACTS C2).
  if (ev.candidate && ev.candidate !== "unreported" && ev.candidate !== rec.candidate) {
    ignore(rec, label, "candidate mismatch", now);
    return false;
  }
  // AUD-06: fail closed on missing or unparseable Counts instead of defaulting to P1=0.
  if (!Number.isInteger(ev.p1) || ev.p1 < 0 || !Number.isInteger(ev.p2) || ev.p2 < 0 || !Number.isInteger(ev.p3) || ev.p3 < 0) {
    ignore(rec, label, "malformed-counts", now);
    addFact(rec, "malformed-counts", `sender ${ev.agent_id} seat ${seat}`, now);
    return false;
  }
  // AUD-09: disallow overwriting an already-recorded P1 > 0 verdict in the same round while frozen.
  const prevVerdict = rec.seats_returned?.[seat];
  if (prevVerdict && prevVerdict.round === rec.round && prevVerdict.p1 > 0) {
    ignore(rec, label, `cannot overwrite P1>0 verdict for seat ${seat} in round ${rec.round}`, now);
    addFact(rec, "verdict-overwrite-blocked", `sender ${ev.agent_id} seat ${seat} prev P1=${prevVerdict.p1}`, now);
    return false;
  }
  rec.seats_returned[seat] = {
    round: ev.round, candidate: ev.candidate || "unreported", verdict: ev.verdict,
    p1: ev.p1, p2: ev.p2, p3: ev.p3, at: now,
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
  return (rec.seats || []).every((s) => {
    const v = rec.seats_returned?.[s];
    return v && v.verdict === "APPROVE" && v.p1 === 0;
  });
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
    rec.done_at = null;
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

/** Terminal close after done() succeeds: prevents later-phase writes from retroactively voiding a closed bead. */
export function applyClose(rec, ev) {
  if (rec.status !== "accepted") return false;
  const now = nowIso(ev);
  rec.status = "closed";
  rec.closed_at = now;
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
  const result = computeCandidate(cwd, rec, { ...options, expectedManifestSource: rec.manifest_source ?? null, now: host?.now, host });
  return host?.kind === "pi" ? result.then(compare) : compare(result);
}

function finishDoneGate(rec, id, cur, now, pi) {
  const unverified = !now || now.candidate === "unhashed";
  const gitEvidence = now?.git ?? [];
  const evidence = pi ? { facts: now?.facts ?? [], git: gitEvidence } : {};
  // AUD-07: never compare a `git`-filtered freeze manifest against an unfiltered `walk()` fallback
  // or a timed-out/incomplete git call; return retryable verification-unavailable instead of false mismatch.
  if (rec.manifest_source === "git" && now && (now.manifest_source === "walk" || now.facts?.includes("git-timeout") || now.facts?.includes("git-incomplete"))) {
    const facts = [...new Set([...(now.facts || []), "git-timeout"])];
    return {
      ok: false,
      code: "verification-unavailable",
      retryable: true,
      reason: `DONE-GATE: candidate verification unavailable (git-timeout) for ${id}${cur(rec)}; retry done()`,
      facts,
      git: gitEvidence,
    };
  }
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
  for (const s of rec.seats || []) {
    const r = rec.seats_returned?.[s];
    if (!r || r.round !== rec.round || r.p1 !== 0) {
      return { ok: false, reason: `DONE-GATE: seat ${s} missing or P1>0 for ${id}`, ...evidence };
    }
    if (r.verdict !== "APPROVE") {
      return { ok: false, reason: `DONE-GATE: seat ${s} returned ${r.verdict || "unknown"} (requires APPROVE) for ${id}`, ...evidence };
    }
  }
  if ((rec.seats || []).length === 0 && !String(rec.plan_reason || "").trim()) {
    return { ok: false, reason: `DONE-GATE: R0 skip (Seats: none) requires non-empty Reason for ${id}`, ...evidence };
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
