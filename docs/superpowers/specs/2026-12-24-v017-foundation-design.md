# 墨页 0.17「地基」设计与决策

适用仓库：ink-leaf（`web/` 共享层 + `desktop/` + Android）
基线：`origin/main` @ `13ea060`（v0.16.0 已发版）
权威依据：`docs/superpowers/specs/2026-12-24-inkstone-1.0-standard.md`（下称「1.0 规范」）
状态：设计已定，可执行；第 7 节列出仍需维护者拍板的项

---

## 1. 这版是什么、不是什么

1.0 规范第 4 节把 0.17 定义为**唯一「零新功能」的版本**：它是 0.18 / 0.19 的度量基础，必须先于一切功能落地。

**是**：可复跑的度量与门禁装置——200 份语料、三端块结构一致性自动比对（含 Android 真机实跑）、就地编辑 diff 断言、发布门禁脚本（schema 导出→空环境恢复→逐字段比对）、分叉预警四条进 CI。

**不是**：任何用户可见的新能力。本版**不新增、不修改** `web/` 的运行期行为；所有装置都放在 `web/` 之外（`tests/`、`scripts/`、`android/app/src/debug/`）。唯一触及生产代码的地方是 Android `MainActivity` 的**仅调试构建生效**的探针入口（见 4.2.4），发版包不受影响。

作废项：`docs/superpowers/plans/2026-11-26-ai-office-upgrade.md` 里「0.17 = 受控写 + MCP」的规划不再有效，本版不按它做。

## 2. 交付物与工作包

| WP | 交付物 | 主要落点 | 负责面 |
|---|---|---|---|
| A | 200 份 Markdown 语料 + 来源/许可清单 | `tests/corpus/**`、`scripts/build-corpus.mjs`（契约由本设计给定） | 语料目录与清单，不碰其他 |
| B | 三端块结构一致性装置 + Android 真机实跑 | `tests/gate/consistency/**`、`scripts/gate-consistency.mjs`、`android/app/src/debug/**`、`android/app/src/main/java/**`（仅调试门控改动） | 一致性装置与 Android 调试入口 |
| C | 就地编辑 diff 断言 | `tests/gate/inplace-diff/**`、`scripts/gate-inplace-diff.mjs` | 就地编辑断言，不碰其他 |
| D | schema 发布门禁 + 分叉预警四条 + CI | `scripts/gate-schema.mjs`、`scripts/gate-fork-*.mjs`、`tests/gate/schema/**`、`.github/workflows/gates.yml` | 持久化门禁与 CI，不碰其他 |
| 主 | 设计与计划文档、README「明确不做」草案、证据包、集成与 PR | `docs/superpowers/**`、`README.md`、`package.json`（只加脚本） | 集成者 |

文件面互斥：各 WP 只写自己那一栏里的路径；`package.json`、`README.md`、`AGENTS.md`、`.github/workflows/ci.yml` 由集成者统一改，WP 只在交付说明里写「需要加的 npm 脚本名」。

## 3. 度量口径（所有 WP 共用，必须逐字一致）

### 3.1 块结构摘要（digest）

「块结构解析结果」= `web/model.js` 的 `parseBlocks(text)` 返回值（`previous` 传默认空数组）。

单文件摘要：

```
canonical = JSON.stringify(parseBlocks(text))
digest    = sha256(utf8(canonical)) 的十六进制小写
```

同时记录 `blocks = parseBlocks(text).length` 与 `types = 各 type 计数`。

比对判据：同一 `id` 在三端的 `digest` 必须完全相同，且 `blocks` / `types` 相同。**任何一份不同即判不一致**（1.0 规范 11.2 第 ③ 条：从 0 变为 ≥ 1 即阻断）。

`JSON.stringify` 的键序由 `parseBlocks` 的对象构造顺序决定，同一份源码在三端必然同序；不额外做键排序，避免掩盖真实差异。

块 `id` 也进摘要：`parseBlocks` 每次调用自建序号（`block-1`、`block-2`…），不传 `previous` 时结果完全确定，所以 id 参与比对是安全的，而且能顺带盯住「块身份分配」这条编辑依赖的路径。

### 3.2 语料口径

