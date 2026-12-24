// 0.17 三端块结构一致性探针（浏览器侧）。
// 度量口径与设计 3.1 逐字一致：
//   canonical = JSON.stringify(parseBlocks(text))   // previous 不传，默认空数组
//   digest    = sha256(utf8(canonical)) 小写十六进制
//   另记 blocks = 块数 与 types = 各 type 计数
// 三端共用这一份代码；模型实现直接从应用自己的 model.js 导入，不复制第二份解析器。

const isAndroid = /appassets\.androidplatform\.net/.test(location.origin);
// Web / Electron：门禁自带静态服务把 /web/* 映射到仓库 web/。
// Android：AssetLoader 把 /assets/ 映射到包内 assets，www 来自 npm run sync:android。
const modelUrl = isAndroid ? '/assets/www/model.js' : '/web/model.js';
const corpusUrl = isAndroid ? '/assets/gate/corpus.json' : '/gate/corpus.json';

const encoder = new TextEncoder();

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function countTypes(blocks) {
  const counts = {};
  for (const block of blocks) counts[block.type] = (counts[block.type] ?? 0) + 1;
  // 键序固定为类型名字典序，避免对象键序差异污染跨端比对。
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

const { parseBlocks } = await import(modelUrl);
const corpus = await (await fetch(corpusUrl)).json();
const entries = Array.isArray(corpus?.entries) ? corpus.entries : [];

const results = [];
for (const entry of entries) {
  const blocks = parseBlocks(entry.text);
  const canonical = JSON.stringify(blocks);
  const digest = await sha256Hex(canonical);
  const row = { id: entry.id, digest, blocks: blocks.length, types: countTypes(blocks) };
  results.push(row);
  // 逐文件一行；Android 端经 logcat 采集，单行不灌完整文档 JSON。
  console.log('INKLEAF-PROBE ' + JSON.stringify(row));
}

window.__PROBE_RESULTS__ = results;
window.__PROBE_DONE__ = true;
console.log('INKLEAF-PROBE DONE ' + results.length);
