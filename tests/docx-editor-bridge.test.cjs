'use strict';

// 内置 Word 编辑器桥接口径：纯逻辑、preload 校验、主进程 IPC/窗口生命周期。
// preload 在沙箱里不能 require 本地模块，所以字节校验在 preload 与主进程各一份；
// 这里用同一组输入锁两边结论必须相同（手法同 tests/pdf-bridge.test.cjs），改一处必须改另一处。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const EventEmitter = require('node:events');
const Module = require('node:module');

const docxEditor = require('../desktop/docx-editor.cjs');

const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const VIEWER_URL = 'inkstone-docx://editor/index.html';

function loadPreload() {
  let exposed = null;
  const calls = [];
  const listeners = new Map();
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'docxEditor') exposed = value; } },
    ipcRenderer: {
      invoke: async (channel, ...args) => { calls.push({ channel, args }); return { ok: true }; },
      send: (channel, ...args) => { calls.push({ channel, args }); },
      on: (channel, fn) => { listeners.set(channel, fn); },
      removeListener: (channel, fn) => { if (listeners.get(channel) === fn) listeners.delete(channel); },
    },
  };
  const preloadPath = require.resolve('../desktop/docx-editor-preload.cjs');
  delete require.cache[preloadPath];
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try { require(preloadPath); } finally { Module._load = originalLoad; }
  assert.ok(exposed, 'preload 应暴露 docxEditor 桥');
  return { api: exposed, calls, listeners };
}

function makeMockElectron() {
  const windows = [];
  const handlers = {};
  const onHandlers = {};
  const protocols = new Map();
  let privileged = null;
  let currentMenu = null;
  const dialogQueues = { open: [], save: [], message: [] };
  const dialogCalls = { open: 0, save: 0, message: [] };
  const temp = fs.mkdtemp.bind(fs);

  class MockWebContents extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      this.url = '';
      this.openHandler = null;
      this.session = Object.assign(new EventEmitter(), {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        webRequest: { onBeforeRequest() {} },
      });
    }
    send(channel, payload) { this.sent.push([channel, payload]); }
    setWindowOpenHandler(fn) { this.openHandler = fn; }
    getURL() { return this.url; }
  }
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new MockWebContents();
      this.destroyed = false;
      this.title = options.title || '';
      this._ready = null;
      this._shown = false;
      this._focused = false;
      windows.push(this);
    }
    once(event, cb) {
      if (event === 'ready-to-show') { this._ready = cb; return this; }
      return super.once(event, cb);
    }
    on(event, cb) { return super.on(event, cb); }
    loadURL(url) { this.webContents.url = url; this._url = url; if (this._ready) this._ready(); }
    loadFile(file) { this.webContents.url = pathToFileURL(file).href; this._url = this.webContents.url; if (this._ready) this._ready(); }
    show() { this._shown = true; }
    focus() { this._focused = true; }
    isFocused() { return this._focused; }
    isMinimized() { return false; }
    restore() {}
    setTitle(title) { this.title = title; }
    isDestroyed() { return this.destroyed; }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.emit('closed'); }
    close() {
      let prevented = false;
      this.emit('close', { preventDefault: () => { prevented = true; } });
      this._prevented = prevented;
      return prevented;
    }
  }
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: (name) => (name === 'userData' ? globalThis.__docxTestUserDir : os.tmpdir()),
    quit: () => {},
  });
  const electron = {
    app,
    BrowserWindow,
    Menu: {
      buildFromTemplate: (template) => ({ template }),
      setApplicationMenu: (menu) => { currentMenu = menu; },
      getApplicationMenu: () => currentMenu,
    },
    dialog: {
      showOpenDialog: async () => { dialogCalls.open += 1; return dialogQueues.open.shift() || { canceled: true, filePaths: [] }; },
      showSaveDialog: async () => { dialogCalls.save += 1; return dialogQueues.save.shift() || { canceled: true }; },
      showMessageBox: async (...args) => { dialogCalls.message.push(args); return { response: dialogQueues.message.shift() ?? 2 }; },
    },
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; }, on: (channel, handler) => { onHandlers[channel] = handler; } },
    shell: { openExternal: async () => {} },
    net: {},
    session: {},
    protocol: {
      registerSchemesAsPrivileged: (list) => { privileged = list; },
      handle: (scheme, handler) => { protocols.set(scheme, handler); },
    },
  };
  return { electron, windows, handlers, onHandlers, protocols, getPrivileged: () => privileged, getMenu: () => currentMenu, dialogQueues, dialogCalls, temp };
}

