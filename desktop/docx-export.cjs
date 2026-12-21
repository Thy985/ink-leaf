'use strict';

// Markdown 导出管线的 Word（.docx）落地模块。
// 安全取舍：本模块只吃渲染层已经过 DOMPurify 的导出 HTML，不解析 Markdown、不联网、不写盘、
// 不 require electron 或 web/ 下任何文件，保证在纯 Node 下可单测。图片只嵌入 data: URL，
// 远程图片一律降级为文字说明；公式优先走注入的栅格化器，失败/不全/超上限时降级为等宽纯文本。

const { parse } = require('node-html-parser');
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  ExternalHyperlink,
  Table,
  TableRow,
  TableCell,
  HeadingLevel,
  AlignmentType,
  BorderStyle,
  ShadingType,
  WidthType,
} = require('docx');

const DOCX_MAX_HTML_BYTES = 10 * 1024 * 1024;
const MAX_FORMULA_IMAGES = 200;
// 单张图片 5 MB、最终产物 10 MB，与桌面端既有图片/导出上限保持同一口径。
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

// A4 纵向默认节 = 11906×16838 twips、四边各 1440 twips 边距，换算到 96 DPI 后
// 正文可用区域约 601×930 px。图片按这个框等比缩小，避免宽图/长截图溢出版面。
const TWIPS_PER_INCH = 1440;
const PX_PER_INCH = 96;
const PAGE_CONTENT_WIDTH_PX = Math.floor(((11906 - 1440 * 2) / TWIPS_PER_INCH) * PX_PER_INCH);
const PAGE_CONTENT_HEIGHT_PX = Math.floor(((16838 - 1440 * 2) / TWIPS_PER_INCH) * PX_PER_INCH);

