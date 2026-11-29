# 计划：行内标记移出文本流的集成与回归

日期：2026-11-29
状态：阶段 1 与阶段 2 均已实现（阶段 2 待复审）
关联设计：`docs/superpowers/specs/2026-11-29-inline-marker-kernel-contract.md`
前序：PR #55（块级标记移出文本流）、PR #53（已关闭，风险参考）

## 执行顺序（本计划分两个 PR）

> 设计已明确：阶段 1 与阶段 2 分 PR 提交。本计划覆盖两阶段的步骤，但**每阶段单独走完整验证闭环**。

## 阶段 1：映射与交互语义（不改渲染）

### 目标

引入 `blockInlineMap()` 与渲染期标记源区间，重写 `point()`/`domPoint()` 的映射与 Backspace/Delete 解包，**关掉 #53 的 B1/B2/M2/M3**，但行内标记仍以零宽 `.syntax` 留在 DOM 文本流。

### 步骤

1. **从 `origin/main` 切分支** `fix/inline-marker-offset-map`。
2. **契约测试先行**：新增 `tests/web/inline_marker_contract_test.py`，全部真实点击/按键：
   | 编号 | 场景 | 来源 | 预期（当前 main 基线） |
   |---|---|---|---|
   | I1 | `**加粗** https://…` URL 前退格 | 实测 B1 | **红**：不得吞掉闭合 `**` |
   | I2 | `## **粗体**` 连续隐藏标记边界 Delete | #53 B2 | 保持不删 `*`（已不复现，防退步） |
   | I3 | 点击 `.near` 展开的 `**` 后输入 | #53 M2 | **红**：应不写进标记 |
   | I4 | 从行首拖选 `**粗体**` 后输入 | #53 M3 | **红**：应不留半截标记 |
   | I5 | 选中含行内标记的一行，复制内容 | M4（实测新增） | **红**：应不含 `**` |
   | I6 | 嵌套 `[**粗**](url)` 退格/Delete | 已验证项 | 保持一次一层 |
   | I7 | `point()`/`domPoint()` 往返恒等（跨标记边界） | 本契约 I3 | 应恒等 |
3. **实现**：
   - `web/model.js`：`renderInline()` 附带标记源区间（可先放 `data-*` 或返回结构），`syntax()` 标记加 `data-inline-mark`。
   - `web/app.js`：`blockInlineMap()`、`point()`/`domPoint()` 改用映射；`inlineUnwrap()` 改为基于源区间，加 `nodeType` 守卫。
   - `skipHiddenMarker()` 改循环跳过所有连续隐藏片段（B2）。
   - `clampSelectionToVisibleEnd()` 同时处理选区起点（M3）。
   - `.near` 展开的标记加 `contenteditable=false`/点击吸附（M2）。
4. **验证闭环**：`npm run check && npm test`、12+ 个网页回归、`npm run test:desktop`、对抗性复审。
5. **PR**：单独提交，合并由维护者执行。

## 阶段 2：把行内标记改成装饰（改渲染）

### 目标

`renderInline()` 输出 I1 结构（`contenteditable=false` 的 `.syntax-mark`），删除 `.near`/`.reveal` 机制，让复制、拖选、点击自然正确。

### 步骤

1. 从阶段 1 合并后的 main 切分支 `feat/inline-mark-decoration`。
2. **契约测试先行**：改写 `web/model.test.js` 的 32 处 `class="syntax"` 断言（不删测试，只改语义）；新增 `tests/web/inline_marker_decoration_test.py`：
   - 复制一行不含 `**`
   - 点击标记区域光标吸附到可见边界
   - 拖选跨标记替换后整对标记一起变化
   - `issue52_contract_test.py` C10 同步改写为断言新契约
3. **实现**：`renderInline()` I1 化；`readBlock()` 不再读标记文本；删除 `.near`/`updateActive` 的 reveal 逻辑；`withMarkers()` 删除或改名。
4. **验证闭环 + 对抗性复审 + 维护者合并**。

## 通用步骤（每阶段都必须）

- 机器门：`npm run check && npm test` 全绿。
- 网页回归全量；桌面 e2e Windows 真机全绿。
- 对抗性复审：干净上下文代理，输入 diff + `AGENTS.md` + 验证矩阵。
- 人工检查：红线区、协议 fixture diff、意图与范围、真机行为抽查。
- 合并权：只有维护者 merge；代理不代提交、代推送、代合并。

## 回滚

- 阶段 1 出问题：revert 阶段 1 合并提交；`model.js` 渲染产物未改，黑盒测试可快速验证。
- 阶段 2 出问题：revert 阶段 2 合并提交；阶段 1 的映射逻辑保留。

## 风险与顺序理由

| 风险 | 对策 |
|---|---|
| 一次改完改动面过大 | 强制拆两阶段 |
| 阶段 1 测试口径不变，容易「假绿」 | I1–I7 全部走真实命中，不靠 `setBaseAndExtent` |
| 阶段 2 `model.test.js` 断言大改 | 集中改写，不删断言；按源区间逐项核对 |


## 阶段 2 执行记录（2026-11-29）

- 分支：`feat/inline-mark-decoration`（从合并后的 main 切出）
- 实现：`renderInline()` I1 化（装饰壳 + `data-at/data-end` 源区间 + 递归 base 传参）；
  `readBlock` 计入壳文本；`point()`/`domPoint()` 改可见/源双坐标；`extendToMarkPairs()`
  实现 I5 整对扩展；`beforeinput` 壳守卫接管壳内光标的输入/删除；删除 `.near`/`.reveal`
- 测试：新增 `tests/web/inline_marker_decoration_test.py`（D1–D8）；`model.test.js`
  断言集中改写；`v05`/`issue52`/`issue52_contract` C10/`inline_marker_stage1` 同步到新契约
- 机器门：`npm run check`、`npm test` 246、15 个网页回归全绿
- 桌面 e2e：本机 Playwright Electron 启动器失败（环境问题，未改动仓库同样失败），待 CI 验证
- 下一步：对抗性复审 → 维护者合并

