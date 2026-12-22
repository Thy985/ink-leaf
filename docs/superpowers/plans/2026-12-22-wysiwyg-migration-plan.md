# 计划：WYSIWYG 内核渐进迁移与修复

- 日期：2026-12-22
- 依据设计：`docs/superpowers/specs/2026-12-22-wysiwyg-kernel-migration-design.md`
- 目标：把 ink-leaf 从「整块源码 / 整块预览」双态，按里程碑渐进迁移为真正的所见即所得；每个里程碑独立可验证、可合入、可回退，先修会损坏文档的 P0，再扩到行内原子与其余富块。
- 约束：不切分支/不建 worktree/不 commit/push/merge（除非维护者另行同意）；默认在当前 `main` 工作区改动。每个里程碑结束必须重跑门禁并保留测试证据；旧行为变更在同一变更内改写对应旧测试，不把红测试留给下一阶段。

## 执行状态（2026-12-22）

- M0–M2：设计/计划已落地，表格 WYSIWYG 内核已合入 PR #101（`f598a08`）。
- M3–M5：已在 `feat/wysiwyg-m3-m5` 实现，包含表格结构命令与活动态装饰修复、普通块行内原子、代码/公式/HTML 就地编辑与 HTML 源码子模式。
- 验证：`npm run check && npm test` 448 tests（447 pass / 1 skip Windows-only / 0 fail）；`CHROMIUM_PATH=/usr/local/bin/chromium node tests/web-typing.cjs` 6/6；45 个 `tests/web/*_test.py` 全通过；`xvfb-run -a npm run test:desktop` 55 pass / 2 skip（Windows-only 与缺 AI `.env`）。
- 仍需人工：真实中文输入法真机走查见 `docs/ime-checklist.md`；改动尚未 commit/push。

## 里程碑总览

| 里程碑 | 内容 | 直接价值 | 主要文件 | 完成门禁 |
|---|---|---|---|---|
| M0 决策与契约 | 改非目标决定、落设计/计划 | 方向合法化、单一事实来源 | `AGENTS.md`、路线图、`docs/superpowers/specs|plans/` | 文档一致性检查（无代码） |
| M1 表格纯模型 | `parseTable/serializeTable/updateTableCell` 等纯函数 + 单测 | 表格结构有唯一真相，后续 UI 不再扫 `|` | `web/model.js`、`web/model.test.js` | `npm run check && npm test` |
| M2 表格 WYSIWYG 切片（P0 全修） | 单元格就地编辑、导航、边界守卫、回退 | 点击表格不再损坏；表格始终是表格 | `web/app.js`、`web/styles.css`、测试、帮助文案、CI 登记 | 机器门 + `test:typing` + 全量 `tests/web/*`（含新 `table_wysiwyg_test.py`） |
| M3 表格结构命令 + 普通块活动态修复 | 行列增删/对齐；列表圆点、任务框不再消失 | 表格可用性闭环；半 WYSIWYG 缺口修复 | `web/model.js`、`web/app.js`、`web/styles.css`、测试 | 同上 |
| M4 行内原子化 | 行内公式/图片/HTML/实体/转义不再让整块变富块 | 段落、标题、列表真正 WYSIWYG 编辑 | `web/model.js`、`web/app.js`、`web/renderer.js`、`web/styles.css`、测试 | 同上 + `npm run build:web` |
| M5 其余富块 + 双态收尾 | 代码/公式/HTML 块就地编辑、文档与帮助更新 | 全量富块编辑态保持渲染，双态仅作异常回退 | `web/app.js`、`web/styles.css`、文档、测试 | 全部门禁 + `test:desktop`（可用时）+ IME 真机清单 |

---

## M0：决策与契约（本次已落文档，待维护者确认后进入 M1）

任务：

1. 修订非目标：
   - `AGENTS.md`「明确不做」移除「完整 WYSIWYG 表格编辑」，新增 2026-12-22 决策条目，写明目标与渐进计划路径。
   - `docs/superpowers/plans/2026-11-10-ink-leaf-extension-roadmap.md:669` 标注该非目标已被 2026-12-22 决策推翻并指向本计划。
   - `docs/superpowers/plans/2026-12-08-v0.15-charter.md` 是未跟踪草稿，不改动；起草 v0.15 范围时需同步删除「完整 WYSIWYG 表格编辑」范围外条目。
2. 新增：
   - `docs/superpowers/specs/2026-12-22-wysiwyg-kernel-migration-design.md`
   - 本计划。
3. 不改任何代码与行为；`README.md`、`docs/windows.md`、界面帮助等描述现状的文案留到对应里程碑（M2/M5）随行为一起改，避免文档先于实现失真。

验收：`git diff` 仅文档；决策条目与规格/计划互相链接，路线图与 AGENTS 口径一致。

---

