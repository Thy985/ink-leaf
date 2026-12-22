# 设计：WYSIWYG 内核渐进迁移与修复

- 日期：2026-12-22
- 状态：已定方向，分阶段实施
- 关联计划：`docs/superpowers/plans/2026-12-22-wysiwyg-migration-plan.md`
- 决策：推翻 2026-11 将「完整 WYSIWYG 表格编辑」列为非目标的决定；目标升级为**编辑态保持渲染的所见即所得内核**。

## 背景与事实

当前内核不是 WYSIWYG，而是「线性源码 + 非激活态整块预览」双态：

- 普通块只做到 Typora 式半所见即所得：非活动块隐藏 `.syntax-mark`，活动块显示 `**`、`# `、`- ` 等标记（`web/styles.css:5`）。
- 富块（`table/code/math/html/hr`）以及只要含 `$...$`、`![](...)`、HTML 标签、HTML 实体或反斜杠转义的普通块，都会被 `needsPreview()`（`web/renderer.js:269-271`）判成整块富块；激活时整段替换为 `.block-source` 原文（`web/styles.css:31`）。
- 表格没有结构化模型：`parseBlocks` 只存 `raw`（`web/model.js:49-53,84-121`）；DOM 文本与源字符逐字对应这一假设贯穿 `readBlock/withMarkers/point/domPoint/editableRun`（`web/app.js:107,130,163,275,361`）。
- 2026-12-22 实测（Chromium + 静态页）确认，当前表格「点击编辑原文」路径存在会直接破坏文档的 P0 缺陷：
  1. 点任意单元格后光标落在表格块起点；直接输入会插到表头行首，表头列数与分隔行不匹配，表格退化为管道符正文。
  2. 表格块起点按 Enter 会插入畸形表头行 `|   || 列一 | ... |`。
  3. 表头行尾 Enter 在表头与分隔行之间插入 `|   |   |   |`，原表头被拆成独立段落。
  4. 数据行中间 Enter 会截断该行并插入畸形行。
  5. `Tab/Shift+Tab` 只是在全文找裸 `|` 字符（`web/app.js:1535-1544`）：会落到分隔行、跳过首格、末尾不补行，转义管道只看前一个反斜杠。
  6. 活动态 `.block-source` 是等宽 `pre-wrap` 文本，宽表任意折行，无实时预览。
- 其他已确认缺口：段落输入一个 `$x^2$` 就整段变富块原文；含公式的标题点击后显示带 `#` 的原文；含转义的段落从打开起就是富块；活动列表项隐藏圆点、活动任务项隐藏复选框（`web/styles.css:1,24` + `.mark-revealed` 仅由 `stripBlockMark` 触发，`web/app.js:1290`）。

结论：问题不是几个交互 bug，而是「富块只能整块退出渲染」这一内核假设。本设计不推翻既有安全、历史、模型边界，只把**编辑宿主**从「整块一个线性 run」扩展为「块内可切换的多个 run / 原子节点」，并让表格成为第一个完整迁移对象。

## 决定与边界

### D1 目标形态

**所见即所得 = 编辑中的元素保持其渲染形态。**

- 表格：始终渲染为表格网格；光标所在单元格成为编辑宿主，其他单元格保持渲染结果（含 KaTeX、链接、脚注）。
- 普通文本块（段落/标题/列表/引用）：不再因为行内公式、图片、内联 HTML、实体或转义而整块退回源码；块标记继续是装饰，行内富内容作为原子节点留在文本流中。
- 代码块/块公式/HTML 块：渲染态保持可见，编辑发生在块内就地宿主中（见 M5 具体取舍）。
- Markdown 源码仍是单一事实来源（`blocks[].raw` / `text()`）；DOM 只是它的视图与光标宿主；所有修改仍经模型 `replace/apply` 与既有 undo/redo、提案、持久化流水线。

### D2 非目标（本期及可预见阶段）

