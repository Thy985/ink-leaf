# D3 三栏 Agent 工作台设计稿：左会话 / 中对话 / 右文档

- 日期：2026-12-19
- 状态：**设计提案（未实现）**。`tasks.json` schema 如需扩展（多轮会话字段）属「持久化 schema」红线，须经维护者拍板后再进入 WP5 实施（基线 `2026-12-19-ai-review-redecision.md` D3 第 3 条、第 107 行）。
- 上游决策：`docs/superpowers/specs/2026-12-19-ai-review-redecision.md` D3（第 55–64 行）；执行计划 `docs/superpowers/plans/2026-12-19-review-redecision-execution-plan.md` WP2（第 14、17、34 行）。
- 范围声明：本文只给实现设计与红线提案，**不写任何实现代码**；文件面仅限 `docs/superpowers/specs/**`、`docs/superpowers/plans/**`，不改 `web/`、`desktop/`、`tests/`、`package.json` 等运行期文件。

## 一、这份设计要解决什么

基线 D3 把控制台从「单任务可视化容器」升级为三栏 Agent 工作台：

- **左栏**：按文件夹分组的会话 / 任务列表 + 新建会话 + 导入文件夹；
- **中栏**：Agent 对话与执行流（目标、步骤轨迹、结论、成果 diff 卡片）+ 底部输入框；
- **右栏**：工作区文档列表 + 当前文档预览 / 编辑，可切换该文件夹内多篇文档。

同时基线保留的硬边界不变：仍是单 Agent、同一时间一个任务串行；不做多 Agent 协作、任务间自动编排、后台常驻 / 定时、云端任务队列；不新增写盘通道；形态入口仅桌面端可见。

## 二、现状事实（设计落点的证据）

| 事实 | 位置 |
| --- | --- |
| 现有控制台是两栏：`console-rail`（任务列表）+ `console-detail`（任务详情）；非 `console` 形态整壳隐藏 | `web/index.html:70-73`；`web/styles.css:224-225`；`web/styles.css:301-303` |
| 任务分组键 = `folderPath`，为空归「未归档」；组内运行中置顶、其余按最近活动倒序；「未归档」固定最后；组折叠状态存 `sessionStorage` | `web/ai.js:2419-2447`；`web/ai.js:2402-2417` |
| 现有「新建任务」入口：点击后**切回 IDE 形态**的任务面板并聚焦目标输入，不在控制台就地发起 | `web/ai.js:2589-2594`（`newTaskFromConsole`） |
| 任务历史全局持有（`aiTaskHistory`），经 `ai:task:list` 通道刷新；终态 / 收到 `ai:task:changed` 时补拉 | `web/ai.js:2005`；`web/ai.js:2014`；`web/ai.js:2016-2027`；`desktop/preload.cjs:392`、`desktop/preload.cjs:395-403` |
| 任务运行时：同一时间最多一个任务；再启动直接拒绝、不排队；可中断；不后台常驻 | `desktop/ai/task-runtime.cjs:204`；`desktop/ai/task-runtime.cjs:264-270` |
| 任务记录现有字段：`id/title/goal/status/createdAt/finishedAt/scope/documentPath/folderPath/steps/summary/proposalCount`；**无 turns、无对话历史字段**；不存文档正文 | `desktop/ai/task-store.cjs:80-93` |
| 现有多轮对话记忆是纯内存 `aiConversation`，上限 20 条；切文档 / 换键时清空；不持久化 | `web/ai.js:15`；`web/ai.js:62`；`web/ai.js:86-89`；`web/ai.js:158-160` |
| 文件夹导入通道 `folderAdd`：对话框或直传路径，realpath 规范化后注册；文件夹扫描 `folderScan`：返回只读树 `{tree, excluded, truncated, entryCount}`；文件夹内打开 `folderOpen`：主进程强制「文件必须位于已导入文件夹内」 | `desktop/main.cjs:363-381`；`desktop/main.cjs:382`；`desktop/folders.cjs:77-120`；`desktop/main.cjs:383-388`；`desktop/folders.cjs:51-73` |
| 形态入口只在桌面版出现：`mode-switch` 仅 `desktop` 存在时取消隐藏；Web / Android 不显示形态入口（控制台在非桌面端是空态壳） | `web/app.js:3085-3088`；`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md:167` |
| 停靠判定常量 `DOCK_BREAKPOINTS` / `DOCK_MIN_MAIN` 是红线，不改；形态值 `ide` / `console` 与面板位置、停靠形态正交 | `web/agent-panel-state.js:7`；`web/agent-panel-state.js:12`；`web/agent-panel-state.js:141-168` |
| 既有桥接通道：`desktop:perform` 白名单（含 `folderAdd/folderScan/folderOpen`）+ `ai:*` 任务 / 问答 / 工作区通道；新增原生能力须 `ACTIONS` 白名单 + `validXxx` 入参校验 + 主进程 `isTrusted` 三处齐全，preload 与主进程两份校验口径由一致性用例锁定 | `desktop/preload.cjs:4`；`desktop/preload.cjs:6-10`；`desktop/preload.cjs:205-207`；`desktop/main.cjs:1018-1040`；`desktop/main.cjs:1025` |
| 既有文档侧页先例：复用同一编辑器实例，拖拽只改 CSS 变量，不重建 DOM；抽屉态禁用拖拽、默认收起 | `docs/superpowers/specs/2026-12-05-two-modes-ide-console.md:176-178`；`web/index.html:61-69` |
| 任务 ↔ 文档多对多属阶段 2 事项：涉及 `scope` 三处校验口径与 `tasks.json` schema 迁移，不在本轮范围 | `docs/superpowers/specs/2026-12-05-two-modes-ide-console.md:198`；`desktop/ai/task-runtime.cjs:34-45` |

