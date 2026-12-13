# 任务层工作包设计稿（v0.15 · 功能 7/8/9 + 条目 26 未做项）

- 日期：2026-12-08
- 分支：`v015/task-layer`（worktree `.worktrees/t-task-layer`）
- 上游设计：`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md`、17C/22/26 计划记录
- 范围边界：本稿只覆盖任务层（问答范围、多文档检索、控制台发起/中断、升级入口、上下文服务）；
  行内候选、提案卡、分析 tab、Agent 面板形态、停靠常量、窗口尺寸/菜单均不在本包。

## 1. 目标与非目标

### 1.1 本包要落地
1. 功能 7：多文档检索与问答，桥接三件套齐全，显式范围选择，发送前可见上下文范围，截断可控，引用可定位。
2. 阶段 0 上下文服务：渲染层只声明范围意图，主进程决定实际读什么、读多少。
3. 条目 26 第 2 项：控制台内可重新发起 / 发起新任务，运行中可中断。
4. 条目 26 第 3 项：任务侧提供「交给 Agent 处理」升级入口，复用既有 taskStart 通道。
5. `@` chip 的数据层：与显式范围选择共用同一套候选与校验口径。

### 1.2 明确不做（红线，见 AGENTS.md 与条目 24/26）
- 不做多 Agent 协作、任务间自动编排、后台常驻/定时执行、云端队列、Agent 直接写盘或跳过人确认。
- 不改 `tasks.json` schema；控制台不新增写通道、不新增桥接动作。
- 不改 `web/agent-panel-state.js` 的停靠常量；不改 `main.cjs` 窗口尺寸与 Menu 模板；不改 `web/app.js`、`index.html`、`styles.css`、`proposals.js`、`inline-suggestion.js`。
- 功能 8「AI 生成新文档」、功能 9「知识卡片 / 补全章节」的专属动作 UI 本包未落地，原因见 §7。

## 2. 阶段 0 上下文服务口径

范围按以下顺序扩展，每一档都必须由用户显式勾选，不默认上传：

1. 当前选区（既有 `buildSelectionContext`，本包不动）；
2. 当前文档（既有 `buildDocumentContext`）；
3. 用户勾选的已导入文件夹（本包新增的多文档路径）。

### 2.1 职责分层
- **渲染层**：只持有范围意图 `{ document: boolean, folders: string[] }` 与工作区元数据（roots / documents 清单，不含正文）。不发任意磁盘路径作为「读取请求」。
- **主进程**：复核文件夹必须命中 `sessionState.folders` 白名单；从本地工作区索引取文档；逐篇与合集按 `CONTEXT_LIMITS` 截断；回答只回传定位元数据。

### 2.2 模块
- `desktop/ai/scope.cjs`：纯函数校验与白名单解析（主进程与单测共用）。
- `desktop/ai.cjs#gatherScopeDocuments`：把范围意图解析成 `{ documents, references, report }`。
- `web/ai-scope.js`：渲染层候选整理、范围说明文案、`@` 提及解析（纯数据，不碰桥接）。

## 3. 桥接通道清单

| 通道 | 方向 | 入参校验（preload） | 主进程边界校验 | 说明 |
| --- | --- | --- | --- | --- |
| `ai:multidoc`（新增，独立通道，不改既有 `ai:document`） | renderer → main | `validMultidocQuestion`（1..4000 字）；`validMultidocScope`（`document` 布尔 + `folders` 字符串数组，去重、≤50、单条 ≤1024）；历史走既有 `validAiHistory`；当前文档走既有 `validAiDocument` | `isTrusted(event)`；同一口径再校验一次；`resolveScopeFolders` 白名单复核；空文档集合拒绝 | 功能 7 主通道 |

既有通道复用，**未新增写通道**：`ai:task:start`、`ai:task:cancel`、`ai:workspace`、`folderOpen`、`saveAs`。

### 3.1 两份校验一致性（红线护栏）
preload 沙箱不能 `require` 本地文件，因此校验在 preload 与主进程各带一份。
`tests/scope.test.cjs` 的一致性用例加载 preload（伪造 electron），对一组正反样例同时跑
preload 暴露的 `ai.multidoc(...)` 与主进程 `validateMultidocQuestion/validateMultidocScope`，
断言两边结论（通过/拒绝 + 拒绝文案）一致。

## 4. 功能 7：多文档问答

