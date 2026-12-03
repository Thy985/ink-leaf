# 条目 19 · 并排 / 窄栏下的紧凑工具栏（方案 1：容器宽度 + 溢出菜单）

日期：2026-12-03　状态：已批准，待实施

## 背景与实测

评审（`docs/ui-review-2026-12-03/review.md`）后工具栏只剩「改文字的动作」+ 4 个视图动作：
17 个格式按钮 + 撤销/重做 + `沉浸写作 / 查找 / 源文 / ⋯`。

实测（`measure-toolbar.py` + 逐档 `getBoundingClientRect`）：

| 容器宽 | 工具栏高 | 行为 | 结果 |
|---|---|---|---|
| 1198 | 68 | 单行 | 刚好贴边，再多 1px 就折行 |
| 818 | 68 | 单行 | 同上（1024 视口恰好是临界） |
| 694 / 525 / 466 | 78–79 | 折两行 | 按钮都在，但白白多一行、正文下移 |
| ≤640（视口） | 96 | 移动端两行 + `format-tools` 横向滚动 | 内容 894px，右侧约 10 个按钮要拖动才看得见 |

两个真实缺陷：

1. **并排窄栏**：`@media` 只看视口。AI 面板并排时视口 1440、正文栏只有 604，媒体查询不触发，
   工具栏按桌面规则折行/挤压，同样的按钮要占两三行。
2. **手机端**：格式行 894px 走横向滚动。按钮不算「点不到」，但一屏只看得见一半，
   用户不知道右边还有东西。

## 决策

按**容器宽度**（`ResizeObserver` 观察 `.toolbar`）分档收拢，不动 media query 的视口语义：

- **0 档（宽松）**：原样 17 个格式按钮。
- **1 档（紧凑）**：把低频项移进「格式 ⋯」——标题 H₁/H₂、删除线、有序列表、引用、代码、链接、
  缩进/反缩进、表格、分割线、公式、HTML。栏内留 `撤销 / 重做 / B / I / 无序列表 / 任务` + 「格式 ⋯」。
- **2 档（极窄）**：再收走 `B / I / 无序列表 / 任务`，栏内只剩 `撤销 / 重做` + 「格式 ⋯」。

分档不写死阈值，用「量出来装不下就升档」：

```
fitToolbar():
  applyTier(0);  if fits() return
  applyTier(1);  if fits() return
  applyTier(2)
fits():  format-tools 是 flex（移动端/紧凑）→ scrollWidth <= clientWidth
         是 contents（桌面宽松）→ toolbar.offsetHeight <= 72（单行 68，折行 ≥78）
```

这样字体、缩放、系统字号变化都不会误判；宽度回来时从 0 档重算，自动还原。

## 实现要点

- **移动 DOM 节点，不复制**：按钮的事件是在初始化时逐个 `button.addEventListener` 绑的
  （`app.js:1621`），移动节点不丢处理器；复制会撞 id。
- **菜单里补文字标签**：栏内按钮是 `B`、`☷`、`—` 这种符号，菜单里加
  `data-menu-label`（取自 `title` 冒号前半段），CSS `::after` 显示，读起来是「☷ 无序列表」。
  还原时移除标签。
- **菜单定位**：沿用 `#more-menu` 的做法，`position: fixed` + 按视口坐标贴按钮下沿
  （工具栏 `overflow-y: hidden` 会裁绝对定位菜单）。
- **缩进按钮按指针形态决定去留**：`.touch-indent` 在鼠标环境 `display:none`，
  这类「栏里本来就不显示」的按钮不进菜单，避免菜单里凭空多出两个按钮。
- **键盘**：`Esc` 收起并还焦点、`Tab` 先收、方向键 / Home / End 在菜单项间移动、
  选完把焦点还给「格式 ⋯」——与 `#more-menu` 同一套。
- **空组收边**：整组被移走后 `.toolbar-group:empty{display:none}`，不留一条孤立竖线。

## 样式

```css
.toolbar-group:empty{display:none}
@media(min-width:641px){
  .toolbar.toolbar-compact{flex-wrap:nowrap;height:68px;min-height:68px}
  .toolbar-compact .format-tools{display:flex;flex:1 1 auto;min-width:0;align-items:center;gap:2px;overflow:hidden}
  .toolbar-compact .toolbar-end{flex-shrink:0}
}
```

移动端（≤640）保持既有两行结构（格式行 + 动作行、44px 触控目标），只改变栏内按钮数量，
因此不再需要横向滚动。

## 验收

- 1440 / 1180 / 1024 / 900 / 700 / 604（并排栏）/ 500 / 400 / 320：无按钮被裁，
  所有格式动作可从栏内或「格式 ⋯」触发，工具栏在桌面态只有一行。
- 键盘：Tab 可达「格式 ⋯」，菜单内方向键/Home/End/Esc 正常，选完焦点回到按钮。
- 宽度回宽后按钮回到原位、顺序不变、处理函数仍生效（原位插入表格仍可用）。
- 移动端 320/360/393/412/横屏：格式行不横向溢出，触控目标仍 ≥44px，body 无水平溢出。
- 回归：`npm run check`、`npm test`、`tests/web/toolbar_menu_test.py`、
  `tests/web/mobile_test.py`、`tests/web/advanced_test.py`、`tests/web/smoke_test.py`、
  新增 `tests/web/compact_toolbar_test.py`。

## 风险与取舍

