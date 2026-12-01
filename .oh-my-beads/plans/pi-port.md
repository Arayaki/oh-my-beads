# Kế hoạch port Oh-My-Beads sang pi (cách giữa: lõi chung, hai vỏ host)

Trạng thái: bản nháp, đã review (`APPROVE WITH CHANGES`, `proxy8317/gpt-6.2-sol`, `.pi-subagents/artifacts/b3330bce_reviewer_0_output.md`). Mục 10 ghi các sửa đổi theo review và **thắng** các mục trước khi mâu thuẫn. Khảo sát ban đầu trên commit `9dd9f88`; baseline mới là `e547a88` (số test ghi lại khi chạy `npm test` ở P0, không dùng con số 734 cố định). pi-coding-agent ở `~/.bun/install/global/node_modules/@earendil-works/pi-coding-agent`, pi-subagents ở `~/.pi/agent/npm/node_modules/pi-subagents`.

## 1. Mục tiêu và phạm vi

Mục tiêu: chạy Mr.Beads và Mr.Fast trên pi với cùng các lớp kiểm soát như trên Claude Code (CC): phân quyền Peer/Master, done gate gắn candidate, Bash guard, fence, kiểm tra handback, Supervisor. Bản CC giữ nguyên hành vi và 734 test vẫn qua.

Trong phạm vi:
- Tách logic của các hook script khỏi phần đọc stdin/in stdout (lõi chung).
- Extension pi gọi lõi trong cùng tiến trình.
- Sinh file agent và skill cho pi từ nguồn hiện có.
- Supervisor chạy được bằng `pi`.
- `setup omb`/`doctor omb` có nhánh pi.

Ngoài phạm vi (đợt này):
- Backend pi-task (tool `task`). Chỉ hỗ trợ pi-subagents vì nó đặt biến vai trò `PI_SUBAGENT_CHILD_AGENT` và có resume.
- `statusline.mjs` cho TUI pi.
- Tương đương `perm-rules.mjs` (rule `Bash(...)` của CC) trên pi.
- Windows/macOS fence (giữ như hiện nay: không có).

## 2. Hiện trạng

### 2.1 Điểm gắn với CC

| Điểm gắn | Quy mô |
|----------|--------|
| `hooks/hooks.json` | 12 entry, 11 script |
| Trường input hook | `agent_id` (17 chỗ), `cwd` (15), `tool_input` (9), `agent_type` (7), `prompt`, `transcript_path`, `tool_response`, `tool_name`, `last_assistant_message`, `stop_hook_active`, `source`, `session_id`, `reason`, `agent_transcript_path` |
| Trường output | `continue`, `additionalContext`, `decision`, `systemMessage`, `hookSpecificOutput.permissionDecision(+Reason)`, `updatedInput`, `suppressOutput` |
| Tên tool CC trong script | `Edit` 18, `Agent` 16, `MultiEdit` 14, `Write` 12, `NotebookEdit` 6, `AskUserQuestion` 5, `Bash`, `Monitor`, `PowerShell`, `Read`, `Grep`, `Glob`; MCP `mcp__beads-village__*` và `mcp__plugin_oh-my-beads_beads-village__*` |
| Biến môi trường | `CLAUDE_PLUGIN_ROOT` 4, `CLAUDE_PROJECT_DIR` 3, `CLAUDE_CONFIG_DIR` 2, `CLAUDE_PLUGIN_DATA` 1 |
| Skills | 21 skill: `AskUserQuestion` 46 chỗ, `subagent_type` 34, `CLAUDE_SKILL_DIR` 32, `SendMessage` 19 |
| Agents | 13 file, frontmatter `name/description/model/effort/maxTurns/disallowedTools/color` |
| Supervisor | `claude -p <brief> --agent oh-my-beads:supervisor --plugin-dir <root>` (`supervisor-launch.mjs:261`), nhận diện qua `ps` (`isSupervisorChild`, dòng 370) |
| `.mcp.json` | `npx -y github:Arayaki/mcp-beads-village#4a5669f`, `BEADS_WORKING_DIR=${CLAUDE_PROJECT_DIR}` |

### 2.2 Cấu trúc script

Module thuần, đã có export, không đọc stdin: `review-state.mjs` (29 export), `bash-beads.mjs` (9), `fence.mjs` (7), `perm-rules.mjs` (6), `config.mjs` (8), `supervisor-launch.mjs` (27), `project-memory.mjs` (9), `prompt-leverage.mjs` (3), `helpers.mjs`.

Hook script, logic nằm trong handler stdin ở cấp top-level:

| Script | Dòng | Handler stdin bắt đầu |
|--------|------|-----------------------|
| `pre-tool-enforcer.mjs` | 750 | 598 (các hàm `detectRole`, `runGates`, `emitDecision`... ở trên) |
| `post-tool-verifier.mjs` | 580 | 317 |
| `keyword-detector.mjs` | 471 | 310 |
| `subagent-stop.mjs` | 441 | 323 |
| `session-start.mjs` | 436 | 176 |
| `skill-injector.mjs` | 404 | |
| `persistent-mode.cjs` | 305 | `main()` dòng 191 |
| `post-tool-use-failure.mjs` | 166 | 70 |
| `pre-compact.mjs` | 160 | |
| `session-end.mjs` | 94 | |
| `subagent-tracker.mjs` | 88 | |

Test: gần như toàn bộ là black-box qua `runScript(name, json)` (`test/helpers.mjs:92`): `run-tests.mjs` 321 lần gọi, `f-fence` 25, `guard` 21, `e2e-fix` 8... Vì vậy giữ vỏ CC như cũ thì test không phải sửa.

