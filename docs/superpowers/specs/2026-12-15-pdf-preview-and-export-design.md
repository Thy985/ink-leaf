# 墨页 PDF 预览与导出增强 · 设计

日期：2026-12-15
状态：已实施（改动落在当前工作分支 `feat/word-import-export`，尚未提交）；§9 四项仍待维护者拍板
前序：`2026-12-14-word-import-export-design.md`（导出管线与桥接口径的先例）、`2026-11-10-ink-leaf-extension-roadmap.md`
范围：本稿只做设计，不改代码。**仅桌面端（Electron）**；不触碰 Web / Android 既有行为。

## 一、目标与范围

墨页已有「导出 PDF」（复用离线 HTML 管线 + 隐藏窗口打印）。本稿补两块能力：

| 方向 | 内容 | 产物 |
| --- | --- | --- |
| 导出增强 | 导出时可设纸张 / 方向 / 页边距 / 页眉 / 页码 / 书签大纲 / 分页保护 | 经「另存为」选择的 `.pdf`，写盘仍走既有原子写入口 |
| 内置预览 | 在应用内只读打开本地 PDF：翻页、缩放、文本选中复制 | 独立的预览窗口，**不写回 PDF、不产生任何写盘** |

### 1.1 与路线图的关系（如实标注）

- 导出增强对应路线图「功能 14：导出增强」的 PDF 侧，路线图原文只写了 docx / EPUB / 长图，**未列 PDF 导出设置与书签**——本稿按路线图外新增标注。
- 内置 PDF 预览在路线图中**不存在**（路线图没有「查看 PDF」条目），属本次新增范围。
- 两者都不引入多 Agent、后台常驻或云端队列；都由用户显式发起。

### 1.2 不在本稿的目标

- 不做 PDF 导入（PDF → Markdown）、PDF 标注 / 编辑 / 合并 / 拆分、PDF 打印到实体打印机。
- 不做「把 PDF 摘录进当前文档」（用户本轮未选）。
- 不联网：不调用任何转换服务，不上传文档；预览不加载 PDF 内的远程资源。
- 不改 `desktop:perform` 动作白名单与快照契约；不新增文档写通道。

## 二、现状盘点（实施前已核实）

| 事实 | 位置 | 对本设计的意义 |
| --- | --- | --- |
| 导出管线：`exportBodyHTML()` → `exportDocumentHTML(title, body)`；PDF 再把 `PRINT_CSS`（含 `@page{margin:18mm 16mm}` 与分页保护）插进 `</style>` 之前 | `web/app.js:1892-1990` | 导出侧继续复用这条管线，不在主进程另写 Markdown 解析 |
| 主进程 `desktop:exportPdf`：`isTrusted` → 10 MB 校验 → `showSaveDialog` → 临时 HTML → 隐藏沙箱窗口（`javascript:false`）→ `printToPDF({ printBackground:true, preferCSSPageSize:true })` → `files.writeBinaryFile` | `desktop/main.cjs:532-558` | 增强只在这条链路上加「选项 → 打印参数」的映射与书签后处理 |
| preload 在沙箱里只能 `require` electron 自带模块，校验口径在 preload 与主进程各一份、由一致性单测锁住 | `desktop/preload.cjs:1-25`、`tests/docx-bridge.test.cjs` | 新增的导出选项校验沿用双份约定 |
| 菜单「文件」已有 导出 HTML / 导出 PDF / 导出 Word / 导入 Word | `desktop/main.cjs:444` | 新条目插在「导入 Word (.docx)…」**之后**：`tests/docx-bridge.test.cjs` 锁死了「导出 PDF」之后紧跟 Word 两条，插在中间会让既有单测红；既有条目顺序一行不改 |
| 桌面 e2e 用 `cmd('exportPdf')` 触发**直接导出**并断言 `%PDF-` 与体积 | `tests/desktop-e2e.cjs:350-380` | 「导出 PDF」必须保持「直接按当前设置导出」，设置对话框另起条目，避免既有行为与回归用例改变 |

