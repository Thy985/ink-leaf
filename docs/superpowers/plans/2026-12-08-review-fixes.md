# v0.15 交付前复审修复轮（review-fixes）

- 日期：2026-12-08
- 基线：集成分支 `feat/v0.15-complete` HEAD `d55f98d`
- 工作分支：`v015/review-fixes`（从 `d55f98d` 切出，未改集成分支 / main，未 push、未建远端分支、未 merge、未打 tag）
- worktree：`/home/user/Doubao/chats/38459110221969666/ink-leaf/.worktrees/review-fixes`
- 范围：两条干净上下文对抗性复审给出的 4 条「应修」（R1–R4）+ 4 条加固建议（S1–S4）。

---

## 0. 结论一览

| 编号 | 级别 | 结论 | 契约 / 单测 |
| --- | --- | --- | --- |
| R1 | 应修 | 已修 | `tests/web/gen_organize_test.py` G5 |
| R2 | 应修 | 已修（路线 1：抬到 32px） | `tests/web/kernel_visual_test.py` 窄视口点按目标扫描 |
| R3 | 应修 | 已修（CSS 隐藏 + JS 守卫双保险） | `tests/web/console_mode_test.py` R3 命中块 |
| R4 | 应修 | 已修 | `tests/scope.test.cjs` 文档守卫单测 + 三通道双侧一致性 |
| S1 | 加固 | 已处理（移除死参 history） | 既有双侧一致性用例随行更新 |
| S2 | 加固 | 已处理（生成 / 整理非法范围 + 非法文档双侧断言） | `tests/scope.test.cjs` 两条新双侧用例 |
| S3 | 加固 | 已处理（K1 点按目标补 `elementFromPoint` 命中测试） | `tests/web/kernel_visual_test.py` TARGETS |
| S4 | 加固 | 已处理（路线图功能 8 / 9 回填为已落地，附证据） | 文档回填 |

门禁数字对比见第 5 节；变异检查逐条结果见第 4 节。

---

## 1. 四条应修：修法、证据、实跑记录

### R1 · 「保存为新文档」取消对话框后仍把原文档写盘（红线区，写盘语义）

**复审 finding 原文要点**：原文档有未保存修改 → 生成 / 整理出草稿 → 审阅卡点「保存为新文档」→ 未保存检查对话框点取消。`web/ai.js` 的 `openDraftInNewDocument` 在 `perform('new')` 返回 `canceled` 时直接 `return`，没有把取消信号回传；调用方 `saveDraftAsNewDocument` 不检查返回值，紧接着调 `perform('save')`，把原缓冲区写回原路径。

**修法**：
- `openDraftInNewDocument` 返回明确布尔：`false` = 用户取消 / 流程中止，`true` = 草稿已载入新页。
- `saveDraftAsNewDocument` 收到 `false` 立即中止，不再调 `perform('save')`，原文档保持未写盘状态。

**证据（文件:行号）**：
- `web/ai.js:1452` `openDraftInNewDocument(draft)`：`canceled → return false`；正常载入后 `return true`。
- `web/ai.js:1466` `saveDraftAsNewDocument(draft)`：`const opened = await openDraftInNewDocument(draft); if (!opened) return;` 之后才调既有保存入口。
- 契约：`tests/web/gen_organize_test.py` G5（`:177` 起）；fake `perform` 支持按动作覆写应答并把应答记入调用记录（`tests/web/inktest.py` performReply 分支）。

**契约锁定的语义**：
- `new` 返回 `{ canceled: true }` 时，`perform` 调用记录里除引导期 `restore` 外只有 `new`，**不出现 `save` / `saveAs`**；
- 取消应答如实回传（`reply.canceled === true`）；
- 编辑器正文仍是原文档（`_ink_md(page) == DOC`）。

**实跑记录**：`python3 tests/web/gen_organize_test.py` → `ALL PASS 7`（G1–G5、O1–O2）。

### R2 · 窄档工具栏按钮只有 26–27px 宽，违反 ≥32×32 点按目标

**复审 finding 原文要点**：`@media(max-width:1100px)` 里残留的 `.toolbar button{min-width:26px}` 覆盖了 K1 抬到 32px 的基座；760 / 899 / 1024 三档下 13 个工具栏图标钮实测 26–27px 宽 × 32px 高；K1 的点按目标契约只在 1440 视口跑，窄档没有锁证。

