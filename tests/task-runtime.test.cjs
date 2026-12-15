'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const Module = require('node:module');

const runtime = require('../desktop/ai/task-runtime.cjs');

const DOC = { text: '# 标题\n\n一段正文。\n', filename: '文档.md' };
// store 的路径校验走 path.isAbsolute：Windows 盘符路径在 Linux CI 上不是绝对路径，会被判 null。
const DOC_PATH = process.platform === 'win32' ? 'C:\\docs\\a.md' : '/docs/a.md';
const FOLDER_PATH = process.platform === 'win32' ? 'C:\\docs' : '/docs';
const STEP = { stepIndex: 0, toolName: 'search_document', label: '检索当前文档', target: undefined, outcome: 'ok', durationMs: 12, resultCount: 3 };
const ITEM = { original: '旧句', suggested: '新句', position: '第 1 段', reason: '更简洁' };
const TICK = () => new Promise((resolve) => setTimeout(resolve, 20));

function makeRuntime(run) {
  const sent = [];
  const rt = runtime.createTaskRuntime({ run, send: (channel, payload) => sent.push({ channel, payload }) });
  // 条目 22 起主进程会另发 ai:task:changed 提示历史变更；事件断言只看事件通道，
  // 与真实渲染层订阅的是同一个入口。
  const events = () => sent.filter((item) => item.channel === 'ai:task:event').map((item) => item.payload);
  return { rt, sent, events };
}

// ---------------------------------------------------------------------------
// V8：入参校验
// ---------------------------------------------------------------------------

test('17C V8: goal / scope 校验——非法输入被拒且理由可读', () => {
  for (const bad of [undefined, null, '', '   ', 42, {}, [], 'x'.repeat(4001)]) {
    assert.throws(() => runtime.validTaskGoal(bad), /任务目标|任务/, `goal ${JSON.stringify(bad)?.slice(0, 20)}`);
  }
  assert.equal(runtime.validTaskGoal(' 把第二段改得更简洁 '), ' 把第二段改得更简洁 ');
  assert.deepEqual(runtime.validTaskScope(undefined), { document: true, folders: false });
  assert.deepEqual(runtime.validTaskScope({ folders: true }), { document: true, folders: true });
  assert.deepEqual(runtime.validTaskScope({ document: false, folders: true }), { document: false, folders: true });
  // 路径数组（设计稿字面写法）在这里被拒：渲染层不能指定检索路径。
  for (const bad of [{ folders: ['C:\\Users'] }, { document: 'yes' }, { paths: ['/etc'] }, { document: false }, [], 'all', 42, { folder: true }]) {
    assert.throws(() => runtime.validTaskScope(bad), /任务范围/, `scope ${JSON.stringify(bad)}`);
  }
});

