'use strict';

// Word（.docx）导入 / 导出桥接口径一致性用例。
// preload 在沙箱里不能 require 本地文件，所以校验与 main.cjs 各写一份；这里用同一组输入
// 锁两边结论必须相同（手法同 tests/task-runtime.test.cjs），改一处必须改另一处。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const EventEmitter = require('node:events');
const Module = require('node:module');

const MAX = 10 * 1024 * 1024;

function outcome(fn) {
  try { return { ok: true, value: fn() }; } catch (error) { return { ok: false, message: error.message }; }
}

// 用桩 electron 加载真实 preload，捕获经桥发出的通道与参数。
function loadPreload() {
  let exposed = null;
  const calls = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'desktop') exposed = value; } },
    ipcRenderer: {
      invoke: async (channel, ...args) => { calls.push({ channel, args }); return { ok: true }; },
      on: () => {},
      removeListener() {},
    },
  };
  const preloadPath = require.resolve('../desktop/preload.cjs');
  delete require.cache[preloadPath];
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try { require(preloadPath); } finally { Module._load = originalLoad; }
  assert.ok(exposed, 'preload 应暴露 desktop 桥');
  return { desktop: exposed, calls };
}

// 用桩 electron 加载真实 main.cjs，等两个新通道的 handler 注册完成后再跑断言。
async function withMain(run) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-bridge-'));
  const app = new EventEmitter();
  app.requestSingleInstanceLock = () => true;
  app.whenReady = () => Promise.resolve();
  app.getPath = (name) => (name === 'userData' ? userData : os.tmpdir());
  app.quit = () => {};
  const handlers = {};
  const webContents = Object.assign(new EventEmitter(), {
    send() {},
    setWindowOpenHandler() {},
    session: Object.assign(new EventEmitter(), { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }),
  });
  class BrowserWindow { constructor() { this.webContents = webContents; } once() {} on() {} loadFile() {} show() {} isDestroyed() { return false; } }
  const electron = {
    app,
    BrowserWindow,
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu() {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; }, on() {} },
    shell: {},
    net: {},
    session: {},
    // main.cjs 顶层就要注册预览用的自定义协议，桩里给齐两个入口。
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
  };
  const mainPath = require.resolve('../desktop/main.cjs');
  delete require.cache[mainPath];
  const previousUserData = process.env.INKSTONE_USER_DATA;
  process.env.INKSTONE_USER_DATA = userData;
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  let main;
  try {
    main = require(mainPath);
    for (let i = 0; i < 40 && (!handlers['desktop:exportDocx'] || !handlers['desktop:importDocx']); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const trusted = { senderFrame: { url: pathToFileURL(path.resolve(__dirname, '../web/index.html')).href } };
    return await run(handlers, trusted, main);
  } finally {
    delete require.cache[mainPath];
    if (previousUserData === undefined) delete process.env.INKSTONE_USER_DATA; else process.env.INKSTONE_USER_DATA = previousUserData;
    await fs.rm(userData, { recursive: true, force: true });
  }
}

test('桥接口径: preload 与主进程的 docx 导出 HTML 校验同结论（非空字符串、UTF-8 ≤ 10 MB）', async () => {
  const { desktop, calls } = loadPreload();
  await withMain(async (handlers, trusted, main) => {
    const vector = [
      undefined, null, '', '   ', 42, {}, [],
      '<p>正文 <strong>加粗</strong></p>',
      'x'.repeat(MAX),
      'x'.repeat(MAX + 1),
    ];
    for (const input of vector) {
      const preloadSide = outcome(() => desktop.exportDocx(input));
      const mainSide = outcome(() => main.validExportDocxHtml(input));
      assert.equal(preloadSide.ok, mainSide.ok, `两边结论不同：${JSON.stringify(input)?.slice(0, 30)}`);
      if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message, `两边错误文案不同：${JSON.stringify(input)?.slice(0, 30)}`);
    }
    // 合法输入经 preload 透传到 desktop:exportDocx 通道，参数原样到达主进程。
    calls.length = 0;
    await desktop.exportDocx('<p>正文</p>');
    assert.equal(calls[0].channel, 'desktop:exportDocx');
    assert.equal(calls[0].args[0], '<p>正文</p>');
    // importDocx 无参数：preload 不夹带任何渲染层数据。
    calls.length = 0;
    await desktop.importDocx();
    assert.equal(calls[0].channel, 'desktop:importDocx');
    assert.deepEqual(calls[0].args, []);
  });
});

test('桥接口径: 未信任 event 在两个通道都被拒绝，不触达文件对话框', async () => {
  await withMain(async (handlers, trusted) => {
    for (const event of [{}, { senderFrame: null }, { senderFrame: { url: 'https://evil.example/' } }, { senderFrame: { url: 'file:///C:/elsewhere/index.html' } }]) {
      assert.deepEqual(await handlers['desktop:exportDocx'](event, '<p>x</p>'), { canceled: true });
      assert.deepEqual(await handlers['desktop:importDocx'](event), { canceled: true });
    }
  });
});

test('桥接口径: 可信但非法的导出 HTML，主进程如实报错而不假称成功', async () => {
  await withMain(async (handlers, trusted) => {
    assert.deepEqual(await handlers['desktop:exportDocx'](trusted, ''), { error: '导出内容超过 10 MB 限制' });
    assert.deepEqual(await handlers['desktop:exportDocx'](trusted, 42), { error: '导出内容超过 10 MB 限制' });
    assert.deepEqual(await handlers['desktop:exportDocx'](trusted, 'x'.repeat(MAX + 1)), { error: '导出内容超过 10 MB 限制' });
  });
});

test('桥接口径: 文件菜单在「导出 PDF」之后注册 Word 导出与导入条目', async () => {
  await withMain(async (handlers, trusted, main) => {
    const fileMenu = main.menuTemplate().find((item) => item.label === '文件');
    assert.ok(fileMenu, '应有「文件」菜单');
    const labels = fileMenu.submenu.map((item) => item.label);
    const pdfIndex = labels.indexOf('导出 PDF');
    assert.notEqual(pdfIndex, -1, '应有「导出 PDF」条目');
    assert.equal(labels[pdfIndex + 1], '导出 Word (.docx)');
    assert.equal(labels[pdfIndex + 2], '导入 Word (.docx)…');
  });
});
