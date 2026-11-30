#!/usr/bin/env node

/**
 * oh-my-beads Supervisor tests: gate handshake, launcher, pre-flight, wrapper, kill, report numbering,
 * supervisor.* config.
 * Lane S owns this file. Uses its own workspace and OMB_HOME (see test/helpers.mjs).
 *
 * Usage: node test/supervisor.test.mjs
 */

import { execFileSync } from "child_process";
import { join, dirname } from "path";
import { createHash } from "crypto";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync, utimesSync } from "fs";
import {
  __dirname, SCRIPTS_DIR, TEMP_DIR, OMB_HOME, PROJECT_HASH, STATE_DIR, HANDOFFS_DIR,
  setup, resetState, writeState, readState, runScript, runStateBridge,
  test, assert, assertContains, assertNotContains, blockedText, parseOutput, finish,
  FIXED_FIXTURE_CANDIDATE, SLP_SESSION, MASTER, WORKER, WORKER2, SEAT, BVT, BVP, NOKEY, STUB, STUB_ARGV_OUT, writeStub, slpReset, waitFor, post, sendMsg, doReserve, doWrite, planBody, verdictBody, acceptBody, rec, pre, denyText, warnText, acceptedBead, frozenBead,
} from "./helpers.mjs";

// Direct imports of scripts read OMB_HOME from process.env (runScript sets it per child).
process.env.OMB_HOME = OMB_HOME;

setup();

const supMod = await import(join(SCRIPTS_DIR, "supervisor-launch.mjs"));
const cfgMod = await import(join(SCRIPTS_DIR, "config.mjs"));

// ---- Gate handshake and Supervisor launcher ----

console.log("\n=== SLP: Supervisor gate handshake and launcher ===\n");

const GATE_CFG = (extra = {}) => ({ supervisor: { at: ["gate", "round"], bin: STUB, timeoutSec: 30, ...extra } });
const ask = (text, env = {}, shape = "questions") => pre("AskUserQuestion",
  shape === "questions" ? { questions: [{ question: text, options: [] }] } : shape === "question" ? { question: text } : { prompt: text },
  {}, { STUB_MODE: "complete", ...NOKEY, ...env }, { transcript_path: join(TEMP_DIR, "main-transcript.jsonl") });
const supJson = () => JSON.parse(readFileSync(join(STATE_DIR, "supervisor.json"), "utf8"));
const runStatus = (n) => supJson().runs.find((r) => r.n === n)?.status;

test("gate: first line `GATE n` launches a run and denies with the retry text; questions that only quote GATE do not match", () => {
  slpReset(GATE_CFG());
  writeStub();
  assert(denyText(ask("Approve the plan?\nGATE 2 is next")) === "", "quoted GATE on a later line does not trigger");
  assert(denyText(ask("We discussed GATE 1 earlier")) === "", "quoted GATE mid-line does not trigger");
  assert(!existsSync(join(STATE_DIR, "supervisor.json")), "no run started by a quote");
  const t = denyText(ask("GATE 1\nApprove the locked decisions?"));
  assert(/^\[oh-my-beads\] GATE-SUPERVISOR: run 1 started for gate-1-1; retry in 20s \(timeout in 30s\)$/.test(t), t);
  const sj = supJson();
  assert(sj.runs.length === 1 && sj.runs[0].trigger === "gate-1-1" && sj.runs[0].denials === 1 && sj.next_n === 2, JSON.stringify(sj));
  assert(sj.runs[0].report === ".oh-my-beads/history/feat-x/supervisor-1.md", sj.runs[0].report);
  assert(waitFor(() => runStatus(1) === "COMPLETE"), `run completes, status ${runStatus(1)}`);
});

