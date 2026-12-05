'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const storeModule = require('../desktop/ai/task-store.cjs');
const { sanitizeTask, sanitizeTasks, createTaskStore, deriveTitle, validTitle, TASK_STORE_MAX, TASK_TITLE_MAX } = storeModule;

const ID = 't_abcdefgh1';
const NOW = Date.parse('2026-12-05T10:00:00.000Z');
const iso = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();

function base(overrides = {}) {
  return {
    id: ID,
    goal: '找出文档里的逻辑漏洞并给出修改建议',
    status: 'done',
    createdAt: iso(),
    finishedAt: iso(1000),
    scope: { document: true, folders: false },
    documentPath: 'C:\\docs\\a.md',
    folderPath: 'C:\\docs',
    steps: [{ stepIndex: 0, toolName: 'search_document', label: '检索当前文档', outcome: 'ok', durationMs: 12, resultCount: 3 }],
    summary: '共 2 处建议',
    proposalCount: 2,
    ...overrides,
  };
}

function memoryStore(initial = { version: 1, tasks: [] }) {
  let disk = JSON.parse(JSON.stringify(initial));
  let fail = false;
  const writes = [];
  const store = createTaskStore({
    read: async () => JSON.parse(JSON.stringify(disk)),
    write: async (next) => {
      if (fail) throw new Error('模拟写盘失败');
      writes.push(next);
      disk = JSON.parse(JSON.stringify(next));
    },
    now: () => NOW,
  });
  return { store, writes, disk: () => disk, failOn: () => { fail = true; }, failOff: () => { fail = false; } };
}

// ---------------------------------------------------------------------------
// 单条记录
// ---------------------------------------------------------------------------

test('22 T1: 非法记录整条丢弃，不修正成另一个值', () => {
  for (const bad of [
    null, undefined, 'x', [], 42,
    base({ id: '../etc' }), base({ id: 'x' }), base({ id: 't_ab' }),
    base({ goal: '' }), base({ goal: '   ' }), base({ goal: 42 }),
    base({ createdAt: 'not-a-date' }), base({ createdAt: 12345 }),
  ]) assert.equal(sanitizeTask(bad), null, `应当丢弃：${JSON.stringify(bad)?.slice(0, 80)}`);
});

test('22 T1: 可选字段坏掉不退化成整条丢弃', () => {
  const noTitle = sanitizeTask(base({ title: undefined }));
  assert.equal(noTitle.title, '找出文档里的逻辑漏洞并给出修改建议', '标题缺失由 goal 首行补出');
  const emptyTitle = sanitizeTask(base({ title: '   ' }));
  assert.equal(emptyTitle.title, '找出文档里的逻辑漏洞并给出修改建议');

  const badPath = sanitizeTask(base({ documentPath: 'docs/a.md' }));
  assert.equal(badPath.documentPath, null, '相对路径不接受');
  const badExt = sanitizeTask(base({ documentPath: `${process.platform === 'win32' ? 'C:\\docs' : '/docs'}/a.exe` }));
  assert.equal(badExt.documentPath, null, '扩展名白名单之外不接受');
  const badFolder = sanitizeTask(base({ folderPath: 'relative\\dir' }));
  assert.equal(badFolder.folderPath, null);

  assert.equal(sanitizeTask(base({ status: 'nope' })).status, 'error');
  assert.equal(sanitizeTask(base({ proposalCount: -1 })).proposalCount, 0);
  assert.equal(sanitizeTask(base({ proposalCount: 1.5 })).proposalCount, 0);
  assert.equal(sanitizeTask(base({ summary: 42 })).summary, '');
});

