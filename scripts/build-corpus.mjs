// 语料快照构建器（0.17 地基）。
// 契约见 tests/corpus/README.md：清单是唯一事实来源，这里只做校验与快照，不改写任何语料。
// 严格模式是门禁口径（200 份 + 覆盖达标 + 无 PII 命中）；--allow-partial 仅供开发期自测，门禁不认。
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBlocks } from '../web/model.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const corpusDir = path.join(root, 'tests', 'corpus');
const args = process.argv.slice(2);
const allowPartial = args.includes('--allow-partial');
const outIndex = args.indexOf('--out');
const outPath = outIndex >= 0 && args[outIndex + 1]
  ? path.resolve(args[outIndex + 1])
  : path.join(corpusDir, 'corpus.json');

const REQUIRED_TOTAL = 200;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_TOTAL_BYTES = 6 * 1024 * 1024;

const CATEGORIES = new Set([
  'table-large', 'table-align', 'table-edge', 'list-nested', 'list-task',
  'math-block', 'math-inline', 'code-fence', 'code-indented', 'html-block',
  'quote', 'heading', 'heading-setext', 'footnote', 'linkdef', 'hr',
  'mixed-cjk-latin', 'inline-marks', 'emphasis-nesting', 'autolink', 'image',
  'wikilink', 'entity-escape', 'unicode', 'long-paragraph', 'deep-nesting',
  'blank-heavy', 'frontmatter', 'crlf',
]);

const COVERAGE = [
  { key: 'table-large', min: 10 },
  { key: 'list-nested', min: 15 },
  { key: 'math-block', min: 8 },
  { key: 'math-inline', min: 8 },
  { key: 'code-fence', min: 15 },
  { key: 'code-indented', min: 5 },
  { key: 'mixed-cjk-latin', min: 25 },
];

const LICENSES = new Set([
  'MIT', 'Apache-2.0', 'BSD-3-Clause', 'CC0-1.0', 'CC-BY-4.0', 'CC-BY-SA-4.0',
  'Unlicense', 'public-domain',
]);

// 2026-12-24 维护者裁定：本版许可范围维持 MIT / Apache-2.0 / CC0-1.0 三种。
// 上面是结构上认识的 SPDX 清单，本集合才是默认门禁口径——扩范围要先经维护者确认，
// 再显式加 --allow-other-licenses（开发期自测用，门禁不认）。
const RULED_LICENSES = new Set(['MIT', 'Apache-2.0', 'CC0-1.0']);
const allowOtherLicenses = args.includes('--allow-other-licenses');

// retrievedAt 必须是真实存在的日历日，且不得晚于今天：抓取日期是来源可复核的一部分，
// 写成未来日期或 2026-02-30 这类不存在的日期，等于把来源信息变成噪声。
function isRealDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
const now = new Date();
const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

// 保留域：文档里用来举例的假地址不算个人信息。
const RESERVED_DOMAINS = /(?:^|\.)(?:example\.(?:com|org|net)|example|localhost|invalid|test)$/i;

const PII = [
  { name: 'EMAIL', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    keep: (m) => RESERVED_DOMAINS.test(m.split('@')[1] || '') },
  { name: 'PHONE', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { name: 'IDCARD', re: /(?<!\d)\d{17}[\dXx](?!\d)/g },
  { name: 'SECRET', re: /sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: 'URLCRED', re: /https?:\/\/[^/\s:@]+:[^/\s@]+@/g },
];

const errors = [];
const fail = (id, message) => errors.push(`[${id}] ${message}`);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function structuralCheck(id, text, categories) {
  const blocks = parseBlocks(text);
  if (!blocks.some((b) => b.type !== 'blank')) { fail(id, '解析结果里没有任何非空块'); return; }
  const lines = text.split('\n');
  const need = (cat, ok, hint) => { if (categories.includes(cat) && !ok) fail(id, `声明了 ${cat}，但${hint}`); };

  need('table-large',
    blocks.some((b) => b.type === 'table' && b.raw.split('\n').length >= 8
      && b.raw.split('\n')[0].split('|').filter((c) => c.trim() !== '').length >= 4),
    '没有找到「行数 ≥ 8 且表头单元格 ≥ 4」的表格块');
  need('math-block', blocks.some((b) => b.type === 'math'), '没有 math 块');
  need('math-inline', /(?<!\$)\$[^$\n]+\$(?!\$)/.test(text), '没有行内 $…$');
  need('code-fence', blocks.some((b) => b.type === 'code' && b.style !== 'indented'), '没有围栏代码块');
  need('code-indented', blocks.some((b) => b.type === 'code' && b.style === 'indented'), '没有缩进式代码块');
  need('list-nested',
    lines.some((l) => /^ {2,}\s*(?:[-*+]|\d+[.)])\s/.test(l)) && lines.some((l) => /^ {4,}\s*(?:[-*+]|\d+[.)])\s/.test(l)),
    '没有同时出现缩进 ≥ 2 与 ≥ 4 的列表行');
  need('mixed-cjk-latin',
    lines.some((l) => /[\u3400-\u9fff]/.test(l) && /[A-Za-z]/.test(l)),
    '没有同时含中日韩字符与拉丁字母的行');
}

