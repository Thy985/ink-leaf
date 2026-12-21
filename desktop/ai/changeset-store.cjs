'use strict';
// D2 变更集持久化（WP5.1）：记录已经经编辑器流水线落入文档的 AI 修改批次。
// 与 tasks.json 并列的独立文件 <userDataDir>/changesets.json；不存凭据、不存正文文件、
// 不与 session.json / ai-provider.json 混存。文件读写由 main.cjs 注入（同一套
// enqueueRecovery + tmp/rename），本模块不碰文件系统，可在 Node 单测里用内存 read/write 直接跑。

const { ALLOWED_EXTENSIONS } = require('../files.cjs');

const CHANGESET_STORE_VERSION = 1;
// 上限只防膨胀：200 条记录、单批 50 条、单片段 4000 字、整文件 5 MB。
const CHANGESET_STORE_MAX = 200;
const CHANGESET_MAX_ENTRIES = 50;
const CHANGESET_FIELD_MAX = 4000;
const CHANGESET_INSTRUCTION_MAX = 4000;
const CHANGESET_LABEL_MAX = 100;
const CHANGESET_FILENAME_MAX = 200;
const CHANGESET_DOC_KEY_MAX = 2048;
const CHANGESET_PATH_MAX = 4096;
const CHANGESET_BLOCK_IDS_MAX = 100;
const CHANGESET_ID_MAX = 64;
const CHANGESET_FINGERPRINT_HASH_MAX = 200;
const CHANGESET_MAX_BYTES = 5 * 1024 * 1024;

const CHANGESET_ID_PATTERN = /^c_[a-z0-9]{6,40}$/;
const CHANGESET_TASK_ID_PATTERN = /^t_[a-z0-9]{6,40}$/;
const CHANGESET_SOURCES = new Set(['selection', 'review', 'task']);
const CHANGESET_MODES = new Set(['direct', 'confirmed']);
const CHANGESET_STATUSES = new Set(['applied', 'rolledBack']);

// 凭据字段显式拒绝（R13）：未知键校验之外再单独点名，错误文案更清楚。
// 注意不能按 /key/ 宽匹配——doc.docKey 是合法字段。
const CREDENTIAL_KEYS = new Set([
  'apikey', 'api_key', 'token', 'accesstoken', 'access_token', 'refreshtoken', 'refresh_token',
  'secret', 'password', 'authorization', 'credential', 'credentials', 'bearer',
]);

const RECORD_KEYS = ['id', 'version', 'doc', 'source', 'mode', 'instruction', 'scope', 'entries', 'fingerprint', 'taskId', 'status', 'createdAt', 'appliedAt', 'rolledBackAt'];
const DOC_KEYS = ['docKey', 'documentPath', 'filename'];
const ENTRY_KEYS = ['start', 'end', 'blockIds', 'original', 'suggested', 'label', 'truncated'];
const FINGERPRINT_KEYS = ['size', 'mtimeMs', 'hash', 'oversized'];
const PATCH_KEYS = ['status', 'rolledBackAt'];

function clip(value, max) {
  let text = String(value ?? '').slice(0, max);
  const last = text.charCodeAt(text.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
  return text;
}

function isoOrNull(value) {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString();
}

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`无效的${label}`);
}

function assertKnownKeys(value, allowed, label) {
  assertObject(value, label);
  for (const key of Object.keys(value)) {
    if (CREDENTIAL_KEYS.has(key.toLowerCase())) throw new Error(`变更集不得包含凭据字段：${key}`);
    if (!allowed.includes(key)) throw new Error(`变更集包含未知字段：${key}`);
  }
}

function validChangesetId(value) {
  if (typeof value !== 'string' || !CHANGESET_ID_PATTERN.test(value)) throw new Error('无效的变更集标识');
  return value;
}

function validChangesetDocKey(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > CHANGESET_DOC_KEY_MAX || /[\0]/.test(value)) throw new Error('无效的文档标识');
  return value;
}

// 与 preload 副本口径一致：不依赖 path.isAbsolute（跨平台判定会漂移），用路径前缀正则。
function isAbsoluteDocumentPath(value) {
  if (typeof value !== 'string' || !value || value.length > CHANGESET_PATH_MAX || /[\0]/.test(value)) return false;
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)) return false;
  // 与 ALLOWED_EXTENSIONS（.md / .markdown / .txt）同口径；用正则避免 path.extname 跨平台差异。
  return ALLOWED_EXTENSIONS.has(value.slice(value.lastIndexOf('.')).toLowerCase()) && /\.(?:md|markdown|txt)$/i.test(value);
}