### 2.1 实施前探测到的三条硬事实（决定了方案）

以下三条都在本机 Electron 44.9.2 上实测，结论写死在本稿里：

1. **`printToPDF` 的页眉页脚可用**：`displayHeaderFooter` + `headerTemplate` / `footerTemplate` 产出的 PDF 里能抽到标题文本与 `1 / 1` 页码。
2. **`generateDocumentOutline` 不可用**：Electron 类型里有这个实验性选项，但实测（单独开、叠加 `generateTaggedPDF`、开 / 关 JS、`preferCSSPageSize` 四种组合）产物里**没有任何 `/Outlines`**，用 pdf.js 读回 `getOutline()` 恒为 `null`。书签必须自己后处理。
3. **书签后处理可行**：用 pdf.js（Node legacy 构建）逐页提取文本 → 标题顺序匹配到页码 → 用 pdf-lib 追加大纲字典，产物能被 pdf.js 读回层级正确的书签；匹配不到的标题跳过并记 warning。
4. **`file://` 页面无法 `fetch` 本地资源**：pdf.js 的 CMap / 标准字体 / wasm 必须走 `fetch` 或 XHR，`file://` 下会被 Chromium 拦掉。预览窗口因此改用**自定义协议**加载页面与 pdf.js 资源（Worker 本身在 `file://` 下可创建，实测 classic / module / blob 三种都成功，但资源 fetch 不通）。

## 三、架构与不变量

### 3.1 分层

```
导出（Markdown → PDF）
  渲染层（既有，不变）：块模型 → 离线 HTML（exportBodyHTML / exportDocumentHTML）
  渲染层（新增）：导出设置对话框 → 选项对象；按选项决定是否注入分页保护 CSS
  主进程（新增纯函数）：选项 → printToPDF 参数（纸张 / 方向 / 页边距 / 页眉页脚模板）
  主进程（新增）：打印 → （可选）书签后处理 → 原子写

预览（PDF → 只读查看）
  主进程：选文件 → 校验 → 读入内存 → 创建 / 复用预览窗口
  预览窗口（新增页面）：pdf.js 渲染 canvas + 文字层；只读，无任何写通道
  自定义协议：只提供预览页面与 vendor 里的 pdf.js 静态资源
```

### 3.2 不变量

- **单一事实来源**：不写第二份 Markdown 解析 / 渲染；导出仍只有渲染层一条 HTML 管线。
- **本地优先**：导出与预览都不联网；预览窗口 CSP 只允许同源（`inkstone-pdf://viewer`）资源。
- **写盘只经既有入口**：导出二进制仍走 `files.writeBinaryFile`；预览**不写盘**。
- **桥接最小改动**：不扩 `desktop:perform` 白名单，不改快照契约；新通道各自独立校验。
- **平台收敛**：两项能力仅桌面可达；Web / Android 零回归（新增代码都在 `desktop` 存在时才可达）。
- **PDF 一律按不可信输入处理**：解析器关闭脚本求值（`isEvalSupported:false`）与 XFA（`enableXfa:false`），不执行 PDF 内任何脚本或动作。

## 四、导出增强设计

### 4.1 选项契约（冻结）

```
{ paper: 'A4' | 'Letter' | 'A3' | 'B5',      // 默认 'A4'
  orientation: 'portrait' | 'landscape',       // 默认 'portrait'
  margin: 'narrow' | 'normal' | 'wide',        // 默认 'normal'
  header: boolean,                             // 页眉显示文档标题，默认 false
  pageNumbers: boolean,                        // 页脚「当前页 / 总页数」，默认 false
  outline: boolean,                            // 书签大纲，默认 false
  avoidBreaks: boolean }                       // 分页保护，默认 true
```

