# 墨页 AI-first 扩展路线图

日期：2026-11-10
状态：v2 — 根据外部产品反馈改写（原「功能补齐」路线 → 「AI 辅助写作」路线）

## 背景

墨页 v0.10 已完成 Markdown 编辑、实时预览、图片插入、HTML/PDF 导出、文件夹导入、恢复草稿等核心闭环。原路线图（v1）按「补齐编辑器功能」规划了 22 项功能，但外部反馈指出一个根本问题：**这仍然把墨页理解成传统 Markdown 编辑器，然后不断补齐编辑器应有的功能。**

AI 时代值得重新思考的不是「Markdown 编辑器还缺什么功能」，而是：**当 AI 能够理解文档、操作文档、组织文档，编辑器应该变成什么？**

因此本路线图（v2）将墨页重新定义为：

> **一个以 Markdown 为开放数据基础、以本地文档为工作上下文、由 AI 协助用户思考和创作的写作工作空间。**

## 产品结构：三层架构

```
┌─────────────────────────────────────────────────────┐
│  用户层  Human Writing Interface                     │
│  Markdown 编辑、预览、阅读、选区操作                    │
│  人始终拥有文档的最终控制权                            │
├─────────────────────────────────────────────────────┤
│  智能层  AI Document Assistant                       │
│  理解、分析、生成、修改、组织                          │
│  选区操作 · 文档问答 · 资料检索 · 文档操作              │
│  AI 提议修改，人保留最终控制权                         │
├─────────────────────────────────────────────────────┤
│  数据层  Markdown as Source of Truth                 │
│  本地文件、相对路径、附件、历史版本                     │
│  文档不被锁进专有数据库，随时可用其他编辑器打开          │
└─────────────────────────────────────────────────────┘
```

## 三条产品原则

1. **AI 融入编辑过程**，而不是增加一个独立的聊天产品。
2. **AI 可以操作文档，但不能绕过用户的修改确认**。
3. **用户数据仍归用户所有**，远程模型调用必须明确告知数据范围和去向。

---

## 版本规划

| 版本 | 核心目标 | 关键内容 |
|---|---|---|
| **v0.11** | AI 辅助写作 | 选区操作、当前文档问答、修改审阅 |
| **v0.12** | 文档理解 | 全文搜索、原文定位、文档分析 |
| **v0.13** | Agent 文档操作 | 多文档检索、生成、修改、创建 |
| **v0.13.x** | 编辑器修补与发布债 | 块级标记移出文本流（#55）、行内标记移出文本流（待启）、工程债清理（见文末「积压项」） |
| **v0.14+** | 生态扩展 | 双视图落地、MCP、Git、插件及其他高级功能 |

原路线图中的基础功能继续按实际用户反馈修复，不因 AI 而全部推翻。

---

## v0.11：AI 辅助写作（P0，2–3 周）

### 目标

让 AI 参与当前文档的创作过程，形成「选中文字 → AI 理解上下文 → 提出修改 → 用户审阅 → 写入文档」的闭环。

**状态**：已实现（选区操作五动作、当前文档问答、修改提案逐条接受），随 v0.12/v0.13 发布；`v0.11` tag 缺失，记入文末「条目 23」。
**验收标准（补充）**：提案必须逐条接受、复用现有 undo/redo；拒收后原文逐字节不变；API Key 不写入 `session.json` 与 Markdown。以上均已由网页回归与桌面 e2e 覆盖。

### 功能 1：选区 AI 操作

**入口**：选中一段文字后，浮现操作工具栏（或右键菜单）。

**首期五个动作**：

| 能力 | 用户获得的价值 |
|---|---|
| 改写 | 提高表达质量 |
| 精简 | 消除冗余 |
| 扩写 | 将想法发展成完整段落 |
| 解释 | 理解复杂内容 |
| 检查逻辑 | 发现论证漏洞 |

**交互流程**：
1. 用户选中文字
2. 点击动作（如「改写」）
3. AI 返回修改提案（diff 形式，高亮变更）
4. 用户点击「接受」→ 写入文档；点击「拒绝」→ 保留原文
5. 支持「重新生成」获取不同提案

**改动**：
- `web/ai/`（新目录）：选区操作 UI、diff 渲染、提案卡片
- `desktop/ai.cjs`（新）：AI 调用 IPC、Provider 适配
- `web/app.js`：选区监听、工具栏注入

**边界**：
- 仅处理当前选区，不自动修改整篇文档
- AI 提案必须以 diff 形式展示，用户明确接受后才写入
- 无网络时禁用 AI 功能并提示，不阻塞正常编辑

### 功能 2：当前文档问答

**入口**：侧栏「AI」面板或 `Ctrl+Space` 唤起。

**能力**：
- 理解整份文档内容
- 回答用户问题（如「这篇文章的核心论点是什么？」「哪些地方存在逻辑跳跃？」）
- 回答中**定位到原文对应段落**（点击引用跳转）

**交互流程**：
1. 用户打开 AI 面板，输入问题
2. AI 基于当前文档内容回答
3. 回答中的关键引用可点击，跳转到原文位置
4. 支持多轮对话（上下文限于当前文档）

**改动**：
- `web/ai/`：对话面板、引用定位
- `desktop/ai.cjs`：文档上下文构建、问答 IPC

**边界**：
- 上下文范围 = 当前文档（首期）
- 不自动读取其他文档
- 回答中的引用必须能定位到具体段落，不接受无法核验的总结

### 功能 3：安全修改审阅

**入口**：AI 面板中的「AI 修改」模式。

**能力**：
- AI 对整篇文档提出结构化修改建议（非直接覆盖）
- 每条建议包含：位置、原文、建议修改、理由
- 用户可逐条「接受」/「拒绝」/「忽略」
- 支持「全部接受」但需二次确认
- 所有修改可撤销（复用现有 undo/redo）

**改动**：
- `web/ai/`：修改建议列表、逐条审阅 UI
- `desktop/ai.cjs`：文档操作层、批量修改 IPC

**边界**：
- AI 不直接写文件，只生成修改提案
- 用户接受后才写入
- 修改前自动保存快照，支持一键回滚

### v0.11 验收指标

| 指标 | 说明 |
|---|---|
| 接受率 | AI 建议有多少真正进入文档 |
| 撤销率 | AI 修改有多少被用户反悔 |
| 复用率 | 用户是否反复使用 AI 功能 |
| 节省时间 | 完成同类写作任务是否更快 |

**验证方式**：用自己的真实文档和少量目标用户进行一周验证。不统计 AI 调用次数或 Token 消耗。

---

## v0.12：文档理解（P1，2–3 周）

### 目标

让 AI 理解整份文档的结构与内容，为后续 Agent 能力打基础。

**状态**：功能 4 已实现（`desktop/folders.cjs` 的 `searchFolder` + `web/search.js`）；功能 5 部分实现（`analyzeDocument`/`summarizeDocument`，引用定位已在 AI 面板可用）；功能 6 已实现（`session.json` 的 `recentDocs` + 「文件 → 最近」菜单）。
**验收标准（补充）**：全文搜索需覆盖「导入含 3 个文件的文件夹 → 搜索 → 点击结果 → 文档打开且光标定位」；最近列表需覆盖「打开 A → 打开 B → 最近含 A」。

### 功能 4：全文搜索（跨文件夹）

**问题**：当前查找替换仅限当前文档，忘记标题时无法在文件夹内定位。**全文搜索现在是 AI 获取上下文的基础设施**——没有可靠的检索，知识库 Agent 很容易变成把整个文件夹塞进上下文。

**方案**：新增「文件夹搜索」面板，对已导入文件夹的 Markdown 做纯内存全文扫描（不建索引），支持大小写/正则切换，结果按文件名分组，点击跳转到对应文档与位置。

**改动**：`desktop/folders.cjs`（批量读取 + 匹配）、`web/app.js`（搜索面板 UI）、`desktop/main.cjs`（IPC）。

**边界**：仅搜索已导入文件夹；单次最多 2000 文件；不建持久索引。

**验收**：桌面 e2e 导入含 3 个文件的文件夹 → 搜索关键词 → 点击结果 → 文档打开且光标定位。

### 功能 5：原文定位与文档分析

**能力**：
- AI 回答可定位到原文具体段落（复用全文搜索的读取能力）
- 文档结构分析：自动生成大纲、识别章节层级
- 文档摘要：生成简短摘要，帮助用户快速回忆内容

**改动**：`desktop/ai.cjs`（结构分析）、`web/ai/`（定位 UI）。

**边界**：分析基于当前文档，不跨文档；摘要可手动刷新。

### 功能 6：最近文件列表（原 P0-2，保留）

**方案**：`session.json` 扩展 `recentDocs`（最多 10 条，去重、按时间倒序）。「文件」菜单新增「打开最近 →」子菜单。

**改动**：`desktop/main.cjs`、`web/app.js`。

**验收**：桌面 e2e 打开 A → 打开 B → 菜单「最近」应含 A。

---

## v0.13：Agent 文档操作（P2，3–4 周）

### 目标

让 AI 理解文档集合，能够跨文档检索、生成、修改和创建文档。这是墨页从「编辑器」走向「写作工作空间」的关键一步。

**状态**：功能 7 已在 v0.15 任务层包桥接落地——独立通道 `ai:multidoc` + preload / 主进程双口径校验（`desktop/ai/scope.cjs`，一致性单测 `tests/scope.test.cjs`）+ 渲染层显式范围勾选与发送前范围说明（`web/ai-scope.js`、`web/ai.js`）+ 大集合截断（`desktop/ai.cjs` `gatherScopeDocuments`）+ 引用一键定位（`web/ai.js` `addAIReferences`）；契约 `tests/web/task_layer_test.py` L1–L4。功能 8（AI 生成新文档）、功能 9（AI 整理与结构化）**已随 v0.15 合并落地**：独立通道 `ai:generate` / `ai:organize`（`desktop/main.cjs`），草稿数据层 `web/drafts.js`，审阅卡三动作（在新页打开 / 保存为新文档 / 丢弃）在 `web/ai.js`，契约 `tests/web/gen_organize_test.py` G1–G4、O1–O2；实施记录见 `docs/superpowers/plans/2026-12-08-gen-organize.md`。
**验收标准（补充）**：多文档问答必须由用户显式勾选文档/文件夹，并在发送前显示本次上下文范围；引用可定位到具体文档与段落；生成的文档另存为独立 `.md`，不覆盖原文。

### 功能 7：多文档检索与问答

**能力**：
- 用户指定多个文档或整个文件夹作为 AI 上下文
- AI 跨文档检索相关信息
- 回答中引用具体文档和段落

**改动**：`desktop/ai.cjs`（上下文构建器扩展）、`web/ai/`（多文档选择 UI）。

**边界**：
- 用户必须显式选择文档/文件夹，不默认读取整个硬盘
- 每次向远程模型发送内容时，让用户知道本次发送的上下文范围
- 大文档集合需要截断或摘要，不能无限制塞入上下文

### 功能 8：AI 生成新文档

**能力**：
- 基于当前文档或指定资料，生成新文档草稿
- 用户审阅后决定是否保留、修改或合并

**状态**：已实现（v0.15，工作包 `v015/gen-organize`）。

**改动**：`desktop/main.cjs` `ai:generate` 通道（范围复核 → `gatherScopeDocuments` → `ai.generateDocument`，主进程不落盘）；`desktop/ai.cjs` `generateDocument`；草稿数据层 `web/drafts.js`；审阅卡与「在新页打开 / 保存为新文档 / 丢弃」动作在 `web/ai.js`。契约 `tests/web/gen_organize_test.py` G1–G4；实施记录 `docs/superpowers/plans/2026-12-08-gen-organize.md`。