function validScope(value) {
  if (value === undefined || value === null) return { document: true, folders: false };
  assertObject(value, '变更集范围');
  const out = { document: true, folders: false };
  for (const key of Object.keys(value)) {
    if (key !== 'document' && key !== 'folders') throw new Error('无效的变更集范围');
    if (typeof value[key] !== 'boolean') throw new Error('无效的变更集范围');
    out[key] = value[key];
  }
  if (!out.document && !out.folders) throw new Error('变更集范围不能为空');
  return out;
}

function validFingerprint(value) {
  if (value === undefined || value === null) return null;
  assertKnownKeys(value, FINGERPRINT_KEYS, '文档指纹');
  if (!Number.isInteger(value.size) || value.size < 0) throw new Error('无效的文档指纹');
  if (typeof value.mtimeMs !== 'number' || !Number.isFinite(value.mtimeMs) || value.mtimeMs < 0) throw new Error('无效的文档指纹');
  if (value.hash !== null && (typeof value.hash !== 'string' || value.hash.length > CHANGESET_FINGERPRINT_HASH_MAX)) throw new Error('无效的文档指纹');
  if (value.hash === null && value.oversized !== true) throw new Error('无效的文档指纹');
  const out = { size: value.size, mtimeMs: value.mtimeMs, hash: value.hash };
  if (value.oversized === true) out.oversized = true;
  return out;
}

function validDoc(value) {
  assertKnownKeys(value, DOC_KEYS, '变更集文档信息');
  const docKey = validChangesetDocKey(value.docKey);
  let documentPath = null;
  if (value.documentPath !== undefined && value.documentPath !== null) {
    if (!isAbsoluteDocumentPath(value.documentPath)) throw new Error('无效的变更集文档路径');
    documentPath = value.documentPath;
  }
  if (typeof value.filename !== 'string' || !value.filename.trim() || value.filename.trim().length > CHANGESET_FILENAME_MAX || /[\\/\0]/.test(value.filename)) throw new Error('无效的变更集文档名');
  return { docKey, documentPath, filename: value.filename.trim() };
}

function validEntry(value) {
  assertKnownKeys(value, ENTRY_KEYS, '变更集条目');
  if (!Number.isInteger(value.start) || value.start < 0 || value.start > Number.MAX_SAFE_INTEGER) throw new Error('变更集条目位置无效');
  if (!Number.isInteger(value.end) || value.end < value.start || value.end > Number.MAX_SAFE_INTEGER) throw new Error('变更集条目位置无效');
  if (typeof value.original !== 'string' || value.original.length > CHANGESET_FIELD_MAX) throw new Error('变更集条目原文无效');
  if (typeof value.suggested !== 'string' || value.suggested.length > CHANGESET_FIELD_MAX) throw new Error('变更集条目建议无效');
  if (!value.original && !value.suggested) throw new Error('变更集条目不能为空');
  const blockIds = [];
  if (value.blockIds !== undefined && value.blockIds !== null) {
    if (!Array.isArray(value.blockIds) || value.blockIds.length > CHANGESET_BLOCK_IDS_MAX) throw new Error('变更集条目块标识无效');
    for (const id of value.blockIds) {
      if (typeof id !== 'string' || !id || id.length > 100) throw new Error('变更集条目块标识无效');
      blockIds.push(id);
    }
  }
  let label = '';
  if (value.label !== undefined && value.label !== null) {
    if (typeof value.label !== 'string' || value.label.length > CHANGESET_LABEL_MAX) throw new Error('变更集条目标签无效');
    label = value.label;
  }
  if (value.truncated !== undefined && typeof value.truncated !== 'boolean') throw new Error('变更集条目截断标记无效');
  return { start: value.start, end: value.end, blockIds, original: value.original, suggested: value.suggested, label, truncated: value.truncated === true };
}

function validEntries(value) {
  if (!Array.isArray(value) || !value.length || value.length > CHANGESET_MAX_ENTRIES) throw new Error('变更集条目数量无效');
  return value.map(validEntry);
}

