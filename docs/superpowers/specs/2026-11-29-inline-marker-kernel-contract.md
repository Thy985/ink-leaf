# 设计：行内标记移出文本流的内核契约

日期：2026-11-29
状态：阶段 1 与阶段 2 均已实现（阶段 2 待复审）
前序：`2026-11-29-block-marker-kernel-contract.md`（块级标记已按 D1–D5 落地，PR #55）
参考：PR #53 对抗性复审（B1/B2/M1/M2/M3）、PR #53 实现分支 `origin/fix/editor-inline-marker-unwrap`（已关闭，保留作风险参考）

## 背景

块级标记已移出文本流（#55）。剩下的行内标记——`**粗体**`、`*斜体*`、`~~删除~~`、`` `代码` ``、`[文字](url)`、`[文字][ref]`、`[^脚注]`、反斜杠转义——**仍作为 `.syntax` 文本节点留在 `contenteditable` 流里**。

它们今天依赖两套机制：

1. `web/model.js` 的 `renderInline()` 用 `syntax(marker)` 生成 `<span class="syntax">**</span>`，标记与正文共享同一条文本流。
2. `web/app.js` 的 `updateActive()` 给光标附近 2 字符窗口内的 `.syntax` 加 `.near`，只负责「显示与否」。

于是所有偏移、删除、复制、拖选都必须在「标记字符」与「正文」之间反复绕行。PR #53 复审发现的 5 个缺陷全部落在这里：

| 编号 | 缺陷 | 根因 | 当前 main 实测（2026-11-29，真实点击/按键） |
|---|---|---|---|
| B1 | 隐藏标记边界退格吞掉标记 | 光标贴着 `display:none` 的标记，浏览器原生退格把标记当字符删 | **复现且严重**：`**加粗** https://…` 在 URL 前退格 → `**加粗https://…`（闭合 `**` 被吞）；`**b**https://…` 无空格变体 → 整段 `**b**` 消失 |
| B2 | 连续隐藏标记边界 Delete 删相邻标记 | 只跳一段隐藏标记 | **不复现**：`## **粗体**` 段尾 Delete 正确合并下一块，标记完整 |
| M1 | 零宽标记被误判为有宽度 | `getClientRects()` 判断 | **不复现** |
| M2 | 点击 `.near` 标记后输入写进标记 | 标记是可点击的真实文本 | **复现**：`**粗体**` → `**粗体*甲*` |
| M3 | 拖选起点在标记内，替换留半截 | 端点未统一钳位 | **复现**：`**粗体**` 行首拖到行尾后输入 → `**甲` |
| M4 | 复制一行带出隐藏标记 | 标记在文本流里 | **复现**：选中得 `正文 **粗体` |

实证说明：B1（被吞标记）、M2、M3、M4 在当前 main 上均可复现；B2/M1 在 #54 重写后不再复现，保留为防退步断言。**阶段 1 按这张实测表施工**，不以 PR #53 的旧清单为准——旧清单里的 B1 描述（抛 TypeError）与现状不同，但同一根因（光标贴着隐藏标记）仍在，且是最严重的一条。

这不是五个互相独立的 bug，而是**同一个架构假设的五个症状**：行内标记是文本。块级标记的修复已经证明，把标记移出文本流能一次性消除这一整类问题（块级侧不再需要 `skipHiddenMarker`/`visibleTextEnd`/`revealInlineMarkers`）。

## 决定

### I1 行内标记改为装饰，但保留「成对」语义

`renderInline()` 的输出从「标记文本 + 内容」改为「装饰壳 + 内容」，例如：

```
**粗体**  →
<span class="syntax-mark" data-mark="strong" contenteditable="false" aria-hidden="true">**</span>
<strong>粗体</strong>
<span class="syntax-mark" data-mark="strong-close" contenteditable="false" aria-hidden="true">**</span>
```

关键：**装饰壳的文本不属于可编辑流**（`contenteditable=false`），因此：

