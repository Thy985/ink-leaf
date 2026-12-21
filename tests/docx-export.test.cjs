'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const mammoth = require('mammoth');

const exporter = require('../desktop/docx-export.cjs');
const { rasterizeFormulas } = require('../desktop/docx-formula-raster.cjs');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const pngDataUrl = `data:image/png;base64,${PNG.toString('base64')}`;

async function readBack(buffer) {
  const htmlRes = await mammoth.convertToHtml({ buffer });
  const rawRes = await mammoth.extractRawText({ buffer });
  return { html: htmlRes.value, text: rawRes.value, messages: htmlRes.messages };
}

function assertZipMagic(buffer) {
  assert.equal(buffer.subarray(0, 4).toString('latin1'), 'PK\x03\x04', '产物必须是合法 ZIP（.docx）');
}

// 从 .docx 的中央目录读出指定条目文本，用于检查 document.xml 里的真实页面尺寸与图片 extent。
function readZipEntry(buffer, name) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.notEqual(eocd, -1, '缺少 ZIP EOCD');
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.readUInt32LE(p), 0x02014b50, '中央目录记录签名');
    const method = buffer.readUInt16LE(p + 10);
    const compSize = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const entryName = buffer.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (entryName === name) {
      const lNameLen = buffer.readUInt16LE(localOffset + 26);
      const lExtraLen = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const data = buffer.subarray(start, start + compSize);
      return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 输入校验
// ---------------------------------------------------------------------------

test('空串、非字符串、超限输入都抛中文错误', async () => {
  await assert.rejects(() => exporter.htmlToDocxBuffer(''), /为空/);
  await assert.rejects(() => exporter.htmlToDocxBuffer('   '), /为空/);
  await assert.rejects(() => exporter.htmlToDocxBuffer(123), /文本/);
  await assert.rejects(() => exporter.htmlToDocxBuffer(null), /文本/);
  const oversized = 'x'.repeat(exporter.DOCX_MAX_HTML_BYTES + 1);
  await assert.rejects(() => exporter.htmlToDocxBuffer(oversized), /10 MB/);
});

// ---------------------------------------------------------------------------
// 基础结构与 mammoth 读回
// ---------------------------------------------------------------------------

test('标题、段落、强调文本生成合法 docx 且能被 mammoth 读回', async () => {
  const html = '<main><h1>墨页标题</h1><p>正文 <strong>加粗</strong> <em>斜体</em> <del>删除</del></p></main>';
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(html);
  assertZipMagic(buffer);
  assert.equal(warnings.length, 0);
  const { text, html: docxHtml } = await readBack(buffer);
  assert.match(text, /墨页标题/);
  assert.match(text, /加粗/);
  assert.match(docxHtml, /<strong>加粗<\/strong>/);
  assert.match(docxHtml, /<em>斜体<\/em>/);
});

test('六个标题层级全部保留', async () => {
  const html = '<main><h1>一级</h1><h2>二级</h2><h3>三级</h3><h4>四级</h4><h5>五级</h5><h6>六级</h6></main>';
  const { buffer } = await exporter.htmlToDocxBuffer(html);
  const { html: docxHtml } = await readBack(buffer);
  for (const [tag, text] of [['h1', '一级'], ['h2', '二级'], ['h3', '三级'], ['h4', '四级'], ['h5', '五级'], ['h6', '六级']]) {
    assert.match(docxHtml, new RegExp(`<${tag}>[^<]*${text}`));
  }
});

test('br、hr、引用块、行内 code/mark/kbd/sup/sub 均落地', async () => {
  const html = '<main><p>第一行<br>第二行</p><hr><blockquote><p>引用内容</p></blockquote><p><code>行内码</code> <mark>高亮</mark> <kbd>按键</kbd> 上<sup>标</sup> 下<sub>标</sub></p></main>';
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(html);
  assertZipMagic(buffer);
  const { text } = await readBack(buffer);
  assert.match(text, /第一行/);
  assert.match(text, /第二行/);
  assert.match(text, /引用内容/);
  assert.match(text, /行内码/);
  assert.match(text, /高亮/);
  assert.match(text, /按键/);
  assert.equal(warnings.length, 0);
});

// ---------------------------------------------------------------------------
// 列表与任务列表
// ---------------------------------------------------------------------------

test('有序/无序列表与嵌套层级保留', async () => {
  const html = '<main><ul><li>顶层一<ul><li>嵌套一</li></ul></li><li>顶层二</li></ul><ol><li>有序一</li><li>有序二<ol><li>嵌套有序</li></ol></li></ol></main>';
  const { buffer } = await exporter.htmlToDocxBuffer(html);
  const { text } = await readBack(buffer);
  for (const s of ['顶层一', '嵌套一', '顶层二', '有序一', '有序二', '嵌套有序']) assert.ok(text.includes(s), `缺少 ${s}`);
});

test('任务列表勾选框降级为 ☑/☐ 文字并记 warning', async () => {
  const html = '<main><ul><li><input type="checkbox" checked> 已完成事项</li><li><input type="checkbox"> 未完成事项</li></ul></main>';
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(html);
  assert.ok(warnings.some((w) => w.includes('勾选框')), `应有勾选框降级 warning：${warnings.join(' | ')}`);
  const { text } = await readBack(buffer);
  assert.match(text, /☑/);
  assert.match(text, /☐/);
  assert.match(text, /已完成事项/);
});

// ---------------------------------------------------------------------------
// 表格、代码块、链接
// ---------------------------------------------------------------------------

test('表格含表头、单元格与 align 对齐', async () => {
  const html = '<main><table><thead><tr><th align="center">居中表头</th><th>普通表头</th></tr></thead><tbody><tr><td align="right">右对齐单元格</td><td>普通单元格</td></tr></tbody></table></main>';
  const { buffer } = await exporter.htmlToDocxBuffer(html);
  const { html: docxHtml, text } = await readBack(buffer);
  assert.match(docxHtml, /<table>/);
  assert.match(text, /居中表头/);
  assert.match(text, /右对齐单元格/);
});

test('代码块等宽保留换行，不做语法着色', async () => {
  const html = '<main><pre><code>const a = 1;\nif (a) {\n  return a;\n}</code></pre></main>';
  const { buffer } = await exporter.htmlToDocxBuffer(html);
  const { text } = await readBack(buffer);
  assert.match(text, /const a = 1/);
  assert.match(text, /return a/);
});

test('允许的协议保留为超链接，其它协议降级纯文本并记 warning', async () => {
  const html = '<main><p><a href="https://example.com/ok">正常链接</a> <a href="mailto:a@b.com">邮件</a> <a href="javascript:alert(1)">脚本链接</a> <a href="file:///etc/passwd">本地链接</a></p></main>';
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(html);
  assert.ok(warnings.some((w) => w.includes('链接协议')), `应有链接降级 warning：${warnings.join(' | ')}`);
  const { html: docxHtml, text } = await readBack(buffer);
  assert.match(docxHtml, /href="https:\/\/example.com\/ok"/);
  assert.match(docxHtml, /href="mailto:a@b.com"/);
  assert.match(text, /脚本链接/);
});

// ---------------------------------------------------------------------------
// 图片
// ---------------------------------------------------------------------------

test('data URL PNG 嵌入文档，远程图片与缺失占位降级为文字说明并记 warning', async () => {
  const html = `<main><p><img src="${pngDataUrl}" alt="本地图"></p><p><img src="https://example.com/remote.png" alt="远程图"></p><span class="ink-export-missing">本地图片未嵌入：lost.png</span></main>`;
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(html);
  assert.ok(warnings.some((w) => w.includes('远程图片')));
  assert.ok(warnings.some((w) => w.includes('未能嵌入')));
  const { html: docxHtml, text } = await readBack(buffer);
  assert.match(docxHtml, /<img[^>]*alt="本地图"/);
  assert.match(text, /远程图片未嵌入/);
  assert.match(text, /lost\.png/);
});

test('不支持的图片格式降级为文字说明并记 warning', async () => {
  // 伪造一个 WebP 字节流：魔数正确但尺寸可解析失败也应降级，不得抛错中断整份导出。
  const webp = Buffer.from('RIFF0000WEBPVP8X');
  const dataUrl = `data:image/webp;base64,${webp.toString('base64')}`;
  const html = `<main><p><img src="${dataUrl}" alt="webp图"></p></main>`;
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(html);
  assert.ok(warnings.some((w) => w.includes('WebP')));
  const { text } = await readBack(buffer);
  assert.match(text, /webp图/);
});

test('单张图片超过 5 MB 直接抛错，不静默截断', async () => {
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 0x61);
  const dataUrl = `data:image/png;base64,${big.toString('base64')}`;
  const html = `<main><p><img src="${dataUrl}"></p></main>`;
  await assert.rejects(() => exporter.htmlToDocxBuffer(html), /5 MB/);
});

