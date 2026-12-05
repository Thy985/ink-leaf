# 条目 17D：三层交互与 L2 行内建议实施计划

日期：2026-12-05
设计：`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md` §2.1–2.2
图稿：`docs/design/2026-12-05-two-modes-frontend-design.html` 第 08 节
范围：仅 `web/` 与测试。零 IPC 改动，`desktop/` 零改动。

## 一、目标与边界

把选区改写的落点从「强制打开面板」改为三层：L1 浮条发起、L2 行内候选预览、L3 面板承载批量与历史。完成后点「改写」应留在原地看到候选，采纳才写入，忽略与重生成不留记录。

**不做**：一次请求返回多条候选（需改 `desktop/ai` 通道，另立条目）、diff hunk 级接受、批量采纳下沉到 L2、自动应用、写盘新通道、`data-mode` 形态切换。

## 二、先定的五个决策

1. **候选的来源是重生成历史，不是一次多候选。** 现有 `window.desktop.ai.selection()` 只返回一条 proposal，改成一次返回 N 条要动主进程、preload 校验与契约测试，超出 17D 的 web-only 边界。因此 `‹ i/N ›` 的 N 随「重新生成」增长，首次为 1/1；Word 式一次多候选列为后续桌面端条目。这样仍满足调研的核心诉求：可比较、可回退上一版。
2. **候选不入提案仓库。** 候选栈只存在 `ai.js` 的内存里；只有「采纳」或「在面板中查看」时，当前候选才 `addProposal` 落一条记录。忽略、重生成、关闭都不留痕。
3. **L2 是覆盖层，不进 contenteditable。** 容器挂在 `#paper-scroll` 内，与 `#proposal-layer` 同级；定位沿用 17B 的矩形计算方式，不向正文块插 DOM。
4. **位置优先页边距，其次选区下方。** 从不在选区正上方摆放；空间不足时在视口内 clamp，并在滚动、缩放时重算。
5. **术语全链路统一。** 行内与面板共用「采纳 / 忽略 / 重新生成 / 在面板中查看」；批量确认条用「采纳所选」。删除「接受 / 拒绝 / 应用」的混用。

## 三、现状事实（行号以当前 main 为准，实现时复核）

| 事实 | 位置 | 对计划的约束 |
| --- | --- | --- |
| 选区结果固定开面板并切到 review | `web/ai.js:478-479` | 改为渲染 L2；只在升级入口处开面板 |
| 只读动作走 `showAIProposal`，同样开面板 | `web/ai.js:464-467, 512-517` | 改为 L2 只读气泡；面板只读卡保留供升级后查看 |
| 选区工具栏定位已有 clamp 逻辑 | `web/ai.js:423-440` | L2 定位可参考，但需独立纯函数以便单测 |
| 发起时保存了 offsets，接受时优先按偏移回查 | `web/ai.js:452-453, 497-509` | 重生成复用同一 offsets，不重新取选区 |
| 提案入库结构 `{id, source, actionKey, label, original{text,start,end}, suggested, createdAt}` | `web/ai.js:469-477` | L2 采纳时按同一结构入库，避免两套 schema |
| 单条接受走 `inkstoneReplaceRange`，状态置 applied | `web/ai.js:670-695` | L2 采纳复用该函数，不新写替换路径 |
| 多条应用一次替换、一个撤销项 | `web/app.js:851-859` | 升级到面板后行为不变 |
| 覆盖层按块矩形定位，marker 在左栏 | `web/app.js:866-927` | L2 容器照此挂载，避免新的滚动坐标系 |
| 返回键链按「抽屉面板 → 大纲 → 对话框 → 查找 → 沉浸」 | `web/mobile.js:56-68` | L2 插在链首 |
| 面板文案为「接受 / 拒绝 / 应用所选」 | `web/ai.js:587-589, 631, 667, 691, 706` | 术语统一时逐处改，测试同步 |
| Web 回归已有 fake AI 边界 | `tests/web/inktest.py` | 扩展 fake 支持多次 selection 返回，不新造边界 |