function fitImageSize(width, height) {
  if (!(width > 0) || !(height > 0)) return { width, height };
  const scale = Math.min(1, PAGE_CONTENT_WIDTH_PX / width, PAGE_CONTENT_HEIGHT_PX / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// 同一类降级提示可能按条目重复出现（任务列表、非法链接等），按原文合并并标注处数，
// 避免长文档把 toast 刷成几十条相同句子。
function summarizeWarnings(list) {
  const order = [];
  const counts = new Map();
  for (const message of list) {
    if (!counts.has(message)) { counts.set(message, 0); order.push(message); }
    counts.set(message, counts.get(message) + 1);
  }
  return order.map((message) => (counts.get(message) > 1 ? `${message}（共 ${counts.get(message)} 处）` : message));
}

// 只放行渲染层本来就允许的链接协议；javascript:/file: 等一律降级为纯文本，避免把不可信链接带进文档。
const ALLOWED_LINK_SCHEME = /^(https?:|mailto:|#)/i;
const MONO_FONT = 'Consolas, "Liberation Mono", monospace';

// ---------------------------------------------------------------------------
// 输入校验
// ---------------------------------------------------------------------------

function validateInput(html) {
  if (typeof html !== 'string') throw new Error('导出内容必须是文本');
  if (!html.trim()) throw new Error('导出内容为空');
  if (Buffer.byteLength(html, 'utf8') > DOCX_MAX_HTML_BYTES) throw new Error('导出内容超过 10 MB 限制');
}

// ---------------------------------------------------------------------------
// 公式收集与标记
// ---------------------------------------------------------------------------

function texOfFormula(el) {
  const annotations = el.querySelectorAll('annotation');
  for (const ann of annotations) {
    if (ann.getAttribute('encoding') === 'application/x-tex') return ann.textContent.trim();
  }
  return '';
}

// 按文档顺序收集公式；index 从 0 连续，供栅格化结果按位回填。
function collectFormulas(root) {
  const spans = root.querySelectorAll('.katex');
  return spans.map((el, index) => {
    const math = el.querySelector('math');
    const display = math && (math.getAttribute('display') === 'block' || el.classList.contains('katex-display'));
    return { index, tex: texOfFormula(el), display: !!display };
  });
}

// 给每个公式元素打上 data-ink-formula 标记后序列化整份 HTML；其余内容与入参保持一致。
function markFormulas(root, items) {
  const spans = root.querySelectorAll('.katex');
  for (const item of items) spans[item.index].setAttribute('data-ink-formula', String(item.index));
  return root.toString();
}

// 调用注入的栅格化器；任何异常、返回畸形或结果不全都在这里收敛，剩余公式交由渲染层降级。
async function resolveRasterMap(items, htmlWithMarkers, options, warnings) {
  const map = new Map();
  if (!items.length) return map;
  const rasterizer = options.rasterizeFormulas;
  if (typeof rasterizer !== 'function') {
    warnings.push('未提供公式渲染器，公式将以纯文本 TeX 源码显示');
    return map;
  }
  let results;
  try {
    results = await rasterizer(htmlWithMarkers, items);
  } catch (error) {
    warnings.push(`公式转图片过程出错，已全部降级为纯文本：${error && error.message ? error.message : error}`);
    return map;
  }
  if (!Array.isArray(results)) {
    warnings.push('公式渲染器返回结果格式不正确，已降级为纯文本');
    return map;
  }
  let embedded = 0;
  for (const entry of results) {
    if (!entry || !Number.isInteger(entry.index) || !Buffer.isBuffer(entry.png) || !(entry.width > 0) || !(entry.height > 0)) continue;
    if (embedded >= MAX_FORMULA_IMAGES) {
      warnings.push(`公式图片数量超过上限 ${MAX_FORMULA_IMAGES}，多余公式降级为纯文本`);
      continue;
    }
    map.set(entry.index, entry);
    embedded += 1;
  }
  return map;
}

// ---------------------------------------------------------------------------
// 图片：data URL 解析、魔数嗅探与像素尺寸读取
// ---------------------------------------------------------------------------

function sniffImage(data) {
  if (data.length < 12) return null;
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return { type: 'png', ext: '.png' };
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { type: 'jpg', ext: '.jpg' };
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return { type: 'gif', ext: '.gif' };
  if (data[0] === 0x42 && data[1] === 0x4d) return { type: 'bmp', ext: '.bmp' };
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return { type: 'webp', ext: '.webp' };
  return null;
}

// 各格式在按固定偏移读字节前先校验长度下限；头部被截断时返回 null，
// 由调用方归入「转文字说明 + warning」降级路径，绝不让 RangeError 逃出本模块中断整份导出。
function pngSize(buf) {
  if (buf.length < 24) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function gifSize(buf) {
  if (buf.length < 10) return null;
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

function bmpSize(buf) {
  if (buf.length < 26) return null;
  return { width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)) };
}

function jpegSize(buf) {
  if (buf.length < 4) return null;
  let offset = 2;
  while (offset + 9 <= buf.length) {
    if (buf[offset] !== 0xff) return null;
    const marker = buf[offset + 1];
    // SOF0/2/4/6/8/10… 排除 DHT(C4)、JPG(C8)、DAC(CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
    }
    const len = buf.readUInt16BE(offset + 2);
    if (len < 2) return null;
    offset += len + 2;
  }
  return null;
}

// WebP 只做尽力解析；解析不出尺寸时按不支持格式降级，绝不猜尺寸硬塞给 docx。
function webpSize(buf) {
  if (buf.length < 16) return null;
  const fourcc = buf.subarray(12, 16).toString('latin1');
  if (fourcc === 'VP8X') {
    if (buf.length < 30) return null;
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width, height };
  }
  if (fourcc === 'VP8L') {
    if (buf.length < 25) return null;
    const b0 = buf[21]; const b1 = buf[22]; const b2 = buf[23]; const b3 = buf[24];
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }
  return null;
}

function imageSize(data, type) {
  try {
    switch (type) {
      case 'png': return pngSize(data);
      case 'jpg': return jpegSize(data);
      case 'gif': return gifSize(data);
      case 'bmp': return bmpSize(data);
      case 'webp': return webpSize(data);
      default: return null;
    }
  } catch {
    // 畸形头部读偏移失败时按无法解析尺寸处理，走降级路径，不中断整份导出。
    return null;
  }
}

// ---------------------------------------------------------------------------
// 运行时上下文与节点转换
// ---------------------------------------------------------------------------

function makeTextRun(text, style) {
  const opts = { text };
  if (style.bold) opts.bold = true;
  if (style.italics) opts.italics = true;
  if (style.strike) opts.strike = true;
  if (style.mono) opts.font = MONO_FONT;
  if (style.superScript) opts.superScript = true;
  if (style.subScript) opts.subScript = true;
  if (style.shading) opts.shading = { type: ShadingType.CLEAR, fill: style.shading };
  return new TextRun(opts);
}

function noteRun(label) {
  return makeTextRun(`[${label}]`, { italics: true });
}

function inlineRuns(node, ctx, style = {}) {
  const runs = [];
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      if (child.text) runs.push(makeTextRun(child.text, style));
      continue;
    }
    if (child.nodeType !== 1) continue;
    runs.push(...inlineElement(child, ctx, style));
  }
  return runs;
}