**边界**：生成的新文档保存为独立 `.md` 文件，不覆盖原文档；草稿先进审阅卡，不自动写盘。

### 功能 9：AI 整理与结构化

**能力**：
- 将杂乱的记录整理成结构化文档
- 提取关键信息生成知识卡片
- 自动补全缺失的章节结构

**状态**：已实现（v0.15，工作包 `v015/gen-organize`）。

**改动**：`desktop/main.cjs` `ai:organize` 通道（`structure` / `card` 出草稿，`outline` 出修改提案条目）；`desktop/ai.cjs` `organizeDocument`；`web/ai.js` 整理页签与草稿卡 / 提案仓库。契约 `tests/web/gen_organize_test.py` O1–O2；实施记录 `docs/superpowers/plans/2026-12-08-gen-organize.md`。

**边界**：整理结果作为新文档或修改提案，不直接覆盖原文。

---

## v0.14+：生态扩展（P3，按需）

### 功能 10：MCP 接口（优先于插件系统）

**背景**：研究 OpenKnowledge 的 MCP 方式——让外部 Agent 使用一组清晰、有限的文档工具（搜索、链接查询、文档创建、修改、删除、历史恢复）。这比先建一个复杂的插件生态更贴近 AI 工作流。

**方案**：提供 MCP 服务器，暴露文档操作工具给外部 AI Agent 调用。

**边界**：工具集有限且明确；需要权限控制；不暴露文件系统全部能力。

### 功能 11：Git 集成

**方案**：检测文档目录是否为 Git 仓库，侧栏显示当前分支/修改状态，支持提交（commit）、查看差异（diff）。

**边界**：仅桌面端；依赖用户已安装 Git；不自动提交。

### 功能 12：插件系统（暂缓）

**背景**：目前尚无证据表明第三方开发者需要为墨页编写插件。先抽象通用插件 API 只会增加维护成本。建议先通过 MCP 验证外部 Agent 的需求，再决定是否开放插件生态。

### 功能 13：CLI

**方案**：提供 `inkstone` 命令行，支持 `inkstone export <file.md> --format html|pdf|docx`、`inkstone watch <file.md>`。

### 功能 14：导出增强（docx / EPUB / 长图）

**方案**：复用导出管线，新增 Word/docx、EPUB、长图格式。

**边界**：仅桌面端；docx 公式转图片；EPUB 按一级标题分章。

---

## 积压项（2026-11-28 归档，编号接「功能 14」）

本节把 2026-11-28 编辑器排查与双视图设计评审确认的积压项并入路线图，编号接着功能 14。每条末尾标注**阶段归属**（v0.13.x 修补 / v0.14 视图层 / 发布治理），不改变上面各版本的既有范围。

**建议顺序**：条目 15 ✅ → 16 ✅ → 23（发版）✅ → 24（决策）✅ → 18 ✅ → 21 ✅ → 17（进行中）→ 19/20 → 22。

### 条目 15：编辑器块级标记移出文本流（P0，已实现，见 #55）

**来源**：用户反馈——光标停在二级标题行时，隐藏的 `##` 会显示成 `## 原样表达，也自由排版`；2026-11-28 已在真实应用复现（`npm run start:web`，Electron 加载同一份 `web/`），期望与 Typora 一致。

**根因（已定位）**：`#editor .active .syntax{display:inline}` 把块内所有 `.syntax` 从隐藏改为显示。该规则源自 v0.4 富块「激活显示源码」设计，被无差别套到了块级前缀上。

**目标**：块级标记（标题 `#`/闭合 `#`、Setext 下划线、列表、任务、引用、脚注定义）永不进入可编辑文本流；行内标记只在光标所在/紧邻处展开；富块双态行为不变。

**验收**：标题/列表/引用/任务/有序列表的标记不可见且文字无水平位移；行内标记仅紧邻处可见；`npm run check && npm test` 与 `tests/web/*.py` 全量回归通过。

**依赖**：无。

**实施记录（2026-11-29）**：已实现于 PR #55。`web/app.js` 新增 `blockMarker()`、`blockPrefix()`、`sourcePrefix()`、`contentNode()`、`withMarkers()`、`blockLength()`、`stripBlockMark()`，由 `decorate()`/`point()`/`domPoint()`/`storeDOM()` 协同；`web/styles.css` 新增 `.block-mark`、`.block-content`、`.task-body`、`.block-source` 的装饰与双态规则；`tests/web/issue52_contract_test.py` 固化 11 条内核契约用例；CI 的 web workflow 与 `AGENTS.md` 已纳入 issue52 与契约测试。验证：`npm run check`、246 项单测、12 个网页回归、桌面 e2e 42 项全绿。设计契约见 `docs/superpowers/specs/2026-11-29-block-marker-kernel-contract.md`。

### 条目 16：行首 Backspace 的格式降级（P0，已实现，见 #55）

**来源**：同一次排查——标题行首退格实际是删块间空行/吞掉隐藏空格，`##` 最终变成段落里的字面文本。

**目标**：heading / 列表 / 任务 / 引用在块首退格时删除前缀并降级为正文，走 `apply()` 复用 undo；普通段落行首退格仍合并上一段。

**验收**：四类块各有「行首退格 + 撤销」网页回归用例，`markdown()` 逐字节符合预期；IME 组合输入期间不触发；降级后光标落在原正文开头。

**依赖**：条目 15（标记移出文本流后，退格是唯一可见的降级入口）。

**实施记录（2026-11-29）**：已实现于 PR #55。`web/app.js` 新增 `stripBlockMark()`，在 `beforeinput` 的 `deleteContentBackward` 分支里先于块首合并执行：光标落在块级内容起始处时删掉块级前缀、保留正文，走 `replace(..., 'command')` 复用 undo。任务项删除整段 `- [ ] ` 前缀；带缩进的列表项先减少一级缩进，再次退格才降为正文。测试用例见 `tests/web/issue52_contract_test.py` 的 C2/C4/C9。

**仍存边界**：行内标记（`**` 等）不在本条目范围——需要单独的「行内标记移出文本流」条目。

### 条目 17：双视图原型落地 `web/`（P0）

**来源**：`docs/superpowers/specs/2026-11-28-dual-view-architecture.md` 与 `2026-11-28-dual-view-prototype.md`；原型在 `.superpowers/prototypes/dual-view/index.html`（gitignore，不入库）。

**目标**：按原型落地三态（仅文档 / 并排 / 仅 Agent），覆盖悬浮与固定、Agent 视图左 Agent 右文档、会话历史分组、沉浸文档、多文档五个交互面。

**验收**：三态可显式切换且入口常驻；`<900px` 退化为抽屉并给出提示；提案勾选在文档正文与 Agent 摘要两处同源，无「全部采纳」单按钮；工具轨迹含动作/目标/耗时/结果条数，首字延迟有等待计数，中断后保留已完成步骤；桌面端与 Web 端一致（共用 `web/`）。

**依赖**：条目 24（范围决策）、21（多文档状态）、18（沉浸态与公开接口）。

**风险**：唯一会改动 `web/app.js` 编排结构的项目，必须排在编辑器修补之后；原型是假数据状态机，提案协议需另写 spec。

**阶段归属**：v0.14 视图层。

**设计（2026-12-01）**：`docs/superpowers/specs/2026-12-01-dual-view-landing.md`。盘点结论：本条目不是纯视图层工作——验收 4 依赖尚不存在的任务 IPC、事件流与中断通道（`runAgent` 只在长文档问答内部使用，`harness.mjs` 无 abort），属 `desktop/` 红线区。拆为三个独立 PR：17A 面板模型（`body[data-agent]` 三值 + `DOCK_BREAKPOINTS` 常量，仅 `web/`）、17B 提案同源（提案仓库唯一来源，预留 `applyMode`）、17C 任务运行时桥接（IPC + 事件流 + abort）。维护者拍板：三段拆分；`floating` 形态本期做；`@` chip / 删分析 tab 另立条目；成果形态改为权限模式而非禁令，本期仅提案制，AGENTS.md 原则 3 同步改写。路线图硬度分级：守死「默认确认、可回退、本地优先、不做多 Agent」，放开「权限模式、dock 阈值、面板位置」，留白「面板结构、chip、跨会话记忆」。

**17A 面板模型（2026-12-01，计划 `2026-12-01-dual-view-17a-panel-model.md`）**：新建 `web/agent-panel-state.js`（`body[data-agent]` 三值、`sessionStorage` 记忆、`DOCK_BREAKPOINTS = { docked: 1180, drawer: 900 }` 阈值只在 JS 定义一次，CSS 全按属性选择器写）；删除 `body.ai-open`；严格沉浸隐藏面板并清零 body padding，`data-agent` 不变；Web / Android 由 `ensureAgentPanelShell()` 建只含空态的壳。实施中由契约套件抓到并修复两个问题：① 悬浮 / 抽屉形态下面板盖住工具栏右端，三态控件被压在底下关不掉——控件改为 `ai.js` 单一定义，同时挂到工具栏末端与面板头部；② 紧凑布局 `.toolbar-end` 在 320px 下本就向左溢出，换行会让工具栏高度越过 `mobile_test` 的 190px 上限——不放宽该契约，改为紧凑布局隐藏工具栏那份控件（手机上面板永远是空态）。另：`multi_doc_state` 的 M6 此前在 Web 上是空断言（面板不存在、`!undefined?.hidden` 恒真），已如实改写并在用例名里注明「问答清空无自动化覆盖」。③ 对抗性复审（PR #62）后修复：悬浮态面板从顶栏下方开始（此前盖住「保存」）；严格沉浸下返回键不再被 CSS 隐藏的抽屉面板截走（按实际可见性判断）；抽屉态清掉 `left` 镜像残留的右边框；`sync-android.mjs` 改为扫描 `web/*.js`——手写清单在 main 上就已漏掉 `link-activation / folder-panel-state / ai / search` 四个被 `app.js` 静态 import 的模块。`build-site.mjs` 的 `RUNTIME_FILES` 与 `package.json` 的 `check` 同步登记新模块（显式清单类脚本漏登记会让线上预览在 import 处挂掉）。契约套件 `tests/web/dual_view_test.py`（V1–V5，含几何断言与返回键关抽屉），桌面 e2e 的让位断言改读 `data-agent` / `data-dock` / 计算 padding。已知取舍：面板并排后文档区变窄，1440 下工具栏折成两行（与今天 ≤1100 不开面板时一致），条目 19 处理。