test('17C V8: 事件校验——形状不对的事件整条丢弃，不静默修正', () => {
  const base = { taskId: 't_' + 'a'.repeat(10) };
  const step = { ...STEP, label: '检索当前文档' };
  assert.equal(runtime.validTaskEvent({ ...base, type: 'step-start', stepIndex: 0 }).type, 'step-start');
  const end = runtime.validTaskEvent({ ...base, type: 'step-end', ...step });
  assert.equal(end.durationMs, 12);
  assert.equal(end.resultCount, 3);
  assert.equal('target' in end, false, '没有 target 就不带这个键');
  const done = runtime.validTaskEvent({ ...base, type: 'done', text: '', items: [{ original: '一段正文。', suggested: '正文。', reason: '更简洁' }], trace: [step], truncated: false });
  assert.equal(done.items.length, 1);
  assert.equal(done.trace[0].label, '检索当前文档');
  // 单边条目（只有原文 + 理由的评论）是 parseReviewItems 的合法产物：必须放行，不能在边界被丢。
  const singleSided = runtime.validTaskEvent({ ...base, type: 'done', text: '', items: [{ original: '一段正文。', reason: '这句可删', position: '长'.repeat(2000) }], trace: [], truncated: false });
  assert.ok(singleSided, '单边条目不得让整条 done 被丢弃');
  assert.deepEqual(singleSided.items, [{ original: '一段正文。', reason: '这句可删', position: '长'.repeat(2000) }]);
  // 复审 A-1：坏步骤只丢自己。toolName 非字符串是硬错误，其余步骤与整条 done 必须保留。
  const badStep = runtime.validTaskEvent({ ...base, type: 'done', text: '', trace: [{ ...step, toolName: 42 }, step], truncated: false });
  assert.equal(badStep.trace.length, 1);
  // 展示字段超长是常态（target 会被塞完整路径），截断而不是丢掉整条 done。
  const longTarget = runtime.validTaskEvent({ ...base, type: 'done', text: '', trace: [{ ...step, target: 'x'.repeat(500) }], truncated: false });
  assert.equal(longTarget.trace[0].target.length, 100);
  for (const bad of [
    null, 'x', [], { ...base }, { ...base, type: 'text-delta' }, { ...base, type: 'nope' },
    { ...base, taskId: '../x', type: 'done', text: '' },
    { taskId: 't_abc', type: 'done', text: 'x'.repeat(60001) },
    { ...base, type: 'step-end', ...step, outcome: 'fine' },
    { ...base, type: 'step-end', ...step, durationMs: -1 },
    { ...base, type: 'step-end', ...step, durationMs: '12' },
    { ...base, type: 'step-start', stepIndex: 1.5 },
    { ...base, type: 'done', text: '', trace: 'none' },
    { ...base, type: 'done', text: '', trace: [], items: 'none' },
    { ...base, type: 'done', text: '', trace: [], items: Array(51).fill({ original: 'a', suggested: 'b' }) },
    { ...base, type: 'cancelled', text: '', steps: -1 },
    { ...base, type: 'error', message: { nested: true } },
  ]) assert.equal(runtime.validTaskEvent(bad), null, `应当丢弃：${JSON.stringify(bad)?.slice(0, 80)}`);
});

// ---------------------------------------------------------------------------
// 运行时：信任、单任务约束、取消、事件出口
// ---------------------------------------------------------------------------

test('17C: 未信任事件被拒，连 run 都不会被调用', async () => {
  let runs = 0;
  const { rt } = makeRuntime(async () => { runs += 1; return {}; });
  const result = await rt.start('整理一下', null, { trusted: false, document: DOC });
  assert.deepEqual(result, { ok: false, message: '不受信任的任务请求' });
  assert.deepEqual(await rt.cancel('t_abcdefgh', { trusted: false }), { ok: false, message: '不受信任的任务请求' });
  assert.deepEqual(await rt.start('整理一下', null, { document: DOC }), { ok: false, message: '不受信任的任务请求' }, '缺 trusted 等同不受信任');
  assert.equal(runs, 0);
});

test('17C: start 立即返回 taskId；事件逐步到达并按序发出 done；单任务约束', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let runs = 0;
  const { rt, sent, events } = makeRuntime(async (options) => {
    runs += 1;
    options.onStepStart();
    options.onStepFinish({ ...STEP, label: '检索当前文档' });
    await gate;
    return { text: '[]', items: [], trace: [{ ...STEP, label: '检索当前文档' }], truncatedByStepLimit: false };
  });
  const started = await rt.start('整理一下', null, { trusted: true, document: DOC });
  assert.equal(started.ok, true);
  assert.match(started.taskId, /^t_[a-z0-9]{6,40}$/);
  await TICK();
  assert.deepEqual(sent.map((s) => [s.channel, s.payload.type]), [['ai:task:event', 'step-start'], ['ai:task:event', 'step-end']], 'done 之前先有逐步事件');
  assert.equal(sent[1].payload.durationMs, 12);
  // 第二个任务被拒绝，不排队；取消要带对 taskId。
  assert.deepEqual(await rt.start('另一个', null, { trusted: true, document: DOC }), { ok: false, message: '已有一个任务正在进行，请先等待完成或中断' });
  assert.deepEqual(await rt.cancel('t_zzzzzzzz', { trusted: true }), { ok: false, message: '没有正在进行的任务' });
  assert.deepEqual(await rt.cancel('bad', { trusted: true }), { ok: false, message: '无效的任务标识' });
  assert.equal(rt.isActive(), true);
  release();
  await TICK();
  assert.equal(events().at(-1).type, 'done');
  assert.equal(events().at(-1).items.length, 0);
  assert.equal(rt.isActive(), false, '结束后释放');
  assert.equal(runs, 1);
});