## M1：表格纯模型（无 UI 行为变化）

目标：先把表格解析/序列化从 `app.js` 的字符扫描里抽成可单测的纯函数，作为 M2/M3 唯一结构来源。

文件与接口（`web/model.js`，沿用现有模块，不新增解析文件）：

1. `parseTable(raw) -> { aligns, rows } | null`
   - 行：`raw.split('\n')`；至少 2 行；第 2 行须匹配 `TABLE_SEPARATOR_RE`；首行须是表格行。
   - 分列：从左到右扫描 `|`，遇到其前连续 `\` 数为偶数的 `|` 才作为分隔；去掉行首/行尾的包围管道与尾随空白；每格计算去首尾空白后的 `{ text, start, end }`，`start/end` 指向整块 raw 中的格内容源区间（空格的格令 `start === end`，落在管道后第一个可插入位置）。
   - 列对齐：`aligns[c] ∈ {'', 'left', 'center', 'right'}`，解析分隔行每格冒号；分隔行列数与表头不一致时按表头列数补齐/截断。
   - 行列规范化：所有行补/截到表头列数；`rows[0]` 表头，`rows[1..]` 数据行。
2. `serializeTable({ aligns, rows })`
   - 行格式 `| ${cells.join(' | ')} |`；分隔行：默认 `---`、左 `:---`、中 `:---:`、右 `---:`；保证现有 `advanced_test.py` 的示例表逐字节往返（`Left/Center/Right`、`:---/:---:/---:`、`**bold** / a\|b / $x^2$`）。
3. `updateTableCell(raw, row, col, text)`：解析 → 替换一格（去掉换行；保留内部 Markdown 源码与转义）→ 序列化。解析失败返回 `null`，调用方回退不写。
4. `insertTableRow(raw, afterRow)`：返回 `{ raw, row }` 或 null；`afterRow === -1` 在表头后插入首个数据行；越界/解析失败返回 null。
5. （M3 预置但可先不做）`deleteTableRow`、`insertTableColumn`、`deleteTableColumn`、`cycleTableAlign` 的签名先写入设计，代码随 M3。

单测（`web/model.test.js`，现有 `node:test` 风格）：

- 标准 GFM 表解析：列数、行数、对齐、各格 `start/end` 切片等于 `text`。
- 转义管道：`| a\|b | c |` 两列；`\\|` 按偶数反斜杠规则正确分列（按实现口径固定 fixture）。
- 空单元格、短行、长行、无首尾管道、带空格/制表符填充；行列规范化结果。
- 带行内 `**bold**`、`` `a\|b` ``（GFM 需转义，按规范拆格）、`$x^2$`、脚注引用的格内容源码不改。
- `serializeTable(parseTable(raw))` 对规范表是恒等；非规范表仅在 `updateTableCell` / `insertTableRow` 等模型写回路径中规范化（普通键入/粘贴原地替换目标格，不改其余格）。
- `updateTableCell`：普通格、空值格、含 `|` 的转义文本、非 BMP 字符、非法 raw 返回 null。
- `insertTableRow`：表头后、中间、末尾、非法 raw。
- 交叉校验：用一组 fixture 在浏览器测试里对比 `parseTable` 的列数与 `.table-preview tr:first-child th` 数量一致（M2 中加入 `table_wysiwyg_test.py` 的只读断言）。

门禁：`npm run check && npm test`；此阶段不改 DOM，现有浏览器回归应无需改动。

---

## M2：表格 WYSIWYG 编辑切片（核心修复）

目标：合法表格始终渲染为表格；点击任意单元格就在该格编辑；P0 缺陷全部从根上消失；异常表格安全回退。完成后表格不再走整块 `.block-source` 显示。

### 2.1 内核通用化（`web/app.js`）

先做不改行为的小抽出，便于评审：

1. 从 `blockInlineMap`（约 230-259 行）抽出 `inlineMapForRun(run, base, raw)`：返回 `{ markers, toSource }`；`blockInlineMap` 保留签名改为调用它。
2. 从 `domPoint`（约 361-415 行）抽出 `walkRun(run, remaining)`：在 run 内按文本/`.syntax-mark`/BR 规则走出 `[node, offset]`；普通块与表格格共用。
3. 新增 DOM 刷新辅助 `refreshBlockNode(blockId)`：重建单个块的 `innerHTML`/`_key` 并更新其 active 类，不调用全局 `render()`，用于切换/退出编辑格。

### 2.2 表格状态与渲染

1. 全局状态 `let editingCell = null`（`{ blockId, row, col }`），同时维护 `editingCellKey()`。
2. `blockKey(block)`：追加当前表编辑格签名（仅表格块），确保切换单元格只重建目标表格块。
3. `decorate(block)` 最前面加表格分支（优先于 `needsPreview && !isBlockMarker` 的通用富块分支）：
   - `const table = parseTable(raw)`；若 `!table` → 走旧的双态回退。
   - 调 `previewMarkdown(raw, 'table', { doc })` 得到清理后的表格 HTML；若不含 `<table>`（markdown-it 未按表格渲染）→ 走回退。
   - 用 `<template>` 解析预览 HTML，给 `<table>` 加 `table-wysiwyg` 类；外层仍输出 `<div class="block-preview task-body table-preview" contenteditable="false">…</div>`（保留现有 CSS 与测试选择器 `.block-preview table`）。
   - 若当前块是编辑格：按 `table.rows[row].cells[col]` 找到对应 `th/td`（`thead tr` 行 0、`tbody tr` 行 `r-1`、`cellIndex`），替换其 `innerHTML` 为
     `<span class="cell-editor is-editing" contenteditable="true" data-row="${row}" data-col="${col}" data-start="${cell.start}">${renderInline(cell.text, doc) || '<br>'}</span>`。
     注意 `data-start` 必须用规范化后的格 `start`（若 raw 非规范，`parseTable` 的 `start` 与渲染列定位仍以 raw 行为准；DOM 行定位以表头列数为准）。
   - 其余单元格保持 markdown-it 渲染（KaTeX/脚注/链接引用不变）。
4. 回退分支：仍输出现有 `.block-source + .block-preview` 双态，但 M2 改掉 `enter()` 与 `indentSelection()` 的旧表格分支（见 2.4），保证回退态也不会写入畸形行。

### 2.3 映射、读取与导航

1. `editableRun`：保持普通块语义；新增 `cellRun(blockEl)`（返回当前 `.cell-editor` 或 null），不要把表格塞进 `editableRun` 以免影响 `blockLength` 等现有假设。
2. `inlineMarkerRanges(blockEl)`：表格块时遍历 `.cell-editor`，把每个 `.syntax-mark` 的 `data-at/data-end` 加上 `Number(cellEditor.dataset.start)` 作为块 raw 坐标返回；普通块路径不变。`readBlock` 的 `.syntax-mark` 文本计入规则同样适用于 cell run。
3. `point(node, offset)`：
   - 把 `if (el.closest('.block-preview')) return null;` 改为仅对**非** `.cell-editor` 的预览内容返回 null。
   - 命中 `.cell-editor`：`blockIndex/prior` 同普通块；`base = Number(run.dataset.start)`；`visible = visibleBefore(run, node, offset)`；用 `inlineMapForRun(run, base, block.raw)` 换算（bias 用 `markerSide(node, offset, run)`）；返回 `prior + sourceOffset`。
   - 预览里非编辑格不产生有效光标，返回 null。
4. `domPoint(pos)`：
   - 表格块分支：用 `parseTable(block.raw)` 与当前 `editingCell` 确认目标格。目标偏移落在编辑格的 `[start, end]`（含端点）→ `walkRun(cellEditor, offset - start)`；落在格间管道/换行/分隔行 → 钳到最近格边界（无编辑格时不要进入只读格，返回表格块边界，待 `restore` 先同步状态）。
   - 如果表格在 `editingCell` 为空的情况下被要求定位某偏移：`restore` 先按选区同步编辑格并刷新 DOM，再调 `domPoint`（见 2.5），避免定位到不存在的 `.cell-editor`。
5. `readBlock(node)`：
   - 在通用 walk 前加表格分支：取 `block`；若节点内有 `.cell-editor` 且 `editingCell` 指向该块：用 `readBlock(cellEditor)` 取出格内容源文本（转换换行为空格），`updateTableCell(block.raw, row, col, text)`；失败则返回 `block.raw`。无编辑格直接返回 `block.raw`（绝不从整表 DOM 反推源）。
   - `withMarkers`：表格块无块前缀，保持返回 `text`；显式加守卫防止误加前缀。
6. `restore(sel, opts)`：
   - 设 `activeId` 后、`updateActive()` 前调用 `syncTableEditingCell(sel.f)`：`locate` 目标块；若为合法表格 → 取包含该偏移的格作为 `editingCell`；否则清空。状态变化时刷新旧/新两个表格块的 DOM（`refreshBlockNode`），随后 `updateActive` 标 active，再 `focus/domPoint/setBaseAndExtent`。
   - 注意搜索跳转、AI 提案定位、文档恢复、撤销都会走 `restore`，自动进入对应编辑格，不能只覆盖点击路径。
7. `syncEditorSelection()`：拿到有效 `s` 后也调用 `syncTableEditingCell(s.f)`（点击别块/方向键移出时退出编辑格），保持 `revealedId`/`notifyRender` 行为。
8. `editor.addEventListener('blur')`：若 `editingCell` 非空 → 清空并刷新对应表格块（不重新 render 全文），保留 `activeId=null; updateActive()`。
9. `blur` 后点击表外：`mousedown` 默认路径移动选区会触发 selectionchange → 上述同步兜底；若选区未变，`editor.blur` 处理。

### 2.4 输入与结构修复

1. `mousedown`（约 2379 行）：
   - 目标在 `.cell-editor` 内 → 直接返回，让浏览器在可编辑格内原生放光标；不拦。
   - 目标在 `.table-wysiwyg th/td`（非编辑格）→ `event.preventDefault()`；由 `event.target.closest('.block')` 找块，`closest('tr')` 判定 `row`（`thead` 为 0，`tbody` 取 `tr.rowIndex` 或按 tbody 顺序 +1），`cell.cellIndex` 为 `col`；构造格终点偏移 = `prevBlocks + cell.end`，调 `restore({a:pos,f:pos})` 进入该格（`restore` 同步 editingCell）。用 `parseTable` 校验 row/col 越界时安全忽略。
   - 其他 `.block-preview` 继续走原逻辑；表格预览不再触发「跳到块起点」。
2. `beforeinput`（约 1293 行起）：
   - 先求 `cellCtx = cellContextAt(event.target)`（最近 `.cell-editor` 对应块/格/`cellStart`/`cellEnd`，供分支判定；不要只依赖 `event.target`，合成选区可能落在子 span）。
   - `insertParagraph` / `insertLineBreak`：命中 cellCtx → `preventDefault()`；`insertParagraph` 语义见下 `enter()`；`insertLineBreak` 无动作（格内不产生 `\n`）。
   - 塌陷 `deleteContentBackward`：若 `s.start <= cellStart` → `preventDefault()` 无动作；否则沿用现有标记区间退格逻辑（`inlineMarkerRanges` 已含该格、码点删除规则不变），但跳过「块首合并」判断（块首 `p.offset===0` 不得触发）。
   - 塌陷 `deleteContentForward`：若 `s.start >= cellEnd` → `preventDefault()` 无动作；其余沿用现有前删逻辑并限制不越过 `cellEnd`。
   - 非塌陷选区替换/删除：走现有分支 `replace(s.start,s.end,...)`；`range()` 已用 `inlineMarkerRanges` 做标记解包钳位，单元格内成对标记行为与普通块一致。
   - `insertText`：走现有 `replace`；保持 `beforeSelection`/`typing` 历史语义。
   - `historyUndo/historyRedo`：不变，`restore` 负责回到正确格。
3. `enter(soft)`（约 1204 行）：
   - 删除旧的 `if (block.type === 'table') { ... }` 整段扫描/插入逻辑。
   - 若光标命中编辑格（用 `cellContextAt(selection()/domSel)`）：`soft` 无动作；否则移动到同列下一行：已有下一数据行 → 定位该格内容末尾；已是最后数据行或表头且无数据行 → `insertTableRow(block.raw, 当前行)`（表头时 afterRow=-1），`apply` 新整篇 + 定位新格；保持一次历史步。
   - 保留 `headerLike`（段落里手打 `| a | b |` 表头行时 Enter 只换行）逻辑，供 `web-typing.cjs` 手打表格路径使用。
   - 表格回退态（非合法表格源码）命中 `block.type==='table'`：只允许在最后一个数据行行尾追加合法等列行；其他位置 `preventDefault()` 无动作，绝不向表头/分隔行间插行。
4. `indentSelection(outdent)`（约 1535 行）：
   - 删除旧的 `indexOf('|')` 扫描分支；若命中表格块（编辑格或回退源码）→ 委托 `moveTableCell(outdent ? -1 : 1)`：
     用 `parseTable` 得列数与行数，按「表头行→数据行」线性顺序找当前格；前进越界（最后一格）→ `insertTableRow(raw, lastRow)` 追加行并定位新行第一格；后退在首格 → 无动作。源偏移一律用 `cell.start/end` + 前序块偏移计算，不扫 `|`。
   - 普通列表/段落缩进逻辑不动。
   - `keydown` 的 Tab/Shift+Tab 处理若直接调用 `indentSelection`，自动获得新语义；若另有 Tab 分支，确保命中表格时同样走 `moveTableCell`。
5. `paste`：选区命中 cellCtx 时，`text/plain` 的 `\r\n?`/`\n` 替换为单个空格后再 `replace`；图片粘贴行为不变（不往格内插多行）。
6. IME：`compositionend` 的 `storeDOM()` 经 `readBlock` 表格分支只提交当前格。检查 `input` 事件在组合结束后的延迟提交不会把非编辑格 DOM 当源（`readBlock` 分支保证）。新增 `tests/web/table_wysiwyg_test.py` 中用 `Input.imeSetComposition` / `insertText` 的 Chromium 级模拟用例；真实中文输入法列 `docs/ime-checklist.md`。

### 2.5 样式（`web/styles.css`）

- `.table-wysiwyg` 的表格外观沿用 `.block-preview table`（若选择器范围不同，补充同等规则，避免视觉变化）。
- `.cell-editor { outline: none; display: inline; cursor: text; }`；空格的 `br` 保持可聚焦；活动格可用轻微背景/内阴影但不改变列宽（避免表格跳动）；`th/td` 在 `.table-wysiwyg` 内 `cursor: text`。
- 语法标记可见性：`#editor .table-wysiwyg .syntax-mark { display: none; }`，`#editor .table-wysiwyg .cell-editor.is-editing .syntax-mark { display: inline; }`（放在现有 `.block:not(.active) .syntax-mark` 规则之后覆盖；确保非活动表格也不露标记、活动表格只有当前格露标记）。
- 回退态的 `.block-source` 样式保持不动（仅异常表使用）。

