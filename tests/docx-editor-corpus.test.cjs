'use strict';

// 真实中文 Word 语料回归：公文、简历、合同、复杂表格、图文混排、公式、页眉页脚目录、修订批注。
// 走 Word 编辑器实际使用的核心包（@docx-editor.dev/core/store）做无界面打开与保存回读，
// 确认纯引擎不改内容时文本与结构部件（图片、页眉页脚、批注、修订、目录域、公式）不丢失；
// 真实窗口里的编辑保存由 tests/docx-editor-corpus-e2e.cjs 覆盖。

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const JSZip = require('jszip');
const mammoth = require('mammoth');
const store = require('@docx-editor.dev/core/store');

const docxEditor = require('../desktop/docx-editor.cjs');
const { FIXTURES, buildFixture } = require('./docx-corpus-fixtures.cjs');

function normalizeText(text) {
  return text.replace(/\s+/g, ' ').trim();
}

test('真实中文语料：打开-保存-回读保留文本与结构部件', async (t) => {
  for (const fixture of FIXTURES) {
    await t.test(fixture.name, async () => {
      const source = await buildFixture(fixture);
      docxEditor.validateDocxBytes(source);

      const opened = store.readOoxmlPackage(source);
      assert.equal(opened.ok, true, `核心包无法读取源文档：${opened.reason || ''}`);
      const saved = store.writeOoxmlPackage(opened.package);
      assert.ok(saved.length > 1000, '保存结果为空');
      docxEditor.validateDocxBytes(saved);

      const reopened = store.openHeadlessDocument(saved);
      assert.equal(reopened.ok, true, `核心包无法重新打开保存结果：${reopened.reason || ''}`);
      const reread = store.readOoxmlPackage(saved);
      assert.equal(reread.ok, true, `保存结果不是有效 OOXML 包：${reread.reason || ''}`);

      const sourceText = normalizeText((await mammoth.extractRawText({ buffer: Buffer.from(source) })).value);
      const savedText = normalizeText((await mammoth.extractRawText({ buffer: Buffer.from(saved) })).value);
      assert.equal(savedText, sourceText, '保存回读后正文文本发生变化');
      for (const expected of fixture.expect.textIncludes) {
        assert.ok(savedText.includes(expected), `保存结果缺少文本片段：${expected}`);
      }

      const sourceZip = await JSZip.loadAsync(source);
      const savedZip = await JSZip.loadAsync(saved);
      const sourceParts = Object.keys(sourceZip.files).filter((name) => !name.endsWith('/'));
      for (const part of sourceParts) {
        assert.ok(savedZip.files[part], `保存结果缺少部件：${part}`);
      }
      for (const part of fixture.expect.parts) {
        assert.ok(savedZip.files[part], `保存结果缺少结构部件：${part}`);
      }
      for (const { part, needle } of fixture.expect.xml || []) {
        const xml = await savedZip.files[part].async('string');
        assert.ok(xml.includes(needle), `${part} 中缺少结构标记：${needle}`);
      }
    });
  }
});

test('Word 文档校验与路径约束：拒绝 .docm、超限、伪装与空文件', () => {
  assert.throws(() => docxEditor.validateDocxBytes(Buffer.alloc(0)), /无效的 Word 文档数据/);
  assert.throws(() => docxEditor.validateDocxBytes(Buffer.from('这不是压缩包')), /不是有效的 \.docx 文档/);
  assert.throws(() => docxEditor.validateDocxBytes(Buffer.alloc(docxEditor.MAX_BYTES + 1)), /超过 50 MB/);

  const absolute = (name) => path.resolve(process.cwd(), name);
  assert.throws(() => docxEditor.assertDocxPath('relative.docx'), /只允许打开本地绝对路径/);
  assert.throws(() => docxEditor.assertDocxPath(absolute('合同.docm')), /仅支持 \.docx 文件/);
  assert.throws(() => docxEditor.assertDocxPath(absolute('合同.doc')), /仅支持 \.docx 文件/);
  assert.doesNotThrow(() => docxEditor.assertDocxPath(absolute('合同.DOCX')));

  assert.equal(docxEditor.ensureDocxExtension(absolute('另存为')), `${absolute('另存为')}.docx`);
  assert.equal(docxEditor.ensureDocxExtension(absolute('另存为.DOCX')), absolute('另存为.DOCX'));
  assert.throws(() => docxEditor.ensureDocxExtension(absolute('另存为.docm')), /仅支持保存为 \.docx 文件/);
});