# 计划与实施记录：编辑器内核 · 视觉基建 / 结构 / 文案首屏（2026-12-08）

工作分支：`v015/kernel-visual`（worktree `.worktrees/k1-visual`，源自 `feat/v0.15-complete`
`659c24d`）。对应 issue #65 批次 2、3、5 + 输入层既有红（远程图片双击请求）。

设计稿：`docs/superpowers/specs/2026-12-08-kernel-visual-design.md`。

## 一、范围与完成度

| 项 | 批次 | 状态 | 证据 |
| --- | --- | --- | --- |
| 装饰 / 信息文字对比度 | 2 | 完成 | `tests/web/kernel_visual_test.py` 对比度两条用例；`web/styles.css` `--muted/--deco` |
| 点按目标 ≥32×32 | 2 | 完成 | 同套件「壳层 26 个可点目标全部 ≥32×32px」 |
| 标题阶梯锁定 | 2 | 完成 | 同套件「H1–H6 字号锁定为 [34,26,20,17,15.5,14]」 |
| 字体系统优先 + 补偿 | 2 | 完成（偏离留档） | 设计稿 §5；未随包分发二进制字体 |
| 默认窗口尺寸 | 3 | 完成 | `desktop/main.cjs:444` 1360×860 |
| 重做（备用）隐藏保留加速键 | 3 | 完成 | `desktop/main.cjs:435` `visible:false` + `CommandOrControl+Shift+Z` |
| 头部三层去重 | 3 | 部分完成 | 桌面隐藏顶栏文件动作 `web/app.js:2877`；OS 标题栏重复未剥离（见 §四） |
| 应用图标 | 3 | 不实现（留档） | `docs/superpowers/specs/2026-12-08-app-icon-draft.svg` 起点稿 |
| 首屏重写 | 5 | 完成 | `web/app.js:24` SAMPLE |
| 平台化快捷键 | 5 | 完成 | `web/app.js:17` `accelKey`，`web/app.js:2856` 渲染 |
| 空态给动作 / 隐藏 | 5 | 完成 | 页签隐藏 `web/app.js:2868`；AI 空态文案 `web/ai.js:310` |
| 侧栏营销块收敛 | 5 | 完成 | `web/index.html:39` 删段落 |
| 版本号单一来源复核 | 5 | 完成 | 旧首屏写死的 v0.9 / v0.2 已随重写移除 |
| 远程图片双击请求 | 输入层 | 完成 | `web/app.js:692` `requestImage()` 单请求；`v06_test.py` 全绿 |

## 二、实施要点

### 2.1 对比度

- `--muted` `#8b8e86`→`#63695b`（深色 `#9ba792`→`#a4b299`）；新增 `--deco:#797e70`
  （深色 `#8b977f`）。
- 信息性文字走 `--muted`，纯装饰英文标签 / 标语走 `--deco`；分类清单见设计稿 §2.2。
- 行内语法标记 `#9ca691`→`#74805f`（装饰 ≥3:1）。
- 对比度在页内用 WCAG 相对亮度公式求值，沿祖先链解析有效背景；不靠目测。

### 2.2 点按目标

工具栏按钮 29→32px、最小宽 28/30→32；大纲条目、页签、文件夹 / 工作区 / 查找条按钮、
AI / 搜索关闭钮、更多开关、条目删除 / 重命名钮、控制台折叠钮补 32px 最小尺寸。
移动端 44px 与工具栏 190px 上限规则未动。

### 2.3 标题阶梯

H2 23→26、H3 19→20；H1/H4/H5/H6 不变。契约锁死六个实际字号。

### 2.4 桌面外壳

- 默认窗口 1360×860，最小尺寸 760×520 不变。
- 「重做（备用）」`visible:false`，保留加速键；渲染层 `Ctrl/⌘+Shift+Z` 键盘路径兜底。
- 桌面隐藏顶栏新建 / 打开 / 保存；可达性：文件菜单 + `Ctrl+N/O/S/Shift+S`。

### 2.5 文案首屏

- SAMPLE 收成一句问候 + 一张中性小表 + 两条公式；「已支持」清单移出默认文档。
- `accelKey` 平台分流；Android 移除键帽。
- Web/Android 隐藏文件夹 / 工作区页签；AI 空态文案去语病、直说平台限制。
- 侧栏删 `<p>`，只留一行标语 + 草稿标签 + 版本行。

### 2.6 图片单请求

`requestImage()` 不再先 `new Image()` 探测；直接挂真实 `<img>`，`onload/onerror` 分流。
缓存命中快路径 `mountImage()` 与本地图片解析路径不变。

## 三、门禁实跑结果（本机，Linux Chromium 146，端口 4181）

| 门禁 | 结果 |
| --- | --- |
| `npm run check` | 通过（所列模块 `node --check` 全部 ok） |
| `npm test` | 285 例 / 284 通过 / 0 失败 / 1 跳过（与基线一致） |
| `npm run test:typing` | 7/7 通过 |
| `tests/web/v06_test.py` | 5/5 通过（含「点击后才加载」单请求用例） |
| `tests/web/mobile_test.py` | 13/13 通过 |
| `tests/web/smoke_test.py` | 15/15 通过 |
| `tests/web/advanced_test.py` | 17/17 通过 |
| `tests/web/toolbar_menu_test.py` | 10/10 通过 |
| `tests/web/compact_toolbar_test.py` | 12/12 通过 |
| 其余 web 套件 | console_mode 13、controls 退出 0、dual_view 13、immersive_api 7、inline_marker_decoration 16、inline_marker_map 11、inline_marker_stage1 14、inline_suggestion 9、issue52_contract 11、issue52 12、issues_16_30 7、multi_doc_state 11、proposals 4、task_history 7、task_runtime 11、v04 20、v05 18、v07 3、v08 5、v09 5，全部通过 |
| `xvfb-run -a npm run test:desktop` | ALL PASS 42；R1/R2/R3 因仓库无 `.env` 缺键 SKIP（预期） |