- `readBlock()` 不再读到标记字符；
- 光标无法落进标记；
- 复制一行不会带出 `**`；
- Delete/Backspace 不会「啃掉半个标记」。

### I2 序列化契约：`readBlock` 与 `withMarkers` 的对称重写

块级方案里，`withMarkers(node, text)` 把块前缀补回 raw。行内标记同构，但**更难**：标记散布在正文中间，不是前后缀。

因此本设计**不采用**「读 DOM 再重建 raw」。改为：

> **`storeDOM()` 不再从 DOM 读回整块 raw。模型是唯一事实来源，DOM 只承载「删除/插入发生在可见文本的哪个位置」。**

具体：`beforeinput`/`input` 时，用 `point()` 得到**可见文本偏移**，把它映射回**源文本偏移**（见 I3），再调用现有 `replace()` 改模型。DOM 只在组合输入（IME）期间被浏览器直接修改，此时用一次「可见文本 → 源文本」重建。

这也意味着：`readBlock()` 的返回值从此**只用于可见文本长度**，不再被当成 raw。`withMarkers()` 在行内场景下被删除或改名为 `visibleText()`。

### I3 偏移映射必须是一等公民

新增单一映射函数（替代当前 `blockLayout` + 各处近似实现）：

```
blockInlineMap(el) → {
  visible: string,                       // 可见文本（不含标记）
  toSource(visibleOffset) → sourceOffset,
  toVisible(sourceOffset) → visibleOffset,
  markers: [{ span, sourceAt, sourceEnd, kind }],
}
```

规则：

- `toSource` 必须对「可见偏移落在标记边界」有确定答案（向左吸附 / 向右吸附，由调用方决定）；
- `toVisible` 对「源偏移落在标记内部」必须吸附到相邻可见边界；
- 映射只依赖 **模型 raw 与标记长度**，不依赖 DOM 邻居结构（直接消灭 B1）。

标记的源区间由渲染阶段记录（见 I4），而不是事后从 DOM 猜。

### I4 渲染阶段记录标记区间

`renderInline()` 在生成 HTML 的同时，产出一份 `markers` 数组（`{kind, sourceAt, sourceEnd}`），挂在块的渲染结果上（例如 `data-inline-marks` JSON，或由 `decorate()` 一并返回）。

理由：标记的源区间在**生成时**是确定的（正则匹配的位置已知）；之后再去 DOM 里反推必然脆弱——B1 就是反推失败的典型。

### I5 交互语义（明确取舍）

| 操作 | 语义 |
|---|---|
| 光标在 `**粗体**` 的「粗」前，Backspace | 解包这一层（`粗体`），一次一层，可撤销（#53 的既有意图） |
| 光标在「体」后，Delete | 对称解包 |
| 光标在可见末尾，右侧是闭合标记 | Delete 合并下一块，**不碰标记** |
| 点击标记区域（若显示） | 光标吸附到标记外的相邻可见边界 |
| 拖选跨越标记 | 选区端点吸附到标记外；替换后整对标记一起变化 |
| 全选 | 选模型全文（等价现状），替换得到干净正文 |
| 复制一行 | 复制可见文本，不含标记 |
| 源码视图切换 | 不动（`#source` 是独立 textarea） |

### I6 富块与块级标记不受影响

- 富块（`needsPreview`）仍走 `.block-source` 双态，`contentNode()` 返回 `{0, raw.length}`。
- 块级 `.block-mark` 与行内 `.syntax-mark` 分工：前者是块前后缀，后者在正文中间；两者都是 `contenteditable=false` 装饰，但**块级标记不参与行内映射**。

## 分阶段（本条目强烈建议拆两步）

这是本设计里最重要的工程判断：**不能一次改完**。

### 阶段 1：只做「可见文本 ↔ 源文本」映射与选区钳位（不改渲染）

范围按实测收敛为：**B1（吞标记）/ M2 / M3 / M4**。B2/M1 不再复现，保留为防退步断言，不单独施工。

