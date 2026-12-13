# AI 编辑闭环设计：批量候选、权限模式、分析诚实性与引用跳转

日期：2026-12-08
状态：实施稿（对应计划 `2026-12-08-ai-edit-loop.md`）
前序：路线图 `2026-11-10-ink-leaf-extension-roadmap.md`（功能 1 / 2 / 3，条目 17A–17D、条目 24）、`2026-12-05-dual-view-17d-inline-suggestion.md`（L2 T1–T7）、`2026-12-05-two-modes-ide-console.md` §2.1–2.2、`2026-12-08-v0.15-charter.md`
红线事实来源：`AGENTS.md`（本地优先且发送前告知范围；人保留最终控制权，默认提案制；任何自动应用必须可撤销、默认关闭、显式开启；AI 不绕过编辑器流水线写盘；渲染层安全；受限桥接）

## 一、这份设计要解决什么

17D 把行内候选先按「重生成历史」落地，路线图明确「一次多候选项另立桌面端条目」。本轮把这条补上，同时把 17B 在 `proposals.js` 预留的 `APPLY_MODE` 枚举做实为权限模式，并修掉评审里「控件在说谎」的分析 tab 问题，补齐功能 2 / 功能 3 的验收契约。

边界（与 charter 一致）：不做多文档检索、不生成新文档、不做整理结构化、不做任务运行时与持久化、不做 Agent 面板三态 / 停靠 / 窄窗契约；不新增任何桥接通道。

## 二、现状事实（决定设计的约束）

| 事实 | 位置 |
| --- | --- |
| 行内候选 `inlineState.items` 原先靠 `regenerateInline()` 逐次追加历史，一次动作只取 1 条远程结果 | `web/ai.js`（runAISelection / regenerateInline） |
| `APPLY_MODE = 'manual'` 只是预留常量，`auto` 未实现；提案仓库纯数据、不碰 DOM | `web/proposals.js` |
| 写入正文的唯一流水线：`planEdits` → `proposals.applyEditsToText` → `window.inkstoneReplaceRanges`（多条合成一次 `apply`，一个撤销项）；单条走 `inkstoneReplaceRange` | `web/app.js:853`、`web/ai.js` |
| 既有桥接只有 `ai:selection` / `ai:document` / `ai:review` / `ai:analyze` / `ai:summarize`；不得在 `preload.cjs` / `main.cjs` 新增通道 | `desktop/preload.cjs` |
| 分析结果有快照 / 模式 / 过期标记三件套；桌面 e2e 已覆盖「文档修改后标记过期并支持重新分析」 | `web/ai.js`、`tests/desktop-e2e.cjs` |
| 问答回答纯文本转义渲染，「引用：」前缀不可点；历史经 `aiConversation` 随 `document(question, document, history)` 上送 | `web/ai.js` |

## 三、设计决策

### 3.1 一次多候选（L2 候选集）

- **不新增桥接**：批量 = 前端对既有 `ai:selection` 发起 N 次相同请求，`Promise.allSettled` 聚合为候选列表。N 取 `INLINE_BATCH_SIZE = 3`（`web/inline-suggestion.js:12`），候选总数仍受 `INLINE_MAX_CANDIDATES = 3` 截断。
- **请求次数如实告知**：发起请求前先把卡片摆成「生成中」骨架态，卡片告知行写明「所选文字 N 字（不发送整篇文档）；并发 N 次请求生成 N 个候选，候选不会写入文档」。只读动作（解释 / 检查逻辑）与「换一版」仍是单次请求。
- **失败如实**：`allSettled` 逐条判定 fulfilled 且 `ok`；成功几条就展示几条，通知行写明 `失败数/总数 次请求未返回有效建议`；全部失败才报错关卡。不拿重复候选补位。
- **候选仍是瞬时状态**：只有被采纳的一条进 `proposals.js`，复用 17B 的覆盖层定位与 `planEdits`，不向 contenteditable 插 DOM。
- **「换一版」保留**：单次请求结果追加到候选尾部，仍受上限截断；切换器在当前候选集之间移动。
- **动作白名单不变**：批量只作用于改写类；只读回答不落库、无切换器。

### 3.2 权限模式（manual / auto）

- 枚举与校验落在纯数据层 `web/proposals.js`：`APPLY_MODES = ['manual', 'auto']`、`DEFAULT_APPLY_MODE = 'manual'`、`isValidApplyMode(value)`。
- **默认 manual**；**auto 默认关闭**，只能由用户在面板里点开关显式开启——不在配置文件里偷开、不在首次使用时开。
- 持久化用 `localStorage`（键 `inkstone.applyMode`）；不写 `session.json`、不新增桥接。隐私模式禁用存储时回落 manual 且不记忆。
- **auto 不绕过流水线**：auto 只表示「提案生成后立即进入文档」。审阅提案入库后，先置 `selected`，再走与手动确认完全相同的 `planEdits → inkstoneReplaceRanges`；多条合成一次替换、一个撤销项，天然可撤销；写盘仍只经保存入口。定位失败按 `planEdits` 口径整体不动。
- 面板明示当前模式与关闭入口：标签行 + 开关按钮，`aria-pressed` 同步；关闭即回到逐条确认。
- **边界（本轮有意不做的部分，待维护者拍板）**：auto 不替用户在 L2 候选里选一条——候选是比较态，采纳仍由用户点；auto 只作用于审阅入库的提案。任务来源提案是否纳入 auto 由任务层代理定。
- 红线自检：实现中未出现不可撤销路径。若后续要给 auto 开「跳过流水线直接写 DOM / 写盘」的捷径，按红线三条件应停下来不做。

