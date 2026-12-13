# v0.15 面板接线遗留四件套 · 实施记录

日期：2026-12-08
基线：`feat/v0.15-complete` @ `f7a53c1`
分支 / worktree：`v015/panel-wiring`（`.worktrees/panel-wiring/`，未触碰集成分支与 main）

## 1. 交付清单

| 项 | 落地位置（文件:行） | 状态 |
| --- | --- | --- |
| `@` chip 浮层 | `web/ai.js:538` `mentionCandidates`、`:546` `attachMentionPicker`、`:676` `confirmMention`、`:696` `renderMentionChips`；样式 `web/styles.css:364-374` | 完成 |
| 引用跳转选区 + 临时高亮 | `web/ai.js:1466` `jumpToQuote`、`:1500` `restoreQuoteSelection`、`:1535` `flashQuoteBlock`；样式 `web/styles.css:376-379` | 完成 |
| `escalateToTask` 接线 | `web/ai.js:1015` `escalateInline`、`:1025` `escalateProposal`；行内卡按钮 `web/inline-suggestion.js:82,95`；面板卡按钮 `web/ai.js:1135,1144-1146` | 完成 |
| 窄条状态圆点 | `web/ai.js:1642` `setRailStatus`、`:1648` `syncRailDot`；迁移点 `:1713` running / `:2472` done / `:2501` error / `:1753,:2495` none；样式 `web/styles.css:381-390` | 完成 |
| 测试套件 | `tests/web/panel_wiring_test.py`（P1 浮层 / P2 跳转 / P3 升级 / P4 圆点，5 例） | 完成 |

## 2. 门禁实跑记录

环境：node v22.23.4 / npm 10.9.9 / python 3.12.11；`CHROMIUM_PATH=/usr/local/bin/chromium`；本地 `python3 -m http.server 4187 --bind 127.0.0.1 --directory web`，`INKSTONE_WEB_URL=http://127.0.0.1:4187/`。

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 静态检查 | `npm run check` | 通过（全部 `node --check` 绿） |
| 单元 / 模型测试 | `npm test` | 298 pass / 0 fail / 1 skip（基线 297 pass / 2 skip；无回归） |
| 输入层回归 | `npm run test:typing`（带 `CHROMIUM_PATH`） | 7 项 `ok`，全部通过 |
| 站点构建 | `npm run build:site` | `Built Cloudflare Pages site at dist/site (15 files + vendor/)` |
| 桌面 e2e | `xvfb-run -a npm run test:desktop` | 42 PASS；R1/R2/R3 因 `.env` 缺键 SKIP（预期）；无新增失败 |

### 既有相关 web 套件回归（4187 端口）

| 套件 | 结果 |
| --- | --- |
| `ai_loop` | ALL PASS 10 |
| `task_layer` | ALL PASS 4 |
| `view_form` | ALL PASS 11（首跑一次布局矩形断言抖动，重跑绿；见 §6） |
| `proposals` | ALL PASS 4 |
| `dual_view` | ALL PASS 13 |
| `inline_suggestion` | ALL PASS 9 |
| `console_mode` | ALL PASS 13 |
| `task_runtime` | ALL PASS 11 |
| `task_history` | ALL PASS 7 |
| `kernel_visual` | ALL PASS 8 |
| `mobile` | ALL PASS 13 |
| `panel_wiring`（新） | ALL PASS 5 |

> `tests/web/controls_test.py` 为既有时序 flake（提示已注明偶发红、重跑绿），本轮未改其代码。

## 3. 变异检查（定向改坏 → 断言变红 → 备份还原 → 复跑绿）

备份：`web/ai.js` → `/tmp/ai.js.clean`；每组变异后单独跑 `panel_wiring_test.py`，确认对应断言变红，再从备份还原并复跑全绿。

| 编号 | 变异点（改坏什么） | 变红断言（实测输出） | 还原后 |
| --- | --- | --- | --- |
| M1 | `confirmMention` 里取消 `state.chips.push(candidate)` | `assert len(s["chips"]) == 1, s["chips"]` → `AssertionError: []` | ALL PASS 5 |
| M2 | `flashQuoteBlock` 里取消 `el.classList.add('quote-hit')` | `assert s["quoteHit"] == 1, "命中块应带临时高亮类"` → 断言失败 | ALL PASS 5 |
| M3 | 行内升级范围翻转为 `{ document: false, folders: true }` | `assert scope == {"document": True, "folders": False}, scope` → `{'document': False, 'folders': True}` | ALL PASS 5 |
| M4 | `done` 事件迁移改为 `setRailStatus('none')` | `assert s["dotState"] == "done", s` → `dotState: 'none'` | ALL PASS 5 |
| M5 | `mentionCandidates` 直接 `return []`（断开白名单候选源） | P1 候选断言失败：`popOptions: []` | ALL PASS 5 |

