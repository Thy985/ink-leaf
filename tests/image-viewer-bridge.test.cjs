'use strict';

// 内置图片查看器的桥接口径。
// preload 在沙箱里不能 require 本地模块，所以序号校验在查看器 preload 与主进程各一份；
// 这里用同一组输入锁两边结论必须相同（手法同 tests/pdf-bridge.test.cjs），改一处必须改另一处。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const EventEmitter = require('node:events');
const Module = require('node:module');

const imagePreview = require('../desktop/image-preview.cjs');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)]);
const VIEWER_URL = 'inkstone-image://viewer/image-viewer.html';

function loadPreload(file, exposedName) {
  let exposed = null;
  const calls = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { if (name === exposedName) exposed = value; } },
    ipcRenderer: {
      invoke: async (channel, ...args) => { calls.push({ channel, args }); return { ok: true }; },
      on: () => {},
      removeListener() {},
    },
  };
  const preloadPath = require.resolve(file);
  delete require.cache[preloadPath];
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try { require(preloadPath); } finally { Module._load = originalLoad; }
  assert.ok(exposed, `${file} 应暴露 ${exposedName} 桥`);
  return { bridge: exposed, calls };
}

async function withMain(run) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-image-bridge-'));
  const app = new EventEmitter();
  app.requestSingleInstanceLock = () => true;
  app.whenReady = () => Promise.resolve();
  app.getPath = (name) => (name === 'userData' ? userData : os.tmpdir());
  app.quit = () => {};
  const handlers = {};
  const openDialogs = [];
  const webContents = Object.assign(new EventEmitter(), {
    send() {},
    setWindowOpenHandler() {},
    session: Object.assign(new EventEmitter(), { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }),
  });
  const windows = [];
  class BrowserWindow {
    constructor(options) { this.options = options; this.webContents = webContents; windows.push(this); }
    once() {} on() {} loadFile() {} loadURL() {} show() {} focus() {} setTitle() {} isDestroyed() { return false; } destroy() {}
  }
  const electron = {
    app,
    BrowserWindow,
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu() {} },
    dialog: { showOpenDialog: async () => openDialogs.shift() || { canceled: true, filePaths: [] }, showSaveDialog: async () => ({ canceled: true }) },
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; }, on() {} },
    shell: {},
    net: {},
    session: {},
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
    const channels = ['desktop:previewImage', 'desktop:imageList', 'desktop:imageDocument', 'desktop:imageOpen'];
    for (let i = 0; i < 40 && channels.some((channel) => !handlers[channel]); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const trusted = { senderFrame: { url: pathToFileURL(path.resolve(__dirname, '../web/index.html')).href } };
    const viewer = { senderFrame: { url: VIEWER_URL } };
    return await run({ handlers, trusted, viewer, main, openDialogs, windows });
  } finally {
    delete require.cache[mainPath];
    if (previousUserData === undefined) delete process.env.INKSTONE_USER_DATA; else process.env.INKSTONE_USER_DATA = previousUserData;
    await fs.rm(userData, { recursive: true, force: true });
  }
}

test('桥接口径: 主窗口的 previewImage 无参数，查看器桥只有列表 / 当前图 / 按序号换图', async () => {
  const { bridge: desktop, calls } = loadPreload('../desktop/preload.cjs', 'desktop');
  calls.length = 0;
  await desktop.previewImage();
  assert.equal(calls[0].channel, 'desktop:previewImage');
  assert.deepEqual(calls[0].args, [], '渲染层不发路径，也不夹带任何数据');

  const { bridge: imageViewer, calls: viewerCalls } = loadPreload('../desktop/image-viewer-preload.cjs', 'imageViewer');
  assert.deepEqual(Object.keys(imageViewer).sort(), ['document', 'list', 'open'], '查看器桥只暴露这三个方法');
  viewerCalls.length = 0;
  await imageViewer.list();
  await imageViewer.document();
  await imageViewer.open(2);
  assert.deepEqual(viewerCalls.map((call) => call.channel), ['desktop:imageList', 'desktop:imageDocument', 'desktop:imageOpen']);
  assert.deepEqual(viewerCalls[0].args, []);
  assert.deepEqual(viewerCalls[1].args, []);
  assert.deepEqual(viewerCalls[2].args, [2]);
});