- 不做多单元格区域选择、跨单元格复制粘贴、公式计算、合并单元格等电子表格能力；第一阶段只保证单格编辑、线性导航与必要结构操作。
- 不允许把任意 HTML 直接交给浏览器 `contenteditable` 原生编辑；HTML 块只做「安全渲染 + 受控源码子编辑」。
- 不新增第二份 Markdown 解析器/渲染器；不改变文档格式、本地优先、DOMPurify/图片安全策略、受限桥接。
- 不引入富文本编辑器依赖或新的运行时框架；沿用 `web/model.js`（纯函数）+ `web/app.js`（内核编排）+ `web/renderer.js`（预览渲染）。

### D3 内核契约（本设计的核心不变量）

1. **单一映射入口**：可见 DOM ↔ 源偏移只能经渲染期记录的区间换算（现有 `.syntax-mark[data-at][data-end]` 思路）。禁止从 DOM 文本反推 Markdown 源，禁止用 `|` 字符扫描猜表格结构。
2. **Run**：最小可编辑宿主，其输入字符串与一段连续源区间一一对应。普通块是 `.block-content` / `.task-body`；表格单元格是 `.cell-editor`，带 `data-start`（该格内容在块 raw 中的起点）。映射公式：`块内位置 = run.base + visibleBefore(run) 经该 run 的标记映射`。
3. **原子节点**：`contenteditable=false`，`data-at/data-end` 记录其在所属 run 入参字符串中的源区间；光标落在内部时吸附到前/后半侧；退格/删除跨过原子节点时必须处理成「删可见字符」或「解包整对标记」，不得啃掉半个原子（直接复用 `web/app.js` 现有 `inlineMarkerRanges`/`pairForBackward` 语义）。
4. **块适配器**（内部函数分派，不造框架）：每种块类型/渲染族向既有内核函数提供五件事：
   - `decorate(block, ctx) -> html` 与 `blockKey(block, ctx)`（影响 DOM 的编辑状态必须进 key，例如当前编辑单元格）；
   - `point(blockEl, node, offset) -> blockRawOffset | null`；
   - `domPoint(block, blockEl, rawOffset) -> [node, offset]`；
   - `read(blockEl) -> raw`（供 IME/原生输入回读，且必须只替换被编辑的最小单元）；
   - `inlineMarkerRanges(blockEl)` 与按键/输入语义（Enter、Tab、边界删除、paste 清洗）。
   普通块继续走现有路径（可视为默认适配器）；先落表格适配器，再落行内原子与代码/公式/HTML，避免一次性重写 `app.js`。
5. **编辑状态由选区派生**：`editingCell` 等状态必须与当前模型选区同步（`restore()` / 选区同步统一维护），不允许点表格一个位置、光标却在另一个模型偏移的双轨状态。
6. **失败即回退，不得损坏**：块适配器渲染前先校验（如 `parseTable` 成功且 `previewMarkdown` 确实产出表格）。校验失败或结构不受支持时，该块退回现有 `.block-source/.block-preview` 双态，但 Enter/Tab/点击守卫仍不得在表格源码中插入畸形行/列。回退只限单个块，不影响其他块。

## 表格编辑契约（M1–M3）

### T1 纯模型（`web/model.js`）

新增无依赖纯函数（并入既有 `model.js`，不另起解析模块）：

- `parseTable(raw)`：返回 `{ aligns, rows }`；`rows[0]` 为表头，其余为数据行；每格 `{ text, start, end }`，`start/end` 是**去首尾空白后**的格内容在整块 `raw` 中的源区间。按未转义 `|` 分列（其前连续反斜杠为偶数才算分隔符，`a\|b` 保持一格）；列数以表头为准，短行补空格、长行截断并丢弃多余格；对齐由分隔行每格 `:---` / `:---:` / `---:` / `---` 决定。首行不是表头或第二行不是 `TABLE_SEPARATOR_RE` 时返回 `null`。
- `serializeTable({ aligns, rows })`：规范输出 `| 格 | 格 |` + 分隔行 + 数据行，与现有测试里的格式逐字节一致（`| :--- | :---: | ---: |`）；空表返回 `''`。
- `updateTableCell(raw, row, col, text)`：只规范化被编辑的那张表；其余块 raw 不动。
- `insertTableRow(raw, afterRow)` / `deleteTableRow(raw, row)`（M3 再加列操作）；`afterRow` 不能落在分隔行——行索引只含表头与数据行。删除到 0 列或删光数据行时的语义在实现前用单测锁定（默认：删除最后一行数据后保留表头 + 分隔行，表格仍有效；删列仅允许 ≥1 列，否则命令禁用）。

