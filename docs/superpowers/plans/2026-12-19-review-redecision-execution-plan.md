# 12-19 重新决策 · 执行计划（条目 27）

- 日期：2026-12-19
- 决策基线：`docs/superpowers/specs/2026-12-19-ai-review-redecision.md`（D1–D7）
- 复现与分析：`problem/12-19人工审查-复现与分析.md`、`problem/repro/`
- 基线分支：`chore/review-1219-decisions`（从 `feat/image-viewer` @ `e551325` 起，即本次审查所处的 0.15.0 工作状态；`feat/image-viewer` 尚未并入 `origin/main`，本计划的分支都叠在它之上，维护者按顺序合并）
- 编排：hub-and-spoke。主 agent 只做路由与验收；每个工作包一个独立 worktree + 独立分支，文件面互斥；**代理不 merge、不改 main、不 force-push**。

## 1. 工作包与分支

| 包 | 分支 | worktree | 范围（决策条目） | 文件面（只允许动这些） |
|---|---|---|---|---|
| WP1 编辑器内核 | `fix/review-1219-editor-kernel` | `.worktrees/review-kernel` | D6（条目 4/5/6）→ D1（零语法噪声、激活零位移） | `web/app.js`、`web/styles.css`、`web/editor-extras.js`、`web/model.js`/`web/renderer.js`（仅在必要时）、`tests/web/` 中编辑器/输入层相关套件、`tests/*.test.cjs` 中对应单测、`README.md`（仅 D1/D6 行为条目） |
| WP2 变更集与工作台设计稿 | `docs/review-1219-changeset-workbench-spec` | `.worktrees/review-spec` | D2 + D3 的**设计稿与红线提案**（不写实现代码） | `docs/superpowers/specs/**`、`docs/superpowers/plans/**`（只读代码，不改任何运行期文件） |
| WP3 界面减法与图标 | `feat/review-1219-chrome-ui`（叠在 WP1 之上） | `.worktrees/review-chrome` | D5（删装饰、合并沉浸、查找/帮助小窗、可折叠文件树）+ D7（工具栏/顶栏/侧栏图标化 + 悬停与聚焦释义） | `web/index.html`、`web/app.js`、`web/styles.css`、`web/icons.js`（新增时同步 `scripts/build-site.mjs` 的 `RUNTIME_FILES`）、`desktop/main.cjs`（仅菜单文案/快捷键指向）、`tests/web/` 中 UI 相关套件、`tests/desktop-e2e.cjs` |
| WP4 AI 入口收敛 | `feat/review-1219-ai-entry`（叠在 WP3 之上） | `.worktrees/review-ai` | D4（面板单一对话入口、选区输入框、统一 composer、AI 面板内图标） | `web/ai.js`、`web/inline-suggestion.js`、`web/proposals.js`、`web/agent-panel-state.js`（不改 `DOCK_BREAKPOINTS` / `DOCK_MIN_MAIN`）、`web/styles.css`（仅 AI 面板/选区/浮层规则）、`tests/web/` 中 AI 相关套件 |
| WP5 变更集 + 三栏工作台实现 | 待定 | 待定 | D2 + D3 实现 | **阻塞**：须先有 WP2 设计稿并经维护者确认持久化 schema（红线）后才启动 |

并行与串行：WP1 与 WP2 可并行（文件面完全不相交）；WP3 必须等 WP1 完成并叠在其分支上（共享 `web/app.js` / `web/styles.css`）；WP4 必须等 WP3 完成并叠在其分支上（共享 `web/styles.css`，且 D7 的 AI 面板部分归 WP4）。WP5 等红线确认。

## 2. 每个工作包的硬约束

- 只在指定 worktree 内工作；不得改动其他 worktree 或主工作区文件。
- `node_modules` 通过 junction 共享主仓库：**禁止 `npm ci` / `npm install` / `npm update`**（会污染共享依赖）。需要新依赖时停手上报。
- 不 merge、不改 `main`、不 force-push、不删他人分支/tag；可本地 commit（Conventional Commits + 中文摘要）。
- 红线区（桥接白名单 / 持久化 schema / AI 边界 / `DOCK_BREAKPOINTS` 与 `DOCK_MIN_MAIN`）碰到就停手上报，不自行决定。
- 门禁：`npm run check` + `npm test` 必跑；触及输入层跑 `npm run test:typing`；触及 Electron 行为跑 `npm run test:desktop`；触及 `web/` 共享层时跑本次相关的 `tests/web` 套件（用 `INKSTONE_WEB_URL` 指向自己的端口，Chromium 用 `CHROMIUM_PATH`，避免与其他 worktree 撞 4173）。
- 红就是红：如实报告失败与 skip 的用例名，不允许把红的写成绿的。
- 交付物：可合并分支 + 证据包（门禁输出、关键截图、变更说明、已知遗留），不是「我改完了」。

## 3. 验收口径（用户现在能多做什么）

- WP1：点击段落/表格/分隔线/引用/列表/任务项后看不到任何源码符号，块与下方内容不位移；表格等富块双击（或显式动作）才进原文编辑且进出不跳高；空行点击不再整页下移；标题末尾回车在「标题后已有空行」时能落到新段落。
- WP2：拿到一份可评审的变更集持久化方案（存储位置、schema、体积上限、与外部磁盘改动的冲突处理、与 undo 的关系、回退语义）+ 三栏工作台设计 + 明确的红线问题清单。
- WP3：界面上没有三处装饰文案；只有一个「沉浸写作」入口且可隐藏/展开工具栏；查找替换与使用说明是独立小窗、不再推挤正文；文件夹是可折叠树；工具栏/顶栏/侧栏操作按钮为图标 + 悬停/聚焦释义，触屏与对话框保留文字。
- WP4：AI 面板只有一个对话入口与一个输入框（范围、@ 引用、权限模式都在输入框区域）；选中文字弹出的是输入框而不是 5 个固定动作按钮；发送前仍能看清本次发送范围。
- WP5：AI 修改直接进文档且每批都有可 diff、可一键回退的变更集；控制台是左会话 / 中对话 / 右文档的三栏工作台，仍是单 Agent 单任务。

## 4. 风险与回滚

- 每个包独立分支，任何一包失败都不影响其他包；维护者按 WP1 → WP3 → WP4 顺序合并即可，冲突面已通过叠分支规避。
- WP1 改写 `tests/web/inline_marker_map_test.py` 的既有契约（活动块标记显示 → 恒隐），属预期变更，必须在证据包里写明改了哪几条断言、为什么。
- D1 的「富块显式进原文」会改变既有交互（单击进原文），涉及 `v04_test.py`、`kernel_basics_test.py`、`issue52*` 等套件，WP1 必须逐个跑过并如实报告。
