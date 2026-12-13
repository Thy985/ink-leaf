# 设计稿：AI 生成新文档（功能 8）与 AI 整理与结构化（功能 9）

日期：2026-12-08
分支：`v015/gen-organize`（worktree `.worktrees/gen-organize`，集成分支 `feat/v0.15-complete` HEAD `f7a53c1`）
状态：实施完成，待集成侧登记套件清单。

## 一、路线图边界（不得偏离）

**功能 8：AI 生成新文档**
- 能力：基于当前文档或指定资料，生成新文档草稿；用户审阅后决定是否保留、修改或合并。
- 边界：**生成的新文档保存为独立 `.md` 文件，不覆盖原文档。**

**功能 9：AI 整理与结构化**
- 能力：将杂乱的记录整理成结构化文档；提取关键信息生成知识卡片；自动补全缺失的章节结构。
- 边界：**整理结果作为新文档或修改提案，不直接覆盖原文。**

## 二、总体数据流

```
渲染层（面板）                         主进程 IPC                        AI 层
┌─────────────────────┐   ai:generate / ai:organize   ┌──────────────────┐
│ 范围勾选 + 发送前告知 │ ───────────────────────────▶ │ isTrusted 校验    │
│ 草稿审阅卡 / 提案仓库 │ ◀─────────────────────────── │ validXxx 校验     │
│ 显式保留 / 修改 / 丢弃 │                              │ 白名单复核        │
└─────────────────────┘                              └──────────────────┘
        │ 保留动作只走既有保存入口（perform new/save/saveAs）
        ▼
  既有编辑器流水线 → 既有原子写盘（临时文件 + 替换；BOM/CRLF；≤10MB）
```

两条新通道与既有 `ai:multidoc` 同构：**独立 IPC 通道**，不扩展既有 `ACTIONS` 白名单，不放宽任何既有校验。

## 三、功能落点

### 3.1 功能 8：生成新文档

- 面板新增「生成」页：生成要求输入框、范围勾选（当前文档 / 已导入文件夹）、范围告知行。
- 通道 `ai:generate(prompt, scope, document, history)`：主进程复用 `gatherScopeDocuments` 汇总参考资料，调 Provider 产出草稿。
- 返回 `{ ok, draft: { title, body }, references, report }`；渲染层经 `createDraft(...)` 生成冻结草稿记录，进审阅卡（标题 + 正文预览 + 三个动作）。
- 草稿动作：
  - **在新页打开**：先走既有 `perform('new')` 未保存修改检查，再经既有 `installNativeDocument` 把草稿放进干净缓冲区；此步不写盘。
  - **保存为新文档**：载入新页后只调既有 `perform('save')`；未命名文档在桌面端走另存为对话框，写盘复用既有原子语义。
  - **丢弃**：关闭审阅卡，草稿不保留。

### 3.2 功能 9：整理与结构化

三种模式，对应路线图三项能力：

| 模式 | 产出形态 | 落点 |
| --- | --- | --- |
| `structure` 结构化整理 | 待审阅新文档草稿 | 审阅卡，同功能 8 保留路径 |
| `card` 知识卡片 | 待审阅新文档草稿 | 审阅卡，同功能 8 保留路径 |
| `outline` 章节补全 | 修改提案条目 | 既有提案仓库（`addProposalsFromItems`），逐条确认 |

- 通道 `ai:organize(mode, scope, document)`；主进程同样先范围复核再调 Provider。
- `outline` 复用既有 `parseReviewItems` 审阅条目格式；条目带原文/建议的进提案仓库，其余以评论形式展示。

## 四、受限桥接三件套落点

| 层 | 功能 8 `ai:generate` | 功能 9 `ai:organize` |
| --- | --- | --- |
| 通道（IPC） | `desktop/main.cjs` `ipcMain.handle('ai:generate', …)` | `desktop/main.cjs` `ipcMain.handle('ai:organize', …)` |
| 主进程校验 | `validateDraftPrompt` + `validateMultidocScope` + `resolveScopeFolders` | `validateOrganizeMode` + `validateMultidocScope` + `resolveScopeFolders` |
| 主进程信任 | 两个 handler 首行 `if (!isTrusted(event)) return …` | 同左 |
| preload 校验 | `validDraftPrompt` + `validMultidocScope`（复用） | `validOrganizeMode` + `validMultidocScope`（复用） |
| 一致性锁 | `tests/scope.test.cjs`「生成要求 / 整理模式——preload 与主进程校验结论一致」用例 | 同左（同一用例覆盖两条通道） |

- preload 不 `require` 本地文件；渲染层不发任意路径，文件夹标识只来自工作区白名单。
- 既有 `ACTIONS` 白名单、既有 `validXxx`、持久化 schema、`agent-panel-state.js` 常量一律未改。

## 五、写盘路径与不覆盖保证

1. AI 产出在主进程内**不落盘**，只序列化回渲染层。
2. 渲染层草稿先进待审阅状态；没有任何自动写盘动作（变异 M3 验证：若生成后自动调 `save`，网页契约 G1 会变红）。
3. 用户显式保留时：
   - 经既有 `perform('new')` 开新页（带未保存修改检查）；
   - 草稿经既有安装入口进干净缓冲区；
   - 写盘只走既有 `perform('save' | 'saveAs')`，底层 `writeDocumentAtomic`：临时文件 + 替换；替换失败保留原文件、绝不删除回退；保留 BOM / CRLF；上限 10MB。
4. 新草稿文件名由 `draftFilename` 清洗非法字符并截长；与原文档同名时追加「草稿」后缀，文件名层面也不与原文撞名。
5. 整理（`outline`）模式只产提案条目，正文由既有提案流水线在用户逐条确认后才改动；不直接覆盖原文。

## 六、红线自检

| 红线 | 结论 | 说明 |
| --- | --- | --- |
| 1. AI 永不绕过编辑器流水线写盘 | 符合 | 无新写盘通道；草稿落盘只复用既有 `save/saveAs` 入口与 `writeDocumentAtomic` 语义 |
| 2. 人保留最终控制权，默认提案制 | 符合 | 草稿先进审阅卡；保留 / 修改 / 丢弃由用户显式动作触发；`outline` 进既有提案仓库 |
| 3. 受限桥接三件套 | 符合 | 独立通道 + `validXxx` + `isTrusted`；preload 不 require 本地文件；两份校验由一致性单测锁住 |
| 4. 单一事实来源 | 符合 | 未新建第二个编辑器实例；未在 `app.js` 加测试分支；解析 / 渲染仍只走 `web/` 既有实现 |
| 5. 本地优先 + 发送前告知上下文范围 | 符合 | 生成 / 整理页均有范围勾选与 `describeScope` 告知行；随调用如实携带当前文档与勾选文件夹 |
| 6. AI 边界 | 符合 | Provider Key 仍只进 `ai-provider.json`（0o600）；模型返回按数据解析（剥离外壳围栏、标题提取、条目解析）；选区动作白名单未放宽 |
| 7. 最小改动 | 符合 | 未改 `package.json` 版本号；未触碰受保护文件；既有白名单 / 校验 / schema / 面板常量未改 |

## 七、未覆盖与后续

- `@` chip 浮层属既有 `web/ai-scope.js` 遗留，本次不做。
- 生成 / 整理的多轮追问仅生成通道复用既有 `history` 口径；整理模式不带追问历史。
- 大纲补全条目当前复用审阅条目提案卡，未单独设计卡片样式。