关键取舍：

- **加载不重写**：只打开/失焦不修改表格 raw，`md()` 必须与输入逐字节一致（现有契约）。普通键入/粘贴直接替换目标格在 raw 中的源区间，不重排其余格；结构键补行与 IME 回读经 `updateTableCell` / `insertTableRow` 模型序列化规范化目标表。规范化格式固定，让结构写回后的短行/长行、空单元格、转义管道始终合法。
- `renderInline(cell.text, doc)` 负责编辑格渲染；非编辑格仍用 `previewMarkdown(raw, 'table', { doc })`，从而保留单元格内 KaTeX、脚注、链接引用等富渲染。两者对同一格内容的可见结果应一致（单测 + 浏览器断言 `**粗**`、`a\|b`、`$x^2$`）。

### T2 渲染与状态（`web/app.js`、`web/styles.css`）

- `decorate(block)` 对合法表格先走渲染预览，再在 `<table>` 上加 `.table-wysiwyg`，`<div class="block-preview table-preview" contenteditable="false">` 包裹；当 `editingCell.blockId === block.id` 时，用 DOM 模板把第 `row` 行第 `col` 列单元格内容替换为：
  `<span class="cell-editor" contenteditable="true" data-row data-col data-start="格内容源起点">${renderInline(cellText, doc)}</span>`，
  空格补 `<br>` 作为光标宿主。行定位：`thead tr` 为行 0，`tbody tr` 依次为 1..n；列用 `cellIndex`。分隔行永不显示。
- 只有活动单元格是 `contenteditable=true`，表格其余部分不可编辑；同一时刻至多一个 `.cell-editor`。
- `editingCell = { blockId, row, col } | null`；`blockKey` 纳入表格当前编辑格，使 `render()` 只重建这张表；`restore(sel)` 与选区同步按 `locate(sel.f)` 自动进入/离开/切换编辑格，并刷新受影响表格块的 DOM，不全局重建文档。
- 焦点单元格内语法标记可见性由 `.cell-editor.is-editing .syntax-mark` 控制；非焦点单元格不显示标记（与现有非活动块一致）。CSS 保持表格预览外观不跳动；编辑格 outline 不改变列宽。
- `.table-wysiwyg` 内点击：
  - 点未编辑的 `th/td`：`preventDefault()`，计算行列，进入该格编辑并聚焦（光标先落在格内容末尾；源文与渲染无法逐字符对位是已知取舍）。
  - 点当前 `.cell-editor` 内：交给浏览器做原生 DOM 光标放置，再由 `point()` 映射。
  - 点表格外：退出编辑格并恢复该格渲染，不改变文档。
- 回退：`parseTable(raw)` 为 `null` 或 `previewMarkdown` 结果里没有 `<table>` 时，保留现有 `.block-source + .block-preview` 双态，并套用 M2 的守卫逻辑。

### T3 映射与输入语义