test('22 T1: 步骤逐条校验——坏的那一步只丢自己，超 30 条截断', () => {
  const mixed = sanitizeTask(base({ steps: [
    { stepIndex: 0, toolName: 'search_document', label: '好的一步', outcome: 'ok', durationMs: 12, resultCount: 3 },
    { stepIndex: 1, toolName: 'search_document', outcome: 'ok', durationMs: '12' },
    { stepIndex: 2, toolName: 'search_document', outcome: 'ok', durationMs: 5 },
    'not-an-object',
  ] }));
  assert.equal(mixed.steps.length, 2);
  assert.deepEqual(mixed.steps.map((step) => step.stepIndex), [0, 2]);

  const many = sanitizeTask(base({ steps: Array.from({ length: 40 }, (_, i) => ({ stepIndex: i, toolName: 'read_document', outcome: 'ok', durationMs: i })) }));
  assert.equal(many.steps.length, 30, '步骤上限 30');
});

// ---------------------------------------------------------------------------
// 列表
// ---------------------------------------------------------------------------

test('22 T1: 列表按时间降序、同 id 去重、坏条目跳过', () => {
  const state = sanitizeTasks({ version: 1, tasks: [
    base({ id: 't_old000001', createdAt: iso(-5000) }),
    base({ id: 't_new000001', createdAt: iso(5000) }),
    base({ id: 't_new000001', createdAt: iso(6000) }),
    base({ id: 't_bad000001', createdAt: 'nope' }),
    'junk',
  ] });
  assert.deepEqual(state.tasks.map((task) => task.id), ['t_new000001', 't_old000001']);
  assert.equal(state.tasks[0].createdAt, iso(5000), '重复 id 保留第一条');
});

test('22 T1: 超 200 条只淘汰最旧的终态，running 不淘汰', () => {
  const tasks = Array.from({ length: TASK_STORE_MAX + 5 }, (_, i) => base({
    id: `t_${String(i).padStart(9, '0')}`,
    createdAt: iso(i * 1000),
    status: i === 0 ? 'running' : 'done',
  }));
  const state = sanitizeTasks({ version: 1, tasks }, { now: NOW });
  assert.equal(state.tasks.length, TASK_STORE_MAX);
  assert.ok(state.tasks.some((task) => task.id === 't_000000000'), '最旧的 running 必须保留');
  assert.equal(state.tasks.some((task) => task.id === 't_000000001'), false, '最旧的终态被淘汰');
});

test('22 T1: 崩溃残留的 running 与多余 running 在读取时纠正', () => {
  const stale = sanitizeTasks({ version: 1, tasks: [base({ status: 'running', finishedAt: null, createdAt: iso(-25 * 60 * 60 * 1000) })] }, { now: NOW });
  assert.equal(stale.tasks[0].status, 'error');
  assert.equal(stale.tasks[0].summary, '上次运行未正常结束');

  const fresh = sanitizeTasks({ version: 1, tasks: [base({ status: 'running', finishedAt: null, createdAt: iso(-1000) })] }, { now: NOW });
  assert.equal(fresh.tasks[0].status, 'running', '24 小时内的 running 保留');

  const two = sanitizeTasks({ version: 1, tasks: [
    base({ id: 't_first00001', status: 'running', finishedAt: null, createdAt: iso(-2000) }),
    base({ id: 't_second0001', status: 'running', finishedAt: null, createdAt: iso(-1000) }),
  ] }, { now: NOW });
  assert.equal(two.tasks.filter((task) => task.status === 'running').length, 1, 'running 唯一');
  assert.equal(two.tasks.find((task) => task.id === 't_first00001').status, 'error');
});

// ---------------------------------------------------------------------------
// 标题
// ---------------------------------------------------------------------------

test('22 T1: 标题派生与校验', () => {
  assert.equal(deriveTitle('\n\n  第一行标题  \n第二行'), '第一行标题');
  assert.equal(deriveTitle(''), '未命名任务');
  assert.equal(deriveTitle('长'.repeat(100)).length, 60);
  assert.equal(deriveTitle('😀'.repeat(61)).endsWith('😀'), true, '截断不留半个代理对');
  assert.equal(validTitle('  改名  '), '改名');
  for (const bad of ['', '   ', 'x'.repeat(TASK_TITLE_MAX + 1), 42, null]) {
    assert.throws(() => validTitle(bad), /标题/, `应当拒绝：${JSON.stringify(bad)?.slice(0, 20)}`);
  }
});

