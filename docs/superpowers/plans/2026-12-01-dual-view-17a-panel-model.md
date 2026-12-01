# 条目 17A：面板模型实施计划

日期：2026-12-01
设计：`docs/superpowers/specs/2026-12-01-dual-view-landing.md`（第四节）
分支：`feat/dual-view`（自 `origin/main` `f261634`）
范围：仅 `web/`。零 IPC 改动，`desktop/` 零改动。

## 一、目标与边界

把今天「AI 面板开/关 + `body.ai-open` 让位」这一套，换成 `body[data-agent] = hidden | right | left` 与 `body[data-dock] = docked | floating | drawer` 两个正交属性；用户选择存 `sessionStorage`。验收对应设计稿 V1–V4，机器门 V10。

**不做**：提案同源（17B）、任务 IPC（17C）、`left` 态下「文档收起为侧页再拉出」的按钮（17B 一起做，17A 的 `left` 只是镜像布局）、新的快捷键（桌面菜单加速键 `CommandOrControl+Shift+Space` 保持）、面板内部结构（tab 不动）。

## 二、现状（改动前必须知道的事实）

| 事实 | 位置 | 对计划的约束 |
| --- | --- | --- |
| 面板由 `createAIPanel()` 动态建在 `body` 下，`hidden` 初始为真 | `web/ai.js:121-127` | 不改 DOM 挂载点，只改属性与样式 |
| 开关 = `toggleAIPanel(force)`：`aiPanelOpen` / `panel.hidden` / `body.ai-open` 三件事 | `web/ai.js:286-297` | 三个写入点要收敛到一处 |
| 入口只有桌面菜单 `aiPanel` | `desktop/main.cjs:407` | Web 端今天没有任何入口；常驻入口是新增 |
| `body.ai-open{padding-right:340px}`，≤900 不留位 | `web/styles.css:176-177` | 今天 >900 其实已经是 docked，≤900 是 floating；只是没有命名 |
| 桌面 e2e 断言 `body.ai-open` 与「编辑区不被覆盖」 | `tests/desktop-e2e.cjs:366-369, 388` | 断言要改读 `data-agent`；窗口默认 1200 宽，**`DOCK_BREAKPOINTS.docked` 必须 ≤ 1200**，否则让位断言失效 |
| `inkleaf-back` 处理链按「侧栏 → 对话框 → 查找 → 沉浸」顺序 | `web/mobile.js:56-64` | 抽屉态要插进这条链最前面 |
| 严格沉浸态靠 `body.focus-mode.immersive` 隐藏元素，`data-agent` 不参与 | `web/app.js:1863-1877`, `styles.css:320-327` | 沉浸只做 CSS 隐藏，不改 `data-agent`；但 body padding 要一并清零 |
| `folder-panel-state.js` 是「独立小状态模块」的既有先例 | `web/folder-panel-state.js` | 状态模块照这个样子建，不往 `app.js` 里塞 |

## 三、任务拆解

### T1 状态模块 `web/agent-panel-state.js`（新建，≈50 行）

- `export const AGENT_PANEL = ['hidden', 'right', 'left']`；`export const DOCK_BREAKPOINTS = { docked: 1180, drawer: 900 }`（注释写明：初值，条目 20 校准；`docked` 不得高于桌面 e2e 窗宽 1200）。
- `getAgentPanel()` / `setAgentPanel(value)`：非法值抛错（不静默吞）；写 `body.dataset.agent`；非 `hidden` 时记入 `sessionStorage['inkstone.agentPanel']`，`hidden` 不覆盖记忆（再打开回到上次的位置）。
- `toggleAgentPanel()`：`hidden ↔ 上次非 hidden 值`，默认 `right`。
- `restoreAgentPanel()`：启动时读 `sessionStorage`，值不在白名单则 `hidden`。
- `syncAgentDock()`：用 `matchMedia` 监听两个阈值，把结果写 `body.dataset.dock`；阈值只在 JS 这一处定义，CSS 全部按属性选择器写，不写数值断点——否则阈值就有两份。