**17B 提案同源（2026-12-02，计划 `2026-12-02-dual-view-17b-proposal-source.md`）**：新建 `web/proposals.js`（纯数据：按 `docKey` 分桶的提案仓库、`pending ↔ selected` 与终态转换、冻结快照、`subscribe`、`blockRanges` 与 `locate()` 同口径、`planEdits` 按 `start` 降序并拒绝重叠；`APPLY_MODE = 'manual'` 预留枚举，不实现 `auto`）。`ai.js`：选区改写与审阅里带原文 + 建议的条目进仓库，面板卡从快照重建（`data-proposal` 卡归仓库，解释 / 检查逻辑的只读卡不进仓库），新增 `toggleProposalSelection` / `focusProposal`，底部确认条「已选 n/m · 应用所选」，整体应用失败则整体不动。`app.js`：新增 `inkstoneReplaceRanges`（多条合成一次 `apply`，一个撤销项）；正文侧只给块元素加 `data-proposal` 属性，复选框放在 `#paper-scroll` 内的覆盖层按块矩形定位——不往 contenteditable 块内插 DOM。实施中抓到：① `resolveProposalRange` 仍读主进程返回的 `originalText`，仓库记录是 `original.text`，审阅提案定位不到原文——改为两种形状都认；② 伪造 `window.desktop` 会把 `app.js` 带进桌面启动路径（`onCommand` / `perform('restore')` / `syncState`），fake 里补显式空实现，不在 `app.js` 加测试分支；③ 真实 Provider 走查直接经 IPC 写配置时渲染层 `aiProviderConfigured` 不刷新（选区工具栏仍提示「配置 AI 服务后可用」）——R1 改走设置对话框的真实 UI 路径。测试两层：`tests/web/proposals_test.py`（V5–V8，CI 必跑，`inktest.install_fake_ai` 只伪造 `desktop` 这一个 IPC 边界）与桌面 e2e **R1**（读 `.env` 的 `INKSTONE_AI_*`，经设置对话框写进 e2e 自己的临时 `INKSTONE_USER_DATA`；`.env` 缺失时显式 `SKIP`，Provider 不可达时打印原因而不是静默算过）。这是仓库里第一个实际消费 `.env` 的脚本。单测 `tests/proposals.test.cjs`。④ 对抗性复审（PR #63，无阻断、6 条应修）后修复：另存为 / 首次保存 / Web 重命名改了 `docKey` 但不经 `apply`，提案桶留在旧键——新增 `moveProposals` 整桶随键搬（不清空，文档还是同一份），`syncAIContext` 两处键统一用 `docKey()`；V8 契约用例随即抓到搬桶通知时 `aiDocKey` 仍是旧键、面板重绘为空——改为先改键再搬。R1 的「Provider 不可达 → SKIP」原正则会把渲染层兜底 toast「AI 操作失败」也记成环境问题——收窄为主进程已映射的 Provider 传输文案，其余等到超时 FAIL；`clearProvider` 进 `finally`，整个临时目录在外层 `finally` 删除（凭据不再残留 tmp）。`replaceRanges` 的校验与合成抽成 `proposals.applyEditsToText` 纯函数并补 21 组非法输入单测；正文高亮底色改 `color-mix` + 主题变量（深色主题可读）；覆盖层复选框左偏按实际栏距收缩（≤640px 不再被裁切）。

**17C 任务运行时桥接（2026-12-02，计划 `2026-12-02-dual-view-17c-task-runtime.md`）**：`desktop/ai/harness.mjs` 的 `runAgent` 增 `signal` / `onStepStart` / `onStepFinish`（透传给 `generateText` 的 `abortSignal`），trace 条目补 `label`（取工具注册表）、`target`（`folder` 的 basename 或 `title`，不取检索关键词）、单步 `durationMs`、`resultCount`；中断时若 `signal.aborted` 不抛错，返回已完成部分并标 `cancelled`。新建 `desktop/ai/task-runtime.cjs`（纯 CommonJS：`validTaskGoal` ≤4000、`validTaskScope` 只认 `{document, folders}` 两个布尔、`validTaskId`、`validTaskEvent` 任一字段不合规整条丢弃、`createTaskRuntime`：`trusted !== true` 拒、单任务约束、`AbortController`、事件经校验后 `send('ai:task:event')`）。`ai.cjs` 新增 `runTask`（内联文档或提示可用文件夹工具，复用 `parseReviewItems`，中断不解析）与 `createTaskRuntime`；`main.cjs` 接 `ai:task:start` / `ai:task:cancel`（`isTrusted`）。渲染层 `ai.js` 加「任务」tab、等待计数、逐步轨迹（占位 → 填 label / target / 耗时 / 结果条数）、done 入提案仓库（定位不到的条目忽略并计数提示，无成果则展示文本并提示另存为）、中断、切文档即取消；事件按 `taskId + aiContextVersion` 双重校验。**三处与设计稿的偏离**（PR 描述已向维护者标出请其确认）：① 范围用布尔开关而非路径数组，沿用 `ai:workspace` 先例——范围由主进程按已导入文件夹固定，渲染层不能指定路径；② 不发 `text-delta`——`generateText` 非流式，没有真 delta 就不伪造，事件只有 `step-start | step-end | done | error | cancelled`；③ 切文档即取消运行中任务。踩坑：preload 在 `sandbox:true` 下不能 `require` 本地文件——`require('./ai/task-runtime.cjs')` 让 preload 整体挂掉、`window.desktop` 不存在、e2e 启动超时且没有任何报错指向根因；改为 preload 自带一份校验（`validLinkQuery` 先例），用单测的一致性用例锁两处口径（这用例随即抓到 `resultCount: null` 两处取舍不同，统一为不合规整条丢弃）。顺手收 17B 复审 S1–S3：写入成功与置终态失败分开报。测试：`tests/task-runtime.test.cjs`（V8 校验、未信任拒、单任务、cancel→cancelled、main 侧 IPC 打桩 electron、preload 一致性）、`tests/harness.test.cjs` 增中断与单步事件两用例、`tests/web/task_runtime_test.py`（V9-1…V9-8，CI 必跑）、桌面 e2e **R2**（真实 Provider：start→done→成果形态→再 start 后中断→迟到事件不覆盖→可再次 start；`.env` 缺失 SKIP）。不做：持久化（条目 22）、auto / 写工具、后台常驻、排队、新文件成果。⑤ 对抗性复审（PR #64，2 条阻断 + 8 条应修）后修复：**阻断**——两份事件校验对 `done.items` 比 `parseReviewItems` 更严（要求 `original`/`suggested` 皆非空、`position≤200`/`reason≤500`，而生产者允许单边条目且统一截到 2000），一条不合规整条 done 被丢、面板永远「进行中」；改为与生产者同口径（四字段 ≤2000、至少有原文或建议之一）、**单条不合规只丢该条**，并补用例「解析器产物一定能过两份校验」直接锁住这层关系。应修——事件文本 / 错误文案生产者侧先截断再发（不再因超长整条不可见）；`targetOf` 在 `basename` 为空时不回显原值（盘符根可能是绝对路径）；整数加 `MAX_SAFE_INTEGER` 上界；`runTask` 解析前按信号再判一次中断；渲染层 `startAITask` 补 await 前后的版本守卫（启动 IPC 在途时切文档→作废并取消该任务，旧任务不再绑到新文档面板）、入口判 `aiBusy`（与问答 / 审阅同一互斥）、`handleAITaskEvent` 非对象兜底、`outcome` 白名单、完成文案指向「修改审阅」tab（变更卡渲染在那里，原文案「在下方勾选」落空）、任务 notice 明示发送内容、任务来源的卡不提供「重新生成」、只有原文没有建议的条目不进仓库。测试补齐：一致性向量补 19 组边角（上界等值 / NaN / MAX_SAFE+1 / 代理对 / `Object.create(null)` / 元素非对象 / 单边条目 / 超长字段）、harness 新增盘符根 target 用例、V9-5 补迟到 done 不入仓库、新增 V9-9（在途启动切文档）/ V9-10（互斥）/ V9-11（文案与卡形态）、R2 前置不满足时也打 SKIP 行、R2 中断段只对已映射 Provider 文案 SKIP 且断言第三个任务确实进入运行态。

**17D 三层交互与 L2 行内建议（2026-12-05，设计 `docs/superpowers/specs/2026-12-05-two-modes-ide-console.md` §2.1–2.2，图稿 `docs/design/2026-12-05-two-modes-frontend-design.html`）**：把选区改写的落点从「强制开面板」改为三层——L1 浮条发起、L2 行内候选预览、L3 面板承载批量与历史。仅 `web/`：`ai.js` 的 `runAISelection` 不再固定 `toggleAIPanel(true)`；改写类结果以 L2 卡呈现，`‹ 1/N ›` 切换候选、保留上一版、采纳 / 忽略 / 重新生成 / 在面板中查看；解释 / 检查逻辑走只读气泡，可升级进面板追问；候选是瞬时状态，只有采纳的一条进 `proposals.js`（复用 17B 覆盖层定位与 `planEdits`，不向 contenteditable 插 DOM）；位置优先右侧页边距，其次选区下方并避开当前行，`Esc` / 外部点击关闭，窗口缩放重算；行内与面板统一术语。验收：① 改写默认不打开面板；② 候选切换与上一版可用；③ 升级入口定位同一段原文；④ 术语一致；⑤ 新增 `tests/web/inline_suggestion_test.py` 契约（含几何避让断言），`proposals_test` / `dual_view_test` / 桌面 e2e R1 全绿。依赖 17B；不依赖 17A 的 `data-mode`，可与双形态其余部分解耦先行。不做：diff hunk 级接受、批量采纳下沉到 L2、自动应用、写盘新通道。风险：contenteditable 浮层的滚动跟随与窄屏避让；`Esc` 返回链需插在「关面板」之前；候选状态误落库。调研依据：Apple Writing Tools 的原地替换与重试、Word Copilot 的多候选、Cursor `⌘L` 升级入口、Grammarly 遮挡反馈；明确不采纳 Notion 的无 diff 直接写入。实施计划：`docs/superpowers/plans/2026-12-05-dual-view-17d-inline-suggestion.md`（T1–T7；候选先按「重生成历史」实现，一次多候选项另立桌面端条目）。

### 条目 18：严格沉浸态与渲染层公开接口（P1）

**来源**：双视图原型壳目前靠外部 `!important` 覆写 `web/styles.css` 才能得到分栏（例：`.workspace{grid-template-columns:230px minmax(0,1fr)!important}`），说明 `web/` 没有可复用的严格沉浸态与渲染层接口。

**目标**：在 `web/` 内提供正式沉浸态（按需收起侧栏/工具栏、`Esc` 退出），并抽出 3–4 个渲染层入口（挂载文档视图、订阅选区与文档变更、应用外部 patch），不新建第二个编辑器实例。

**验收**：删除原型壳的 `!important` 覆写后仍能正确分栏；接口有最小单测；现有网页回归与桌面 e2e 全绿；`window.inkstone` 只读诊断接口不变。

**依赖**：无（先于条目 17）。

**风险**：接口容易顺手膨胀成重构；与现有 `focus-mode` 语义重叠，应合并而不是新增第二套模式。

**阶段归属**：v0.14 视图层地基。

**实施记录（2026-11-30）**：已实现于 PR #60（`b3919c5`，合并提交 `7fada10`）。`web/app.js` 新增 `immersive()`：严格沉浸态作为 focus-mode 的子态（合并而非新增第二套模式），`Esc` 退子态并保留父态，focusMode 退出时清理 immersive 类，避免 F8 留下孤儿状态；渲染层入口独立命名空间 `window.inkstoneView`（`whenReady` / `subscribe` / `applyPatch`），`window.inkstone` 保持纯只读诊断，`applyPatch` 复用 `replace` 的快照与 undo 流水；`notifyRender` 对订阅者异常隔离并做选区去重，源码视图下的文档与选区变更同样广播。新契约套件 `tests/web/immersive_api_test.py`（E1–E7），已进 web.yml CI 与 AGENTS.md 登记；`.agent/` 入 gitignore。验收项「删除原型壳 `!important` 覆写后仍能正确分栏」依赖原型壳复核，本条目未留档，随条目 17 落地时一并验收。

### 条目 19：并排宽度下的紧凑工具栏（P2）

**来源**：双视图并排时文档栏约 400–500px，工具栏按钮被裁切；现有 `@media(max-width:640px)` 以视口宽度为条件，感知不到分栏宽度。

**目标**：工具栏在容器宽 400–500px 进入紧凑形态（图标化、分组折叠、溢出菜单），不裁切、不出现遮挡按钮的横向滚动；以容器宽度而非视口宽度作断点。

