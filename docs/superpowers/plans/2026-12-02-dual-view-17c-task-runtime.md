# 17C 任务运行时桥接（2026-12-02）

设计稿：`docs/superpowers/specs/2026-12-01-dual-view-landing.md` 第六节。分支 `feat/task-runtime`，base `0267651`（PR #63 合并点）。前置：17A（PR #62）、17B（PR #63）已合并。

## 一、盘点结论（main `0267651`）

| 设计稿要求 | 现状 | 缺口 |
| --- | --- | --- |
| 任务 IPC start / cancel | `preload` 的 `ai` 桥只有 actions/selection/document/review/analyze/summarize/workspace/links/provider；`main.cjs` 无 `ai:task:*` | 全部 |
| 主进程 → 渲染层事件流 | `main.cjs` 唯一的 `webContents.send` 是 `update:progress`（有进度校验回调模式可抄）；没有任何 `ai:` 事件 | 全部 |
| harness abort | `harness.mjs` `runAgent` 无 `signal`；`onStepFinish` 只写 trace | `abortSignal` 透传 + 中断返回已完成部分 |
| 单步事件 | `durationMs` 是累计耗时；无 `label / target / resultCount` | 按步计时、补字段、回调选项 |
| 渲染层逐步轨迹 / 等待计数 / 中断 | `addTrace` 在结束后整份渲染；无中断按钮；`AI_BUSY_BUTTONS` 封四类按钮 | 全部 |
| 任务成果进提案仓库 | `proposals.js` 支持 `source`，17B 只用了 `selection / review` | `source: 'task'` |

**可复用的测试设施**：`tests/harness.test.cjs` 的 `withScriptedServer`（按轮脚本化网关，可做"第二轮挂起 + abort"）；`tests/folder-open-security.test.cjs` 的 `Module._load` 打桩 electron 模式（可抓 `ipcMain.handle` 注册的 handler）。

## 二、决策（与设计稿的三处偏离，需维护者知悉）

1. **scope 形状**：设计稿写「文件夹路径数组 + 当前文档」。沿用 `ai:workspace` 的先例——**范围由主进程按已导入文件夹固定，渲染层不能指定路径**。scope = `{ document: boolean, folders: boolean }`，`folders: true` 时主进程从 `sessionState.folders` 取。渲染层给路径等于给任意磁盘读取开口，与 H2 的边界不一致。
2. **事件类型**：设计稿列了 `text-delta`。`generateText` 是非流式调用，没有 delta；伪造 delta 是对用户撒谎。本期只发 `step-start | step-end | done | error | cancelled`，`step-end` 带 `text`（最终步的文本）。等改成 `streamText` 时再加 `text-delta`，枚举里预留位置但不实现。
3. **切文档即取消**：任务进行中切文档（`resetAIContext`）→ 渲染层调 `cancel`。任务产出的是针对旧文档的提案，让它跑完只会把提案写进错误的桶；人保留控制权，取消是最保守的选择。

**不做**：任务持久化 / 历史（条目 22）、`auto` 模式与写工具、后台常驻、多任务排队、整篇草稿的"新文件成果"（面板展示 + 用户自己走另存为）。

## 三、实现

### T1 `desktop/ai/harness.mjs`：abort 与单步事件

- `runAgent({ …, signal, onStepStart, onStepFinish })`：`signal` 透传 `generateText({ abortSignal })`。
- `onStepStart(step)` 记步起点，`onStepFinish(step)` 算**单步** `durationMs`；trace 条目补 `label`（`registry[name].label`，未知工具为空）、`target`（`args.folder` 取 basename / `args.title`，不取 `query`——正文不该进事件）、`resultCount`（工具返回的 `results / backlinks / broken` 数组长度，取不到则不带）。
- 中断：捕获 `AbortError`（或 `signal.aborted`），返回 `{ text: 已完成步的文本, trace, steps, cancelled: true }`，不抛。
- 回调选项：`onStepStart / onStepFinish` 由调用方注入，每步事件 = trace 条目同形（+ `stepIndex`）。保持纯函数风格，不引入状态。

### T2 `desktop/ai/task-runtime.cjs`（新建，CommonJS，无 electron 依赖）

- `validTaskGoal`：字符串、trim 非空、≤ 4000。
- `validTaskScope`：缺省 `{ document: true, folders: false }`；只认两个布尔字段，其余键拒绝。
- `validTaskEvent(payload)`：preload 侧回调只接收经校验的对象——`taskId` 字符串 ≤ 64、`type` 枚举、按类型校验字段（字符串有上限、数字为有限数）。
- `createTaskRuntime({ run, send, resolveFolders })` → `{ start, cancel, active }`：
  - `start(goal, scope, { trusted })`：`trusted !== true` → `{ ok:false, message:'不受信任的任务请求' }`；已有活动任务 → 拒绝不排队；每任务一个 `AbortController`；`taskId = 't_' + ts36 + rand`。
  - 事件全部经 `validTaskEvent` 后再 `send('ai:task:event', payload)`；`finally` 清活动任务。
  - `cancel(taskId, { trusted })`：不匹配 / 无活动 → `{ ok:false }`；否则 `abort()` → `{ ok:true }`。
