# 0.17「地基」证据包

对应规范：`docs/superpowers/specs/2026-12-24-inkstone-1.0-standard.md`（下称 1.0 规范）
对应设计：`docs/superpowers/specs/2026-12-24-v017-foundation-design.md`
形态与归档规则：`docs/superpowers/evidence/README.md`（2026-12-24 维护者裁定冻结）
生成时间：2026-12-24（各条目的精确时间戳写在各自文件里）

每一条都是「一条命令 + 一段输出 + 一个时间戳 + 一个结论」。签字签在证据包上，不签在演示上（1.0 规范 5.4）。

## 索引

| # | 门禁项 | 规范条款 | 命令 | 结论 | 文件 |
|---|---|---|---|---|---|
| 1 | 200 份语料入库校验 | 3.1 / 5.1 | `node scripts/build-corpus.mjs` | 200 份通过份数、覆盖下限、sha256、行尾与 PII 扫描；公开件来源 URL / 抓取日期 / sourceKind 与许可范围逐份硬校验 | `01-corpus.txt` |
| 2 | schema 全量导出 → 空环境恢复 → 逐字段比对（主进程面） | 2.3 / 5.1① | `node scripts/gate-schema.mjs` | session / tasks / changesets / provider 往返一致；时间戳分两类；对外 DTO 仅白名单字段可省略 | `02-schema-main.txt` |
| 3 | schema 往返（渲染层 localStorage） | 2.3 / 5.1① | `node scripts/gate-schema-localstorage.mjs` | 14 个键往返一致，恢复后应用可正常读回 | `03-schema-localstorage.txt` |
| 4 | 分叉预警 ①②④ | 11.2 | `node scripts/gate-fork-converters.mjs` / `gate-fork-platform.mjs` / `gate-fork-schema.mjs` | ① 无越界；② 净增 0（阈值 5，告警口径）；④ 基线命中已裁定为合法、不阻断 | `04-fork-warnings.txt` |
| 5 | 200 份 MD 三端块结构 100% 一致（含 Android 真机） | 3.1 / 5.1② / 11.2③ | `node scripts/gate-consistency.mjs` | Web 200 / Electron 200 / Android 200，digest 全同 | `05-consistency-three-ends.txt` |
| 6 | 就地编辑后源码 diff 只含预期行 | 3.1 / 5.1③ | `node scripts/gate-inplace-diff.mjs` | 20/20 用例通过，无幽灵重排 | `06-inplace-diff.txt` |
| 7 | 机器门（语法 + 单测） | AGENTS.md 验证闭环 | `npm run check` + `npm test` | 全绿 | `07-unit-gates.txt` |
| 8 | schema 门禁比较逻辑单测（裁定②③） | 2.3 / 5.1① | `node --test tests/gate-schema-compare.test.cjs` | 时间戳两类口径与 DTO 白名单的通过 / 失败路径全部覆盖 | `08-schema-compare-tests.txt` |

环境与版本见 `environment.txt`（含 adb 设备序列号、机型、系统版本、JDK、Node/Electron/Playwright 版本、生成时的提交号）。

## 口径说明

- **证据包形态已冻结**（2026-12-24 裁定）：文字版随分支入库、原始 JSON 留 `test-results/`（已 gitignore）。发版时按 `../README.md` 第 2 节把原始产物打包进 Release 附件，保证文字版结论可复核；本版尚未发版，未归档。
- **`environment.txt` 里的提交号是证据生成时点**；证据包文件本身在其后单独提交，所以它不等于最终提交号。
- **Android 真机一致性不在 CI**（2026-12-24 裁定：不配自托管 runner）：三端一致性由维护者本机真机实跑，CI 口径为 `node scripts/gate-consistency.mjs --skip-android`；将来若有多人参与再考虑自托管。`05` 里带设备序列号与 logcat 摘录。
- **未纳入 schema 往返的范围**：`sessionStorage`（会话级、退出即失）、`recovery.json`（未保存正文草稿，由编辑器流水线下次会话重建）。理由见设计 4.4。

## 未跑项登记（2026-12-24 裁定：不补跑）

| 未跑项 | 未跑原因 |
|---|---|
| `npm run test:desktop`（Electron 桌面 e2e） | 本版没有改动 `web/` 共享层与 Electron 应用行为（唯一触及生产代码的是 Android `MainActivity` 的调试门控入口），按 AGENTS.md 的门禁分级不属必跑 |
| `tests/web/*.py` 全量套件 | 同上：只有真正触及 `web/` 共享层时才跑全量。PR CI 的既有网页回归作业已跑过其配置的用例集合并通过 |

## 本版裁定（2026-12-24 维护者拍板，九条全部按建议执行）

