# 语料契约（0.17 地基）

本目录是 1.0 规范 3.1 要求的「固定 200 份真实 Markdown 语料」。它被三端一致性门禁、就地编辑 diff 断言共同消费，因此**结构、命名、口径都是契约**，改动需走设计评审。

## 1. 目录布局

```
tests/corpus/
  README.md          本契约
  MANIFEST.json      200 条元数据（唯一事实来源）
  LICENSES.md        逐份来源与许可的人类可读清单
  md/NNN-slug.md     语料本体
  corpus.json        由 scripts/build-corpus.mjs 生成的快照（生成物，不入库）
```

## 2. 语料本体规则

- 编码 UTF-8，**禁止 BOM**（BOM 剥离属加载层口径，不进语料，见设计 6.1）。
- 行尾默认 LF；少数 CRLF 样本必须在清单里声明 `"lineEnding": "crlf"`，且文件确实含 CRLF。声明与实际不符即构建失败。
- 语料是**字节级 fixture**：`sha256` 与 `bytes` 都是契约的一部分。仓库根的 `.gitattributes` 用 `tests/corpus/** -text` 关掉了行尾转换——否则 Windows 检出（`core.autocrlf=true`）会把 LF 语料变成 CRLF，门禁直接红。**新增语料不要绕过这条规则。**
- 单份 ≤ 64 KiB，全库 ≤ 6 MiB。
- 必须能被 `web/model.js` 的 `parseBlocks` 解析出 ≥ 1 个非 `blank` 块。
- 文件名与 `id` 同名：`md/001-commonmark-emphasis.md` ↔ `id: "001-commonmark-emphasis"`；`id` 形如 `^[0-9]{3}-[a-z0-9-]+$`，全库唯一。

## 3. MANIFEST.json 结构

```json
{
  "version": 1,
  "entries": [
    {
      "id": "001-commonmark-emphasis",
      "file": "md/001-commonmark-emphasis.md",
      "origin": "public",
      "source": "markdown-it 14.3.3 — README.md（上游公开仓库文档，脱敏后入库）",
      "sourceUrl": "https://github.com/markdown-it/markdown-it",
      "sourceKind": "dependency-tree",
      "license": "MIT",
      "licenseUrl": "https://opensource.org/licenses/MIT",
      "retrievedAt": "2026-12-24",
      "categories": ["inline-marks", "emphasis-nesting"],
      "sha256": "<文件字节的 sha256，小写十六进制>",
      "bytes": 1234,
      "lineEnding": "lf",
      "redactions": 0,
      "notes": ""
    }
  ]
}
```

字段口径：

- `origin`：`public`（公开可再分发原文）或 `synthetic`（合成补缺）。合成件 `sourceUrl` **必须留空**（不得冒充公开来源）、**不得声明 `sourceKind`**，`source` 写构造意图（覆盖哪类边界），`license` 写 `CC0-1.0`（本项目自造，放弃权利）。
- `sourceUrl`：公开件**必须**给 `https://` 来源 URL（`http` 会被中间人改写，不算可复核来源）。指向仓库首页即可，具体文件写在 `source` 里——**不要求逐份回源存档**（2026-12-24 维护者裁定）。
- `sourceKind`：公开件**必须**声明来源种类，取值 `dependency-tree`（取自锁定依赖树里的上游文档）或 `network`（从网络抓取）。不声明就只能靠 `source` 文案里有没有版本号去猜，来源复核会变成人肉活。
- `license`：SPDX 标识。结构上认识的清单是 `MIT`、`Apache-2.0`、`BSD-3-Clause`、`CC0-1.0`、`CC-BY-4.0`、`CC-BY-SA-4.0`、`Unlicense`、`public-domain`，许可不明的来源一律不得入库。**但本版门禁默认只放行 `MIT` / `Apache-2.0` / `CC0-1.0`**（2026-12-24 维护者裁定维持此范围）；要扩范围须先经维护者确认，再显式加 `--allow-other-licenses`（开发期自测用，门禁不认）。
- `retrievedAt`：`YYYY-MM-DD`，必须是**真实存在的日历日**且**不得晚于今天**——抓取日期是来源可复核的一部分，写成未来日期或不存在的日期等于把来源信息变成噪声。
- `sha256` / `bytes`：对**入库后**的文件字节计算（脱敏会改字节，所以先脱敏再算）。
- `redactions`：正文中 `<REDACTED-类别>` 标记的个数，必须与实际出现次数一致。
- `categories`：至少一个，取值必须落在第 4 节的分类表内。