- `point`：允许 `.cell-editor`（它在 `.block-preview` 内，现状 `point()` 会因 `.block-preview` 直接返回 null，必须显式放行该分支）；`visibleBefore(cellEditor)` + 该格标记映射 + `cellStart` + 前序块偏移。
- `domPoint`：表格块按 `parseTable` 找到包含目标偏移的格；在 `.cell-editor` 内按「先扣格起点、再走标记」定位；目标偏移落在管道/换行/分隔行上时钳到最近格边界，不把光标放进只读格。
- `readBlock`：表格块分支。无编辑格时返回 `blocks` 中原 raw（不读 DOM，避免丢失非编辑格的 KaTeX/标记源）；有编辑格时读取 `.cell-editor` 的源文本（`readBlock` 同样的 `.syntax-mark` 计入规则），用 `updateTableCell(block.raw, ...)` 只更新该格。`withMarkers` 不得给表格再加块前缀。
- `inlineMarkerRanges`：对表格块遍历 `.cell-editor`，以 `data-start` 作为该 run 的基址返回所有标记区间（全局块 raw 坐标），保证 `range()` 的钳位与成对标记解包在单元格内仍成立；`inlineMapForRun(run, base)` 从 `blockInlineMap` 抽出，供普通块与单元格共用。
- 键盘与输入：
  - 普通 `insertText`、格内选区替换：走现有模型 `replace`，无特殊复制粘贴 DOM 路径。
  - `Enter`：不向格内写 `\n`。从当前格移到同列下一行；已是最后数据行则追加一个等列空行并进入新格。表头行按 Enter 同样进入首个数据行（无数据行则先建一行）。
  - `Tab`：按表头行→数据行的栅格顺序进入下一个格（永远跳过分隔行）；在最后一格时追加行并进入新行第一格。`Shift+Tab` 反向；在首格无动作。工具栏缩进/退级按钮（`indentSelection`）在表格上下文同样委托给这套导航，不再扫裸 `|`。
  - 边界删除：光标在格内容起点按 Backspace、在格末尾按 Delete 一律 `preventDefault()` 无动作；不得合并块、删管道、删分隔行。格内其余退格/删除沿用标记区间逻辑，并按完整 Unicode 码点删除。
  - 粘贴：在格内把 `\r\n?` 与 `\n` 清洗为空格，保证不产生表格内换行；粘贴为单格内容。
  - 撤销/重做：全部经模型历史；一次单元格输入/结构操作是一个历史步，撤销后恢复整表 raw 与光标所在格。
  - 选区跨格/跨块：本阶段不可原生跨只读格选择；复制/剪切仅作用于当前编辑格内选区文本；跨格选择明确留待后续评估，不作为本期验收项。
- IME：组合输入期间不改 DOM；`compositionend` 后在 `storeDOM()` 中经 `readBlock` 表格分支只提交当前格，保留非编辑格的预览渲染，再 `render` + `restore` 回到该格正确偏移。加入 `docs/ime-checklist.md` 条目（真实中文输入法待真机复核）。

### T4 结构操作的界面范围

- 第一阶段（M2）只包含 UI 上必须的「追加行」：Enter 在末行、Tab 在末格。其余结构操作放 M3：
  - 行：在上/下方插入、删除当前行；
  - 列：在左/右侧插入、删除当前列（至少保留 1 列）；
  - 对齐：左/中/右/默认循环（更新分隔行对应格的冒号）。
- M3 入口沿用现有工具栏/快捷键风格，不新造悬浮菜单框架；具体按钮形态在 M3 计划评审时定（候选：进入表格时工具栏展示上下文「表格」组，或复用 `⋯` 菜单分组）。M2 不预埋 UI。

## 行内原子化与其余富块（M4–M5）

### I1 拆分「富块」与「行内特殊内容」

`needsPreview()` 现在把两件事混在一起：整块特殊类型（`code/table/math/html/hr`）与行内特殊语法（`$...$`、`\(...\)`、`![](...)`、内联 HTML 标签、HTML 实体、反斜杠转义）。M4 把它拆成：

- `isRichBlock(block)`：只由块类型/块级结构决定（代码、表格、块公式、HTML 块、水平线）。
- 普通文本块（段落、标题、列表、引用、脚注定义、链接定义）无论含什么行内语法，都走「块标记装饰 + 行内渲染 run」通路，不再整块退回 `.block-source`。

行内渲染 run 升级为统一渲染器（`renderInline` 扩展或由 `renderer.js` 提供等价的、带源区间的行内渲染函数；仍只有一份实现）：

