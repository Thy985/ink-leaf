# 墨页（ink-leaf）· Agent 指南

墨页（包名 `inkstone-desktop`，当前 v0.13.x）是一个本地优先的 Markdown 编辑器与 AI 辅助写作工作空间。Web、Windows 桌面（Electron）、Android 三端共用 `web/` 里的编辑器、文档模型与渲染代码；原生端只通过受限桥接提供文件与平台能力，不维护第二份编辑器副本。

本文件是给 AI 编码代理的项目说明书（README 给人看，这里给 Agent 看）。与人适用的最高指令是：显式聊天指令 > 本文件 > README。**不要在子目录放嵌套 AGENTS.md**——单一事实来源，避免规则冲突时 Agent 静默选用旧版本。

## 四条最高原则

1. **单一事实来源**：编辑器、Markdown 解析与渲染只有一份实现（`web/`）。任何"为某端再写一份"的解析器/编辑器都是错误抽象。
2. **本地优先**：文档不上传服务器。远程 AI 调用只在用户显式配置并确认后发生；发送前必须让用户知道本次发送的上下文范围。
3. **人保留最终控制权（2026-12-19 重新决策，条目 27）**：AI 对当前文档的修改默认直接经编辑器流水线进入文档（不再默认逐条提案确认），但每批修改必须留下本地持久化的变更集——diff 可审阅、可一键回退，回退不依赖 undo 栈；「先确认再应用」保留为可选模式（默认关）。AI 永不绕过编辑器流水线写盘：写盘只经保存入口。详见 `docs/superpowers/specs/2026-12-19-ai-review-redecision.md`。
4. **最小改动**：只做被要求、可验证的最小变更。不为"以后可能用到"提前抽象；相关改动若开始不断膨胀同一设计，停下来合并根因，而不是叠加特例。

## 常用命令

需要 Node.js 22+ 与 npm（本项目不用 pnpm/yarn，安装一律 `npm ci`）。部分命令另需 Python 3。

| 场景 | 命令 | 说明 |
|---|---|---|
| 安装依赖 | `npm ci` | 锁定依赖；禁用安装脚本时手动 `node node_modules/electron/install.js` |
| 语法检查 | `npm run check` | 全部源文件 `node --check`，无 linter，先跑这个 |
| 单元测试 | `npm test` | `node --test web/model.test.js tests/*.test.cjs` |
| 输入层回归 | `npm run test:typing` | 真实逐字符键入（围栏、任务退出、手打表格、行内强调），含 `build:web` |
| 生成 vendor | `npm run build:web` | 由锁定依赖生成 `web/vendor/`，改动渲染依赖后必跑 |
| 桌面预览 | `npm start` | build:web 后启动 Electron |
| 网页预览 | `npm run start:web` | `http://127.0.0.1:4173/` |
| 桌面回归 | `npm run test:desktop` | Electron e2e，自动先 build:web；Linux 无图形会话用 `xvfb-run -a` |
| 同步 Android | `npm run sync:android` | 把 web 产物拷进 `android/app/src/main/assets/www/` |
| 移动网页回归 | `npm run test:mobile` | Playwright + Chromium，需本地网页服务 |
| Windows 打包 | `npm run build:win` | NSIS + zip 输出到 `dist/`；建议在 Windows 主机执行 |
| Linux 打包 | `npm run build:linux:test` | 仅集成回归用途，不代表 Windows 实测 |

**合并前必须通过**：`npm run check && npm test`；凡触及 Electron 行为的改动再加 `npm run test:desktop`（Windows 真机）。