### 2.6 测试计划

1. 新增 `tests/web/table_wysiwyg_test.py`（登记到 `AGENTS.md` 清单与 `.github/workflows/web.yml` 循环），覆盖：
   - 只读加载：原 `advanced_test.py` 表格加载断言（对齐、`a|b`、`**bold**`、KaTeX 数量、md 不变）保持或迁移；`.block-preview table` 仍存在；首行 th 数量与 model 一致。
   - 点击 B2 单元格：表格仍为 1 张、`.cell-editor` 位于该格；输入 `X` → md 含 `| B2X |` 且表头列数不变、`preview tr` 行数不变（复现原 P0-1 的回归）。
   - 点击任意格不再跳到块起点：光标输入内容落在该格。
   - Enter：表头格、首数据行、中间数据行、末数据行；断言表头不被拆块、分隔行不被插入占位、末行追加 `|   |   |   |`；连续 Enter 两次行为稳定；撤销恢复原文 + 光标仍在对应格。
   - Tab / Shift+Tab：从第 1 格开始逐格遍历（跳过分隔行）、末格 Tab 补行并进入新行首、首格 Shift+Tab 无动作、工具栏缩进/退格按钮同语义；含转义 `\|` 的表格不被当成多列。
   - 边界删除：格首 Backspace、格尾 Delete 不改 raw；格内退格删的是可见字符，不吞 `**` 半边；`**粗**` 内退格按既有语义解包（一次一层可撤销）。
   - 行内格式：格内选中文本点加粗（或既有快捷键）→ md 加 `**`，单元格 DOM 可见 `<strong>`，失焦/切格后 markdown-it 仍渲染 `<strong>`；链接/行内代码同理抽查；含 `$x^2$` 的格非编辑态仍有 `.katex`，编辑态显示 `renderInline` 结果（M2 允许显示 `$x^2$` 原文，M4 升级为原子，测试在 M4 改断言）。
   - 粘贴多行文本进格 → 换行清洗为空格，不破坏表格行数。
   - 编辑格失焦/点其他块 → `.cell-editor` 消失、表格恢复渲染，md 保持已提交内容。
   - 回退：非法表格（表头/分隔行列数不一致且 markdown-it 不渲染为表）仍显示 `.block-source`，进入后按 Enter/Tab 不产生畸形源（只允许安全无动作）。
   - 撤销/重做：输入、Enter 补行、Tab 补行各为一步；重做后 DOM 与 md 一致。
