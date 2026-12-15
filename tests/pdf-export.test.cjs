'use strict';

// PDF 导出选项 → printToPDF 参数的映射。纯函数单测，不需要 Electron。

const test = require('node:test');
const assert = require('node:assert/strict');
const pdfExport = require('../desktop/pdf-export.cjs');

test('默认选项与本功能上线前的导出行为等价：A4 纵向、normal 页边距、无页眉页脚、无书签', () => {
  assert.deepEqual(pdfExport.normalizePdfOptions(undefined), {
    paper: 'A4', orientation: 'portrait', margin: 'normal', header: false, pageNumbers: false, outline: false, avoidBreaks: true,
  });
  assert.deepEqual(pdfExport.normalizePdfOptions(null), pdfExport.normalizePdfOptions(undefined));
  const print = pdfExport.buildPrintToPdfOptions(pdfExport.normalizePdfOptions(undefined), { title: '文档' });
  assert.equal(print.preferCSSPageSize, false);
  assert.deepEqual(print.pageSize, { width: 8.27, height: 11.69 });
  assert.deepEqual(print.margins, { top: 0.709, bottom: 0.709, left: 0.63, right: 0.63 });
  assert.equal(print.printBackground, true);
  assert.equal('displayHeaderFooter' in print, false, '未开启页眉页脚时不应带模板');
});

test('非法选项一律拒绝，且文案不随输入类型漂移', () => {
  const bad = [
    [], 'A4', 42, true,
    { paper: 'A5' }, { paper: 4 }, { orientation: 'diagonal' }, { margin: 'huge' },
    { header: 'yes' }, { pageNumbers: 1 }, { outline: null }, { avoidBreaks: 'true' },
    { unknown: true }, { paper: 'A4', extra: 1 },
  ];
  for (const input of bad) {
    assert.throws(() => pdfExport.normalizePdfOptions(input), /PDF 导出选项/, `应拒绝：${JSON.stringify(input)}`);
  }
});

test('未知键名进错误文案前先截断，避免把渲染层的任意长串带进 toast', () => {
  assert.throws(() => pdfExport.normalizePdfOptions({ short: 1 }), /未知的 PDF 导出选项：short/);
  const longKey = 'k'.repeat(60);
  assert.throws(() => pdfExport.normalizePdfOptions({ [longKey]: 1 }), (error) => {
    assert.equal(error.message, '未知的 PDF 导出选项');
    assert.equal(error.message.includes(longKey), false);
    return true;
  });
});

test('合法选项原样保留，缺失字段回落默认', () => {
  const options = pdfExport.normalizePdfOptions({ paper: 'B5', orientation: 'landscape', margin: 'wide', header: true, pageNumbers: true, outline: true, avoidBreaks: false });
  assert.deepEqual(options, { paper: 'B5', orientation: 'landscape', margin: 'wide', header: true, pageNumbers: true, outline: true, avoidBreaks: false });
  assert.deepEqual(pdfExport.normalizePdfOptions({ outline: true }), { ...pdfExport.DEFAULT_PDF_OPTIONS, outline: true });
});

test('横向导出互换纸张宽高', () => {
  const portrait = pdfExport.buildPrintToPdfOptions(pdfExport.normalizePdfOptions({ paper: 'Letter' }), {});
  const landscape = pdfExport.buildPrintToPdfOptions(pdfExport.normalizePdfOptions({ paper: 'Letter', orientation: 'landscape' }), {});
  assert.deepEqual(portrait.pageSize, { width: 8.5, height: 11 });
  assert.deepEqual(landscape.pageSize, { width: 11, height: 8.5 });
});

test('页边距预设按毫米换算成英寸', () => {
  assert.deepEqual(pdfExport.resolveMargins(pdfExport.normalizePdfOptions({ margin: 'narrow' })), { top: 0.394, bottom: 0.394, left: 0.394, right: 0.394 });
  assert.deepEqual(pdfExport.resolveMargins(pdfExport.normalizePdfOptions({ margin: 'wide' })), { top: 0.984, bottom: 0.984, left: 0.866, right: 0.866 });
});

test('开启页眉或页码时上下边距至少 12 mm，左右不动', () => {
  const narrow = pdfExport.normalizePdfOptions({ margin: 'narrow' });
  assert.deepEqual(pdfExport.resolveMargins({ ...narrow, header: true }), { top: 0.472, bottom: 0.472, left: 0.394, right: 0.394 });
  assert.deepEqual(pdfExport.resolveMargins({ ...narrow, pageNumbers: true }), { top: 0.472, bottom: 0.472, left: 0.394, right: 0.394 });
  // normal / wide 本来就大于 12 mm，不应被改动。
  const wide = pdfExport.normalizePdfOptions({ margin: 'wide', header: true, pageNumbers: true });
  assert.deepEqual(pdfExport.resolveMargins(wide), { top: 0.984, bottom: 0.984, left: 0.866, right: 0.866 });
});

test('页眉页脚模板：标题经 HTML 转义，未启用的一侧给空模板', () => {
  const print = pdfExport.buildPrintToPdfOptions(pdfExport.normalizePdfOptions({ header: true }), { title: '<img src=x onerror="alert(1)">&' });
  assert.equal(print.displayHeaderFooter, true);
  assert.equal(print.headerTemplate.includes('<img'), false, '标题里的标签必须被转义');
  assert.equal(print.headerTemplate.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;'), true);
  assert.equal(print.footerTemplate, '<div></div>', '未开页码时页脚为空模板，不印 Chromium 默认内容');
  const numbers = pdfExport.buildPrintToPdfOptions(pdfExport.normalizePdfOptions({ pageNumbers: true }), {});
  assert.equal(numbers.headerTemplate, '<div></div>');
  assert.equal(numbers.footerTemplate.includes('<span class="pageNumber"></span> / <span class="totalPages"></span>'), true);
});

test('标题超长时截断到 120 字符再进模板', () => {
  const print = pdfExport.buildPrintToPdfOptions(pdfExport.normalizePdfOptions({ header: true }), { title: '标'.repeat(200) });
  assert.equal(print.headerTemplate.includes('标'.repeat(120)), true);
  assert.equal(print.headerTemplate.includes('标'.repeat(121)), false);
});

test('extractHeadings 按文档顺序取 h1–h6，跳过空标题并压缩空白', () => {
  const html = '<main><h1>第一章</h1><p>正文</p><h2>  小节  A </h2><h3></h3><h6>末级</h6><h2>小节A</h2></main>';
  assert.deepEqual(pdfExport.extractHeadings(html), [
    { level: 1, text: '第一章' },
    { level: 2, text: '小节 A' },
    { level: 6, text: '末级' },
    { level: 2, text: '小节A' },
  ]);
  assert.deepEqual(pdfExport.extractHeadings(''), []);
  assert.deepEqual(pdfExport.extractHeadings(null), []);
});