- 引入 `blockInlineMap()`（I3），统一回答「DOM 位置 ↔ 源偏移」，替代散落在 `point()`/`domPoint()`/`skipHiddenMarker()` 的近似实现。这是阶段 1 的核心，B1/M2/M3/M4 都从它推导。
- `clampSelectionToVisibleEnd()` 同时钳位选区起点（消 M3 拖选残留）。
- 点击 `.near` 展开的标记时，把插入点吸附到标记外；`.near` 标记加 `contenteditable=false`（消 M2）。
- 复制路径（`copy` 事件）按可见文本输出（消 M4）。
- **行内标记仍保持零宽显示，不改 DOM 结构**——因此阶段 1 不引入 `contenteditable=false` 装饰，只做「行为」收敛。

B1/B2/M1 不复现，不在阶段 1 施工；保留为回归断言以防未来退步。

### 阶段 2：把行内标记也改成 `contenteditable=false` 装饰

- `renderInline()` 输出改为 I1 的结构。
- 删除 `.near`/`.reveal` 整套机制。
- 这一步收益最大（复制、拖选、点击全部自然正确），但改动面也最大。

**建议：阶段 1 单独提 PR，阶段 2 在阶段 1 稳定后另提 PR。** 二者都遵循本契约。

## 后果

- `web/model.js:261` 的 `syntax()` 与 `renderInline()` 的 8 处调用点要改，`web/model.test.js` 中 32 处提及 `class="syntax"` 的断言，需按阶段改写。
- `web/app.js` 的 `updateActive()` 的 `.near` 逻辑（第 505–523 行）在阶段 2 后删除。
- 阶段 1 不改渲染，`model.test.js` 可以不动；阶段 2 才需要集中改写测试口径。
- `tests/web/issue52_contract_test.py` 的 C10（行内标记仍在文本流）在阶段 2 后会失败——这正是它被设计成「边界追踪用例」的原因，届时应同步改写为断言新契约。

## 风险

| 风险 | 影响 | 对策 |
|---|---|---|
| 映射在嵌套标记下错位（`[**粗**](url)`） | 静默改坏文档 | 映射必须由渲染期源区间驱动；补嵌套用例 |
| 段内多个相同标记（两个 `**`） | 配错 | 用源区间配对，不用字符串搜索 |
| IME 组合期间 DOM 与模型不同步 | 丢失输入 | 组合结束统一由可见文本重建 |
| 阶段 2 改动面过大 | 回归难收敛 | 分两步走，阶段 1 先行 |
| 测试口径（`class="syntax"`） | 大量断言失效 | 阶段 2 集中改写，不删断言只改语义 |


## 阶段 1 实施记录（2026-11-29）

实现于分支 `fix/inline-marker-offset-map`，未改渲染结构（行内标记仍是零宽 `.syntax`）。

**根因更正**：最初按 #53 的旧清单以为 B1 是「相邻文本节点抛 TypeError」，实测发现真正根因是**两个复合问题**：

1. `point()` 把落在隐藏标记内部的 DOM 位置按标记长度计入模型偏移，导致退格删除的源位置错位；
2. Chromium 原生 `deleteContentBackward` 遇到相邻 `display:none` span 会多删一个字符。

**修复**（均集中在 `web/app.js`）：

| 函数 | 作用 |
|---|---|
| `blockElement(id)` | 补上 #55 缺失的按 id 取块 DOM 的辅助函数（此前 `inlineMarkerRanges` 调用它会静默抛异常，使拦截完全失效） |
| `inlineMarkerRanges(el)` | 一次遍历得到块内所有 `.syntax` 的 DOM 区间，作为删除/钳位/输入判定的唯一依据 |
| `point()` 标记内吸附 | 光标落在标记前半段贴到标记起点、后半段贴到终点，模型偏移不再越过标记 |
| `range()` → `clampToInlineMarkers()` | 选区端点不切开标记；拖选到行尾时终点收到标记起点；**整篇选区例外**（Ctrl+A 必须能删全文） |
| `beforeinput` 退格 | 块内存在行内标记时接管，跳过连续隐藏标记后删前一个可见源字符 |
| `beforeinput` 输入 | 光标在标记内时接管，字符插到吸附后的模型位置，不写进标记 |