**验收**：1440 / 1180 / 900 / 500 / 400px 五档截图无裁切；Tab 可达全部按钮；≤640px 移动端现有行为不回退。

**条目 19 实施（2026-12-03，计划 `2026-12-03-compact-toolbar-plan.md`）**：断点按容器宽度而非视口——`ResizeObserver` 观察 `.toolbar`，用「量出来装不下就升档」分三档：0 档原样 17 个格式按钮；1 档把标题 / 删除线 / 有序列表 / 引用 / 代码 / 链接 / 缩进 / 表格 / 分割线 / 公式 / HTML 移进「格式 ⋯」，栏内留撤销 / 重做 / 粗体 / 斜体 / 无序列表 / 任务；2 档再收走这四个，只剩撤销 / 重做与「格式 ⋯」。移动的是原 DOM 节点而不是副本：点击处理器在 boot 时逐个绑在元素上，副本会撞 id，移动则什么都不丢；宽度回来后按记录顺序逐组 append 复原。菜单沿用「⋯」的 `position: fixed` 视口定位 + Esc / Tab / 方向键 / Home / End / 选完还焦点；按钮进菜单时补 `FORMAT_LABELS` 中文名（栏内是 B / ☷ / — 这类符号）。实测抓到两处设计缺陷：① 只判「有没有折行」会漏掉按钮被 flex 压扁、文字互相压盖的形态（并排 858px 时不折行但挤成一团）——给 `.toolbar-group` 加 `min-width:max-content`，装不下就折行，折行才是升档信号；② 无节制地 `restore → append` 会把正在按的按钮从文档里挪一遍、焦点掉到 body——加 `formatTier` 缓存，只在分档变化时重建。手机端因此从「894px 横滑格式行」变成「栏内 6 个 + 菜单 15 项（含 ⇤ / ⇥）」，320px 走 2 档；`mobile_test` 的横滑断言改写为「不溢出 + 触控目标 ≥44px + 菜单可达」，`toolbar_menu_test` 的 T2 从「900 折两行」改为「900 转紧凑单行」。新增契约套件 `tests/web/compact_toolbar_test.py`（C1–C9：三档分布、栏内∪菜单覆盖全部动作、键盘、真实插入表格、回宽复原顺序与功能、320 菜单不出视口、393/360 不溢出）。已知取舍：窄栏下表格 / 公式 / HTML 多一次点击（用户已选定方案 1）；菜单分组顺序固定，与栏内顺序解耦。

**条目 19 对抗性复审（2026-12-03，合并前，推翻上文两处做法）**：按设备形态硬打，实锤两个阻断级缺陷。① 触屏笔电永远停在紧凑态——`toolbarFits()` 原先拿 `offsetHeight <= 72` 当折行信号，而 `(pointer:coarse)` 规则把单行高度抬到 104px；改为数可见按钮的 `top` 行数，并且要数**整条工具栏**（694px 的折行发生在动作组，只数格式组会误判「装得下」）。② 紧凑单行规则与移动端两行布局在「641–960 宽 + 高 ≤480」（横屏手机 / 平板）同时命中，68px 把两行压成一行、动作行溢出压正文；媒体条件收窄为 `(min-width:961px),(min-width:641px) and (min-height:481px)`。另修三处：焦点改由 `fitToolbar` 整轮结束后统一恢复（逐档判断会被中间态的盒子骗过），按钮仍在栏内也还给它；「缩进是否可见」改到 `restoreFormatBar()` 之后量（1 档收空后 `:empty` 会把它藏掉，2 档便漏掉 ⇤ ⇥），**上文的 `formatTier` 缓存因此删除**——每次重建都重新量，缓存反而漏掉「只换鼠标类型不改宽度」；重建前清空菜单，去掉残留分隔符。补测 C10–C13：焦点落「格式 ⋯」、回宽无 `role/label` 残留、触屏 1440 完整工具栏、844×412 不压正文。复审后 `npm test` 261 通过 / 1 环境性失败，`test:desktop` 42 通过，`tests/web/*.py` 24 个脚本全绿（`compact_toolbar_test.py` 12 例）。

**依赖**：条目 17。

**风险**：容器查询在 Android WebView 上的支持需确认，否则退回 `ResizeObserver`；紧凑形态会改变按钮顺序，需同步快捷键提示与帮助面板。

**阶段归属**：v0.14 视图层。

### 条目 20：固定态 ≥1180px 宽度门槛重估（P2）

**来源**：原型把固定分栏门槛写成 ≥1180px，该数值来自原型观感，未在真实 `web/` 布局上测量。

**目标**：用真实内容（长标题、表格、代码块、中文正文）测量 1024/1180/1280/1440 下的可读性，给出新的固定态门槛；门槛以下退回「抽屉 + 提示」。

**验收**：一份可复现的测量记录（各宽度下文档栏实际宽度、行宽字符数、工具栏是否裁切），门槛写入条目 17 的实现与样式并有回归截图。

**依赖**：条目 17、19。

**风险**：门槛与条目 19 强耦合，必须一起验收。

**阶段归属**：v0.14 视图层。

**测量记录（2026-12-05）**：`docs/measurements/2026-12-05-dock-threshold.md`（脚本 `scripts/measure-dock-threshold.py`，91 条样本 + 8 张截图，Chromium 1248 / 视口高 900）。实测结论：① 工具栏在任何宽度与形态都不裁切（无越界 / 重叠 / 折行 / 横向溢出），条目 19 成立；② 停靠且侧栏展开时 1180 得文档栏 538px、每行 31.2 个中文字，1150 掉到 26.7、1024 只有 23.4——**1180 不应下调**；③ 受 `agent-panel-state.js` 里「docked 不得高于桌面 e2e 默认窗宽 1200」约束，也无法上调到 37.4 字/行所需的 1250；④ 真正缺陷是判定用视口宽度而非文档栏可用宽度：侧栏收起时 1024 停靠可得 624px / 37.4 字/行，当前却退成悬浮并遮住 218px 正文与工具栏右端 340px；⑤ 悬浮档可见宽度与停靠相当（1024：448 vs 418；1180：519 vs 538，停靠反而更宽）却遮住 310px 正文与「⋯」，该缺陷另立条目交维护者拍板（面板顶边下移 or 收窄悬浮档）。建议改为按可用宽度判定：`width < 900 → drawer`；`width − 340 − 侧栏宽 ≥ 598 → docked`（等价文档栏 ≥ 538px）；否则 `floating`——侧栏 242 时阈值恰为 1180，与现状一致，`dual_view_test` V2a 在默认侧栏展开下全部仍成立。**门槛写入实现与样式待维护者拍板后再动**，届时需新增契约用例（侧栏收起 + 1024 → docked、侧栏 206 + 1144 → docked）并复核桌面 e2e 让位断言。

**实施（2026-12-05，维护者拍板按可用宽度判定）**：`web/agent-panel-state.js` 改为 `width < 900 → drawer`；`width − 面板宽 − 侧栏宽 ≥ 598 → docked`；否则 `floating`。面板宽读 CSS `--agent-w`（读不到回落 340，样式与 JS 不各存一份）；侧栏宽读 `.sidebar` 实测（`display:none` 记 0）；`DOCK_BREAKPOINTS` 只留 `drawer: 900`，新增 `DOCK_MIN_MAIN = 598`；`syncAgentDock()` 由两条 `matchMedia` 改为 `resize` + `body` class 的 `MutationObserver`（侧栏开合即时重判；只盯 class，不会被自己写的 `data-dock` 自触发）。`web/styles.css` 的悬浮态注释同步为新口径。行为变化：侧栏展开时阈值恰为 1180，与 17A 初值一致——`dual_view_test` V2a 全部断言不变，桌面 e2e 的 `innerWidth ≥ 1180` 与 `dock === 'docked'` 仍成立；侧栏收起时 938 起停靠（复测 960–1150 收起侧栏后均为 docked，文档栏 560–750px、零遮挡）。契约套件新增 V2c（1179/1180 与 937/938 两侧边界、侧栏开合即时重判、1024 收起后文档栏 ≥600px）。机器门：`npm run check` 通过、`npm test` 285/285、`tests/web` 全量 24 个套件通过、`npm run test:desktop` 45/45。悬浮态遮挡另立条目 25。

**复审与抽查（2026-12-06）**：对抗性复审（三个互不依赖的干净上下文工作包：判定逻辑 / 契约与文档 / verification 矩阵实跑）结论为**无阻断级 findings**、9 条非阻断级，矩阵五项声明全部独立实跑复现一致；维护者真机抽查通过。同 PR 追加提交处理：N3（契约锁面板宽读自 `--agent-w` 与回落 340，新增 V2d）、N4（契约锁实测侧栏宽与 206 档边界 1143/1144，新增 V2e）、N7（`tests/desktop-e2e.cjs` 注释与报错文案改新口径）、N8（4 张重复截图去重，脚本不再重复截图）、N9（测量记录算术 1115 → 1113）。N5（留档 `measurement.json` 是改动前基线）与 N1（紧凑布局专注模式大纲浮层的保守误判）写进测量记录第八节留档，未改行为。N2（resize / MutationObserver 无 rAF 合帧）未处理，留作后续。

### 条目 21：多文档状态隔离（P1）

**来源**：双视图要求「一个 Task 可引用多个 Document」；当前 `web/app.js` 只有一个全局 `history`/`future`/`activeId`/`currentText` 与单个 `STORAGE` 键，切文档即丢撤销栈。

**目标**：草稿按文档分键；每个文档独立撤销/重做栈、`activeId`、AI 上下文；切换文档时保存并恢复光标、滚动位置与选区。

**验收**：A 编辑 → 切 B → 切回 A，历史、光标、滚动完整且 B 的编辑不进入 A 的历史；草稿键在 Web 与桌面两端都能区分文档；AI 面板不串台。

**依赖**：无（可先于条目 17 独立完成）。

**风险**：`session.json` 结构变更需兼容旧版读取，不能静默丢弃草稿；多文档历史栈需要设上限。

**阶段归属**：v0.14 视图层前置。

**实施记录（2026-12-01）**：

- **实现**：`8de5c69`（分支 `feat/immersive-render-api`，已推送；PR 待合并）。`web/app.js` 新增 `documentStates` Map，按文档键（桌面路径 / Web 文件名）保存撤销栈、`future`、`activeId`、选区与滚动（会话级，上限 12 份）；草稿分键 `${STORAGE}.web:<文件名>` 加 `lastDoc` 指针键，启动先读指针再定位分键草稿，旧单键兜底迁移；`restoreDocState` 补栈底基线（undo 到底回到文档打开态）；每文档撤销栈上限 100 步；saveAs / 重命名改键后保留状态。契约套件 `tests/web/multi_doc_state_test.py`，已进 web.yml CI 与 AGENTS.md 登记。
- **收尾时发现并修复的两个缺陷**（机器门全绿但对不上真实行为，均为契约用例未覆盖）：
  1. **状态没有身份**。`documentStates` 只按键存，Web 端按文件名分键，同名的不同文件共用一个键，被误判为「切回」：旧选区与 `activeId` 套到新内容上。实测打开另一篇同名文档时光标落进公式内部、该块直接进入源码态，随后的粘贴插进公式（`v07` 回归变红，`origin/main` 上同一用例通过）；旧撤销栈还能把另一份文档的文本撤回来。修复：`saveDocState` 记下切换时的正文作为身份凭据，`restoreDocState` 只在加载内容命中本文档曾出现过的文本（当前正文或撤销栈快照）时恢复，否则按新文档处理并清掉陈旧条目。M5/M7/M8 的「切回」语义不变。回归用例 **M9**。
  2. **保存晚于重置**。五处加载路径都是先 `history = []; future = []` 再调 `apply()`，而状态保存位于 `apply()` 内部，存下的撤销栈恒为空（移动端导入路径连选区也先被清成 `{0,0}`）。「切回后历史完整」此前并未成立——M7 断言的是「撤销后等于原文」，空栈撤销恰好也等于原文，所以没暴露。修复：新增 `leaveDocState()`，在各加载路径重置之前保存并捕获旧键（五处 `pendingSwitchKey = docKey()` 全部替换），`apply()` 内的保存降为未经加载路径时的兜底。回归用例 **M10**（切回已编辑文本后，撤销必须真的撤掉那次编辑，重做恢复）。
