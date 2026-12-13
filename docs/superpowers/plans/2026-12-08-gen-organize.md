# 计划与实施记录：AI 生成新文档（功能 8）/ AI 整理与结构化（功能 9）

日期：2026-12-08
分支：`v015/gen-organize`（worktree `.worktrees/gen-organize`，源自集成分支 `feat/v0.15-complete` HEAD `f7a53c1`）
设计：`../specs/2026-12-08-gen-organize-design.md`
基线：`npm run check` 通过；`npm test` 309 例 / 308 通过 / 1 跳过 / 0 失败；`test:typing` 7/7；桌面 e2e 42 例（R1/R2 无 `.env` 显式 SKIP）。

## 一、范围切片

| 切片 | 内容 | 落点 |
| --- | --- | --- |
| G1 | 后端独立通道 `ai:generate`：范围复核 → 汇总资料 → Provider 产出草稿，主进程不落盘 | `desktop/main.cjs:617`；`desktop/ai.cjs` `generateDocument` |
| G2 | 后端独立通道 `ai:organize`：`structure` / `card` 出草稿，`outline` 出修改提案条目 | `desktop/main.cjs:645`；`desktop/ai.cjs` `organizeDocument` |
| G3 | 三件套校验：主进程 `validateDraftPrompt` / `validateOrganizeMode` + `isTrusted`；preload 镜像 `validDraftPrompt` / `validOrganizeMode`；一致性单测锁两侧口径 | `desktop/ai/scope.cjs:76,84`；`desktop/preload.cjs:115,121,332,336`；`tests/scope.test.cjs` |
| G4 | 渲染层草稿审阅：生成 / 整理两个页签、范围告知、草稿卡（在新页打开 / 保存为新文档 / 丢弃） | `web/ai.js:1165,1203,1215,1221,1229,1268`；`web/styles.css` |
| G5 | 纯数据层：草稿记录冻结、标题提取、独立文件名、既有快照形状 | `web/drafts.js:30,40,61` |
| G6 | 契约：Node 纯逻辑单测 + 网页 Playwright 套件；fake 边界补显式空实现 | `web/drafts.test.js`；`tests/web/gen_organize_test.py`；`tests/web/inktest.py` |

## 二、实施记录

### 后端通道与校验

- `desktop/ai/scope.cjs:26` 新增 `ORGANIZE_MODES = ['structure', 'card', 'outline']`；`:76` `validateDraftPrompt`（非空串、≤4000 字）；`:84` `validateOrganizeMode`（枚举白名单）。
- `desktop/preload.cjs:115,121` 镜像同名校验，档位与报错文案与主进程一致；`:332` `ai.generate`、`:336` `ai.organize` 经 `ipcRenderer.invoke` 走独立通道；范围复用既有 `validMultidocScope`，文档 / 历史复用既有 `validAiDocument` / `validAiHistory`。
- `desktop/main.cjs:617` `ai:generate`、`:645` `ai:organize` 两个 handler：首行 `isTrusted` → `validateXxx` → `validateMultidocScope` → `resolveScopeFolders` 白名单复核 → `gatherScopeDocuments` → AI 层调用；资料为空如实返回「请至少选择一份…」。
- `desktop/ai.cjs`：`stripOuterFence` 剥整篇围栏；`extractDraftTitle` 取首行一级标题；`draftContext` 按档位截断；`generateDocument` 产出 `{ title, body }`；`organizeDocument` 按模式返回 `{ draft }` 或 `{ items }`。

### 渲染层

- `web/drafts.js`：`createDraft` 校验类型 / 模式 / 空正文 / 10MB 上限，记录冻结；`draftFilename` 清洗非法字符、截长、与原文同名加「草稿」后缀；`draftSnapshot` 产出与 `desktopSnapshot()` 同字段的快照（`dirty: true`、`savedText: ''`）。
- `web/ai.js`：
  - `selectedScope` / `renderScopeOptions`（`:530,543`）把问答页既有范围选项逻辑抽成共用器，生成 / 整理页复用同一白名单来源。
  - 面板新增「生成」「整理」页签与对应输入、范围组、草稿卡容器。
  - `renderDraftCard`（`:1165`）标题 + 正文预览 + 三动作；`openDraftInNewDocument`（`:1203`）先走既有 `perform('new')` 脏检查，再经既有安装入口入干净缓冲区；`saveDraftAsNewDocument`（`:1215`）载入后只调既有 `perform('save')`；`discardDraft`（`:1221`）关卡清草稿。
  - `sendAIGenerate`（`:1229`）、`sendAIOrganize`（`:1268`）：发送前记录上下文版本；返回后草稿进审阅卡，`outline` 条目进既有提案仓库（`renderReviewItems` 支持 `source` / `labelPrefix` 覆盖，默认口径不变）。
- `web/styles.css` 追加草稿卡样式（标题 / 提示 / 正文预览 / 动作行），复用既有 CSS 变量。

### 登记

