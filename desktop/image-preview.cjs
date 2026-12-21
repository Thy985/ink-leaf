'use strict';

// 内置图片查看器的纯逻辑：文件校验、同目录图片列表、预览协议的白名单解析、URL 信任判断。
// 窗口创建、协议注册与 IPC 在 main.cjs 里做（需要 electron），这里保持可被 Node 单测直接加载。
// 与 PDF 预览同一套纪律：渲染层给不出路径，图片字节只走 IPC，协议只服务固定白名单。

const path = require('node:path');
const fsp = require('node:fs/promises');
const files = require('./files.cjs');

// 只读查看不受文档管线 5 MB 图片上限约束（那是写进文档的图片），但仍必须有硬上限。
const IMAGE_MAX_BYTES = 50 * 1024 * 1024;
// 同目录翻页的列表上限：超大目录只取前 500 张，避免把几十万条目读进内存。
const MAX_SIBLINGS = 500;
const SCHEME = 'inkstone-image';
const HOST = 'viewer';
const VIEWER_URL = `${SCHEME}://${HOST}/image-viewer.html`;
// 预览页只提供这四个自有文件：页面外壳、桥接接线、共享查看器内核与样式。
// 用户图片永不经过这个协议。
const PAGE_FILES = new Set(['image-viewer.html', 'image-viewer-page.js', 'image-viewer.js', 'image-viewer.css']);
const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
});

function contentType(file) {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

// 预览窗口的 URL 信任判断：只认本协议 + 固定 host，且不允许 userinfo 与显式端口。
// （new URL 会把 inkstone-image://evil@viewer/ 的 host 解析成 viewer，必须单独拦掉用户名。）
function isViewerUrl(url) {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === `${SCHEME}:`
      && parsed.hostname === HOST
      && parsed.username === ''
      && parsed.password === ''
      && parsed.port === '';
  } catch {
    return false;
  }
}

// 协议只服务固定白名单，词法解析后必须仍落在 web 根目录内（防 .. 与 %2e%2e 越界）。
function resolveViewerAsset(webRoot, pathname) {
  let relative;
  try { relative = decodeURIComponent(String(pathname || '')); } catch { return null; }
  relative = relative.replace(/^\/+/, '');
  if (!relative || relative.includes('\0')) return null;
  // URL 路径只允许正斜杠；反斜杠在 Windows 上会被 path 当成分隔符（%5C 解码后同样），
  // 在 POSIX 上却是合法文件名字符——直接拒绝，避免跨平台词法口径不一致与绕过尝试。
  if (relative.includes('\\')) return null;
  if (!PAGE_FILES.has(relative)) return null;
  return path.join(webRoot, relative);
}

// 词法包含挡不住符号链接（web 目录内的链接可指向外部）。协议处理器在 readFile 前
// 用 realpath 再落地一次：文件真实路径与 web 根的真实路径都解析后做包含判断。
// 根目录或文件不存在（realpath 抛错）一律按 404 处理。io 可注入以便单测造链接夹具。
async function resolveExistingViewerAsset(webRoot, pathname, io = fsp) {
  const target = resolveViewerAsset(webRoot, pathname);
  if (!target) return null;
  let realRoot;
  let realTarget;
  try {
    realRoot = await io.realpath(webRoot);
    realTarget = await io.realpath(target);
  } catch {
    return null;
  }
  const contained = path.relative(realRoot, realTarget);
  if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) return null;
  return realTarget;
}

// 图片一律按不可信输入处理：绝对路径、扩展名白名单、常规文件、体积上限、文件头（魔数）五道校验。
// options.baseDir 只在「同目录翻页」时传入：目标必须仍落在用户最初选定的目录内，
// 词法与 realpath 双重包含——目录里的软链接不能把查看器带出这个目录。
// 首次打开（对话框选中的那张）不带 baseDir：那是用户显式选定的文件。
async function readImageDocument(filePath, io = fsp, options = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new Error('只允许打开本地绝对路径');
  const extension = path.extname(filePath).toLowerCase();
  if (!files.IMAGE_EXTENSIONS.has(extension)) throw new Error('仅支持 png / jpg / jpeg / gif / webp / bmp / avif 图片');
  const stat = await io.stat(filePath);
  if (!stat.isFile()) throw new Error('所选路径不是文件');
  const maxBytes = Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : IMAGE_MAX_BYTES;
  const limitLabel = `${Math.round(maxBytes / (1024 * 1024))} MB`;
  if (!stat.size) throw new Error('文件为空，不是有效的图片');
  if (stat.size > maxBytes) throw new Error(`图片超过 ${limitLabel} 限制`);
  if (options.baseDir) {
    let realBase;
    let realTarget;
    try {
      [realBase, realTarget] = await Promise.all([io.realpath(options.baseDir), io.realpath(filePath)]);
    } catch (error) {
      throw new Error('找不到图片文件');
    }
    const contained = path.relative(realBase, realTarget);
    if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) {
      throw new Error('图片必须位于所选目录内');
    }
  }
  const buffer = await io.readFile(filePath);
  if (!buffer.length) throw new Error('文件为空，不是有效的图片');
  if (buffer.length > maxBytes) throw new Error(`图片超过 ${limitLabel} 限制`);
  const mime = files.sniffImageType(extension, buffer);
  if (!mime) throw new Error('图片内容与扩展名不符');
  return { filename: path.basename(filePath), filepath: filePath, mime, buffer };
}

// 同目录图片列表：只要常规文件（目录、软链接、设备文件一律不进列表），
// 扩展名走与读取同一份白名单，排序用自然序（img2 排在 img10 前面）。
async function listSiblingImages(dirPath, io = fsp) {
  if (typeof dirPath !== 'string' || !path.isAbsolute(dirPath)) throw new Error('只允许打开本地绝对路径');
  const entries = await io.readdir(dirPath, { withFileTypes: true });
  const names = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!files.IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    names.push(entry.name);
  }
  names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  return { names: names.slice(0, MAX_SIBLINGS), truncated: names.length > MAX_SIBLINGS };
}

// 渲染层只能传「列表里的第几张」，不能传路径。形状校验在 preload 与主进程各一份
// （preload 在沙箱里 require 不到本地模块），越界复核由主进程按当前列表长度再做一次。
function validIndex(value) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_SIBLINGS) throw new Error('无效的图片序号');
  return value;
}

module.exports = { IMAGE_MAX_BYTES, MAX_SIBLINGS, SCHEME, HOST, VIEWER_URL, PAGE_FILES, contentType, isViewerUrl, resolveViewerAsset, resolveExistingViewerAsset, readImageDocument, listSiblingImages, validIndex };