test("gate: a run never takes a report number that already exists on disk (user-run supervise report)", () => {
  slpReset(GATE_CFG());
  writeStub();
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "history", "feat-x"), { recursive: true });
  writeFileSync(join(TEMP_DIR, ".oh-my-beads", "history", "feat-x", "supervisor-1.md"), "manual report\n");
  denyText(ask("GATE 1\nApprove the locked decisions?"));
  const sj = supJson();
  assert(sj.runs[0].n === 2 && sj.runs[0].report === ".oh-my-beads/history/feat-x/supervisor-2.md" && sj.next_n === 3, JSON.stringify(sj));
  assert(readFileSync(join(TEMP_DIR, ".oh-my-beads", "history", "feat-x", "supervisor-1.md"), "utf8") === "manual report\n", "manual report untouched");
  assert(waitFor(() => runStatus(2) === "COMPLETE"), `run completes, status ${runStatus(2)}`);
});

test("gate: the question shape fallbacks (tool_input.question, first string value) are read", () => {
  slpReset(GATE_CFG());
  writeStub();
  assertContains(denyText(ask("GATE 2 1\nplan?", {}, "question")), "gate-2-1", "question");
  slpReset(GATE_CFG());
  assertContains(denyText(ask("GATE 3 4\nnext phase?", {}, "other")), "gate-3-4", "first string value");
  waitFor(() => runStatus(1) === "COMPLETE");
});

test("gate: terminal run allows only when the question names supervisor-<n>.md (P1-Count 0)", () => {
  slpReset(GATE_CFG());
  writeStub();
  ask("GATE 1\nq");
  assert(waitFor(() => runStatus(1) === "COMPLETE"), "complete");
  assertContains(denyText(ask("GATE 1\nq without the path")), "GATE-SUPERVISOR: question must include supervisor-1.md", "path missing");
  assert(denyText(ask("GATE 1\nReport: .oh-my-beads/history/feat-x/supervisor-1.md\nApprove?")) === "", "path present allows");
  assert(supJson().runs.length === 1, "no second run for the same key");
});

test("gate: P1 findings require SUPERVISOR-P1-RESPONSE lines", () => {
  slpReset(GATE_CFG());
  writeStub();
  ask("GATE 1\nq", { STUB_P1: "2" });
  assert(waitFor(() => runStatus(1) === "COMPLETE"), "complete");
  assert(supJson().runs[0].p1 === 2, "P1-Count read from the report");
  const base = "GATE 1\nsee supervisor-1.md\n";
  assertContains(denyText(ask(base)), "GATE-SUPERVISOR: P1 response missing", "none");
  assertContains(denyText(ask(`${base}SUPERVISOR-P1-RESPONSE:\nS1-F1: ACT - fix it`)), "P1 response missing", "one of two");
  assert(denyText(ask(`${base}SUPERVISOR-P1-RESPONSE:\nS1-F1: ACT - fix it\nS1-F2: ESCALATE - user decides`)) === "", "both answered");
});

test("gate: supervisor.at without gate (default [round], or []) never denies or launches", () => {
  slpReset(GATE_CFG());
  writeStub();
  assertContains(denyText(ask("GATE 1\nq")), "GATE-SUPERVISOR", "control: with gate in at the question is denied");
  waitFor(() => runStatus(1) === "COMPLETE");
  slpReset();
  assert(denyText(ask("GATE 1\nq")) === "" && !existsSync(join(STATE_DIR, "supervisor.json")), "default config");
  slpReset({ supervisor: { at: [], bin: STUB } });
  assert(denyText(ask("GATE 1\nq")) === "" && !existsSync(join(STATE_DIR, "supervisor.json")), "empty at");
});

test("gate: missing binary yields a FAILED stub report and an immediate allow (pre-flight)", () => {
  slpReset(GATE_CFG({ bin: "/nonexistent/claude" }));
  assert(denyText(ask("GATE 1\nq")) === "", "allowed at once");
  const run = supJson().runs[0];
  assert(run.status === "FAILED" && /^preflight: binary not found/.test(run.reason), JSON.stringify(run));
  const report = readFileSync(join(TEMP_DIR, run.report), "utf8");
  assert(/^Status: FAILED$/m.test(report) && /^P1-Count: 0$/m.test(report) && /^Reason: preflight:/m.test(report), report);
  assert(denyText(ask("GATE 1\nq again")) === "", "same key stays allowed");
});