function linkRuns(el, ctx) {
  const href = el.getAttribute('href') || '';
  const label = inlineRuns(el, ctx);
  if (ALLOWED_LINK_SCHEME.test(href)) {
    return [new ExternalHyperlink({ link: href, children: label.length ? label : [new TextRun('')] })];
  }
  ctx.warnings.push(`链接协议不受支持，已降级为纯文本：${href}`);
  return label.length ? label : [makeTextRun(href, {})];
}

function imageRuns(el, ctx) {
  const src = el.getAttribute('src') || '';
  const alt = el.getAttribute('alt') || '';
  // 远程 https 图片与其它非 data 来源一律不联网抓取，转文字说明。
  if (!src.startsWith('data:')) {
    ctx.warnings.push(`远程图片未嵌入（离线导出不联网抓取）：${alt || src}`);
    return [noteRun(`远程图片未嵌入：${alt || src}`)];
  }
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(src);
  if (!match) {
    ctx.warnings.push('图片数据格式无法识别，已转为文字说明');
    return [noteRun(alt || '图片')];
  }
  const mime = (match[1] || '').toLowerCase();
  const data = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]), 'utf8');
  if (data.length > MAX_IMAGE_BYTES) throw new Error('单张图片超过 5 MB 限制');
  const sniff = sniffImage(data);
  if (!sniff) {
    ctx.warnings.push('图片格式不受支持，已转为文字说明');
    return [noteRun(alt || mime || '图片')];
  }
  // docx 底层只接受 png/jpg/gif/bmp；WebP 即便读到尺寸也不嵌入，避免 Word 打开后丢图。
  if (sniff.type === 'webp') {
    ctx.warnings.push('Word 不支持 WebP 图片，已转为文字说明');
    return [noteRun(alt || 'WebP 图片')];
  }
  const size = imageSize(data, sniff.type);
  if (!size || !size.width || !size.height) {
    ctx.warnings.push('无法读取图片尺寸，已转为文字说明');
    return [noteRun(alt || sniff.ext)];
  }
  return [new ImageRun({
    type: sniff.type,
    data,
    transformation: fitImageSize(size.width, size.height),
    altText: { description: alt || '图片' },
  })];
}

function formulaRuns(el, ctx) {
  const index = Number(el.getAttribute('data-ink-formula'));
  const raster = ctx.rasterMap.get(index);
  if (raster) {
    return [new ImageRun({
      type: 'png',
      data: raster.png,
      transformation: fitImageSize(raster.width, raster.height),
      altText: { description: '公式' },
    })];
  }
  const tex = texOfFormula(el) || el.textContent.trim();
  ctx.warnings.push(`公式未能转成图片，已降级为纯文本：${tex.length > 30 ? `${tex.slice(0, 30)}…` : tex}`);
  return [new TextRun({ text: tex, font: MONO_FONT })];
}

function inlineElement(el, ctx, style) {
  switch (el.tagName) {
    case 'A': return linkRuns(el, ctx);
    case 'IMG': return imageRuns(el, ctx);
    case 'BR': return [new TextRun({ break: 1 })];
    case 'STRONG':
    case 'B': return inlineRuns(el, ctx, { ...style, bold: true });
    case 'EM':
    case 'I': return inlineRuns(el, ctx, { ...style, italics: true });
    case 'DEL':
    case 'S':
    case 'STRIKE': return inlineRuns(el, ctx, { ...style, strike: true });
    case 'CODE': return inlineRuns(el, ctx, { ...style, mono: true });
    case 'MARK': return inlineRuns(el, ctx, { ...style, shading: 'E6E8BA' });
    case 'KBD': return inlineRuns(el, ctx, { ...style, mono: true });
    case 'SUP': return inlineRuns(el, ctx, { ...style, superScript: true });
    case 'SUB': return inlineRuns(el, ctx, { ...style, subScript: true });
    case 'SPAN':
      if (el.classList.contains('katex')) return formulaRuns(el, ctx);
      if (el.classList.contains('math-error')) return [makeTextRun(el.textContent, style)];
      if (el.classList.contains('ink-export-missing')) {
        const text = el.textContent.trim();
        ctx.warnings.push(`图片未能嵌入，已转为文字说明：${text}`);
        return [noteRun(text)];
      }
      return inlineRuns(el, ctx, style);
    default: return inlineRuns(el, ctx, style);
  }
}

