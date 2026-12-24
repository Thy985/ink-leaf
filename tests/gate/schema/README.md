# schema 门禁持久化面盘点（0.17 WP-D，1.0 规范 2.3 / 5.1 第①条）

本目录留档 schema 门禁的持久化面盘点、比对口径与未纳入项。
门禁只做 schema 往返校验：合成 fixture 经各 store 自己的写入/清洗函数落盘（主进程面）或
存储层写回（渲染层面），空环境 / 全新 profile 恢复后逐字段、逐键比对。

## 已纳入往返比对

### 主进程面（`scripts/gate-schema.mjs`，纯 Node + electron 桩）

| 持久化面 | 文件 | 写入 / 清洗路径（生产代码，非门禁复刻） | fixture 覆盖 |
|---|---|---|---|
| 会话 | `session.json` | `desktop/main.cjs` 的 `sanitizeSession`；经 `perform('folderAdd'/'open'/'restore')` 真实路径触发，main.cjs 以既有单测同款 electron 桩加载 | `folders[0]{path,lastDoc,addedAt}`、`activeFolder`、`lastDoc`、`recentDocs[2]` |
| 任务 | `tasks.json` | `desktop/ai/task-store.cjs` 的 `createTaskStore`（create / finish + 读盘 `sanitizeTasks`） | `done`（steps、scope=文档、documentPath、folderPath、summary、proposalCount）与 `cancelled`（空 steps、summary、proposalCount 0） |
| 变更集 | `changesets.json` | `desktop/ai/changeset-store.cjs` 的 `createChangesetStore`（add + 读盘 `sanitizeChangesets`） | `applied`（source=selection、mode=direct、fingerprint、blockIds、label、truncated=false）与 `rolledBack`（source=review、mode=confirmed、truncated=true、fingerprint=null、taskId=null） |
| Provider | `ai-provider.json` | `desktop/ai.cjs` 的 `saveProviderConfig` / `readProviderConfig` | `name`、`baseUrl`、`model`、`maxTokens`、`apiKeySet` |

### 渲染层 localStorage（`scripts/gate-schema-localstorage.mjs`，Playwright 离屏 Electron）

口径：渲染层没有主进程那种 sanitize 层，「恢复」是存储层写回——全新 profile 把导出的键值写回
`localStorage`，reload 后重新导出，逐键深比较；另做可用性检查：reload 后无渲染异常（pageerror），
主题 / 皮肤偏好被应用读回 DOM。前置：`web/vendor` 已构建（`npm run build:web`）。

fixture 覆盖的 14 个键（键名与形状对应 `web/` 各 `setItem` 写入点；新增持久化键必须同步补门禁 fixture）：

| 键 | 值形状 | 写入点 |
|---|---|---|
| `inkstone.applyMode` | `confirmed`（非 confirmed 时不落键） | `web/ai.js:36` |
| `inkstone.agentPanelWidth` | 数字字符串 | `web/ai.js:3234` |
| `inkstone.consoleWorkspace` | JSON `{width, collapsed, filesCollapsed}` | `web/ai.js:3398` |
| `inkstone.consoleDocsFold` | JSON `{expanded:{folder:[dirs]}, collapsedRoots:[]}` | `web/ai.js:4150` |
| `inkstone.pdf.export.v1` | JSON `{paper, orientation, margin, header, pageNumbers, outline, avoidBreaks}` | `web/app.js:3412` |
| `inkstone.theme` | `dark` / `light` | `web/app.js:3817` |
| `inkstone.style` | 样式 id | `web/app.js:3854` |
| `inkstone.liquidGlass` | 旧迁移键 `off`（只读，新代码不再写） | `web/app.js:3874` |
| `inkstone.folderCollapsed` | JSON `{folderPath:[relPaths]}` | `web/app.js:5216` |
| `inkstone.pref.font` | `serif` / `system` / `sans` / `mono` | `web/editor-extras.js:63` |
| `inkstone.pref.fontSize` | `small` / `medium` / `large` / `xlarge` | `web/editor-extras.js:63` |
| `inkstone.pref.spellcheck` | `on` / `off` | `web/editor-extras.js:63` |
| `inkstone.desktop.draft.v03.lastDoc` | 最近草稿键字符串 | `web/app.js:1687` |
| `inkstone.desktop.draft.v03.web:fixture.md` | JSON `{text, filename, savedText}` | `web/app.js:1684` |

## 不纳入往返比对

### sessionStorage（会话级，退出即失）

sessionStorage 不跨应用退出保留，没有「空环境恢复」的语义，只在门禁输出里枚举现状，不做跨会话比对：

- `inkstone.agentPanel`、`inkstone.drawerHint`、`inkstone.viewMode`（`web/agent-panel-state.js:26-28`）
- `inkstone.consoleCollapsedGroups`（JSON 字符串数组，`web/ai.js:3692`）
- `inkstone.docDrawer`（JSON `{width, collapsed}`，`web/ai.js:3338`）

### `recovery.json`

未保存正文的草稿恢复文件，由编辑器流水线在下次会话重建，不属于结构化 schema 往返范围；本门禁不纳入比对。

## 观察记录（只记录，不改代码；是否算缺陷由维护者判）

- **会话公共 DTO 剥离 `addedAt`**：`main.cjs` 的 `publicFolders()` 对外只回 `{path, lastDoc}`，
  落盘 `session.json` 里的 `addedAt` 在主进程内存态 DTO 上不存在；落盘文件本身保留该字段。
  门禁比对以落盘文件为准，因此不受影响。这是否算对外契约丢字段，留待维护者裁定。

## 比对口径

- 逐字段 / 逐键深比较：字段或键缺失、类型不符、结构不一致均记为差异，任何差异即失败。
- 时间戳字段（`addedAt`、`openedAt`、`createdAt`、`finishedAt`、`appliedAt`、`rolledBackAt`）只校验在场与 ISO 合法，不比对具体值：这些值由写入路径生成，恢复重开最近文档时 `openedAt` 会被刷新，属写路径行为，不是 schema 丢字段。
- 凭据口径：`ai-provider.json` 的 `apiKey` 明文不进导出对象、不进任何产物；门禁只比对 `apiKeySet` 布尔。
- localStorage 的 JSON 类型值在比对前解析后再深比较；解析失败则退回原始字符串比对。

## 红线

本门禁只读 schema，不改 schema。若发现必须改 schema 才能通过门禁，停手并如实上报；不放宽比对、不加白名单把差异抹平。