async function withMain(run) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-bridge-'));
  const filesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-files-'));
  const mock = makeMockElectron();
  const mainPath = require.resolve('../desktop/main.cjs');
  delete require.cache[mainPath];
  const previousUserData = process.env.INKSTONE_USER_DATA;
  globalThis.__docxTestUserDir = userData;
  process.env.INKSTONE_USER_DATA = userData;
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return mock.electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    require(mainPath);
    const channels = ['desktop:editDocx', 'desktop:docxDocument', 'desktop:docxSave', 'desktop:docxSaveAs', 'desktop:perform'];
    for (let i = 0; i < 80 && channels.some((channel) => !mock.handlers[channel]); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const trustedMain = { senderFrame: { url: pathToFileURL(path.resolve(__dirname, '../web/index.html')).href } };
    return await run({ ...mock, trustedMain, filesDir, userData });
  } finally {
    delete require.cache[mainPath];
    delete globalThis.__docxTestUserDir;
    if (previousUserData === undefined) delete process.env.INKSTONE_USER_DATA; else process.env.INKSTONE_USER_DATA = previousUserData;
    await fs.rm(userData, { recursive: true, force: true });
    await fs.rm(filesDir, { recursive: true, force: true });
  }
}

test('纯逻辑: 协议 URL 信任只认固定 scheme/host 且拒绝 userinfo/端口', () => {
  assert.equal(docxEditor.SCHEME, 'inkstone-docx');
  assert.equal(docxEditor.HOST, 'editor');
  assert.equal(docxEditor.VIEWER_URL, VIEWER_URL);
  assert.equal(docxEditor.isViewerUrl(VIEWER_URL), true);
  for (const url of [
    'inkstone-docx://evil/index.html',
    'inkstone-docx://editor.evil/index.html',
    'inkstone-docx://evil@editor/index.html',
    'inkstone-docx://editor:1234/index.html',
    'inkstone-docx:/editor/index.html',
    'https://editor/index.html',
    'not a url',
  ]) assert.equal(docxEditor.isViewerUrl(url), false, url);
});