function headingParagraph(el, level, ctx) {
  return new Paragraph({ heading: HeadingLevel[`HEADING_${level}`], children: inlineRuns(el, ctx) });
}

function codeBlockParagraph(el, ctx) {
  const code = el.querySelector('code');
  const text = (code ? code.textContent : el.textContent).replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const lines = text.split('\n');
  const children = [];
  lines.forEach((line, i) => {
    if (i > 0) children.push(new TextRun({ break: 1 }));
    children.push(new TextRun({ text: line, font: MONO_FONT, size: 22 }));
  });
  return [new Paragraph({ spacing: { line: 276 }, children })];
}

function convertListItem(li, level, ordered, counters, ctx) {
  const out = [];
  const box = li.querySelector('input[type=checkbox]') || li.querySelector('.task-box');
  let prefix = '';
  if (box) {
    const checked = box.tagName === 'INPUT'
      ? box.hasAttribute('checked')
      : box.getAttribute('aria-checked') === 'true';
    prefix = checked ? '☑ ' : '☐ ';
    // 勾选框是交互控件，Word 文档里只能保留符号外观，必须如实告知用户。
    ctx.warnings.push('任务列表的勾选框在 Word 中以文字符号表示，无法保留可交互勾选状态');
  }
  const marker = ordered ? `${(counters[level] = (counters[level] || 0) + 1)}. ` : '• ';
  const runs = [];
  for (const child of li.childNodes) {
    if (child.nodeType === 3) {
      if (child.text) runs.push(makeTextRun(child.text, {}));
      continue;
    }
    if (child.nodeType !== 1) continue;
    if (child.tagName === 'UL' || child.tagName === 'OL') continue;
    runs.push(...inlineElement(child, ctx, {}));
  }
  out.push(new Paragraph({ indent: { left: level * 360 + 180 }, children: [makeTextRun(prefix + marker, {}), ...runs] }));
  for (const child of li.childNodes) {
    if (child.nodeType === 1 && (child.tagName === 'UL' || child.tagName === 'OL')) {
      out.push(...convertList(child, level + 1, counters, ctx));
    }
  }
  return out;
}

function convertList(listEl, level, counters, ctx) {
  const out = [];
  const ordered = listEl.tagName === 'OL';
  if (ordered) counters.push(0);
  for (const child of listEl.childNodes) {
    if (child.nodeType !== 1 || child.tagName !== 'LI') continue;
    out.push(...convertListItem(child, level, ordered, counters, ctx));
  }
  if (ordered) counters.pop();
  return out;
}

function convertTable(table, ctx) {
  const rows = [];
  for (const tr of table.querySelectorAll('tr')) {
    const cells = [];
    for (const cell of tr.querySelectorAll('th,td')) {
      const align = cell.getAttribute('align');
      const alignment = align === 'center' ? AlignmentType.CENTER : align === 'right' ? AlignmentType.RIGHT : undefined;
      const paras = [];
      for (const node of cell.childNodes) {
        if (node.nodeType === 3) {
          if (node.text.trim()) paras.push(new Paragraph({ alignment, children: [makeTextRun(node.text, {})] }));
          continue;
        }
        if (node.nodeType !== 1) continue;
        paras.push(...convertBlock(node, ctx, { align }));
      }
      if (!paras.length) paras.push(new Paragraph({ children: [] }));
      cells.push(new TableCell({
        children: paras,
        shading: cell.tagName === 'TH' ? { type: ShadingType.CLEAR, fill: 'EDF1E9' } : undefined,
      }));
    }
    if (cells.length) rows.push(new TableRow({ children: cells }));
  }
  return new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } });
}

