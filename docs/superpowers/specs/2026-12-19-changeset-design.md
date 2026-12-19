# D2 变更集设计稿：AI 直改 + 本地持久化变更集 + diff 审阅 + 一键回退

- 日期：2026-12-19
- 状态：**设计提案（未实现）**。持久化位置与 schema 属「持久化 schema」红线，须经维护者拍板后再进入 WP5 实施（基线 `2026-12-19-ai-review-redecision.md` D2 第 7 条、第 107 行）。
- 上游决策：`docs/superpowers/specs/2026-12-19-ai-review-redecision.md` D2（第 45–53 行）；执行计划 `docs/superpowers/plans/2026-12-19-review-redecision-execution-plan.md` WP2（第 14、17、34 行）。
- 范围声明：本文只给实现设计与红线提案，**不写任何实现代码**；文件面仅限 `docs/superpowers/specs/**`、`docs/superpowers/plans/**`，不改 `web/`、`desktop/`、`tests/`、`package.json` 等运行期文件。

## 一、这份设计要解决什么

基线 D2 把 AI 修改模型从「默认提案制、逐条确认」改为「默认直改 + diff 可审阅 + 可一键回退」，同时保留三条硬边界：

1. AI 仍必须走既有编辑器流水线，**写盘只经保存入口**，不得绕过流水线直接写磁盘；
2. 变更集本地持久化，**不写进 Markdown 正文、不上传云端**；
3. 回退以变更集为准，**不依赖编辑器 undo 栈**；undo 栈继续负责逐键撤销，两者互不替代。

本文回答：变更集存到哪、schema 长什么样、体积怎么控、外部磁盘改动冲突怎么处理、与 undo 栈是什么关系、回退语义如何定义、「先确认再应用」可选模式怎么降级保留、diff 怎么呈现，以及与 D4 单一入口的边界。

## 二、现状事实（设计落点的证据）

| 事实 | 位置 |
| --- | --- |
| 写入正文的唯一流水线：`planEdits` → `proposals.applyEditsToText` → `window.inkstoneReplaceRanges`（内部 `replaceRanges` → `applyEditsToText` → `apply`，多条合成一次 `apply`、一个撤销项） | `web/proposals.js:147`、`web/proposals.js:105`、`web/app.js:921-928`、`web/app.js:3127` |
| 提案仓库（活态）是纯内存 `Map`，按 `docKey` 分桶；离开文档整桶清空；**提案本身不持久化** | `web/proposals.js:22-29`；`web/ai.js:2507-2508`（注释「提案不持久化」） |
| 权限模式枚举：`APPLY_MODES = ['manual', 'auto']`，默认 `manual`；`auto` 只能由用户显式开启，偏好存 `localStorage`（键 `inkstone.applyMode`），不写 `session.json`、不新增桥接 | `web/proposals.js:14-19`；`web/ai.js:27-41` |
| 既有 auto 路径：审阅提案入库后立即经同一流水线写入；任一条定位失败则整体不动；写入成功后卡状态置位失败不回滚文本（如实区分改动生效与状态残留） | `web/ai.js:1249-1255`、`web/ai.js:1258-1290` |
| 文档标识：`docKey = desktopPath || filename || '(untitled)'`；未命名文档没有路径 | `web/app.js:57` |
| 编辑器 undo 栈：每文档上限 100 步全文本快照；切文档 / 新建 / 打开 / 关闭时清空；会话内有效，刷新后为空 | `web/app.js:868-878`；`web/app.js:1789`、`web/app.js:1808`、`web/app.js:1893`、`web/app.js:2581`、`web/app.js:2855` |
| 任务持久化先例：独立文件 `<userDataDir>/tasks.json`，`{version:1,tasks:[]}`，`0o600`，tmp + rename 走 `enqueueRecovery` 串行队列；坏记录整条丢弃；解析失败备份 `.corrupt-<ts>` 后空列表继续；IO 失败进只读降级、拒绝写入 | `desktop/main.cjs:137-163`；`desktop/ai/task-store.cjs:64-94`、`desktop/ai/task-store.cjs:120-123`、`desktop/ai/task-store.cjs:150-151`、`desktop/ai/task-store.cjs:182-186` |
| 用户数据目录：`process.env.INKSTONE_USER_DATA || app.getPath('userData')`；`session.json`、`tasks.json`、`recovery.json`、`ai-provider.json` 并列不混存 | `desktop/main.cjs:67`；`desktop/main.cjs:134`；`desktop/main.cjs:137`；`desktop/main.cjs:68`；`desktop/ai.cjs:21` |
| 凭据边界：API Key 存 `ai-provider.json`（`0o600`），不得写入 `session.json` 或任何 Markdown | `desktop/ai.cjs:21`、`desktop/ai.cjs:39-45`；基线第 103 行 |
| 磁盘改动冲突既有口径：保存前取当前 fingerprint，与打开时记录的 fingerprint 比对；不一致先弹冲突对话框（覆盖 / 另存为 / 取消），不静默覆盖；写盘先临时文件再替换，替换失败保留原文件 | `desktop/main.cjs:294-300`；`desktop/files.cjs:93-111` |
| fingerprint 形状：`{size, mtimeMs, hash(sha256)}`；`sameFingerprint` 要求 size 与 hash 都一致；超尺寸文件 hash 为空并标 `oversized` | `desktop/files.cjs:65-92` |
| 任务记录现有字段：`id/title/goal/status/createdAt/finishedAt/scope/documentPath/folderPath/steps/summary/proposalCount`；不存文档正文 | `desktop/ai/task-store.cjs:80-93` |
| 既有 AI 桥接通道（选区 / 文档问答 / 多文档 / 生成 / 整理 / 审阅 / 分析 / 任务 / 工作区 / 链接）；新增原生能力须 `ACTIONS` 白名单 + `validXxx` 入参校验 + 主进程 `isTrusted` 三处齐全，preload 与主进程两份校验口径由一致性用例锁定 | `desktop/preload.cjs:4`；`desktop/preload.cjs:357-413`；`desktop/preload.cjs:205-207`；`desktop/main.cjs:1018-1040` |