- 现有 strong/emphasis/strike/code/link/link-ref/footnote-ref/escape 的 `.syntax-mark` 保持不变。
- 新增原子节点：行内公式（`$...$`、`\(...\)`，校验规则与 `renderer.js` 的数学规则一致，渲染为 KaTeX 输出，`contenteditable=false`，`data-at/data-end` 指向含定界符的源区间）、图片（`imagePlaceholder` 内核契约不变，仍只产 inert 占位，交给现有 `enhanceImages` 解析）、内联 HTML（经 DOMPurify 白名单后包成原子）、HTML 实体（渲染为字符，原子记录 `&...;` 源区间）。
- 映射复用 D3：`visibleBefore` 跳原子文本，`point/domPoint/readBlock/inlineMarkerRanges` 以 `data-at/data-end` 为准；原子内部光标吸附到两侧，整块删除按一个原子处理；复制/剪切/提案/保存仍从模型 raw 取文本。
- 表格活动单元格在 M4 完成后复用同一行内渲染器（活动格可显示 KaTeX 原子，不再短暂显示 `$...$` 原文）。

验收重点：`正文 $x^2$ 继续输入` 不再整段变富块；`# 关于 $x^2$ 的标题` 保持 `#` 装饰并可编辑；`转义 \*不是斜体\* 段落` 打开即渲染且可编辑；列表含图片/公式时复选框与圆点仍正常；原子前后逐字符输入、退格、删除、跨原子选区替换、撤销重做均不破坏源。

### I2 普通块活动态装饰修复（可与 M3/M4 合并）

修复已确认的活动态缺口：列表项/任务项/引用在光标进入时圆点、复选框等块标记消失（`web/styles.css:1,24` 与 `.mark-revealed` 仅 `stripBlockMark` 设置的错配）。统一契约：块标记是 `contenteditable=false` 装饰，活动态默认保持可见（Typora 语义：进入块时标记可见而非消失），不再依赖一次性的 `revealedId`。需要同步修正 `isBlockMarker` 与含行内特殊语法的标题/列表（M4 后都由行内 run 承载）。

### I3 代码块（M5）

- DOM：渲染态保留 `<pre><code>` 高亮（现有 `refreshCodePreview` 思路），围栏行与语言串作为块标记装饰（语言可在装饰区切换/输入）；正文成为可直接编辑的 `pre` 内容宿主。
- 映射：源区间只对应围栏内正文；围栏与语言不进 `point/domPoint` 的文本流，但 `readBlock` 重写时原样保留；空正文/尾随换行的填充 BR 规则沿用 `code` 现有约定。
- 输入：Enter 插入 `\n`，Tab 插入两空格（不跳出代码块），退出用 Mod+Enter 或移到围栏后的空段（按现有交互测试锁契约）；不改变代码高亮解析安全性。

### I4 块公式与 HTML 块（M5）

- 公式块：保持 KaTeX 渲染可见，点击进入块内 TeX 编辑宿主（只编辑 `$$` / `\[` 之间的公式体，定界符是装饰）；编辑时实时刷新预览；失焦/离开后恢复纯渲染态；`\label`/对齐等沿用现有渲染规则。空公式、多行公式、`\[...\]` 两种定界符都要测。
- HTML 块：不把任意 HTML 交给 `contenteditable`。保持 DOMPurify 渲染结果可见，显式进入「源码子编辑」时只展示可编辑源码区（可并列/下方显示实时渲染 `data-live`）；离开回到渲染态。沿用 `details/summary` 的点击语义与现有安全测试（脚本、事件、嵌入、CSS、DOM clobbering、危险 URL 全过滤）。
- 水平线：渲染态为原子块，不提供文本编辑，只保证方向键/删除不破坏相邻块；双击等不打开源码。

### I5 双态下线条件（M5 收尾）

仅当某块类型满足：`decorate` 成功时 `readBlock(point/domPoint)` 往返无损；所有输入路径（键入、删除、粘贴、IME、撤销/重做）走模型；安全与现有回归全绿；才从 `.block-source` 双态切换出来。无法安全渲染/解析的畸形块仍允许单块回退 `.block-source`，但回退守卫必须覆盖所有结构键（Enter/Tab/点击）不产生畸形源。全部完成后更新 `README.md`、`docs/windows.md`、`web/index.html` 帮助文案与默认示例块的旧描述（「点击复杂块编辑原文」「不是完整所见即所得表格编辑器」等），保留「非完整 Typora/CommonMark」等真实边界说明。