- **对抗性复审（PR #61，2026-12-01，干净上下文代理）**：无阻断；1 条重要、2 条建议，均已处理。
  - **F1（重要）草稿写入双轨**：`persist()` 已迁到分键加 `lastDoc` 指针，但 `flushDraft()`（切后台 / `pagehide`）与 `beforeunload` 仍写旧单键，而启动时分键存在就不读旧单键——防抖 250 ms 窗口内的最后一次编辑在切后台或关闭页面后丢失（Web / Android；桌面端不受影响）。`mobile_test.py` 有一条旧断言钉着「flush 写旧单键」，迁移时没跟着改，正是这条路径被漏掉的原因。修复：新增 `writeWebDraft(value)`，三条写入路径统一经它写分键加指针，旧单键只读不写；`mobile_test` 该断言改读启动恢复实际读取的分键（经指针定位），强度不变。回归用例 **M11**（三条路径逐条派发，断言落在 localStorage 分键草稿上，避免随后的 reload 自身触发的真实事件掩盖失败）。
  - **S1（建议）**：`future` 改为拷贝后存，与 `history.slice(-100)` 口径一致。
  - **S2（建议）**：Web 按文件名分键，同名文件共用一份草稿。Web 端没有目录模型，属固有限制（分键之前所有文档共用一份），已在 README 注明。
- **CI 暴露的滚动恢复缺陷（2026-12-01）**：推送后 CI「Web 回归」两次在 M5 失败（`assert scroll >= 200` → 163），本机全绿。成因是桌面端 `.paper-scroll` 为 `scroll-behavior:smooth`：切回文档时 `apply()` 在 rAF 里直接赋值 `scrollTop`，恢复变成一段动画（本机实测 `4 → 182 → 265 → 292 → 300`，约 200 ms），新文档先停在顶部再滚下去，读到多少取决于读取时刻，慢机器上 500 ms 时只到 163；同理原 M5「设 300」本身也在动画，保存下来的值随动画进度而变。修复：赋值前临时把内联 `scroll-behavior` 切回 `auto`，恢复从第一帧起就是保存的位置（实测采样恒为 300）。M5 改为瞬时设置并断言精确等于 300，读取时刻改为文档就绪后两帧（动画恢复此时仍靠近起点，瞬时恢复已到位）。CPU 6 倍降速（CDP）无法在本机复现 163——平滑滚动由合成器驱动，不随主线程降速变慢，所以这类缺陷只能靠 CI 兜底。
- **验证（2026-12-01，Windows 真机）**：修复前 / 修复后对照——`v07`、M9、M10 修复前红、修复后绿（修复前对照用 `git archive 8de5c69 web` 另起端口，不切分支）；`npm run check` 通过；246 单测全绿；17 套网页回归全绿（`multi_doc_state` 11/11）；`npm run test:desktop` 42 项全绿。
- **收尾验证未覆盖**：Android 真机与真实中文输入法走查（`docs/ime-checklist.md`）；`inkstoneView.applyPatch` 与多文档状态的组合（外部补丁记入哪个文档的撤销栈）尚无契约用例。

### 条目 22：会话持久化与文件夹归属（P1）

**来源**：双视图架构指出「Agent Task 是唯一真正缺失的持久化对象」；当前 AI 面板会话在切文档/重启后丢失，且不属于任何文件夹。

**目标**：会话可持久化（标题、时间、所属文件夹、关联文档、步骤与提案状态），支持重命名、删除、跨文件夹检索（复用 `folders.cjs` 索引，不新建扫描）；会话不写入 Markdown，不与 `ai-provider.json` 混存。

**验收**：新建会话 → 关闭应用 → 重开后恢复；重命名与删除实时生效；跨文件夹关键词检索定位到会话与步骤；删除会话不影响文档与草稿。

**依赖**：条目 17、21。

**风险**：工具轨迹容易膨胀，需要上限与清理策略；文件夹重命名/移除后的悬挂引用需要定义。

**阶段归属**：v0.14 视图层。

**实施记录（2026-12-05，计划 `2026-12-05-dual-view-22-task-persistence.md`）**：独立文件 `<userData>/tasks.json`（`{version:1,tasks:[]}`，`0o600`，tmp + rename 走既有的 `enqueueRecovery` 串行队列），与 `session.json`、`ai-provider.json`、`recovery.json` 并列不混存。新建 `desktop/ai/task-store.cjs`（纯 CommonJS、无 electron）：`sanitizeTask/sanitizeTasks` 逐字段校验，非法条目整条丢弃，`title` 缺失时用 goal 首行补出；步骤逐条复用 `validStepEntry` 口径，坏一步只丢一步，上限 30；列表按 `createdAt` 降序、同 id 去重、上限 200 且只淘汰最旧**终态**；读取时按主进程的 `hasActiveTask()` 校正——进程内没有活动任务时，磁盘上的 `running` 一律归为 `error`（「上次运行未正常结束」），24 小时只作拿不到活动状态时的兜底；多余 `running` 标为被取代。`createTaskStore({read,write,now,hasActiveTask})` 缓存读盘 promise（并发调用不会拿到空列表后覆盖历史）、变更走串行队列、先落盘再改内存，写失败回滚；读盘失败按 **IO 错误** 与 **解析失败** 分开：解析失败才备份 `.corrupt-<ts>` 并以空列表继续，IO 失败（EBUSY/EPERM）抛给 store 进入只读降级、期间拒绝写入，绝不覆盖还在的原文件。`createTaskRuntime` 增可选 `store`：`start` 先落 running 再开跑（不阻塞返回），终态先 emit 事件、再异步落盘，落盘完成后发 `ai:task:changed` 让面板重拉；写盘失败只告警、不阻断任务，且终态带 fallback，create 那次写盘失败过的任务跑完仍能补回历史。关联文档路径由主进程给（`state.filepath` 与已导入文件夹的 `withinFolder` 命中），渲染层仍不发路径。事件校验对展示字段（toolName/label/target/reason）改为超长截断、步骤逐条容错——单条坏不再让整份 done（含提案卡）消失。`preload` 增 `taskList/taskRename/taskDelete/onTaskChanged` 与 `validTaskTitle`（≤80，与 store 同口径，由一致性用例锁住）。渲染层任务 tab 下方加历史区：状态/时间/步数/建议数/文档名、按标题/目标/步骤/摘要搜索、行内重命名（Enter 提交、Esc 取消、失焦提交，IME 组合态回车不提交）、删除二次确认（4 秒复原，不弹 `confirm()`）、进行中的任务不提供改名/删除、重绘时清理确认计时器、刷新期间的 changed 记脏后补拉。测试：`tests/task-store.test.cjs` 15 例（sanitize、上限、running 纠正、写失败回滚含 create/finish、首次读盘并发不覆盖、读失败只读降级、preload 一致性）、`tests/task-runtime.test.cjs` 增 5 例（running→终态、中断/失败、写盘失败不阻断、写盘慢不拖慢 start、create 失败后终态补写）、`tests/web/task_history_test.py` H1–H7（列表、搜索、详情、重命名、Esc、二次删除、done 后自动刷新）、桌面 e2e 新增 R3（真实记录落盘 → 关闭应用 → 重启 → `taskList` 与面板历史仍在）。已知边界：文档改名/移动后 `documentPath` 悬挂只标路径不自动重定位；列表接口随条目返回全量 steps，200 条满载时内存与克隆成本可观，后续可改为摘要列表 + 详情按需取；不做跨设备同步与任务重跑。发版前 `npm run check` 与 `npm test` 284 例全绿。

### 条目 23：工程债清理（P0，发布债）

**来源**：2026-11-28 实测——`git log v0.13.2..HEAD` 计数 **21** 个未发版提交（维护者记录为 18，以 git 计数为准）；tag 只有 `v0.3.0`、`v0.3.0-android-preview.1`、`v0.9.0`、`v0.10.0`、`v0.12.0`、`v0.13.0`、`v0.13.1`、`v0.13.2`，**缺 v0.4–v0.8 与 v0.11**。

> **2026-11-29 更新**：`main` 已与 `origin/main` 同步（`b0c4ce9`），此前「本地领先 2 个提交未推送」已消除；`stash@{0}` 与未发版计数需以当前 `git log` 重新核对。

**目标**：发一个包含条目 15/16 的版本；为缺失的历史版本补 tag，或明确记录「不补」的结论；推送两笔 docs 提交；处置 stash（合并 / 转正式提交 / 确认作废后删除）。

**验收**：tag 与版本历史一致或有不补说明；`git status` 与 `origin/main` 同步；`git stash list` 为空且结论留档；发版走仓库既有流程，不夹带无关文件。

**依赖**：无，建议在条目 15/16 合并后执行。

**风险**：补 tag 指向错误提交会污染版本历史，宁可少补也不要补错；stash 与当前 H0 实现可能冲突，`pop` 前先比对。

**实施记录（2026-11-29）**：

- **发版范围**：`feat/inline-mark-decoration` 分支（行内标记移出文本流阶段 1+2 + 对抗性复审修复）合入 main 后打 `v0.13.3`，包含 `v0.13.2..HEAD` 全部 32 个未发版提交（条目 15/16 + AI 层 H0–H2 + 修复）。
- **发版已执行（2026-11-30）**：PR #59 merge（`67184ac`）→ `chore: release v0.13.3`（`8d75356`，README「未发布」迁入 `## v0.13.3`、package.json 0.13.3）→ annotated tag `v0.13.3` 已推送，release.yml 自动构建发布。发版前机器门复跑：`npm run check`、246 单测全绿。
- **复审修复**（干净上下文代理 Playwright 复现，findings 已全部修复并回归）：
  - C1 `pairForBackward` 闭壳误配下一对开壳 → 抽 `pairShells` 按文档顺序配对，触点与旧语义对齐；回归用例 D13/D16
  - C2 `extendToMarkPairs` 块内坐标与全文选区混算 → `inlineMarkerRangesOf` 经 `blockSourceStart` 换算全文坐标；回归用例 D14
  - H1 `shellRemnant` 折叠丢 `start`/`end` 致删除守卫失效 → 折叠保留（防御性修复；合成选区场景在 Chromium 不可达，无回归用例）
  - M1 契约套件 `inline_marker_decoration` 进 web.yml CI + AGENTS.md 登记；L1 issue52 C10 标签口径修正
  - 验证：`npm run check`、246 单测、13 套网页回归（含契约 15+11+14 例）全绿
