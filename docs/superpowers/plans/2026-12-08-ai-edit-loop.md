# 计划与实施记录：AI 编辑闭环（批量候选 / 权限模式 / 分析诚实性 / 引用跳转）

日期：2026-12-08
分支：`v015/ai-loop`（worktree `.worktrees/a-ai-loop`，源自 `feat/v0.15-complete` 659c24d）
设计：`../specs/2026-12-08-ai-edit-loop-design.md`
基线：`npm run check` 通过；`npm test` 285 例 / 284 通过 / 1 跳过 / 0 失败；`test:typing` 7/7；桌面 e2e 42 例（R1/R2/R3 无 `.env` 显式 SKIP）。

## 一、范围切片

| 切片 | 内容 | 落点 |
| --- | --- | --- |
| T1 | 一次多候选：既有 `ai:selection` 并发 N=3 次聚合；骨架态先告知范围与次数；`allSettled` 失败如实；重生成单次追加；只读单次 | `web/ai.js` runAISelection / selectionScopeNotice / renderInlineLoading；`web/inline-suggestion.js` INLINE_BATCH_SIZE |
| T2 | 权限模式：枚举与校验入纯数据层；manual 默认；auto 面板显式开启；localStorage 持久化；auto 复用同一流水线、一个撤销项；面板明示模式与关闭入口 | `web/proposals.js`；`web/ai.js` applyMode / renderApplyModeControl / autoApplyReviewProposals |
| T3 | 分析 tab 诚实性：空态、切换保留、过期标记、残缺结果防御；不删 tab | `web/ai.js` renderAnalysis / switchAITab / 过期三件套 |
| T4 | 功能 2 / 3 补齐：引用可点击跳转；多轮历史；四要素落卡；逐条接受 / 拒绝；整体回退契约 | `web/ai.js` appendAnswerContent / jumpToQuote / addProposalsFromItems / buildProposalCard |
| T5 | 三路径范围告知：选区卡片、问答 notice、审阅 notice 各自如实 | `web/ai.js` documentScopeText / refreshContextNotice |
| T6 | 契约：纯逻辑单测 + 网页 Playwright 套件；既有行内测试同步批量新契约 | `tests/proposals.test.cjs`；`tests/web/ai_loop_test.py`；`tests/web/inline_suggestion_test.py`；`tests/web/inktest.py` |

## 二、实施记录

### T1 批量候选

- `INLINE_BATCH_SIZE = 3`（`web/inline-suggestion.js:12`）；`INLINE_MAX_CANDIDATES = 3` 不变。
- `runAISelection`（`web/ai.js:529`）：`callCount = readonly || append ? 1 : INLINE_BATCH_SIZE`；`Promise.allSettled` 并发；逐条校验 `fulfilled && value.ok && suggestedText 为字符串`；成功条数入候选，失败计数写入通知行。
- 骨架态 `renderInlineLoading`（`web/ai.js:647`）在发请求前摆出卡片与范围告知；返回后 `renderInline` 把 `notice` 带入视图。
- 「换一版」`regenerateInline` 仍走 `{ append: true }` 单次请求，追加到尾部并按上限截断。
- 未新增桥接；N 次请求就是 N 次远程调用，通知行如实写明次数。

### T2 权限模式

- `web/proposals.js:14-19`：`APPLY_MODES = ['manual', 'auto']`、`DEFAULT_APPLY_MODE = 'manual'`、`isValidApplyMode`。
- `web/ai.js:25-41`：`applyMode` 初始自 localStorage 读取；`persistApplyMode` 写 / 删 `inkstone.applyMode`；隐私模式回落 manual。
- 面板行（`web/ai.js:201-204`）：标签 + 开关，`aria-pressed` 同步；`renderApplyModeControl` 刷新文案。
- `autoApplyReviewProposals`（`web/ai.js:896`）：仅在 auto 下把新增提案置 `selected` 后调 `applySelectedProposals`；`planEdits → inkstoneReplaceRanges`，多条一个撤销项；定位失败整体不动。
- 未发现需要绕过流水线才能成立的路径，auto 按红线三条件保留。

### T3 分析诚实性

- `renderAnalysis`（`web/ai.js:1101`）：`outline` 非数组按空、`stats` 缺省 `{}`、统计值非有限数按 0；不再解构抛错。
- 空态占位、切走切回保留、过期横幅 + 页签角标、重新分析清除——由 L3-7 契约锁住。

### T4 验收补齐

