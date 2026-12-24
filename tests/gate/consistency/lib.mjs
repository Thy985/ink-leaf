// 0.17 三端块结构一致性门禁 · Node 侧共享库。
// 度量口径与设计 3.1 一致：探针在浏览器/ WebView 内算 digest，这里用 node:crypto 复算一遍做交叉校验。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseBlocks } from '../../../web/model.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const GATE_DIR = path.join(ROOT, 'tests', 'gate', 'consistency');
export const ANDROID_DIR = path.join(ROOT, 'android');
export const DEBUG_GATE_ASSETS = path.join(ANDROID_DIR, 'app', 'src', 'debug', 'assets', 'gate');
export const DEFAULT_CORPUS = path.join(ROOT, 'tests', 'corpus', 'corpus.json');
export const DEFAULT_OUT = path.join(ROOT, 'test-results', 'v017', 'consistency');

export const ADB = process.env.INKLEAF_ADB || 'D:\\Android\\Sdk\\platform-tools\\adb.exe';
export const DEFAULT_DEVICE = process.env.INKLEAF_DEVICE || 'USFBB23621200619';
export const JDK_HOME = process.env.JAVA_HOME || 'C:\\Users\\lenovo\\.jdks\\jdk-21.0.2';
export const ANDROID_SDK = process.env.ANDROID_HOME || 'D:\\Android\\Sdk';

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

// 门禁自带静态服务：/web/* → 仓库 web/，/gate/* → 探针目录；语料快照单独路由到实际 corpus.json。
// 不依赖外部 npm run start:web 是否在跑。
export function serveGate({ corpusPath, port = 0 }) {
  const webDir = path.join(ROOT, 'web');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let filePath = null;
    if (url.pathname === '/gate/corpus.json') {
      filePath = corpusPath;
    } else if (url.pathname.startsWith('/gate/')) {
      filePath = path.join(GATE_DIR, decodeURIComponent(url.pathname.slice('/gate/'.length)));
    } else if (url.pathname.startsWith('/web/')) {
      filePath = path.join(webDir, decodeURIComponent(url.pathname.slice('/web/'.length)));
    }
    if (!filePath) {
      res.writeHead(404); res.end('not found'); return;
    }
    // 防目录穿越：归一化后必须仍在对应根目录内。
    const norm = path.normalize(filePath);
    const inRoot = norm === webDir || norm.startsWith(webDir + path.sep)
      || norm === GATE_DIR || norm.startsWith(GATE_DIR + path.sep)
      || norm === corpusPath;
    if (!inRoot) { res.writeHead(403); res.end('forbidden'); return; }
    fs.readFile(norm, (err, buf) => {
      if (err) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(norm)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolve({ url: `http://127.0.0.1:${address.port}`, close: () => server.close() });
    });
  });
}

export function loadCorpus(corpusPath) {
  const raw = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));
  if (!raw || raw.version !== 1 || !Array.isArray(raw.entries)) {
    throw new Error(`语料快照格式非法：${corpusPath}（需要 {version:1, entries:[{id,text}]}）`);
  }
  const seen = new Set();
  for (const entry of raw.entries) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.text !== 'string') {
      throw new Error('语料条目必须含字符串 id 与 text');
    }
    if (seen.has(entry.id)) throw new Error(`语料 id 重复：${entry.id}`);
    seen.add(entry.id);
  }
  return raw.entries;
}

function countTypes(blocks) {
  const counts = {};
  for (const block of blocks) counts[block.type] = (counts[block.type] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

// Node 侧交叉校验：与探针同一口径复算 digest / blocks / types。
export function expectedFor(text) {
  const blocks = parseBlocks(text);
  const canonical = JSON.stringify(blocks);
  const digest = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  return { digest, blocks: blocks.length, types: countTypes(blocks) };
}

export function readResultJson(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(raw?.results) ? raw.results : [];
}

// 三端逐 id 比对：digest / blocks / types 任一不同即不一致；缺条目也算不一致。
// expected: id → Node 侧复算值；hostResults: host → rows[]。
export function compare(hostResults, entries) {
  const hosts = Object.keys(hostResults);
  const byId = {};
  for (const host of hosts) byId[host] = new Map(hostResults[host].map((row) => [row.id, row]));
  const expected = new Map(entries.map((e) => [e.id, expectedFor(e.text)]));
  const ids = [...new Set(entries.map((e) => e.id))].sort();

  const mismatches = [];
  const nodeMismatches = [];

  for (const id of ids) {
    const want = expected.get(id);
    for (const host of hosts) {
      const row = byId[host].get(id);
      if (!row) {
        mismatches.push({ id, host, issue: 'missing-entry' });
        continue;
      }
      if (row.digest !== want.digest) nodeMismatches.push({ id, host, field: 'digest', expected: want.digest, actual: row.digest });
      if (row.blocks !== want.blocks) nodeMismatches.push({ id, host, field: 'blocks', expected: want.blocks, actual: row.blocks });
      if (JSON.stringify(row.types) !== JSON.stringify(want.types)) nodeMismatches.push({ id, host, field: 'types', expected: want.types, actual: row.types });
    }
    const rows = hosts.map((h) => byId[h].get(id));
    if (rows.some((r) => !r)) continue;
    const base = rows[0];
    for (let i = 1; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.digest !== base.digest) mismatches.push({ id, host: hosts[i], field: 'digest', expectedHost: hosts[0], expected: base.digest, actual: row.digest });
      if (row.blocks !== base.blocks) mismatches.push({ id, host: hosts[i], field: 'blocks', expectedHost: hosts[0], expected: base.blocks, actual: row.blocks });
      if (JSON.stringify(row.types) !== JSON.stringify(base.types)) mismatches.push({ id, host: hosts[i], field: 'types', expectedHost: hosts[0], expected: base.types, actual: row.types });
    }
  }

  // 探针多出的 id（语料里没有的）也报出来。
  for (const host of hosts) {
    for (const id of byId[host].keys()) {
      if (!expected.has(id)) mismatches.push({ id, host, issue: 'extra-entry' });
    }
  }

  return {
    total: ids.length,
    counts: Object.fromEntries(hosts.map((h) => [h, byId[h].size])),
    mismatches,
    nodeMismatches,
  };
}

export function runProcess(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: opts.stdio || 'inherit', ...opts });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`命令退出码 ${code}：${cmd} ${args.join(' ')}`));
    });
  });
}
