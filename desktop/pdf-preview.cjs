'use strict';

// 内置 PDF 预览的纯逻辑：文件校验、自定义协议的白名单解析、URL 信任判断。
// 窗口创建与协议注册在 main.cjs 里做（需要 electron），这里保持可被 Node 单测直接加载。

const path = require('node:path');
const fsp = require('node:fs/promises');

// 预览是只读查看，不受文档管线的 10 MB 文本上限约束；但仍必须有硬上限，避免把内存吃穿。
const PDF_MAX_BYTES = 50 * 1024 * 1024;
const SCHEME = 'inkstone-pdf';
const HOST = 'viewer';
const VIEWER_URL = `${SCHEME}://${HOST}/pdf-viewer.html`;
// 预览页只提供这三个自有文件，其余全部来自 vendor/pdf/ 下的 pdf.js 静态资源。
const PAGE_FILES = new Set(['pdf-viewer.html', 'pdf-viewer.js', 'pdf-viewer.css']);
const VENDOR_PREFIX = 'vendor/pdf/';
const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.icc': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
});

function contentType(file) {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

// 预览窗口的 URL 信任判断：只认本协议 + 固定 host，且不允许 userinfo 与显式端口。
// （new URL 会把 inkstone-pdf://evil@viewer/ 的 host 解析成 viewer，必须单独拦掉用户名。）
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

// 协议只服务固定白名单，且词法解析后必须仍落在对应根目录内（防 .. 与 %2e%2e 越界）。
// 用户文档永不经过这个协议：PDF 字节只走 IPC。
function resolveViewerAsset(webRoot, pathname) {
  let relative;
  try { relative = decodeURIComponent(String(pathname || '')); } catch { return null; }
  relative = relative.replace(/^\/+/, '');
  if (!relative || relative.includes('\0')) return null;
  // URL 路径只允许正斜杠；反斜杠在 Windows 上会被 path 当成分隔符（%5C 解码后同样），
  // 在 POSIX 上却是合法文件名字符——直接拒绝，避免跨平台词法口径不一致与绕过尝试。
  if (relative.includes('\\')) return null;
  if (PAGE_FILES.has(relative)) return path.join(webRoot, relative);
  if (!relative.startsWith(VENDOR_PREFIX)) return null;
  const vendorRoot = path.join(webRoot, 'vendor', 'pdf');
  const target = path.resolve(vendorRoot, relative.slice(VENDOR_PREFIX.length));
  const contained = path.relative(vendorRoot, target);
  if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) return null;
  return target;
}

// 词法包含挡不住符号链接（vendor 目录内的链接可指向外部）。协议处理器在 readFile 前
// 用 realpath 再落地一次：文件真实路径与 vendor 根的真实路径都解析后做包含判断。
// 根目录或文件不存在（realpath 抛错）一律按 404 处理。io 可注入以便单测造链接夹具。
async function resolveExistingViewerAsset(webRoot, pathname, io = fsp) {
  const target = resolveViewerAsset(webRoot, pathname);
  if (!target) return null;
  let realRoot;
  let realTarget;
  try {
    const rootForCheck = PAGE_FILES.has(String(pathname || '').replace(/^\/+/, ''))
      ? webRoot
      : path.join(webRoot, 'vendor', 'pdf');
    realRoot = await io.realpath(rootForCheck);
    realTarget = await io.realpath(target);
  } catch {
    return null;
  }
  const contained = path.relative(realRoot, realTarget);
  if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) return null;
  return realTarget;
}

// PDF 一律按不可信输入处理：绝对路径、.pdf 扩展名、常规文件、体积上限、文件头四道校验。
async function readPdfDocument(filePath, io = fsp) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new Error('只允许打开本地绝对路径');
  if (path.extname(filePath).toLowerCase() !== '.pdf') throw new Error('仅支持预览 .pdf 文件');
  const stat = await io.stat(filePath);
  if (!stat.isFile()) throw new Error('所选路径不是文件');
  if (stat.size > PDF_MAX_BYTES) throw new Error('文件超过 50 MB 限制');
  if (!stat.size) throw new Error('文件为空，不是有效的 PDF');
  const buffer = await io.readFile(filePath);
  if (buffer.length > PDF_MAX_BYTES) throw new Error('文件超过 50 MB 限制');
  // PDF 规范允许文件头出现在前 1024 字节内。
  if (!buffer.subarray(0, 1024).toString('latin1').includes('%PDF-')) throw new Error('文件不是有效的 PDF');
  return { filename: path.basename(filePath), filepath: filePath, buffer };
}

module.exports = { PDF_MAX_BYTES, SCHEME, HOST, VIEWER_URL, PAGE_FILES, VENDOR_PREFIX, contentType, isViewerUrl, resolveViewerAsset, resolveExistingViewerAsset, readPdfDocument };
