// schema 发布门禁（0.17 地基 WP-D，1.0 规范 2.3 / 5.1 第①条）。
//
// 口径：合成满载 fixture → 经各 store 自己的写入/清洗函数落盘 → 导出 → 空环境完整恢复
// → 重新导出 → 逐字段深比较。任何字段差异即失败。
//
// 红线：只读 schema，不改 schema。凭据（apiKey）只记录「是否已设置」，明文不进任何产物。
// 本脚本不依赖 Electron 二进制：main.cjs 用与既有单测相同的 electron 桩方式加载，
// 会话写入/清洗路径（sanitizeSession）走的是生产代码本身，不是本门禁的复刻。

import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Module from 'node:module';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const taskStoreMod = require(path.join(root, 'desktop/ai/task-store.cjs'));
const changesetStoreMod = require(path.join(root, 'desktop/ai/changeset-store.cjs'));
const ai = require(path.join(root, 'desktop/ai.cjs'));

// 固定时钟：fixture 的时间戳由门禁显式给出，避免两次落盘的毫秒差把往返比对误判成差异。
const FIXED_NOW = Date.parse('2026-12-24T08:00:00.000Z');
const at = (ms) => new Date(ms).toISOString();

const FILES = {
  session: 'session.json',
  tasks: 'tasks.json',
  changesets: 'changesets.json',
  provider: 'ai-provider.json',
};

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// 与主进程同一套语义：先写临时文件再替换目标，0o600；失败保留原文件。
async function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  await rename(tmp, file);
}

function makeTaskStore(dir) {
  const file = path.join(dir, FILES.tasks);
  return taskStoreMod.createTaskStore({
    read: async () => readJson(file),
    write: async (next) => writeJsonAtomic(file, next),
    now: () => FIXED_NOW,
  });
}

function makeChangesetStore(dir) {
  const file = path.join(dir, FILES.changesets);
  return changesetStoreMod.createChangesetStore({
    read: async () => readJson(file),
    write: async (next) => writeJsonAtomic(file, next),
  });
}

// 以既有单测（tests/recent-docs.test.cjs 等）相同的方式桩掉 Electron 主进程接口，
// 加载真实 main.cjs；会话路径的写入/清洗由生产代码执行。
function loadMain(userDataDir) {
  const app = new EventEmitter();
  app.requestSingleInstanceLock = () => true;
  app.whenReady = () => new Promise(() => {});
  app.getPath = (name) => (name === 'userData' ? userDataDir : os.tmpdir());
  app.quit = () => {};
  const electron = {
    app,
    BrowserWindow: class BrowserWindow {},
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu() {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    ipcMain: { handle() {}, on() {} },
    shell: {},
    session: {},
    net: {},
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
  };
  const mainPath = require.resolve(path.join(root, 'desktop/main.cjs'));
  delete require.cache[mainPath];
  const originalLoad = Module._load;
  Module._load = (request, parent, isMain) => (request === 'electron' ? electron : originalLoad.call(Module, request, parent, isMain));
  let main;
  try {
    main = require(mainPath);
  } finally {
    Module._load = originalLoad;
  }
  return main;
}

// 启动 / 写入路径生成的时间戳字段：门禁只校验「在场 + 类型与 ISO 合法」，不比对具体值
// （恢复重开最近文档时 openedAt 会被刷新，这是写路径行为，不是 schema 丢字段）。
const VOLATILE_TIME_FIELDS = new Set(['addedAt', 'openedAt', 'createdAt', 'finishedAt', 'appliedAt', 'rolledBackAt']);

function isValidIso(value) {
  if (value === null) return true;
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

async function readExport(dir) {
  const session = await readJson(path.join(dir, FILES.session));
  const tasks = (await readJson(path.join(dir, FILES.tasks)))?.tasks ?? [];
  const changesets = (await readJson(path.join(dir, FILES.changesets)))?.changesets ?? [];
  const providerRaw = await readJson(path.join(dir, FILES.provider));
  // 凭据字段只留「是否已设置」：apiKey 明文绝不进入导出对象与任何产物。
  return {
    session,
    tasks,
    changesets,
    provider: {
      name: providerRaw?.name ?? null,
      baseUrl: providerRaw?.baseUrl ?? null,
      model: providerRaw?.model ?? null,
      maxTokens: providerRaw?.maxTokens ?? null,
      apiKeySet: Boolean(providerRaw?.apiKey),
    },
  };
}

function diffJson(expected, actual, pathStr, out) {
  const expectedObj = expected !== null && typeof expected === 'object';
  const actualObj = actual !== null && typeof actual === 'object';
  if (expectedObj !== actualObj) {
    out.push({ path: pathStr, expected, actual });
    return;
  }
  if (!expectedObj) {
    if (expected !== actual) out.push({ path: pathStr, expected, actual });
    return;
  }
  if (Array.isArray(expected)) {
    if (expected.length !== actual.length) {
      out.push({ path: `${pathStr}.length`, expected: expected.length, actual: actual.length });
      return;
    }
    expected.forEach((value, index) => diffJson(value, actual[index], `${pathStr}[${index}]`, out));
    return;
  }
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!(key in expected)) {
      out.push({ path: `${pathStr}.${key}`, expected: '(缺省)', actual: actual[key] });
    } else if (!(key in actual)) {
      out.push({ path: `${pathStr}.${key}`, expected: expected[key], actual: '(缺省)' });
    } else if (VOLATILE_TIME_FIELDS.has(key)) {
      if (!isValidIso(expected[key]) || !isValidIso(actual[key])) {
        out.push({ path: `${pathStr}.${key}`, expected: expected[key], actual: actual[key] });
      }
    } else {
      diffJson(expected[key], actual[key], `${pathStr}.${key}`, out);
    }
  }
}