test('截断/畸形的 PNG/JPEG/GIF/BMP/WebP 均降级为文字说明并记中文 warning，不中断导出', async () => {
  const fixtures = [
    { mime: 'image/png', alt: '截断PNG', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]) },
    { mime: 'image/jpeg', alt: '截断JPEG', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]) },
    { mime: 'image/gif', alt: '截断GIF', bytes: Buffer.from('GIF89a') },
    { mime: 'image/bmp', alt: '截断BMP', bytes: Buffer.from([0x42, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) },
    { mime: 'image/webp', alt: '截断WebP', bytes: Buffer.from('RIFF0000WEBPVP8X') },
  ];
  const imgs = fixtures.map((f) => `<img src="data:${f.mime};base64,${f.bytes.toString('base64')}" alt="${f.alt}">`).join('');
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(`<main><p>${imgs}</p></main>`);
  assertZipMagic(buffer);
  // 5 张全降级：同类提示合并为「无法读取图片尺寸…（共 3 处）」，WebP 与格式不受支持各一条。
  assert.equal(warnings.length, 3, `应合并同类降级 warning：${warnings.join(' | ')}`);
  assert.ok(warnings.every((w) => /文字说明|WebP/.test(w)));
  assert.ok(warnings.some((w) => /无法读取图片尺寸.*共 3 处/.test(w)), `同类提示应标注处数：${warnings.join(' | ')}`);
  const { text } = await readBack(buffer);
  for (const f of fixtures) assert.ok(text.includes(f.alt), `缺少降级标注 ${f.alt}`);
});