## 4. `escalateToTask` 触发条件（原文，可复核）

> 仅当用户在**行内候选卡**或**面板提案卡**上主动点击「交给 Agent」按钮时升级为任务。请求失败、部分失败、超时、空结果、只读回答都不自动升级；不存在「失败就升级」的兜底路径。

- 行内卡目标：`<动作标签>：<候选原文>`；面板卡目标：`<提案标签 || '修改建议'>：<提案原文>`。
- 范围参数固定 `{ document: true, folders: false }`：只表达「当前文档」这一既有布尔意图；文件夹勾选由用户在任务页显式操作。
- 任务来源（`source === 'task'`）提案卡不渲染升级按钮，避免任务回环；任务来源提案仍不纳入 auto 自动应用（A 包既定边界，未改）。

## 5. 桥接通道清点

**本轮新增桥接通道数 = 0。**

未新增任何 `window.desktop.ai.*` 调用、未新增 preload 动作、未改 `ACTIONS` 白名单 / `validXxx` 校验 / 持久化 schema / `DOCK_BREAKPOINTS` / `DOCK_MIN_MAIN`。

复用的既有能力：

- 候选数据：既有 `desktop.ai.workspace()` 白名单与 `aiWorkspace` 缓存；`folderOptions` / `parseMentions`（`ai-scope.js`）。
- 块定位：既有 `window.inkstone.getBlocks()` / `blockRanges` / `blocksIn` / `getText()`。
- 升级通道：既有 `escalateToTask`（忙锁、配置检查、`taskStart` 封装）。
- 事件流：既有 `onTaskEvent` 回调；`inkleaf:agent-collapsed` 事件；无轮询、无新订阅。

## 6. 未完成项与偏离

- 无功能未完成项。
- 观察到一次 `view_form_test.py` 布局矩形断言抖动（面板 `width` 读到 240 的中间帧），重跑即绿；本轮未改其代码，判定为既有时序敏感断言，非本次改动引入。
- 选区恢复在「标题 / 列表等带装饰前缀块」的富文本视图里，按 `.block-content` 可见文本匹配；若块内嵌套结构异常导致匹配不到，降级为只做块定位 + 块级高亮，不会假称选中文字。

## 7. 需集成侧落盘的登记 diff（本轮未自行提交这两个文件）

### 7.1 `.github/workflows/web.yml`

第 64 行测试清单末尾追加 `panel_wiring`：

```diff
-          for test in smoke advanced controls v04 v05 v06 v07 v08 v09 issues_16_30 issue52 issue52_contract inline_marker_stage1 inline_marker_decoration inline_marker_map immersive_api multi_doc_state dual_view proposals inline_suggestion task_runtime task_history console_mode toolbar_menu compact_toolbar mobile kernel_visual kernel_basics view_form task_layer ai_loop; do
+          for test in smoke advanced controls v04 v05 v06 v07 v08 v09 issues_16_30 issue52 issue52_contract inline_marker_stage1 inline_marker_decoration inline_marker_map immersive_api multi_doc_state dual_view proposals inline_suggestion task_runtime task_history console_mode toolbar_menu compact_toolbar mobile kernel_visual kernel_basics view_form task_layer ai_loop panel_wiring; do
```

### 7.2 `AGENTS.md`

第 35 行 Python 网页回归清单末尾（`ai_loop_test.py` 之后）追加 `panel_wiring_test.py`：

```diff
-`view_form_test.py`、`task_layer_test.py`、`ai_loop_test.py`。
+`view_form_test.py`、`task_layer_test.py`、`ai_loop_test.py`、`panel_wiring_test.py`。
```

### 7.3 运行期文件登记

本轮**未新增 `web/` 运行期文件**，全部改动落在既有 `web/ai.js` / `web/inline-suggestion.js` / `web/styles.css`，因此 `scripts/build-site.mjs` 的 `RUNTIME_FILES` 与 `package.json` 的 `check` 清单无需变更；`npm run build:site` 已跑通。

## 8. 红线自检结论

1. 单一事实来源：通过——无第二个编辑器实例，未在 `app.js` 加测试分支。
2. 受限桥接：通过——新增通道 0；未改白名单 / 校验 / schema / 面板常量。
3. 人保留最终控制权：通过——升级为显式动作；未改 auto 应用默认关闭与可撤销口径；无绕过流水线写盘。
4. 本地优先 + 范围告知：通过——`@` 仅回传名称文本，既有范围勾选与主进程复核不变。
5. 渲染安全：通过——候选 / chip 名称一律 `textContent`；无 `file://`。
6. 最小改动：通过——`package.json` 版本号未动；受保护文件未改。
7. 既有断言：未放宽；既有套件全绿。

**需维护者拍板的偏离：无。**
