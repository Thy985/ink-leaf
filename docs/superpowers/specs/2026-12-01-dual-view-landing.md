# 双视图落地（条目 17）设计

日期：2026-12-01
状态：v1（2026-12-01 维护者拍板四项决策，见第九节；下一步转计划）
前序：`2026-11-28-dual-view-architecture.md`（架构）、`2026-11-28-dual-view-prototype.md`（原型范围）、条目 24 决策（单 Agent / 本地 / 人逐条确认）、条目 18（`inkstoneView`）、条目 21（多文档状态，PR #61 已合入 `f261634`）

## 一、现状盘点（main `f261634`）

条目 17 验收的每一句，对照仓库现状：

| 验收 | 现状 | 缺口 |
| --- | --- | --- |
| 三态可显式切换且入口常驻 | 只有 `toggleAIPanel` 开/关。AI 面板是 `position:fixed` 右侧 340px 浮层（z-index 8），>900px 时 `body.ai-open` 给主区留 padding；`.workspace` 是 `sidebar + main` 的 flex，没有「栏」的概念 | 三态状态机、常驻入口、并排与 Agent 主位两种布局 |
| `<900px` 退化为抽屉并提示 | ≤900px 面板仍浮在主区上方、不留 padding，没有抽屉语义也没有提示 | 抽屉形态 + 提示 |
| 提案勾选在正文与 Agent 摘要两处同源，无「全部采纳」 | 提案只存在于 AI 面板的 `.ai-proposal-card`（选区操作一卡一提案；审阅 `renderReviewItems` 多条）。正文无任何标记。`aiProposalSelections` 是选区缓存，不是提案仓库 | 单一提案来源、正文侧的变更块呈现、勾选状态、`已选 n/m` 确认条。「无全部采纳」已满足 |
| 工具轨迹含动作/目标/耗时/结果条数；首字等待计数；中断保留已完成步骤 | `addTrace` 在回答**结束后**一次性渲染 `<details>`；字段只有 `toolName / argsDigest / outcome / reason`；`durationMs` 是累计耗时不是单步耗时；无结果条数；无逐步事件；无中断 | 单步事件流、单步耗时与结果条数、等待计数、中断通道 |
| 桌面端与 Web 端一致 | AI 仅桌面端（`window.desktop.ai`）；Web/Android 无 AI | 布局与三态须在 `web/` 内两端共用，Web 端 Agent 栏为「仅桌面端可用」的空态 |

任务运行时的真实情况：`desktop/ai.cjs` 的 `runAgent` 只在**长文档问答**内部使用；preload 白名单没有任务通道；主进程没有任何 `webContents.send('ai:…')`；`harness.mjs` 有 `onStepFinish` 钩子但**没有 abort**，trace 在循环结束后整份返回。

结论：条目 17 不是一项纯视图层工作。验收 1、2 是视图层；验收 3 需要一个尚不存在的提案仓库；验收 4 需要主进程新增任务 IPC、事件流与中断——这是 `desktop/` 红线区。

## 二、目标与非目标

**目标**：路线图条目 17 的五条验收，原样。

**非目标**（有归属，不在这里做）：

- 任务持久化与历史成果 → 条目 22（`tasks.json` 式，不存正文）
- 并排宽度下的紧凑工具栏 → 条目 19；固定态门槛重估 → 条目 20
- 架构稿「第一阶段：Document-centric 做扎实」里的 `@` 上下文 chip 与删除分析 tab → 不属于本条目，另立条目（提案同源会顺带完成「统一变更块」的一半，见 17B）
- 多 Agent、任务间编排、后台常驻、Agent 直接写盘 → AGENTS.md 非目标，不扩大

## 三、范围拆分（建议三个独立 PR）

依赖方向：17A ← 17B、17A ← 17C；17B 与 17C 互不依赖。每段独立过机器门 + 对抗性复审，红了不进下一段。

### 17A 视图骨架（仅 `web/`）

三态状态机、常驻入口、三种容器形态、与沉浸态和多文档的关系。零 IPC 改动，桌面与 Web 行为一致。

### 17B 提案同源（`web/`，可能触及 `renderer.js` 的装饰层）

提案仓库作为唯一来源；变更块同时呈现在 Agent 面板与文档正文；勾选同源；底部确认条。

### 17C 任务运行时桥接（`desktop/` 红线区 + `web/`）

任务 IPC（启动 / 取消）、主进程→渲染层的事件流、harness 的 abort 与单步事件、渲染层的逐步轨迹 / 等待计数 / 中断保留。

## 四、面板模型（17A）

路线图里的「三态」不另设状态机，直接落成两个正交属性：

```
agentPanel ∈ { hidden, right, left }   // 写在 body[data-agent]，用户可选
dock       ∈ { docked, floating, drawer }   // 由视口宽度决定，用户不可选
```

| `data-agent` | 路线图语义 | 布局 |
| --- | --- | --- |
| `hidden` | 仅文档 | 现状：`sidebar + main` |
| `right` | 并排 | Agent 面板成为右侧一栏，`main` 让位 |
| `left` | 仅 Agent | Agent 面板占左侧主位，文档成为右侧可按需拉出的侧页 |

