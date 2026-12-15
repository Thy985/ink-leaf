# 墨页 PDF 预览与导出增强 · 实施计划

日期：2026-12-15
状态：S1–S6 已实施并跑完机器门（结果见 §六）；对抗性复审与维护者人工检查未做
上游：`docs/superpowers/specs/2026-12-15-pdf-preview-and-export-design.md`
范围：仅桌面端；不改 `desktop:perform` 白名单与快照契约；不联网；预览不写盘。改动落在当前工作分支 `feat/word-import-export`，尚未提交。

## 一、切片

| 切片 | 内容 | 可独立验收的标志 |
| --- | --- | --- |
| S1 | 导出选项纯函数 `desktop/pdf-export.cjs` | 纯 Node 单测全绿：纸张 / 边距 / 页眉页脚模板 / 最小边距放宽 / 非法选项抛错 |
| S2 | 书签后处理 `desktop/pdf-outline.cjs` | 纯 Node 单测全绿：pdf-lib 造夹具 → 追加书签 → pdf.js 读回层级；失败退回原 PDF |
| S3 | 桥接与主进程通道（导出选项、预览选文件） | 一致性单测全绿：preload 与主进程结论相同、未信任 event 拒绝、菜单顺序 |
| S4 | 预览：自定义协议 + 预览窗口 + 预览页面 | 桌面 e2e：窗口打开、渲染出页、页码 / 缩放可用、协议白名单外路径 404 |
| S5 | 渲染层接入（设置对话框、菜单条目、预览入口） | 机器门全绿；桌面 e2e 新增用例通过 |
| S6 | 依赖、许可证、check 脚本、文档 | `npm run check` 全绿，licenses 与 README / `docs/windows.md` 齐备 |

S1、S2 互不依赖；S3 依赖 S1；S4 与 S3 可并行；S5 依赖 S3、S4；S6 收尾。

## 二、实施前已核实的代码事实

- 导出管线与 PDF 打印入口：`web/app.js:1892-1990`、`desktop/main.cjs:532-558`。
- 桥接双份校验先例：`desktop/preload.cjs`、`tests/docx-bridge.test.cjs`（打桩 electron 加载真实 preload / main）。
- 菜单模板：`desktop/main.cjs:444`；e2e 用 `cmd('exportPdf')` 直接导出：`tests/desktop-e2e.cjs:350-380`。
- 探测结论（Electron 44.9.2 实测）：页眉页脚可用；`generateDocumentOutline` 不产出 `/Outlines`；书签后处理可行；`file://` 下 fetch 本地被拦、Worker 可创建。

## 三、任务拆解

### S1 导出选项纯函数

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/pdf-export.cjs`（CommonJS、`'use strict'`、**不 require electron**、不联网） |
| 产出 | `desktop/pdf-export.cjs`、`tests/pdf-export.test.cjs` |
| 签名 | `PAPER_SIZES`、`MARGIN_PRESETS`、`DEFAULT_PDF_OPTIONS`、`normalizePdfOptions(raw)`（非法抛中文 `Error`）、`resolveMargins(options)`（英寸）、`buildPrintToPdfOptions(options, { title })` |
| 实现要点 | 未知键拒绝；枚举 / 布尔严格校验；缺失取默认；`landscape` 互换宽高；开启页眉或页码时上下边距取 `max(预设, 12 mm)`；`preferCSSPageSize:false`；页眉文本用主进程侧转义后的标题；页脚 `pageNumber / totalPages` |
| 验证 | `node --test tests/pdf-export.test.cjs`：默认选项与今天行为等价（normal = 18/16 mm）、每个枚举值、未知键 / 非布尔 / 非字符串 / 数组 / null 的报错文案、标题转义（`<script>` 等）、最小边距放宽 |

### S2 书签后处理

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/pdf-outline.cjs`（**不 require electron**；pdf.js 用 dynamic `import()`） |
| 产出 | `desktop/pdf-outline.cjs`、`tests/pdf-outline.test.cjs` |
| 签名 | `MAX_OUTLINE_ITEMS`（500）、`normalizeText`、`matchHeadings(headings, pages)`、`buildTree(items)`、`addOutlineToPdf(buffer, headings)` → `{ buffer, matched, skipped, warnings }` |
| 实现要点 | 文本两边 NFKC + 去空白；顺序匹配（页码单调不减）；层级折叠成树；pdf-lib 追加 `/Outlines`（`/XYZ null null null`）；pdf.js 解析参数关闭脚本求值与 XFA，指定 `cmaps/` 与 `standard_fonts/`（目录以正斜杠结尾）；解析或写入失败退回原 buffer 并记 warning；用完 `loadingTask.destroy()` |
| 验证 | `node --test tests/pdf-outline.test.cjs`：用 pdf-lib 造两页夹具（含重复标题）验证顺序匹配与层级；`normalizeText` 对康熙部首归一；空标题 / 定位不到 / 非 Buffer / 空 headings 的退化路径；产物用 pdf.js `getOutline()` 读回断言标题与层级 |

