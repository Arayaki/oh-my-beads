/**
 * oh-my-beads durable dispatch journal (pi port, ohmybeads-0lz.6, CONTRACTS C2/C6).
 *
 * The coordinator records an intent BEFORE it dispatches an external effect, and settles it after. The record lives in
 * `<stateDir>/dispatch-journal/<sha256(key)>.json` and is written durably (tmp + fsync + rename + directory fsync).
 *
 * States:  pending -> completed            ordinary completion (the dispatch settled in time)
 *          pending -> quarantined          the outcome is unknown (timeout/abort, rejection, owner died)
 *          pending -> reconciled-absent    the effect was never dispatched (commit failed first)
 *          quarantined -> reconciled-completed | reconciled-absent   authoritative outcome + local teardown, by name
 *
 * Rules (C6):
 *  - A key that is pending, quarantined or completed is never dispatched again. Only `reconciled-absent` frees it.
 *  - Authority is never transferred by expiry or by a dead pid. A dead owner only turns `pending` into `quarantined`
 *    (still blocked). Leaving quarantine needs `reconcileIntent` with an authoritative `source`, an outcome of
 *    `completed|absent`, and `teardown: true` (the local side is cleaned up). Anything else stays blocked.
 *  - Credit (`creditStatus().creditable`) exists only for `completed` and `reconciled-completed`.
 *
 * Functions that mutate a record without a lease (`beginIntent`, `settleIntent`, `quarantineIntent`, `abandonIntent`)
 * expect the caller to hold the workflow lease; `reconcileIntent` and `recoverJournal` take it themselves.
 */

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, writeSync } from "fs";
import { join } from "path";
import { createHash, randomBytes } from "crypto";
import { isAlive, withLeaseSync } from "./workflow-lease.mjs";

export const JOURNAL_DIR = "dispatch-journal";
export const INTENT = Object.freeze({
  OK: "OK",
  ALREADY_DISPATCHED: "INTENT_ALREADY_DISPATCHED",
  IN_FLIGHT: "INTENT_IN_FLIGHT",
  QUARANTINED: "INTENT_QUARANTINED",
  STALE: "INTENT_STALE",
  LEASE: "INTENT_LEASE",
  BAD: "INTENT_BAD_REQUEST",
});

/** One id per process start: a pid that is alive but carries another instance is still a different (unknown) owner. */
const INSTANCE = randomBytes(6).toString("hex");

const OUTCOMES = new Set(["completed", "absent"]);
const keyOf = (key) => typeof key === "string" && key !== "" ? key : null;
export const journalDir = (stateDir) => join(stateDir, JOURNAL_DIR);
const fileOf = (stateDir, key) => join(journalDir(stateDir), `${createHash("sha256").update(key).digest("hex")}.json`);

function durableWrite(path, value) {
  const dir = join(path, "..");
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, JSON.stringify(value, null, 2));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(tmp, path);
  try {
    const dfd = openSync(dir, "r");
    try { fsyncSync(dfd); } finally { closeSync(dfd); }
  } catch { /* a directory fsync is not available everywhere */ }
}

/** The record for `key`: null when none, a quarantined stub when the file exists and cannot be parsed. */
export function readIntent(stateDir, key) {
  const k = keyOf(key);
  if (!k) return null;
  let raw;
  try { raw = readFileSync(fileOf(stateDir, k), "utf8"); } catch (err) { return err?.code === "ENOENT" ? null : { key: k, status: "quarantined", reason: "unreadable-record", corrupt: true }; }
  try {
    const rec = JSON.parse(raw);
    if (rec && typeof rec === "object" && typeof rec.status === "string") return rec;
  } catch { /* fall through */ }
  return { key: k, status: "quarantined", reason: "unreadable-record", corrupt: true };
}

function write(stateDir, rec) {
  durableWrite(fileOf(stateDir, rec.key), rec);
  return rec;
}

const refuse = (code, rec) => ({ ok: false, code, status: rec?.status ?? null, reason: rec?.reason ?? null });

/**
 * Record the intent to dispatch `key`. Lease held by the caller. `{ok:true, attempt, record}` or a refusal.
 * @param {string} stateDir
 * @param {string} key
 * @param {{pid?: number, now?: number, alive?: (pid:number)=>boolean, note?: string}} [opts]
 */
export function beginIntent(stateDir, key, opts = {}) {
  const k = keyOf(key);
  if (!k) return { ok: false, code: INTENT.BAD, status: null, reason: "the intent key is empty" };
  const pid = opts.pid ?? process.pid;
  const alive = opts.alive ?? isAlive;
  const cur = readIntent(stateDir, k);
  if (cur) {
    if (cur.status === "completed" || cur.status === "reconciled-completed") return refuse(INTENT.ALREADY_DISPATCHED, cur);
    if (cur.status === "quarantined") return refuse(INTENT.QUARANTINED, cur);
    if (cur.status === "pending") {
      const sameInstance = cur.owner?.pid === pid && cur.owner?.instance === INSTANCE;
      if (sameInstance || alive(cur.owner?.pid)) return refuse(INTENT.IN_FLIGHT, cur);
      // The owner is gone and never settled: the outcome is unknown. Quarantine; do not hand the key to the caller.
      const q = write(stateDir, { ...cur, status: "quarantined", reason: "owner-died", quarantined_at: opts.now ?? null });
      return refuse(INTENT.QUARANTINED, q);
    }
    if (cur.status !== "reconciled-absent") return refuse(INTENT.QUARANTINED, cur);
  }
  const attempt = randomBytes(8).toString("hex");
  const record = write(stateDir, {
    version: 1, key: k, status: "pending", attempt,
    owner: { pid, instance: INSTANCE }, started_at: opts.now ?? null, note: opts.note ?? "",
    reason: null, outcome: null, receipt_digest: null,
  });
  return { ok: true, attempt, record };
}

