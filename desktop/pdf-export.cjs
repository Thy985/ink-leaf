'use strict';

// PDF 导出选项 → printToPDF 参数的映射，以及书签所需的标题提取。
// 纯函数、不 require electron、不联网，Node 单测可直接跑。
//
// 口径（与 web/app.js 的设置对话框、desktop/preload.cjs 的 validPdfExportOptions 一致）：
// 默认选项必须与本功能上线前的导出行为等价——A4 纵向、normal 页边距、无页眉页脚、无书签。
// 渲染层因此不再注入 @page 规则：纸张与边距只有这一处决定，避免两套口径互相覆盖。

const { parse } = require('node-html-parser');

// 英寸。printToPDF 的 pageSize 用英寸，宽高为纵向时的值。
const PAPER_SIZES = Object.freeze({
  A4: Object.freeze({ width: 8.27, height: 11.69 }),
  Letter: Object.freeze({ width: 8.5, height: 11 }),
  A3: Object.freeze({ width: 11.69, height: 16.54 }),
  B5: Object.freeze({ width: 6.93, height: 9.84 }),
});
// 毫米。normal 与本功能上线前的 @page{margin:18mm 16mm} 对齐。
const MARGIN_PRESETS = Object.freeze({
  narrow: Object.freeze({ top: 10, bottom: 10, left: 10, right: 10 }),
  normal: Object.freeze({ top: 18, bottom: 18, left: 16, right: 16 }),
  wide: Object.freeze({ top: 25, bottom: 25, left: 22, right: 22 }),
});
// Chromium 把页眉页脚画在上下边距里：窄边距下它们会压到正文，所以开启时自动放宽。
const HEADER_FOOTER_MIN_MM = 12;

const DEFAULT_PDF_OPTIONS = Object.freeze({
  paper: 'A4',
  orientation: 'portrait',
  margin: 'normal',
  header: false,
  pageNumbers: false,
  outline: false,
  avoidBreaks: true,
});
const ENUMS = Object.freeze({
  paper: new Set(Object.keys(PAPER_SIZES)),
  orientation: new Set(['portrait', 'landscape']),
  margin: new Set(Object.keys(MARGIN_PRESETS)),
});
const BOOLEAN_KEYS = Object.freeze(['header', 'pageNumbers', 'outline', 'avoidBreaks']);
const OPTION_KEYS = Object.freeze([...Object.keys(ENUMS), ...BOOLEAN_KEYS]);

// 未知键名会进错误文案再进 toast：键名来自渲染层，长度必须先收住。
function keyLabel(key) {
  return typeof key === 'string' && key.length <= 40 ? `：${key}` : '';
}

function normalizePdfOptions(raw) {
  if (raw === undefined || raw === null) return { ...DEFAULT_PDF_OPTIONS };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('无效的 PDF 导出选项');
  const options = { ...DEFAULT_PDF_OPTIONS };
  for (const key of Object.keys(raw)) {
    if (!OPTION_KEYS.includes(key)) throw new Error(`未知的 PDF 导出选项${keyLabel(key)}`);
    const value = raw[key];
    if (ENUMS[key]) {
      if (typeof value !== 'string' || !ENUMS[key].has(value)) throw new Error(`无效的 PDF 导出选项${keyLabel(key)}`);
      options[key] = value;
      continue;
    }
    if (typeof value !== 'boolean') throw new Error(`无效的 PDF 导出选项${keyLabel(key)}`);
    options[key] = value;
  }
  return options;
}

function mmToInches(mm) {
  return Math.round((mm / 25.4) * 1000) / 1000;
}

function resolveMargins(options) {
  const preset = MARGIN_PRESETS[options.margin];
  const needsRoom = options.header || options.pageNumbers;
  const vertical = (value) => (needsRoom ? Math.max(value, HEADER_FOOTER_MIN_MM) : value);
  return {
    top: mmToInches(vertical(preset.top)),
    bottom: mmToInches(vertical(preset.bottom)),
    left: mmToInches(preset.left),
    right: mmToInches(preset.right),
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

const HEADER_STYLE = 'font-size:9px;width:100%;text-align:center;color:#666;';

/**
 * @param {object} options 已通过 normalizePdfOptions 的选项
 * @param {{title?: string}} context 标题只在主进程侧生成，不接受渲染层传入的模板片段
 */
function buildPrintToPdfOptions(options, context = {}) {
  const size = PAPER_SIZES[options.paper];
  const landscape = options.orientation === 'landscape';
  const printOptions = {
    printBackground: true,
    // 纸张与边距由打印参数决定；渲染层的 @page 规则已移除，这里必须关掉 CSS 页面尺寸优先。
    preferCSSPageSize: false,
    pageSize: landscape ? { width: size.height, height: size.width } : { width: size.width, height: size.height },
    margins: resolveMargins(options),
  };
  if (options.header || options.pageNumbers) {
    const title = escapeHtml(String(context.title || '').slice(0, 120));
    printOptions.displayHeaderFooter = true;
    // 未启用的一侧给空模板：缺省模板会印出 Chromium 的日期 / URL，不该出现在用户文档里。
    printOptions.headerTemplate = options.header ? `<div style="${HEADER_STYLE}">${title}</div>` : '<div></div>';
    printOptions.footerTemplate = options.pageNumbers
      ? `<div style="${HEADER_STYLE}"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`
      : '<div></div>';
  }
  return printOptions;
}

// 书签需要「按文档顺序的标题」。只读导出 HTML 的结构，不重新解析 Markdown。
function extractHeadings(html) {
  if (typeof html !== 'string' || !html) return [];
  const root = parse(html);
  const headings = [];
  for (const node of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const text = node.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    headings.push({ level: Number(node.tagName.slice(1)), text: text.slice(0, 200) });
  }
  return headings;
}

module.exports = {
  PAPER_SIZES,
  MARGIN_PRESETS,
  HEADER_FOOTER_MIN_MM,
  DEFAULT_PDF_OPTIONS,
  OPTION_KEYS,
  normalizePdfOptions,
  resolveMargins,
  escapeHtml,
  buildPrintToPdfOptions,
  extractHeadings,
};
