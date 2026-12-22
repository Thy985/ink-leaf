/**
 * 输入层回归（真实键入）：围栏代码块 / 任务清单退出 / 手打表格 / 中文行内强调。
 *
 * 这些缺陷都只在「真实键入 + 逐字符渲染」时出现，靠 model 单测和目测都抓不到：
 *  - ```js 逐字符输入时块类型切换，光标回填丢一格 → 语言串被后续字符污染；
 *  - 任务项回车只删前缀不补空行 → 下一段变成列表续行，永远渲染成勾选框；
 *  - 段落回车插入空行 → 表头与分隔行永远不在同一个块里，表格无法手打。
 *
 * 用法：npm run test:typing（先 npm run build:web，需要 web/vendor/renderer.js）
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', 'web');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

function serve() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(ROOT, url === '/' ? 'index.html' : url);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const blocks = (page) => page.evaluate(() => [...document.querySelectorAll('#editor > *')].map((b) => ({
  cls: b.className,
  source: b.querySelector('.block-source')?.textContent ?? null,
  text: b.innerText.replace(/\n/g, '\\n'),
  tasks: b.querySelectorAll('.task-box').length,
  rows: b.querySelectorAll('tr').length,
  strong: b.querySelectorAll('strong').length,
})));

async function reset(page) {
  await page.evaluate(() => {
    const ed = document.getElementById('editor');
    ed.focus();
    const r = document.createRange(); r.selectNodeContents(ed);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(120);
  await page.click('#editor');
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  // 与 tests/web/*.py 同口径：允许用 CHROMIUM_PATH 指向本机已装的 Chromium，
  // 否则在没跑过 `npx playwright install` 的机器上这条门禁根本起不来（假红）。
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  let failed = 0;

  const run = async (name, fn) => {
    try { await fn(); console.log(`ok   ${name}`); }
    catch (error) { failed += 1; console.error(`FAIL ${name}\n     ${error.message}`); }
  };

  // 1) 围栏代码块：逐字符键入不许丢字，收尾围栏必须被当成围栏而不是正文
  await run('fence: 逐字符键入 ```js 不丢字符', async () => {
    await reset(page);
    await page.keyboard.type('```js', { delay: 130 });
    await page.waitForTimeout(300);
    const [block] = await blocks(page);
    assert.equal(block.cls.includes('code'), true, `块类型不是 code：${block.cls}`);
    assert.equal(block.source, '```js', `源码被写坏：${JSON.stringify(block.source)}`);
  });

  await run('fence: 完整代码块内容与收尾围栏正确', async () => {
    await reset(page);
    await page.keyboard.type('```js', { delay: 130 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.type('const a = 1;', { delay: 60 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('```', { delay: 130 });
    await page.evaluate(() => document.activeElement.blur());
    await page.waitForTimeout(400);
    const list = await blocks(page);
    assert.equal(list.length, 1, `应只有一个代码块，实际 ${list.length} 个`);
    assert.equal(list[0].source, '```js\nconst a = 1;\n```', `源码不符：${JSON.stringify(list[0].source)}`);
  });

  // 2) 任务清单：空项回车必须离开列表，后面的正文不能再被渲染成勾选框
  await run('task: 空项回车退出列表', async () => {
    await reset(page);
    await page.keyboard.type('- [ ] 一', { delay: 100 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.type('普通段落', { delay: 100 });
    await page.waitForTimeout(300);
    const list = await blocks(page);
    const last = list[list.length - 1];
    assert.equal(last.tasks, 0, `退出后的段落仍带勾选框：${JSON.stringify(list)}`);
    assert.equal(list.filter((b) => b.tasks).length, 1, `应只剩一个任务项：${JSON.stringify(list)}`);
    assert.equal(last.text, '普通段落', `正文没有独立成段：${JSON.stringify(last.text)}`);
  });

  await run('task: 第二项回车后是新任务而不是并入上一项', async () => {
    await reset(page);
    await page.keyboard.type('- [ ] 一', { delay: 100 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.type('二', { delay: 100 });
    await page.waitForTimeout(300);
    const list = await blocks(page);
    assert.equal(list.length, 2, `应为两个列表块：${JSON.stringify(list)}`);
    assert.equal(list[1].tasks, 1, '第二项仍是任务');
    assert.equal(list[1].text, '二', `第二项正文不符：${JSON.stringify(list[1].text)}`);
  });

  // 3) 手打表格：表头 + 分隔行 + 数据行必须成型
  await run('table: 手打三段表格成型', async () => {
    await reset(page);
    await page.keyboard.type('| 语法 | 行为 |', { delay: 90 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('| --- | --- |', { delay: 90 });
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.keyboard.type('| 表格 | 手打 |', { delay: 90 });
    await page.evaluate(() => document.activeElement.blur());
    await page.waitForTimeout(400);
    const list = await blocks(page);
    const doc = await page.evaluate(() => window.inkstone.getMarkdown());
    assert.equal(list.length, 1, `表格被拆成 ${list.length} 块`);
    assert.equal(list[0].cls.includes('table'), true, `不是表格块：${list[0].cls}`);
    assert.equal(doc, '| 语法 | 行为 |\n| --- | --- |\n| 表格 | 手打 |', `文档不符：${JSON.stringify(doc)}`);
    assert.equal(list[0].source, null, `失焦后应渲染为 WYSIWYG 网格而不是源码双态：${JSON.stringify(list[0].source)}`);
    assert.equal(list[0].rows, 2, `渲染行数不对：${list[0].rows}`);
  });

  // 4) 手打表格必须不受前文影响：块内行数只能数表格块自己的 raw，不能拿整篇切片的行数
  //    （复审 B-1：`slice(block.start, block.end)` 在块没有 start/end 时返回全文，文档里
  //    只要已有别的段落，行数恒 > 2，回车立刻退回插占位行）。
  await run('table: 已有标题与正文时手打表格仍成型', async () => {
    await reset(page);
    await page.keyboard.type('# 标题', { delay: 90 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.type('段落', { delay: 90 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.type('| a | b |', { delay: 90 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('| --- | --- |', { delay: 90 });
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.keyboard.type('| c | d |', { delay: 90 });
    await page.evaluate(() => document.activeElement.blur());
    await page.waitForTimeout(400);
    const list = await blocks(page);
    const doc = await page.evaluate(() => window.inkstone.getMarkdown());
    const table = list.find((b) => b.cls.includes('table'));
    assert.ok(table, `没有生成表格块：${JSON.stringify(list)}`);
    assert.ok(doc.endsWith('\n\n| a | b |\n| --- | --- |\n| c | d |'), `表格原文不符（可能有占位行）：${JSON.stringify(doc)}`);
    assert.equal(table.source, null, `失焦后应渲染为 WYSIWYG 网格而不是源码双态：${JSON.stringify(table.source)}`);
    assert.equal(table.rows, 2, `渲染行数不对：${table.rows}`);
    assert.ok(!doc.includes('|   |   |'), `混入占位行：${JSON.stringify(doc)}`);
  });

  // 5) 中文行内强调（复核更正：解析本来正常，别在改名时改坏）
  await run('inline: 中文不加空格的 **加粗** 仍渲染', async () => {
    await reset(page);
    await page.keyboard.type('正文**加粗**结尾', { delay: 90 });
    await page.evaluate(() => document.activeElement.blur());
    await page.waitForTimeout(300);
    const [block] = await blocks(page);
    assert.equal(block.strong, 1, `没有生成 strong：${JSON.stringify(block)}`);
  });

  await browser.close();
  server.close();
  if (failed) { console.error(`\n${failed} 项输入层回归失败`); process.exit(1); }
  console.log('\n输入层回归全部通过');
})().catch((error) => { console.error(error); process.exit(1); });
