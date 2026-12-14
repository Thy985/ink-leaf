# 墨页 Word（.docx）导入 / 导出设计

日期：2026-12-14
状态：草案 v1（冻结契约见会话内 `contract.md`，本稿与其保持一致；待维护者拍板后转实施计划）
前序：`2026-11-10-ink-leaf-extension-roadmap.md`（扩展路线图）、`2026-12-05-two-modes-ide-console.md`（既有设计稿格式参照）
范围：本稿只做设计，不改任何代码；不新增 npm 依赖，不触碰仓库除两份 SDD 文档外的任何文件。

> 口径来源：本稿的模块签名、通道命名、上限与测试登记一律以冻结契约 `contract.md` 为准；若发现契约与代码事实冲突，先报告、不改口径。

## 一、这份稿子要解决什么

### 1.1 目标范围

墨页当前已有 HTML / PDF 导出，本稿补上与 Word 文档的双向交换：

| 方向 | 内容 | 产物 |
| --- | --- | --- |
| 导出 | 当前 Markdown 文档 → `.docx` | 经「另存为」选择的 `.docx` 文件，写盘走既有原子写入口 |
| 导入 | `.docx` → Markdown 文本，并在编辑器中打开 | 与源文件同目录的 `<原名>.md`，复用既有「打开文档」路径载入编辑器 |

**平台边界**：仅桌面端（Electron）。Web / Android 不提供 Word 导入 / 导出入口；`web/` 是三端共享层，新增代码必须在 `desktop` 桥接存在时才可达，不得影响 Web / Android 既有行为（契约 §1.4）。

### 1.2 与路线图的对齐（如实标注，含一处路线图外新增）

路线图原文与本稿的关系如下，不把未规划的部分写成已规划：

| 路线图条目 | 原文口径 | 本稿对应 |
| --- | --- | --- |
| 功能 14：导出增强（docx / EPUB / 长图） | 「复用导出管线，新增 Word/docx、EPUB、长图格式」；**边界：仅桌面端；docx 公式转图片；EPUB 按一级标题分章** | `.docx` 导出属于本条路线内范围；公式按「转图片」降级，EPUB / 长图不在本稿 |
| 基础功能表：DOCX 导出 | P2，「实用需求（已移至 v0.14+）」 | 导出侧的优先级标注与本条一致 |
| **导入（.docx → Markdown）** | **路线图中不存在该条目**：功能 14 只写导出，基础功能表也只列「DOCX 导出」，没有任何反向导入的规划 | **这是路线图外的新增范围**，本稿如实标注。是否纳入、以多大切片纳入，需维护者拍板；本稿不把它表述成「路线图既有功能」 |

换言之：导出是路线图内的既定方向（边界以「仅桌面端；docx 公式转图片」为准）；导入是本次新增讨论的反向能力，范围边界、降级口径都按本稿第六节的保守策略收敛。

### 1.3 不在本稿的目标

- 不做 EPUB / 长图导出（路线图功能 14 的其余格式，另立条目）。
- 不做 Word 高级排版还原（样式模板、目录、页眉页脚、批注、修订跟踪、文本框、复杂编号列表），见第八节未覆盖边界。
- 不引入任何联网转换服务；文档内容不上传远端。
- 不让 AI / Agent 直接写盘；导入产物的落盘与载入只走既有文件入口。

## 二、现状盘点（实施前已核实，带位置）