## 四、任务拆解

### T1 纯函数模块 `web/inline-suggestion.js`（新建，≈90 行）

- `createCandidateStack({ limit = 5 })`：`push(item)` 追加并把游标指向最新；`prev()` / `next()` 在边界不循环；`current()`；`count()` / `index()`；超过 `limit` 丢最旧。
- `placeInlineCard({ selection, editor, view, card, gap = 8 })`：返回 `{ top, left, placement }`。
  - 右侧栏可用（`editor.right + 12 + card.width ≤ view.right - 8`）→ `placement: 'gutter'`
  - 否则落选区下方 `selection.bottom + gap`，水平 clamp 到 `[view.left + 8, view.right - card.width - 8]`
  - 垂直 clamp 到 `[view.top + 8, view.bottom - card.height - 8]`
  - 永不返回选区上方
- 新建 `tests/inline-suggestion.test.cjs`：覆盖右侧可用、右侧不足回退下方、窄视口左右夹取、选区贴底时上移、候选栈边界与容量。

### T2 发起与候选 `web/ai.js`

- `showSelectionToolbar` 时 clone 当前 Range 存入模块变量；`runAISelection` 增加可选 `group` 参数，重生成时传入同一个 group。
- 修改分支：结果不再 `toggleAIPanel(true)`；改为 push 候选并 `renderInlineSuggestion(group)`。首次调用创建 group，`actionKey`、`selectionText`、`offsets`、`id` 存在 group 上。
- 请求期间在原位置显示「生成中…」骨架并隐藏 L1 浮条；失败关闭骨架并 toast，不污染候选栈。
- `renderInlineSuggestion`：建 `#ai-inline-suggestion` 容器（首次创建，之后复用），写入原文、当前候选、`‹ i/N ›`、按钮；按钮用事件委托，不留内联 handler。
- 「采纳」：按提案结构 `addProposal`，并把 offsets 写入 `aiProposalSelections`（`acceptAIProposal` 依赖它定位），随即调用 `acceptAIProposal`，成功后关闭 L2 并清空 group；失败保留卡片可重试。
- 「忽略」：关闭 L2、丢弃 group；若该候选已因升级入库，则 `setProposalStatus(..., 'rejected')`。
- 「重新生成」：复用 group 的 offsets 与 selectionText 调 `runAISelection`，候选栈 push，游标指向最新。

### T3 只读气泡与升级 `web/ai.js`

- `AI_READONLY_ACTIONS` 分支改为 `renderInlineReadonly(proposal, group)`：只展示回答文本，无采纳/忽略/重生成，保留「在面板中查看」。
- 「在面板中查看」：修改类先入库再 `toggleAIPanel(true)` + `switchAITab('review')` + `focusProposal(id)`；只读类调用现有 `showAIProposal`，复用面板只读卡。面板卡由 `proposals.js` 的订阅刷新，不手动渲染。
- 升级后保留 L2 不关闭，允许对照；用户手动关闭或采纳时消失。

### T4 位置、跟随与返回键

- `web/ai.js`：用保存的 Range 取 `getBoundingClientRect`，调 `placeInlineCard`；`#paper-scroll` 的 `scroll` 用 `requestAnimationFrame` 节流重算；`window.resize` 与编辑器 `ResizeObserver` 同样重算。
- 文档内容变化或 Range 失效（`range.startContainer` 脱离文档）→ 直接关闭 L2，不猜测位置，toast 提示「选区已变化」。
- `Esc`：在现有全局 keydown 的 Escape 分支最前面判断 L2 可见性，关闭并阻止继续传递。
- `web/mobile.js`：`inkleaf-back` 链首插入 L2 可见性判断，关闭后 `preventDefault`。
- 窄视口：`placement: 'below'` 时卡宽设上限 `min(360px, 视口宽 - 16)`，高度超出视口时卡内滚动。

### T5 术语统一