## 三、三栏形态设计

### 3.1 左栏：会话 / 任务列表

- **列表数据**：复用现有任务历史（`aiTaskHistory`，`web/ai.js:2005`），按 `folderPath` 分组（`web/ai.js:2419-2447`）；运行中任务所在组置顶，其余组按最近活动倒序；「未归档」固定最后；组折叠记忆沿用 `sessionStorage`（`web/ai.js:2402-2417`）。
- **入口**：
  - 「新建会话」：在中栏就地发起新会话（见 3.2），不再切回 IDE 面板（现状行为 `web/ai.js:2589-2594` 被取代）；
  - 「导入文件夹」：复用既有 `folderAdd` 通道（`desktop/main.cjs:363-381`；`desktop/preload.cjs:4`），不新造导入流程。
- **条目展示**：标题、状态（进行中 / 已完成 / 已中断 / 失败）、步数、建议条数、归属文件夹或文档名、最近活动时间；沿用现有 `consoleRailItem` 的字段口径（`web/ai.js:2380-2398`）。
- **选择行为**：点击条目在中栏打开该会话 / 任务的对话与轨迹；正在运行的任务可中断（复用 `taskCancel`，`desktop/ai/task-runtime.cjs:264-270`）。

### 3.2 中栏：对话与执行流

- **内容区**：任务目标、步骤轨迹（既有 steps 渲染口径）、结论摘要、成果卡片（D2 变更集 / diff 收件箱，见 D2 设计稿第十节）。
- **输入区**：底部统一 composer；范围（当前文档 / 已导入文件夹）、@ 引用、权限模式（D2 直改 / 可选先确认）收进输入框区域——这部分交互归 D4 定义，本文只固定中栏承载位置。
- **发起方式**：「新建会话」在中栏直接进入输入态；发送后经既有 `ai:task:start` 通道启动任务（`desktop/preload.cjs:389`；`desktop/main.cjs:1018-1022`），同一时间只跑一个任务，再启动被运行时拒绝（`desktop/ai/task-runtime.cjs:204`）。
- **执行流呈现**：步骤开始 / 结束事件经 `ai:task:event` 推送（`desktop/preload.cjs:404-413`；`desktop/ai/task-runtime.cjs:174-177`）；终态（完成 / 中断 / 失败）先翻面 UI 再落任务历史（`desktop/ai/task-runtime.cjs:186-191`）。
- **不做**：不在中栏做多 Agent 并列会话、任务间自动编排、后台常驻 / 定时执行、云端任务队列（基线第 61 行、第 106 行）。

### 3.3 右栏：工作区文档