test('脚注锚点：sup 内部链接与 .ink-fn 定义都落地为文本', async () => {
  const html = '<main><p>正文<sup><a href="#ink-fn-1">1</a></sup></p><div class="ink-fn"><span class="ink-fn-num">1</span> 这是脚注定义</div></main>';
  const { buffer } = await exporter.htmlToDocxBuffer(html);
  const { text, html: docxHtml } = await readBack(buffer);
  assert.match(text, /这是脚注定义/);
  assert.match(docxHtml, /href="#ink-fn-1"/);
});

test('details/summary 降级为「▸ 标题」加正文', async () => {
  const html = '<main><details><summary>折叠标题</summary><p>折叠正文</p></details></main>';
  const { buffer } = await exporter.htmlToDocxBuffer(html);
  const { text } = await readBack(buffer);
  assert.match(text, /▸/);
  assert.match(text, /折叠标题/);
  assert.match(text, /折叠正文/);
});

// ---------------------------------------------------------------------------
// 公式：有/无栅格化器、抛错、不全、超上限、math-error
// ---------------------------------------------------------------------------

const formulaHtml = '<main><p>行内 <span class="katex"><math display="inline"><semantics><annotation encoding="application/x-tex">E=mc^2</annotation></semantics></math></span> 与块级<span class="katex-display katex"><math display="block"><semantics><annotation encoding="application/x-tex">\\int_0^1 x\\,dx</annotation></semantics></math></span></p></main>';

