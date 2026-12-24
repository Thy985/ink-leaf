#!/usr/bin/env node
// 0.17 地基 · WP-C 就地编辑 diff 断言门禁入口。
//
// 一条命令跑完 tests/gate/inplace-diff/cases.mjs 里的全部用例：
//   node scripts/gate-inplace-diff.mjs
// 任一用例失败（集合外变更、未编辑块摘要变化、页面异常）即退出码非 0。
//
// 装置驱动真实页面（web/index.html），不只是测 model.js 纯函数；静态服务自带，
// 不依赖外部 `npm run start:web`。不引入新依赖。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPO_ROOT,
  WEB_ROOT,
  startStaticServer,
  launchBrowser,
  openPage,
  loadDocument,
  readMarkdown,
  analyzeInplaceEdit,
  parseBlocksOf,
  docDigest,
  blur,
  clickCell,
  caretAtCellEnd,
  caretAtCellStart,
  tableCommand,
  focusBlockEnd,
  selectHtmlEditorText,
} from '../tests/gate/inplace-diff/harness.mjs';
import { cases } from '../tests/gate/inplace-diff/cases.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(REPO_ROOT, 'test-results', 'inplace-diff');

// web/vendor 是 build:web 的生成物（gitignore）。缺失时先用锁定依赖本地构建，
// 不执行 npm install / npm ci。构建失败则如实报错退出。
function ensureVendor() {
  const renderer = path.join(WEB_ROOT, 'vendor', 'renderer.js');
  if (fs.existsSync(renderer)) return;
  console.log('[gate] web/vendor 缺失，先运行 node scripts/build-web.mjs 生成渲染产物…');
  const result = spawnSync(process.execPath, ['scripts/build-web.mjs'], { cwd: REPO_ROOT, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error('[gate] 渲染产物构建失败，门禁无法启动。');
    process.exit(2);
  }
}

const helpers = { blur, clickCell, caretAtCellEnd, caretAtCellStart, tableCommand, focusBlockEnd, selectHtmlEditorText };

async function runCase(caseDef, browser, baseUrl) {
  const { page, context, errors } = await openPage(browser, baseUrl);
  const record = { name: caseDef.name, surface: caseDef.surface, passed: false, issues: [], pageErrors: [], diff: null };
  try {
    const before = await loadDocument(page, caseDef.before);
    const expectedAfter = caseDef.expectedAfter == null ? before : caseDef.expectedAfter;

    const ctx = { page, helpers };
    await caseDef.edit(ctx);

    const after = await readMarkdown(page);
    const blocksBefore = parseBlocksOf(before);
    const editedBlocks = blocksBefore
      .map((b, i) => (caseDef.editedMatch && caseDef.editedMatch(b) ? i : -1))
      .filter((i) => i >= 0);

    const result = analyzeInplaceEdit(before, after, { expectedAfter, editedBlocks });
    record.issues.push(...result.issues);
    record.diff = {
      added: result.diff.added.map((x) => x.line),
      removed: result.diff.removed.map((x) => x.line),
      changedCount: result.diff.added.length + result.diff.removed.length,
    };

    // 零编辑用例额外断言：整篇文档的块结构摘要必须与进入前完全一致。
    if (caseDef.expectedAfter == null) {
      const beforeDigest = docDigest(before);
      const afterDigest = docDigest(after);
      if (beforeDigest !== afterDigest) {
        record.issues.push(`零编辑用例整篇摘要变化：${beforeDigest} → ${afterDigest}`);
      }
    }
    record.pageErrors = errors;
    if (errors.length > 0) record.issues.push(`页面未捕获异常：${errors.join(' | ')}`);
    record.passed = record.issues.length === 0;
  } catch (error) {
    record.issues.push(`用例执行异常：${error.stack || error.message}`);
    record.pageErrors = errors;
    record.passed = false;
  } finally {
    await context.close();
  }
  return record;
}

async function main() {
  ensureVendor();
  const { server, baseUrl } = await startStaticServer();
  const browser = await launchBrowser();
  const records = [];
  let failed = 0;

  try {
    for (const caseDef of cases) {
      const record = await runCase(caseDef, browser, baseUrl);
      records.push(record);
      if (record.passed) {
        console.log(`PASS  ${record.name}（${record.surface}）`);
      } else {
        failed++;
        console.error(`FAIL  ${record.name}（${record.surface}）`);
        for (const issue of record.issues) console.error(`      - ${issue}`);
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  fs.mkdirSync(outDir, { recursive: true });
  const summary = {
    total: cases.length,
    passed: cases.length - failed,
    failed,
    ranAt: new Date().toISOString(),
    records,
  };
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');

  console.log(`\n${summary.passed}/${summary.total} 用例通过`);
  if (failed > 0) {
    console.error(`门禁未通过：${failed} 个用例存在集合外变更或异常。`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('[gate] 门禁启动失败：', error);
  process.exit(2);
});