### 3.3 分析 tab 状态诚实性

- tab 切换只切 `.active` 类，内容容器与页签同源；契约锁住「切到分析页时分析页可见、其余页隐藏」。
- 空态：未分析时展示占位提示，不留空白；分析 / 摘要结果保留，切走再切回不丢。
- 过期如实：文档改动后 `markAIDocumentChanged` 比对快照，横幅与页签角标同时标过期；「重新分析」按上次模式重跑，成功后清除标记。
- 残缺结果防御：`renderAnalysis` 对 `outline` / `stats` 缺字段按空值渲染，不再解构抛错把整页带进 catch。
- 不删分析 tab（17A 决策：删 tab 另立条目）。

### 3.4 功能 2 / 功能 3 验收补齐

功能 2（当前文档问答）：
- 上下文范围 = 当前文档：`document(question, document, history)` 的 `document.text` 即编辑器正文，契约比对一致；不夹带文件夹。
- 多轮：`aiConversation` 带上一轮问答，第二轮请求的历史参数非空且含上一轮内容。
- 引用可点击：回答中以「引用：」开头的行渲染为按钮；`textContent` / `dataset` 赋值，不拼 `innerHTML`（渲染层安全）。点击先整句匹配、失败取前 16 字退化匹配；定位到所在块并 `scrollIntoView` 居中；找不到如实 toast。不新增编辑器桥接。

功能 3（安全修改审阅）：
- 四要素同卡：位置、原文、建议修改、理由。`position` 进入提案记录（缺省空串，200 字截断，记录冻结）。
- 逐条接受 / 拒绝：既有逐条路径保留；拒绝为终态，两处同源消失。
- 可撤销：无论 manual 还是 auto，写入都走替换流水线，复用既有 undo/redo；多条一次应用 = 一个撤销项，一次 Ctrl+Z 整体回退。
- 快照回退：撤销栈即修改前快照；契约锁住两条提案一次撤销整体回退。

### 3.5 上下文范围告知（三路径）

- 选区：卡片告知行（见 3.1）。
- 问答：`#ai-context-notice` 实时显示当前文档字数与整篇 / 检索口径。
- 审阅：`#ai-review-notice` 同口径计算并追加「AI 只提出修改建议，不会直接修改文档」；长文档审阅是截断开头发送，问答长文档是按需检索，两条措辞各自如实。

## 四、明确不做

- 功能 7 / 8 / 9、任务运行时 / 持久化、控制台内发起与中断、「交给 Agent 处理」升级入口、阶段 0 上下文服务增强、`@` chip。
- Agent 面板三态 / 停靠判定 / 760 窄窗契约 / 悬浮态遮挡 / 控制台形态。
- 多 Agent 协作、任务间自动编排、后台常驻 / 定时执行、云端任务队列、Agent 直接写盘。
- 不改 `desktop/preload.cjs` / `desktop/main.cjs`；不改 `web/agent-panel-state.js` 的断点常量。

## 五、契约落点

- 纯逻辑：`tests/proposals.test.cjs`（模式枚举校验、`position` 落库与冻结）。
- 网页契约：`tests/web/ai_loop_test.py`（批量候选与次数、部分失败、只读单次、默认 manual、auto 即应用且整体回退、关闭回逐条、分析诚实性、引用跳转与多轮、四要素）。
- 既有回归：`tests/web/inline_suggestion_test.py` 同步到批量新契约；`proposals_test.py` / `dual_view_test.py` / `task_runtime_test.py` / `task_history_test.py` / `console_mode_test.py` / `immersive_api_test.py` / `smoke_test.py` 保持绿。

## 六、待维护者拍板 / 登记项

1. 新增网页运行期模块：本轮未新增模块，复用 `web/proposals.js`、`web/inline-suggestion.js`、`web/ai.js`。
2. 新增测试套件：`tests/web/ai_loop_test.py`（结果文件 `test-results/web/ai-loop-results.json`）。
3. 样式缺口（`web/styles.css` 归集成代理统一登记）：`.ai-apply-mode` / `.ai-apply-mode-label` / `.ai-apply-mode-toggle`、`.ai-cite`、`.is-notice` 本轮只挂了类名与结构，未补视觉样式。
4. 引用定位能力缺口：当前只滚动到块，未恢复选区 / 高亮；要做到「选中原文片段」需要 `app.js` 暴露定位 / 选区恢复接口（本轮未改 `app.js`）。
5. auto 与 L2 候选、任务来源提案的边界见 3.2，待拍板是否扩展。