**测试**：新增 `tests/web/inline_marker_stage1_test.py`（7 例，真实点击/拖选/按键）。I6 只钉「标记结构不被破坏」——阶段 1 不实现行内解包，#55 基线本来也没有。

**验证**：`npm run check`、246 单测、13 个网页回归脚本、桌面 e2e 42 项全绿。

**仍未做（阶段 2）**：行内标记的 `contenteditable=false` 装饰化、清除 `.near`/`.reveal`、行内标记的「解包」语义。


## 对抗性复审修复记录（2026-11-29）

复审发现 2 个 blocker，均**实测复现确认**，修复后补齐了对应回归用例。

**根因（复审指出，实测确认）**：三套坐标系混用——`inlineMarkerRanges()` 返回 run 内偏移，`point()`/`selection()` 返回块内 raw 偏移，`beforeinput` 用全文偏移。三者只在「第一个无前缀普通段落」重合，而这正是最初 7 个测试覆盖的全部场景。

| 复审问题 | 实测表现 | 修复 |
|---|---|---|
| B1 带前缀块退格删错字符 | `## abc **粗**` 退格得 `## bc **粗**` | `inlineMarkerRanges()` 改用 `contentNode(block).start` 为基，与 `p.offset` 同坐标系；退格用块内 `p.offset` 换算 |
| B1 块首退格破坏块级标记 | `## **a**` 退格得 `##**a**` | 跳过标记后若落到 `contentNode().start` 之前则不接管，交块首降级路径 |
| B2 整篇文档被替换成一个字符 | 标记内 Shift+← 后输入 → `Z` | 删除「DOM 非空即全文替换」启发式，改为 `coversWholeEditor()` 真判整篇覆盖 |
| M3 任务项偏移漏前缀 | `- [ ] **粗体** https` 退格啃 `*` | `point()` 的 content 改用 `editableRun()`（含 `.task-body`），`livePrefix` 统一为 `contentNode().start` |
| m1 端点恰在 `range.end` 被误钳 | `Ctrl+A` 后 `Shift+←` 输入得 `Z**` | 终点在闭标记 end 时，仅当选区起点在配对开标记之后才收回到标记起点 |
| m2 源码视图被 DOM 钳位 | 源码视图选区间点 B 写坏 | `clampToInlineMarkers` 在 `sourceMode` 直接返回原选区 |

**测试**：`inline_marker_stage1_test.py` 从 7 例扩到 12 例，新增 I8（标题前缀退格）、I9（第二块）、I10（块首不破坏标记）、I11（任务项）、I12（B2 数据丢失）。

**未修、明确留给阶段 2**：IME 组合期间输入仍可能写进标记（`composing` 早退，契约 I2 要求阶段 2 在 compositionend 后按可见文本重建）；M4（复制带出标记）——Markdown 编辑器复制源文本含标记是正确设计，已从阶段 1 范围移除。


## 第二轮复审修复记录（2026-11-29）

第二轮复审报告 2 个新 blocker，均实测确认：

| 复审问题 | 实测表现 | 修复 |
|---|---|---|
| B-1 前置任务块时退格删错块 | 点第二段 `abcdef` 末尾退格，删掉的是上一任务块的「内」 | `blockLength()` 把任务块判断提到 `if (!run) return` 之前（任务块没有 `.block-content`，此前提前返回漏算 `- [ ] ` 前缀，`prior` 少算导致 `locate()` 定位到上一块） |
| B-2 emoji 退格留孤立代理项 | `**粗** 😀` 退格得 U+FFFD | 删除前用 `codePointAt` 判非 BMP 码点，按 2 个 UTF-16 单元删除 |