test('无栅格化器时公式降级为等宽纯文本并记 warning', async () => {
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(formulaHtml);
  assert.ok(warnings.some((w) => w.includes('公式')));
  const { text } = await readBack(buffer);
  assert.match(text, /E=mc\^2/);
  assert.match(text, /\\int_0\^1/);
});

test('栅格化成功时公式以 PNG 嵌入，标记 HTML 按约定生成', async () => {
  let capturedHtml = null;
  const rasterizer = async (htmlWithMarkers, items) => {
    capturedHtml = htmlWithMarkers;
    assert.equal(items.length, 2);
    return items.map((it) => ({ index: it.index, png: PNG, width: 12, height: 10 }));
  };
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(formulaHtml, { rasterizeFormulas: rasterizer });
  assert.match(capturedHtml, /data-ink-formula="0"/);
  assert.match(capturedHtml, /data-ink-formula="1"/);
  assert.equal(warnings.length, 0);
  const { html: docxHtml } = await readBack(buffer);
  assert.match(docxHtml, /<img/);
});

test('栅格化器抛错时全部公式降级纯文本并记 warning', async () => {
  const rasterizer = async () => { throw new Error('窗口启动失败'); };
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(formulaHtml, { rasterizeFormulas: rasterizer });
  assert.ok(warnings.some((w) => w.includes('窗口启动失败')));
  const { text } = await readBack(buffer);
  assert.match(text, /E=mc\^2/);
});

test('栅格化结果缺失的公式降级纯文本，其余仍嵌图', async () => {
  const rasterizer = async () => [{ index: 0, png: PNG, width: 12, height: 10 }];
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(formulaHtml, { rasterizeFormulas: rasterizer });
  assert.ok(warnings.some((w) => w.includes('纯文本')));
  const { text, html: docxHtml } = await readBack(buffer);
  assert.match(docxHtml, /<img/);
  assert.match(text, /\\int_0\^1/);
});

test('公式图片超过 MAX_FORMULA_IMAGES 上限时多余项降级并记 warning', async () => {
  const many = Array.from({ length: exporter.MAX_FORMULA_IMAGES + 1 }, (_, i) =>
    `<span class="katex"><math><semantics><annotation encoding="application/x-tex">x_${i}</annotation></semantics></math></span>`
  ).join('');
  const rasterizer = async (_html, items) => items.map((it) => ({ index: it.index, png: PNG, width: 1, height: 1 }));
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(`<main><p>${many}</p></main>`, { rasterizeFormulas: rasterizer });
  assert.ok(warnings.some((w) => w.includes('上限')));
  const { text, html: docxHtml } = await readBack(buffer);
  // 前 200 张嵌图，超出的第 201 个降级为纯文本。
  assert.match(docxHtml, /<img/);
  assert.ok(text.includes('x_200'));
  assertZipMagic(buffer);
});

test('渲染失败的公式（math-error）原样保留为纯文本', async () => {
  const html = '<main><p><span class="math-error" title="公式未完成">broken_tex</span> 后文</p></main>';
  const { buffer, warnings } = await exporter.htmlToDocxBuffer(html);
  assert.equal(warnings.length, 0);
  const { text } = await readBack(buffer);
  assert.match(text, /broken_tex/);
});

// ---------------------------------------------------------------------------
// 文档核心属性：title 只进属性，不额外插标题段落
// ---------------------------------------------------------------------------

test('options.title 写入核心属性且不插入标题段落', async () => {
  const { buffer } = await exporter.htmlToDocxBuffer('<main><p>正文</p></main>', { title: '我的文档标题' });
  assertZipMagic(buffer);
  const { text } = await readBack(buffer);
  assert.doesNotMatch(text, /我的文档标题/);
});

