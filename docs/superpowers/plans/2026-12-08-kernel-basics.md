# 计划与实施记录：编辑器内核 · 基础功能 P0/P1（k2-basics）

设计：`docs/superpowers/specs/2026-12-08-kernel-basics-design.md`。
分支：`v015/kernel-basics`（worktree `.worktrees/k2-basics`），仅本地提交，不推送。

## 范围（路线图基础功能表未实现项）

| 项 | 优先级 | 状态 |
| --- | --- | --- |
| 代码块复制按钮 | P0 | 完成 |
| 设置面板（字体/字号/主题） | P1 | 完成 |
| 阅读模式 | P1 | 完成 |
| 拼写检查 | P1 | 完成（默认关闭） |
| Ctrl+P 快速切换 | P1 | 完成；Web 端按设计退化 |

## 步骤与落地

1. 读 `AGENTS.md`、路线图表、宪章、`app.js` 关键路径（`readBlock` `web/app.js:107`、
   `storeDOM` `web/app.js:1407`、`decorate` `web/app.js:505`、主题 `web/app.js:2039`、
   桥接 `web/app.js:2636`、文件夹树 `web/app.js:3061`）。
2. 基线门禁：`npm run check` 通过；`npm test` 285 例（283 通过 / 2 跳过 / 0 失败）。
3. 新增 `web/editor-extras.js`：纯逻辑（`extractCodeSource` / `filterSwitchItems` /
   `readPrefs` / 常量）+ DOM 装配（复制按钮 / 设置对话框 / 阅读模式 / 拼写检查 / 切换面板）。
4. `web/app.js`：仅两处改动——第 10 行 import；`window.inkstoneRunDesktop` 赋值后一次
   `initEditorExtras()` 调用。未改任何既有函数体。
5. `web/styles.css`：文件末尾追加「基础功能（k2）追加段」，未改既有规则。
6. 测试：`tests/editor-extras.test.cjs`（7 例）；`tests/web/kernel_basics_test.py`（6 例）。
7. 门禁实跑 + 变异检查（见下）；本地 Conventional Commits 提交。

## 文件清单

| 文件 | 改动 |
| --- | --- |
| `web/editor-extras.js` | 新增，ES Module |
| `web/app.js` | +1 import、+1 初始化调用 |
| `web/styles.css` | 末尾追加 1 段（含 1 行分隔注释） |
| `tests/editor-extras.test.cjs` | 新增，Node `node:test`，动态 import ESM |
| `tests/web/kernel_basics_test.py` | 新增，Playwright 契约 |
| `docs/superpowers/specs/2026-12-08-kernel-basics-design.md` | 新增设计 |
| `docs/superpowers/plans/2026-12-08-kernel-basics.md` | 本计划与记录 |

## 门禁实跑结果（本机，worktree 实测）

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 静态检查 | `npm run check` | 通过（既有清单 26 项 `node --check` 全过） |
| 新模块语法 | `node --check web/editor-extras.js` | OK |
| Node 单测 | `npm test` | 292 例 / 291 通过 / 1 跳过 / 0 失败（基线 285 例；新增 7 例全过；跳过项为 Windows 专用大小写比较用例） |
| 输入层回归 | `CHROMIUM_PATH=… npm run test:typing` | 7/7 通过 |
| 桌面 e2e | `xvfb-run -a npm run test:desktop` | 42 PASS；R1/R2 因无 `.env` 按预期 SKIP；「Electron 渲染无脚本异常」PASS |
| 网页契约 | `tests/web/kernel_basics_test.py` | 6 例全过，`pageErrors: []` |
| 受影响基线网页套件 | smoke / advanced / controls / toolbar_menu / compact_toolbar / mobile / v04 / v05 / v07 / v08 / v09 / issue52 / issue52_contract / inline_marker_stage1 / inline_marker_decoration / inline_marker_map / immersive_api / dual_view / console_mode / multi_doc_state / proposals / task_history / task_runtime / inline_suggestion / issues_16_30 | 全绿 |
| 已知基线红 | `tests/web/v06_test.py`「网络图片点击后才加载」 | 红，与 main 基线一致（另一个代理负责，本轮未动 `requestImage`） |

## 变异检查（临时改坏实现 → 断言变红 → 还原）