**明确不修、记录为既有边界**（复审确认在 `origin/main` 上同样存在，非本阶段引入）：
- M-1 反向拖选（从右到左）整行替换 → `甲`。与基线一致。
- M-3 `Ctrl+A` + `Shift+←` 后输入得到 `**Z**`（基线 `Z*`）。两者都不理想；尝试修正会引入新的闭标记丢失，回退。
- M-2 光标贴闭标记后按 Delete 吞一个 `*`：与基线一致，属 `deleteContentForward` 对称问题，留待阶段 2。

**测试**：`inline_marker_stage1_test.py` 扩到 14 例（新增 I13 前置任务块、I14 emoji 码点）。
**验证**：`npm run check`、246 单测、13 个网页回归、桌面 e2e 42 项全绿。


## 阶段 2 实施记录（2026-11-29）

分支：`feat/inline-mark-decoration`。`renderInline()` 输出 I1 结构（`contenteditable=false`
的 `.syntax-mark` 装饰壳，`data-at/data-end` 记录渲染期源区间，递归渲染传 base 保证嵌套
标记区间对得上块 raw）。

**app.js 侧配套**：

| 函数 | 作用 |
|---|---|
| `syntaxMark()` | 块级前缀（脚注/链接定义）的装饰壳，与 model.js 的 `syntax()` 同构 |
| `readBlock()` | `.syntax-mark` 的文本计入块文本（storeDOM 靠它重建 raw，标记不再从 DOM 文本流来） |
| `inlineMarkerRanges()` | 改读 `data-at/data-end`（渲染期记录），不再从 DOM 反推 |
| `visibleBefore()` | 可见文本长度测量：跳过壳内文本节点，`Range.toString()` 会把壳文本计入 |
| `point()` | 模型偏移 = 前缀 + 可见偏移 + 标记源长度（`comparePoint(mark, 终点)`）；壳内合成端点按前半/后半吸附 |
| `domPoint()` | 源偏移 → DOM：文本记可见、壳记源长；落壳内前半段吸附到前文本末尾，含终点向后走；末文本兜底 |
| `extendToMarkPairs()` | 选区碰到标记一半就扩到整对（I5），按文档顺序配对，link-ref 与 emphasis 各自队列 |
| `beforeinput` 壳守卫 | Chromium 把点击壳后的光标留在壳文本里：insertText 接管到吸附位置；退格/Delete 防原生啃原子标记；残余选区（壳内端 + End）收敛为塌陷光标 |
| `deleteContentForward` | 块内光标之后只剩标记时按块末合并（C10），不啃原子标记 |
| `updateActive()` | 删除 `.near` 展开逻辑（装饰壳恒显示） |

**CSS**：`.syntax`/`.near` 规则整体替换为 `.syntax-mark`（恒显示、淡色小号）。

**与 I2 的口径说明**：I2 设想「storeDOM 不再从 DOM 读回整块 raw」，阶段 2 实际保留了
DOM 读回，但壳文本计入块文本（`readBlock`）——模型 raw 由「可见文本 + 壳文本」重建，
渲染期 `data-at/data-end` 区间仍是指针（选区/删除判定用它，不做反推）。这是刻意的工程
折中：IME 组合期间 DOM 直接被浏览器改写，读回路径必须保留；代价是 DOM 出现两套口径
（textContent 含标记、visibleBefore 跳过壳），已分别注释。

**实测确认的行为决策**：

- M4（复制带出标记）维持既有契约：剪贴板输出 Markdown 源切片（粘贴别处要保住格式），
  阶段 2 未改复制路径，只在 `inline_marker_decoration_test.py` D7 固化。
- I5 的「解包」落地：Backspace 贴着开标记（起点或终点）/ Delete 贴着闭标记时删整对
  标记、保留正文，一次一层可撤销；后面还有可合并的块时 Delete 优先块末合并（C10）。
