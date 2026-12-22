'use strict';

// 真实 Word 语料桌面端到端回归：把中文公文、简历、合同、复杂表格、图文混排、公式、
// 页眉页脚目录、修订批注样本逐个在真实编辑窗口打开 → 编辑一段 → 保存 → 回读，
// 确认正文、图片、页眉页脚、批注、修订、目录域、公式在编辑保存后仍然存在；
// 同时确认简体回退字体 Noto Sans SC 被加载、没有退回日文字形、没有外部网络请求。
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const mammoth = require('mammoth');
const JSZip = require('jszip');

const { FIXTURES, buildFixture } = require('./docx-corpus-fixtures.cjs');

const ROOT = path.resolve(__dirname, '..');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, message, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return value;
    await delay(100);
  }
  throw new Error(message);
}
function normalizeText(text) {
  return text.replace(/\s+/g, ' ').trim();
}

// 每份语料挑一段不在修订 / 批注范围内的普通正文，作为键入标记的落点。
const EDIT_ANCHORS = {
  '中文公文-通知': '为进一步规范年度档案管理',
  '个人简历': '聊城大学 · 计算机科学与技术',
  '技术服务合同': '乙方为甲方提供文档编辑器的定制开发',
  '复杂表格': '下表包含合并表头',
  '图文混排': '这段正文包含加粗',
  '数学公式': '直角三角形两直角边的平方和等于斜边的平方',
  '页眉页脚目录': '本年度完成编辑器内核重构',
  '修订与批注': '批注与修订内容之外的正文应保持不变',
};

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-corpus-e2e-'));
  const user = path.join(temp, 'userdata');
  const files = path.join(temp, 'files');
  await fs.mkdir(files);

  let app;
  const errors = [];
  const fontResources = [];
  const externalRequests = [];
  try {
    app = await electron.launch({
      args: ['--no-sandbox', ROOT, `--user-data-dir=${path.join(temp, 'chromium')}`],
      env: { ...process.env, INKSTONE_USER_DATA: user },
      timeout: 30000,
    });
    const main = await app.firstWindow();
    main.on('pageerror', (error) => errors.push(String(error)));
    await main.waitForFunction(() => Boolean(window.desktop && window.inkstone));
    await main.waitForTimeout(350);

    await app.evaluate(({ dialog, shell, session }) => {
      globalThis.__testDialogs = { open: [], save: [], message: [], messageLog: [], external: [] };
      dialog.showOpenDialog = async () => globalThis.__testDialogs.open.shift() || { canceled: true, filePaths: [] };
      dialog.showSaveDialog = async () => globalThis.__testDialogs.save.shift() || { canceled: true };
      dialog.showMessageBox = async (...args) => { globalThis.__testDialogs.messageLog.push(args); return { response: globalThis.__testDialogs.message.shift() ?? 2 }; };
      shell.openExternal = async (url) => { globalThis.__testDialogs.external.push(url); };
      // 字体在编辑器的 Worker 里加载，不出现在页面 performance 资源表里；用会话请求日志确认。
      globalThis.__requestLog = [];
      session.defaultSession.webRequest.onCompleted((details) => { globalThis.__requestLog.push(details.statusCode + ' ' + details.url); });
    });
    const queue = (kind, result) => app.evaluate((_, { kind, result }) => globalThis.__testDialogs[kind].push(result), { kind, result });
    const mainMenuClick = (label) => app.evaluate(({ Menu }, label) => {
      const item = Menu.getApplicationMenu().items.flatMap((entry) => entry.submenu?.items || []).find((entry) => entry.label === label);
      if (!item) throw new Error(`menu item not found: ${label}`);
      item.click();
    }, label);
    const findDocxPage = () => app.windows().find((candidate) => candidate.url().startsWith('inkstone-docx://editor/'));
    const waitDocxPage = () => waitFor(async () => findDocxPage(), 'Word 编辑窗口未出现', 20000);
    const closeDocxWindow = async () => {
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().startsWith('inkstone-docx://'));
        if (win) win.close();
      });
      await waitFor(() => !findDocxPage(), '语料编辑窗口关闭超时', 10000);
      await delay(300);
    };

    for (let index = 0; index < FIXTURES.length; index++) {
      const fixture = FIXTURES[index];
      const anchor = EDIT_ANCHORS[fixture.name];
      assert.ok(anchor, `缺少编辑落点：${fixture.name}`);
      const file = path.join(files, `${fixture.name}.docx`);
      await fs.writeFile(file, await buildFixture(fixture));
      const marker = `【语料${index + 1}】`;

      await queue('open', { canceled: false, filePaths: [file] });
      await mainMenuClick('编辑 Word (.docx)…');
      const page = await waitDocxPage();
      page.on('request', (request) => { if (/^https?:/i.test(request.url())) externalRequests.push(request.url()); });
      page.on('pageerror', (error) => errors.push(`${fixture.name}: ${error.message}`));
      await page.waitForSelector('[data-testid="editor-host"]', { timeout: 30000 });
      await page.waitForFunction((text) => document.body.innerText.includes(text), anchor, { timeout: 30000 });
      await page.waitForTimeout(700);

      const fontResponses = await app.evaluate(() => globalThis.__requestLog.filter((line) => /NotoSans(?:SC|CJKjp)-Regular-.*\.otf$/i.test(line)));
      for (const response of fontResponses) {
        assert.ok(response.startsWith('200 '), `字体请求未成功：${response}`);
        fontResources.push(response);
      }
      const fontNote = await page.locator('.docx-note').count();
      assert.equal(fontNote, 0, `${fixture.name}: 不应出现字体未加载告警`);

      // 编辑一段普通正文并保存
      await page.getByText(anchor, { exact: false }).first().click();
      await page.keyboard.press('End');
      await page.keyboard.type(marker);
      await page.waitForFunction(() => document.querySelector('.docx-dirty')?.textContent === '未保存', null, { timeout: 10000 });
      await page.locator('[data-testid="save"]').click();
      await page.waitForFunction(() => document.querySelector('.docx-toast')?.textContent?.includes('已保存'), null, { timeout: 30000 });
      await page.waitForFunction(() => !document.querySelector('.docx-dirty'), null, { timeout: 10000 });

      const saved = await fs.readFile(file);
      const savedText = normalizeText((await mammoth.extractRawText({ buffer: saved })).value);
      assert.ok(savedText.includes(marker), `${fixture.name}: 保存结果缺少编辑标记`);
      for (const text of fixture.expect.textIncludes) {
        assert.ok(savedText.includes(text), `${fixture.name}: 编辑保存后缺少文本「${text}」`);
      }
      const zip = await JSZip.loadAsync(saved);
      for (const part of fixture.expect.parts) {
        assert.ok(zip.files[part], `${fixture.name}: 编辑保存后缺少部件 ${part}`);
      }
      for (const { part, needle } of fixture.expect.xml || []) {
        const xml = await zip.files[part].async('string');
        assert.ok(xml.includes(needle), `${fixture.name}: 编辑保存后 ${part} 缺少结构标记 ${needle}`);
      }

      await closeDocxWindow();
      console.log(`PASS 语料「${fixture.name}」打开-编辑-保存-回读保留正文与结构`);
    }

    const sessionHttp = await app.evaluate(() => globalThis.__requestLog.filter((line) => /^(\d{3}) https?:\/\//i.test(line)));
    assert.deepEqual(sessionHttp, [], `会话不应出现外部 HTTP(S) 请求：${sessionHttp.join(', ')}`);
    assert.ok(fontResources.length > 0, '编辑窗口未加载简体回退字体 NotoSansSC-Regular');
    assert.ok(fontResources.every((line) => line.includes('NotoSansSC-Regular-')), `不应再加载日文字形 Noto Sans CJK JP：${fontResources.join(', ')}`);
    assert.deepEqual(externalRequests, [], `不应发起外部 HTTP(S) 请求：${externalRequests.join(', ')}`);
    assert.deepEqual(errors, [], `页面错误：${errors.join('\n')}`);
    assert.deepEqual(await app.evaluate(() => globalThis.__testDialogs.external), []);
    console.log(`ALL PASS: ${FIXTURES.length} real Word corpus documents edited and saved in the desktop editor`);
  } finally {
    if (app) await app.close().catch(() => {});
    await fs.rm(temp, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exit(1); });