## 风险与缓解

| 风险 | 缓解 |
|---|---|
| 单元格/原子映射错位导致输入落在相邻格或标记内 | 映射只读 `data-at/data-end` 与 run `data-start`；每个新构造先补边界测试（格首/格尾/空值/转义/emoji/标记成对）；禁用 DOM 长度推断 |
| 规范化表格破坏用户排版或数据 | 加载/失焦不重写 raw；普通键入/粘贴原地改目标格，结构键/IME 写回才序列化目标表；未编辑单元格的源文本（含转义、对齐、脚注、公式）在单测与浏览器对比测试中锁定；解析失败回退源码 |
| markdown-it 表格解析与 `parseTable` 行列口径不一致（短行/长行/空行） | 以表头列数为准双向对齐；用同一批 fixture 同时喂 `parseTable` 与渲染预览，断言列数/单元格数一致；异常 raw 走回退 |
| `contenteditable=false` 表格中嵌套 `contenteditable=true` 跨浏览器的焦点/选区差异（Chromium/WebView/Electron） | 单格编辑宿主 + 显式 mousedown 处理；e2e 覆盖 Chromium 静态页与 Electron 桌面；Android WebView 走 `mobile_test.py` 基础回归 + 真机抽查 |
| 输入法组合输入丢失或提交旧 DOM | `compositionend` 后只回读 `.cell-editor` 并用 `updateTableCell` 更新，显式测试空提交、组合中删除、组合后方向键 |
| 撤销/重做粒度与光标错位 | 每个交互 = 一次模型 `apply/replace`；表格结构与单元格输入都入历史；单测/浏览器断言撤销后的 raw 与编辑格 |
| 性能：每次表格输入重建整表预览 | `blockKey` 含当前编辑格，仅变化块重建；表格通常有界；M2 后实测逐字输入延迟，若明显再对非编辑格保留缓存（不提前引入） |
| 迁移期间新旧路径并存导致回归 | 每个里程碑独立可合、各自补迁移测试；旧双态仅作回退；最终 M5 用全量 `tests/web/*` + 新套件 + `test:typing` 验收 |

## 验证与门禁（每个里程碑都必须满足）

1. `npm run check && npm test`（新增 `parseTable` 等纯函数单测放 `web/model.test.js`）。
2. 浏览器回归：新增 `tests/web/table_wysiwyg_test.py`（M2 起）并登记到 `AGENTS.md` 网页回归清单与 `.github/workflows/web.yml` 的循环；涉及行内原子/代码/公式/HTML 的里程碑同步新增或扩充对应套件。
3. 既有套件全绿；旧表格契约（点击源码、Enter 补占位行）允许且必须在同一变更里改写为新 WYSIWYG 契约，其他 `.block-preview table` 只读断言（对齐、KaTeX、脚注、链接）不得回归。
4. `npm run build:web` 仅在改 `web/renderer.js` 或打包依赖时执行；改了 `web/renderer.js` 必跑。
5. 触及键盘/输入行为：跑 `npm run test:typing`；可用图形会话时跑 `npm run test:desktop`；IME 相关列 `docs/ime-checklist.md` 待真机项。
6. 遵循 `AGENTS.md` 协作红线：未获维护者同意不切分支、不建 worktree、不 commit/push/merge；大功能按 SDD 留档，完成后走对抗性复审与人工四处检查。

## 开放项（实施前需维护者拍板，未拍板时按默认推进）

- 代码落点：默认在当前 `main` 工作区直接改、不 commit；如要分支/worktree 另行确认。
- M3 表格结构命令的入口形态（工具栏上下文组 vs 既有菜单分组）。
- HTML 块源码子编辑的排布（就地替换渲染 vs 上下分栏）。
- 多单元格选择/复制粘贴是否纳入下一阶段路线图（本期明确不做）。