2. 改写 `tests/web/advanced_test.py` 的表格编辑段（约 37-43 行）：
   - 保留「加载 → 预览、对齐、格式、转义管道、KaTeX、md 精确」断言。
   - 旧的「点击表格进入源码、Ctrl+End 插入 `!` 后 md 以 `!` 结尾」改为新契约：点击某格编辑并提交，失焦后仍是表格；md 精确等于更新后的规范表。
   - 旧的「表尾 Enter → `\n|   |   |   |`」与「offset 2 Tab → `|NEW`」按新语义改写：在末格或末行触发 Enter/Tab 补行，结果等价且表格有效；随后撤销恢复原文。
3. 检查其余套件对表格的依赖：`tests/web/v04_test.py:293,308`、`v05_test.py:215-222`（只读表格里的链接/脚注）应继续通过；`web-typing.cjs` 手打表格路径（段落 headerLike + separator 成块）不应受 `enter()` 表格分支删除影响。`tests/web-typing.cjs` 第 121-163 行保持现有断言，必要时补一条在表格块内键入的断言。
4. 帮助/文案：`web/index.html:58` 帮助里「点击复杂块编辑原文，离开后预览；……表格中 Tab / Shift+Tab 移动，Enter 续行」改为描述新表格行为并保留代码/公式/HTML 仍为源码编辑的真实说明；`web/index.html:47-48` 工具栏 title 若仍说「下一个表格单元格」与新 Tab 一致则保留，不一致则改。检查 `web/app.js` 默认示例文档（SAMPLE）里「点击表格可编辑原文，移开光标后恢复预览」等文案并更新；确认是否有测试断言这段示例文本（若有，同一变更更新）。
5. 门禁与实测：
   - `npm run check && npm test`
   - `npm run test:typing`
   - 启动本地静态页（`python3 -m http.server 4173 --bind 127.0.0.1 --directory web` 或 Playwright 自带），跑 `tests/web/` 全量 25+ 套件 + 新套件；记录结果。
   - 可用图形会话时 `npm run test:desktop`；不可用则如实说明未跑。
   - 手工/脚本检查宽表（10 列以上）点击与 Tab 不折行、不横向跳动。