### 2.3 Điều cần chú ý khi chạy trong tiến trình pi

- `review-state.mjs:73` `sleepMs` dùng `Atomics.wait`: chặn event loop của pi trong lúc chờ lock (tối đa `LOCK_TRIES × LOCK_WAIT_MS`). Chấp nhận được ở bước đầu, cần đo.
- `process.exit`: `supervisor-launch.mjs` 6 chỗ, `session-end.mjs` 1, `persistent-mode.cjs` 1. Gọi trong tiến trình pi sẽ tắt pi. Lõi không được gọi `process.exit`.
- `process.stdout.write`/`console.log`: `pre-tool-enforcer.mjs` 6, `helpers.mjs` 3, `keyword-detector`, `pre-compact`, `fence`. Lõi phải trả giá trị, không in.
- `process.env`/`process.cwd()`: `fence.mjs` (env 6, cwd 2), `supervisor-launch.mjs` (env 10, cwd 2), `bash-beads.mjs` (cwd 1). Trong pi, `process.env` là env của tiến trình pi, không có `CLAUDE_*`; `cwd` phải lấy từ `ctx.cwd`.
- Trạng thái cấp module (cache, biến toàn cục) hiện sống một lần gọi; trong pi nó sống suốt phiên. Phải rà và xóa hoặc gắn khóa theo `cwd`/session.

## 3. Pi cung cấp gì

| Hook CC | Sự kiện pi | Ghi chú |
|---------|-----------|---------|
| `UserPromptSubmit` | `input` (sửa prompt), `before_agent_start` (chèn message, sửa system prompt) | thay cho `additionalContext` |
| `SessionStart` | `session_start` (`reason: startup/reload/new/resume/fork`) | `compact` ⇒ `session_compact` |
| `PreToolUse` | `tool_call`: trả `{block:true, reason}`, hoặc sửa `event.input` tại chỗ | không có `ask` sẵn: dùng `ctx.ui.confirm` |
| `PostToolUse(Failure)` | `tool_result` (`isError`, có thể sửa `content`) | |
| `Stop` | `agent_before_settle`: trả `{continue: true}` và có thể thêm entry; một lần continuation mỗi lần settle (`extensions.md:665`) | S1 đã có câu trả lời trong doc, vẫn cần thử thật |
| `PreCompact` | `session_before_compact` | |
| `SessionEnd` | `session_shutdown` (`reason: quit/reload/new/resume/fork`) | |
| `SubagentStart/Stop` | phía cha: `tool_call`/`tool_result` của tool `subagent`; phía con: `agent_before_settle` trong tiến trình con | |
| `agent_type` | `PI_SUBAGENT_CHILD=1`, `PI_SUBAGENT_CHILD_AGENT=<tên>`, `PI_SUBAGENT_RUN_ID`, `PI_SUBAGENT_DEPTH` (`pi-subagents/src/runs/shared/pi-args.ts:15-20`) | |
| Giới hạn tool | frontmatter `tools:` (allowlist); tùy chọn `@gotgenes/pi-permission-system` | |
| Đóng gói | `package.json` khóa `"pi": {"extensions": [...], "skills": [...]}`; extension nạp qua jiti nên `.ts` và `.mjs` dùng thẳng | |

## 4. Kiến trúc

```
scripts/core/<hook>.mjs       lõi: export handle(input, host) → output   (không stdin, không exit, không in)
scripts/<hook>.mjs            vỏ CC: đọc stdin → handle(input, ccHost) → in JSON   (giữ đường dẫn cũ cho hooks.json và test)
pi/extension/index.ts         vỏ pi: pi.on(...) → dựng input → handle(input, piHost) → áp output vào API pi
pi/extension/toolmap.ts       tên tool và tham số pi ↔ tên chuẩn
pi/extension/host.ts          piHost
pi/agents/*.md, pi/skills/    sinh ra từ agents/ và skills/
```

### 4.1 Hợp đồng lõi

- **Input**: giữ đúng hình JSON hook CC hiện nay (`hook_event_name`, `tool_name`, `tool_input`, `cwd`, `session_id`, `agent_type`, `agent_id`, ...). Lý do: 734 test đã cố định hình này; tạo schema trung lập mới sẽ phải viết lại cả test lẫn lõi. Tên tool trong input là tên CC (`Bash`, `Edit`...); vỏ pi đổi tên trước khi gọi.
- **Output**: object JSON hook CC như hiện nay (`continue`, `hookSpecificOutput`, `decision`, ...). Vỏ CC in ra; vỏ pi dịch sang `{block}`, sửa `event.input`, message chèn.
- **`host`** (tham số thứ hai, mọi thứ trước đây đọc từ môi trường):

```js
{
  kind: "claude" | "pi",
  env,            // object env dùng thay process.env (vỏ CC: process.env; vỏ pi: process.env + CLAUDE_PLUGIN_ROOT/CLAUDE_PROJECT_DIR giả lập)
  pluginRoot,     // thay CLAUDE_PLUGIN_ROOT
  projectDir,     // thay CLAUDE_PROJECT_DIR / process.cwd()
  configDir,      // ~/.claude hoặc ~/.pi/agent
  now: () => Date.now(),
  spawn, spawnSync,   // cho supervisor-launch, fence probe (test thay được)
}
```

- `handle` có thể `async`. Vỏ CC `await` rồi in.
- Lỗi: `handle` ném ra ⇒ vỏ quyết định. Vỏ CC giữ hành vi hiện nay (hooks.json `onFailure`). Vỏ pi: với `bash` và tool beads ⇒ `block` (fail closed); tool khác ⇒ cho qua kèm `ctx.ui.notify` cảnh báo.