## 四、变异检查（先证明断言能红，再还原）

| 编号 | 变异项 | 预期 / 实测 | 还原 |
| --- | --- | --- | --- |
| M1 | `requestImage()` 改回旧的 `Image` 探测 + `mountImage` 双请求 | v06 网络图片用例红：`assert len(hits) == 1` 得到 `[1, 1]` | 已还原，v06 5/5 绿 |
| M2 | `--muted` 改回 `#8b8e86` | 对比度用例红：8 处信息性文字 3.05–3.30 <4.5 | 已还原 |
| M3 | 工具栏按钮 32→29、最小宽 32→28 | 点按目标用例红：19 个按钮高 29px | 已还原 |
| M4 | H2 字号 26→23 | 标题阶梯用例红：实测 `[34,23,20,17,15.5,14]` ≠ 锁定值 | 已还原 |
| M5 | 侧栏 `.sidebar-note` 重新加回 `<p>` | 营销块用例红：`noteParagraphs == 1` | 已还原 |
| M6 | Web 端 `accelKey` 强制为 `⌘` | 快捷键用例红：`['⌘ O','⌘ S','Esc']` 含 ⌘ | 已还原 |

## 五、未完成 / 留待拍板

1. **应用图标**：需二进制 `.ico/.icns/.png`，推送通道不支持二进制，本轮不实现。起点 SVG 已附；
   后续需导出多尺寸位图并回填 `package.json` / electron-builder 配置。
2. **随包字体子集**：同受二进制通道限制，本轮走系统字体优先 + 字号 / 字重补偿；是否改走
   随包分发子集需维护者拍板（设计稿 §5）。
3. **OS 标题栏 vs 顶栏品牌名重复**：本轮只去重了文件动作；原生标题栏（`初见.md・墨页`）
   与顶栏品牌 / 文件名的重复属 OS 窗口标题行为，未进一步剥离。
4. **首屏样本表 / 公式占位**：保留 1 表 2 公式仅为满足 `tests/desktop-e2e.cjs:67` 启动期
   锁定；若放宽该断言，首屏可收成真正空白纸。需要改的断言原文见 §七。
5. **macOS / Android 文案分支**：本机 Linux 只实测到 Ctrl 分支；⌘ 与无键盘分支走代码路径，
   未在对应真机 / 系统跑过。

## 六、红线自检

- 未改桥接白名单、`validXxx` 校验、`isTrusted`、写盘语义、AI 提案制；
- 未改 `web/agent-panel-state.js` 断点常量；未碰 preload、渲染层安全过滤、文件写入保留逻辑；
- 未新增桥接动作；未改 `package.json` 版本号；未推二进制；
- `web/styles.css` 仅原地改既有规则，未在末尾追加新段；
- 未修改受保护共享文件（`AGENTS.md`、`.github/workflows/*`、`tests/desktop-e2e.cjs`、
  `tests/web-typing.cjs`、`README.md`、`docs/windows.md` 等）。

## 七、需要集成时统一登记 / 处理的清单

### 7.1 新增网页契约套件

- 套件名：`tests/web/kernel_visual_test.py`
- 结果文件：`test-results/web/kernel-visual-results.json`
- 无新增 `web/` 运行期模块（改动都在既有 `app.js / ai.js / styles.css / index.html`）。

### 7.2 需要写入 `.github/workflows/web.yml`

第 64 行套件枚举列表追加 `kernel_visual`（当前列表为显式罗列，不跑通配）：

```diff
-          for test in smoke advanced controls v04 v05 v06 v07 v08 v09 issues_16_30 issue52 issue52_contract inline_marker_stage1 inline_marker_decoration immersive_api multi_doc_state dual_view proposals task_runtime task_history mobile; do
+          for test in smoke advanced controls v04 v05 v06 v07 v08 v09 issues_16_30 issue52 issue52_contract inline_marker_stage1 inline_marker_decoration immersive_api multi_doc_state dual_view proposals task_runtime task_history mobile kernel_visual; do
```

> 备注：`compact_toolbar / toolbar_menu / console_mode / inline_marker_map / inline_suggestion /
> issue52` 等既有套件同样不在该枚举内，属历史遗留，本轮未一并改动。

### 7.3 可能需要放宽的既有断言（本轮未改该文件）

`tests/desktop-e2e.cjs:67`：

```js
assert.equal(await page.locator('.block-preview table').count(),1);assert.equal(await page.locator('.katex').count(),2);
```

首屏若将来收成真正空白纸，这两条启动期样本数量断言需同步放宽或改为加载固定夹具后再断言。
本轮保留 1 表 2 公式，该断言仍通过。

### 7.4 `AGENTS.md` / `package.json`

- `AGENTS.md`：无需新增红线条目；若要沉淀，可补一条「装饰性英文标签按 3:1、信息性文字按
  4.5:1，分类见视觉设计稿 §2.2」。
- `package.json`：本轮未改版本号、未加脚本；新 Python 套件不进 `npm test`（既有 web 套件也不进）。
- 应用图标与字体子集待后续轮次回填 build 配置。