function convertDetails(el, ctx) {
  const out = [];
  const summary = el.querySelector('summary');
  if (summary) {
    out.push(new Paragraph({ children: [new TextRun({ text: '▸ ', bold: true }), ...inlineRuns(summary, ctx)] }));
  }
  for (const child of el.childNodes) {
    if (child.nodeType !== 1 || child.tagName === 'SUMMARY') continue;
    out.push(...convertBlock(child, ctx, {}));
  }
  return out;
}

function convertBlock(el, ctx, opts = {}) {
  switch (el.tagName) {
    case 'H1': return [headingParagraph(el, 1, ctx)];
    case 'H2': return [headingParagraph(el, 2, ctx)];
    case 'H3': return [headingParagraph(el, 3, ctx)];
    case 'H4': return [headingParagraph(el, 4, ctx)];
    case 'H5': return [headingParagraph(el, 5, ctx)];
    case 'H6': return [headingParagraph(el, 6, ctx)];
    case 'P': return [new Paragraph({ alignment: opts.align, indent: opts.indent, children: inlineRuns(el, ctx) })];
    case 'HR': return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'ADB99F' } }, children: [] })];
    case 'BLOCKQUOTE': return convertBlockquote(el, ctx);
    case 'UL':
    case 'OL': return convertList(el, 0, [], ctx);
    case 'PRE': return codeBlockParagraph(el, ctx);
    case 'TABLE': return [convertTable(el, ctx)];
    case 'DETAILS': return convertDetails(el, ctx);
    case 'SPAN':
      if (el.classList.contains('katex')) {
        return [new Paragraph({ alignment: AlignmentType.CENTER, children: formulaRuns(el, ctx) })];
      }
      if (el.classList.contains('ink-export-missing')) {
        const text = el.textContent.trim();
        ctx.warnings.push(`图片未能嵌入，已转为文字说明：${text}`);
        return [new Paragraph({ children: [noteRun(text)] })];
      }
      if (el.classList.contains('math-error')) {
        return [new Paragraph({ children: [makeTextRun(el.textContent, {})] })];
      }
      return convertChildren(el, ctx);
    default: return convertChildren(el, ctx);
  }
}

function convertBlockquote(el, ctx) {
  const out = [];
  for (const child of el.childNodes) {
    if (child.nodeType === 3) {
      if (child.text.trim()) out.push(new Paragraph({ indent: { left: 360 }, children: [makeTextRun(child.text, {})] }));
      continue;
    }
    if (child.nodeType !== 1) continue;
    out.push(...convertBlock(child, ctx, { indent: 360 }));
  }
  return out;
}

function convertChildren(el, ctx) {
  const out = [];
  for (const child of el.childNodes) {
    if (child.nodeType === 3) {
      if (child.text.trim()) out.push(new Paragraph({ children: [makeTextRun(child.text, {})] }));
      continue;
    }
    if (child.nodeType !== 1) continue;
    out.push(...convertBlock(child, ctx, {}));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

async function htmlToDocxBuffer(html, options = {}) {
  validateInput(html);
  const warnings = [];
  const root = parse(html);

  const items = collectFormulas(root);
  const htmlWithMarkers = markFormulas(root, items);
  const rasterMap = await resolveRasterMap(items, htmlWithMarkers, options, warnings);

  const ctx = { warnings, rasterMap };
  const host = root.querySelector('body') || root;
  const children = [];
  for (const node of host.childNodes) {
    if (node.nodeType === 3) {
      if (node.text.trim()) children.push(new Paragraph({ children: [makeTextRun(node.text, {})] }));
      continue;
    }
    if (node.nodeType !== 1) continue;
    children.push(...convertBlock(node, ctx, {}));
  }

  const docOptions = { sections: [{ children }] };
  // title 只进文档核心属性，不额外插入标题段落。
  if (typeof options.title === 'string' && options.title.trim()) docOptions.title = options.title;
  const doc = new Document(docOptions);
  const buffer = await Packer.toBuffer(doc);
  if (buffer.length > MAX_OUTPUT_BYTES) throw new Error('导出的 Word 文件超过 10 MB 限制');
  return { buffer, warnings: summarizeWarnings(warnings) };
}

module.exports = {
  DOCX_MAX_HTML_BYTES,
  MAX_FORMULA_IMAGES,
  PAGE_CONTENT_WIDTH_PX,
  PAGE_CONTENT_HEIGHT_PX,
  fitImageSize,
  summarizeWarnings,
  htmlToDocxBuffer,
};