// ---------------------------------------------------------------------------
// store
// ---------------------------------------------------------------------------

test('22 T1: create → finish → list，running 先落盘、终态再落盘', async () => {
  const { store, writes, disk } = memoryStore();
  await store.create({ id: ID, goal: '整理第二段', scope: { document: true }, documentPath: 'C:\\docs\\a.md', folderPath: 'C:\\docs' });
  assert.equal(writes.length, 1);
  assert.equal(disk().tasks[0].status, 'running');
  assert.equal(disk().tasks[0].title, '整理第二段');

  const finished = await store.finish(ID, { status: 'done', steps: [{ stepIndex: 0, toolName: 'read_document', outcome: 'ok', durationMs: 3 }], summary: '完成', proposalCount: 2 });
  assert.equal(finished.status, 'done');
  assert.equal(finished.proposalCount, 2);
  assert.ok(finished.finishedAt);
  const listed = await store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].status, 'done');
  assert.equal(listed[0].steps.length, 1);
});

test('22 T1: 写盘失败时内存回滚，列表与磁盘保持旧值', async () => {
  const { store, failOn } = memoryStore();
  await store.create({ id: ID, goal: '原目标', scope: { document: true } });
  failOn();
  await assert.rejects(() => store.rename(ID, '新标题'), /模拟写盘失败/);
  assert.equal((await store.list())[0].title, '原目标');
  await assert.rejects(() => store.remove(ID), /模拟写盘失败/);
  assert.equal((await store.list()).length, 1);
});

test('22 T1: 重命名与删除实时生效；不存在的 id 报错而不是静默', async () => {
  const { store } = memoryStore();
  await store.create({ id: ID, goal: '目标', scope: { document: true } });
  assert.equal(await store.rename(ID, '  改过的标题 '), '改过的标题');
  assert.equal((await store.list())[0].title, '改过的标题');
  assert.equal(await store.rename('t_notexist1', 'x').catch((error) => error.message), '任务不存在或已被删除');
  assert.equal(await store.remove(ID), true);
  assert.equal(await store.remove(ID), false, '重复删除返回 false');
  assert.deepEqual(await store.list(), []);
});

test('22 T1: 读盘失败进入只读降级——不覆盖原文件，恢复后继续', async () => {
  let broken = true;
  let writes = 0;
  const store = createTaskStore({
    read: async () => {
      if (broken) throw Object.assign(new Error('文件被占用'), { code: 'EBUSY' });
      return { version: 1, tasks: [] };
    },
    write: async () => { writes += 1; },
    now: () => NOW,
  });
  assert.deepEqual(await store.list(), [], '读不到时列表为空，不抛到渲染层');
  await assert.rejects(() => store.create({ id: ID, goal: '新任务', scope: { document: true } }), /无法读取/);
  assert.equal(writes, 0, '降级期间一次都不许写盘——否则原文件被整体替换');
  broken = false;
  const created = await store.create({ id: ID, goal: '新任务', scope: { document: true } });
  assert.equal(created.status, 'running');
  assert.equal(writes, 1, '读恢复后正常写入');
});