- **文档列表**：索引复用 `folderScan` 只读结果（`desktop/main.cjs:382`；`desktop/folders.cjs:77-120`），目录可展开 / 折叠（D5 可折叠树口径）；扫描上限、未纳入文件说明沿用现有口径（`desktop/folders.cjs:12-15`、`desktop/folders.cjs:18-26`）。
- **打开文档**：复用 `folderOpen` 通道（`desktop/main.cjs:383-388`；`desktop/folders.cjs:51-73`），主进程复核路径必须在已导入文件夹内；渲染层不发任意路径。
- **预览 / 编辑**：复用同一编辑器实例与既有文档侧页形态（`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md:176-178`）；可在文件夹内多篇之间切换，切换不重建编辑器 DOM。
- **边界**：右栏多文档是「查看 / 编辑工作区文件」，不等于任务 ↔ 文档多对多；任务 scope 校验口径不变（`desktop/ai/task-runtime.cjs:34-45`），多对多留阶段 2（`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md:198`）。

## 四、复用既有能力与通道清单

| 能力 / 通道 | 现状位置 | D3 用途 | 是否新增 |
| --- | --- | --- | --- |
| `folderAdd` | `desktop/preload.cjs:4`；`desktop/main.cjs:363-381` | 左栏「导入文件夹」 | 否，复用 |
| `folderScan` | `desktop/main.cjs:382`；`desktop/folders.cjs:77-120` | 右栏文档列表只读索引 | 否，复用 |
| `folderOpen` | `desktop/main.cjs:383-388`；`desktop/folders.cjs:51-73` | 右栏打开文件夹内文档 | 否，复用 |
| `ai:task:start` / `ai:task:cancel` | `desktop/preload.cjs:389-390`；`desktop/main.cjs:1018-1023` | 中栏发起 / 中断单任务 | 否，复用 |
| `ai:task:list` / `ai:task:rename` / `ai:task:delete` | `desktop/preload.cjs:392-394`；`desktop/main.cjs:1024-1040` | 左栏列表加载 / 重命名 / 删除 | 否，复用 |
| `ai:task:event` / `ai:task:changed` | `desktop/preload.cjs:395-413`；`desktop/main.cjs:1014`；`desktop/ai/task-runtime.cjs:174-191` | 中栏执行流推送、历史补拉 | 否，复用 |
| 任务记录持久化 `tasks.json` | `desktop/main.cjs:137`；`desktop/ai/task-store.cjs` | 会话 / 任务历史落盘 | 否，复用；schema 扩展见第六节 |
| 既有 AI 问答 / 生成 / 整理 / 审阅 / 分析通道 | `desktop/preload.cjs:359-379` | 中栏对话后端；D4 收敛入口 | 否，复用 |
| 工作区 / 链接查询通道 | `desktop/preload.cjs:383-385` | 文件夹内检索辅助 | 否，复用 |

**写盘通道**：本轮不新增任何写盘通道；文档落盘仍只经保存入口（`desktop/main.cjs:349-353`；`desktop/files.cjs:93-111`）；任务历史写入沿用任务 store 的串行队列与 tmp + rename 语义（`desktop/main.cjs:154-163`）。

## 五、不变量与硬边界

1. **单 Agent 单任务串行**：同一时间只跑一个任务；不排队、不后台常驻、不定时自动执行、不云端队列（基线第 61 行；`desktop/ai/task-runtime.cjs:204`）。
2. **不新增写盘通道**：中栏对话、右栏打开文档都走既有只读 / 保存入口；AI 不绕过编辑器流水线写盘（基线第 104 行）。
3. **不动停靠常量**：不改 `DOCK_BREAKPOINTS` / `DOCK_MIN_MAIN`（红线；`web/agent-panel-state.js:7`、`web/agent-panel-state.js:12`）；面板三态与停靠逻辑沿用现状。
4. **入口仅桌面端**：IDE / 控制台切换只在桌面版可见；Web / Android 不显示形态入口（基线第 63 行；`web/app.js:3085-3088`）。
5. **范围由主进程固定**：渲染层不发任意路径；文件夹取自 `sessionState`（`desktop/main.cjs:1004-1005`、`desktop/main.cjs:1015`）。
6. **凭据隔离**：API Key 只在 `ai-provider.json`（`0o600`），不进任务文件、会话文件或任何 Markdown（基线第 103 行；`desktop/ai.cjs:21`、`desktop/ai.cjs:39-45`）。
7. **不做（维持非目标）**：云同步、插件系统、多 Agent 协作、任务间编排、后台常驻 / 定时、云端任务队列（基线第 106 行）。

