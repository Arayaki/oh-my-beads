/**
 * pi port P1a review — P1-4: the review state (lock, candidate budget, done gate)
 * takes the injected host clock and a bounded, host-controlled git subprocess; the
 * CC path keeps the old synchronous call and the same hashes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { piHost } from "../../scripts/core/host.mjs";
import { withLock, computeCandidate, updateReview, readReview, evaluateDoneGate } from "../../scripts/review-state.mjs";

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "omb-pi-review-"));
  const project = join(root, "project");
  const S = join(root, "state");
  mkdirSync(project, { recursive: true });
  mkdirSync(join(S, "reviews"), { recursive: true });
  return { root, project, S, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const FROZEN = 1700000000000;

test("withLock: the injected clock decides staleness, the ambient one never does (P1-4)", () => {
  const ws = scratch();
  try {
    const lock = join(ws.S, "reviews", "bd-1.lock");
    mkdirSync(lock);
    // A lock stamped 1970 is 55 years old to Date.now(), but one second old to the
    // frozen host: the host clock, not the ambient one, must decide.
    utimesSync(lock, new Date(1000), new Date(1000));
    let ran = false;
    const held = withLock(lock, () => { ran = true; return 1; }, { now: () => 2000, tries: 1, waitMs: 1, staleMs: 5000 });
    assert.equal(held.ok, false, "a fresh lock (by the host clock) is not broken");
    assert.equal(ran, false);
    const stale = withLock(lock, () => { ran = true; return 2; }, { now: () => 2000 + 60000, tries: 2, waitMs: 1, staleMs: 5000 });
    assert.equal(stale.ok, true, "a stale lock (by the host clock) is broken");
    assert.equal(stale.value, 2);
    assert.equal(ran, true);
  } finally {
    ws.cleanup();
  }
});

test("updateReview: a host clock breaks a stale lock the ambient clock would block on (P1-4)", () => {
  const ws = scratch();
  try {
    const lock = join(ws.S, "reviews", "bd-9.lock");
    mkdirSync(lock);
    utimesSync(lock, new Date(1000), new Date(1000));
    const host = piHost({ projectDir: ws.project, env: {}, now: () => FROZEN });
    const res = updateReview(ws.S, "bd-9", (rec) => { rec.status = "planned"; return rec.status; }, host);
    assert.equal(res.ok, true, "the host clock makes the lock stale");
    assert.equal(res.value, "planned");
    assert.equal(readReview(ws.S, "bd-9").status, "planned");
  } finally {
    ws.cleanup();
  }
});

test("computeCandidate: the pi path uses the host's bounded git and the same hash (P1-4)", async () => {
  const ws = scratch();
  try {
    const dir = join(ws.project, "src");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.txt"), "alpha\n");
    writeFileSync(join(dir, "b.txt"), "beta\n");
    const rec = { reservations: [{ mode: "exclusive", paths: [dir] }], writes: [], agent_ids: [] };

    // Not a git work tree: both paths fall back to the same static walk.
    const calls = [];
    const pi = piHost({
      projectDir: ws.project,
      env: { PATH: process.env.PATH },
      now: () => FROZEN,
    });
    pi.exec = async (command, args) => {
        calls.push([command, ...args]);
        if (args.includes("rev-parse")) return { code: 0, stdout: "false\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
    };
    const viaPi = await computeCandidate(ws.project, rec, { host: pi, now: () => FROZEN });
    const viaCc = computeCandidate(ws.project, rec, {});
    assert.equal(viaPi.candidate, viaCc.candidate, "the pi path hashes the same manifest");
    assert.ok(calls.length >= 1 && calls[0][0] === "git", "the pi path ran through the host's exec");
    assert.equal(viaPi.git.length, calls.length, "every git call left evidence");
    assert.equal(viaPi.candidate.startsWith("sha256:"), true);
  } finally {
    ws.cleanup();
  }
});

test("computeCandidate: a git timeout on pi is bounded, reported and never thrown (P1-4)", async () => {
  const ws = scratch();
  try {
    const dir = join(ws.project, "src");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.txt"), "alpha\n");
    const rec = { reservations: [{ mode: "exclusive", paths: [dir] }], writes: [], agent_ids: [] };
    const pi = piHost({
      projectDir: ws.project,
      env: { PATH: process.env.PATH },
      now: () => FROZEN,
    });
    pi.exec = async () => ({ code: null, signal: "SIGTERM", timedOut: true });
    const r = await computeCandidate(ws.project, rec, { host: pi, now: () => FROZEN });
    assert.ok(r.facts.includes("git-timeout"), `facts: ${JSON.stringify(r.facts)}`);
    assert.equal(r.candidate, "unhashed", "an interrupted probe must not fall back to the static walk");
    assert.equal(r.git[0].timedOut, true, "the timeout evidence travels with the result");
  } finally {
    ws.cleanup();
  }
});

test("evaluateDoneGate: the pi gate reports its git evidence and still verifies (P1-4)", async () => {
  const ws = scratch();
  try {
    // A reserved directory: that is the path that asks git for its file list, so the
    // pi call records its bounded subprocess there.
    const src = join(ws.project, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "user.js"), "export const x = 1;\n");
    const rec = { reservations: [{ mode: "exclusive", paths: [src] }], writes: [], agent_ids: [] };
    const frozen = () => FROZEN;
    const computed = computeCandidate(ws.project, rec);
    const pi = piHost({ projectDir: ws.project, env: { PATH: process.env.PATH }, now: frozen });
    pi.exec = async () => ({ code: 0, stdout: "false\n" });
    updateReview(ws.S, "bd-7", (r) => {
      Object.assign(r, {
        status: "frozen", decision: "ACCEPT", candidate: computed.candidate, round: 1,
        reservations: rec.reservations, writes: [], agent_ids: [], seats: [], plan_reason: "R0 skip", decision_candidate: computed.candidate,
      });
      return true;
    }, pi);
    const gate = await evaluateDoneGate(ws.S, ws.project, "bd-7", pi);
    assert.equal(gate.ok, true, gate.reason || gate.warn);
    assert.ok(Array.isArray(gate.git) && gate.git.length >= 1, "the pi gate carries the git evidence");
  } finally {
    ws.cleanup();
  }
});

test("computeCandidate: directory-rooted globs expand identically on pi and CC (AUD-07)", async () => {
  const ws = scratch();
  try {
    const auth = join(ws.project, "src", "auth");
    mkdirSync(auth, { recursive: true });
    writeFileSync(join(auth, "jwt.ts"), "export const jwt = 1;\n");
    writeFileSync(join(auth, "readme.md"), "ignore me\n");
    const rec = { reservations: [{ agent_id: "w1", mode: "exclusive", paths: ["src/auth/*.ts"] }], writes: [] };
    const pi = piHost({ projectDir: ws.project, env: { PATH: process.env.PATH }, now: () => FROZEN });
    pi.exec = async () => ({ code: 0, stdout: "false\n", stderr: "" });
    const viaPi = await computeCandidate(ws.project, rec, { host: pi, now: () => FROZEN });
    const viaCc = computeCandidate(ws.project, rec, {});
    assert.equal(viaPi.candidate, viaCc.candidate, "pi and CC produce identical glob candidate hash");
    assert.ok("src/auth/jwt.ts" in viaPi.manifest, "matching .ts file included");
    assert.ok(!("src/auth/readme.md" in viaPi.manifest), "non-matching .md file excluded");
    assert.equal(viaPi.manifest_source, "walk", "manifest_source recorded");
  } finally {
    ws.cleanup();
  }
});
