# 编辑器内核 · 视觉基建 / 结构 / 文案首屏 — 设计稿（2026-12-08）

依据：`docs/ui-review-2026-12-03/review.md`、issue #65 修复批次 2 / 3 / 5，以及
`docs/superpowers/plans/2026-12-08-v0.15-charter.md` 划定的本轮范围。

本稿只覆盖展示层与一处输入层缺陷（远程图片双击请求）；不触及 `desktop/` 桥接白名单、
写盘语义、AI 提案制，也不改 `web/agent-panel-state.js` 的断点常量。

## 1. 目标与验收口径

| 维度 | 验收口径（契约实测，不目测） |
| --- | --- |
| 对比度 | 信息性文字 ≥ 4.5:1（WCAG AA 正文）；纯装饰文字 ≥ 3:1。比值由 `getComputedStyle` 取色、沿祖先链解析有效背景后按 WCAG 相对亮度公式计算。 |
| 点按目标 | 桌面细指针下壳层可点目标 ≥ 32×32px；移动端 ≥44px 仍由 `tests/web/mobile_test.py` 锁定，不回退。 |
| 标题阶梯 | H1–H6 六级字号两两可辨、逐级递减；实际字号由 `getComputedStyle` 读 `font-size` 锁定，不读 CSS 源码。 |
| 首屏 | 默认文档是「一句话 + 一张安静的纸」，不再是「已支持 ×6」发版清单；能力说明收进「帮助」。 |
| 快捷键 | 键帽与按钮提示按平台渲染：桌面 / Windows·Linux 网页显 Ctrl，macOS 网页显 ⌘，Android 无物理键盘则不显示键帽。 |
| 输入层 | 远程图片一次请求；点击前不发请求、失败可重试、原文逐字节不变三条既有断言保持。 |

## 2. 对比度方案

### 2.1 颜色变量（`web/styles.css` `:root`）

- 信息性文字基色 `--muted`：`#8b8e86` → `#63695b`。浅底实测：纸色 5.62、底 `--bg` 5.20、
  激活 wash 4.96，均 ≥4.5；深色模式 `--muted`：`#9ba792` → `#a4b299`（深底 6.99、wash 4.98）。
- 新增装饰变量 `--deco:#797e70`（深色 `#8b977f`）：只给不承载功能信息的英文小标签与标语使用。

### 2.2 分类清单（哪些是纯装饰，需维护者知悉）

**信息性（≥4.5:1，走 `--muted`）**：状态栏字数/阅读时长、大纲条目、帮助小字、本地草稿标签、
版本号、工作区摘要、大小写标签、查找条说明、AI 空态正文、侧栏标语正文、文件夹/文档条目名。

**纯装饰（≥3:1，走 `--deco`）**：

- `.brand small`：`INKSTONE` 英文品牌尾注；
- `.sidebar-heading span` / `.panel-tab span`：`OUTLINE / FOLDERS / WORKSPACE` 英文页签尾注；
- `.paper-label`：`MARKDOWN / LIVE EDITOR` 与「一页，一念。」；
- `.page-end i`：页脚标语「文字的空间，也是思考的空间。」；
- `#editor .syntax-mark`：行内语法标记壳（`#74805f`），是源文装饰壳而非阅读正文。

装饰分类若后续调整（例如把英文页签尾注改成功能提示），阈值应随之升到 4.5:1。

### 2.3 实测样本（1440 宽、浅色、Chromium 146）

- 信息性 10 处，最低比值 5.00（`.help small`）；
- 纯装饰 10 处，最低比值 3.83（英文小标签）。

契约：`tests/web/kernel_visual_test.py` 用同一套亮度公式在页内求值，低于阈值即红。

## 3. 点按目标（≥32×32）

桌面细指针下抬升的壳层控件（原地改既有规则，未在文件末尾追加新段）：

- 工具栏按钮：高度 29→32，最小宽 28/30→32；
- 大纲条目、侧栏页签、文件夹/工作区工具条按钮、查找条按钮、AI 面板关闭钮、搜索面板关闭钮、
  更多开关、文件夹条目删除/重命名钮、控制台折叠钮：补 `min-height/min-width:32px`。