test("gate: not logged in (auth status fails, no key) is a pre-flight FAILED; an API key env var passes it", () => {
  slpReset(GATE_CFG());
  writeStub();
  assert(denyText(ask("GATE 1\nq", { STUB_AUTH: "fail" })) === "", "allowed");
  assert(/not logged in/.test(supJson().runs[0].reason), supJson().runs[0].reason);
  slpReset(GATE_CFG());
  const t = denyText(ask("GATE 1\nq", { STUB_AUTH: "fail", ANTHROPIC_API_KEY: "sk-test" }));
  assertContains(t, "GATE-SUPERVISOR: run 1 started", "env var counts as logged in");
  waitFor(() => runStatus(1) === "COMPLETE");
});

test("R-04: `GATE 3 1` and `GATE 3 2` start two runs; the same key reuses one", () => {
  slpReset(GATE_CFG());
  writeStub();
  assertContains(denyText(ask("GATE 3 1\nq", { STUB_MODE: "sleep" })), "run 1 started for gate-3-1", "first");
  assertContains(denyText(ask("GATE 3 2\nq", { STUB_MODE: "sleep" })), "run 2 started for gate-3-2", "second key");
  assertContains(denyText(ask("GATE 3 1\nq", { STUB_MODE: "sleep" })), "run 1 started for gate-3-1", "same key");
  const sj = supJson();
  assert(sj.runs.length === 2 && sj.runs[0].denials === 2 && sj.runs[1].denials === 1, JSON.stringify(sj.runs.map((r) => r.denials)));
  supMod.killRuns(TEMP_DIR, STATE_DIR, "test-cleanup");
});

test("RR-03: a stale wrapper of a deleted supervisor.json cannot end the new run with the same number", () => {
  slpReset(GATE_CFG());
  writeStub();
  ask("GATE 1\nq", { STUB_MODE: "sleep" });
  assert(waitFor(() => supJson().runs[0].pid > 0, 4000), "old pid recorded");
  const oldPid = supJson().runs[0].pid;
  slpReset(GATE_CFG()); // state dir wiped, as between two tests; the old wrapper is still alive
  ask("GATE 1\nq", { STUB_MODE: "sleep" });
  assert(waitFor(() => supJson().runs[0]?.pid > 0, 4000), "new pid recorded");
  assert(supJson().runs[0].pid !== oldPid, "new run has its own child");
  try { process.kill(-oldPid, "SIGKILL"); } catch { process.kill(oldPid, "SIGKILL"); }
  assert(waitFor(() => { try { process.kill(oldPid, 0); return false; } catch { return true; } }, 3000), "old child dead");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); // let the old wrapper conclude
  assert(runStatus(1) === "running", `new run 1 must stay running, got ${runStatus(1)}`);
  supMod.killRuns(TEMP_DIR, STATE_DIR, "test-cleanup");
});

test("gate: denials are capped at ceil(timeoutSec/20); then the run is TIMEOUT and the path/P1 rules apply", () => {
  slpReset(GATE_CFG({ timeoutSec: 40 }));
  writeStub();
  assertContains(denyText(ask("GATE 1\nq", { STUB_MODE: "sleep" })), "retry in 20s (timeout in 40s)", "1");
  assertContains(denyText(ask("GATE 1\nq", { STUB_MODE: "sleep" })), "retry in 20s", "2");
  assertContains(denyText(ask("GATE 1\nq", { STUB_MODE: "sleep" })), "must include supervisor-1.md", "cap reached: terminal rules");
  assert(runStatus(1) === "TIMEOUT", runStatus(1));
  assert(/^Status: TIMEOUT$/m.test(readFileSync(join(TEMP_DIR, supJson().runs[0].report), "utf8")), "TIMEOUT stub");
  assert(denyText(ask("GATE 1\nsupervisor-1.md", { STUB_MODE: "sleep" })) === "", "allowed once the path is named");
});

