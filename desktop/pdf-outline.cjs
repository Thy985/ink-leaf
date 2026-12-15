'use strict';

// PDF 书签（大纲）后处理。
// Chromium 的 printToPDF 虽暴露 generateDocumentOutline，但实测（Electron 44）不产出任何
// /Outlines，所以书签在这里补：先用 pdf.js 逐页提取文本，把标题按文档顺序匹配到页码，
// 再用 pdf-lib 写入大纲字典。两条链路都只做「读文本 + 追加字典」，不重排内容。
// 本模块不 require electron，可在 Node 单测里直接跑。

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PDFDocument, PDFName, PDFNumber, PDFNull, PDFHexString } = require('pdf-lib');

const PDFJS_ROOT = path.dirname(require.resolve('pdfjs-dist/package.json'));
const PDFJS_ENTRY = pathToFileURL(path.join(PDFJS_ROOT, 'legacy', 'build', 'pdf.mjs')).href;
// pdf.js 要求这两个目录以「正斜杠」结尾（Windows 的 path.sep 是反斜杠，直接拼会被判为非法 URL）。
const CMAP_DIR = `${path.join(PDFJS_ROOT, 'cmaps')}/`;
const FONT_DIR = `${path.join(PDFJS_ROOT, 'standard_fonts')}/`;

// 书签条数上限：超出的标题直接跳过并记 warning，避免极端文档把内存与保存时间拖垮。
const MAX_OUTLINE_ITEMS = 500;

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    // 首次加载失败（例如打包后 ESM 路径不可解析）不能把 rejected promise 缓存一辈子：
    // 清空后下一次导出仍可重试，否则本进程内书签功能永久不可用。
    pdfjsPromise = import(PDFJS_ENTRY).catch((error) => { pdfjsPromise = null; throw error; });
  }
  return pdfjsPromise;
}

// PDF 文本提取会把「一」抽成康熙部首「⼀」（U+2F00）这类兼容字符，行内又常被拆成多段，
// 所以两边都做 NFKC 归一并去掉全部空白，再做包含匹配。
function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, '');
}

// 逐页归一化文本。PDF 一律按不可信输入处理：关闭脚本求值与 XFA，不加载任何外部资源。
async function pageTexts(buffer) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    cMapUrl: CMAP_DIR,
    cMapPacked: true,
    standardFontDataUrl: FONT_DIR,
    isEvalSupported: false,
    enableXfa: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const pages = [];
    for (let index = 1; index <= doc.numPages; index += 1) {
      const page = await doc.getPage(index);
      try {
        const content = await page.getTextContent();
        pages.push(normalizeText(content.items.map((item) => item.str || '').join('')));
      } finally {
        // 长文档逐页释放页面级缓存，不必等整个文档 task.destroy()。
        page.cleanup();
      }
    }
    return pages;
  } finally {
    // 释放 worker 与字体缓存：导出是长驻主进程里的偶发动作，不能把解析器留在内存里。
    await task.destroy().catch(() => {});
  }
}

// 顺序匹配：标题必须出现在「上一个标题所在页或之后」，重复标题与页眉里的文档名
// 因此不会把后面的标题吸到前面去。找不到的标题跳过，不猜测位置。
//
// 已知精度限制（见 docs/windows.md「PDF 导出设置与内置预览」）：这里是纯文本子串匹配，
// 无法区分目录页 / 交叉引用 / 正文标题。目录条目若与标题同名且先出现，会先命中目录页；
// 极短标题（如「一」「摘要」）也可能命中正文里的提及。彻底解决需要在打印前给标题注入
// 锚点并从排版结果回读页码，属于更大的版式改造；当前策略保证页码单调、失败可降级，
// 但不保证每个书签都落在正文标题页。
function matchHeadings(headings, pages) {
  const matched = [];
  const skipped = [];
  let cursor = 0;
  for (const heading of headings) {
    const needle = normalizeText(heading.text);
    if (!needle) { skipped.push(heading); continue; }
    let found = -1;
    for (let page = cursor; page < pages.length; page += 1) {
      if (pages[page].includes(needle)) { found = page; break; }
    }
    if (found === -1) { skipped.push(heading); continue; }
    matched.push({ level: heading.level, text: heading.text, pageIndex: found });
    cursor = found;
  }
  return { matched, skipped };
}