test('17C: cancel → abort 传到 run；run 返回 cancelled 时发 cancelled 而不是 done', async () => {
  let sawAborted = false;
  const { rt, sent, events } = makeRuntime(async (options) => {
    options.onStepStart();
    options.onStepFinish({ ...STEP, label: '检索当前文档' });
    // 模拟 harness：中断后返回已完成部分。
    await new Promise((resolve) => options.signal.addEventListener('abort', () => resolve(), { once: true }));
    sawAborted = options.signal.aborted;
    return { text: '', items: null, trace: [{ ...STEP }], cancelled: true };
  });
  const { taskId } = await rt.start('整理一下', null, { trusted: true, document: DOC });
  await TICK();
  assert.deepEqual(await rt.cancel(taskId, { trusted: true }), { ok: true });
  await TICK();
  assert.equal(sawAborted, true);
  assert.equal(events().at(-1).type, 'cancelled');
  assert.equal(events().at(-1).steps, 1, '保留的已完成步骤数');
  assert.equal(sent.some((s) => s.payload.type === 'done'), false);
  assert.equal(rt.isActive(), false);
});

test('17C: run 抛错 → error 事件带中文原因；范围不含文档时不要求 document；folders 由 resolveFolders 决定', async () => {
  const seen = [];
  const { rt, sent, events } = makeRuntime(async (options) => {
    seen.push({ folders: options.folders, document: options.document });
    throw new Error('AI 服务请求过于频繁，请稍后重试');
  });
  const started = await rt.start('看看文件夹', { document: false, folders: true }, { trusted: true, resolveFolders: () => ['C:/x'] });
  assert.equal(started.ok, true, '没有 document 也能开始');
  await TICK();
  assert.equal(events().at(-1).type, 'error');
  assert.equal(events().at(-1).message, 'AI 服务请求过于频繁，请稍后重试');
  // 主进程拼错的事件（durationMs 为字符串）不会以半合法形状漏出去。
  const { rt: rt2, sent: sent2 } = makeRuntime(async (options) => {
    options.onStepFinish({ ...STEP, durationMs: '12' });
    return { text: '', items: null, trace: [] };
  });
  await rt2.start('x', null, { trusted: true, document: DOC });
  await TICK();
  assert.deepEqual(sent2.filter((s) => s.channel === 'ai:task:event').map((s) => s.payload.type), ['done']);
});

// ---------------------------------------------------------------------------
// main.cjs 接线：未信任 event 走不到 runtime；可信 event 把 goal 原样透传
// ---------------------------------------------------------------------------

async function withMainIpc(run) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-task-runtime-'));
  const app = new EventEmitter();
  app.requestSingleInstanceLock = () => true;
  // 注册 IPC 的启动链挂在 whenReady 后面：这里让它立刻 resolve，再等一拍让 handler 注册完。
  app.whenReady = () => Promise.resolve();
  app.getPath = (name) => (name === 'userData' ? userData : os.tmpdir());
  app.quit = () => {};
  const handlers = {};
  const pushed = [];
  const webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler() {},
    send(channel, payload) { pushed.push({ channel, payload }); },
    session: Object.assign(new EventEmitter(), { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }),
  });
  class BrowserWindow { constructor() { this.webContents = webContents; } once() {} on() {} loadFile() {} show() {} isDestroyed() { return false; } }
  const electron = {
    app,
    BrowserWindow,
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu: () => {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; }, on() {} },
    shell: {},
    session: {},
    net: {},
    // main.cjs 顶层就要注册预览用的自定义协议，桩里给齐两个入口。
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
  };
  const mainPath = require.resolve('../desktop/main.cjs');
  delete require.cache[mainPath];
  const previousUserData = process.env.INKSTONE_USER_DATA;
  process.env.INKSTONE_USER_DATA = userData;
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try { require(mainPath); } finally { Module._load = originalLoad; }
  try {
    // 启动链是 async：等它把 handler 注册完（createWindow 之后的收尾不再碰 IPC）。
    for (let i = 0; i < 40 && !handlers['ai:task:start']; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const trusted = { senderFrame: { url: require('node:url').pathToFileURL(path.resolve(__dirname, '../web/index.html')).href } };
    return await run(handlers, trusted, pushed);
  } finally {
    delete require.cache[mainPath];
    if (previousUserData === undefined) delete process.env.INKSTONE_USER_DATA; else process.env.INKSTONE_USER_DATA = previousUserData;
    await fs.rm(userData, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// preload 与主进程各写一份校验（沙箱 preload 不能 require 本地文件）：同一组输入两边结论必须相同
// ---------------------------------------------------------------------------

function loadPreload() {
  let exposed = null;
  const listeners = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'desktop') exposed = value; } },
    ipcRenderer: {
      invoke: async () => ({ ok: true }),
      on: (channel, listener) => { listeners[channel] = listener; },
      removeListener() {},
    },
  };
  const preloadPath = require.resolve('../desktop/preload.cjs');
  delete require.cache[preloadPath];
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try { require(preloadPath); } finally { Module._load = originalLoad; }
  assert.ok(exposed?.ai, 'preload 应暴露 desktop.ai');
  return { ai: exposed.ai, listeners };
}

