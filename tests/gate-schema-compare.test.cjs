'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  REFRESHABLE_TIME_FIELDS,
  FIXED_TIME_FIELDS,
  compareTimeField,
  diffJson,
  DTO_ALLOWED_OMISSIONS,
  checkDtoFields,
} = require('../scripts/gate-schema-compare.cjs');

const EXP = '2026-12-24T08:00:00.000Z';
const EXPORT_A = '2026-12-24T08:00:01.000Z';

function diffs(expected, actual, opts = {}) {
  const out = [];
  diffJson(expected, actual, 'root', out, opts);
  return out;
}

test('可刷新字段：相等 / 向后刷新均通过', () => {
  assert.equal(compareTimeField('openedAt', EXP, EXP, 'root.openedAt', EXPORT_A), null);
  // 恢复重开最近文档时被刷新成更晚时刻，且不早于导出时刻 → 通过。
  assert.equal(compareTimeField('openedAt', EXP, '2026-12-24T08:00:02.000Z', 'root.openedAt', EXPORT_A), null);
  assert.ok(REFRESHABLE_TIME_FIELDS.includes('openedAt'));
});

test('可刷新字段：倒退即失败', () => {
  const diff = compareTimeField('openedAt', EXP, '2026-12-24T07:59:59.000Z', 'root.openedAt', EXPORT_A);
  assert.ok(diff && /倒退/.test(diff.path));
});

test('可刷新字段：刷新值早于导出时刻即失败', () => {
  const diff = compareTimeField('openedAt', EXP, '2026-12-24T08:00:00.500Z', 'root.openedAt', EXPORT_A);
  assert.ok(diff && /导出时刻/.test(diff.path));
});

test('可刷新字段：非 ISO 即失败', () => {
  assert.ok(compareTimeField('openedAt', EXP, 'not-a-date', 'root.openedAt', EXPORT_A));
  assert.ok(compareTimeField('openedAt', 'not-a-date', EXP, 'root.openedAt', EXPORT_A));
});

test('可刷新字段：缺失即失败', () => {
  assert.ok(compareTimeField('openedAt', EXP, undefined, 'root.openedAt', EXPORT_A));
  assert.ok(compareTimeField('openedAt', undefined, EXP, 'root.openedAt', EXPORT_A));
});

test('不可刷新字段：相等（含 null 与 null）通过', () => {
  for (const key of FIXED_TIME_FIELDS) {
    assert.equal(compareTimeField(key, EXP, EXP, `root.${key}`, EXPORT_A), null);
    assert.equal(compareTimeField(key, null, null, `root.${key}`, EXPORT_A), null);
  }
});

test('不可刷新字段：任何差异（含 null vs 字符串）失败', () => {
  for (const key of FIXED_TIME_FIELDS) {
    assert.ok(compareTimeField(key, EXP, '2026-12-24T08:00:01.000Z', `root.${key}`, EXPORT_A));
    assert.ok(compareTimeField(key, null, EXP, `root.${key}`, EXPORT_A));
    assert.ok(compareTimeField(key, EXP, null, `root.${key}`, EXPORT_A));
  }
});

test('diffJson：落盘往返一致通过；时间戳之外的差异失败', () => {
  const persisted = { folders: [{ path: '/a', lastDoc: '/a/x.md', addedAt: EXP }], recentDocs: [{ path: '/a/x.md', openedAt: EXP }] };
  assert.deepEqual(diffs(persisted, JSON.parse(JSON.stringify(persisted)), { exportAISO: EXPORT_A }), []);

  const mutated = JSON.parse(JSON.stringify(persisted));
  mutated.folders[0].lastDoc = '/a/y.md';
  assert.equal(diffs(persisted, mutated, { exportAISO: EXPORT_A }).length, 1);
});

test('DTO 白名单：允许省略的字段缺失通过', () => {
  const persisted = { version: 1, folders: [{ path: '/a', lastDoc: '/a/x.md', addedAt: EXP }], activeFolder: '/a', lastDoc: '/a/x.md', recentDocs: [] };
  const dto = { folders: [{ path: '/a', lastDoc: '/a/x.md' }], activeFolder: '/a', lastDoc: '/a/x.md', recentDocs: [] };
  const out = [];
  checkDtoFields(dto, persisted, '', out);
  assert.deepEqual(out, []);
});

test('DTO 白名单：非白名单字段缺失即失败', () => {
  const persisted = { version: 1, folders: [{ path: '/a', lastDoc: '/a/x.md', addedAt: EXP }], lastDoc: '/a/x.md' };
  const dto = { version: 1, folders: [{ path: '/a', lastDoc: '/a/x.md', addedAt: EXP }] };
  const out = [];
  checkDtoFields(dto, persisted, '', out);
  assert.equal(out.length, 1);
  assert.equal(out[0].path, 'lastDoc');
});

test('DTO 白名单：已出现字段值不一致即失败', () => {
  const persisted = { version: 1, folders: [{ path: '/a', lastDoc: '/a/x.md', addedAt: EXP }] };
  const dto = { version: 1, folders: [{ path: '/a', lastDoc: '/a/y.md' }] };
  const out = [];
  checkDtoFields(dto, persisted, '', out);
  assert.equal(out.length, 1);
});

test('白名单条目都带理由', () => {
  for (const entry of DTO_ALLOWED_OMISSIONS) {
    assert.ok(entry.path && typeof entry.reason === 'string' && entry.reason.length > 0);
  }
});
