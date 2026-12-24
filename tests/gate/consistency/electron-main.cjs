'use strict';
// Electron 端探针引导脚本（0.17 地基门禁）。
// 由 electron 二进制直接拉起：创建一个离屏 BrowserWindow 加载与 Web 端同一个 http 探针 URL，
// 等 window.__PROBE_DONE__ 后读回 __PROBE_RESULTS__ 落盘，再退出。
// 渲染层不开 Node 集成、保持上下文隔离与沙箱，姿势与正式应用一致。
// 注意：探针 URL 与产物路径走环境变量传入，不放命令行参数——Electron 会把 http:// 形态的
// argv 当成要打开的链接，导致引导脚本不执行（实测退出码 -1）。
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');

const probeUrl = process.env.INKLEAF_PROBE_URL;
const outFile = process.env.INKLEAF_PROBE_OUT;
if (!probeUrl || !outFile) {
  console.error('usage: 设 INKLEAF_PROBE_URL 与 INKLEAF_PROBE_OUT 后启动 electron 本脚本');
  process.exit(2);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      javascript: true,
    },
  });
  win.webContents.on('did-fail-load', (_event, code, description) => {
    console.error('[electron-probe] did-fail-load', code, description);
  });
  win.webContents.on('pageerror', (error) => {
    console.error('[electron-probe] pageerror', String(error));
  });

  await win.loadURL(probeUrl);
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => {' +
    '  const t = setInterval(() => { if (window.__PROBE_DONE__) { clearInterval(t); resolve(); } }, 50);' +
    '})',
    true,
  );
  const results = await win.webContents.executeJavaScript('window.__PROBE_RESULTS__', true);
  fs.writeFileSync(outFile, JSON.stringify({ version: 1, host: 'electron', results }, null, 2), 'utf8');
  app.quit();
}).catch((err) => {
  console.error('[electron-probe] fatal', err);
  app.exit(1);
});