### S3 桥接与主进程通道

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/preload.cjs`、`desktop/main.cjs`、`desktop/pdf-preview.cjs`（预览的校验与协议白名单，纯函数部分可单测） |
| 产出 | 改动上述文件；新增 `tests/pdf-bridge.test.cjs` |
| 通道 | `desktop:exportPdf(html, options)`：preload `validPdfExportOptions` 与主进程同名函数同口径；主进程 `isTrusted` → 校验 → `showSaveDialog` → 打印 →（`outline`）书签 → `writeBinaryFile`，返回 `{ exported, filename, filepath, warnings }` / `{ canceled }` / `{ error }`。`desktop:previewPdf()`（无参）：`isTrusted` → `showOpenDialog` → 校验 → 读入 → 开窗。`desktop:pdfDocument`：只对 `inkstone-pdf://viewer` 信任，返回当前窗口那份文档 |
| 边界 | 不扩 `desktop:perform` 白名单；预览不写盘；PDF 体积上限 `PDF_MAX_BYTES`（50 MB）与 `%PDF-` 文件头校验在主进程 |
| 验证 | `node --test tests/pdf-bridge.test.cjs`：选项校验一致性向量、未知键拒绝、未信任 event 在三个通道都被拒、协议白名单函数拒绝越界 / 非白名单、菜单条目顺序（`导出 PDF` → `导出 Word (.docx)` → `导入 Word (.docx)…` → `导出 PDF 设置…` → `预览 PDF…`） |

### S4 预览：协议、窗口、页面

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/pdf-preview.cjs`（协议注册与 handler、窗口创建、路径校验）、`desktop/pdf-viewer-preload.cjs`、`web/pdf-viewer.html`、`web/pdf-viewer.js`、`web/pdf-viewer.css` |
| 产出 | 上述新文件；`scripts/build-web.mjs` 扩展（vendor 化 pdf.js 资源 + notices） |
| 实现要点 | `registerSchemesAsPrivileged` 在 ready 之前；handler 固定白名单 + 根目录内解析 + 只读；窗口 sandbox / contextIsolation / 无 Node / 禁弹窗与导航；页面独立 CSP；懒渲染 + 离屏销毁 canvas；文字层可选中；缩放 50%–300% 与适应宽度；键盘与 Ctrl+滚轮；加密 / 损坏 / 超限如实提示 |
| 验证 | `npm run build:web` 后桌面 e2e：预览窗口 URL 为 `inkstone-pdf://viewer/pdf-viewer.html`、页数正确、canvas 有墨迹、文字层有 span、翻页与缩放改变状态；越界路径 404；关闭后再次预览复用窗口 |

### S5 渲染层接入

| 项 | 内容 |
| --- | --- |
| 负责模块 | `web/app.js`、`web/index.html`（新增 `#pdf-export-dialog`）、`web/styles.css` |
| 产出 | 三个文件改动；`tests/desktop-e2e.cjs` 增补用例 |
| 实现要点 | `exportPDF()` 行为不变（按当前设置直接导出）；新增 `openPdfExportDialog()`（确认后保存设置并导出）与 `previewPdf()`；设置存 `localStorage` 键 `inkstone.pdf.export.v1`（读写 try/catch）；`PRINT_CSS` 去掉 `@page` 规则；`nativeCommand` 增 `exportPdfSettings` / `previewPdf` 分支；非桌面端提示「仅桌面版提供」 |
| 验证 | `npm run check && npm test`；`npm run test:desktop`（触及 Electron 行为，必须跑）：设置对话框导出横向 Letter + 页眉 + 页码 + 书签并用 pdf.js 读回断言（书签层级、页面宽高、页眉标题、页脚页码）；「导出 PDF」直接导出仍通过既有断言，且沿用上次设置 |