不纳入本套件范围的控件：编辑器内联任务框（`.task-box`，已有 `::before` 放大命中区）、
AI 选区工具条与内联提案条（密集动作条，形态一致性属另一工作包）。

移动端既有契约（触控目标 ≥44px、工具栏高度上限 190px）保持原样；`(pointer:coarse)` 与
`@media(max-width:640px)` 规则未改。

## 4. 标题阶梯

锁定值（`getComputedStyle` 实测）：

| 级别 | 旧 | 新 |
| --- | --- | --- |
| H1 | 34 | 34 |
| H2 | 23 | 26 |
| H3 | 19 | 20 |
| H4 | 17 | 17 |
| H5 | 15.5 | 15.5 |
| H6 | 14 | 14 |

六级字号两两不同、逐级递减。H4–H6 保留既有值以保证小字号仍可辨；契约把六个实际字号锁死为
`[34, 26, 20, 17, 15.5, 14]`，改回旧值会红。

## 5. 字体落地（偏离项，需维护者拍板）

评审指出：Windows 正文落到宋体 16px，标题声明的 Inter 未随包分发。两条可行路线：

1. 随包分发字体子集（Inter + 思源宋体/黑体子集）；
2. 显式承认系统字体优先，并做字号 / 字重补偿。

**本轮选路线 2**：推送通道不能携带二进制字体文件，路线 1 不可行。现状与处置：

- 正文栈 `Georgia, "Noto Serif CJK SC", "Songti SC", SimSun, serif` 本就是系统衬线优先，
  保留 16px / 1.95 行高作为字号补偿；
- 标题栈补入 `"Segoe UI"`（`Inter, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`），
  字重 600 作为缺字体时的字重补偿；
- 未引入任何字体二进制，未改 `package.json` 的 build 配置。

**待拍板**：若后续要走路线 1，需要在构建产物里纳入子集 woff2 并回写字体栈；在那之前，
Windows 上标题回退到系统无衬线、正文回退到系统宋体是已知取舍，不是缺陷遗漏。

## 6. 桌面外壳结构

### 6.1 默认窗口尺寸

选「放宽默认窗口」而非「1100–1360 工具栏折叠第二行」：`BrowserWindow` 默认
`1200×820` → `1360×860`；`minWidth:760 / minHeight:520` 不动，窄窗仍走既有折叠/折行契约。

`tests/desktop-e2e.cjs` 第 382 行显式 `setContentSize(1200, 820)` 后再断言
`innerWidth ≥ 1180` 与 `dock === 'docked'`，默认窗口尺寸不影响该断言；本轮实跑 42 例通过。

### 6.2 「重做（备用）」菜单项

实现层兜底暴露给用户的备用重做入口改为 `visible:false` 保留加速键
`CommandOrControl+Shift+Z`。渲染层 `keydown` 本就把 `Ctrl/⌘+Shift+Z` 映射到 redo
（`web/app.js` action 表 `shiftKey ? 'redo'`），即使菜单加速键在某平台不注册，键盘路径仍在；
`Ctrl+Y` 菜单项保持可见。

### 6.3 头部去重

桌面端隐藏顶栏 `.file-actions`（新建 / 打开 / 保存）——原生「文件」菜单已有一份。
每项仍可达性：

- 新建：文件菜单「新建」、`Ctrl+N`；
- 打开：文件菜单「打开」、`Ctrl+O`；
- 保存：文件菜单「保存」、`Ctrl+S`；另存为：`Ctrl+Shift+S`。

未新增桥接动作，未改写盘语义。顶栏文件名按钮与品牌钮保留（窗内定位需要）；原生标题栏与
顶栏的品牌名重复属于 OS 标题栏行为，本轮未进一步剥离。

### 6.4 应用图标 — 本轮不实现

打包日志 `default Electron icon is used` 属实，但图标需要二进制 `.ico/.icns/.png`，
推送通道不支持二进制，**本轮不实现**。起点稿：
`docs/superpowers/specs/2026-12-08-app-icon-draft.svg`（纯文本 SVG，未被 `package.json`
build 配置引用）。后续需导出多尺寸位图并回填 electron-builder 配置。

