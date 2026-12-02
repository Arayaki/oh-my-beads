/**
 * Live fixture (bead ohmybeads-0lz.7): the root probe. It registers `omb_probe`, which drives the CANDIDATE runner and
 * ledger APIs (pi/extension/runner.ts, workflow.ts) through `ctx.executeTool("subagent", ...)` against the stock
 * pi-subagents. It records what it observed in $OMB_FIXTURE_DIR/out.json; the test asserts on that file. No beads.
 */
import * as fs from "node:fs";
import { createHash } from "node:crypto";
import { Type } from "typebox";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SPAWN = { agent: "worker", task: "Reply with the single word DONE." };

export default async function (pi: any) {
  const repo = process.env.OMB_REPO as string;
  const ps = process.env.OMB_PS as string;
  const D = process.env.OMB_FIXTURE_DIR as string;
  const model = process.env.OMB_MODEL as string;
  const thinking = process.env.OMB_THINKING as string;
  const W = await import(`${repo}/pi/extension/workflow.ts`);
  const R = await import(`${repo}/pi/extension/runner.ts`);
  const H = await import(`${repo}/pi/extension/host.ts`);
  const { withLeaseSync } = await import(`${repo}/scripts/workflow-lease.mjs`);
  const T = await import(`${ps}/src/shared/types.ts`);
  // The host's record of nested calls, fed from the pinned `tool_call` / `tool_result` fields (never guessed ids).
  const log = R.createNestedLog();
  const feed = (kind: "call" | "result") => (e: any) => {
    log.record({ kind, id: String(e.toolCallId), name: String(e.toolName), parent: typeof e.parentToolCallId === "string" ? e.parentToolCallId : null });
  };
  pi.on("tool_call", feed("call"));
  pi.on("tool_result", feed("result"));

  // The stock runner's REAL `subagent-notify` delivery into this root session (message_end of a custom message).
  const notified: any[] = [];
  let onNotify: null | (() => Promise<void>) = null;
  pi.on("message_end", async (event: any) => {
    const m = event?.message;
    if (m?.customType !== "subagent-notify") return;
    notified.push({ customType: m.customType, role: m.role, at: Date.now() });
    fs.writeFileSync(`${D}/notify.json`, JSON.stringify(notified));
    const f = onNotify;
    onNotify = null;
    if (f) await f();
  });

  pi.registerTool({
    name: "omb_probe",
    label: "OMB probe",
    description: "Runs the OMB runner fixture scenario. Call it exactly once.",
    parameters: Type.Object({ scenario: Type.String() }),
    async execute(toolCallId: string, params: any, signal: AbortSignal, _u: unknown, ctx: any) {
      const out: any = { scenario: params.scenario, steps: {} };
      const write = () => fs.writeFileSync(`${D}/out.json`, JSON.stringify(out, null, 1));
      try {
        out.versions = { runner: JSON.parse(fs.readFileSync(`${ps}/package.json`, "utf8")).version };
        const project = R.physicalCanon(ctx.cwd);
        const sessionId: string = ctx.sessionManager.getSessionId();
        const sessionFile: string = ctx.sessionManager.getSessionFile();
        const mk = () => new W.WorkflowLedger({ store: W.createFileStore(`${D}/ledger.json`, fs), lock: R.leaseLock(withLeaseSync, `${D}/state`), canon: R.physicalCanon });
        const ledger = mk();
        out.bind = ledger.bindRoot({ projectRoot: project, workflowId: sessionId, sessionFile });
        const mkCtx = () => {
          const made = H.createCallContext({ mode: "mr.beads", env: {}, projectRoot: project, workflowId: sessionId, localSessionId: sessionId, localCwd: project, permits: new H.PermitStore() });
          if (!made.ok) throw new Error(`context: ${JSON.stringify(made)}`);
          const b = R.bindContextGrant(made.ctx, ledger.currentGrant());
          if (!b.ok) throw new Error(`grant: ${JSON.stringify(b)}`);
          return made.ctx;
        };
        const permit = (c: any, tool: string, input: any) => {
          const p = H.prepareCall(c, { toolName: tool, input, toolCallId });
          if (!p.ok) throw new Error(`permit: ${JSON.stringify(p)}`);
        };
        out.raw = [];
        const executeTool = async (name: string, args: any, o?: any) => {
          const r = await ctx.executeTool(name, args, { signal: o?.signal ?? signal });
          out.raw.push({ name, args, outcome: JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === "string" && v.length > 600 ? v.slice(0, 600) : v))) });
          return r;
        };
        const deps = (extra: any = {}) => ({
          ledger, executeTool, sessionBase: `${D}/private`, profile: "live-profile", model, thinking, turnCap: 6, signal, nested: log,
          ...extra,
        });
        const wait = async (what: string, fn: () => any, ms: number) => {
          for (let i = 0; i < ms / 100; i++) {
            const v = fn();
            if (v) return v;
            await sleep(100);
          }
          throw new Error(`timeout waiting for ${what}`);
        };
        const attempt = (key: string) => {
          ledger.reload();
          return ledger.attempt(key);
        };
        const c1 = mkCtx();

        if (params.scenario === "foreground") {
          permit(c1, "omb_spawn", SPAWN);
          const launched = await R.launchForeground(c1, deps(), { input: SPAWN, callId: toolCallId });
          out.steps.launch = launched;
          ledger.reload();
          const a = launched.key ? ledger.attempt(launched.key) : null;
          out.steps.attempt = a && { state: a.state, receipt: a.receipt, calls: a.calls.length, childSession: a.childSession, sessionFile: a.sessionFile, runId: a.runId, handles: a.handles };
          out.steps.rootAfterChildExit = ledger.rootState();
          // Negatives on directly registered extra pendings (nothing runs).
          const extra = (id: string) => {
            const sd = `${D}/private/${id}`;
            return ledger.registerPending({ callId: "x", peerId: id, generation: 0, role: "worker", agent: "worker", mode: "foreground", index: 0, cwd: project, profile: "live-profile", sessionDir: sd, sessionFile: R.expectedSessionFile(sd), grant: ledger.currentGrant() });
          };
          const noAck = extra("x-noack");
          out.steps.joinWithoutAck = ledger.joinForeground(noAck.key, { ok: true, exitCode: 0, runId: "r", sessionFile: R.expectedSessionFile(`${D}/private/x-noack`), grant: ledger.currentGrant() }).code;
          const wp = extra("x-profile");
          out.steps.wrongProfile = ledger.acknowledge({ sessionFile: R.expectedSessionFile(`${D}/private/x-profile`), localSessionId: "z", cwd: project, profile: "other", index: 0, role: "worker", agent: "worker" }).code;
          out.steps.wrongProfileState = attempt(wp.key)?.state;
          // A stale completion after a same-session rebind: new epoch, old context, retained quarantine.
          const rebound = mk().bindRoot({ projectRoot: project, workflowId: sessionId, sessionFile });
          out.steps.rebind = rebound;
          ledger.reload();
          out.steps.staleJoin = launched.key ? ledger.joinForeground(launched.key, { ok: true, exitCode: 0, runId: launched.runId, sessionFile: launched.sessionFile, grant: R.contextGrant(c1) }).code : null;
          permit(c1, "omb_spawn", SPAWN);
          out.steps.staleLaunch = (await R.launchForeground(c1, deps(), { input: SPAWN, callId: toolCallId })).code;
          out.steps.blocked = ledger.protectedWorkBlocked();
        } else {
          const ingest = R.createResultIngest({ ledger }, { resultsDir: T.RESULTS_DIR, copyDir: `${D}/copies` });
          out.steps.install = ingest.install();
          const dep = (extra: any = {}) => deps({ ingest, statusDir: T.ASYNC_DIR, ...extra });
          const corroborated = (c: any, key: string) => {
            const r = R.verifyAsyncStart({ ledger, ctx: c }, { key, statusDir: T.ASYNC_DIR });
            return r.ok ? r : null;
          };
          // Slot 1.
          permit(c1, "omb_spawn", SPAWN);
          const one = await R.launchDetached(c1, dep(), { input: SPAWN, callId: toolCallId });
          out.steps.launch1 = one;
          if (!one.ok) throw new Error("launch 1");
          await wait("slot 1 ready", () => (attempt(one.key)?.state === "bound" || attempt(one.key)?.state === "ready") && corroborated(c1, one.key)?.ready, 120000);
          // Slot 2 is held open by a fixture barrier (the child claims hold-next before it acknowledges).
          fs.writeFileSync(`${D}/hold-next`, "1");
          permit(c1, "omb_spawn", SPAWN);
          const two = await R.launchDetached(c1, dep(), { input: SPAWN, callId: toolCallId });
          out.steps.launch2 = two;
          if (!two.ok) throw new Error("launch 2");
          await wait("slot 2 held", () => fs.existsSync(`${D}/held-${two.runId}`), 120000);
          out.steps.slot2Corroborated = corroborated(c1, two.key);
          // First child completes; capture happens before the runner's own unlink.
          await wait("capture 1", () => ingest.captured(one.runId), 170000);
          await wait("runner unlink 1", () => !fs.existsSync(`${T.RESULTS_DIR}/${one.runId}.json`), 20000);
          const copy1 = fs.readFileSync(`${D}/copies/${one.runId}.json`);
          out.steps.copy1 = { digest: createHash("sha256").update(copy1).digest("hex"), ledgerDigest: ledger.copyDigest(one.runId), sourceExists: fs.existsSync(`${T.RESULTS_DIR}/${one.runId}.json`) };
          out.steps.join1 = R.joinDetachedFile({ ledger, ctx: c1 }, { key: one.key, copyDir: `${D}/copies` });
          out.steps.duplicateCopy = R.copyResultFile({ ledger }, { id: one.runId, resultsDir: T.RESULTS_DIR, copyDir: `${D}/copies` }).code;
          // Wait gives nothing. The real notify deliveries are observed later, by the message_end hook.
          out.steps.waitSlot2 = await R.waitForReceipt({ ledger, ctx: c1 }, { key: two.key, timeoutMs: 0 });
          out.steps.slot2Mid = { state: attempt(two.key)?.state, receipt: attempt(two.key)?.receipt };
          // The one controlled correction: a wrong selection is refused before the runner, then the real resume.
          const resume = { action: "resume", id: one.runId, message: "Reply with the single word AGAIN." };
          const c2 = mkCtx();
          permit(c2, "omb_resume", resume);
          out.steps.resumeWrongModel = (await R.resumeDetached(c2, dep({ model: "rawocp/not-the-model" }), { input: resume, callId: toolCallId })).code;
          permit(c2, "omb_resume", resume);
          const rev = await R.resumeDetached(c2, dep({ pollMs: 500 }), { input: resume, callId: toolCallId });
          out.steps.resume = { ok: rev.ok, code: rev.code, key: rev.key, runId: rev.runId, generation: rev.generation };
          if (!rev.ok) throw new Error(`resume: ${JSON.stringify(rev)}`);
          await wait("revival bound", () => attempt(rev.key)?.state === "bound", 120000);
          out.steps.revivalCorroborated = corroborated(c2, rev.key);
          await wait("capture 2", () => ingest.captured(rev.runId), 170000);
          await wait("runner unlink 2", () => !fs.existsSync(`${T.RESULTS_DIR}/${rev.runId}.json`), 20000);
          out.steps.join2 = R.joinDetachedFile({ ledger, ctx: c2 }, { key: rev.key, copyDir: `${D}/copies`, statusDir: T.ASYNC_DIR });
          const a1 = attempt(one.key);
          const a2 = attempt(rev.key);
          out.steps.identity = { child1: a1.childSession, child2: a2.childSession, file1: a1.sessionFile, file2: a2.sessionFile, gen1: a1.generation, gen2: a2.generation, handle1: one.runId, handle2: rev.runId };
          out.steps.slot2StillPending = { state: attempt(two.key)?.state, receipt: attempt(two.key)?.receipt };
          rev.monitor.stop();
          // Slot 2 stays held and unjoined. The stock runner's real notify for the finished slots arrives after this
          // tool call returns; at that moment slot 2 must have no receipt. Only then is it released and explicitly joined.
          onNotify = async () => {
            try {
              ledger.reload();
              const s2 = ledger.attempt(two.key);
              out.steps.atNotify = { count: notified.length, slot2: { state: s2?.state, receipt: s2?.receipt ?? null }, slot1: { state: ledger.attempt(one.key)?.state } };
              fs.writeFileSync(`${D}/release-${two.runId}`, "1");
              await wait("capture slot 2", () => ingest.captured(two.runId), 170000);
              out.steps.afterNotifySlot2 = { state: attempt(two.key)?.state, receipt: attempt(two.key)?.receipt ?? null };
              out.steps.join3 = R.joinDetachedFile({ ledger, ctx: c1 }, { key: two.key, copyDir: `${D}/copies` });
              out.steps.rootEnd = ledger.rootState();
              ingest.stop();
            } catch (error) {
              out.error = String((error as Error)?.stack ?? error);
            }
            write();
          };
        }
      } catch (error) {
        out.error = String((error as Error)?.stack ?? error);
      }
      write();
      return { content: [{ type: "text", text: out.error ? `probe failed: ${out.error.split("\n")[0]}` : "probe done" }], details: {} };
    },
  });
}