- 面板卡按钮：接受 → 采纳，拒绝 → 忽略；`aria-label` 同步。
- 确认条：「已选 x/y」保留，「应用所选」→「采纳所选」。
- toast：「已接受 AI 修改」→「已采纳 AI 修改」，「已拒绝 AI 修改」→「已忽略 AI 修改」，「已应用 N 条」→「已采纳 N 条」。
- `tests/web/proposals_test.py` 同步可见文案断言；保持「无全部采纳 / 全部接受」这条断言不变。

### T6 测试

- 新增 `tests/web/inline_suggestion_test.py`（沿用 `inktest.install_fake_ai`）：
  - V1 改写后 L2 可见、`#ai-panel` 未打开
  - V2 重生成两次后 `‹ 3/3 ›`，可回看上一版且文本不同
  - V3 采纳后正文更新、L2 关闭、提案状态 applied、一次撤销回到原文
  - V4 忽略后提案仓库为空、正文不变
  - V5 只读动作显示气泡、无采纳按钮，「在面板中查看」打开面板并出现只读卡
  - V6 几何：卡不与选区矩形相交，右侧空间不足时 placement 为 below
  - V7 Esc 与返回键先关 L2，面板保持原状
- 扩展 `tests/web/inktest.py` 的 fake：`selection` 支持按调用次数返回不同建议文本；仍只伪造 `window.desktop` 一个边界。
- 回归：`proposals_test.py`、`dual_view_test.py`、`task_runtime_test.py` 全绿。

### T7 收尾

- 路线图 17D 段落标注「已实施」并补实际落地差异（若与计划不同）。
- README 顶部按版本补修复/功能记录；不新建文档。
- 删除临时预览服务与调试输出；`test-results/` 保持忽略。

## 五、验收矩阵

| 项 | 判据 | 手段 |
| --- | --- | --- |
| 默认不开面板 | 改写完成后 `#ai-panel` 仍隐藏 | Playwright V1 |
| 候选可回退 | 重生成两次后能切回第 1 条，文本不同 | Playwright V2 + 单测 |
| 采纳即写盘 | 正文更新、一次撤销可回退、状态 applied | Playwright V3 + 桌面 e2e |
| 忽略不落库 | 仓库长度为 0，正文不变 | Playwright V4 |
| 只读不误入库 | 仓库不含解释类提案 | Playwright V5 |
| 不遮挡 | 卡矩形与选区矩形不相交 | Playwright V6 + 单测 |
| 返回键优先级 | Esc / 返回先关 L2，面板不变 | Playwright V7 |
| 术语一致 | 行内与面板均无「接受 / 拒绝 / 应用」 | 全文检索 + 测试断言 |

## 六、风险与回退

- **Range 失效**：滚动与编辑都会让 clone 的 Range 漂移。取不到矩形就关闭 L2，不缓存旧坐标。
- **滚动跟随抖动**：统一用 rAF 节流；只在 L2 可见时挂监听，关闭即移除。
- **与 L1 浮条并存**：发起后立刻隐藏工具栏，避免两层浮层叠在一起。
- **术语改动波及 e2e**：一次性改完 `ai.js` 文案并同步测试，不保留旧词兼容层。
- **与 `proposal-layer` 的层级冲突**：L2 卡 z-index 高于 marker；采纳后 L2 先关闭，避免与正文标记同时出现。
- **回退方式**：本条目只动 `web/`，出问题可按文件回退，不涉及数据迁移与 IPC。

## 七、验证命令

```bash
npm run check
npm test
npm run test:typing
npm run start:web            # 另开终端，供 Python 回归使用
python3 tests/web/inline_suggestion_test.py
python3 tests/web/proposals_test.py
python3 tests/web/dual_view_test.py
npm run test:desktop
```

合并前必须：`npm run check && npm test` 全绿；触及编辑器交互再加 `npm run test:typing`；触及面板与 Esc 再加 `npm run test:desktop`（Windows 真机）。