- I5 的「整对一起变化」收窄为：选区**碰到**标记一半但没盖住整对时扩到整对；完全在内容
  内部的替换保留标记（D6）。
- 整行拖选现在连原子壳一起选（壳是可见行内盒），替换整行——与 I4 旧语义（`**甲**`）
  不同，已同步改写用例并注明。
- Chromium 把点击/拖过壳后的光标留在壳文本里，在那里输入会被直接吞掉（不发
  beforeinput）——`selectionchange` 里把塌陷的壳内光标立即吸附到最近可见边界；
  拖选（非塌陷）不迁移，交给输入时的 shellRemnant 收敛。


## 对抗性复审修复记录（2026-11-29，第二轮）

复审（干净上下文代理）实测复现 2 个 blocker + 4 个 important，全部修复并补回归：

| 复审问题 | 实测表现 | 修复 |
|---|---|---|
| link-ref 闭合标记源区间错位（blocker） | `][repo]` 的 data-at 记成 label 区间起点，选区替换吃掉闭合标记、嵌套链接偏移少 6 | `syntax(..., base+pos+1+ref[1].length)`；model.test.js 加区间断言（D10 回归） |
| 开标记后 Backspace/Delete 吃壳（blocker） | 点「粗」前退格 → `粗体**`；行尾 Delete 啃 `*` | `pairForBackward/pairForForward` 解包语义：贴着标记按一次删除键 = 删整对、正文保留（D9/D12） |
| coversOnlyMarkers 分支删的是标记字符而非换行 | `**粗体**` 行尾 Delete 得 `**粗体*` | 改删块末换行（块末合并），并加「后面确实有块」守卫 |
| 拖选两端落进开壳内输入静默失效（important） | 拖到开 `*` 壳内输入，文档不变、无事件 | selectionchange 吸附塌陷壳内光标（D11） |
| 残余选区只处理删除不处理输入（important） | 壳内端 + End 后输入替换奇怪区间 | shellRemnant 折叠扩展到所有输入类型，insertText 显式接管 |
| 拖选两端落进开壳内输入静默失效（important） | 拖到开 `*` 壳内输入，文档不变、无事件 | selectionchange 迁移塌陷壳内光标 + 非塌陷选区的壳内端到可见边界（D11） |
| domPoint 尾部壳后位置不可表达（important） | `正文[^note]` 之后的位置只能落在块级子边界 | domPoint 记录最后消费的壳，返回 `[root, index+1]`；v05 caret 辅助同步修正 |
| domPoint 任务块前缀（复审误报） | 实测点击任务正文开头模型偏移 6、插入位置正确 | 无需修复，记录复核结论 |
| model.test.js 断言改弱（minor） | data-at/data-end 无单测 | link-ref 区间断言补上 |
| issue52 注释机制不符（minor） | 注释描述了不存在的机制 | 改写注释 |

**测试**：`inline_marker_decoration_test.py` 扩到 D1–D12；link-ref 区间进 model.test.js。
**验证**：`npm run check`、246 单测、15 个网页回归全绿（同上）。

**测试**：新增 `tests/web/inline_marker_decoration_test.py`（D1–D8，8 例真实点击/拖选/
按键）；`model.test.js` 的 `class="syntax"` 断言集中改写为 `syntax-mark`（不删断言）；
`v05_test.py`、`issue52_test.py`、`issue52_contract_test.py` C10、`inline_marker_stage1_test.py`
同步到新契约（I3 点击壳、I4 整行、I10 降级语义按条目 16 更新）。

**验证**：`npm run check`、246 单测、15 个网页回归全绿。桌面 e2e 本机无法运行——
Playwright 的 Electron 启动器在此环境启动失败（未改动的仓库同样失败，`npx electron .`
手动启动正常），属环境问题，待 CI（Ubuntu）验证。

## 阶段 3 实施记录（2026-12-03）：映射与可见性解耦