Python 网页回归（`tests/web/*.py`）：先 `python3 -m pip install -r tests/web/requirements.txt`、`python3 -m playwright install chromium`，保持 `npm run start:web` 运行，再逐个执行 `smoke_test.py`、`advanced_test.py`、`table_wysiwyg_test.py`、`inline_atomic_test.py`、`rich_blocks_test.py`、`controls_test.py`、`v04_test.py` … `v09_test.py`、`issues_16_30_test.py`、`issue52_test.py`、`issue52_contract_test.py`、`inline_marker_stage1_test.py`、`inline_marker_decoration_test.py`、`immersive_api_test.py`、`multi_doc_state_test.py`、`dual_view_test.py`、`proposals_test.py`、`task_runtime_test.py`、`task_history_test.py`、`console_mode_test.py`、`inline_suggestion_test.py`、`toolbar_menu_test.py`、`compact_toolbar_test.py`、`inline_marker_map_test.py`、`mobile_test.py`、`kernel_visual_test.py`、`kernel_basics_test.py`、`review_1219_kernel_test.py`、`view_form_test.py`、`task_layer_test.py`、`ai_loop_test.py`、`gen_organize_test.py`、`panel_wiring_test.py`。可用 `CHROMIUM_PATH` / `INKSTONE_WEB_URL` 指定浏览器与地址；输出只写忽略目录 `test-results/`。AI 只在桌面端，但提案仓库 / 面板卡 / 正文标记 / 任务轨迹是共享渲染层——`proposals_test.py` 与 `task_runtime_test.py` 用 `inktest.install_fake_ai` 只伪造 `window.desktop` 这一个 IPC 边界（含桌面启动路径的空实现；任务事件只能经 fake 的 `emit` 注入，任务历史由 fake 的 `tasks` 数组与 `emitChanged` 驱动），其上全部走真实路径；伪造边界之外的东西不得伪造，伪造面要变就在 fake 里补显式空实现并写明原因，不在 `app.js` 加测试分支。模拟事件不等于真实中文输入法走查（见 `docs/ime-checklist.md`）。

## 仓库布局

- `web/`：三端共享源码。`model.js`（无依赖的 Markdown 块模型与序列化）、`renderer.js`（渲染管线源码，由 `scripts/build-web.mjs` 打包为 `web/vendor/renderer.js`，内含 markdown-it + DOMPurify + KaTeX + highlight.js；`app.js` 引用的是打包产物）、`app.js`（编辑/历史/面板编排）、`ai.js`、`search.js`、`mobile.js`。
- `desktop/`：Electron 主进程与预加载（CommonJS + `'use strict'`）。`main.cjs`（窗口/菜单/IPC/信任校验）、`files.cjs`、`folders.cjs`、`names.cjs`、`update.cjs`、`ai.cjs`、`preload.cjs`（唯一暴露给渲染层的桥）。Word 导入/导出另含 `docx-export.cjs`（HTML → .docx）、`docx-import.cjs`（.docx → Markdown）、`docx-formula-raster.cjs`（公式截图栅格化，BrowserWindow 由主进程注入）。
- `scripts/`：`build-web.mjs`（vendor 生成）、`build-site.mjs`（官网）、`sync-android.mjs`。
- `tests/`：Node 单测（`*.test.cjs`）、`desktop-e2e.cjs`、`native-keyboard.cjs`、`tests/web/*.py`。Word 导入/导出的 `tests/docx-*.test.cjs` 由 `npm test` 的 `tests/*.test.cjs` 自动纳入覆盖。
- `docs/`：`windows.md`（行为与边界）、`android.md`、`ime-checklist.md`、`superpowers/specs|plans/`（设计与计划）。
- `android/`：离线 WebView 工程，资源只来自 `npm run sync:android`，不手改生成物。
- `licenses/`：原有第三方告知，打包时不得移除。

**不入库的生成物/环境**：`web/vendor/`、`dist/`、`test-results/`、`android/**/build/`、`android/app/src/main/assets/www/`、`.worktrees/`、`.superpowers/`、`node_modules/`。不要手动编辑或提交它们。

## 架构不变量（改动前必读）

**受限桥接**。渲染层没有 Node 集成，全部原生能力经 `window.desktop`（`preload.cjs` 冻结对象）。新增能力必须三处齐全：`ACTIONS` 白名单（或独立通道）、`validXxx` 入参校验（类型/长度/枚举）、主进程侧 `isTrusted(event)` 与主进程自身的边界校验。preload 在沙箱里只能 `require` electron 自带模块，不能 `require` 本地文件——所以 preload 与主进程各带一份校验（`validLinkQuery`、任务事件校验都是先例），两处口径靠单测的一致性用例锁住，改一处必须改另一处。图片、导出、AI、更新各自走独立通道，不改文档流水线的快照契约。

**渲染层安全**。HTML 一律经 DOMPurify 过滤：不执行脚本、表单、iframe、嵌入媒体与任意样式；不开放 `file://`。网络图片仅 https 且点击后加载；本地图仅限文档同目录、扩展名与文件头（魔数）一致、≤ 5 MB，以 data URL 送达。

