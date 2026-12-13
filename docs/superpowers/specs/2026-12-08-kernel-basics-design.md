# 编辑器内核 · 基础功能 P0/P1 设计（2026-12-08）

范围对齐宪章 `docs/superpowers/plans/2026-12-08-v0.15-charter.md` 与路线图
「基础功能（原路线图保留项）」表：代码块复制按钮（P0）、设置面板（P1）、阅读模式（P1）、
拼写检查（P1）、Ctrl+P 快速切换（P1）。P2/P3/P4 项不在本设计内。

## 1. 不变量与红线约束

- **单一事实来源**：五项功能全部复用现有编辑器实例、块模型（`web/model.js`）与渲染管线
  （`web/renderer.js` → `previewMarkdown` → DOMPurify）。不新建第二份解析器、第二个编辑器
  实例或第二份渲染实现。
- **渲染层安全**：复制按钮等受控 DOM 节点在 DOMPurify 之后挂载（与 `enhanceImages` 同一
  时机），不把不可信 HTML 喂进过滤器；按钮只带固定 class 与 data 属性，不承载文档内容。
- **块文本契约**：`readBlock()`（`web/app.js:107`）是块文本唯一入口。新增节点必须落在
  `.block-preview` 子树内——`readBlock` 对该 class 整体跳过（`web/app.js:113`），否则节点
  文本会被 `storeDOM()`（`web/app.js:1407`）误读进 Markdown 源码，写坏文档。
- **受限桥接**：本轮不新增任何 IPC / `ACTIONS` / preload 通道。快速切换只调用既有
  `perform('folderScan')` / `perform('folderOpen')` / `perform('open')` / `desktop.search`
  与既有 `session.recentDocs` 通道；渲染层不指定任意路径，路径全部来自主进程返回的会话
  数据或已导入文件夹树。
- **本地优先**：拼写检查默认关闭（浏览器拼写检查会把内容交给系统服务）；偏好只写
  `localStorage`，不碰 `session.json`，不新增桥接动作。
- **最小改动**：`web/app.js` 只加一行 import 与一次初始化调用；既有函数体一律不改。

## 2. 模块划分

新增 `web/editor-extras.js`（ES Module，风格照抄 `web/search.js` / `web/proposals.js`）：

- 纯逻辑（可被 Node 单测覆盖，不碰 DOM/桥接）：
  - `extractCodeSource(block)`：从块 raw 取代码正文（去围栏与语言标记；缩进代码去一级缩进）。
  - `filterSwitchItems(items, query)`：文件名 / 路径模糊过滤（大小写不敏感子串匹配）。
  - `readPrefs()` / `writePrefs(prefs)`：`localStorage` 偏好读写，非法值回落默认。
  - 字体族 / 字号档位常量。
- DOM 装配：复制按钮挂载与点击委托、设置对话框、阅读模式、拼写检查开关、快速切换面板。
- 初始化入口 `initEditorExtras()`：从 `window.inkstone*` 既有只读/写入口取能力，不向
  `app.js` 回传新通道。

`web/app.js` 改动仅限两处：顶部 import 一行；boot 末尾一次 `initEditorExtras()` 调用。
`web/styles.css` 只在文件末尾追加新段（分隔注释开头），不改既有规则。

## 3. 逐项设计

### 3.1 代码块复制按钮（P0）

**挂载时机**：订阅 `window.inkstoneView.subscribe` 的渲染通知（与 `syncProposalDecorations`
同一订阅机制），每轮渲染后扫描 `#editor .block.code`：尚无按钮时在该块节点上追加一个空
按钮。按钮由 JS 创建（`document.createElement`），不经过 DOMPurify 字符串管线，因此不受
`FORBID_TAGS: button` 限制。

**挂载位置（落地修正）**：按钮**不进** `.block-preview` 子树。早期方案把按钮挂进预览子树，
但既有契约 `smoke_test.py` 断言 `.block-preview` 的 `inner_text` 必须等于代码原文，可见
按钮文案会污染该断言；`inner_text` 也无法用 `aria-hidden` 排除。最终方案：按钮作为代码
块节点下、预览的兄弟空节点，按钮自身不含文本节点，可见文案由 CSS `::after{content:'复制'}`
生成（伪元素内容不进入 `inner_text`，也不进入 `textContent`）。`readBlock()` 递归到按钮时
读到空串，不会污染 `storeDOM()` 写出的 Markdown。mousedown 在 capture 阶段拦截，避免编辑器
把预览点击收敛成块内光标。

