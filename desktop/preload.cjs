'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const ACTIONS = new Set(['restore', 'open', 'new', 'save', 'saveAs', 'close', 'openPending', 'folderAdd', 'folderScan', 'folderOpen', 'folderRename', 'folderCreate', 'folderRemove', 'search']);
function validAction(action) { if (typeof action !== 'string' || !ACTIONS.has(action)) throw new Error('未知桌面操作'); return action; }
function validParams(params) {
  if (params === undefined || params === null) return null;
  if (typeof params !== 'object' || Array.isArray(params)) throw new Error('无效的操作参数');
  return params;
}
// Image and export requests travel on their own channels with their own validation, so the
// document pipeline's snapshot contract stays untouched.
function validImagePath(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\0\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error('无效的图片路径');
  return value;
}
function validExportHtml(value) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value, 'utf8') > 10 * 1024 * 1024) throw new Error('导出内容超过 10 MB 限制');
  return value;
}
// 与 main.cjs 的 validExportDocxHtml 同一口径；两处副本由 tests/docx-bridge.test.cjs 锁定。
function validExportDocxHtml(value) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value, 'utf8') > 10 * 1024 * 1024) throw new Error('导出内容超过 10 MB 限制');
  return value;
}
// 与 desktop/pdf-export.cjs 的 normalizePdfOptions 同一口径的逐字副本（沙箱里 require 不到本地模块）；
// 未知键拒绝、枚举与布尔严格校验、缺失取默认。两处结论由 tests/pdf-bridge.test.cjs 锁定。
const PDF_OPTION_ENUMS = { paper: new Set(['A4', 'Letter', 'A3', 'B5']), orientation: new Set(['portrait', 'landscape']), margin: new Set(['narrow', 'normal', 'wide']) };
const PDF_OPTION_BOOLEANS = ['header', 'pageNumbers', 'outline', 'avoidBreaks'];
const PDF_OPTION_KEYS = [...Object.keys(PDF_OPTION_ENUMS), ...PDF_OPTION_BOOLEANS];
const PDF_OPTION_DEFAULTS = { paper: 'A4', orientation: 'portrait', margin: 'normal', header: false, pageNumbers: false, outline: false, avoidBreaks: true };
// 未知键名会进错误文案再进 toast：键名来自渲染层，长度必须先收住。
function pdfOptionKeyLabel(key) { return typeof key === 'string' && key.length <= 40 ? `：${key}` : ''; }
function validPdfExportOptions(value) {
  if (value === undefined || value === null) return { ...PDF_OPTION_DEFAULTS };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的 PDF 导出选项');
  const options = { ...PDF_OPTION_DEFAULTS };
  for (const key of Object.keys(value)) {
    if (!PDF_OPTION_KEYS.includes(key)) throw new Error(`未知的 PDF 导出选项${pdfOptionKeyLabel(key)}`);
    const item = value[key];
    if (PDF_OPTION_ENUMS[key]) {
      if (typeof item !== 'string' || !PDF_OPTION_ENUMS[key].has(item)) throw new Error(`无效的 PDF 导出选项${pdfOptionKeyLabel(key)}`);
      options[key] = item;
      continue;
    }
    if (typeof item !== 'boolean') throw new Error(`无效的 PDF 导出选项${pdfOptionKeyLabel(key)}`);
    options[key] = item;
  }
  return options;
}
const PASTE_IMAGE_MIME = /^image\/(png|jpeg|gif|webp|bmp|avif)$/;
// Clipboard bytes arrive as ArrayBuffer/TypedArray; anything else or oversized data is
// rejected before it ever reaches the main process.
function validImageBytes(value) {
  const view = value instanceof ArrayBuffer ? new Uint8Array(value) : (ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : null);
  if (!view || !view.byteLength) throw new Error('无效的图片数据');
  if (view.byteLength > 5 * 1024 * 1024) throw new Error('图片超过 5 MB 限制');
  return view;
}
function validImageMime(value) {
  if (typeof value !== 'string' || !PASTE_IMAGE_MIME.test(value)) throw new Error('不支持的图片类型');
  return value;
}
// 选图对话框：渲染层只说「是否多选」，路径由主进程对话框产生，绝不由渲染层传入。
function validImagePickMultiple(value) {
  if (typeof value !== 'boolean') throw new Error('无效的图片选择参数');
  return value;
}
// 灯箱「另存为…」只写 PNG；上限跟导出文件一致（10 MB），主进程还会复核 PNG 魔数。
function validPngExportBytes(value) {
  const view = value instanceof ArrayBuffer ? new Uint8Array(value) : (ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : null);
  if (!view || !view.byteLength) throw new Error('无效的图片数据');
  if (view.byteLength > 10 * 1024 * 1024) throw new Error('导出图片超过 10 MB 限制');
  return view;
}
// AI request payload validation: strings only, bounded length, never objects.
// 上限与桌面文档上限（MAX_TEXT，10 MB）对齐；更大的文档由后端按 CONTEXT_LIMITS 截断，而不是直接拒绝。
const AI_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