- **校验口径**：必须是普通对象；只允许上述 7 个键（未知键直接拒绝，不静默丢弃）；枚举值必须是字符串且在白名单内；布尔字段必须是布尔。缺失字段取默认值。
- **双份校验**：preload `validPdfExportOptions` 与主进程 `validPdfExportOptions` 各一份，结论由 `tests/pdf-bridge.test.cjs` 的一致性用例锁住；改一处必须改另一处。
- **默认值 = 今天的导出行为**：A4 纵向、normal 页边距（上下 18 mm / 左右 16 mm）、无页眉页脚、无书签、开分页保护。因此「导出 PDF」菜单条目在用户没改过设置时，产物与今天等价。

### 4.2 打印参数映射（`desktop/pdf-export.cjs`，纯函数，不 require electron）

- 纸张尺寸（英寸）：A4 8.27×11.69、Letter 8.5×11、A3 11.69×16.54、B5 6.93×9.84；`landscape` 时宽高互换。
- 页边距预设（mm）：narrow 10/10/10/10、normal 18/18/16/16、wide 25/25/22/22。
- **页眉页脚的最小边距**：开启 `header` 或 `pageNumbers` 时，上下边距取 `max(预设, 12 mm)`。Chromium 把页眉页脚画在边距里，10 mm 的窄边距会压到正文；这条放宽在模块里实现并由单测锁住，界面上如实说明。
- `preferCSSPageSize: false`：纸张与边距由打印参数决定，渲染层不再注入 `@page` 规则（避免两处口径）。
- 页眉模板：居中 9px 灰色，文本为**主进程侧 HTML 转义后的文档标题**；页脚模板：`pageNumber / totalPages`。标题来自 `state.filename`，不采用渲染层传入的任意字符串拼进模板。
- 导出的 `warnings`（如「3 个标题未能定位，未写入书签」）随结果回传，toast 追加展示。

### 4.3 书签大纲（`desktop/pdf-outline.cjs`，纯函数，不 require electron）

1. 用已锁定的 `node-html-parser` 从导出 HTML 里按文档顺序取 `h1`–`h6`，得到 `{ level, text }`；上限 500 条，超出跳过并记 warning。
2. 用 pdf.js（`legacy/build/pdf.mjs`）逐页提取文本，两边都做 **NFKC 归一 + 去空白**后做包含匹配——PDF 文本提取会把「一」抽成康熙部首「⼀」（U+2F00），行内又常被拆成多段，不归一会全量匹配失败。
3. **顺序匹配**：标题只能出现在「上一个标题所在页或之后」，因此重复标题、页眉里的文档名不会把后面的标题吸到前面去；找不到的标题跳过，不猜位置。
4. 按 level 折叠成树，用 pdf-lib 追加 `/Outlines`（条目用 `/XYZ null null null` 指向页顶，缩放交给阅读器）。
5. **任何一步失败都退回原始 PDF** 并记 warning：导出永不因书签失败而失败，也永不假称成功。

### 4.4 渲染层接入

- 「文件」菜单：`导出 PDF`（**行为不变**：按当前设置直接导出）、`导出 PDF 设置…`（打开对话框，确认后导出并记住设置）、`预览 PDF…`。两条新条目排在「导入 Word (.docx)…」之后。
- 设置对话框 `#pdf-export-dialog`：纸张 / 方向 / 页边距三个下拉，页眉、页码、书签大纲、分页保护四个复选；主按钮「导出」。设置存 `localStorage`（键 `inkstone.pdf.export.v1`，读写都 try/catch，坏数据回落默认值）。
- `avoidBreaks` 决定是否注入既有分页保护 CSS；`@page` 规则从 `PRINT_CSS` 中移除（边距改由主进程统一决定）。

## 五、内置预览设计

### 5.1 通道与窗口