| 事实 | 位置 | 对本设计的意义 |
| --- | --- | --- |
| 渲染层唯一的 HTML 导出管线：`exportBodyHTML()` 把文档渲染成内嵌 HTML（本地图已内嵌为 data URL，未内嵌的留 `.ink-export-missing` 文字占位），`exportDocumentHTML(title, body)` 套整页壳 | `web/app.js:1909-1942` | 导出侧复用这条管线，不在主进程再写一份 Markdown → HTML 转换 |
| 导出 HTML 的公式是 KaTeX **MathML-only** 输出（`math … annotation[encoding="application/x-tex"]` 带 TeX 源码）；渲染失败的公式是 `.math-error` 纯文本 | `web/renderer.js`、`web/app.js:1909-1937`（契约 §0） | 导出转 docx 时，公式优先栅格化为 PNG；失败 / 超量降级为 TeX 纯文本 |
| 导出 HTML 可能含 `https://` 远程图片 `src`（会话中已加载过的）；整份 HTML 已经过 DOMPurify | 契约 §0 | 导出侧不联网抓取远程图，转文字说明并记 warning |
| 主进程既有导出参考实现：`desktop:exportHtml` / `desktop:exportPdf`，`isTrusted(event)` → 10 MB 校验 → `dialog.showSaveDialog` → 原子写；PDF 用隐藏沙箱窗口加载本地临时 HTML 打印 | `desktop/main.cjs:497-548` | 两个新通道沿用这套信任校验、对话框与写盘骨架；栅格化窗口的隔离要求参照 PDF 窗口并收紧 |
| 原子写入口：`files.writeBinaryFile(filePath, buffer)`（临时文件 + rename，失败保留原文件，无扩展名白名单，扩展名由调用方校验）；`files.writeDocumentAtomic(filePath, text, { eol, bom })` | `desktop/files.cjs:93-99`、`215-230` | 导出二进制走 `writeBinaryFile`；导入的 `.md` 走 `writeDocumentAtomic`（LF、无 BOM） |
| 既有打开路径：`perform('open', snapshot, { path })`，主进程 `params.path` → `files.assertSupportedPath` → `openCandidate`（先读盘、再问未保存修改、再提交），经 `ipcLock` 串行化 | `desktop/main.cjs:290-299`、`479-483`；`web/app.js:2635-2647` | 导入产物复用这条路径载入，不新增「打开文档」写通道 |
| 桥接既有约定：图片、导出请求走独立通道与各自校验，文档流水线的快照契约（`desktop:perform` 动作白名单）不被改动；preload 在沙箱里只能 `require` electron 自带模块，校验口径在 preload 与主进程各带一份、由一致性单测锁住 | `desktop/preload.cjs:4-19`、`desktop/main.cjs`（`isTrusted`）；先例 `validLinkQuery` / 任务事件双份校验 | 新通道同样独立校验；不动 `desktop:perform` 白名单与快照参数 |
| 依赖已锁定在 `package.json` 的 `dependencies`：`docx@9.16.2`、`node-html-parser@9.0.22`、`mammoth@1.13.1`、`turndown@7.2.5`，CommonJS 下 `require()` 已验证可用 | `package.json:111-118`（契约 §0） | 本稿不新增依赖；四个包随 asar 分发，许可证需在 `licenses/` 登记 |

## 三、架构与单一事实来源

### 3.1 为什么复用渲染层 HTML 管线，而不是在主进程再写一份 Markdown 解析

AGENTS.md 原则 1：编辑器、Markdown 解析与渲染只有一份实现（`web/`）。Word 导出若在主进程重新解析 Markdown 块模型、再拼 Word 段落，等于维护第二份解析器——两套口径会随编辑器块级 / 行内标记的演进持续漂移，正是原则 1 禁止的「为某端再写一份」。

因此分层按既有导出管线对齐：

```
导出（Markdown → docx）
  渲染层（既有）：编辑器块模型 → HTML（exportBodyHTML / exportDocumentHTML，不变）
  主进程（新增）：HTML → docx 文档对象（格式转换，不解析 Markdown）

导入（docx → Markdown）
  主进程（新增）：docx 包 → mammoth 转 HTML → turndown 转 Markdown（不解析编辑器块模型）
  既有打开路径：Markdown 文本经 perform('open', …) 载入编辑器，块模型由编辑器自身重建
```

两条链路都**不反向依赖 `web/`**：三个新增主进程模块（见第四节）均为 CommonJS、`'use strict'`、**不得 require electron**，保证 Node 单测可直接跑；electron 相关的窗口 / 对话框能力由主进程注入（栅格化器）或留在主进程通道里。

### 3.2 不变量（改动前后都成立）