## 三、术语与分工

- **变更集（Changeset）**：一批 AI 修改落入文档后留下的一条持久化记录，含修改前 / 后片段、时间、来源、指令摘要、作用范围。它是「已落入文档的批次」的历史回执。
- **提案仓库（现有 `proposals.js`）**：管「待审阅 / 已选中」的活态；切换文档即清空。变更集是新增的持久化历史层，**不替代提案仓库**，两者分工：
  - 提案仓库：当前会话内、还在等待用户逐条采纳的修改；
  - 变更集：已经进入文档的批次，跨刷新 / 重开可查看、可回退。
- **回退（Revert）**：把一条或一批变更集记录的修改从当前文档中撤销；回退走编辑器流水线，不直接写磁盘。

## 四、持久化方案（红线提案，待拍板）

### 4.1 存储位置

- **提案文件**：`<userDataDir>/changesets.json`，与 `session.json`、`tasks.json`、`recovery.json`、`ai-provider.json` 并列（`desktop/main.cjs:67`、`desktop/main.cjs:134`、`desktop/main.cjs:137`）。
- **理由**：
  1. 变更集是 AI 产物元数据 + 前后片段，不是文档正文，也不是凭据；与 `ai-provider.json` 混存违反凭据边界（基线第 103 行）；与 `session.json` 混存违反既有「独立文件、互不混存」口径（`desktop/ai/task-store.cjs:2` 注释；`desktop/main.cjs:135-137`）。
  2. 沿用任务持久化的既有写入语义：`0o600`、tmp + rename、`enqueueRecovery` 串行队列、先落盘再改内存、写失败回滚内存（`desktop/main.cjs:154-163`；`desktop/ai/task-store.cjs:181-186`），不新造第二种写盘方式。
  3. Web / Android 端没有 AI 能力（基线第 63 行；`web/app.js:3085-3088`），本文件只在桌面端存在；渲染层不直接读写该文件，经主进程 store 与既有 / 新增桥接通道访问。
- **明确不做**：不把变更片段写进任何 Markdown 文档正文；不上传云端；不写入 `session.json`；不携带 API Key 或 Provider 配置。

### 4.2 Schema（字段逐项定义）

顶层形状对齐 `tasks.json`：`{ "version": 1, "changesets": [] }`（先例 `desktop/ai/task-store.cjs:128`）。

单条变更集记录提案字段如下（**均为提案，未实现**）：