- `desktop/ai.cjs`：`runTask({ goal, scope: { document, folders }, signal, onStepStart, onStepFinish })` → 复用 `runAgent` 的接线（provider / tools / `mapSdkError`），任务提示词与审阅同一 JSON 格式（`items[{position,original,suggested,reason}]`，无法修改输出 `[]`），结果 `parseReviewItems` → `{ text, items, trace, truncated, cancelled }`。
- `desktop/main.cjs`：`ipcMain.handle('ai:task:start' | 'ai:task:cancel')`，`trusted = isTrusted(event)`，`send = (channel, payload) => win.webContents.send(...)`，`resolveFolders = () => sessionState.folders`。主进程只做接线，逻辑在 runtime 里。
- `desktop/preload.cjs`：`ai.taskStart(goal, scope)`、`ai.taskCancel(taskId)`、`ai.onTaskEvent(cb)`；校验函数 `require('./ai/task-runtime.cjs')`——preload 与主进程同一份校验，不会两处漂移。

### T3 `web/ai.js`：面板「任务」tab

- 新 tab：目标输入 `#ai-task-goal`、范围复选（当前文档 / 已导入文件夹，后者无文件夹时禁用并说明）、「开始」/「中断」按钮、运行区 `#ai-task-run`。
- 运行中：`setAIBusy(true)`（开始变中断）；等待计数「已等待 n 秒」从 `start` 发出起每秒 +1，首个 `step-start / step-end / done` 到达即停；轨迹逐步追加 `<ol class="ai-trace-list">`（含 label / target / 单步耗时 / 结果条数 / outcome），不等结束。
- `done`：`items` → `addProposal(aiDocKey, { source:'task', label:'任务建议 n', original, suggested, reason })`，进提案仓库（面板卡 + 正文标记由 17B 订阅自动渲染）；`text` → 展示 +「另存为新文档」提示（走现有 `saveAs`，由用户触发）。`cancelled` → 标记「已中断」，保留已完成步骤与文本。`error` → 中文提示。
- 切文档 / `resetAIContext`：若有运行中任务先 `cancel`。
- 顺手收掉 17B 的 S1–S3：`acceptAIProposal` 写入成功但 `setProposalStatus` 抛错时的残余不一致——改为先置终态（终态写入失败则不写盘）或捕获后记录，不静默。

### T4 测试

| 层 | 文件 | 覆盖 |
| --- | --- | --- |
| harness | `tests/harness.test.cjs` 新增 | 第二轮挂起的网关：第一步完成后 abort → `cancelled:true`、trace 保留已完成步、不抛；`onStepFinish` 事件的 `durationMs` 为单步、`resultCount / target` 正确、不含正文 |
| runtime | `tests/task-runtime.test.cjs`（新） | 非法 goal / scope 被拒；`trusted:false` 被拒；单任务约束（第二个 start 被拒）；cancel → `cancelled` 事件；非法事件 payload 不被 send |
| main 侧 | 同上，`Module._load` 打桩 electron 抓 handler | 未信任 event 调 `ai:task:start` 被拒；可信 event 把 goal 透传到 runtime（stub runtime） |
| 渲染层契约 | `tests/web/task_runtime_test.py`（新，`inktest._FAKE_AI` 补 `ai.task`） | 等待计数出现并在首事件后停止；轨迹逐步到达；`done.items` 进提案仓库（两处同源）；中断后保留已完成步骤并标「已中断」；切文档取消运行中任务 |
| 桌面 e2e | `tests/desktop-e2e.cjs` R2 | 真实 Provider：start → `done` → 建议卡或文本；再 start 后 300ms 内中断 → `cancelled`。SKIP 规则与 R1 同（`.env` 缺失 / Provider 不可达） |

登记：`AGENTS.md` 套件列表 + 伪造边界说明、`web.yml`、README「未发布」、路线图 17C 记录。

### T5 机器门与闭环

`npm run check && npm test` → 19+1 套网页回归 → `test:desktop`（含 R1/R2）→ PR → 对抗性复审（干净上下文）→ 修复 → 贴 PR。

## 四、风险

- **abort 在 SDK 里的表现**：`generateText` 收到 `abortSignal` 后是抛 `AbortError` 还是返回部分结果——T1 先用脚本化网关实测，按实测行为写中断分支，不猜。
- **面板 tab 膨胀**：面板结构是"留白"项，本期只加一个 tab，不做模式选择器。
- **真实 Provider 不调工具**：R2 不能断言一定有 `step-start`（小模型可能直接作答）；只断言 `done` 与成果形态。契约用例用 fake 保证逐步到达。