- **单一事实来源**：不再写第二份 Markdown 解析 / 渲染；新增模块不得 `require web/` 下任何文件，不得自行解析 Markdown 源码。
- **离线优先**：导出与导入都不联网；不加载远程资源、不开放 `file://`、不调用外部转换服务。
- **写盘只经既有入口**：二进制走 `writeBinaryFile`，文档走 `writeDocumentAtomic`；绝不以删除原文件作为回退；失败如实报错，不假称成功。
- **桥接最小改动**：两个新通道独立校验，不扩 `desktop:perform` 动作白名单，不改快照契约。
- **平台收敛**：Word 能力仅桌面可达；Web / Android 走既有导出路径，行为零回归。

## 四、模块、通道与接入设计

模块签名、上限与返回形状以冻结契约 §1.1–§1.4 为准；本节给出职责划分与接入位置。

### 4.1 主进程新增模块（纯函数，不 require electron）

#### 4.1.1 `desktop/docx-export.cjs`

```js
module.exports = {
  DOCX_MAX_HTML_BYTES,   // = 10 * 1024 * 1024
  MAX_FORMULA_IMAGES,    // 公式转图片数量上限，取 200
  htmlToDocxBuffer,      // async (html, options = {}) => { buffer: Buffer, warnings: string[] }
};
```

- `htmlToDocxBuffer(html, options)`：`options.title` 只写进 docx core properties，不额外插入标题段落；`options.rasterizeFormulas` 为可选注入的栅格化器（见 4.1.2）。
- 覆盖的 HTML 结构：h1–h6、p、br、hr、blockquote、ul/ol/li（含嵌套）、任务列表（`input[type=checkbox]` → ☑/☐ 文本，降级记 warning）、strong/em/del/code、pre>code（等宽、保留换行、不做语法着色）、table/thead/tbody/tr/th/td（含 `align`）、`a[href]`（仅 `http`/`https`/`mailto`/`#`，其余降级纯文本并记 warning）、img、sup/sub、mark/kbd、details/summary（降级为「▸ 标题」+ 内容）。脚注相关元素（`.ink-fn` / `sup a`）**无专门分支**：链接按通用 `a[href]` 处理（`#` 锚点放行），上标按通用 `sup` 处理，其余回落纯文本；不保证脚注编号与锚点对应关系保留，不生成 Word 脚注层。
- 公式：优先用注入栅格器转 PNG 嵌入；栅格器缺失 / 抛错 / 返回不全 / 超出 `MAX_FORMULA_IMAGES` 时，剩余公式降级为纯文本（优先取 `annotation[encoding="application/x-tex"]` 的 TeX 源码，等宽字体）并记 warning；`.math-error` 原样保留为纯文本。
- 图片：只嵌入 `data:` URL 图片；远程 `https://` 图片与 `.ink-export-missing` 占位一律不联网抓取，转文字说明并记 warning；docx 不支持的图片格式降级文字说明并记 warning；单张 ≤ 5 MB、产出 buffer ≤ 10 MB，超限抛错（不静默截断）。
- 输入非法（空串 / 非字符串 / 超限）抛中文 `Error`。

#### 4.1.2 `desktop/docx-formula-raster.cjs`

```js
module.exports = { rasterizeFormulas };
/**
 * @param {object} args
 * @param {string} args.html      已带 data-ink-formula 标记的完整 HTML
 * @param {Array<{index:number, tex:string, display:boolean}>} args.items
 * @param {Function} args.BrowserWindow  由主进程注入的 Electron BrowserWindow 构造器
 * @param {string} args.tempDir   写入临时 HTML 的目录
 * @returns {Promise<Array<{index:number, png:Buffer, width:number, height:number}>>}
 */
```

- 窗口：`show:false, sandbox:true, contextIsolation:true, nodeIntegration:false`；只加载本地临时 HTML；会话层拦截一切非 `file:` / `data:` 请求（不联网）；`setWindowOpenHandler` 返回 deny、`will-navigate` preventDefault；用完 destroy，临时文件清理。
- 逐个 `[data-ink-formula="i"]` 取包围盒并 `capturePage(rect)` 得 PNG；单张失败只跳过该条（返回数组缺该 index，由调用方降级）；数量上限由调用方（`MAX_FORMULA_IMAGES`）控制。
- 模块自身不 require electron，构造器与临时目录由主进程注入。

