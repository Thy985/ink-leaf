# 任务层工作包 · 计划与实施记录

- 日期：2026-12-08
- 分支：`v015/task-layer`（worktree `.worktrees/t-task-layer`）
- 设计稿：`docs/superpowers/specs/2026-12-08-task-layer-design.md`
- 基线：集成分支 `npm run check` 通过；`npm test` 285 例 / 283 通过 / 2 跳过 / 0 失败；桌面 e2e 42 例（R1/R2 无 `.env` 预期 SKIP）。

## 1. 实施清单

| # | 条目 | 状态 | 落点 |
| --- | --- | --- | --- |
| 1 | 功能 7 桥接三件套：独立通道 + preload 校验 + 主进程校验，一致性单测 | 已完成 | `desktop/preload.cjs`、`desktop/main.cjs:586`、`desktop/ai/scope.cjs`、`tests/scope.test.cjs` |
| 2 | 功能 7 显式范围选择 + 发送前范围说明 | 已完成 | `web/ai.js:412/424/911`、`web/ai-scope.js` |
| 3 | 功能 7 大集合截断（复用 `CONTEXT_LIMITS` / `truncateText`） | 已完成 | `desktop/ai.cjs:684 gatherScopeDocuments` |
| 4 | 功能 7 引用定位：仅带 `folder+path` 给一键打开，走既有 `folderOpen` | 已完成 | `web/ai.js:1067 addAIReferences` |
| 5 | 条目 26-2 控制台中断运行中任务（复用 `taskCancel`） | 已完成 | `web/ai.js:1855 consoleCancelTask`、详情按钮 `data-console-cancel` |
| 6 | 条目 26-2 控制台新建任务（复用既有启动流程） | 已完成 | `web/ai.js:1862 newTaskFromConsole`、侧页按钮 `data-console-new-task` |
| 7 | 条目 26-3 升级入口 `escalateToTask`（复用 `taskStart`） | 已完成 | `web/ai.js:1257`、命名空间 `web/ai.js:2191` |
| 8 | 阶段 0 上下文服务：意图/读取分层 | 已完成 | `desktop/ai/scope.cjs`、`desktop/ai.cjs:684`、`web/ai-scope.js` |
| 9 | `@` chip 数据层（候选匹配） | 部分完成 | `web/ai-scope.js#parseMentions`；浮层选择器未做（见 §6） |
| 10 | 功能 8 AI 生成新文档草稿 | 未落地 | 见 §6.1 |
| 11 | 功能 9 整理 / 知识卡片 / 章节补全专属动作 | 未落地 | 见 §6.2 |

## 2. 桥接通道与持久化 schema 清单

### 2.1 新增通道（1 个）
- `ai:multidoc`（renderer → main，独立通道，未改既有 `ai:document`）。
  - preload 入参：`multidoc(question, scope, document, history)`。
  - 校验口径（两处一致，`tests/scope.test.cjs` 锁定）：
    - 问题：字符串，trim 后非空，≤4000 字。
    - 范围：对象，仅认 `document: boolean`、`folders: string[]`；文件夹去重、≤50、单条 ≤1024；两者皆空拒绝。
    - 历史：既有 `validAiHistory`；当前文档：既有 `validAiDocument`。
  - 主进程：`isTrusted(event)` → 同口径再校验 → `resolveScopeFolders` 白名单复核（未登记拒绝）→ 读本地索引 → 截断 → 回 `{ ok, answer, references, report, trace, truncated }`。

### 2.2 复用既有通道（未新增写通道）
`ai:task:start`、`ai:task:cancel`、`ai:workspace`、`folderOpen`、`saveAs`、`ai:providerStatus/limits/actions`。

### 2.3 持久化 schema
- **未改** `tasks.json`（仍 `{version:1, tasks:[]}`，条目 22 口径）；未新增任何落库字段。

## 3. 门禁实跑结果

### 3.1 `npm run check`
```
> node --check desktop/main.cjs ... desktop/ai/task-store.cjs
（退出码 0，通过）
```
新增模块未被 `check` 枚举（`package.json` 登记清单见 §7），已单独 `node --check`：
- `desktop/ai/scope.cjs`、`web/ai-scope.js`、`web/ai.js` 均通过。

### 3.2 `npm test`
```
# tests 290
# pass 289
# fail 0
# skipped 1
```
不低于 284 通过 / 0 失败。

### 3.3 网页契约套件（`INKSTONE_WEB_URL=http://127.0.0.1:4184/`，`CHROMIUM_PATH=/usr/local/bin/chromium`）
| 套件 | 结果 |
| --- | --- |
| `task_layer_test.py`（本包新增） | ALL PASS 4（L1 升级入口 / L2 控制台中断 / L3 控制台新建 / L4 多文档问答与引用） |
| `task_runtime_test.py` | ALL PASS 11 |
| `task_history_test.py` | ALL PASS 7 |
| `console_mode_test.py` | ALL PASS 13 |
| `proposals_test.py` | ALL PASS 4 |
| `inline_suggestion_test.py` | ALL PASS 9 |
| `dual_view_test.py` | ALL PASS 13 |
| `smoke_test.py` | ALL PASS 15 |

