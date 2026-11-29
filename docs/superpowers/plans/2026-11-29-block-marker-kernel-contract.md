# 计划：块级标记移出文本流的集成与回归

日期：2026-11-29
状态：待维护者批准后执行
关联设计：`docs/superpowers/specs/2026-11-29-block-marker-kernel-contract.md`
关联 PR：#54（基线）、#53（风险清单来源）

## 目标

把「块级标记移出文本流」从 PR #54 的实验实现，收敛为可合并、可回归、契约明确的内核变更。**本计划不实现行内标记移出**，只确保块级标记这条线干净落地，并把行内标记的已知缺陷如实登记。

## 执行顺序（用户已确认）

1. 设计记录（ADR）— 本文档与设计文档
2. 契约测试先行 — 在 #54 基线上补「真实命中」回归
3. 以 #54 为基线集成 — 不直接合并 #53
4. 完整验证闭环
5. 对抗性复审
6. 维护者人工检查与合并

## 步骤

### Step 1 · ADR（已完成）

产出：`2026-11-29-block-marker-kernel-contract.md`。定义三层真相模型、块级/行内/富块/空块边界。

### Step 2 · 契约测试先行（不改实现）

在 #54 分支上新增 `tests/web/issue52_contract_test.py`，只补用例、不改 `web/`：

| 编号 | 场景 | 断言 |
|---|---|---|
| C1 | 点击块内任意位置 | `.block-mark` 始终 `display:none`，`.block-content` 文本不含标记 |
| C2 | 块首 Backspace（标题/列表/任务/引用/Setext） | 一次降级为正文，`Ctrl+Z` 逐字恢复 |
| C3 | 块首 Enter（标题末尾） | 标题保留，新起段落，无多余空行 |
| C4 | 编辑旁块 | 任务项 `- [ ] ` 前缀不丢失，勾选仍生效 |
| C5 | 富块标题源码光标 | 偏移不被装饰前缀偏移，输入落在正确位置 |
| C6 | 复制一行 | 剪贴板不含 `## ` / `- ` |
| C7 | 全选替换 | 整篇被替换，无残留标记 |
| C8 | 空块（`## ` 刚敲完） | 光标可落、输入进正文、不插到标记前 |
| C9 | `point()`/`domPoint()` 往返 | 对每个块，模型偏移→DOM→模型偏移恒等 |

**关键要求**：所有用例走真实点击/真实按键/真实 `#file-input`，禁止 `setBaseAndExtent` 直接摆模型偏移（#53 复审 m3 的教训）。

### Step 3 · 集成（以 #54 为基线）

- 从 `origin/main` 切 `feat/block-marker-kernel`。
- cherry-pick #54 的实现提交（`0eb3dbd`），保留其 `web/app.js`、`web/styles.css`、`tests/`。
- **不** cherry-pick #53 的实现；只把 #53 复审的 m3（测试口径）与 m4（PR 范围）教训吸收进测试。
- 处理 #54 分支夹带的 4 篇无关设计稿（#53 复审 m4 同类问题）：本 PR 只保留 `web/`、`tests/`、路线图条目与必要文档；设计稿已由 `origin/main` 单独承载的不再重复。

### Step 4 · 完整验证闭环

| 项目 | 命令 | 通过标准 |
|---|---|---|
| 语法 | `npm run check` | 通过 |
| 单测 | `npm test` | 全绿 |
| 网页回归 | `tests/web/*.py` 全量（含新 `issue52_contract_test.py`） | 全绿 |
| 桌面回归 | `npm run test:desktop` | 全绿（Windows 真机） |
| 打包 | `npm run build:linux:test` 或 CI | 通过 |

其余红灯（本次已观察到的 `Workers Builds: ink-leaf` external check）必须在 PR 上解释或修复，不得带着未知红灯交给维护者。

### Step 5 · 对抗性复审

干净上下文代理，输入仅：diff、`AGENTS.md`、本验证矩阵。只产出 findings，不改代码。重点：
- `point()`/`domPoint()`/`withMarkers()`/`blockLength()` 的偏移契约是否有遗漏组合。
- 任务项（无 `.block-content`）的特殊路径。
- IME 组合、拖选、Ctrl+A、源码视图切换后的往返无损。

### Step 6 · 人工检查与合并

维护者只看四处：红线区、协议 fixture diff、意图与范围、真机行为。代理不执行 merge。

## 行内标记：独立条目（本轮不做）

新增路线图条目：**编辑器行内标记移出文本流**。范围：

- `renderInline` 的行内标记改为 `contenteditable=false` 的 `.syntax-mark` 装饰。
- `readBlock()` 不再包含行内标记；`withMarkers()` 负责按 source 重组。
- `point()`/`domPoint()` 对行内装饰统一钳位。
- 复用本 ADR 的 D1–D5 契约。

依赖：本 PR 合并后启动；必须先有单独设计稿与回归矩阵。

## 回滚方案

- 集成分支独立于 #54，未合并前可整体丢弃。
- 若合并后出现内核级回归，revert 合并提交即可；`web/model.js` 未改，模型层不受影响。

## 风险

| 风险 | 影响 | 对策 |
|---|---|---|
| 偏移映射遗漏组合 | 静默改坏文档 | Step 2 的 C9 往返恒等 + 真实命中用例 |
| 任务项无 `.block-content` | 前缀丢失 | 专门用例 C4 + `TASK_PREFIX_RE` 回退 |
| 与 #53 分支冲突 | 集成困难 | 不直接合并；以 #54 为基线重建 |
| 夹带无关改动 | 复审被摊薄 | 只保留 `web/`、`tests/`、必要文档 |
