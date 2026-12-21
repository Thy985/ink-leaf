# ink-leaf DOCX 编辑技术验证（spike）

目标：验证在 ink-leaf 的 Electron 沙箱窗口里，用 `@docx-editor.dev/core@2.46.0` + Vue 适配器离线打开、编辑、保存 `.docx` 是否可行。**这不是产品代码，不接入主应用。**

## 结论（2026-12-21）

可行，建议进入桌面端 MVP；但先明确只做基础编辑，不包含修订/批注（Pro 付费包）。

| 验证项 | 结果 |
|---|---|
| 离线打开中文 DOCX | 通过；标题、正文、加粗、表格渲染正常 |
| 中文输入与撤销重做 | 通过；键入、Ctrl+Z、Ctrl+Shift+Z 正常 |
| 保存并重新打开 | 通过；`word/document.xml` 保留编辑，回读显示正确 |
| 无外部网络请求 | 通过；仅请求本机资源（浏览器测试为 127.0.0.1，Electron 为 `ink-docx://`） |
| Electron 沙箱窗口 | 通过；Electron 44 / Chromium 152，`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false` |
| 自定义协议离线加载 | 通过；`protocol.handle('ink-docx')` + `net.fetch(file:)`，不依赖 HTTP 服务 |
| 字体告警 | 无可见字体缺失告警；中文使用 `cjkFonts()`，字体为 Noto Sans CJK JP 地区字形，正式产品应换中文地区字体 |
| 许可 | 核心/适配器 Apache-2.0；字体 Apache-2.0 + OFL-1.1；修订/批注/协同/自动化 API 需 Pro（$500/月） |

## 实测体积与性能

- `dist/` 总计 **33.4 MiB**：JS 6.92 MiB（主 chunk 5.80 MiB，gzip 1.87 MiB）、CSS 0.25 MiB、字体 25.79 MiB（30 个文件）、wasm 0.42 MiB。
- 中文 CJK 字体单文件 **16.47 MiB**。
- 首屏本机加载约 **1.26 s**；小样本共传输 27.3 MiB（本机 HTTP 无 gzip）。
- Chromium JS heap 约 **193 MiB**（小样本，需在真实大文档上复测）。
- 样本加载后 DOM 约 529 个节点，1 页可编辑区域。

## 运行

```bash
cd spike/docx-editor
npm ci
npm run smoke:browser   # 需要 Playwright + Chromium；默认 /usr/local/bin/chromium
# 先在仓库根目录 npm ci 以提供 Electron；Linux 无桌面环境用 xvfb
npm run smoke:electron
```

## 尚未验证 / 进入 MVP 前必须补

1. 真实文档语料：中文公文、简历、合同、复杂表格、图片、公式、页眉页脚、目录域、修订文档各若干份。
2. 文件名/保存冲突、原子写、备份、崩溃恢复、关闭前脏状态确认。
3. 超出 `OoxmlPackageLimits`、ZIP 膨胀、外部关系链接不访问、`.docm` 拒绝。
4. Windows 安装包实测和 Windows 中文字体/输入法。
5. 中文地区字体（如 Noto Sans CJK SC）自行打包，替换默认的 JP 字形回退。
6. 若需要修订/批注，评估 `@docx-editor.dev/pro` 授权（$500/月）或砍掉该能力。
