# 双形态 · 阶段 1 切片 1：任务控制台只读视图（最小可用）

日期：2026-12-06
状态：待维护者拍板后实施
上游：`docs/superpowers/specs/2026-12-05-two-modes-ide-console.md`（设计稿）、`docs/design/2026-12-05-two-modes-frontend-design.html`（线框与组件树）
范围：只做「任务为主界面」的只读视图。不改任务语义、不改 `tasks.json` schema、不落盘新文件、不新增桥接动作。

## 一、为什么切片 1 这样切

设计稿的阶段 1 包含四件事：分组列表、详情、可伸缩文档侧页、点成果定位。本切片只做**能验证「双形态有没有人用」的最小集合**，其余按价值密度推后：

| 做（本切片） | 推后（后续切片） |
| --- | --- |
| 形态壳 `body[data-mode]` + 显式入口 + 记忆 | 列表按 `folderPath` 分组、组头折叠、状态筛选 chips |
| 任务列表（平铺，复用既有字段） | 可伸缩文档侧页（240–560px / 双击收起 / 宽度记忆） |
| 任务详情：目标、范围、步骤轨迹、结论 | 运行中任务在控制台内**发起**（仍回 IDE 面板） |
| 点成果定位（受限于下方第三节） | 「交给 Agent 处理」升级入口 |
| 非桌面端空态壳 | 阶段 0 上下文服务增强（另做评估） |

## 二、现状事实（实施前已核实，带证据）

| 事实 | 位置 | 对本切片的意义 |
| --- | --- | --- |
| 任务持久化字段齐备：`id/title/goal/status/createdAt/finishedAt/scope/documentPath/folderPath/steps/summary/proposalCount` | `desktop/ai/task-store.cjs:80-93` | 列表与详情有真实数据源，不需要新 schema |
| 渲染层通道齐备：`taskList / taskRename / taskDelete / onTaskChanged / onTaskEvent` | `desktop/preload.cjs:283-306` | **不新增桥接动作**，不触红线区 |
| 任务历史已有搜索 / 详情折叠 / 行内重命名 / 二次确认删除 | `web/ai.js:1036-1198` | 交互逻辑可复用，控制台只是换一级视图 |
| 提案仓库是内存态、按 `docKey` 分桶、切文档整桶清空 | `web/proposals.js:13-14`、`web/ai.js:45-52` | **成果不可持久化**——决定第三节口径 |
| `focusProposal(id)` 已导出并被 app.js 引用 | `web/ai.js:616`、`web/app.js:7` | 「点成果定位」有现成能力 |
| 任务提案以 `source: 'task'` 进仓库，且 `onlyInDocument` 过滤掉定位不到原文的条目 | `web/ai.js:1248`、`1282-1291` | 成果条目与正文标记同源 |
| ai.js 通过 `window.inkstone*` 钩子取 app.js 能力 | `web/ai.js:1452-1454`、`web/app.js:2853-2863` | 跨模块协作沿用既有约定 |
| `folderOpen` 强制「文件必须位于已导入文件夹内」并 `noFollow` | `desktop/main.cjs:338-343` | 打开任务文档走它，不走裸 `open` |
| 面板布局全部由 `body[data-agent]` / `body[data-dock]` 决定 | `web/styles.css:181-197` | 形态壳必须与之正交，不得覆盖 |
| 测试只伪造 `window.desktop.ai` 一个边界 | `tests/web/inktest.py:67-94` | 新用例沿用；若需 `perform` 必须在 fake 里补显式空实现并写明原因 |

## 三、关键设计决定

### 3.1 形态壳

