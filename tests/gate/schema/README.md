# schema 门禁持久化面盘点（0.17 WP-D，1.0 规范 2.3 / 5.1 第①条）

本目录留档 `scripts/gate-schema.mjs` 的持久化面盘点、比对口径与未覆盖项。
门禁只做 schema 往返校验：合成 fixture 经各 store 自己的写入/清洗函数落盘，空环境恢复后逐字段比对。

## 已纳入往返比对

| 持久化面 | 文件 | 写入 / 清洗路径（生产代码，非门禁复刻） | fixture 覆盖 |
|---|---|---|---|
| 会话 | `session.json` | `desktop/main.cjs` 的 `sanitizeSession`；经 `perform('folderAdd'/'open'/'restore')` 真实路径触发，main.cjs 以既有单测同款 electron 桩加载 | `folders[0]{path,lastDoc,addedAt}`、`activeFolder`、`lastDoc`、`recentDocs[2]` |
| 任务 | `tasks.json` | `desktop/ai/task-store.cjs` 的 `createTaskStore`（create / finish + 读盘 `sanitizeTasks`） | `done`（steps、scope=文档、documentPath、folderPath、summary、proposalCount）与 `cancelled`（空 steps、summary、proposalCount 0） |
| 变更集 | `changesets.json` | `desktop/ai/changeset-store.cjs` 的 `createChangesetStore`（add + 读盘 `sanitizeChangesets`） | `applied`（source=selection、mode=direct、fingerprint、blockIds、label、truncated=false）与 `rolledBack`（source=review、mode=confirmed、truncated=true、fingerprint=null、taskId=null） |
| Provider | `ai-provider.json` | `desktop/ai.cjs` 的 `saveProviderConfig` / `readProviderConfig` | `name`、`baseUrl`、`model`、`maxTokens`、`apiKeySet` |

## 未覆盖（如实留档，不许悄悄略过）

### 渲染层 localStorage / sessionStorage

本版未在 Electron 渲染进程内跑导出/恢复往返：需要起 BrowserWindow 驱动编辑器 UI，0.17 是零新功能版本，成本留到后续 WP-C。已盘点的键如下，供后续补门禁时对齐：

localStorage：

- `inkstone.desktop.draft.v03.<docKey>` / `inkstone.draft.v03.<docKey>`：草稿 `{text, filename, savedText}`；`.lastDoc` 记最近草稿键（`web/app.js:22,1684,1687`）
- `inkstone.applyMode`（`web/ai.js:30`）
- `inkstone.agentPanelWidth`（`web/ai.js:3227`）
- `inkstone.consoleWorkspace`（`web/ai.js:3383`）
- `inkstone.consoleDocsFold`（`web/ai.js:4121`）
- `inkstone.pdf.export.v1`（`web/app.js:3400`）
- `inkstone.theme`、`inkstone.style`、`inkstone.liquidGlass`（旧键迁移，`web/app.js:3817,3854,3874`）
- `inkstone.folderCollapsed`（`web/app.js:5206`）
- `inkstone.pref.font`、`inkstone.pref.fontSize`、`inkstone.pref.spellcheck`（`web/editor-extras.js:12-15`）

sessionStorage：

- `inkstone.agentPanel`、`inkstone.drawerHint`、`inkstone.viewMode`（`web/agent-panel-state.js:26-28`）
- `inkstone.consoleCollapsedGroups`（`web/ai.js:3692`）
- `inkstone.docDrawer`（IDE 侧，`web/ai.js:3352`）

### `recovery.json`

未保存正文的草稿恢复文件，由编辑器流水线在下次会话重建，不属于结构化 schema 往返范围；本门禁不纳入比对。

## 比对口径

- 逐字段深比较：字段缺失、类型不符、结构不一致均记为差异，任何差异即失败。
- 时间戳字段（`addedAt`、`openedAt`、`createdAt`、`finishedAt`、`appliedAt`、`rolledBackAt`）只校验在场与 ISO 合法，不比对具体值：这些值由写入路径生成，恢复重开最近文档时 `openedAt` 会被刷新，属写路径行为，不是 schema 丢字段。
- 凭据口径：`ai-provider.json` 的 `apiKey` 明文不进导出对象、不进任何产物；门禁只比对 `apiKeySet` 布尔。

## 红线

本门禁只读 schema，不改 schema。若发现必须改 schema 才能通过门禁，停手并如实上报；不放宽比对、不加白名单把差异抹平。
