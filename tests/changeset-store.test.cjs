'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const storeModule = require('../desktop/ai/changeset-store.cjs');
const {
  sanitizeChangeset, sanitizeChangesets, createChangesetStore, validChangeset,
  validChangesetPatch, validChangesetId, validChangesetDocKey,
  CHANGESET_STORE_MAX, CHANGESET_MAX_ENTRIES, CHANGESET_FIELD_MAX, CHANGESET_MAX_BYTES,
} = storeModule;

const ID = 'c_abcdefgh1';
const TASK_ID = 't_abcdefgh1';
const NOW = Date.parse('2026-12-19T10:00:00.000Z');
const iso = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();
const DOC_PATH = `${process.platform === 'win32' ? 'C:\\docs' : '/docs'}/a.md`;

function base(overrides = {}) {
  return {
    id: ID,
    version: 1,
    doc: { docKey: DOC_PATH, documentPath: DOC_PATH, filename: 'a.md' },
    source: 'review',
    mode: 'direct',
    instruction: '精简两段冗余表述',
    scope: { document: true, folders: false },
    entries: [
      { start: 12, end: 34, blockIds: ['b_01'], original: '第一段旧文本在这里。', suggested: '第一段新文本在这里。', label: '改写', truncated: false },
    ],
    fingerprint: { size: 1024, mtimeMs: NOW, hash: 'a'.repeat(64) },
    taskId: TASK_ID,
    status: 'applied',
    createdAt: iso(),
    appliedAt: iso(),
    rolledBackAt: null,
    ...overrides,
  };
}

function memoryStore(initial = { version: 1, changesets: [] }) {
  let disk = JSON.parse(JSON.stringify(initial));
  let fail = false;
  const writes = [];
  const store = createChangesetStore({
    read: async () => JSON.parse(JSON.stringify(disk)),
    write: async (next) => {
      if (fail) throw new Error('模拟写盘失败');
      writes.push(JSON.parse(JSON.stringify(next)));
      disk = JSON.parse(JSON.stringify(next));
    },
    now: () => NOW,
  });
  return { store, writes, disk: () => disk, failOn: () => { fail = true; }, failOff: () => { fail = false; } };
}

// ---------------------------------------------------------------------------
// 单条记录与校验
// ---------------------------------------------------------------------------

test('WP5.1 T1: 非法记录整条丢弃，不修正成另一个值', () => {
  for (const bad of [
    null, undefined, 'x', [], 42,
    base({ id: '../etc' }), base({ id: 'c_ab' }), base({ id: 't_abcdefgh1' }),
    base({ version: 2 }), base({ version: undefined }),
    base({ source: 'chat' }), base({ mode: 'manual' }), base({ status: 'pending' }),
    base({ createdAt: 'not-a-date' }), base({ createdAt: 12345 }),
    base({ appliedAt: 'nope' }), base({ rolledBackAt: 'nope' }),
    base({ taskId: 'bad' }), base({ taskId: 't_ab' }),
    base({ instruction: 42 }),
    base({ scope: { document: false, folders: false } }), base({ scope: { document: true, extra: true } }),
    base({ entries: [] }), base({ entries: 'x' }),
    base({ doc: { docKey: '', documentPath: null, filename: 'a.md' } }),
    base({ doc: { docKey: 'a.md', documentPath: 'docs/a.md', filename: 'a.md' } }),
    base({ doc: { docKey: 'a.md', documentPath: '/docs/a.exe', filename: 'a.md' } }),
    base({ doc: { docKey: 'a.md', documentPath: null, filename: '   ' } }),
  ]) assert.equal(sanitizeChangeset(bad), null, `应当丢弃：${JSON.stringify(bad)?.slice(0, 80)}`);
});