## 六、「会话 = 任务」：落地方式与 `tasks.json` 是否扩展的结论

### 6.1 结论

**首版不扩展 `tasks.json` schema，不新增 `turns` 类多轮会话字段；会话 = 新建一条任务**（基线 D3 第 3 条）。

### 6.2 理由

1. **红线性质**：`tasks.json` 持久化 schema 属红线区，未拍板前不改记录结构（基线第 107 行；`AGENTS.md` 红线区条目）。WP2 只提案，WP5 须在红线确认后启动（执行计划第 17 行）。
2. **首版信息足够派生**：中栏对话可由既有任务记录字段派生——目标 `goal`、步骤 `steps`、结论 `summary`、建议计数 `proposalCount`（`desktop/ai/task-store.cjs:80-93`）；追问上下文按现有内存会话处理（`aiConversation`，`web/ai.js:15`、`web/ai.js:158-160`），不持久化。
3. **扩展牵动面大**：新增 `turns` 会同时牵动 `sanitizeTask` / `sanitizeTasks`、任务 store 一致性用例、preload 事件校验、Web 任务套件与桌面 e2e；应作为独立红线提案逐项确认，不在工作台首版夹带落地。

### 6.3 会话与任务的关系（推荐口径，待拍板 R8）

- 推荐：**首版追问复用当前活动任务**（同一 `taskId`，追加到该任务的执行流）；没有活动任务时，「新建会话」新建一条任务记录。
- 历史会话进入中栏时为只读视图：展示 `goal / steps / summary / proposalCount`；不向已终态任务追加新轮次。
- 备选：每次追问都新建一条任务记录（会话与任务 1:1）。该口径历史更干净，但同一件事的多轮追问会散成多条记录，左栏分组可读性下降。

### 6.4 字段提案（**未实现，红线待确认**；仅在维护者拍板扩展后落地）

若后续确认需要持久化多轮会话，提案字段如下，口径对齐既有 `validAiHistory`（`desktop/preload.cjs:169-179`）：

| 字段 | 类型 | 定义与校验口径 |
| --- | --- | --- |
| `turns[]` | array | 该任务的对话轮次；上限 20 条；单条不合规只丢该条 |
| `turns[].id` | string | 轮次标识，非空 |
| `turns[].role` | enum | `user` / `assistant`；其余值判非法 |
| `turns[].content` | string | 轮次文本；单条上限 4000 字；空内容丢弃 |
| `turns[].at` | string | 轮次时间，ISO 8601；非法时间戳丢弃该条 |
| `turns[].kind` | enum | `question` / `review` / `task`；可选，缺省按任务来源 |

- **不存正文快照**：文档回溯走 D2 变更集，不在任务记录里复制文档正文（基线第 52 行；`desktop/ai/task-store.cjs:2` 注释）。
- **迁移口径**：`tasks.json` 顶层 `version` 随 schema 递增；读取时坏轮次整条丢弃、坏记录整条丢弃（先例 `desktop/ai/task-store.cjs:62-94`）。
- 该提案不改变任务记录现有字段，不与 D2 变更集文件混存。

## 七、潜在新原生能力与桥接三处齐全草案

### 7.1 首版判断

**首版不需要新的原生能力**：左栏导入复用 `folderAdd`，右栏列表复用 `folderScan`、打开复用 `folderOpen`，任务生命周期复用 `ai:task:*` 既有通道（第四节清单）。

### 7.2 条件触发的新通道草案（仅当 WP5 评估确有必要；标注红线待确认）

若工作台需要既有通道覆盖不到的能力（例如：按文档聚合 D2 变更集、右栏文档列表独立缓存、会话元数据扩展读写），新增通道必须按受限桥接「三处齐全」落地：