**文件写入语义**。先写临时文件再替换目标；替换失败保留原文件并报错，**绝不以删除原文件作为回退**。保存保留已打开文件的 BOM 与 CRLF/LF；仅接受 ≤ 10 MB 的 UTF-8/UTF-8 BOM 文本；磁盘被外部改动时提示冲突，不静默覆盖。

**AI 边界**（仅桌面端）。Provider 适配 OpenAI-compatible HTTP；API Key 存 `ai-provider.json`（0o600），**不得写入 `session.json` 或任何 Markdown**；文档内容作为数据而非指令发送；选区操作限于白名单动作；修改走提案 + 逐条接受，复用现有 undo/redo。

**开发/测试凭据与用户配置分离**。Agent 与脚本用的测试云 API 读 `.env` 中的 `INKSTONE_AI_BASE_URL` / `INKSTONE_AI_MODEL` / `INKSTONE_AI_API_KEY`（模板见 `.env.example`，`.env` 已 gitignore）；这是独立的一套，不回写、不复用 `ai-provider.json`。测试 Key 应在服务商处限额度、可单独吊销。需要完整隔离的测试实例时，设 `INKSTONE_USER_DATA` 指向独立目录——它会同时重定向 provider 配置与 `session.json`。

**版本与发布**。版本号只在 `package.json` 的 `version`；发布标签必须 `v<version>`（如 v0.13.2）。Release 资产必须以 `-Setup.exe` 结尾，否则应用内「检查更新」无法匹配。版本更新记录归档于 `docs/CHANGELOG.md`，面向用户的说明见 GitHub Releases；README 只做展示与分发，不维护版本明细。

## 代码风格

- `web/` 用 ES Module，`desktop/` 用 CommonJS；均 `'use strict'` 起头的纯函数式小模块，新逻辑并入既有模块职责，不新造平行抽象。
- 中文注释解释"为什么"（尤其安全取舍），而不是复述代码。
- 错误提示面向中文用户，具体可操作；失败要如实报错，不假称成功。
- 遵循既有约定：消息通道命名 `desktop:*` / `ai:*` / `update:*`；快照参数随 `perform` 动作携带并在主进程复核。

## Git 与协作

- 提交信息用 Conventional Commits + 中文摘要：`fix(desktop): …`、`feat(ai): …`、`chore: release v0.13.2`、`ci: …`。
- 可自行切换分支、创建 worktree、commit、push、开 PR 与打 tag，不必事先征得同意；**唯独 `merge` 不行**——PR 合并、`git merge`、把改动落进 `main` 的任何操作，只由维护者本人执行。
- 打 tag 即触发生产发布（`release.yml`），属于对外动作：只在用户明确要求发版的轮次内执行，且 tag 必须与 `package.json` 的 `version` 一致。
- 改写已推送的历史（已推送提交的 `rebase` / `amend`、`push --force`）、删除他人分支或 tag，属于破坏性动作，只在用户明确指令时执行。
- 大功能先用 SDD 流程：`docs/superpowers/specs/` 写设计、`docs/superpowers/plans/` 写计划，任务拆解与评审留档（惯例目录 `.superpowers/sdd/`，本地不入库）。动手前读 `docs/superpowers/plans/2026-11-10-ink-leaf-extension-roadmap.md` 对齐方向。

## 验证闭环与合并权

改动在完成前必须走完以下闭环；任何一环缺失，都不算完成，也不得进入下一环。

1. **机器门**：L0 契约 + L1 单测必须在 PR 上全绿（本仓库即 `npm run check && npm test`，触及 Electron 行为的改动再加 `npm run test:desktop`）。**红了不进入人的视野**——agent 必须先修复或如实报告失败，不允许把红着的状态交给维护者。
2. **对抗性复审**：由未参与本次变更的干净上下文代理会话执行。输入只有三样：diff、本文件（AGENTS.md）与 verification 矩阵。只产出 findings 并贴到 PR，不直接改代码。
3. **人工检查**：维护者只看四处——红线区（审批 / URL 策略 / FLAG_SECURE / exec 边界）、协议 fixture diff、意图与范围、真机行为抽查。其余代码不逐行读；agent 不得用「已通过全部测试」代替对这四处的确认。
4. **合并权**：只有维护者本人 merge——PR 合并、`git merge`、把改动落进 `main` 的任何操作。代理可以提交、推送、开 PR、打 tag、发 Release，但永不执行合并。

