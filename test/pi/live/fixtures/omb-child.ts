/**
 * Live fixture (bead ohmybeads-0lz.7): the child-side OMB extension, loaded through the OMB worker profile's
 * `subagentOnlyExtensions`. On `session_start` it acknowledges against the parent's ledger, runs the transport-free
 * readiness, makes ONE checked sentinel call and writes what it saw to $OMB_FIXTURE_DIR/evidence. It never touches beads.
 */
import * as fs from "node:fs";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function (pi: any) {
  pi.on("session_start", async (_event: any, ctx: any) => {
    const env = process.env;
    const D = env.OMB_FIXTURE_DIR;
    if (!D || !env.PI_SUBAGENT_CHILD) return;
    const repo = env.OMB_REPO as string;
    const { WorkflowLedger, createFileStore } = await import(`${repo}/pi/extension/workflow.ts`);
    const { leaseLock, physicalCanon, onChildSessionStart, checkChildDispatch } = await import(`${repo}/pi/extension/runner.ts`);
    const { withLeaseSync } = await import(`${repo}/scripts/workflow-lease.mjs`);
    const ledger = new WorkflowLedger({ store: createFileStore(`${D}/ledger.json`, fs), lock: leaseLock(withLeaseSync, `${D}/state`), canon: physicalCanon });
    const runId = env.PI_SUBAGENT_RUN_ID ?? "none";
    const file: string = ctx.sessionManager.getSessionFile();
    const sid: string = ctx.sessionManager.getSessionId();
    const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null;
    const ev: Record<string, unknown> = { runId, file, sid, model, thinking: ctx.thinkingLevel, parent: env.PI_SUBAGENT_PARENT_SESSION, agent: env.PI_SUBAGENT_CHILD_AGENT };
    const mine = () => Object.values(ledger.snapshot()?.attempts ?? {}).find((a: any) => a.sessionFile === physicalCanon(file)) as any;
    ledger.reload();
    ev.before = mine()?.state ?? null;
    let hold = false;
    try {
      fs.renameSync(`${D}/hold-next`, `${D}/hold-${runId}`);
      hold = true;
    } catch {
      /* not the held slot */
    }
    const base = { ledger, env, localSessionId: sid, cwd: ctx.cwd, profile: "live-profile", model, thinking: ctx.thinkingLevel,
      // The fixture init receipt: a successful non-model `init` (the real private transport belongs to ohmybeads-0lz.8).
      bootstrap: () => ({ ok: true, operation: "init", transport: "fixture", modelTurn: false, connectionId: `fixture-${runId}` }) };
    ev.wrongFile = (await onChildSessionStart({ ...base, sessionFile: "/nonexistent-live/x/session.jsonl" })).code;
    const acked: any = await onChildSessionStart({ ...base, sessionFile: file });
    ev.ack = acked;
    ev.duplicate = (await onChildSessionStart({ ...base, sessionFile: file, localSessionId: "intruder" })).code;
    if (acked.ok) {
      const d: any = checkChildDispatch(ledger, { childSession: sid, generation: acked.generation }, { callId: `sentinel-${runId}`, tool: "omb_sentinel" });
      ev.dispatch = d.ok ? { ok: true } : { ok: false, code: d.code };
      ledger.reload();
      const a = mine();
      ev.after = { state: a?.state, receipt: a?.receipt ?? null, generation: a?.generation, calls: a?.calls?.length ?? 0 };
    }
    fs.mkdirSync(`${D}/evidence`, { recursive: true });
    fs.writeFileSync(`${D}/evidence/${runId}-${Date.now()}.json`, JSON.stringify(ev));
    if (hold && acked.ok) {
      fs.writeFileSync(`${D}/held-${runId}`, "1");
      for (let i = 0; i < 1700 && !fs.existsSync(`${D}/release-${runId}`); i++) await sleep(100);
    }
  });
  pi.on("session_shutdown", async () => {
    const env = process.env;
    const D = env.OMB_FIXTURE_DIR;
    if (!D || !env.PI_SUBAGENT_CHILD) return;
    try {
      fs.appendFileSync(`${D}/shutdown.log`, `${env.PI_SUBAGENT_RUN_ID ?? "none"}\n`);
    } catch {
      /* best effort */
    }
  });
}