test('桥接口径: 查看器 preload 与主进程的序号校验同结论', async () => {
  const { bridge: imageViewer, calls } = loadPreload('../desktop/image-viewer-preload.cjs', 'imageViewer');
  await withMain(async ({ main }) => {
    const vector = [0, 1, 42, 499, 500, 501, -1, 1.5, '1', null, undefined, NaN, Infinity, true, {}, [], [1], '0'];
    for (const input of vector) {
      const label = JSON.stringify(input) ?? String(input);
      calls.length = 0;
      let preloadError = null;
      let preloadArgs = null;
      try {
        await imageViewer.open(input);
        preloadArgs = calls[0]?.args[0];
      } catch (error) { preloadError = error; }
      let mainError = null;
      let mainValue;
      try { mainValue = main.validImageIndex(input); }
      catch (error) { mainError = error; }
      assert.equal(Boolean(preloadError), Boolean(mainError), `两边结论不同：${label}`);
      if (preloadError) assert.equal(preloadError.message, mainError.message, `两边错误文案不同：${label}`);
      else assert.equal(preloadArgs, mainValue, `透传值不同：${label}`);
    }
  });
});

test('桥接口径: 未信任 event 在四个通道都被拒绝，不触达文件对话框', async () => {
  await withMain(async ({ handlers, openDialogs }) => {
    for (const event of [{}, { senderFrame: null }, { senderFrame: { url: 'https://evil.example/' } }, { senderFrame: { url: 'file:///C:/elsewhere/index.html' } }]) {
      assert.deepEqual(await handlers['desktop:previewImage'](event), { canceled: true });
      assert.deepEqual(await handlers['desktop:imageList'](event), { error: '不受信任的预览请求' });
      assert.deepEqual(await handlers['desktop:imageDocument'](event), { error: '不受信任的预览请求' });
      assert.deepEqual(await handlers['desktop:imageOpen'](event, 0), { error: '不受信任的预览请求' });
    }
    assert.equal(openDialogs.length, 0, '未信任请求不得弹出文件对话框');
  });
});

test('桥接口径: 查看器通道只认查看器窗口自己的 origin', async () => {
  await withMain(async ({ handlers, trusted }) => {
    // 主窗口（file://）即使已信任，也拿不到图片列表与字节。
    for (const channel of ['desktop:imageList', 'desktop:imageDocument']) {
      assert.deepEqual(await handlers[channel](trusted), { error: '不受信任的预览请求' });
    }
    assert.deepEqual(await handlers['desktop:imageOpen'](trusted, 0), { error: '不受信任的预览请求' });
    // 同协议但换 host、带 userinfo 或显式端口一律拒绝。
    for (const url of [
      'inkstone-image://evil/image-viewer.html',
      'inkstone-image://viewer.evil/image-viewer.html',
      'inkstone-image://evil@viewer/image-viewer.html',
      'inkstone-image://viewer:1234/image-viewer.html',
      'inkstone-pdf://viewer/pdf-viewer.html',
      'not a url',
    ]) {
      const event = { senderFrame: { url } };
      assert.deepEqual(await handlers['desktop:imageList'](event), { error: '不受信任的预览请求' }, url);
      assert.deepEqual(await handlers['desktop:imageOpen'](event, 0), { error: '不受信任的预览请求' }, url);
      assert.equal(imagePreview.isViewerUrl(url), false, `isViewerUrl 也应拒绝：${url}`);
    }
    // 查看器窗口自己来取：没有已打开的图片时如实报错，不返回空字节。
    assert.deepEqual(await handlers['desktop:imageList']({ senderFrame: { url: VIEWER_URL } }), { error: '没有已打开的图片' });
    assert.deepEqual(await handlers['desktop:imageDocument']({ senderFrame: { url: VIEWER_URL } }), { error: '没有已打开的图片' });
    assert.deepEqual(await handlers['desktop:imageOpen']({ senderFrame: { url: VIEWER_URL } }, 0), { error: '没有已打开的图片' });
  });
});