- **发版说明**：随分支的 README「未发布」段在合并后改为 `## v0.13.3`（发布时迁移，不提前改标题）。
- **缺失 tag 结论（2026-11-30 定稿，不补）**：v0.4–v0.7 无 release 提交、无锚点，无可补对象；v0.8.0（`6ac9037`）与 v0.11（`05a3728`）锚点唯一，但 push 历史 tag 会触发 release.yml 对旧代码发布（v0.8 时代无 CI 配置，发布行为不可预期），风险大于价值。tag 序列已自洽（v0.9.0 → v0.10.0 → v0.12.0 → v0.13.x），应用内「检查更新」不受影响。
- **stash 处置（2026-11-30 定稿，已处置）**：`stash@{0}` 的 `askFolder` 切片已被 `19778ba` 正式实现取代（已核验：当前 `desktop/ai.cjs` 无 `askFolder` 导出）。处置：先打非发布备份 tag `backup/stash-h0-askfolder`（不带 `v` 前缀，不触发 release.yml），再 `git stash drop`。`git stash list` 已为空。

**阶段归属**：发布治理（v0.13.x 之后）。

### 条目 24：AI Office / Agent 范围决策（P0，决策）

**来源**：`AGENTS.md` 非目标列有「完整 Agent 平台/多 Agent 协作（暂缓）」；双视图架构已提出 Agent Task、Workspace 实体等一级对象，AI Office 规划也已确认 H0 范围，两者需要一次对齐。

**目标**：三选一并写入 `AGENTS.md`（单一事实来源）：① 维持非目标，双视图只做文档内 AI 辅助；② 修订为「单 Agent、本地工作区、人逐条确认」，仍排除多 Agent 与自动执行；③ 按平台拆分（桌面先做，Web/Android 不做）。

**验收**：结论只落 `AGENTS.md` 一处；条目 17/21/22 的范围按结论收敛并在本节同步；若修订非目标，需维护者本人确认。

**风险**：结论不清会让视图层反复改范围，是最贵的返工来源；修订 `AGENTS.md` 需记录理由与生效版本。

**决策（2026-11-30，维护者拍板：选项 ②）**：修订为「单 Agent、本地工作区、人逐条确认」。`AGENTS.md` 非目标已改：Agent Task 作为一级对象（用户发起、可中断、可回滚、持久化可恢复），任务状态与成果存本地（只存描述/文档路径/状态/成果路径，不存文档正文）；明确排除多 Agent 协作、任务间自动编排、后台常驻/定时自动执行、云端任务队列、Agent 直接写盘或跳过人确认。生效版本：v0.14+（条目 17 落地时）。

条目 17/21/22 范围按此收敛：17 双视图落地含 Agent Task 视图；21 多文档状态隔离照旧；22 会话持久化改为「任务持久化」——会话即任务，存 `tasks.json` 式独立文件，不写入 Markdown、不与 `ai-provider.json` 混存。

**阶段归属**：条目 17 的前置决策，可与条目 15/16 并行。

### 条目 25：悬浮态面板遮挡正文与工具栏右端（P2，2026-12-06 实施）

**来源**：条目 20 测量（`docs/measurements/2026-12-05-dock-threshold.md`）。

**问题**：悬浮态（过了抽屉阈值、但停靠后文档栏不够宽）下面板从顶栏下方 74px 起、浮在编辑区上方，实测两处遮挡：

- **遮正文**：侧栏展开时遮住 310px（900–1024 宽）到 261px（1180 宽），占文档栏 33%–49%；正文每行右端与长标题被直接切断，被遮部分在面板打开期间读不到（截图 `1024-natural-floating.png`）。
- **遮工具栏右端**：恒为 340px，「沉浸写作 / 查找 / 源文 / ⋯」在悬浮态不可点，「⋯」里的「AI 面板」「严格沉浸」「导出」等入口随之不可达，只能从面板头部关闭。

**目标**：悬浮态下工具栏末端控件可点；正文被遮宽度有明确上限并进契约套件的几何断言。候选方案（需维护者拍板）：

- ① 面板顶边下移到工具栏下方——只解决「⋯」不可达，不解决正文遮挡；工具栏高度随分档与折行变化（57 / 68 / 折行），写死数值会在窄屏回退。
- ② 收窄悬浮档，文档栏不够宽时直接退抽屉——与条目 20 原文「门槛以下退回抽屉 + 提示」一致；代价是 900–1180 档从「能看见左半边正文」退成「正文全遮」（899 宽实测遮 633/633），属体验回退。
- ③ 悬浮态改为可折叠窄条，展开时才遮正文——需评估面板内容（任务轨迹、提案卡）在窄条下是否还成立。

**决策（2026-12-06，维护者授权按建议执行：方案 ①，口径收紧为「正文滚动区顶边」）**：面板顶边取 `.paper-scroll` 的实测顶边，写入 CSS 变量 `--agent-float-top`，`styles.css` 只读变量（回落 74px）。选它的理由：「⋯」不可达是功能缺陷而非观感问题；而只下移到「工具栏下方」仍会盖住查找条与帮助条——两者同样在右侧、关闭按钮在右端。② 维护者已否决（体验回退）；③ 改的是交互模型，属新功能，不塞进缺陷修复。

**实施**：`web/agent-panel-state.js` 新增 `floatTop()`（读 `.paper-scroll` 的 `getBoundingClientRect().top`，宽高为 0 时回落 74）与 `syncAgentFloatTop()`（写 `--agent-float-top`）；`syncAgentDock()` 的 `apply()` 一并同步，并新增一个 `ResizeObserver` 盯 `.paper-scroll`——正文区是 `flex:1`，工具栏分档换行、查找条与帮助条开关都会让它变矮，一次覆盖全部成因，且 ResizeObserver 按帧合批，不会逐帧强制同步布局。`web/styles.css` 悬浮态规则改为 `top:var(--agent-float-top,74px)`，不再写数值。

**基线与改后实测（1100 悬浮、侧栏 206、视口高 900）**：改前面板 74–900、工具栏 74–142、查找条 142–243、帮助条 142–381，「⋯」与查找条关闭按钮的 `elementFromPoint` 命中测试均为 false（Playwright 真实点击被面板拦截）；改后面板顶边分别落在 142 / 243 / 381，与正文顶边一致，两处命中测试均为 true，`pageErrors` 为空；docked（1440）面板仍为 0–900。

**验收**：`dual_view_test` 增悬浮态几何用例（工具栏末端可点、被遮宽度上限）；窄屏与触屏不回退。→ 已加 V6：面板顶边等于 `.paper-scroll` 顶边且不低于工具栏 / 查找条 / 帮助条底边、「⋯」与查找条关闭按钮命中测试为 true、面板头三态控件仍可见、docked 面板仍占满整高。被遮宽度上限未纳入断言——方案 ① 本就不解决正文遮挡（见「未做」）。

**依赖**：条目 20（已实施，2026-12-05）。

**风险**：面板顶边与工具栏高度耦合；方案 ② 是体验回退，方案 ③ 改动面最大。→ 耦合已按「运行时实测 + CSS 只读变量」消除。**未做**：悬浮态仍遮正文右侧（侧栏展开 900–1180 时占文档栏 33%–49%），这是「停靠后文档栏不够宽」的固有代价；要解决只能走方案 ③，需先评估任务轨迹与提案卡在窄条下是否成立。

**阶段归属**：v0.14 视图层。

### 条目 26：双形态 · 任务控制台只读视图（阶段 1 切片 1）（P1，2026-12-06 实施）

**来源**：`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md`（设计稿）、`docs/design/2026-12-05-two-modes-frontend-design.html`（线框与组件树）；计划 `docs/superpowers/plans/2026-12-06-two-modes-stage1-slice1.md`。

**背景**：设计稿把「形态」定义在一级对象上（IDE 以文件为主、控制台以任务为主），此前实现为零。阶段 1 的数据源已就绪——条目 22 的任务持久化、17C 的任务运行时与事件流、17B 的提案仓库——所以先做只读视图验证「以任务为主界面」有没有人用，不等阶段 0（上下文服务增强）。

**决策（2026-12-06）**：

- 形态壳 `body[data-mode]` 与 `data-agent`（面板位置）、`data-dock`（停靠形态）三者正交；**缺省即 ide 且不写 `data-mode="ide"`**，既有 CSS 与契约用例零回归面（默认值落成属性会让「没切过形态」与「显式切回 ide」在 DOM 上不可区分）。
- 切片范围：形态壳 + 工具栏入口 + 平铺列表 + 详情（目标 / 范围 / 步骤轨迹 / 结论 / 成果）+ 运行中实时轨迹 + 点成果定位 + 非桌面端空态。
- **成果口径如实**：提案仓库按 `docKey` 分桶且不持久化，切文档即整桶清空，因此 `proposalCount > 0` 但桶里没有提案时显示「已随文档关闭清除，重新运行任务可再生成」，不给点了没反应的定位按钮。
- 定位只走 `folderOpen`（主进程 `resolveSafeInFolder` 强制文件位于已导入文件夹内 + `noFollow`）；只有 `documentPath` 没有 `folderPath` 的任务不给一键打开。
- 控制台占满主区：`.paper-scroll`、`.sidebar`、`#proposal-layer` 隐藏，不移动节点、不新建编辑器实例（文档侧页复用同一编辑器留给后续切片）；源文 / 查找 / 沉浸写作三个文档态控件隐藏，格式工具 `pointer-events:none` 但仍占位（避免 `fitToolbar` 读到 0 宽度误判档位）。
- 不触红线区（不新增桥接动作、不改 `tasks.json` schema、不改 AI 边界、不改停靠判定常量），按 2026-12-06 的流程调整不做对抗性复审，只跑机器门 + 维护者抽查。

**实施**：

- `web/agent-panel-state.js`：`VIEW_MODES`、`getViewMode / rememberedViewMode / setViewMode / toggleViewMode / restoreViewMode`；`setViewMode` 写或删 `data-mode`、记忆 `sessionStorage`、并调 `syncAgentDock()`（控制台隐藏侧栏会改停靠判定的输入，写入点仍只有一处）。
- `web/index.html`：工具栏末端加 `#mode-switch`（默认 `hidden`，桌面端由 app.js 显示）；`.main` 内加 `#console-shell`（`#console-rail` + `#console-detail`）。
- `web/styles.css`：形态段（console 下让位与控件隐藏）+ 控制台列表 / 详情样式。
- `web/ai.js`：步骤行口径抽成 `taskStepItems()`（面板历史与控制台共用，避免两份口径漂移）；控制台渲染（列表 / 详情 / 成果三分支）；实时轨迹与面板共用同一个 `onTaskEvent` 事件源、按 `taskId + aiContextVersion` 双重校验，**终态不立刻重绘**——历史尚未刷新时任务仍是 running，立刻重绘会把刚清掉的轨迹重建为空，用户看到「跑完了但轨迹消失」；点成果定位 = 切回 ide + `focusProposal(id)`；打开文档走 `window.inkstoneRunDesktop('folderOpen', …)`。
- `web/app.js`：形态恢复先于 `syncAgentDock()`；桌面端显示形态控件；`inkleaf:view-mode` 事件对齐 `aria-pressed`；暴露 `window.inkstoneRunDesktop`（只暴露 `runDesktop` 一个入口，动作与参数仍由主进程白名单与 `resolveSafeInFolder` 复核，渲染层不新增写通道）。

**验收**：`tests/web/console_mode_test.py` C1–C8——形态壳与记忆、布局与列表、详情、运行中实时轨迹、成果可定位、成果如实四分支（已清除 / 成果在别的文档 / 无 `folderPath` 不给打开 / 无建议）、形态往返几何复原、非桌面端空态。

**机器门**：`npm run check` 通过；`npm test` 285/285；`tests/web` 25 个套件全部通过（`dual_view` 13 条含 V6 未受影响）；`npm run test:desktop` 45/45。变异测试（`test-results/mutation_check.py`，不入库）5 项全部被抓：形态不记忆、控制台不隐藏文档区、已清除分支给假定位按钮、摘掉控制台事件处理、定位不切回 IDE。