test('WP5.1 T1: 路径与扩展名白名单、未命名文档与悬挂路径', () => {
  assert.ok(sanitizeChangeset(base({ doc: { docKey: '(untitled)', documentPath: null, filename: '未命名.md' } })));
  assert.ok(sanitizeChangeset(base({ doc: { docKey: '/notes/a.markdown', documentPath: '/notes/a.markdown', filename: 'a.markdown' } })));
  assert.ok(sanitizeChangeset(base({ doc: { docKey: 'D:\\notes\\a.txt', documentPath: 'D:\\notes\\a.txt', filename: 'a.txt' } })));
  assert.equal(sanitizeChangeset(base({ doc: { docKey: 'x', documentPath: 'relative/a.md', filename: 'a.md' } })), null);
  assert.equal(sanitizeChangeset(base({ doc: { docKey: 'x', documentPath: '/docs/a', filename: 'a' } })), null);
  assert.equal(sanitizeChangeset(base({ doc: { docKey: 'x', documentPath: null, filename: 'a/b.md' } })), null);
});

test('WP5.1 T1: 可选字段坏掉与单条条目坏掉只丢该条；截断如实标 truncated', () => {
  // 单条不合规只丢该条，不连带整条记录
  const mixed = sanitizeChangeset(base({ entries: [
    { start: 0, end: 2, original: '旧', suggested: '新', truncated: false },
    { start: 5, end: 4, original: '旧', suggested: '新' },
    'not-an-object',
  ] }));
  assert.equal(mixed.entries.length, 1);
  assert.deepEqual(mixed.entries[0].blockIds, []);

  // 全部条目坏掉 → 整条丢弃
  assert.equal(sanitizeChangeset(base({ entries: [{ start: -1, end: 2, original: 'a', suggested: 'b' }] })), null);

  // 超长片段截断并标 truncated
  const long = sanitizeChangeset(base({ entries: [
    { start: 0, end: 5000, original: '旧'.repeat(4001), suggested: '新', truncated: false },
  ] }));
  assert.equal(long.entries[0].original.length, CHANGESET_FIELD_MAX);
  assert.equal(long.entries[0].truncated, true);
  assert.equal(long.entries[0].suggested, '新');

  // instruction / label / filename 超长截断
  const clipped = sanitizeChangeset(base({
    instruction: '令'.repeat(4100),
    doc: { docKey: 'k', documentPath: null, filename: '名'.repeat(210) },
    entries: [{ start: 0, end: 1, original: 'a', suggested: 'b', label: '标'.repeat(120) }],
  }));
  assert.equal(clipped.instruction.length, 4000);
  assert.equal(clipped.doc.filename.length, 200);
  assert.equal(clipped.entries[0].label.length, 100);
});

test('WP5.1 T1: 条目上限 50，超出的截断不报错；指纹形状校验', () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({ start: i, end: i + 1, original: 'a', suggested: 'b' }));
  const state = sanitizeChangeset(base({ entries }));
  assert.equal(state.entries.length, CHANGESET_MAX_ENTRIES);

  assert.equal(sanitizeChangeset(base({ fingerprint: null })).fingerprint, null);
  assert.deepEqual(sanitizeChangeset(base({ fingerprint: { size: 1, mtimeMs: 2, hash: null, oversized: true } })).fingerprint, { size: 1, mtimeMs: 2, hash: null, oversized: true });
  assert.equal(sanitizeChangeset(base({ fingerprint: { size: -1, mtimeMs: 2, hash: 'a' } })), null);
  assert.equal(sanitizeChangeset(base({ fingerprint: { size: 1, mtimeMs: 2, hash: null } })), null);
  assert.equal(sanitizeChangeset(base({ fingerprint: { size: 1, mtimeMs: 2, hash: 'a', extra: 1 } })), null);
});

