#!/usr/bin/env node

/**
 * oh-my-beads Supervisor tests: gate handshake, launcher, pre-flight, wrapper, kill, report numbering,
 * supervisor.* config.
 * Lane S owns this file. Uses its own workspace and OMB_HOME (see test/helpers.mjs).
 *
 * Usage: node test/supervisor.test.mjs
 */

import { execFileSync, spawnSync } from "child_process";
import { join, dirname } from "path";
import { createHash } from "crypto";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync, utimesSync, chmodSync } from "fs";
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
const auditMod = await import(join(SCRIPTS_DIR, "supervisor-audit.mjs"));

// ---- Gate handshake and Supervisor launcher ----

console.log("\n=== SLP: Supervisor gate handshake and launcher ===\n");

const GATE_CFG = (extra = {}) => ({ supervisor: { at: ["gate", "round"], bin: STUB, timeoutSec: 30, ...extra } });
const ask = (text, env = {}, shape = "questions") => pre("AskUserQuestion",
  shape === "questions" ? { questions: [{ question: text, options: [] }] } : shape === "question" ? { question: text } : { prompt: text },
  {}, { STUB_MODE: "complete", ...NOKEY, ...env }, { transcript_path: join(TEMP_DIR, "main-transcript.jsonl") });
const supJson = () => JSON.parse(readFileSync(join(STATE_DIR, "supervisor.json"), "utf8"));
const runStatus = (n) => supJson().runs.find((r) => r.n === n)?.status;
const isDead = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
// A process the launcher would accept as its child (argv carries `--agent oh-my-beads:supervisor`), or a foreign one.
const spawnBg = (cmd) => parseInt(execFileSync("sh", ["-c", `${cmd} >/dev/null 2>&1 & echo $!`], { encoding: "utf8" }).trim(), 10);
const OUR_CHILD = `setsid "${process.execPath}" -e "setInterval(()=>{},1000)" -- --agent oh-my-beads:supervisor`;
const FOREIGN = "setsid sleep 60";
const hardKill = (pid) => { try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch { /* already dead */ } } };
const writeRuns = (runs, extra = {}) => writeFileSync(join(STATE_DIR, "supervisor.json"), JSON.stringify({ next_n: runs.length + 1, runs, ...extra }));
const runRec = (n, extra = {}) => ({ n, token: `tok-${n}`, trigger: `round-${n}`, status: "running", pid: 0, started_at: new Date().toISOString(), ended_at: null, denials: 0, report: `.oh-my-beads/history/feat-x/supervisor-${n}.md`, p1: null, ...extra });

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
  hardKill(oldPid); // cleanup only: "already dead" is fine, the assertion below is the test
  assert(waitFor(() => { try { process.kill(oldPid, 0); return false; } catch { return true; } }, 3000), "old child dead");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); // let the old wrapper conclude
  assert(runStatus(1) === "running", `new run 1 must stay running, got ${runStatus(1)}`);
  supMod.killRuns(TEMP_DIR, STATE_DIR, "test-cleanup");
});

test("RR-03 cause: a stale wrapper that changes nothing must not write supervisor.json back (it resurrected the old runs and next_n of a deleted file)", () => {
  slpReset(GATE_CFG());
  const file = join(STATE_DIR, "supervisor.json");
  // The stale wrapper of a killed run: read, find its run terminal or its token gone, change nothing.
  const noop = (sup) => { const r = sup.runs.find((x) => x.n === 1); return !r || r.status !== "running" ? false : r; };
  writeRuns([runRec(1, { status: "FAILED", pid: 4242 })]);
  rmSync(file); // the next test's slpReset deletes the file while the stale wrapper still holds its read
  assert(supMod.updateSupervisor(STATE_DIR, noop).ok, "lock taken");
  assert(!existsSync(file), "a no-op update leaves a deleted supervisor.json deleted");
  writeRuns([runRec(1, { status: "FAILED", pid: 4242 })]);
  const stamp = readFileSync(file, "utf8");
  supMod.updateSupervisor(STATE_DIR, noop);
  assert(readFileSync(file, "utf8") === stamp, "a no-op update does not rewrite the file");
  supMod.updateSupervisor(STATE_DIR, (sup) => { sup.runs[0].denials = 3; });
  assert(supJson().runs[0].denials === 3, "a real change is still written");
  rmSync(file);
  supMod.updateSupervisor(STATE_DIR, (sup) => { sup.next_n = 5; });
  assert(supJson().next_n === 5, "a real change creates the file");
  rmSync(file);
  supMod.updateSupervisor(STATE_DIR, (sup) => { sup.next_n = 9; rmSync(join(STATE_DIR, "supervisor.lock"), { recursive: true }); }); // state reset while the update runs
  assert(!existsSync(file), "a change made after the state was reset under the lock is dropped");
});

test("#8: the gate-wait cap is elapsed time since started_at (timeoutSec + 5 s grace), not a count of denials", () => {
  slpReset(GATE_CFG({ timeoutSec: 40 }));
  writeStub();
  const sleepAsk = () => denyText(ask("GATE 1\nq", { STUB_MODE: "sleep" }));
  assertContains(sleepAsk(), "retry in 20s (timeout in 40s)", "1");
  for (let i = 2; i <= 6; i++) assertContains(sleepAsk(), "retry in 20s", `a fast retry loop (denial ${i}) is not capped`);
  assert(supJson().runs[0].denials === 6 && runStatus(1) === "running", JSON.stringify(supJson().runs[0]));
  assert(waitFor(() => supJson().runs[0].pid > 0, 4000), "pid recorded");
  const pid = supJson().runs[0].pid;
  const backdate = (ms) => supMod.updateSupervisor(STATE_DIR, (sup) => { sup.runs[0].started_at = new Date(Date.now() - ms).toISOString(); });
  backdate(42_000);
  assertContains(sleepAsk(), "retry in 20s", "past timeoutSec but inside the 5 s grace");
  backdate(46_000);
  assertContains(sleepAsk(), "must include supervisor-1.md", "elapsed: terminal rules apply");
  assert(runStatus(1) === "TIMEOUT" && /gate wait cap of 40s elapsed/.test(supJson().runs[0].reason), JSON.stringify(supJson().runs[0]));
  assert(/^Status: TIMEOUT$/m.test(readFileSync(join(TEMP_DIR, supJson().runs[0].report), "utf8")), "TIMEOUT stub");
  assert(waitFor(() => isDead(pid), 3000), "child killed by the cap");
  assert(denyText(ask("GATE 1\nsupervisor-1.md", { STUB_MODE: "sleep" })) === "", "allowed once the path is named");
});