**未做**：可伸缩文档侧页（240–560px / 双击收起 / 宽度记忆）；控制台内发起与中断任务（scope 与当前文档的耦合）；「交给 Agent 处理」升级入口；阶段 0 上下文服务增强（另做评估）；`left` 态「仅 Agent」文案（设计稿第十节第 6 项）。

**切片 2（2026-12-06，列表按 `folderPath` 分组 + 折叠记忆）**：设计稿第 6.1 节，`tasks.json` 已有 `folderPath`，**不需要 schema 迁移**。

- 组键取 `folderPath`，为空归「未归档」；组名取文件夹 basename。
- 组顺序三条规则：**有运行中任务的组置顶**（用户要知道现在在跑什么）→ 同层按组内最近活动（`createdAt` 最大值）倒序 → **「未归档」固定最后**。未归档不是一个文件夹，跟着活动时间上下浮动会让人找不到自己的归档任务；设计稿线框也把它放在最后，这里按线框取。
- 状态不参与分组，只做组内计数（`N · 运行中 M`）——两种维度混用会让顺序不可预测（设计稿第 6.1 节）。
- 组内按 `createdAt` 倒序；组头已写明归属，组内不再重复显示文件夹名（无归属的任务才回落文档名）。
- 折叠状态只记**折叠**的组（`sessionStorage` 键 `inkstone.consoleCollapsedGroups`，上限 200），新导入的文件夹默认展开，不会因为「从没点过」而藏起来。
- `web/agent-panel-state.js` 的私有 `read` / `write` 改为导出的 `readSession` / `writeSession`，`ai.js` 复用——sessionStorage 的包装只保留一份（与「同一状态的写入点唯一」一致）。
- 契约 C9：组顺序（运行中组最旧仍置顶、未归档组最新仍垫底）、组内计数、点击折叠后组内任务不渲染、切走再切回仍折叠、`reload` 后仍折叠、再点展开恢复。

**变异测试（`test-results/mutation_check_slice2.py`，不入库）**：首轮 M6（去掉「未归档置底」）与 M7（去掉「运行中置顶」）**未被抓住**——原数据里 docs 组恰好既运行中又最新，两条规则去掉任何一条排序结果都不变。补了排序专项数据（运行中组最旧、未归档组最新）后 4/4 全部被抓。这正说明断言必须先能证伪。

**切片 2 门禁**：`npm run check` 通过；`npm test` 285/285；`tests/web` 25/25（`console_mode_test` 9 条）。

**切片 3（2026-12-06，可伸缩文档侧页）**：设计稿第 6.2 节、线框第 599–626 行。计划见 `docs/superpowers/plans/2026-12-06-two-modes-stage1-slice3.md`。

- **复用同一个 `#paper-scroll`**，不新建编辑器实例。两侧各包一层 `display:contents` 的盒子（`.work-row` / `.doc-drawer`），IDE 形态下穿透到真实盒子，既有布局与全部既有规则一字不改；console 形态下 `.work-row` 变成一行（任务壳 + 侧页），`.main` 仍是 column。
- 宽度取「240–560px」与「视口 28%–55%」的**交集**（1440 宽下是 403–560），窄视口 `max < min` 时退回 `min`。
- 收起态 28px 窄条，竖排文档名 + 展开按钮；`data-dock="drawer"` 与用户手动收起共用同一组 CSS。
- **抽屉态不写记忆**：它是派生状态，写进去会让「窗口拉窄一次」变成「回到宽屏也收着」。
- 拖拽只改 `--doc-drawer-w`；拖拽中给 `body` 加 `doc-drawer-resizing`，app.js 的 `ResizeObserver` 见到就跳过提案标记重算（每帧 `getBoundingClientRect` 会把拖拽拖成幻灯片），收手后由 `inkleaf:doc-drawer-resized` 补一次。
- 点成果：侧页可见 → `scrollIntoView` + 高亮正文标记，**不切形态**（切走等于惩罚用户点了它）；侧页收起或抽屉态 → 回到 IDE 定位提案卡。控制台下点正文标记也不再弹 AI 面板——面板是浮层，会盖住整个控制台。
- **布局踩坑**：第一版直接把 `.doc-drawer` 当 `.main` 的子项，`.main` 是 column 布局，侧页掉到了任务控制台下面。加 `.work-row` 那一层才是对的。另外只给两个元素写 `order` 会让同为 `order:0` 的 `footer` 掉到工具栏后面——这也是第一版想用 `footer{order:3}` 打补丁的原因，改成 `.work-row` 后这个补丁一起删了。

**切片 3 变异测试（`test-results/mutation_check_slice3.py`，不入库）**：首轮 M10（宽度不 clamp）**未被抓住**——原 C11 只拖 70px，两端都没越界，prove 不了 clamp 存在。补「拖到越上界 → 560、越下界 → 403」后 6/6 全红。这是第二次由变异测试救回的断言空转（切片 2 的 M6/M7 是第一次）。

**切片 3 门禁**：`npm run check` 通过；`npm test` 285/285；`tests/web` 25/25（`console_mode_test` 13 条）；`test:desktop` 45/45。

### 条目 27：双形态 · 阶段 L2 行内建议卡（P1，2026-12-06 实施）

**来源**：spec 第 2.1 / 2.2 节（三层交互与三条调研修正）、设计稿第 855–922 行；计划 `docs/superpowers/plans/2026-12-06-stage-l2-inline-suggestion.md`。

**背景**：L1 浮条负责「快」、L3 面板负责「多与久」，中间缺一层原地预览——点了「改写」，结果直接落进右侧面板，视线被强制拽走，文档区只剩一块高亮，这是「点改写就别扭」的根因。L2 补的就是这一层：不改形态、不改停靠，只在选区旁边给一张能当场决断的卡。

**决策（2026-12-06）**：

- **候选集用「追加式」，不是「一次三条」**。主进程 `ai.selection` 一次只返回一条 proposal；要一次给三条只有「改协议让模型吐数组」或「并发三次」两条路，两条都不划算。改为首次 1 条（`1/1` 时不显示切换器）、「换一版」追加为新候选、`‹ 2/3 ›` 回看、最多留 3 条——设计稿的真实价值是「重抽不丢上一版」，这样成本仍是 1 次调用就拿到了。
- **候选不落库，采纳那一刻才成提案**。`inlineState.items` 只在内存，L2 期间正文没有 `data-proposal` 标记（那是仓库快照画的）——这是**有意**的：为了转场高亮先把候选塞进仓库，spec「L2 是瞬时浮层」那条约束第一步就破了。
- **视图与动作分离**：新文件 `web/inline-suggestion.js` 只管 DOM、定位、键盘与关闭，动作全部由 `ai.js` 注入回调。理由是定位算法要能被单独走查（三种落位 + 夹取 + 重排都在一个纯几何函数里）。
- **三种落位**：右侧页边距 → 选区下方 → 选区上方，`position:fixed` 用视口坐标（锚点是 `range.getBoundingClientRect()`）。不做「正上方」首选——那是 Grammarly 被投诉最多的位置（spec 2.2 第 3 条）。
- **Esc 用 capture 阶段**抢在 app.js 的 document keydown 之前并 `stopPropagation`：卡片开着时只关卡片，不连带退出沉浸态。
- **升级入口**：卡片底部「在面板中查看」走既有 `addProposal` + `focusProposal`，与面板自己的「接受」完全同一条写入路径；后端返回的 `proposal.id` 沿用，不另造 id。
- **顺手修掉 L1 的两个既有缺陷**：浮条是 `position:fixed` 却传了 `rect.bottom + window.scrollY`（编辑器内部滚动不改 `window.scrollY`，短文档上恰好一直是对的）；选区在容器底部时浮条整条落到视口外、按钮点不到。改为传视口坐标并两端夹取。
- **切文档即失效**：候选绑定的是旧文档的选区偏移，`resetAIContext` 里连同 `hideSelectionToolbar()` 一起 `dismissInline()`；另外用户在正文里重新选了**不同文字**时也关掉旧卡——否则它正好盖住新浮条，点不动。只比文本不比偏移：点卡片按钮会让选区塌缩成空，不会误判。

**实施**：

- `web/inline-suggestion.js`（新）：`createInlineSuggestion({scroller,onPrev,onNext,onAccept,onIgnore,onRegenerate,onOpenPanel})` → `{show,update,hide,isOpen,reposition,view}`；`data-place` 三态；`requestAnimationFrame` 合批重排；capture Esc；外部 pointerdown 关闭；滚动跟随；`is-readonly` 只读样式分支。
- `web/ai.js`：`runAISelection` 不再 `toggleAIPanel(true)`；只读动作走气泡；`inlineState / inlineCard / lastSelectionRect`；`inlineAnchor / ensureInlineCard / renderInline / stepInline / dismissInline / acceptInline / regenerateInline / openInlineInPanel / inlineProposalId`；`showSelectionToolbar` 坐标系修正与夹取。
- `web/styles.css`：`.inline-suggestion` 全套（头部 / 候选切换器 / 原文 / 建议 / 动作行 / 只读 / ≤640 通栏）。
- `package.json`：`check` 覆盖新文件；`tests/web/proposals_test.py` 的 V5 / V8 与 `tests/desktop-e2e.cjs` 的 R1 按新入口迁移（改写后经「在面板中查看」入库，核心断言不变）。

**验收**：`tests/web/inline_suggestion_test.py` I1–I7——I1 改写留在原地（面板不开、四个动作齐全、候选阶段 `markers==0`）、I2 换一版追加 + 回看 + 上限 3、I3 采纳写入正文 + 无残留卡 + Ctrl+Z 可回退、I4 忽略不改正文无残留、I5 在面板中查看后面板 1 卡 + 正文 1 标记 + 落在审阅页签、I6a 1100 视口长段落落到下方、I6b 短视口滚到底落到上方 + resize 重落位 + 点外部关闭、I7 只读动作出气泡不落库。

**机器门**：`npm run check` 通过；`npm test` 285/285；`tests/web` 26 个套件全部通过（`proposals` 4 条、`console_mode` 13 条、`dual_view` 13 条）；`npm run test:desktop` 45/45（R1 真实 Provider 改走新入口后仍通过）。

**变异测试（`test-results/mutation_check_l2.py`，不入库）**：5 项全部被抓——改写后仍强制开面板、候选上限放到 5、采纳不写正文、只读动作也进候选分支、落位去掉「上方」退化。

**未做**：候选跨会话保留（L2 本就是瞬时层，历史在 L3）；同一次操作的三条并行生成（要改协议或并发，见上）；行内卡在控制台形态下的行为（控制台没有正文选区入口）；只读气泡的复制按钮。

---

## v0.15 完成度复核（2026-12-08，集成分支 HEAD f7a53c1）

复核口径：判「已实现」须有契约套件用例 / 单测 / 代码路径 + 本轮实跑记录；「部分实现」标注缺口；「范围外」引用宪章「范围外」节。本机门禁：`npm run check` 通过；`npm test` 299 例（298 通过 / 1 跳过 / 0 失败）；桌面 e2e `xvfb-run -a npm run test:desktop` ALL PASS 46（R1/R2/R3 无 `.env` 预期 SKIP）；复跑网页套件 kernel_visual 8、kernel_basics 6、task_layer 4、view_form 11、ai_loop 10、dual_view 13、proposals 4、task_runtime 11、task_history 7、immersive_api 7、compact_toolbar 12、multi_doc_state 11、console_mode 13、inline_suggestion 9、issue52_contract 11 全绿。

