# 墨页 Word（.docx）导入 / 导出 · 实施计划

日期：2026-12-14
状态：待维护者拍板后实施
上游：`docs/superpowers/specs/2026-12-14-word-import-export-design.md`（设计稿）、会话内冻结契约 `contract.md`（唯一口径来源）
范围：按设计稿落地 `.docx` 双向交换；不改任务语义、不改 `desktop:perform` 动作白名单与快照契约、不新增 npm 依赖、不联网。分支：`feat/word-import-export`。

> 本计划的模块签名、上限、通道命名与测试登记一律以契约为准；契约与代码事实冲突时先报告，不改口径。

## 一、为什么这样切片

设计稿的能力分四层：纯函数转换（导出 / 导入）、公式栅格化、桥接与菜单、渲染层接入。切片按「可独立验收」拆开，优先把不依赖 Electron 的纯函数模块跑在 Node 单测下，Electron 面最后接入：

| 切片 | 内容 | 可独立验收的标志 |
| --- | --- | --- |
| S1 | 导出转换纯函数 `docx-export.cjs` | 纯 Node 单测全绿，产物可被 mammoth 读回 |
| S2 | 导入转换纯函数 `docx-import.cjs` | 纯 Node 单测全绿，损坏 / 超限包被拒 |
| S3 | 公式栅格化 `docx-formula-raster.cjs`（注入式） | 打桩窗口下编排逻辑单测全绿；真实窗口由桌面 e2e 抽查 |
| S4 | 桥接：preload 两方法 + 主进程两 handler + 一致性校验 | 桥接口径一致性单测全绿，信任 / 扩展名 / 避让规则锁定 |
| S5 | 菜单 + 渲染层接入（`web/app.js` 两分支） | 机器门全绿，桌面 e2e 最小覆盖通过 |
| S6 | 许可证登记、check 脚本登记、文档留档 | `npm run check` 全绿，licenses 条目齐备 |

S1 与 S2 互不依赖，可并行；S3 被 S1 的栅格化注入口调用；S4 依赖 S1–S3 的模块导出；S5 依赖 S4；S6 可与 S5 收尾并行。

## 二、现状事实（实施前已核实，详见设计稿第二节）

- 渲染层唯一 HTML 导出管线：`web/app.js` 的 `exportBodyHTML()` → `exportDocumentHTML(title, body)`，本地图已内嵌 data URL，未内嵌留 `.ink-export-missing` 占位；公式为 KaTeX MathML-only 输出。
- 主进程既有导出骨架：`desktop/main.cjs` 的 `desktop:exportHtml` / `desktop:exportPdf`（`isTrusted` → 10 MB 校验 → 对话框 → 原子写）；PDF 隐藏沙箱窗口为栅格化窗口的隔离先例。
- 写盘入口：`files.writeBinaryFile`（二进制原子写）、`files.writeDocumentAtomic`（文档原子写，`{ eol, bom }`）。
- 既有打开路径：`perform('open', snapshot, { path })` → `assertSupportedPath` → `openCandidate`（读盘 → 未保存修改确认 → 提交），经 `ipcLock` 串行化。
- 校验双份先例：preload 与主进程各带一份校验，一致性由单测锁住（`validLinkQuery`、任务事件校验、`tests/task-runtime.test.cjs`）。
- 四个依赖已锁定在 `dependencies`：`docx@9.16.2`(MIT)、`node-html-parser@9.0.22`(MIT)、`mammoth@1.13.1`(BSD-2-Clause)、`turndown@7.2.5`(MIT)。

## 三、任务拆解