function validAiText(value, max = 64000) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('无效的 AI 请求内容');
  if (value.length > max) throw new Error('AI 请求内容超过长度限制');
  return value;
}
function validAiAction(value) {
  if (typeof value !== 'string' || !/^(rewrite|condense|expand|explain|logic)$/.test(value)) throw new Error('无效的 AI 操作类型');
  return value;
}
function validAiDocument(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的文档数据');
  if (typeof value.text !== 'string' || typeof value.filename !== 'string') throw new Error('无效的文档数据');
  if (Buffer.byteLength(value.text, 'utf8') > AI_DOCUMENT_MAX_BYTES) throw new Error('文档内容超过 AI 处理限制');
  return { text: value.text, filename: value.filename.slice(0, 200) };
}
// 链接查询：只允许 title / filename / broken 三个字段，字符串有长度上限。
// 范围本身由主进程按已导入文件夹固定，这里只挡住形状不对的请求。
function validLinkQuery(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的链接查询参数');
  const out = {};
  for (const key of ['title', 'filename']) {
    const raw = value[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string' || raw.length > 200) throw new Error('无效的链接查询参数');
    out[key] = raw;
  }
  if (value.broken !== undefined) {
    if (typeof value.broken !== 'boolean') throw new Error('无效的链接查询参数');
    out.broken = value.broken;
  }
  return out;
}
// 多文档问答（功能 7）：问题 ≤4000；范围只认当前文档布尔 + 已导入文件夹标识数组。
// 形状口径与 desktop/ai/scope.cjs 的 validateMultidocQuestion / validateMultidocScope
// 一致，两处结论由 tests/scope.test.cjs 的一致性用例锁定。文件夹是否已导入由主进程白名单复核。
const MULTIDOC_FOLDERS_MAX = 50;
const MULTIDOC_FOLDER_ENTRY_MAX = 1024;
function validMultidocQuestion(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请输入问题');
  const question = value.trim();
  if (question.length > 4000) throw new Error('问题超过 4000 字限制');
  return question;
}
function validMultidocScope(value) {
  if (value === undefined || value === null) throw new Error('请选择问答范围');
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的问答范围');
  const out = { document: false, folders: [] };
  for (const key of Object.keys(value)) {
    if (key === 'document') {
      if (typeof value.document !== 'boolean') throw new Error('无效的问答范围');
      out.document = value.document;
    } else if (key === 'folders') {
      if (!Array.isArray(value.folders)) throw new Error('无效的问答范围');
      if (value.folders.length > MULTIDOC_FOLDERS_MAX) throw new Error('选择的文件夹数量过多');
      const seen = new Set();
      out.folders = [];
      for (const entry of value.folders) {
        if (typeof entry !== 'string' || !entry.trim()) throw new Error('无效的问答范围');
        if (entry.length > MULTIDOC_FOLDER_ENTRY_MAX) throw new Error('文件夹标识过长');
        const trimmed = entry.trim();
        if (seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.folders.push(trimmed);
      }
    } else {
      throw new Error('无效的问答范围');
    }
  }
  if (!out.document && out.folders.length === 0) throw new Error('请至少选择一个问答范围');
  return out;
}
// 功能 8 / 9：生成要求与整理模式。形状口径与 desktop/ai/scope.cjs 的
// validateDraftPrompt / validateOrganizeMode 一致，两处结论由 tests/scope.test.cjs
// 的一致性用例锁定。范围复用 validMultidocScope（当前文档 + 已导入文件夹，同一意图）。
const DRAFT_PROMPT_MAX = 4000;
const ORGANIZE_MODES = ['structure', 'card', 'outline'];
function validDraftPrompt(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请描述想生成的文档内容');
  const prompt = value.trim();
  if (prompt.length > DRAFT_PROMPT_MAX) throw new Error('生成要求超过 4000 字限制');
  return prompt;
}
function validOrganizeMode(value) {
  if (typeof value !== 'string' || !ORGANIZE_MODES.includes(value)) throw new Error('无效的整理方式');
  return value;
}
function validSearchQuery(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请输入搜索关键词');
  if (value.length > 200) throw new Error('搜索关键词过长');
  return value;
}
function validSearchOptions(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的搜索选项');
  const options = {};
  if (typeof value.caseSensitive === 'boolean') options.caseSensitive = value.caseSensitive;
  if (typeof value.regex === 'boolean') options.regex = value.regex;
  return options;
}
// 多轮对话历史：只接受 user/assistant 纯文本，条数与单条长度都设上限。
function validAiHistory(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('无效的对话历史');
  return value.slice(-20).map((item) => {
    if (!item || typeof item !== 'object') throw new Error('无效的对话历史');
    const role = item.role === 'user' || item.role === 'assistant' ? item.role : null;
    const content = typeof item.content === 'string' ? item.content : '';
    if (!role || !content.trim()) throw new Error('无效的对话历史');
    return { role, content: content.slice(0, 4000) };
  });
}
function validProviderConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的 AI 配置');
  const config = {};
  if (typeof value.name === 'string') config.name = value.name.slice(0, 100);
  if (typeof value.baseUrl === 'string') { config.baseUrl = value.baseUrl.slice(0, 2048); if (!/^https?:\/\//i.test(config.baseUrl)) throw new Error('AI 服务地址必须是 HTTP(S) URL'); }
  if (typeof value.model === 'string') config.model = value.model.slice(0, 100);
  if (typeof value.apiKey === 'string') config.apiKey = value.apiKey.slice(0, 500);
  if (typeof value.maxTokens === 'number') config.maxTokens = Math.min(Math.max(1, Math.floor(value.maxTokens)), 8192);
  return config;
}
// 更新安装包信息只接受 https 地址（回环 http 仅用于本地测试源）；落地路径由主进程决定，渲染层不能指定。
function validUpdateAsset(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的安装包信息');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200) throw new Error('无效的安装包名称');
  // 与主进程保持一致：https 任意地址；http 仅限回环（本地测试 / 自建源）。
  if (typeof value.url !== 'string' || value.url.length > 2048 || (!/^https:\/\//i.test(value.url) && !/^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d{1,5})?(?:\/|$)/i.test(value.url))) throw new Error('无效的安装包地址');
  if (value.size !== undefined && typeof value.size !== 'number') throw new Error('无效的安装包大小');
  if (value.digest !== undefined && (typeof value.digest !== 'string' || value.digest.length > 200)) throw new Error('无效的安装包校验值');
  return { name: value.name, url: value.url, size: value.size, digest: value.digest };
}
function validUpdateFilePath(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\0]/.test(value)) throw new Error('无效的文件路径');
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)) throw new Error('无效的文件路径');
  return value;
}
// 任务运行时（17C）。沙箱 preload 只能 require electron 自带模块，不能 require 本地文件，
// 所以这里与 desktop/ai/task-runtime.cjs 各写一份；两处口径由 tests/task-runtime.test.cjs 的
// 一致性用例锁定（同一组输入两边结论必须相同），不让它们悄悄漂移。
const TASK_GOAL_MAX = 4000;
const TASK_ID_PATTERN = /^t_[a-z0-9]{6,40}$/;
const TASK_EVENT_TYPES = new Set(['step-start', 'step-end', 'done', 'error', 'cancelled']);
const TASK_OUTCOMES = new Set(['ok', 'rejected', 'error']);
// 与 parseReviewItems 同口径（四个字段都截到 2000，至少有原文或建议之一）。
const TASK_ITEM_FIELD_MAX = 2000;
function validTaskGoal(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请输入任务目标');
  if (value.length > TASK_GOAL_MAX) throw new Error('任务目标超过 4000 字限制');
  return value;
}
function validTaskScope(value) {
  if (value === undefined || value === null) return { document: true, folders: false };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的任务范围');
  const out = { document: true, folders: false };
  for (const key of Object.keys(value)) {
    if (key !== 'document' && key !== 'folders') throw new Error('无效的任务范围');
    if (typeof value[key] !== 'boolean') throw new Error('无效的任务范围');
    out[key] = value[key];
  }
  if (!out.document && !out.folders) throw new Error('任务范围不能为空');
  return out;
}
function validTaskId(value) {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value)) throw new Error('无效的任务标识');
  return value;
}
// WP5.5：任务归属文件夹（可选）。undefined 放行旧行为；null 明确不归属；
// 字符串只做类型/长度/NUL 校验，是否已导入由主进程按 sessionState 复核。
// 与 desktop/ai/task-runtime.cjs 的 validTaskFolder 同口径，由单测一致性用例锁定。
const TASK_FOLDER_MAX = 4096;
function validTaskFolder(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error('无效的任务归属文件夹');
  if (!value.trim()) throw new Error('任务归属文件夹不能为空');
  if (value.length > TASK_FOLDER_MAX) throw new Error('任务归属文件夹超过 4096 字限制');
  if (value.includes('\0')) throw new Error('任务归属文件夹包含无效字符');
  return value;
}
// 条目 22：标题校验与 desktop/ai/task-store.cjs 的 validTitle 同口径，
// 由 tests/task-store.test.cjs 的一致性用例锁定两处结论。
const TASK_TITLE_MAX = 80;
function validTaskTitle(value) {
  if (typeof value !== 'string') throw new Error('无效的任务标题');
  const title = value.trim();
  if (!title) throw new Error('标题不能为空');
  if (title.length > TASK_TITLE_MAX) throw new Error(`标题超过 ${TASK_TITLE_MAX} 字限制`);
  return title;
}
function validTaskString(value, max, field) {
  if (typeof value !== 'string') throw new Error(`任务事件字段无效：${field}`);
  if (value.length > max) throw new Error(`任务事件字段过长：${field}`);
  return value;
}
// 展示类字段超长截断而不是抛错：harness 会把完整路径写进 target，路径一长就过 100；
// 若这里抛错，整条 done 会在桥接层被丢，面板永远停在「进行中」。口径与 task-runtime.cjs 一致。
function clippedTaskString(value, max, field) {
  if (typeof value !== 'string') throw new Error(`任务事件字段无效：${field}`);
  return value.length > max ? value.slice(0, max) : value;
}
function validTaskItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('任务事件字段无效：items');
  const checked = {};
  for (const key of ['original', 'suggested', 'position', 'reason']) {
    if (item[key] !== undefined && item[key] !== null) checked[key] = validTaskString(item[key], TASK_ITEM_FIELD_MAX, key);
  }
  if (!checked.original && !checked.suggested) throw new Error('任务事件字段无效：items');
  return checked;
}
function validTaskEvent(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  try {
    const out = { taskId: validTaskId(payload.taskId), type: payload.type };
    if (!TASK_EVENT_TYPES.has(payload.type)) return null;
    const stepEntry = (entry, withTiming) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('任务事件字段无效：trace');
      const checked = {
        stepIndex: Number.isInteger(entry.stepIndex) && entry.stepIndex >= 0 && entry.stepIndex <= Number.MAX_SAFE_INTEGER ? entry.stepIndex : (() => { throw new Error('任务事件字段无效：stepIndex'); })(),
        toolName: clippedTaskString(entry.toolName, 64, 'toolName'),
        outcome: TASK_OUTCOMES.has(entry.outcome) ? entry.outcome : (() => { throw new Error('任务事件字段无效：outcome'); })(),
      };
      for (const [key, max] of [['label', 100], ['target', 100], ['reason', 200]]) {
        if (entry[key] !== undefined && entry[key] !== null) checked[key] = clippedTaskString(entry[key], max, key);
      }
      if (withTiming) {
        if (typeof entry.durationMs !== 'number' || !Number.isFinite(entry.durationMs) || entry.durationMs < 0) throw new Error('任务事件字段无效：durationMs');
        checked.durationMs = entry.durationMs;
        if (entry.resultCount !== undefined) {
          if (!Number.isInteger(entry.resultCount) || entry.resultCount < 0 || entry.resultCount > Number.MAX_SAFE_INTEGER) throw new Error('任务事件字段无效：resultCount');
          checked.resultCount = entry.resultCount;
        }
      }
      return checked;
    };
    switch (payload.type) {
      case 'step-start': {
        if (!Number.isInteger(payload.stepIndex) || payload.stepIndex < 0 || payload.stepIndex > Number.MAX_SAFE_INTEGER) throw new Error('任务事件字段无效：stepIndex');
        out.stepIndex = payload.stepIndex;
        break;
      }
      case 'step-end': {
        const entry = stepEntry(payload, true);
        Object.assign(out, entry);
        if (payload.text !== undefined && payload.text !== null) out.text = validTaskString(payload.text, 60000, 'text');
        break;
      }
      case 'done': {
        out.text = validTaskString(payload.text ?? '', 60000, 'text');
        out.truncated = payload.truncated === true;
        if (payload.notice !== undefined && payload.notice !== null) out.notice = validTaskString(payload.notice, 500, 'notice');
        if (!Array.isArray(payload.trace)) throw new Error('任务事件字段无效：trace');
        // 单条坏只丢该条：条数超限或某条字段缺失，不该让整份成果（含提案卡片）消失。
        out.trace = payload.trace.slice(0, 30).map((entry) => { try { return stepEntry(entry, true); } catch { return null; } }).filter(Boolean);
        if (payload.items !== undefined && payload.items !== null) {
          if (!Array.isArray(payload.items) || payload.items.length > 50) throw new Error('任务事件字段无效：items');
          // 单条不合规只丢这一条，不连带丢掉整条 done。
          out.items = payload.items.map((item) => { try { return validTaskItem(item); } catch { return null; } }).filter(Boolean);
        }
        break;
      }
      case 'error':
        out.message = validTaskString(payload.message ?? '任务失败', 500, 'message');
        break;
      case 'cancelled': {
        out.text = validTaskString(payload.text ?? '', 60000, 'text');
        if (!Number.isInteger(payload.steps) || payload.steps < 0 || payload.steps > Number.MAX_SAFE_INTEGER) throw new Error('任务事件字段无效：steps');
        out.steps = payload.steps;
        break;
      }
      default:
        return null;
    }
    return out;
  } catch {
    return null;
  }
}
// D2 变更集持久化（WP5.1，R10）：沙箱 preload require 不到本地模块，所以这里与
// desktop/ai/changeset-store.cjs 各写一份同口径校验；两处结论由 tests/changeset-store.test.cjs
// 的一致性用例锁定，改一处必须改另一处。只校验结构化记录 / 标识，不接收任意路径。
const CHANGESET_STORE_VERSION = 1;
const CHANGESET_MAX_ENTRIES = 50;
const CHANGESET_FIELD_MAX = 4000;
const CHANGESET_INSTRUCTION_MAX = 4000;
const CHANGESET_LABEL_MAX = 100;
const CHANGESET_FILENAME_MAX = 200;
const CHANGESET_DOC_KEY_MAX = 2048;
const CHANGESET_PATH_MAX = 4096;
const CHANGESET_BLOCK_IDS_MAX = 100;
const CHANGESET_FINGERPRINT_HASH_MAX = 200;
const CHANGESET_ID_PATTERN = /^c_[a-z0-9]{6,40}$/;
const CHANGESET_TASK_ID_PATTERN = /^t_[a-z0-9]{6,40}$/;
const CHANGESET_SOURCES = new Set(['selection', 'review', 'task']);
const CHANGESET_MODES = new Set(['direct', 'confirmed']);
const CHANGESET_STATUSES = new Set(['applied', 'rolledBack']);
const CHANGESET_CREDENTIAL_KEYS = new Set([
  'apikey', 'api_key', 'token', 'accesstoken', 'access_token', 'refreshtoken', 'refresh_token',
  'secret', 'password', 'authorization', 'credential', 'credentials', 'bearer',
]);
const CHANGESET_RECORD_KEYS = ['id', 'version', 'doc', 'source', 'mode', 'instruction', 'scope', 'entries', 'fingerprint', 'taskId', 'status', 'createdAt', 'appliedAt', 'rolledBackAt'];
const CHANGESET_DOC_KEYS = ['docKey', 'documentPath', 'filename'];
const CHANGESET_ENTRY_KEYS = ['start', 'end', 'blockIds', 'original', 'suggested', 'label', 'truncated'];
const CHANGESET_FINGERPRINT_KEYS = ['size', 'mtimeMs', 'hash', 'oversized'];
const CHANGESET_PATCH_KEYS = ['status', 'rolledBackAt'];
function changesetIsoOrNull(value) {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString();
}
function changesetAssertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`无效的${label}`);
}
function changesetAssertKnownKeys(value, allowed, label) {
  changesetAssertObject(value, label);
  for (const key of Object.keys(value)) {
    if (CHANGESET_CREDENTIAL_KEYS.has(key.toLowerCase())) throw new Error(`变更集不得包含凭据字段：${key}`);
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
function changesetIsAbsoluteDocumentPath(value) {
  if (typeof value !== 'string' || !value || value.length > CHANGESET_PATH_MAX || /[\0]/.test(value)) return false;
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)) return false;
  return /\.(?:md|markdown|txt)$/i.test(value);
}
function changesetValidScope(value) {
  if (value === undefined || value === null) return { document: true, folders: false };
  changesetAssertObject(value, '变更集范围');
  const out = { document: true, folders: false };
  for (const key of Object.keys(value)) {
    if (key !== 'document' && key !== 'folders') throw new Error('无效的变更集范围');
    if (typeof value[key] !== 'boolean') throw new Error('无效的变更集范围');
    out[key] = value[key];
  }
  if (!out.document && !out.folders) throw new Error('变更集范围不能为空');
  return out;
}
function changesetValidFingerprint(value) {
  if (value === undefined || value === null) return null;
  changesetAssertKnownKeys(value, CHANGESET_FINGERPRINT_KEYS, '文档指纹');
  if (!Number.isInteger(value.size) || value.size < 0) throw new Error('无效的文档指纹');
  if (typeof value.mtimeMs !== 'number' || !Number.isFinite(value.mtimeMs) || value.mtimeMs < 0) throw new Error('无效的文档指纹');
  if (value.hash !== null && (typeof value.hash !== 'string' || value.hash.length > CHANGESET_FINGERPRINT_HASH_MAX)) throw new Error('无效的文档指纹');
  if (value.hash === null && value.oversized !== true) throw new Error('无效的文档指纹');
  const out = { size: value.size, mtimeMs: value.mtimeMs, hash: value.hash };
  if (value.oversized === true) out.oversized = true;
  return out;
}
function changesetValidDoc(value) {
  changesetAssertKnownKeys(value, CHANGESET_DOC_KEYS, '变更集文档信息');
  const docKey = validChangesetDocKey(value.docKey);
  let documentPath = null;
  if (value.documentPath !== undefined && value.documentPath !== null) {
    if (!changesetIsAbsoluteDocumentPath(value.documentPath)) throw new Error('无效的变更集文档路径');
    documentPath = value.documentPath;
  }
  if (typeof value.filename !== 'string' || !value.filename.trim() || value.filename.trim().length > CHANGESET_FILENAME_MAX || /[\\/\0]/.test(value.filename)) throw new Error('无效的变更集文档名');
  return { docKey, documentPath, filename: value.filename.trim() };
}
function changesetValidEntry(value) {
  changesetAssertKnownKeys(value, CHANGESET_ENTRY_KEYS, '变更集条目');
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
function validChangeset(input) {
  changesetAssertKnownKeys(input, CHANGESET_RECORD_KEYS, '变更集记录');
  const id = validChangesetId(input.id);
  if (input.version !== CHANGESET_STORE_VERSION) throw new Error('无效的变更集版本');
  const doc = changesetValidDoc(input.doc);
  if (!CHANGESET_SOURCES.has(input.source)) throw new Error('无效的变更集来源');
  if (!CHANGESET_MODES.has(input.mode)) throw new Error('无效的变更集模式');
  if (typeof input.instruction !== 'string' || input.instruction.length > CHANGESET_INSTRUCTION_MAX) throw new Error('变更集指令摘要无效');
  const scope = changesetValidScope(input.scope);
  if (!Array.isArray(input.entries) || !input.entries.length || input.entries.length > CHANGESET_MAX_ENTRIES) throw new Error('变更集条目数量无效');
  const entries = input.entries.map(changesetValidEntry);
  const fingerprint = changesetValidFingerprint(input.fingerprint);
  let taskId = null;
  if (input.taskId !== undefined && input.taskId !== null) {
    if (typeof input.taskId !== 'string' || !CHANGESET_TASK_ID_PATTERN.test(input.taskId)) throw new Error('无效的关联任务标识');
    taskId = input.taskId;
  }
  if (!CHANGESET_STATUSES.has(input.status)) throw new Error('无效的变更集状态');
  const createdAt = typeof input.createdAt === 'string' ? changesetIsoOrNull(input.createdAt) : null;
  if (!createdAt) throw new Error('无效的变更集时间');
  const appliedAt = input.appliedAt === undefined || input.appliedAt === null ? null : changesetIsoOrNull(input.appliedAt);
  if (input.appliedAt !== undefined && input.appliedAt !== null && !appliedAt) throw new Error('无效的变更集应用时间');
  const rolledBackAt = input.rolledBackAt === undefined || input.rolledBackAt === null ? null : changesetIsoOrNull(input.rolledBackAt);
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
  changesetAssertKnownKeys(patch, CHANGESET_PATCH_KEYS, '变更集更新');
  if (!CHANGESET_STATUSES.has(patch.status)) throw new Error('无效的变更集状态');
  if (patch.rolledBackAt !== undefined && patch.rolledBackAt !== null && !changesetIsoOrNull(patch.rolledBackAt)) throw new Error('无效的变更集回退时间');
  return patch;
}
contextBridge.exposeInMainWorld('desktop', Object.freeze({
  perform(action, snapshot, params) { return ipcRenderer.invoke('desktop:perform', validAction(action), snapshot, validParams(params)); },
  search(query, options) { return ipcRenderer.invoke('desktop:search', validSearchQuery(query), validSearchOptions(options)); },
  readImage(relativePath) { return ipcRenderer.invoke('desktop:image', validImagePath(relativePath)); },
  exportHtml(html) { return ipcRenderer.invoke('desktop:exportHtml', validExportHtml(html)); },
  writeImage(mime, bytes) { return ipcRenderer.invoke('desktop:writeImage', validImageMime(mime), validImageBytes(bytes)); },
  // 本地选图插入 / 替换：路径只由主进程对话框产生，返回文档目录内的相对文件名。
  pickImages(multiple) { return ipcRenderer.invoke('desktop:pickImages', validImagePickMultiple(multiple)); },
  saveImage(bytes) { return ipcRenderer.invoke('desktop:saveImage', validPngExportBytes(bytes)); },
  exportPdf(html, options) { return ipcRenderer.invoke('desktop:exportPdf', validExportHtml(html), validPdfExportOptions(options)); },
  // 内置 PDF 预览：无参数，路径只由主进程对话框产生。
  previewPdf() { return ipcRenderer.invoke('desktop:previewPdf'); },
  // 内置图片查看器：无参数，路径只由主进程对话框产生。
  previewImage() { return ipcRenderer.invoke('desktop:previewImage'); },
  exportDocx(html) { return ipcRenderer.invoke('desktop:exportDocx', validExportDocxHtml(html)); },
  importDocx() { return ipcRenderer.invoke('desktop:importDocx'); },
  // 内置 Word 编辑器：无参数，路径只由主进程对话框产生；独立窗口不改当前 Markdown 文档。
  editDocx() { return ipcRenderer.invoke('desktop:editDocx'); },
  syncState(state) { ipcRenderer.send('desktop:state', state); },
  onCommand(callback) {
    if (typeof callback !== 'function') throw new TypeError('callback 必须是函数');
    const listener = (_event, message) => {
      const action = typeof message === 'string' ? message : message?.action;
      const payload = typeof message === 'string' ? undefined : message?.payload;
      callback(action, payload);
    };
    ipcRenderer.on('desktop:command', listener);
    return () => ipcRenderer.removeListener('desktop:command', listener);
  },
  ai: Object.freeze({
    actions() { return ipcRenderer.invoke('ai:actions'); },
    selection(action, selectionText, document) { return ipcRenderer.invoke('ai:selection', validAiAction(action), validAiText(selectionText, 8000), validAiDocument(document)); },
    document(question, document, history) { return ipcRenderer.invoke('ai:document', validAiText(question, 4000), validAiDocument(document), validAiHistory(history)); },
    // 功能 7：多文档检索与问答。范围由用户显式勾选（当前文档 / 已导入文件夹），
    // 渲染层不指定任意路径；文件夹是否在白名单由主进程复核。
    // 说明：多文档问答 / 生成草稿都是单轮入口，后端消息组不含历史轮次；这里不接 history，
    // 避免死参伪装成已接线。多轮上下文目前只走单文档问答通道（document 带 history）。
    multidoc(question, scope, document) {
      return ipcRenderer.invoke('ai:multidoc', validMultidocQuestion(question), validMultidocScope(scope), document ? validAiDocument(document) : null);
    },
    // 功能 8：基于所选范围的资料生成新文档草稿。结果只回渲染层审阅，不落盘；
    // 范围校验与多文档问答同一口径，文件夹是否在白名单由主进程复核。
    generate(prompt, scope, document) {
      return ipcRenderer.invoke('ai:generate', validDraftPrompt(prompt), validMultidocScope(scope), document ? validAiDocument(document) : null);
    },
    // 功能 9：整理与结构化。structure/card 产出新文档草稿；outline 产出修改提案条目。
    organize(mode, scope, document) {
      return ipcRenderer.invoke('ai:organize', validOrganizeMode(mode), validMultidocScope(scope), document ? validAiDocument(document) : null);
    },
    review(instruction, document) { return ipcRenderer.invoke('ai:review', validAiText(instruction, 4000), validAiDocument(document)); },
    analyze(document) { return ipcRenderer.invoke('ai:analyze', validAiDocument(document)); },
    summarize(document) { return ipcRenderer.invoke('ai:summarize', validAiDocument(document)); },
    providerStatus() { return ipcRenderer.invoke('ai:provider:status'); },
    limits() { return ipcRenderer.invoke('ai:limits'); },
    // 工作区（H2）：范围固定为已导入文件夹，渲染层不能指定路径。
    workspace() { return ipcRenderer.invoke('ai:workspace'); },
    refreshWorkspace() { return ipcRenderer.invoke('ai:workspace:refresh'); },
    links(query) { return ipcRenderer.invoke('ai:links', validLinkQuery(query)); },
    saveProvider(config) { return ipcRenderer.invoke('ai:provider:save', validProviderConfig(config)); },
    clearProvider() { return ipcRenderer.invoke('ai:provider:clear'); },
    // 任务（17C）：goal ≤ 4000 字；scope 只认两个布尔开关；回调只收经 schema 校验的事件。
    // WP5.5：第四参 folder 为可选归属意图（undefined 旧逻辑 / null 不归属 / 非空字符串路径由主进程复核白名单）。
    taskStart(goal, scope, document, folder) { return ipcRenderer.invoke('ai:task:start', validTaskGoal(goal), validTaskScope(scope), scope?.document === false ? null : validAiDocument(document), validTaskFolder(folder)); },
    taskCancel(taskId) { return ipcRenderer.invoke('ai:task:cancel', validTaskId(taskId)); },
    // 任务历史（条目 22）：只读写元数据，渲染层拿不到路径之外的任何文档内容。
    taskList() { return ipcRenderer.invoke('ai:task:list'); },
    taskRename(taskId, title) { return ipcRenderer.invoke('ai:task:rename', validTaskId(taskId), validTaskTitle(title)); },
    taskDelete(taskId) { return ipcRenderer.invoke('ai:task:delete', validTaskId(taskId)); },
    onTaskChanged(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback 必须是函数');
      const listener = (_event, payload) => {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
        try { callback({ taskId: validTaskId(payload.taskId) }); } catch { /* 形状不对整条丢弃 */ }
      };
      ipcRenderer.on('ai:task:changed', listener);
      return () => ipcRenderer.removeListener('ai:task:changed', listener);
    },
    onTaskEvent(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback 必须是函数');
      const listener = (_event, payload) => {
        const checked = validTaskEvent(payload);
        // 主进程这边拼错的事件直接丢弃，不把半合法对象交给面板。
        if (checked) callback(checked);
      };
      ipcRenderer.on('ai:task:event', listener);
      return () => ipcRenderer.removeListener('ai:task:event', listener);
    },
    // D2 变更集（WP5.1）：只读 / 追加 / 状态更新三个最小通道；回退动作在渲染层走编辑器流水线。
    changesetList(docKey) { return ipcRenderer.invoke('ai:changeset:list', docKey === undefined || docKey === null ? undefined : validChangesetDocKey(docKey)); },
    changesetAdd(record) { return ipcRenderer.invoke('ai:changeset:add', validChangeset(record)); },
    changesetUpdate(id, patch) { return ipcRenderer.invoke('ai:changeset:update', validChangesetId(id), validChangesetPatch(patch)); },
  }),
  update: Object.freeze({
    check() { return ipcRenderer.invoke('update:check'); },
    download(asset) { return ipcRenderer.invoke('update:download', validUpdateAsset(asset)); },
    install(filePath) { return ipcRenderer.invoke('update:install', validUpdateFilePath(filePath)); },
    reveal(filePath) { return ipcRenderer.invoke('update:reveal', validUpdateFilePath(filePath)); },
    onProgress(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback 必须是函数');
      const listener = (_event, progress) => {
        if (!progress || typeof progress !== 'object') return;
        callback({ received: typeof progress.received === 'number' ? progress.received : 0, total: typeof progress.total === 'number' ? progress.total : 0 });
      };
      ipcRenderer.on('update:progress', listener);
      return () => ipcRenderer.removeListener('update:progress', listener);
    },
  })
}));