**触发**：2026-12-03 UI 评审（EPIC #65）确认「每处加粗/代码/链接都留一层灰符号」抵消了
加粗本身。维护者在三个选项里选了「仅光标所在块显示」，并明确排期做内核映射（3–5 天）
而不是短期降权。

**为什么必须先改映射**：只加一行 CSS 会坏三件事（均实测）：块静止时正文左移 13px；
长段落点进去 62→94px 由两行变三行；全部隐藏后逐字符输入 `前**粗**后` 得到 `前**粗后**`。
根因是阶段 2 的两处标记算术都依赖壳在 DOM 里占位——`point()` 用 `comparePoint` 逐壳累加，
`domPoint()` 用 TreeWalker + `lastShellIdx` 推算。壳一旦 `display:none`，几何与比较全部失真。

**新契约**：行内标记的可见性不再参与任何偏移计算。偏移只由两样东西决定——模型 raw 与
渲染期记录的 `data-at/data-end` 区间。壳可见或隐藏，`selection()`、`domPoint()`、
退格/删除、粘贴、复制的结果必须完全一致。

| 函数 | 阶段 3 之后 |
|---|---|
| `blockInlineMap(blockEl)` | `{ base, markers, toSource(visible, bias), toVisible(source) }`；源区间只读 `data-at/data-end`，标记可见宽度恒为 0；`bias` 默认 `'before'`（标记算光标右侧，沿用阶段 2 `comparePoint` 语义），`'after'` 在可见位置正好落在标记起点时跨过全部同点标记 |
| `markerSide(node, offset, run)` | 从 DOM 邻接判定光标贴壳哪一侧（文本末+右邻壳→`'before'`，文本首+左邻壳→`'after'`，元素子边界同理）；壳常与 `strong`/`em` 同级，所以可向上爬到可编辑 run 再找兄弟 |
| `point()` | 删掉 `comparePoint` 累加循环：`prior + map.toSource(visibleBefore(...), markerSide(...))` |
| `domPoint()` | 递归走 DOM：文本记源长、壳记渲染期区间；`remaining` 落在壳内时前半贴壳前、后半贴壳后（返回 `[parent, index]` 与 `[parent, index+1]`）；filler BR 的「停在 BR 之前」与尾部兜底保留 |
| `beforeinput` | `insertText` 从「仅在 DOM 覆盖整篇时接管」改为**全部接管**（`preventDefault()` + 按模型区间 `replace`）：壳隐藏后浏览器插入点会落到壳另一侧，靠 DOM 读回会搬错字符 |
| `coversWholeEditor()` | 删除。它只为区分「全选替换」与「Shift 选半个标记」而存在，`insertText` 全接管后已无调用点 |

**CSS**：`#editor .block:not(.active) .syntax-mark:not([data-mark="fn-def"]):not([data-mark="link-def"]){display:none}`。
两类排除是结构性的——脚注/链接定义前缀不是装饰，`v05` 第 173 行要求失焦后仍可见。

**测试**：新增 `tests/web/inline_marker_map_test.py`（11 例），先注入
`.syntax-mark{display:none!important}` 造比产品更严苛的隐藏态再跑 I1/I3/I4/I5；末两例在
干净页面上把 CSS 规则本身钉成断言（活动块 `inline`、非活动块 `none`，`fn-def` 前缀不受
隐藏影响），免得日后改选择器时只有肉眼能发现。`smoke_test.py`
列表退出改为留空行并断言无残留任务框；`v05_test.py` 两处 `is_visible()` 改为「壳存在且
文本含 `[^note]`」，失焦那条靠 CSS 排除 `fn-def` 保住原意。

**验证**：`npm run check`；264 单测；`npm run test:typing` 7/7；22 套网页回归全绿；
`npm run test:desktop` 42 通过（R1/R2 因 AI 限流跳过）；人工对照「非活动块干净、
活动块标记载入、`getMarkdown()` 逐字一致」。