「Agent 在左」因此只是一个位置值而非另一种「态」；以后加「面板在下方」或「独立窗口」只是多一个值。**实现约束**：JS 只改 `body` 的 data 属性，所有布局差异写在 CSS，不在 JS 里移动 DOM——否则 640 / 850 / 900 三个既有断点会和面板态互相打架。

**dock 规则**：`DOCK_BREAKPOINTS = { docked: 1180, drawer: 900 }`，是初值而非验收项，条目 20 测量后只改常量。

- 视口 ≥ `docked`：面板占布局宽度，文档区收窄，不重叠
- `drawer` ≤ 视口 < `docked`：面板浮在文档区上方（即今天的浮层行为），文档区不让位
- 视口 < `drawer`：面板为抽屉，覆盖全部宽度；每次会话首次进入时提示一次「窗口较窄，Agent 已切换为抽屉」

**入口常驻**：工具栏末尾一个三段控件（仅文档 / 并排 / 仅 Agent），`aria-pressed` 标当前值。不做「推荐模式」替用户切换——架构稿第六节否决的是隐藏入口，显式切换必须保留。

**与其他态的关系**：

- 严格沉浸态（条目 18）：`body.focus-mode.immersive` 下面板一律隐藏，但 `data-agent` 不变；`Esc` 退出后面板按 `data-agent` 恢复。沉浸态优先级高于面板态。
- 多文档（条目 21）：切换文档不改变 `data-agent`；面板内「上下文：当前文档」随 `docKey` 变化，提案按 `docKey` 过滤（17B）。
- 源码视图：面板态不影响源码视图。

**状态存储**：用户选择存 `sessionStorage`（会话级，不落盘）。是否跨会话记住由条目 22 决定。

**Web 端**：三个值与 dock 规则完全相同；Agent 栏内显示「AI 助手仅在桌面版可用」空态，不发起任何请求。

## 五、提案协议（17B）

```js
Proposal {
  id: string,            // 'p_' + 随机
  docKey: string,        // 与 documentStates 同键
  source: 'selection' | 'review' | 'task',
  actionKey: string,     // ACTIONS 的键，readOnly 动作仍只读
  label: string,
  original: { text, start, end },   // start/end 为提案时的偏移，应用前按 resolveProposalRange 重定位
  suggested: string,
  status: 'pending' | 'selected' | 'applied' | 'rejected',
  createdAt: number,
}
```

- 唯一来源：`window.inkstoneProposals`（只读快照 + `subscribe`），与 `inkstoneView` 同一命名空间风格；`ai.js` 内部持有写入口。
- 渲染：Agent 面板的变更块与文档正文的变更块都从同一快照渲染。正文侧以覆盖 `original` 范围的块为锚：底色 + 左缘标记 + 复选框，点击跳到面板对应变更块。**不把建议文本写进正文**——正文内容不变，写入只发生在用户确认后。
- 勾选：`status: pending ↔ selected`，两处同源。
- 确认条：面板底部常驻 `已选 n/m · 应用所选`；应用 = 对每条 `selected` 走现有 `acceptAIProposal` 路径（`inkstoneReplaceRange`，复用 undo），按 `start` 降序应用避免偏移漂移；每条应用后状态置 `applied`。
- 不提供「全部采纳」。拒绝 = `rejected`，两处同时消失。
- **预留 `applyMode: 'manual' | 'auto'`**（仓库级，本期恒为 `manual`）：「自动应用」只是把 `pending → applied` 的触发者从用户点击换成任务完成事件，协议与数据结构不变。本期不实现 `auto`，写工具能力也不开——预留的是一个枚举值，不是一条旁路。
- 正文侧呈现若超出 `renderer.js` 现有行内标记内核的能力（块级装饰而非行内），则在 `renderer.js` 加一个块级装饰钩子，不新建第二套渲染路径。

## 六、任务运行时桥接（17C）

**范围边界**（来自条目 24）：用户发起、可中断、可回滚的单任务；只读工具；成果是**提案**而非直接写盘。架构稿第二阶段的「新文件成果」本条目不做——若任务产出整篇草稿，在面板内展示并提供「另存为新文档」入口（走现有 `saveAs` 流程，由用户触发）。

**权限模式**：本期只有「提案制」。调研（2026-12-01）显示编码 Agent、笔记类 Agent 插件与协作工具已一致收敛为「分级权限 + 用户可选 + 默认最保守」，真正写死的只有四条不变量：默认要确认、拒绝规则优先、关键路径受保护、一切可回退。墨页按同一形状设计：`applyMode` 预留（第五节），`auto` 与写工具本期不开，开启时需维护者显式决策。

**IPC（三处齐全）**：