1. **白名单 / 通道注册**：文件动作进 `ACTIONS` 白名单（先例 `desktop/preload.cjs:4`）；AI 能力走独立 `ai:*` 通道（先例 `desktop/preload.cjs:357-413`）。
2. **入参校验 `validXxx`**：类型、长度、枚举逐项校验；未知键拒绝；渲染层不发任意路径（先例 `desktop/preload.cjs:6-10`；`desktop/preload.cjs:112-139`）。preload 沙箱只能 require electron 自带模块，与主进程各持一份校验，两份口径由一致性用例锁定（先例 `desktop/preload.cjs:205-207`；`tests/task-runtime.test.cjs`）。
3. **主进程信任与边界**：每个 handler 先过 `isTrusted(event)`（先例 `desktop/main.cjs:1025`）；路径类参数复核必须在已导入文件夹内（先例 `desktop/folders.cjs:51-73`）；范围由主进程按 `sessionState` 固定，渲染层只传意图。

**草案通道命名（提案，未实现）**：

| 候选通道 | 触发条件 | 入参校验要点 | 主进程边界 |
| --- | --- | --- | --- |
| `ai:changeset:list` | 中栏 / 右栏需要按文档拉取 D2 变更集 | `docKey` 非空字符串 ≤ 200；不接收路径 | 变更集文件在主进程 store 内读取；路径由主进程复核 |
| `ai:changeset:revert` | 变更集回退经桥接触发（若回退不完全在渲染层流水线内完成） | `changesetId` 匹配标识模式；不接收偏移 / 原文覆盖 | `isTrusted`；回退仍走编辑器流水线，不直接写磁盘 |
| 右栏文档列表刷新 | 既有 `folderScan` 不足以支撑缓存时再议 | 文件夹标识 ≤ 1024；必须在已导入文件夹白名单 | `resolveSafeInFolder` 口径复核 |

以上通道在维护者确认前**不得实现**；任何新通道都不得成为绕过编辑器流水线写盘的入口。

## 八、与 D2 / D4 的边界

- **D2**：变更集持久化、diff 收件箱、单条 / 批量回退、回退语义。中栏成果卡片是 D2 变更集在工作台的展示位。
- **D4**：单一对话入口、统一 composer、选区输入框、范围 / @ 引用 / 权限模式在输入框区域的排布。中栏输入区的交互归 D4。
- **交接点**：D4 的「修改审阅」收敛为对 D2 变更集 / diff 收件箱的视图；D3 只提供三栏承载结构，不重复定义入口交互。
- **不越界**：D3 不定义变更集 schema（D2 / R1）；D4 不定义工作台布局与任务持久化。

## 九、测试契约建议（WP5 实施时落地，本轮不实现）

- Web 回归：三栏结构在桌面端呈现；左栏分组 / 折叠 / 运行中置顶沿用现有口径；中栏就地新建会话、任务事件流推送、终态翻面；右栏文档列表来自 `folderScan`、打开走 `folderOpen`、多篇切换不重建编辑器。
- 边界回归：Web / Android 不显示形态入口；同一时间第二个任务被运行时拒绝；右栏不发任意路径；任务记录不写入文档正文。
- 桥接一致性：若新增 7.2 通道，preload 与主进程两份校验由一致性用例锁定（先例 `desktop/preload.cjs:205-207`）。
- 既有契约不破坏：`tests/web/task_runtime_test.py`（单任务串行、事件只能经 fake `emit` 注入）、`tests/web/task_history_test.py`（列表 / 搜索 / 重命名 / 删除 / 终态刷新）继续通过；伪造边界之外不得伪造（`AGENTS.md` 测试口径）。

## 十、未决问题（移交红线清单）

以下问题逐条列出在 `docs/superpowers/plans/2026-12-19-changeset-workbench-redlines.md`：

- R7 `tasks.json` 是否扩展 `turns`（持久化 schema 红线）；
- R8 会话与任务关系（追问复用任务 vs 每次新建）；
- R9 右栏多文档与任务 scope 多对多边界；
- R10 是否需要新桥接通道；
- R11 三栏布局与停靠常量：不改 `DOCK_BREAKPOINTS` / `DOCK_MIN_MAIN`，窄视口降级口径；
- R12 入口可见性确认（仅桌面端）；
- R1–R6 见 D2 变更集设计稿第十三节。
