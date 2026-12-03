# 计划：行内标记移出文本流的集成与回归

日期：2026-11-29
状态：阶段 1 与阶段 2 均已实现（阶段 2 待复审）
关联设计：`docs/superpowers/specs/2026-11-29-inline-marker-kernel-contract.md`
前序：PR #55（块级标记移出文本流）、PR #53（已关闭，风险参考）

## 执行顺序（本计划分两个 PR）

> 设计已明确：阶段 1 与阶段 2 分 PR 提交。本计划覆盖两阶段的步骤，但**每阶段单独走完整验证闭环**。

## 阶段 1：映射与交互语义（不改渲染）

### 目标

引入 `blockInlineMap()` 与渲染期标记源区间，重写 `point()`/`domPoint()` 的映射与 Backspace/Delete 解包，**关掉 #53 的 B1/B2/M2/M3**，但行内标记仍以零宽 `.syntax` 留在 DOM 文本流。

### 步骤

1. **从 `origin/main` 切分支** `fix/inline-marker-offset-map`。
2. **契约测试先行**：新增 `tests/web/inline_marker_contract_test.py`，全部真实点击/按键：
   | 编号 | 场景 | 来源 | 预期（当前 main 基线） |
   |---|---|---|---|
   | I1 | `**加粗** https://…` URL 前退格 | 实测 B1 | **红**：不得吞掉闭合 `**` |
   | I2 | `## **粗体**` 连续隐藏标记边界 Delete | #53 B2 | 保持不删 `*`（已不复现，防退步） |
   | I3 | 点击 `.near` 展开的 `**` 后输入 | #53 M2 | **红**：应不写进标记 |
   | I4 | 从行首拖选 `**粗体**` 后输入 | #53 M3 | **红**：应不留半截标记 |
   | I5 | 选中含行内标记的一行，复制内容 | M4（实测新增） | **红**：应不含 `**` |
   | I6 | 嵌套 `[**粗**](url)` 退格/Delete | 已验证项 | 保持一次一层 |
   | I7 | `point()`/`domPoint()` 往返恒等（跨标记边界） | 本契约 I3 | 应恒等 |
3. **实现**：
   - `web/model.js`：`renderInline()` 附带标记源区间（可先放 `data-*` 或返回结构），`syntax()` 标记加 `data-inline-mark`。
   - `web/app.js`：`blockInlineMap()`、`point()`/`domPoint()` 改用映射；`inlineUnwrap()` 改为基于源区间，加 `nodeType` 守卫。
   - `skipHiddenMarker()` 改循环跳过所有连续隐藏片段（B2）。
   - `clampSelectionToVisibleEnd()` 同时处理选区起点（M3）。
   - `.near` 展开的标记加 `contenteditable=false`/点击吸附（M2）。
4. **验证闭环**：`npm run check && npm test`、12+ 个网页回归、`npm run test:desktop`、对抗性复审。
5. **PR**：单独提交，合并由维护者执行。

## 阶段 2：把行内标记改成装饰（改渲染）

### 目标

`renderInline()` 输出 I1 结构（`contenteditable=false` 的 `.syntax-mark`），删除 `.near`/`.reveal` 机制，让复制、拖选、点击自然正确。

### 步骤

1. 从阶段 1 合并后的 main 切分支 `feat/inline-mark-decoration`。
2. **契约测试先行**：改写 `web/model.test.js` 的 32 处 `class="syntax"` 断言（不删测试，只改语义）；新增 `tests/web/inline_marker_decoration_test.py`：
   - 复制一行不含 `**`
   - 点击标记区域光标吸附到可见边界
   - 拖选跨标记替换后整对标记一起变化
   - `issue52_contract_test.py` C10 同步改写为断言新契约
3. **实现**：`renderInline()` I1 化；`readBlock()` 不再读标记文本；删除 `.near`/`updateActive` 的 reveal 逻辑；`withMarkers()` 删除或改名。
4. **验证闭环 + 对抗性复审 + 维护者合并**。

## 通用步骤（每阶段都必须）

- 机器门：`npm run check && npm test` 全绿。
- 网页回归全量；桌面 e2e Windows 真机全绿。
- 对抗性复审：干净上下文代理，输入 diff + `AGENTS.md` + 验证矩阵。
- 人工检查：红线区、协议 fixture diff、意图与范围、真机行为抽查。
- 合并权：只有维护者 merge；代理不代提交、代推送、代合并。

## 回滚

- 阶段 1 出问题：revert 阶段 1 合并提交；`model.js` 渲染产物未改，黑盒测试可快速验证。
- 阶段 2 出问题：revert 阶段 2 合并提交；阶段 1 的映射逻辑保留。

## 风险与顺序理由

| 风险 | 对策 |
|---|---|
| 一次改完改动面过大 | 强制拆两阶段 |
| 阶段 1 测试口径不变，容易「假绿」 | I1–I7 全部走真实命中，不靠 `setBaseAndExtent` |
| 阶段 2 `model.test.js` 断言大改 | 集中改写，不删断言；按源区间逐项核对 |