6. 复审：按 `AGENTS.md` 走对抗性复审（干净上下文代理只看 diff + AGENTS + 验证矩阵），重点看表格边界、回退、IME、撤销、焦点。

### 2.7 完成标准（M2）

- 五大 P0 路径在浏览器实测中不再损坏表格（测试固化）。
- 合法表格从不显示整块 `.block-source`；点击任意格就地编辑，其余格保持渲染。
- 加载/失焦不改 raw；普通键入/粘贴原地只改目标格、保留其余格原文；结构键与 IME 回读经模型写回落盘，只规范化目标表且始终生成合法 GFM 表格。
- 机器门、`test:typing`、网页回归（含新套件）全绿；文档/帮助与行为一致。

---

## M3：表格结构命令 + 普通块编辑态装饰修复

### 3.1 表格结构命令

1. `web/model.js` 纯函数 + 单测：`deleteTableRow`、`insertTableColumn`、`deleteTableColumn`（至少保留 1 列）、`setTableColumnAlign` / `cycleTableAlign`。行为边界：删光数据行只留表头 + 分隔行；删列同步删每行该列与分隔行对齐格；插入列补空格并在分隔行插 `---`。
2. `web/app.js`：进入表格编辑态时暴露上下文命令（沿用工具栏分组，M3 评审确定入口形态）；每个命令调 `replace` 更新整表 raw 并定位合理的新格（如删当前行后定位到同列下一行/上一行；删列后定位相邻列）。
3. 测试：每命令一个 Playwright 用例（含表头/首尾行列边界、单列禁用、撤销一步恢复）；模型单测覆盖空行/空列/对齐保留。