**已知取舍**：光标换块时该块标记重新出现，块内文字横向位移一次，长段落可能多折一行。
这是「仅活动块显示」的固有成本（要彻底消除得把标记改成不占宽的浮层，属另一轮改造）。
标记只要可见就仍占宽，光标停在块内时同一段的行宽会被挤窄——但不再影响模型偏移。

## 对抗性复审修复记录（2026-12-03）

干净上下文代理复审（输入：diff + AGENTS.md + verification 矩阵，只读仓库）报了 1 blocker
+ 4 important + 一批 minor。修复如下，均补了回归：

| 复审问题 | 实测表现 | 修复 |
|---|---|---|
| **B-1 blocker**：手打表格只在「整篇 ≤2 行」时生效 | `enter()` 表格分支写 `value.slice(block.start, block.end)`，而 `locate()` 的块没有 `start/end`，`slice(undefined, undefined)` 返回整篇；文档只要已有标题/段落，行数恒 > 2，回车退回插占位行：`# 标题…` 后手打表头 + 分隔行 → 多出 `\|   \|   \|`，再输入数据行变 `\|   \|   \|\| c \| d \|`。原有 `web-typing` 用例从空文档起步，整篇切片恰好等于表格块，掩盖了它 | 行数改按 `block.raw.split('\n')`；`web-typing.cjs` 增「已有标题与正文时手打表格仍成型」，并先回退旧实现确认该用例会红 |
| I-1：行尾 `End` → `Shift+←` → 输入，吞掉闭标记 | `**粗**` 得到 `**粗替`（HEAD 为 `**粗**替`）。原生会选中整个不可编辑原子壳，选区 `[3,5]` 里没有正文，却被 `extendToMarkPairs` 扩成 `[0,5]` 整对删除 | `clampToInlineMarkers` 先判「选区整段落在同一个壳里」→ 收回锚点边界（行尾得 `**粗**替`、行首得 `替**粗**`），并保留同块整行拖选「连标记一起换」的既有契约（`not(.active)` 之外不误伤） |
| I-2：跨块删除留孤立开标记（既有缺陷，HEAD 同） | `**粗**` 到下一段删一段，残留 `**粗段`；修 I-1 时若直接跨块扩整对，会把没选中的「粗」也删掉（`段`） | `inlineMarkerRangesOf` 收集两端点各自块的区间（不再跨块直接返回 `[]`）；跨块时把落在壳内侧的边界挪到壳外，整壳退出选区 → `**粗**段`：正文不丢、标记成对 |
| I-3：内核吸附主断言过松 | `got='前**Z粗**'`（字符写进标记里）也能通过旧断言 | 改逐字相等 `前Z**粗**后\n` |
| I-4：三态在面板关闭时无入口、README 与实现自相矛盾 | 菜单首项实际是「AI 面板」，README 却写成六项含「Agent 三态」 | README 改为「严格沉浸/导出 HTML/语法速查/切换主题/使用说明 + AI 面板开关」五项加开合，三态在面板头；行为不变（两步可达） |
| minor：点菜单项后焦点掉到 body；无方向键；Tab 移出不收起 | 键盘用户 Tab 从文档头重走 | 选完把焦点还给「⋯」；`ArrowUp/Down` 循环、`Home/End` 到首尾；`Tab` 先收起 |
| minor：死代码与文档漂移 | `toVisible` 无调用点、`.toolbar-end .agent-switch` 选择器无对象、AGENTS 缺 `test:typing`、回归套数写 15（实为 22）、`package-lock` 版本停在 0.13.2 | 删除死代码与死规则；AGENTS 补命令；文档计数按实际；lockfile 同步 0.13.3 |

**复审未覆盖、保留为已知风险**：真实中文 IME（代码有 `isComposing` 守卫，但需按
`docs/ime-checklist.md` 真机走查）、OS 原生文本拖放、转义块 `\**not**` 点击编辑、
Electron 真机菜单与 Android WebView。