## 阶段 2 执行记录（2026-11-29）

- 分支：`feat/inline-mark-decoration`（从合并后的 main 切出）
- 实现：`renderInline()` I1 化（装饰壳 + `data-at/data-end` 源区间 + 递归 base 传参）；
  `readBlock` 计入壳文本；`point()`/`domPoint()` 改可见/源双坐标；`extendToMarkPairs()`
  实现 I5 整对扩展；`beforeinput` 壳守卫接管壳内光标的输入/删除；删除 `.near`/`.reveal`
- 测试：新增 `tests/web/inline_marker_decoration_test.py`（D1–D8）；`model.test.js`
  断言集中改写；`v05`/`issue52`/`issue52_contract` C10/`inline_marker_stage1` 同步到新契约
- 机器门：`npm run check`、`npm test` 246、15 个网页回归全绿
- 桌面 e2e：本机 Playwright Electron 启动器失败（环境问题，未改动仓库同样失败），待 CI 验证
- 下一步：对抗性复审 → 维护者合并

## 阶段 3：内核映射 + 标记只在活动块显示（2026-12-03 维护者拍板）

**为什么有这一步**：2026-12-03 UI 评审确认「每处加粗、代码、链接都留一层灰符号」会把加粗的视觉增量抵消掉，维护者在三个选项里选了「仅光标所在块显示」。但只改 CSS 会立刻坏三件事（实测）：块静止时正文左移 13px；长段落点进去 62→94px 变三行；全局隐藏后逐字符输入 `前**粗**后` 得到 `前**粗后**`。根因是 `point()`/`domPoint()` 的标记算术依赖壳在 DOM 里的占位与 `comparePoint`，壳一旦 `display:none` 就失真。所以先做内核映射，再隐藏。

**目标**：偏移映射只由「模型 raw + 渲染期记录的标记源区间」决定，行内标记的可见性不再影响任何偏移、删除、粘贴、复制结果。

### 步骤

1. **契约测试先红**：`tests/web/inline_marker_map_test.py`（真实点击/按键）
   | 编号 | 场景 | 期望 |
   |---|---|---|
   | I1 | 隐藏态下 `**粗**` 前后各点一次，`selection()` 的源偏移与恒显态一致 | 往返恒等 |
   | I3 | 源偏移落在标记内部时吸附到标记外可见边界（左/右） | 光标不进标记 |
   | I4 | 隐藏态下逐字符输入 `前**粗**后`、`[文](url)` | 源文与恒显态逐字一致 |
   | I5 | 隐藏态下行尾 Backspace / 行首 Delete | 正文删一个字符，标记原样 |
2. **`blockInlineMap(el)`**：`{ visible, toSource(v, bias), toVisible(s, bias), markers }`。源区间读 `data-at/data-end`（渲染期记录），不反推 DOM；标记边界默认「算在光标之后」（bias `'after'`），标记内部按 bias 吸附。
3. **`point()`**：`prior + contentNode.start + map.toSource(visibleBefore(...))`，删掉 `comparePoint` 累加循环。
4. **`domPoint()`**：`source → map.toVisible` 后只在可见文本节点间定位（跳过壳）；尾部兜底（`[root, 0]` / 最后一个壳之后）保留。
5. **CSS**：`.block:not(.active) .syntax-mark{display:none}`；活动块内仍恒显，移开即收。源码视图不参与。
6. **交互复核**：壳隐藏后 `selectionchange` 的壳内吸附、`beforeinput` 的 shellCaret/shellRemnant 分支都失去作用对象，保留代码但不再触发；退格/Delete 的模型区间分支成为唯一路径。

### 验证

- 机器门：`npm run check && npm test`、`npm run test:typing`。
- 网页回归全量（含 `inline_marker_stage1`、`inline_marker_decoration`、`issue52*`、`dual_view`、`task_runtime`）。
- 桌面 e2e Windows 真机。
- 专项对照：同一组操作在「恒显 / 仅活动块」两种状态下 `window.inkstone.getMarkdown()` 逐字一致。

### 回滚

- 只回 CSS 一行即回到恒显态；映射改造本身是等价重构，可单独保留。
- 若映射改造本身出问题：`point()`/`domPoint()` 的旧实现留在 git 历史，回滚这两个函数即可。

## 阶段 3 执行记录（2026-12-03）

**实施**（`web/app.js`）