### 3.2 普通块活动态装饰修复

- 复现：光标进入列表项/任务项/引用时，`::before` 圆点与 `.task-box` 因 `.list.active:before{display:none}`、`.list.active{padding-left:0}`、`.task:active .task-box{display:none}`（`web/styles.css:1,24`）及 `.mark-revealed` 仅由 `stripBlockMark` 设置（`web/app.js` 约 1290）而消失。
- 修复：活动态默认保持块级标记可见（块标记本身就是 `contenteditable=false` 装饰，`point()` 已按 `contentNode().start` 偏移），删除隐藏规则与一次性 reveal 依赖，或至少保证 `.task-box`/圆点/引用线在活动态持续可见；核对 Backspace 在块首仍触发 `stripBlockMark` 的既有语义（`revealedId` 可仅作“刚删除后短暂停留”用途或清理）。
- 测试：`tests/web/` 增补列表/任务/引用活动态标记可见断言 + 现有 `inline_marker_*`、`issue52_*` 回归。

门禁同 M2。若 3.2 要抢在 M2 前修，可拆成独立小变更，但不得与表格核心改动混在同一 diff 里增加复审面。

---

## M4：行内原子化（普通块不再整块变富块）

1. 拆 `needsPreview`（`web/renderer.js:269-271`）：
   - 新增/改名 `isRichBlock(block)` 仅按块类型与块级结构（`code/table/math/html/hr`）判定。
   - 普通块不再因行内正则命中被判为富块；`decorate()` 中通用富块分支只对真富块生效（表格已有专用分支）。
2. 行内渲染源区间化：
   - 在 `web/model.js` 的 `renderInline`（或 `web/renderer.js` 导出、保持单一实现）加入原子节点：行内数学（`$...$`、`\(...\)`，正则与 `renderer.js` 的 `inkMath` 规则对齐，产出 KaTeX HTML 的原子容器）、图片（`imagePlaceholder` 外包原子壳，`data-at/data-end` 指向完整 `![alt](src)` 源区间）、内联 HTML（DOMPurify 白名单后包原子，禁用脚本/事件/危险 URL 不变）、HTML 实体（渲染字符 + 数据区间）。
   - 原子节点契约：`contenteditable=false`，`data-at/data-end` 相对 renderInline 入参字符串；`.syntax-mark` 视为同一类原子/标记并纳入统一 `inlineMapForRun`。
   - `visibleBefore` 已跳过 `.syntax-mark`，需同样跳过所有 `[data-at]` 原子内文本；`point/domPoint/readBlock` 的区间逻辑复用现有 implementation，不再为 Math/图片单开特例。删除/退格把原子按整块处理（跨过或成对解包），`readBlock` 从原子 `data-raw`/源区间恢复源文本（不依赖渲染后的 KaTeX 文本）。
   - 调整含行内特殊语法的标题/列表/引用：`isBlockMarker` 不再因 `needsPreview` 误伤，块前缀继续装饰，内容走行内 run（修复 `# 关于 $x^2$ 的标题` 显示 `#` 原文与 `\*转义\*` 整段富块）。