test("R-05: a stub that sleeps past timeoutSec is killed and the run is TIMEOUT; one that exits 1 is FAILED at once", () => {
  slpReset(GATE_CFG({ timeoutSec: 1 }));
  writeStub();
  ask("GATE 1\nq", { STUB_MODE: "sleep" });
  assert(waitFor(() => supJson().runs[0].pid > 0, 4000), "pid recorded");
  const pid = supJson().runs[0].pid;
  assert(waitFor(() => runStatus(1) === "TIMEOUT", 6000), `TIMEOUT, got ${runStatus(1)}`);
  const report = readFileSync(join(TEMP_DIR, supJson().runs[0].report), "utf8");
  assert(/^Status: TIMEOUT$/m.test(report) && /^Reason: /m.test(report) && /^P1-Count: 0$/m.test(report), report);
  assert(waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 3000), "child process is dead");
  slpReset(GATE_CFG());
  ask("GATE 1\nq", { STUB_MODE: "exit1" });
  assert(waitFor(() => runStatus(1) === "FAILED", 5000), `FAILED, got ${runStatus(1)}`);
  assert(/child exited early/.test(supJson().runs[0].reason) && /^Status: FAILED$/m.test(readFileSync(join(TEMP_DIR, supJson().runs[0].report), "utf8")), "reason and stub");
  slpReset(GATE_CFG());
  ask("GATE 1\nq", { STUB_MODE: "partial" });
  assert(waitFor(() => runStatus(1) === "PARTIAL", 5000), `PARTIAL (header, no END-OF-REPORT), got ${runStatus(1)}`);
  // PR-11: `Status: PARTIAL` with END-OF-REPORT is still PARTIAL.
  slpReset(GATE_CFG());
  ask("GATE 1\nq", { STUB_MODE: "partial-end" });
  assert(waitFor(() => runStatus(1) === "PARTIAL", 5000), `PARTIAL (Status line), got ${runStatus(1)}`);
});

test("PR-06: the Supervisor child gets exact git commands, never a wildcard that accepts --output", () => {
  const argv = supMod.buildArgv({ brief: "b", pluginRoot: "/p", transcript: "/t/x.jsonl", S: "/s", model: "opus", maxBudgetUsd: 1 });
  const rules = argv.filter((a) => a.startsWith("Bash("));
  assert(rules.includes("Bash(git diff --stat)") && rules.includes("Bash(git log --oneline -n 30)") && rules.includes("Bash(git status --short)"), rules.join(" "));
  assert(!rules.some((r) => /^Bash\(git [a-z]+ \*\)$/.test(r)), "no git wildcard");
});

test("PR-14: a feature slug with a path segment is rejected; PR-15: timeoutSec is clamped", () => {
  slpReset();
  writeState({ ...SLP_SESSION(), feature_slug: "../evil" });
  assert(supMod.resolveSlug(TEMP_DIR, STATE_DIR) !== "../evil", "dot-dot slug");
  writeState({ ...SLP_SESSION(), feature_slug: "a/b" });
  assert(supMod.resolveSlug(TEMP_DIR, STATE_DIR) !== "a/b", "slash slug");
  writeState({ ...SLP_SESSION(), feature_slug: "feat-x_1.2" });
  assert(supMod.resolveSlug(TEMP_DIR, STATE_DIR) === "feat-x_1.2", "plain slug");
  slpReset({ supervisor: { timeoutSec: 99999999999 } });
  assert(cfgMod.getSupervisorConfig().timeoutSec === 86400, "clamped");
});