#### 4.1.3 `desktop/docx-import.cjs`

```js
module.exports = {
  DOCX_MAX_BYTES,               // = 10 * 1024 * 1024（压缩后文件大小上限）
  DOCX_MAX_UNCOMPRESSED_BYTES,  // 中央目录声明解压总大小上限（启发式，非解压硬上限），取 64 * 1024 * 1024
  DOCX_MAX_ENTRIES,             // 中央目录声明条目数上限（启发式），取 2000
  inspectDocxBuffer,            // (buffer) => { entries, uncompressedBytes }  纯函数
  docxBufferToMarkdown,         // async (buffer, options = {}) => { markdown, warnings, images }
};
```

- 先做 ZIP 结构检查（PK 魔数、中央目录声明条目数与声明解压总大小），超限抛中文错误；再交给 `mammoth.convertToHtml({ buffer }, { convertImage })`。注意：64 MB 与 2000 两道是**中央目录声明值的启发式防护**，不是解压前生效的硬上限（详见 5.1 与第八节）。
- 图片：不写任何文件、不产生 base64；自定义 `convertImage` 计数并产出占位，Markdown 写成可见文字（形如 `> [Word 图片 N 未导入]`），`images` 返回被忽略张数，warnings 说明。
- mammoth HTML → `turndown` → Markdown，必须自定义规则覆盖：table（GFM 表格）、del/s/strike、img（占位）、`a[href]`（仅保留 `http`/`https`/`mailto`/`#`，其余降级纯文本）、pre/code、sup/sub、嵌套列表、h1–h6。
- 产物为纯文本 Markdown：CRLF 归一为 LF，不留 HTML 标签残留；无法映射的结构降级纯文本并记 warning。
- 不联网、不执行宏、不解出任何文件到磁盘、不调用外部转换服务；输入非法（非 Buffer / 超限 / 非 zip / 损坏）抛中文 `Error`，不假称成功。

### 4.2 桥接设计：两个独立通道

新增**独立通道**，不动 `desktop:perform` 的动作白名单与快照契约（契约 §1.4）。

#### 4.2.1 `desktop:exportDocx`

- **preload**：`exportDocx(html)` + `validExportDocxHtml`，口径与既有 `validExportHtml` 一致：非空字符串、UTF-8 ≤ 10 MB。
- **主进程**：`ipcMain.handle('desktop:exportDocx')`：`isTrusted(event)` → 校验 → `showSaveDialog`（filters `docx`，扩展名必须是 `.docx`）→ `docxExport.htmlToDocxBuffer(html, { title, rasterizeFormulas })` → `files.writeBinaryFile`。
- **返回**：`{ exported, filename, filepath, warnings }` / `{ canceled: true }` / `{ error }`。

#### 4.2.2 `desktop:importDocx`

- **preload**：`importDocx()`（**无参数**）。
- **主进程**：`ipcMain.handle('desktop:importDocx')`：`isTrusted(event)` → `showOpenDialog`（filters `docx`）→ 读取（绝对路径、`.docx`、≤ 10 MB）→ `docxImport.docxBufferToMarkdown` → 目标 `.md` = 同目录 `<原名>.md`，已存在则 `-导入`、`-导入-2`… 递增（**绝不覆盖**）→ `files.writeDocumentAtomic(mdPath, markdown, { eol: 'lf', bom: false })` → 走**既有打开路径** `perform('open', state, { path: mdPath })`（复用 `ipcLock` 串行化与未保存修改确认）→ 返回 perform 结果 + `{ imported: true, source, warnings, images }`。

#### 4.2.3 校验口径的双份约定

沿用既有先例（`validLinkQuery`、任务事件校验）：preload 与主进程各带一份入参校验，两处口径由一致性单测锁住；改一处必须改另一处。本次不扩 `desktop:perform` 白名单，不新增快照参数。

### 4.3 菜单与渲染层接入