3. 表格活动格升级：若 M2 活动格用 `renderInline` 且已支持原子，则活动格内公式/图片直接显示原子（可补 `table_wysiwyg_test.py` 断言：活动格 `.katex` 出现）。
4. 测试：
   - 新/扩充套件（建议 `tests/web/inline_atomic_test.py` 并登记 CI；或在 `advanced_test.py` 分节，但独立套件更清晰）：
     - 段落含 `$x^2$`：打开即渲染 `.katex` 且段落不是 `.rich-block`，无 `.block-source`；在公式前后逐字符输入、删除；公式作为整体被退格/删除；撤销重做；`md()` 逐字节正确。
     - 标题含公式：`#` 是 `.block-mark` 装饰，内容可编辑，LaTeX 源不被破坏。
     - 列表/任务含公式或图片：圆点/复选框可见，渲染存在，切换完成状态不破坏行内原子。
     - 渲染的转义段落 `\*不是斜体\*` 打开即可编辑（非富块），删除转义标记后行为正确。
     - 图片占位 + `enhanceImages` 解析仍走原安全策略；复制/剪切含原子的选区得到源 Markdown 文本；AI 提案替换含原子的范围后 DOM 正确。
     - HTML 实体、内联 `<mark>` 原子在活动/非活动块渲染与编辑映射。
   - 回归现有 `inline_marker_stage1/decoration/map`、`issue52*`、`advanced_test.py` 中反斜杠/实体/HTML 段落断言（它们原先期望 `.block-preview` 的，改为新渲染通路但可见结果不变）。
5. 跑 `npm run build:web`（若改 `web/renderer.js`），门禁同 M2。

完成标准：普通文本块在任何行内语法组合下都不整块退回 `.block-source`；原子节点编辑映射、删除、复制、撤销无损；安全过滤与图片策略回归全绿。

---

## M5：其余富块就地编辑与双态收尾

### 5.1 代码块

- `decorate()` 代码分支：保留 `<pre><code>` 高亮渲染（复用 `previewMarkdown(raw,'code')` / `highlight` 管线），围栏行与语言串改为装饰/控件；正文区域作为可编辑 run（`pre` 内 `<code contenteditable>` 或等价宿主），`point/domPoint` 只映射围栏内正文（`data-start` 为正文在 raw 中的起点）。
- `readBlock` 代码分支：用原围栏/语言 + 编辑后的正文重建 raw，保留尾部换行；空正文用填充 BR；`enter()` 插入 `\n`，Tab 插入两空格。
- 现有测试：`web-typing.cjs` 围栏测试、`advanced_test.py` 代码高亮/编辑、`issue52*` 中代码块断言保持语义（若断言了点击显示 `.block-source` 则改新契约）；新增代码块就地编辑 Playwright 用例（点击块内正文直接输入、语言串装饰、退出与撤销）。

### 5.2 公式块

- 渲染态保持 KaTeX；点击进入块内 TeX 编辑宿主（仅公式体，定界符为装饰，`data-start` 指向公式体）；输入实时更新预览（保持 `data-live` 类似机制或块级重渲染）；失焦恢复纯渲染。兼容 `$$`、`\[...\]` 多行与空公式。
- 测试：点击公式体编辑、修改后 KaTeX 更新、md 无损、切换 `$$`/`\[` 格式不丢定界符、撤销。

### 5.3 HTML 块

- 保持 DOMPurify 渲染与 `details/summary` 点击；提供显式「编辑源码」子模式（块内只读渲染 + 可编辑源代码区，或经评审选择的排布），输入时保留安全的实时预览；非编辑态不出现源码。
- 不改安全清洗配置；现有 `advanced_test.py` HTML 安全用例（脚本/事件/嵌入/CSS/URL/DOM clobbering）必须在新路径下继续通过（把编辑入口显式打开后再检查）。
- 测试：进入 HTML 块不直接显示 raw；切换源码子编辑后编辑 `mark/details`，离开渲染更新，危险内容仍被过滤且 md 原样保存。

### 5.4 水平线与收尾