| 条目 | 结论 | 证据（套件 / 代码路径） | 缺口 |
| --- | --- | --- | --- |
| 15 | 已实现 | `web/app.js` blockMarker/blockPrefix/stripBlockMark/withMarkers；`tests/web/issue52_contract_test.py` 11 例 | 无新增缺口 |
| 16 | 已实现 | `web/app.js:1307 stripBlockMark`、`:1364` beforeinput 块首退格分支；issue52_contract C2/C4/C9 | 行内标记不在本条目范围 |
| 17 | 已实现（17A 面板模型 / 17B 提案同源 / 17C 任务运行时 / 17D L2 行内建议） | 17A `agent-panel-state.js` + dual_view V1–V5b；17B `proposals.js` + proposals_test V5/V6/V7/V8；17C `harness.mjs` signal/onStepStart + task_runtime_test V9-1…V9-11；17D `inline-suggestion.js` + inline_suggestion_test I1–I7 | `@` chip 浮层选择器未做（仅 `parseMentions` 数据层）；同一次操作三条并行生成未做（现为追加式候选） |
| 18 | 已实现 | `web/app.js` `immersive()`、`window.inkstoneView`；immersive_api_test E1–E7 | 原型壳 `!important` 覆写复核随条目 17 落地时一并验收（历史记录留档） |
| 19 | 已实现 | `web/app.js` fitToolbar/formatTier/ResizeObserver；compact_toolbar_test C1–C13、toolbar_menu_test | 无新增缺口 |
| 20 | 已实现 | `agent-panel-state.js` DOCK_MIN_MAIN=598、panelWidth/sidebarWidth 实测；dual_view V2c/V2d/V2e | 悬浮档正文遮挡不在本条（见 25） |
| 21 | 已实现 | `web/app.js` documentStates/leaveDocState/restoreDocState；multi_doc_state_test M1–M11 | Android 真机与真实 IME 未走查；`inkstoneView.applyPatch` 与多文档状态组合无契约用例（历史记录留档） |
| 22 | 已实现 | `desktop/ai/task-store.cjs`；task-store.test.cjs；task_history_test H1–H7；桌面 e2e R3（.env 缺键 SKIP） | 文档改名/移动后 `documentPath` 悬挂只标路径不重定位；列表随接口返回全量 steps，200 条满载内存成本可观 |
| 23 | 已实现（历史治理项，结论留档） | git tag 含 v0.13.3；package.json 0.14.0；路线图记 v0.4–v0.8 / v0.11 不补、stash 已处置 | 本轮 v0.15 发版（合并 / 打 tag / Release）属宪章范围外 |
| 24 | 已实现 | `AGENTS.md:89` 选项②「单 Agent、本地工作区、人逐条确认」；`:91` 形态切换不构成多 Agent 依据 | 无 |
| 25 | 部分实现 | 方案①落地：`agent-panel-state.js` floatTop/syncAgentFloatTop + ResizeObserver；styles.css `--agent-float-top`；dual_view V6 | 悬浮态正文右侧遮挡未解决（900–1180 仍遮文档栏 33%–49%，路线图 25「未做」已记）；彻底解决需方案③窄条完整形态评估 |
| 26 | 已实现（切片 1/2/3）；T 包补齐控制台中断 / 新建与升级入口 | `agent-panel-state.js` VIEW_MODES；`index.html` console-shell/console-rail；`web/ai.js` 控制台渲染；console_mode_test C1–C13、view_form C1–C3；控制台中断/新建 `web/ai.js` consoleCancelTask/newTaskFromConsole；升级入口 escalateToTask；task_layer_test L1–L3 | `left` 态「仅 Agent」文案未做；阶段 0 上下文服务增强另做评估 |
| 27（功能 8） | 已实现 | `desktop/main.cjs` `ai:generate`；`desktop/ai.cjs` `generateDocument`；`web/drafts.js`；`web/ai.js` 生成草稿审阅卡；`tests/web/gen_organize_test.py` G1–G4；记录 `docs/superpowers/plans/2026-12-08-gen-organize.md` | 生成草稿不携带多轮对话历史（单轮入口）；跨文档自动合并未做 |
| 28（功能 9） | 已实现 | `desktop/main.cjs` `ai:organize`；`desktop/ai.cjs` `organizeDocument`；`web/ai.js` 整理页签；`tests/web/gen_organize_test.py` O1–O2；记录 `docs/superpowers/plans/2026-12-08-gen-organize.md` | `outline` 章节补全以提案条目形式入库，逐条确认后才写入正文 |

> 功能 8（AI 生成新文档）、功能 9（AI 整理与结构化）已随 v0.15 合并落地，证据见上表 27 / 28 行与 `tests/web/gen_organize_test.py`、`web/drafts.js`、`desktop/main.cjs` 的 `ai:generate` / `ai:organize` 通道、`docs/superpowers/plans/2026-12-08-gen-organize.md`。

---

## 基础功能（原路线图保留项）

以下功能不因 AI 路线而推翻，按用户反馈继续推进：

| 功能 | 优先级 | 说明 |
|---|---|---|
| 代码块复制按钮 | P0 | 基础体验，低工作量 |
| 最近文件列表 | P0 | 基础体验（已移至 v0.12） |
| 设置面板（字体/字号/主题） | P1 | 基础个性化 |
| 阅读模式 | P1 | 阅读体验 |
| 拼写检查 | P1 | 基础体验 |
| Ctrl+P 快速切换 | P1 | 编辑效率 |
| 全文搜索 | P0/P1 | **提升优先级**，AI 基础设施（已移至 v0.12） |
| 图片目录配置 | P2 | 视图片使用频率 |
| DOCX 导出 | P2 | 实用需求（已移至 v0.14+） |
| 长图导出 | P3 | 分享场景，延后 |
| 一键发布 | P3 | 暂缓 |
| EPUB 导出 | P3 | 特定写作场景，延后（已移至 v0.14+） |
| Mermaid 图表 | P3 | 有目标用户再做 |
| Chart 图表 | P3 | 专业场景，延后 |
| 任务汇总 | P3 | 可以交给 AI 试验 |
| 深色定时 | P3 | 个性化，延后 |
| 双向链接 | P3 | 延后，验证需求 |
| 标签系统 | P3 | 延后 |
| 多标签 | P3 | 视用户工作流决定 |
| 插件系统 | P4 | 暂缓，先验证 MCP |

---

## AI 架构设计

**核心原则**：不要让 AI 逻辑直接散落在 `web/app.js` 和 `desktop/main.cjs` 里面。建立独立的 AI 能力层。

```
┌─────────────────────────────────────────────────────┐
│  AI Interaction Layer                                │
│  选区操作 · 文档问答 · 任务面板                        │
│  web/ai/  (UI 组件、diff 渲染、对话面板)               │
├─────────────────────────────────────────────────────┤
│  AI Service Layer                                    │
│  ┌─────────────┐ ┌──────────────┐ ┌──────────────┐  │
│  │Provider     │ │Context       │ │Action        │  │
│  │Adapter      │ │Builder       │ │Registry      │  │
│  │(OpenAI-     │ │(上下文范围   │ │(动作注册与   │  │
│  │ compatible) │ │ 控制与告知)  │ │ 权限检查)    │  │
│  └─────────────┘ └──────────────┘ └──────────────┘  │
│  desktop/ai.cjs                                      │
├─────────────────────────────────────────────────────┤
│  Document Operation Layer                            │
│  读取 · 搜索 · 生成修改提案 · 写入 · 撤销              │
│  统一操作接口，支持局部接受/拒绝/回滚                  │
├─────────────────────────────────────────────────────┤
│  Existing Markdown Infrastructure                    │
│  文件系统 · 编辑器状态 · Renderer · IPC               │
└─────────────────────────────────────────────────────┘
```

### 四个关键组件

**1. Provider Adapter**
- 不能把产品绑定到某一家模型服务商
- 至少预留 OpenAI-compatible 接口
- 之后再考虑本地模型（Ollama / llama.cpp）
- API Key 存入系统安全存储（Windows Credential Manager / macOS Keychain），**不写入 `session.json` 或同步的 Markdown 文件**

**2. Context Builder**
- 负责确定 AI 到底能够看到什么
- 上下文范围按顺序扩展：
  1. 当前选区
  2. 当前文档
  3. 用户指定的多个文档
  4. 用户授权的文件夹
- **每次向远程模型发送内容时，让用户知道本次发送的上下文范围**
- 不能因为用户打开了某个文件夹，就默认上传里面所有文档

**3. Document Operation Layer**
- AI 的修改必须经过统一的操作接口
- 不要让模型每次生成整份 Markdown 再覆盖原文件
- 优先产生有明确定位的修改提案
- 支持局部接受、拒绝和回滚
- 权限分离：文件读取、修改、新建、删除是不同权限；**首期不开放删除**

**4. Action Registry**
- 选区动作（改写/精简/扩写/解释/检查逻辑）注册为结构化动作
- 每个动作有明确的输入/输出 schema
- 支持动作级权限检查

### 安全边界

| 风险 | 对策 |
|---|---|
| API Key 泄露 | 存入系统安全存储，不明文写文件；提供密钥管理 UI |
| 文档内容意外上传 | 每次发送前明确告知上下文范围；提供「仅本地模式」开关 |
| AI 误改文档 | 修改提案制，用户逐条确认；修改前自动快照，支持回滚 |
| 上下文注入攻击 | 文档内容作为数据而非指令发送给模型；系统 prompt 与用户内容分离 |
| 第三方 Provider 不可信 | Provider Adapter 可插拔；支持本地模型；发送前可审查 payload |
| 删除权限滥用 | 首期不开放删除；后续开放需二次确认 + 回收站机制 |

---

## 明确不做（非目标）

- **云同步**：与产品「本地优先」立场冲突；用户可自行用 Git/坚果云等工具同步。
- **自动升级**：当前手动检查更新已足够。
- **图床集成**：默认不集成；如有需求可通过 MCP 或插件实现。
- **完整 WYSIWYG 表格编辑**：~~当前「点击编辑原文」模式已足够。~~ **已推翻（2026-12-22 维护者决策）**：目标升级为真正的所见即所得，按 `docs/superpowers/specs/2026-12-22-wysiwyg-kernel-migration-design.md` 与 `docs/superpowers/plans/2026-12-22-wysiwyg-migration-plan.md` 渐进迁移；当前「点击编辑原文」双态正是要修复的对象。
- **移动端（Android）多标签**：屏幕空间有限，优先级极低。
- **完整 Agent 平台**：首期不做多 Agent 协作、自动化工作流、全局知识库、复杂 RAG、自动发布。
- **插件系统**：暂缓，先通过 MCP 验证外部需求。

> 本节与 `AGENTS.md`「明确不做」重复时以 `AGENTS.md` 为准；Agent 范围的相关决策见文末「条目 24」。

---

## 需要验证的核心问题

墨页未来真正要解决的，究竟是「如何让用户更方便地编辑 Markdown」，还是「如何让用户更轻松地把脑海中的想法、零散的材料和复杂的信息，转化成一份高质量的文档」？

本路线图的假设是后者。**Markdown 只是载体，编辑器只是入口，用户真正需要的是完成思考与表达。**

验证方式：
1. 用自己的真实文档进行一周 AI 辅助写作实验
2. 观察接受率、撤销率、复用率
3. 确认用户是否愿意把原本需要自己完成的工作交给墨页
4. 确认用户是否认可最终结果

如果验证失败（用户不用、不认可），则回退到基础功能补齐路线。
