// 提案仓库（条目 17B）：AI 修改提案的唯一来源。面板里的变更块与正文里的变更块都从这里的快照渲染。
// 纯数据模块，不碰 DOM、不碰 desktop 桥；写入入口只在 ai.js，app.js 只读。
'use strict';

export const PROPOSAL_STATUS = ['pending', 'selected', 'applied', 'rejected'];
const TERMINAL = new Set(['applied', 'rejected']);
const NEXT = { pending: 'selected', selected: 'pending' };

// 权限模式（17A 决策：成果形态是权限模式而非禁令；2026-12-19 D2 重新拍板）：
// - direct（默认，直改）：提案生成后立即走同一套编辑器流水线
//   （planEdits → applyEditsToText → inkstoneReplaceRanges，一次撤销项），并落一条持久化变更集；
// - confirmed（「先确认再应用」，可选开关、默认关）：提案只进仓库，用户逐条确认后才进入文档，
//   被采纳批次同样记变更集。
// 兼容 17A 的旧值：manual（= confirmed）与 auto（= direct）仍被 normalizeApplyMode 接受，
// 只用于迁移旧的 localStorage 偏好；对外规范值统一为 direct / confirmed。
export const APPLY_MODES = Object.freeze(['direct', 'confirmed']);
export const DEFAULT_APPLY_MODE = 'direct';
const LEGACY_APPLY_MODES = Object.freeze({ manual: 'confirmed', auto: 'direct' });

export function isValidApplyMode(value) {
  return APPLY_MODES.includes(value);
}

export function normalizeApplyMode(value) {
  if (isValidApplyMode(value)) return value;
  return LEGACY_APPLY_MODES[value] || DEFAULT_APPLY_MODE;
}

// docKey → (id → Proposal)。按文档分桶，离开文档时整桶清空（与切文档清空问答的行为一致）。
const store = new Map();
const listeners = new Set();

function bucket(docKey) {
  let map = store.get(docKey);
  if (!map) { map = new Map(); store.set(docKey, map); }
  return map;
}

export function addProposal(docKey, proposal) {
  if (!docKey || typeof docKey !== 'string') throw new Error('addProposal: docKey 必须是非空字符串');
  if (!proposal || typeof proposal.id !== 'string' || !proposal.id) throw new Error('addProposal: 缺少 id');
  if (typeof proposal.original?.text !== 'string' || typeof proposal.suggested !== 'string') {
    throw new Error('addProposal: original.text 与 suggested 必须是字符串');
  }
  const map = bucket(docKey);
  if (map.has(proposal.id)) throw new Error(`addProposal: 重复 id ${proposal.id}`);
  const record = Object.freeze({
    id: proposal.id,
    docKey,
    source: proposal.source === 'review' || proposal.source === 'task' ? proposal.source : 'selection',
    actionKey: String(proposal.actionKey ?? ''),
    label: String(proposal.label ?? ''),
    original: Object.freeze({ text: proposal.original.text, start: proposal.original.start ?? -1, end: proposal.original.end ?? -1 }),
    suggested: proposal.suggested,
    reason: typeof proposal.reason === 'string' ? proposal.reason : '',
    // 审阅条目的位置描述（如「第 3 段」「## 标题下」）；选区提案没有位置，留空。
    position: typeof proposal.position === 'string' ? proposal.position.slice(0, 200) : '',
    status: 'pending',
    createdAt: Number.isFinite(proposal.createdAt) ? proposal.createdAt : Date.now(),
  });
  map.set(record.id, record);
  notify();
  return record;
}

// 只允许 pending↔selected 互转，以及从二者进入终态；终态不可再变。非法转换直接抛错而不是静默。
export function setProposalStatus(docKey, id, status) {
  if (!PROPOSAL_STATUS.includes(status)) throw new Error(`setProposalStatus: 非法状态 ${status}`);
  const map = store.get(docKey);
  const current = map?.get(id);
  if (!current) return null;
  if (TERMINAL.has(current.status)) throw new Error(`setProposalStatus: ${id} 已是终态 ${current.status}`);
  if (current.status === status) return current;
  map.set(id, Object.freeze({ ...current, status }));
  notify();
  return map.get(id);
}

