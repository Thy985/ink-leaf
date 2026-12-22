'use strict';

// 内置 Word (.docx) 编辑器的纯逻辑：文件校验、原子写、指纹冲突检测、
// 独立编辑协议的白名单解析与 URL 信任判断。
// 窗口创建、协议注册与 IPC 在 main.cjs 里做（需要 electron），这里可被 Node 单测直接加载。
// 与 PDF/图片查看器同一套纪律：渲染层给不出路径，文档字节只走 IPC，协议只服务构建产物白名单。

const path = require('node:path');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');

// 编辑中的 Word 文档可能需要携带图片等资源，体积上限高于 Markdown 的 10 MB，但必须是硬上限。
const MAX_BYTES = 50 * 1024 * 1024;
const SCHEME = 'inkstone-docx';
const HOST = 'editor';
const VIEWER_URL = `${SCHEME}://${HOST}/index.html`;
// 构建产物只应包含页面、JS、CSS、wasm 和字体；用户文档永不经过这个协议。
const ASSET_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.wasm', '.ttf', '.otf', '.woff', '.woff2', '.json', '.txt', '.png', '.svg']);
const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
});

function contentType(file) {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

// 编辑器窗口只认本协议 + 固定 host，不允许 userinfo 与显式端口。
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

// 协议只服务构建产物目录内的白名单扩展名；词法包含挡住 .. 与编码后的路径穿越。
function resolveViewerAsset(assetsRoot, pathname) {
  let relative;
  try { relative = decodeURIComponent(String(pathname || '')); } catch { return null; }
  relative = relative.replace(/^\/+/, '');
  if (!relative) relative = 'index.html';
  if (relative.includes('\0') || relative.includes('\\')) return null;
  const segments = relative.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  if (!ASSET_EXTENSIONS.has(path.extname(relative).toLowerCase())) return null;
  const target = path.resolve(assetsRoot, relative);
  const contained = path.relative(path.resolve(assetsRoot), target);
  if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) return null;
  return target;
}

// 词法包含挡不住符号链接：读取前把根目录和文件都 realpath，再做一次包含判断。
async function resolveExistingViewerAsset(assetsRoot, pathname, io = fsp) {
  const target = resolveViewerAsset(assetsRoot, pathname);
  if (!target) return null;
  let realRoot;
  let realTarget;
  try {
    [realRoot, realTarget] = await Promise.all([io.realpath(assetsRoot), io.realpath(target)]);
  } catch {
    return null;
  }
  const contained = path.relative(realRoot, realTarget);
  if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) return null;
  return realTarget;
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

// .docx 是 ZIP 容器：必须是常规本地文件头（PK\x03\x04）且不超过硬上限。
// 解压膨胀、XML 大小、条目数与关系数量由编辑器内核的 OOXML limits 二次把关。
function validateDocxBytes(value) {
  const data = toBuffer(value);
  if (!data || !data.length) throw new Error('无效的 Word 文档数据');
  if (data.length > MAX_BYTES) throw new Error('Word 文档超过 50 MB 限制');
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b || data[2] !== 0x03 || data[3] !== 0x04) {
    throw new Error('文件不是有效的 .docx 文档');
  }
  return data;
}

function assertDocxPath(filePath) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new Error('只允许打开本地绝对路径');
  if (path.extname(filePath).toLowerCase() !== '.docx') throw new Error('仅支持 .docx 文件');
}

function ensureDocxExtension(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('无效的保存路径');
  const ext = path.extname(filePath);
  if (!ext) return `${filePath}.docx`;
  if (ext.toLowerCase() !== '.docx') throw new Error('仅支持保存为 .docx 文件');
  return filePath;
}

function fingerprint(stat, data) {
  return { size: stat.size, mtimeMs: stat.mtimeMs, hash: crypto.createHash('sha256').update(data).digest('hex') };
}

function sameFingerprint(a, b) {
  return !!a && !!b && !a.oversized && !a.invalid && a.size === b.size && a.hash === b.hash;
}

// 读取用户选中的 .docx（绝对路径、扩展名、常规文件、非空、体积上限、ZIP 文件头）。
async function readDocxDocument(filePath, io = fsp) {
  assertDocxPath(filePath);
  const stat = await io.stat(filePath);
  if (!stat.isFile()) throw new Error('所选路径不是文件');
  if (!stat.size) throw new Error('文件为空，不是有效的 Word 文档');
  if (stat.size > MAX_BYTES) throw new Error('Word 文档超过 50 MB 限制');
  const buffer = await io.readFile(filePath);
  const data = validateDocxBytes(buffer);
  return { filename: path.basename(filePath), filepath: filePath, buffer: data, fingerprint: fingerprint(stat, data) };
}

async function currentFingerprint(filePath, io = fsp) {
  let stat;
  try { stat = await io.stat(filePath); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile()) return { size: stat.size, mtimeMs: stat.mtimeMs, hash: null, invalid: true };
  if (stat.size > MAX_BYTES) return { size: stat.size, mtimeMs: stat.mtimeMs, hash: null, oversized: true };
  const data = await io.readFile(filePath);
  return fingerprint(stat, data);
}

// 写盘走同目录临时文件 + rename，失败不覆盖原文件；返回新指纹用于后续冲突检测。
async function writeDocxAtomic(filePath, bytes, io = fsp) {
  const target = ensureDocxExtension(filePath);
  if (!path.isAbsolute(target)) throw new Error('只允许写入本地绝对路径');
  const data = validateDocxBytes(bytes);
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    await io.writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
    await io.rename(tmp, target);
  } catch (error) {
    try { await io.unlink(tmp); } catch {}
    throw new Error(`保存失败：${error.message}`);
  }
  const stat = await io.stat(target);
  return { filename: path.basename(target), filepath: target, fingerprint: fingerprint(stat, data) };
}

module.exports = {
  MAX_BYTES, SCHEME, HOST, VIEWER_URL, ASSET_EXTENSIONS,
  contentType, isViewerUrl, resolveViewerAsset, resolveExistingViewerAsset,
  validateDocxBytes, ensureDocxExtension, assertDocxPath, sameFingerprint,
  readDocxDocument, currentFingerprint, writeDocxAtomic,
};