### T2 入口控件 `web/index.html`

- `.toolbar-end` 最前面加一个三段控件：`<div class="agent-switch" role="group" aria-label="Agent 面板">`，三个按钮 `data-agent-value="hidden|right|left"`，文案「仅文档 / 并排 / 仅 Agent」，`aria-pressed` 随状态。
- 位置放最前而不是最后：≤640 时 `.toolbar-end` 独占一行并右对齐，放最后会把 `?` 挤出可视区。

### T3 布局 `web/styles.css`

- 删除 `body.ai-open` 两条规则（176-177），改为：
  - `[data-agent="right"][data-dock="docked"]` → `padding-right: var(--agent-w)`
  - `[data-agent="left"][data-dock="docked"]` → `padding-left: var(--agent-w)`
  - `--agent-w: 340px`（沿用现宽，给条目 19/20 留一个改的位置）
- `.ai-panel` 基础规则保留；`[data-agent="left"] .ai-panel{left:0;right:auto;border-left:0;border-right:1px solid var(--line);box-shadow:8px 0 30px #0001}`
- `[data-dock="drawer"] .ai-panel{width:100%;max-width:none}`（覆盖全部宽度）
- `body.focus-mode.immersive .ai-panel{display:none!important}` 与 `body.focus-mode.immersive{padding-left:0!important;padding-right:0!important}`
- 沉浸态下的 `.toolbar` 在桌面是 `display:flex!important`（`styles.css:135`），所以三段控件在沉浸态仍可见可用——这和「入口常驻」一致，不另处理。
- 抽屉提示复用 `#toast`，不加新组件。

### T4 面板接线 `web/ai.js`

- `toggleAIPanel(force)` 改为薄包装：`force === undefined ? toggleAgentPanel() : setAgentPanel(force ? (记忆值 || 'right') : 'hidden')`；删除 `aiPanelOpen` 与 `body.ai-open` 写入；`panel.hidden` 由 `setAgentPanel` 的调用方统一设——具体是在 `ai.js` 里订阅状态模块？不：`ai.js` 导入 `agent-panel-state.js`，在 `createAIPanel()` 末尾调用 `syncPanelVisibility()`（读 `getAgentPanel()` 设 `hidden`），`toggleAIPanel` 调完状态函数后再调它一次。两处调用，一个函数，不再有三处写入。
- `showAIProposal()` 的 `toggleAIPanel(true)` 语义不变（打开到记忆位置）。
- Web 端（`!isAIAvailable()`）：面板 body 替换为 `.ai-unavailable` 空态「AI 助手仅在桌面版可用」，隐藏输入行与 tab；桌面端不变。`updateAIUI()` 的「尚未配置」提示只在不带 `.ai-unavailable` 时运行。

### T5 返回键 `web/mobile.js`

- `inkleaf-back` 处理链最前面插入：`data-agent !== 'hidden' && data-dock === 'drawer'` → 关面板并 `preventDefault`。紧凑视口（≤640 或 ≤960×480）必然 `< 900`，所以移动端一律走抽屉。

### T6 启动接线 `web/app.js`

- 在 `installMobileUI()` 之后、`initAI()` 之前调用 `restoreAgentPanel()` 与 `syncAgentDock()`（面板 DOM 还没建也没关系，属性先就位，`createAIPanel` 末尾会对齐可见性）。
- 三段控件事件：点击 → `setAgentPanel(value)` → `syncPanelVisibility()`（经 `ai.js` 导出）→ 更新三个 `aria-pressed`。
- 抽屉提示：`syncAgentDock` 从非 drawer 变为 drawer 且 `data-agent !== 'hidden'` 时，若 `sessionStorage['inkstone.drawerHint']` 未设，`toast('窗口较窄，Agent 已切换为抽屉')` 并设标志——每会话一次。