Đây vẫn là một lớp dịch, nhưng mỏng hơn adapter: chạy trong tiến trình, có kiểu, không spawn `node`, và chỉ dịch ở biên (tên tool, áp output). Toàn bộ quy tắc nằm một chỗ.

### 4.2 Ánh xạ tool pi → tên chuẩn

| Tool pi | Tên chuẩn | Tham số |
|---------|-----------|---------|
| `bash` | `Bash` | `command` |
| `write` | `Write` | `path` → `file_path`, `content` |
| `edit` | `Edit` | `path` → `file_path`; `edits[]` ⇒ lõi coi như `MultiEdit` khi `edits.length > 1` |
| `read` | `Read` | `path` → `file_path` |
| `subagent` | `Agent` | `agent` → `subagent_type` (`oh-my-beads.worker` → `oh-my-beads:worker`), `task` → `prompt`; `action:"resume"` ⇒ `SendMessage` |
| `omb_ask` (mới) | `AskUserQuestion` | `question`, `options` |
| tool MCP beads-village (tên theo S2) | `mcp__beads-village__<x>` | giữ nguyên |
| `ast_grep_replace`, tool ghi khác | `Edit` (đường dẫn từ `paths`) | danh sách cấu hình trong `toolmap.ts` |

Tool ghi file không có trong bảng: mặc định coi là ghi không rõ đích. Với Peer trong phiên Mr.Beads ⇒ chặn (giống quy tắc PowerShell hiện nay). Danh sách cho phép giữ trong `toolmap.ts`, có test.

Sửa `event.input` (fence): lõi trả `updatedInput` theo tên chuẩn; vỏ pi ánh xạ ngược về tham số pi rồi gán vào `event.input`.

### 4.3 Ánh xạ sự kiện

| Sự kiện pi | Lõi gọi | Áp output |
|-----------|---------|-----------|
| `session_start` | `session-start` (`source` = `reason`; `resume`/`fork` ⇒ `resume`) | `additionalContext` ⇒ lưu, chèn ở `before_agent_start` đầu tiên |
| `session_compact` | `session-start` với `source: compact` | như trên |
| `input` | `keyword-detector`, rồi `skill-injector` | `additionalContext` ⇒ chèn ở `before_agent_start` của lượt này |
| `before_agent_start` | (không) | trả message chứa context đã gom |
| `tool_call` | `pre-tool-enforcer` | `deny` ⇒ `{block:true, reason}`; `ask` ⇒ `ctx.ui.confirm` (không có UI ⇒ block); `updatedInput` ⇒ sửa `event.input`; `allow` kèm `systemMessage` ⇒ `ctx.ui.notify` |
| `tool_result` (`isError:false`) | `post-tool-verifier` | `additionalContext` ⇒ nối vào `content` của kết quả |
| `tool_result` (`isError:true`) | `post-tool-use-failure` | như trên |
| `tool_call` của `subagent` | thêm `subagent-tracker` (SubagentStart) | |
| `tool_result` của `subagent` | `subagent-stop` phía cha (theo S4), chỉ ghi nhận | |
| `agent_before_settle`, tiến trình con | `subagent-stop` (handback check) | `decision: block` ⇒ `{continue:true}` + entry chứa lý do |
| `agent_before_settle`, tiến trình gốc | `persistent-mode` (Stop) | như trên; lõi đã có `stop_hook_active` ⇒ vỏ pi đặt true ở lần continuation thứ hai |
| `session_before_compact` | `pre-compact` | |
| `session_shutdown` | `session-end` | |

`agent_type`/`agent_id` trong input: tiến trình con ⇒ `agent_type = "oh-my-beads:" + tên agent` (bỏ tiền tố `oh-my-beads.` của pi), `agent_id = PI_SUBAGENT_RUN_ID`. Tiến trình gốc ⇒ bỏ trống cả hai (như main thread CC). `--agent oh-my-beads:master` của CC ⇒ trên pi tương ứng tiến trình gốc nạp prompt master; xác định qua biến `OMB_AGENT_ROLE=master` (đã có trong code).

`transcript_path`: đường dẫn file session pi (`ctx.sessionManager`). Các chỗ đọc transcript (`readSpawnMode` trong `subagent-stop.mjs`, `copyTranscripts` trong Supervisor) phải đọc được định dạng session pi. Gom vào một hàm `readTranscript(path, host)` trong lõi.

## 5. Spike (P0)

Làm trước, mỗi spike là một extension thử trong `/tmp`, không sửa repo.

