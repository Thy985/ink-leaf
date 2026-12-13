import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDraft,
  extractDraftTitle,
  draftFilename,
  draftSnapshot,
  DRAFT_KINDS,
  ORGANIZE_MODES,
} from './drafts.js';

test('drafts: 从一级标题提取标题，首行不是标题时返回空串', () => {
  assert.equal(extractDraftTitle('# 读书笔记\n正文'), '读书笔记');
  assert.equal(extractDraftTitle('普通段落\n# 二级'), '');
  assert.equal(extractDraftTitle(''), '');
});

test('drafts: 文件名清洗非法字符，且与原文档同名时加「草稿」后缀', () => {
  assert.equal(draftFilename('读书笔记', '旧笔记.md'), '读书笔记.md');
  assert.equal(draftFilename('a/b:c*d?', null), 'a-b-c-d-.md');
  // 红线：新草稿文件名不得与原文档同名，避免在文件名层面覆盖原文档。
  assert.notEqual(draftFilename('提案', '提案.md'), '提案.md');
  assert.equal(draftFilename('提案', '提案.md'), '提案-草稿.md');
});

test('drafts: 正常草稿构造成功，标题缺省时从正文首行标题取', () => {
  const draft = createDraft({ kind: 'generate', body: '# 新文档\n正文内容', source: { filename: '原文.md' } });
  assert.equal(draft.title, '新文档');
  assert.equal(draft.filename, '新文档.md');
  assert.equal(draft.kind, 'generate');
  assert.equal(draft.mode, null);
  assert.ok(draft.createdAt > 0);
});

test('drafts: 整理草稿记录模式枚举', () => {
  const draft = createDraft({ kind: 'organize', mode: 'card', body: '# 卡片\n要点', source: { filename: '原文.md' } });
  assert.equal(draft.mode, 'card');
  assert.ok(ORGANIZE_MODES.includes(draft.mode));
  assert.ok(DRAFT_KINDS.includes(draft.kind));
});

test('drafts: 空正文 / 非法类型 / 非法模式 / 超长正文一律拒绝', () => {
  assert.throws(() => createDraft({ kind: 'generate', body: '   ' }), /内容为空/);
  assert.throws(() => createDraft({ kind: 'unknown', body: '正文' }), /草稿类型无效/);
  assert.throws(() => createDraft({ kind: 'organize', mode: 'unknown', body: '正文' }), /整理方式无效/);
  const oversized = '# 长文\n' + 'x'.repeat(10 * 1024 * 1024);
  assert.throws(() => createDraft({ kind: 'generate', body: oversized }), /10 MB/);
});

test('drafts: 快照字段与既有桌面快照同形状，草稿为 dirty 新页', () => {
  const draft = createDraft({ kind: 'generate', title: '提纲', body: '# 提纲\n一', source: { filename: '原文.md' } });
  const snapshot = draftSnapshot(draft);
  assert.deepEqual(snapshot, { text: draft.body, filename: draft.filename, dirty: true, savedText: '', composing: false });
});

test('drafts: 记录冻结，调用方不能改写草稿字段', () => {
  const draft = createDraft({ kind: 'generate', body: '# 标题\n正文' });
  assert.throws(() => { draft.title = '被改写'; }, /read[- ]only|frozen|strict mode/i);
});
