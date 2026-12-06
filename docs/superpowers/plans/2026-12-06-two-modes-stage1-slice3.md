# 阶段 1 切片 3：可伸缩文档侧页

设计依据：`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md` 第 6.2 节、
`docs/design/2026-12-05-two-modes-frontend-design.html` 第 599–626 行（线框）与第 662–663 行（组件树）。

## 现状事实

| 事实 | 依据 |
| --- | --- |
| 控制台形态当前把 `.paper-scroll`、`.sidebar`、`#proposal-layer` 全部 `display:none` | `web/styles.css` 212–216 行（切片 1） |
| `.paper-scroll` 是 `.main` 的直接 flex 子项，位于 `.console-shell` **之前** | `web/index.html` 59–67 行 |
| `footer` 在 `.main` 内 | `web/index.html` 68–69 行 |
| `#proposal-layer` 由 app.js 动态创建并 append 到 `#paper-scroll` | `web/app.js` 866–873 行 |
| 提案标记的坐标相对 `#paper-scroll` 计算，编辑器尺寸变化时由 `ResizeObserver` 重算 | `web/app.js` 899–926、3202–3203 行 |
| `focusProposal(id)` 定位的是 **AI 面板里的提案卡**，不是正文 | `web/ai.js` 619–626 行 |
| Electron 44.9.2 | `package.json` |

## 关键设计决定

**1. 用 `display:contents` 包装，IDE 形态零影响。**
新增 `.doc-drawer` 包住「侧页头 + gutter + 原 `.paper-scroll`」。IDE 形态下
`.doc-drawer{display:contents}`，`.paper-scroll` 仍是 `.main` 的 flex 子项，既有布局与全部
CSS 规则一字不改。只有 console 形态才把包装盒变成 `flex-direction:column` 的定宽列。
不重排 DOM、不新建编辑器实例（`AGENTS.md` 原则 1）。

**2. 顺序靠 `order`，并且必须同时给 `footer` 一个更大的值。**
`.main` 是 flex column，默认 `order:0`。只给 `.console-shell{order:1}` 与
`.doc-drawer{order:2}` 会让同样为 0 的 `footer` 掉到工具栏后面。所以 console 形态下
`footer{order:3}`。三处一起写，缺一处就是布局塌陷。

**3. 宽度范围取两种表达的**交集**，不是二选一。**
设计稿写「240–560px（或视口 28%–55%）」。取交集：
`min = max(240, 0.28·vw)`、`max = min(560, 0.55·vw)`；若 `max < min`（窄视口）退回 `min`。
这在 1200 宽下是 336–560，最窄 240 只在 ≤857 宽时可达——那时本来就已经是 drawer 态了。
交集比「或」更符合意图：两个约束都是「不要太窄 / 不要太宽」。

**4. 收起态是 28px 窄条，不是宽度 0。**
窄条里留竖排文档名与展开按钮（设计稿第 610–614 行线框）。实现为
`.doc-drawer[data-collapsed]`，与 `body[data-dock="drawer"]` 共用同一组规则——
抽屉态就是「系统替你收起」，不该有第二套样式。

**5. drawer 态由 CSS 强制收起，但不写记忆。**
`data-dock="drawer"` 时侧页收起、gutter 不可拖。这是**派生状态**，不写进
`inkstone.docDrawer`：否则窗口拉窄一次，回到宽屏侧页会莫名保持收起。用户手动的收起
（双击 gutter / 点收起按钮）才写记忆。宽度与收起态存在同一个 JSON 对象里，
收起时保留宽度——这就是「分别记忆」的可实现形式。

**6. 拖拽只改 CSS 变量，不重建 DOM；拖拽中暂停提案标记重算。**
`--doc-drawer-w` 写在 `#doc-drawer` 上。拖拽期间 `ResizeObserver(editor)` 会每帧触发
`syncProposalDecorations()`，其中每条提案都要 `getBoundingClientRect()`（强制同步布局）。
所以拖拽中给 `body` 加 `.doc-drawer-resizing`，app.js 的回调见到就跳过；`pointerup`
后派发 `inkleaf:doc-drawer-resized` 补算一次。这是本切片唯一的性能改动，也是最容易被
漏掉的一处：拖动侧页卡顿的观感比宽度不准更糟。

**7. 点成果：侧页能看到正文时**就地定位**，看不到才切回 IDE。**
切片 1 的 `locateConsoleProposal` 无条件切回 IDE 并打开 AI 面板——那是侧页还不存在时的口径。
现在：侧页展开且非 drawer → `focusProposalInDocument(id)`（滚动到正文并高亮标记）；
否则维持原行为。app.js 新增该导出，`#proposal-layer` 在侧页里必须可见才有意义，
因此从切片 1 的隐藏名单中移出 `.paper-scroll` 与 `#proposal-layer`。

## 步骤

- **S1** `index.html` 加 `.doc-drawer` 包装与 `#doc-drawer-head` / `#doc-drawer-gutter` / 收起按钮。
- **S2** `styles.css`：`display:contents` 兜底、console 列布局、order 三处、gutter、收起态、drawer 态、resizing。
- **S3** `ai.js`：`DOC_DRAWER_KEY`、`readDocDrawer` / `writeDocDrawer`、`docDrawerWidth` clamp、
  `applyDocDrawer()`、拖拽 pointer 事件、双击收起、展开按钮、`docDrawerVisible()`。
- **S4** `app.js`：`focusProposalInDocument(id)`；`ResizeObserver` 回调跳过 resizing；监听 `inkleaf:doc-drawer-resized`。
- **S5** `tests/web/console_mode_test.py`：C10 侧页结构与宽度、C11 拖拽与记忆、C12 收起与 drawer 态、C13 侧页内定位。
- **S6** 路线图条目 26、README 未发布段、变异测试。

## 验收

| 编号 | 断言 |
| --- | --- |
| C10 | console 下 `.paper-scroll` 可见、宽度落在 `[240,560]∩[0.28vw,0.55vw]`；IDE 下 `.doc-drawer` 计算样式为 `display:contents` 且 `.paper-scroll` 宽度与切片 1 前一致 |
| C11 | 拖 gutter 后宽度变化且落在范围内；`reload` 后保持；reload 前切到 IDE 再切回仍保持 |
| C12 | 双击 gutter 收起为 28px、正文不可见、窄条显示文档名；reload 后仍收起；点展开恢复原宽；`data-dock="drawer"` 时自动收起且拖拽无效 |
| C13 | 侧页可见时点「在文档中查看」不切形态、目标标记滚动进视野并带高亮类；侧页收起时点则切回 IDE 并打开面板 |

## 风险与回滚

- `display:contents` 在 Electron 44 可用；若某条既有 CSS 依赖 `.main > .paper-scroll` 的直接子关系，S5 的 C10 会抓住（断言宽度而不是只看可见）。
- 拖拽的 `pointermove` 每帧写 CSS 变量会触发布局，但只改一个属性且不重建 DOM；若仍卡顿，退回「拖拽中只改宽度、不重排正文」。
- 回滚是按文件级的：`.doc-drawer` 包装在 IDE 下是 `display:contents`，把 console 相关规则整段删掉即回到切片 2 行为。

## 不做

- 侧页内展示提案卡（L3 浮层，设计稿第十节）。
- 侧页记忆跨会话持久化（与形态、面板一致，只做会话级）。
- 侧页内发起任务 / 切文档（阶段 2 的 scope 相关工作）。