function outcome(fn) {
  try { return { ok: true, value: fn() }; } catch (error) { return { ok: false, message: error.message }; }
}

test('17C V8: preload 与主进程的任务校验口径一致（事件/goal/scope/taskId 同一组输入同结论）', () => {
  const { ai, listeners } = loadPreload();
  const base = { taskId: 't_' + 'a'.repeat(10) };
  const step = { ...STEP, label: '检索当前文档' };
  const vector = [
    null, 'x', [], { ...base }, { ...base, type: 'text-delta' },
    { ...base, type: 'step-start', stepIndex: 0 }, { ...base, type: 'step-start', stepIndex: -1 },
    { ...base, type: 'step-end', ...step }, { ...base, type: 'step-end', ...step, durationMs: '12' }, { ...base, type: 'step-end', ...step, resultCount: null },
    { ...base, type: 'done', text: '', items: [{ original: 'a', suggested: 'b', reason: null }], trace: [step], truncated: 1 },
    { ...base, type: 'done', text: '', trace: [{ ...step, toolName: 42 }] }, { ...base, type: 'done', text: 'x'.repeat(60001) },
    { ...base, type: 'done', text: 'ok', notice: null },
    { ...base, type: 'error' }, { ...base, type: 'cancelled', text: '', steps: 0 }, { ...base, type: 'cancelled', text: '', steps: 1.5 },
    { ...base, taskId: '../x', type: 'error' },
    // —— 复审 C-1 补的边角：两份副本必须同结论，改一处必须改另一处 ——
    undefined,
    { ...base, type: 'step-start', stepIndex: NaN }, { ...base, type: 'step-start', stepIndex: Number.MAX_SAFE_INTEGER + 1 },
    { ...base, type: 'cancelled', text: '', steps: Number.MAX_SAFE_INTEGER + 1 },
    { ...base, type: 'done', text: 'x'.repeat(60000), trace: [] },
    { ...base, type: 'done', text: '', trace: ['x'] },
    { ...base, type: 'done', text: '', trace: [], items: [] },
    { ...base, type: 'done', text: '', trace: [], items: ['x'] },
    { ...base, type: 'done', text: '', trace: [], items: [{ ...ITEM, original: undefined }] },
    { ...base, type: 'done', text: '', trace: [], items: [{ ...ITEM, suggested: undefined }] },
    { ...base, type: 'done', text: '', trace: [], items: [{ original: '', suggested: '' }] },
    { ...base, type: 'done', text: '', trace: [], items: [{ ...ITEM, reason: 'x'.repeat(2000), position: 'y'.repeat(2000) }] },
    { ...base, type: 'done', text: '', trace: [], items: [{ ...ITEM, reason: 'x'.repeat(2001) }] },
    { ...base, type: 'done', text: '', trace: [], items: [{ ...ITEM, original: 'a'.repeat(2001), suggested: 'b' }] },
    { ...base, type: 'done', text: '', trace: [], items: [ITEM, 'x', { ...ITEM, reason: 42 }], extra: 1 },
    { ...base, type: 'step-end', ...step, target: '😀'.repeat(51) }, { ...base, type: 'step-end', ...step, target: '😀'.repeat(50) },
    Object.assign(Object.create(null), { ...base, type: 'error', message: 'x'.repeat(500) }),
  ];
  let received = [];
  ai.onTaskEvent((payload) => received.push(payload));
  const listener = listeners['ai:task:event'];
  assert.equal(typeof listener, 'function', 'onTaskEvent 应订阅 ai:task:event');
  for (const payload of vector) {
    received = [];
    listener({}, payload); // (_event, payload)，与 Electron 的调用形状一致
    assert.deepEqual(received[0] ?? null, runtime.validTaskEvent(payload), `两边结论不同：${JSON.stringify(payload)?.slice(0, 90)}`);
  }
  // 单条不合规只丢那一条，其余条目与整条 done 保留（复审 A-1：不能因一条把整批成果丢掉）。
  const mixed = runtime.validTaskEvent({ ...base, type: 'done', text: '', trace: [], items: [ITEM, { ...ITEM, reason: 'x'.repeat(2001) }] });
  assert.deepEqual(mixed.items, [ITEM]);
  for (const goal of [undefined, null, '', '   ', 42, 'x'.repeat(4001), 'x'.repeat(4000), '正常目标']) {
    const preloadSide = outcome(() => ai.taskStart(goal, { document: true }, DOC));
    const mainSide = outcome(() => runtime.validTaskGoal(goal));
    assert.equal(preloadSide.ok, mainSide.ok, `goal ${JSON.stringify(goal)?.slice(0, 20)}`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message);
  }
  for (const scope of [undefined, null, { folders: true }, { document: false }, { folders: ['C:/'] }, 'all', { document: 'yes' }]) {
    const preloadSide = outcome(() => ai.taskStart('目标', scope, DOC));
    const mainSide = outcome(() => runtime.validTaskScope(scope));
    assert.equal(preloadSide.ok, mainSide.ok, `scope ${JSON.stringify(scope)}`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message);
  }
  assert.deepEqual(outcome(() => ai.taskCancel('bad')), outcome(() => runtime.validTaskId('bad')));
  assert.equal(outcome(() => ai.taskCancel('t_abcdefgh1')).ok, true);
});