| 字段 | 类型 | 定义与校验口径 |
| --- | --- | --- |
| `id` | string | 变更集标识，提案模式 `c_[a-z0-9]{6,40}`（对齐任务 id 模式 `desktop/ai/task-runtime.cjs:7`）；非空、全局唯一，重复 id 视为非法整条丢弃 |
| `version` | number | schema 版本，当前 `1`；预留后续迁移 |
| `doc.docKey` | string | 文档标识，取现有 `docKey`（`web/app.js:57`）；未命名文档为 `'(untitled)'` |
| `doc.documentPath` | string \| null | 文档绝对路径；校验口径对齐 `safeDocumentPath`：必须绝对路径且扩展名为 `.md/.markdown/.txt`（`desktop/ai/task-store.cjs:37-41`；`desktop/files.cjs:9`）；未命名文档为 `null` |
| `doc.filename` | string | 文档名（纯展示 + 悬挂判定辅助），截断到 200 字以内 |
| `source` | enum | 来源通道：`selection`（选区）/ `review`（审阅）/ `task`（任务）；枚举对齐提案仓库 `source` 口径（`web/proposals.js:42`） |
| `mode` | enum | 产生路径：`direct`（默认直改）/ `confirmed`（可选逐条确认模式）；记录这批修改是经哪条流程进入文档的 |
| `instruction` | string | 用户指令摘要；截断到 4000 字（对齐 `TASK_SUMMARY_MAX`，`desktop/ai/task-store.cjs:14`）；可为空串 |
| `scope` | object | 作用范围，复用任务 scope 形状 `{document: boolean, folders: boolean}`，校验口径对齐 `validTaskScope`（`desktop/ai/task-runtime.cjs:34-45`）；首版直改范围恒为当前文档 |
| `entries[]` | array | 本批次的修改条目；上限 50 条（对齐 `TASK_MAX_ITEMS`，`desktop/ai/task-runtime.cjs:11`）；单条不合规只丢该条，不连带整条记录 |
| `entries[].start` | integer | 应用时原文在全文中的偏移起点；非负整数，越界条目判非法 |
| `entries[].end` | integer | 应用时原文偏移终点；`end >= start`、`end <= 原文长度` |
| `entries[].blockIds` | string[] | 命中块 id 列表（对齐 `blocksIn` 口径，`web/proposals.js:136-143`）；可选，用于漂移后辅助定位 |
| `entries[].original` | string | 修改前片段（回退还原依据）；必填字符串；单条长度上限提案 4000 字，超长标 `truncated: true` 并按唯一片段定位（见 4.3） |
| `entries[].suggested` | string | 修改后片段；必填字符串；长度上限同 `original` |
| `entries[].label` | string | 条目短标签（如「改写」「精简」）；可选，截断到 100 字 |
| `entries[].truncated` | boolean | `original` / `suggested` 是否被长度上限截断；默认 `false` |
| `fingerprint` | object \| null | 应用时文档指纹 `{size, mtimeMs, hash}`，形状对齐 `desktop/files.cjs:65-67`；超尺寸文件 hash 为空并标 `oversized`（`desktop/files.cjs:74`、`desktop/files.cjs:84`）；取不到指纹时为 `null` |
| `taskId` | string \| null | 关联任务记录标识（对齐任务 id 模式）；非任务来源为 `null`；用于把变更集挂回会话 / 任务轨迹（见 D3 设计稿第六节） |
| `status` | enum | `applied`（已落入文档）/ `rolledBack`（已整体回退）；部分冲突状态不在记录层固化，回退时按条目计算并如实展示（见第八节） |
| `createdAt` | string | 创建时间，ISO 8601；非法时间戳整条丢弃（对齐 `isoOrNull`，`desktop/ai/task-store.cjs:29-34`） |
| `appliedAt` | string \| null | 成功写入文档的时间；ISO 8601 |
| `rolledBackAt` | string \| null | 整体回退时间；未回退为 `null` |

### 4.3 JSON 示例（提案形态）