test('查看器流程: 打开 → 列表 → 当前图 → 按序号换图，越界与非法序号如实报错', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-image-flow-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'b.png'), PNG);
  await fs.writeFile(path.join(dir, 'a.jpg'), JPEG);
  await fs.writeFile(path.join(dir, 'note.txt'), 'not an image');
  const realDir = await fs.realpath(dir);

  await withMain(async ({ handlers, trusted, viewer, openDialogs }) => {
    // 取消对话框：不打开窗口，也不报错。
    assert.deepEqual(await handlers['desktop:previewImage'](trusted), { canceled: true });

    openDialogs.push({ canceled: false, filePaths: [path.join(realDir, 'b.png')] });
    const opened = await handlers['desktop:previewImage'](trusted);
    assert.deepEqual(opened, { opened: true, filename: 'b.png' });
    // 回给渲染层的只有文件名，没有绝对路径。
    assert.equal('filepath' in opened, false);

    const list = await handlers['desktop:imageList'](viewer);
    assert.deepEqual(list, { names: ['a.jpg', 'b.png'], index: 1, truncated: false });

    const doc = await handlers['desktop:imageDocument'](viewer);
    assert.equal(doc.filename, 'b.png');
    assert.equal(doc.mime, 'image/png');
    assert.ok(Buffer.from(doc.bytes).equals(PNG));

    const next = await handlers['desktop:imageOpen'](viewer, 0);
    assert.equal(next.filename, 'a.jpg');
    assert.equal(next.mime, 'image/jpeg');
    // 换图后列表里的当前序号跟着走。
    assert.equal((await handlers['desktop:imageList'](viewer)).index, 0);

    for (const [index, pattern] of [[2, /图片序号超出范围/], [-1, /无效的图片序号/], ['0', /无效的图片序号/], [1.5, /无效的图片序号/], [501, /无效的图片序号/]]) {
      const result = await handlers['desktop:imageOpen'](viewer, index);
      assert.match(result.error, pattern, `序号 ${String(index)}`);
    }

    // 非图片文件：对话框选中 .txt 时在主进程就被拒绝，不打开窗口。
    openDialogs.push({ canceled: false, filePaths: [path.join(realDir, 'note.txt')] });
    assert.match((await handlers['desktop:previewImage'](trusted)).error, /仅支持 png/);
  });
});

test('查看器流程: 打开目录内第 500 张之后的图片时仍标记截断，不显示为 1 / 1', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-image-trunc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (let i = 1; i <= imagePreview.MAX_SIBLINGS + 5; i += 1) {
    await fs.writeFile(path.join(dir, `p-${String(i).padStart(4, '0')}.png`), PNG);
  }
  const realDir = await fs.realpath(dir);
  await withMain(async ({ handlers, trusted, viewer, openDialogs }) => {
    openDialogs.push({ canceled: false, filePaths: [path.join(realDir, `p-${String(imagePreview.MAX_SIBLINGS + 5).padStart(4, '0')}.png`)] });
    const opened = await handlers['desktop:previewImage'](trusted);
    assert.deepEqual(opened, { opened: true, filename: `p-${String(imagePreview.MAX_SIBLINGS + 5).padStart(4, '0')}.png` });
    const list = await handlers['desktop:imageList'](viewer);
    assert.deepEqual(list, { names: [`p-${String(imagePreview.MAX_SIBLINGS + 5).padStart(4, '0')}.png`], index: 0, truncated: true });
  });
});

test('文件菜单: 查看图片条目排在预览 PDF 之后，不改动既有顺序', async () => {
  await withMain(async ({ main }) => {
    const fileMenu = main.menuTemplate().find((item) => item.label === '文件');
    assert.ok(fileMenu, '应有「文件」菜单');
    const labels = fileMenu.submenu.map((item) => item.label);
    const pdfIndex = labels.indexOf('预览 PDF…');
    assert.notEqual(pdfIndex, -1, '应有「预览 PDF…」条目');
    assert.equal(labels[pdfIndex + 1], '查看图片…');
    const docxIndex = labels.indexOf('导出 PDF');
    assert.equal(labels[docxIndex + 1], '导出 Word (.docx)');
    assert.equal(labels[docxIndex + 2], '导入 Word (.docx)…');
  });
});

test('查看器窗口: 沙箱、上下文隔离、无 Node、只加载自定义协议下的预览页', async () => {
  await withMain(async ({ handlers, trusted, openDialogs, windows }) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-image-window-'));
    try {
      await fs.writeFile(path.join(dir, 'a.png'), PNG);
      openDialogs.push({ canceled: false, filePaths: [path.join(await fs.realpath(dir), 'a.png')] });
      await handlers['desktop:previewImage'](trusted);
      const viewerWindow = windows[windows.length - 1];
      assert.ok(viewerWindow, '应创建查看器窗口');
      const prefs = viewerWindow.options.webPreferences;
      assert.equal(prefs.sandbox, true);
      assert.equal(prefs.contextIsolation, true);
      assert.equal(prefs.nodeIntegration, false);
      assert.equal(prefs.webviewTag, false);
      assert.equal(path.basename(prefs.preload), 'image-viewer-preload.cjs');
      assert.equal(viewerWindow.options.show, false, '窗口先隐藏，ready-to-show 后再显示');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