test('17C V8: parseReviewItems 的产物一定能过两份事件校验（校验层不得比生产者更严）', async () => {
  const { ai, listeners } = loadPreload();
  const { parseReviewItems } = await import('../desktop/ai/schema.mjs');
  const model = JSON.stringify([
    { original: '只有原文和理由的评论', position: '第 1 段', reason: '长'.repeat(2000) },
    { suggested: '只有建议', position: '长'.repeat(2000) },
    { original: '旧', suggested: '新', reason: 'x'.repeat(2000) },
    { reason: '两者都没有，解析器自己会丢' },
  ]);
  const items = parseReviewItems(model);
  assert.equal(items.length, 3);
  const payload = { taskId: 't_abcdefgh1', type: 'done', text: model, trace: [], truncated: false, items };
  const fromMain = runtime.validTaskEvent(payload);
  assert.ok(fromMain, '主进程侧不得整条丢弃真实产物');
  assert.deepEqual(fromMain.items, items);
  const received = [];
  ai.onTaskEvent((p) => received.push(p));
  listeners['ai:task:event']({}, fromMain);
  assert.deepEqual(received[0], fromMain, 'preload 侧不得整条丢弃真实产物');
});

test('17C V8: main 侧 IPC——未信任 event 被拒；可信 event 透传到 runtime 并按同一口径校验', async () => {
  await withMainIpc(async (handlers, trusted, pushed) => {
    assert.equal(typeof handlers['ai:task:start'], 'function');
    assert.equal(typeof handlers['ai:task:cancel'], 'function');
    for (const event of [{}, { senderFrame: null }, { senderFrame: { url: 'https://evil.example/' } }, { senderFrame: { url: 'file:///C:/elsewhere/index.html' } }]) {
      assert.deepEqual(await handlers['ai:task:start'](event, '整理一下', null, DOC), { ok: false, message: '不受信任的任务请求' });
      assert.deepEqual(await handlers['ai:task:cancel'](event, 't_abcdefgh'), { ok: false, message: '不受信任的任务请求' });
      // 条目 22 的三条历史通道各自独立校验：新增 IPC 不能靠「反正 preload 会挡」。
      assert.deepEqual(await handlers['ai:task:list'](event), { ok: false, message: '不受信任的任务请求' });
      assert.deepEqual(await handlers['ai:task:rename'](event, 't_abcdefgh1', '改名'), { ok: false, message: '不受信任的任务请求' });
      assert.deepEqual(await handlers['ai:task:delete'](event, 't_abcdefgh1'), { ok: false, message: '不受信任的任务请求' });
    }
    assert.deepEqual(await handlers['ai:task:start'](trusted, 'x'.repeat(4001), null, DOC), { ok: false, message: '任务目标超过 4000 字限制' });
    assert.deepEqual(await handlers['ai:task:start'](trusted, '整理一下', { folders: ['C:/'] }, DOC), { ok: false, message: '无效的任务范围' });
    assert.deepEqual(await handlers['ai:task:start'](trusted, '整理一下', null, null), { ok: false, message: '当前没有可供任务读取的文档' });
    // 可信 + 合法：接线成立，start 立即返回 taskId（真实 runTask 会在临时 userData 里找不到 provider 配置并走 error 事件，win 未建所以事件出口为空操作）。
    const started = await handlers['ai:task:start'](trusted, '整理一下', { document: true }, DOC);
    assert.equal(started.ok, true);
    assert.match(started.taskId, /^t_/);
    // 真实 runTask 在临时 userData 里找不到 provider 配置：走 error 事件，经 webContents.send 出去——接线全程成立。
    const taskEvents = () => pushed.filter((item) => item.channel === 'ai:task:event');
    for (let i = 0; i < 40 && !taskEvents().length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(taskEvents().length, 1);
    const [event] = taskEvents();
    assert.equal(event.payload.type, 'error');
    assert.match(event.payload.message, /尚未配置 AI 服务/);
    assert.equal(event.payload.taskId, started.taskId);
    // 条目 22：终态落盘后另发 ai:task:changed，渲染层据此重拉历史列表。
    // 落盘在事件之后异步进行（面板不等磁盘），所以要等它到达。
    const changed = () => pushed.some((item) => item.channel === 'ai:task:changed' && item.payload.taskId === started.taskId);
    for (let i = 0; i < 100 && !changed(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(changed(), '终态写盘后应发 ai:task:changed');
  });
});

// ---------------------------------------------------------------------------
// 条目 22：任务历史——start 落 running，终态落结果；历史写坏不影响任务本身
// ---------------------------------------------------------------------------

function makeRuntimeWithStore(run, { writeOverride = null } = {}) {
  const { createTaskStore } = require('../desktop/ai/task-store.cjs');
  let disk = { version: 1, tasks: [] };
  const store = createTaskStore({
    read: async () => JSON.parse(JSON.stringify(disk)),
    write: writeOverride || (async (next) => { disk = JSON.parse(JSON.stringify(next)); }),
  });
  const sent = [];
  const rt = runtime.createTaskRuntime({ run, send: (channel, payload) => sent.push({ channel, payload }), store });
  return { rt, sent, disk: () => disk };
}

test('22 T2: start 先落 running 记录，done 补终态与成果计数', async () => {
  const { rt, disk } = makeRuntimeWithStore(async (options) => {
    options.onStepStart();
    options.onStepFinish({ ...STEP, label: '检索当前文档' });
    return { text: '一共两处', items: [ITEM, { ...ITEM, original: '第二处' }], trace: [{ ...STEP, label: '检索当前文档' }] };
  });
  const started = await rt.start('  检查全文  ', null, { trusted: true, document: DOC, documentPath: DOC_PATH, folderPath: FOLDER_PATH });
  // store 的写入走串行队列：等终态落盘再断言，不假设只差一个 tick。
  for (let i = 0; i < 100 && disk().tasks[0]?.status !== 'done'; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const [task] = disk().tasks;
  assert.equal(task.id, started.taskId);
  assert.equal(task.title, '检查全文');
  assert.equal(task.status, 'done');
  assert.ok(task.finishedAt);
  assert.equal(task.documentPath, DOC_PATH);
  assert.equal(task.folderPath, FOLDER_PATH);
  assert.equal(task.proposalCount, 2);
  assert.equal(task.summary, '一共两处');
  assert.equal(task.steps.length, 1);
  assert.equal(task.steps[0].durationMs, 12);
});

test('22 T2: 中断与失败各写终态', async () => {
  const cancelled = makeRuntimeWithStore(async (options) => {
    options.onStepStart();
    options.onStepFinish({ ...STEP });
    await new Promise((resolve) => options.signal.addEventListener('abort', () => resolve(), { once: true }));
    return { text: '', items: null, trace: [{ ...STEP }], cancelled: true };
  });
  const { taskId } = await cancelled.rt.start('整理一下', null, { trusted: true, document: DOC });
  await TICK();
  await cancelled.rt.cancel(taskId, { trusted: true });
  await TICK();
  assert.equal(cancelled.disk().tasks[0].status, 'cancelled');
  assert.equal(cancelled.disk().tasks[0].steps.length, 1, '中断保留已完成步骤');

  const failed = makeRuntimeWithStore(async () => { throw new Error('网关返回 503'); });
  await failed.rt.start('看一下', null, { trusted: true, document: DOC });
  await TICK();
  assert.equal(failed.disk().tasks[0].status, 'error');
  assert.equal(failed.disk().tasks[0].summary, '网关返回 503');
});

test('22 T2: 历史写盘失败不阻断任务——没有历史不能连活都干不了', async () => {
  const { rt, sent } = makeRuntimeWithStore(
    async () => ({ text: '结果', items: [], trace: [] }),
    { writeOverride: async () => { throw new Error('磁盘只读'); } },
  );
  const started = await rt.start('整理一下', null, { trusted: true, document: DOC });
  assert.equal(started.ok, true, 'create 写失败不影响启动');
  await TICK();
  const events = sent.filter((item) => item.channel === 'ai:task:event').map((item) => item.payload);
  assert.equal(events.at(-1).type, 'done', '任务本身照常完成');
});

test('22 T2: create 写盘失败过，任务跑完后终态仍能补进历史', async () => {
  const { createTaskStore } = require('../desktop/ai/task-store.cjs');
  let failFirst = true;
  let disk = { version: 1, tasks: [] };
  const store = createTaskStore({
    read: async () => JSON.parse(JSON.stringify(disk)),
    write: async (next) => {
      if (failFirst) { failFirst = false; throw new Error('磁盘忙'); }
      disk = JSON.parse(JSON.stringify(next));
    },
  });
  const rt = runtime.createTaskRuntime({ run: async () => ({ text: '完成', items: [], trace: [] }), send: () => {}, store });
  await rt.start('补写测试', null, { trusted: true, document: DOC, documentPath: DOC_PATH });
  for (let i = 0; i < 100 && !disk.tasks.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(disk.tasks.length, 1, 'create 失败，但任务成果不能凭空消失');
  assert.equal(disk.tasks[0].status, 'done');
  assert.equal(disk.tasks[0].summary, '完成');
  assert.equal(disk.tasks[0].goal, '补写测试');
  assert.equal(disk.tasks[0].documentPath, DOC_PATH);
});

test('22 T2: 写盘慢不能拖慢 start 的返回（17C 的「立即返回」承诺）', async () => {
  const { createTaskStore } = require('../desktop/ai/task-store.cjs');
  let releaseWrite;
  let firstWrite = true;
  const store = createTaskStore({
    read: async () => ({ version: 1, tasks: [] }),
    // 第一次写挂起，模拟慢盘；后续写直接完成，避免测试结束时还挂着定时器。
    write: async () => {
      if (!firstWrite) return;
      firstWrite = false;
      await new Promise((resolve) => { releaseWrite = resolve; });
    },
  });
  const sent = [];
  const rt = runtime.createTaskRuntime({ run: async () => ({ text: '', items: [], trace: [] }), send: (channel, payload) => sent.push({ channel, payload }), store });
  const started = await Promise.race([
    rt.start('整理一下', null, { trusted: true, document: DOC }),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 100)),
  ]);
  assert.notEqual(started, 'timeout', 'start 不能被历史写入阻塞');
  assert.equal(started.ok, true);
  // store 的变更走串行队列，写到 write() 要经过几个微任务：先等它真的挂起再放行。
  for (let i = 0; i < 50 && typeof releaseWrite !== 'function'; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(typeof releaseWrite, 'function', '第一次写盘应当已经挂起');
  releaseWrite();
  await TICK();
  const events = sent.filter((item) => item.channel === 'ai:task:event').map((item) => item.payload);
  assert.equal(events.at(-1).type, 'done', '写盘完成后再开跑，终态照常');
});