| ID | Câu hỏi | Cách kiểm | Nếu KHÔNG |
|----|---------|-----------|-----------|
| S1 | `agent_before_settle` trả `{continue:true}` có làm agent chạy thêm lượt, ở cả tiến trình gốc và tiến trình con? Message lý do có vào context? | extension đếm lượt, in kết quả | Stop: `pi.sendMessage` sau `agent_settled`. Handback thiếu ở con: Master tự kiểm handback, vỏ pi chỉ cảnh báo |
| S2 | Tên tool MCP beads-village trên pi? `.mcp.json` hiện có (npx GitHub, `${CLAUDE_PROJECT_DIR}`) chạy được không? | `pi mcp add`, liệt kê tool | bảng tên trong `toolmap.ts`; `setup omb` ghi cấu hình MCP riêng cho pi |
| S3 | Tiến trình con nạp extension OMB không? Thấy `PI_SUBAGENT_CHILD_AGENT`? Allowlist `tools:` có ẩn tool MCP? | agent thử, `extensions` bỏ trống | `subagentOnlyExtensions`; liệt kê tool MCP trong `tools:` |
| S4 | `tool_result` của `subagent` ở phía cha có message cuối của con? | in `event.content`/`details` | đọc file session con |
| S5 | `pi -p` headless: nạp agent supervisor (system prompt, tool chỉ đọc), giới hạn thời gian/chi phí, thoát khi xong? | `pi --help`, chạy thử | Supervisor chỉ còn chế độ `/supervise` do người dùng chạy |
| S6 | `subagent {action:"resume"}` giữ `PI_SUBAGENT_RUN_ID` không? | resume, so env | khóa review state theo run id gốc, lưu ánh xạ trong session |
| S7 | `tool_call` của các tool trong một message chạy song song hay tuần tự? | 2 bash cùng lúc, log thời điểm | nếu song song: thêm test race cho `review-state` (đã có `withLock`) |
| S8 | `Atomics.wait` trong tiến trình pi có làm kẹt TUI rõ rệt không? | gọi `withLock` có tranh chấp | viết `withLockAsync` dùng `setTimeout` cho vỏ pi |

Kết quả mỗi spike ghi vào `.oh-my-beads/history/pi-port/spikes/S<n>.md` (một file mỗi spike để chạy song song), gộp thành `SPIKES.md` ở gate. Cách kiểm của S1–S8 đã được mở rộng và có thêm S9–S11, xem mục 10.2. Gate: duyệt kết quả spike **và** hợp đồng C1–C6 (mục 10.1) trước khi làm P1. S1, S3, S9 thất bại thì cần duyệt lại kế hoạch.

Ước lượng: 1–1.5 ngày.

## 6. Các giai đoạn

Mỗi giai đoạn kết thúc bằng `npm test` xanh. Theo `AGENTS.md`: chạy `gitnexus_impact` trước khi sửa mỗi hàm, `gitnexus_detect_changes` trước mỗi commit.

### P1. Tách lõi khỏi vỏ CC (không đổi hành vi)

Thứ tự: script nhỏ trước để chốt mẫu, rồi script lớn.

1. `scripts/core/host.mjs`: `ccHost()` dựng từ `process.env`/`process.cwd()`. Sửa `helpers.mjs`: `hookOutput`, `simpleOutput`, `stopBlockOutput` trả object, thêm `printOutput(obj)` cho vỏ.
2. Tách lần lượt, mỗi script một commit:
   `subagent-tracker` → `session-end` → `post-tool-use-failure` → `pre-compact` → `skill-injector` → `session-start` → `keyword-detector` → `persistent-mode` (CJS: lõi viết dạng ESM, vỏ CJS `import()` động) → `subagent-stop` → `post-tool-verifier` → `pre-tool-enforcer`.
   Với mỗi script:
   - chuyển handler stdin thành `export async function handle(input, host)` trong `scripts/core/<name>.mjs`;
   - thay `process.env.X` ⇒ `host.env.X`, `process.cwd()` ⇒ `host.projectDir`, `CLAUDE_PLUGIN_ROOT` ⇒ `host.pluginRoot`;
   - thay `process.stdout.write`/`console.log` ⇒ `return`; bỏ `process.exit`;
   - vỏ `scripts/<name>.mjs` còn khoảng 10 dòng.
3. Module thuần nhận `host` thay vì đọc env: `fence.mjs` (`fenceTargets`, `probeFence`), `supervisor-launch.mjs` (`buildArgv`, `startRun`, `killRuns`: thay `process.exit` bằng ném lỗi/trả mã), `config.mjs` (`OMB_HOME`), `bash-beads.mjs` (1 chỗ `cwd`).
4. Rà trạng thái cấp module trong lõi (cache `cachedPreflight` 60 s, ...), gắn khóa theo `projectDir`.
5. `readTranscript(path, host)`: gom chỗ đọc transcript, nhánh CC giữ nguyên.
6. Test mới `test/core.test.mjs`: gọi `handle` trực tiếp cho một mẫu sự kiện mỗi hook, so với output của vỏ (bảo đảm hai đường cho cùng kết quả). Thêm kiểm tĩnh: `scripts/core/*.mjs` không chứa `process.exit`, `process.stdout`, `process.stdin`, `process.env` (trừ `host.mjs`).

Chấp nhận: 734 test cũ qua không sửa; test mới qua; `git diff hooks/` rỗng.

Ước lượng: 3–4 ngày (`pre-tool-enforcer` và `post-tool-verifier` chiếm một nửa).

### P2. Khung extension pi

1. `package.json`: thêm `"pi": {"extensions": ["./pi/extension/index.ts"], "skills": ["./pi/skills"]}` và `peerDependencies` pi-subagents.
2. `pi/extension/host.ts`: `piHost(ctx)` với `kind:"pi"`, `pluginRoot` = gốc gói, `projectDir = ctx.cwd`, `configDir = ~/.pi/agent`, env = `process.env` + `CLAUDE_PLUGIN_ROOT`/`CLAUDE_PROJECT_DIR` (cho code chưa chuyển hết).
3. `pi/extension/toolmap.ts`: bảng ở 4.2, `toCanonical(toolName, input)`, `fromCanonicalInput(toolName, updated)`.
4. `pi/extension/index.ts`: đăng ký sự kiện ở 4.3; hàng đợi context chờ chèn ở `before_agent_start`; timeout 5 s mỗi lần gọi lõi (`Promise.race`), quá hạn ⇒ fail closed như 4.1.
5. Tool `omb_ask` (`pi.registerTool`): `ctx.ui.select` khi có lựa chọn, `ctx.ui.input` khi không; không có UI (`ctx.hasUI` false) ⇒ trả lỗi. Dòng đầu câu hỏi giữ `GATE <n>` để gate check của Supervisor chạy.
6. Lệnh `/omb-doctor` gọi lõi doctor (nếu P7 chưa xong thì chỉ in trạng thái extension).
7. Test `test/pi-shell.test.mjs`: giả lập `pi` (`on` lưu handler) và `ctx`; bắn sự kiện, kiểm `block`/`event.input`/message chèn. Không cần cài pi để chạy test.

