# 条目 17B：提案同源实施计划

日期：2026-12-02
设计：`docs/superpowers/specs/2026-12-01-dual-view-landing.md`（第五节）
分支：`feat/proposal-source`（自 `origin/main` `a4e27c5`，PR #62 合并点）
范围：仅 `web/` 与 `tests/`。零 IPC 改动，`desktop/` 零改动。

## 一、目标与边界

把「提案只活在 AI 面板的一张卡里」换成**提案仓库作为唯一来源**：Agent 面板的变更块与文档正文的变更块都从同一快照渲染，勾选两处同源，面板底部 `已选 n/m · 应用所选`，应用复用现有 `inkstoneReplaceRange` 的模型层路径且整体可撤销。验收对应设计稿 V5–V7，机器门 V10。

**不做**：任务运行时（17C）、`applyMode: 'auto'`（只导出常量 `'manual'`，不实现）、「全部采纳」、`@` 上下文 chip / 删分析 tab（另立条目）、`left` 态「文档收起再拉出」（布局项，与本段无关，留条目 20 一起看）、解释 / 检查逻辑的回答卡（它们不是修改方案，继续按现状展示，不进仓库）。

## 二、现状（改动前必须知道的事实）

| 事实 | 位置 | 对计划的约束 |
| --- | --- | --- |
| 选区提案：`runAISelection` 把偏移存进 `aiProposalSelections`（Map），`showAIProposal` 直接 `appendChild` 一张 `.ai-proposal-card`，接受 = `acceptAIProposal` → `inkstoneReplaceRange` | `web/ai.js:379-490` | 卡片改为从仓库快照渲染；`resolveProposalRange` 的定位逻辑原样保留（先偏移后回查） |
| 审阅：`renderReviewItems` 纯展示，有 `original/suggested/reason/position` 字段但**没有接受/拒绝** | `web/ai.js:697-714` | 带 `original && suggested` 的条目升级为提案（`source: 'review'`，id 由渲染层生成）；只有评论的条目保持展示 |
| `resetAIContext()` 无参，切文档清空一切；`app.js` 的 `docKey()` 是模块私有 | `web/ai.js:37`, `web/app.js:49,762` | 改签名为 `resetAIContext(docKey)`，仓库按 `docKey` 分桶并在离开文档时清空该桶（与今天"切文档即清空"行为一致） |
| 文本偏移 ↔ 块：`locate()` 按 `blocks[i].raw.length + 1` 累加 | `web/app.js:296-301`, `model.js:123` | 仓库提供同一口径的 `blockRanges(blocks)`，不另写偏移规则 |
| 编辑器是 contenteditable 块列表，模型只读文本 | `web/app.js` `render()` | **不往块里插 DOM**（会进模型）；块级装饰 = 块元素上的 `data-proposal` 属性 + 块列表之上的覆盖层放复选框 |
| `inkstoneReplaceRange` 每次调用 `apply(..., addHistory=true)` → 一次调用一个撤销项 | `web/app.js:808-810` | V6「整体回退」需要新增 `inkstoneReplaceRanges(edits)`：多条合成一次 `apply()`；原接口不动 |
| AI 只在桌面端；桌面 e2e 无 Provider；`initAI` 以 `window.desktop?.ai` 为闸，调用 `actions()` / `providerStatus()` | `web/ai.js:95-120` | 17B 契约在 **Web 回归**里跑：`add_init_script` 伪造 `window.desktop.ai` 这一个 IPC 边界，渲染层全部走真实路径（确定性，CI 必跑）。另在桌面 e2e 加一段**真实 Provider 走查**：读 `.env` 的 `INKSTONE_AI_*`，经真实 IPC `window.desktop.ai.saveProvider()` 写进 e2e 自己的临时 `INKSTONE_USER_DATA`（AGENTS.md：测试凭据与用户配置分离，不回写 `ai-provider.json`）；`.env` 缺失时（CI）显式 `SKIP` |
| 单测可用 `await import('../web/x.js')` 测 ESM 模块 | `tests/folder-panel-state.test.cjs:7` | 仓库模块用 `.test.cjs` 直测 |

## 三、任务拆解

### T1 仓库模块 `web/proposals.js`（新建，纯函数，无 DOM）