- **主进程 `desktop:previewPdf`**（preload `previewPdf()`，**无参数**）：`isTrusted` → `showOpenDialog`（filters `pdf`）→ 校验（绝对路径、`.pdf` 扩展名、常规文件、≤ `PDF_MAX_BYTES`、文件头 `%PDF-`）→ 读入内存 → 创建或复用预览窗口。渲染层给不出路径，路径只由对话框产生。
- **预览窗口**：`show:false` 直到 `ready-to-show`；`sandbox:true`、`contextIsolation:true`、`nodeIntegration:false`；`setWindowOpenHandler` 一律 deny、`will-navigate` preventDefault；只加载 `inkstone-pdf://viewer/pdf-viewer.html`。
- **预览专用 preload**（`desktop/pdf-viewer-preload.cjs`）：只暴露 `document()` 一个方法，对应 `desktop:pdfDocument`；主进程校验 `event.senderFrame.url` 的 origin 必须是 `inkstone-pdf://viewer`，并返回**当前窗口已打开的那份文档**的字节与文件名——预览页无法指定路径，也拿不到别的文件。
- 同一时刻只有一个预览窗口；再次「预览 PDF…」时复用窗口并载入新文档。

### 5.2 自定义协议 `inkstone-pdf`（URL 策略，红线区）

- 注册为 `standard + secure + supportFetchAPI + corsEnabled`，在 `app.whenReady()` 之前声明。
- 处理器只服务一张**固定白名单**：`/pdf-viewer.html`、`/pdf-viewer.js`、`/pdf-viewer.css`（来自 `web/`）与 `/vendor/pdf/**`（来自 `web/vendor/pdf/`）。其余路径一律 404；只接受 GET。
- 路径解析后必须仍落在对应根目录内（防 `..` 与符号链接越界）；**永不**通过该协议提供用户文档——PDF 字节只走 IPC。
- 主窗口仍走 `file://`，`isTrusted` 与主窗口 CSP 一行不改。

### 5.3 预览页面（`web/pdf-viewer.html` + `web/pdf-viewer.js` + `web/pdf-viewer.css`）

- 独立 CSP：`default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'`。`connect-src 'self'` 是 pdf.js 取 CMap / 标准字体 / wasm 的必要条件；`unsafe-inline` 样式是文字层逐 span 定位所必需。
- pdf.js 参数：`cMapUrl / standardFontDataUrl / wasmUrl` 指向 `vendor/pdf/` 下对应目录，`isEvalSupported:false`、`enableXfa:false`。
- 交互：上一页 / 下一页 / 页码输入、缩放（50%–300%、适应宽度）、键盘（方向键、PageUp/PageDown、Home/End、Ctrl +/-/0）、Ctrl+滚轮缩放。
- 渲染：按视口懒渲染（`IntersectionObserver`），离开视口超过阈值的页销毁 canvas 以限制内存；canvas 单边上限 8192px。文字层用 pdf.js `TextLayer` 叠加，文本可选中复制。
- 只读：没有任何写盘、导出、标注入口；加密 PDF、损坏文件如实提示，不静默空白。

## 六、依赖与许可证

| 包 | 版本 | 许可证 | 用途 | 打包 |
| --- | --- | --- | --- | --- |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | 预览渲染（vendor 化）；主进程 legacy 构建用于书签的逐页文本提取 | 进 `dependencies`；`build/`、`web/`、`types/`、各 `*.map`、`wasm/`、`iccs/`、`image_decoders/` 在 electron-builder `files` 中排除，asar 只留 legacy `pdf.mjs` + `cmaps` + `standard_fonts` |
| `pdf-lib` | 1.17.1 | MIT | 书签后处理追加 `/Outlines` | 进 `dependencies` |

- `scripts/build-web.mjs` 把 `pdf.min.mjs`、`pdf.worker.min.mjs`、`cmaps/`、`standard_fonts/`、`wasm/`、`iccs/` 拷到 `web/vendor/pdf/`（实测约 4.9 MB），并把 `pdfjs-dist` 纳入 `web/vendor/licenses.txt`（即安装包内 `THIRD-PARTY-NOTICES.txt`）。
- `licenses/` 新增 `pdfjs-dist-Apache-2.0.txt`、`pdf-lib-MIT.txt`，以及 pdf-lib 依赖树的 `pdf-lib-standard-fonts-MIT.txt`、`pdf-lib-upng-MIT.txt`、`tslib-0BSD.txt`（pdf-lib 的嵌套副本 1.14.1）；`pako@1.0.11` 与 mammoth 子树同版本且已去重，复用既有 `pako-MIT.txt`。`licenses/third-party-original.txt` 追加对应条目，**不删除现有文件**。