### S1 导出转换纯函数

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/docx-export.cjs`（CommonJS、`'use strict'`、**不得 require electron**、不得 `require web/`、不得联网） |
| 产出文件 | `desktop/docx-export.cjs`、`tests/docx-export.test.cjs` |
| 签名 | `DOCX_MAX_HTML_BYTES`、`MAX_FORMULA_IMAGES`（200）、`htmlToDocxBuffer(html, options)` → `{ buffer, warnings }`（契约 §1.1） |
| 实现要点 | 解析注入 HTML 节点；覆盖 h1–h6 / p / br / hr / blockquote / ul-ol-li 嵌套 / 任务列表 / strong-em-del-code / pre>code / table 含 align / a[href] 协议白名单 / img / sup-sub / mark-kbd / details-summary；脚注相关元素（`.ink-fn` / `sup a`）无专门分支，走通用链接 / 上标 / 纯文本降级；公式优先走注入 rasterizer，缺失 / 抛错 / 不全 / 超量降级 TeX 纯文本；图片仅嵌 data URL，远程与占位转文字说明；单张 ≤ 5 MB、buffer ≤ 10 MB，超限抛错；非法输入抛中文 `Error` |
| 验证方式 | `node --check desktop/docx-export.cjs`；`node --test tests/docx-export.test.cjs`（开发期间只跑本文件）；产物 buffer 必须是合法 ZIP（`PK\x03\x04` 开头）且可被 mammoth 读回 |

### S2 导入转换纯函数

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/docx-import.cjs`（CommonJS、`'use strict'`、**不得 require electron**、不得联网、不解出文件到磁盘、不执行宏） |
| 产出文件 | `desktop/docx-import.cjs`、`tests/docx-import.test.cjs` |
| 签名 | `DOCX_MAX_BYTES`（10 MB）、`DOCX_MAX_UNCOMPRESSED_BYTES`（64 MB）、`DOCX_MAX_ENTRIES`（2000）、`inspectDocxBuffer(buffer)`、`docxBufferToMarkdown(buffer, options)` → `{ markdown, warnings, images }`（契约 §1.3） |
| 实现要点 | 先做 ZIP 结构检查（PK 魔数、中央目录声明条目数与声明解压总大小，启发式防护，非解压硬上限）；`mammoth.convertToHtml` 自定义 `convertImage` 只计数 + 占位；turndown 自定义规则覆盖 table / del-s-strike / img 占位 / a[href] 协议白名单 / pre-code / sup-sub / 嵌套列表 / h1–h6；CRLF 归一 LF、不留 HTML 残留；无法映射结构降级纯文本并记 warning；非 Buffer / 超限 / 非 zip / 损坏抛中文 `Error`，不假称成功 |
| 验证方式 | `node --check desktop/docx-import.cjs`；`node --test tests/docx-import.test.cjs`；用最小合法 docx fixture 与损坏 / 声明压缩体积超限 / 声明条目数超限 / 声明解压大小超限夹具分别断言（夹具只写中央目录声明值，不实际解压） |

### S3 公式栅格化注入模块

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/docx-formula-raster.cjs`（CommonJS、`'use strict'`、**不得 require electron**；构造器与临时目录由主进程注入） |
| 产出文件 | `desktop/docx-formula-raster.cjs`；编排逻辑并入 `tests/docx-export.test.cjs` 或本模块单测（契约未单列文件，随 S1 登记） |
| 签名 | `rasterizeFormulas({ html, items, BrowserWindow, tempDir })` → `[{ index, png, width, height }]`（契约 §1.2） |
| 实现要点 | 隐藏窗口 `show:false, sandbox:true, contextIsolation:true, nodeIntegration:false`；只加载本地临时 HTML；会话层拦截非 `file:` / `data:` 请求；`setWindowOpenHandler` deny、`will-navigate` preventDefault；逐节点取包围盒 `capturePage(rect)`；单条失败只跳过该 index；用完 destroy 窗口、清理临时文件；数量上限由调用方控制 |
| 验证方式 | 打桩 `BrowserWindow` / `capturePage` 下验证：窗口参数、按 index 截图、单条失败缺项不阻断、窗口 destroy 与临时文件清理；真实窗口行为由 S5 桌面 e2e 抽查 |

### S4 桥接与主进程通道

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/preload.cjs`、`desktop/main.cjs`；复用 `desktop/files.cjs`、`desktop/names.cjs` 既有入口 |
| 产出文件 | 改动上述既有文件；新增 `tests/docx-bridge.test.cjs` |
| 通道 | `desktop:exportDocx`：preload `exportDocx(html)` + `validExportDocxHtml`（与 `validExportHtml` 同口径：非空字符串、UTF-8 ≤ 10 MB）；主进程 `isTrusted` → 校验 → `showSaveDialog`（filters `docx`，扩展名必须 `.docx`）→ `htmlToDocxBuffer` → `writeBinaryFile`；返回 `{ exported, filename, filepath, warnings }` / `{ canceled: true }` / `{ error }`。`desktop:importDocx`：preload `importDocx()`（无参）；主进程 `isTrusted` → `showOpenDialog`（filters `docx`）→ 读取（绝对路径、`.docx`、≤ 10 MB）→ `docxBufferToMarkdown` → 同目录 `<原名>.md`，重名 `-导入` / `-导入-2`… 递增（绝不覆盖）→ `writeDocumentAtomic(mdPath, markdown, { eol: 'lf', bom: false })` → 既有 `perform('open', state, { path: mdPath })` → 返回 perform 结果 + `{ imported: true, source, warnings, images }`（契约 §1.4） |
| 边界 | 不扩 `desktop:perform` 动作白名单，不改快照契约；preload 与主进程校验双份同口径；导入不新增「打开文档」写通道 |
| 验证方式 | `node --check` 两个文件；`node --test tests/docx-bridge.test.cjs`：锁 preload 与主进程导出 HTML 校验同结论、未信任 event 拒绝、可信但非法的导出 HTML 如实报错、菜单条目顺序（手法参照 `tests/task-runtime.test.cjs`）。桥接单测不含文件系统行为：重名递增不覆盖由 S5 桌面 e2e 碰撞用例覆盖；`.docx` 扩展名强制为主进程 handler 校验，当前桥接 / e2e 均无对应断言；导入走既有 open 路径（打桩 `perform`），不新增写通道 |