test('纯逻辑: 协议资源白名单拒绝路径穿越/反斜杠/非白名单扩展名，并拦截符号链接逃逸', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-assets-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-outside-'));
  try {
    await fs.mkdir(path.join(root, 'assets'), { recursive: true });
    await fs.writeFile(path.join(root, 'index.html'), '<!doctype html>');
    await fs.writeFile(path.join(root, 'assets', 'main.js'), 'console.log(1)');
    await fs.writeFile(path.join(outside, 'secret.js'), 'secret');
    await fs.symlink(path.join(outside, 'secret.js'), path.join(root, 'assets', 'link.js'));

    assert.equal(docxEditor.resolveViewerAsset(root, '/'), path.join(root, 'index.html'));
    assert.equal(docxEditor.resolveViewerAsset(root, '/index.html'), path.join(root, 'index.html'));
    assert.equal(docxEditor.resolveViewerAsset(root, '/assets/main.js'), path.join(root, 'assets', 'main.js'));
    for (const bad of ['/../outside.js', '/assets/%2e%2e/secret.js', '/assets\\main.js', '/assets/secret.exe', '/assets/link.js/../main.js']) {
      assert.equal(docxEditor.resolveViewerAsset(root, bad), null, bad);
    }
    assert.equal(await docxEditor.resolveExistingViewerAsset(root, '/index.html'), await fs.realpath(path.join(root, 'index.html')));
    assert.equal(await docxEditor.resolveExistingViewerAsset(root, '/assets/link.js'), null, '符号链接逃逸必须 404');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test('纯逻辑: .docx 校验、扩展名补全、读取与原子写', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-io-'));
  try {
    const validPath = path.join(dir, '文档.docx');
    await fs.writeFile(validPath, Buffer.concat([ZIP, Buffer.from('body')]));
    const doc = await docxEditor.readDocxDocument(validPath);
    assert.equal(doc.filename, '文档.docx');
    assert.equal(doc.filepath, validPath);
    assert.equal(doc.buffer.subarray(0, 4).toString('hex'), '504b0304');
    assert.equal(docxEditor.sameFingerprint(doc.fingerprint, doc.fingerprint), true);

    await assert.rejects(() => docxEditor.readDocxDocument('relative.docx'), /只允许打开本地绝对路径/);
    await assert.rejects(() => docxEditor.readDocxDocument(path.join(dir, 'a.txt')), /仅支持 \.docx/);
    const dirDocx = path.join(dir, '目录.docx'); await fs.mkdir(dirDocx);
    await assert.rejects(() => docxEditor.readDocxDocument(dirDocx), /所选路径不是文件/);
    await assert.rejects(() => docxEditor.readDocxDocument(path.join(dir, 'missing.docx')), /ENOENT/);
    const empty = path.join(dir, 'empty.docx'); await fs.writeFile(empty, '');
    await assert.rejects(() => docxEditor.readDocxDocument(empty), /文件为空/);
    const bad = path.join(dir, 'bad.docx'); await fs.writeFile(bad, 'not a zip');
    await assert.rejects(() => docxEditor.readDocxDocument(bad), /不是有效的 \.docx/);

    assert.equal(docxEditor.ensureDocxExtension('/tmp/a'), '/tmp/a.docx');
    assert.equal(docxEditor.ensureDocxExtension('/tmp/a.DOCX'), '/tmp/a.DOCX');
    assert.throws(() => docxEditor.ensureDocxExtension('/tmp/a.pdf'), /仅支持保存为 \.docx/);
    assert.throws(() => docxEditor.validateDocxBytes(new Uint8Array()), /无效的 Word 文档数据/);
    assert.throws(() => docxEditor.validateDocxBytes(Buffer.alloc(docxEditor.MAX_BYTES + 1)), /超过 50 MB/);
    assert.throws(() => docxEditor.validateDocxBytes(Buffer.from('not zip')), /不是有效的 \.docx/);

    const target = path.join(dir, '新文件');
    const written = await docxEditor.writeDocxAtomic(target, Buffer.concat([ZIP, Buffer.from('saved')]));
    assert.equal(written.filepath, `${target}.docx`);
    assert.equal((await fs.readFile(`${target}.docx`)).subarray(4).toString(), 'saved');
    assert.equal(docxEditor.sameFingerprint(written.fingerprint, doc.fingerprint), false);
    const leftovers = (await fs.readdir(dir)).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], '成功写入后不应残留临时文件');
    assert.equal(await docxEditor.currentFingerprint(path.join(dir, 'missing.docx')), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('桥接口径: preload 与主进程的字节校验同结论，并正确转发命令', async () => {
  const { api, calls, listeners } = loadPreload();
  const vectors = [
    undefined, null, '', 'PK\u0003\u0004', [], {}, new Uint8Array(),
    new Uint8Array(Buffer.from('not zip')),
    new Uint8Array([0x50, 0x4b, 0x05, 0x06]),
    new Uint8Array(Buffer.concat([ZIP, Buffer.from('ok')])),
    new Uint8Array(docxEditor.MAX_BYTES + 1),
  ];
  for (const input of vectors) {
    let preloadError = null;
    let mainError = null;
    calls.length = 0;
    try { await api.save(input, 0); } catch (error) { preloadError = error; }
    try { docxEditor.validateDocxBytes(input); } catch (error) { mainError = error; }
    assert.equal(Boolean(preloadError), Boolean(mainError), `两边结论不同：${String(input).slice(0, 30)}`);
    if (preloadError) assert.equal(preloadError.message, mainError.message);
    else { assert.equal(calls[0].channel, 'desktop:docxSave'); assert.equal(calls[0].args[1], 0); }
  }
  calls.length = 0;
  await api.document();
  assert.equal(calls[0].channel, 'desktop:docxDocument');
  assert.deepEqual(calls[0].args, []);
  calls.length = 0;
  api.setDirty(true, 0);
  assert.deepEqual(calls[0], { channel: 'desktop:docxDirty', args: [true, 0] });
  assert.throws(() => api.setDirty('yes', 0), /无效的文档状态/);
  assert.throws(() => api.setDirty(true), /无效的编辑版本/);
  const validBytes = new Uint8Array(Buffer.concat([ZIP, Buffer.from('ok')]));
  assert.throws(() => api.save(validBytes, -1), /无效的编辑版本/);
  assert.throws(() => api.saveAs(validBytes, 1.5), /无效的编辑版本/);
  calls.length = 0;
  api.saveFailed();
  assert.deepEqual(calls[0], { channel: 'desktop:docxSaveFailed', args: [] });

  const seen = [];
  const unsubscribe = api.onCommand((action) => seen.push(action));
  assert.deepEqual(listeners.get('docx:command') && seen, []);
  listeners.get('docx:command')({}, 'save');
  assert.deepEqual(seen, ['save']);
  unsubscribe();
  assert.equal(listeners.has('docx:command'), false);
});

test('桥接口径: 主进程 Word 编辑器 IPC、窗口隔离与文件生命周期', async () => {
  await withMain(async ({ handlers, onHandlers, windows, dialogQueues, dialogCalls, trustedMain, filesDir, getMenu, electron }) => {
    const docPath = path.join(filesDir, '原稿.docx');
    const initial = Buffer.concat([ZIP, Buffer.from('initial')]);
    await fs.writeFile(docPath, initial);
    const docxWin = () => windows.find((w) => w.options.webPreferences.preload?.includes('docx-editor-preload.cjs') && !w.destroyed);
    const docxEvent = (win) => ({ sender: win.webContents, senderFrame: { url: VIEWER_URL } });
    const forged = { sender: { send() {} }, senderFrame: { url: VIEWER_URL } };
    const savedValidBytes = () => Buffer.concat([ZIP, Buffer.from('valid')]);

    // 未信任的主窗口请求全部拒绝
    assert.deepEqual(await handlers['desktop:editDocx']({}), { canceled: true });
    assert.deepEqual(await handlers['desktop:docxDocument'](trustedMain), { error: '不受信任的编辑请求' });
    assert.deepEqual(await handlers['desktop:docxDocument'](forged), { error: '不受信任的编辑请求' });
    assert.deepEqual(await handlers['desktop:docxSave'](trustedMain, initial, 0), { error: '不受信任的编辑请求' });
    assert.equal(docxWin(), undefined);

    // 主窗口通过对话框打开；新建的编辑窗口必须启用完整沙箱与隔离 preload
    dialogQueues.open.push({ canceled: false, filePaths: [docPath] });
    const opened = await handlers['desktop:editDocx'](trustedMain);
    assert.deepEqual(opened, { opened: true, filename: '原稿.docx' });
    const win = docxWin();
    assert.ok(win, '应创建 Word 编辑窗口');
    assert.equal(win.webContents.url, VIEWER_URL);
    assert.equal(win.options.webPreferences.sandbox, true);
    assert.equal(win.options.webPreferences.contextIsolation, true);
    assert.equal(win.options.webPreferences.nodeIntegration, false);
    assert.equal(win.options.webPreferences.webSecurity, true);
    assert.equal(win.options.webPreferences.webviewTag, false);
    assert.equal(getMenu().template[0].label, '文件');

    // 编辑窗口才能取当前文档；不返回绝对路径
    const docResult = await handlers['desktop:docxDocument'](docxEvent(win));
    assert.equal(docResult.filename, '原稿.docx');
    assert.equal(Buffer.from(docResult.bytes).equals(initial), true);
    assert.equal('filepath' in docResult, false);
    assert.deepEqual(await handlers['desktop:docxSave'](docxEvent(win), Buffer.from('not zip'), 0), { error: '文件不是有效的 .docx 文档' });
    assert.deepEqual(await handlers['desktop:docxSave'](docxEvent(win), savedValidBytes(), -1), { error: '无效的编辑版本' });

    // 脏状态只接受编辑窗口的布尔事件，并同步窗口标题
    onHandlers['desktop:docxDirty'](trustedMain, true, 1);
    assert(!win.title.startsWith('● '));
    onHandlers['desktop:docxDirty'](docxEvent(win), 'yes', 1);
    assert(!win.title.startsWith('● '));
    onHandlers['desktop:docxDirty'](docxEvent(win), true, 1);
    assert(win.title.startsWith('● 原稿.docx'), win.title);

    // 同一路径保存：写盘、更新指纹、清除脏状态
    const savedBytes = Buffer.concat([ZIP, Buffer.from('saved-1')]);
    const saved = await handlers['desktop:docxSave'](docxEvent(win), savedBytes, 1);
    assert.deepEqual(saved, { saved: true, filename: '原稿.docx', dirty: false });
    assert.equal((await fs.readFile(docPath)).subarray(4).toString(), 'saved-1');
    assert(!win.title.startsWith('● '));
    assert.equal(dialogCalls.save, 0);

    // 另存为：走系统保存框，新文件落盘，窗口文件名同步
    const saveAsPath = path.join(filesDir, '另存目标');
    dialogQueues.save.push({ canceled: false, filePath: saveAsPath });
    const savedAs = await handlers['desktop:docxSaveAs'](docxEvent(win), Buffer.concat([ZIP, Buffer.from('saved-as')]), 1);
    assert.deepEqual(savedAs, { saved: true, filename: '另存目标.docx', dirty: false });
    assert.equal((await fs.readFile(`${saveAsPath}.docx`)).subarray(4).toString(), 'saved-as');
    assert.equal((await handlers['desktop:docxDocument'](docxEvent(win))).filename, '另存目标.docx');

    // 冲突：外部修改磁盘文件后保存必须先询问；取消不覆盖，覆盖才写入
    await fs.writeFile(`${saveAsPath}.docx`, Buffer.concat([ZIP, Buffer.from('external')]));
    dialogQueues.message.push(2);
    const canceled = await handlers['desktop:docxSave'](docxEvent(win), Buffer.concat([ZIP, Buffer.from('mine')]), 1);
    assert.deepEqual(canceled, { canceled: true });
    assert.equal((await fs.readFile(`${saveAsPath}.docx`)).subarray(4).toString(), 'external');
    dialogQueues.message.push(0);
    const overwritten = await handlers['desktop:docxSave'](docxEvent(win), Buffer.concat([ZIP, Buffer.from('mine')]), 1);
    assert.deepEqual(overwritten, { saved: true, filename: '另存目标.docx', dirty: false });
    assert.equal((await fs.readFile(`${saveAsPath}.docx`)).subarray(4).toString(), 'mine');

    // 当前有未保存修改时，拒绝直接打开另一份 Word（避免静默覆盖窗口）
    onHandlers['desktop:docxDirty'](docxEvent(win), true, 2);
    const opensBefore = dialogCalls.open;
    const blocked = await handlers['desktop:editDocx'](trustedMain);
    assert.match(blocked.error, /未保存/);
    assert.equal(dialogCalls.open, opensBefore);
    // Word 脏时安装更新必须先被拦截，不能销毁窗口导致编辑丢失
    const blockedUpdate = await handlers['update:install'](trustedMain, path.join(filesDir, 'setup.exe'));
    assert.equal(blockedUpdate.ok, false);
    assert.match(blockedUpdate.message, /Word 文档有未保存的修改/);
    onHandlers['desktop:docxDirty'](docxEvent(win), false, 2);
    const cleanUpdate = await handlers['update:install'](trustedMain, path.join(filesDir, 'setup.exe'));
    assert.equal(cleanUpdate.ok, false);
    assert.doesNotMatch(cleanUpdate.message, /Word 文档有未保存的修改/);

    // 无未保存修改时复用同一个窗口并重新载入
    dialogQueues.open.push({ canceled: false, filePaths: [docPath] });
    const reopened = await handlers['desktop:editDocx'](trustedMain);
    assert.deepEqual(reopened, { opened: true, filename: '原稿.docx' });
    assert.equal(windows.filter((w) => w.options.webPreferences.preload?.includes('docx-editor-preload.cjs')).length, 1);
    assert.equal(win.webContents.url, VIEWER_URL);

    // 保存期间又有新编辑：主进程按 revision 判定仍为脏，旧 revision 的 false 不能清脏
    onHandlers['desktop:docxDirty'](docxEvent(win), true, 1);
    const racingSave = handlers['desktop:docxSave'](docxEvent(win), Buffer.concat([ZIP, Buffer.from('race-1')]), 1);
    onHandlers['desktop:docxDirty'](docxEvent(win), true, 2);
    const raceResult = await racingSave;
    assert.deepEqual(raceResult, { saved: true, filename: '原稿.docx', dirty: true });
    assert(win.title.startsWith('● 原稿.docx'), '保存期间的新编辑必须保持脏标题');
    onHandlers['desktop:docxDirty'](docxEvent(win), false, 1);
    assert(win.title.startsWith('● 原稿.docx'), '旧 revision 的干净通知必须被忽略');
    const secondSave = await handlers['desktop:docxSave'](docxEvent(win), Buffer.concat([ZIP, Buffer.from('race-2')]), 2);
    assert.deepEqual(secondSave, { saved: true, filename: '原稿.docx', dirty: false });
    assert(!win.title.startsWith('● '));
    assert.equal((await fs.readFile(docPath)).subarray(4).toString(), 'race-2');

    // 打开对话框期间当前文档变脏：选定新文件后也必须复查并拒绝覆盖
    const otherPath = path.join(filesDir, '另一份.docx');
    await fs.writeFile(otherPath, Buffer.concat([ZIP, Buffer.from('other')]));
    let resolveOpen;
    dialogQueues.open.push(new Promise((resolve) => { resolveOpen = resolve; }));
    const pendingOpen = handlers['desktop:editDocx'](trustedMain);
    await Promise.resolve();
    onHandlers['desktop:docxDirty'](docxEvent(win), true, 3);
    resolveOpen({ canceled: false, filePaths: [otherPath] });
    const racedOpen = await pendingOpen;
    assert.match(racedOpen.error, /未保存/);
    assert.equal((await handlers['desktop:docxDocument'](docxEvent(win))).filename, '原稿.docx');
    onHandlers['desktop:docxDirty'](docxEvent(win), false, 3);

    // 关闭时选「保存」后若期间有新编辑，不销毁窗口；再次关闭仍会询问
    onHandlers['desktop:docxDirty'](docxEvent(win), true, 4);
    dialogQueues.message.push(0);
    win.webContents.sent.length = 0;
    assert.equal(win.close(), true, '脏文档关闭应先被拦截');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(win.webContents.sent.at(-1), ['docx:command', 'save']);
    onHandlers['desktop:docxDirty'](docxEvent(win), true, 5);
    const closeSave = await handlers['desktop:docxSave'](docxEvent(win), Buffer.concat([ZIP, Buffer.from('close-race')]), 4);
    assert.equal(closeSave.dirty, true);
    assert.equal(win.destroyed, false, '关闭触发的保存若漏掉新编辑，不能销毁窗口');
    const messagesBefore = dialogCalls.message.length;
    dialogQueues.message.push(1);
    assert.equal(win.close(), true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(dialogCalls.message.length, messagesBefore + 1, '再次关闭必须重新询问用户');
    assert.equal(win.destroyed, true);

    // 关闭触发的保存若渲染层在 IPC 前失败（大文件/序列化失败），必须解除卡死，之后可以正常关闭
    dialogQueues.open.push({ canceled: false, filePaths: [docPath] });
    await handlers['desktop:editDocx'](trustedMain);
    const failedWin = docxWin();
    onHandlers['desktop:docxDirty'](docxEvent(failedWin), true, 1);
    dialogQueues.message.push(0);
    failedWin.webContents.sent.length = 0;
    assert.equal(failedWin.close(), true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(failedWin.webContents.sent.at(-1), ['docx:command', 'save']);
    onHandlers['desktop:docxSaveFailed'](docxEvent(failedWin));
    dialogQueues.message.push(1);
    assert.equal(failedWin.close(), true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(failedWin.destroyed, true, '保存失败后用户应能再次关闭并选择不保存');

    // 主窗口关闭但 Word 仍脏时，启动第二个实例不能因已销毁的 win 抛异常，且应重建主窗口
    dialogQueues.open.push({ canceled: false, filePaths: [docPath] });
    await handlers['desktop:editDocx'](trustedMain);
    const liveDocxWin = docxWin();
    onHandlers['desktop:docxDirty'](docxEvent(liveDocxWin), true, 1);
    const mainWin = windows.find((w) => w.options.webPreferences.preload?.includes(`desktop${path.sep}preload.cjs`) && !w.options.webPreferences.preload.includes('docx-editor'));
    assert.ok(mainWin, '应存在主窗口');
    mainWin.destroy();
    assert.equal(liveDocxWin.destroyed, false, '主窗口关闭时脏 Word 窗口应保留');
    const mainCountBefore = windows.filter((w) => w.options.webPreferences.preload?.includes(`desktop${path.sep}preload.cjs`) && !w.options.webPreferences.preload.includes('docx-editor')).length;
    assert.doesNotThrow(() => electron.app.emit('second-instance', {}, [], []));
    const mainCountAfter = windows.filter((w) => w.options.webPreferences.preload?.includes(`desktop${path.sep}preload.cjs`) && !w.options.webPreferences.preload.includes('docx-editor')).length;
    assert.equal(mainCountAfter, mainCountBefore + 1, '第二实例应重建已销毁的主窗口');

    // 渲染进程崩溃后 Word 窗口应被释放，不留下无法关闭的窗口
    liveDocxWin.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    assert.equal(liveDocxWin.destroyed, true);

    // 无效 .docx 不会创建/替换窗口
    const badPath = path.join(filesDir, '伪装.docx');
    await fs.writeFile(badPath, Buffer.from('not zip'));
    dialogQueues.open.push({ canceled: false, filePaths: [badPath] });
    const invalid = await handlers['desktop:editDocx'](trustedMain);
    assert.match(invalid.error, /不是有效的 \.docx/);
  });
});