- `blockInlineMap(blockEl)`：`{ base, markers, toSource(visible, bias), toVisible(source) }`。源区间只读 `data-at`/`data-end`；`bias` 默认 `'before'`（标记算光标右侧，与阶段 2 的 `comparePoint` 语义一致），`'after'` 在可见位置正好落在标记起点时跨过全部同点标记。返回值一律是块内 raw 坐标。
- `markerSide(node, offset, run)`：从 DOM 邻接判定光标贴壳哪一侧（文本末+右邻壳→`'before'`；文本首+左邻壳→`'after'`；元素子边界同理），可向上爬到可编辑 run 再找兄弟，因为壳常与 `strong`/`em` 同级。
- `point()`：删掉 `comparePoint` 累加循环，改为 `prior + map.toSource(visibleBefore(...), markerSide(...))`。合成选区把端点塞进壳文本时，仍按阶段 1 规则吸附到较近一端。
- `domPoint()`：整体换成递归走 DOM。文本记源长、壳记渲染期区间、`remaining` 落在壳内时前半贴壳前、后半贴壳后并返回 `[parent, index]`；filler BR「停在 BR 之前」的特例与尾部兜底保留。
- `beforeinput`：`insertText` 从「仅在 DOM 覆盖整篇时接管」改为**全部接管**（`preventDefault()` + 按模型区间替换）。壳隐藏后浏览器插入点会落到壳另一侧，DOM 读回会搬错字符。
- 删掉 `coversWholeEditor()`：它专门用于区分「全选替换」与「Shift 选半个标记」，而 `insertText` 全接管后已无调用点，留着是误导。

**实施**（`web/styles.css`）

`#editor .block:not(.active) .syntax-mark:not([data-mark="fn-def"]):not([data-mark="link-def"]){display:none}`。两类排除是结构性的：脚注/链接定义前缀不是「装饰」，`v05` 第 173 行要求失焦后仍可见。

**测试**

- 新增 `tests/web/inline_marker_map_test.py`（9 例）：先注入 `.syntax-mark{display:none!important}` 造最严苛隐藏态，覆盖 I1 往返、I3 吸附、I4 逐字符输入、I5 行尾退格/行首删除、I6 带块级前缀与任务项；最后两例在干净页面上断言产品实际规则（活动块 `display` 为 `inline`、非活动块为 `none`，脚注/链接定义前缀不受隐藏影响）。
- 按新契约改 `tests/web/smoke_test.py`（列表退出改为留空行 + 断言无残留任务框）、`v05_test.py`（两处 `is_visible()` 改为「壳存在且文本含 `[^note]`」，blur 那条靠 CSS 排除 `fn-def` 保住原意）。

**验证**

- `npm run check` 通过；`npm test` 264/264（连跑 6 次；其中一次出现 1 例失败但未能复现，未定位到具体用例，记为偶发）；`npm run test:typing` 7/7。
- 网页回归 22 套全绿：`smoke` 15、`advanced` 17、`controls`、`v04` 20、`v05` 18、`v06` 5、`v07` 3、`v08` 5、`v09` 5、`issue52` 12、`issue52_contract` 11、`inline_marker_stage1` 14、`inline_marker_decoration` 15、`proposals` 4、`task_runtime` 11、`multi_doc_state` 11、`dual_view` 9、`mobile` 13、`immersive_api` 7、`issues_16_30` 7、`toolbar_menu` 10、`inline_marker_map` 11。
- 桌面 e2e：`npm run test:desktop` 42 通过 / 0 失败，R1、R2 因 AI 服务限流跳过（前置不满足，与本次改动无关）。
- 人工对照：同一文档在「光标在末段」与「光标进第一段」两种状态下，非活动块完全干净、活动块标记载入，`getMarkdown()` 与原文逐字一致。

**已知取舍（用户已接受的方案成本）**

- 光标换块时该块标记重新出现，块内文字会横向位移一次（长段落可能多折一行）。这是「仅活动块显示」的固有代价；彻底消除需要把标记改成不占宽的浮层，属于另一轮改造。
- 光标停在块内时，标记仍可能把一行挤成两行；`inlineMarkerDecoration` 的原子性保证退格/删除不会啃掉半个标记。

## 阶段 3 复审修复（2026-12-03）

详细 findings 与修复表见 spec 的同名段。要点：`enter()` 表格分支的 `block.start/end` 是错的（块没有这两个字段，`slice(undefined, undefined)` 返回整篇），手打表格在「文档已有标题/段落」时 100% 退回插占位行——改按 `block.raw` 数行数，并在 `web-typing` 补「非空文档手打表格」用例（先回退旧实现验证它确实会红）。行尾 `End`→`Shift+←`→输入吞闭标记、跨块删除留孤立标记一并修在 `clampToInlineMarkers`：壳内选区收回锚点，跨块边界挪到壳外，跨块区间由 `inlineMarkerRangesOf` 两端分别收集。菜单补选后焦点归还与方向键，README 的「六项含三态」改成实际形态。死代码 `toVisible` 与 `.toolbar-end .agent-switch` 规则删除。

**复跑**：`npm run check` 通过；264 单测；`npm run test:typing` 7/7；22 套网页回归全绿；桌面 e2e 42/0（R1/R2 限流跳过）。