### S5 菜单与渲染层接入

| 项 | 内容 |
| --- | --- |
| 负责模块 | `desktop/main.cjs`（菜单）、`web/app.js`（渲染层，仅桌面可达） |
| 产出文件 | 改动上述既有文件；`tests/desktop-e2e.cjs` 增最小覆盖 |
| 菜单 | 「文件」菜单在「导出 PDF」之后新增 `导出 Word (.docx)` → `sendCommand('exportDocx')`、`导入 Word (.docx)…` → `sendCommand('importDocx')` |
| 渲染层 | `exportDocx()`：复用 `exportDocumentHTML(exportBaseName(), await exportBodyHTML())`（不加 `PRINT_CSS`），调 `desktop.exportDocx(html)`，沿用 `exportPDF()` 的 busy / toast 模式；成功 toast 路径，有 warnings 追加提示。`importDocx()`：`!desktop` 时 toast「导入 Word 目前仅在桌面版提供」；`desktopBusy` 保护；`installNativeDocument(result, 'open')`；`result.session` 存在时 `applySession`；toast 导入路径与 warnings。`nativeCommand` 增 `exportDocx` / `importDocx` 分支；新增代码只在 `desktop` 存在时可达，不影响 Web / Android |
| 验证方式 | `npm run check && npm test`；`npm run test:desktop`（触及 Electron 行为必跑）；桌面 e2e 最小覆盖：导出成功回传路径与 warnings、导入产物在编辑器打开、取消对话框不落地；**重名碰撞用例**（`tests/desktop-e2e.cjs`）：预置同名 `.md` 与 `-导入.md` 哨兵，断言产物落到 `-导入-2.md` 且既有文件字节未被改写；`.docx` 扩展名拒绝为主进程 handler 校验，暂无自动化断言；非桌面端入口不可达为渲染层 `!desktop` 守卫，桌面 e2e 不可达；e2e 跑不了则在 PR 描述如实说明 |

### S6 登记与留档

| 项 | 内容 |
| --- | --- |
| 负责模块 | `licenses/`、`package.json`（仅 `check` 脚本）、文档 |
| 产出文件 | 四个包的许可证告知文件；`licenses/third-party-original.txt` 追加条目（不删现有文件）；`package.json` `check` 脚本补 `node --check desktop/docx-export.cjs`、`node --check desktop/docx-import.cjs`、`node --check desktop/docx-formula-raster.cjs` |
| 验证方式 | `npm run check` 全绿；`npm test` 纳入新增 `tests/*.test.cjs`（契约 §2：`npm test` 已自动 glob，无需改 CI）；若后续新增独立 npm script，才需登记进 `.github/workflows/ci.yml` |

## 四、新增单测文件清单

| 文件 | 覆盖要点 | 归属切片 |
| --- | --- | --- |
| `tests/docx-export.test.cjs` | 各 HTML 结构映射；公式栅格化成功 / 缺失 / 抛错 / 缺项 / 超 200 降级 TeX；data URL 图片嵌入、远程图与占位转文字说明、不支持格式降级；单张 5 MB 与总 buffer 10 MB 超限抛错；空串 / 非字符串 / 超限非法输入；产物 ZIP 魔数与 mammoth 读回；warnings 为中文可读文案 | S1（含 S3 打桩编排） |
| `tests/docx-import.test.cjs` | 合法最小 docx → Markdown 结构；ZIP 魔数、压缩后 10 MB 硬上限拒绝；中央目录声明条目数 2000 / 声明解压 64 MB 超限拒绝（启发式，夹具只写声明值）；图片占位计数与 `images` 返回；turndown 规则（表格 / 删除线 / 链接协议 / 代码块 / 上下标 / 嵌套列表 / 标题）；CRLF→LF、无 HTML 残留；非 Buffer / 非 zip / 损坏抛中文错误；不产生 base64、不写磁盘 | S2 |
| `tests/docx-bridge.test.cjs` | preload 与主进程导出 HTML 校验同结论（向量：非空字符串、UTF-8 字节上界、非法类型）；`isTrusted` 不信任 event 拒绝；可信但非法的导出 HTML 如实报错；菜单在「导出 PDF」之后注册两条目。**不覆盖**：导入重名递增不覆盖（由 S5 桌面 e2e 碰撞用例覆盖）；`.docx` 扩展名强制为主进程 handler 校验，当前暂无自动化断言 | S4 |

