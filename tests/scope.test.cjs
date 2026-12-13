'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const {
  MULTIDOC_LIMITS,
  AI_DOCUMENT_MAX_BYTES,
  validateMultidocQuestion,
  validateMultidocScope,
  validateDraftPrompt,
  validateOrganizeMode,
  validateAiDocument,
  resolveScopeFolders,
} = require('../desktop/ai/scope.cjs');

// ---------------------------------------------------------------------------
// 形状校验：question
// ---------------------------------------------------------------------------

test('scope: 问题校验——空/非串/超长拒绝，正常串保留 trim 后的值', () => {
  for (const bad of [undefined, null, '', '   ', 42, [], 'x'.repeat(MULTIDOC_LIMITS.questionMax + 1)]) {
    assert.throws(() => validateMultidocQuestion(bad), /问题|请输入/, `应当拒绝：${JSON.stringify(bad)?.slice(0, 20)}`);
  }
  assert.equal(validateMultidocQuestion('  讲一讲  '), '讲一讲');
  assert.equal(validateMultidocQuestion('x'.repeat(MULTIDOC_LIMITS.questionMax)).length, MULTIDOC_LIMITS.questionMax);
});

// ---------------------------------------------------------------------------
// 形状校验：scope
// ---------------------------------------------------------------------------

test('scope: 范围校验——只认 document 布尔与 folders 字符串数组，空范围拒绝', () => {
  const ok = validateMultidocScope({ document: true, folders: ['C:\\docs'] });
  assert.deepEqual(ok, { document: true, folders: ['C:\\docs'] });

  // 文件夹去重、trim。
  const dedup = validateMultidocScope({ document: false, folders: ['  C:\\docs ', 'C:\\docs'] });
  assert.deepEqual(dedup.folders, ['C:\\docs']);

  for (const bad of [
    null, undefined, 'x', 42, [],
    { document: 'yes' },
    { folders: 'all' },
    { folders: [1, 2] },
    { folders: [''] },
    { folders: ['x'.repeat(MULTIDOC_LIMITS.folderEntryMax + 1)] },
    { folders: Array.from({ length: MULTIDOC_LIMITS.foldersMax + 1 }, (_, i) => `d${i}`) },
    { extra: true },
    {},
  ]) {
    assert.throws(() => validateMultidocScope(bad), /范围|文件夹/, `应当拒绝：${JSON.stringify(bad)?.slice(0, 40)}`);
  }
});

// ---------------------------------------------------------------------------
// 功能 8 / 9：生成要求与整理模式校验
// ---------------------------------------------------------------------------

test('scope: 生成要求——空/非串/超长拒绝，正常串保留 trim 后的值', () => {
  for (const bad of [undefined, null, '', '   ', 42, [], 'x'.repeat(4001)]) {
    assert.throws(() => validateDraftPrompt(bad), /描述|限制/, `应当拒绝：${JSON.stringify(bad)?.slice(0, 20)}`);
  }
  assert.equal(validateDraftPrompt('  写一份读书笔记  '), '写一份读书笔记');
  assert.equal(validateDraftPrompt('x'.repeat(4000)).length, 4000);
});

