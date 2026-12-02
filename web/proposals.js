// 提案仓库（条目 17B）：AI 修改提案的唯一来源。面板里的变更块与正文里的变更块都从这里的快照渲染。
// 纯数据模块，不碰 DOM、不碰 desktop 桥；写入入口只在 ai.js，app.js 只读。
'use strict';

export const PROPOSAL_STATUS = ['pending', 'selected', 'applied', 'rejected'];
const TERMINAL = new Set(['applied', 'rejected']);
const NEXT = { pending: 'selected', selected: 'pending' };

// 权限模式预留：本期恒为 manual，「自动应用」只是把 pending→applied 的触发者从点击换成事件，
// 协议与数据结构不变。这不是一条旁路——写工具能力本期不开。
export const APPLY_MODE = 'manual';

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
