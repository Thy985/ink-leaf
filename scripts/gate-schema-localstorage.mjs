// schema 发布门禁 · 渲染层 localStorage 往返（1.0 规范 2.3 / 5.1 第①条，0.17 加固轮）。
//
// 口径：渲染层没有主进程那种 sanitize 层，「恢复」是存储层写回——全新 profile 里把导出的
// 键值写回 localStorage，重新导出后逐键深比较；另做一条可用性检查：写回并 reload 后应用
// 无异常、关键偏好被 DOM 读回。键清单以 web/ 内 setItem 实际盘点为准（见 tests/gate/schema/README.md）。
//
// 红线：只读 schema，不改 schema；时间戳类字段不涉及本面；无凭据键。
// 前置：web/vendor 已构建（npm run build:web）；本脚本经 Playwright 启动本机 Electron 离屏窗口。

import { _electron as electron } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 合成 fixture：键 → 原始存储字符串。JSON 类型的值在写入前 stringify，恢复后按 JSON 解析深比较。
// 键名与形状对应 web/ 各写入点；新增持久化键时必须同步补这里。
const FIXTURE = {
  'inkstone.applyMode': 'confirmed',
  'inkstone.agentPanelWidth': '360',
  'inkstone.consoleWorkspace': JSON.stringify({ width: 420, collapsed: true, filesCollapsed: false }),
  'inkstone.consoleDocsFold': JSON.stringify({ expanded: { '/docs': ['参考'] }, collapsedRoots: ['/归档'] }),
  'inkstone.pdf.export.v1': JSON.stringify({ paper: 'A4', orientation: 'portrait', margin: 'normal', header: true, pageNumbers: true, outline: false, avoidBreaks: true }),
  'inkstone.theme': 'dark',
  'inkstone.style': 'xuan',
  'inkstone.liquidGlass': 'off',
  'inkstone.folderCollapsed': JSON.stringify({ '/docs': ['参考'] }),
  'inkstone.pref.font': 'sans',
  'inkstone.pref.fontSize': 'large',
  'inkstone.pref.spellcheck': 'on',
  'inkstone.desktop.draft.v03.lastDoc': 'web:fixture.md',
  'inkstone.desktop.draft.v03.web:fixture.md': JSON.stringify({ text: '# 草稿正文', filename: 'fixture.md', savedText: '# 已保存正文' }),
};

function dumpLocalStorage() {
  return Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]));
}
function sessionStorageKeys() {
  return Object.keys(sessionStorage);
}

async function launchSession(userDataDir, chromiumDir) {
  const app = await electron.launch({
    args: ['--no-sandbox', ROOT, `--user-data-dir=${chromiumDir}`],
    env: { ...process.env, INKSTONE_USER_DATA: userDataDir },
    timeout: 30000,
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.waitForFunction(() => Boolean(window.desktop && window.inkstone), null, { timeout: 15000 });
  await page.waitForTimeout(300);
  return { app, page, errors };
}

async function seed(page, entries) {
  await page.evaluate((list) => {
    for (const [key, value] of list) localStorage.setItem(key, value);
  }, Object.entries(entries));
}

async function dumpLocal(page) {
  return page.evaluate(dumpLocalStorage);
}

function normalizeStored(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function sameValue(expected, actual) {
  return JSON.stringify(normalizeStored(expected)) === JSON.stringify(normalizeStored(actual));
}

async function main() {
  const runDir = await mkdtemp(path.join(os.tmpdir(), 'inkstone-gate-ls-'));
  let sessionA = null;
  let sessionB = null;
  try {
    const userA = path.join(runDir, 'user-a');
    const chromiumA = path.join(runDir, 'chromium-a');
    sessionA = await launchSession(userA, chromiumA);
    await seed(sessionA.page, FIXTURE);
    const exportA = await dumpLocal(sessionA.page);
    const sessionAErrors = [...sessionA.errors];
    await sessionA.app.close();
    sessionA = null;

    const userB = path.join(runDir, 'user-b');
    const chromiumB = path.join(runDir, 'chromium-b');
    sessionB = await launchSession(userB, chromiumB);
    // 恢复：把 A 导出的 fixture 键值写回全新 profile，再 reload 让应用按启动路径重读。
    const restoredEntries = Object.fromEntries(
      Object.entries(exportA).filter(([key]) => key in FIXTURE),
    );
    await seed(sessionB.page, restoredEntries);
    await sessionB.page.reload();
    sessionB.errors.length = 0;
    await sessionB.page.waitForFunction(() => Boolean(window.desktop && window.inkstone), null, { timeout: 15000 });
    await sessionB.page.waitForTimeout(300);
    const exportB = await dumpLocal(sessionB.page);
    const sessionBErrors = [...sessionB.errors];

    // 不在 fixture 清单内的键：提示补门禁（新增持久化键必须同步补 fixture），不判失败。
    const unknownKeys = [...new Set([
      ...Object.keys(exportA).filter((k) => !(k in FIXTURE)),
      ...Object.keys(exportB).filter((k) => !(k in FIXTURE)),
    ])];

    // 可用性检查：reload 后无渲染异常，且主题/皮肤偏好被应用读回 DOM。
    const domState = await sessionB.page.evaluate(() => ({
      theme: document.documentElement.dataset.theme || null,
      skin: document.documentElement.dataset.skin || null,
    }));
    const sessionBKeys = await sessionB.page.evaluate(sessionStorageKeys);

    const diffs = [];
    for (const [key, expected] of Object.entries(FIXTURE)) {
      if (!(key in exportB)) {
        diffs.push({ path: key, expected, actual: '(缺省)' });
        continue;
      }
      if (!sameValue(expected, exportB[key])) {
        diffs.push({ path: key, expected, actual: exportB[key] });
      }
    }
    if (sessionAErrors.length) diffs.push({ path: 'sessionA.pageerror', expected: '无', actual: sessionAErrors.join('; ') });
    if (sessionBErrors.length) diffs.push({ path: 'sessionB.pageerror', expected: '无', actual: sessionBErrors.join('; ') });
    if (domState.theme !== FIXTURE['inkstone.theme']) {
      diffs.push({ path: 'dom.theme', expected: FIXTURE['inkstone.theme'], actual: domState.theme });
    }
    if (domState.skin !== FIXTURE['inkstone.style']) {
      diffs.push({ path: 'dom.skin', expected: FIXTURE['inkstone.style'], actual: domState.skin });
    }

    if (diffs.length) {
      console.error(`localStorage 往返比对失败（${diffs.length} 处差异）：`);
      for (const item of diffs.slice(0, 50)) {
        console.error(`  ${item.path}\n    期望: ${JSON.stringify(item.expected)}\n    实际: ${JSON.stringify(item.actual)}`);
      }
      process.exit(1);
    }

    if (unknownKeys.length) {
      console.warn(`提示：以下键不在 fixture 清单内，新增持久化键需同步补门禁：${unknownKeys.join(', ')}`);
    }
    console.log(`localStorage 往返比对通过：fixture ${Object.keys(FIXTURE).length} 个键在全新 profile 写回后逐键一致，reload 后无渲染异常。`);
    console.log(`可用性检查：theme=${domState.theme} skin=${domState.skin}；sessionStorage 键（会话级，不跨退出保留，未纳入往返）：${sessionBKeys.join(', ') || '无'}`);
  } finally {
    if (sessionB) await sessionB.app.close().catch(() => {});
    if (sessionA) await sessionA.app.close().catch(() => {});
    await rm(runDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`localStorage 门禁运行异常：${error?.stack || error}`);
  process.exit(1);
});
