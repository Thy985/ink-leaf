# 桌面端内置 Word（.docx）编辑器 MVP 设计

日期：2026-12-22
状态：MVP 已合入远端主干（PR #98，spike → MVP → 保存与窗口生命周期加固），尚未发版
上游：`spike/docx-editor/README.md`（离线可行性与体积/性能实测记录）、`docs/superpowers/specs/2026-12-14-word-import-export-design.md`（导入 / 导出）

## 一、范围

在桌面版「文件」菜单新增「编辑 Word (.docx)…」，用独立窗口打开本地 `.docx`、直接编辑并保存回原文件；原有「导出 Word (.docx)」「导入 Word (.docx)…」保持不变，三者互不依赖。

**做**：基础文字、标题、列表、表格、图片显示、中文输入、撤销重做；同路径保存 / 另存为；外部修改冲突检测；关闭前未保存确认；单窗口；原子写。

**不做**：修订跟踪、批注 / 红线、多人实时协作、自定义节点、自动化 API、PDF 导出、宏（这些属于 `@docx-editor.dev/pro` / `editor-api` 的 EigenPal Pro 付费许可，本应用不引入）；`.doc` / `.docm`；与 Word / WPS 原字体逐像素一致；把 Word 编辑并入主窗口的 Markdown 文档流水线。

## 二、架构与模块

| 模块 | 职责 |
| --- | --- |
| `docx-editor/`（Vue 3 + Vite） | 独立编辑器页面：读取文档字节、渲染编辑区、保存 / 另存为按钮、脏状态、独立菜单命令接收；构建产物输出到 `desktop/docx-editor-assets/`（gitignore，随桌面安装包分发） |
| `scripts/build-docx-editor.mjs` | 独立 Vite 构建，已并入 `npm run build:web`；不进入 `web/`，避免 Web 站点与 Android 同步携带约 33 MB 引擎 / 字体 |
| `desktop/docx-editor.cjs` | 纯函数：`.docx` 校验（≤ 50 MB、`PK\x03\x04`）、绝对路径与扩展名约束、原子写、SHA-256 指纹、`inkstone-docx://` 协议白名单与符号链接逃逸检查 |
| `desktop/docx-editor-preload.cjs` | 编辑窗口专用桥：`document / save / saveAs / setDirty / saveFailed / onCommand`；与主进程各带一份字节校验，口径由单测锁定 |
| `desktop/main.cjs` | 编辑窗口创建与隔离、IPC 通道 `desktop:editDocx` / `docxDocument` / `docxSave` / `docxSaveAs` / `docxDirty` / `docxSaveFailed`、保存锁、冲突对话框、关闭确认、独立菜单、崩溃释放 |
| `web/app.js` | 主窗口菜单命令 `editDocx` → `desktop.editDocx()`；仅桌面可达，Web / Android 提示「仅在桌面版提供」 |

编辑内核使用 `@docx-editor.dev/core@2.46.0`、`@docx-editor.dev/vue`、`@docx-editor.dev/fonts`、`@docx-editor.dev/i18n`、`vue`、`vite`（均为 devDependencies，构建时打进静态产物）；核心包为 Apache-2.0，可以免费用于商业产品。

## 三、安全模型

- 编辑窗口：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true`、`webviewTag: false`；`setWindowOpenHandler` 拒绝新窗口，`will-navigate` / `will-redirect` / `will-attach-webview` 一律阻止。
- 页面资源只经 `inkstone-docx://editor/` 自定义协议提供，仅接受 GET；只服务 `desktop/docx-editor-assets/` 内的白名单扩展名（页面、JS、CSS、wasm、字体、图片），词法包含 + `realpath` 双重拦截 `..`、反斜杠与符号链接逃逸。
- 用户 Word 文档字节永不经过自定义协议，只通过 IPC 在主进程与编辑窗口之间传递；渲染层拿不到文件路径（打开对话框与保存路径都在主进程）。
- IPC 信任判定：`isDocxEditorTrusted` 要求事件来自当前编辑窗口的 `webContents`，且 `senderFrame.url` 为该协议固定 host；`desktop:editDocx` 只信任主窗口 `isTrusted`。
- 不联网：编辑过程只请求本机自定义协议；核心包 OOXML 解析自带包大小、XML、嵌套、元素数量等限制（见核心 README「Untrusted input」）。

## 四、文件与保存语义

- 打开：主进程对话框选择文件 → 校验绝对路径、`.docx` 扩展名、常规文件、非空、≤ 50 MB、`PK\x03\x04` 文件头 → 读入内存。空文件、超限、伪装文件在创建窗口前拒绝。
- 单窗口：同一时间只保留一个编辑窗口；当前文档有未保存修改时再次打开另一份会被拒绝并聚焦原窗口。主窗口关闭时，编辑窗口无未保存修改才一并销毁，有未保存修改则保留以免丢失内容。
- 保存：`desktop:docxSave` / `desktop:docxSaveAs` 经 `docxSaveLock` 串行化；写盘为同目录临时文件（`wx`、0600）+ `rename`，失败清理临时文件并保留原文件。
- 冲突检测：打开与每次保存后记录 `{ size, mtimeMs, sha256 }` 指纹；保存前对比当前磁盘文件，若被外部修改则弹出「覆盖 / 另存为 / 取消」，取消不改动外部文件。
- 保存竞态：渲染层每次编辑递增 `editRevision` 并随保存上报；写盘期间若收到更高版本号的编辑，保存完成后文档保持未保存，标题保留脏标记，需要第二次保存才会落下新内容。
- 关闭：有未保存修改时弹「保存 / 不保存 / 取消」；选择保存后等保存成功再销毁窗口，保存失败解除等待态。渲染进程崩溃时释放窗口，避免应用无法关闭。
- 限制：仅 `.docx`（`.doc` / `.docm` 拒绝），单文件 ≤ 50 MB；不支持多窗口、版本历史、崩溃恢复与自动备份。