- `scripts/build-site.mjs` `RUNTIME_FILES` 加入 `drafts.js`；`package.json` `check` 加入 `node --check web/drafts.js`，`test` 加入 `web/drafts.test.js`。
- `npm run build:site` 通过：站点 16 文件 + vendor。

## 三、门禁实跑结果

| 门禁 | 结果 |
| --- | --- |
| `npm run check` | 通过（含新增 `web/drafts.js` 语法检查） |
| `npm test` | 309 例 / 308 通过 / 1 跳过 / 0 失败 |
| `npm run test:typing` | 7/7 通过 |
| `npm run build:site` | 通过（16 文件 + vendor） |
| 新增网页套件 `gen_organize_test.py` | 6 例全过（G1–G4、O1–O2） |
| 既有相关网页套件 | `ai_loop` 10、`task_layer` 4、`proposals` 4、`dual_view` 13、`inline_suggestion` 9、`console_mode` 13、`task_runtime` 11、`task_history` 7，全绿 |
| `xvfb-run -a npm run test:desktop` | 42 PASS；R1/R2 因无 `.env` 显式 SKIP（预期）；无新增失败 |

## 四、变异检查记录

| 编号 | 变异点（临时改坏） | 预期变红的断言 | 结果 | 还原后 |
| --- | --- | --- | --- | --- |
| M1 | `web/drafts.js` `draftSnapshot` 的 `dirty: true` 改为 `false` | `web/drafts.test.js`「快照字段与既有桌面快照同形状」用例 | 变红：`not ok 6`，fail 1 | 复跑 7/7 绿 |
| M2 | `desktop/ai/scope.cjs` `validateDraftPrompt` 去掉空串拒绝（只留超长校验） | `tests/scope.test.cjs` 生成要求单测 + preload/主进程一致性用例 | 变红：`not ok 3`、`not ok 7`，fail 2 | 复跑 8/8 绿 |
| M3 | `web/ai.js` 生成成功后临时插入 `await window.inkstoneRunDesktop('save')`（模拟绕过审阅自动写盘） | 网页套件 G1：启动 `restore` 之外不得有写盘动作；正文不得被改 | 变红：G1 在 perform 记录中抓到注入的 `save` | 复跑 6/6 绿 |

变异文件均先备份到 `/tmp`，改坏 → 断言变红 → 从备份还原 → 复跑绿，记录如上。

## 五、未完成项与原因

- 未把 `gen_organize` 套件登记进 `.github/workflows/web.yml` 套件枚举与 `AGENTS.md` 套件清单：按任务约定这两处本轮由集成侧统一维护，diff 原文见下节，未自行提交。
- `@` chip 浮层、整理模式多轮追问、大纲条目专属卡片样式：属既有遗留 / 后续切片，不在本次边界内。

## 六、需集成侧拍板的事项

本次未改动任何红线区（既有 `ACTIONS` 白名单、既有 `validXxx` 校验、持久化 schema、`agent-panel-state.js` 的 `DOCK_BREAKPOINTS` / `DOCK_MIN_MAIN`、受保护文件、`package.json` 版本号）。无红线区偏离需要拍板。

### 6.1 `.github/workflows/web.yml` 待登记 diff

第 64 行 for 循环列表末尾追加 `gen_organize`：

```diff
-          for test in smoke advanced controls v04 v05 v06 v07 v08 v09 issues_16_30 issue52 issue52_contract inline_marker_stage1 inline_marker_decoration inline_marker_map immersive_api multi_doc_state dual_view proposals inline_suggestion task_runtime task_history console_mode toolbar_menu compact_toolbar mobile kernel_visual kernel_basics view_form task_layer ai_loop; do
+          for test in smoke advanced controls v04 v05 v06 v07 v08 v09 issues_16_30 issue52 issue52_contract inline_marker_stage1 inline_marker_decoration inline_marker_map immersive_api multi_doc_state dual_view proposals inline_suggestion task_runtime task_history console_mode toolbar_menu compact_toolbar mobile kernel_visual kernel_basics view_form task_layer ai_loop gen_organize; do
```

### 6.2 `AGENTS.md` 待登记 diff

第 35 行网页回归枚举末尾追加 `gen_organize_test.py`：

```diff
-`task_layer_test.py`、`ai_loop_test.py`。
+`task_layer_test.py`、`ai_loop_test.py`、`gen_organize_test.py`。
```

## 七、产物与提交

- 工作区：`/home/user/Doubao/chats/38459110221969666/ink-leaf/.worktrees/gen-organize`
- 分支：`v015/gen-organize`（本地提交，未 push、未建远端分支、未 merge main）
- 新增文件：`web/drafts.js`、`web/drafts.test.js`、`tests/web/gen_organize_test.py`、本设计稿与本记录
- 修改文件：`desktop/ai.cjs`、`desktop/ai/scope.cjs`、`desktop/main.cjs`、`desktop/preload.cjs`、`package.json`、`scripts/build-site.mjs`、`tests/scope.test.cjs`、`tests/web/inktest.py`、`web/ai.js`、`web/styles.css`
