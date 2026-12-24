# 三端块结构一致性门禁（0.17 地基 · WP-B）

一条命令产出 Web / Electron / Android 真机三端对同一语料快照的块结构摘要，并逐 id 比对
`digest / blocks / types`，任一不一致即退出码非 0。

## 度量口径

与设计 `docs/superpowers/specs/2026-12-24-v017-foundation-design.md` 3.1 逐字一致：

- `canonical = JSON.stringify(parseBlocks(text))`（`previous` 不传，默认空数组）
- `digest = sha256(utf8(canonical))` 小写十六进制
- 另记 `blocks = 块数`、`types = 各 type 计数`

探针只从应用自己的 `web/model.js` 导入 `parseBlocks`，不复制第二份解析器。Node 侧用
`node:crypto` 按同一口径复算一遍做交叉校验（`nodeMismatches`）。

## 目录与产物

- `probe.html` / `probe.js`：浏览器侧探针（Web、Electron、Android 共用一份）。
- `electron-main.cjs`：Electron 离屏窗口引导脚本（沙箱、上下文隔离、无 Node 集成）。
- `lib.mjs`：静态服务、语料加载、比对、子进程等 Node 侧共享逻辑。
- 结果落到 `test-results/v017/consistency/`：`web.json`、`electron.json`、`android.json`、
  `android.log.txt`（真机 logcat 原始摘录）、`report.json`。

## 运行

```bash
# 全量三端（含 Android 真机）
node scripts/gate-consistency.mjs

# 只跑 Web ↔ Electron（CI 阻断路径，无需设备）
node scripts/gate-consistency.mjs --skip-android

# 指定语料快照 / 输出目录 / 设备
node scripts/gate-consistency.mjs --corpus tests/corpus/corpus.json --out test-results/v017/consistency --device USFBB23621200619
```

常用开关：`--skip-web`、`--skip-electron`、`--skip-sync`、`--port <n>`、`--android-timeout <sec>`。

## Android 真机链路

1. 确认 `android/app/src/main/assets/www/model.js` 存在（缺失时脚本自动跑
   `scripts/sync-android.mjs` 拷贝步骤；完整 web 产物由 `npm run sync:android` 生成）。
2. 探针与语料快照拷进 debug source set `android/app/src/debug/assets/gate/`（生成物，已 gitignore）。
3. `gradlew :app:assembleDebug` → `adb install -r` → 带 `--ez inkleaf_probe true` 冷启动。
4. 采 `adb logcat` 中 `INKLEAF-PROBE` 行，逐文件一行解析为 `android.json`。

探针入口仅在「调试构建（`FLAG_DEBUGGABLE`）+ intent extra `inkleaf_probe`」双条件下生效；
正式包与正常启动路径不改动。探针不注册任何桥接动作，结果只经 `console.log` → logcat。

## 环境约定

- adb：`INKLEAF_ADB` 覆盖，默认 `D:\Android\Sdk\platform-tools\adb.exe`
- 设备：`INKLEAF_DEVICE` 覆盖，默认 `USFBB23621200619`
- JDK：`JAVA_HOME` 覆盖，默认 `C:\Users\lenovo\.jdks\jdk-21.0.2`
- SDK：`ANDROID_HOME` 覆盖，默认 `D:\Android\Sdk`