Chấp nhận: `pi -e ./pi/extension/index.ts` khởi động; gõ `omb ...` thì keyword-detector chèn context; `npm test` xanh.

Ước lượng: 2 ngày.

### P3. Cưỡng chế trên pi

Bật theo thứ tự, mỗi mục kèm test trong `test/pi-shell.test.mjs` lấy lại kịch bản tương ứng từ `guard.test.mjs`/`f-fence.test.mjs`:

1. Vai trò: tiến trình con ⇒ `agent_type`/`agent_id` từ biến pi-subagents. Peer gọi MCP `done/add/assign/cleanup/defer/undefer/sync/doctor` ⇒ block.
2. Done gate: `[REVIEW-PLAN]`, seats, `[ACCEPT]`, candidate hash qua `msg` MCP; `done()` bị chặn nếu thiếu.
3. Bash guard Peer (`br`/`bd` ghi, ghi vào `.beads`) và quy tắc file tool (`STATE-OWNER`, `masterScope`).
4. Tool ghi không rõ đích (4.2) với Peer ⇒ block.
5. Fence: `enforce.fence: on` ⇒ sửa `event.input.command` bằng `wrapFence`. `FENCE_LAUNCHERS` giữ nguyên.
6. Handback check qua `agent_before_settle` trong tiến trình con (theo S1).
7. Stop/autonomy (`persistent-mode`) qua `agent_before_settle` tiến trình gốc.
8. Nhánh chỉ có trên CC không chạy trên pi: `Monitor`, `PowerShell`, `NotebookEdit`; `perm-rules.mjs` trả "không có rule" khi `host.kind === "pi"`. Ghi rõ trong doctor.

Chấp nhận: kịch bản thủ công trên pi thật: Peer `worker` gọi `done` bị chặn; Master gọi `done` không có `[ACCEPT]` bị chặn; có `[ACCEPT]` thì qua.

Ước lượng: 2 ngày.

### P4. Agents cho pi

1. `scripts/gen-pi-agents.mjs`: `agents/*.md` → `pi/agents/*.md`.
   - `package: oh-my-beads`, `name` giữ nguyên ⇒ pi gọi là `oh-my-beads.worker`.
   - `disallowedTools` ⇒ allowlist `tools:` = tập tool pi đã biết trừ phần bị cấm (ánh xạ ngược `toolmap.ts`). `Agent` bị cấm ⇒ bỏ `subagent` khỏi `tools:` và đặt `maxSubagentDepth: 0`.
   - `model`: không ghi vào file sinh ra. Master truyền `model` lúc gọi `subagent` theo `pi.models.<role>` ⇒ `pi.models.default` ⇒ bỏ trống (mục 9.3). Đổi model không cần sinh lại agent.
   - `effort` ⇒ `thinking`.
   - `maxTurns` ⇒ không có ở frontmatter; Master truyền `turnBudget` lúc gọi `subagent` (ghi vào skill ở P5).
   - Thân file giữ nguyên, thay tên tool CC trong prompt như P5.
2. Test: file sinh ra khớp nguồn (chạy generator, so `git diff`); tập `tools:` của mỗi agent đúng.

Ước lượng: 1 ngày.

### P5. Skills cho pi

1. Đánh dấu đoạn riêng host trong `skills/**/*.md` bằng khối `<!-- host:claude -->...<!-- /host -->` và `<!-- host:pi -->...<!-- /host -->` chỉ ở chỗ cách gọi khác nhau quá nhiều. Chỗ đơn giản để generator thay.
2. `scripts/gen-pi-skills.mjs` → `pi/skills/`:
   - `Agent(subagent_type="oh-my-beads:X", prompt=...)` ⇒ `subagent({agent:"oh-my-beads.X", task:..., turnBudget:{maxTurns:N}})`;
   - `SendMessage` tới agent id ⇒ `subagent({action:"resume", id, message})`;
   - `AskUserQuestion` ⇒ `omb_ask`;
   - `${CLAUDE_SKILL_DIR}/references/...` ⇒ đường dẫn tương đối;
   - `node "${CLAUDE_PLUGIN_ROOT}/scripts/..."` ⇒ đường dẫn gói pi (generator chèn tuyệt đối khi cài, hoặc lệnh `/omb-state`).
3. Kiểm tra skill injection (`skill-injector`) và keyword: trên pi, skill `master`/`mr-fast` được chèn vào context (P2) thay vì CC tự gọi skill.
4. Test: mở rộng `test/docs.test.mjs`: `pi/skills/` không còn `AskUserQuestion`, `SendMessage`, `subagent_type`, `CLAUDE_SKILL_DIR`; đường dẫn reference tồn tại.

Ước lượng: 1.5–2 ngày (21 skill, khoảng 130 chỗ thay).

### P6. Supervisor trên pi

