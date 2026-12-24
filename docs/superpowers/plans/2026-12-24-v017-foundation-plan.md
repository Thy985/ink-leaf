# 墨页 0.17「地基」执行计划

对应设计：`docs/superpowers/specs/2026-12-24-v017-foundation-design.md`
基线：`origin/main` @ `13ea060`；集成分支：`feat/v017-foundation`
编排：hub-and-spoke——主 agent 路由与验收，四个 WP 各占独立 worktree 与文件面

---

## 0. 里程碑

| M | 内容 | 出口 |
|---|---|---|
| M0 | 设计 + 计划 + 语料契约与构建脚本落在 `feat/v017-foundation` | 本地提交，基线门禁全绿 |
| M1 | 四个 WP 并行推进，各自按可验证单元本地提交 | 每个 WP 交付「分支 + 自验证记录 + 已知缺口」 |
| M2 | 集成到 `feat/v017-foundation`（cherry-pick，不 merge） | `npm run check` + `npm test` 全绿；四个门禁脚本可跑 |
| M3 | 真机 Android 一致性实跑 + 全套门禁跑一遍，产出证据包 | 证据包齐备 |
| M4 | 开 PR，写清产品层面价值、红线相邻改动、待拍板项 | PR 已开；**不 merge、不 tag** |

## 1. WP-A · 200 份语料

**目标**：`tests/corpus/` 下 200 份 Markdown，逐份可追溯来源与许可，覆盖 1.0 规范 3.1 的五类。

**文件面**：`tests/corpus/**`（含 `README.md` 契约、`MANIFEST.json`、`LICENSES.md`、`md/*.md`）。不改 `scripts/build-corpus.mjs`（M0 已定契约），若发现契约本身有问题 → 报告，不自行改。

**做法**：
1. 选公开可再分发来源（许可明确为 MIT / CC0 / CC-BY / CC-BY-SA / 公有领域），逐份记录来源 URL、许可、获取时间、sha256。
2. 不足 200 的部分用合成语料补缺，合成件标 `origin: "synthetic"` 并写明构造意图（覆盖哪类边界）。
3. 每份入库前过 PII/密钥扫描，命中即脱敏并计数。
4. 跑 `node scripts/build-corpus.mjs` 验证：200 份、id 唯一、sha256 匹配、类别覆盖达标、无 BOM、无 PII 命中。

**验收**：构建脚本退出码 0；清单里 200 条都有来源与许可；五类覆盖达下限。

## 2. WP-B · 三端块结构一致性（含 Android 真机）

**目标**：一条命令产出 Web / Electron / Android 三端对 200 份语料的 digest，并判定 100% 一致。

**文件面**：`tests/gate/consistency/**`、`scripts/gate-consistency.mjs`、`android/app/src/debug/**`、`android/app/src/main/java/com/inkleaf/android/MainActivity.java`（仅调试门控改动）。

**做法**：
1. 写 `probe.html` + `probe.js`（放 `tests/gate/consistency/`）：从 `/web/model.js` 导入 `parseBlocks`，按设计 3.1 算 digest，逐文件输出，结束置 `window.__PROBE_DONE__`。
2. 门禁自带静态服务：映射 `/web/*` 与 `/gate/*`。
3. Web 端：Node + Playwright 打开探针页，取结果写 `web.json`。
4. Electron 端：主进程脚本开窗口加载同一 URL，`executeJavaScript` 取结果写 `electron.json`。
5. Android 端：构建前把探针与语料快照拷进 `android/app/src/debug/assets/gate/`（生成物不入库）→ `gradlew assembleDebug` → `adb install -r` → `am start` 带 `inkleaf_probe` → `adb logcat` 采集 `INKLEAF-PROBE` 行 → 解析成 `android.json`。
6. 比对脚本：三端结果逐 id 比 digest / blocks / types，输出不一致清单，退出码非 0 即失败。

