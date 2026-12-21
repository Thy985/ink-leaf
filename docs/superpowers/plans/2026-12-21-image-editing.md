# 墨页文档内图片编辑能力（第一切片）· 实施计划

日期：2026-12-21
设计稿：`docs/superpowers/specs/2026-12-21-image-editing-design.md`
分支：`feat/image-editing-1221`

## 步骤

1. **纯函数与单测**：`web/model.js` 新增 `scanImageRanges`；`web/model.test.js` 补用例。
2. **桌面文件层**：`desktop/files.cjs:writeImageFile` 支持可选前缀（默认「粘贴图片」）；`tests/files.test.cjs` 补前缀与已有断言不回归。
3. **桥接**：`desktop/preload.cjs` 新增 `pickImages(multiple)` / `saveImage(bytes)` 与校验；`desktop/main.cjs` 新增 `desktop:pickImages` / `desktop:saveImage` 处理器、菜单「插入图片…」；`desktop/image-preview.cjs:readImageDocument` 支持 `maxBytes` 选项供 5 MB 校验；`tests/image-viewer-bridge.test.cjs` 补一致性、菜单与写盘用例。
4. **渲染层**：`web/app.js` 图片卡片动作按钮（放大 / 替换 / 删除）、替换与删除的区间编辑、桌面插入流程、灯箱另存为动作；`web/styles.css` 动作栏样式；`web/image-viewer.js` + `web/image-viewer.css` 宿主动作扩展点。
5. **文档**：`README.md`、`docs/windows.md` 同步入口、边界与口径。
6. **验证**：`npm run check`、`npm test`；`npm run test:desktop`；Web Playwright 测试如环境可用则跑。
7. **提交与 PR**：Conventional Commits（中文摘要），推送分支并开 PR，不 merge。