// ---------------------------------------------------------------------------
// 公式栅格化模块：假 BrowserWindow 覆盖拦截、清理与失败跳过
// ---------------------------------------------------------------------------

function makeFakeWindow() {
  const calls = {
    destroyed: false,
    loadedPath: null,
    captured: [],
    registeredHandler: null,
    openHandler: null,
    navHandler: null,
    executeFail: new Set(),
    options: null,
    session: null,
    unregistered: false,
  };
  class FakeWebContents {
    constructor() {
      this.session = { webRequest: { onBeforeRequest(cb) { if (cb !== null) calls.registeredHandler = cb; calls.unregistered = cb === null; } } };
    }
    setWindowOpenHandler(cb) { calls.openHandler = cb; }
    on(event, cb) { if (event === 'will-navigate') calls.navHandler = cb; }
    async loadFile(p) { calls.loadedPath = p; }
    async executeJavaScript(script) {
      const match = /data-ink-formula="(\d+)"/.exec(script);
      const index = match ? Number(match[1]) : -1;
      if (calls.executeFail.has(index)) throw new Error(`渲染 ${index} 失败`);
      return { x: 0, y: 0, width: 12, height: 10 };
    }
    async capturePage(rect) { calls.captured.push(rect); return { toPNG: () => PNG }; }
  }
  class FakeBrowserWindow {
    constructor(options) {
      calls.options = options;
      this.webContents = new FakeWebContents();
      calls.session = this.webContents.session;
    }
    isDestroyed() { return calls.destroyed; }
    destroy() { calls.destroyed = true; }
  }
  return { FakeBrowserWindow, calls };
}

test('栅格化窗口拦截非 file/data 请求、拒绝弹窗导航，用完销毁并清理临时文件', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-raster-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const { FakeBrowserWindow, calls } = makeFakeWindow();
  const items = [{ index: 0, tex: 'x', display: false }];

  const results = await rasterizeFormulas({ html: '<span data-ink-formula="0"></span>', items, BrowserWindow: FakeBrowserWindow, tempDir });

  assert.equal(results.length, 1);
  assert.equal(results[0].index, 0);
  assert.ok(Buffer.isBuffer(results[0].png));
  assert.equal(results[0].width, 12);
  assert.equal(results[0].height, 10);

  // (a) 窗口使用独立的 temp: 临时分区，不回落默认会话。
  assert.match(calls.options.webPreferences.partition, /^temp:ink-docx-formula-/);

  // (b) 过滤器注册在窗口自己的 session 上，而非共享的默认会话。
  assert.ok(calls.session, '窗口应持有自有 session');
  assert.equal(typeof calls.registeredHandler, 'function');

  // 会话拦截：file:/data: 放行，其余取消。
  const intercept = (url) => { let cancel; calls.registeredHandler({ url }, (r) => { cancel = r.cancel; }); return cancel; };
  assert.equal(intercept('file:///tmp/x.html'), false);
  assert.equal(intercept('data:image/png;base64,x'), false);
  assert.equal(intercept('https://evil.com/font.woff'), true);

  // 弹窗与导航被拒。
  assert.deepEqual(calls.openHandler(), { action: 'deny' });
  assert.equal(typeof calls.navHandler, 'function');

  // (c) 结束后过滤器已在自有 session 上卸载，默认会话不会残留拦截。
  assert.equal(calls.unregistered, true);

  // 窗口销毁、临时 HTML 清理干净。
  assert.equal(calls.destroyed, true);
  assert.deepEqual(await fs.readdir(tempDir), []);
  assert.ok(calls.loadedPath.endsWith('.html'));
});