test("#8: an unreadable started_at counts as elapsed, so the gate is never stranded", () => {
  slpReset(GATE_CFG());
  writeRuns([runRec(1, { trigger: "gate-1-1", started_at: "not-a-date" })]);
  assertContains(denyText(ask("GATE 1\nq")), "must include supervisor-1.md", "capped at once");
  assert(runStatus(1) === "TIMEOUT", runStatus(1));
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

test("#10: --add-dir gets only <S>/supervisor/<n>/transcripts, a copy of the .jsonl transcripts, never the real transcript directory", () => {
  const argv = supMod.buildArgv({ brief: "b", pluginRoot: "/p", transcriptsDir: "/s/supervisor/3/transcripts", S: "/s", model: "opus", maxBudgetUsd: 1 });
  const dirs = argv.flatMap((a, i) => (a === "--add-dir" ? [argv[i + 1]] : []));
  assert(JSON.stringify(dirs) === JSON.stringify(["/s/supervisor/3/transcripts", "/s"]), dirs.join(","));
  assert(supMod.buildArgv({ brief: "b", pluginRoot: "/p", S: "/s", model: "opus", maxBudgetUsd: 1 }).filter((a) => a === "--add-dir").length === 1, "no copies: state dir only");
  slpReset(GATE_CFG());
  writeStub();
  const peerDir = join(TEMP_DIR, "peer-transcripts");
  mkdirSync(peerDir, { recursive: true });
  writeFileSync(join(TEMP_DIR, "main-transcript.jsonl"), "main line\n");
  writeFileSync(join(peerDir, "agent-a.jsonl"), "peer line\n");
  writeFileSync(join(peerDir, "notes.txt"), "not a transcript\n");
  writeFileSync(join(STATE_DIR, "subagent-tracking.json"), JSON.stringify({ agents: [
    { transcript_path: join(peerDir, "agent-a.jsonl") }, { transcript_path: join(peerDir, "notes.txt") }, { transcript_path: join(peerDir, "gone.jsonl") },
  ] }));
  ask("GATE 1\nq");
  assert(waitFor(() => existsSync(STUB_ARGV_OUT) && runStatus(1) === "COMPLETE"), "child ran");
  const child = JSON.parse(readFileSync(STUB_ARGV_OUT, "utf8")).argv;
  const tdir = join(STATE_DIR, "supervisor", "1", "transcripts");
  const added = child.flatMap((a, i) => (a === "--add-dir" ? [child[i + 1]] : []));
  assert(JSON.stringify(added) === JSON.stringify([tdir, STATE_DIR]), `add-dir ${added.join(",")}`);
  const copies = readdirSync(tdir).sort();
  assert(copies.length === 2 && readFileSync(join(tdir, copies[0]), "utf8") === "main line\n" && readFileSync(join(tdir, copies[1]), "utf8") === "peer line\n", copies.join(","));
  const brief = child[1];
  assert(brief.includes(join(tdir, copies[0])) && brief.includes(join(tdir, copies[1])), "brief lists the copies");
  assert(!brief.includes(join(peerDir, "agent-a.jsonl")) && !brief.includes(join(TEMP_DIR, "main-transcript.jsonl")), "brief does not list the originals");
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


test("BUG-1: the report write is allowed by an Edit rule on the supervisor-<n>.md glob only (a Write(<glob>) rule is denied by Claude Code 2.1.332)", () => {
  const argv = supMod.buildArgv({ brief: "b", pluginRoot: "/p", S: "/s", model: "opus", maxBudgetUsd: 1 });
  const from = argv.indexOf("--allowedTools") + 1;
  const allowed = argv.slice(from, argv.findIndex((a, i) => i >= from && a.startsWith("--")));
  const GLOB = ".oh-my-beads/history/*/supervisor-*.md";
  assert(allowed.includes(`Edit(${GLOB})`), `Edit rule on the report glob: ${allowed.join(" | ")}`);
  assert(!allowed.some((a) => a.startsWith("Write")), `no Write rule (denied in 2.1.332, and a bare Write would be broad): ${allowed.join(" | ")}`);
  assert(allowed.filter((a) => /^(?:Edit|MultiEdit|NotebookEdit)\b/.test(a)).every((a) => a === `Edit(${GLOB})`), "the only file-write rule is the report glob");
  assert(allowed.filter((a) => a.startsWith("Bash")).every((a) => !/[<>|;&]|tee|--output|\brm\b|\bcp\b|\bmv\b/.test(a)), "no Bash write path");
});

test("W9: the wrapper runs the child with the frozen argv and env", () => {
  slpReset(GATE_CFG());
  writeStub();
  writeFileSync(join(TEMP_DIR, "main-transcript.jsonl"), "{}\n");
  ask("GATE 1\nq");
  assert(waitFor(() => existsSync(STUB_ARGV_OUT) && runStatus(1) === "COMPLETE"), "child ran");
  const { argv, env } = JSON.parse(readFileSync(STUB_ARGV_OUT, "utf8"));
  const has = (...xs) => xs.every((x) => argv.includes(x));
  assert(argv[0] === "-p" && has("--agent", "oh-my-beads:supervisor", "--strict-mcp-config", "--no-session-persistence", "dontAsk", "none", "--allowedTools", "--disallowedTools", "AskUserQuestion", "Agent"), argv.join(" ").slice(0, 400));
  assert(argv[argv.indexOf("--max-turns") + 1] === "25" && argv[argv.indexOf("--model") + 1] === "sonnet" && argv[argv.indexOf("--max-budget-usd") + 1] === "1" && argv[argv.indexOf("--output-format") + 1] === "json", "limits and model");
  assert(argv.includes("Edit(.oh-my-beads/history/feat-x/supervisor-1.md)") && !argv.includes("Edit(.oh-my-beads/history/*/supervisor-*.md)") && argv.includes("Bash(git diff --stat)") && argv.includes("Bash(br show *)"), "allow list pins exact report path");
  assert(argv[argv.indexOf("--permission-mode") + 1] === "dontAsk" && argv[argv.indexOf("--permission-prompts") + 1] === "none", "permission flags");
  assert(argv.filter((a) => a === "--add-dir").length === 2 && argv.includes(STATE_DIR) && argv.includes(join(STATE_DIR, "supervisor", "1", "transcripts")) && !argv.includes(TEMP_DIR), "add-dir: the run's transcript copies and the state dir");
  const brief = argv[1];
  assertContains(brief, "Report path: " + join(TEMP_DIR, ".oh-my-beads/history/feat-x/supervisor-1.md"), "report path");
  assertContains(brief, `State dir: ${STATE_DIR}`, "state dir");
  assertContains(brief, "Report observations and open questions. Do not give a verdict, do not instruct Peers.", "frozen sentence");
  assert(env.run === "1" && env.role === "supervisor" && env.n === "1" && env.feature === "feat-x" && env.state === STATE_DIR, JSON.stringify(env));
  assert(existsSync(join(STATE_DIR, "supervisor", "1.facts.json")) && existsSync(join(STATE_DIR, "supervisor", "1.pid")), "facts and pid files");
});

test("#9: a pid that is not our Supervisor child (reused by a foreign process) is never killed; ours is", () => {
  slpReset(GATE_CFG());
  mkdirSync(join(STATE_DIR, "supervisor"), { recursive: true });
  const foreign = spawnBg(FOREIGN);
  const foreign2 = spawnBg(FOREIGN);
  const ours = spawnBg(OUR_CHILD);
  try {
    writeFileSync(join(STATE_DIR, "supervisor", "2.pid"), String(foreign2)); // pid only in the pid file
    writeRuns([runRec(1, { pid: foreign }), runRec(2), runRec(3, { pid: ours })]);
    assert(supMod.killRuns(TEMP_DIR, STATE_DIR, "test-cleanup") === 1, "only the Supervisor child gets a signal");
    assert(waitFor(() => isDead(ours), 3000), "our child is killed");
    assert(!isDead(foreign) && !isDead(foreign2), "foreign pids survive (run.pid and pid file)");
    assert(supJson().runs.every((r) => r.status === "FAILED"), "the runs are still ended");
  } finally { hardKill(foreign); hardKill(foreign2); hardKill(ours); }
});

// PR3-07: on the old code (c4d2e8d) this test failed only because `isSupervisorChild` was not exported yet: that shows the export is new,
// not that the old kill was wrong. The behavior it pins: a pid whose command line is not our Supervisor child is never signalled.
test("#9: isSupervisorChild reads /proc, falls back to ps, and says no when neither can be read", () => {
  const ours = spawnBg(OUR_CHILD), foreign = spawnBg(FOREIGN);
  const deadPid = spawnBg("true");
  const oldPath = process.env.PATH;
  try {
    assert(waitFor(() => isDead(deadPid), 3000), "short process is gone");
    assert(supMod.isSupervisorChild(ours) && !supMod.isSupervisorChild(foreign) && !supMod.isSupervisorChild(deadPid), "/proc");
    assert(supMod.isSupervisorChild(ours, "/nonexistent-proc") && !supMod.isSupervisorChild(foreign, "/nonexistent-proc"), "ps fallback");
    process.env.PATH = "/nonexistent-bin";
    assert(!supMod.isSupervisorChild(ours, "/nonexistent-proc"), "neither readable: no kill");
  } finally { process.env.PATH = oldPath; hardKill(ours); hardKill(foreign); }
});

test("#5: --reserve under the supervisor.json lock: 8 racing reservations get 8 different numbers; a gate run and a later reserve never reuse one", () => {
  slpReset(GATE_CFG());
  writeStub();
  const cli = join(SCRIPTS_DIR, "supervisor-launch.mjs");
  const reserve = (n) => execFileSync("sh", ["-c", `for i in $(seq 1 ${n}); do "${process.execPath}" "${cli}" --reserve --state-dir "${STATE_DIR}" --cwd "${TEMP_DIR}" & done; wait`], { encoding: "utf8", env: { ...process.env, OMB_HOME } })
    .trim().split("\n").map((l) => JSON.parse(l));
  const got = reserve(8);
  assert(JSON.stringify(got.map((r) => r.n).sort((a, b) => a - b)) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8]), JSON.stringify(got));
  assert(got.every((r) => r.report === `.oh-my-beads/history/feat-x/supervisor-${r.n}.md`) && supJson().next_n === 9, JSON.stringify(supJson()));
  assertContains(denyText(ask("GATE 1\nq")), "run 9 started", "a hook run takes the next number");
  mkdirSync(join(TEMP_DIR, ".oh-my-beads", "history", "feat-x"), { recursive: true });
  writeFileSync(join(TEMP_DIR, ".oh-my-beads", "history", "feat-x", "supervisor-10.md"), "manual\n");
  assert(reserve(1)[0].n === 11, "a number whose report exists is skipped");
  assert(waitFor(() => runStatus(9) === "COMPLETE"), "run completes");
  const bad = spawnSync(process.execPath, [cli, "--reserve"], { encoding: "utf8", env: { ...process.env, OMB_HOME, OMB_STATE_DIR: "" } });
  assert(bad.status === 1 && bad.stdout === "", "no state dir: exit 1, nothing printed");
});

test("#11: an ok pre-flight is cached 60 s in supervisor.json (per bin); a failed probe is never cached", () => {
  const PF = join(TEMP_DIR, "counting-claude.sh"), COUNT = join(TEMP_DIR, "auth-count.txt");
  const probes = () => (existsSync(COUNT) ? readFileSync(COUNT, "utf8").trim().split("\n").filter(Boolean).length : 0);
  slpReset(GATE_CFG({ bin: PF }));
  writeStub();
  rmSync(COUNT, { force: true });
  writeFileSync(PF, `#!/bin/sh\nif [ "$1" = auth ]; then echo x >> "${COUNT}"; [ "$STUB_AUTH" = fail ] && exit 1; exit 0; fi\nexec "${STUB}" "$@"\n`, { mode: 0o755 });
  assert(denyText(ask("GATE 1\nq", { STUB_AUTH: "fail" })) === "" && probes() === 1, "failed probe: allowed, probed once");
  assert(supJson().preflight === undefined, "a failed probe is not cached");
  assertContains(denyText(ask("GATE 2\nq")), "run 2 started", "second key probes again and passes");
  assert(probes() === 2 && supJson().preflight?.ok === true && supJson().preflight.bin === PF, JSON.stringify(supJson().preflight));
  assertContains(denyText(ask("GATE 3 1\nq")), "run 3 started", "third key");
  assertContains(denyText(ask("GATE 3 2\nq", { STUB_AUTH: "fail" })), "run 4 started", "cached ok: the probe is skipped, so its failure is not seen");
  assert(probes() === 2, `no probe inside 60 s, got ${probes()}`);
  supMod.updateSupervisor(STATE_DIR, (sup) => { sup.preflight.at -= 61_000; });
  assertContains(denyText(ask("GATE 3 3\nq")), "run 5 started", "expired cache");
  assert(probes() === 3, `expired cache probes again, got ${probes()}`);
  assert(supMod.cachedPreflight(supJson(), PF) && !supMod.cachedPreflight(supJson(), "/other/claude") && !supMod.cachedPreflight({ preflight: { ok: false, bin: PF, at: Date.now() } }, PF) && !supMod.cachedPreflight({}, PF), "keyed on bin, ok only");
  assert(waitFor(() => [3, 4, 5].every((n) => runStatus(n) === "COMPLETE")), "runs complete");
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

test("[ROUND-CLOSE] runs deterministic audit on clean round under default hybrid mode, once per key, never from a Peer", () => {
  slpReset(GATE_CFG());
  writeStub();
  sendMsg("[ROUND-CLOSE] feat-x 2", "Phase: 2\nIs-Final-Phase: false");
  sendMsg("[ROUND-CLOSE] feat-x 2", "Phase: 2\nIs-Final-Phase: false");
  assert(supJson().runs.length === 1 && supJson().runs[0].trigger === "round-2", JSON.stringify(supJson().runs));
  assert(supJson().runs[0].status === "COMPLETE" && supJson().runs[0].engine === "deterministic", JSON.stringify(supJson().runs[0]));
  assert(!existsSync(STUB_ARGV_OUT), "clean round in hybrid mode does not spawn LLM");
  sendMsg("[ROUND-CLOSE] feat-x 3", "Phase: 3", WORKER);
  assert(supJson().runs.length === 1, "Peer message ignored");
  slpReset({ supervisor: { at: [], bin: STUB } });
  sendMsg("[ROUND-CLOSE] feat-x 1", "Phase: 1");
  assert(!existsSync(join(STATE_DIR, "supervisor.json")), "at [] disables it");
});

test("session-end kills a running Supervisor PID and marks the run FAILED reason=session-end", () => {
  slpReset(GATE_CFG());
  const pid = spawnBg(OUR_CHILD);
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

test("config: SLP defaults (supervisor.at is [round]), balanced models.supervisor is sonnet, profile max is opus", () => {
  rmSync(join(OMB_HOME, "config.json"), { force: true });
  const c = cfgMod.loadConfig();
  assert(c.profile === "balanced" && c.models.supervisor === "sonnet" && cfgMod.DEFAULT_MODELS.supervisor === "sonnet" && cfgMod.getModelForRole("supervisor") === "sonnet", "balanced default model");
  assert(JSON.stringify(c.supervisor) === JSON.stringify({ at: ["round"], mode: "hybrid", timeoutSec: 180, maxBudgetUsd: 1, bin: "claude" }), JSON.stringify(c.supervisor));
  assert(JSON.stringify(cfgMod.getSupervisorConfig()) === JSON.stringify(c.supervisor), "getSupervisorConfig");
  assert(cfgMod.getEnforceConfig().doneGate === "deny" && c.review.skipMaxFiles === 1, "enforce and review defaults");
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({ profile: "max" }));
  const maxCfg = cfgMod.loadConfig();
  assert(maxCfg.profile === "max" && maxCfg.models.supervisor === "opus" && cfgMod.getModelForRole("supervisor") === "opus", "max profile supervisor is opus");
  rmSync(join(OMB_HOME, "config.json"), { force: true });
});

test("config: user values merge key by key; invalid values keep the default", () => {
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({
    models: { supervisor: "opus" },
    supervisor: { at: ["gate", "round"], mode: "always", timeoutSec: 60, bin: "/opt/claude" },
    enforce: { doneGate: "warn" }, review: { skipMaxFiles: 3 },
  }));
  let c = cfgMod.loadConfig();
  assert(c.models.supervisor === "opus" && c.models.worker === "sonnet" && c.models.master === "sonnet", "models merged");
  assert(JSON.stringify(c.supervisor.at) === '["gate","round"]' && c.supervisor.mode === "always" && c.supervisor.timeoutSec === 60 && c.supervisor.bin === "/opt/claude" && c.supervisor.maxBudgetUsd === 1, JSON.stringify(c.supervisor));
  assert(c.enforce.doneGate === "warn" && c.review.skipMaxFiles === 3, "enforce and review");
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({
    supervisor: { at: ["bogus"], mode: "bogus", timeoutSec: -5, maxBudgetUsd: "x", bin: "" }, enforce: { doneGate: "maybe" }, review: { skipMaxFiles: -1 },
  }));
  c = cfgMod.loadConfig();
  assert(JSON.stringify(c.supervisor) === JSON.stringify({ at: ["round"], mode: "hybrid", timeoutSec: 180, maxBudgetUsd: 1, bin: "claude" }) && c.enforce.doneGate === "deny" && c.review.skipMaxFiles === 1, "invalid values fall back");
  writeFileSync(join(OMB_HOME, "config.json"), "{ not json");
  assert(cfgMod.loadConfig().supervisor.at[0] === "round", "invalid JSON returns defaults");
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({ supervisor: { at: [] } }));
  assert(cfgMod.getSupervisorConfig().at.length === 0, "[] turns the Supervisor off");
  rmSync(join(OMB_HOME, "config.json"), { force: true });
});

// ---- AUD-15 regression tests ----

console.log("\n=== AUD-15: Supervisor TIMEOUT/PARTIAL, spawn error, manual P1, GATE_RE, hygiene, PID race ===\n");

test("AUD-15 #1: a PARTIAL report with P1 findings that hits timeoutSec is preserved on disk and enforced at the gate", () => {
  const PARTIAL_TIMEOUT_BIN = join(TEMP_DIR, "partial-timeout-claude.mjs");
  writeFileSync(PARTIAL_TIMEOUT_BIN, `#!/usr/bin/env node
import { writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";
const a = process.argv.slice(2);
if (a[0] === "auth") process.exit(0);
const path = /^Report path: (.+)$/m.exec(a[1])[1];
const n = /supervisor-(\\d+)\\.md/.exec(path)[1];
mkdirSync(dirname(path), { recursive: true });
writeFileSync(path, [
  "Supervisor-Report: " + n,
  "Trigger: gate-1-1",
  "Feature: feat-x",
  "Status: PARTIAL",
  "P1-Count: 1",
  "P2-Count: 0",
  "P3-Count: 0",
  "## Findings",
  "### S" + n + "-F1 P1 AP-2",
  "Trigger: write outside reservation",
  "",
].join("\\n"));
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  slpReset(GATE_CFG({ bin: PARTIAL_TIMEOUT_BIN, timeoutSec: 1 }));
  assertContains(denyText(ask("GATE 1\nq")), "run 1 started", "started");
  assert(waitFor(() => runStatus(1) === "PARTIAL", 6000), `expected PARTIAL after timeout, got ${runStatus(1)}`);
  const run = supJson().runs[0];
  assert(run.p1 === 1, `P1-Count must stay 1, got ${run.p1}`);
  const report = readFileSync(join(TEMP_DIR, run.report), "utf8");
  assert(/^P1-Count: 1$/m.test(report) && report.includes("### S1-F1 P1 AP-2"), `partial report was clobbered:\n${report}`);
  assertContains(denyText(ask("GATE 1\nsupervisor-1.md\nApprove?")), "P1 response missing", "P1 still enforced at gate");
  assert(denyText(ask("GATE 1\nsupervisor-1.md\nSUPERVISOR-P1-RESPONSE:\nS1-F1: ACT - fixed")) === "", "P1 answered allows gate");
});

test("AUD-15 #2: synchronous spawn error in startRun() returns started: false and gateCheck() does not stall", () => {
  slpReset(GATE_CFG());
  writeStub();
  const throwingHost = {
    env: { ...process.env, OMB_HOME, ANTHROPIC_API_KEY: "sk-test" },
    projectDir: TEMP_DIR,
    now: () => Date.now(),
    spawnSync: () => ({ status: 0 }),
    spawn: () => { throw new Error("EAGAIN simulated"); },
  };
  const r = supMod.startRun({ cwd: TEMP_DIR, S: STATE_DIR, trigger: "gate-1-1", cfg: GATE_CFG().supervisor, host: throwingHost });
  assert(r && r.started === false && r.run.status === "FAILED", JSON.stringify(r));
  assert(/launch error: EAGAIN simulated/.test(r.run.reason), r.run.reason);
  // Calling gateCheck() on a fresh gate with the same throwing host must allow immediately, never retry-loop.
  const g = supMod.gateCheck({
    cwd: TEMP_DIR, S: STATE_DIR,
    toolInput: { questions: [{ question: "GATE 2\nApprove?" }] },
    cfg: GATE_CFG().supervisor, host: throwingHost,
  });
  assert(g.allow === true, `gateCheck must not stall on spawn error: ${JSON.stringify(g)}`);
  // Retrying the same failed gate also allows immediately.
  const g2 = supMod.gateCheck({
    cwd: TEMP_DIR, S: STATE_DIR,
    toolInput: { questions: [{ question: "GATE 2\nApprove?" }] },
    cfg: GATE_CFG().supervisor, host: throwingHost,
  });
  assert(g2.allow === true, `retry of launch-failed gate must allow: ${JSON.stringify(g2)}`);
});

test("AUD-15 #3 & #4: manual /supervise reports with P1s are gate-enforced and require distinct S<n>-F<k> IDs per report", () => {
  slpReset(GATE_CFG());
  writeStub();
  // Reserve 3 manual reports; write supervisor-3.md with P1-Count: 2 (leave 1 and 2 unwritten, e.g. relay-only).
  supMod.reserveNumber(TEMP_DIR, STATE_DIR);
  supMod.reserveNumber(TEMP_DIR, STATE_DIR);
  const manual3 = supMod.reserveNumber(TEMP_DIR, STATE_DIR);
  assert(manual3 && manual3.n === 3, JSON.stringify(manual3));
  assert(supJson().runs.some((r) => r.n === 3 && r.status === "MANUAL"), "MANUAL entry recorded");
  mkdirSync(dirname(join(TEMP_DIR, manual3.report)), { recursive: true });
  writeFileSync(join(TEMP_DIR, manual3.report), [
    "Supervisor-Report: 3",
    "Trigger: manual",
    "Feature: feat-x",
    "Status: COMPLETE",
    "P1-Count: 2",
    "P2-Count: 0",
    "P3-Count: 0",
    "## Findings",
    "### S3-F1 P1 AP-2",
    "### S3-F2 P1 AP-3",
    "END-OF-REPORT",
    "",
  ].join("\n"));

  // killRuns() must not clobber MANUAL entries.
  supMod.killRuns(TEMP_DIR, STATE_DIR, "cancel");
  assert(supJson().runs.find((r) => r.n === 3)?.status === "MANUAL", "MANUAL status preserved across killRuns");

  // Trigger GATE 1 (gets n=4, P1-Count: 0).
  assertContains(denyText(ask("GATE 1\nq")), "run 4 started", "gate run starts as n=4");
  assert(waitFor(() => runStatus(4) === "COMPLETE"), "gate run completes");

  const base = "GATE 1\nsupervisor-4.md\n";
  // Missing response -> denied.
  assertContains(denyText(ask(base)), "P1 response missing", "manual P1 enforced");
  // Duplicate finding ID S3-F1 repeated twice -> denied.
  assertContains(denyText(ask(`${base}SUPERVISOR-P1-RESPONSE:\nS3-F1: REJECT - dup1\nS3-F1: ACT - dup2`)), "P1 response missing", "duplicate finding ID rejected");
  // Wrong report number S1-F1, S1-F2 -> denied.
  assertContains(denyText(ask(`${base}SUPERVISOR-P1-RESPONSE:\nS1-F1: ACT - wrong\nS1-F2: ACT - wrong`)), "P1 response missing", "wrong report number rejected");
  // Two distinct finding IDs for report 3 -> allowed.
  assert(denyText(ask(`${base}SUPERVISOR-P1-RESPONSE:\nS3-F1: ACT - fix1\nS3-F2: ESCALATE - user`)) === "", "distinct S3-F1 and S3-F2 allowed");
  assert(supJson().runs.find((r) => r.n === 3)?.answered === true, "manual report marked answered after valid response");
});

test("AUD-15 #5: parseGate handles markdown headings/bold and alphanumeric/phase tokens (GATE 3 A vs B, GATE 3 Phase 2)", () => {
  assert(supMod.parseGate("**GATE 1**\nApprove?")?.key === "gate-1-1", "**GATE 1**");
  assert(supMod.parseGate("## GATE 1\nApprove?")?.key === "gate-1-1", "## GATE 1");
  assert(supMod.parseGate("### **GATE 2**\nPlan?")?.key === "gate-2-1", "### **GATE 2**");
  assert(supMod.parseGate("**GATE 3 A**\nPhase A?")?.key === "gate-3-a", "**GATE 3 A**");
  assert(supMod.parseGate("**GATE 3 B**\nPhase B?")?.key === "gate-3-b", "**GATE 3 B**");
  assert(supMod.parseGate("GATE 3 Phase 2\nNext?")?.key === "gate-3-phase-2", "GATE 3 Phase 2");
  assert(supMod.parseGate("GATE 3 1A\nNext?")?.key === "gate-3-1a", "GATE 3 1A");
  assert(supMod.parseGate("GATE 1 Approve the plan?")?.key === "gate-1-1", "GATE 1 Approve...");
  assert(supMod.parseGate("We discussed GATE 1 earlier") === null, "mid-line quote stays null");
  assert(supMod.parseGate("Approve?\nGATE 2 is next") === null, "later-line quote stays null");
  assert(supMod.parseGate("GATE 10") === null, "GATE 10 stays null");
});

test("AUD-15 #6: buildArgv pins Edit to exact report path when slug & n are provided; riskFacts emits risk-missing and risk-invalid", () => {
  const argv = supMod.buildArgv({ brief: "b", pluginRoot: "/p", S: "/s", model: "opus", maxBudgetUsd: 1, slug: "feat-y", n: 7 });
  assert(argv.includes("Edit(.oh-my-beads/history/feat-y/supervisor-7.md)"), `pinned Edit rule: ${argv.join(" ")}`);
  assert(!argv.includes("Edit(.oh-my-beads/history/*/supervisor-*.md)"), "wildcard glob not used when slug & n given");
  assert(supMod.riskFacts({ risk: "", seats: [] }, 1).includes("risk-missing"), "empty risk -> risk-missing");
  assert(supMod.riskFacts({ seats: [] }, 1).includes("risk-missing"), "undefined risk -> risk-missing");
  assert(supMod.riskFacts({ risk: "R9", seats: [] }, 1).includes("risk-invalid"), "unknown risk -> risk-invalid");
});

test("AUD-15 #7: agents/supervisor.md defines AP-1..AP-8 inline and documents headless vs interactive Bash commands", () => {
  const agentMd = readFileSync(join(dirname(SCRIPTS_DIR), "agents", "supervisor.md"), "utf8");
  for (const ap of ["AP-1", "AP-2", "AP-3", "AP-4", "AP-5", "AP-6", "AP-7", "AP-8"]) {
    assert(agentMd.includes(ap), `agents/supervisor.md missing ${ap}`);
  }
  assert(agentMd.includes("state-bridge.cjs") && agentMd.includes("--reserve"), "agents/supervisor.md documents interactive supervise Bash commands");
  assert(agentMd.includes("forged-verdict") && agentMd.includes("late-phase-seat"), "preserves forged-verdict and late-phase-seat");
});

test("AUD-15 #8: killRuns() cancels a just-started run via wrapper_pid and runWrapper() aborts before spawning claude -p", () => {
  slpReset(GATE_CFG());
  writeStub();
  // Case A: runWrapper() sees cancellation before spawning claude -p -> never invokes spawn.
  writeRuns([runRec(1, { status: "FAILED", token: "tok-1", trigger: "gate-1-1" })]);
  let spawnCalled = false;
  const code = supMod.runWrapper(1, null, {
    projectDir: TEMP_DIR,
    env: { ...process.env, OMB_HOME, OMB_STATE_DIR: STATE_DIR, OMB_FEATURE: "feat-x", OMB_RUN_TOKEN: "tok-1" },
    spawn: () => { spawnCalled = true; throw new Error("must not spawn"); },
  });
  assert(code === 0 && !spawnCalled, "cancelled runWrapper never spawns claude -p");

  // Case B: live startRun() via hook records wrapper_pid immediately; killRuns() cancels it without leaving an orphaned child.
  slpReset(GATE_CFG());
  writeStub();
  assertContains(denyText(ask("GATE 1\nq", { STUB_MODE: "sleep" })), "run 1 started", "gate run started");
  const wpid = supJson().runs[0].wrapper_pid;
  assert(wpid > 0, `wrapper_pid recorded immediately: ${JSON.stringify(supJson().runs[0])}`);
  supMod.killRuns(TEMP_DIR, STATE_DIR, "cancel-race");
  assert(runStatus(1) === "FAILED" && supJson().runs[0].reason === "cancel-race", JSON.stringify(supJson().runs[0]));
  assert(waitFor(() => isDead(wpid), 3000), "wrapper process killed");
  const childPid = supJson().runs[0].pid;
  if (childPid > 0) assert(waitFor(() => isDead(childPid), 3000), "child process killed if already spawned");
});

// ---- OPT-05: Hybrid deterministic Supervisor rule-engine ----

console.log("\n=== OPT-05: Hybrid deterministic Supervisor ($0 rule-engine + conditional LLM escalation) ===\n");

const setBatchVerifier = (k = "1", entry = { result: "APPROVE", commands_ok: true }) => {
  const hp = join(STATE_DIR, "hook-health.json");
  const h = existsSync(hp) ? JSON.parse(readFileSync(hp, "utf8")) : { msg_seen: 0 };
  h.batch_verifiers = { ...(h.batch_verifiers || {}), [String(k)]: entry };
  writeFileSync(hp, JSON.stringify(h));
};

test("OPT-05 #1: clean [ROUND-CLOSE] in hybrid mode with missing claude binary writes facts + W5 COMPLETE report at $0 with zero LLM spawn", () => {
  slpReset(GATE_CFG({ bin: "/nonexistent/claude", mode: "hybrid" }));
  acceptedBead("bd-clean");
  setBatchVerifier("1");
  sendMsg("[ROUND-CLOSE] feat-x 1", "Phase: 1\nIs-Final-Phase: true");
  const sj = supJson();
  assert(sj.runs.length === 1, JSON.stringify(sj));
  const run = sj.runs[0];
  assert(run.status === "COMPLETE" && run.engine === "deterministic" && run.p1 === 0 && run.pid === 0, JSON.stringify(run));
  assert(existsSync(join(STATE_DIR, "supervisor", "1.facts.json")), "facts.json persisted on disk");
  const report = readFileSync(join(TEMP_DIR, run.report), "utf8");
  assert(/^Supervisor-Report: 1$/m.test(report), "header");
  assert(/^Engine: deterministic$/m.test(report), "engine header");
  assert(/^Status: COMPLETE$/m.test(report), "COMPLETE status");
  assert(/^P1-Count: 0$/m.test(report), "P1-Count: 0");
  assert(report.includes("END-OF-REPORT"), "END-OF-REPORT marker");
  const cls = supMod.classifyReport(TEMP_DIR, run.report, 1);
  assert(cls.status === "COMPLETE" && cls.p1 === 0, JSON.stringify(cls));
  assert(!existsSync(STUB_ARGV_OUT), "no claude -p spawned");
});

test("OPT-05 #2: [ROUND-CLOSE] with review_voided or missing-downgrade-reason in hybrid mode escalates to preflight + headless LLM with findings in facts.json", () => {
  slpReset(GATE_CFG({ mode: "hybrid" }));
  writeStub();
  frozenBead("bd-void");
  doWrite("src/bd-void.txt", "changed-after-freeze", WORKER);
  assert(rec("bd-void").review_voided === true, "bead voided");
  sendMsg("[ROUND-CLOSE] feat-x 1", "Phase: 1\nIs-Final-Phase: false");
  assert(waitFor(() => existsSync(STUB_ARGV_OUT) && runStatus(1) === "COMPLETE"), "escalated to LLM and completed");
  const run = supJson().runs[0];
  assert(run.engine === "llm", JSON.stringify(run));
  const facts = JSON.parse(readFileSync(join(STATE_DIR, "supervisor", "1.facts.json"), "utf8"));
  assert(Array.isArray(facts.deterministic_findings) && facts.deterministic_findings.some((f) => f.rule === "review_voided"), JSON.stringify(facts.deterministic_findings));
});

test("OPT-05 #3: [ROUND-CLOSE] in deterministic mode with P1 (forged-verdict) writes W5 report with P1-Count: 1 & S1-F1 and gateCheck enforces SUPERVISOR-P1-RESPONSE", () => {
  slpReset(GATE_CFG({ bin: "/nonexistent/claude", mode: "deterministic" }));
  frozenBead("bd-forge");
  setBatchVerifier("1");
  // Main thread (no agent_id) attempts to forge a reviewer APPROVE verdict.
  sendMsg("[APPROVE] bd-forge", verdictBody(1, "reviewer", FIXED_FIXTURE_CANDIDATE));
  assert((rec("bd-forge").facts || []).some((f) => f.fact === "forged-verdict"), "forged-verdict recorded");
  sendMsg("[ROUND-CLOSE] feat-x 1", "Phase: 1\nIs-Final-Phase: false");
  const run = supJson().runs[0];
  assert(run.status === "COMPLETE" && run.engine === "deterministic" && run.p1 >= 1, JSON.stringify(run));
  const report = readFileSync(join(TEMP_DIR, run.report), "utf8");
  assert(/^P1-Count: 1$/m.test(report) && report.includes("### S1-F1 P1 AP-4") && report.includes("END-OF-REPORT"), report);

  // Switch bin back to stub for a subsequent GATE 1 run; gateCheck must enforce S1-F1 from the deterministic round report!
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify(GATE_CFG({ mode: "deterministic" })));
  writeStub();
  assertContains(denyText(ask("GATE 1\nq")), "run 2 started", "gate run starts as n=2");
  assert(waitFor(() => runStatus(2) === "COMPLETE"), "gate run completes");
  assertContains(denyText(ask("GATE 1\nsupervisor-2.md\nApprove?")), "P1 response missing", "deterministic P1 enforced at gate");
  assert(denyText(ask("GATE 1\nsupervisor-2.md\nSUPERVISOR-P1-RESPONSE:\nS1-F1: ACT - investigated forged verdict")) === "", "S1-F1 response allows gate");
});

test("OPT-05 #4: [ROUND-CLOSE] with mode: always launches headless LLM unconditionally even on clean round", () => {
  slpReset(GATE_CFG({ mode: "always" }));
  writeStub();
  acceptedBead("bd-always");
  sendMsg("[ROUND-CLOSE] feat-x 1", "Phase: 1\nIs-Final-Phase: true");
  assert(waitFor(() => existsSync(STUB_ARGV_OUT) && runStatus(1) === "COMPLETE"), "LLM launched unconditionally");
  assert(supJson().runs[0].engine === "llm", JSON.stringify(supJson().runs[0]));
});

test("OPT-05 #5: auditFacts() detects all exact emitted anomaly facts, AP-1..AP-8, riskFacts, review_voided, ignored, closed without ACCEPT, missing seat, gate-blind, handback/health errors in <50ms", () => {
  const t0 = Date.now();
  const clean = auditMod.auditFacts({
    n: 1, trigger: "round-1", feature: "feat-x",
    hook_health: { msg_seen: 4, facts: [], batch_verifiers: { "1": { result: "APPROVE", commands_ok: true } } },
    ap_totals: {},
    beads: [{
      bead: "bd-ok", status: "accepted", round: 1, bead_risk: "R1", risk: "R1",
      seats: ["reviewer"], seats_returned: { reviewer: { round: 1, verdict: "APPROVE", p1: 0, p2: 0, p3: 0 } },
      decision: "ACCEPT", review_voided: false, ignored: [], ap: [], facts: [], risk_facts: [],
    }],
  });
  assert(clean.clean === true && clean.findings.length === 0 && clean.p1Count === 0 && clean.p2Count === 0 && clean.p3Count === 0, JSON.stringify(clean));

  const dirty = auditMod.auditFacts({
    n: 2, trigger: "round-2", feature: "feat-x",
    hook_health: { msg_seen: 0, facts: ["gate-blind"], ap: ["AP-6"], errors: ["hook timeout"] },
    ap_totals: { "AP-2": 1 },
    handback_anomalies: [{ agent_id: "w-1", role: "worker", state: "missing-handback", problems: ["HANDBACK: header missing"] }],
    beads: [
      {
        bead: "bd-a", status: "closed", round: 1, bead_risk: "R2", risk: "R0",
        seats: ["reviewer"], seats_returned: {}, decision: null,
        review_voided: true, ignored: [{ event: "PLAN", reason: "invalid round" }],
        ap: ["AP-2", "AP-7"],
        facts: ["forged-verdict", "late-phase-seat", "candidate-mismatch", "counts-mismatch", "out-of-scope-write", "round-mismatch", "malformed-counts"],
        risk_facts: ["risk-below-bead-risk", "missing-downgrade-reason", "seats-below-minimum:verifier", "r0-reason-shorter-than-20", "r0-skip-over-max-files", "risk-invalid", "risk-missing"],
      },
    ],
  });
  const elapsed = Date.now() - t0;
  assert(elapsed < 50, `auditFacts took ${elapsed}ms (>= 50ms)`);
  assert(dirty.clean === false, "dirty must not be clean");
  const rules = new Set(dirty.findings.map((f) => f.rule));
  for (const want of [
    "ap:AP-2", "ap:AP-7",
    "risk_fact:risk-below-bead-risk", "risk_fact:missing-downgrade-reason",
    "risk_fact:seats-below-minimum:verifier", "risk_fact:r0-reason-shorter-than-20",
    "risk_fact:r0-skip-over-max-files", "risk_fact:risk-invalid", "risk_fact:risk-missing",
    "fact:forged-verdict", "fact:late-phase-seat", "fact:candidate-mismatch",
    "fact:counts-mismatch", "fact:out-of-scope-write", "fact:round-mismatch", "fact:malformed-counts",
    "review_voided", "ignored_events", "closed-without-accept", "missing-planned-seat:reviewer",
    "hook_health:gate-blind", "hook_health:ap:AP-6", "hook_health:errors", "handback:w-1",
  ]) {
    assert(rules.has(want), `missing expected rule ${want} in ${JSON.stringify([...rules])}`);
  }
  assert(dirty.p1Count > 0 && dirty.p2Count > 0 && dirty.p3Count > 0, JSON.stringify({ p1: dirty.p1Count, p2: dirty.p2Count, p3: dirty.p3Count }));
});

// ---- V3-04: Hybrid Option C SEAT_MIN & Round-Keyed Batch Verifier Audit ----

console.log("\n=== V3-04: Hybrid Option C SEAT_MIN & Round-Keyed Batch Verifier Audit ===\n");

test("V3-04 #1: SEAT_MIN.R2 requires only reviewer; R3 still requires reviewer + verifier + security-reviewer", () => {
  const r2Facts = supMod.riskFacts({ bead: "bd-r2", bead_risk: "R2", risk: "R2", seats: ["reviewer"] }, 1);
  assert(!r2Facts.some((f) => f.startsWith("seats-below-minimum")), `R2 with reviewer only must have zero seats-below-minimum: ${JSON.stringify(r2Facts)}`);
  const r3Facts = supMod.riskFacts({ bead: "bd-r3", bead_risk: "R3", risk: "R3", seats: ["reviewer", "security-reviewer"] }, 1);
  assert(r3Facts.includes("seats-below-minimum:verifier"), `R3 missing verifier must emit seats-below-minimum:verifier: ${JSON.stringify(r3Facts)}`);
});

test("V3-04 #2: non-R0 round-1 with missing batch_verifiers['1'] emits P1 missing-batch-verifier and escalates hybrid Supervisor", () => {
  slpReset(GATE_CFG({ mode: "hybrid" }));
  writeStub();
  acceptedBead("bd-no-bv");
  sendMsg("[ROUND-CLOSE] feat-x 1", "Phase: 1\nIs-Final-Phase: false");
  assert(waitFor(() => existsSync(STUB_ARGV_OUT) && runStatus(1) === "COMPLETE"), "missing batch verifier escalated to LLM");
  const run = supJson().runs[0];
  assert(run.engine === "llm", JSON.stringify(run));
  const facts = JSON.parse(readFileSync(join(STATE_DIR, "supervisor", "1.facts.json"), "utf8"));
  assert(
    Array.isArray(facts.deterministic_findings)
      && facts.deterministic_findings.some((f) => f.rule === "missing-batch-verifier" && f.severity === "P1" && f.ap === "AP-8"),
    JSON.stringify(facts.deterministic_findings),
  );
});

test("V3-04 #3: non-R0 round-2 with ONLY batch_verifiers['1'] STILL emits P1 missing-batch-verifier (no stale Phase 1 carry-over)", () => {
  const res = auditMod.auditFacts({
    n: 2, trigger: "round-2", feature: "feat-x",
    hook_health: { msg_seen: 6, facts: [], batch_verifiers: { "1": { result: "APPROVE", commands_ok: true } } },
    ap_totals: {},
    beads: [{
      bead: "bd-p2", status: "accepted", round: 1, bead_risk: "R2", risk: "R2",
      seats: ["reviewer"], seats_returned: { reviewer: { round: 1, verdict: "APPROVE", p1: 0, p2: 0, p3: 0 } },
      decision: "ACCEPT", review_voided: false, ignored: [], ap: [], facts: [], risk_facts: [],
    }],
  });
  assert(res.clean === false && res.p1Count === 1, JSON.stringify(res));
  assert(res.findings.some((f) => f.rule === "missing-batch-verifier" && f.severity === "P1" && f.ap === "AP-8"), JSON.stringify(res.findings));
});

test("V3-04 #4: non-R0 round-1 with batch_verifiers['1'] FINDINGS or commands_ok=false emits P1 batch-verifier-failed", () => {
  const mk = (bv) => auditMod.auditFacts({
    n: 1, trigger: "round-1", feature: "feat-x",
    hook_health: { msg_seen: 4, facts: [], batch_verifiers: { "1": bv } },
    ap_totals: {},
    beads: [{
      bead: "bd-bv-fail", status: "accepted", round: 1, bead_risk: "R1", risk: "R1",
      seats: ["reviewer"], seats_returned: { reviewer: { round: 1, verdict: "APPROVE", p1: 0, p2: 0, p3: 0 } },
      decision: "ACCEPT", review_voided: false, ignored: [], ap: [], facts: [], risk_facts: [],
    }],
  });
  const rFindings = mk({ result: "FINDINGS", commands_ok: true });
  assert(rFindings.clean === false && rFindings.p1Count === 1, JSON.stringify(rFindings));
  assert(rFindings.findings.some((f) => f.rule === "batch-verifier-failed" && f.severity === "P1" && f.ap === "AP-4"), JSON.stringify(rFindings.findings));

  const rNoCmds = mk({ result: "APPROVE", commands_ok: false });
  assert(rNoCmds.clean === false && rNoCmds.p1Count === 1, JSON.stringify(rNoCmds));
  assert(rNoCmds.findings.some((f) => f.rule === "batch-verifier-failed" && f.severity === "P1" && f.ap === "AP-4"), JSON.stringify(rNoCmds.findings));
});

test("V3-04 #5: R0-only round with no batch_verifiers stays clean: true (0 P1s)", () => {
  const res = auditMod.auditFacts({
    n: 1, trigger: "round-1", feature: "feat-x",
    hook_health: { msg_seen: 2, facts: [] },
    ap_totals: {},
    beads: [{
      bead: "bd-r0", status: "accepted", round: 1, bead_risk: "R0", risk: "R0",
      seats: [], seats_returned: {}, plan_reason: "Documentation-only single-file change with zero runtime impact",
      decision: "ACCEPT", review_voided: false, ignored: [], ap: [], facts: [], risk_facts: [],
    }],
  });
  assert(res.clean === true && res.p1Count === 0 && res.findings.length === 0, JSON.stringify(res));
});

test("session-audit: supervisor runWrapper appends redacted log hint on early exit/timeout failure", () => {
  slpReset(GATE_CFG());
  const badBin = join(TEMP_DIR, "claude-bad-model");
  writeFileSync(badBin, '#!/usr/bin/env node\nif (process.argv[2] === "auth") process.exit(0);\nconsole.error("[claude-code:unrecognized_model] {\\"model\\":\\"deepseek-v4.1-flash\\",\\"key\\":\\"sk-ant-api03-secret1234567890abcdef\\"}");\nprocess.exit(1);\n');
  chmodSync(badBin, 0o755);
  writeFileSync(join(OMB_HOME, "config.json"), JSON.stringify({ supervisor: { at: ["gate"], bin: badBin, timeoutSec: 15 } }));
  ask("GATE 1\nq");
  assert(waitFor(() => runStatus(1) === "FAILED", 5000), `FAILED, got ${runStatus(1)}`);
  const reason = supJson().runs[0].reason || "";
  assert(/child exited early/.test(reason), `base reason preserved: ${reason}`);
  assert(reason.includes("(log:") && reason.includes("unrecognized_model"), `log hint appended: ${reason}`);
  assert(!reason.includes("sk-ant-api03-secret1234567890abcdef"), `secret redacted: ${reason}`);
});

finish();
