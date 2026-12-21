'use strict';

// 公式栅格化：由主进程注入 Electron 的 BrowserWindow 构造器，本模块自身不 require electron，
// 以便在纯 Node 下用假窗口做单测。安全取舍：窗口隐藏、沙箱、隔离上下文、关闭节点集成；
// 会话层只放行 file: / data:，拦截一切其它请求；拒绝弹窗与导航；用完即销毁并清理临时文件。

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

// 只有本地文件与内嵌数据 URL 允许进入渲染进程，其余请求一律取消，保证离线不联网。
const ALLOWED_URL = /^(file:|data:)/i;

/**
 * @param {object} args
 * @param {string} args.html      已带 data-ink-formula 标记的完整 HTML
 * @param {Array<{index:number, tex:string, display:boolean}>} args.items
 * @param {Function} args.BrowserWindow  由主进程注入的 Electron BrowserWindow 构造器
 * @param {string} args.tempDir   写入临时 HTML 的目录
 * @returns {Promise<Array<{index:number, png:Buffer, width:number, height:number}>>}
 */
async function rasterizeFormulas({ html, items, BrowserWindow, tempDir }) {
  if (typeof BrowserWindow !== 'function') throw new Error('缺少 BrowserWindow 构造器');
  if (typeof tempDir !== 'string' || !tempDir) throw new Error('缺少临时文件目录');
  if (!Array.isArray(items)) return [];

  const results = [];
  const tempFiles = [];
  let win = null;
  let session = null;

  try {
    const stamp = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    const tmpHtml = path.join(tempDir, `ink-docx-formula-${stamp}.html`);
    // 临时 HTML 含正文与公式，与 PDF 导出的临时文件同口径，仅当前用户可读写。
    await fsp.writeFile(tmpHtml, html, { encoding: 'utf8', mode: 0o600 });
    tempFiles.push(tmpHtml);

    // 必须使用独立的 temp: 分区会话：webRequest 过滤器挂在 Session 上、不随 webContents
    // 销毁。若回落到默认会话，导出结束后「只放行 file:/data:」的残留过滤器会误 cancel
    // 主窗口后续加载的远程图片。temp: 前缀的临时会话随窗口关闭一并销毁。
    win = new BrowserWindow({
      show: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: `temp:ink-docx-formula-${stamp}`,
      },
    });

    session = win.webContents.session;
    session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !ALLOWED_URL.test(details.url) });
    });
    // 禁止目标页面弹出新窗口；禁止当前页跳转，避免 HTML 内链接把导航带出本地上下文。
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());

    await win.webContents.loadFile(tmpHtml);

    for (const item of items) {
      try {
        const rect = await win.webContents.executeJavaScript(
          `(() => { const el = document.querySelector('[data-ink-formula="${item.index}"]'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`
        );
        if (!rect || !(rect.width > 0) || !(rect.height > 0)) continue;
        const image = await win.webContents.capturePage(rect);
        const png = Buffer.from(image.toPNG());
        results.push({ index: item.index, png, width: Math.round(rect.width), height: Math.round(rect.height) });
      } catch {
        // 单张失败只跳过该条：返回数组缺该 index，由调用方把对应公式降级为纯文本。
      }
    }
    return results;
  } finally {
    // 无论成功还是中途抛错：先卸载会话过滤器（兜底，防止临时会话回收前残留拦截），
    // 再销毁窗口、清理临时文件，避免残留进程、磁盘文件或会话级请求拦截。
    if (session && session.webRequest) {
      try { session.webRequest.onBeforeRequest(null); } catch { /* 会话已回收时忽略 */ }
    }
    if (win && !win.isDestroyed()) win.destroy();
    for (const file of tempFiles) {
      await fsp.unlink(file).catch(() => {});
    }
  }
}

module.exports = { rasterizeFormulas };
