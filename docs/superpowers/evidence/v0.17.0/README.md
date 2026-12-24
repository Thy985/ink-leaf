# 0.17「地基」证据包

对应规范：`docs/superpowers/specs/2026-12-24-inkstone-1.0-standard.md`（下称 1.0 规范）
对应设计：`docs/superpowers/specs/2026-12-24-v017-foundation-design.md`
生成时间：2026-12-24（各条目的精确时间戳写在各自文件里）

每一条都是「一条命令 + 一段输出 + 一个时间戳 + 一个结论」。签字签在证据包上，不签在演示上（1.0 规范 5.4）。

## 索引

| # | 门禁项 | 规范条款 | 命令 | 结论 | 文件 |
|---|---|---|---|---|---|
| 1 | 200 份语料入库校验 | 3.1 / 5.1 | `node scripts/build-corpus.mjs` | 200 份通过份数、覆盖下限、sha256、行尾与 PII 扫描 | `01-corpus.txt` |
| 2 | schema 全量导出 → 空环境恢复 → 逐字段比对（主进程面） | 2.3 / 5.1① | `node scripts/gate-schema.mjs` | session / tasks / changesets / provider 往返一致 | `02-schema-main.txt` |
| 3 | schema 往返（渲染层 localStorage） | 2.3 / 5.1① | `node scripts/gate-schema-localstorage.mjs` | 14 个键往返一致，恢复后应用可正常读回 | `03-schema-localstorage.txt` |
| 4 | 分叉预警 ①②④ | 11.2 | `node scripts/gate-fork-converters.mjs` / `gate-fork-platform.mjs` / `gate-fork-schema.mjs` | ① 无越界；② 净增 0（阈值 5）；④ 仅基线已有命中 | `04-fork-warnings.txt` |
| 5 | 200 份 MD 三端块结构 100% 一致（含 Android 真机） | 3.1 / 5.1② / 11.2③ | `node scripts/gate-consistency.mjs` | Web 200 / Electron 200 / Android 200，digest 全同 | `05-consistency-three-ends.txt` |
| 6 | 就地编辑后源码 diff 只含预期行 | 3.1 / 5.1③ | `node scripts/gate-inplace-diff.mjs` | 20/20 用例通过，无幽灵重排 | `06-inplace-diff.txt` |
| 7 | 机器门（语法 + 单测） | AGENTS.md 验证闭环 | `npm run check` + `npm test` | 全绿 | `07-unit-gates.txt` |

环境与版本见 `environment.txt`（含 adb 设备序列号、机型、系统版本、JDK、Node/Electron/Playwright 版本、生成时的提交号）。

## 口径说明

- **证据包形态是本版的可执行默认**（1.0 规范 13.3 开放问题）：纯文本、随分支入库、每项一条命令与输出；原始大 JSON（三端逐条结果、logcat 全文、就地编辑用例结果）留在 `test-results/`（已 gitignore），不入库。
- **`environment.txt` 里的提交号是证据生成时点**；证据包文件本身在其后单独提交，所以它不等于最终提交号。
- **Android 真机一致性不在 CI**（CI 没有设备，设计 4.6）：本包的 Android 结果来自真机实跑，`05` 里带设备序列号与 logcat 摘录。
- **本版未跑的门禁**：`npm run test:desktop` 与 `tests/web/*.py` 全量套件——本版没有改动 `web/` 共享层与 Electron 应用行为（唯一触及生产代码的是 Android `MainActivity` 的调试门控入口），按 AGENTS.md 的门禁分级不属必跑。**如维护者希望补跑，请在合并前告知。**
- **未纳入 schema 往返的范围**：`sessionStorage`（会话级、退出即失）、`recovery.json`（未保存正文草稿，由编辑器流水线下次会话重建）。理由见设计 4.4。

## 证据生成后的两处修正（本地结论不变）

证据包生成之后，PR 的 CI 暴露了两个「本地跑绿、只有干净检出 / Windows 检出才红」的问题，均已修正：

1. Windows 检出（`core.autocrlf=true`）把 LF 语料转成 CRLF，sha256 失配 → 新增 `.gitattributes`（`tests/corpus/** -text`）。修正后本地 `node scripts/build-corpus.mjs` 复跑退出码 0。
2. `scripts/gate-consistency.mjs` 用 `createRequire(目录)` 解析依赖，干净检出里找不到 `playwright` / `electron` → 改为以 `ROOT/package.json` 为基准。修正后本地 `--skip-android` 复跑通过（Web 200 / Electron 200 一致），CI 的 Web↔Electron 作业也转绿。

两处都只影响依赖与行尾的解析口径，不改变探针、摘要定义或语料内容。修正后已**连真机整条重跑一遍**（`05-consistency-three-ends.txt` 末尾的「修正后复跑」段：Web 200 / Electron 200 / Android 200，退出码 0）。

## 待维护者拍板（与本证据包相关）

1. 分叉预警 ④ 的基线命中 `inkstone.pdf.export.v1` 是否算「为转换器特殊照顾的字段」。
2. schema 门禁对时间戳字段只校验在场与 ISO 合法、不比对具体值，口径是否够严。
3. 会话公共 DTO 剥离 `addedAt`（落盘仍在）是否算对外契约丢字段。
4. 证据包是否就按本形态（位置、是否入库）冻结。