## 4. 分类表与覆盖下限

分类（`categories` 只能取这些值）：

`table-large` `table-align` `table-edge` `list-nested` `list-task` `math-block` `math-inline` `code-fence` `code-indented` `html-block` `quote` `heading` `heading-setext` `footnote` `linkdef` `hr` `mixed-cjk-latin` `inline-marks` `emphasis-nesting` `autolink` `image` `wikilink` `entity-escape` `unicode` `long-paragraph` `deep-nesting` `blank-heavy` `frontmatter` `crlf`

必须满足的覆盖下限（构建脚本会校验）：

| 维度 | 下限 | 结构校验 |
|---|---|---|
| `table-large` | ≥ 10 | 至少一个 `table` 块，行数 ≥ 8 且表头单元格 ≥ 4 |
| `list-nested` | ≥ 15 | 存在缩进 ≥ 2 的列表行，且存在缩进 ≥ 4 的列表行 |
| `math-block` | ≥ 8 | 存在 `type === 'math'` 的块 |
| `math-inline` | ≥ 8 | 存在行内 `$…$` |
| `code-fence` | ≥ 15 | 存在围栏代码块 |
| `code-indented` | ≥ 5 | 存在缩进式代码块 |
| `mixed-cjk-latin` | ≥ 25 | 至少一行同时含中日韩字符与拉丁字母 |

1.0 规范 3.1 点名的五类（大表格、嵌套列表、公式、代码块、中英混排）由上表兜住。

## 5. 脱敏规则（无豁免）

入库前扫描以下模式，**命中即必须脱敏**，把命中片段替换为 `<REDACTED-类别>` 并把 `redactions` 计数加一：

| 类别 | 模式 |
|---|---|
| `EMAIL` | 邮箱（域名属于 `example.com` / `example.org` / `example.net` / `*.example` / `localhost` / `invalid` / `test` 等保留域的除外） |
| `PHONE` | 中国大陆手机号 |
| `IDCARD` | 18 位身份证号 |
| `SECRET` | `sk-…`、`AKIA…`、`ghp_…`、PEM 私钥块 |
| `URLCRED` | URL 中带 `user:password@` |

公开可再分发原文**除脱敏外不改写**，以保持可追溯。扫描命中而未脱敏 → 构建失败，不设豁免开关。

## 6. 生成快照

```
node scripts/build-corpus.mjs            # 严格模式：必须 200 份且覆盖达标
node scripts/build-corpus.mjs --out <路径>   # 指定输出位置
node scripts/build-corpus.mjs --allow-partial  # 开发用：允许不足 200 份（门禁不认）
```

输出 `corpus.json`：

```json
{ "version": 1, "count": 200, "entries": [ { "id": "…", "text": "…" } ] }
```

键序固定、`id` 按清单顺序，供三端探针逐份消费。**门禁只认严格模式的产物。**

## 7. 本版裁定与已知覆盖缺口（2026-12-24 维护者拍板）

- **来源字段是硬校验**：`sourceUrl`（公开件必须 https）、`sourceKind`（公开件必须声明）、`retrievedAt`（真实日期且不晚于今天）、`sha256` / `bytes`（与文件字节一致）逐份校验，任何一份缺失或不实即构建失败。**不要求逐份回源存档**：来源 URL 指向仓库首页即可，具体文件写在 `source` 里。
- **许可范围维持 `MIT` / `Apache-2.0` / `CC0-1.0`**（本版实际分布：MIT 91、Apache-2.0 9、CC0-1.0 100）。扩范围需维护者确认。
- **公开件构成**：100 份公开件 = 82 份取自锁定依赖树中的上游文档（`sourceKind: dependency-tree`）+ 18 份从网络抓取的公开 GitHub README（`sourceKind: network`，其中 15 份是中文 / 中英混排仓库文档，3 份是英文仓库文档）。
- **已知覆盖缺口**：**真实中英混排的公开文档只有 15 份**——清单里标了 `mixed-cjk-latin` 的公开件共 20 份，其中 5 份是英文上游文档里的弱混排，其余混排覆盖来自合成件。这条缺口如实写进发布记录；**0.19 做 AI 评测时如需更多真实混排再定向补**。