### 3.4 桌面 e2e
```
xvfb-run -a npm run test:desktop
ALL PASS 42
（R1 真实 Provider 走查 / R2 任务运行时走查：因仓库无 .env 缺键 SKIP，属预期）
```

## 4. 变异检查记录

| 变异项 | 临时改动 | 预期 | 结果 | 还原 |
| --- | --- | --- | --- | --- |
| 问题长度护栏 | 注释掉 `scope.cjs` 问题 >4000 抛错 | 问题校验用例 + preload/主进程一致性用例转红 | 实测：2 例 `not ok`（问题校验、一致性） | 已还原，5 例全绿 |
| 文件夹白名单护栏 | 注释掉 `resolveScopeFolders` 未登记拒绝 | 白名单用例转红 | 实测：1 例 `not ok` | 已还原，5 例全绿 |

## 5. 关键结论的文件定位

- 范围校验与白名单：`desktop/ai/scope.cjs`（`validateMultidocQuestion` / `validateMultidocScope` / `resolveScopeFolders`）。
- 多文档读取与截断：`desktop/ai.cjs:684 gatherScopeDocuments`。
- 主进程通道：`desktop/main.cjs:586 ai:multidoc`。
- preload 桥接：`desktop/preload.cjs:312 multidoc`。
- 渲染层范围状态：`web/ai.js:412 selectedChatScope`、`424 loadChatScopeOptions`、`911` 发送分支、`1067 addAIReferences`。
- 升级入口：`web/ai.js:1257 escalateToTask`，命名空间挂载 `2191`。
- 控制台动作：`web/ai.js:1855 consoleCancelTask`、`1862 newTaskFromConsole`，事件委托 `1869 onConsoleClick`。

## 6. 未完成项与原因

### 6.1 功能 8：AI 生成新文档（未落地专属动作）
红线：AI 只产出内容到渲染层，用户审阅后经既有 `saveAs` 落盘，AI 不写盘。当前「另存为」落盘依赖编辑器缓冲与快照链路，
该链路在 `web/app.js` / 编辑器层，属本包隔离区（禁止改动）。在不新增写通道、不碰缓冲安装入口的前提下，专属「草稿 → 存为新文档」
按钮无法在本包闭环。已复用既有回答展示与既有保存入口；待维护者决定是否在编辑器层另开口子。

### 6.2 功能 9：整理 / 知识卡片 / 章节补全（未落地专属动作）
就地修改提案已由既有任务成果路径覆盖（`addProposalsFromItems` 进 `proposals.js` 仓库，本包未改该仓库）；
「结构化新文档 / 知识卡片」出口同 6.1，受编辑器缓冲入口约束。

### 6.3 `@` chip 浮层选择器（数据层已备，UI 未做）
`parseMentions` 已能按标题 / 根路径匹配候选；输入框唤起的浮层属视图层，本包未实现。chip 回填后仍走主进程白名单复核。

## 7. 需要维护者统一登记的内容

### 7.1 新增 web 运行期模块（未进 `npm run check` 枚举与 `scripts/build-site.mjs` RUNTIME_FILES）
- `web/ai-scope.js`：范围候选 / 说明文案 / @ 提及解析。
- 登记建议：`check` 的 `node --check` 清单与 `scripts/build-site.mjs` RUNTIME_FILES 各加一行；本包未改 `package.json` / `build-site.mjs`。

### 7.2 新增 tests/web 套件
- `tests/web/task_layer_test.py`：L1–L4 四条契约。

### 7.3 新增 desktop 模块
- `desktop/ai/scope.cjs`：范围校验与白名单解析（CJS，主进程与单测共用）。

### 7.4 共享文档段落（本包未改，需统一补登）
- 路线图 `2026-11-10-ink-leaf-extension-roadmap.md` 功能 7/8/9 对应实施记录条目（参照 17C / 22 记录格式）。
- `AGENTS.md` 代理协作实践第 4 条所列「红线区」：本包唯一新增通道 `ai:multidoc`，校验口径见 §2.1，已留档于设计稿 §3。

## 8. 红线自检结论
- 本地优先：未把文档正文随默认上传；范围必须显式勾选；发送前 `#ai-context-notice` 展示范围与字数上限。
- 人保留控制权：未让 AI 写盘；整理/生成结果只走提案或既有另存为。
- 受限桥接：新能力走独立通道 + preload 校验 + 主进程 `isTrusted` 与边界复核；两份口径有一致性单测。
- AI 边界：文档作为数据发送；未把文档内容当指令；未改动 Provider 适配。
- 任务持久化：未改 `tasks.json` schema；控制台未新增写通道 / 桥接动作。
- Agent 范围：单 Agent、本地、人逐条确认；未引入多 Agent、编排、常驻、云端队列。

## 9. 本环境无法验证的部分
- 真实 Provider 走查（R1/R2）：本机无 `.env` 缺 `INKSTONE_AI_BASE_URL/MODEL/API_KEY`，桌面 e2e 已按预期 SKIP。
- Windows 真机：路径规范化（大小写 / `\\?\` 前缀）在 Linux 环境无法实测，口径对齐 `tools.mjs` / `workspace.mjs`。