**路线选择：路线 1（把 1100 档也抬到 32px）**，理由见下「实测依据」。未采用路线 2 的例外登记，因为抬 32px 后既有窄窗契约仍然全绿、没有裁切或横向滚动。

**修法**：
- `web/styles.css:26` 1100 档：`.toolbar button{min-width:26px,…}` → `min-width:32px`（padding 维持 `3px 5px`）。
- 点按目标测量从「只在 1440」扩到 760 / 899 / 1024：`tests/web/kernel_visual_test.py:166` `tap_target_sweep(browser, width)`；主流程 `:226` 依次扫三档。
- 顺带把命中测试补进 TARGETS（见 S3）。

**窄视口实测数据（最终态，32px）**：

| 视口 | 栏内格式命令 | 尺寸（宽×高） | 行数 | 工具栏 scrollW/clientW | 文档横向滚动 | 裁切 |
| --- | --- | --- | --- | --- | --- | --- |
| 1024 | 17 条全在栏内 | 32–40 × 32 | 1 | 818 / 818 | 无（docScrollW=1024） | 无 |
| 899 | 17 条全在栏内 | 32–40 × 32 | 1 | 899 / 899 | 无（docScrollW=899） | 无 |
| 760 | 6 条在栏内（undo/redo/bold/italic/list/task），11 条进「格式」菜单 | 栏内 32 × 32 | 1 | 760 / 760 | 无（docScrollW=760） | 无 |

- 760 档溢出的 11 条走既有 `fitToolbar` 一级折叠菜单（`format-toggle`）；菜单展开后条目实测 112 × 36，落在视口内。
- 既有窄窗契约复跑：`compact_toolbar_test.py` ALL PASS 12（含 C2：1024 全量命令在栏内、无折叠；C3：窄窗一级折叠）；`view_form_test.py` ALL PASS 11（含 N1：760 工具栏 ≤2 行、无裁切、无横向滚动）。
- 扫描计数（含工具栏末端 / 查找 / 源文 / 专注 / 更多等壳层可点目标）：1440 28 个、1024 28 个、899 26 个、760 16 个，全部 ≥32×32 且中心点命中自身。

**未改动的窄档**：`@media(max-width:640px)` 与 360–640 的 27px / 24px 规则属于移动端 / 触屏范围，由 `mobile_test.py`（13 例）与粗指针 44px 规则覆盖，不在本 finding 的 760 / 899 / 1024 桌面窄档范围内，保持原样。

### R3 · 收起态折叠钮左上角被拖拽 gutter 夺走命中

**复审 finding 原文要点**：侧页收起成 28px 窄条时，折叠钮（已抬到 32×32）左上角一块被 `doc-drawer-gutter` 抢走命中；`onDrawerPointerDown` 只判 drawer 不判 collapsed，随后 `setPointerCapture`，角落按压可能被当成拖拽开始。

**实测几何（修复前）**：折叠钮 box `[1408,197,32,32]`，gutter box `[1409,142,6,722]`、`z-index:4`；钮左列 4 个采样点（x=1412）`elementFromPoint` 返回 gutter，不在钮内。

**修法（双保险）**：
- CSS：收起态隐藏 gutter。`web/styles.css:268-269` 新增 `body[data-mode="console"] .doc-drawer[data-collapsed] .doc-drawer-gutter` 选择器，与既有抽屉态隐藏规则并列。收起态 28px 窄条本就没有并排空间可拖。
- JS：`web/ai.js:2292` `onDrawerPointerDown` 开头补 `if (docDrawer.collapsed) return;`，作为焦点 / 合成事件路径的兜底守卫。

**契约（真实命中测试，不只量 rect）**：`tests/web/console_mode_test.py:348` R3 块。
- 折叠钮 4×4 共 16 个采样点逐点 `document.elementFromPoint`，最上层必须是钮自身或其子节点；命中 gutter 或其他层即判红。
- 收起态向 gutter 派发 `PointerEvent('pointerdown')`，不得出现 `doc-drawer-resizing`（不启动拖拽）。

**实跑记录**：`python3 tests/web/console_mode_test.py` → `ALL PASS 14`（原 13 例 + R3）。修复后探针：gutter box `0×0`，16 点全部命中 `doc-drawer-collapse`。