// 严格校验：桥接入参（preload 与主进程各一份副本，由一致性用例锁定）。
function validChangeset(input) {
  assertKnownKeys(input, RECORD_KEYS, '变更集记录');
  const id = validChangesetId(input.id);
  if (input.version !== CHANGESET_STORE_VERSION) throw new Error('无效的变更集版本');
  const doc = validDoc(input.doc);
  if (!CHANGESET_SOURCES.has(input.source)) throw new Error('无效的变更集来源');
  if (!CHANGESET_MODES.has(input.mode)) throw new Error('无效的变更集模式');
  if (typeof input.instruction !== 'string' || input.instruction.length > CHANGESET_INSTRUCTION_MAX) throw new Error('变更集指令摘要无效');
  const scope = validScope(input.scope);
  const entries = validEntries(input.entries);
  const fingerprint = validFingerprint(input.fingerprint);
  let taskId = null;
  if (input.taskId !== undefined && input.taskId !== null) {
    if (typeof input.taskId !== 'string' || !CHANGESET_TASK_ID_PATTERN.test(input.taskId)) throw new Error('无效的关联任务标识');
    taskId = input.taskId;
  }
  if (!CHANGESET_STATUSES.has(input.status)) throw new Error('无效的变更集状态');
  const createdAt = typeof input.createdAt === 'string' ? isoOrNull(input.createdAt) : null;
  if (!createdAt) throw new Error('无效的变更集时间');
  const appliedAt = input.appliedAt === undefined || input.appliedAt === null ? null : isoOrNull(input.appliedAt);
  if (input.appliedAt !== undefined && input.appliedAt !== null && !appliedAt) throw new Error('无效的变更集应用时间');
  const rolledBackAt = input.rolledBackAt === undefined || input.rolledBackAt === null ? null : isoOrNull(input.rolledBackAt);
  if (input.rolledBackAt !== undefined && input.rolledBackAt !== null && !rolledBackAt) throw new Error('无效的变更集回退时间');
  return {
    id,
    version: CHANGESET_STORE_VERSION,
    doc,
    source: input.source,
    mode: input.mode,
    instruction: input.instruction,
    scope,
    entries,
    fingerprint,
    taskId,
    status: input.status,
    createdAt,
    appliedAt,
    rolledBackAt,
  };
}

function validChangesetPatch(patch) {
  assertKnownKeys(patch, PATCH_KEYS, '变更集更新');
  if (!CHANGESET_STATUSES.has(patch.status)) throw new Error('无效的变更集状态');
  if (patch.rolledBackAt !== undefined && patch.rolledBackAt !== null && !isoOrNull(patch.rolledBackAt)) throw new Error('无效的变更集回退时间');
  return patch;
}

// 读盘 sanitize：坏记录整条丢弃，不修正成另一个值；只有展示类字段按上限截断并如实标 truncated。
function sanitizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!ENTRY_KEYS.includes(key)) return null;
  }
  if (!Number.isInteger(raw.start) || raw.start < 0 || raw.start > Number.MAX_SAFE_INTEGER) return null;
  if (!Number.isInteger(raw.end) || raw.end < raw.start || raw.end > Number.MAX_SAFE_INTEGER) return null;
  if (typeof raw.original !== 'string' || typeof raw.suggested !== 'string') return null;
  let truncated = raw.truncated === true;
  let original = raw.original;
  let suggested = raw.suggested;
  if (original.length > CHANGESET_FIELD_MAX) { original = clip(original, CHANGESET_FIELD_MAX); truncated = true; }
  if (suggested.length > CHANGESET_FIELD_MAX) { suggested = clip(suggested, CHANGESET_FIELD_MAX); truncated = true; }
  if (!original && !suggested) return null;
  const blockIds = [];
  if (raw.blockIds !== undefined && raw.blockIds !== null) {
    if (!Array.isArray(raw.blockIds) || raw.blockIds.length > CHANGESET_BLOCK_IDS_MAX) return null;
    for (const id of raw.blockIds) {
      if (typeof id !== 'string' || !id || id.length > 100) return null;
      blockIds.push(id);
    }
  }
  const label = typeof raw.label === 'string' ? clip(raw.label, CHANGESET_LABEL_MAX) : '';
  return { start: raw.start, end: raw.end, blockIds, original, suggested, label, truncated };
}