test('WP5.1 T1: 凭据字段显式拒绝，未知键拒绝；doc.docKey 不受影响', () => {
  assert.ok(sanitizeChangeset(base()));
  for (const key of ['apiKey', 'api_key', 'token', 'accessToken', 'secret', 'password', 'authorization', 'credentials']) {
    assert.equal(sanitizeChangeset(base({ [key]: 'leak' })), null, `顶层 ${key}`);
    assert.throws(() => validChangeset(base({ [key]: 'leak' })), /凭据字段/);
    assert.equal(sanitizeChangeset(base({ doc: { docKey: 'k', documentPath: null, filename: 'a.md', [key]: 'leak' } })), null, `doc ${key}`);
    assert.equal(sanitizeChangeset(base({ entries: [{ start: 0, end: 1, original: 'a', suggested: 'b', [key]: 'leak' }] })), null, `entry ${key}`);
  }
  assert.equal(sanitizeChangeset(base({ unknown: 1 })), null);
  assert.throws(() => validChangeset(base({ unknown: 1 })), /未知字段/);
});

test('WP5.1 T1: validChangeset 严格校验与 sanitize 对同一非法输入结论一致', () => {
  assert.throws(() => validChangeset(base({ entries: [{ start: 0, end: 1, original: 'x'.repeat(4001), suggested: 'b' }] })), /原文/);
  assert.throws(() => validChangeset(base({ doc: { docKey: 'k', documentPath: '/docs/a.exe', filename: 'a.exe' } })), /文档路径/);
  assert.equal(validChangeset(base({ taskId: null, source: 'selection' })).taskId, null, '非任务来源的 taskId 为 null 合法');
  for (const call of [() => validChangesetId('t_abcdefgh1'), () => validChangesetId('c_ab'), () => validChangesetDocKey(''), () => validChangesetDocKey('x'.repeat(2049)), () => validChangesetPatch({ status: 'pending' }), () => validChangesetPatch({ status: 'applied', extra: 1 })]) {
    assert.throws(call);
  }
  assert.deepEqual(validChangesetPatch({ status: 'rolledBack', rolledBackAt: iso() }), { status: 'rolledBack', rolledBackAt: iso() });
});

// ---------------------------------------------------------------------------
// 列表、排序与淘汰
// ---------------------------------------------------------------------------

test('WP5.1 T1: 列表按时间降序、同 id 去重、坏条目跳过', () => {
  const state = sanitizeChangesets({ version: 1, changesets: [
    base({ id: 'c_old000001', createdAt: iso(-5000) }),
    base({ id: 'c_new000001', createdAt: iso(5000) }),
    base({ id: 'c_new000001', createdAt: iso(6000) }),
    base({ id: 'c_bad000001', createdAt: 'nope' }),
    'junk',
  ] });
  assert.deepEqual(state.changesets.map((item) => item.id), ['c_new000001', 'c_old000001']);
  assert.equal(state.changesets[0].createdAt, iso(5000), '重复 id 保留第一条');
});

test('WP5.1 T1: 超 200 条先淘汰最旧的 rolledBack，再淘汰最旧的 applied', () => {
  const changesets = Array.from({ length: CHANGESET_STORE_MAX + 10 }, (_, i) => base({
    id: `c_${String(i).padStart(9, '0')}`,
    createdAt: iso(i * 1000),
    status: i < 5 ? 'rolledBack' : 'applied',
    rolledBackAt: i < 5 ? iso(i * 1000 + 500) : null,
  }));
  const state = sanitizeChangesets({ version: 1, changesets });
  assert.equal(state.changesets.length, CHANGESET_STORE_MAX);
  const ids = new Set(state.changesets.map((item) => item.id));
  for (let i = 0; i < 5; i += 1) assert.equal(ids.has(`c_${String(i).padStart(9, '0')}`), false, '最旧 rolledBack 被淘汰');
  for (let i = 5; i < 10; i += 1) assert.equal(ids.has(`c_${String(i).padStart(9, '0')}`), false, '最旧 applied 随后被淘汰');
  assert.ok(ids.has(`c_${String(CHANGESET_STORE_MAX + 9).padStart(9, '0')}`), '最新记录保留');
});