```json
{
  "version": 1,
  "changesets": [
    {
      "id": "c_lx3a9k2xq7b4",
      "version": 1,
      "doc": {
        "docKey": "C:/notes/文章.md",
        "documentPath": "C:/notes/文章.md",
        "filename": "文章.md"
      },
      "source": "review",
      "mode": "direct",
      "instruction": "精简两段冗余表述",
      "scope": { "document": true, "folders": false },
      "entries": [
        {
          "start": 12,
          "end": 34,
          "blockIds": ["b_01"],
          "original": "第一段旧文本在这里。",
          "suggested": "第一段新文本在这里。",
          "label": "改写",
          "truncated": false
        },
        {
          "start": 40,
          "end": 62,
          "blockIds": ["b_02"],
          "original": "第二段旧文本在这里。",
          "suggested": "第二段新文本。",
          "label": "精简",
          "truncated": false
        }
      ],
      "fingerprint": { "size": 1024, "mtimeMs": 1700000000000, "hash": "sha256:…" },
      "taskId": "t_lx3a9k2xq7b4",
      "status": "applied",
      "createdAt": "2026-12-19T10:00:00.000Z",
      "appliedAt": "2026-12-19T10:00:00.000Z",
      "rolledBackAt": null
    }
  ]
}
```

### 4.4 体积上限与淘汰策略（数字为提案，待拍板）

- **记录条数上限**：200 条（对齐 `TASK_STORE_MAX`，`desktop/ai/task-store.cjs:12`）。
- **单条条目上限**：50 条（对齐 `TASK_MAX_ITEMS`，`desktop/ai/task-runtime.cjs:11`）。
- **单片段长度上限**：`original` / `suggested` 各 4000 字；超长标 `truncated: true`，回退时不依赖被截断的尾部，按保留的唯一片段定位。
- **整文件字节上限**：提案 5 MB；超限先淘汰最旧的 `rolledBack` 记录，仍超限再淘汰最旧的 `applied` 记录（淘汰口径对齐任务仓库「先淘汰最旧终态」，`desktop/ai/task-store.cjs:119-123`）。
- **被淘汰记录的后果**：该批次不再能从历史变更集回退；会话内 undo 栈仍负责当前会话的逐键撤销（见第六节）。淘汰不删除用户磁盘上的任何文档。
- **读取 sanitize**：坏记录整条丢弃，不做「修正成另一个值」（先例 `desktop/ai/task-store.cjs:62-94`）；解析失败备份 `.corrupt-<ts>` 后以空列表继续（先例 `desktop/main.cjs:143-149`）；IO 失败（占用 / 权限 / 磁盘错误）原样抛给 store 进只读降级，期间拒绝写入，绝不覆盖还在的原文件（先例 `desktop/ai/task-store.cjs:150-151`、`desktop/ai/task-store.cjs:183-186`）。

## 五、接入既有编辑器流水线

### 5.1 应用路径（不绕过流水线）

1. AI 产出先进入提案仓库（`addProposal`，`web/proposals.js:31`），保持现有活态管理；
2. 经 `planEdits` 解析定位（`web/proposals.js:147`）→ `applyEditsToText` 合成新文本（`web/proposals.js:105`）→ `replaceRanges` 进编辑器（`web/app.js:921-928`）；窗口入口 `window.inkstoneReplaceRanges`（`web/app.js:3127`）；
3. **流水线成功返回后**，以本批 plan 的 edits 与对应 `original` 片段落一条变更集；写入时序对齐现有 auto 路径：文本先改成功，变更集落盘若失败，不回滚已生效文本，只在 UI 如实提示「本批修改已生效，但变更集记录未能保存」（先例 `web/ai.js:1278-1289`）；
4. AI 不获得任何直接写磁盘的通道；文档落盘仍只经保存入口（`desktop/main.cjs:349-353`；`desktop/files.cjs:93-111`）。

### 5.2 与提案仓库的关系

- 变更集在「写入成功」时点生成；提案仓库在采纳后置终态（`applied` / `rejected`），现有 `setProposalStatus` 终态不可再变口径不变（`web/proposals.js:59-69`）。
- 首版不做「变更集 ↔ 提案卡」的双向链接；提案仓库随文档切换清空，变更集持久保留。
- 直改路径下，提案仓库仅作为流水线的定位 / 校验中介，不在 UI 上要求用户逐条勾选（见第九节可选确认模式）。

## 六、与编辑器 undo 栈的关系

| 维度 | undo 栈（现有） | 变更集回退（D2） |
| --- | --- | --- |
| 持久化 | 否，纯内存；刷新 / 重开后为空（`web/app.js:1789` 等） | 是，本地 `changesets.json`，跨刷新 / 重开可查 |
| 粒度 | 逐键 / 逐命令，全文本快照，每文档 100 步（`web/app.js:868-878`） | 按批次（一条变更集 = 一批修改） |
| 生命周期 | 会话内；切文档清空 | 记录在淘汰前一直保留 |
| 回退是否进 undo | —— | 回退动作经同一 `replaceRanges` 流水线，产生**一个 undo 步**，用户可再撤销本次回退；变更集记录本身不进 undo 栈 |

