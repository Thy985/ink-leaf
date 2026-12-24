# 就地编辑 diff 断言门禁（WP-C · 0.17 地基）

对应设计：`docs/superpowers/specs/2026-12-24-v017-foundation-design.md` 4.3；判据来自
1.0 规范 3.1 第二条——每次 WYSIWYG 就地编辑后，源码视图 diff **只包含预期行改动**；
出现「幽灵重排」即判缺陷。

## 运行

```
node scripts/gate-inplace-diff.mjs
```

- 自带静态服务，服务仓库 `web/` 目录，不依赖外部 `npm run start:web` 是否在跑；
- Node + Playwright 驱动**真实页面**（`web/index.html`），不是只测 `model.js` 纯函数；
- 不引入新依赖（仅仓库既有 `playwright` 与 node 内置模块）；
- `web/vendor/` 缺失时先跑 `node scripts/build-web.mjs` 生成渲染产物（不执行 `npm install`）；
- 退出码非 0 即门禁失败；结果摘要写 `test-results/inplace-diff/results.json`（该目录 gitignore）。

## 断言模型（每个用例三件事）

1. **变更行落在预期集合内**：用例显式给出 `expectedAfter` 全文；行级 LCS diff 算出的
   新增/删除行必须落在「前 → 预期后」的 diff 集合内，集合外出现新行/删除行即失败。
2. **集合外逐字节未变**：LCS 匹配上的行逐字节相同；未匹配区域仅限预期块。
3. **未编辑块摘要不变**：`parseBlocks(text)`（不传 `previous`）逐块比对，
   `digest = sha256(utf8(JSON.stringify(block)))` 小写十六进制；整篇摘要口径与一致性门禁
   逐字相同：`canonical = JSON.stringify(parseBlocks(text))`。

零编辑用例额外断言：整篇文档的块结构摘要与进入编辑前完全一致。

## 覆盖面

| 面 | 用例 |
|---|---|
| 表格单元格改字 | 数据格、表头格 |
| 表格结构命令 | 下方插行、删行、右侧插列、删列、列对齐切换、末行 Enter 补空行 |
| 代码块 | 正文改字、Enter 换行 + Tab 缩进新增一行 |
| 公式块 | `$$` 正文改字、`\[\]` 定界符保留 |
| HTML 块 | 显式源码子模式替换文本 |
| 行内标记 | 段落内强调 / 行内代码 / 链接同行行尾输入；粗体原子内部键入 |
| 普通段落 / 标题 | 段落行尾输入、标题改字 |
| 零编辑 | 段落、表格点格、HTML 源码子模式 Esc、代码块点击进入后失焦 |

## 目录

- `harness.mjs`：静态服务、Playwright 驱动封装、行级 diff、块摘要计算、交互选择器。
- `cases.mjs`：用例定义（输入文档、预期后全文、被编辑块谓词、编辑动作）。
- 入口：`scripts/gate-inplace-diff.mjs`。

## 新增用例

在 `cases.mjs` 追加一个对象：`before`（原始 Markdown）、`expectedAfter`（预期源码全文，
零编辑用例传 `null`）、`editedMatch`（定位被编辑块的谓词，**只圈住真正改动的块**，
其余块才会被摘要比对）、`edit`（经 `ctx.page` / `ctx.helpers` 执行真实交互）。