test('WP5.1 T1: 整文件 5 MB 上限先淘汰 rolledBack 再 applied', () => {
  // 每条 50 个 4000 字片段，UTF-8 中文约 3 字节/字，单条约 1.2 MB → 5 条必超 5 MB。
  const big = '字'.repeat(CHANGESET_FIELD_MAX);
  const entries = Array.from({ length: CHANGESET_MAX_ENTRIES }, () => ({ start: 0, end: 1, original: big, suggested: big }));
  const changesets = Array.from({ length: 6 }, (_, i) => base({
    id: `c_${String(i).padStart(9, '0')}`,
    createdAt: iso(i * 1000),
    status: i === 4 ? 'rolledBack' : 'applied',
    rolledBackAt: i === 4 ? iso(i * 1000 + 500) : null,
    entries,
  }));
  const state = sanitizeChangesets({ version: 1, changesets });
  const bytes = Buffer.byteLength(JSON.stringify(state), 'utf8');
  assert.ok(bytes <= CHANGESET_MAX_BYTES, `整文件 ${bytes} 字节应不超过上限`);
  const ids = new Set(state.changesets.map((item) => item.id));
  assert.equal(ids.has('c_000000004'), false, 'rolledBack 先被淘汰');
  assert.ok(ids.has('c_000000005'), true, '最新 applied 保留');
  assert.ok(state.changesets.length < 6);
});

// ---------------------------------------------------------------------------
// store
// ---------------------------------------------------------------------------

test('WP5.1 T1: add → list → update(rolledBack) → 再 update(applied) 同步状态', async () => {
  const { store, writes, disk } = memoryStore();
  const added = await store.add(base());
  assert.equal(added.status, 'applied');
  assert.equal(writes.length, 1);
  assert.equal(disk().version, 1);
  assert.equal(disk().changesets[0].id, ID);
  assert.equal((await store.list({ docKey: DOC_PATH })).length, 1);
  assert.equal((await store.list({ docKey: 'other' })).length, 0);

  const rolled = await store.update(ID, { status: 'rolledBack', rolledBackAt: iso(2000) });
  assert.equal(rolled.status, 'rolledBack');
  assert.equal(rolled.rolledBackAt, iso(2000));
  assert.equal(disk().changesets[0].status, 'rolledBack');

  // undo 撤销回退时把状态同步回 applied
  const restored = await store.update(ID, { status: 'applied' });
  assert.equal(restored.status, 'applied');
  assert.equal(restored.rolledBackAt, null);

  // 未给 rolledBackAt 时由 store 用 now() 补
  const auto = await store.update(ID, { status: 'rolledBack' });
  assert.equal(auto.rolledBackAt, iso());
});

test('WP5.1 T1: 重复 id 拒绝；不存在的 id 更新返回 null；写盘失败内存回滚', async () => {
  const { store, failOn, failOff } = memoryStore();
  await store.add(base());
  await assert.rejects(() => store.add(base()), /已存在/);
  assert.equal(await store.update('c_missing01', { status: 'rolledBack' }), null);

  failOn();
  await assert.rejects(() => store.add(base({ id: 'c_second001' })), /模拟写盘失败/);
  await assert.rejects(() => store.update(ID, { status: 'rolledBack' }), /模拟写盘失败/);
  assert.equal((await store.list()).length, 1, '失败不留幽灵记录');
  assert.equal((await store.list())[0].status, 'applied', '状态保持旧值');
  failOff();
  await store.add(base({ id: 'c_second001' }));
  assert.equal((await store.list()).length, 2);
});

test('WP5.1 T1: 读盘失败进入只读降级——不覆盖原文件，恢复后继续', async () => {
  let broken = true;
  let writes = 0;
  const store = createChangesetStore({
    read: async () => {
      if (broken) throw Object.assign(new Error('文件被占用'), { code: 'EBUSY' });
      return { version: 1, changesets: [] };
    },
    write: async () => { writes += 1; },
    now: () => NOW,
  });
  assert.deepEqual(await store.list(), []);
  await assert.rejects(() => store.add(base()), /无法读取/);
  assert.equal(writes, 0, '降级期间一次都不许写盘');
  broken = false;
  const added = await store.add(base());
  assert.equal(added.id, ID);
  assert.equal(writes, 1);
});

