/**
 * pi port, bead ohmybeads-0lz.7 — LIVE runner proof. Opt-in: `OMB_LIVE_PI=1 node test/pi/run.mjs live`.
 *
 * Runs the real `pi` 1.7.0 with the stock pi-subagents 0.34.0 and a real model. The root extension
 * (fixtures/omb-root.ts) drives the CANDIDATE runner/ledger (pi/extension/runner.ts, workflow.ts); the child extension
 * (fixtures/omb-child.ts) is loaded through the OMB worker profile's `subagentOnlyExtensions` and acknowledges from its
 * own `session_start`. No beads transport is involved (readiness is the transport-free mode). Nothing here claims a
 * first-model barrier: the child's own ack is the only thing that counts.
 *
 * Env: OMB_LIVE_PI=1 (required), OMB_LIVE_MODEL (default: first model of the `rawocp` provider in ~/.pi/agent/models.json),
 * OMB_LIVE_THINKING (default `low`), PI_SUBAGENTS_DIR, OMB_LIVE_KEEP=1 keeps the scratch dir.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const realAgent = join(homedir(), ".pi", "agent");
const ps = process.env.PI_SUBAGENTS_DIR || join(realAgent, "npm", "node_modules", "pi-subagents");
const PROVIDER = process.env.OMB_LIVE_PROVIDER || "rawocp";
const THINKING = process.env.OMB_LIVE_THINKING || "low";

function skipReason() {
  if (process.env.OMB_LIVE_PI !== "1") return "opt-in: set OMB_LIVE_PI=1 (needs a live model provider)";
  if (spawnSync("pi", ["--version"], { encoding: "utf8" }).status !== 0) return "pi is not on PATH";
  if (!fs.existsSync(join(ps, "package.json"))) return `pi-subagents is not installed at ${ps}`;
  if (!fs.existsSync(join(realAgent, "models.json"))) return "no ~/.pi/agent/models.json";
  return false;
}
const skip = skipReason();

function modelFor() {
  if (process.env.OMB_LIVE_MODEL) return process.env.OMB_LIVE_MODEL;
  const cfg = JSON.parse(fs.readFileSync(join(realAgent, "models.json"), "utf8"));
  const id = cfg.providers?.[PROVIDER]?.models?.[0]?.id;
  if (!id) throw new Error(`no model for provider ${PROVIDER}`);
  return `${PROVIDER}/${id}`;
}

function scratch(name) {
  const D = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), `omb-live-${name}-`)));
  const agent = join(D, "agent");
  fs.mkdirSync(join(agent, "agents"), { recursive: true });
  fs.mkdirSync(join(D, "project"));
  fs.mkdirSync(join(D, "tmp"));
  const cfg = JSON.parse(fs.readFileSync(join(realAgent, "models.json"), "utf8"));
  const providers = cfg.providers?.[PROVIDER] ? { [PROVIDER]: cfg.providers[PROVIDER] } : {};
  fs.writeFileSync(join(agent, "models.json"), JSON.stringify({ ...cfg, providers }));
  if (fs.existsSync(join(realAgent, "auth.json"))) fs.copyFileSync(join(realAgent, "auth.json"), join(agent, "auth.json"));
  const model = modelFor();
  fs.writeFileSync(join(agent, "agents", "worker.md"), [
    "---", "name: worker", "description: OMB live fixture worker", "tools: read", `model: ${model}`, `thinking: ${THINKING}`,
    "extensions:", `subagentOnlyExtensions: ${join(here, "fixtures", "omb-child.ts")}`,
    "systemPromptMode: replace", "inheritProjectContext: false", "inheritSkills: false", "---",
    "You are a fixture worker. Reply with exactly one word and nothing else.", "",
  ].join("\n"));
  return { D, agent, model };
}

// The test may itself run inside a pi subagent: its PI_SUBAGENT_* markers would make the fixture root a child.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_SUBAGENT_")));

function runPi(s, scenario, timeoutMs) {
  const prompt = `Call the omb_probe tool exactly once with scenario "${scenario}". Then reply with the single word FINISHED.`;
  const r = spawnSync("pi", [
    "--agent-dir", s.agent, "--session-dir", join(s.D, "sessions"), "--no-extensions", "--no-skills", "--no-context-files", "--no-themes", "--offline",
    "-e", join(ps, "src", "extension", "index.ts"), "-e", join(here, "fixtures", "omb-root.ts"),
    "--model", s.model, "--thinking", THINKING, "--tools", "omb_probe,subagent", "-p", prompt,
  ], {
    cwd: join(s.D, "project"), encoding: "utf8", timeout: timeoutMs,
    env: {
      ...cleanEnv(), PI_CODING_AGENT_DIR: s.agent, TMPDIR: join(s.D, "tmp"), OMB_REPO: repo, OMB_PS: ps, OMB_FIXTURE_DIR: s.D,
      OMB_MODEL: s.model, OMB_THINKING: THINKING,
    },
  });
  const outFile = join(s.D, "out.json");
  const out = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : null;
  const evDir = join(s.D, "evidence");
  const evidence = fs.existsSync(evDir) ? fs.readdirSync(evDir).sort().map((f) => JSON.parse(fs.readFileSync(join(evDir, f), "utf8"))) : [];
  const detail = `exit=${r.status} signal=${r.signal}\nstdout=${(r.stdout || "").slice(-1500)}\nstderr=${(r.stderr || "").slice(-1500)}\nout=${JSON.stringify(out, null, 1)}\nevidence=${JSON.stringify(evidence)}`;
  return { r, out, evidence, detail };
}

test("live foreground: the child acknowledges from its own session_start while the parent call is pending; stale and unacked get nothing", { skip, timeout: 300000 }, () => {
  const s = scratch("fg");
  try {
    const { out, evidence, detail } = runPi(s, "foreground", 280000);
    assert.ok(out, `no probe output\n${detail}`);
    assert.equal(out.error, undefined, detail);
    assert.equal(out.versions.runner, "0.34.0");
    assert.equal(out.steps.launch.ok, true, detail);
    assert.equal(out.steps.launch.credit, true, detail);
    assert.equal(evidence.length >= 1, true, `no child evidence\n${detail}`);
    const ev = evidence[0];
    assert.equal(ev.before, "pending", "the pending attempt existed before the child acknowledged");
    assert.equal(ev.ack.ok, true, detail);
    assert.equal(ev.ack.ready, true, detail);
    assert.equal(ev.dispatch.ok, true, "a checked call was permitted while the parent tool call was still pending");
    assert.equal(ev.after.state, "ready");
    assert.equal(ev.after.receipt, null, "no terminal result had been joined yet");
    assert.equal(ev.duplicate, "DUPLICATE");
    assert.equal(ev.wrongFile, "WRONG_FILE");
    assert.equal(out.steps.attempt.state, "completed");
    assert.equal(out.steps.attempt.receipt.credit, true);
    assert.deepEqual([out.steps.rootAfterChildExit.rootState, out.steps.rootAfterChildExit.rootEpoch], ["active", 1], "child exit never deactivates the root");
    assert.equal(out.steps.joinWithoutAck, "NO_ACK");
    assert.equal(out.steps.wrongProfile, "WRONG_PROFILE");
    assert.equal(out.steps.wrongProfileState, "quarantined");
    assert.equal(out.steps.rebind.rootEpoch, 2);
    assert.equal(out.steps.staleJoin, "STALE_EPOCH");
    assert.equal(out.steps.staleLaunch, "STALE_EPOCH");
    assert.equal(out.steps.blocked, true);
  } finally {
    if (process.env.OMB_LIVE_KEEP !== "1") fs.rmSync(s.D, { recursive: true, force: true });
  }
});

test("live detached: two bound pending runs, capture before the runner unlink, one correction on the same child session, notify never credits", { skip, timeout: 900000 }, () => {
  const s = scratch("async");
  try {
    const { out, evidence, detail } = runPi(s, "detached", 880000);
    assert.ok(out, `no probe output\n${detail}`);
    assert.equal(out.error, undefined, detail);
    const st = out.steps;
    assert.equal(st.install.ok, true, detail);
    assert.equal(st.join1.ok, true, detail);
    assert.equal(st.join1.credit, true, detail);
    assert.equal(st.copy1.digest, st.copy1.ledgerDigest, "the copy's bytes are the digest the ledger recorded");
    assert.equal(st.copy1.sourceExists, false, "the stock runner unlinked its own result file after our capture");
    assert.equal(st.duplicateCopy, "DUPLICATE_RESULT_FILES");
    assert.equal(st.atNotify?.count >= 1, true, `the stock runner's real subagent-notify was never delivered to the root session\n${detail}`);
    assert.equal(st.atNotify.slot2.receipt, null, "a real notify granted the unjoined slot no receipt");
    assert.notEqual(st.atNotify.slot2.state, "completed", "a real notify did not complete the unjoined slot");
    assert.equal(st.afterNotifySlot2.receipt, null, "the slot stays unreceipted until the explicit validated join");
    assert.equal(st.waitSlot2.status, "PENDING", "the held slot has no receipt while it is still running");
    assert.equal(st.slot2Mid.receipt, null);
    assert.equal(st.resumeWrongModel, "MODEL_MISMATCH");
    assert.equal(st.resume.ok, true, detail);
    assert.equal(st.resume.generation, 1);
    assert.notEqual(st.identity.handle1, st.identity.handle2, "the runner handle rotated");
    assert.equal(st.identity.child1, st.identity.child2, "the physical child session is the stable identity");
    assert.equal(st.identity.file1, st.identity.file2);
    assert.deepEqual([st.identity.gen1, st.identity.gen2], [0, 1]);
    assert.equal(st.join2.ok, true, detail);
    assert.equal(st.slot2StillPending.receipt, null, "the other bound run was untouched by the first run's join and correction");
    // The stock runner's REAL subagent-notify entries reached the root session; they granted nothing.
    assert.ok(st.atNotify, `no real subagent-notify was observed in the root session\n${detail}`);
    assert.equal(st.atNotify.slot2.receipt, null, "the unjoined slot had no receipt when the real notify arrived");
    assert.notEqual(st.atNotify.slot2.state, "completed");
    assert.equal(st.afterNotifySlot2.receipt, null, "nothing in the notify path wrote a receipt before the explicit join");
    const notifyEntries = fs.readdirSync(join(s.D, "sessions"), { recursive: true }).filter((f) => String(f).endsWith(".jsonl"))
      .flatMap((f) => fs.readFileSync(join(s.D, "sessions", String(f)), "utf8").split("\n")).filter((l) => l.includes('"customType":"subagent-notify"'));
    assert.ok(notifyEntries.length >= 1, "the root session file holds the real notify entries");
    assert.equal(st.join3.ok, true, detail);
    assert.equal(st.join3.credit, true);
    assert.deepEqual([st.rootEnd.rootState, st.rootEnd.rootEpoch], ["active", 1]);
    assert.equal(evidence.length >= 3, true, `expected three child acknowledgements\n${detail}`);
  } finally {
    if (process.env.OMB_LIVE_KEEP !== "1") fs.rmSync(s.D, { recursive: true, force: true });
  }
});