### R4 · 主进程未对 `document` 入参做形状复核（纵深防御）

**复审 finding 原文要点**：`desktop/main.cjs` 三个新通道只做 `typeof document === 'object'` 判断，随后 `gatherScopeDocuments` 直接读 `document.text` / `document.filename`；preload 侧 `validAiDocument` 已校验类型、文件名 ≤200、正文 ≤10MB。contextIsolation 下 preload 是唯一入口，当前不可利用，但主进程缺一道守卫。

**修法**：
- `desktop/ai/scope.cjs:95` 新增 `validateAiDocument(value)`：`null/undefined → null`；其余必须是纯对象（拒绝数组）、`text` 与 `filename` 均为字符串、`text` 字节数 ≤ 10MB（`AI_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024`，与 preload `validAiDocument` 同口径）；文件名截到 200 字。形状不对直接抛错，不静默降级。
- `desktop/main.cjs` 三个通道统一替换原 `typeof document === 'object' && document ? document : null`：`ai:multidoc` `:594`、`ai:generate` `:623`、`ai:organize` `:652`，均传 `checkedDocument`。
- 既有校验口径未放宽：问题 / 范围 / 提示词 / 整理模式校验原样保留。

**契约**：
- 单测 `tests/scope.test.cjs:75`：null/undefined 放行 null；数字 / 字符串 / 数组 / text 非字符串 / filename 非字符串 / 缺字段 / text 为对象 / 超 10MB 全部拒绝；合法文件名截到 200。
- 双侧一致性 `tests/scope.test.cjs:216`：multidoc / generate / organize 三通道，10 组文档形状在 preload 与主进程两侧的放行 / 拒绝结论与错误文案一致。

**实跑记录**：`node --test tests/scope.test.cjs` → 11 tests / 11 pass / 0 fail。

---

## 2. S1–S4 处理结果

### S1 · `history` 死参 —— 选择「从签名去掉」

**现状**：`ai:multidoc` / `ai:generate` 签名存在 history，preload 有 `validAiHistory` 校验，但主进程从未传给 `askMultiDocument` / `generateDocument`（两者签名都没有 history）。

**选择：移除死参，而不是补守卫并真正传入。** 理由：
1. 两个后端入口都是单轮消息组（system + 上下文 + 用户消息），不消费历史轮次；补传 history 需要改 `askMultiDocument` / `generateDocument` 的消息组装与提示词，属于行为 / 特性变更，不是本轮复审修复该做的事。
2. 死参伪装成「已接线」会误导后续维护者以为多轮上下文已经贯通；去掉后语义明确。
3. 多轮上下文目前只走单文档问答通道 `ai:document`（仍带 history，未动）；文件夹范围的多轮问答若将来要做，应作为独立特性补 `sanitizeHistory` 接入与契约。

**改动**：
- `desktop/preload.cjs:328` `multidoc(question, scope, document)`、`:333` `generate(prompt, scope, document)`：去掉 history 形参与 `validAiHistory` 调用。
- `desktop/main.cjs:588` / `:618`：handler 签名去掉 history 形参。
- `web/ai.js:1353` / `:1495`：调用点不再传 `aiConversation`。
- `tests/scope.test.cjs` 既有双侧用例去掉尾部 `[]` 实参。

### S2 · 生成 / 整理通道非法范围双侧断言

**现状**：`tests/scope.test.cjs` 对 `ai:generate` / `ai:organize` 的 scope 校验只是间接锁定（只喂合法 scope，非法 scope 只在 multidoc 用例里测）。

**处理**：新增两条双侧断言。
- `tests/scope.test.cjs:190`「生成 / 整理通道——非法范围双侧拒绝」：空对象、`{document:'yes'}`、`{folders:'all'}`、`{folders:[1]}`、`{folders:['']}`、超长按条目、超量 folders（51 个）、多余字段；generate 与 organize 两侧结论与文案一致。
- `tests/scope.test.cjs:216`「三个通道——文档形状 preload 与主进程校验结论一致」：见 R4。

### S3 · K1 点按目标补 `elementFromPoint` 命中测试

**处理**：`tests/web/kernel_visual_test.py` TARGETS 探针（`:112`）对每个可见控件取中心点 `document.elementFromPoint`，记录 `hit`（命中自身或子节点）与 `hitBy`；1440 基线扫描与三档窄视口扫描都校验 `not missed`。只量 `getBoundingClientRect` 不再算够。