- 200 份，UTF-8，**无 BOM**（BOM 的剥离属加载层口径，见 6.1，不进语料）；行尾以 LF 为主，允许少量显式声明的 CRLF 样本。
- 每份必须能被 `parseBlocks` 解析出 ≥ 1 个非 `blank` 块。
- 类别必须覆盖 1.0 规范 3.1 点名的五类：大表格、嵌套列表、公式、代码块、中英混排；下限见 `tests/corpus/README.md`。
- 每份在 `tests/corpus/MANIFEST.json` 里有唯一 `id`、来源、许可、获取时间、`sha256`。
- **脱敏规则（可执行默认）**：入库前跑 PII/密钥扫描（邮箱、电话、身份证、常见 API key 形态、带凭据的 URL）；命中即替换为 `<REDACTED-类别>` 并在清单里记 `redactions` 计数。公开可再分发原文**除脱敏外不改写**，以保持可追溯；改动处必须留计数。**不做例外豁免**——扫描命中而未脱敏，构建立即失败。

## 4. 关键设计决策

### 4.1 探针放在 `web/` 之外

探针页（`probe.html` + `probe.js`）**不进 `web/`**：进了就会被 `sync-android.mjs` 打进正式包、还会踩 `scripts/build-site.mjs` 的 `RUNTIME_FILES` 白名单（AGENTS.md 代理协作实践第 8 条）。改为门禁自带的静态服务把两个根映射到同一 origin：

- `/web/*` → 仓库 `web/`
- `/gate/*` → `tests/gate/consistency/`

探针用 `<script type="module">` 从 `/web/model.js` 导入 `parseBlocks`——**测的就是应用自己那份 model.js 的字节**，不复制第二份实现。

### 4.2 三端怎么跑

| 端 | 运行方式 | 产物 |
|---|---|---|
| Web | Node + Playwright（仓库已有 devDependency 与本机已装 Chromium）打开探针页 | `web.json` |
| Electron | Electron 主进程脚本开 `BrowserWindow` 加载同一探针 URL，`executeJavaScript` 取结果 | `electron.json` |
| Android | 真机（`USFBB23621200619` / DBR-W00 / Android 12）装**调试构建**，探针以 `console.log` 逐文件打点，`adb logcat` 采集 | `android.json` |

三端共用**同一份 `probe.js`**（同一段解析+摘要代码），只有「语料从哪来」由各自宿主提供。

#### 4.2.1 为什么用 Playwright 而不是 Python 套件

`tests/web/*.py` 是既有网页回归套件，依赖外部起服务与 Python 侧 Playwright。门禁要能一条命令跑完，所以一致性装置走 Node + 仓库内 Playwright，自带静态服务，不依赖 `npm run start:web` 是否在跑。

#### 4.2.2 Electron 端为什么不用 `file://`

ES Module 在 `file://` 下被 CORS 拦。Electron 端与 Web 端加载**同一个 http 探针 URL**，差别只在运行时（Electron 渲染进程 vs Playwright 的 Chromium）。

#### 4.2.3 摘要为什么在页内算

`sha256` 在页内用 `crypto.subtle.digest` 算（`https://appassets.androidplatform.net` 与 `http://127.0.0.1` 都是安全上下文）。逐文件一行日志，避免把 200 份完整 JSON 灌进 logcat（单行有长度上限）。Node 侧用 `node:crypto` 算同一算法做交叉校验。

#### 4.2.4 Android 端为什么改 `MainActivity`，以及怎么保证不碰发版包

`MainActivity.isTrusted()` 把可加载路径钉死为 `/assets/www/index.html`，`setBlockNetworkLoads(true)`、`setAllowFileAccess(false)`、WebView 调试关闭、桥接只认 `open`/`export`——**探针进不去，也不该为了测试去开一个洞给正式包**。

方案：**仅调试构建生效的探针入口**。

- `android/app/src/debug/assets/gate/**` 放探针页与语料快照（debug source set，不进 release APK）。
- `MainActivity` 增加：仅当 `(applicationInfo.flags & FLAG_DEBUGGABLE) != 0` **且** 启动 intent 带 `inkleaf_probe` 额外值时，把起始 URL 与 `isTrusted` 允许的路径切到 `/assets/gate/probe.html`；其余分支（正式启动、桥接、文件选择器）行为一字不变。
- 探针**不新增任何桥接动作**：结果只走 `console.log` → `adb logcat`（WebView 默认以 `chromium` tag 输出）。
- 语料通过构建前脚本从 `tests/corpus/` 拷进 debug assets（生成物，不入库）。