**自验证**：先用少量自造样本（放 `test-results/`，不入库）把三端链路跑通，再等集成后用真语料复跑。

**验收**：三端各自产出 200 条结果；不一致清单为空；Android 结果确实来自真机（证据里带设备序列号与 logcat 片段）。

**卡点如实报告**：Gradle 依赖、签名、assets 同步、adb 授权等任何阻碍，先报卡点与原始报错，再决定是否退回「脚本就绪 + 实跑待跟进」——**不许静默跳过**。

## 3. WP-C · 就地编辑 diff 断言

**目标**：证明每次就地编辑后源码 diff 只含预期行，无幽灵重排。

**文件面**：`tests/gate/inplace-diff/**`、`scripts/gate-inplace-diff.mjs`。

**做法**：
1. 先读既有 `tests/web/table_wysiwyg_test.py`、`inline_atomic_test.py`、`rich_blocks_test.py`，搞清真实编辑器的交互契约（怎么进就地编辑、怎么读回源码）。
2. Node + Playwright 驱动真实页面：喂文档（文件输入或既有测试通道）→ 执行编辑 → 读回源码（`body[data-ink-md]` 镜像）→ 行级 diff。
3. 覆盖：表格单元格改字、行列增删、列对齐切换、代码块、公式块、HTML 块（含显式源码子模式）、行内原子、普通段落/标题改字，以及「零编辑」用例。
4. 每个用例断言：变更行落在预期集合内、集合外逐字节未变、未编辑块 digest 不变。

**验收**：全部用例通过；任一用例出现集合外变更即判缺陷并如实报告（缺陷要报，不要改判据去迁就）。

## 4. WP-D · schema 门禁 + 分叉预警 + CI

**目标**：发布门禁脚本可跑；分叉预警四条进 CI。

**文件面**：`scripts/gate-schema.mjs`、`scripts/gate-fork-*.mjs`、`tests/gate/schema/**`、`.github/workflows/gates.yml`（新文件，不动 `ci.yml`）。

**做法**：
1. schema 门禁：合成满载 fixture → 经各 store 写入/清洗函数落盘 → 导出 → 空目录恢复 → 重新导出 → 逐字段深比较。`ai-provider.json` 只比字段名与是否已设置，不导出 key 明文。
2. 分叉预警 ①②④：先在现状上取基线；命中即报「现状已命中」并停手，不自行加白名单。
3. 写 `scripts/fork-baseline.json`（当前计数）与判据脚本。
4. 新增 `gates.yml`：PR 上跑 schema 门禁、分叉预警、Web↔Electron 一致性。Android 真机不进 CI（设计 4.6）。

**红线**：只读 schema，绝不改 schema；若必须改才能过 → 停手报告。

**验收**：三个脚本在干净检出上可跑；现状基线与判据都留档；CI 文件语法正确（`actionlint` 若可用则跑）。

## 5. 集成（M2）

1. 各 WP 分支的提交按文件面 cherry-pick 到 `feat/v017-foundation`（**不 merge**）。
2. `package.json` 补 npm 脚本（`gate:corpus`、`gate:consistency`、`gate:inplace-diff`、`gate:schema`、`gate:fork`、`gate:all`），`npm run check` 的 `node --check` 清单补入新脚本文件。
3. README 增「明确不做（不会被排期）」小节草案，标注待维护者确认。
4. 跑 `npm run check && npm test`；WP-B/C 触及 Electron 行为 → 加 `npm run test:desktop`。

## 6. 证据包与 PR（M3–M4）

- 证据包：`docs/superpowers/evidence/v0.17.0/`，每项一条命令 + 输出 + 时间戳 + 结论；含 `environment.txt`。
- PR 描述：先写产品层面价值（这版让什么变得可度量、可信任），再写门禁结果与未覆盖项，最后列红线相邻改动（Android 调试门控入口）与待拍板清单。
- **不 merge、不打 tag、不改 main。**