| 编号 | 变异项 | 被验证的断言 | 结果 |
| --- | --- | --- | --- |
| M1 | `extractCodeSource` 直接返回 raw（不剥围栏 / 缩进） | cjs：围栏去标记、缺收尾围栏、缩进去一级缩进、CRLF 归一 3 例 | 3 例红，还原后绿 |
| M2 | `DEFAULTS.spellcheck` 改为 `true` | cjs：默认关闭、非法值回落默认 2 例 | 2 例红，还原后绿 |
| M3 | `filterSwitchItems` 改为全等匹配 | cjs：大小写不敏感子串、空查询、空列表 1 例 | 1 例红，还原后绿 |
| M4 | `persistPrefs` 不落盘 | web K2：刷新后偏好恢复；cjs 往返（直写存储，不受影响） | web 断言 `font/size = null` 红，还原后绿 |
| M5 | 进入阅读模式不置 `contentEditable=false` / `readOnly` | web K3：只读态断言 | `editable='true'`、`sourceReadOnly=False` 红，还原后绿 |
| M6 | 按钮挂进 `.block-preview` 且 `textContent='复制'` | smoke：预览 `inner_text` 等于代码原文；web K1：按钮不得进预览子树 | 两处红，还原后绿 |

## 已知限制 / 本环境无法验证的部分

- **初始会话最近文档**：渲染层只在包装后的 `installNativeDocument` 入口截留
  `session.recentDocs`；首屏 `restore` 发生在 extras 初始化之前，初始最近列表要等下一次
  文档打开后补齐。既有通道没有「仅读会话、不重装文档」的入口，本轮未新增桥接。
- **Web 草稿切换**：无「按文件名载入草稿」的既有写入口；经 `inkstoneView.applyPatch`
  只恢复正文，文件名保持当前值，toast 已说明。
- **字体作用域**：偏好作用于正文编辑器字号/字体；标题字体栈仍由既有标题规则控制。
- **拼写检查 × 真实 IME**：headless Chromium 无法复现组合输入走查；只断言属性翻转与
  持久化。若真机发现与输入法组合输入冲突，保留开关并回退默认关闭即可。
- **文件夹文档来源**：切换面板读既有文件夹树 DOM（`#folder-tree`）；未主动重新
  `folderScan`。树未渲染时该分组为空，属既有面板状态的反映。
- 深色模式下设置对话框 / 切换面板的精细视觉对齐由另一个视觉基建代理负责，本轮只保证
  功能正确、不溢出。

## 红线自检

- 单一事实来源：复用同一编辑器实例、`model.js` 块模型、`renderer.js` 管线；无第二份
  解析器 / 编辑器实例。阅读模式只切 `contentEditable` 与 body 类，未另起视图。
- 渲染层安全：按钮 / 对话框均为 JS 创建的受控节点，不把不可信 HTML 喂进 DOMPurify；
  无脚本 / 表单 / iframe / 嵌入媒体。
- 块文本契约：复制按钮为空兄弟节点、无文本节点；`readBlock` 读到空串；web K1 与 smoke
  双向锁定。
- 本地优先：偏好只写 `localStorage`；拼写检查默认关闭；未写 `session.json`。
- 受限桥接：未新增任何 IPC / `ACTIONS` / preload 通道；最近文档来自主进程返回的
  `recentDocs`，打开走既有 `open` / `folderOpen`，渲染层不构造任意路径。
- 文件写入语义：本轮无新写盘路径。
- 最小改动：`app.js` 两处；`styles.css` 仅末尾追加；未改 `desktop/**`、AI 三模块、
  `agent-panel-state.js` 停靠常量、`package.json` 版本号。

## 需要集成者统一登记的内容清单

1. **新运行期模块** `web/editor-extras.js`：加入 `scripts/build-site.mjs` 的
   `RUNTIME_FILES` 数组（`web/` 目录扫描的 `sync-android.mjs` 已自动收录，无需改）。
2. **新网页契约套件** `tests/web/kernel_basics_test.py`：加入
   `.github/workflows/web.yml` 的 `for test in …` 清单（建议名 `kernel_basics`）。
3. **新 Node 单测** `tests/editor-extras.test.cjs`：已被 `tests/*.test.cjs`  glob 自动收进
   `npm test`，无需登记。
4. 共享文档（`AGENTS.md` / README / 路线图）如需补「基础功能已交付」条目，由集成者统一
   改写；本轮未触碰这些共享文件。