1. `config.json`: `supervisor.host: "claude" | "pi"`, mặc định theo host đang chạy.
2. `buildArgv` nhánh pi theo kết quả S5 (`pi -p <brief> ...` với agent supervisor, chỉ tool đọc). `isSupervisorChild` nhận cả dòng lệnh pi.
3. `copyTranscripts` dùng `readTranscript` (P1.5) cho file session pi.
4. Gate handshake (`gateCheck`) dùng `omb_ask`.
5. Test trong `supervisor.test.mjs`: `buildArgv` nhánh pi, `isSupervisorChild` với lệnh pi (dùng `host.spawn` giả).

Nếu S5 thất bại: chỉ giữ `/supervise` người dùng tự chạy ở terminal thứ hai; `supervisor.at` mặc định `[]` trên pi; doctor ghi rõ.

Ước lượng: 1 ngày.

### P7. Setup, doctor, tài liệu

1. `setup omb` nhánh pi: kiểm pi-subagents đã cài, cấu hình MCP beads-village (S2), sinh `pi/agents` và `pi/skills`, ghi `pi.models`.
2. `doctor omb` nhánh pi: extension nạp ở tiến trình gốc và con (S3), MCP trả danh sách tool, fence (`node scripts/fence.mjs --check`), Supervisor (S5).
3. README và AGENTS.md: mục "Chạy trên pi": cài đặt (`pi install`), khác biệt với CC (không có `perm-rules`, `Monitor/PowerShell`, giới hạn `agent_before_settle` một lần mỗi settle...).
4. Chạy thử end-to-end trên pi: Mr.Fast Standard một bug nhỏ; Mr.Beads Simple một tính năng 2 file, đủ 3 gate và done gate. Ghi `.oh-my-beads/history/pi-port/E2E.md`.

Ước lượng: 1.5 ngày.

## 7. Rủi ro

| Rủi ro | Ảnh hưởng | Giảm thiểu |
|--------|-----------|------------|
| Tách lõi làm đổi hành vi CC | hỏng bản đang chạy | P1 không đổi hành vi; 734 test là lưới an toàn; một script một commit, dễ revert |
| `process.exit`/`process.stdout` sót trong lõi | tắt hoặc làm rối TUI pi | kiểm tĩnh ở P1.6 |
| Trạng thái module sống suốt phiên pi | quyết định sai do cache cũ | P1.4; test gọi `handle` nhiều lần liên tiếp |
| `Atomics.wait` kẹt event loop | TUI đứng khi tranh lock | S8; `withLockAsync` cho vỏ pi |
| `agent_before_settle` chỉ một continuation mỗi lần settle | Peer có thể dừng khi vẫn thiếu handback lần hai | CC cũng chỉ chặn một lần (`stop_hook_active`), hành vi tương đương |
| Tool mới của pi hoặc extension khác ghi file mà `toolmap` không biết | lọt quy tắc file cho Peer | mặc định chặn tool ghi không rõ đích với Peer (4.2) |
| Fence chỉ bao `bash`, không bao tool ghi khác | như trên CC | giữ ranh giới như AGENTS.md mô tả |
| pi/pi-subagents đổi API | vỏ pi hỏng | ghi phiên bản tối thiểu trong `package.json`; `pi-shell.test` bắt lỗi dạng sự kiện |
| Hai bản skill lệch nhau | hướng dẫn sai trên một host | sinh bằng script, test so nguồn |

## 8. Ước lượng tổng

| Giai đoạn | Công |
|-----------|------|
| P0 Spike | 1–1.5 ngày |
| P1 Tách lõi | 3–4 ngày |
| P2 Khung extension | 2 ngày |
| P3 Cưỡng chế | 2 ngày |
| P4 Agents | 1 ngày |
| P5 Skills | 1.5–2 ngày |
| P6 Supervisor | 1 ngày |
| P7 Setup, doctor, docs, E2E | 1.5 ngày |
| Tổng | khoảng 13–15 ngày làm việc |

P1 có giá trị riêng cả khi dừng port: lõi test được trực tiếp, vỏ CC mỏng hơn. Có thể duyệt và làm P0 + P1 trước, quyết định tiếp sau khi có kết quả spike.

## 9. Quyết định đã chốt

1. **Backend subagent:** chỉ hỗ trợ pi-subagents, bỏ pi-task. Lý do:
   - pi-subagents đặt `PI_SUBAGENT_CHILD`, `PI_SUBAGENT_CHILD_AGENT` và run id cho tiến trình con (`src/runs/shared/pi-args.ts`). Vỏ pi đọc được vai trò.
   - pi-task không đặt biến nào báo vai trò con (chỉ có `PI_TASK_BACKEND`, `PI_TASK_CHILD_NO_EXTENSIONS`...).
   - pi-task có backend `sdk` chạy con trong cùng tiến trình (`dist/subagent/runSdk.js`): env và extension dùng chung với cha, nên không phân biệt được Master với Peer theo tiến trình.
   - pi-task với `--fast` hoặc `PI_TASK_CHILD_NO_EXTENSIONS=1` chạy con bằng `--no-extensions` (`dist/subagent/buildArgv.js`). Extension OMB chỉ nạp khi nằm trong `requiredExtensions`, nếu không thì Peer không bị kiểm soát.
   - pi-task có 4 đường chạy con (sdk, herdr, tmux, durable), mỗi đường phải test riêng.
   Vỏ pi lấy vai trò qua một hàm `roleSource` để thêm pi-task sau không phải sửa lõi.