### T7 契约套件 `tests/web/dual_view_test.py`（V1–V4）

| 用例 | 断言 |
| --- | --- |
| V1 | 初始 `data-agent=hidden`；点「并排」→ `right`，「仅 Agent」→ `left`，`aria-pressed` 三处正确；面板 `hidden` 与之同步 |
| V2a | 视口 1440 / 1180 → `data-dock=docked`，`body` 有 `padding-right=340`，`.main` 右缘 ≤ 面板左缘；1100 / 900 → `floating`，`padding-right=0`；899 → `drawer`，面板宽 = 视口宽 |
| V2b | 899 下首次进入出 toast，刷新后同一会话内不再出；`sessionStorage` 标志存在 |
| V3a | `right` → 严格沉浸 → 面板不可见、`data-agent` 仍为 `right`、body padding 为 0；`Esc` → 面板回来 |
| V3b | `right` 下用 `load()` 切两篇文档，`data-agent` 不变 |
| V3c | `sessionStorage` 恢复：设 `left` 后 reload，启动即 `left` |
| V4 | Web 端面板含 `.ai-unavailable`，输入行 `hidden` |
| 收尾 | 三个断言里至少一条是几何断言（`boundingBox`），不只看类名——PR #61 的 F1 就是被「只看类名」漏掉的 |

同时：`.github/workflows/web.yml` 与 `AGENTS.md` 的套件列表加 `dual_view`；`tests/desktop-e2e.cjs:366/388` 改读 `dataset.agent`；`multi_doc_state_test.py:199/213` 读的是 `#ai-panel.hidden`，不受影响。

### T8 文档

- `README.md`「未发布」：一条「Agent 面板：仅文档 / 并排 / 仅 Agent 三态，入口在工具栏；窄窗口自动退为抽屉」。
- 路线图条目 17 实施记录追加「17A（日期，PR #n）」。
- 设计稿第九节后追加「17A 实施记录」一行的指针。

## 四、执行顺序与验证

```
T1 → T3 → T4 → T6 → T2 → T5 → T7 → T8
```

T1/T3 先行是因为后面每一步都要有地方落。每完成一个 T 跑 `npm run check`；T4 之后跑 `immersive_api`、`multi_doc_state`、`mobile` 三套（最容易被面板开关牵连的）；全部完成后跑：

| 门 | 命令 | 预期 |
| --- | --- | --- |
| 语法 | `npm run check` | 通过 |
| 单测 | `npm test` | 246 全绿（本段不新增单测：状态模块 50 行由 V1/V3c 契约覆盖） |
| 网页回归 | 18 套（原 17 + `dual_view`） | 零失败 |
| 桌面回归 | `npm run test:desktop`（隔离 `INKSTONE_USER_DATA`） | 42 全绿，含改写后的让位断言 |
| 对抗性复审 | 干净上下文代理，输入 diff + AGENTS.md + V1–V4 | 只产出 findings |

## 五、风险与已知取舍

- **`left` 态的语义缩水**：设计稿写「文档成为可按需拉出的侧页」，17A 只做镜像布局（文档变窄、在右），拉出/收起按钮留给 17B——那时面板里有东西可看，才有意义。
- **工具栏宽度**：`.toolbar-end` 多三个按钮，≤1100 已在压缩间距，≤640 独占一行。T2 完成后要截图 1440 / 1100 / 640 / 400 四档确认无裁切（条目 19 会系统处理，这里只确认不新增裁切）。
- **`DOCK_BREAKPOINTS.docked ≤ 1200`** 是硬约束：桌面 e2e 不改窗宽，调高就让位断言变假。
- **CSS 数值断点与 JS 阈值**：两者都必须只有一处定义。CSS 里现有的 1500/1100/850/640 是编辑器自己的断点，与 dock 无关，不动。
- **Android**：抽屉态在真机上的表现（返回键、键盘弹出时 `visualViewport`）不在网页回归覆盖范围，README「未覆盖」如实写。