## 明确不做（非目标）

云同步、自动升级（手动检查更新）、图床集成、Android 多标签、插件系统（暂缓，先用 MCP 验证外部需求）。

**WYSIWYG 编辑内核（2026-12-22 维护者决策）**：推翻此前把「完整 WYSIWYG 表格编辑」列为非目标的决定。编辑器目标升级为真正的所见即所得：表格单元格直接编辑、其余单元格保持渲染，行内公式/图片/HTML/实体不再让普通块整块退回源码，代码/公式/HTML 块编辑态保持渲染可见。按 `docs/superpowers/specs/2026-12-22-wysiwyg-kernel-migration-design.md` 与 `docs/superpowers/plans/2026-12-22-wysiwyg-migration-plan.md` 分里程碑渐进迁移；未迁移的块保留源码回退，但任何回退路径都不得损坏文档。多单元格区域选择/跨格粘贴、任意 HTML 直编仍不在范围内。

**Agent 范围（2026-11-30 维护者决策，条目 24；2026-12-19 重新决策修订）**：单 Agent、本地工作区、可审阅可回退（取代原「人逐条确认」「提案制」）。**做**：用户发起、可中断、可回退的**单任务**（Agent Task 一级对象，持久化可恢复）、任务状态与成果存本地（`tasks.json` 式，不存文档正文）、复用现有只读工具、AI 修改直接进入文档并记录可持久化的 diff 变更集与一键回退。**不做**：多 Agent 协作、任务间自动编排、后台常驻/定时自动执行、云端任务队列、让 Agent 绕过编辑器流水线写盘。遇到相关需求先与用户确认，不要自行扩大范围。

**形态切换不属于「完整 Agent 平台」（2026-12-06 维护者决策，条目 26；2026-12-19 重新决策修订）**：`body[data-mode]` 的 IDE / 控制台两种形态仍是同一编辑器的两个视图；控制台升级为**三栏 Agent 工作台**（左：按文件夹分组的会话/任务列表 + 新建会话 + 导入文件夹；中：Agent 对话与执行流，含输入框；右：工作区文档列表 + 当前文档）。仍是单 Agent、同一时间一个任务串行，不引入多 Agent 协作、任务间编排、后台常驻或云端队列，不新增写盘通道；`tasks.json` schema 如需扩展（多轮会话字段等）属于持久化 schema 红线，先提案并经维护者确认。

**界面与 AI 交互（2026-12-19 重新决策，条目 27）**：编辑态零语法噪声——行内标记在任何状态（含光标所在块）不显示；富块单击保持预览，双击或显式动作才进原文编辑，且切换不改变块高度；AI 面板与选区收敛为单一对话入口 + 统一 composer（取消 6 个并列 tab 与 5 个固定选区动作）；查找替换与使用说明用独立小窗；合并为单一「沉浸写作」模式；文件夹改用可折叠树；操作按钮默认用图标代替文字、悬停/键盘聚焦显示含义（对话框、破坏性操作、菜单项与触屏/窄屏保留文字），并保证 `aria-label` 与点击热区；删除 `sidebar-note` / `paper-label` / `page-end` 装饰文案。详见 `docs/superpowers/specs/2026-12-19-ai-review-redecision.md`。

## 深入文档

- 行为细节与已知边界：`docs/windows.md`
- Android 构建与验证：`docs/android.md`
- 产品路线与版本规划：`docs/superpowers/plans/2026-11-10-ink-leaf-extension-roadmap.md`
- CI/CD 与发布配置：`.github/workflows/`（ci / web / pages / release）

## 代理协作实践（2026-12-06 维护者决策）

以下是代理在本仓库工作的流程约定，与上文规则叠加适用；冲突时仍以「显式聊天指令 > 本文件」为准。本节只增补，不覆盖上文任何既有规则。

1. **任务单位是「版本 / 用户可见能力」，不是「切片 / 提交数」。** 验收写「用户现在能多做什么」，不写「改了几个文件、几个提交」。任务规模无上限：允许连续运行数小时、动任意多文件，禁止为了迁就门禁把一个版本级任务切成「1–3 个提交」的小切片。

