'use strict';

// 内置图片查看器的纯逻辑：文件校验、同目录列表、协议白名单与 URL 信任判断。
// 窗口、协议注册与 IPC 在 main.cjs（需要 electron），这里只测可被 Node 直接加载的部分。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const imagePreview = require('../desktop/image-preview.cjs');

// 16 字节的 PNG 头：魔数校验只看前 4 字节，但 sniffImageType 要求长度 ≥ 12。
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)]);

async function temp(t, prefix = 'inkstone-image-preview-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('查看器协议: 只服务四个自有文件，其余路径一律拒绝', () => {
  const webRoot = path.resolve(__dirname, '../web');
  const resolve = (pathname) => imagePreview.resolveViewerAsset(webRoot, pathname);
  for (const name of ['image-viewer.html', 'image-viewer-page.js', 'image-viewer.js', 'image-viewer.css']) {
    assert.equal(resolve(`/${name}`), path.join(webRoot, name));
  }
  for (const rejected of [
    // 主应用与 PDF 预览的资源都不在这张白名单里。
    '/index.html', '/app.js', '/styles.css', '/pdf-viewer.html', '/pdf-viewer.js',
    '/vendor/renderer.js', '/vendor/katex.min.css',
    // 越界与编码变体。
    '/image-viewer.js/../app.js', '/%2e%2e/desktop/main.cjs', '/image-viewer.js%2f..%2fapp.js',
    '/image-viewer.js\\..\\app.js', '/..%5C..%5Cdesktop%5Cmain.cjs',
    '/', '', null, undefined, '/image-viewer.js\0', '/image-viewer.js/',
  ]) {
    assert.equal(resolve(rejected), null, `应拒绝：${rejected}`);
  }
  assert.equal(imagePreview.contentType('a/image-viewer.js'), 'text/javascript; charset=utf-8');
  assert.equal(imagePreview.contentType('a/image-viewer.css'), 'text/css; charset=utf-8');
  assert.equal(imagePreview.contentType('a/image-viewer.html'), 'text/html; charset=utf-8');
  assert.equal(imagePreview.contentType('a.png'), 'application/octet-stream');
});

test('查看器协议: 词法合法但经符号链接指向根外的资源，realpath 复核拒绝', async (t) => {
  const root = await temp(t, 'inkstone-image-realpath-');
  const webRoot = path.join(root, 'web');
  const outside = path.join(root, 'outside');
  await fs.mkdir(webRoot, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(webRoot, 'image-viewer.js'), '// ok');
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
  try {
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(webRoot, 'image-viewer.css'), 'file');
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) {
      t.skip('当前 Windows 环境不允许创建文件 symlink');
      return;
    }
    throw error;
  }
  assert.ok(await imagePreview.resolveExistingViewerAsset(webRoot, '/image-viewer.js'), '真实文件应放行');
  assert.equal(await imagePreview.resolveExistingViewerAsset(webRoot, '/image-viewer.css'), null, '链接跳出 web 根必须拒绝');
  assert.equal(await imagePreview.resolveExistingViewerAsset(webRoot, '/image-viewer.html'), null, '不存在的文件按 404');
  assert.equal(await imagePreview.resolveExistingViewerAsset(webRoot, '/app.js'), null, '词法白名单外不进入 realpath');
});

test('查看器 URL 信任: 只认本协议 + 固定 host，userinfo 与显式端口一律拒绝', () => {
  assert.equal(imagePreview.isViewerUrl('inkstone-image://viewer/image-viewer.html'), true);
  for (const url of [
    'inkstone-image://evil/image-viewer.html',
    'inkstone-image://viewer.evil/image-viewer.html',
    'inkstone-image://evil@viewer/image-viewer.html',
    'inkstone-image://viewer:1234/image-viewer.html',
    'inkstone-image:/viewer/image-viewer.html',
    'inkstone-pdf://viewer/image-viewer.html',
    'file:///C:/elsewhere/image-viewer.html',
    'https://evil.example/image-viewer.html',
    'not a url',
  ]) {
    assert.equal(imagePreview.isViewerUrl(url), false, `应拒绝：${url}`);
  }
});