function sanitizeChangeset(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  try { assertKnownKeys(entry, RECORD_KEYS, '变更集记录'); } catch { return null; }
  let id;
  try { id = validChangesetId(entry.id); } catch { return null; }
  if (entry.version !== CHANGESET_STORE_VERSION) return null;
  let doc;
  try {
    const raw = entry.doc;
    assertKnownKeys(raw, DOC_KEYS, '变更集文档信息');
    const docKey = validChangesetDocKey(raw.docKey);
    let documentPath = null;
    if (raw.documentPath !== undefined && raw.documentPath !== null) {
      if (!isAbsoluteDocumentPath(raw.documentPath)) return null;
      documentPath = raw.documentPath;
    }
    if (typeof raw.filename !== 'string' || !raw.filename.trim() || /[\\/\0]/.test(raw.filename)) return null;
    doc = { docKey, documentPath, filename: clip(raw.filename.trim(), CHANGESET_FILENAME_MAX) };
  } catch { return null; }
  if (!CHANGESET_SOURCES.has(entry.source) || !CHANGESET_MODES.has(entry.mode)) return null;
  if (typeof entry.instruction !== 'string') return null;
  let scope;
  try { scope = validScope(entry.scope); } catch { return null; }
  if (!Array.isArray(entry.entries)) return null;
  const entries = [];
  for (const raw of entry.entries.slice(0, CHANGESET_MAX_ENTRIES)) {
    const item = sanitizeEntry(raw);
    if (item) entries.push(item);
  }
  if (!entries.length) return null;
  let fingerprint;
  try { fingerprint = validFingerprint(entry.fingerprint); } catch { return null; }
  let taskId = null;
  if (entry.taskId !== undefined && entry.taskId !== null) {
    if (typeof entry.taskId !== 'string' || !CHANGESET_TASK_ID_PATTERN.test(entry.taskId)) return null;
    taskId = entry.taskId;
  }
  if (!CHANGESET_STATUSES.has(entry.status)) return null;
  const createdAt = typeof entry.createdAt === 'string' ? isoOrNull(entry.createdAt) : null;
  if (!createdAt) return null;
  let appliedAt = null;
  if (entry.appliedAt !== undefined && entry.appliedAt !== null) {
    appliedAt = isoOrNull(entry.appliedAt);
    if (!appliedAt) return null;
  }
  let rolledBackAt = null;
  if (entry.rolledBackAt !== undefined && entry.rolledBackAt !== null) {
    rolledBackAt = isoOrNull(entry.rolledBackAt);
    if (!rolledBackAt) return null;
  }
  return {
    id,
    version: CHANGESET_STORE_VERSION,
    doc,
    source: entry.source,
    mode: entry.mode,
    instruction: clip(entry.instruction, CHANGESET_INSTRUCTION_MAX),
    scope,
    entries,
    fingerprint,
    taskId,
    status: entry.status,
    createdAt,
    appliedAt,
    rolledBackAt,
  };
}

function byCreatedDesc(a, b) { return Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id); }

function storeBytes(list) {
  return Buffer.byteLength(JSON.stringify({ version: CHANGESET_STORE_VERSION, changesets: list }), 'utf8');
}

// 排序、去重、条数上限，再按整文件 5 MB 上限淘汰：先淘汰最旧 rolledBack，仍超再淘汰最旧 applied。
function trimChangesets(state, { maxBytes = CHANGESET_MAX_BYTES } = {}) {
  // 先去重（保留输入顺序里第一条，与 task-store 口径一致），再按时间排序。
  const seen = new Set();
  const list = [];
  for (const item of state.changesets) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    list.push(item);
  }
  list.sort(byCreatedDesc);
  while (list.length > CHANGESET_STORE_MAX) list.pop();
  while (list.length && storeBytes(list) > maxBytes) {
    let index = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].status === 'rolledBack') { index = i; break; }
    }
    if (index === -1) index = list.length - 1;
    list.splice(index, 1);
  }
  return { version: CHANGESET_STORE_VERSION, changesets: list };
}

function sanitizeChangesets(data, options = {}) {
  const empty = { version: CHANGESET_STORE_VERSION, changesets: [] };
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.changesets)) return empty;
  const list = [];
  for (const entry of data.changesets) {
    const record = sanitizeChangeset(entry);
    if (record) list.push(record);
  }
  return trimChangesets({ version: CHANGESET_STORE_VERSION, changesets: list }, options);
}