test('WP5.1 T1: 首次读盘期间并发写入不覆盖已有历史', async () => {
  let disk = { version: 1, changesets: [base({ id: 'c_one0000001' }), base({ id: 'c_two0000001' }), base({ id: 'c_three00001' })] };
  const store = createChangesetStore({
    read: async () => { await new Promise((resolve) => setTimeout(resolve, 50)); return JSON.parse(JSON.stringify(disk)); },
    write: async (next) => { disk = JSON.parse(JSON.stringify(next)); },
    now: () => NOW,
  });
  const [listed] = await Promise.all([store.list(), store.add(base({ id: 'c_new0000001' }))]);
  assert.equal(listed.length, 3);
  assert.equal(disk.changesets.length, 4);
  assert.ok(disk.changesets.some((item) => item.id === 'c_new0000001'));
});

test('WP5.1 T1: ai.cjs 工厂与 store 行为一致；写入只经 store', async () => {
  const ai = require('../desktop/ai.cjs');
  const store = ai.createChangesetStore({
    read: async () => ({ version: 1, changesets: [] }),
    write: async () => {},
  });
  const added = await store.add(base());
  assert.equal(added.id, ID);
});

// ---------------------------------------------------------------------------
// preload 与 main/store 各写一份校验：同一组输入两边结论必须相同
// ---------------------------------------------------------------------------

function loadPreload() {
  let exposed = null;
  const calls = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { exposed = value; } },
    ipcRenderer: {
      invoke: async (channel, ...args) => { calls.push([channel, ...args]); return { ok: true }; },
      on() {}, removeListener() {},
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
  return { ai: exposed.ai, calls };
}

function outcome(fn) {
  try { return { ok: true, value: fn() }; } catch (error) { return { ok: false, message: error.message }; }
}

test('WP5.1 T1: preload 暴露三个最小通道，只走 ai:changeset:list/add/update', async () => {
  const { ai, calls } = loadPreload();
  await ai.changesetList(DOC_PATH);
  await ai.changesetAdd(base());
  await ai.changesetUpdate(ID, { status: 'rolledBack', rolledBackAt: iso() });
  assert.deepEqual(calls.map((call) => call[0]), ['ai:changeset:list', 'ai:changeset:add', 'ai:changeset:update']);
  assert.equal(calls[1][1].id, ID);
});