**按钮属性**：`.ink-copy-btn`、`data-block-id`、`contenteditable="false"`、
`aria-hidden="true"`、`aria-label="复制代码"`。

**复制内容**：点击时按 `data-block-id` 从 `window.inkstone.getBlocks()` 找块，
`extractCodeSource` 取源码——围栏行（含语言标记）与收尾围栏都不含，缩进代码去一级缩进。
不读渲染后 DOM 文本（高亮 span、换行差异都会污染源码）。

**剪贴板**：优先 `navigator.clipboard.writeText`；不可用（非安全上下文 / 权限拒绝）时
回落临时 `<textarea>` + `execCommand('copy')`。两条路都失败：toast 中文可操作提示
（「复制失败：浏览器未授权剪贴板，请手动选择代码复制」），不假称成功。成功提示「代码已复制」。

**边界**：活动块处于源码态（`.block-source` 可见、预览隐藏）时按钮随预览一起隐藏；
不影响 `readBlock` / `storeDOM` / 撤销栈。

### 3.2 设置面板：字体 / 字号 / 主题（P1）

**入口**：`.file-actions` 追加两个小按钮（设置、阅读），不动既有 `#more-menu` 六项
清单与 `.toolbar-end` 四按钮顺序（既有契约逐条锁定，见 `toolbar_menu_test.py` T1/T3）。

**面板**：原生 `<dialog>`（与既有语法/重命名对话框同构），三个分组：

- 字体族：`serif` 衬线（**默认，即当前观感**）/ `system` 系统默认 / `sans` 无衬线 /
  `mono` 等宽。不随包带字体，全部用系统字体栈。
- 字号：`16px`（默认）/ `14px` / `18px` / `20px` 四档。
- 主题：浅色 / 深色。**复用既有主题实现**（`app.js` 的 `setTheme` 与 `inkstone.theme`
  存储）：面板只在当前主题与所选不一致时点击既有 `#theme-toggle`，不另写主题持久化，
  不新增主题键。
- 拼写检查开关（见 3.4）。

**应用方式**：`document.documentElement` 上设 `--extras-font` / `--extras-font-size`；
追加 CSS 用变量覆盖 `#editor` 字体族与字号，缺省值等于当前观感。老用户无偏好时渲染结果
与升级前逐像素一致。

**持久化**：`localStorage` 键 `inkstone.pref.font` / `inkstone.pref.fontSize`；主题沿用
`inkstone.theme`。非法枚举值回落默认。Web / Android / 桌面共用同一份 `web/` 与同一键名；
不写 `session.json`，不加桥接动作。

### 3.3 阅读模式（P1）

**同一实例**：不新建编辑器、不切源码视图。进入时保存 `editor.contentEditable` 与
`source.readOnly`（照抄 `app.js:1498` 的冻结/恢复写法），进入后：

- `editor.contentEditable = 'false'`、`source.readOnly = true`：光标、选区写操作与输入法
  输入一并失效。
- `body.reading-mode` 类驱动 CSS：隐藏格式工具组（`.format-tools`）、AI 选区工具栏
  （`#ai-selection-toolbar`）、任务复选框等写 affordance；正文保持同一份渲染结果。
- 固定「退出阅读」按钮（定位照抄 `#exit-focus`）。

**退出**：按钮 + Esc。Esc 用 capture 阶段监听并 `stopPropagation`，阅读态下只退阅读，
不连带触发查找条 / 沉浸态退出。

**不丢东西**：进出阅读模式不触碰 `blocks`、`history`、`future`、选区模型与草稿；
退出后恢复原 editable 状态。契约断言：进入前后 `getMarkdown()` 完全一致，撤销栈长度不变。

### 3.4 拼写检查（P1）

- 开关只控制原生 `spellcheck` 属性（`editor` 与 `source` 同步），不引入任何第三方
  拼写服务，不联网。
- **默认关闭**。持久化 `inkstone.pref.spellcheck`（`on` / `off`）；启动时读取并应用。
- 与中文组合输入的冲突风险：headless Chromium 无法复现真实 IME 走查；若实测发现开启后
  与组合输入 / 真实键入回归冲突，保留开关但在计划文档如实留档，不强行宣称无冲突。