// 层级折叠成树：level 更大的标题挂在最近的更小 level 之下。
function buildTree(items) {
  const root = { children: [] };
  const stack = [{ level: 0, node: root }];
  for (const item of items) {
    const node = { title: item.text, pageIndex: item.pageIndex, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].level >= item.level) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level: item.level, node });
  }
  return root.children;
}

function countDescendants(nodes) {
  return nodes.reduce((sum, node) => sum + 1 + countDescendants(node.children), 0);
}

// 写入大纲。大纲项用 /XYZ null null null 指向页顶，缩放与滚动交给阅读器自己保持。
function assignNodes(context, nodes, parentRef, pageRefs) {
  const refs = nodes.map(() => context.nextRef());
  let total = 0;
  nodes.forEach((node, index) => {
    const dict = {
      Title: PDFHexString.fromText(node.title),
      Parent: parentRef,
      Dest: context.obj([pageRefs[node.pageIndex], PDFName.of('XYZ'), PDFNull, PDFNull, PDFNull]),
    };
    if (index > 0) dict.Prev = refs[index - 1];
    if (index < nodes.length - 1) dict.Next = refs[index + 1];
    if (node.children.length) {
      const child = assignNodes(context, node.children, refs[index], pageRefs);
      dict.First = child.first;
      dict.Last = child.last;
      dict.Count = PDFNumber.of(child.total);
      total += child.total;
    }
    context.assign(refs[index], context.obj(dict));
    total += 1;
  });
  return { first: refs[0], last: refs[refs.length - 1], total };
}

/**
 * 给已打印出的 PDF 追加书签大纲。
 * @param {Buffer} buffer printToPDF 的产物
 * @param {Array<{level:number,text:string}>} headings 按文档顺序排列的标题
 * @returns {Promise<{buffer:Buffer, matched:number, skipped:number, warnings:string[]}>}
 */
async function addOutlineToPdf(buffer, headings) {
  const warnings = [];
  const fallback = { buffer, matched: 0, skipped: 0, warnings };
  if (!Buffer.isBuffer(buffer) || !buffer.length) return fallback;
  if (!Array.isArray(headings) || !headings.length) return fallback;
  const limited = headings.length > MAX_OUTLINE_ITEMS ? headings.slice(0, MAX_OUTLINE_ITEMS) : headings;
  if (limited.length < headings.length) warnings.push(`书签仅写入前 ${MAX_OUTLINE_ITEMS} 个标题，其余已跳过`);
  let pages;
  try {
    pages = await pageTexts(buffer);
  } catch (error) {
    warnings.push(`书签未生成：无法解析导出内容（${error.message || '未知错误'}）`);
    return fallback;
  }
  const { matched, skipped } = matchHeadings(limited, pages);
  if (!matched.length) {
    warnings.push('书签未生成：未能在导出内容中定位任何标题');
    return fallback;
  }
  if (skipped.length) warnings.push(`${skipped.length} 个标题未能在页面中定位，未写入书签`);
  try {
    const doc = await PDFDocument.load(buffer, { updateMetadata: false });
    const pageRefs = doc.getPages().map((page) => page.ref);
    if (matched.some((item) => item.pageIndex >= pageRefs.length)) throw new Error('标题页码超出文档范围');
    const context = doc.context;
    const outlineRef = context.nextRef();
    const tree = buildTree(matched);
    const top = assignNodes(context, tree, outlineRef, pageRefs);
    context.assign(outlineRef, context.obj({
      Type: 'Outlines',
      First: top.first,
      Last: top.last,
      Count: PDFNumber.of(top.total),
    }));
    doc.catalog.set(PDFName.of('Outlines'), outlineRef);
    const saved = await doc.save();
    return { buffer: Buffer.from(saved), matched: matched.length, skipped: skipped.length, warnings };
  } catch (error) {
    warnings.push(`书签未生成：写入大纲失败（${error.message || '未知错误'}）`);
    return fallback;
  }
}

module.exports = { MAX_OUTLINE_ITEMS, normalizeText, matchHeadings, buildTree, addOutlineToPdf };