- `Proposal` 字段按设计稿第五节；`STATUS = ['pending','selected','applied','rejected']`，`applied/rejected` 为终态。
- 仓库：`Map<docKey, Map<id, Proposal>>`。`addProposal(docKey, p)`（`status: 'pending'`，重复 id 抛错）、`setProposalStatus(docKey, id, status)`（非法转换抛错：只能 `pending↔selected`，或从二者到终态）、`getProposals(docKey)`（按 `createdAt` 排序的快照数组，冻结）、`clearProposals(docKey)`、`subscribe(fn)`（返回退订；只在状态真正变化时通知）。
- `export const APPLY_MODE = 'manual'`（预留枚举，本期恒此值，注释写明不是旁路）。
- 工具：`blockRanges(blocks)` → `[{id, start, end}]`；`blocksIn(ranges, start, end)` → 覆盖该区间的块 id；`planEdits(proposals, resolve)` → 对每条 `selected` 调 `resolve(p)` 得 `{start,end}`，任一失败返回 `{ ok:false, failed:id }`，否则按 `start` **降序**返回 `{ start, end, value: suggested }`。
- `tests/proposals.test.cjs`：状态转换合法性、快照冻结、`blockRanges` 与 `serialize` 口径一致、`planEdits` 降序与失败路径。

### T2 `web/ai.js`：写入与渲染改为经仓库

- `resetAIContext(docKey)`：`clearProposals(docKey)` + 原有清空；`app.js:766` 改传 `docKey()`。
- 选区提案：`runAISelection` 成功后 `addProposal(docKey, {...result.proposal, source:'selection', original:{text, start, end}, suggested, status:'pending'})`；偏移仍存 `aiProposalSelections` 供 `resolveProposalRange`。
- 审阅：`renderReviewItems` 对带 `original && suggested` 的条目生成 `p_` id 入库（`source:'review'`，`actionKey: 'review'`，label「审阅建议 n」），其余条目照旧展示。
- 卡片渲染统一为 `renderProposalCards(docKey)`：按快照重建 `#ai-review-messages` 里 `.ai-proposal-card[data-id]`（终态的卡移除）；每张卡：复选框（`aria-label="选中此修改"`，`checked` 随 `selected`）、原文、建议、接受（= 勾选+立即应用单条，保留今天的行为）、拒绝、重新生成。只订一种事件源：`subscribe`。
- 导出 `toggleProposalSelection(id)`（供正文侧复选框调用）与 `focusProposal(id)`（切到审阅 tab 并把卡 `scrollIntoView`）。
- 确认条：面板底部 `.ai-confirm-bar`，`已选 n/m · 应用所选`（按钮 `n===0` 时禁用，`m===0` 时整条隐藏）。应用 = `planEdits(selected, resolveProposalRange)` → `window.inkstoneReplaceRanges(edits)` → 成功后全部置 `applied` 并 toast「已应用 n 条修改」；任一条定位失败则整体不应用，toast 与今天一致。**没有「全部采纳」按钮。**

### T3 `web/app.js`：批量替换与正文侧装饰

- `window.inkstoneReplaceRanges = (edits) => replaceRanges(edits)`：校验（数组、每项 `start/end/value` 为整数且 `0 ≤ start ≤ end ≤ len`、互不重叠），按降序合成新文本，**一次** `apply(..., 'command', true)`；返回 `true/false`，不抛给调用方。
- 装饰：`syncProposalDecorations()`——取 `getProposals(docKey())` 中非终态提案，按 `original.text` 在 `currentText` 的位置（找不到则跳过）→ `blocksIn(blockRanges(blocks), s, e)` → 给对应块元素设 `data-proposal="pending|selected"`，其余块清掉；覆盖层 `#proposal-layer`（与 `#editor` 同一偏移父级，`aria-hidden` 不设——复选框要可点）按块矩形放置 `.proposal-marker`（复选框 + 竖线），点击复选框 → `toggleProposalSelection(id)`，点击标记本体 → `focusProposal(id)`。
- 触发点：`render()` 末尾、`subscribe` 回调、`#editor` 的 `ResizeObserver`；源码视图 / 严格沉浸下隐藏覆盖层。

### T4 `web/styles.css`

`#editor .block[data-proposal]` 底色 + 左缘 3px 线（`selected` 用主色、`pending` 用淡色）；`.proposal-marker` 绝对定位在块左外侧、不占文本流；`.ai-confirm-bar` 贴面板底部；卡片复选框样式。不改 17A 的任何选择器。

