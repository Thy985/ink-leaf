'use strict';

// PDF 书签后处理。纯 Node 单测：夹具用 pdf-lib 现造，读回用 pdf.js（legacy 构建）。

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const outline = require('../desktop/pdf-outline.cjs');

const ROOT = path.resolve(__dirname, '..');
const PDFJS_ENTRY = pathToFileURL(path.join(ROOT, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;

// 三页夹具：第 2 页重复出现「Chapter One」，用来验证顺序匹配不会把后面的标题吸回前面。
async function makeFixture() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [['Chapter One', 'Section A'], ['Chapter One', 'filler'], ['Chapter Two']];
  for (const lines of pages) {
    const page = doc.addPage([400, 500]);
    lines.forEach((line, index) => page.drawText(line, { x: 40, y: 440 - index * 24, size: 14, font }));
  }
  return Buffer.from(await doc.save());
}

async function readOutline(buffer) {
  const pdfjs = await import(PDFJS_ENTRY);
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), verbosity: 0 });
  const doc = await task.promise;
  try {
    const items = await doc.getOutline();
    const flatten = (list) => (list || []).map((item) => ({ title: item.title, items: flatten(item.items) }));
    return { pages: doc.numPages, tree: flatten(items) };
  } finally {
    await task.destroy();
  }
}

test('normalizeText：康熙部首归一为统一汉字，空白全部去掉', () => {
  assert.equal(outline.normalizeText('第⼀章 正⽂'), '第一章正文');
  assert.equal(outline.normalizeText('  A\tB\nC '), 'ABC');
  assert.equal(outline.normalizeText(null), '');
  assert.equal(outline.normalizeText(undefined), '');
});

test('matchHeadings：页码单调不减，重复标题不会回退，定位不到的标题跳过', () => {
  const pages = ['第一章小节A', '第一章填充', '第二章'];
  const { matched, skipped } = outline.matchHeadings([
    { level: 1, text: '第一章' },
    { level: 2, text: '小节A' },
    { level: 1, text: '第一章' },
    { level: 1, text: '第二章' },
    { level: 2, text: '不存在的小节' },
    { level: 2, text: '   ' },
  ], pages);
  assert.deepEqual(matched.map((item) => [item.text, item.pageIndex]), [['第一章', 0], ['小节A', 0], ['第一章', 0], ['第二章', 2]]);
  assert.deepEqual(skipped.map((item) => item.text), ['不存在的小节', '   ']);
});

test('已知限制（见 docs/windows.md）：目录页与标题同名时纯文本匹配先命中目录', () => {
  // 特征夹具：锁定当前「全页子串 + 顺序游标」的真实行为。目录行（标题 + 引导点 + 页码）
  // 与正文标题都包含 needle，顺序扫描会落在目录页。未来引入行级 / 字号 / 打印锚点定位后，
  // 应把期望改为正文页并同步更新 docs/windows.md 的限制说明。
  const pages = ['目录第一章........1', '第一章正文内容'];
  const { matched } = outline.matchHeadings([{ level: 1, text: '第一章' }], pages);
  assert.equal(matched[0].pageIndex, 0);
});

test('buildTree：层级折叠成树，跳级与回退都挂在最近的更小 level 之下', () => {
  const tree = outline.buildTree([
    { level: 1, text: 'A', pageIndex: 0 },
    { level: 3, text: 'A.1.1', pageIndex: 0 },
    { level: 2, text: 'A.2', pageIndex: 1 },
    { level: 1, text: 'B', pageIndex: 2 },
  ]);
  assert.deepEqual(tree.map((node) => node.title), ['A', 'B']);
  assert.deepEqual(tree[0].children.map((node) => node.title), ['A.1.1', 'A.2']);
  assert.deepEqual(tree[1].children, []);
});

test('addOutlineToPdf：写入层级正确的书签，产物文本不变，定位不到的标题记 warning', async () => {
  const source = await makeFixture();
  const result = await outline.addOutlineToPdf(source, [
    { level: 1, text: 'Chapter One' },
    { level: 2, text: 'Section A' },
    { level: 1, text: 'Chapter Two' },
    { level: 2, text: 'Missing Section' },
  ]);
  assert.equal(result.matched, 3);
  assert.equal(result.skipped, 1);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /1 个标题未能在页面中定位/);
  assert.equal(result.buffer.subarray(0, 5).toString('latin1'), '%PDF-');

  const { pages, tree } = await readOutline(result.buffer);
  assert.equal(pages, 3);
  assert.deepEqual(tree.map((node) => node.title), ['Chapter One', 'Chapter Two']);
  assert.deepEqual(tree[0].items.map((node) => node.title), ['Section A']);
  assert.deepEqual(tree[1].items, []);
});

test('addOutlineToPdf：任何失败都退回原始 PDF 并如实记 warning，不假称成功', async () => {
  const source = await makeFixture();
  for (const input of [null, undefined, '', 42, {}]) {
    const result = await outline.addOutlineToPdf(input, [{ level: 1, text: 'Chapter One' }]);
    assert.equal(result.buffer, input);
    assert.equal(result.matched, 0);
  }
  const noHeadings = await outline.addOutlineToPdf(source, []);
  assert.equal(noHeadings.buffer, source);
  assert.deepEqual(noHeadings.warnings, []);

  const corrupted = Buffer.from('%PDF-1.7\nthis is not a real pdf body');
  const broken = await outline.addOutlineToPdf(corrupted, [{ level: 1, text: 'Chapter One' }]);
  assert.equal(broken.buffer, corrupted, '解析失败必须原样退回');
  assert.equal(broken.matched, 0);
  assert.equal(broken.warnings.length, 1);
  assert.match(broken.warnings[0], /书签未生成/);
});

test('addOutlineToPdf：标题超过上限时只写前 N 条并记 warning', async () => {
  const source = await makeFixture();
  const headings = Array.from({ length: outline.MAX_OUTLINE_ITEMS + 1 }, () => ({ level: 1, text: 'Chapter One' }));
  const result = await outline.addOutlineToPdf(source, headings);
  assert.ok(result.matched <= outline.MAX_OUTLINE_ITEMS);
  assert.ok(result.warnings.some((warning) => warning.includes(String(outline.MAX_OUTLINE_ITEMS))));
});