- 新增 `body[data-mode="console"]`；**缺省（无属性）即 ide**，不写 `data-mode="ide"`。理由：既有 CSS 与 4 组契约用例都在无属性下跑，默认值不落属性可保证零回归面。
- 与 `data-agent`、`data-dock` 三者互不覆盖：JS 只写 `data-mode`，不改另两个值；CSS 只在 `body[data-mode="console"]` 下新增规则，不重写既有停靠规则。
- 记忆：`sessionStorage`（与设计稿一致），键名带版本前缀；读取失败回落 ide。
- 入口：工具栏常驻分段控件（设计稿建议）。非桌面端隐藏该控件——控制台在 Web / Android 是空态壳，不给一个点进去只能看空态的入口。

### 3.2 控制台形态下的布局

- `.main` 内新增 `#console-shell`（`.console-rail` 列表 + `.console-detail` 详情两栏），`data-mode="console"` 时显示并占满主区。
- `#paper-scroll` 与 `#proposal-layer` 在 console 形态下隐藏（CSS `display:none`）。**不新建编辑器实例**，不移动 `#paper-scroll` 节点——侧页（复用同一编辑器）留给后续切片。
- 侧栏（文件栏）在 console 形态下隐藏。副作用是 `sidebarWidth()` 读到 0，停靠判定会重算（更容易 docked）。这属于期望行为，列入验收。
- AI 面板行为**本切片不动**：仍按 `data-agent` / `data-dock` 工作。console 形态下它是「输入区」，但发起任务仍需回 IDE 形态（见 3.4）。
- 严格沉浸优先级高于形态：沉浸时控制台一并隐藏，`data-mode` 不变，`Esc` 后按原形态恢复。

### 3.3 成果口径（本切片最重要的一条）

任务记录只有 `summary` 与 `proposalCount`，**提案本身不持久化**。因此详情页的「成果」区必须分三种情况如实呈现：

| 情况 | 呈现 |
| --- | --- |
| 当前文档桶里有 `source === 'task'` 的提案 | 列出条目（标签 / 原文 → 建议），点击 = 切回 ide + `focusProposal(id)` |
| `proposalCount > 0` 但桶里没有对应提案 | 显示「N 条建议已随文档关闭清除，重新运行任务可再生成」——**不提供定位按钮，不假装可定位** |
| `proposalCount === 0` | 显示「没有可定位到文档的修改建议」 |

失败要如实报错、不假称成功（AGENTS.md 代码风格条）。

### 3.4 定位与任务发起的边界

- 「打开任务文档」只在 `folderPath` 存在时提供，走 `folderOpen`（`resolveSafeInFolder` 限制在已导入文件夹内）。**只有 `documentPath` 没有 `folderPath` 的任务不提供一键打开**，只显示路径文本——避免渲染层把任意路径交给主进程打开。
- 若 `documentPath` 等于当前文档路径，定位不换文档，直接切回 ide + `focusProposal`。
- 发起任务、中断任务本切片仍在 IDE 形态的 AI 面板。控制台顶部的「+ 新建任务」先做成「切回 IDE 并打开任务 tab」，不接 `taskStart`——控制台发起任务涉及 scope 与当前文档的耦合，留给后续切片。

### 3.5 运行中任务

console 详情对 `running` 任务订阅同一 `onTaskEvent` 事件源（同一回调，taskId + `aiContextVersion` 双重校验不变），在详情里追加 / 更新步骤行。

降级路径（若实现成本超预期）：详情只显示已落盘的 `steps` 与「进行中 · N 步」计数，不做实时轨迹。**不允许**两种都不做——那样控制台对运行中任务没有价值。

## 四、实施步骤

| 步 | 内容 | 触及文件 |
| --- | --- | --- |
| S1 | 形态壳：读写 `data-mode`、`sessionStorage` 记忆、工具栏分段控件、非桌面端隐藏 | `web/agent-panel-state.js`（形态与停靠同属面板状态域）、`web/index.html`、`web/styles.css` |
| S2 | 控制台骨架与列表：复用 `aiTaskHistory` 数据源与 `taskHistoryItem` 的字段口径，平铺渲染 | `web/ai.js`、`web/styles.css` |
| S3 | 详情：目标 / 范围 / 步骤轨迹 / 结论 + 成果三分支（3.3） | `web/ai.js` |
| S4 | 运行中实时轨迹（3.5，含降级路径） | `web/ai.js` |
| S5 | 定位：切回 ide + `folderOpen` / `focusProposal`；暴露 `window.inkstone*` 钩子（沿用既有命名约定） | `web/ai.js`、`web/app.js` |
| S6 | 文档：路线图条目、README 未发布段、AGENTS.md 补一句（若拍板） | `docs/…`、`README.md`、`AGENTS.md` |