开发期间只跑自己的测试文件（`node --test tests/xxx.test.cjs`），避免互相看到半成品；合并前跑全量机器门。

## 五、机器门与验证闭环

按 AGENTS.md 验证闭环与契约 §3：

1. **机器门**：`npm run check && npm test` 必须全绿；本切片触及 Electron 行为（桥接、菜单、隐藏窗口、打开路径），再加 `npm run test:desktop`。红了不进入人的视野：先修复或如实报告失败，不把红着的状态交维护者。
2. **回归面**：`web/` 为三端共享，S5 改动需确认 Web / Android 既有导出与编辑器行为零回归；`tests/web/*.py` 既有套件不受本切片直接影响，桌面 e2e 与既有套件在机器门一并复跑。
3. **验收对照**：设计稿第六节降级矩阵逐项有对应单测或 e2e 断言；第八节未覆盖边界不得在 PR 描述中写成已覆盖。
4. **Windows 本机**：PowerShell 7.6（无 Bash）；Node 22+；依赖已装好，不再 `npm install` 新包。

## 六、对抗性复审与人工检查分工

### 6.1 对抗性复审（干净上下文代理）

- 输入只有三样：本次 diff、`AGENTS.md`、本计划的验证矩阵；复审代理不参与本次变更，只产出 findings 贴到 PR，不直接改代码。
- 重点找：桥接白名单 / 校验口径漂移、导入不可信输入上限是否可绕过、链接协议白名单遗漏、写盘是否绕过既有入口、是否在主进程重写了 Markdown 解析、是否残留联网路径、Web / Android 行为是否被误改。

### 6.2 人工检查（维护者只看四处）

1. **红线区**：审批 / 信任校验（`isTrusted`）、URL 协议策略、文件路径与越界边界、写盘原子性与不可信输入上限。
2. **协议 fixture diff**：测试 fixture 与通道返回形状是否与契约 §1 一致。
3. **意图与范围**：是否越界做了导入图片落地、高级排版还原、联网转换或多 Agent 相关改动。
4. **真机行为抽查**：真实 Word / WPS 打开导出产物、真实 `.docx` 导入往返、隐藏窗口与临时文件清理。

其余代码不逐行读；不得以「已通过全部测试」代替对这四处的确认。

## 七、合并权与分支约束

- 只在 `feat/word-import-export` 分支提交；提交信息 Conventional Commits + 中文摘要（如 `feat(desktop): docx 导出通道`、`test(desktop): docx 导入校验单测`）。
- **不得 merge**、不得改写已推送历史、不得打 tag / 发版；PR 合并、`git merge`、把改动落进 `main` 的任何操作只由维护者本人执行。
- 不 `git add` 仓库生成物：`web/vendor/`、`dist/`、`test-results/`、`node_modules/` 等不入库目录不得提交。

## 八、风险与回滚

| 风险 | 处置 |
| --- | --- |
| mammoth / turndown 对复杂 Word 结构映射不全，产物残留 HTML 或丢内容 | 降级矩阵逐项有 warning；单测锁「无 HTML 残留」；映射不了的结构降级纯文本，不伪造 |
| 公式栅格化窗口在真机环境加载 / 截图失败 | 单条失败跳过、整份降级 TeX 纯文本；窗口隔离参数比照 PDF 打印窗口；真实窗口行为由 e2e 与真机抽查兜底 |
| 导入 docx 包触发解压膨胀 / 恶意结构 | 三道上限（压缩体积 / 解压体积 / 条目数）+ ZIP 结构检查，超限即拒，不进入解析 |
| 主进程误写第二份 Markdown 解析 | 架构不变量约束：模块不得 `require web/`、不得解析 Markdown；复审重点核查 |
| 渲染层接入影响 Web / Android | 新增代码 `desktop` 存在才可达；既有 HTML / PDF 导出路径不动；回归复跑 |
| 回滚 | 撤销新增模块与桥接方法即可，无数据迁移、无 `tasks.json` / 会话 schema 变更；导入产物 `.md` 已落盘的文件由用户自行处置，代码不删除用户文件 |

## 九、待维护者拍板（沿用设计稿第九节）

1. 导入作为路线图外新增范围，是否随本切片纳入，或拆独立后续条目。
2. 导入图片保持「不落地、文字占位」口径，还是另定附件落地策略。
3. 公式栅格化不全时降级 TeX 纯文本的兜底是否接受。