test('读取图片: 绝对路径、扩展名、常规文件、体积与文件头五道校验', async () => {
  const io = (overrides = {}) => ({
    stat: async () => ({ isFile: () => true, size: PNG.length }),
    readFile: async () => PNG,
    ...overrides,
  });
  // 用当前平台的绝对路径：注入的 io 不触盘，但 path.isAbsolute 在 Linux 上不认 D:\。
  const absPng = path.resolve(path.join('图片', '样例.png'));
  const absTxt = path.resolve(path.join('图片', '样例.txt'));
  const doc = await imagePreview.readImageDocument(absPng, io());
  assert.equal(doc.filename, '样例.png');
  assert.equal(doc.mime, 'image/png');
  assert.equal(doc.buffer, PNG);

  await assert.rejects(() => imagePreview.readImageDocument('样例.png', io()), /只允许打开本地绝对路径/);
  await assert.rejects(() => imagePreview.readImageDocument(absTxt, io()), /仅支持 png/);
  await assert.rejects(() => imagePreview.readImageDocument(absPng, io({ stat: async () => ({ isFile: () => false, size: 1 }) })), /所选路径不是文件/);
  await assert.rejects(() => imagePreview.readImageDocument(absPng, io({ stat: async () => ({ isFile: () => true, size: 0 }) })), /文件为空/);
  await assert.rejects(() => imagePreview.readImageDocument(absPng, io({ stat: async () => ({ isFile: () => true, size: imagePreview.IMAGE_MAX_BYTES + 1 }) })), /超过 50 MB 限制/);
  // 改名文件：扩展名说 png，内容不是 png。
  await assert.rejects(() => imagePreview.readImageDocument(absPng, io({ readFile: async () => Buffer.from('MZ not an image at all') })), /图片内容与扩展名不符/);
  // 读回来的字节比 stat 大（文件在读的过程中被撑大）同样按超限拒绝。
  const grown = Buffer.concat([PNG, Buffer.alloc(imagePreview.IMAGE_MAX_BYTES)]);
  await assert.rejects(() => imagePreview.readImageDocument(absPng, io({ stat: async () => ({ isFile: () => true, size: PNG.length }), readFile: async () => grown })), /超过 50 MB 限制/);
});

test('读取图片: 同目录翻页带 baseDir 时，目标必须仍落在所选目录内', async (t) => {
  const dir = await temp(t);
  const outside = await temp(t, 'inkstone-image-outside-');
  await fs.writeFile(path.join(dir, 'a.png'), PNG);
  await fs.writeFile(path.join(outside, 'secret.png'), PNG);
  const realDir = await fs.realpath(dir);
  const realOutside = await fs.realpath(outside);

  const inside = await imagePreview.readImageDocument(path.join(realDir, 'a.png'), undefined, { baseDir: realDir });
  assert.equal(inside.filename, 'a.png');
  await assert.rejects(
    () => imagePreview.readImageDocument(path.join(realOutside, 'secret.png'), undefined, { baseDir: realDir }),
    /图片必须位于所选目录内/,
  );
  // 目录里的软链接不能把查看器带出去。
  const link = path.join(realDir, 'escape.png');
  try {
    await fs.symlink(path.join(realOutside, 'secret.png'), link, 'file');
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) {
      t.skip('当前 Windows 环境不允许创建文件 symlink');
      return;
    }
    throw error;
  }
  await assert.rejects(() => imagePreview.readImageDocument(link, undefined, { baseDir: realDir }), /图片必须位于所选目录内/);
});

test('同目录列表: 只要常规图片文件，自然序排序，超出上限如实标记截断', async (t) => {
  const dir = await temp(t);
  for (const name of ['img10.png', 'img2.png', 'IMG1.PNG', 'note.txt', 'photo.jpeg']) {
    await fs.writeFile(path.join(dir, name), PNG);
  }
  await fs.mkdir(path.join(dir, '子目录.png'));
  const realDir = await fs.realpath(dir);
  const listed = await imagePreview.listSiblingImages(realDir);
  // 大小写不敏感的自然序：img1 < img2 < img10；非图片与目录不进列表。
  assert.deepEqual(listed.names, ['IMG1.PNG', 'img2.png', 'img10.png', 'photo.jpeg']);
  assert.equal(listed.truncated, false);

  // 上限：造一个超过 MAX_SIBLINGS 的目录只为了验证截断口径，不逐个断言内容。
  const many = await temp(t, 'inkstone-image-many-');
  const total = imagePreview.MAX_SIBLINGS + 3;
  await Promise.all(Array.from({ length: total }, (_, i) => fs.writeFile(path.join(many, `p${String(i).padStart(4, '0')}.png`), PNG)));
  const truncated = await imagePreview.listSiblingImages(await fs.realpath(many));
  assert.equal(truncated.names.length, imagePreview.MAX_SIBLINGS);
  assert.equal(truncated.truncated, true);

  await assert.rejects(() => imagePreview.listSiblingImages('相对路径'), /只允许打开本地绝对路径/);
});

test('序号校验: 只接受 0..MAX_SIBLINGS 的整数', () => {
  for (const good of [0, 1, 42, imagePreview.MAX_SIBLINGS]) {
    assert.equal(imagePreview.validIndex(good), good);
  }
  for (const bad of [-1, 1.5, '1', null, undefined, NaN, Infinity, true, {}, [], imagePreview.MAX_SIBLINGS + 1]) {
    assert.throws(() => imagePreview.validIndex(bad), /无效的图片序号/, `应拒绝：${String(bad)}`);
  }
});

test('图片查看器不与 PDF 预览共用协议与信任判断', () => {
  assert.notEqual(imagePreview.SCHEME, 'inkstone-pdf');
  assert.equal(imagePreview.isViewerUrl('inkstone-pdf://viewer/pdf-viewer.html'), false);
  // 读取口径与文档管线共用同一份魔数表，不各写一份。
  const files = require('../desktop/files.cjs');
  assert.equal(files.sniffImageType('.png', PNG), 'image/png');
  assert.equal(files.sniffImageType('.jpg', JPEG), 'image/jpeg');
  assert.equal(files.sniffImageType('.png', JPEG), null);
});