- **互不替代**：undo 栈解决「我刚敲错了 / 上一步不满意」；变更集回退解决「这一批 AI 修改不要了」，且在刷新后仍然可用。
- 刷新后 undo 为空：此时只能依赖变更集回退；变更集被淘汰后，该批次不再有会话外回溯手段（4.4 已声明后果）。
- 回退不依赖 undo 栈实现：定位与还原依据是记录里的 `original`、偏移、块 id 与指纹，不读 undo 历史。

## 七、外部磁盘改动：冲突检测与处理

### 7.1 记录时点

- 应用时记录：每条 `original` + 偏移 + `blockIds`，以及整份文档的 `fingerprint`（size / mtimeMs / hash，`desktop/files.cjs:65-67`）。
- `fingerprint` 同时用于判断「记录之后文档是否又被改过」，区分后续 AI 批次修改与外部编辑器修改。

### 7.2 回退时点的判定顺序

1. 取当前文档指纹（`currentFingerprint`，`desktop/files.cjs:68-89`），与记录指纹比对（`sameFingerprint`，`desktop/files.cjs:90-92`）；
2. **指纹一致**：按记录偏移直接还原 `original`；
3. **指纹不一致**（外部编辑器改过、或后续 AI 批次改过）：对每条 `original` 在当前全文中做唯一定位——
   - 命中唯一位置：在该位置替换，UI 标注「偏移已漂移，已按原文重新定位」；
   - 缺失或多处命中：该条标冲突并跳过，列入回退报告；不静默改到错误位置；
4. **整批回退**：逐条尝试，能回退的先回退，冲突条目保留并列出；首版不承诺「整批强事务、任一冲突整批不动」（该口径列为红线 R2，待拍板）。

### 7.3 与既有磁盘冲突对话框的关系

- 回退只改内存文本，**不直接写盘**；写盘仍走保存入口。
- 保存时既有冲突判定不变：当前指纹与打开时指纹不一致，先弹「覆盖 / 另存为 / 取消」对话框（`desktop/main.cjs:294-300`）；外部未保存修改不被静默覆盖。
- 文档改名 / 移动：`documentPath` 悬挂时记录不自动重定位；列表按 `filename` 展示并标注「文档已不在原位置」（先例：任务记录 `documentPath` 悬挂只标路径、不自动重定位，`docs/superpowers/plans/2026-11-10-ink-leaf-extension-roadmap.md` 第 432 行）。

### 7.4 冲突条目 UI 口径

- 冲突条目显示原因：原文已不存在 / 原文多处出现 / 文档已移动；提供「在文档中查看当前文本」与「忽略此条」；不提供猜测性还原。
- 回退报告如实写明：成功几条、跳过几条、跳过原因；不把部分成功报成整批成功。

## 八、回退语义

### 8.1 两种回退入口

1. **回退此变更（单条）**：撤销一条变更集记录的全部可定位条目；冲突条目按 7.2 处理。
2. **回退全部未保存前的 AI 变更（批量）**：对当前文档自上次保存（`savedText`，基线声明 `web/app.js:41`，保存成功后写回 `web/app.js:1830`）以来、状态仍为 `applied` 且未回退的变更集，按时间**逆序**逐条回退。边界口径见红线 R5。

### 8.2 顺序依赖

- 批次之间存在先后依赖：后一批可能修改了前一批产生的文本。逆序回退正是为了降低漂移；即便如此，定位仍以 `original` 文本为准，偏移只作辅助。
- 一条变更集内部的多条目，按偏移从后往前替换（对齐 `planEdits` 降序口径，`web/proposals.js:155-158`），避免前面偏移漂移影响后面定位。

### 8.3 回退后的状态

- 单条整体回退成功：记录 `status = rolledBack`、写 `rolledBackAt`；条目不再出现在「可回退」列表。
- 部分冲突：记录保留为 `applied`，冲突条目在报告中标注；用户可逐条处理后再次回退。
- 回退动作本身进一次 undo 步（第六节）；撤销该 undo 可把回退撤掉，文本回到回退前状态，变更集状态同步回退。

## 九、「先确认再应用」可选模式（默认关）