test('22 T1: 首次读盘期间的并发写入不会覆盖已有历史', async () => {
  let disk = { version: 1, tasks: [base({ id: 't_one0000001' }), base({ id: 't_two0000001' }), base({ id: 't_three00001' })] };
  const store = createTaskStore({
    // 50ms 读延迟：旧实现「先置 loaded 再 await」，这期间 create 会拿到空列表并整体覆盖。
    read: async () => { await new Promise((resolve) => setTimeout(resolve, 50)); return JSON.parse(JSON.stringify(disk)); },
    write: async (next) => { disk = JSON.parse(JSON.stringify(next)); },
    now: () => NOW,
  });
  const [listed] = await Promise.all([
    store.list(),
    store.create({ id: 't_new0000001', goal: '新任务', scope: { document: true } }),
  ]);
  assert.equal(listed.length, 3);
  assert.equal(disk.tasks.length, 4, '磁盘上原有三条必须还在');
  assert.ok(disk.tasks.some((task) => task.id === 't_new0000001'));
});

test('22 T1: 明确没有活动任务时，24 小时内的 running 也按崩溃残留纠正', async () => {
  const fresh = base({ status: 'running', finishedAt: null, createdAt: iso(-1000) });
  const state = sanitizeTasks({ version: 1, tasks: [fresh] }, { now: NOW, hasActiveTask: false });
  assert.equal(state.tasks[0].status, 'error');
  assert.equal(state.tasks[0].summary, '上次运行未正常结束');

  const store = createTaskStore({
    read: async () => ({ version: 1, tasks: [base({ status: 'running', finishedAt: null, createdAt: iso(-1000) })] }),
    write: async () => {},
    now: () => NOW,
    hasActiveTask: () => false,
  });
  assert.equal((await store.list())[0].status, 'error', 'store 读盘时就按活动状态纠正，不等 24 小时');
});

test('22 T1: create 与 finish 写盘失败也不留幽灵条目', async () => {
  const { store, failOn, failOff } = memoryStore();
  failOn();
  await assert.rejects(() => store.create({ id: ID, goal: '目标', scope: { document: true } }), /模拟写盘失败/);
  assert.deepEqual(await store.list(), [], 'create 失败不能留在内存里');
  failOff();
  await store.create({ id: ID, goal: '目标', scope: { document: true } });
  failOn();
  await assert.rejects(() => store.finish(ID, { status: 'done' }), /模拟写盘失败/);
  assert.equal((await store.list())[0].status, 'running', 'finish 失败保持 running，不假装完成');
});

// ---------------------------------------------------------------------------
// preload 与 store 各写一份标题校验：同一组输入两边结论必须相同
// ---------------------------------------------------------------------------

function loadPreload() {
  let exposed = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { exposed = value; } },
    ipcRenderer: { invoke: async () => ({ ok: true }), on() {}, removeListener() {} },
  };
  const preloadPath = require.resolve('../desktop/preload.cjs');
  delete require.cache[preloadPath];
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try { require(preloadPath); } finally { Module._load = originalLoad; }
  return exposed.ai;
}

function outcome(fn) {
  try { return { ok: true, value: fn() }; } catch (error) { return { ok: false, message: error.message }; }
}

test('22 T1: ai.cjs 工厂透传 hasActiveTask——否则崩溃残留的 running 在真实路径上纠不回来', async () => {
  const ai = require('../desktop/ai.cjs');
  const store = ai.createTaskStore({
    read: async () => ({ version: 1, tasks: [base({ status: 'running', finishedAt: null, createdAt: iso(-1000) })] }),
    write: async () => {},
    hasActiveTask: () => false,
  });
  assert.equal((await store.list())[0].status, 'error');
});

test('22 T1: preload 与 store 的标题校验口径一致', () => {
  const ai = loadPreload();
  for (const value of [undefined, null, 42, '', '   ', 'x'.repeat(TASK_TITLE_MAX), 'x'.repeat(TASK_TITLE_MAX + 1), '  改名  ', 'a\nb']) {
    const preloadSide = outcome(() => ai.taskRename('t_abcdefgh1', value));
    const storeSide = outcome(() => validTitle(value));
    assert.equal(preloadSide.ok, storeSide.ok, `标题 ${JSON.stringify(value)?.slice(0, 20)}`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, storeSide.message);
  }
});