## 五、验收与门禁

新增 `tests/web/console_mode_test.py`（沿用 `inktest.install_fake_ai`，只伪造 `window.desktop.ai`）：

| 编号 | 断言 |
| --- | --- |
| C1 | 默认无 `data-mode`；点控件 → `console`；再点 → 回到无属性；刷新后按 `sessionStorage` 保持 |
| C2 | console 形态：`#console-shell` 可见、`#paper-scroll` 隐藏；列表渲染 fake 任务的标题 / 状态 / 步数 / 建议数 / 归属 |
| C3 | 详情渲染 goal、scope、steps（工具名 / 目标 / 条数 / 耗时 / 结果）、summary；无 steps 时显示「没有记录的步骤」 |
| C4 | 运行中任务：fake `emit` 推 `step-start` / `step-end` / `done` → 详情轨迹更新，终态后与 `taskList` 一致 |
| C5 | 成果可定位：桶内有 `source==='task'` 提案 → 点条目 → `data-mode` 回到 ide 且 `focusProposal` 命中正文标记 |
| C6 | 成果不可定位：`proposalCount>0` 但桶内无提案 → 出现如实提示且**无**定位按钮；无 `folderPath` 的任务无打开按钮 |
| C7 | 非桌面端：无 `taskList` → 控制台显示空态壳，`pageErrors` 为空 |
| C8 | 回归：console → ide 切换后面板几何与切换前一致；`dual_view`（V2c/V2d/V2e/V6）、`task_history`（H1–H7）、`task_runtime`（R1–R3）、`proposals` 全绿 |

机器门：`npm run check && npm test`；`tests/web` 全量（触及 `web/` 共享层）；`npm run test:desktop` 跑一次（本切片不改 `desktop/`，但 `app.js` 改动影响桌面启动路径）。

**不做对抗性复审**：本切片不触红线区（不新增桥接动作、不改持久化 schema、不改 AI 边界、不改停靠判定常量）。按 2026-12-06 的流程调整，只跑机器门 + 维护者抽查。

## 六、待维护者拍板（4 项，均有建议）

1. **入口位置**：工具栏常驻分段控件（建议照设计稿）。
2. **AGENTS.md 是否补一句**：在非目标段明确「形态切换不属于完整 Agent 平台」（建议补，随 S6 一起改，纯文档）。
3. **无 `folderPath` 的任务**：切片 1 不提供一键打开，只显示路径（建议采纳，安全口径更紧）。
4. **console 形态下侧栏隐藏**：建议隐藏（设计稿控制台是三栏，无文件栏）；若你希望保留文件栏，改一条 CSS 即可，但停靠判定会不同。

## 七、风险与回滚

| 风险 | 处置 |
| --- | --- |
| 隐藏 `#paper-scroll` 触发 `floatTop()` 回落 74、ResizeObserver 行为变化 | C8 覆盖切换前后几何；回落分支已有契约 |
| 控制台与面板共用事件源导致重复渲染 | 同一回调内按 taskId 分流，不新增监听 |
| 成果口径被误读为「成果丢了」 | 3.3 的如实提示 + 路线图写明提案不持久化属已知边界（阶段 3 才拍板） |
| 分支策略 | PR #75 未合并，当前工作区在其分支上。本切片必须另起分支，**不混入 #75** |

回滚：删除 `data-mode` 写入与 console CSS 即可，无数据迁移、无 schema 变更。