2. **File sinh ra:** commit `pi/agents` và `pi/skills` vào repo; test kiểm file khớp với generator.
3. **Model:** người dùng tự chọn. `~/.oh-my-beads/config.json` có `pi.models.<role>` = `"provider/model-id"` (tùy chọn kèm thinking, ví dụ `"anthropic/claude-sonnet-4-5:high"`) và `pi.models.default`. Thứ tự: role ⇒ default ⇒ bỏ trống (model hiện tại của pi). `setup omb` cho chọn từ `pi --list-models`; `doctor omb` báo id không tồn tại.
4. **Quy trình:** không chạy bằng Mr.Beads; task được ghi vào beads-village (team `pi-port`) để làm tay.

## 10. Sửa theo review (thắng các mục trên khi mâu thuẫn)

> **Đã bị thay thế bởi `.oh-my-beads/history/pi-port/CONTRACTS.md`.** Chỗ nào mâu thuẫn thì CONTRACTS.md thắng (kể cả mục 10 này).

Nguồn: `.pi-subagents/artifacts/b3330bce_reviewer_0_output.md`. Số trong ngoặc là số finding của review.

### 10.1 Hợp đồng phải chốt trước P1 (C1–C6, viết ở `.oh-my-beads/history/pi-port/CONTRACTS.md`)

- **C1. Danh tính workflow (1).** Tách `(workflow project root, workflow session id)` của Master khỏi cwd, session và transcript riêng của mỗi tiến trình. Con có danh tính ổn định cùng đích resume `(runId, index)` của pi-subagents. Con chỉ được ghi nhận khi có xác nhận launch thật, không đoán lúc preflight. Chỉ tiến trình gốc làm bootstrap, cancel, shutdown và dừng Supervisor: con thoát không được chạy `session-end` trên phiên cha. Con OMB thiếu hoặc sai danh tính bị chặn trước mọi lệnh được bảo vệ. `state-bridge` và `keyword-detector` (hiện dùng state cấp project) gắn vào cùng workflow. Chưa hỗ trợ cwd khác hoặc nhiều con trong một lệnh thì chặn các dạng đó.
- **C2. Thứ tự `done` (2).** Preflight tuần tự không phải tuần tự hóa: pi chạy các tool cùng message song song sau preflight. `done` được đánh giá lúc thực thi, trong guard hoặc một đường close do OMB kiểm soát; các lệnh ghi vào path được bảo vệ bị loại trừ tới khi `done` xong; batch cùng message có `done` lẫn ghi xung đột thì bị từ chối; tính cả lệnh ghi đang chạy ở con. Trường hợp `done` khi chưa thấy `msg` nào (`gate-blind`) phải được nêu rõ: giữ cảnh báo và hiện ra, hoặc từ chối khi readiness chưa xác nhận đường review.
- **C3. Bề mặt tool đóng (3).** Danh sách tool/đường được **hỗ trợ** cho mỗi vai; tool không phân loại bị chặn trong workflow đang chạy. Tool ghi nhiều đích: kiểm mọi đích hoặc tắt ở bản đầu. `subagent` chỉ cho các dạng launch/resume đã kiểm (bản đầu: một agent đã biết, một project mỗi lệnh). Readiness của extension OMB ở con là bắt buộc để launch: thiếu extension hoặc không rõ danh tính thì không launch. Ghi rõ ranh giới tin cậy với các extension khác có thể sửa `event.input` sau OMB (xem S11).
- **C4. Transport beads-village (4).** Một transport và một chế độ exposure duy nhất (ứng viên: MCP direct của pi), nguồn cấu hình pi (`~/.pi/agent/mcp.json` / `.pi/mcp.json`), dựa trên `.mcp.json` hiện tại (`beads-village@2.1.0`, `BEADS_WS`). Lệnh bị cấm không bao giờ tới server; grant một phần chỉ hash các path được cấp; không mất `msg` thành công, không ghi nhận `msg` lỗi là thành công; giữ `structuredContent` khi thêm context OMB. Không cấu hình hai cầu nối độc lập.
- **C5. Path được bảo vệ và lệnh shell thật (5).** Một tập path bảo vệ theo host dùng chung cho luật file và fence OS: cấu hình pi thật (`PI_CODING_AGENT_DIR`/`--agent-dir`, project `.pi/`), đường launch MCP/extension, state OMB, gói OMB, dữ liệu bead; resolve real path. Peer có fence phải chạy shell đã biết, không có `shellCommandPrefix` ngoài kiểm soát, hoặc fence cài ở chỗ thực thi shell. Test chứng minh lệnh thật chạy bên trong fence, không chỉ thấy template bọc.
- **C6. Ranh giới lỗi và thời hạn (6).** `Promise.race` không ngắt được code đồng bộ. Hook nặng (enforcer, ledger review, probe fence, preflight Supervisor) chạy qua ranh giới tiến trình hoặc worker có thể hủy, không commit state sau khi hết hạn; handler nhẹ (prompt/context) chạy trong tiến trình. Phân biệt bốn trường hợp: bị từ chối, gate bên trong lỗi, hết giờ, thiếu guard; chính sách fail cho lệnh được bảo vệ trên pi; hành vi CC giữ nguyên. Điều này sửa mục 2.3 và kiến trúc mục 4: vỏ pi không gọi `handle` của enforcer trong tiến trình pi cho tới khi S8 chứng minh được giới hạn thời gian.

### 10.2 Spike sửa và thêm