### T5 契约与登记

- `tests/web/inktest.py` 增 `install_fake_ai(page, responses)`：`add_init_script` 定义 `window.desktop = { ai: { actions, providerStatus, selection, review, document, analyze, summarize, contextLimits } }`，响应可编程。注释写明：这是**唯一**被伪造的边界，ai.js 到正文装饰全部真实。
- `tests/web/proposals_test.py`（V5–V7）：
  - V5 伪造 `selection` 返回一条提案 → 断言面板有卡且复选框未选、正文对应块 `data-proposal="pending"`、覆盖层有 1 个标记、确认条 `已选 0/1`；点正文复选框 → 卡片复选框同步 `checked`、确认条 `已选 1/1`、块变 `selected`；再点卡片复选框取消 → 两处同步回去。
  - V6 `review` 返回两条（前后两段，偏移递增）→ 两条勾选 → `应用所选` → `getMarkdown()` 等于逐条替换后的期望文本（偏移不漂移）；`Ctrl+Z` **一次**回到原文；两条卡与标记消失。
  - V7 全文检索按钮文案不含「全部采纳」；拒绝一条 → 卡与正文标记同时消失，确认条 `m` 减一。
  - 全程 `pageErrors` 为空（伪造桥不能把 `app.js` 其它 `window.desktop` 分支带崩）。
- 登记：`.github/workflows/web.yml`、`AGENTS.md` 套件列表加 `proposals`；`package.json` `check` 与 `npm test` 加新文件；`scripts/build-site.mjs` `RUNTIME_FILES` 加 `proposals.js`（显式清单，漏了 Pages 预览在 import 处挂）。
- `tests/desktop-e2e.cjs`：现有「AI 面板可打开/关闭」断言不动。新增 **R1 真实 Provider 走查**（仅 `.env` 三键齐全时运行，否则打印 `SKIP R1 …` 并计入通过数之外的独立计数）：
  1. `page.evaluate(cfg => window.desktop.ai.saveProvider(cfg))`，`cfg` 来自 `.env`（解析写在 e2e 里，不引入 dotenv 依赖；Key 不打印）。
  2. 打开固定文档，用 DOM Range 选中一段，`cmd('aiRewrite')`（桌面菜单 → `perform` → `handleAICommand` → `runAISelection`，全真实路径），等 `.ai-proposal-card` 出现（上限 60s）。
  3. 断言只看结构不看向措辞：卡片 1 张、复选框未选、正文对应块 `data-proposal="pending"`、覆盖层 1 个标记、确认条 `已选 0/1`；勾选 → `已选 1/1`；应用所选 → `getMarkdown()` 等于"把卡片里的建议文本替换到原选区"的期望值；`Ctrl+Z` 一次回到原文。
  4. Provider 不可达（网络 / 额度）→ 打印 `SKIP R1 provider unreachable: <原因>` 而不是 FAIL——这是环境问题不是代码问题，但必须在输出里可见，不能静默算作通过。

### T6 文档

README「未发布」加一条；路线图条目 17 下补「17B 提案同源」实施记录（含"契约靠伪造 IPC 边界在 Web 回归里跑、桌面 e2e 仍无 Provider 覆盖"的如实说明）。

## 四、风险与取舍

- **`.env` 至今没有任何代码消费**（只有 `.env.example` 与 AGENTS.md 提到）。R1 是第一个读它的脚本，解析逻辑放在 `tests/desktop-e2e.cjs` 内部（`KEY=VALUE` 逐行、忽略注释），不为它新增依赖；Key 只进 `saveProvider` 调用，不进日志、不进断言消息。
- **伪造 `window.desktop` 可能触发 `app.js` 其它桌面分支**（文件、更新、命令订阅）。对策：契约用例收集 `pageerror`，发现一处就在 fake 里补一个显式空实现并在注释里写明——不在 `app.js` 里为测试加分支。
- 正文装饰按 `original.text` 回查定位，同一文本出现多次时只标第一处——与 `resolveProposalRange` 今天的回退口径一致；保存的偏移仍在 `ai.js`，`app.js` 只负责"标哪儿"，不负责"改哪儿"。
- 多选应用整体一次撤销，是刻意与"单条接受"不同的粒度；不合并成同一撤销栈条目之外的机制。