test('scope: 整理模式——只认 structure / card / outline，其余拒绝', () => {
  for (const ok of ['structure', 'card', 'outline']) assert.equal(validateOrganizeMode(ok), ok);
  for (const bad of [undefined, null, '', 'all', 42, [], 'STRUCTURE']) {
    assert.throws(() => validateOrganizeMode(bad), /整理方式/, `应当拒绝：${JSON.stringify(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// 当前文档入参形状守卫（纵深防御，主进程第二道闸）
// ---------------------------------------------------------------------------

test('scope: 当前文档守卫——null/undefined 放行 null，形状非法或超 10MB 拒绝，文件名截 200', () => {
  assert.equal(validateAiDocument(null), null);
  assert.equal(validateAiDocument(undefined), null);
  for (const bad of [
    42, 'x', [],
    { text: 42, filename: 'a.md' },
    { text: '正文', filename: 42 },
    { filename: 'a.md' },
    { text: '正文' },
    { text: {}, filename: 'a.md' },
    { text: 'x'.repeat(AI_DOCUMENT_MAX_BYTES + 1) },
  ]) {
    assert.throws(() => validateAiDocument(bad), /文档|处理/, `应当拒绝：${JSON.stringify(bad)?.slice(0, 40)}`);
  }
  const ok = validateAiDocument({ text: '正文', filename: 'x'.repeat(250) + '.md' });
  assert.deepEqual(ok, { text: '正文', filename: 'x'.repeat(200) });
});

// ---------------------------------------------------------------------------
// 来源白名单：resolveScopeFolders
// ---------------------------------------------------------------------------

test('scope: 文件夹白名单——未登记拒绝，命中返回登记规范路径，重复去重', () => {
  const registered = [{ path: 'C:\\docs' }, { path: 'D:\\notes' }];
  const hit = resolveScopeFolders({ folders: ['D:\\notes', 'C:\\docs'] }, registered);
  assert.equal(hit.ok, true);
  assert.deepEqual(hit.roots, ['D:\\notes', 'C:\\docs']);

  const unknown = resolveScopeFolders({ folders: ['C:\\elsewhere'] }, registered);
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /导入/);

  // 空 folders 合法（仅当前文档时走这条）。
  const none = resolveScopeFolders({ folders: [] }, registered);
  assert.equal(none.ok, true);
  assert.deepEqual(none.roots, []);
});

// ---------------------------------------------------------------------------
// preload 与主进程两份校验口径一致性（红线护栏）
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
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try { require(preloadPath); } finally { Module._load = originalLoad; }
  return exposed.ai;
}

function outcome(fn) {
  try { return { ok: true, value: fn() }; } catch (error) { return { ok: false, message: error.message }; }
}

test('scope: preload 与主进程的问题 / 范围校验结论一致', () => {
  const ai = loadPreload();
  const questions = [undefined, null, '', '   ', 42, '正常问题', 'x'.repeat(MULTIDOC_LIMITS.questionMax + 1)];
  for (const question of questions) {
    const preloadSide = outcome(() => ai.multidoc(question, { document: true }, null));
    const mainSide = outcome(() => validateMultidocQuestion(question));
    assert.equal(preloadSide.ok, mainSide.ok, `问题 ${JSON.stringify(question)?.slice(0, 20)}：两边结论应一致`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message);
  }
  const scopes = [
    null, undefined, 'x', [], { document: 'yes' }, { folders: 'all' }, { folders: [1] },
    { folders: [''] }, {}, { document: false, folders: ['C:\\docs'] }, { document: true },
  ];
  for (const scope of scopes) {
    const preloadSide = outcome(() => ai.multidoc('问题', scope, null));
    const mainSide = outcome(() => validateMultidocScope(scope));
    assert.equal(preloadSide.ok, mainSide.ok, `范围 ${JSON.stringify(scope)?.slice(0, 40)}：两边结论应一致`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message);
  }
});

// ---------------------------------------------------------------------------
// 功能 8 / 9：preload 与主进程两份校验口径一致性（红线护栏）
// ---------------------------------------------------------------------------

test('scope: 生成要求 / 整理模式——preload 与主进程校验结论一致', () => {
  const ai = loadPreload();
  const prompts = [undefined, null, '', '   ', 42, '写一份读书笔记', 'x'.repeat(4001)];
  for (const prompt of prompts) {
    const preloadSide = outcome(() => ai.generate(prompt, { document: true }, null));
    const mainSide = outcome(() => validateDraftPrompt(prompt));
    assert.equal(preloadSide.ok, mainSide.ok, `生成要求 ${JSON.stringify(prompt)?.slice(0, 20)}：两边结论应一致`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message);
  }
  const modes = [undefined, null, '', 'structure', 'card', 'outline', 'unknown', 42, [], 'STRUCTURE'];
  for (const mode of modes) {
    const preloadSide = outcome(() => ai.organize(mode, { document: true }, null));
    const mainSide = outcome(() => validateOrganizeMode(mode));
    assert.equal(preloadSide.ok, mainSide.ok, `整理模式 ${JSON.stringify(mode)}：两边结论应一致`);
    if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message);
  }
});

// ---------------------------------------------------------------------------
// 功能 8 / 9：非法范围与非法文档双侧断言（S2 / R4）
// 防止将来某通道换成独立校验器时，preload 与主进程口径悄悄分叉无人拦截。
// ---------------------------------------------------------------------------

test('scope: 生成 / 整理通道——非法范围双侧拒绝（空对象、非法 document 类型、超量 folders）', () => {
  const ai = loadPreload();
  const scopes = [
    {},
    { document: 'yes' },
    { folders: 'all' },
    { folders: [1] },
    { folders: [''] },
    { folders: ['x'.repeat(MULTIDOC_LIMITS.folderEntryMax + 1)] },
    { folders: Array.from({ length: MULTIDOC_LIMITS.foldersMax + 1 }, (_, i) => `d${i}`) },
    { extra: true },
  ];
  for (const scope of scopes) {
    const sides = [
      ['generate', () => ai.generate('写一份读书笔记', scope, null)],
      ['organize', () => ai.organize('structure', scope, null)],
    ];
    for (const [channel, fn] of sides) {
      const preloadSide = outcome(fn);
      const mainSide = outcome(() => validateMultidocScope(scope));
      assert.equal(preloadSide.ok, mainSide.ok, `${channel} 范围 ${JSON.stringify(scope)?.slice(0, 40)}：两边结论应一致`);
      if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message);
    }
  }
});

test('scope: 三个通道——文档形状 preload 与主进程校验结论一致', () => {
  const ai = loadPreload();
  const docs = [
    null, undefined, 42, 'x', [],
    { text: 42, filename: 'a.md' },
    { text: '正文', filename: 42 },
    { filename: 'a.md' },
    { text: '正文' },
    { text: '正文', filename: 'a.md' },
  ];
  for (const document of docs) {
    const sides = [
      ['multidoc', () => ai.multidoc('问题', { document: true }, document)],
      ['generate', () => ai.generate('写一份读书笔记', { document: true }, document)],
      ['organize', () => ai.organize('structure', { document: true }, document)],
    ];
    for (const [channel, fn] of sides) {
      const preloadSide = outcome(fn);
      const mainSide = outcome(() => validateAiDocument(document));
      assert.equal(preloadSide.ok, mainSide.ok, `${channel} 文档 ${JSON.stringify(document)?.slice(0, 40)}：两边结论应一致`);
      if (!preloadSide.ok) assert.equal(preloadSide.message, mainSide.message);
    }
  }
});

// ---------------------------------------------------------------------------
// gatherScopeDocuments：截断、计数与引用元数据（不调用 Provider）
// ---------------------------------------------------------------------------

test('scope: gatherScopeDocuments 按档位截断并回传引用元数据', async () => {
  const ai = require('../desktop/ai.cjs');
  const gathered = await ai.gatherScopeDocuments({
    scope: { document: true, folders: [] },
    folders: [],
    document: { filename: '当前.md', text: 'a'.repeat(100000) },
  });
  assert.equal(gathered.documents.length, 1);
  // truncateText 会在截断后追加一行截断提示，长度可略超单篇档位，不能超过档位加提示长度。
  assert.ok(gathered.documents[0].text.length <= ai.CONTEXT_LIMITS.document + 40);
  assert.match(gathered.documents[0].text, /内容已截断/);
  assert.equal(gathered.references.length, 0, '当前文档无 folder/path，不给一键打开');
  assert.equal(gathered.report.docCount, 1);
  assert.equal(typeof gathered.report.sourceChars, 'number');
});