- **菜单**（`desktop/main.cjs`）：「文件」菜单在「导出 PDF」之后新增 `导出 Word (.docx)` → `sendCommand('exportDocx')`、`导入 Word (.docx)…` → `sendCommand('importDocx')`。
- **渲染层**（`web/app.js`，仅桌面可达）：
  - `exportDocx()`：复用 `exportDocumentHTML(exportBaseName(), await exportBodyHTML())`（**不加** `PRINT_CSS`），调 `desktop.exportDocx(html)`，沿用 `exportPDF()` 的 busy / toast 模式；成功后 toast 导出路径，`warnings.length` 时追加提示。
  - `importDocx()`：`if (!desktop) toast('导入 Word 目前仅在桌面版提供')`；`desktopBusy` 保护；`const result = await desktop.importDocx()`；`if (result?.canceled) return`；`installNativeDocument(result, 'open')`；`if (result?.session) applySession(result.session)`；toast 提示导入路径与 warnings。
  - `nativeCommand` 增加 `exportDocx` / `importDocx` 两个分支。
  - `web/` 三端共享：新增代码只在 `desktop` 存在时可达，不影响 Web / Android。

## 五、安全模型

### 5.1 导入：`.docx` 一律按不可信输入处理

`.docx` 本质是 ZIP 包，可能藏恶意结构、宏、外部引用与膨胀炸弹。导入链路的边界：

| 风险 | 对策 |
| --- | --- |
| 压缩后体积 | 读盘前 `stat` 与 buffer 长度双重校验 ≤ 10 MB（`DOCX_MAX_BYTES`），这是解压前生效的硬上限；超限抛中文错误，不继续解析 |
| 解压膨胀 / 条目数（声明值启发式） | 仅解析 ZIP 中央目录里**声明**的解压总大小（≤ 64 MB，`DOCX_MAX_UNCOMPRESSED_BYTES`）与条目数（≤ 2000，`DOCX_MAX_ENTRIES`）；超限抛错。**这两道不是解压硬上限**：构造「中央目录声明偏小、实际条目流膨胀巨大」的包理论上可绕过，jszip / mammoth 仍会全量解压，存在残余内存压力风险（见第八节） |
| 恶意宏 / 脚本 | 不执行宏；mammoth 只提取文档文本与结构，不跑任何包内脚本；不加载 OLE / 嵌入对象 |
| 外部资源 / 远程拉取 | 不加载远程资源；会话层不发起非 `file:` / `data:` 请求；图片仅计数 + 文字占位，不回源 |
| `file://` 本地资源 | 不开放 `file://`；不读取包外的本地文件 |
| 路径越界 | 读取路径经主进程边界校验（绝对路径、`.docx` 扩展名）；产物 `.md` 落在源文件同目录，文件名经递增避让，不拼接用户可控的越界路径 |
| 静默覆盖 | 目标 `.md` 已存在时 `-导入`、`-导入-2`… 递增，**绝不覆盖已有文件** |
| 损坏 / 伪装文件 | 非 Buffer、非 zip、PK 魔数不符、中央目录损坏等一律抛错，不假称成功 |

**启发式防护的边界**：`inspectDocxBuffer` 只解析中央目录、不解压任何条目；当前没有流式解压过程中的大小计数。压缩后 10 MB 是唯一在解压前可靠生效的体积硬上限；64 MB / 2000 只用于拦截常见的粗劣 zip bomb，不能视为防膨胀炸弹的硬保证。

### 5.2 导出：不联网、原子写、失败如实报错

- **不联网**：远程 `https://` 图片与未内嵌图片不抓取，转文字说明并记 warning；导出过程不发起网络请求。
- **原子写**：`.docx` 走 `writeBinaryFile`（临时文件 + rename，失败保留原文件）；不以删除原文件作为回退。
- **失败如实报错**：超限、图片格式不支持、栅格化失败等错误向上抛中文文案；toast 展示失败原因，内容仍保留在编辑器中，不谎称已导出。
- **产物体积约束**：单张图片 ≤ 5 MB，整份 buffer ≤ 10 MB，超限抛错而非静默截断。

### 5.3 公式栅格化窗口隔离

公式 PNG 在隐藏窗口里渲染截图，隔离要求比照 PDF 打印窗口并收紧：