### 3.5 Ctrl+P 快速切换（P1）

**唤起**：`Ctrl / ⌘ + P`，`preventDefault` 拦住浏览器打印。面板为列表弹层（照抄
`search.js` 的面板形态）：顶部过滤输入，下方结果列表，↑/↓ 移动，Enter 打开，Esc 关闭。

**候选来源**（全部既有通道）：

1. 当前草稿：`window.inkstoneGetFilename()`，恒列首。
2. 最近文档：包装既有 `window.inkstoneInstallNativeDocument`，截留每次 `perform` 结果里
   的 `session.recentDocs`（既有通道，不新增读取接口）。
3. 已导入文件夹文档：读既有文件夹树 DOM（`#folder-tree` 已渲染的 `.folder-doc`），
   文件名 + 相对路径；打开走既有 `perform('folderOpen', { folder, path })`。
4. Web 端无目录模型：最近文档退化为枚举 `localStorage` 里按文档分键的草稿
  （`${STORAGE}.web:<文件名>`）；无文件夹树。

**过滤**：`filterSwitchItems` 对显示名与路径做大小写不敏感子串匹配；空查询列全部。

**打开**：

- 最近文档（桌面）：`window.inkstoneRunDesktop('open', { path })`，路径来自主进程
  `recentDocs`，渲染层不构造路径。
- 文件夹文档：`window.inkstoneRunDesktop('folderOpen', { folder, path })`，参数口径与
  既有树点击一致（`app.js:3088`）。
- Web 其他草稿：既有通道没有「按文件名载入草稿」的写入口；经 `inkstoneView.applyPatch`
  仅恢复正文，文件名保持当前值，并在 toast 与报告中如实说明这一退化。

**降级说明**：Web / Android 无 `window.desktop` 时，面板只有当前草稿（与本地草稿枚举），
不出现文件夹分组；报告写明该限制。

## 4. 测试与门禁

- Node 单测 `tests/editor-extras.test.cjs`：`extractCodeSource`（围栏 / 缩进 / 无收尾
  围栏 / 语言标记）、`filterSwitchItems`（大小写、路径、空查询、空列表）、`readPrefs`
  （默认值、非法值回落、往返持久化）。`.cjs` 内用动态 `import()` 加载 ESM 模块。
- Playwright 契约 `tests/web/kernel_basics_test.py`（照抄 `dual_view_test.py`：
  `CHROMIUM_PATH` / `INKSTONE_WEB_URL`，结果只写 `test-results/`）：
  - 代码块：按钮挂载、复制内容为源码（无围栏/语言）、失败路径有中文提示不假称成功；
    `getMarkdown()` 不含按钮节点文本。
  - 设置：默认观感不变；切换字体/字号落 CSS 变量并写 `localStorage`；刷新后恢复；
    主题走既有 `#theme-toggle` 通道。
  - 阅读模式：进入后不可编辑（`contentEditable=false`、格式工具隐藏）、退出按钮 + Esc
    两条退出路径；进出后 Markdown 与撤销栈不变。
  - 拼写检查：默认 `spellcheck=false`；开关翻转并持久化。
  - 快速切换：过滤匹配；Web 退化只列当前草稿；桌面 fake 桥下最近文档 / 文件夹条目
    打开走既有 `open` / `folderOpen` 动作。
- 变异检查：关键断言临时改坏实现（复制按钮读 DOM 文本、默认打开拼写检查、阅读模式
  改 `getMarkdown`、过滤改成全等、偏好不持久化），证明断言会红，还原后留档。

## 5. 明确不做

- 不做 P2/P3/P4（图片目录配置、DOCX/长图/EPUB 导出、一键发布、Mermaid、Chart、任务
  汇总、深色定时、双向链接、标签、多标签、插件）。
- 不改 `desktop/**`、AI 三模块、`agent-panel-state.js` 停靠常量、760 窄窗契约、悬浮遮挡、
  控制台形态、视觉基建（对比度 / 点按目标 / 标题阶梯 / 字体落地 / 首屏重写）。
- 不新增桥接动作、IPC、`session.json` 写入或任意路径指定。
