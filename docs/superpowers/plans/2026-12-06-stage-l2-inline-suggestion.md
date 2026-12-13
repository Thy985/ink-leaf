# 阶段 L2：选区行内建议卡

设计依据：`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md` 第 2.1 / 2.2 节与第八节，
`docs/design/2026-12-05-two-modes-frontend-design.html` 第 855–922 行。

## 现状事实

| 事实 | 依据 |
| --- | --- |
| 改写类动作拿到结果后固定 `toggleAIPanel(true)` + `switchAITab('review')` | `web/ai.js` `runAISelection`（469–482 行） |
| 只读动作（`explain` / `logic`）经 `showAIProposal` **同样**强制开面板 | `web/ai.js` 515–519 行 |
| 主进程一次 `ai.selection` 只返回一个 `proposal` | `desktop/ai.cjs` `runSelectionAction`（290–304 行） |
| 单条采纳已有 `acceptAIProposal`，走 `window.inkstoneReplaceRange` | `web/ai.js` 673–698 行 |
| 提案进了仓库才有正文标记（`syncProposalDecorations` 按快照画） | `web/app.js` 874–927 行 |
| Esc 由 app.js 的 document keydown 处理，顺序是查找条 → 沉浸 → 面板 | `web/app.js` 2518–2523 行 |

## 关键设计决定

**1. 候选集用「追加式」而不是「一次三条」。**
设计稿写「3 候选」（Word 形状）。但主进程一次调用只返回一条，要做 3 条只有两条路：
改 AI 层协议让模型一次吐三条数组，或并发 3 次调用。

两条都不划算：改协议要处理模型不听话与解析失败，并发 3 次要付 3 倍 token。而
设计稿列这三处修正的**真实目的是「重抽不丢上一版」**（Apple Writing Tools 的做法）——
「换一版」把新结果追加为候选、`‹ 2/3 ›` 可回看，这个价值就拿到了，成本还是 1 倍。

所以：首次生成 1 条（`1/1`，不显示切换器），点「换一版」追加，最多留 3 条。
后续若确实要一次三条，只需把 `inlineAddCandidate` 调三次，卡片不必改。

**2. 候选不落库，采纳那一刻才成提案。**
`inlineState.items` 只在内存里。点「采纳」才 `addProposal` + `acceptAIProposal`，
「在面板中查看」才 `addProposal` 留一张 pending 卡。

代价：L2 期间正文没有 `data-proposal` 标记（那是仓库快照画的）。这是**有意的**——
spec 说「候选数组不落库，只有采纳的那一条成为提案」，若为了高亮把它们全塞进仓库，
这条约束第一步就被破坏了。L2 用选区矩形定位，进仓库后才出现标记。

**3. 位置：右侧页边距优先，其次下方，最后上方。**
右侧放得下（`anchor.right + 12 + w <= 容器右边界`）就贴右边；否则放下方；
下方会超出容器底就放上方。垂直夹在 `paper-scroll` 内，水平同理。
**不用「选区正上方」做首选**：那是 Grammarly 被投诉最多的位置（遮住刚写的那一行）。

**4. 视图与动作分离。**
新文件 `web/inline-suggestion.js` 只管 DOM、定位、键盘与关闭，动作全由 `ai.js` 注入回调。
理由：定位算法需要单独的契约用例（三种落位、夹取、resize 重算），掺进 ai.js 就只能靠
整体走查。

**5. Esc 用 capture 阶段抢在 app.js 之前。**
`document.addEventListener('keydown', …, true)` + `stopPropagation`，卡片开着时 Esc 只关卡片，
不再顺带关面板或退沉浸态（spec：Esc 依次关闭 L2 → 面板 → 沉浸态）。

## 步骤

- **S1** `web/inline-suggestion.js`：`createInlineSuggestion({ scroller, onPrev, onNext, onAccept, onIgnore, onRegenerate, onOpenPanel })`，
  暴露 `show(anchorRect, view)` / `hide()` / `isOpen()` / `reposition()`。
- **S2** `web/ai.js`：`inlineState`、`runAISelection` 改分支、`inlineAddCandidate`、采纳 / 忽略 / 换一版 / 在面板中查看。
- **S3** `web/styles.css`：卡片、候选切换器、只读气泡、移动端（≤640）落位为底部通栏。
- **S4** 契约 `tests/web/inline_suggestion_test.py`（I1–I7）。
- **S5** 路线图条目 27、README 未发布段、变异测试。

## 验收

| 编号 | 断言 |
| --- | --- |
| I1 | 改写后**面板保持原状**（不打开），行内卡出现且含原文 / 建议 |
| I2 | 「换一版」后候选变 2 条，`‹ 2/2 ›`，← 回到第 1 条内容不同；上限 3 |
| I3 | 「采纳」写入正文、卡片关闭、面板里没有残留 pending 卡、可撤销 |
| I4 | 「忽略」关卡片、正文不变、仓库无残留 |
| I5 | 「在面板中查看」→ 打开面板、切 review、定位到那条卡 |
| I6 | 位置避让：右侧放不下落下方、下方放不下落上方、始终在容器内；Esc 只关卡片；点外部关闭；resize 后位置重算 |
| I7 | 只读动作（解释 / 检查逻辑）出就地气泡、不落库、不显示候选切换器 |

## 风险与回滚

- 移动端（≤640）没有侧边空间：落为选区下方通栏，宽度 `calc(100vw - 24px)`。
- 选区在文档末尾、下方没有任何空间时卡片可能贴底：夹取逻辑保证不越界，但会盖住部分正文——此时 Esc 与点击外部都能关，且采纳后卡片立即消失。
- 回滚：删 `inline-suggestion.js`，`runAISelection` 恢复两行（`toggleAIPanel` + `switchAITab`）。

## 不做

- 一次生成三条（见决定 1）。
- 面板侧术语统一（「应用所选」是批量语义，改成「采纳所选」会连带改测试与帮助文案，单独一条）。
- diff hunk 级接受（spec 明确 L2 整段接受）。
