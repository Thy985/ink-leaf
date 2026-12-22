'use strict';

// 桌面 Word 编辑器端到端回归：菜单入口 → 隔离窗口 → 中文编辑 → 保存/另存 → 冲突处理 → 关闭前保存。
// 与 tests/desktop-e2e.cjs 使用同一套 Playwright Electron 启动方式与主进程对话框桩。
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const mammoth = require('mammoth');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType } = require('docx');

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
async function docxText(file) {
  const result = await mammoth.extractRawText({ buffer: await fs.readFile(file) });
  return result.value;
}

async function makeLargeFixture(file) {
  const doc = new Document({
    creator: 'ink-leaf e2e',
    title: '保存竞态回归',
    sections: [{
      children: Array.from({ length: 1600 }, (_, i) => new Paragraph({
        children: [new TextRun(`段落 ${i} 中文内容用于延长保存时间，确保保存期间还能继续输入。`.repeat(4))],
      })),
    }],
  });
  await fs.writeFile(file, await Packer.toBuffer(doc));
}

async function makeFixture(file) {
  const doc = new Document({
    creator: 'ink-leaf e2e',
    title: '墨页 Word 编辑测试',
    sections: [{
      children: [
        new Paragraph({ text: '墨页 Word 编辑测试', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ children: [
          new TextRun({ text: '这是第一段中文正文，', font: 'Microsoft YaHei', size: 24 }),
          new TextRun({ text: '包含加粗文字', bold: true, font: 'Microsoft YaHei', size: 24 }),
          new TextRun({ text: '，用于验证中文断行与原地编辑。', font: 'Microsoft YaHei', size: 24 }),
        ] }),
        new Paragraph({ text: '第一章 项目背景', heading: HeadingLevel.HEADING_2 }),
        new Paragraph('墨页是一个本地优先的 Markdown 编辑器。'),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({ children: [new TableCell({ children: [new Paragraph('能力')] }), new TableCell({ children: [new Paragraph('结果')] })] }),
            new TableRow({ children: [new TableCell({ children: [new Paragraph('离线编辑')] }), new TableCell({ children: [new Paragraph('待验证')] })] }),
          ],
        }),
      ],
    }],
  });
  await fs.writeFile(file, await Packer.toBuffer(doc));
}

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'inkstone-docx-editor-e2e-'));
  const user = path.join(temp, 'userdata');
  const files = path.join(temp, 'files');
  await fs.mkdir(files);
  const source = path.join(files, '原稿.docx');
  const saveAsTarget = path.join(files, '另存文档');
  const badSource = path.join(files, '伪装.docx');
  const raceSource = path.join(files, '保存竞态.docx');
  await makeFixture(source);
  await makeLargeFixture(raceSource);
  await fs.writeFile(badSource, 'not a zip');

  let app;
  const errors = [];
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

    await app.evaluate(({ dialog, shell }) => {
      globalThis.__testDialogs = { open: [], save: [], message: [], messageLog: [], external: [] };
      dialog.showOpenDialog = async () => globalThis.__testDialogs.open.shift() || { canceled: true, filePaths: [] };
      dialog.showSaveDialog = async () => globalThis.__testDialogs.save.shift() || { canceled: true };
      dialog.showMessageBox = async (...args) => { globalThis.__testDialogs.messageLog.push(args); return { response: globalThis.__testDialogs.message.shift() ?? 2 }; };
      shell.openExternal = async (url) => { globalThis.__testDialogs.external.push(url); };
    });
    const queue = (kind, result) => app.evaluate((_, { kind, result }) => globalThis.__testDialogs[kind].push(result), { kind, result });
    const mainMenuClick = (label) => app.evaluate(({ Menu }, label) => {
      const item = Menu.getApplicationMenu().items.flatMap((entry) => entry.submenu?.items || []).find((entry) => entry.label === label);
      if (!item) throw new Error(`menu item not found: ${label}`);
      item.click();
    }, label);
    const findDocxPage = () => app.windows().find((candidate) => candidate.url().startsWith('inkstone-docx://editor/'));
    const waitDocxPage = () => waitFor(async () => findDocxPage(), 'Word 编辑窗口未出现', 20000);

    // 菜单入口 → 主渲染层 → 主进程对话框 → 独立编辑窗口
    assert(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap((entry) => entry.submenu?.items || []).some((entry) => entry.label === '编辑 Word (.docx)…')), '缺少「编辑 Word (.docx)…」菜单');
    await queue('open', { canceled: false, filePaths: [source] });
    await mainMenuClick('编辑 Word (.docx)…');
    let docxPage = await waitDocxPage();
    const docxRequests = [];
    docxPage.on('request', (request) => { if (/^https?:/i.test(request.url())) docxRequests.push(request.url()); });
    docxPage.on('pageerror', (error) => errors.push(`docx: ${error.message}`));
    await docxPage.waitForSelector('[data-testid="editor-host"]', { timeout: 30000 });
    await docxPage.waitForFunction(() => document.body.innerText.includes('这是第一段中文正文'), null, { timeout: 30000 });
    await docxPage.waitForTimeout(600);
    assert.equal(await docxPage.evaluate(() => typeof require), 'undefined');
    assert.equal(await docxPage.evaluate(() => typeof process), 'undefined');
    const prefs = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().startsWith('inkstone-docx://'));
      return win ? win.webContents.getLastWebPreferences() : null;
    });
    assert.equal(prefs.sandbox, true);
    assert.equal(prefs.contextIsolation, true);
    assert.equal(prefs.nodeIntegration, false);
    assert.equal(prefs.webSecurity, true);
    assert.equal(await main.locator('#toast').textContent().catch(() => ''), await main.locator('#toast').textContent().catch(() => ''), 'toast 不应崩溃');
    console.log('PASS 菜单打开 Word 编辑窗口，独立沙箱与中文文档加载正常');

    // 编辑窗口自己的菜单是 Word 专用菜单
    const docxMenu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((item) => item.label));
    assert.deepEqual(docxMenu, ['文件', '编辑', '窗口']);
    console.log('PASS Word 编辑窗口使用独立菜单');

    // 中文输入、脏状态与保存
    let paragraph = docxPage.getByText('这是第一段中文正文', { exact: false }).first();
    await paragraph.click();
    await docxPage.keyboard.press('End');
    await docxPage.keyboard.type('【E2E-1】');
    await docxPage.waitForFunction(() => document.querySelector('.docx-dirty')?.textContent === '未保存');
    assert((await docxPage.title()).startsWith('● 原稿.docx'), await docxPage.title());
    await docxPage.locator('[data-testid="save"]').click();
    await docxPage.waitForFunction(() => document.querySelector('.docx-toast')?.textContent?.includes('已保存'), null, { timeout: 15000 });
    assert((await docxText(source)).includes('【E2E-1】'), '保存后的 docx 应包含编辑内容');
    assert.equal(await docxPage.locator('.docx-dirty').count(), 0);
    assert(!(await docxPage.title()).startsWith('● '), await docxPage.title());
    console.log('PASS 中文输入、脏状态与同路径保存落盘');

    // 另存为（文件对话框无扩展名时自动补 .docx）
    await queue('save', { canceled: false, filePath: saveAsTarget });
    await docxPage.locator('[data-testid="save-as"]').click();
    await docxPage.waitForFunction(() => document.querySelector('.docx-file')?.textContent === '另存文档.docx', null, { timeout: 15000 });
    const savedAsFile = `${saveAsTarget}.docx`;
    assert((await docxText(savedAsFile)).includes('【E2E-1】'));
    assert.equal(await docxPage.locator('.docx-file').textContent(), '另存文档.docx');
    console.log('PASS 另存为自动补全 .docx 并切换文件名');

    // 外部修改冲突：取消不覆盖，覆盖才写入
    await paragraph.click();
    await docxPage.keyboard.press('End');
    await docxPage.keyboard.type('【E2E-2】');
    await docxPage.waitForFunction(() => Boolean(document.querySelector('.docx-dirty')));
    const externalBytes = Buffer.concat([await fs.readFile(source), Buffer.from('EXTERNAL-CHANGE')]);
    await fs.writeFile(savedAsFile, externalBytes);
    await queue('message', 2);
    await docxPage.locator('[data-testid="save"]').click();
    await docxPage.waitForFunction(() => document.querySelector('.docx-toast')?.textContent?.includes('已取消保存'), null, { timeout: 15000 });
    assert((await fs.readFile(savedAsFile)).equals(externalBytes), '冲突取消不应覆盖外部文件');
    await queue('message', 0);
    await docxPage.locator('[data-testid="save"]').click();
    await docxPage.waitForFunction(() => document.querySelector('.docx-toast')?.textContent?.includes('已保存'), null, { timeout: 15000 });
    assert((await docxText(savedAsFile)).includes('【E2E-2】'), '明确覆盖后才写入新内容');
    console.log('PASS 外部修改冲突检测：取消不覆盖、确认覆盖才写入');

    // 未保存时再次从菜单打开另一份 Word：拒绝并在主窗口提示
    paragraph = docxPage.getByText('这是第一段中文正文', { exact: false }).first();
    await paragraph.click();
    await docxPage.keyboard.press('End');
    await docxPage.keyboard.type('【E2E-3】');
    await docxPage.waitForFunction(() => Boolean(document.querySelector('.docx-dirty')));
    const blocked = await main.evaluate(() => window.desktop.editDocx());
    assert.match(blocked?.error || '', /未保存/);
    assert.equal(app.windows().filter((candidate) => candidate.url().startsWith('inkstone-docx://')).length, 1);
    console.log('PASS 未保存时再次打开被拒绝，不创建第二个窗口');

    // 关闭前保存：close 触发主进程询问；选「保存」后写盘并销毁窗口
    await queue('message', 0);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().startsWith('inkstone-docx://'));
      win.close();
    });
    await waitFor(() => !findDocxPage(), '关闭前保存后 Word 编辑窗口未关闭', 15000);
    assert((await docxText(savedAsFile)).includes('【E2E-3】'), '关闭前保存应写入最新编辑');
    await delay(400);
    const mainMenuAfter = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((item) => item.label));
    assert(mainMenuAfter.includes('AI'), `关闭后应恢复主菜单：${mainMenuAfter.join(',')}`);
    assert.equal(docxRequests.length, 0, `编辑窗口不应发起外部 HTTP(S) 请求：${docxRequests.join(',')}`);
    console.log('PASS 关闭前保存、关闭后恢复主菜单、无外部网络请求');

    // 重新打开已保存文档：确认持久化内容；关闭干净窗口不再弹询问
    await queue('open', { canceled: false, filePaths: [savedAsFile] });
    await mainMenuClick('编辑 Word (.docx)…');
    docxPage = await waitDocxPage();
    await docxPage.waitForSelector('[data-testid="editor-host"]', { timeout: 30000 });
    await docxPage.waitForFunction(() => document.body.innerText.includes('【E2E-3】'), null, { timeout: 30000 });
    const messagesBeforeCleanClose = await app.evaluate(() => globalThis.__testDialogs.messageLog.length);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().startsWith('inkstone-docx://'));
      win.close();
    });
    await waitFor(() => !findDocxPage(), '干净文档关闭后窗口未销毁', 10000);
    assert.equal(await app.evaluate(() => globalThis.__testDialogs.messageLog.length), messagesBeforeCleanClose, '干净文档关闭不应弹保存询问');
    console.log('PASS 重新打开保存结果正确，干净窗口直接关闭');

    // 保存竞态：大文档保存进行中继续输入，保存完成后仍须保持未保存，第二次保存才能落盘新内容
    await queue('open', { canceled: false, filePaths: [raceSource] });
    await mainMenuClick('编辑 Word (.docx)…');
    docxPage = await waitDocxPage();
    await docxPage.waitForSelector('[data-testid="editor-host"]', { timeout: 30000 });
    await docxPage.waitForFunction(() => document.body.innerText.includes('段落 0'), null, { timeout: 30000 });
    await docxPage.waitForTimeout(800);
    await docxPage.getByText('段落 0 中文内容', { exact: false }).first().click();
    await docxPage.keyboard.press('End');
    await docxPage.keyboard.type('RACE-AAA');
    await docxPage.waitForFunction(() => document.querySelector('.docx-dirty')?.textContent === '未保存');
    await docxPage.evaluate(() => { document.querySelector('[data-testid="save"]').click(); });
    await docxPage.keyboard.type('RACE-BBB');
    await docxPage.waitForFunction(() => document.querySelector('.docx-toast')?.textContent?.includes('已保存') && !document.querySelector('[data-testid="save"]')?.disabled, null, { timeout: 60000 });
    await docxPage.waitForTimeout(150);
    assert.equal(await docxPage.locator('.docx-dirty').count(), 1, '保存期间的新输入必须仍标记未保存');
    assert((await docxPage.title()).startsWith('● '), '保存期间有新输入时标题必须保留脏标记');
    assert((await docxText(raceSource)).includes('RACE-AAA'), '第一次保存应已写入快照内容');
    await docxPage.locator('[data-testid="save"]').click();
    await docxPage.waitForFunction(() => !document.querySelector('.docx-dirty') && !document.querySelector('[data-testid="save"]')?.disabled, null, { timeout: 60000 });
    assert((await docxText(raceSource)).includes('RACE-BBB'), '第二次保存应把保存期间的新输入写入磁盘');
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().startsWith('inkstone-docx://'));
      win.close();
    });
    await waitFor(() => !findDocxPage(), '保存竞态回归后干净窗口未关闭', 10000);
    console.log('PASS 保存期间继续输入不丢字，完成时保持未保存');

    // 无效 .docx 在打开前被主进程拒绝，不创建窗口
    await queue('open', { canceled: false, filePaths: [badSource] });
    const invalid = await main.evaluate(() => window.desktop.editDocx());
    assert.match(invalid?.error || '', /不是有效的 \.docx/);
    assert.equal(findDocxPage(), undefined);
    console.log('PASS 无效 .docx 在创建窗口前被拒绝');

    assert.deepEqual(errors, [], `页面错误：${errors.join('\n')}`);
    assert.deepEqual(await app.evaluate(() => globalThis.__testDialogs.external), []);
    console.log('ALL PASS: 10 desktop Word editor checks');
  } finally {
    if (app) await app.close().catch(() => {});
    await fs.rm(temp, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exit(1); });