- `ai:task:start { goal, scope }` → `{ ok, taskId }`。`validTaskGoal`（≤ 4000 字）、`validTaskScope`（文件夹路径数组 + 当前文档，与 `ai:document` 同口径）。主进程 `isTrusted` + 自身复核。
- `ai:task:cancel { taskId }` → `{ ok }`。
- 主进程 → 渲染层：`ai:task:event { taskId, type, ... }`，`type ∈ { 'step-start' | 'step-end' | 'text-delta' | 'done' | 'error' | 'cancelled' }`。preload 暴露 `onTaskEvent(callback)` 订阅，回调只接收经 schema 校验的对象。

**主进程**：每任务一个 `AbortController`，`cancel` 时 `abort()`；同一时间最多一个任务（再启动则拒绝，不排队）。

**harness 扩展**（`harness.mjs`，99 行，保持纯函数风格）：

- 接受 `signal`，透传给 `generateText({ abortSignal })`
- 接受 `onStepFinish` 回调选项，每步事件带：`toolName / label / target（文件夹或文档相对路径，从 args 取）/ durationMs（单步）/ resultCount（工具返回的条目数，由 tools 返回结构补这个字段）/ outcome / reason`
- 中断时返回已完成部分：`{ text: 已生成的文本, trace: 已完成步骤, cancelled: true }`

**渲染层**：

- 轨迹条逐步渲染，不再等结束
- 首字延迟：`step-start` 之前显示「已等待 n 秒」，首个 `text-delta` 或 `step-start` 到达后停止
- `中断` 按钮在任务进行中始终可点；中断后保留已完成步骤与已生成文本，标记「已中断」
- 任务产出的提案进入第五节的提案仓库（`source: 'task'`）

## 七、验收矩阵

| 编号 | 层 | 验证内容 | 方式 |
| --- | --- | --- | --- |
| V1 | 17A | 三态切换、`aria-pressed`、入口常驻 | `tests/web/dual_view_test.py` |
| V2 | 17A | 1440 / 1180 / 1100 / 900 / 899 五档下 dock 形态；<900 提示出现一次 | 同上 |
| V3 | 17A | 严格沉浸下隐藏、`Esc` 后恢复；切文档不改变 `view` | 同上 |
| V4 | 17A | Web 端三态可用、Agent 栏空态文案 | 同上 |
| V5 | 17B | 提案在两处出现；勾选一处另一处同步；`已选 n/m` 正确 | 同上 |
| V6 | 17B | 应用所选：多条按逆序应用、偏移不漂移、撤销可整体回退 | 同上 |
| V7 | 17B | 无「全部采纳」按钮；拒绝后两处同时消失 | 同上 |
| V8 | 17C | IPC 入参校验（非法 goal / scope 被拒）；未信任事件被拒 | `tests/*.test.cjs`（main 侧用 fixture） |
| V9 | 17C | 事件流逐步到达；首字等待计数；中断后保留已完成步骤 | desktop e2e + 契约 |
| V10 | 全部 | 现有 18 套网页回归 + desktop e2e 全绿；`npm run check && npm test` | 机器门 |

## 八、风险

- **17A 改 `app.js` 编排结构**（路线图原话）：布局态与编辑器态（focus / immersive / source / mobile）正交，任何一处耦合都会在 640 / 850 / 900 断点互相打架。做法：`view` 只控制 `body` 上的 data 属性，所有布局差异写在 CSS，不在 JS 里改 DOM 位置。
- **17B 正文侧装饰**：若复用行内标记内核承载块级变更块会把内核复杂化；宁可加一个块级钩子。
- **17C 的 schema 膨胀**：事件 payload 字段以「面板实际渲染需要的」为限，不为以后预留。
- **AI 只在桌面端**：17B / 17C 的契约用例只能在 desktop e2e 里跑，网页回归覆盖不到——这是既有限制，需在 PR 描述里如实写明。

## 九、决策记录（2026-12-01，维护者拍板）

1. **拆分**：按 17A / 17B / 17C 三个 PR 推进。17C 动红线区，单独审。
2. **900–1180px 的 `floating`**：本期做。它就是今天的浮层行为，成本最低。
3. **架构稿第一阶段（`@` chip、删分析 tab）**：不并入 17B，另立条目；17B 只做「统一变更块」。
4. **任务成果形态**：不守死为「仅提案」的禁令，改为**权限模式**——本期只有「提案制」，`applyMode` 预留 `auto`，写工具不开。AGENTS.md 原则 3 同步改写为「默认提案制；自动应用须可撤销、默认关闭、显式开启；永不绕过编辑器流水线写盘」。

**路线图的硬度分级**（本次调研结论：路线图该规定的是不变量，不是初值）：

| 守死 | 默认值（可切换） | 留白（本期不定型） |
| --- | --- | --- |
| 默认确认、一切可回退、本地优先、不做多 Agent / 编排 / 后台 / 云队列 | 权限模式、dock 阈值、面板位置 | 面板结构（tab vs 模式选择器）、`@` 上下文 chip、是否跨会话记住布局 |

条目 24 的五条「不做」是有意取舍而非遗忘（同期能力已走到 24 小时任务与定时触发），v0.15 复审一次。
