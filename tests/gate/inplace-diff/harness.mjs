// 就地编辑 diff 断言装置的运行时骨架（WP-C，0.17 地基）。
//
// 判据来源：
//   - 1.0 规范 3.1 第二条：每次 WYSIWYG 就地编辑后，源码视图 diff 只包含预期行改动；
//     出现「幽灵重排」即判为缺陷。
//   - 设计 4.3：每个用例断言三件事——① 变更行落在预期集合内；② 集合外逐字节未变；
//     ③ 未被编辑的块结构摘要不变。
//
// 本文件只做装置：静态服务、Playwright 驱动封装、行级 diff、块摘要计算。不引入新依赖，
// 除 `playwright`（仓库既有 devDependency）与 node 内置模块外不引用第三方包。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { parseBlocks } from '../../../web/model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '..', '..', '..');
export const WEB_ROOT = path.join(REPO_ROOT, 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.md': 'text/markdown; charset=utf-8',
};

// ---------------------------------------------------------------------------
// 静态服务：服务仓库 `web/` 目录，不依赖外部 `npm run start:web` 是否在跑。
// ---------------------------------------------------------------------------
export function startStaticServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const file = path.join(WEB_ROOT, rel);
    if (!file.startsWith(WEB_ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}/` }));
  });
}

// ---------------------------------------------------------------------------
// 浏览器与页面
// ---------------------------------------------------------------------------
export async function launchBrowser() {
  // 与 tests/web/*.py 同口径：CHROMIUM_PATH 可覆盖本机 Chromium；否则用 playwright 自带缓存。
  return chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
}

export async function openPage(browser, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1040 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // 打开文件前若有未导出修改会弹 confirm；门禁一律接受，避免阻塞。
  page.on('dialog', (d) => d.accept());
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('body.ink-app-ready', { timeout: 30000 });
  await page.waitForTimeout(80);
  return { page, context, errors };
}

// 经原生文件输入通道喂入文档（真实加载管线，不绕过 open 流程）。
export async function loadDocument(page, raw, name = 'gate.md') {
  const target = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
  await page.setInputFiles('#file-input', {
    name,
    mimeType: 'text/markdown',
    buffer: Buffer.from(target, 'utf8'),
  });
  await waitMarkdown(page, target, 30000);
  return readMarkdown(page);
}

export async function waitMarkdown(page, expected, timeout = 30000) {
  const marker = expected.replace(/\n/g, '\u0001');
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const current = await page.evaluate(() => document.body.dataset.inkMd || '');
    if (current === marker) return;
    await page.waitForTimeout(50);
  }
  throw new Error(`源码未在 ${timeout}ms 内收敛到预期文本：\n${expected}`);
}

export function readMarkdown(page) {
  return page.evaluate(() => window.inkstone.getMarkdown());
}

// ---------------------------------------------------------------------------
// 块结构摘要（与一致性门禁逐字同口径）：
//   canonical = JSON.stringify(parseBlocks(text))   // parseBlocks 不传 previous
//   digest    = sha256(utf8(canonical)) 小写十六进制
// ---------------------------------------------------------------------------
export function parseBlocksOf(text) {
  return parseBlocks(String(text ?? ''));
}

export function docDigest(text) {
  return createHash('sha256').update(JSON.stringify(parseBlocksOf(text)), 'utf8').digest('hex');
}

export function blockDigest(block) {
  return createHash('sha256').update(JSON.stringify(block), 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// 行级 diff（LCS）。返回匹配上的行、被删除的旧行、新增的新行。
// 不引入 diff 库；文档样本很小，DP 完全够用。
// ---------------------------------------------------------------------------
export function lineDiff(before, after) {
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const matched = [];
  const removed = [];
  const added = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      matched.push({ oldIndex: i, newIndex: j, line: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      removed.push({ oldIndex: i, line: a[i] });
      i++;
    } else {
      added.push({ newIndex: j, line: b[j] });
      j++;
    }
  }
  while (i < n) { removed.push({ oldIndex: i, line: a[i] }); i++; }
  while (j < m) { added.push({ newIndex: j, line: b[j] }); j++; }
  return { matched, removed, added, oldLines: a, newLines: b };
}

/**
 * 就地编辑后断言。
 * @param {string} before 编辑前源码
 * @param {string} after  编辑后读回源码
 * @param {object} opts
 * @param {string} [opts.expectedAfter] 用例显式给出的预期全文；给出则逐字节比对。
 * @param {number[]} [opts.editedBlocks] 预期被编辑的块下标（parseBlocks 顺序）。
 * @returns {{ issues: string[], diff: object, before: string, after: string }}
 */
export function analyzeInplaceEdit(before, after, opts = {}) {
  const issues = [];
  const { expectedAfter = null, editedBlocks = [] } = opts;
  const diff = lineDiff(before, after);

  // ① 若用例给了预期全文，先逐字节比对；再把预期 diff 作为允许变更集合。
  if (expectedAfter != null) {
    if (after !== expectedAfter) {
      issues.push(`实际源码与预期全文不符。\n  预期：${JSON.stringify(expectedAfter)}\n  实际：${JSON.stringify(after)}`);
    }
    const expectedDiff = lineDiff(before, expectedAfter);
    const allowedAdded = new Set(expectedDiff.added.map((x) => x.line));
    const allowedRemoved = new Set(expectedDiff.removed.map((x) => x.line));
    for (const x of diff.added) {
      if (!allowedAdded.has(x.line)) issues.push(`集合外新增/变更行（新行 ${x.newIndex}）：${JSON.stringify(x.line)}`);
    }
    for (const x of diff.removed) {
      if (!allowedRemoved.has(x.line)) issues.push(`集合外删除行（旧行 ${x.oldIndex}）：${JSON.stringify(x.line)}`);
    }
  }

  // ③ 未被编辑的块：块结构摘要必须不变。
  const blocksBefore = parseBlocksOf(before);
  const blocksAfter = parseBlocksOf(after);
  const edited = new Set(editedBlocks);
  if (blocksBefore.length !== blocksAfter.length) {
    issues.push(`块数发生变化：${blocksBefore.length} → ${blocksAfter.length}（预期被编辑块 ${[...edited].join(', ')}）`);
  }
  blocksBefore.forEach((block, index) => {
    if (edited.has(index)) return;
    const next = blocksAfter[index];
    if (!next) {
      issues.push(`未编辑块 ${index}（${block.type}）丢失：${JSON.stringify(block.raw)}`);
      return;
    }
    if (blockDigest(block) !== blockDigest(next)) {
      issues.push(`未编辑块 ${index}（${block.type}）摘要变化：\n  前：${JSON.stringify(block.raw)}\n  后：${JSON.stringify(next.raw)}`);
    }
  });

  return { issues, diff, before, after, blocksBefore, blocksAfter };
}

// ---------------------------------------------------------------------------
// 交互封装（选择器与既有 tests/web/*.py 套件同口径）
// ---------------------------------------------------------------------------
export async function blur(page) {
  await page.locator('#status').click();
  await page.waitForTimeout(60);
}

export function cellLocator(page, row, col) {
  return page.locator('.table-wysiwyg tr').nth(row).locator('th,td').nth(col);
}

export async function clickCell(page, row, col) {
  await cellLocator(page, row, col).click();
  await page.waitForTimeout(60);
  const count = await page.locator('.cell-editor').count();
  if (count !== 1) throw new Error(`点击单元格后编辑宿主数量=${count}（应为 1）`);
}

export async function caretAtCellEnd(page) {
  await page.evaluate(() => {
    const el = document.querySelector('.cell-editor');
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
  });
  await page.waitForTimeout(40);
}

export async function caretAtCellStart(page) {
  await page.evaluate(() => {
    const el = document.querySelector('.cell-editor');
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(true);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
  });
  await page.waitForTimeout(40);
}

export async function tableCommand(page, command) {
  const btn = page.locator(`[data-table-command="${command}"]`);
  if (await btn.count() === 0) throw new Error(`未找到表格命令按钮：${command}`);
  await btn.click();
  await page.waitForTimeout(80);
}

// 点击普通块（段落/标题/列表项）并把光标放到块尾。
export async function focusBlockEnd(page, selector = '#editor .block-content') {
  await page.locator(selector).first().click();
  await page.waitForTimeout(40);
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }, selector);
  await page.waitForTimeout(40);
}

// 在 HTML 源码子模式里，把含 `needle` 的文本节点中 `needle` 那段选中，供后续键入替换。
export async function selectHtmlEditorText(page, needle) {
  await page.evaluate((text) => {
    const host = document.querySelector('.html-editor');
    if (!host) throw new Error('HTML 源码编辑器未打开');
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node = null;
    while ((node = walker.nextNode())) {
      const idx = node.data.indexOf(text);
      if (idx >= 0) {
        const r = document.createRange();
        r.setStart(node, idx);
        r.setEnd(node, idx + text.length);
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(r);
        return;
      }
    }
    throw new Error(`HTML 源码编辑器中未找到文本：${text}`);
  }, needle);
  await page.waitForTimeout(40);
}
