'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// 基础功能（k2）纯逻辑单测：代码源码提取、快速切换过滤、偏好读写。
// DOM / 桥接装配由 tests/web/kernel_basics_test.py 契约覆盖。

function makeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  };
}

test('extractCodeSource：围栏代码块去掉围栏行与语言标记，保留正文', async () => {
  const { extractCodeSource } = await import('../web/editor-extras.js');
  const raw = '```js\nconst a = 1;\nconst b = 2;\n```';
  assert.equal(extractCodeSource({ type: 'code', style: 'fenced', raw }), 'const a = 1;\nconst b = 2;');
  // 波浪围栏同样适用
  const tilde = '~~~ python\nprint("hi")\n~~~';
  assert.equal(extractCodeSource({ type: 'code', style: 'fenced', raw: tilde }), 'print("hi")');
});

test('extractCodeSource：缺收尾围栏时仍取围栏内正文，不误吞首行', async () => {
  const { extractCodeSource } = await import('../web/editor-extras.js');
  const raw = '```js\nconst a = 1;';
  assert.equal(extractCodeSource({ type: 'code', style: 'fenced', raw }), 'const a = 1;');
});

test('extractCodeSource：缩进代码去一级缩进（四空格或制表符），CRLF 归一', async () => {
  const { extractCodeSource } = await import('../web/editor-extras.js');
  const raw = '    const a = 1;\n\tconst b = 2;';
  assert.equal(extractCodeSource({ type: 'code', style: 'indented', raw }), 'const a = 1;\nconst b = 2;');
  const crlf = '```js\r\nx = 1\r\n```';
  assert.equal(extractCodeSource({ type: 'code', style: 'fenced', raw: crlf }), 'x = 1');
});

test('extractCodeSource：非代码块返回空串', async () => {
  const { extractCodeSource } = await import('../web/editor-extras.js');
  assert.equal(extractCodeSource({ type: 'paragraph', raw: '普通正文' }), '');
  assert.equal(extractCodeSource(null), '');
});

test('filterSwitchItems：文件名 / 路径大小写不敏感子串匹配，空查询原样返回', async () => {
  const { filterSwitchItems } = await import('../web/editor-extras.js');
  const items = [
    { kind: 'recent', name: 'README.md', path: '/docs/README.md' },
    { kind: 'folder', name: '笔记二.md', path: 'note/笔记二.md' },
    { kind: 'draft', name: '草稿.md', path: '' },
  ];
  assert.equal(filterSwitchItems(items, 'readme').length, 1);
  assert.equal(filterSwitchItems(items, 'note').length, 1);
  assert.equal(filterSwitchItems(items, '笔记').length, 1);
  assert.equal(filterSwitchItems(items, '').length, 3);
  assert.equal(filterSwitchItems(items, null).length, 3);
  assert.equal(filterSwitchItems([], 'x').length, 0);
  assert.deepEqual(filterSwitchItems(items, 'readme')[0].name, 'README.md');
});

test('readPrefs：无存储时回落默认观感（衬线 / 中字号 / 拼写检查关闭）', async () => {
  const { readPrefs, DEFAULTS } = await import('../web/editor-extras.js');
  delete globalThis.localStorage;
  const prefs = readPrefs();
  assert.deepEqual(prefs, DEFAULTS);
  assert.equal(prefs.spellcheck, false);
});

test('readPrefs：非法枚举值回落默认；合法值与 on/off 往返持久化', async () => {
  const { readPrefs, FONT_STACKS, FONT_SIZES } = await import('../web/editor-extras.js');
  globalThis.localStorage = makeStorage();
  localStorage.setItem('inkstone.pref.font', 'not-a-font');
  localStorage.setItem('inkstone.pref.fontSize', 'huge');
  localStorage.setItem('inkstone.pref.spellcheck', 'maybe');
  assert.deepEqual(readPrefs(), { font: 'serif', fontSize: 'medium', spellcheck: false });

  localStorage.setItem('inkstone.pref.font', 'mono');
  localStorage.setItem('inkstone.pref.fontSize', 'large');
  localStorage.setItem('inkstone.pref.spellcheck', 'on');
  const ok = readPrefs();
  assert.equal(ok.font, 'mono');
  assert.ok(FONT_STACKS.mono);
  assert.equal(ok.fontSize, 'large');
  assert.ok(FONT_SIZES.large);
  assert.equal(ok.spellcheck, true);

  localStorage.setItem('inkstone.pref.spellcheck', 'off');
  assert.equal(readPrefs().spellcheck, false);
  delete globalThis.localStorage;
});
