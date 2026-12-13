// AI 生成 / 整理草稿（功能 8、9）的纯数据模块。
//
// 与 proposals.js 同一职责口径：只持有待审阅草稿的形状与派生值，不碰 DOM、不碰
// desktop 桥。草稿在用户显式决定保留方式之前不落盘；本模块提供的快照只用于
// 交给既有保存入口（perform('save' | 'saveAs')），不新增写盘通道。
'use strict';

export const DRAFT_KINDS = Object.freeze(['generate', 'organize']);
// 与 desktop/ai/scope.cjs 的 ORGANIZE_MODES 同枚举；两侧各持一份是沙箱约束下的既有先例。
export const ORGANIZE_MODES = Object.freeze(['structure', 'card', 'outline']);

// 与桌面文档上限（files.MAX_BYTES，10 MB）对齐：超长草稿不进审阅流。
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const NAME_STEM_MAX = 80;
const ILLEGAL_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

function byteLength(text) {
  return new TextEncoder().encode(String(text || '')).length;
}

// 从正文首行一级标题取标题；取不到返回空串。
export function extractDraftTitle(body) {
  const first = String(body || '').split('\n').find((line) => line.trim());
  const match = /^#\s+(.+)$/.exec(first || '');
  return match ? match[1].trim().slice(0, 120) : '';
}

// 生成建议文件名：清洗非法字符、截长；与原文档同名时加「草稿」后缀，
// 保证新草稿不会在文件名层面对上原文档。
export function draftFilename(title, sourceFilename) {
  const raw = String(title || '').replace(ILLEGAL_NAME_CHARS, '-').replace(/[. ]+$/g, '').trim();
  let stem = raw || '未命名草稿';
  if (stem.length > NAME_STEM_MAX) stem = stem.slice(0, NAME_STEM_MAX);
  const sourceStem = String(sourceFilename || '').replace(/\.(md|markdown|txt)$/i, '');
  if (sourceStem && stem === sourceStem) stem = `${stem}-草稿`;
  return `${stem}.md`;
}

// 构造一份待审阅草稿记录。校验失败抛错，不静默降级成空草稿。
export function createDraft({ kind, mode, title, body, source, scopeNotice, createdAt }) {
  if (!DRAFT_KINDS.includes(kind)) throw new Error('草稿类型无效');
  if (mode !== undefined && !ORGANIZE_MODES.includes(mode)) throw new Error('整理方式无效');
  if (typeof body !== 'string' || !body.trim()) throw new Error('草稿内容为空');
  if (byteLength(body) > MAX_BODY_BYTES) throw new Error('草稿内容超过 10 MB 限制');
  const resolvedTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : extractDraftTitle(body) || '未命名草稿';
  const record = Object.freeze({
    kind,
    mode: mode || null,
    title: resolvedTitle,
    body,
    filename: draftFilename(resolvedTitle, source?.filename),
    source: source && typeof source === 'object' ? Object.freeze({ ...source }) : null,
    scopeNotice: typeof scopeNotice === 'string' ? scopeNotice : '',
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
  });
  return record;
}

// 交给既有保存入口的快照形状：与 desktopSnapshot() 同一组字段。
// 草稿是 dirty 新页，savedText 为空；是否真的写盘、写到哪，由用户后续动作决定。
export function draftSnapshot(draft) {
  if (!draft || typeof draft.body !== 'string') throw new Error('草稿无效');
  return { text: draft.body, filename: draft.filename, dirty: true, savedText: '', composing: false };
}