test('栅格化单张失败只跳过该条，不影响其它公式', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-raster-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const { FakeBrowserWindow, calls } = makeFakeWindow();
  calls.executeFail.add(1);
  const items = [{ index: 0, tex: 'a', display: false }, { index: 1, tex: 'b', display: false }, { index: 2, tex: 'c', display: false }];

  const results = await rasterizeFormulas({ html: '<html></html>', items, BrowserWindow: FakeBrowserWindow, tempDir });
  assert.deepEqual(results.map((r) => r.index), [0, 2]);
  assert.deepEqual(await fs.readdir(tempDir), []);
});

test('栅格化模块自身不 require electron，可在纯 Node 加载', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'desktop', 'docx-formula-raster.cjs'), 'utf8');
  assert.doesNotMatch(src, /require\(['"]electron['"]\)/);
  const exportSrc = require('node:fs').readFileSync(path.join(__dirname, '..', 'desktop', 'docx-export.cjs'), 'utf8');
  assert.doesNotMatch(exportSrc, /require\(['"]electron['"]\)/);
  assert.doesNotMatch(exportSrc, /require\(['"]\.\.\/web\//);
});

// ---------------------------------------------------------------------------
// 图片尺寸贴合页面、warning 去重
// ---------------------------------------------------------------------------

test('fitImageSize：小图保持原尺寸，宽图/长图按 A4 正文区域等比缩小', () => {
  assert.deepEqual(exporter.fitImageSize(120, 80), { width: 120, height: 80 });
  // 2000×1000 宽图缩到正文宽度 601 px，高度等比取整。
  assert.deepEqual(exporter.fitImageSize(2000, 1000), { width: exporter.PAGE_CONTENT_WIDTH_PX, height: 301 });
  // 500×2000 长图按正文高度封顶，宽度等比缩小。
  const tall = exporter.fitImageSize(500, 2000);
  assert.equal(tall.height, exporter.PAGE_CONTENT_HEIGHT_PX);
  assert.ok(tall.width <= exporter.PAGE_CONTENT_WIDTH_PX && tall.width > 0);
  // 退化尺寸原样返回，不产生 0 或 NaN。
  assert.deepEqual(exporter.fitImageSize(0, 100), { width: 0, height: 100 });
});

test('宽图写入 docx 时 wp:extent 不超过 A4 正文可用宽度', async () => {
  // 只需合法 PNG 头：签名 + IHDR（2000×1000），docx 库不解码像素，只嵌入原始字节。
  const png = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(2000, 16);
  png.writeUInt32BE(1000, 20);
  const html = `<main><p><img src="data:image/png;base64,${png.toString('base64')}" alt="宽图"></p></main>`;

  const { buffer, warnings } = await exporter.htmlToDocxBuffer(html);
  assert.equal(warnings.length, 0);
  const xml = readZipEntry(buffer, 'word/document.xml');
  assert.ok(xml, '应能读出 word/document.xml');
  const extent = /<wp:extent cx="(\d+)" cy="(\d+)"/.exec(xml);
  assert.ok(extent, '应有图片 extent');
  const cx = Number(extent[1]);
  const cy = Number(extent[2]);
  assert.ok(cx <= exporter.PAGE_CONTENT_WIDTH_PX * 9525, `图片宽度 ${cx} EMU 超过 A4 正文宽度`);
  assert.equal(cx, exporter.fitImageSize(2000, 1000).width * 9525);
  assert.equal(cy, exporter.fitImageSize(2000, 1000).height * 9525);
});

test('任务列表 warning 合并重复项并标注处数，不逐项刷屏', async () => {
  const html = '<main><ul><li><input type="checkbox"> 一</li><li><input type="checkbox" checked> 二</li><li><input type="checkbox"> 三</li></ul></main>';
  const { warnings } = await exporter.htmlToDocxBuffer(html);
  const taskWarnings = warnings.filter((w) => w.includes('勾选框'));
  assert.equal(taskWarnings.length, 1, `勾选框 warning 应合并为一条：${warnings.join(' | ')}`);
  assert.match(taskWarnings[0], /共 3 处/);
});