被否方案：新建一个独立 probe 模块/APK。理由：虽然它完全不改生产代码，但测的就不是「这个 App 打开后的解析结果」了；调试门控改动更小、可审、且让维护者能用自己的机器复跑。

**这是本版唯一触及生产代码的改动，且属安全相邻面，PR 里必须单独点名请维护者过目。**

### 4.3 就地编辑 diff 断言（WP-C）

判据（1.0 规范 3.1 第二条）：每次就地编辑后，源码视图 diff **只包含预期行改动**；出现「幽灵重排」即缺陷。

装置要求：

- 在真实页面里驱动真实编辑器（不是只测 `model.js` 的纯函数），覆盖 M1–M5 已落地的就地编辑面：表格单元格改字、表格行列增删、列对齐切换、代码块就地编辑、公式块就地编辑、HTML 块就地编辑与显式源码子模式、行内原子（强调/代码/链接）编辑、普通段落与标题改字。
- 每个用例断言三件事：① 变更行数与位置落在预期集合内；② 预期集合之外的行**逐字节未变**；③ 块结构（3.1 的 digest）在未编辑块上不变。
- 必带「零编辑」用例：进入就地编辑再退出，源码必须**零 diff**。
- 断言基于行级 diff（自实现或 `node:assert` + 逐行比较），不引入新依赖。

### 4.4 schema 发布门禁（WP-D）

1.0 规范 2.3 / 5.1 第 ① 条：导出全量数据 → 空环境完整恢复 → 逐字段比对一致。

装置要求：

- 导出对象 = 主进程侧全部持久化文件：`session.json`、`tasks.json`、`changesets.json`，以及 `ai-provider.json`（**只导出字段名与是否已设置，不导出 key 明文**；凭据不进门禁产物，也不得写进证据包）。
- 「满载数据」不取真实用户数据，而是用**覆盖全字段的合成 fixture，经各 store 自己的写入/清洗函数落盘**——这样比对的是「schema 能不能完整往返」，不是「我这份数据能不能往返」。
- 恢复 = 新建空目录（`INKSTONE_USER_DATA` 指向它），用同一套写入路径把导出写回；随后重新导出。
- 比对 = 逐字段深比较，输出差异清单（路径、期望、实际）；**任何差异即失败**。
- 若恢复后的清洗函数丢字段（说明 schema 不能完整往返），**如实报红并给出字段路径**，不得靠放宽比对或加白名单把它抹平。
- 渲染层 `localStorage` 纳入范围的方式：**已纳入**——在 Electron 离屏窗口里导出全部键 → 全新 profile 写回 → reload 让应用按启动路径重读 → 逐键深比较，并补一条可用性检查（无 pageerror、主题/皮肤被读回 DOM）。`sessionStorage` 是会话级、退出即失，没有跨退出恢复语义，只枚举不比对；`recovery.json`（未保存正文草稿）由编辑器流水线下次会话重建，不属结构化 schema 往返范围。

**红线**：本 WP 只读 schema、绝不改 schema（AGENTS.md：持久化 schema 属红线，碰到停手上报）。若发现必须改 schema 才能通过门禁 → 停手，报告。

### 4.5 分叉预警四条（WP-D，1.0 规范 11.2）

| # | 规范原文 | 可机械判据（本版采用） | 级别 |
|---|---|---|---|
| ① | 转换器代码出现 Markdown 解析或块结构判定 | 扫描转换器文件（`desktop/docx-*.cjs`、`desktop/pdf-*.cjs`、`desktop/image-*.cjs`、`desktop/docx-editor*.cjs`、`web/pdf-viewer.js`、`web/image-viewer*.js`）中是否出现 `markdown-it`、`parseBlocks(`、`classify(`、`parseTable(` | 阻断 |
| ② | `web/` 内平台条件分支一个 minor 内净增超阈值 | 统计 `web/*.js` 中平台判定出现次数（`window.desktop`、`isMobile`、`navigator.userAgent`、`matchMedia('(pointer: coarse)')` 等），与入库基线 `scripts/fork-baseline.json` 比较 | 告警（默认阈值：单 minor 净增 > 5 处） |
| ③ | 同一份 `.md` 三端解析不一致用例从 0 变 ≥ 1 | 直接复用 WP-B 的比对结果 | 阻断 |
| ④ | schema 出现「仅为某个转换器特殊照顾」的字段 | 扫描 schema 定义与清洗函数（`desktop/ai/schema.mjs`、`task-store.cjs`、`changeset-store.cjs`、`session.json` 字段、渲染层持久化键）中字段名/注释含 `docx`/`pdf`/`word`/`image`/`converter` 等转换器词 | 阻断 |