function piiScan(id, text) {
  for (const { name, re, keep } of PII) {
    const hits = [...text.matchAll(re)].map((m) => m[0]).filter((m) => !(keep && keep(m)));
    if (hits.length) fail(id, `PII/密钥扫描命中 ${name}（${hits.length} 处），必须脱敏为 <REDACTED-${name}> 后再入库`);
  }
}

const manifestRaw = await readFile(path.join(corpusDir, 'MANIFEST.json'), 'utf8').catch(() => null);
if (!manifestRaw) { console.error('缺少 tests/corpus/MANIFEST.json'); process.exit(1); }
let manifest;
try { manifest = JSON.parse(manifestRaw); } catch (e) { console.error(`MANIFEST.json 不是合法 JSON：${e.message}`); process.exit(1); }

const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];
if (!entries.length) { console.error('MANIFEST.json 没有 entries'); process.exit(1); }

const seenIds = new Set();
const seenFiles = new Set();
const snapshot = [];
const categoryCount = new Map();
const originCount = new Map();
const licenseCount = new Map();
const sourceKindCount = new Map();
let publicMixed = 0;
let networkMixed = 0;
let totalBytes = 0;

for (const entry of entries) {
  const id = String(entry?.id ?? '');
  if (!/^[0-9]{3}-[a-z0-9-]+$/.test(id)) { fail(id || '(空 id)', 'id 不符合 ^[0-9]{3}-[a-z0-9-]+$'); continue; }
  if (seenIds.has(id)) { fail(id, 'id 重复'); continue; }
  seenIds.add(id);

  const rel = String(entry?.file ?? '');
  if (rel !== `md/${id}.md`) { fail(id, `file 必须是 md/${id}.md，实际为 ${rel || '(空)'}`); continue; }
  if (seenFiles.has(rel)) { fail(id, 'file 重复'); continue; }
  seenFiles.add(rel);

  const buf = await readFile(path.join(corpusDir, rel)).catch(() => null);
  if (!buf) { fail(id, '语料文件不存在'); continue; }
  totalBytes += buf.length;
  if (buf.length > MAX_FILE_BYTES) fail(id, `超过单份上限 ${MAX_FILE_BYTES} 字节`);
  if (buf.length === 0) { fail(id, '空文件'); continue; }
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) fail(id, '含 BOM，语料禁止 BOM');
  if (buf.includes(0x00)) fail(id, '含 NUL 字节，不是文本');

  const declared = entry.lineEnding === 'crlf' ? 'crlf' : 'lf';
  if (entry.lineEnding !== undefined && entry.lineEnding !== 'lf' && entry.lineEnding !== 'crlf') fail(id, 'lineEnding 只能是 lf 或 crlf');
  const hasCr = buf.includes(0x0d);
  if (declared === 'crlf' && !hasCr) fail(id, '声明 crlf 但文件没有 CR');
  if (declared === 'lf' && hasCr) fail(id, '声明 lf 但文件含 CR');

  const digest = sha256(buf);
  if (entry.sha256 !== digest) fail(id, `sha256 不匹配（清单 ${entry.sha256}，实际 ${digest}）`);
  if (entry.bytes !== buf.length) fail(id, `bytes 不匹配（清单 ${entry.bytes}，实际 ${buf.length}）`);

  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { fail(id, '不是合法 UTF-8'); continue; }

  if (entry.origin !== 'public' && entry.origin !== 'synthetic') fail(id, 'origin 只能是 public 或 synthetic');
  if (!LICENSES.has(entry.license)) fail(id, `许可 ${entry.license} 不在允许清单内`);
  else if (!RULED_LICENSES.has(entry.license) && !allowOtherLicenses) {
    fail(id, `许可 ${entry.license} 超出本版裁定范围（MIT / Apache-2.0 / CC0-1.0）；扩范围需维护者确认后显式加 --allow-other-licenses`);
  }
  if (entry.origin === 'public') {
    // 来源可复核：公开件必须给 https 来源 URL（http 会被中间人改写，不算可复核来源）。
    if (!/^https:\/\//.test(String(entry.sourceUrl ?? ''))) fail(id, '公开语料必须给 https 的 sourceUrl');
    // 来源种类必须显式声明：dependency-tree = 取自锁定依赖树里的上游文档；network = 从网络抓取。
    // 不声明就只能靠 source 文案里有没有版本号去猜，来源复核会变成人肉活。
    if (entry.sourceKind !== 'dependency-tree' && entry.sourceKind !== 'network') {
      fail(id, '公开语料必须声明 sourceKind（dependency-tree 或 network）');
    } else {
      sourceKindCount.set(entry.sourceKind, (sourceKindCount.get(entry.sourceKind) ?? 0) + 1);
    }
  } else {
    if (String(entry.sourceUrl ?? '').trim() !== '') fail(id, '合成语料的 sourceUrl 必须留空，不得冒充公开来源');
    if (entry.sourceKind !== undefined) fail(id, '合成语料不得声明 sourceKind');
  }
  if (!isRealDate(entry.retrievedAt)) fail(id, 'retrievedAt 必须是真实存在的 YYYY-MM-DD 日期');
  else if (String(entry.retrievedAt) > todayStr) fail(id, `retrievedAt（${entry.retrievedAt}）晚于今天（${todayStr}），抓取日期不能是未来`);
  if (!String(entry.source ?? '').trim()) fail(id, 'source 不能为空');

  originCount.set(entry.origin, (originCount.get(entry.origin) ?? 0) + 1);
  licenseCount.set(entry.license, (licenseCount.get(entry.license) ?? 0) + 1);

  const categories = Array.isArray(entry.categories) ? entry.categories : [];
  if (!categories.length) fail(id, 'categories 至少一项');
  for (const c of categories) {
    if (!CATEGORIES.has(c)) fail(id, `未知分类 ${c}`);
    else categoryCount.set(c, (categoryCount.get(c) ?? 0) + 1);
  }
  if (entry.origin === 'public' && categories.includes('mixed-cjk-latin')) {
    publicMixed += 1;
    if (entry.sourceKind === 'network') networkMixed += 1;
  }

  const redactionMarks = (text.match(/<REDACTED-[A-Z]+>/g) ?? []).length;
  if ((entry.redactions ?? 0) !== redactionMarks) fail(id, `redactions（${entry.redactions ?? 0}）与正文中 <REDACTED-*> 出现次数（${redactionMarks}）不一致`);

  piiScan(id, text);
  structuralCheck(id, text, categories);
  snapshot.push({ id, text });
}

