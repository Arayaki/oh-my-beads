---
name: cancel
description: >-
  Cancel the active Oh-My-Beads session. Clears session state, stops the
  persistent-mode stop hook from blocking, stops a running Supervisor, removes
  review state, cleans up subagent tracking, and optionally clears beads_village state.
disable-model-invocation: true
---

<Purpose>
Cancel any active Oh-My-Beads workflow session (Mr.Beads or Mr.Fast). This is the safe
shutdown mechanism that clears session.json (stopping persistent-mode from blocking),
stops a running headless Supervisor, removes the session's review state,
removes tracking state, and reports what was cleaned up.
</Purpose>

<Use_When>
- User says "cancel omb", "stop omb", "cancel mrfast", "cancel mr.beads", or "/oh-my-beads:cancel"
- Workflow is stuck or user wants to abort
- Session needs cleanup after an error
</Use_When>

<State_Directory>
Session state lives in the system state directory `<S>` = `~/.oh-my-beads/projects/<hash>/sessions/<session_id>/`
(not in `.oh-my-beads/state/`). All of it is read and changed through `state-bridge.cjs` and Bash, never through Write or Edit
(the hook denies those on the state root). `<S>` also holds `reviews/`, `supervisor.json` and `supervisor/`.

```
BRIDGE="${CLAUDE_PLUGIN_ROOT}/scripts/state-tools/state-bridge.cjs"
```
</State_Directory>

<Steps>

## Step 1: Detect Active Session

Find the session id. If the session-start context has the line `OMB-STATE: session_id=<id> dir=<S>`, use that `<id>`.
Otherwise list the sessions and pick the active one (ask the user if more than one is active):

```
node "$BRIDGE" list
node "$BRIDGE" read --session-id <id>
```

`read` returns `path`; `<S>` is the directory of that `session.json`. If no active session exists
(`active_count` is 0), report: "No active Oh-My-Beads session found." and stop.

## Step 2: Stop the Supervisor

If `<S>/supervisor.json` exists, stop every run whose `status` is `running`. Kill the process group of the PID in
`<S>/supervisor/<n>.pid` (the launcher started the child detached) and mark the run `FAILED` with reason `cancelled`:

```
node -e '
const fs=require("fs"),p=process.argv[1]+"/supervisor.json";
if(!fs.existsSync(p))process.exit(0);
const j=JSON.parse(fs.readFileSync(p,"utf8"));
for(const r of j.runs||[]){
  if(r.status!=="running")continue;
  const f=process.argv[1]+"/supervisor/"+r.n+".pid";
  let pid=r.pid; try{pid=parseInt(fs.readFileSync(f,"utf8"),10)||pid}catch{}
  if(pid){try{process.kill(-pid,"SIGTERM")}catch{try{process.kill(pid,"SIGTERM")}catch{}}}
  r.status="FAILED"; r.reason="cancelled"; r.ended_at=new Date().toISOString();
}
fs.writeFileSync(p,JSON.stringify(j,null,2));
' "<S>"
```

If nothing is running, this changes nothing. A missing `supervisor.json` is fine (the Supervisor is optional).

## Step 3: Record Cancellation

Update session.json (this is the only way; do not Edit the file):
```
node "$BRIDGE" write --phase cancelled --active false --session-id <id> --data '{"cancelled_at":"<ISO timestamp>","cancel_reason":"user_requested"}'
```

## Step 4: Clean Up State

Remove or reset these under `<S>` if they exist:
- `<S>/reviews/` — delete the directory (per-bead review state of this session only)
- `<S>/tool-tracking.json` — delete
- `<S>/subagent-tracking.json` — mark all agents as cancelled (set each `agents[].status` to `"cancelled"`)

Do not touch `<S>/supervisor/` or the reports under `.oh-my-beads/history/<slug>/`: they are the audit trail.

## Step 5: Release beads_village Locks

If beads_village is available:
```
mcp__beads-village__release()
```

This releases any file locks held by the current session.

## Step 6: Report

Present a summary to the user:
```
Oh-My-Beads session cancelled.
- Mode: <mr.beads|mr.fast>
- Phase at cancellation: <phase>
- Feature: <slug>
- Supervisor: <stopped N running | none running | not used>
- Beads open: <count from br list --json, or ls(status="open") if available>
- Review state removed, files were released

To resume, say "omb" (Mr.Beads) or "mr.fast" (Mr.Fast) to start a new session.
To clean up beads_village issues: mcp__beads-village__cleanup(days=30)
```

</Steps>

<Force_Mode>
If the user says "cancel omb --force" or "force cancel omb":

1. Stop the Supervisor (Step 2)
2. Clear the session state through the bridge, which deletes `session.json`, `tool-tracking.json`, `subagent-tracking.json` and `checkpoint.json`:
   ```
   node "$BRIDGE" clear --session-id <id>
   ```
3. Delete `<S>/reviews/` if it still exists
4. Call `mcp__beads-village__release()` if available
5. Call `mcp__beads-village__cleanup(days=30)` if available
6. Report: "All Oh-My-Beads state force-cleared."
</Force_Mode>

<Tool_Usage>
- Bash: `state-bridge.cjs` (list, read, write, clear), the Supervisor stop script, `rm -rf "<S>/reviews"` (only that directory)
- Read: Look at `<S>/supervisor.json` and the bridge output
- mcp__beads-village__release: Release file locks
- mcp__beads-village__ls: Check open beads count
- mcp__beads-village__cleanup(days=30): Optional cleanup in force mode (the bare call means days=2 and deletes team mail older than two days for every project in the team)
- Never Write or Edit state files; never read or clear the legacy `.oh-my-beads/state/session.json` (only the bridge falls back to it for old sessions)
</Tool_Usage>

<Final_Checklist>
- [ ] Running Supervisor stopped (PID killed, run marked FAILED with reason cancelled)
- [ ] session.json set to active: false through the bridge (or cleared in force mode)
- [ ] `reviews/` deleted for the session
- [ ] Tracking files cleaned up
- [ ] File locks released
- [ ] Summary reported to user
</Final_Checklist>