// 快照按创建顺序；冻结，调用方改不动仓库。
export function getProposals(docKey) {
  const map = store.get(docKey);
  if (!map) return [];
  return Object.freeze(Array.from(map.values()).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)));
}

export function clearProposals(docKey) {
  if (!store.has(docKey)) return;
  store.delete(docKey);
  notify();
}

// 另存为 / 首次保存 / 重命名会改 docKey 但文档还是同一份：提案桶跟着键搬，不清空。
// 目标桶若已有内容（理论上不该发生，切换文档总会先清空）以搬来的为准。
export function moveProposals(fromKey, toKey) {
  if (!fromKey || !toKey || fromKey === toKey || !store.has(fromKey)) return false;
  store.set(toKey, store.get(fromKey));
  store.delete(fromKey);
  notify();
  return true;
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  for (const listener of Array.from(listeners)) listener();
}

// 把多条编辑合成一份新文本。校验失败返回 null（不抛、不动原文）：非整数、越界、重叠。
// 抽成纯函数是为了能在 Node 单测里覆盖非法输入——app.js 本身 import 不进测试。
export function applyEditsToText(text, edits) {
  if (typeof text !== 'string' || !Array.isArray(edits) || !edits.length) return null;
  const sorted = [];
  try {
    for (const edit of edits) {
      if (!edit || !Number.isInteger(edit.start) || !Number.isInteger(edit.end) || typeof edit.value !== 'string') return null;
      if (edit.start < 0 || edit.end < edit.start || edit.end > text.length) return null;
      sorted.push({ start: edit.start, end: edit.end, value: edit.value });
    }
  } catch { return null; }
  sorted.sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i += 1) if (sorted[i].start < sorted[i - 1].end) return null;
  let next = '';
  let cursor = 0;
  for (const edit of sorted) { next += text.slice(cursor, edit.start) + edit.value; cursor = edit.end; }
  return next + text.slice(cursor);
}

// 块偏移：与 app.js 的 locate() 同一口径——块之间恰好一个换行（model.js serialize 用 '\n' 拼接）。
export function blockRanges(blocks) {
  const ranges = [];
  let offset = 0;
  for (const block of Array.isArray(blocks) ? blocks : []) {
    const length = String(block?.raw ?? '').length;
    ranges.push({ id: block?.id, start: offset, end: offset + length });
    offset += length + 1;
  }
  return ranges;
}

// 覆盖 [start, end) 的块 id；空区间（折叠）只取起点所在块。
export function blocksIn(ranges, start, end) {
  const ids = [];
  for (const range of ranges) {
    const overlaps = end > start ? range.start < end && range.end > start : range.start <= start && start <= range.end;
    if (overlaps && range.id != null) ids.push(range.id);
  }
  return ids;
}

// 应用计划：对每条 selected 调 resolve 取当前定位，任一失败整体失败；成功则按 start 降序，
// 这样从后往前替换时前面的偏移不会漂移。applied/rejected 的卡不再出现在面板与正文里。
export function planEdits(proposals, resolve) {
  const edits = [];
  for (const proposal of proposals) {
    if (proposal.status !== 'selected') continue;
    const range = resolve(proposal);
    if (!range) return { ok: false, failed: proposal.id };
    edits.push({ id: proposal.id, start: range.start, end: range.end, value: proposal.suggested });
  }
  edits.sort((a, b) => b.start - a.start);
  for (let i = 1; i < edits.length; i += 1) {
    if (edits[i].end > edits[i - 1].start) return { ok: false, failed: edits[i].id, overlap: true };
  }
  return { ok: true, edits };
}