test("W9: the wrapper runs the child with the frozen argv and env", () => {
  slpReset(GATE_CFG());
  writeStub();
  ask("GATE 1\nq");
  assert(waitFor(() => existsSync(STUB_ARGV_OUT) && runStatus(1) === "COMPLETE"), "child ran");
  const { argv, env } = JSON.parse(readFileSync(STUB_ARGV_OUT, "utf8"));
  const has = (...xs) => xs.every((x) => argv.includes(x));
  assert(argv[0] === "-p" && has("--agent", "oh-my-beads:supervisor", "--strict-mcp-config", "--no-session-persistence", "dontAsk", "none", "--allowedTools", "--disallowedTools", "AskUserQuestion", "Agent"), argv.join(" ").slice(0, 400));
  assert(argv[argv.indexOf("--max-turns") + 1] === "25" && argv[argv.indexOf("--model") + 1] === "opus" && argv[argv.indexOf("--max-budget-usd") + 1] === "1" && argv[argv.indexOf("--output-format") + 1] === "json", "limits and model");
  assert(argv.includes("Write(.oh-my-beads/history/*/supervisor-*.md)") && argv.includes("Bash(git diff --stat)") && argv.includes("Bash(br show *)"), "allow list");
  assert(argv[argv.indexOf("--permission-mode") + 1] === "dontAsk" && argv[argv.indexOf("--permission-prompts") + 1] === "none", "permission flags");
  assert(argv.filter((a) => a === "--add-dir").length === 2 && argv.includes(STATE_DIR) && argv.includes(TEMP_DIR), "add-dir transcript dir and state dir");
  const brief = argv[1];
  assertContains(brief, "Report path: " + join(TEMP_DIR, ".oh-my-beads/history/feat-x/supervisor-1.md"), "report path");
  assertContains(brief, `State dir: ${STATE_DIR}`, "state dir");
  assertContains(brief, "Report observations and open questions. Do not give a verdict, do not instruct Peers.", "frozen sentence");
  assert(env.run === "1" && env.role === "supervisor" && env.n === "1" && env.feature === "feat-x" && env.state === STATE_DIR, JSON.stringify(env));
  assert(existsSync(join(STATE_DIR, "supervisor", "1.facts.json")) && existsSync(join(STATE_DIR, "supervisor", "1.pid")), "facts and pid files");
});

test("facts file: carries bead state and the advisory risk facts (4.4), computed never denied", () => {
  slpReset(GATE_CFG());
  writeStub();
  doReserve("bd-1", ["src/a.txt"]); doReserve("bd-1", ["src/b.txt"]);
  doWrite("src/a.txt", "x");
  sendMsg("[REVIEW-PLAN] bd-1", "Round: 1\nBead-Risk: R2\nRisk: R0\nDowngrade-Reason: none\nSeats: none\nReason: short");
  sendMsg("[ROUND-CLOSE] feat-x 1", "Phase: 1\nIs-Final-Phase: true");
  assert(waitFor(() => existsSync(join(STATE_DIR, "supervisor", "1.facts.json"))), "facts written");
  const f = JSON.parse(readFileSync(join(STATE_DIR, "supervisor", "1.facts.json"), "utf8"));
  const b = f.beads.find((x) => x.bead === "bd-1");
  for (const want of ["risk-below-bead-risk", "missing-downgrade-reason", "r0-reason-shorter-than-20", "r0-skip-over-max-files"]) {
    assert(b.risk_facts.includes(want), `${want} in ${JSON.stringify(b.risk_facts)}`);
  }
  assert(f.trigger === "round-1" && f.feature === "feat-x", "header");
  assert(rec("bd-1").status === "frozen", "nothing denied or changed by the facts");
  waitFor(() => runStatus(1) === "COMPLETE");
});

test("[ROUND-CLOSE] launches a run when round is in supervisor.at, once per key, never from a Peer", () => {
  slpReset(GATE_CFG());
  writeStub();
  sendMsg("[ROUND-CLOSE] feat-x 2", "Phase: 2\nIs-Final-Phase: false");
  sendMsg("[ROUND-CLOSE] feat-x 2", "Phase: 2\nIs-Final-Phase: false");
  assert(supJson().runs.length === 1 && supJson().runs[0].trigger === "round-2", JSON.stringify(supJson().runs));
  sendMsg("[ROUND-CLOSE] feat-x 3", "Phase: 3", WORKER);
  assert(supJson().runs.length === 1, "Peer message ignored");
  assert(waitFor(() => runStatus(1) === "COMPLETE"), "complete");
  slpReset({ supervisor: { at: [], bin: STUB } });
  sendMsg("[ROUND-CLOSE] feat-x 1", "Phase: 1");
  assert(!existsSync(join(STATE_DIR, "supervisor.json")), "at [] disables it");
});

