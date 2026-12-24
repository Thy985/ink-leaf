// 分叉预警④（阻断，1.0 规范 11.2 第④条 / 2.1）：
// schema 定义与清洗函数、session.json 字段段、渲染层持久化键中，出现「仅为某个转换器
// 特殊照顾」的字段名 / 注释 / 键名即命中。命中清单与基线 scripts/fork-baseline.json 对照：
// 基线已存在的记为「现状发现」，新增命中才是本版分叉。
// 裁定①（2026-12-24）：基线命中若在 baseline.schema.rulings 留有 legitimate 记录，
// 视为已裁定为合法、不阻断；没有裁定记录的基线命中仍按「待拍板」告警。
// --strict 语义不变：连基线命中一并阻断（发版门禁用默认口径，裁定不改变 strict 语义）。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root, SCHEMA_MODULE_FILES, SCHEMA_WORDS, listWebRuntimeFiles, readText } from './gate-fork-common.mjs';

// 默认只把「基线之外的新增命中」判为阻断；基线命中按裁定记录分组告警并留档。
// --strict 连基线命中一并阻断，语义与裁定①无关。
const strict = process.argv.includes('--strict');

const baselinePath = path.join(root, 'scripts', 'fork-baseline.json');
let baseline = null;
try {
  baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
} catch {
  console.warn('提示：缺少 scripts/fork-baseline.json，本次只输出现状命中。');
}

const hits = [];

function scanLine(rel, line, lineNo, source) {
  for (const word of SCHEMA_WORDS) {
    word.regex.lastIndex = 0;
    if (word.regex.test(line)) {
      hits.push({ file: rel, line: lineNo, word: word.id, source, snippet: line.trim() });
    }
  }
}

// AI 结构化定义与清洗模块
for (const rel of SCHEMA_MODULE_FILES) {
  let text;
  try {
    text = await readText(rel);
  } catch {
    continue;
  }
  text.split('\n').forEach((line, index) => scanLine(rel, line, index + 1, 'schema-module'));
}

// session.json 字段段：只扫 main.cjs 里 sanitizeSession 函数体，避免主进程其余实现产生噪音。
const mainText = await readText('desktop/main.cjs');
const sessionBody = extractFunctionBody(mainText, 'sanitizeSession');
sessionBody.split('\n').forEach((line, index) => scanLine('desktop/main.cjs', line, index + 1, 'session-schema'));

// 渲染层持久化键：inkstone.* 字面量本身是 schema 的一部分，逐键扫描。
for (const rel of await listWebRuntimeFiles()) {
  const text = await readText(rel);
  text.split('\n').forEach((line, index) => {
    const keyMatch = /'inkstone\.[^']+'/.exec(line);
    if (keyMatch) {
      for (const word of SCHEMA_WORDS) {
        word.regex.lastIndex = 0;
        if (word.regex.test(keyMatch[0])) {
          hits.push({ file: rel, line: index + 1, word: word.id, source: 'renderer-storage-key', key: keyMatch[0].slice(1, -1) });
        }
      }
    }
  });
}

function extractFunctionBody(text, name) {
  const start = text.indexOf(`function ${name}(`);
  if (start < 0) return '';
  const braceStart = text.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(braceStart, i + 1);
    }
  }
  return '';
}

const baselineHits = baseline?.schema?.hits ?? [];
const rulings = baseline?.schema?.rulings ?? [];
const ruled = new Map(rulings.map((entry) => [entry.match, entry]));
const known = new Set(baselineHits.map((h) => `${h.file}:${h.line}:${h.word}`));
const matchKey = (h) => `${h.file}:${h.line}:${h.word}`;
const newHits = hits.filter((h) => !known.has(matchKey(h)));
const knownHits = hits.filter((h) => known.has(matchKey(h)));
const ruledLegit = knownHits.filter((h) => ruled.get(matchKey(h))?.legitimate === true);
const unruled = knownHits.filter((h) => ruled.get(matchKey(h))?.legitimate !== true);

if (ruledLegit.length) {
  console.warn(`基线已存在的命中（已裁定为合法，不阻断）：${ruledLegit.length} 处`);
  for (const hit of ruledLegit) {
    console.warn(`  ${hit.file}:${hit.line} [${hit.word}] ${hit.key ?? hit.snippet}`);
  }
}

if (unruled.length) {
  console.warn(`基线已存在但尚未裁定的命中（待维护者拍板）：${unruled.length} 处`);
  for (const hit of unruled) {
    console.warn(`  ${hit.file}:${hit.line} [${hit.word}] ${hit.key ?? hit.snippet}`);
  }
}

if (newHits.length) {
  console.error(`分叉预警④ 阻断：schema 新增转换器相关字段 / 键名（${newHits.length} 处）：`);
  for (const hit of newHits) {
    console.error(`  ${hit.file}:${hit.line} [${hit.word}] ${hit.key ?? hit.snippet}`);
  }
  process.exit(1);
}

if (strict && knownHits.length) {
  console.error(`分叉预警④ 阻断（--strict）：基线已存在的转换器相关命中（${knownHits.length} 处）：`);
  for (const hit of knownHits) {
    console.error(`  ${hit.file}:${hit.line} [${hit.word}] ${hit.key ?? hit.snippet}`);
  }
  process.exit(1);
}

console.log('分叉预警④ 通过：未发现基线之外的新增转换器 schema 字段 / 键名。');