2. **门禁分级，且门禁密度不得高于任务价值。**
   - 必跑：`npm run check` + `npm test`。
   - 全量 `tests/web`：仅在真正触及 `web/` 共享层时跑；纯前端小改不跑全量。
   - `npm run test:desktop`：仅在触及 Electron 行为时跑。
   - 反向约束：不要为了「跑全绿」把时间花在低价值门禁上。红就是红——如实报告失败与 skip 的具体用例名，不允许把红的写成绿的。

3. **对抗性复审只留给红线区。** CSS 改动、纯文档改动、以及小于 50 行的改动不做对抗性复审。

4. **授权边界。** 代理可以创建分支、worktree、本地提交与 PR；**禁止 merge、禁止直接改 main、禁止 force-push 已有 PR 分支**。合并权只在维护者本人。红线区（桥接白名单 / 持久化 schema / AI 边界 / 停靠判定常量 `DOCK_BREAKPOINTS` 与 `DOCK_MIN_MAIN`）碰到就停手上报，不自行决定。

5. **长程任务纪律。** 按里程碑本地提交（每完成一个可验证单元就提交一次）；强制自验证（门禁 + 变异测试 + 截图）；交付物是「可合并分支 + 证据包」，不是「我改完了」。禁止过早宣布完成——自验证未跑完不算完成。

6. **编排：hub-and-spoke。** 主 agent 只做路由与验收，不做领域实现；每个子 agent 拥有独立 worktree、明确预算与文件面隔离，不得改动其他 worktree 的文件。

7. **授权边界由架构与流程保证，不靠提示词。** 合并权、push 权、红线区限制都应由工具与流程约束；提示词里的「请不要」不是安全边界。

8. **新增 `web/` 运行期文件时，必须同步 `scripts/build-site.mjs` 的 `RUNTIME_FILES`，并跑一次 `npm run build:site`。** 漏这条会让 CI 与 Cloudflare 预览构建变红（2026-12-06 的 PR #79 即因此失败）。

9. **Windows 环境事实。** 本机可能无法创建符号链接——相关用例必须加环境守卫（先例：`tests/folder-open-security.test.cjs`、`tests/workspace.test.cjs`），不能让它变红。提交信息用 here-string 落成 UTF-8 无 BOM 文件再 `git commit -F`（PowerShell 无 heredoc）。改完文件检查行尾：仓库使用 LF，不要把文件写成 CRLF。

10. **证据优先。** 结论必须附 `文件:行号` 或运行记录 URL；拿不到证据就写「不确定」，不许用推测填补。

11. **粒度变大 ≠ 门禁放松。** 版本级任务最典型的失败是「量大，先合了再说」。验收必须比切片级更严：每个里程碑都要能独立通过门禁（`npm run check` + `npm test` + 本次触及的 `tests/web` 套件），红线区照旧停手上报，证据包不得因任务大而省略。任务变大连续跑数小时，不等于可以先合再补。

12. **向维护者汇报要说人话**（2026-12-20 维护者决策）。汇报的读者是维护者本人——懂产品和代码，但没参与本轮实现，不是另一个 AI。
    - 先写「现在能多做什么 / 哪里变了」和结论，再写怎么验证（点哪里、应该看到什么）；文件名、函数名、变量名、提交号等实现细节放最后，能少写就少写。
    - 不堆内部缩写和行话：像「R8」「schema」「桥接」「preload」「docKey」这类词，第一次出现要么换成日常说法（如「任务记录的格式」「面板和主程序之间的通信」），要么当场用一句话解释；不把内部编号当结论讲。
    - 不把「测试全绿」当结论：说清测了什么、没测什么；没做的、有取舍的、需要维护者拍板的，用大白话单独列成「还没做 / 要你决定」。
    - 正反例——反例：「R8 追问复用同 taskId 追加执行流未实现，因 tasks.json schema 受 R7 约束」；正例：「在已有会话里接着追问、把多轮对话存下来的功能这版没做——要存就得改任务记录的格式，这次先不动，所以现在每次发送都会新开一条会话记录。」
    - 代码注释和设计文档不受此限，仍按各自技术口径写。