- `hr`：保持原子渲染块，方向键/删除不损坏相邻块；不提供源码编辑入口（除源码视图）。
- 清理：
  - 删除旧 `enter()`/`indentSelection()` 中已不再可达的表格源码分支与未使用的 `revealedId` 逻辑（若 M3 已清则跳过）。
  - `web/app.js` 帮助/示例/`README.md`/`docs/windows.md` 中「复杂块点击后编辑原文」「不是完整的所见即所得表格编辑器」等旧描述全部更新为最终行为，并明确 HTML 块与多单元格操作等真实边界。
  - `docs/ime-checklist.md` 增补表格单元格、代码块、公式编辑、HTML 源码子编辑条目；完成真机可测项并如实记录未测项。
  - 跑全部门禁：`npm run check && npm test`、`npm run test:typing`、全部 `tests/web/*`、`npm run test:desktop`（可用时）、移动回归 `npm run test:mobile`（若环境允许）；保留测试结果。
  - 最终对抗性复审 + 人工四处检查（按 `AGENTS.md` 流程）。

---

## P0/P1 修复映射（来源：2026-12-22 内核审计）

| 编号 | 缺陷/缺口 | 修复里程碑 | 验证方式 |
|---|---|---|---|
| P0-1 | 点表格任意格后输入落到块起点，表头列数错、表格退化为管道符正文 | M2 2.2/2.3/2.4 | 点击 B2 输入 X，表头 3 列、表格仍 1 张、md 对应格更新 |
| P0-2 | 表格块起点 Enter 插畸形表头行 | M2 `enter()` | Enter 从块首（表头格）进入数据行/建合法行，不写畸形表头 |
| P0-3 | 表头行尾 Enter 在表头与分隔行之间插占位行、拆表 | M2 `enter()` | 表头 Enter 后原表头保持同块且表格有效 |
| P0-4 | 数据行中间 Enter 截断行并插畸形行 | M2 `enter()` | 数据行任意格 Enter 不向格内写换行，只按行下移/末行追加 |
| P0-5 | Tab/Shift+Tab 扫裸 `|`、落分隔行、跳过首格、末尾不补行、转义判断错误 | M2 `indentSelection`/`moveTableCell` | 全栅格遍历、跳过分隔行、末格补行、首格后退无动作、`a\|b` 单列计数正确 |
| P0-6 | 表格编辑态等宽源码任意折行、无预览 | M2 渲染网格取代整块源码 | 宽表 10+ 列点击/Tab 不折行 |
| P1-1 | 段落含 `$...$` 整段变富块原文 | M4 行内原子 | 段落保持非富块、公式 `.katex` 可见且可编辑 |
| P1-2 | 含公式标题点击显示 `#` 原文 | M4 `isBlockMarker` + 行内原子 | `#` 为装饰，标题内容可编辑 |
| P1-3 | 含转义段落打开即富块 | M4 `needsPreview` 拆分 | `\*不是斜体\*` 打开即渲染可编辑 |
| P1-4 | 活动列表项隐藏圆点、任务项隐藏复选框 | M3.2 | 活动态标记/复选框可见，退格块首语义保持 |
| P1-5 | 行内图片/HTML/实体无法在普通块编辑态保真 | M4 原子节点 | 原子编辑/删除/复制/安全过滤测试 |
| P1-6 | 代码/公式/HTML 块编辑时整块源码替换渲染 | M5 就地编辑宿主 | 各块就地编辑 + 渲染保持可见 + 现有安全/输入测试 |

## 每个里程碑的提交与评审检查表

- [ ] 设计文档中对应契约已实现，无未记录的行为差异。
- [ ] 新增/修改的测试覆盖正向、边界、回退、撤销；旧契约测试在同一变更内更新。
- [ ] `npm run check && npm test` 通过（日志留档）。
- [ ] 相关浏览器回归通过；新套件已登记 `AGENTS.md` 与 `.github/workflows/web.yml`。
- [ ] 改了 `renderer.js`/依赖时已 `npm run build:web`（不改生成物入库）。
- [ ] 文档/帮助文案仅描述已实现的真实行为。
- [ ] 无未经同意的分支/worktree/commit/push/merge。
- [ ] 由干净上下文代理做对抗性复审，findings 修复或如实记录。

## 建议执行顺序与停点

1. M0（已落文档）→ 维护者确认方向与默认落点（当前 `main`、不 commit）。
2. M1 + M2 作为第一批实现（M1 纯函数单独可合；M2 依赖 M1）；M2 完成即解决所有 P0，可先交付一个真正可用的表格 WYSIWYG 切片。
3. M3（表格结构命令 + 活动态装饰修复）作为第二批。
4. M4（行内原子化）作为第三批，改动面最大，先写 `inline_atomic_test.py` 再改实现。
5. M5（代码/公式/HTML + 收尾）作为第四批，最后统一下线双态并更新全部文档。
6. 每批结束停下来给维护者做真机/人工抽查，再进入下一批；不一次性把 M1–M5 堆成一个巨大 diff。