### S6 依赖、许可证、文档

| 项 | 内容 |
| --- | --- |
| 依赖 | `pdfjs-dist@6.5.438` 移到 `dependencies`（主进程用 legacy 构建）；新增 `pdf-lib@1.17.1`；两者都锁精确版本，`npm ci` 可复现 |
| 打包 | electron-builder `files` 排除 `node_modules/pdfjs-dist/{build,web,types,wasm,iccs,image_decoders}` 与 `**/*.map`，asar 只保留 legacy `pdf.mjs` + `cmaps` + `standard_fonts` |
| 许可证 | `licenses/pdfjs-dist-Apache-2.0.txt`、`licenses/pdf-lib-MIT.txt`、`licenses/pdf-lib-standard-fonts-MIT.txt`、`licenses/pdf-lib-upng-MIT.txt`、`licenses/tslib-0BSD.txt`（pdf-lib 嵌套副本）；`pako` 复用既有告知文件；`licenses/third-party-original.txt` 追加条目；`scripts/build-web.mjs` 的 notices 列表加入 `pdfjs-dist` |
| 脚本 | `npm run check` 追加 `desktop/pdf-export.cjs`、`desktop/pdf-outline.cjs`、`desktop/pdf-preview.cjs`、`desktop/pdf-viewer-preload.cjs`、`web/pdf-viewer.js` |
| 文档 | `README.md` 功能段与版本记录、`docs/windows.md` 行为与边界、设计稿「未覆盖边界」同步 |

## 四、验证闭环（按 AGENTS.md）

1. **机器门**：`npm run check && npm test` 全绿；触及 Electron 行为，`npm run test:desktop` 必须跑。红了先修或如实报告，不交红。
2. **对抗性复审**：由未参与本次变更的干净上下文代理会话执行，输入只有 diff、AGENTS.md 与验证矩阵，只产出 findings。
3. **人工检查**：维护者只看四处——`inkstone-pdf` 协议白名单与 CSP（红线）、导出选项校验的双份一致性、意图与范围、真机行为抽查（真实中文 PDF 预览与书签在阅读器中的表现）。
4. **合并权**：只由维护者 merge；代理可提交、推送、开 PR。

## 五、风险与回退

| 风险 | 对策 |
| --- | --- |
| pdf-lib 重存改变 PDF（体积、结构） | 书签关闭时完全不碰；开启时任何异常退回原 buffer；e2e 断言产物仍以 `%PDF-` 开头且体积量级不变 |
| 标题匹配误命中（重复标题、页眉文档名） | 顺序匹配保证页码单调不减；定位不到就跳过并记 warning |
| 自定义协议扩大攻击面 | 固定白名单、只读、根目录内解析、永不提供用户文件；预览窗口无 Node、禁导航与弹窗 |
| 预览内存（长文档） | 懒渲染 + 离屏销毁 canvas + canvas 单边上限 |
| 安装包体积 | vendor 资源实测约 4.9 MB；asar 内 pdfjs 只留 legacy + cmaps + fonts |

回退：改动集中在新增文件与「导出 PDF 设置… / 预览 PDF…」两条菜单项；「导出 PDF」默认选项等价于今天行为，移除新条目与新模块即回退。

## 六、实施结果（2026-12-15）

| 项 | 结果 |
| --- | --- |
| `npm run check` | 全绿（含 5 个新文件） |
| `npm run build:web` | 成功，生成 `web/vendor/pdf/`（约 4.9 MB） |
| `npm test` | 346 通过 / 0 失败（新增 `tests/pdf-export.test.cjs` 16 例、`tests/pdf-outline.test.cjs` 6 例、`tests/pdf-bridge.test.cjs` 7 例） |
| `npm run test:desktop` | 新增两条用例通过：「导出 PDF 设置：横向 Letter、页眉标题、页脚页码与书签大纲可读回；直接导出沿用上次设置」「内置 PDF 预览：独立窗口渲染、文字层、缩放与协议白名单」 |
| 既有测试的连带改动 | `main.cjs` 顶层新增 `protocol.registerSchemesAsPrivileged`，六个打桩 electron 的单测（docx-bridge、folder-open-security、folder-rename、recent-docs、session-data-protection、task-runtime）补 `protocol` 桩 |
| 未做 | 对抗性复审（已由干净上下文代理完成，无阻断，findings 修复见下）、维护者人工检查、真机安装包内 asar 的 ESM 动态 import 抽查、真实阅读器核验书签 |