test("session-end kills a running Supervisor PID and marks the run FAILED reason=session-end", () => {
  slpReset(GATE_CFG());
  const pid = parseInt(execFileSync("sh", ["-c", "setsid sleep 60 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).trim(), 10);
  assert(pid > 0, "pid");
  mkdirSync(join(STATE_DIR, "supervisor"), { recursive: true });
  writeFileSync(join(STATE_DIR, "supervisor", "1.pid"), String(pid));
  writeFileSync(join(STATE_DIR, "supervisor.json"), JSON.stringify({ next_n: 2, runs: [{ n: 1, trigger: "round-1", status: "running", pid, started_at: "t", ended_at: null, denials: 0, report: ".oh-my-beads/history/feat-x/supervisor-1.md", p1: null }] }));
  runScript("session-end.mjs", { cwd: TEMP_DIR, hook_event_name: "SessionEnd" });
  assert(waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 3000), "process killed");
  const run = supJson().runs[0];
  assert(run.status === "FAILED" && run.reason === "session-end" && run.ended_at, JSON.stringify(run));
  assert(/^Status: FAILED$/m.test(readFileSync(join(TEMP_DIR, run.report), "utf8")), "stub report");
});

// ---- Config, session-start, hooks.json ----

console.log("\n=== SLP: config, session-start, hooks.json ===\n");

test("config: SLP defaults (supervisor.at is [round]) and models.supervisor is opus", () => {
  rmSync(join(OMB_HOME, "config.json"), { force: true });
  const c = cfgMod.loadConfig();
  assert(c.models.supervisor === "opus" && cfgMod.DEFAULT_MODELS.supervisor === "opus" && cfgMod.getModelForRole("supervisor") === "opus", "model");
  assert(JSON.stringify(c.supervisor) === JSON.stringify({ at: ["round"], timeoutSec: 180, maxBudgetUsd: 1, bin: "claude" }), JSON.stringify(c.supervisor));
  assert(JSON.stringify(cfgMod.getSupervisorConfig()) === JSON.stringify(c.supervisor), "getSupervisorConfig");
  assert(cfgMod.getEnforceConfig().doneGate === "deny" && c.review.skipMaxFiles === 1, "enforce and review defaults");
});

test("config: user values merge key by key; invalid values keep the default", () => {
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({
    models: { supervisor: "sonnet" },
    supervisor: { at: ["gate", "round"], timeoutSec: 60, bin: "/opt/claude" },
    enforce: { doneGate: "warn" }, review: { skipMaxFiles: 3 },
  }));
  let c = cfgMod.loadConfig();
  assert(c.models.supervisor === "sonnet" && c.models.worker === "sonnet" && c.models.master === "opus", "models merged");
  assert(JSON.stringify(c.supervisor.at) === '["gate","round"]' && c.supervisor.timeoutSec === 60 && c.supervisor.bin === "/opt/claude" && c.supervisor.maxBudgetUsd === 1, JSON.stringify(c.supervisor));
  assert(c.enforce.doneGate === "warn" && c.review.skipMaxFiles === 3, "enforce and review");
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({
    supervisor: { at: ["bogus"], timeoutSec: -5, maxBudgetUsd: "x", bin: "" }, enforce: { doneGate: "maybe" }, review: { skipMaxFiles: -1 },
  }));
  c = cfgMod.loadConfig();
  assert(JSON.stringify(c.supervisor) === JSON.stringify({ at: ["round"], timeoutSec: 180, maxBudgetUsd: 1, bin: "claude" }) && c.enforce.doneGate === "deny" && c.review.skipMaxFiles === 1, "invalid values fall back");
  writeFileSync(join(OMB_HOME, "config.json"), "{ not json");
  assert(cfgMod.loadConfig().supervisor.at[0] === "round", "invalid JSON returns defaults");
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({ supervisor: { at: [] } }));
  assert(cfgMod.getSupervisorConfig().at.length === 0, "[] turns the Supervisor off");
  rmSync(join(OMB_HOME, "config.json"), { force: true });
});

finish();