## 七、降级矩阵

| 情况 | 行为 |
| --- | --- |
| 标题在页面中定位不到（公式标题、被拆行、特殊字符） | 跳过该标题并记 warning；其余书签照常写入 |
| 书签解析 / 写入失败（pdf-lib 无法加载、加密等） | 退回**原始 PDF** 并记 warning，导出仍成功，不假称有书签 |
| 标题超过 500 条 | 只写前 500 条并记 warning |
| 开启页眉页脚且选了窄边距 | 上下边距自动放宽到 12 mm，界面说明里写明 |
| 受密码保护的 PDF | 预览页提示「此 PDF 受密码保护，暂不支持预览」，不弹密码框、不静默空白 |
| 损坏 / 非 PDF 文件 | 预览在主进程校验阶段就拒绝（扩展名、文件头、体积），预览页再兜底提示解析失败 |
| 超大 PDF（> 50 MB） | 拒绝并提示体积上限，不读取 |
| 扫描件（JBIG2 / JPX） | 依赖 `vendor/pdf/wasm/` 解码；资源缺失时该页图像可能空白，文字层不受影响 |

## 八、未覆盖边界（如实列出）

- **真实阅读器核验**：书签层级与页眉页脚只在 pdf.js 读回层面验证；未在 Adobe Acrobat / Edge / WPS 等真实阅读器中逐份打开核对。
- **PDF 预览不写回**：没有任何标注、保存、导出入口；`预览` 与 `导出` 两条链路互不影响。
- **CJK 字体缺字**：不内嵌 CMap 之外的字体；PDF 自身未嵌字体时，预览可能回落到系统字体，与原阅读器略有差异。
- **超大页 / 极端缩放**：canvas 单边限制 8192px，超出时等比降采样，不保证 1:1 像素还原。
- **多文档同时预览**：只支持一个预览窗口，后一次预览替换前一次。
- **Web / Android**：不提供入口，也不打包预览资源（`web/vendor/pdf/` 只在桌面安装包里被协议提供，网页端不引用）。
- **书签定位精度**：当前是 NFKC 归一后的全页子串顺序匹配，无法区分目录页、交叉引用、页眉与正文标题；目录条目或高频短标题可能让书签落到更早的提及页。彻底解决需要打印前注入标题锚点并从排版结果回读位置，属后续版式改造。`tests/pdf-outline.test.cjs` 有用例锁定当前行为，`docs/windows.md` 已向用户注明。
- **asar 内的 ESM 动态 import 未验证**：书签提取走 `import('pdfjs-dist/legacy/build/pdf.mjs')`。开发态（未打包）已验证；打包成 asar 后该动态 import 是否仍可解析**尚未在真机安装包里抽查**。失败时的表现是「书签未生成」warning + 原始 PDF，导出仍成功——需要打包后跑一次带书签的导出确认。

## 九、需要维护者拍板

1. **默认纸张**：本稿把默认纸张从「Chromium 默认（通常 Letter）」改为**显式 A4**。中文用户预期 A4，但这是可观察的行为变化，是否接受。
2. **书签默认开关**：默认关闭（保持今天产物不变），需在设置里打开。是否接受「默认关闭」，还是希望默认开启。
3. **`inkstone-pdf` 自定义协议**：属 URL 策略红线区。本稿的口径是固定白名单 + 只读 + 不提供用户文件；请确认后再实施。
4. **预览形态**：独立窗口（本稿）vs 主窗口内面板。独立窗口改动面小、不动主窗口 CSP；面板形态体验更整合但要改主页面布局与 CSP。
