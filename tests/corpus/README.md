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
      "source": "CommonMark Spec 0.31.2 §6.2 example 350",
      "sourceUrl": "https://spec.commonmark.org/0.31.2/#example-350",
      "license": "CC-BY-SA-4.0",
      "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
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

- `origin`：`public`（公开可再分发原文）或 `synthetic`（合成补缺）。合成件 `sourceUrl` 留空，`source` 写构造意图（覆盖哪类边界），`license` 写 `CC0-1.0`（本项目自造，放弃权利）。
- `license`：SPDX 标识。**只接受** `MIT`、`Apache-2.0`、`BSD-3-Clause`、`CC0-1.0`、`CC-BY-4.0`、`CC-BY-SA-4.0`、`Unlicense`、`public-domain`。许可不明的来源一律不得入库。
- `retrievedAt`：`YYYY-MM-DD`。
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