- **现状**：`manual`（默认）/ `auto`（偏好，默认关），枚举与校验在 `web/proposals.js:14-19`；偏好存 `localStorage`（`web/ai.js:27-41`）。
- **D2 口径**：
  1. 默认 `direct`（直改）：AI 修改经流水线直接落入文档，按第五节记变更集；
  2. 可选 `confirmed`（逐条确认）：开关默认关，开启后回到现有 manual 流程——提案先进仓库，用户逐条采纳，被采纳批次同样记变更集；
  3. 偏好仍按现有 `localStorage` 口径保存，不写 `session.json`、不新增桥接通道；隐私模式禁用存储时回落 `direct` 且不记忆。
- **边界**：`confirmed` 不再是所有 AI 路径的前置条件（基线 D2 第 4 条）；直改路径下的审阅 / 生成 / 整理结果，不强制用户逐条勾选。

## 十、diff 呈现方案

### 10.1 单条目 diff

- 删除侧 `original`（删除线 / 红底）与新增侧 `suggested`（插入 / 绿底）上下或并排呈现，带上下文行；沿用现有提案卡 `<s>` / `<ins>` 视觉语言（`web/ai.js:2494-2499`）。
- **不做整段黑箱替换**：即便整段重写，也逐条展示前片段与后片段；长片段折叠，点击展开。
- 条目标签：来源（选区 / 审阅 / 任务）、指令摘要、作用范围（文档名 + 块 / 偏移）、时间、截断标记。

### 10.2 变更集卡片

- 头部：来源、时间、指令摘要、条目数、状态（已应用 / 已回退 / 部分冲突）；
- 主体：条目 diff 列表；
- 操作：「查看 diff」「回退此条」；批量入口「回退全部未保存前的 AI 变更」；
- 冲突条目按 7.4 展示原因与处置。

### 10.3 与现有提案卡的关系

- 提案卡（活态）继续服务待审阅条目；变更集卡（历史）服务已落入批次。两者视觉同源但数据层独立；首版不合并为同一组件。

## 十一、与 D4 单一入口的边界

- **D4 负责**：单一对话流、统一 composer、选区轻量输入框、范围 / @ 引用 / 权限模式收进输入框区域；既有 `ai:*` 通道优先复用（基线 D4 第 1、3、5 条）。
- **D2 负责**：变更集回执、diff 收件箱、单条 / 批量回退、持久化 schema 与回退语义。
- **交接点**：D4 的「修改审阅」不再作为平级 tab，收敛为对 D2 变更集 / diff 收件箱的视图（基线 D4 第 1 条）。
- **不越界**：D2 不定义 composer 交互与选区浮层；D4 不定义变更集持久化 schema。发送前上下文范围告知仍是既有义务（基线 D2 第 6 条），不因直改而省略。

## 十二、测试契约建议（WP5 实施时落地，本轮不实现）

- 单元层：变更集 sanitize / 上限淘汰 / 截断标记 / 悬挂路径判定，纯函数可在 Node 单测覆盖（对齐 `desktop/ai/task-store.cjs` 结构先例）。
- Web 回归：直改后变更集可查可 diff；单条回退文本还原；逆序批量回退；冲突条目跳过并如实报告；刷新后 undo 为空但变更集仍可回退；可选确认模式下提案先进仓库。
- 桥接一致性：若新增变更集读写通道，preload 与主进程两份校验由一致性用例锁定（先例 `desktop/preload.cjs:205-207`；`tests/task-runtime.test.cjs`）。
- 既有契约不破坏：`tests/web/proposals_test.py` V5–V8（提案同源、一次撤销整体回退、改键搬桶）继续通过；直改路径不得改变提案仓库终态口径。

## 十三、未决问题（移交红线清单）

以下问题属红线或需拍板口径，逐条列出在 `docs/superpowers/plans/2026-12-19-changeset-workbench-redlines.md`：

- R1 变更集持久化文件位置与 schema；
- R2 回退粒度与事务口径（整批强事务 vs 逐条尽力而为）；
- R3 体积上限与淘汰策略数字；
- R4 外部改动冲突的定位与阻断口径；
- R5 「回退全部未保存前 AI 变更」的边界定义；
- R6 变更集与任务记录的关联（`taskId`）；
- R7–R12 见红线清单（与 D3 相关的 schema 扩展、会话关系、多文档边界、新通道、停靠常量、入口可见性）。
