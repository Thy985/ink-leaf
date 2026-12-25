# 开发文档

面向协作者与维护者：目录结构、测试与构建、回归说明、CI 与发布流程。面向使用者的介绍见根目录 [README.md](../README.md)。

## 目录结构

- `web/`：共享编辑器、文档模型和渲染入口 `renderer.js`。
- `desktop/`：Electron 窗口、原生菜单、受限 IPC 和本地文件层。
- `scripts/build-web.mjs`：由锁定依赖生成 `web/vendor/`，包含渲染器、公式样式、字体和上游许可文本。该目录不纳入 Git。
- `tests/`：文件层、桌面集成、原生键盘与网页回归。
- `docs/windows.md`：桌面文件行为、快捷键与已知限制。
- `licenses/`：原有第三方告知文本，保留其原始版权与许可。

## 测试与构建

```sh
npm run check
npm test
npm run build:web
npm run test:desktop
npm run build:win
```

Windows 安装包和便携包输出到 `dist/`。当前未配置代码签名；源码提交不含安装器、发布产物或预生成图标，打包使用 Electron 默认图标。Windows 构建建议在 Windows 主机完成；跨平台构建可能另需 Wine 等工具。

要让桌面版「帮助 → 检查更新」能自动安装，GitHub Release 的资产名必须以 `-Setup.exe` 结尾（electron-builder 已按 `Inkstone-${version}-Windows-${arch}-Setup.exe` 命名），并覆盖当前架构。资产带 sha256 `digest` 时，应用下载后校验完整性、不匹配则丢弃安装包；没有 `digest` 时跳过校验。发布里没有匹配当前平台的安装包时，界面只提示「发现新版本」但不会引导下载。

Linux 无图形会话时运行桌面测试：`xvfb-run -a npm run test:desktop`。原生 X11 键盘回归另需 `xdotool`，命令为 `xvfb-run -a npm run test:keyboard`，这不等同于 Windows 键盘和输入法验证。

网页回归需 Python Playwright 与 Chromium。先执行 `python3 -m pip install -r tests/web/requirements.txt`，安装 Playwright Chromium（`python3 -m playwright install chromium`），保持 `npm run start:web` 运行，再分别执行：

```sh
python3 tests/web/smoke_test.py
python3 tests/web/advanced_test.py
python3 tests/web/controls_test.py
python3 tests/web/v04_test.py
python3 tests/web/v05_test.py
python3 tests/web/v06_test.py
python3 tests/web/v07_test.py
python3 tests/web/v08_test.py
python3 tests/web/v09_test.py
```

可用 `CHROMIUM_PATH` 指定浏览器、`INKSTONE_WEB_URL` 指定测试网址。测试输出在忽略目录 `test-results/`，不进入源码提交。

## Android 回归

- 工程结构与运行前置：[android.md](android.md)；真机输入法走查清单：[ime-checklist.md](ime-checklist.md)。
- 触屏模拟回归运行 `npm run test:mobile`（需本地网页服务，可用 `CHROMIUM_PATH` 指定浏览器）；模拟事件不等于真实中文输入法测试。

## 持续集成与发布

仓库自带五份 GitHub Actions 工作流：

- `.github/workflows/ci.yml`：推送到 `main` 或对其发起 PR 时，在 ubuntu 上跑 `check` / `npm test` / `build:web`，在 windows 上跑桌面端 Electron 回归（`npm run test:desktop`，结果归档到 `test-results/`），并验证 Linux 打包。
- `.github/workflows/web.yml`：在 ubuntu 上用 Python Playwright + Chromium 跑 `tests/web/` 下的全部网页回归；本地 `http.server` 已预先起好，自带服务器的用例会探测到并复用。
- `.github/workflows/gates.yml`：0.17 地基门禁——语料校验、schema 往返（主进程面 + 渲染层 localStorage）、分叉预警、Web ↔ Electron 一致性与就地编辑 diff；静态作业跑 ubuntu，桌面作业跑 windows-latest，与 `ci.yml` 互不覆盖。
- `.github/workflows/pages.yml`：把 `npm run build:site` 产出的 `dist/site/` 用 `wrangler pages deploy` 直传到 Cloudflare Pages 项目 `ink-leaf`。推送到 `main` 为生产部署，推送到其他分支或同仓库 PR 为预览部署；fork 来的 PR 和标签推送会跳过。
- `.github/workflows/release.yml`：推送 `v*` 标签时在 windows 上执行 `npm run build:win`，把 `dist/*-Setup.exe` 与 `dist/*.zip` 作为资产发布到 GitHub Release，并在发布说明里列出网页版地址、提交与 SHA-256 校验表。

发布前需要在 GitHub 仓库设置里允许工作流写权限：Settings → Actions → General → Workflow permissions 选择 **Read and write permissions**，否则 `release.yml` 无法创建 Release（工作流文件里已声明 `contents: write`，但仓库级开关优先）。标签建议与 `package.json` 的 `version` 对应，例如 `version` 为 `0.13.0` 时打 `v0.13.0`，这样应用内「帮助 → 检查更新」才能正确比对版本号。

Cloudflare Pages 项目 `ink-leaf` 需要选择「外部 CI/CD / Direct Upload」构建方式，并在仓库 Secrets 里配置 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`。还要确认该项目的生产分支是 `main`：Cloudflare 以分支名区分生产部署与预览部署，若生产分支被设成别的名字，`pages.yml` 对 `main` 的部署会落到预览而不是正式站点。