- `show:false`，`sandbox:true`、`contextIsolation:true`、`nodeIntegration:false`；只加载本地临时 HTML。
- 会话层拦截一切非 `file:` / `data:` 请求；`setWindowOpenHandler` deny，`will-navigate` preventDefault；不允许弹窗、跳转或外链导航。
- 用完销毁窗口、清理临时文件；单张公式失败只跳过该条，不阻断整份导出。

## 六、降级矩阵

降级原则：**能映射就映射；映射不了就保留可读纯文本并记 warning，不伪造结构、不静默丢内容**。warning 文案方向为中文、面向用户、说明「哪类内容被降级成了什么」；导出侧 warning 随结果回传，导入侧 warning 随导入结果回传，toast / 面板提示。

| 内容结构 | 导出（Markdown → docx） | 导入（docx → Markdown） |
| --- | --- | --- |
| 公式（KaTeX / MathML） | 优先栅格化为 PNG 嵌入；栅格器缺失 / 抛错 / 不全 / 超 200 张时，剩余降级为 TeX 源码等宽纯文本；`.math-error` 保留纯文本；warning 说明降级条数 | mammoth 不识别 OMML / 公式，公式文本尽量落入正文纯文本；无法还原为 LaTeX，warning 提示「公式未按数学公式保留」 |
| 图片（data URL / 本地已内嵌） | 仅嵌入 `data:` 图片；远程 `https://` 与 `.ink-export-missing` 占位不抓取，转文字说明；不支持的图片格式降级文字说明；warning 说明未嵌入图片数量 | 图片不写文件、不产 base64，写成可见占位 `> [Word 图片 N 未导入]`，`images` 计数，warning 说明被忽略张数；不回源、不读图床 |
| 任务列表（`- [ ]` / `- [x]`） | 复选框转 ☑ / ☐ 文本项；列表结构保留；warning 提示复选框以符号呈现 | 无任务列表专门规则：复选框状态丢失，按普通列表纯文本保留；warning 说明 |
| details / summary 折叠块 | 降级为「▸ 标题」+ 正文内容；折叠交互不保留；warning 说明 | Word 无对应结构，内容并入正文纯文本；warning 提示折叠块未保留 |
| 代码块（pre>code） | 等宽字体、保留换行；**不做语法着色**（docx 内不保留 highlight.js 配色）；代码块结构保留 | 映射为围栏代码块；语法标注若 mammoth 未提供则按纯文本代码块；warning 说明语言标注可能丢失 |
| 行内代码 | 等宽字体保留；颜色 / 高亮不保证 | 映射为行内 code |
| 表格（含列对齐） | 映射为 docx 表格；`align` 尽量保留（左 / 中 / 右）；表头保留；宽表排版不保证 | 映射为 GFM 表格；列对齐信息可能丢失；合并单元格 / 嵌套表降级纯文本或简单表，warning 说明 |
| 链接协议 | 仅保留 `http` / `https` / `mailto` / `#`；其余协议（`file:`、自定义协议等）降级为纯文本并记 warning | 同口径：仅保留 `http` / `https` / `mailto` / `#`，其余降级纯文本；链接文字保留 |
| 脚注 / 尾注锚点（`.ink-fn` / `sup a`） | 无专门分支：链接走通用 `a[href]`（`#` 锚点按通用链接放行），`sup` 走通用上标，其余回落纯文本；脚注编号与锚点对应关系不保证保留，不生成 Word 脚注层 | 无脚注专门规则：脚注 / 尾注文本按纯文本落入正文；编号与锚点关系丢失；warning 说明 |
| 加粗 / 斜体 / 删除线 / 上下标 / mark / kbd | 映射对应 docx 行内样式；不支持的装饰降级纯文本 | strong/em/del 映射对应 Markdown；sup/sub 降级纯文本保留内容；mark/kbd 降级普通文本 |
| 标题层级（h1–h6） | 映射为 docx 标题样式；层级保留 | 映射为 `#`–`######`；层级错乱时按降级标题处理 |
| 引用块（blockquote） | 映射为引用样式；嵌套引用保留层级 | 映射为 `>` 引用 |
| 分隔线（hr） | 映射为分割线 | 映射为 `---` |
| 有序 / 无序列表（含嵌套） | 层级与缩进保留；嵌套列表递归映射 | 映射为嵌套 GFM 列表；编号格式（a./i./罗马数字等）归一为有序列表，warning 说明 |
| Word 样式 / 模板 | 不读取 Word 样式模板；字体 / 字号 / 主题色不迁移；按 docx 默认正文导出 | 不还原 Word 命名样式；正文按 Markdown 普通段落处理 |
| 批注（comment） | 本稿不导出批注；编辑器正文不含批注层 | 批注内容不并入正文；warning 提示批注已忽略 |
| 修订跟踪（track changes） | 本稿不导出修订标记 | 不还原修订；接受 / 拒绝状态不保留，正文按 mammoth 提取结果处理；warning 说明 |
| 文本框 / 浮动对象 | 不映射为浮动排版；内容若可提取则并入正文纯文本，否则忽略；warning 说明 | 同口径：文本框内容并入正文或忽略，warning 说明 |
| 页眉 / 页脚 / 页码 | 不导出页眉页脚；正文不含其内容 | 页眉页脚文本不并入正文；warning 提示已忽略 |
| 目录（TOC） | 不生成 Word 目录域 | 目录条目按普通文本 / 标题层级保留；不保留可点击目录域 |
| 嵌入对象（OLE / 公式对象 / 音频视频） | 不嵌入；不抓取；转文字说明 | 不提取嵌入对象；warning 提示对象已忽略 |