### S4 · 路线图功能 8 / 9 回填

**处理**：`docs/superpowers/plans/2026-11-10-ink-leaf-extension-roadmap.md`
- `:202` 状态句：功能 8 / 9 由「进行中 / 待回填」改为「已随 v0.15 合并落地」，列通道 / 草稿层 / 审阅卡 / 契约证据。
- 功能 8（`:219`）、功能 9（`:229`）小节补「状态：已实现」与落地改动、契约、边界。
- 完成度复核表新增 27（功能 8）、28（功能 9）两行，替换原「待回填」注记（`:618`）。

**证据链**：`tests/web/gen_organize_test.py`（G1–G4、O1–O2）、`web/drafts.js`、`desktop/main.cjs` 的 `ai:generate` / `ai:organize` 通道、`docs/superpowers/plans/2026-12-08-gen-organize.md`。

---

## 3. 硬约束自查

- 未放宽任何既有门禁 / 断言：既有 scope / prompt / mode / question 校验函数一行未改；K1 既有 32px 基座保留；窄窗既有契约全绿。
- 未改 `ACTIONS` 白名单、既有 `validXxx` 校验口径、持久化 schema、`agent-panel-state.js` 的 `DOCK_BREAKPOINTS` / `DOCK_MIN_MAIN`；`package.json` 版本号未动（diff 不含该文件）；preload 未 `require` 本地文件。
- AI 不绕过编辑器流水线写盘：草稿先进审阅卡；默认提案制；自动应用仍须逐条确认。
- 未 push、未建远端分支、未 merge main、未打 tag。

---

## 4. 变异检查（改坏 → 断言变红 → 还原 → 复跑绿）

| 编号 | 变异动作 | 预期 / 实测变红 | 还原后 |
| --- | --- | --- | --- |
| R1 | 去掉 `saveDraftAsNewDocument` 里的 `if (!opened) return;` 守卫 | G5 变红：`perform` 记录在 `new`（canceled）之后又发出 `save`，快照为原文档「# 原始文档…」；`actions == ['new']` 断言失败 | 复跑 gen_organize ALL PASS 7 |
| R2 | 1100 档 `min-width:32px` 退回 `26px` | kernel 窄视口扫描在 760 变红：11 个钮 26–27×32（H₁/H₂/B/I/S/☷/1./☑/❞/↗/—），`<32` 断言失败 | 复跑 kernel_visual ALL PASS 11 |
| R3-CSS | 去掉收起态 gutter 隐藏选择器 | R3 块变红：左列 4 个采样点（x=1412）命中 `doc-drawer-gutter`，`inside:false` | 复跑 console_mode ALL PASS 14 |
| R3-JS | 去掉 `if (docDrawer.collapsed) return;` 守卫 | R3 块变红：收起态派发 gutter pointerdown 后 `body` 出现 `doc-drawer-resizing`，「不应进入拖拽状态」断言失败 | 复跑 console_mode ALL PASS 14 |
| R4 | `validateAiDocument` 临时放宽为透传（不查类型 / 长度） | scope 两条变红：文档守卫单测（非法形状未抛错）+ 三通道文档双侧一致性（两侧结论分叉） | 复跑 scope 11/11 |
| S2 | 临时绕过 `folders` 的 `Array.isArray` 校验 | 双侧用例 9（生成 / 整理非法范围）变红：主进程放行字符串 folders 而 preload 拒绝，结论分叉；既有范围用例 2 / 7 连带变红 | 复跑 scope 11/11 |
| S3 | 命中测试缺口由 R3-CSS 变异覆盖：叠层夺走中心点时，只量 rect 会保持绿，`elementFromPoint` 断言变红 | 同 R3-CSS | 同 R3-CSS |

> 变异均为本地临时改动，已全部还原；`git diff` 中无 MUTATION 标记残留。

---

## 5. 门禁实跑数字（基线 vs 本轮，不得退步）