test('WP5.1 T1: preload 与 store 的记录校验口径一致（正反输入结论 + 错误文案）', () => {
  const { ai } = loadPreload();
  const cases = [
    base(),
    base({ id: 't_abcdefgh1' }), base({ id: 'c_ab' }), base({ id: 'c_' + 'a'.repeat(41) }),
    base({ version: 2 }), base({ source: 'chat' }), base({ mode: 'manual' }), base({ status: 'pending' }),
    base({ createdAt: 'nope' }), base({ appliedAt: 'nope' }), base({ rolledBackAt: 'nope' }),
    base({ taskId: 'bad' }), base({ taskId: null, source: 'selection' }),
    base({ instruction: 'x'.repeat(4000) }), base({ instruction: 'x'.repeat(4001) }), base({ instruction: 1 }),
    base({ scope: { document: true, folders: false } }), base({ scope: { document: true, extra: true } }), base({ scope: { document: false, folders: false } }),
    base({ entries: [] }), base({ entries: Array.from({ length: 51 }, () => ({ start: 0, end: 1, original: 'a', suggested: 'b' })) }),
    base({ entries: [{ start: -1, end: 1, original: 'a', suggested: 'b' }] }),
    base({ entries: [{ start: 2, end: 1, original: 'a', suggested: 'b' }] }),
    base({ entries: [{ start: 0, end: 1, original: '', suggested: '' }] }),
    base({ entries: [{ start: 0, end: 1, original: 'x'.repeat(4001), suggested: 'b' }] }),
    base({ entries: [{ start: 0, end: 1, original: 'a', suggested: 'b', label: 'x'.repeat(101) }] }),
    base({ entries: [{ start: 0, end: 1, original: 'a', suggested: 'b', blockIds: [''] }] }),
    base({ entries: [{ start: 0, end: 1, original: 'a', suggested: 'b', truncated: 'yes' }] }),
    base({ entries: [{ start: 0, end: 1, original: 'a', suggested: 'b', unknown: 1 }] }),
    base({ doc: { docKey: '', documentPath: null, filename: 'a.md' } }),
    base({ doc: { docKey: 'k', documentPath: 'relative/a.md', filename: 'a.md' } }),
    base({ doc: { docKey: 'k', documentPath: '/docs/a.md', filename: 'a.md' } }),
    base({ doc: { docKey: 'k', documentPath: 'C:\\docs\\a.markdown', filename: 'a.markdown' } }),
    base({ doc: { docKey: 'k', documentPath: null, filename: 'a.exe' } }),
    base({ doc: { docKey: 'k', documentPath: null, filename: 'bad/name.md' } }),
    base({ doc: { docKey: 'k', documentPath: null, filename: 'x'.repeat(201) } }),
    base({ fingerprint: null }),
    base({ fingerprint: { size: 1, mtimeMs: 2, hash: 'a'.repeat(64) } }),
    base({ fingerprint: { size: 1, mtimeMs: 2, hash: null, oversized: true } }),
    base({ fingerprint: { size: 1, mtimeMs: 2, hash: null } }),
    base({ fingerprint: { size: 1, mtimeMs: 2, hash: 'a', extra: 1 } }),
    base({ apiKey: 'leak' }), base({ token: 'leak' }), base({ secret: 'leak' }), base({ unknown: 1 }),
  ];
  for (const input of cases) {
    const preloadSide = outcome(() => ai.changesetAdd(input));
    const storeSide = outcome(() => validChangeset(input));
    assert.equal(preloadSide.ok, storeSide.ok, `记录校验结论不一致：${JSON.stringify(input)?.slice(0, 120)}`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, storeSide.message);
  }
});

test('WP5.1 T1: preload 与 store 的标识 / 更新 / docKey 校验口径一致', () => {
  const { ai } = loadPreload();
  for (const value of ['c_abcdef', 'c_abcdefgh1', 'c_' + 'a'.repeat(40), 'c_' + 'a'.repeat(41), 'c_ABCDEF', 't_abcdefgh1', '', null, 42]) {
    const preloadSide = outcome(() => ai.changesetUpdate(value, { status: 'rolledBack' }));
    const storeSide = outcome(() => validChangesetId(value));
    assert.equal(preloadSide.ok, storeSide.ok, `id ${JSON.stringify(value)}`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, storeSide.message);
  }
  for (const patch of [{ status: 'rolledBack' }, { status: 'applied' }, { status: 'rolledBack', rolledBackAt: iso() }, { status: 'rolledBack', rolledBackAt: 'nope' }, { status: 'pending' }, { status: 'applied', extra: 1 }, { status: 'applied', secret: 'x' }, null, 'x']) {
    const preloadSide = outcome(() => ai.changesetUpdate(ID, patch));
    const storeSide = outcome(() => validChangesetPatch(patch));
    assert.equal(preloadSide.ok, storeSide.ok, `patch ${JSON.stringify(patch)}`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, storeSide.message);
  }
  for (const value of [undefined, null, DOC_PATH, '', '   ', 'x'.repeat(2048), 'x'.repeat(2049), 42, 'bad\0key']) {
    if (value === undefined || value === null) continue;
    const preloadSide = outcome(() => ai.changesetList(value));
    const storeSide = outcome(() => validChangesetDocKey(value));
    assert.equal(preloadSide.ok, storeSide.ok, `docKey ${JSON.stringify(value)?.slice(0, 20)}`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, storeSide.message);
  }
});