## 七、依赖与许可证

四个直接依赖已在 `package.json` 的 `dependencies`（契约 §0 已核实锁定），随 Electron asar 分发给桌面用户；本稿**不新增 npm 依赖**。

| 包 | 版本 | 许可证 | 在本稿中的用途 | 打包 / 登记 |
| --- | --- | --- | --- | --- |
| `docx` | 9.16.2 | MIT | 导出侧：HTML 结构 → docx 文档对象与 PNG / 文本嵌入 | 进入 `dependencies`，随 asar 分发；`licenses/` 新增告知并在 `licenses/third-party-original.txt` 追加条目 |
| `node-html-parser` | 9.0.22 | MIT | 导出侧：解析注入的 HTML 节点、按结构构造 docx 段落 | 同上 |
| `mammoth` | 1.13.1 | BSD-2-Clause | 导入侧：`.docx` 包 → HTML（提取文本与结构） | 同上 |
| `turndown` | 7.2.5 | MIT | 导入侧：mammoth HTML → Markdown（自定义规则） | 同上 |

登记约束（契约 §2）：

- 为四个包在 `licenses/` 新增告知文件，并在 `licenses/third-party-original.txt` 追加条目；**不得删除现有文件**。
- 四个包的传递依赖（如 `jszip`、`@xmldom/xmldom`、`fflate`、`nanoid`、`css-select`、`entities`、`@mixmark-io/domino` 等）随依赖树一并打包，其许可证告知以 `licenses/` 登记与打包产物内 `THIRD-PARTY-NOTICES.txt` 既有流程为准，本稿不逐一展开。
- `licenses/` 目录已在 electron-builder `files` 与 `extraFiles` 配置内（`package.json:49`、`101-103`），新增告知无需改打包配置。

## 八、未覆盖边界（如实列出，不写成已覆盖）

以下内容本稿**不做**，验收时不得以「已支持」表述：