function owned(stateDir, key, attempt) {
  const cur = readIntent(stateDir, key);
  if (!cur || cur.status !== "pending" || cur.attempt !== attempt || cur.owner?.instance !== INSTANCE) return null;
  return cur;
}

/** pending -> completed (the dispatch settled in time). */
export function settleIntent(stateDir, key, attempt, { receipt, now } = {}) {
  const cur = owned(stateDir, key, attempt);
  if (!cur) return refuse(INTENT.STALE, readIntent(stateDir, key));
  let digest = null;
  try { digest = createHash("sha256").update(JSON.stringify(receipt ?? null) ?? "null").digest("hex"); } catch { digest = null; }
  return { ok: true, record: write(stateDir, { ...cur, status: "completed", settled_at: now ?? null, receipt_digest: digest }) };
}

/** pending -> quarantined (outcome unknown). */
export function quarantineIntent(stateDir, key, attempt, reason, { now } = {}) {
  const cur = owned(stateDir, key, attempt);
  if (!cur) return refuse(INTENT.STALE, readIntent(stateDir, key));
  return { ok: true, record: write(stateDir, { ...cur, status: "quarantined", reason: String(reason ?? "unknown"), quarantined_at: now ?? null }) };
}

/** pending -> reconciled-absent: the caller proves nothing was dispatched (the pre-dispatch commit failed). */
export function abandonIntent(stateDir, key, attempt, reason, { now } = {}) {
  const cur = owned(stateDir, key, attempt);
  if (!cur) return refuse(INTENT.STALE, readIntent(stateDir, key));
  return {
    ok: true,
    record: write(stateDir, { ...cur, status: "reconciled-absent", outcome: "absent", reason: String(reason ?? "not-dispatched"), source: "coordinator:pre-dispatch", teardown: true, reconciled_at: now ?? null }),
  };
}

/**
 * Leave quarantine. Needs an authoritative `source` (who established the outcome), `outcome: completed|absent` and
 * `teardown: true`. Takes the lease itself. Anything missing leaves the record blocked.
 * @returns {{ok: boolean, code?: string, status?: string|null, record?: object}}
 */
export function reconcileIntent(stateDir, key, { outcome, source, teardown, now, budgetMs } = {}) {
  const k = keyOf(key);
  if (!k) return { ok: false, code: INTENT.BAD };
  if (!OUTCOMES.has(outcome) || typeof source !== "string" || source.trim() === "" || teardown !== true) return { ok: false, code: INTENT.BAD };
  const r = withLeaseSync(stateDir, () => {
    const cur = readIntent(stateDir, k);
    if (!cur || cur.status !== "quarantined") return refuse(INTENT.STALE, cur);
    return { ok: true, record: write(stateDir, { ...cur, key: k, status: `reconciled-${outcome}`, outcome, source, teardown: true, reconciled_at: now ?? null }) };
  }, { budgetMs });
  return r.ok ? r.value : { ok: false, code: INTENT.LEASE };
}

/**
 * After a restart: every pending record whose owner process is gone becomes quarantined (still blocked, never freed).
 * @returns {{ok: boolean, quarantined: string[]}}
 */
export function recoverJournal(stateDir, { alive = isAlive, now, budgetMs } = {}) {
  const r = withLeaseSync(stateDir, () => {
    const out = [];
    let names = [];
    try { names = readdirSync(journalDir(stateDir)); } catch { return out; }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      let rec = null;
      try { rec = JSON.parse(readFileSync(join(journalDir(stateDir), name), "utf8")); } catch { continue; }
      if (rec?.status !== "pending") continue;
      const sameInstance = rec.owner?.pid === process.pid && rec.owner?.instance === INSTANCE;
      if (sameInstance || alive(rec.owner?.pid)) continue;
      write(stateDir, { ...rec, status: "quarantined", reason: "owner-died", quarantined_at: now ?? null });
      out.push(rec.key);
    }
    return out;
  }, { budgetMs });
  return r.ok ? { ok: true, quarantined: r.value } : { ok: false, quarantined: [] };
}

/** Does this key have credit? Only a completed record (ordinary or reconciled) does. */
export function creditStatus(stateDir, key) {
  const rec = readIntent(stateDir, key);
  const status = rec?.status ?? null;
  return { creditable: status === "completed" || status === "reconciled-completed", status };
}

/** Keys that still block: pending or quarantined. */
export function blockedIntents(stateDir) {
  const out = [];
  let names = [];
  try { names = readdirSync(journalDir(stateDir)); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let rec = null;
    try { rec = JSON.parse(readFileSync(join(journalDir(stateDir), name), "utf8")); } catch { out.push({ key: null, status: "quarantined", reason: "unreadable-record" }); continue; }
    if (rec?.status === "pending" || rec?.status === "quarantined") out.push({ key: rec.key, status: rec.status, reason: rec.reason ?? null });
  }
  return out;
}