### 4.1 范围选择
- 问答 tab 内：「当前文档」复选框（默认勾）+ 从 `ai.workspace()` 白名单拉取的已导入文件夹复选框。
- 发送前 `#ai-context-notice` 显示：范围条目、文档总数、单篇/合集字数上限（`describeScope`）。
- 勾选文件夹后发送走 `ai:multidoc`；未勾文件夹则维持既有 `ai:document` 单文档路径。

### 4.2 主进程读取与截断
- `gatherScopeDocuments`：当前文档文本来自渲染层对象；文件夹文档来自本地工作区索引。
- 单篇封顶 `CONTEXT_LIMITS.document`，合集超 `CONTEXT_LIMITS.folder` 时 `report.truncated = true`。
- 复用既有 `truncateText`；不新增独立截断策略。

### 4.3 引用定位
- 回答附带 `references: [{ folder, path, title }]`。
- 带 `folder + path` 的条目渲染「打开 标题」按钮，点击走既有 `folderOpen`（主进程 `resolveSafeInFolder`
  强制文件位于已导入文件夹内、`noFollow`）；缺 `folderPath` 的引用只展示标题，不给一键打开，如实说明。

## 5. 条目 26 第 2 项：控制台发起与中断

- **中断**：控制台详情对 `running` 任务渲染「中断任务」按钮；内存中在跑的任务走既有 `cancelAITask`
  （带 UI 复位），历史残留 `running` 记录直接调既有 `ai:task:cancel`。
- **新建**：侧页头部「新建任务」按钮 → `setViewMode('ide')` + 切到任务 tab + 聚焦目标输入，复用既有启动流程。
- 轨迹仍走同一个 `onTaskEvent` 事件源，按 `taskId + aiContextVersion` 双重校验（17C 既有口径）。
- 范围与当前文档耦合的处理：控制台不另存范围；发起时回填任务面板既有范围开关，仍由 `runTaskCore`
  统一做版本校验与作废取消。

## 6. 条目 26 第 3 项：升级入口

- 任务侧导出 `escalateToTask(goal, scope)`（`web/ai.js`），挂到 `window.inkstoneAI.escalateToTask`。
- 复用既有 `taskStart` 通道；不新增写通道、不新增桥接动作。
- **调用点留给 AI 闭环代理**：在 `runAISelection` / `openInlineInPanel` 需要把当前请求升级为任务时调用。
  本包不改动选区操作与行内候选区域。

## 7. 偏离与未落地项（需维护者拍板）

### 7.1 功能 8：AI 生成新文档（未落地专属动作）
红线要求：AI 只产出内容到渲染层，用户审阅后点「另存为」走既有 `saveAs` 通道落盘，AI 绝不自己写盘。
当前编辑器「另存为」落盘依赖编辑器缓冲与快照链路，该链路位于 `web/app.js` / 编辑器层（本包隔离区，禁止改动）。
在不新增写通道、不碰编辑器缓冲安装入口的前提下，专属「生成草稿 → 存为新文档」按钮无法在本包内闭环。
- 现状可复用：既有任务成果 / 问答回答的展示与既有保存入口一致。
- 待拍板：是否允许在编辑器层新增「载入草稿到未命名缓冲 → 既有 saveAs」的渲染层入口（属另一代理区域）。

### 7.2 功能 9：整理 / 知识卡片 / 章节补全（未落地专属动作）
- 就地修改提案已由既有任务成果路径覆盖（`addProposalsFromItems` 进 `proposals.js` 仓库，本包不改该仓库）。
- 「结构化新文档 / 知识卡片」出口同 §7.1，受编辑器缓冲入口约束，本包未做专属 UI。

### 7.3 `@` chip 视觉选择器（数据层已备，UI 未做）
- `web/ai-scope.js#parseMentions` 已按候选匹配标题/根路径；输入框唤起的浮层选择器属视图层，本包未实现。
- 无论 chip 如何回填，范围最终仍按 §3 主进程白名单复核，chip 不能绕过校验。

## 8. 风险与验证

- 校验口径漂移：由 `tests/scope.test.cjs` 一致性用例锁；变异检查记录见实施记录。
- 多文档上下文膨胀：`gatherScopeDocuments` 双档截断，`report.truncated` 如实回传。
- 跨任务串台：沿用 `taskId + version` 双校验，未改动事件源。