- 窄栏多一次点击才能用表格/公式/HTML —— 用户已明确接受（方案 1）。
- 移动端从「横向滚动」改成「菜单」：信息更可发现，但一次点击变两次；测试契约同步改写。
- `ResizeObserver` 在 rAF 里量尺寸，首帧可能有一瞬折行；用同步首调用 + `requestAnimationFrame` 去抖。

## 执行记录（2026-12-03）

实施与计划的偏离，都是实测逼出来的：

1. **升档信号从「有没有折行」改为「装不装得下 + 会不会被压扁」**。只判折行时，并排 858px 的场景不折行
   却把每个 `.toolbar-group` 压缩到比内容还窄，按钮文字互相压盖——比折行更糟。给 `.toolbar-group` 加
   `min-width:max-content`，让「装不下」表现为折行/溢出，折行才成为可测的升档条件；紧凑态下则用
   `format-tools.scrollWidth > clientWidth` 判断是否还要再升一档。
2. **分档结果缓存**。每次 fit 都 `restoreFormatBar()` 会把按钮从文档里搬一遍，正在按的按钮焦点掉到 body；
   加 `formatTier`，只在分档真的变化时重建。
3. **菜单中文标签用固定表**（`FORMAT_LABELS`），不解析 `title`：`title` 是给悬浮提示的长句，
   截前半段会出现「表格 插入表格」「公式 块公式」这类重复。文案与按钮自身文字相同的（表格 / 公式 / HTML）
   不再追加标签。
4. **`#format-toggle` 放在 `.format-tools` 末尾**而不是 `.toolbar-end`：手机上「格式」属于格式行，
   放末端动作行会与「沉浸写作 / 查找 / 源文 / ⋯」抢同一行宽度。
5. **移动端结构不变**（两行 + 44px），只改变栏内按钮数量；`mobile_test` 的「横滑格式行」断言改写为
   「不溢出 + 触控 ≥44px + 320px 菜单 17 项且不出视口」。

实测档位（Web，Playwright）：

| 容器宽 | 档 | 栏内 | 菜单 |
|---|---|---|---|
| 1198 / 818 | 0 | 撤销 重做 + 17 | — |
| 694 / 618 / 525 | 1 | 撤销 重做 粗体 斜体 无序 任务 + 格式 | 11 |
| ≤640 手机（393/360） | 1 | 同 1 档（44px） | 13（含 ⇤ ⇥） |
| 320 | 2 | 撤销 重做 + 格式 | 15 + ⇤ ⇥ |

验证：`npm run check` 通过；`npm test` 260 通过 / 1 环境性失败（`searchFolder skips symlinks`，
本机无符号链接权限，改动前既存）；`npm run test:desktop` 42 通过；`tests/web/*.py` 23 个脚本全绿
（含新增 `compact_toolbar_test.py` C1–C9）。


## 对抗性复审（2026-12-03，合并前）

按「先假设它是错的、再用设备形态打脸」的方式复核，用 Playwright 直接构造 `has_touch` / `is_mobile` / 极小高度，
实锤两个阻断级缺陷、三个应修项，均已修复并补测试。

**B-1（阻断）触屏笔电永远停在紧凑态。** 原来 `toolbarFits()` 桌面分支用 `toolbarEl.offsetHeight <= 72` 判断折行，
而 `@media(pointer:coarse) and (min-width:641px)` 把单行高度抬到 104px，于是 1440 宽的触控本也判成「折行」→
收掉 13 个按钮。改为**数栏内按钮的 `top` 行数**（`tops.size <= 1`），不再有魔法数。
复审又发现第一版只数 `.format-tools` 里的按钮：694 宽下折行发生在动作组，格式按钮仍在一行 → 误判「装得下」，
改为数**整条工具栏**。

**B-2（阻断）紧凑态与移动端两行布局打架。** 单行规则写在 `@media(min-width:641px)`，但移动端布局的触发条件是
`(max-width:640px), (max-width:960px) and (max-height:480px)`——641–960 且高 ≤480（横屏手机/平板）同时命中，
68px 把「格式行 48 + 动作行 46」压成一行，动作行溢出压住正文。媒体条件改为
`@media(min-width:961px),(min-width:641px) and (min-height:481px)`。

**I-1（应修）焦点掉给 body。** 键盘用户正停在某个按钮上、分档把它收进菜单时焦点丢失。逐档判断不可行（0→1 的试探
会先把按钮搬回栏内），改为 `fitToolbar` 开头捕获 `document.activeElement`、整轮结束后统一调用
`restoreFormatFocus()`；按钮仍在栏内就还给它（重建本身也会让焦点掉一次）。

**I-2（应修）缩进按钮状态自指。** 1 档把 ⇤ ⇥ 收走后组变空、`:empty{display:none}` 生效，若在重建之前量「缩进是否可见」
就会拿到 `none`，2 档便漏掉这两个按钮。改为 `restoreFormatBar()` **之后**再量；同时去掉分档缓存——每次重建都会
重新量一次可见性，缓存反而让「只改鼠标类型不改宽度」的变化漏掉。

**I-3（应修）菜单残留分隔符空壳。** `restoreFormatBar()` 只搬按钮，分隔符留在菜单里；重建前统一
`formatMenu.textContent = ''`。

补测（`compact_toolbar_test.py` C10–C13）：焦点落到「格式 ⋯」、回宽后菜单无 `role/label` 残留、
触屏 1440 保持完整工具栏、844×412 横屏动作行不压正文。

复审后验证：`npm run check` 通过；`npm test` 261 通过 / 1 环境性失败（同上）；`npm run test:desktop` 42 通过；
`tests/web/*.py` 24 个脚本全绿（`compact_toolbar_test.py` 12 例）。