| ID | Thay đổi |
|----|----------|
| S1 | Chạy ở đúng chế độ launch con đã cài; handback sai, sửa lại, rồi một run độc lập sau đó; marker một-lần-retry reset theo run logic; kiểm cả abort (8) |
| S2 | Dựa trên `.mcp.json` hiện tại; trong fixture riêng gọi thật `reserve`, `msg`, `done` và phản hồi lỗi từ root lẫn Peer, qua đường direct và mọi đường lồng (codemode) đang bật (4) |
| S3 | Thêm: extension thiếu hoặc lỗi ở con, danh tính không rõ; `tools:`/`extensions:` của agent có làm mất handler `tool_call` không (3) |
| S4 | Thêm: launch async trả `results: []` ngay; tìm đường hoàn tất async thật và cách lấy handback đúng một lần (8) |
| S5 | Thêm: ghi đúng một file report, không ghi thêm, không gọi MCP ghi; tiến trình detached nhận đúng host, model, transcript, danh tính để kill; có trần chi phí hay không (9) |
| S7 | Thay `sleep` bằng test xác định: candidate đã ACCEPT, cùng message có `done` và một lệnh ghi có hiệu ứng trễ (2) |
| S8 | Mở rộng: Git/file đồng bộ chậm, probe fence 3 s, ghi async trễ sau khi hết hạn; kết luận ranh giới tiến trình cho C6 (6) |
| S9 (mới) | Cha thật + hai con: một ledger OMB, reservation riêng, một con resume, một con thoát mà cha vẫn active (1) |
| S10 (mới) | `shellCommandPrefix`, shell tùy chỉnh, `--agent-dir`; lệnh bị fence chạy thật bên trong fence (5) |
| S11 (mới) | Thứ tự handler `tool_call` giữa nhiều extension: extension nạp sau có sửa được input đã kiểm không (3) |

### 10.3 Lát dọc ngay sau P0 (11)

Trước khi làm tiếp các bước tách lõi rủi ro thấp: một profile pi sạch, phiên bản pi được hỗ trợ, MCP khai báo thật, đúng chế độ launch con, ledger chung, shutdown của con, một `done` được duyệt và một `done` bị chặn. Sau lát dọc thì ước lượng lại.

### 10.4 Sửa giai đoạn

- **P1 (10).** Thêm hàm dựng output thuần bên cạnh wrapper cũ, đổi cùng lúc với từng hook, cuối cùng mới bỏ wrapper. `slpContext` chỉ sống trong một lần gọi. Hợp đồng host/clock/env áp cho cả đồ thị import (kể cả `resolve-state-dir`, `helpers`), test gọi lặp cùng project và xen kẽ host khác nhau. Thêm fixture đường lỗi của CC. Cache Supervisor 60 s là state lưu file, không phải state module. `test/run-all.mjs` đã tự tìm `*.test.mjs`, không cần sửa runner.
- **P2/toolmap (10).** Edit của pi dùng `oldText`/`newText`; OMB hash `old_string`/`new_string`: ánh xạ đổi cả tên trường.
- **P2.1, P4, P5 (7).** `files` trong `package.json` có `pi/`; khai báo discovery agent (`pi-subagents.agents`); test cài từ gói đã pack, ngoài cây nguồn, profile sạch. Model và budget do adapter áp vào mọi launch (foreground, background, resume), không dựa vào prompt; `turnBudget.maxTurns` chỉ là giới hạn mềm, ghi rõ. Test role ⇒ default ⇒ bỏ trống, kèm hậu tố thinking, bằng launch input bắt được. File sinh ra dùng gốc gói lúc chạy, không đường dẫn tuyệt đối.
- **P3.5, P1.5 (8).** Tách launch, kiểm/retry và kết toán cuối; handback lấy một lần từ message foreground hoặc đường hoàn tất async thật. Giữ metadata spawn-mode tin cậy thay vì quét chuỗi transcript. Đo context bằng API của pi thay vì bộ đếm kiểu CC. Matrix: handback đúng/thiếu, abort, timeout, resume, không có session.
- **P6 (9).** Supervisor là port bảo mật: writer đúng path report, test thất bại nếu nhận ghi thêm hoặc MCP ghi. Không chứng minh được trần chi phí thì Supervisor tự động trên pi bị hoãn (chỉ chạy tay), và đó phải là quyết định thu hẹp phạm vi được duyệt.
- **Cảnh báo (P3).** Mỗi loại thông báo được xếp vào: vào context model, kênh chẩn đoán, hoặc block. `notify` không thấy được ở chế độ `-p`/JSON không thay được cảnh báo. Test cả TUI lẫn headless.
- **P3.6, P3.2, P7.3, P5b, epic (11).** P3.6 phụ thuộc P4 (agents) hoặc fixture tương đương. P3.2 dựng trạng thái không-blind trước khi kiểm chặn khi thiếu ACCEPT. E2E dùng Complex cho 3 gate (Simple chỉ có 2) và yêu cầu kết quả thành công. Thêm lỗi parallel/async/resume vào matrix. Mỗi keyword phụ (setup, doctor, learner, external context, update) được ánh xạ hoặc loại trừ rõ, không lọt chỉ dẫn `Skill` của CC. Epic có tiêu chí phát hành: bằng chứng chạy thật, tài liệu, không còn blocker cưỡng chế.

### 10.5 Ước lượng

13–15 ngày ở mục 8 là cho bản prototype, không có dự phòng. Ước lượng lại sau lát dọc, tách riêng thời gian cho tool/hủy, hồi quy bảo mật trên host thật, và quyết định Supervisor.

### 10.6 Rủi ro mới: extension ở tiến trình con

Child của pi-subagents với `tools:` giới hạn chạy được nhưng không thấy dấu vết nén của jblugin trong session reviewer (`b3330bce`: 148 lệnh tool, 266k token, 0 lần nén). Extension OMB có thể gặp cùng vấn đề: handler sự kiện chạy nhưng tool của extension bị `--tools` ẩn. S3 phải kiểm cả hai.