- 引用：`appendAnswerContent`（`web/ai.js:1140`）按行解析「引用：」前缀，按钮 `textContent` / `dataset.quote` 赋值；`jumpToQuote`（`web/ai.js:1161`）整句 → 前 16 字退化匹配，块定位 `scrollIntoView` 居中，找不到如实 toast。
- 多轮：第二轮 `document(question, document, history)` 的 history 携带上一轮问答（L3-8 断言）。
- 四要素：`position` 入提案记录（`web/proposals.js:49`，200 字截断、缺省空串、冻结）；卡面 `.ai-review-position` 展示。
- 整体回退：L3-5 两条 auto 应用后一次 Ctrl+Z 回到原文；既有 V6 手工确认路径保留。

### T5 范围告知

- `documentScopeText(kind)`（`web/ai.js:424`）：整篇 / 检索（问答）/ 截断开头（审阅）三种口径；`refreshContextNotice` 同时刷新问答与审阅两处 notice。
- 选区告知见 T1。

## 三、门禁实跑结果

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 语法 / 静态 | `npm run check` | 通过（无输出报错） |
| 单测 | `npm test` | 287 例 / **286 通过 / 0 失败 / 1 跳过**（基线 285/284/1；新增 2 条 proposals 单测） |
| 输入层 | `CHROMIUM_PATH=/usr/local/bin/chromium npm run test:typing` | 7/7 通过 |
| 桌面 e2e | `xvfb-run -a npm run test:desktop` | **42 通过**；R1/R2/R3 无 `.env` 显式 SKIP；「文档修改后分析结果标记过期并支持重新分析」PASS |
| 网页套件 | `INKSTONE_WEB_URL=http://127.0.0.1:4183/` 逐套件跑 | 相关套件全绿：`proposals_test` 4、`inline_suggestion_test` 9、`ai_loop_test` 10、`dual_view_test` 13、`task_runtime_test` 11、`task_history_test` 7、`console_mode_test` 13、`immersive_api_test` 7、`smoke_test` 15、`multi_doc_state_test` 11 |

已知与本工作包无关的基线红：`v06_test.py` 远程图片双请求用例（基线即红，另一代理负责，未改 `requestImage`）。

## 四、变异检查（断言能红证明）

| 变异项 | 临时改法 | 预期变红的断言 | 结果 |
| --- | --- | --- | --- |
| 批量数 | `INLINE_BATCH_SIZE` 3 → 1 | L3-1：selection 调用数 3、卡片 `3/3`、切换器存在 | 红：调用数 1、计数为空、无切换器；还原后绿 |
| 默认模式 | `readApplyMode` 强制返回 `auto` | L3-4：默认逐条确认、开关「开启自动应用」、`aria-pressed=false` | 红：标签为自动应用、pressed=true；还原后绿 |
| 引用条 | 引用匹配分支置空 | L3-8：`.ai-cite` 引用列表 | 红：citations 为 `[]`；还原后绿 |
| 位置字段 | 入库 `position` 固定空串 | L3-9：卡片位置 == 「第一段」 | 红：position 为空；还原后绿 |

## 五、未完成 / 偏离 / 待拍板

1. **引用定位只滚动到块**，未恢复选区或加临时高亮；需要 `app.js` 暴露定位 / 选区恢复接口（本轮未改 `app.js`）。
2. **auto 边界**：本轮 auto 只自动应用审阅入库提案；L2 候选仍由用户显式采纳，任务来源提案不纳入自动应用。是否扩展待拍板。
3. **样式缺口**：`.ai-apply-mode` / `.ai-apply-mode-label` / `.ai-apply-mode-toggle` / `.ai-cite` / `.is-notice` 只挂了类名，视觉样式待 `styles.css` 统一补（该文件归集成代理）。
4. **真实 Provider 走查**：本机无 `.env`，未做；网页层由 `inktest.install_fake_ai` 覆盖，桌面 R1/R2/R3 按既有口径 SKIP。
5. 未新增任何桥接动作 / IPC 通道；未改 `preload.cjs` / `main.cjs` / `app.js` / `index.html` / `styles.css` / `agent-panel-state.js` / 任务层文件。

## 六、需要集成时统一登记的内容

- 新 web 运行期模块：无（复用 `proposals.js` / `inline-suggestion.js` / `ai.js`，`build-site.mjs` 清单无需新增）。
- 新 tests/web 套件：`tests/web/ai_loop_test.py`（结果 `test-results/web/ai-loop-results.json`）。
- 新 desktop 模块：无。
- 需补样式的类名：见第五节第 3 条。
- 路线图登记建议：17D「一次多候选」由另立条目转为本轮落地；条目 17B 的 `applyMode` 预留枚举转为 manual/auto 权限模式实现。
