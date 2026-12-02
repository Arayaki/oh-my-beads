/**
 * oh-my-beads workflow lease (pi port, ohmybeads-0lz.6, CONTRACTS C2/C6).
 *
 * One cross-process mutex per workflow state directory, used by the pi adapter and the pi-reachable cores to make a
 * read-decide-write sequence atomic (the issuer-assignment lookup and the receipt write; the committed guard effects
 * and the dispatch intent). It is not the CC per-file `withLock` in review-state.mjs and does not change it.
 *
 * Mechanism: the lease is the directory `<stateDir>/workflow.lease/` holding `owner.json` {pid, token, at}. It is
 * built under a private name and `rename()`d into place, so it is never visible without its owner file, and a rename
 * onto an existing (non-empty) lease fails: exactly one process wins.
 *
 * Recovery rule (C6): the lease is NEVER taken over because it is old or because its holder looks dead. A waiter that
 * cannot get it before its deadline gets `LEASE_TIMEOUT` and must not write. Only `reclaimDeadLease()`, called by an
 * explicit reconciliation, moves a lease whose holder pid is confirmed gone. A pending dispatch intent is a separate
 * record (dispatch-journal.mjs) and is never released by this module.
 *
 * Sync and async acquisition share one on-disk protocol. Waits use the real clock (a frozen host clock cannot stall
 * them) and honour an AbortSignal and a budget.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";

export const LEASE_NAME = "workflow.lease";
export const LEASE = Object.freeze({ TIMEOUT: "LEASE_TIMEOUT", ABORTED: "LEASE_ABORTED", ERROR: "LEASE_ERROR", NO_STATE: "LEASE_NO_STATE" });
const DEFAULT_BUDGET_MS = 2000;
const WAIT_MS = 10;
const HELD_CODES = new Set(["EEXIST", "ENOTEMPTY", "EISDIR", "ENOTDIR"]);

export const leasePath = (stateDir) => join(stateDir, LEASE_NAME);

/** Is `pid` a live process? EPERM means it exists. A missing or invalid pid is treated as alive (never a reason to take over). */
export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; } catch (err) { return err?.code === "EPERM"; }
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* best effort */ }
}

/** One attempt. `{ok:true, token}`, `{ok:false, held:true}` or `{ok:false, code}`. */
function tryAcquire(stateDir, pid, create) {
  if (!existsSync(stateDir)) {
    if (!create) return { ok: false, code: LEASE.NO_STATE };
    try { mkdirSync(stateDir, { recursive: true }); } catch { return { ok: false, code: LEASE.ERROR }; }
  }
  const lease = leasePath(stateDir);
  const token = randomBytes(8).toString("hex");
  const tmp = `${lease}.${token}.tmp`;
  try {
    mkdirSync(tmp);
    writeFileSync(join(tmp, "owner.json"), JSON.stringify({ pid, token, at: Date.now() }));
  } catch {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
    return { ok: false, code: LEASE.ERROR };
  }
  try {
    renameSync(tmp, lease);
    return { ok: true, token };
  } catch (err) {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
    return HELD_CODES.has(err?.code) ? { ok: false, held: true } : { ok: false, code: LEASE.ERROR };
  }
}

/** The recorded holder of the lease, or null. */
export function leaseHolder(stateDir) {
  try { return JSON.parse(readFileSync(join(leasePath(stateDir), "owner.json"), "utf8")); } catch { return null; }
}

/** Release only a lease this token owns. */
export function releaseLease(stateDir, token) {
  const lease = leasePath(stateDir);
  const holder = leaseHolder(stateDir);
  if (!holder || holder.token !== token) return false;
  const aside = `${lease}.${token}.rel`;
  try {
    renameSync(lease, aside);
    rmSync(aside, { recursive: true, force: true });
    return true;
  } catch { return false; }
}

/**
 * Explicit reconciliation only: move aside a lease whose recorded holder pid is confirmed dead. Returns true when it did.
 * It never runs from an acquire path.
 */
export function reclaimDeadLease(stateDir, { alive = isAlive } = {}) {
  const holder = leaseHolder(stateDir);
  if (!holder || alive(holder.pid)) return false;
  const lease = leasePath(stateDir);
  const aside = `${lease}.${holder.token}.dead`;
  try { renameSync(lease, aside); } catch { return false; }
  let moved = null;
  try { moved = JSON.parse(readFileSync(join(aside, "owner.json"), "utf8")); } catch { /* unreadable */ }
  if (moved?.token !== holder.token) {
    // Someone else's lease slipped in between the read and the rename: put it back.
    try { renameSync(aside, lease); } catch { /* best effort */ }
    return false;
  }
  try { rmSync(aside, { recursive: true, force: true }); } catch { /* best effort */ }
  return true;
}

/**
 * Run `fn` while holding the lease (synchronous). `{ok:true, value}` or `{ok:false, code}`; `fn` is not run on a failure.
 * @param {string} stateDir
 * @param {() => any} fn
 * @param {{budgetMs?: number, pid?: number, create?: boolean}} [opts]
 */
export function withLeaseSync(stateDir, fn, opts = {}) {
  const pid = opts.pid ?? process.pid;
  const end = Date.now() + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  let got;
  for (;;) {
    got = tryAcquire(stateDir, pid, opts.create === true);
    if (got.ok || !got.held) break;
    if (Date.now() >= end) return { ok: false, code: LEASE.TIMEOUT };
    sleepSync(WAIT_MS);
  }
  if (!got.ok) return { ok: false, code: got.code };
  try {
    return { ok: true, value: fn() };
  } finally {
    releaseLease(stateDir, got.token);
  }
}

/**
 * Async lease. `fn` may be async. An abort or the budget ends the wait with a code; once `fn` runs, the lease is held
 * until it settles (the caller checks its own deadline and signal inside `fn`, and again on commit).
 * @param {string} stateDir
 * @param {() => any} fn
 * @param {{budgetMs?: number, pid?: number, create?: boolean, signal?: AbortSignal}} [opts]
 */
export async function withLeaseAsync(stateDir, fn, opts = {}) {
  const pid = opts.pid ?? process.pid;
  const end = Date.now() + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  let got;
  for (;;) {
    if (opts.signal?.aborted) return { ok: false, code: LEASE.ABORTED };
    got = tryAcquire(stateDir, pid, opts.create === true);
    if (got.ok || !got.held) break;
    if (Date.now() >= end) return { ok: false, code: LEASE.TIMEOUT };
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
  }
  if (!got.ok) return { ok: false, code: got.code };
  try {
    return { ok: true, value: await fn() };
  } finally {
    releaseLease(stateDir, got.token);
  }
}