function cloneChangeset(c) {
  return {
    id: c.id,
    version: c.version,
    doc: { ...c.doc },
    source: c.source,
    mode: c.mode,
    instruction: c.instruction,
    scope: { ...c.scope },
    entries: c.entries.map((entry) => ({ ...entry, blockIds: [...entry.blockIds] })),
    fingerprint: c.fingerprint ? { ...c.fingerprint } : null,
    taskId: c.taskId,
    status: c.status,
    createdAt: c.createdAt,
    appliedAt: c.appliedAt,
    rolledBackAt: c.rolledBackAt,
  };
}

function cloneChangesets(state) {
  return { version: CHANGESET_STORE_VERSION, changesets: state.changesets.map(cloneChangeset) };
}

function createChangesetStore({ read, write, now = () => Date.now() }) {
  if (typeof read !== 'function' || typeof write !== 'function') throw new TypeError('createChangesetStore 需要 read 与 write');
  let data = { version: CHANGESET_STORE_VERSION, changesets: [] };
  let loading = null;
  let loaded = false;
  // 读不出来时禁止写：否则下一次写入会把无法读取的原文件整体替换掉。
  let degraded = false;
  let chain = Promise.resolve();

  async function ensure() {
    if (loaded) return data;
    if (loading) return loading;
    loading = (async () => {
      try {
        data = sanitizeChangesets(await read());
        degraded = false;
        loaded = true;
      } catch {
        degraded = true;
        data = { version: CHANGESET_STORE_VERSION, changesets: [] };
      } finally {
        loading = null;
      }
      return data;
    })();
    return loading;
  }

  function mutate(fn) {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  }

  // 先落盘再改内存：写失败时内存保持旧值，列表与磁盘不会各说一套。
  async function persist(next) {
    if (degraded) throw new Error('变更集历史无法读取，本次不写入，避免覆盖原文件');
    const trimmed = trimChangesets(next);
    await write(trimmed);
    data = trimmed;
  }

  async function addChangeset(input) {
    const record = validChangeset(input);
    await ensure();
    if (data.changesets.some((item) => item.id === record.id)) throw new Error('变更集标识已存在');
    const next = cloneChangesets(data);
    next.changesets.unshift(cloneChangeset(record));
    await persist(next);
    return cloneChangeset(record);
  }

  async function updateChangeset(id, patch) {
    const checkedId = validChangesetId(id);
    const checkedPatch = validChangesetPatch(patch);
    await ensure();
    const index = data.changesets.findIndex((item) => item.id === checkedId);
    if (index === -1) return null;
    const next = cloneChangesets(data);
    const current = next.changesets[index];
    if (checkedPatch.status === 'rolledBack') {
      current.status = 'rolledBack';
      current.rolledBackAt = isoOrNull(checkedPatch.rolledBackAt) || new Date(now()).toISOString();
    } else {
      current.status = 'applied';
      current.rolledBackAt = null;
    }
    await persist(next);
    return cloneChangeset(data.changesets.find((item) => item.id === checkedId));
  }

  async function list({ docKey } = {}) {
    await ensure();
    const all = cloneChangesets(data).changesets;
    if (typeof docKey === 'string') return all.filter((item) => item.doc.docKey === docKey);
    return all;
  }

  return {
    load: ensure,
    add: (input) => mutate(() => addChangeset(input)),
    update: (id, patch) => mutate(() => updateChangeset(id, patch)),
    list,
  };
}

module.exports = {
  CHANGESET_STORE_VERSION,
  CHANGESET_STORE_MAX,
  CHANGESET_MAX_ENTRIES,
  CHANGESET_FIELD_MAX,
  CHANGESET_INSTRUCTION_MAX,
  CHANGESET_LABEL_MAX,
  CHANGESET_FILENAME_MAX,
  CHANGESET_MAX_BYTES,
  CHANGESET_ID_PATTERN,
  validChangesetId,
  validChangesetDocKey,
  validChangeset,
  validChangesetPatch,
  sanitizeEntry,
  sanitizeChangeset,
  sanitizeChangesets,
  trimChangesets,
  cloneChangeset,
  createChangesetStore,
};