if (totalBytes > MAX_TOTAL_BYTES) errors.push(`[全局] 语料总字节 ${totalBytes} 超过上限 ${MAX_TOTAL_BYTES}`);

if (!allowPartial) {
  if (entries.length !== REQUIRED_TOTAL) errors.push(`[全局] 语料必须是 ${REQUIRED_TOTAL} 份，实际 ${entries.length} 份`);
  for (const { key, min } of COVERAGE) {
    const have = categoryCount.get(key) ?? 0;
    if (have < min) errors.push(`[覆盖] ${key} 只有 ${have} 份，下限 ${min} 份`);
  }
}

if (errors.length) {
  console.error(`语料校验失败（${errors.length} 项）：`);
  for (const line of errors.slice(0, 60)) console.error(`  ${line}`);
  if (errors.length > 60) console.error(`  …… 另有 ${errors.length - 60} 项`);
  process.exit(1);
}

await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, JSON.stringify({ version: 1, count: snapshot.length, entries: snapshot }), 'utf8');
console.log(`语料快照已生成：${snapshot.length} 份，${totalBytes} 字节 → ${outPath}`);
console.log(`覆盖：${[...categoryCount.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' ')}`);
// 来源与许可小结：随证据包一起留档，供发布记录直接引用（不必再手工数一遍清单）。
console.log(`来源：${[...originCount.entries()].map(([k, v]) => `${k}=${v}`).join(' ')}（公开件 sourceUrl 全部 https、retrievedAt 全部不晚于 ${todayStr}）`);
console.log(`公开件来源种类：${[...sourceKindCount.entries()].map(([k, v]) => `${k}=${v}`).join(' ')}`);
console.log(`许可：${[...licenseCount.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' ')}`);
console.log(`公开件中 mixed-cjk-latin=${publicMixed} 份，其中网络抓取的真实中英混排文档=${networkMixed} 份（覆盖缺口见 tests/corpus/README.md 第 7 节）`);
if (allowPartial) console.log('注意：--allow-partial 产物不具门禁效力。');
if (allowOtherLicenses) console.log('注意：--allow-other-licenses 产物超出本版裁定许可范围，不具门禁效力。');