| 门禁 | 基线（`d55f98d` 集成分支 worktree 实跑） | 本轮（`v015/review-fixes`） | 结论 |
| --- | --- | --- | --- |
| `npm run check` | 通过 | 通过 | 不退步 |
| `npm test` | 309 例 / 308 通过 / 1 跳过 / 0 失败 | 312 例 / 311 通过 / 1 跳过 / 0 失败 | +3 条新单测，0 失败 |
| `npm run test:typing` | 7/7 | 7/7 | 不退步 |
| `npm run build:site` | 16 files + vendor/ | 16 files + vendor/ | 不退步 |
| `tests/web` | 33 套件：32 绿，`controls_test` 基线既有红 | 33 套件：32 绿，`controls_test` 同一既有红 | 无新增网页回归 |
| `xvfb-run -a npm run test:desktop` | 46 PASS + 3 预期 SKIP | 46 PASS + 3 预期 SKIP + 0 FAIL | 不退步 |

新增单测 3 条：文档守卫单测、生成 / 整理非法范围双侧、三通道文档形状双侧。

网页套件本轮实跑结果（除 `controls_test`）：smoke 15、advanced 17、v04 20、v05 18、v06 5、v07 3、v08 5、v09 5、issues_16_30 7、issue52 12、issue52_contract 11、inline_marker_stage1 14、inline_marker_decoration 16、inline_marker_map 11、immersive_api 7、multi_doc_state 11、dual_view 13、proposals 4、inline_suggestion 9、task_runtime 11、task_history 7、task_layer 4、ai_loop 10、gen_organize 7、kernel_visual 11、kernel_basics 6、view_form 11、compact_toolbar 12、toolbar_menu 10、panel_wiring 5、console_mode 14、mobile 13，全部通过。

**既有红（不属本轮回归，按要求未修）**：`tests/web/controls_test.py` 以与基线完全相同方式失败——`TimeoutError: 打开文件后文档未就绪：md='' toast='新的一页，开始落笔吧'`。

---

## 6. 未采纳 / 未完成项与理由

1. **R2 路线 2（显式例外登记 + 窄视口补测）未采用**：实测路线 1 不破坏既有窄窗契约（无裁切、无横向滚动、≤2 行），因此不需要把哪些按钮 / 视口登记为例外；窄视口测量仍按要求补齐。
2. **S1 未选「补 Array.isArray 守卫并真正传入 history」**：后端两个入口不消费历史，补传属特性变更；理由见 2.S1。文件夹范围多轮上下文留作后续独立特性。
3. **≤640px 移动端工具栏 27px / 24px 规则未抬到 32px**：不在 R2 桌面窄档范围，由 mobile_test 与粗指针 44px 规则覆盖；硬抬可能破坏既有移动布局。
4. **`controls_test` 既有红未修**：任务约束明确该失败为基线既有问题，本轮不触碰。
5. **未做**：推送、远端分支、main 合并、打 tag（按硬约束禁止）。

---

## 7. 产物与提交

- worktree 绝对路径：`/home/user/Doubao/chats/38459110221969666/ink-leaf/.worktrees/review-fixes`
- 分支：`v015/review-fixes`（基点 `d55f98d`）
- 提交列表：
  1. `0faff0d` `fix(review): v0.15 复审四条应修与加固（取消写盘/窄档点按/收起命中/文档守卫）` —— R1–R4、S1–S3 代码与测试。
  2. 第二个提交 `docs(review): 回填功能 8/9 落地状态并落复审修复报告`（接在 `0faff0d` 之后）—— S4 路线图回填 + 本报告。

**改动文件清单**：
- `web/ai.js`（R1 返回值 / 中止；R3 collapsed 守卫；S1 去掉 history 实参）
- `web/styles.css`（R2 1100 档 32px；R3 收起态 gutter 隐藏）
- `desktop/ai/scope.cjs`（R4 `validateAiDocument`）
- `desktop/main.cjs`（R4 三通道守卫；S1 去掉 history 形参）
- `desktop/preload.cjs`（S1 去掉 history 形参）
- `tests/scope.test.cjs`（R4 / S2 三条新用例；S1 实参清理）
- `tests/web/gen_organize_test.py`（R1 G5）
- `tests/web/kernel_visual_test.py`（R2 窄视口扫描；S3 命中测试）
- `tests/web/console_mode_test.py`（R3 真实命中 + 拖拽守卫）
- `tests/web/inktest.py`（fake perform 应答覆写与记录）
- `docs/superpowers/plans/2026-11-10-ink-leaf-extension-roadmap.md`（S4 回填）
- `docs/superpowers/plans/2026-12-08-review-fixes.md`（本报告）
