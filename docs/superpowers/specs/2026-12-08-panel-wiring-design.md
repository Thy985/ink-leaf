# v0.15 面板接线遗留四件套 · 设计稿

日期：2026-12-08
集成分支基线：`feat/v0.15-complete` @ `f7a53c1`
实施分支：`v015/panel-wiring`（独立 worktree，不改集成分支 / main）

## 1. 背景与范围

K1 视觉基建、K2 基础功能、V 视图形态、T Agent 任务层、A AI 编辑闭环五包落地后，各自在自述里留下四处「已备数据 / 已挂入口但未接线」的遗留。本设计只收口这四处，不做功能扩张：

1. `@` chip 浮层 UI（数据层 `web/ai-scope.js` 的 `parseMentions` 已备，渲染层浮层缺失）。
2. 引用跳转恢复选区 + 临时高亮（`jumpToQuote` 原只滚动到块）。
3. `escalateToTask` 接入 A 侧选区 / 行内候选流程（入口已挂 `window.inkstoneAI`，未被调用）。
4. 44px 折叠窄条状态圆点（只消费既有任务事件流与折叠事件）。

边界：本轮**不新增任何桥接动作或通道**；编辑器 / 解析 / 渲染仍只有 `web/` 一份实现；不放宽既有断言；不改受保护文件与持久化 schema。

## 2. 共用约束

### 2.1 数据与范围口径

- `@` 候选只来自既有 `desktop.ai.workspace()` 白名单（`aiWorkspace`：`roots` 文件夹 + `documents` 文档标题）。渲染层不持有、也不回传任意磁盘路径；chip 上展示的只是名称，路径 / root 仅在本地用于去重。
- 提示词里的 `@名称` 文本沿用 `parseMentions` 的回填口径；**范围仍由既有勾选框与主进程复核决定**，本轮不新增范围字段、不改变既有范围告知行为。
- 升级任务复用既有 `taskStart` 通道；任务来源提案**不纳入** auto 自动应用（A 包既定边界，未改）。

### 2.2 渲染安全

- 候选名、chip 标签一律经 `textContent` 写入；不把用户 / 模型内容拼进 `innerHTML`。
- 不引入 `file://`；不新增 DOM 文本写入绕过编辑器流水线。

## 3. 逐项设计

### 3.1 `@` chip 浮层

**触发与候选**

- 监听问答框 `#ai-question` 与审阅框 `#ai-instruction` 的 `input` 事件；取光标前文本，匹配末尾未完成令牌 `/@([^\s@]*)$/`。命中则打开浮层，按名称子串（大小写不敏感）过滤白名单候选；无令牌则关闭。
- 候选顺序：文件夹（`folderOptions(aiWorkspace)`）在前，文档（`aiWorkspace.documents` 标题）在后。

**键盘与鼠标交互**

| 动作 | 行为 |
| --- | --- |
| `ArrowDown` / `ArrowUp` | 循环移动高亮项，`aria-selected` 同步 |
| `Enter` / `Tab` | 落当前高亮项为 chip，撤掉输入里未完成的 `@query` 令牌，光标回到令牌起点 |
| `Backspace`（输入框为空且有 chip） | 移除最后一个 chip；有文字时退格照常删字符 |
| `Esc` | 关闭浮层 |
| 点击浮层外部 | 关闭浮层（document `mousedown` 判定宿主包含关系） |
| 点击候选项 | 同 Enter 落 chip；`mousedown` 先 `preventDefault` 保住输入焦点 |

**chip 结构**：`.ai-mention-chip`（名称 + 移除按钮），移除按钮带 `aria-label="移除引用 <名称>"`；重复项按 `kind:root:path:name` 去重。

**可访问性论证**

- 浮层 `role="listbox"`，候选项 `role="option"` 并带 `aria-selected`；输入框 `aria-expanded` / `aria-controls` 指向浮层 id。
- 全键盘可达：打开、移动、落项、删项、关闭均不依赖鼠标；焦点始终留在输入框。
- 浮层先于发送监听挂载，Enter/Tab 用 `stopImmediatePropagation` 消费，不会落到既有发送监听把刚落的 chip 清掉。

**发送口径**：发送前把 chip 拼成 `@名称` 后缀并入提示词；发送后清空 chip。无 chip 时提示词与既有行为逐字节一致（既有套件不受影响）。

### 3.2 引用跳转：恢复选区 + 临时高亮

**流程**（`jumpToQuote`）

1. 整句在全文本定位；失败退化取前 16 字符前缀再定位；都找不到则提示并返回。
2. 复用既有 `window.inkstone.getBlocks()` / `blockRanges` / `blocksIn` 定位命中块，`scrollIntoView({ block: 'center' })` 滚动到视口中央。
3. 恢复选区：
   - 源文视图（`#source` 可见）：走 textarea 既有 `setSelectionRange(at, end)`。
   - 富文本视图：在块的 `.block-content` 子树内用 `TreeWalker` 收集正文文本节点（跳过 `.block-mark` / `.syntax-mark` 装饰壳），拼出可见文本，匹配整句 / 前缀，用 `Range.setStart/setEnd` + `getSelection().addRange` 落选区；落不进去则保留块定位与高亮，不假称选中文字。