## 五、字体与许可

- 中文回退字体：编辑器使用随包的 Noto Sans SC Regular 2.002（`docx-editor/assets/NotoSansSC-Regular.otf`，8.48 MB，OFL-1.1），通过 `customFonts` 映射原 `@docx-editor.dev/fonts-cjk` 所替换的 CJK 字体名（SimSun、SimHei、Microsoft YaHei、DengXian、FangSong、KaiTi 等 22 个英文名及 10 个常见中文别名）。原字体包只含日文字形，已从构建与开发依赖中移除；字体文件计入打包产物，离线加载，不请求 CDN。来源与许可见 `licenses/NotoSansSC-OFL.txt`。
- 许可边界：`@docx-editor.dev/core` 等核心包为 Apache-2.0，可商用且免费；`@docx-editor.dev/pro`、`@docx-editor.dev/editor-api`、`@docx-editor.dev/docx-to-pdf`、`@docx-editor.dev/telemetry` 为 EigenPal Pro License（官方定价 $500/月、单产品授权）。本应用只使用核心包，不引入 Pro 包；若未来要做修订 / 批注 / 协作 / 自动化，须先由维护者决定是否购买 Pro 或改用其他方案。

## 六、验证

| 层 | 文件 | 覆盖 |
| --- | --- | --- |
| 纯逻辑与桥接 | `tests/docx-editor-bridge.test.cjs` | 协议 URL 信任、资源白名单与符号链接逃逸、`.docx` 校验 / 扩展名补全 / 读取 / 原子写、preload 与主进程字节校验同口径、主进程 IPC 与窗口隔离、文件生命周期 |
| 桌面 e2e | `tests/docx-editor-e2e.cjs`（`npm run test:docx-e2e`，CI 已纳入） | 菜单入口、沙箱与中文加载、独立菜单、中文输入与同路径保存、另存为补全扩展名、外部修改冲突、未保存拒绝第二窗口、关闭前保存、重新打开回读、保存竞态、无效 `.docx` 拒绝、无外部 HTTP(S) 请求；共 10 项 |
| 真实语料 | `tests/docx-editor-corpus.test.cjs`（`npm test` 自动纳入，夹具 `tests/docx-corpus-fixtures.cjs`） | 公文 / 简历 / 合同 / 复杂表格 / 图片 / 公式 / 页眉页脚 / 目录域 / 修订 / 批注 / 超链接共 8 份中文样本的无界面打开与保存回读、文本与包内部件保留；`.docm`、超限、伪装文件拒绝 |
| 真实语料桌面端 | `tests/docx-editor-corpus-e2e.cjs`（`npm run test:docx-corpus`，CI 已纳入） | 8 份样本逐个在真实编辑窗口打开 → 编辑一段 → 保存 → 回读，确认图片、页眉页脚、批注、修订、目录域、公式保留；确认加载 Noto Sans SC 且不再加载日文字形、无字体告警、无外部请求 |

## 七、已知边界（不得在验收中写成已覆盖）

- 未在 Microsoft Word / WPS 中逐份人工核对排版；2026-12-22 已用本机 WPS Office 12.1 的 `Word.Application` COM 对编辑器保存出的合同、页眉页脚目录、修订批注 3 份样本做打开冒烟（均正常打开、文本 / 页数 / 表格数可读），但未做逐页视觉比对，也未在 Microsoft Word 本体复测。
- 语料夹具由 `docx` 库合成，覆盖常见结构，但不等于真实业务里存在的手工排版、复杂编号、嵌入式 OLE 或宏文档全集。
- 修订、批注、多人协作、宏、嵌入式 OLE 等高级 Word 结构不编辑、不还原；不保证往返逐字节一致。
- 中文回退字体是简体字形的统一替代（Regular 单字重，其余字重由编辑器合成），不代表原文指定字体的真实字宽；替代匹配按 `match: 'similar'` 标记。
- 大文档性能与内存未做专门基准；真实中文输入法（微软拼音、搜狗）走查仍以 `docs/ime-checklist.md` 为准。
- 暂无备份、版本历史、崩溃恢复；核心包为第三方依赖，版本锁定 `2.46.0`，升级前需复查许可与行为变化。

## 八、验证记录（2026-12-22）

- `npm run check`：通过（含新增的语料测试与夹具脚本语法检查）。
- `npm test`：437 项全过，其中 `tests/docx-editor-corpus.test.cjs` 覆盖 8 份语料无界面往返与校验约束。
- `npm run test:docx-e2e`：10 项桌面 Word 编辑器回归全过。
- `npm run test:docx-corpus`：8 份语料在真实编辑窗口逐个打开、编辑、保存、回读全过；会话请求记录确认加载 `NotoSansSC-Regular-*.otf` 且不再请求 `NotoSansCJKjp`，无字体未加载告警、无外部 HTTP(S) 请求。
- 字体产物：`desktop/docx-editor-assets/assets/NotoSansSC-Regular-Bzf0E6ZR.otf`（8.09 MiB），构建产物中不再包含 Noto Sans CJK JP（原约 16.5 MB）；`web/vendor/licenses.txt` 已收录随包字体 OFL 与来源说明。
- WPS 12.1 COM 冒烟：编辑器保存出的合同、页眉页脚目录、修订批注 3 份 `.docx` 均可被 WPS 打开读取（页数 1，合同表格数 1，字符数与源文一致）。