## 7. 文案与首屏

### 7.1 默认文档

旧首屏是一张「语法 / 这次的变化 / 状态 · 已支持」发版表。新首屏只保留：一句问候、
一张中性小表、两条公式（行内 + 展示）。能力与语法说明收进「帮助」面板。

保留一张表与两条公式的唯一原因：既有桌面 e2e 启动期契约锁定了样本含 1 张表、2 条 KaTeX
（`tests/desktop-e2e.cjs` 第 67 行）。这是测试锁定的占位样本，不是功能展示；若未来放宽该
启动期断言，首屏可进一步收成真正的空白纸。

### 7.2 平台化快捷键

`accelKey`：桌面 → `Ctrl`；Android → 空（移除键帽与提示修饰键）；其余按
`navigator.platform / userAgent` 判 macOS 给 `⌘`，否则 `Ctrl`。启动时统一改写页面内
`kbd` 文本与 `[title]` 中的 `Ctrl/⌘`。

### 7.3 空态

- 文件夹 / 工作区页签：Web 与 Android 端直接隐藏（无桥接能力），不再选中后只弹一条 toast；
  桌面端保留。
- AI 面板 Web 空态正文改为直说平台限制，去掉原「桌面版可就对当前文档问答」语病：
  「AI 助手仅在 Windows 桌面版可用。当前为网页预览，不提供问答与修改建议；打开桌面版后……」。
  空态壳结构（`.ai-unavailable` / `.ai-unavailable-text`）保留，`dual_view_test.py` V4 仍锁定。

### 7.4 侧栏营销块

删掉 `.sidebar-note` 里的段落 `<p>`，只留一行标语 + 本地草稿标签 + 版本行，释放 242px
侧栏里被营销文案占掉的近 200px。

### 7.5 版本号单一来源

`web/version.js` 的 `APP_VERSION` 是 package.json 镜像，由 `tests/version.test.cjs` 锁一致性。
本轮清理：旧首屏正文里写死的 `v0.9`、`v0.2` 随首屏重写移除；复核无其他残留硬编码 UI 版本号。

## 8. 输入层缺陷：远程图片双击请求

根因（`web/app.js` `requestImage()`）：先用 `new Image()` 探测一次，`onload` 后
`mountImage()` 再挂真实 `<img src=同一 URL>`，同一地址被请求两遍。`v06_test.py`
「网络图片点击后才加载且不改动原文」在基线上红（`hits=[1,1]`）。

改法：直接挂真实 `<img>`，在它自己的 `onload/onerror` 上分流；`onload` 写缓存并上
`ink-image-ready`，`onerror` 写失败缓存并回退错误卡。`retryImage` 仍清缓存回 pending，
失败可再次点击重试。三条既有断言保持：点击前不发请求、失败可重试、原文逐字节不变。

## 9. 红线自检

- 未改 `desktop/` 桥接白名单、`validXxx` 校验、`isTrusted` 口径、写盘语义与 AI 提案制；
- 未改 `web/agent-panel-state.js` 的 `DOCK_BREAKPOINTS / DOCK_MIN_MAIN`；
- 未动 preload、DOMPurify 过滤、文件临时文件替换 / BOM / CRLF / 10MB 上限；
- 未新增桥接动作；所有桌面可达性都复用既有命令通道；
- 未改 `package.json` 版本号，未推二进制资产；
- `web/styles.css` 只原地改既有规则，未在文件末尾追加新段；
- 未修改受保护共享文件（`AGENTS.md`、`.github/workflows/*`、`tests/desktop-e2e.cjs`、
  `tests/web-typing.cjs` 等）。

## 10. 本环境未能验证的部分

- macOS 网页的 `⌘` 文案分支：本机为 Linux Chromium，只实测到 Ctrl 分支；mac 判定走 UA /
  platform 正则，未在真实 macOS 上跑过。
- Android 无键盘分支：未接真实 Android WebView，只按 `isAndroid` 标志走代码路径。
- 深色模式对比度：按亮度公式核算，未在真机深色主题下逐目检。
- 应用图标、随包字体：明确留待后续轮次。
