'use strict';

// PDF 导出选项与内置预览的桥接口径。
// preload 在沙箱里不能 require 本地模块，所以导出选项校验在 preload 与主进程各一份；
// 这里用同一组输入锁两边结论必须相同（手法同 tests/docx-bridge.test.cjs），改一处必须改另一处。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const EventEmitter = require('node:events');
const Module = require('node:module');

const pdfPreview = require('../desktop/pdf-preview.cjs');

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

async function withMain(run) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-pdf-bridge-'));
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
  class BrowserWindow { constructor() { this.webContents = webContents; } once() {} on() {} loadFile() {} loadURL() {} show() {} focus() {} setTitle() {} isDestroyed() { return false; } destroy() {} }
  const electron = {
    app,
    BrowserWindow,
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu() {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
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
    const channels = ['desktop:exportPdf', 'desktop:previewPdf', 'desktop:pdfDocument'];
    for (let i = 0; i < 40 && channels.some((channel) => !handlers[channel]); i += 1) {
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

test('桥接口径: preload 与主进程的 PDF 导出选项校验同结论', async () => {
  const { desktop, calls } = loadPreload();
  await withMain(async (handlers, trusted, main) => {
    const vector = [
      undefined, null, {}, [], 'A4', 42, true,
      { paper: 'A4' }, { paper: 'Letter' }, { paper: 'A3' }, { paper: 'B5' }, { paper: 'A5' }, { paper: 4 },
      { orientation: 'portrait' }, { orientation: 'landscape' }, { orientation: 'diagonal' },
      { margin: 'narrow' }, { margin: 'normal' }, { margin: 'wide' }, { margin: 'huge' },
      { header: true }, { header: 'yes' }, { pageNumbers: false }, { pageNumbers: 1 },
      { outline: true }, { outline: null }, { avoidBreaks: false }, { avoidBreaks: 'true' },
      { unknown: 1 }, { paper: 'A4', extra: true }, { ['k'.repeat(60)]: 1 },
      { paper: 'B5', orientation: 'landscape', margin: 'wide', header: true, pageNumbers: true, outline: true, avoidBreaks: false },
    ];
    for (const input of vector) {
      const label = JSON.stringify(input)?.slice(0, 40);
      // preload 是同步校验后再 invoke：成功时把到达 IPC 的归一化参数记下来，
      // 失败时拿到同步抛出的错误。主进程侧直接调归一化函数。
      calls.length = 0;
      let preloadError = null;
      let preloadOptions;
      try {
        await desktop.exportPdf('<p>正文</p>', input);
        preloadOptions = calls[0]?.args[1];
      } catch (error) { preloadError = error; }
      let mainError = null;
      let mainOptions;
      try { mainOptions = main.validPdfExportOptions(input); }
      catch (error) { mainError = error; }
      assert.equal(Boolean(preloadError), Boolean(mainError), `两边结论不同：${label}`);
      if (preloadError) {
        assert.equal(preloadError.message, mainError.message, `两边错误文案不同：${label}`);
      } else {
        // I-1：成功路径也必须深比较归一化结果，不能只比「都没抛错」，
        // 否则一侧默认值 / 枚举映射漂移时测试仍会全绿。
        assert.deepEqual(preloadOptions, mainOptions, `归一化结果不同：${label}`);
      }
    }
    // 合法请求经 preload 透传到 desktop:exportPdf，HTML 与选项各就各位。
    calls.length = 0;
    await desktop.exportPdf('<p>正文</p>', { outline: true });
    assert.equal(calls[0].channel, 'desktop:exportPdf');
    assert.equal(calls[0].args[0], '<p>正文</p>');
    assert.deepEqual(calls[0].args[1], { paper: 'A4', orientation: 'portrait', margin: 'normal', header: false, pageNumbers: false, outline: true, avoidBreaks: true });
    // previewPdf 无参数：渲染层不发路径，也不夹带任何数据。
    calls.length = 0;
    await desktop.previewPdf();
    assert.equal(calls[0].channel, 'desktop:previewPdf');
    assert.deepEqual(calls[0].args, []);
  });
});

test('桥接口径: 未信任 event 在三个通道都被拒绝，不触达文件对话框', async () => {
  await withMain(async (handlers) => {
    for (const event of [{}, { senderFrame: null }, { senderFrame: { url: 'https://evil.example/' } }, { senderFrame: { url: 'file:///C:/elsewhere/index.html' } }]) {
      assert.deepEqual(await handlers['desktop:exportPdf'](event, '<p>x</p>', {}), { canceled: true });
      assert.deepEqual(await handlers['desktop:previewPdf'](event), { canceled: true });
      assert.deepEqual(await handlers['desktop:pdfDocument'](event), { error: '不受信任的预览请求' });
    }
  });
});

test('桥接口径: 预览文档通道只认预览窗口自己的 origin', async () => {
  await withMain(async (handlers) => {
    // 主窗口（file://）即使已信任，也拿不到预览文档。
    const trusted = { senderFrame: { url: pathToFileURL(path.resolve(__dirname, '../web/index.html')).href } };
    assert.deepEqual(await handlers['desktop:pdfDocument'](trusted), { error: '不受信任的预览请求' });
    // 同协议但换 host、带 userinfo 或显式端口一律拒绝。
    for (const url of [
      'inkstone-pdf://evil/pdf-viewer.html',
      'inkstone-pdf://viewer.evil/pdf-viewer.html',
      'inkstone-pdf://evil@viewer/pdf-viewer.html',
      'inkstone-pdf://viewer:1234/pdf-viewer.html',
      'inkstone-pdf:/viewer/pdf-viewer.html',
      'not a url',
    ]) {
      assert.deepEqual(await handlers['desktop:pdfDocument']({ senderFrame: { url } }), { error: '不受信任的预览请求' }, url);
      assert.equal(pdfPreview.isViewerUrl(url), false, `isViewerUrl 也应拒绝：${url}`);
    }
    // 预览窗口自己来取：没有已打开文档时如实报错，不返回空字节。
    assert.deepEqual(await handlers['desktop:pdfDocument']({ senderFrame: { url: 'inkstone-pdf://viewer/pdf-viewer.html' } }), { error: '没有已打开的 PDF' });
    assert.equal(pdfPreview.isViewerUrl('inkstone-pdf://viewer/pdf-viewer.html'), true);
  });
});

test('桥接口径: 导出通道对可信但非法的选项如实报错', async () => {
  await withMain(async (handlers, trusted) => {
    const result = await handlers['desktop:exportPdf'](trusted, '<p>x</p>', { paper: 'A5' });
    assert.deepEqual(result, { error: '无效的 PDF 导出选项：paper' });
    const unknown = await handlers['desktop:exportPdf'](trusted, '<p>x</p>', { nope: true });
    assert.deepEqual(unknown, { error: '未知的 PDF 导出选项：nope' });
  });
});

test('预览协议: 只服务固定白名单，越界与非白名单路径一律拒绝', () => {
  const webRoot = path.resolve(__dirname, '../web');
  const resolve = (pathname) => pdfPreview.resolveViewerAsset(webRoot, pathname);
  assert.equal(resolve('/pdf-viewer.html'), path.join(webRoot, 'pdf-viewer.html'));
  assert.equal(resolve('/pdf-viewer.js'), path.join(webRoot, 'pdf-viewer.js'));
  assert.equal(resolve('/pdf-viewer.css'), path.join(webRoot, 'pdf-viewer.css'));
  assert.equal(resolve('/vendor/pdf/pdf.min.mjs'), path.join(webRoot, 'vendor', 'pdf', 'pdf.min.mjs'));
  assert.equal(resolve('/vendor/pdf/cmaps/Adobe-GB1-UCS2.bcmap'), path.join(webRoot, 'vendor', 'pdf', 'cmaps', 'Adobe-GB1-UCS2.bcmap'));
  for (const rejected of [
    '/index.html', '/app.js', '/styles.css', '/vendor/katex.min.css', '/vendor/pdfx/a.js',
    '/vendor/pdf/../../../desktop/main.cjs', '/vendor/pdf/%2e%2e/%2e%2e/desktop/main.cjs',
    '/vendor/pdf/..\\..\\desktop\\main.cjs', '/vendor/pdf/..%5C..%5Cdesktop%5Cmain.cjs', '/pdf-viewer.html/../app.js', '/', '', null, undefined,
    '/vendor/pdf/', '/pdf-viewer.html\0',
  ]) {
    assert.equal(resolve(rejected), null, `应拒绝：${rejected}`);
  }
  assert.equal(pdfPreview.contentType('a/b.pdf.min.mjs'), 'text/javascript; charset=utf-8');
  assert.equal(pdfPreview.contentType('a.wasm'), 'application/wasm');
  assert.equal(pdfPreview.contentType('a.unknown'), 'application/octet-stream');
});

test('预览协议: 词法合法但经符号链接指向根外的资源，realpath 复核拒绝', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-pdf-realpath-'));
  try {
    const webRoot = path.join(root, 'web');
    const vendor = path.join(webRoot, 'vendor', 'pdf');
    const outside = path.join(root, 'outside');
    await fs.mkdir(vendor, { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(vendor, 'ok.mjs'), '// ok');
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
    // Windows 上目录联接不需要管理员权限；POSIX 用普通目录符号链接。
    await fs.symlink(outside, path.join(vendor, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');

    assert.ok(await pdfPreview.resolveExistingViewerAsset(webRoot, '/vendor/pdf/ok.mjs'), '真实文件应放行');
    assert.equal(
      await pdfPreview.resolveExistingViewerAsset(webRoot, '/vendor/pdf/escape/secret.txt'),
      null,
      '链接跳出 vendor 根必须拒绝',
    );
    assert.equal(await pdfPreview.resolveExistingViewerAsset(webRoot, '/vendor/pdf/missing.mjs'), null, '不存在的文件按 404');
    assert.equal(await pdfPreview.resolveExistingViewerAsset(webRoot, '/app.js'), null, '词法白名单外不进入 realpath');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('预览读取: 绝对路径、扩展名、常规文件、体积与文件头五道校验', async () => {
  const ok = Buffer.from('%PDF-1.7\nbody');
  const io = (overrides = {}) => ({
    stat: async () => ({ isFile: () => true, size: ok.length }),
    readFile: async () => ok,
    ...overrides,
  });
  // 用当前平台的绝对路径：注入的 io 不触盘，但 path.isAbsolute 在 Linux 上不认 D:\。
  const absPdf = path.resolve(path.join('docs', '样例.pdf'));
  const absTxt = path.resolve(path.join('docs', '样例.txt'));
  const doc = await pdfPreview.readPdfDocument(absPdf, io());
  assert.equal(doc.filename, '样例.pdf');
  assert.equal(doc.buffer, ok);

  await assert.rejects(() => pdfPreview.readPdfDocument('样例.pdf', io()), /只允许打开本地绝对路径/);
  await assert.rejects(() => pdfPreview.readPdfDocument(absTxt, io()), /仅支持预览 \.pdf 文件/);
  await assert.rejects(() => pdfPreview.readPdfDocument(absPdf, io({ stat: async () => ({ isFile: () => false, size: 1 }) })), /所选路径不是文件/);
  await assert.rejects(() => pdfPreview.readPdfDocument(absPdf, io({ stat: async () => ({ isFile: () => true, size: pdfPreview.PDF_MAX_BYTES + 1 }) })), /超过 50 MB 限制/);
  await assert.rejects(() => pdfPreview.readPdfDocument(absPdf, io({ stat: async () => ({ isFile: () => true, size: 0 }) })), /文件为空/);
  await assert.rejects(() => pdfPreview.readPdfDocument(absPdf, io({ readFile: async () => Buffer.from('MZ not a pdf') })), /不是有效的 PDF/);
  // 文件头允许出现在前 1024 字节内。
  const padded = Buffer.concat([Buffer.alloc(900, 0x20), Buffer.from('%PDF-1.4\n')]);
  const paddedDoc = await pdfPreview.readPdfDocument(absPdf, io({ stat: async () => ({ isFile: () => true, size: padded.length }), readFile: async () => padded }));
  assert.equal(paddedDoc.buffer, padded);
});

test('文件菜单: PDF 导出与预览条目排在 Word 条目之后，不改动既有顺序', async () => {
  await withMain(async (handlers, trusted, main) => {
    const fileMenu = main.menuTemplate().find((item) => item.label === '文件');
    assert.ok(fileMenu, '应有「文件」菜单');
    const labels = fileMenu.submenu.map((item) => item.label);
    const pdfIndex = labels.indexOf('导出 PDF');
    assert.notEqual(pdfIndex, -1, '应有「导出 PDF」条目');
    assert.equal(labels[pdfIndex + 1], '导出 Word (.docx)');
    assert.equal(labels[pdfIndex + 2], '导入 Word (.docx)…');
    assert.equal(labels[pdfIndex + 3], '导出 PDF 设置…');
    assert.equal(labels[pdfIndex + 4], '预览 PDF…');
  });
});