4. 临时高亮：给命中块加 `.quote-hit` 类，CSS 动画 1.6s 由 `--wash` 淡出到透明；超时摘类。不插入任何持久节点，文档重渲染后自然消失；再次跳转先清旧高亮。

**边界论证**

- 不新增编辑器桥接：块定位复用既有 `getBlocks` / `blockRanges` / `blocksIn`；选区是对既有渲染 DOM 的只读遍历 + 浏览器选区手势，不改模型文本；不调用 `planEdits` / `inkstoneReplaceRanges` 之外的新写路径，也不绕过流水线直接改 DOM 文本。
- 高亮是类名 + CSS 动画，无持久标记；测试断言超时后类已摘除、正文 markdown 不变。

### 3.3 `escalateToTask` 接线

**触发条件（唯一且显式，可复核）**

> 仅当用户在**行内候选卡**或**面板提案卡**上主动点击「交给 Agent」按钮时升级为任务。请求失败、部分失败、超时、空结果、只读回答**都不自动升级**；不存在「失败就升级」的兜底路径。

**两个入口**

- 行内卡（`runAISelection` 产物）：`escalateInline()` 取当前候选，目标 = `<动作标签>：<原文>`，关闭行内卡后调 `escalateToTask(goal, { document: true, folders: false })`。
- 面板提案卡（`openInlineInPanel` 产物）：`escalateProposal(proposal)` 同口径；任务来源（`source === 'task'`）提案卡不渲染该按钮，避免任务回环。

**范围口径**：只传既有布尔意图（当前文档 `document: true`、文件夹 `folders: false`）；文件夹勾选由用户在任务页显式操作。升级复用既有忙锁、配置检查与 `taskStart` 通道；任务来源提案仍不进 auto 自动应用。

### 3.4 窄条状态圆点

**状态机**（`none / running / done / error`）

| 事件 | 状态迁移 |
| --- | --- |
| 任务启动（`startAITask` 拿到 `taskId`） | `running` |
| `done` | `done` |
| `error` | `error` |
| `cancelled` / 切文档重置 | `none` |

- 圆点元素常驻面板头部；仅在 `body.agent-collapsed` 窄条态显示。`running` 用强调色 + 呼吸动画；`done` 绿；`error` 红；`none` 中性装饰色。
- 状态只从既有任务事件流（`onTaskEvent` 回调）推导；`inkleaf:agent-collapsed` 事件只触发一次 DOM 重绘对齐可见性。**不轮询、不新增订阅通道、不读远端状态**。
- 终态 `done / error` 在下次任务启动前保持；迟到的 `cancelled` 在无活任务时不改写终态。

## 4. 红线自检对照

| 红线 | 结论 |
| --- | --- |
| 单一事实来源：不建第二个编辑器实例；不在 `app.js` 加测试分支 | 通过。全部改动落在既有 `web/ai.js` / `web/inline-suggestion.js` / `web/styles.css` 与新测试套件 |
| 受限桥接三件套：不新增桥接动作 / 通道；不改 `ACTIONS` 白名单、`validXxx` 校验、持久化 schema、`DOCK_BREAKPOINTS` / `DOCK_MIN_MAIN` | 通过。新增桥接通道数 = 0；未触碰 preload / 校验 / schema / 面板常量 |
| 人保留最终控制权：默认提案制；自动应用可撤销、默认关闭；AI 不绕过流水线写盘 | 通过。升级是用户显式动作；未改 auto 应用边界；无新写盘路径 |
| 本地优先 + 发送前告知范围：不改既有范围告知；渲染层不发任意路径 | 通过。`@` 只回传名称文本；范围勾选与主进程复核不变 |
| 渲染层安全：内容走既有转义路径；不引入 `file://` | 通过。名称一律 `textContent`；无 `file://` |
| 最小改动：不改版本号；不改受保护文件 | 通过。`package.json` 版本未动；`AGENTS.md` / `.github/workflows/*` / `tests/desktop-e2e.cjs` / `tests/web-typing.cjs` / `README.md` 未改（登记 diff 见实施记录，由集成侧落盘） |
| 不放宽既有断言 | 通过。既有套件全绿；新套件独立登记 |

## 5. 复用的既有能力（未新造）

- `desktop.ai.workspace()` 白名单与 `aiWorkspace` 缓存；`folderOptions` / `describeScope` / `parseMentions`（`ai-scope.js`）。
- `window.inkstone.getBlocks()`、`blockRanges`、`blocksIn`、`getText()`、`getMarkdown()`。
- 既有 `escalateToTask`（忙锁 / 配置检查 / `taskStart` 封装）、`onTaskEvent` 事件回调、`inkleaf:agent-collapsed` 事件、`getAgentCollapsed/setAgentCollapsed`。
- 既有提案仓库 / 行内卡 / 面板卡渲染路径与 `proposal.source` 口径。