①②④ 都要先在当前 `origin/main` 上跑一遍取基线：**如果现状已经命中阻断项，那是发现，不是回归**——如实报告并停手等维护者决定，不自行加白名单。

### 4.6 CI 与真机门禁的分工（必须写进 PR）

CI 没有 Android 设备。因此：

- **CI 阻断**：语料校验（份数/覆盖/sha256/PII）、schema 门禁（主进程面 + 渲染层 localStorage）、分叉预警 ①②④、Web ↔ Electron 一致性、就地编辑 diff 断言。分两个作业：纯 Node 的静态门禁跑 ubuntu，需要 Electron 离屏窗口或 Playwright Chromium 的门禁跑 windows-latest（本仓库只有 Windows 桌面回归证明过 Electron 侧能跑）。
- **发版前本地门禁（不在 CI）**：Android 真机一致性。证据（命令、输出、时间戳、设备序列号）写进证据包。
- 若维护者希望 Android 也进 CI，需要一台自托管 runner——本版不做，作为待拍板项。

### 4.7 证据包形态（可执行默认）

1.0 规范 5.4 要求「每一项一条命令、一段输出、一个时间戳」。

- 位置：`docs/superpowers/evidence/v0.17.0/`（随分支入库，纯文本，体积小）。
- 内容：`README.md` 索引 + 每项一个 `.txt`（命令、退出码、输出摘要、时间戳、结论）+ `environment.txt`（Node/npm/Electron/Chromium 版本、adb 设备序列号与系统版本、基线 commit）。
- 原始大 JSON 留在 `test-results/`（已 gitignore），证据包里只放摘要与差异清单。

## 5. 红线与停手点

- 不 merge、不打 tag、不改 `main`；只在 `feat/v017-foundation` 及其子分支上提交。
- 桥接白名单 / 持久化 schema / AI 边界 / `DOCK_BREAKPOINTS` 与 `DOCK_MIN_MAIN`：碰到就停手上报。
- `web/` 运行期行为本版应保持零变化——若某 WP 不得不改 `web/`，先停手说明原因。
- 新增 `web/` 运行期文件必须同步 `scripts/build-site.mjs` 的 `RUNTIME_FILES` 并跑 `npm run build:site`（本版设计为不需要新增，若需要则按此办）。
- 门禁分级（AGENTS.md）：必跑 `npm run check` + `npm test`；触及 Electron 行为加 `npm run test:desktop`；全量 `tests/web` 仅在真正改了 `web/` 共享层时跑。

## 6. 已知口径边界

1. **BOM / 编码归一化属加载层**，不进语料：Android 的 `decodeAndNormalize` 会剥 BOM、桌面路径不剥，这是**加载口径差异**而非块结构解析差异。语料排除 BOM 以避免门禁给出「假绿」。此项作为已知边界写进证据包。
2. **digest 只覆盖块结构**，不覆盖渲染结果：三端视觉等价已被 1.0 规范 2.2 第 3 条放宽为「只要美观即可」。
3. **表格退化边界**（1.0 规范 2.4）本版不实现，只保证语料里有足够样本让 0.18 之后能度量。

## 7. 第 13 节开放问题的可执行默认与待拍板清单