### 对抗复审后的修复（2026-12-15）

- I-1：`pdf-bridge` 一致性用例成功路径改为深比较 preload 实际 IPC 参数与主进程归一化结果（原先只比成败/文案）。
- I-2：协议新增 `resolveExistingViewerAsset()`，`realpath` 复核最终文件与根目录，挡住词法合法但经符号链接 / junction 跳出 vendor 根的资源；补链接逃逸夹具。`isViewerUrl` 额外拒绝 userinfo 与显式端口。
- I-3：书签匹配精度（目录页 / 短标题误命中）本轮不做版式级算法改造，改为在 `docs/windows.md` 与设计稿「未覆盖边界」明确限制，并加特征测试锁定当前行为。
- 低风险加固：pdf.js 动态 import 失败后清空缓存允许重试；逐页 `page.cleanup()`；预览窗口显式 `webSecurity` / `nodeIntegrationInSubFrames` / `webviewTag` 等安全项并拦 `will-redirect`；临时导出 HTML 以 `0o600` 写入；`previewPdf` 成功响应不再回传绝对路径；预览页 `pagehide` 时销毁加载任务；e2e 缩放 / 关窗等待改为轮询。
- 未采纳项：`writeBinaryFile` 的 10 MB 上限为既有约束且导出 HTML 入参本身 ≤10 MB，输出不会量级膨胀，不在本次改；pdf-lib 不进聚合 `THIRD-PARTY-NOTICES` 与 docx/mammoth 同模式，独立 LICENSE 已随包分发；预览文档代际号属同用户窗口复用的极窄竞态，暂不增加通道复杂度。

### 提交基线与桌面回归归因（2026-12-15）

- Word 功能已以 squash/重放提交合入 `origin/main`（`e97cfb6` 等，SHA 与特性分支不同），本地 `feat/word-import-export` 落后 117 个提交。PDF 改动先在旧基线留检查点 `6cebd38`，再 cherry-pick 到基于最新 `origin/main` 的 `feat/pdf-preview-export`；仅 `package.json`（check 脚本并集）、`web/styles.css`（末尾追加并集）、`desktop/main.cjs`（菜单并集，保留上游「重做（备用）」修复）三处冲突，均为同位置追加，已逐行核对删除行仅为旧版基础 PDF 实现。
- 移植后机器门：`npm run check` 通过；`npm test` **375/375**；`npm run test:desktop` 中 PDF 两条新 e2e 与全部确定性用例通过，R1 真实 Provider 段 60s 未等到提案卡。
- R1 失败与本次改动无关的对照证据：在纯净 `origin/main`（detached `e97cfb6`，不含任何 PDF 提交）上复跑同一套件，R1 在同一位置、同一报错失败（`tests/desktop-e2e.cjs` 行号因缺少 PDF 新增而不同）。失败截图显示行内候选卡已生成，疑似慢推理模型 × L2 并发 3 候选超过 60s 预算，且该模型对新选区消息包装偶发「未提供原文」回复；属上游 AI 链路 / 外部服务问题，不在 PDF PR 范围内修改。R2/R3 依赖 R1 成功路径，未在移植后跑过，但 PDF 不触碰任务运行时，相关单测全绿，且移植前旧基线上 R1–R3 曾 ALL PASS 51。
- CI（Linux）首跑暴露两个跨平台单测口径：反斜杠在 POSIX 不是路径分隔符、`D:\...` 不是 Linux 绝对路径。生产侧改为在词法解析时一律拒绝 `\`（含 `%5C` 解码结果，Windows 目标上本就不是合法资源名），测试改用 `path.resolve` 生成当前平台绝对路径；Windows 本地 375/375。