| 未覆盖项 | 说明 |
| --- | --- |
| 真实 Word 打开验证 | 本稿只在 Node 单测与桌面 e2e 层面验证产物可被 mammoth 读回；未在 Microsoft Word / WPS / Pages 等真实办公套件中逐份打开核对排版。真实套件兼容性需后续真机抽查 |
| Android 端 | 导入 / 导出仅桌面端；Android WebView 不提供入口，也不打包相关转换路径 |
| 真实中文输入法走查 | 本稿不覆盖 IME 组合态下的菜单 / 导入操作走查（参照 `docs/ime-checklist.md`）；编辑器既有输入行为不因本稿改变 |
| Word 高级排版 | 样式模板、目录域、页眉页脚、批注、修订跟踪、文本框、复杂编号列表、多栏排版、嵌入 OLE 对象均不还原，降级口径见第六节 |
| 解压膨胀防护的残余风险 | 64 MB / 2000 两道只校验中央目录**声明值**；声明偏小的流膨胀包理论上可绕过，jszip / mammoth 全量解压可能带来内存压力。解压过程中的流式大小计数 / 硬上限尚未实现，属已知残余风险，不在本稿闭环 |
| 图片保留策略 | 导入侧图片不落地、不转存、不读图床，仅留文字占位；导出侧仅内嵌已有 data URL 图片，不补抓远程图。图片在 Word ↔ Markdown 之间的保真往返不在本稿 |
| 双向保真往返 | 不保证「导出 docx → 再导回 Markdown」与原文逐字节一致；降级矩阵内的内容在往返后会丢失格式信息 |
| EPUB / 长图导出 | 路线图功能 14 的其余格式，另立条目，不在本稿 |
| 联网转换 / 云端协同 | 不调用外部转换服务、不上传文档；云同步属 AGENTS.md 明确非目标 |
| 多 Agent / 自动编排 | 本稿不引入多 Agent 协作、任务间编排、后台常驻；导入动作由用户显式发起，结果经既有打开路径载入 |

## 九、需要维护者拍板与本稿判断记录

### 9.1 需维护者拍板

1. **导入范围是否纳入**：`.docx → Markdown` 是路线图外新增（见 1.2）。本稿按「保守降级、仅桌面、图片不落地」的口径设计；是否随本切片纳入，或拆成独立后续条目，需拍板。
2. **导入图片占位形态**：当前口径为不落地的文字占位 `> [Word 图片 N 未导入]`；若维护者要求落地图片到文档附件目录，属扩大范围，需另定图片策略与写盘入口。
3. **导出公式栅格化的失败兜底**：当前口径为栅格化不全时剩余公式降级 TeX 纯文本；是否接受公式以纯文本形态出现在交付 docx 中。

### 9.2 契约未明确、本稿做出的判断（供复核）

以下判断冻结契约未逐条规定，列出供维护者复核；若与契约冲突，以契约为准并回改本稿：

1. **切片顺序**（详见计划文档）：先做无 electron 依赖的纯函数模块（导出转换 → 导入转换），再做栅格化注入与桥接 / 菜单 / 渲染层集成，最后登记许可证与测试。理由是纯函数模块可由 Node 单测独立验收，Electron 面最后接入。
2. **导入产物位置**：`.md` 落在源 `.docx` 同目录，文件名 `<原名>.md`，重名递增 `-导入` / `-导入-2`…（契约 §1.3/§1.4 给定递增规则，同目录为本稿确认）。
3. **降级矩阵中 Word 特有结构的保守口径**：批注、修订、文本框、页眉页脚、目录、编号列表、嵌入对象等，契约未逐项列策略；本稿统一按「并入可读纯文本或忽略 + warning」处理，不做高级排版还原。
4. **非桌面端入口**：Web / Android 不显示 Word 导入 / 导出入口；既有 HTML / PDF 导出在 Web / Android 的路径保持不变。
5. **warning 呈现**：导出 / 导入的 warnings 均经通道结果回传，渲染层 toast 追加展示；不新增持久化 warning 面板。
6. **测试边界**：开发期间只跑新增的 `tests/docx-*.test.cjs`；`tests/docx-bridge.test.cjs` 只锁 preload / 主进程校验一致性、信任拒绝与菜单顺序；重名递增不覆盖由桌面 e2e 碰撞用例覆盖；`.docx` 扩展名强制为主进程 handler 校验，当前暂无自动化断言；集成阶段在 `tests/desktop-e2e.cjs` 补最小覆盖，跑不了则在 PR 描述如实说明（契约 §2）。
7. **不改 CI**：`npm test` 已自动纳入 `tests/*.test.cjs`，无需改 CI；若后续新增独立 npm script，才需登记进 `.github/workflows/ci.yml`。