| # | 开放问题 | 本版可执行默认 | 状态 |
|---|---|---|---|
| 1 | 200 份语料来源、版权与脱敏规则 | 公开可再分发语料 + 合成补缺；逐份记来源/许可/获取时间/sha256；PII 与密钥扫描命中即脱敏且计数，无豁免 | **已裁定（2026-12-24）**：来源 URL / 抓取日期 / sha256 / sourceKind 逐份硬校验（缺一即构建失败），不要求逐份回源存档；许可维持 MIT / Apache-2.0 / CC0-1.0 |
| 2 | 100 条 AI 样本存放形式与盲评人 | 0.17 不涉及（属 0.19） | 待拍板（0.19 前） |
| 3 | 证据包形态 | `docs/superpowers/evidence/v0.17.0/`，纯文本入库，原始 JSON 留 `test-results/` | **已裁定冻结（2026-12-24）**：形态冻结为「文字版随分支入库、原始 JSON 留 `test-results/`」；发版归档规则见 `docs/superpowers/evidence/README.md` |
| 4 | 50 页导入性能阈值是否升级为阻断 | 0.17 不涉及（属 0.18）；建议维持「界面不冻结」为门禁、「5 秒内」为期望值 | 待拍板（0.18 前） |
| 5 | README「明确不做」措辞与替代路径 | 按 1.0 规范 12.1 起草进 README 固定小节 | **已定稿（2026-12-24）**：五条措辞经维护者确认，去掉「待维护者确认」标记，随版本 tag 冻结 |
| 6 | Android 共享层与桌面/桥接的共签边界 | 本版按「Android 侧改动由桌面与桥接角色签，共享层跟随由内核角色共签」执行 | 待拍板 |
| 7 | 0.20 三项未全绿时的对外说法 | 0.17 不涉及 | 待拍板（0.20 前） |
| 8 | 内置第三方 provider 名单与数据条款 | 0.17 不涉及（AI 默认关闭，本版不动 AI 边界） | 待拍板（0.19 前） |
| 9 | 证据包不全绿时的 beta 规则 | 已定（1.0 规范 13.9），本版照办 | 已定 |
| 新 | 分叉预警 ② 的阈值 | 单 minor 净增 > 5 处告警 | **已裁定（2026-12-24）**：单 minor 净增 > 5 告警（默认不阻断，`--strict` 升级为阻断）；告警必须写进证据包与发布记录；**半年后（2027-06 前后）按真实数据复调** |
| 新 | Android 一致性是否进 CI | 本版为发版前本地真机门禁，不进 CI | **已裁定（2026-12-24）**：不配自托管 runner；三端一致性由维护者本机真机实跑，CI 口径为 `--skip-android`；将来若有多人参与再考虑自托管 |
| 新 | 渲染层 localStorage 是否纳入 schema 门禁 | **已纳入**（14 个键往返 + 可用性检查）；`sessionStorage` 与 `recovery.json` 不纳入，理由见 4.4 | 已执行 |
| 新 | 会话公共 DTO 剥离 `addedAt`（观察） | 落盘 `session.json` 里仍有 `addedAt`，但主进程对外 DTO（`publicFolders()`）只回 `{path, lastDoc}`。**未改生产代码**；门禁改为真的比对对外 DTO 与落盘 schema，并把「允许省略的字段」写成显式白名单 | **已裁定（2026-12-24）**：不算对外契约丢字段；白名单之外的任何字段在 DTO 里缺失即门禁失败 |
| 新 | 分叉预警 ④ 的现状命中 | `web/app.js` 的 `inkstone.pdf.export.v1`（PDF 导出选项偏好键）在基线里已存在；脚本默认只阻断基线之外新增，`--strict` 可连基线一并阻断 | **已裁定为合法（2026-12-24）**：它是用户可见的导出偏好，不影响文档结构；规范 11.2④ 的用意是防「为格式让步而改文档结构」，不是禁一切与格式相关的设置。保持基线不阻断，将来复核按此口径重判 |
| 新 | schema 门禁的时间戳口径 | 拆成两类：会被刷新的（`openedAt`）校验在场 + ISO 合法 + 不得倒退（恢复后的值不得早于导出时的值；被刷新时不得早于导出时刻）；不会刷新的（`addedAt`/`createdAt`/`finishedAt`/`appliedAt`/`rolledBackAt`）必须逐字段完全相等 | **已裁定（2026-12-24）**：口径如左，并补单测覆盖两类字段的通过与失败路径 |

## 8. 验收（版本级）

「用户/维护者现在能多做什么」：**任何人都能用一条命令回答「三端块结构是否 100% 一致（含真机）」「就地编辑有没有幽灵重排」「持久化数据能不能完整导出再恢复」「有没有人在偷偷分叉」**，并且每条答案都带可复核的输出与时间戳。

门禁：`npm run check` + `npm test` 全绿；触及 Electron 行为加 `npm run test:desktop`；四个门禁脚本各自可跑且全绿；证据包齐备；PR 已开，**未合并、未打 tag**。