| # | 裁定 | 落在哪里 |
|---|---|---|
| 1 | 分叉预警④：`inkstone.pdf.export.v1` 判定合法，保持基线不阻断 | `scripts/fork-baseline.json` 的 `schema.rulings`、`scripts/gate-fork-schema.mjs` 的注释与分组输出、`tests/gate/schema/README.md` |
| 2 | schema 时间戳拆两类：可刷新（`openedAt`）校验在场 + ISO 合法 + 不得倒退；不可刷新（`addedAt` / `createdAt` / `finishedAt` / `appliedAt` / `rolledBackAt`）逐字段完全相等 | `scripts/gate-schema-compare.cjs`、`scripts/gate-schema.mjs`、`tests/gate-schema-compare.test.cjs` |
| 3 | 会话对外 DTO 省略字段不算契约丢字段：写成显式白名单，并真的比对 DTO 与落盘 schema | `scripts/gate-schema-compare.cjs` 的 `DTO_ALLOWED_OMISSIONS` |
| 4 | 证据包形态冻结 + 发版归档规则 | 本文件、`../README.md` |
| 5 | README「明确不做（不会被排期）」定稿，去掉待确认标记 | 根 `README.md` |
| 6 | 分叉预警②阈值：单 minor 净增 > 5 告警；半年后按真实数据复调 | `scripts/fork-baseline.json` 的 `description`、`tests/gate/schema/README.md`、本文件「发布记录必须包含的口径」 |
| 7 | Android 一致性不进 CI，不配自托管 runner | 本文件、设计文档第 7 节 |
| 8 | 语料来源字段硬校验；许可维持 MIT / Apache-2.0 / CC0-1.0；混排覆盖缺口如实记录 | `scripts/build-corpus.mjs`、`tests/corpus/README.md` 第 7 节 |
| 9 | 不补跑 `npm run test:desktop` 与 `tests/web/*.py` 全量 | 本文件「未跑项登记」 |

> 补充观察（需维护者知悉）：实测发现会话对外 DTO 除了 `folders[].addedAt`，还省略了 `version`（持久化格式标记，渲染层不读——已核实 `web/` 只读 `session.folders` 与 `session.recentDocs`）。按同一口径写进了白名单并附理由；若认为 `version` 也应对外暴露，撤掉这条白名单即可，门禁会立刻报错。

## 发布记录必须包含的口径

写 0.17.0 发布记录时，以下四条必须原样带上（见 `../README.md` 第 3 节）：

1. **分叉预警②**：阈值「单 minor 净增 > 5 处告警」，本版 `total=68 baseline=68 净增=0`，未超阈值；阈值半年后（2027-06 前后）按真实数据复调。
2. **语料覆盖缺口**：真实中英混排的公开文档只有 15 份（清单里标 `mixed-cjk-latin` 的公开件共 20 份，其中 5 份是英文上游文档里的弱混排，其余混排覆盖来自合成件）；**0.19 做 AI 评测时如需更多真实混排再定向补**。
3. **Android 真机口径**：三端一致性由维护者本机真机实跑，CI 口径为 `--skip-android`。
4. **未跑项**：`npm run test:desktop` 与 `tests/web/*.py` 全量未跑，理由见「未跑项登记」。

## 证据生成过程中的三处修正

第一版证据包生成之后，PR 的 CI 暴露了两个「本地跑绿、只有干净检出 / Windows 检出才红」的问题；随后在按裁定重跑证据时又暴露了第三个（真机采集）问题。三处均已修正：

1. Windows 检出（`core.autocrlf=true`）把 LF 语料转成 CRLF，sha256 失配 → 新增 `.gitattributes`（`tests/corpus/** -text`）。
2. `scripts/gate-consistency.mjs` 用 `createRequire(目录)` 解析依赖，干净检出里找不到 `playwright` / `electron` → 改为以 `ROOT/package.json` 为基准。
3. **真机 logcat 采集丢行**：设备 main 缓冲区默认只有 256 KiB，探针 200 行 JSON 加 Chromium 的 CONSOLE 重复转发行与系统噪声会把缓冲区写满，最早的 `001`–`023` 共 23 行被挤掉，而 DONE 仍报 200，门禁于是报「Android 端结果数 177 与语料 200 不一致」。改为**流式读 logcat**（按到达顺序消费，不依赖缓冲区容量，缓冲区调大只作兜底）；被截断或非合法 JSON 的行改为计数并如实报错，不再静默丢弃。修正后真机 200/200 一致，日志产物也从「多轮 dump 的重复行」变成每行只记一次。

三处都不改变探针口径、摘要定义或语料内容。**本目录下的各条证据是在这三处修正与九条裁定全部落地之后重新生成的**（含真机整条重跑），因此不再保留修正前的输出。

## 原始产物归档

发版时按 `../README.md` 第 2 节打包 `ink-leaf-evidence-v0.17.0.zip` 并挂到对应 tag 的 Release；本版尚未发版，原始产物暂由维护者本机保留，未归档。