async function main() {
  const runDir = await mkdtemp(path.join(os.tmpdir(), 'inkstone-gate-schema-'));
  const envA = await mkdtemp(path.join(runDir, 'env-a-'));
  const envB = await mkdtemp(path.join(runDir, 'env-b-'));
  const fixtureDir = await mkdtemp(path.join(runDir, 'fixture-'));
  try {
    // 合成 fixture：两份 Markdown 文档，供会话 recentDocs / 文件夹与任务、变更集路径引用。
    const doc1 = path.join(fixtureDir, '工作笔记.md');
    const doc2 = path.join(fixtureDir, '清单.md');
    await writeFile(doc1, '# 工作笔记\n\n首段原文。\n', 'utf8');
    await writeFile(doc2, '# 清单\n\n表格行。\n', 'utf8');

    // ---- 环境 A：经真实写入路径落盘 ----
    process.env.INKSTONE_USER_DATA = envA;
    const mainA = loadMain(envA);
    const snapshot = { text: '', filename: '未命名.md', dirty: false, savedText: '' };
    await mainA.perform('folderAdd', snapshot, { path: fixtureDir });
    await mainA.perform('open', snapshot, { path: doc1 });
    await mainA.perform('open', snapshot, { path: doc2 });

    const taskStoreA = makeTaskStore(envA);
    await taskStoreA.create({
      id: 't_abc123',
      goal: '润色当前文档的标题与首段',
      scope: { document: true, folders: false },
      documentPath: doc2,
      folderPath: fixtureDir,
    });
    await taskStoreA.finish('t_abc123', {
      status: 'done',
      finishedAt: at(FIXED_NOW + 1000),
      steps: [{ stepIndex: 0, toolName: 'search_document', label: '检索', target: doc2, outcome: 'ok', durationMs: 12, resultCount: 3 }],
      summary: '已完成标题与首段润色',
      proposalCount: 2,
    });
    await taskStoreA.create({
      id: 't_def456',
      goal: '整理已导入文件夹的提纲',
      scope: { document: false, folders: true },
    });
    await taskStoreA.finish('t_def456', {
      status: 'cancelled',
      finishedAt: at(FIXED_NOW + 2000),
      steps: [],
      summary: '用户取消',
      proposalCount: 0,
    });

    const csStoreA = makeChangesetStore(envA);
    await csStoreA.add({
      id: 'c_aaa111',
      version: 1,
      doc: { docKey: 'doc-工作笔记', documentPath: doc1, filename: '工作笔记.md' },
      source: 'selection',
      mode: 'direct',
      instruction: '把首句改得更简洁',
      scope: { document: true, folders: false },
      entries: [{ start: 0, end: 12, blockIds: ['block-1'], original: '第一段原文', suggested: '第一段建议', label: '改写', truncated: false }],
      fingerprint: { size: 1024, mtimeMs: 1700000000000, hash: 'abc123hash', oversized: false },
      taskId: 't_abc123',
      status: 'applied',
      createdAt: at(FIXED_NOW + 3000),
      appliedAt: at(FIXED_NOW + 4000),
      rolledBackAt: null,
    });
    await csStoreA.add({
      id: 'c_bbb222',
      version: 1,
      doc: { docKey: 'doc-清单', filename: '清单.md' },
      source: 'review',
      mode: 'confirmed',
      instruction: '审阅表格对齐',
      scope: { document: false, folders: true },
      entries: [{ start: 5, end: 20, original: '旧表格行', suggested: '新表格行', truncated: true }],
      fingerprint: null,
      taskId: null,
      status: 'rolledBack',
      createdAt: at(FIXED_NOW + 5000),
      appliedAt: at(FIXED_NOW + 6000),
      rolledBackAt: at(FIXED_NOW + 7000),
    });

    // provider：saveProviderConfig 是真实写入路径；fixture key 仅用于验证「已设置」状态，
    // 不参与导出比对，也不写入任何证据文件。
    await ai.saveProviderConfig({
      name: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'fixture-model',
      apiKey: 'fixture-synthetic-key-0000-not-a-real-key',
      maxTokens: 2048,
    });

    const exportA = await readExport(envA);

    // ---- 环境 B：空目录，经同一套清洗 / 读取路径恢复 ----
    process.env.INKSTONE_USER_DATA = envB;

    // session：A 导出的会话文件放进空环境，走 main.cjs 读盘清洗（sanitizeSession + realpath 规范化）。
    const sessionA = await readJson(path.join(envA, FILES.session));
    await writeJsonAtomic(path.join(envB, FILES.session), sessionA);
    const mainB = loadMain(envB);
    // restore 触发 readSession 的读盘清洗（sanitizeSession）；落盘文件随后单独读回比对。
    await mainB.perform('restore', snapshot);

    // tasks / changesets：文件放进空环境后，走各自 store 的读盘 sanitize。
    const tasksA = await readJson(path.join(envA, FILES.tasks));
    await writeJsonAtomic(path.join(envB, FILES.tasks), tasksA);
    const taskStoreB = makeTaskStore(envB);
    const tasksB = await taskStoreB.list();

    const csA = await readJson(path.join(envA, FILES.changesets));
    await writeJsonAtomic(path.join(envB, FILES.changesets), csA);
    const csStoreB = makeChangesetStore(envB);
    const changesetsB = await csStoreB.list();

    // provider：复制配置文件后走 readProviderConfig 清洗；只比对字段与是否已设置。
    await writeJsonAtomic(path.join(envB, FILES.provider), await readJson(path.join(envA, FILES.provider)));
    const statusB = await ai.getProviderStatus();
    const providerRawB = await readJson(path.join(envB, FILES.provider));
    // 会话以落盘文件为准：公共 DTO 会剥离 addedAt，且恢复重开会刷新 openedAt；
    // 落盘形状才是 schema 往返要比对的对象。
    const sessionB = await readJson(path.join(envB, FILES.session));
    const exportB = {
      session: sessionB,
      tasks: tasksB,
      changesets: changesetsB,
      provider: {
        name: statusB.name,
        baseUrl: statusB.baseUrl,
        model: statusB.model,
        maxTokens: providerRawB?.maxTokens ?? null,
        apiKeySet: Boolean(statusB.configured),
      },
    };

    const diffs = [];
    diffJson(exportA.session, exportB.session, 'session', diffs);
    diffJson(exportA.tasks, exportB.tasks, 'tasks', diffs);
    diffJson(exportA.changesets, exportB.changesets, 'changesets', diffs);
    diffJson(exportA.provider, exportB.provider, 'provider', diffs);

    if (diffs.length) {
      console.error(`schema 往返比对失败（${diffs.length} 处差异）：`);
      for (const item of diffs.slice(0, 50)) {
        console.error(`  ${item.path}\n    期望: ${JSON.stringify(item.expected)}\n    实际: ${JSON.stringify(item.actual)}`);
      }
      if (diffs.length > 50) console.error(`  …… 另有 ${diffs.length - 50} 处差异`);
      process.exit(1);
    }

    console.log('schema 往返比对通过：session / tasks / changesets / provider 四组字段在空环境恢复后逐字段一致。');
    console.log(`覆盖记录：tasks=${exportA.tasks.length} changesets=${exportA.changesets.length} provider.apiKeySet=${exportA.provider.apiKeySet}`);
  } finally {
    await rm(runDir, { recursive: true, force: true });
    delete process.env.INKSTONE_USER_DATA;
  }
}

main().catch((error) => {
  console.error(`schema 门禁运行异常：${error?.stack || error}`);
  process.exit(1);
});
