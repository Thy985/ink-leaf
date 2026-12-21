// AI 交互层：选区工具栏、AI 面板、Provider 设置
// 渲染层组件，通过 desktop.ai 调用主进程 AI 能力层。

import { getAgentPanel, setAgentPanel, toggleAgentPanel, rememberedAgentPanel, setViewMode, readSession, writeSession, setAgentCollapsed, syncAgentDock } from './agent-panel-state.js';
import { addProposal, setProposalStatus, getProposals, clearProposals, moveProposals, subscribe, planEdits, blockRanges, blocksIn, isValidApplyMode, normalizeApplyMode, DEFAULT_APPLY_MODE } from './proposals.js';
import { createInlineSuggestion, INLINE_MAX_CANDIDATES, INLINE_BATCH_SIZE } from './inline-suggestion.js';
import { folderOptions, describeScope, parseMentions } from './ai-scope.js';
import { createDraft } from './drafts.js';
import { iconSvg } from './icons.js';

let aiProviderConfigured = false;
// 最近一次读取到的 Provider 配置（不含 API Key），用于设置面板回填。
let aiProviderStatus = { name: '', baseUrl: '', model: '', configured: false };
let aiBusy = false;
let aiActions = [];
let aiConversation = [];
let aiSelectionToolbar = null;
// 发起 AI 操作时记录的选区信息，用于接受提案时定位原文（提案本身进 proposals.js 仓库）。
const aiProposalSelections = new Map();
// 当前文档键（与 app.js 的 docKey 同值）：提案仓库按它分桶，切文档时整桶清空。
let aiDocKey = '(untitled)';
let reviewProposalSeq = 0;

// 权限模式（D2，条目 27）：默认 direct（直改）——提案生成后立即经同一套编辑器流水线落入文档，
// 并落一条持久化变更集；confirmed（「先确认再应用」）保留为可选开关、默认关。
// 持久化走 localStorage——不写 session.json、不新增桥接通道。旧键值 manual/auto 由
// normalizeApplyMode 映射为 confirmed/direct（只迁移，不再写回旧值）。
const APPLY_MODE_KEY = 'inkstone.applyMode';
function readApplyMode() {
  try { return normalizeApplyMode(localStorage.getItem(APPLY_MODE_KEY)); }
  catch { return DEFAULT_APPLY_MODE; }
}
let applyMode = readApplyMode();
function persistApplyMode(mode) {
  try {
    if (mode === 'confirmed') localStorage.setItem(APPLY_MODE_KEY, 'confirmed');
    else localStorage.removeItem(APPLY_MODE_KEY);
  } catch { /* 隐私模式禁用存储：回落 direct，不记忆 */ }
}
function setApplyMode(mode) {
  if (!isValidApplyMode(mode)) throw new Error(`未知权限模式：${mode}`);
  applyMode = mode;
  persistApplyMode(mode);
  renderApplyModeControl();
}

// ---------------------------------------------------------------------------
// D2 变更集（WP5.2）：已落入文档的 AI 批次持久化回执 + diff 审阅 + 一键回退。
// - 记录只由主进程写 changesets.json（三个最小通道 ai:changeset:list/add/update）；
// - 回退只在渲染层经 window.inkstoneReplaceRanges 改内存文本并产生一个 undo 步，绝不直接写盘；
// - 指纹 = 应用后内存文本的 SHA-256 + UTF-8 字节数（渲染层取不到磁盘 stat，不为此新增通道）；
//   回退时当前文本指纹一致 → 按偏移还原；不一致 / 截断条目 → 按已写入片段在当前全文唯一定位；
// - 提案仓库保持活态内存语义，本块只是新增的历史层，不改提案组件。
// ---------------------------------------------------------------------------
const CHANGESET_FIELD_MAX = 4000;
const CHANGESET_ENTRY_MAX = 50;
const CHANGESET_LABEL_MAX = 100;
const CHANGESET_SOURCE_LABELS = { selection: '选区', review: '审阅', task: '任务' };
const CHANGESET_MODE_LABELS = { direct: '直改', confirmed: '先确认再应用' };
let aiChangesets = [];
const changesetPartial = new Map(); // id -> { skipped: [{ index, reason }] }，仅内存标注「部分冲突」
const changesetOpenIds = new Set();
const changesetUiOpen = new Set();
let changesetLoadSeq = 0;
// 「未保存前」起点：打开文档 / 成功保存时重置；只回退此后创建的 applied 变更集（R5）。
let changesetSaveMarker = Date.now();
let lastChangesetRevert = null; // { id, beforeText, afterText }，供 undo/redo 同步回退状态（设计稿 8.3）

function changesetAvailable() {
  return typeof window.desktop?.ai?.changesetList === 'function' && typeof window.desktop?.ai?.changesetAdd === 'function' && typeof window.desktop?.ai?.changesetUpdate === 'function';
}

function clipText(value, max) {
  let text = String(value ?? '').slice(0, max);
  const last = text.charCodeAt(text.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
  return text;
}

function newChangesetId() {
  return `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

async function sha256Hex(text) {
  try {
    const data = new TextEncoder().encode(text);
    const buffer = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}

async function computeDocumentFingerprint(text) {
  const hash = await sha256Hex(text);
  if (!hash) return null;
  return { size: new TextEncoder().encode(text).length, mtimeMs: Date.now(), hash };
}

function sameDocumentFingerprint(recorded, current) {
  if (!recorded || !current) return false;
  return recorded.size === current.size && recorded.hash === current.hash;
}

function normalizedDocPath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\/\/\?\//, '').replace(/\/+$/, '').toLowerCase();
}

function changesetIsDangling(record) {
  if (!record.doc?.documentPath) return false;
  const current = currentDocumentPath();
  if (!current) return true;
  return normalizedDocPath(record.doc.documentPath) !== normalizedDocPath(current);
}

async function loadChangesets(docKey = aiDocKey) {
  if (!changesetAvailable()) return;
  const seq = ++changesetLoadSeq;
  try {
    const result = await window.desktop.ai.changesetList(docKey);
    if (seq !== changesetLoadSeq || docKey !== aiDocKey) return;
    if (result?.ok && Array.isArray(result.changesets)) {
      aiChangesets = result.changesets;
      renderChangesets();
    }
  } catch { /* 读取失败保持空列表；不阻断编辑 */ }
}

function changesetStatusOf(record) {
  if (record.status === 'rolledBack') return { key: 'rolledBack', label: '已回退' };
  if (changesetPartial.has(record.id)) return { key: 'partial', label: '部分冲突' };
  return { key: 'applied', label: '已应用' };
}

function summarizeSkippedReasons(skipped) {
  const counts = new Map();
  for (const item of skipped || []) counts.set(item.reason, (counts.get(item.reason) || 0) + 1);
  return [...counts.entries()].map(([reason, count]) => `${reason} ${count} 条`).join('；');
}

// 记录一批已经成功落入文档的 AI 修改。文本已生效而落盘失败时不回滚文本，如实交给调用方提示。
async function recordChangeset({ entries, source, mode, instruction = '', taskId = null, postText }) {
  if (!changesetAvailable() || !Array.isArray(entries) || !entries.length) return { ok: false, skipped: true };
  const docKey = aiDocKey;
  const documentPath = currentDocumentPath();
  const filename = clipText(String(getFilename() || '未命名.md').replace(/[\\/]/g, '_'), 200) || '未命名.md';
  const normalized = [];
  for (const entry of entries.slice(0, CHANGESET_ENTRY_MAX)) {
    if (!entry || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) || entry.end < entry.start || entry.start < 0) continue;
    let original = String(entry.original ?? '');
    let suggested = String(entry.suggested ?? '');
    let truncated = entry.truncated === true;
    if (original.length > CHANGESET_FIELD_MAX) { original = clipText(original, CHANGESET_FIELD_MAX); truncated = true; }
    if (suggested.length > CHANGESET_FIELD_MAX) { suggested = clipText(suggested, CHANGESET_FIELD_MAX); truncated = true; }
    if (!original && !suggested) continue;
    const blockIds = Array.isArray(entry.blockIds) ? entry.blockIds.filter((id) => typeof id === 'string' && id).slice(0, 100) : [];
    normalized.push({ start: entry.start, end: entry.end, blockIds, original, suggested, label: clipText(entry.label || '', CHANGESET_LABEL_MAX), truncated });
  }
  if (!normalized.length) return { ok: false, skipped: true };
  const nowIso = new Date().toISOString();
  const record = {
    id: newChangesetId(),
    version: 1,
    doc: {
      docKey: String(docKey || filename),
      documentPath: /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(documentPath) && /\.(?:md|markdown|txt)$/i.test(documentPath) ? documentPath : null,
      filename,
    },
    source: ['selection', 'review', 'task'].includes(source) ? source : 'selection',
    mode: mode === 'confirmed' ? 'confirmed' : 'direct',
    instruction: clipText(instruction, CHANGESET_FIELD_MAX),
    scope: { document: true, folders: false },
    entries: normalized,
    fingerprint: await computeDocumentFingerprint(typeof postText === 'string' ? postText : getText()),
    taskId: typeof taskId === 'string' && /^t_[a-z0-9]{6,40}$/.test(taskId) ? taskId : null,
    status: 'applied',
    createdAt: nowIso,
    appliedAt: nowIso,
    rolledBackAt: null,
  };
  try {
    const result = await window.desktop.ai.changesetAdd(record);
    if (!result?.ok) throw new Error(result?.message || '保存失败');
    if (docKey === aiDocKey) {
      const saved = result.changeset || record;
      aiChangesets = [saved, ...aiChangesets.filter((item) => item.id !== saved.id)];
      renderChangesets();
    }
    return { ok: true, changeset: result.changeset || record };
  } catch (error) {
    return { ok: false, message: friendlyError(error, '未知原因') };
  }
}

function rangeOverlaps(a, b) {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  if (a.start === a.end) return b.start < a.start && a.start < b.end;
  if (b.start === b.end) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

// 计算一批条目在当前全文上的还原位置（仅内存计算，不写盘）。
// 指纹一致且无截断 → 按应用前偏移 + 前序条目位移差还原；否则按已写入片段（suggested）在当前全文唯一定位；
// 缺失 / 多处命中 / 位置重叠一律跳过并给出原因，不猜测性还原。
function planChangesetRevert(record, text, fingerprintSame) {
  const hasTruncated = record.entries.some((entry) => entry.truncated === true);
  const canOffset = fingerprintSame && !hasTruncated;
  const offsetPositions = [];
  if (canOffset) {
    const order = record.entries.map((entry, index) => ({ entry, index })).sort((a, b) => a.entry.start - b.entry.start || a.index - b.index);
    let delta = 0;
    for (const { entry, index } of order) {
      offsetPositions[index] = entry.start + delta;
      delta += entry.suggested.length - (entry.end - entry.start);
    }
  }
  const targets = [];
  const skipped = [];
  for (let index = 0; index < record.entries.length; index += 1) {
    const entry = record.entries[index];
    let range = null;
    if (canOffset) {
      const pos = offsetPositions[index];
      const len = entry.suggested.length;
      if (Number.isInteger(pos) && pos >= 0 && pos + len <= text.length && text.slice(pos, pos + len) === entry.suggested) {
        range = { start: pos, end: pos + len };
      }
    }
    if (!range) {
      const needle = entry.suggested;
      if (!needle) { skipped.push({ index, reason: '原文已不存在' }); continue; }
      const at = text.indexOf(needle);
      if (at === -1) { skipped.push({ index, reason: '原文已不存在' }); continue; }
      // 从 at+1 找第二处：必须覆盖重叠命中（例如 4000 个「新」位于 4200 个「新」里）。
      if (text.indexOf(needle, at + 1) !== -1) { skipped.push({ index, reason: '原文多处出现' }); continue; }
      range = { start: at, end: at + needle.length };
    }
    if (targets.some((target) => rangeOverlaps(range, target))) { skipped.push({ index, reason: '条目位置重叠' }); continue; }
    targets.push({ ...range, value: entry.original, index });
  }
  return { targets, skipped };
}

async function revertChangesetById(id, options = {}) {
  const record = aiChangesets.find((item) => item.id === id);
  if (!record || record.status !== 'applied') {
    if (!options.silent) toast('该变更集已回退或不存在');
    return { ok: false, reverted: 0, skipped: [] };
  }
  const text = getText();
  const fingerprint = await computeDocumentFingerprint(text);
  const fingerprintSame = sameDocumentFingerprint(record.fingerprint, fingerprint);
  const { targets, skipped } = planChangesetRevert(record, text, fingerprintSame);
  let reverted = 0;
  if (targets.length) {
    const edits = targets.slice().sort((a, b) => b.start - a.start).map(({ start, end, value }) => ({ start, end, value }));
    let ok = false;
    try { ok = window.inkstoneReplaceRanges(edits); }
    catch (error) {
      if (!options.silent) toast(friendlyError(error, '回退 AI 修改失败'));
      return { ok: false, reverted: 0, skipped };
    }
    if (!ok) {
      if (!options.silent) toast('回退 AI 修改失败：修改范围已失效，请重试');
      return { ok: false, reverted: 0, skipped };
    }
    reverted = targets.length;
  }
  const afterText = getText();
  let statusSynced = true;
  if (reverted > 0 && skipped.length === 0) {
    try {
      const result = await window.desktop.ai.changesetUpdate(id, { status: 'rolledBack', rolledBackAt: new Date().toISOString() });
      if (!result?.ok || !result.changeset) throw new Error(result?.message || '状态更新失败');
      const index = aiChangesets.findIndex((item) => item.id === id);
      if (index >= 0) aiChangesets[index] = result.changeset;
      changesetPartial.delete(id);
      lastChangesetRevert = { id, beforeText: text, afterText };
    } catch (error) {
      statusSynced = false;
      if (!options.silent) toast(`文本已回退，但变更集状态未能更新（${friendlyError(error, '未知原因')}）`);
    }
  } else if (skipped.length) {
    changesetPartial.set(id, { skipped });
  }
  renderChangesets();
  if (!options.silent) {
    if (!skipped.length && reverted) toast(`已回退此变更（${reverted} 条），可用撤销恢复`);
    else if (skipped.length) toast(`已回退 ${reverted} 条，跳过 ${skipped.length} 条：${summarizeSkippedReasons(skipped)}；冲突条目保留已应用，可处理后重试`);
  }
  return { ok: true, reverted, skipped, statusSynced };
}

// R5：批量回退起点是上次保存（savedText）——只回退此后创建且仍 applied 的变更集，按时间逆序，冲突跳过。
async function revertAllUnsavedChangesets() {
  if (!aiChangesets.length) { toast('当前文档没有可回退的 AI 变更'); return; }
  const marker = changesetSaveMarker;
  const candidates = aiChangesets
    .filter((item) => item.status === 'applied' && Date.parse(item.createdAt) >= marker)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1));
  if (!candidates.length) { toast('上次保存之后没有仍已应用的 AI 变更'); return; }
  let revertedBatches = 0;
  let revertedEntries = 0;
  const allSkipped = [];
  for (const item of candidates) {
    const result = await revertChangesetById(item.id, { silent: true });
    if (!result.ok) continue;
    if (result.reverted > 0) { revertedBatches += 1; revertedEntries += result.reverted; }
    if (result.skipped.length) allSkipped.push(...result.skipped);
  }
  if (!allSkipped.length && revertedBatches) toast(`已按时间逆序回退 ${revertedBatches} 条变更集（${revertedEntries} 个修改），可用撤销逐步恢复`);
  else if (revertedBatches || revertedEntries) toast(`已回退 ${revertedBatches} 条变更集（${revertedEntries} 个修改），跳过 ${allSkipped.length} 条：${summarizeSkippedReasons(allSkipped)}`);
  else toast(`未能回退：跳过 ${allSkipped.length} 条：${summarizeSkippedReasons(allSkipped)}`);
  renderChangesets();
}

// 设计稿 8.3：撤销刚才的回退（或重做回退）时同步变更集状态；文本已偏离则不动，不猜测。
export async function handleDocumentHistoryChange(direction, beforeText, afterText) {
  const last = lastChangesetRevert;
  if (!last || typeof beforeText !== 'string' || typeof afterText !== 'string') return;
  let targetStatus = null;
  if (direction === 'undo' && beforeText === last.afterText && afterText === last.beforeText) targetStatus = 'applied';
  else if (direction === 'redo' && beforeText === last.beforeText && afterText === last.afterText) targetStatus = 'rolledBack';
  if (!targetStatus) return;
  const record = aiChangesets.find((item) => item.id === last.id);
  if (!record || record.status === targetStatus) return;
  try {
    const patch = targetStatus === 'rolledBack' ? { status: 'rolledBack', rolledBackAt: new Date().toISOString() } : { status: 'applied', rolledBackAt: null };
    const result = await window.desktop.ai.changesetUpdate(last.id, patch);
    if (!result?.ok || !result.changeset) return;
    const index = aiChangesets.findIndex((item) => item.id === last.id);
    if (index >= 0) aiChangesets[index] = result.changeset;
    if (targetStatus === 'applied') changesetPartial.delete(last.id);
    renderChangesets();
  } catch { /* 同步失败保持现有展示，不打断编辑 */ }
}

function instructionSummary(record) {
  const raw = String(record.instruction || '').trim();
  if (!raw) return '（无指令摘要）';
  return raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
}

function buildChangesetCard(record) {
  const status = changesetStatusOf(record);
  const skipped = changesetPartial.get(record.id)?.skipped || [];
  const open = changesetOpenIds.has(record.id);
  const dangling = changesetIsDangling(record);
  const entriesHtml = record.entries.map((entry, index) => {
    const long = entry.original.length > 240 || entry.suggested.length > 240;
    const key = `${record.id}:${index}`;
    const expanded = changesetUiOpen.has(key);
    const conflict = skipped.find((item) => item.index === index);
    return `<div class="ai-changeset-entry${long ? ' is-long' : ''}${expanded ? ' is-open' : ''}" data-entry-index="${index}">
      <div class="ai-changeset-entry-head"><span class="ai-changeset-entry-label">${escapeHtml(entry.label || `条目 ${index + 1}`)}</span>${entry.truncated ? '<span class="ai-changeset-truncated">片段超长已截断</span>' : ''}${conflict ? `<span class="ai-changeset-conflict">冲突：${escapeHtml(conflict.reason)}</span>` : ''}</div>
      <div class="ai-changeset-row ai-changeset-before"><span class="ai-changeset-tag">修改前</span><s>${escapeHtml(entry.original || '（空）')}</s></div>
      <div class="ai-changeset-row ai-changeset-after"><span class="ai-changeset-tag">修改后</span><ins>${escapeHtml(entry.suggested || '（空）')}</ins></div>
      ${long ? `<button type="button" class="ai-changeset-expand" data-changeset-expand="${escapeAttr(key)}" aria-expanded="${expanded}">${expanded ? '收起' : '展开全文'}</button>` : ''}
    </div>`;
  }).join('');
  return `<article class="ai-changeset-card" data-changeset="${escapeAttr(record.id)}" data-status="${status.key}">
    <div class="ai-changeset-card-head">
      <span class="ai-changeset-source">${escapeHtml(CHANGESET_SOURCE_LABELS[record.source] || record.source)}</span>
      <span class="ai-changeset-time">${escapeHtml(formatTaskTime(record.createdAt))}</span>
      <span class="ai-changeset-status" data-status="${status.key}">${status.label}</span>
    </div>
    <div class="ai-changeset-instruction" data-tip="${escapeAttr(String(record.instruction || '').slice(0, 200))}">${escapeHtml(instructionSummary(record))}</div>
    <div class="ai-changeset-meta">${record.entries.length} 条 · ${escapeHtml(CHANGESET_MODE_LABELS[record.mode] || record.mode)} · ${escapeHtml(record.doc.filename)}${dangling ? ' · <span class="ai-changeset-dangling">文档已不在原位置</span>' : ''}</div>
    ${skipped.length ? `<div class="ai-changeset-partial">部分冲突：跳过 ${skipped.length} 条（${escapeHtml(summarizeSkippedReasons(skipped))}）；其余修改已回退</div>` : ''}
    <div class="ai-changeset-actions">
      <button type="button" class="ai-changeset-toggle" data-changeset-toggle="${escapeAttr(record.id)}" aria-expanded="${open}">${open ? '收起 diff' : '查看 diff'}</button>
      ${record.status === 'applied' ? `<button type="button" class="ai-changeset-revert is-danger" data-changeset-revert="${escapeAttr(record.id)}">回退此条</button>` : ''}
    </div>
    <div class="ai-changeset-diff"${open ? '' : ' hidden'}>${entriesHtml}</div>
  </article>`;
}

// 面板对话流与控制台中栏「成果」共用同一份变更集渲染（WG5.3）：DOM 结构一致，
// 点击统一走 onChangesetClick 代理，避免两套状态口径漂移。
function renderChangesetsInto(container) {
  if (!container) return;
  if (!changesetAvailable() || !aiChangesets.length) { container.innerHTML = ''; return; }
  const marker = changesetSaveMarker;
  const eligible = aiChangesets.filter((item) => item.status === 'applied' && Date.parse(item.createdAt) >= marker).length;
  const ordered = aiChangesets.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1));
  container.innerHTML = `<div class="ai-changesets-head">
      <span class="ai-changesets-title">AI 变更集</span>
      <button type="button" ${container.id === 'ai-changesets' ? 'id="ai-revert-unsaved"' : ''} class="ai-changeset-batch is-danger" data-changeset-revert-all ${eligible ? '' : 'disabled'} data-tip="回退上次保存之后仍已应用的全部 AI 变更（按时间逆序，冲突条目跳过）" aria-label="回退全部未保存前的 AI 变更">回退全部未保存前的 AI 变更</button>
    </div>${ordered.map((record) => buildChangesetCard(record)).join('')}`;
}

function renderChangesets() {
  const panel = document.getElementById('ai-changesets');
  if (panel) renderChangesetsInto(panel);
  // 中栏卡片容器只在中栏已渲染时存在；变更集变化（切文档、应用、回退）时同步重绘。
  const consoleHost = document.getElementById('console-changesets');
  if (consoleHost) renderChangesetsInto(consoleHost);
}

function onChangesetClick(event) {
  const expand = event.target.closest('[data-changeset-expand]');
  if (expand) {
    const key = expand.dataset.changesetExpand;
    const entry = expand.closest('.ai-changeset-entry');
    const open = !changesetUiOpen.has(key);
    if (open) changesetUiOpen.add(key); else changesetUiOpen.delete(key);
    entry?.classList.toggle('is-open', open);
    expand.textContent = open ? '收起' : '展开全文';
    expand.setAttribute('aria-expanded', String(open));
    return;
  }
  const toggle = event.target.closest('[data-changeset-toggle]');
  if (toggle) {
    const id = toggle.dataset.changesetToggle;
    if (changesetOpenIds.has(id)) changesetOpenIds.delete(id); else changesetOpenIds.add(id);
    renderChangesets();
    return;
  }
  const revert = event.target.closest('[data-changeset-revert]');
  if (revert) { revertChangesetById(revert.dataset.changesetRevert); return; }
  const batch = event.target.closest('[data-changeset-revert-all]');
  if (batch && !batch.disabled) { revertAllUnsavedChangesets(); return; }
}

// 保存成功时重置「未保存前」起点：批量回退只覆盖上次保存之后的 AI 变更。
document.addEventListener('inkleaf:document-saved', () => {
  changesetSaveMarker = Date.now();
  renderChangesets();
});

// 行内建议（阶段 L2）。候选只在内存里：spec 要求「候选数组不落库，只有采纳的那一条成为提案」。
// 代价是 L2 期间正文没有 data-proposal 标记（那是仓库快照画的）——这是有意的，
// 为了高亮先把候选塞进仓库，那条约束第一步就破了。
let inlineState = null; // { actionKey, instruction?, label, offsets, readonly, items: [{original, suggested}], index, anchor }
let inlineCard = null;
// 选区矩形必须在发起时记下：点浮条按钮会移动焦点，事后再取 window.getSelection() 已经是空的。
let lastSelectionRect = null;
// 2026-12-19（D4）：面板只有一个对话流与一个 composer；mode 只是「这次把输入框里的内容发给谁」，
// 不是六个并列页面（页面容器已删除，所有结果都留在同一个 #ai-stream 里）。
let aiPanelMode = 'chat';
// 自由指令的选区输入：点进浮条输入框会让选区塌缩，所以文本与偏移在弹条时就固定下来。
let selectionToolbarText = '';
let selectionToolbarOffsets = null;
let selectionToolbarPinned = false;
// 自由指令生成的提案/只读卡重新生成时仍需原始指令；提案仓库不保存扩展字段，放在本层映射里。
const aiProposalInstructions = new Map();
const aiProposalTaskIds = new Map(); // 任务来源提案 → 所属 taskId（R6：变更集挂 taskId，非任务来源 null）
// D4 的单一对话流：所有结果都落在 #ai-stream 里滚动，各结果区自身不再滚动。
function scrollAIToBottom() {
  const stream = document.getElementById('ai-stream');
  if (stream) stream.scrollTop = stream.scrollHeight;
}

const AI_ACTION_LABELS = {
  rewrite: '改写',
  condense: '精简',
  expand: '扩写',
  explain: '解释',
  logic: '检查逻辑',
};

// 统一 composer 的六种意图（快捷 chips）：只决定输入框发送给哪个既有通道，不切页面。
// 范围、权限、上下文提示都在同一个 composer 里，发送前一眼可见。
const AI_COMPOSER_MODES = {
  chat: { label: '问答', chipTip: '就当前文档或所选文件夹提问', sendLabel: '发送', sendTip: '发送问题', placeholder: '就当前文档提问…（键入 @ 引用已导入文档或文件夹）', inputLabel: 'AI 问题' },
  review: { label: '修改', chipTip: '让 AI 提出修改建议，逐条审阅后应用', sendLabel: '审阅', sendTip: '发送修改要求', placeholder: '描述你希望如何修改文档…（键入 @ 引用已导入文档或文件夹）', inputLabel: '修改要求' },
  generate: { label: '生成', chipTip: '按参考资料生成新文档草稿，先审阅不写盘', sendLabel: '生成', sendTip: '生成草稿', placeholder: '想写什么？如「基于这些笔记整理一份读书笔记」…', inputLabel: '生成要求' },
  organize: { label: '整理', chipTip: '整理或结构化当前文档，产出草稿或补全提案', sendLabel: '整理', sendTip: '开始整理', placeholder: '选择整理方式后发送；结构化 / 知识卡片产出草稿，章节补全产出修改提案', inputLabel: '整理要求' },
  task: { label: '任务', chipTip: '交给 Agent 执行一步任务，只读并产出修改建议', sendLabel: '开始', sendTip: '开始任务', placeholder: '描述要让 Agent 做的事，如「找出文档里的逻辑漏洞并给出修改建议」…', inputLabel: '任务目标' },
  analysis: { label: '分析', chipTip: '统计文档结构与生成摘要（不修改文档）', sendLabel: '分析', sendTip: '分析文档', placeholder: '点击上方「分析文档结构」或「生成摘要」…', inputLabel: '分析要求' },
};
const AI_COMPOSER_MODE_KEYS = ['chat', 'review', 'generate', 'organize', 'task', 'analysis'];

const AI_HISTORY_LIMIT = 20;
const AI_BUSY_BUTTONS = ['ai-analyze-btn', 'ai-summarize-btn'];
const TASK_STEP_OUTCOMES = new Set(['ok', 'rejected', 'error']);
// 理解型动作只产出回答，不提供"接受"写入，避免用解释文字覆盖原文。
const AI_READONLY_ACTIONS = new Set(['explain', 'logic']);
// 文档切换计数：请求返回时若已换文档，结果直接丢弃，避免串到新文档。
let aiContextVersion = 0;
// 最近一次分析/摘要对应的文档内容，用于提示结果是否过期。
let aiAnalysisSnapshot = null;
let aiAnalysisMode = null;
let aiAnalysisStale = false;
const ANALYSIS_PLACEHOLDER = '<div class="ai-analysis-placeholder">点击上方按钮分析当前文档</div>';
// 任务运行时（17C）：同一时间最多一个任务；事件按 taskId + 文档版本双重校验，串台的直接丢弃。
let aiTask = null; // { id, version, run, waiting, steps, trace, text, timer, startedAt, stepEls: Map }
// 功能 8 / 9 的待审阅草稿：只在内存里，用户显式保留方式之前不落盘。
let genDraft = null;
let orgDraft = null;
// 窄条状态圆点：只反映既有任务事件流的终态，不轮询、不新增通道。none 无任务 / running 运行中 /
// done 完成 / error 失败；用户中断（cancelled）回到 none。
let aiRailStatus = 'none';
const RAIL_STATUSES = new Set(['none', 'running', 'done', 'error']);

// 切换文档时清空问答、审阅、文档分析与待处理提案，避免旧文档的数据串到新文档。
// docKey 是新文档的键；清掉的是离开的那份文档的提案桶，再切到新桶。
export function resetAIContext(docKey) {
  aiContextVersion += 1;
  aiConversation = [];
  aiProposalSelections.clear();
  aiProposalInstructions.clear();
  aiProposalTaskIds.clear();
  selectionToolbarText = '';
  selectionToolbarOffsets = null;
  selectionToolbarPinned = false;
  clearProposals(aiDocKey);
  // 任务针对的旧文档：让它跑完只会把提案写进错误的桶，切文档即中断。
  cancelAITask('已切换文档，任务已中断');
  // 待审阅草稿绑定旧文档：切文档即丢弃，不串到新文档。
  genDraft = null;
  orgDraft = null;
  for (const wrap of ['ai-gen-draft', 'ai-org-draft']) {
    const el = document.getElementById(wrap);
    if (el) { el.hidden = true; el.replaceChildren(); }
  }
  if (typeof docKey === 'string' && docKey) aiDocKey = docKey;
  // D2 变更集按 docKey 隔离：切文档先清空当前缓存再按新键拉取，旧文档的卡片不会串过来。
  aiChangesets = [];
  changesetPartial.clear();
  changesetOpenIds.clear();
  changesetUiOpen.clear();
  lastChangesetRevert = null;
  changesetSaveMarker = Date.now();
  changesetLoadSeq += 1;
  renderChangesets();
  if (changesetAvailable()) loadChangesets(aiDocKey);
  aiAnalysisSnapshot = null;
  aiAnalysisMode = null;
  setAnalysisStale(false);
  const chat = document.getElementById('ai-messages');
  const review = document.getElementById('ai-review-messages');
  const analysis = document.getElementById('ai-analysis-content');
  const task = document.getElementById('ai-task-messages');
  if (chat) chat.innerHTML = '';
  if (review) review.innerHTML = '';
  if (task) task.innerHTML = '';
  if (analysis) analysis.innerHTML = ANALYSIS_PLACEHOLDER;
  setTaskRunning(false);
  setRailStatus('none');
  hideSelectionToolbar();
  // 行内候选同样绑定旧文档：切文档后它还浮在那儿，用户选中新文档的文字时会被旧卡挡住。
  dismissInline();
}

// 改键但内容不变的路径（另存为 / 首次保存 / 重命名）不经 apply：提案桶跟着键搬而不是清空，
// 否则面板查旧桶仍显旧卡、正文标记查新桶消失、新提案写进旧桶。
export function moveAIContext(nextKey) {
  if (typeof nextKey !== 'string' || !nextKey || nextKey === aiDocKey) return;
  // 前提：另存为 / 首次保存 / 改名只换键、不换内容——所以这里不递增 aiContextVersion、不取消运行中任务，
  // 任务成果落到新桶与审阅提案一致。若这条路径的语义将来变成「换了一份内容」，版本与任务取消都要回补。
  // 先改键再搬：搬桶会同步通知订阅方（面板按 aiDocKey 重绘），此时键必须已经是新的。
  const previous = aiDocKey;
  aiDocKey = nextKey;
  moveProposals(previous, nextKey);
  // 变更集按 docKey 存储：换键后按新键重新拉取（首版不做旧键记录的自动搬迁或重定位）。
  aiChangesets = [];
  changesetPartial.clear();
  changesetOpenIds.clear();
  changesetUiOpen.clear();
  changesetSaveMarker = Date.now();
  changesetLoadSeq += 1;
  renderChangesets();
  if (changesetAvailable()) loadChangesets(nextKey);
}

// 文档内容变化时由 app.js 调用：与最近一次分析的内容不一致就标记过期，
// 并刷新上下文提示——否则用户在面板打开期间把文档写到超长后，
// 「整篇发送」的提示会一直停在旧状态，与实际行为不符。
export function markAIDocumentChanged(currentText) {
  refreshContextNotice();
  if (aiAnalysisSnapshot === null) return;
  setAnalysisStale(typeof currentText === 'string' ? currentText !== aiAnalysisSnapshot : true);
}

function setAnalysisStale(stale) {
  if (aiAnalysisStale === stale) return;
  aiAnalysisStale = stale;
  const banner = document.getElementById('ai-analysis-stale');
  if (banner) banner.hidden = !stale;
  const tab = document.querySelector('#ai-panel .ai-tab[data-tab="analysis"]');
  if (tab) tab.classList.toggle('is-stale', stale);
}

function setAIBusy(value) {
  aiBusy = value;
  for (const id of AI_BUSY_BUTTONS) {
    const button = document.getElementById(id);
    if (button) button.disabled = value;
  }
  syncComposerSend();
}

// 多轮对话：只保留最近的往返，和历史一起发给主进程。
function rememberAIExchange(question, answer) {
  aiConversation.push({ role: 'user', content: question }, { role: 'assistant', content: answer });
  if (aiConversation.length > AI_HISTORY_LIMIT) aiConversation = aiConversation.slice(-AI_HISTORY_LIMIT);
}

function addAILoading(container, text) {
  if (!container) return null;
  const message = document.createElement('div');
  message.className = 'ai-message ai-message-assistant ai-message-loading';
  message.innerHTML = `<div class="ai-message-content">${escapeHtml(text)}</div>`;
  container.appendChild(message);
  scrollAIToBottom();
  return message;
}

export async function initAI() {
  if (!window.desktop?.ai) return;
  try {
    aiActions = await window.desktop.ai.actions();
    const status = await window.desktop.ai.providerStatus();
    aiProviderStatus = { ...aiProviderStatus, ...status };
    aiProviderConfigured = !!status.configured;
  } catch {
    aiActions = Object.entries(AI_ACTION_LABELS).map(([key, label]) => ({ key, label }));
  }
  // 阈值来自主进程，失败也不影响面板可用。
  await loadContextLimits();
  // 面板创建失败不能影响编辑器主流程：AI 只是可选能力。
  try {
    createAIPanel();
    setupConsoleComposer();
    createSelectionToolbar();
    createProviderSettingsDialog();
    updateAIUI();
    // WP4.1：范围由输入框 @ 引用驱动，不再有常驻范围勾选；工作区白名单只用于 @ 候选。
    if (typeof window.desktop?.ai?.workspace === 'function') loadChatScopeOptions();
    restoreAgentPanelWidth();
  } catch (error) {
    console.error('AI 面板初始化失败', error);
  }
}

export function isAIAvailable() {
  return !!window.desktop?.ai;
}

function createAIPanel() {
  const panel = document.createElement('aside');
  panel.id = 'ai-panel';
  panel.className = 'ai-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'AI 助手面板');
  const chipHtml = AI_COMPOSER_MODE_KEYS.map((key) => {
    const def = AI_COMPOSER_MODES[key];
    const on = key === aiPanelMode;
    return `<button type="button" class="ai-tab ai-chip ai-menu-item" role="menuitemradio" data-tab="${key}" aria-checked="${on ? 'true' : 'false'}" aria-pressed="${on ? 'true' : 'false'}" data-tip="${escapeAttr(def.chipTip)}"><span class="ai-menu-title">${escapeHtml(def.label)}</span><span class="ai-menu-desc">${escapeHtml(def.chipTip)}</span></button>`;
  }).join('');
  panel.innerHTML = `
    <div class="ai-panel-header">
      <span class="ai-panel-title">AI 助手</span>
      <button type="button" class="agent-return-doc" hidden>返回文档</button>
      <div class="ai-panel-actions">
        <button type="button" class="ai-panel-action" id="ai-history-btn" data-icon="history" aria-haspopup="dialog" aria-expanded="false" aria-label="历史任务" data-tip="历史任务">${iconSvg('history')}<span class="ai-badge" id="ai-history-count" hidden></span></button>
        <div class="ai-head-menu-wrap">
          <button type="button" class="ai-panel-action ai-apply-trigger" id="ai-apply-mode-btn" aria-haspopup="menu" aria-expanded="false" data-icon="zap" aria-label="修改权限：直改" data-tip="修改权限：直改">${iconSvg('zap')}<span class="ai-apply-short" id="ai-apply-mode-short">直改</span>${iconSvg('chevron-down')}</button>
          <div class="ai-menu ai-apply-menu" id="ai-apply-mode-menu" role="menu" aria-label="AI 修改权限" hidden>
            <button type="button" class="ai-menu-item" role="menuitemradio" data-apply-mode="direct" data-apply-legacy="auto" aria-checked="true"><span class="ai-menu-title">直改</span><span class="ai-menu-desc">AI 修改直接写入当前文档，并记录为可回退的变更集</span></button>
            <button type="button" class="ai-menu-item" role="menuitemradio" data-apply-mode="confirmed" data-apply-legacy="manual" aria-checked="false"><span class="ai-menu-title">先确认再应用</span><span class="ai-menu-desc">提案需逐条采纳后才进入文档，采纳后同样记录变更集</span></button>
          </div>
        </div>
        <div class="ai-head-menu-wrap">
          <button type="button" class="ai-panel-action" id="ai-layout-btn" data-icon="panel-left" aria-haspopup="menu" aria-expanded="false" aria-label="面板布局：并排" data-tip="面板布局：并排">${iconSvg('panel-left')}</button>
          ${AGENT_SWITCH_HTML}
        </div>
        <button type="button" class="agent-collapse" data-icon="chevron-right" aria-label="收起面板为窄条" data-tip="收起面板为窄条">${iconSvg('chevron-right')}</button>
        <button type="button" class="agent-expand" hidden data-icon="chevron-left" aria-label="展开面板" data-tip="展开面板">${iconSvg('chevron-left')}</button>
        <span class="agent-status-dot" data-state="none" role="status" aria-label="当前无任务"></span>
        <button type="button" class="ai-panel-close" data-icon="close" aria-label="关闭 AI 面板" data-tip="关闭 AI 面板">${iconSvg('close')}</button>
      </div>
    </div>
    <div class="ai-panel-body">
      <div class="ai-stream" id="ai-stream">
        <div class="ai-changesets" id="ai-changesets"></div>
        <div class="ai-proposals" id="ai-review-messages"></div>
        <div class="ai-messages" id="ai-messages"></div>
        <div class="ai-messages ai-task-messages" id="ai-task-messages"></div>
        <div class="ai-draft" id="ai-gen-draft" hidden></div>
        <div class="ai-draft" id="ai-org-draft" hidden></div>
        <div class="ai-analysis-view" id="ai-analysis-view" hidden>
          <div class="ai-analysis-stale" id="ai-analysis-stale" hidden>
            <span>文档已修改，以下结果可能已过期</span>
            <button type="button" id="ai-analysis-refresh" data-tip="按当前文档重新生成结果" aria-label="按当前文档重新生成结果">重新分析</button>
          </div>
          <div class="ai-analysis-controls">
            <button type="button" id="ai-analyze-btn" class="ai-analysis-btn">分析文档结构</button>
            <button type="button" id="ai-summarize-btn" class="ai-analysis-btn">生成摘要</button>
          </div>
          <div class="ai-analysis-content" id="ai-analysis-content">
            ${ANALYSIS_PLACEHOLDER}
          </div>
        </div>
      </div>
      <div class="ai-composer" id="ai-composer" role="group" aria-label="AI 输入区">
        <div class="ai-task-scope ai-org-modes" id="ai-org-modes" role="group" aria-label="整理方式" hidden>
          <label><input type="radio" name="ai-org-mode" value="structure" checked> 结构化整理</label>
          <label><input type="radio" name="ai-org-mode" value="card"> 知识卡片</label>
          <label><input type="radio" name="ai-org-mode" value="outline"> 章节补全（修改提案）</label>
        </div>
        <div class="ai-input-row ai-mention-host">
          <div class="ai-composer-modes">
            <button type="button" class="ai-mode-capsule" id="ai-mode-btn" aria-haspopup="menu" aria-expanded="false" data-icon="message" data-tip="当前意图：问答" aria-label="当前意图：问答"><span id="ai-mode-label">问答</span>${iconSvg('chevron-down')}</button>
            <div class="ai-menu ai-mode-menu" id="ai-mode-menu" role="menu" aria-label="选择意图" hidden>${chipHtml}</div>
          </div>
          <div class="ai-mention-wrap">
            <div class="ai-mention-chips" aria-label="已引用条目"></div>
            <input type="text" id="ai-task-goal" placeholder="" aria-label="输入给 AI 的内容" aria-expanded="false" autocomplete="off">
          </div>
          <button type="button" id="ai-task-start" data-icon="send" data-tip="发送问题" aria-label="发送问题">${iconSvg('send')}<span class="btn-label">发送</span></button>
        </div>
        <div class="ai-context-notice" id="ai-context-notice" hidden></div>
      </div>
    </div>
    <div class="ai-history-drawer" id="ai-task-history-wrap" role="dialog" aria-modal="false" aria-label="历史任务" hidden>
      <div class="ai-history-head">
        <span class="ai-task-history-label">历史任务</span>
        <span class="ai-history-drawer-count" id="ai-history-drawer-count"></span>
        <button type="button" class="ai-panel-action" id="ai-history-close" data-icon="close" aria-label="关闭历史" data-tip="关闭历史">${iconSvg('close')}</button>
      </div>
      <div class="ai-history-search-row">
        <input type="search" id="ai-task-search" placeholder="搜索历史任务…" aria-label="搜索任务历史">
      </div>
      <ul class="ai-task-history-list" id="ai-task-history"></ul>
    </div>
    <div class="ai-panel-gutter" id="ai-panel-gutter" role="separator" aria-orientation="vertical" aria-label="拖拽调整 AI 面板宽度，双击复位" data-tip="拖拽调宽 · 双击复位" tabindex="0"></div>
    <div class="ai-confirm-bar" id="ai-confirm-bar" hidden>
      <span id="ai-confirm-count" aria-live="polite">已选 0/0</span>
      <button type="button" id="ai-apply-selected" disabled>应用所选</button>
    </div>`;
  // 卡片、确认条与正文标记都由仓库快照渲染；面板建好后订阅一次即可。
  document.body.appendChild(panel);
  mountAgentSwitch(panel.querySelector('.ai-panel-header'));
  panel.querySelector('#ai-apply-selected').onclick = () => applySelectedProposals();
  subscribe(() => { renderProposalCards(); updateConfirmBar(); });
  // D2 变更集卡片的事件代理：查看 diff / 回退此条 / 长片段展开 / 批量回退。
  panel.querySelector('#ai-changesets')?.addEventListener('click', onChangesetClick);
  renderChangesets();
  if (changesetAvailable()) loadChangesets(aiDocKey);

  panel.querySelector('.ai-panel-close').onclick = () => toggleAIPanel(false);
  // 抽屉态下全屏覆盖：显式「返回文档」入口，与 × 同一个关闭路径，不新增开关通道。
  panel.querySelector('.agent-return-doc').onclick = () => { setAgentPanel('hidden'); syncPanelVisibility(true); };
  // 方案 ③：悬浮态收成窄条 / 从窄条展开；折叠状态只在渲染层（agent-panel-state.js）。
  panel.querySelector('.agent-collapse').onclick = () => setAgentCollapsed(true);
  panel.querySelector('.agent-expand').onclick = () => setAgentCollapsed(false);
  // WP4.1：6 个意图收进胶囊菜单；菜单项保留 .ai-tab[data-tab] 兼容钩子，但视觉/语义是下拉菜单项。
  panel.querySelectorAll('.ai-tab').forEach((chip) => {
    chip.onclick = () => { switchAITab(chip.dataset.tab); setHeaderMenuOpen('ai-mode-menu', 'ai-mode-btn', false, { restoreFocus: true }); };
  });
  bindHeaderMenus(panel);
  panel.querySelector('#ai-history-btn')?.addEventListener('click', () => setHistoryOpen(!aiHistoryOpen, { restoreFocus: true }));
  panel.querySelector('#ai-history-close')?.addEventListener('click', () => setHistoryOpen(false, { restoreFocus: true }));
  panel.querySelectorAll('#ai-apply-mode-menu [data-apply-mode]').forEach((item) => {
    item.addEventListener('click', () => {
      if (isValidApplyMode(item.dataset.applyMode)) setApplyMode(item.dataset.applyMode);
      setHeaderMenuOpen('ai-apply-mode-menu', 'ai-apply-mode-btn', false, { restoreFocus: true });
    });
  });
  panel.querySelector('.agent-switch')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-agent-value]')) setHeaderMenuOpen('ai-layout-menu', 'ai-layout-btn', false);
  });
  panel.querySelector('#ai-task-start').onclick = () => {
    if (aiTask) cancelAITask();
    else sendCurrentMode();
  };
  panel.querySelector('#ai-task-goal').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    // mention picker 打开时 Enter 由它消费（同一输入上两处监听，我们注册在前必须让路）。
    if (mentionPickers.get('ai-task-goal')?.open) return;
    if (aiTask) return;
    sendCurrentMode();
  });
  // 事件流只在桌面端存在；Web/Android 的面板是空态壳，不订阅。
  if (typeof window.desktop?.ai?.onTaskEvent === 'function') {
    window.desktop.ai.onTaskEvent((event) => { handleAITaskEvent(event); handleConsoleTaskEvent(event); });
  }
  if (typeof window.desktop?.ai?.taskList === 'function') {
    panel.querySelector('#ai-task-search')?.addEventListener('input', () => renderTaskHistory());
    panel.querySelector('#ai-task-history')?.addEventListener('click', onTaskHistoryClick);
    if (typeof window.desktop.ai.onTaskChanged === 'function') window.desktop.ai.onTaskChanged(() => refreshTaskHistory());
    refreshTaskHistory();
  }
  // picker 监听在该输入上后挂载；本监听注册在前，浮层打开时主动让路（见上面的 open 判断），
  // 由 picker 的 Enter 落 chip 并 stopImmediatePropagation，避免把刚落的 chip 当发送清掉。
  attachMentionPicker(panel.querySelector('#ai-task-goal'));
  bindAgentGutter(panel);
  // 窄条开合时把圆点状态重绘一次：状态本身只跟任务事件流，这里只对齐可见性。
  document.addEventListener('inkleaf:agent-collapsed', () => { syncRailDot(); syncAgentWidthUI(); });
  // 面板停靠/左位变化时同步布局按钮提示，并收起头部菜单。
  for (const evt of ['inkleaf:agent-panel', 'inkleaf:dock']) {
    document.addEventListener(evt, () => { syncAgentLayoutButton(); setHistoryOpen(false); closeAllHeaderMenus(); });
  }
  panel.querySelector('#ai-analyze-btn').onclick = () => analyzeDocument();
  panel.querySelector('#ai-summarize-btn').onclick = () => summarizeDocument();
  renderApplyModeControl();
  panel.querySelector('#ai-analysis-refresh').onclick = () => {
    if (aiAnalysisMode === 'summary') summarizeDocument();
    else analyzeDocument();
  };
  // 启动时 restoreAgentPanel 已先于面板建好，这里对齐一次可见性与 composer 文案；不抢编辑器焦点。
  switchAITab(aiPanelMode);
  syncPanelVisibility();
}

// 三态控件只在这里定义一次，挂在面板头部（工具栏那份已随「⋯」收口移除；面板关着时
// 用「⋯ → AI 面板」重新打开）。
// 文案以实际形态为准：抽屉态下右 / 左都是全屏抽屉，按钮文字由 app.js 的 dock 同步改成「抽屉」，
// 不再挂着「并排」；left 位按设计稿（two-modes spec §10.6）标「靠左」，不写有误导的「仅 Agent」。
const AGENT_SWITCH_HTML = `<div class="agent-switch ai-menu" id="ai-layout-menu" role="menu" aria-label="Agent 面板位置" hidden>
  <button type="button" class="ai-menu-item" role="menuitemradio" data-agent-value="hidden" data-tip="仅显示文档，收起 Agent 面板" aria-pressed="true">仅文档</button>
  <button type="button" class="ai-menu-item" role="menuitemradio" data-agent-value="right" data-tip="Agent 面板在右侧与文档并排；窗口较窄时自动退为浮层或抽屉" aria-pressed="false">并排</button>
  <button type="button" class="ai-menu-item" role="menuitemradio" data-agent-value="left" data-tip="Agent 面板在左侧，文档在右" aria-pressed="false">靠左</button>
</div>`;
export function mountAgentSwitch(container) {
  // WP4.1：面板里布局菜单已随 header 模板渲染；网页空壳仍用它挂一个可展开的菜单。
  if (!container.querySelector('.agent-switch')) {
    container.insertAdjacentHTML('afterbegin', `<div class="ai-head-menu-wrap"><button type="button" class="ai-panel-action" id="ai-layout-btn" data-icon="panel-left" aria-haspopup="menu" aria-expanded="false" aria-label="面板布局：并排" data-tip="面板布局：并排">${iconSvg('panel-left')}</button>${AGENT_SWITCH_HTML}</div>`);
    const panel = container.closest('#ai-panel');
    if (panel) bindHeaderMenus(panel);
  }
  // 面板可能晚于 restoreAgentPanel 建好，挂载时就按当前位置对齐，不等下一次切换。
  for (const button of container.querySelectorAll('.agent-switch [data-agent-value]')) {
    button.setAttribute('aria-pressed', String(button.dataset.agentValue === getAgentPanel()));
  }
  syncAgentLayoutButton();
}

// 面板可见性只在这里与 body[data-agent] 对齐；其他地方不再直接写 panel.hidden。
export function syncPanelVisibility(focusInput = false) {
  const panel = document.getElementById('ai-panel');
  if (!panel) return;
  const hidden = getAgentPanel() === 'hidden';
  panel.hidden = hidden;
  if (hidden) {
    closeAllHeaderMenus();
    setHistoryOpen(false);
  }
  syncAgentLayoutButton();
  syncAgentWidthUI();
  const input = panel.querySelector('#ai-task-goal');
  if (!hidden && focusInput && input) input.focus({ preventScroll: true });
}

// Web / Android 没有 desktop.ai，initAI 不会运行，面板 DOM 也就不存在。
// 这里建一个只含空态的壳，让「仅文档 / 并排 / 仅 Agent」入口在三端行为一致。
export function ensureAgentPanelShell() {
  if (document.getElementById('ai-panel')) return;
  const panel = document.createElement('aside');
  panel.id = 'ai-panel';
  panel.className = 'ai-panel ai-unavailable';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'AI 助手面板');
  panel.innerHTML = `
    <div class="ai-panel-header">
      <span class="ai-panel-title">AI 助手</span>
      <button type="button" class="agent-return-doc" hidden>返回文档</button>
      <button type="button" class="ai-panel-close" data-icon="close" aria-label="关闭 AI 面板" data-tip="关闭 AI 面板">${iconSvg('close')}</button>
    </div>
    <p class="ai-unavailable-text">AI 助手仅在 Windows 桌面版可用。当前为网页预览，不提供问答与修改建议；打开桌面版后可就当前文档问答、逐条审阅修改建议。文档内容只在发送时经你配置的服务处理。</p>`;
  panel.querySelector('.ai-panel-close').onclick = () => toggleAIPanel(false);
  panel.querySelector('.agent-return-doc').onclick = () => { setAgentPanel('hidden'); syncPanelVisibility(true); };
  mountAgentSwitch(panel.querySelector('.ai-panel-header'));
  const shellGutter = document.createElement('div');
  shellGutter.className = 'ai-panel-gutter';
  shellGutter.id = 'ai-panel-gutter';
  shellGutter.setAttribute('role', 'separator');
  shellGutter.setAttribute('aria-orientation', 'vertical');
  shellGutter.setAttribute('aria-label', '拖拽调整 AI 面板宽度，双击复位');
  shellGutter.dataset.tip = '拖拽调宽 · 双击复位';
  shellGutter.tabIndex = 0;
  panel.appendChild(shellGutter);
  document.body.appendChild(panel);
  bindAgentGutter(panel);
  syncPanelVisibility();
}

function createSelectionToolbar() {
  const toolbar = document.createElement('div');
  toolbar.id = 'ai-selection-toolbar';
  toolbar.className = 'ai-selection-toolbar';
  toolbar.hidden = true;
  // D4：不再是五个固定动作按钮的浮条，而是「选区内联指令输入框 + 快捷 chips」的轻量输入层。
  toolbar.setAttribute('role', 'dialog');
  toolbar.setAttribute('aria-modal', 'false');
  toolbar.setAttribute('aria-label', 'AI 选区指令');
  document.body.appendChild(toolbar);
  aiSelectionToolbar = toolbar;
}

function createProviderSettingsDialog() {
  const dialog = document.createElement('dialog');
  dialog.id = 'ai-settings-dialog';
  dialog.className = 'ai-settings-dialog';
  dialog.innerHTML = `
    <form method="dialog" class="ai-settings-form">
      <h2>AI 服务设置</h2>
      <p class="ai-settings-hint">配置 OpenAI 兼容的 AI 服务。API Key 存储在本机安全存储中，不会写入文档或同步文件。</p>
      <label>服务名称
        <input type="text" id="ai-provider-name" placeholder="例如：OpenAI / DeepSeek / 通义千问">
      </label>
      <label>服务地址
        <input type="url" id="ai-provider-url" placeholder="https://api.openai.com/v1">
      </label>
      <label>模型
        <input type="text" id="ai-provider-model" placeholder="gpt-4o-mini">
      </label>
      <label>API Key
        <input type="password" id="ai-provider-key" placeholder="sk-...">
      </label>
      <div class="ai-settings-actions">
        <button type="button" id="ai-provider-save">保存</button>
        <button type="button" id="ai-provider-clear">清除配置</button>
        <button type="submit" value="cancel">关闭</button>
      </div>
      <div class="ai-provider-status" id="ai-provider-status"></div>
    </form>`;
  document.body.appendChild(dialog);

  dialog.querySelector('#ai-provider-save').onclick = async (e) => {
    e.preventDefault();
    await saveAIProvider();
  };
  dialog.querySelector('#ai-provider-clear').onclick = async (e) => {
    e.preventDefault();
    await clearAIProvider();
  };
  // 「关闭」是表单里唯一的 submit 按钮，输入框内回车会触发隐式提交直接关掉对话框，
  // 填了一半的配置就丢了。这里把输入框内的回车改为保存（输入法组合态除外）。
  dialog.querySelectorAll('input').forEach((input) => {
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      saveAIProvider();
    });
  });
}

// 长文档会改用检索，用户需要事先知道「这次发送的不是整篇」，否则会误以为 AI 读了全文。
// 阈值由主进程经 ai:limits 下发，不在前端硬编码——两份常量一旦漂移，
// 提示说的发送范围就与实际行为不符。
let aiContextLimits = { document: 32000 };

async function loadContextLimits() {
  try {
    const result = await window.desktop?.ai?.limits?.();
    if (result?.ok && result.limits && typeof result.limits.document === 'number') {
      aiContextLimits = result.limits;
      refreshContextNotice();
    }
  } catch { /* 取不到就沿用保守默认值，提示仍大致正确 */ }
}

// WP4.1：范围由输入框的 @ 引用驱动；默认只发当前文档。
// 文件夹/文档 chip 的 root 来自已导入白名单（workspace.folders），沿用既有 {document, folders} 字段，
// 渲染层不新增字段、不回传任意磁盘路径；真正读哪些、读多少字仍由主进程复核与截断。
let aiWorkspace = null;

function mentionedChips(inputId = 'ai-task-goal') {
  const state = mentionPickers.get(inputId);
  return Array.isArray(state?.chips) ? state.chips : [];
}

function mentionedFolderRoots(inputId = 'ai-task-goal') {
  const allowed = new Set(folderOptions(aiWorkspace).map((option) => option.root));
  const roots = [];
  for (const chip of mentionedChips(inputId)) {
    if (!chip || typeof chip.root !== 'string' || !chip.root) continue;
    // 白名单复核：只认 workspace 已导入文件夹的 root；工作区尚未加载时 chips 也只可能来自白名单候选。
    if (allowed.size && !allowed.has(chip.root)) continue;
    if (!roots.includes(chip.root)) roots.push(chip.root);
  }
  return roots;
}

function selectedComposerScope() {
  return { document: true, folders: mentionedFolderRoots() };
}

function taskScopeFromComposer(inputId = 'ai-task-goal') {
  return { document: true, folders: mentionedFolderRoots(inputId).length > 0 };
}

// WP4.1 极简发送范围告知：
// - 默认（只发当前文档）不显示任何常驻文字；
// - 输入了 @ 文件夹/文档 → chips 本身就是范围展示，不再重复长句；
// - 只在「与默认不一样、必须如实告知」时显示一行 11px 短句（长文档截断/按需检索、任务固定说明、
//   审阅/分析固定读当前文档）；未配置 AI 的 ⚠ 提示仍保留。
function composerNoticeText() {
  const mode = aiPanelMode;
  const length = getText().length;
  const limit = aiContextLimits.document;
  const long = length > limit;
  // D2 拍板：默认直改会直接写入文档并记入变更集；告知口径随权限模式如实变化。
  const direct = applyMode !== 'confirmed';
  if (mode === 'review') {
    if (long) return `审阅固定读当前文档；文档较长（${length} 字），仅发送开头 ${limit} 字`;
    return direct ? '审阅固定读当前文档，直改模式下建议直接写入并记入变更集' : '审阅固定读当前文档，只提出修改建议';
  }
  if (mode === 'analysis') {
    return long
      ? `分析固定读当前文档；文档较长（${length} 字），仅发送开头 ${limit} 字`
      : '分析固定读当前文档，结果只显示在面板';
  }
  if (mode === 'task') {
    const base = direct ? '任务只读所选范围，直改模式下修改直接写入并记入变更集，可随时中断' : '任务只读所选范围、只提议不改文档，可随时中断';
    return long ? `${base}；文档较长仅发送开头 ${limit} 字` : base;
  }
  if (mode === 'generate' || mode === 'organize') {
    return long ? `文档较长（${length} 字），仅发送开头 ${limit} 字` : '';
  }
  // chat：默认只发当前文档 → 不占位；长文档如实告知改走按需检索。
  return long ? `当前文档较长（${length} 字），将按需检索相关段落后再发送` : '';
}

function refreshContextNotice() {
  refreshConsoleNotice();
  const notice = document.querySelector('#ai-context-notice');
  if (!notice) return;
  if (!aiProviderConfigured) {
    notice.innerHTML = '⚠ 尚未配置 AI 服务，请先在「AI → AI 服务设置」中配置。';
    notice.classList.add('ai-notice-warning');
    notice.hidden = false;
    notice.dataset.tip = notice.textContent;
    notice.setAttribute('aria-label', notice.textContent);
    return;
  }
  const text = composerNoticeText();
  notice.classList.remove('ai-notice-warning');
  notice.textContent = text;
  notice.hidden = !text;
  if (text) {
    notice.dataset.tip = text;
    notice.setAttribute('aria-label', text);
  } else {
    delete notice.dataset.tip;
    notice.removeAttribute('aria-label');
  }
}

// 权限模式入口收进面板头部：图标 + 当前态短词 + 两项菜单（选中态 aria-checked）。
function renderApplyModeControl() {
  const button = document.getElementById('ai-apply-mode-btn');
  if (!button) return;
  const confirmed = applyMode === 'confirmed';
  const short = confirmed ? '先确认' : '直改';
  const icon = confirmed ? 'shield' : 'zap';
  const tip = `修改权限：${short}`;
  button.innerHTML = `${iconSvg(icon)}<span class="ai-apply-short" id="ai-apply-mode-short">${short}</span>${iconSvg('chevron-down')}`;
  button.dataset.icon = icon;
  button.dataset.tip = tip;
  button.setAttribute('aria-label', tip);
  button.removeAttribute('title');
  document.querySelectorAll('#ai-apply-mode-menu [data-apply-mode]').forEach((item) => {
    const on = item.dataset.applyMode === applyMode;
    item.setAttribute('aria-checked', String(on));
    item.classList.toggle('active', on);
  });
}

function closeAllHeaderMenus(options = {}) {
  for (const [menuId, triggerId] of HEADER_MENUS) {
    const menu = document.getElementById(menuId);
    const trigger = document.getElementById(triggerId);
    if (!menu || !trigger || menu.hidden) continue;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (options.restoreFocus) trigger.focus({ preventScroll: true });
  }
}

const HEADER_MENUS = [
  ['ai-mode-menu', 'ai-mode-btn'],
  ['ai-apply-mode-menu', 'ai-apply-mode-btn'],
  ['ai-layout-menu', 'ai-layout-btn'],
];

function setHeaderMenuOpen(menuId, triggerId, open, options = {}) {
  const menu = document.getElementById(menuId);
  const trigger = document.getElementById(triggerId);
  if (!menu || !trigger) return;
  if (open) {
    closeAllHeaderMenus();
    setHistoryOpen(false);
  }
  menu.hidden = !open;
  trigger.setAttribute('aria-expanded', String(open));
  if (open) {
    if (options.focus) {
      const first = menu.querySelector('button:not([disabled])');
      first?.focus({ preventScroll: true });
    }
  } else if (options.restoreFocus) {
    trigger.focus({ preventScroll: true });
  }
}

function toggleHeaderMenu(menuId, triggerId) {
  const menu = document.getElementById(menuId);
  if (!menu) return;
  setHeaderMenuOpen(menuId, triggerId, menu.hidden, { focus: true });
}

function bindHeaderMenus(panel) {
  if (!panel || panel.dataset.menusBound === '1') return;
  panel.dataset.menusBound = '1';
  panel.querySelector('#ai-mode-btn')?.addEventListener('click', () => toggleHeaderMenu('ai-mode-menu', 'ai-mode-btn'));
  panel.querySelector('#ai-apply-mode-btn')?.addEventListener('click', () => toggleHeaderMenu('ai-apply-mode-menu', 'ai-apply-mode-btn'));
  panel.querySelector('#ai-layout-btn')?.addEventListener('click', () => toggleHeaderMenu('ai-layout-menu', 'ai-layout-btn'));
  document.addEventListener('mousedown', (event) => {
    const target = event.target;
    for (const [menuId, triggerId] of HEADER_MENUS) {
      const menu = document.getElementById(menuId);
      const trigger = document.getElementById(triggerId);
      if (menu && trigger && !menu.hidden && !menu.contains(target) && !trigger.contains(target)) {
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      }
    }
    if (aiHistoryOpen) {
      const drawer = document.getElementById('ai-task-history-wrap');
      const btn = document.getElementById('ai-history-btn');
      if (drawer && !drawer.contains(target) && !btn?.contains(target)) setHistoryOpen(false);
    }
  });
  // capture 阶段先于 app.js 与搜索框的原生 Esc 行为接管，保证关掉后焦点回到触发按钮。
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    // 历史条目正在行内重命名时，Esc 先由输入框自己取消重命名，不关抽屉。
    if (aiHistoryOpen && event.target?.closest?.('.ai-task-rename')) return;
    const openMenu = HEADER_MENUS.find(([menuId]) => {
      const menu = document.getElementById(menuId);
      return menu && !menu.hidden;
    });
    if (openMenu) {
      event.preventDefault();
      event.stopPropagation();
      setHeaderMenuOpen(openMenu[0], openMenu[1], false, { restoreFocus: true });
      return;
    }
    if (aiHistoryOpen) {
      event.preventDefault();
      event.stopPropagation();
      setHistoryOpen(false, { restoreFocus: true });
    }
  }, true);
}

function syncAgentLayoutButton() {
  const button = document.getElementById('ai-layout-btn');
  if (!button) return;
  const value = getAgentPanel();
  let label = '并排';
  if (value === 'hidden') label = '仅文档';
  else if (value === 'left') label = '靠左';
  else if (document.body.dataset.dock === 'drawer') label = '抽屉';
  else if (document.body.dataset.dock === 'floating') label = '浮层';
  const tip = `面板布局：${label}`;
  button.dataset.tip = tip;
  button.setAttribute('aria-label', tip);
  button.removeAttribute('title');
}

// --- 历史任务抽屉（WP4.1：从对话流移出，改为面板头部入口）-----------------------
let aiHistoryOpen = false;

function setHistoryOpen(open, options = {}) {
  const drawer = document.getElementById('ai-task-history-wrap');
  const button = document.getElementById('ai-history-btn');
  if (!drawer || !button) return;
  if (open) closeAllHeaderMenus();
  aiHistoryOpen = !!open;
  drawer.hidden = !aiHistoryOpen;
  button.setAttribute('aria-expanded', String(aiHistoryOpen));
  button.classList.toggle('active', aiHistoryOpen);
  if (aiHistoryOpen) {
    renderTaskHistory();
    document.getElementById('ai-task-search')?.focus({ preventScroll: true });
  } else if (options.restoreFocus) {
    button.focus({ preventScroll: true });
  }
}

async function loadChatScopeOptions() {
  try {
    const result = await window.desktop?.ai?.workspace?.();
    aiWorkspace = result?.workspace || null;
  } catch { aiWorkspace = null; }
  // 工作区白名单只用于 @ 候选与 root 复核；若输入框里已有 @ 文本，重新解析成 chip。
  // 面板与中栏会话 composer 各自持一个 picker，这里统一回填。
  for (const state of mentionPickers.values()) {
    for (const picked of parseMentions(state.input.value, aiWorkspace)) {
      const key = `${picked.kind}:${picked.root || ''}:${picked.path || ''}:${picked.name || picked.title}`;
      if (!state.chips.some((c) => `${c.kind}:${c.root || ''}:${c.path || ''}:${c.name}` === key)) {
        state.chips.push({ kind: picked.kind, name: picked.name || picked.title, root: picked.root, path: picked.path });
      }
    }
    renderMentionChips(state);
  }
  refreshContextNotice();
}

// --- @ 提及候选浮层（条目 26 遗留接线）---------------------------------------------
// 候选只来自 aiWorkspace（desktop.ai.workspace() 已导入白名单）：文件夹名 + 文档标题。
// 渲染层不持有、也不回传任意磁盘路径；chip 选中项只作为提示词里的 @ 文本，范围仍由既有
// 勾选框与主进程复核决定。浮层键盘可达：↑↓ 移动、Enter/Tab 落 chip、Esc / 外部点击关闭。
const mentionPickers = new Map();

function mentionCandidates() {
  const folders = folderOptions(aiWorkspace).map((f) => ({ kind: 'folder', name: f.name, root: f.root }));
  const docs = (Array.isArray(aiWorkspace?.documents) ? aiWorkspace.documents : [])
    .filter((d) => d && typeof d.title === 'string')
    .map((d) => ({ kind: 'document', name: d.title, root: d.root, path: d.path }));
  return [...folders, ...docs];
}

function attachMentionPicker(input) {
  const host = input.closest('.ai-mention-host');
  if (!host) return;
  const chipsHost = host.querySelector('.ai-mention-chips');
  const state = {
    input,
    chipsHost,
    chips: [],
    pop: null,
    open: false,
    active: -1,
    candidates: [],
    query: '',
  };
  mentionPickers.set(input.id, state);
  // 回填：输入里既有的 @ 提及先落成 chip（parseMentions 只做白名单内匹配，不绕过主进程校验）。
  for (const picked of parseMentions(input.value, aiWorkspace)) {
    state.chips.push({ kind: picked.kind, name: picked.name || picked.title, root: picked.root, path: picked.path });
  }
  renderMentionChips(state);
  input.addEventListener('input', () => onMentionInput(state));
  input.addEventListener('keydown', (event) => onMentionKeydown(state, event));
  document.addEventListener('mousedown', (event) => {
    if (!state.open || host.contains(event.target)) return;
    closeMention(state);
  });
}

function mentionPop(state) {
  if (state.pop) return state.pop;
  const pop = document.createElement('div');
  pop.className = 'ai-mention-pop';
  pop.id = `ai-mention-pop-${state.input.id}`;
  pop.setAttribute('role', 'listbox');
  pop.setAttribute('aria-label', '引用候选');
  state.input.closest('.ai-mention-host')?.appendChild(pop);
  state.pop = pop;
  return pop;
}

function onMentionInput(state) {
  const value = state.input.value;
  const caret = state.input.selectionStart ?? value.length;
  const before = value.slice(0, caret);
  const match = /@([^\s@]*)$/.exec(before);
  if (!match) { closeMention(state); return; }
  state.query = match[1];
  openMention(state);
}

function openMention(state) {
  const q = state.query.toLowerCase();
  state.candidates = mentionCandidates().filter((c) => c.name.toLowerCase().includes(q));
  state.active = state.candidates.length ? 0 : -1;
  renderMentionOptions(state);
  state.open = true;
  state.input.setAttribute('aria-expanded', 'true');
  state.input.setAttribute('aria-controls', mentionPop(state).id);
}

function closeMention(state) {
  state.open = false;
  state.active = -1;
  state.candidates = [];
  if (state.pop) state.pop.hidden = true;
  state.input.setAttribute('aria-expanded', 'false');
  state.input.removeAttribute('aria-controls');
}

function renderMentionOptions(state) {
  const pop = mentionPop(state);
  pop.replaceChildren();
  state.candidates.forEach((c, i) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'ai-mention-option';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(i === state.active));
    const label = document.createElement('span');
    label.className = 'ai-mention-name';
    label.textContent = `@${c.name}`;
    const kind = document.createElement('span');
    kind.className = 'ai-mention-kind';
    kind.textContent = c.kind === 'folder' ? '文件夹' : '文档';
    option.append(label, kind);
    // mousedown 先于 blur：阻止输入框丢焦点，点击落 chip 后仍可继续打字。
    option.addEventListener('mousedown', (event) => event.preventDefault());
    option.addEventListener('click', () => confirmMention(state, c));
    pop.appendChild(option);
  });
  pop.hidden = state.candidates.length === 0;
}

function paintMentionActive(state) {
  const options = state.pop?.querySelectorAll('.ai-mention-option') || [];
  options.forEach((opt, i) => opt.setAttribute('aria-selected', String(i === state.active)));
}

function onMentionKeydown(state, event) {
  // 输入框为空时退格删掉最后一个 chip；有文字时退格照常删字符。
  if (event.key === 'Backspace' && !state.input.value && state.chips.length) {
    event.preventDefault();
    state.chips.pop();
    renderMentionChips(state);
    refreshContextNotice();
    return;
  }
  if (!state.open) return;
  const options = state.pop?.querySelectorAll('.ai-mention-option') || [];
  if (event.key === 'ArrowDown' && options.length) {
    event.preventDefault();
    event.stopImmediatePropagation();
    state.active = (state.active + 1) % options.length;
    paintMentionActive(state);
  } else if (event.key === 'ArrowUp' && options.length) {
    event.preventDefault();
    event.stopImmediatePropagation();
    state.active = (state.active - 1 + options.length) % options.length;
    paintMentionActive(state);
  } else if ((event.key === 'Enter' || event.key === 'Tab') && options.length) {
    event.preventDefault();
    event.stopImmediatePropagation();
    const candidate = state.candidates[state.active];
    if (candidate) confirmMention(state, candidate);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    closeMention(state);
  }
}

function confirmMention(state, candidate) {
  const key = `${candidate.kind}:${candidate.root || ''}:${candidate.path || ''}:${candidate.name}`;
  if (!state.chips.some((c) => `${c.kind}:${c.root || ''}:${c.path || ''}:${c.name}` === key)) {
    state.chips.push(candidate);
  }
  // 撤掉输入里未完成的 @query 令牌，光标回到令牌起点。
  const input = state.input;
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const after = input.value.slice(caret);
  const match = /@([^\s@]*)$/.exec(before);
  if (match) {
    input.value = before.slice(0, match.index) + after;
    input.selectionStart = input.selectionEnd = match.index;
  }
  renderMentionChips(state);
  refreshContextNotice();
  closeMention(state);
  input.focus();
}

function renderMentionChips(state) {
  state.chipsHost.replaceChildren();
  state.chips.forEach((c, i) => {
    const chip = document.createElement('span');
    chip.className = `ai-mention-chip ai-mention-chip-${c.kind === 'folder' ? 'folder' : 'document'}`;
    chip.dataset.kind = c.kind;
    const kindLabel = c.kind === 'folder' ? '文件夹' : '文档';
    chip.dataset.tip = `${kindLabel}：${c.name}`;
    const label = document.createElement('span');
    label.textContent = `@${c.name}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ai-mention-chip-remove';
    remove.setAttribute('aria-label', `移除引用 ${c.name}`);
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      state.chips.splice(i, 1);
      renderMentionChips(state);
      refreshContextNotice();
    });
    chip.append(label, remove);
    state.chipsHost.appendChild(chip);
  });
}

// 发送前把已落 chip 拼成 @ 文本带回提示词（与 parseMentions 的回填口径一致）；不新增范围字段。
function mentionSuffixFor(input) {
  const state = mentionPickers.get(input.id);
  return state ? state.chips.map((c) => `@${c.name}`).join(' ') : '';
}

function clearMentionsFor(input) {
  const state = mentionPickers.get(input.id);
  if (!state) return;
  state.chips = [];
  renderMentionChips(state);
  closeMention(state);
  refreshContextNotice();
}

function updateAIUI() {
  renderApplyModeControl();
  refreshContextNotice();
}

// force 为真时打开到上次记住的位置（首次为并排）；面板位置本身在 agent-panel-state.js 里管。
export function toggleAIPanel(force) {
  if (!document.getElementById('ai-panel')) return;
  if (force === undefined) toggleAgentPanel();
  else setAgentPanel(force ? (rememberedAgentPanel() || 'right') : 'hidden');
  syncPanelVisibility(true);
}

// 发送按钮是 composer 唯一的主按钮，按意图切换图标 / 文案 / 提示；图标按钮在桌面端只显图标，
// 文字仍在 .btn-label 里（触屏/窄屏由 WP3 的全局规则显示文字；桌面端的 textContent 仍可读）。
function setComposerSendButton(icon, label, tip) {
  const button = document.getElementById('ai-task-start');
  if (!button) return;
  button.innerHTML = `${iconSvg(icon)}<span class="btn-label">${escapeHtml(label)}</span>`;
  button.dataset.icon = icon;
  button.dataset.tip = tip;
  button.setAttribute('aria-label', tip);
  button.removeAttribute('title');
}

function syncComposerSend() {
  const button = document.getElementById('ai-task-start');
  if (!button) return;
  button.dataset.mode = aiPanelMode;
  if (aiTask) {
    setComposerSendButton('stop', '中断', '中断任务');
    button.disabled = false;
    button.dataset.running = 'true';
    return;
  }
  const def = AI_COMPOSER_MODES[aiPanelMode] || AI_COMPOSER_MODES.chat;
  setComposerSendButton('send', def.sendLabel, def.sendTip);
  // 其它 AI 往返在途时主按钮不置灰：点击由 sendCurrentMode 的 aiBusy 闸门挡下（保持原有互斥语义），
  // 任务运行中它才是「中断」且始终可点。
  button.disabled = false;
  button.dataset.running = 'false';
}

function updateComposerModeUI() {
  const panel = document.getElementById('ai-panel');
  if (!panel) return;
  const def = AI_COMPOSER_MODES[aiPanelMode] || AI_COMPOSER_MODES.chat;
  panel.querySelectorAll('.ai-tab').forEach((chip) => {
    const on = chip.dataset.tab === aiPanelMode;
    chip.classList.toggle('active', on);
    chip.setAttribute('aria-pressed', String(on));
    chip.setAttribute('aria-checked', String(on));
  });
  // 意图胶囊显示当前模式；菜单项保留 .ai-tab[data-tab] 兼容钩子但语义是下拉菜单项。
  const modeBtn = document.getElementById('ai-mode-btn');
  if (modeBtn) {
    const label = document.getElementById('ai-mode-label');
    if (label) label.textContent = def.label;
    const tip = `当前意图：${def.label}`;
    modeBtn.dataset.tip = tip;
    modeBtn.setAttribute('aria-label', tip);
    modeBtn.removeAttribute('title');
  }
  const input = document.getElementById('ai-task-goal');
  if (input) {
    input.placeholder = def.placeholder;
    input.setAttribute('aria-label', def.inputLabel);
  }
  // 分析结果块与整理方式选项随当前意图显隐；其它结果都留在同一个流里，不切页面。
  const analysisView = document.getElementById('ai-analysis-view');
  if (analysisView) analysisView.hidden = aiPanelMode !== 'analysis';
  const orgModes = document.getElementById('ai-org-modes');
  if (orgModes) orgModes.hidden = aiPanelMode !== 'organize';
  syncComposerSend();
}

function switchAITab(tab) {
  if (!Object.prototype.hasOwnProperty.call(AI_COMPOSER_MODES, tab)) tab = 'chat';
  aiPanelMode = tab;
  updateComposerModeUI();
  refreshContextNotice();
  setHeaderMenuOpen('ai-mode-menu', 'ai-mode-btn', false);
}

function sendCurrentMode() {
  if (aiTask) { cancelAITask(); return; }
  if (aiBusy) return;
  if (aiPanelMode === 'review') sendAIReview();
  else if (aiPanelMode === 'generate') sendAIGenerate();
  else if (aiPanelMode === 'organize') sendAIOrganize();
  else if (aiPanelMode === 'task') startAITask();
  else if (aiPanelMode === 'analysis') analyzeDocument();
  else sendAIQuestion();
}

function getSelectionText() {
  const selection = window.getSelection();
  return selection ? selection.toString().trim() : '';
}

// D4：高频快捷 chips 只保留 3 个；其余动作仍在原生菜单（aiRewrite / aiExpand / aiLogic 等）
// 与后端既有白名单里，不再在选区旁并列 5 个固定按钮。
function quickSelectionActions() {
  const wanted = ['rewrite', 'condense', 'explain'];
  return wanted.map((key) => {
    const found = Array.isArray(aiActions) ? aiActions.find((a) => a && a.key === key) : null;
    const label = found?.label || AI_ACTION_LABELS[key];
    const description = found?.description || `对所选文字执行「${AI_ACTION_LABELS[key]}」（不发送整篇文档）`;
    return { key, label, description };
  });
}

function showSelectionToolbar(x, y) {
  if (!aiSelectionToolbar || !isAIAvailable()) return;
  const selection = getSelectionText();
  if (!selection) { hideSelectionToolbar(); return; }
  // 点进浮条输入框会让选区塌缩；在弹条时把文本与偏移固定下来，标签/发送都用这份快照。
  selectionToolbarText = selection;
  selectionToolbarOffsets = normalizeOffsets(window.inkstoneGetSelection?.());
  if (!aiProviderConfigured) {
    aiSelectionToolbar.innerHTML = '<span class="ai-toolbar-hint">配置 AI 服务后可用</span>';
  } else {
    const chips = quickSelectionActions().map((a) =>
      `<button type="button" class="ai-sel-chip" data-action="${escapeAttr(a.key)}" data-tip="${escapeAttr(a.description)}">${escapeHtml(a.label)}</button>`
    ).join('');
    aiSelectionToolbar.innerHTML = `
      <div class="ai-sel-prompt">
        <input type="text" id="ai-selection-instruction" placeholder="对所选文字说点什么…" aria-label="对所选文字的指令" autocomplete="off">
        <button type="button" id="ai-selection-send" data-tip="发送指令（Enter）" aria-label="发送指令">${iconSvg('send')}<span class="btn-label">发送</span></button>
      </div>
      <div class="ai-sel-chips" role="group" aria-label="快捷动作">${chips}</div>
      <div class="ai-sel-scope" id="ai-selection-scope">本次发送：所选文字 ${selection.length} 字（不发送整篇文档）</div>`;
    const input = aiSelectionToolbar.querySelector('#ai-selection-instruction');
    const submit = () => {
      const instruction = input.value.trim();
      if (!instruction) { toast('请输入要对所选文字执行的指令'); input.focus(); return; }
      runAIInstruction(instruction, selectionToolbarText || selection, selectionToolbarOffsets || window.inkstoneGetSelection?.());
    };
    aiSelectionToolbar.querySelector('#ai-selection-send').onclick = submit;
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); submit(); }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hideSelectionToolbar(); }
    });
    aiSelectionToolbar.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.onclick = () => runAISelection(btn.dataset.action, selectionToolbarText || selection, selectionToolbarOffsets || undefined);
    });
  }
  // 浮层是 position:fixed，坐标必须是视口坐标；先显形再按真实尺寸夹进视口，下方放不下就翻到选区上方。
  aiSelectionToolbar.hidden = false;
  const width = aiSelectionToolbar.offsetWidth || 320;
  const height = aiSelectionToolbar.offsetHeight || 96;
  const left = Math.max(8, Math.min(x - width / 2, window.innerWidth - width - 8));
  // 选区锚点可能落在滚动容器里、贴近甚至超出视口边缘：先把纵坐标夹回视口，再决定放下方还是上方。
  const anchorY = Math.max(8, Math.min(y, window.innerHeight - 8));
  let top = anchorY + 8;
  if (top + height > window.innerHeight - 8) top = anchorY - height - 8;
  top = Math.max(8, Math.min(top, Math.max(8, window.innerHeight - height - 8)));
  aiSelectionToolbar.style.left = `${left}px`;
  aiSelectionToolbar.style.top = `${top}px`;
}

function hideSelectionToolbar() {
  selectionToolbarPinned = false;
  if (aiSelectionToolbar) aiSelectionToolbar.hidden = true;
}

async function runAISelection(action, selection, existingOffsets, options = {}) {
  if (aiBusy) return;
  if (!aiProviderConfigured) {
    toast('请先在「AI → AI 服务设置」中配置 AI 服务');
    return;
  }
  // 记录发起操作时的选区偏移；接受提案时用它定位原文，不再依赖已被面板清空的实时选区。
  const offsets = normalizeOffsets(existingOffsets || window.inkstoneGetSelection?.());
  const anchor = inlineAnchor();
  const readonly = AI_READONLY_ACTIONS.has(action);
  const append = Boolean(options.append) && inlineState?.actionKey === action;
  // 一次批量只对改写类生效：批量 = N 次既有 ai:selection 远程调用，不新增桥接通道。
  // 「换一版」仍是单次调用并追加到候选尾部；只读动作也只出一条回答。
  const callCount = readonly || append ? 1 : INLINE_BATCH_SIZE;
  const document = { text: getText(), filename: getFilename() };
  const notice = selectionScopeNotice(selection, callCount);
  setAIBusy(true);
  hideSelectionToolbar();
  const version = aiContextVersion;
  // 先把卡片以「生成中」状态摆出来：发送范围与请求次数必须在发请求之前就如实可见。
  if (!append) {
    inlineState = { actionKey: action, label: AI_ACTION_LABELS[action] || action, offsets, readonly, items: [], index: 0, anchor, notice };
  } else {
    inlineState.notice = notice;
  }
  renderInlineLoading(notice);
  try {
    const settled = await Promise.allSettled(
      Array.from({ length: callCount }, () => window.desktop.ai.selection(action, selection, document))
    );
    if (version !== aiContextVersion) return;
    const items = [];
    let failures = 0;
    for (const result of settled) {
      if (result.status !== 'fulfilled' || !result.value?.ok) { failures += 1; continue; }
      const proposal = result.value.proposal;
      if (!proposal || typeof proposal.suggestedText !== 'string') { failures += 1; continue; }
      // 后端给的提案 id 要留住：升级进面板时沿用它，比本地现造一个更能对上「同一提案」的语义。
      items.push({ original: proposal.originalText ?? selection, suggested: proposal.suggestedText, proposalId: proposal.id || '' });
    }
    if (!items.length) throw new Error(callCount > 1 ? 'AI 操作失败：本次请求均未返回有效建议' : 'AI 操作失败');
    const actionKey = settled[0]?.value?.proposal?.actionKey || action;
    const label = settled[0]?.value?.proposal?.action || AI_ACTION_LABELS[actionKey] || actionKey;
    if (failures > 0) {
      inlineState.notice = `${notice}；${failures}/${callCount} 次请求未返回有效建议，已如实只展示收到的 ${items.length} 条`;
    }
    if (readonly) {
      // 解释 / 检查逻辑是回答而非修改方案：就地气泡，不进提案仓库、没有候选切换。
      inlineState = { actionKey, label, offsets, readonly: true, items, index: 0, anchor, notice: inlineState.notice };
      renderInline();
      return;
    }
    // 阶段 L2：改写类默认留在原地，只有用户点「在面板中查看」才跳面板。
    // 之前这里固定 toggleAIPanel(true) + switchAITab('review')，视线被强制拽走——
    // 那正是「点改写就别扭」的根因（spec 2.1）。
    if (!append) inlineState.items = [];
    inlineState.label = label;
    inlineState.items = [...inlineState.items, ...items].slice(-INLINE_MAX_CANDIDATES);
    inlineState.index = inlineState.items.length - 1;
    renderInline();
  } catch (error) {
    toast(friendlyError(error, 'AI 操作失败'));
    dismissInline();
  } finally {
    setAIBusy(false);
  }
}

// 选区路径发送范围告知：后端 buildSelectionContext 只把所选文字送进提示词，
// 文档正文不上传；这里如实写出发送内容与请求次数，不夸大成「读了整篇文档」。
function selectionScopeNotice(selection, callCount) {
  const selLen = String(selection || '').length;
  const base = `本次发送：所选文字 ${selLen} 字（不发送整篇文档）`;
  return callCount > 1
    ? `${base}；并发 ${callCount} 次请求生成 ${callCount} 个候选，候选不会写入文档`
    : `${base}；1 次请求`;
}

// D4：选区自由指令。为不改桥接白名单，复用既有的 ai:review 通道，但 document 只装
// 所选文字（不发送整篇文档）；指令作为 review 的 instruction 发送。返回 items 就当作
// 整段选区的修改候选，返回 text 就当作只读回答。范围告知与请求次数在发起前如实展示。
async function runAIInstruction(instruction, selectionText, existingOffsets, options = {}) {
  const text = String(instruction || '').trim();
  const selection = String(selectionText || '');
  if (!text) { toast('请输入要对所选文字执行的指令'); return; }
  if (aiBusy) return;
  if (!aiProviderConfigured) {
    toast('请先在「AI → AI 服务设置」中配置 AI 服务');
    return;
  }
  const offsets = normalizeOffsets(existingOffsets || window.inkstoneGetSelection?.());
  const anchor = inlineAnchor();
  const append = Boolean(options.append) && inlineState?.actionKey === 'instruct';
  const shortInstruction = text.length > 24 ? `${text.slice(0, 24)}…` : text;
  const notice = `本次发送：所选文字 ${selection.length} 字 + 指令「${shortInstruction}」（不发送整篇文档）；1 次请求`;
  const label = text.length > 12 ? `${text.slice(0, 12)}…` : text;
  setAIBusy(true);
  hideSelectionToolbar();
  const version = aiContextVersion;
  if (!append) {
    inlineState = { actionKey: 'instruct', instruction: text, label, offsets, readonly: false, items: [], index: 0, anchor, notice };
  } else {
    inlineState.notice = notice;
  }
  renderInlineLoading(notice);
  try {
    const result = await window.desktop.ai.review(text, { text: selection, filename: getFilename() });
    if (version !== aiContextVersion) return;
    if (!result?.ok) throw new Error(result?.message || 'AI 操作失败');
    const review = result.review || {};
    const items = [];
    if (Array.isArray(review.items)) {
      for (const item of review.items) {
        if (item && typeof item.suggested === 'string' && item.suggested.trim()) {
          // 自由指令针对整段选区：原文统一记成整段，采纳时整段替换，不去猜模型给出的局部位置。
          items.push({ original: selection, suggested: item.suggested, proposalId: '' });
        }
      }
    }
    if (items.length) {
      inlineState.label = label;
      inlineState.readonly = false;
      inlineState.items = append ? [...inlineState.items, ...items].slice(-INLINE_MAX_CANDIDATES) : items.slice(-INLINE_MAX_CANDIDATES);
      inlineState.index = inlineState.items.length - 1;
      renderInline();
      return;
    }
    if (typeof review.text === 'string' && review.text.trim()) {
      inlineState = { actionKey: 'instruct', instruction: text, label, offsets, readonly: true, items: [{ original: selection, suggested: review.text }], index: 0, anchor, notice };
      renderInline();
      return;
    }
    throw new Error('AI 操作失败：没有返回可用结果');
  } catch (error) {
    toast(friendlyError(error, 'AI 操作失败'));
    dismissInline();
  } finally {
    setAIBusy(false);
  }
}

function inlineProposalId() {
  return `inline-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// 定位锚点：选区矩形优先（发起时记下的那份），退化到浮条位置，再退化为左上角。
function inlineAnchor() {
  if (lastSelectionRect && (lastSelectionRect.bottom > 0 || lastSelectionRect.right > 0)) return lastSelectionRect;
  const toolbar = aiSelectionToolbar?.getBoundingClientRect();
  if (toolbar && toolbar.width > 0) {
    return { top: toolbar.top, bottom: toolbar.bottom, left: toolbar.left, right: toolbar.right };
  }
  return { top: 80, bottom: 80, left: 80, right: 80 };
}

function ensureInlineCard() {
  if (inlineCard) return inlineCard;
  inlineCard = createInlineSuggestion({
    scroller: document.getElementById('paper-scroll'),
    onPrev: () => stepInline(-1),
    onNext: () => stepInline(1),
    onAccept: () => acceptInline(),
    onIgnore: () => dismissInline(),
    onRegenerate: () => regenerateInline(),
    onOpenPanel: () => openInlineInPanel(),
    onEscalate: () => escalateInline(),
  });
  return inlineCard;
}

function currentInlineItem() {
  return inlineState?.items?.[inlineState.index] || null;
}

function renderInline() {
  const item = currentInlineItem();
  if (!inlineState || !item) return;
  ensureInlineCard().show(inlineState.anchor, {
    actionLabel: inlineState.label,
    readonly: Boolean(inlineState.readonly),
    index: inlineState.index + 1,
    total: inlineState.items.length,
    original: item.original,
    suggested: item.suggested,
    notice: inlineState.notice,
  });
}

// 发起后、请求返回前的骨架态：先把范围告知摆出来，避免用户对着空白卡片不知道要发什么。
function renderInlineLoading(notice) {
  if (!inlineState) return;
  ensureInlineCard().show(inlineState.anchor, {
    actionLabel: inlineState.label,
    readonly: Boolean(inlineState.readonly),
    index: 1,
    total: 1,
    original: inlineState.items[0]?.original || '',
    suggested: '正在生成…',
    notice,
  });
}

function stepInline(delta) {
  if (!inlineState) return;
  const next = inlineState.index + delta;
  if (next < 0 || next >= inlineState.items.length) return;
  inlineState.index = next;
  renderInline();
}

function dismissInline() {
  inlineState = null;
  inlineCard?.hide();
}

// 采纳 = 进仓库 + 立刻置 applied，走与面板「接受」完全相同的写入路径
// （window.inkstoneReplaceRange → 模型层替换，撤销栈里是一个可回退的动作）。
function acceptInline() {
  const item = currentInlineItem();
  if (!inlineState || !item) return;
  const offsets = inlineState.offsets;
  const proposal = {
    id: item.proposalId || inlineProposalId(),
    source: 'selection',
    actionKey: inlineState.actionKey,
    label: inlineState.label,
    original: { text: item.original, start: offsets?.start ?? -1, end: offsets?.end ?? -1 },
    suggested: item.suggested,
    createdAt: new Date().toISOString(),
  };
  const instruction = inlineState.instruction || '';
  inlineState = null;
  inlineCard?.hide();
  try {
    addProposal(aiDocKey, proposal);
  } catch (error) {
    toast(friendlyError(error, '保存建议失败'));
    return;
  }
  if (offsets) aiProposalSelections.set(proposal.id, offsets);
  if (instruction) aiProposalInstructions.set(proposal.id, instruction);
  acceptAIProposal(proposal);
}

function regenerateInline() {
  if (!inlineState) return;
  const item = currentInlineItem();
  if (!item) return;
  // 自由指令走同一个选区指令路径；固定动作走既有选区批量候选。
  if (inlineState.actionKey === 'instruct' && inlineState.instruction) {
    runAIInstruction(inlineState.instruction, item.original, inlineState.offsets, { append: !inlineState.readonly });
    return;
  }
  // 只读动作重新生成是「换掉这条回答」；改写类是「追加一版」，可回看。
  runAISelection(inlineState.actionKey, item.original, inlineState.offsets, { append: !inlineState.readonly });
}

// 升级入口（spec 2.2 第 2 条修正）：行内流程不留历史，历史只活在 L3。
function openInlineInPanel() {
  const item = currentInlineItem();
  if (!inlineState || !item) return;
  const state = inlineState;
  inlineState = null;
  inlineCard?.hide();
  if (state.readonly) {
    const readonlyId = item.proposalId || inlineProposalId();
    if (state.offsets) aiProposalSelections.set(readonlyId, state.offsets);
    if (state.instruction) aiProposalInstructions.set(readonlyId, state.instruction);
    showAIProposal({
      id: readonlyId,
      action: state.label,
      actionKey: state.actionKey,
      instruction: state.instruction || '',
      originalText: item.original,
      suggestedText: item.suggested,
      createdAt: new Date().toISOString(),
    });
    return;
  }
  const offsets = state.offsets;
  const proposal = {
    id: item.proposalId || inlineProposalId(),
    source: 'selection',
    actionKey: state.actionKey,
    label: state.label,
    original: { text: item.original, start: offsets?.start ?? -1, end: offsets?.end ?? -1 },
    suggested: item.suggested,
    createdAt: new Date().toISOString(),
  };
  addProposal(aiDocKey, proposal);
  if (offsets) aiProposalSelections.set(proposal.id, offsets);
  if (state.instruction) aiProposalInstructions.set(proposal.id, state.instruction);
  toggleAIPanel(true);
  switchAITab('review');
  // 卡片要等下一次渲染才存在，直接 focusProposal 会找不到。
  requestAnimationFrame(() => focusProposal(proposal.id));
}

// 升级为任务（条目 26 第 3 项）的两个 A 侧入口：行内候选卡与面板提案卡。
// 触发条件唯一且显式——用户主动点「交给 Agent」；失败 / 部分失败 / 空结果都不自动升级。
// 范围只传既有布尔意图（当前文档），文件夹开关由用户在任务页显式勾选；不新增写通道。
function escalateInline() {
  const item = currentInlineItem();
  if (!inlineState || !item) return;
  const state = inlineState;
  const goal = `${state.instruction || state.label}：${item.original}`;
  inlineState = null;
  inlineCard?.hide();
  escalateToTask(goal, { document: true, folders: false });
}

function escalateProposal(proposal) {
  if (!proposal) return;
  const goal = `${proposal.label || '修改建议'}：${proposal.original?.text || ''}`;
  escalateToTask(goal, { document: true, folders: false });
}

function normalizeOffsets(offsets) {
  if (!offsets) return null;
  const start = typeof offsets.start === 'number' ? offsets.start : offsets.a;
  const end = typeof offsets.end === 'number' ? offsets.end : offsets.f;
  if (typeof start !== 'number' || typeof end !== 'number') return null;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

// 接受时重新定位原文：优先用保存的偏移（容忍选中前后的空白），文档变化后按原文回查，
// 仍然找不到就明确报错，而不是把建议写进错误的位置。
function resolveProposalRange(proposal) {
  const value = getText();
  const originalText = proposal.original?.text ?? proposal.originalText ?? '';
  const saved = aiProposalSelections.get(proposal.id);
  if (saved) {
    const raw = value.slice(saved.start, saved.end);
    const leading = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (trimmed === originalText) return { start: saved.start + leading, end: saved.start + leading + trimmed.length };
  }
  const at = value.indexOf(originalText);
  return at >= 0 && originalText ? { start: at, end: at + originalText.length } : null;
}

// 只读卡（解释 / 检查逻辑）：没有复选框、不进仓库、不能应用。修改方案一律走 renderProposalCards。
function showAIProposal(proposal) {
  const panel = document.getElementById('ai-panel');
  if (!panel) return;
  toggleAIPanel(true);
  switchAITab('review');
  const container = panel.querySelector('#ai-review-messages');
  const card = document.createElement('div');
  card.className = 'ai-proposal-card ai-proposal-readonly';
  card.innerHTML = `
    <div class="ai-proposal-header">
      <span class="ai-proposal-action">${proposal.action}</span>
      <span class="ai-proposal-time">${new Date(proposal.createdAt).toLocaleTimeString()}</span>
    </div>
    <div class="ai-proposal-original ai-proposal-context">${escapeHtml(proposal.originalText)}</div>
    <div class="ai-proposal-suggested">${escapeHtml(proposal.suggestedText)}</div>
    <div class="ai-proposal-actions">
      <button type="button" class="ai-regenerate" data-action="${proposal.actionKey || ''}">重新生成</button>
      <button type="button" class="ai-dismiss" data-id="${proposal.id}">关闭</button>
    </div>`;
  container.appendChild(card);
  scrollAIToBottom();
  card.querySelector('.ai-dismiss').onclick = () => {
    aiProposalSelections.delete(proposal.id);
    card.remove();
  };
  card.querySelector('.ai-regenerate').onclick = () => {
    const instruction = proposal.instruction || aiProposalInstructions.get(proposal.id);
    if (instruction) runAIInstruction(instruction, proposal.originalText, aiProposalSelections.get(proposal.id));
    else runAISelection(proposal.actionKey || 'rewrite', proposal.originalText, aiProposalSelections.get(proposal.id));
  };
}

// 面板里的变更块从仓库快照重建：带 data-proposal 的卡归仓库管，只读卡与审阅评论不在这里。
function renderProposalCards() {
  const container = document.getElementById('ai-review-messages');
  if (!container) return;
  const active = getProposals(aiDocKey).filter((p) => p.status !== 'applied' && p.status !== 'rejected');
  const existing = new Map();
  for (const card of container.querySelectorAll('.ai-proposal-card[data-proposal]')) existing.set(card.dataset.id, card);
  const keep = new Set();
  let added = false;
  for (const proposal of active) {
    keep.add(proposal.id);
    let card = existing.get(proposal.id);
    if (!card) {
      card = buildProposalCard(proposal);
      existing.set(proposal.id, card);
      container.appendChild(card);
      added = true;
    }
    card.dataset.status = proposal.status;
    card.querySelector('.ai-select').checked = proposal.status === 'selected';
    // 被拒绝后又被「重新生成」回来的旧卡不保留；状态只从快照来。
    card.querySelector('.ai-accept').disabled = proposal.status === 'selected';
  }
  for (const [id, card] of existing) {
    if (!keep.has(id)) {
      card.remove();
      existing.delete(id);
    }
  }
  if (added) scrollAIToBottom();
}

function buildProposalCard(proposal) {
  const card = document.createElement('div');
  card.className = 'ai-proposal-card';
  card.dataset.proposal = 'true';
  card.dataset.id = proposal.id;
  card.innerHTML = `
    <div class="ai-proposal-header">
      <label class="ai-select-label"><input type="checkbox" class="ai-select" data-id="${proposal.id}" aria-label="选中此修改">选中</label>
      <span class="ai-proposal-action">${escapeHtml(proposal.label || '修改建议')}</span>
      <span class="ai-proposal-time">${new Date(proposal.createdAt).toLocaleTimeString()}</span>
    </div>
    ${proposal.position ? `<div class="ai-review-position">${escapeHtml(proposal.position)}</div>` : ''}
    <div class="ai-proposal-original">${escapeHtml(proposal.original.text)}</div>
    <div class="ai-proposal-suggested">${escapeHtml(proposal.suggested)}</div>
    ${proposal.reason ? `<div class="ai-review-reason">${escapeHtml(proposal.reason)}</div>` : ''}
    <div class="ai-proposal-actions">
      <button type="button" class="ai-accept" data-id="${proposal.id}">接受</button>
      <button type="button" class="ai-reject" data-id="${proposal.id}">拒绝</button>
      ${proposal.source === 'task' ? '' : `<button type="button" class="ai-regenerate" data-action="${proposal.actionKey || ''}">重新生成</button>`}
      ${proposal.source === 'task' ? '' : `<button type="button" class="ai-escalate" data-id="${proposal.id}">交给 Agent</button>`}
    </div>`;
  card.querySelector('.ai-select').onchange = (e) => setSelectionFromUi(proposal.id, e.target.checked);
  card.querySelector('.ai-accept').onclick = () => acceptAIProposal(proposal);
  card.querySelector('.ai-reject').onclick = () => rejectAIProposal(proposal.id);
  const regenerate = card.querySelector('.ai-regenerate');
  if (regenerate) regenerate.onclick = () => {
    const instruction = aiProposalInstructions.get(proposal.id);
    if (instruction) { runAIInstruction(instruction, proposal.original.text, aiProposalSelections.get(proposal.id)); return; }
    if (proposal.source === 'review') { runAISelection('rewrite', proposal.original.text); return; }
    runAISelection(proposal.actionKey || 'rewrite', proposal.original.text, aiProposalSelections.get(proposal.id));
  };
  const escalate = card.querySelector('.ai-escalate');
  if (escalate) escalate.onclick = () => escalateProposal(proposal);
  return card;
}

// 勾选：pending ↔ selected。正文侧复选框与面板卡复选框都经这里，状态只改一处。
function setSelectionFromUi(id, selected) {
  try {
    setProposalStatus(aiDocKey, id, selected ? 'selected' : 'pending');
  } catch (error) {
    toast(friendlyError(error, '更新提案状态失败'));
  }
}

export function toggleProposalSelection(id) {
  const proposal = getProposals(aiDocKey).find((p) => p.id === id);
  if (!proposal) return;
  setSelectionFromUi(id, proposal.status !== 'selected');
}

export function focusProposal(id) {
  const panel = document.getElementById('ai-panel');
  const card = panel?.querySelector(`.ai-proposal-card[data-proposal][data-id="${id}"]`);
  if (!card) return;
  toggleAIPanel(true);
  switchAITab('review');
  card.scrollIntoView({ block: 'nearest' });
}

function updateConfirmBar() {
  const bar = document.getElementById('ai-confirm-bar');
  if (!bar) return;
  const active = getProposals(aiDocKey).filter((p) => p.status !== 'applied' && p.status !== 'rejected');
  const selected = active.filter((p) => p.status === 'selected').length;
  bar.hidden = active.length === 0;
  document.getElementById('ai-confirm-count').textContent = `已选 ${selected}/${active.length}`;
  document.getElementById('ai-apply-selected').disabled = selected === 0;
}

// D2 直改（默认）：审阅 / 整理 / 任务提案入库后立即进入文档——边界与「先确认再应用」完全相同：
// 仍走 planEdits → inkstoneReplaceRanges，多条合成一次替换、一个撤销项，可整体回退，
// 并在成功后记录一条持久化变更集；不另开写入通道、不绕过编辑器流水线。定位失败则整体不动。
// 返回实际应用的条数（0 = 未自动应用）。
function autoApplyReviewProposals(ids, meta = {}) {
  if (!Array.isArray(ids) || !ids.length || applyMode === 'confirmed') return 0;
  let selected = 0;
  for (const id of ids) {
    try { setProposalStatus(aiDocKey, id, 'selected'); selected += 1; } catch { /* 已终态等：跳过该条 */ }
  }
  if (!selected) return 0;
  return applySelectedProposals({ ...meta, mode: 'direct' });
}

// 应用所选：一次合成新文本、一次进撤销栈（整体可回退）；任一条定位失败则整体不动。
// 文本写入成功后记录一条变更集（source / mode / instruction / taskId 如实填）；
// 若记录落盘失败，不回滚已生效文本，只如实提示「本批修改已生效，但变更集记录未能保存」。
function applySelectedProposals(options = {}) {
  if (!window.inkstoneReplaceRanges) {
    toast('当前环境不支持写入文档');
    return 0;
  }
  const proposals = getProposals(aiDocKey);
  const plan = planEdits(proposals, resolveProposalRange);
  if (!plan.ok) {
    toast(plan.overlap ? '所选修改互相重叠，请只保留其中一条' : '文档已变化，无法定位原选区，请重新选中后再试');
    return 0;
  }
  const proposalsById = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const entries = [];
  const sources = new Set();
  const instructions = new Set();
  const taskIds = new Set();
  for (const edit of plan.edits) {
    const proposal = proposalsById.get(edit.id);
    const fromMeta = aiProposalInstructions.get(edit.id) || '';
    if (fromMeta) instructions.add(fromMeta);
    if (proposal?.source) sources.add(proposal.source);
    const proposalTaskId = aiProposalTaskIds.get(edit.id);
    if (proposalTaskId) taskIds.add(proposalTaskId);
    entries.push({
      start: edit.start,
      end: edit.end,
      blockIds: window.inkstoneBlockIdsForRange?.(edit.start, edit.end) || [],
      original: proposal?.original?.text ?? getText().slice(edit.start, edit.end),
      suggested: edit.value,
      label: proposal?.label || '',
      truncated: false,
    });
  }
  // 记录按文档顺序（start 升序）排列，卡片 diff 读起来与正文一致；应用仍由 plan.edits 降序替换。
  const edits = plan.edits.map(({ start, end, value }) => ({ start, end, value }));
  entries.sort((a, b) => a.start - b.start || a.end - b.end);
  try {
    if (!window.inkstoneReplaceRanges(edits)) {
      toast('应用 AI 修改失败：修改范围无效');
      return 0;
    }
  } catch (error) {
    toast(friendlyError(error, '应用 AI 修改失败'));
    return 0;
  }
  const postText = getText();
  // 写入已经成功：置终态若失败（如并发下该提案已被另一路标成终态）不能报成「应用失败」，
  // 正文确实改了。如实区分：改动生效，只是卡的状态可能没更新。
  let unmarked = 0;
  for (const edit of plan.edits) {
    try {
      setProposalStatus(aiDocKey, edit.id, 'applied');
    } catch {
      unmarked += 1;
    }
    aiProposalSelections.delete(edit.id);
    aiProposalTaskIds.delete(edit.id);
  }
  const onlyTask = sources.size === 1 && sources.has('task') && taskIds.size === 1;
  const source = options.source || (onlyTask ? 'task' : sources.has('review') ? 'review' : sources.has('selection') ? 'selection' : 'review');
  const taskId = options.taskId || (onlyTask ? [...taskIds][0] : null);
  const instruction = options.instruction || [...instructions].join('；');
  recordChangeset({ entries, source, mode: options.mode || (applyMode === 'confirmed' ? 'confirmed' : 'direct'), instruction, taskId, postText }).then((result) => {
    if (!result.ok && !result.skipped) toast(`本批修改已生效，但变更集记录未能保存（${result.message}）`);
  });
  toast(unmarked ? `已应用 ${edits.length} 条 AI 修改，其中 ${unmarked} 条的状态未能更新，请忽略面板残留的卡` : `已应用 ${edits.length} 条 AI 修改`);
  return edits.length;
}

function acceptAIProposal(proposal) {
  if (!window.inkstoneReplaceRange) {
    toast('当前环境不支持写入文档');
    return;
  }
  const range = resolveProposalRange(proposal);
  if (!range) {
    toast('文档已变化，无法定位原选区，请重新选中后再试');
    return;
  }
  const blockIds = window.inkstoneBlockIdsForRange?.(range.start, range.end) || [];
  const instruction = aiProposalInstructions.get(proposal.id) || '';
  const taskId = aiProposalTaskIds.get(proposal.id) || null;
  try {
    // 走模型层替换：同步更新大纲、字数、撤销栈与预览，而不是直接改 DOM。
    window.inkstoneReplaceRange(range.start, range.end, proposal.suggested);
  } catch (error) {
    toast(friendlyError(error, '应用 AI 修改失败'));
    return;
  }
  const postText = getText();
  aiProposalSelections.delete(proposal.id);
  aiProposalTaskIds.delete(proposal.id);
  // 写入成功与状态更新分开报：正文已改，状态没更新只是面板残留。
  try {
    setProposalStatus(aiDocKey, proposal.id, 'applied');
    window.inkstoneToast?.('已接受 AI 修改');
  } catch (error) {
    toast(`已接受 AI 修改，但提案状态未能更新（${friendlyError(error, '未知原因')}），请忽略面板残留的卡`);
  }
  recordChangeset({
    entries: [{
      start: range.start,
      end: range.end,
      blockIds,
      original: proposal.original?.text ?? '',
      suggested: proposal.suggested,
      label: proposal.label || '',
      truncated: false,
    }],
    source: proposal.source || 'selection',
    mode: applyMode === 'confirmed' ? 'confirmed' : 'direct',
    instruction,
    taskId,
    postText,
  }).then((result) => {
    if (!result.ok && !result.skipped) toast(`本批修改已生效，但变更集记录未能保存（${result.message}）`);
  });
}

// 拒绝 = 终态：面板卡与正文标记同时消失，两处都从同一快照来。
function rejectAIProposal(id) {
  aiProposalSelections.delete(id);
  try {
    setProposalStatus(aiDocKey, id, 'rejected');
  } catch (error) {
    toast(friendlyError(error, '更新提案状态失败'));
    return;
  }
  toast('已拒绝 AI 修改');
}

async function sendAIQuestion() {
  const input = document.getElementById('ai-task-goal');
  const raw = input?.value.trim() || '';
  const suffix = mentionSuffixFor(input);
  const question = [raw, suffix].filter(Boolean).join(' ');
  if (!raw || aiBusy) return;
  if (!aiProviderConfigured) {
    toast('请先配置 AI 服务');
    return;
  }
  const scope = selectedComposerScope();
  setAIBusy(true);
  const container = document.getElementById('ai-messages');
  addAIMessage(container, 'user', question);
  input.value = '';
  clearMentionsFor(input);
  const pending = addAILoading(container, '正在结合文档思考…');
  const version = aiContextVersion;
  try {
    const document = scope.document ? { text: getText(), filename: getFilename() } : null;
    // 勾选了文件夹 → 走多文档问答通道；否则维持既有单文档问答。范围只传意图，路径由主进程复核。
    const result = scope.folders.length
      ? await window.desktop.ai.multidoc(question, scope, document)
      : await window.desktop.ai.document(question, document, aiConversation);
    if (version !== aiContextVersion) return;
    if (!result.ok) throw new Error(result.message || 'AI 问答失败');
    // 先看这次回答检索了哪些步骤，再看答案本身。
    addTrace(container, result.trace, result.truncated);
    // 未检索文档就作答时必须如实标注：那条答案只是模型推测，不是文档内容。
    if (result.notice) addAINotice(container, result.notice);
    addAIMessage(container, 'assistant', result.answer);
    if (Array.isArray(result.references) && result.references.length) addAIReferences(container, result.references);
    rememberAIExchange(question, result.answer);
  } catch (error) {
    addAIMessage(container, 'error', friendlyError(error, 'AI 问答失败'));
  } finally {
    pending?.remove();
    setAIBusy(false);
  }
}

async function sendAIReview() {
  const input = document.getElementById('ai-task-goal');
  const raw = input?.value.trim() || '';
  const suffix = mentionSuffixFor(input);
  const instruction = [raw, suffix].filter(Boolean).join(' ');
  if (!raw || aiBusy) return;
  if (!aiProviderConfigured) {
    toast('请先配置 AI 服务');
    return;
  }
  setAIBusy(true);
  const container = document.getElementById('ai-review-messages');
  addAIMessage(container, 'user', instruction);
  input.value = '';
  clearMentionsFor(input);
  const pending = addAILoading(container, '正在审阅文档…');
  const version = aiContextVersion;
  try {
    const document = { text: getText(), filename: getFilename() };
    const result = await window.desktop.ai.review(instruction, document);
    if (version !== aiContextVersion) return;
    if (!result.ok) throw new Error(result.message || 'AI 审阅失败');
    const review = result.review || {};
    // 结构化成功就逐条展示；模型没按格式回答时退化为纯文本，不让功能整个失败。
    if (Array.isArray(review.items) && review.items.length) {
      renderReviewItems(container, review.items, { source: 'review', instruction });
    } else if (review.text) {
      addAIMessage(container, 'assistant', review.text);
    } else {
      addAIMessage(container, 'assistant', '这次没有提出修改建议。');
    }
  } catch (error) {
    addAIMessage(container, 'error', friendlyError(error, 'AI 审阅失败'));
  } finally {
    pending?.remove();
    setAIBusy(false);
  }
}

// 草稿审阅卡：标题、正文预览与保留方式动作。草稿在此之前不落盘，原文档不被触碰。
function renderDraftCard(wrap, draft, actions) {
  wrap.replaceChildren();
  wrap.hidden = false;
  const head = document.createElement('div');
  head.className = 'ai-draft-head';
  const title = document.createElement('div');
  title.className = 'ai-draft-title';
  title.textContent = draft.title;
  const meta = document.createElement('div');
  meta.className = 'ai-draft-meta';
  meta.textContent = '草稿尚未保存，不会改动原文档；审阅后请选择保留方式。';
  head.append(title, meta);
  const body = document.createElement('div');
  body.className = 'ai-draft-body';
  body.textContent = draft.body;
  const row = document.createElement('div');
  row.className = 'ai-draft-actions';
  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'ai-analysis-btn';
  openBtn.textContent = '在新页打开';
  openBtn.onclick = actions.onOpen;
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'ai-analysis-btn';
  saveBtn.textContent = '保存为新文档';
  saveBtn.onclick = actions.onSave;
  const discardBtn = document.createElement('button');
  discardBtn.type = 'button';
  discardBtn.className = 'ai-analysis-btn';
  discardBtn.textContent = '丢弃';
  discardBtn.onclick = actions.onDiscard;
  row.append(openBtn, saveBtn, discardBtn);
  wrap.append(head, body, row);
}

// 把草稿载入一个新页：先走既有 new 文档流程（桌面端带未保存修改检查），再经既有
// 安装入口把草稿放进干净缓冲区。此步不写盘。
// 返回 true = 草稿已载入新页；false = 用户在未保存检查对话框点了取消（或流程中止），
// 调用方必须中止后续保存动作，不得把原缓冲区写回原路径。
async function openDraftInNewDocument(draft) {
  if (!draft) return false;
  if (window.desktop) {
    const result = await window.inkstoneRunDesktop('new');
    // 第三态：runDesktop 在 desktopBusy / 输入法组词 / perform 抛错时返回 undefined，
    // 不是 {canceled:true}。这些同样是一条中止的链路——若继续往下走，草稿会顶掉原缓冲区
    // 并清空 undo/redo，而界面提示恰恰是「你的内容仍保留在编辑器中」。宁可不动，
    // 也不要在没拿到明确成功应答时替换用户的文档。
    if (!result || result.canceled) return false;
  }
  window.inkstoneInstallNativeDocument({ text: draft.body, filename: draft.filename, savedText: draft.body }, 'new');
  toast('草稿已载入新页；保存时另存为独立 .md，原文档未改动');
  return true;
}

// 保存为新文档：载入新页后只调既有保存入口。未命名文档在桌面端弹另存为，
// 写盘复用原子替换（临时文件 + 改名，保留 BOM/CRLF，≤10MB），不新增写通道。
// 取消未保存检查时整条链路在此中止：不调 save，原文档保持未写盘状态。
async function saveDraftAsNewDocument(draft) {
  if (!draft) return;
  const opened = await openDraftInNewDocument(draft);
  if (!opened) return;
  await window.inkstoneRunDesktop('save');
}

function discardDraft(wrap, which) {
  if (which === 'gen') genDraft = null;
  else orgDraft = null;
  wrap.hidden = true;
  wrap.replaceChildren();
}

// 功能 8：基于所选参考资料生成新文档草稿。结果先进审阅卡，不自动写盘。
async function sendAIGenerate() {
  const input = document.getElementById('ai-task-goal');
  const raw = input?.value.trim() || '';
  const suffix = mentionSuffixFor(input);
  const prompt = [raw, suffix].filter(Boolean).join(' ');
  if (!raw || aiBusy) return;
  if (!aiProviderConfigured) { toast('请先配置 AI 服务'); return; }
  const scope = selectedComposerScope();
  setAIBusy(true);
  // D4：生成也进入同一个对话流，不再有独立的生成页消息区。
  const container = document.getElementById('ai-messages');
  addAIMessage(container, 'user', prompt);
  input.value = '';
  clearMentionsFor(input);
  const pending = addAILoading(container, '正在生成草稿…');
  const version = aiContextVersion;
  try {
    const currentDoc = scope.document ? { text: getText(), filename: getFilename() } : null;
    const result = await window.desktop.ai.generate(prompt, scope, currentDoc);
    if (version !== aiContextVersion) return;
    if (!result.ok) throw new Error(result.message || 'AI 生成失败');
    genDraft = createDraft({
      kind: 'generate',
      title: result.draft.title,
      body: result.draft.body,
      source: { filename: getFilename() },
      scopeNotice: describeScope(scope, aiWorkspace, aiContextLimits),
    });
    renderDraftCard(document.getElementById('ai-gen-draft'), genDraft, {
      onOpen: () => openDraftInNewDocument(genDraft),
      onSave: () => saveDraftAsNewDocument(genDraft),
      onDiscard: () => discardDraft(document.getElementById('ai-gen-draft'), 'gen'),
    });
    if (Array.isArray(result.references) && result.references.length) addAIReferences(container, result.references);
  } catch (error) {
    addAIMessage(container, 'error', friendlyError(error, 'AI 生成失败'));
  } finally {
    pending?.remove();
    setAIBusy(false);
  }
}

// 功能 9：整理与结构化。structure/card 产出待审阅新文档草稿；outline 产出修改提案条目。
async function sendAIOrganize() {
  if (aiBusy) return;
  if (!aiProviderConfigured) { toast('请先配置 AI 服务'); return; }
  const mode = document.querySelector('input[name="ai-org-mode"]:checked')?.value || 'structure';
  const scope = selectedComposerScope();
  const input = document.getElementById('ai-task-goal');
  setAIBusy(true);
  clearMentionsFor(input);
  const container = document.getElementById('ai-messages');
  const pending = addAILoading(container, '正在整理…');
  const version = aiContextVersion;
  try {
    const currentDoc = scope.document ? { text: getText(), filename: getFilename() } : null;
    const result = await window.desktop.ai.organize(mode, scope, currentDoc);
    if (version !== aiContextVersion) return;
    if (!result.ok) throw new Error(result.message || 'AI 整理失败');
    if (mode === 'outline') {
      const items = Array.isArray(result.items) ? result.items : [];
      // 章节补全进提案仓库，卡片统一渲染在同一个流里的待审阅区。
      if (items.length) renderReviewItems(document.getElementById('ai-review-messages'), items, { source: 'review', labelPrefix: '整理建议', instruction: '章节补全' });
      else addAIMessage(container, 'assistant', '这次没有提出章节补充建议。');
    } else {
      if (!result.draft) throw new Error('AI 未返回可整理的内容');
      orgDraft = createDraft({
        kind: 'organize',
        mode,
        title: result.draft.title,
        body: result.draft.body,
        source: { filename: getFilename() },
        scopeNotice: describeScope(scope, aiWorkspace, aiContextLimits),
      });
      renderDraftCard(document.getElementById('ai-org-draft'), orgDraft, {
        onOpen: () => openDraftInNewDocument(orgDraft),
        onSave: () => saveDraftAsNewDocument(orgDraft),
        onDiscard: () => discardDraft(document.getElementById('ai-org-draft'), 'org'),
      });
    }
  } catch (error) {
    addAIMessage(container, 'error', friendlyError(error, 'AI 整理失败'));
  } finally {
    pending?.remove();
    setAIBusy(false);
  }
}

async function analyzeDocument() {
  const content = document.getElementById('ai-analysis-content');
  if (!content || aiBusy) return;
  setAIBusy(true);
  content.innerHTML = '<div class="ai-analysis-loading">正在分析文档结构…</div>';
  const version = aiContextVersion;
  try {
    const document = { text: getText(), filename: getFilename() };
    const result = await window.desktop.ai.analyze(document);
    if (version !== aiContextVersion) return;
    if (!result.ok) throw new Error(result.message || '文档分析失败');
    renderAnalysis(content, result.analysis);
    aiAnalysisSnapshot = document.text;
    aiAnalysisMode = 'structure';
    markAIDocumentChanged(getText());
  } catch (error) {
    if (version === aiContextVersion) {
      content.innerHTML = `<div class="ai-analysis-error">${escapeHtml(friendlyError(error, '文档分析失败'))}</div>`;
    }
  } finally {
    setAIBusy(false);
  }
}

async function summarizeDocument() {
  const content = document.getElementById('ai-analysis-content');
  if (!content || aiBusy) return;
  if (!aiProviderConfigured) {
    toast('请先配置 AI 服务');
    return;
  }
  setAIBusy(true);
  content.innerHTML = '<div class="ai-analysis-loading">正在生成摘要…</div>';
  const version = aiContextVersion;
  try {
    const document = { text: getText(), filename: getFilename() };
    const result = await window.desktop.ai.summarize(document);
    if (version !== aiContextVersion) return;
    if (!result.ok) throw new Error(result.message || '文档摘要失败');
    renderSummary(content, result.summary);
    aiAnalysisSnapshot = document.text;
    aiAnalysisMode = 'summary';
    markAIDocumentChanged(getText());
  } catch (error) {
    if (version === aiContextVersion) {
      content.innerHTML = `<div class="ai-analysis-error">${escapeHtml(friendlyError(error, '文档摘要失败'))}</div>`;
    }
  } finally {
    setAIBusy(false);
  }
}

function renderAnalysis(container, analysis) {
  // 兼容网关可能回残缺结构：缺字段按空值渲染，不抛解构错误把整页带进 catch。
  const outline = Array.isArray(analysis?.outline) ? analysis.outline : [];
  const stats = analysis?.stats || {};
  const stat = (value) => (Number.isFinite(value) ? value : 0);
  const outlineHtml = outline.length > 0
    ? `<div class="ai-analysis-section"><h3>文档大纲</h3><ul class="ai-outline">${outline.map((h) =>
        `<li class="ai-outline-item ai-outline-level-${h.level}"><span class="ai-outline-marker">${'#'.repeat(h.level)}</span>${escapeHtml(h.title)}</li>`
      ).join('')}</ul></div>`
    : '<div class="ai-analysis-section"><p class="ai-analysis-empty">未检测到标题结构</p></div>';
  const statsHtml = `<div class="ai-analysis-section"><h3>统计信息</h3><div class="ai-stats-grid">
    <div class="ai-stat"><span class="ai-stat-value">${stat(stats.wordCount)}</span><span class="ai-stat-label">字数</span></div>
    <div class="ai-stat"><span class="ai-stat-value">${stat(stats.charCount)}</span><span class="ai-stat-label">字符</span></div>
    <div class="ai-stat"><span class="ai-stat-value">${stat(stats.paragraphCount)}</span><span class="ai-stat-label">段落</span></div>
    <div class="ai-stat"><span class="ai-stat-value">${stat(stats.codeBlockCount)}</span><span class="ai-stat-label">代码块</span></div>
    <div class="ai-stat"><span class="ai-stat-value">${stat(stats.lineCount)}</span><span class="ai-stat-label">行数</span></div>
    <div class="ai-stat"><span class="ai-stat-value">${stat(stats.headingCount)}</span><span class="ai-stat-label">标题</span></div>
  </div></div>`;
  container.innerHTML = outlineHtml + statsHtml;
}

function renderSummary(container, summary) {
  container.innerHTML = `<div class="ai-analysis-section"><h3>文档摘要</h3><div class="ai-summary">${escapeHtml(summary)}</div></div>`;
}

function addAIMessage(container, role, text) {
  if (!container) return;
  const msg = document.createElement('div');
  msg.className = `ai-message ai-message-${role}`;
  const content = document.createElement('div');
  content.className = 'ai-message-content';
  if (role === 'assistant') appendAnswerContent(content, text);
  else content.textContent = text;
  msg.appendChild(content);
  container.appendChild(msg);
  scrollAIToBottom();
  return msg;
}

// 回答里的「引用：…」行渲染成可点条目；其余按最小安全 Markdown 渲染（粗体 / 行内代码 / 围栏代码 /
// 列表 / 标题 / 换行 / 链接只显示文字）。全部用 DOM API + textContent 构建，不拼 innerHTML——
// 回答是不可信输入（渲染层安全红线：不执行 HTML、不开放外链/图片）。「引用：」可点行为保留。
function appendInlineMarkdown(parent, text) {
  const src = String(text ?? '');
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let match = /^\[([^\]]+)\]\([^)]*\)/.exec(rest);
    if (match) {
      // 链接只显示文字，不生成 <a>、不带 href（不开放外链）。
      parent.appendChild(document.createTextNode(match[1]));
      i += match[0].length;
      continue;
    }
    match = /^\*\*([^*]+)\*\*/.exec(rest);
    if (match) {
      const strong = document.createElement('strong');
      appendInlineMarkdown(strong, match[1]);
      parent.appendChild(strong);
      i += match[0].length;
      continue;
    }
    match = /^`([^`]+)`/.exec(rest);
    if (match) {
      const code = document.createElement('code');
      code.className = 'ai-md-inline-code';
      code.textContent = match[1];
      parent.appendChild(code);
      i += match[0].length;
      continue;
    }
    const next = rest.slice(1).search(/[`\[]|\*\*/);
    const end = next === -1 ? rest.length : next + 1;
    parent.appendChild(document.createTextNode(rest.slice(0, end)));
    i += end;
  }
}

function appendAnswerContent(el, text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  const root = document.createElement('div');
  root.className = 'ai-md';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const lang = line.trim().slice(3).trim();
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const pre = document.createElement('pre');
      pre.className = 'ai-md-code';
      const code = document.createElement('code');
      if (lang) code.dataset.lang = lang;
      code.textContent = codeLines.join('\n');
      pre.appendChild(code);
      root.appendChild(pre);
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const cite = /^\s*引用[:：]\s*(.+)$/.exec(line);
    if (cite) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ai-cite';
      button.textContent = line;
      button.dataset.quote = cite[1].trim();
      button.onclick = () => jumpToQuote(button.dataset.quote);
      root.appendChild(button);
      i += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const headingEl = document.createElement('div');
      const level = Math.min(6, heading[1].length);
      headingEl.className = `ai-md-heading ai-md-h${level}`;
      appendInlineMarkdown(headingEl, heading[2]);
      root.appendChild(headingEl);
      i += 1;
      continue;
    }
    const unordered = /^\s*[-*+]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (unordered || ordered) {
      const isOrdered = Boolean(ordered && !unordered);
      const list = document.createElement(isOrdered ? 'ol' : 'ul');
      list.className = 'ai-md-list';
      const re = isOrdered ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/;
      while (i < lines.length) {
        const item = re.exec(lines[i]);
        if (!item) break;
        const li = document.createElement('li');
        appendInlineMarkdown(li, item[1]);
        list.appendChild(li);
        i += 1;
      }
      root.appendChild(list);
      continue;
    }
    const row = document.createElement('div');
    row.className = 'ai-md-line';
    appendInlineMarkdown(row, line);
    root.appendChild(row);
    i += 1;
  }
  if (!root.childNodes.length) root.appendChild(document.createTextNode(''));
  el.replaceChildren(root);
}

// 引用跳回原文：先整句匹配，失败再取前半段退化匹配；定位到所在块 → 在块内恢复与引用文本
// 对应的选区 → 给一段可淡出的临时高亮。不新增编辑器桥接：只复用既有 getBlocks /
// blockRanges / blocksIn 做块定位，选区与高亮都走既有渲染 DOM，不改模型文本、不绕过流水线。
let quoteFlashTimer = null;

function jumpToQuote(quote) {
  const needle = String(quote || '').trim();
  if (!needle) return;
  const text = getText();
  let at = text.indexOf(needle);
  let matchLen = needle.length;
  if (at < 0) {
    const prefix = needle.slice(0, Math.min(needle.length, 16));
    at = text.indexOf(prefix);
    matchLen = prefix.length;
  }
  if (at < 0) { toast('未在当前文档中找到该引用'); return; }
  const end = at + matchLen;
  const blocks = window.inkstone?.getBlocks?.() || [];
  const ranges = blockRanges(blocks);
  const ids = blocksIn(ranges, at, end);
  const blockId = ids[0];
  const editor = document.getElementById('editor');
  const el = blockId && editor ? [...editor.children].find((node) => node.dataset.id === blockId) : null;
  if (!el) { toast('未在当前文档中找到该引用'); return; }
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  // 源文视图：textarea 既有选区接口；富文本视图在块内容里按引用文本落选区。
  const source = document.getElementById('source');
  if (source && !source.hidden) {
    source.focus({ preventScroll: true });
    source.setSelectionRange(at, end);
  } else if (!restoreQuoteSelection(el, needle, matchLen === needle.length ? needle : needle.slice(0, 16))) {
    // 选区落不进去（结构异常等）仍保留块定位与块级高亮，不假称选中了文字。
  }
  flashQuoteBlock(el);
}

// 在块的可编辑内容里找到引用文本并恢复选区；找不到返回 false。
// 只遍历 .block-content 子树文本节点（.block-mark / .syntax-mark 是装饰壳，不计入正文流）。
function restoreQuoteSelection(el, full, prefix) {
  const root = el.querySelector('.block-content') || el;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let total = 0;
  let node;
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest('.block-mark,.syntax-mark')) continue;
    nodes.push({ node, at: total, len: node.data.length });
    total += node.data.length;
  }
  const visible = nodes.map((n) => n.node.data).join('');
  const hit = full && visible.includes(full) ? full : (prefix && visible.includes(prefix) ? prefix : null);
  if (!hit) return false;
  const start = visible.indexOf(hit);
  const end = start + hit.length;
  const point = (offset) => {
    for (const n of nodes) {
      if (offset <= n.at + n.len) return [n.node, Math.max(0, offset - n.at)];
    }
    const last = nodes[nodes.length - 1];
    return last ? [last.node, last.node.data.length] : [root, 0];
  };
  const [a, ao] = point(start);
  const [f, fo] = point(end);
  const sel = window.getSelection();
  const range = document.createRange();
  range.setStart(a, ao);
  range.setEnd(f, fo);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

// 块级临时高亮：加类触发 CSS 淡出动画，超时摘类；不插入任何持久节点，重渲染后自然消失。
function flashQuoteBlock(el) {
  document.querySelectorAll('.block.quote-hit').forEach((n) => n.classList.remove('quote-hit'));
  if (quoteFlashTimer) { clearTimeout(quoteFlashTimer); quoteFlashTimer = null; }
  el.classList.add('quote-hit');
  quoteFlashTimer = setTimeout(() => {
    el.classList.remove('quote-hit');
    quoteFlashTimer = null;
  }, 1600);
}

// 非错误类的醒目提示（例如「本次回答未检索文档」）。
// 用独立的样式而不是 error，因为答案本身仍可能有用，只是需要用户知道它的可信度。
function addAINotice(container, text) {
  if (!container || !text) return;
  const note = document.createElement('div');
  note.className = 'ai-message ai-message-notice';
  note.innerHTML = `<div class="ai-message-content">⚠ ${escapeHtml(text)}</div>`;
  container.appendChild(note);
  scrollAIToBottom();
}

// 多文档回答的来源引用。只有带 folder + path 的条目给一键打开；
// 打开走既有 folderOpen 通道（主进程 resolveSafeInFolder 强制文件位于已导入文件夹内）。
function addAIReferences(container, references) {
  if (!container || !Array.isArray(references) || !references.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'ai-message ai-message-references';
  const list = document.createElement('ul');
  for (const ref of references) {
    const li = document.createElement('li');
    const label = ref.title || ref.path || ref.folder || '文档';
    if (ref.folder && ref.path) {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'ai-reference-open';
      open.textContent = `打开 ${label}`;
      open.onclick = async () => {
        if (typeof window.inkstoneRunDesktop !== 'function') { toast('当前环境无法打开文档'); return; }
        try { await window.inkstoneRunDesktop('folderOpen', { folder: ref.folder, path: ref.path }); }
        catch (error) { toast(friendlyError(error, '打开文档失败')); }
      };
      li.append(open);
    } else {
      li.textContent = label;
    }
    list.append(li);
  }
  wrap.append(list);
  container.appendChild(wrap);
  scrollAIToBottom();
}

// 工具名到用户可读文案的映射。未列出的名字说明模型调用了不存在的工具，
// 显示成「未知操作」而不是硬套一个像样的名字。
const TRACE_TOOL_LABELS = {
  search_document: '检索当前文档',
  search_folder: '检索文件夹',
};

// 工具调用步骤的折叠展示。让用户知道 AI 为回答做了哪些检索，
// 但默认收起，避免长答案被一堆步骤挤下去。trace 里没有文档正文，只有工具名与摘要。
function addTrace(container, trace, truncated) {
  if (!container || !Array.isArray(trace) || !trace.length) return;
  const details = document.createElement('details');
  details.className = 'ai-trace';
  const summary = document.createElement('summary');
  // 拒绝/失败的步骤要显式标出来，否则用户看不出工具出了问题。
  const problems = trace.filter((step) => step.outcome !== 'ok').length;
  summary.textContent = truncated
    ? `检索了 ${trace.length} 步（已达到步数上限，可能未读完）`
    : (problems ? `检索了 ${trace.length} 步（${problems} 步未能完成）` : `检索了 ${trace.length} 步`);
  details.appendChild(summary);
  const list = document.createElement('ol');
  list.className = 'ai-trace-list';
  for (const step of trace) {
    const li = document.createElement('li');
    li.className = `ai-trace-step ai-trace-step-${step.outcome}`;
    // 未知工具（模型编出来的名字）不能显示成「检索文件夹」——那会把一次被拦下的
    // 异常调用描述成一次真实检索，误导用户。
    const label = TRACE_TOOL_LABELS[step.toolName] || `未知操作（${step.toolName || '无名称'}）`;
    // 只显示入参摘要，不显示工具返回内容。
    const args = step.argsDigest ? `（${step.argsDigest}）` : '';
    li.innerHTML = `<code>${escapeHtml(label)}${escapeHtml(args)}</code>`
      + (step.reason ? `<span class="ai-trace-reason">${escapeHtml(step.reason)}</span>` : '');
    list.appendChild(li);
  }
  details.appendChild(list);
  container.appendChild(details);
  scrollAIToBottom();
}

// --- 任务运行时（17C）-------------------------------------------------------------------
// 运行中：等待计数 → 逐步轨迹 → 成果。事件按 taskId + 文档版本双重校验，串台直接丢弃。

function setTaskRunning(running) {
  const input = document.getElementById('ai-task-goal');
  if (input) input.disabled = running;
  // 任务进行中其它 AI 按钮一并禁用：同一时间只允许一个模型往返。
  // 发送按钮本身保持可点——运行中它就是「中断」，由 syncComposerSend 统一图标/文案/提示。
  setAIBusy(running);
  syncComposerSend();
  syncConsoleComposer();
}

// 窄条圆点状态：状态只从既有任务事件流推导；sync 只写 DOM 属性，不发任何桥接调用。
function setRailStatus(status) {
  if (!RAIL_STATUSES.has(status)) return;
  aiRailStatus = status;
  syncRailDot();
}

function syncRailDot() {
  const dot = document.querySelector('.agent-status-dot');
  if (!dot) return;
  dot.dataset.state = aiRailStatus;
  const labels = { none: '当前无任务', running: '任务运行中', done: '任务已完成', error: '任务失败' };
  dot.setAttribute('aria-label', labels[aiRailStatus]);
}

function formatDuration(ms) {
  return ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
}

// 任务启动核心：只负责 IPC 与版本校验，不碰面板 DOM。
// startAITask（面板按钮）与 escalateToTask（升级入口）共用同一条通道与同一道守卫。
async function runTaskCore(goal, scope, doc, folder) {
  const version = aiContextVersion;
  let started;
  try {
    // IDE 侧仍只传三个参数（文件夹由主进程按当前文档推导）；控制台显式传第四个参数：
    // 真实文件夹路径 = 强制归属该文件夹，null = 明确不归属（未归档）。
    started = folder === undefined
      ? await window.desktop.ai.taskStart(goal, scope, doc)
      : await window.desktop.ai.taskStart(goal, scope, doc, folder);
  } catch (error) {
    return { ok: false, message: friendlyError(error, '任务启动失败') };
  }
  // 启动 IPC 在途时若切了文档：启动作废并立刻取消，不在新文档面板续跑。
  if (version !== aiContextVersion) {
    try { window.desktop?.ai?.taskCancel?.(started?.taskId); } catch { /* 主进程侧已结束：空操作 */ }
    return { ok: false, stale: true };
  }
  if (!started?.ok) return { ok: false, message: started?.message || '任务启动失败' };
  return { ok: true, taskId: started.taskId };
}

async function startAITask() {
  const input = document.getElementById('ai-task-goal');
  const raw = input?.value.trim() || '';
  const suffix = mentionSuffixFor(input);
  const goal = [raw, suffix].filter(Boolean).join(' ');
  if (!raw || aiTask || aiBusy) return;
  if (!aiProviderConfigured) {
    toast('请先配置 AI 服务');
    return;
  }
  const scope = taskScopeFromComposer();
  const doc = scope.document ? { text: getText(), filename: getFilename() } : null;
  const started = await runTaskCore(goal, scope, doc);
  if (started.stale) return;
  if (!started.ok) {
    toast(started.message || '任务启动失败');
    return;
  }
  const container = document.getElementById('ai-task-messages');
  addAIMessage(container, 'user', goal);
  input.value = '';
  clearMentionsFor(input);
  const run = document.createElement('div');
  run.className = 'ai-task-run';
  run.dataset.state = 'running';
  run.innerHTML = '<div class="ai-task-head"><span class="ai-task-status" id="ai-task-status">已等待 0 秒</span><span class="ai-task-steps" id="ai-task-steps"></span></div>'
    + '<ol class="ai-trace-list ai-task-trace" id="ai-task-trace"></ol><div class="ai-task-text ai-message-content" id="ai-task-text"></div>';
  container.appendChild(run);
  scrollAIToBottom();
  const startedAt = Date.now();
  setRailStatus('running');
  const waitingEl = run.querySelector('#ai-task-status');
  aiTask = {
    id: started.taskId,
    goal,
    origin: 'panel',
    version: aiContextVersion,
    run,
    startedAt,
    waiting: true,
    steps: 0,
    stepEls: new Map(),
    // 首字等待计数：首个事件到达即停。面板看到「已等待 n 秒」才知道是在等模型而不是卡死。
    timer: setInterval(() => {
      if (!aiTask || !aiTask.waiting) return;
      waitingEl.textContent = `已等待 ${Math.floor((Date.now() - startedAt) / 1000)} 秒`;
    }, 1000),
  };
  setTaskRunning(true);
}

function finishAITaskUI(task, state, status, text) {
  clearInterval(task.timer);
  setTaskRunning(false);
  const { run } = task;
  // 控制台发起的任务没有面板 run 节点（run 为 null），终态仍要刷新历史让中栏/左栏翻面。
  if (run?.isConnected) {
    run.dataset.state = state;
    const statusEl = run.querySelector('#ai-task-status');
    if (statusEl) statusEl.textContent = status;
    const textEl = run.querySelector('#ai-task-text');
    if (textEl && text) textEl.innerHTML = escapeHtml(text).replace(/\n/g, '<br>');
    scrollAIToBottom();
  }
  // 主进程在发终态事件前已经落盘，这里刷新拿到的就是终态；用户主动中断的
  // 情况可能还停在 running，随后的 ai:task:changed 会再刷一次。
  refreshTaskHistory();
}

// 用户点「中断」或切文档：UI 立刻标记，再通知主进程 abort。之后到达的 cancelled 事件因 aiTask 已清空而被丢弃。
function cancelAITask(reason) {
  const task = aiTask;
  if (!task) return;
  aiTask = null;
  if (consoleLive && consoleLive.taskId === task.id) consoleLive = null;
  setRailStatus('none');
  finishAITaskUI(task, 'cancelled', reason || `已中断 · 保留 ${task.steps} 步`);
  try {
    window.desktop?.ai?.taskCancel?.(task.id);
  } catch { /* 主进程侧任务已结束：中断等于空操作 */ }
}

// 条目 26 第 3 项：「交给 Agent 处理」升级入口（任务侧提供）。
// AI 闭环代理在选区操作（runAISelection）或行内候选（openInlineInPanel）需要把当前请求
// 升级成任务时调用本函数。它复用既有 taskStart 通道，不新增写通道、不新增桥接动作。
// @param {string} goal 任务目标（用户请求 / 选区诉求）
// @param {{document?: boolean, folders?: boolean}} [scope] 可选范围，缺省仅当前文档
export function escalateToTask(goal, scope) {
  const trimmed = String(goal || '').trim();
  if (!trimmed) { toast('请先描述要交给 Agent 的内容'); return; }
  if (aiTask || aiBusy) { toast('已有 AI 任务进行中，请先等待完成或中断'); return; }
  if (!aiProviderConfigured) { toast('请先配置 AI 服务'); return; }
  // WP4.1：范围由 @ chip 驱动。升级入口默认只带当前文档；显式 folders:true 时把工作区已导入
  // 文件夹补成 @ chips（只来自白名单），渲染层仍不发任何任意路径。
  const state = mentionPickers.get('ai-task-goal');
  if (state) {
    state.chips = [];
    if (scope?.folders === true) {
      for (const option of folderOptions(aiWorkspace)) {
        state.chips.push({ kind: 'folder', root: option.root, name: option.name });
      }
    }
    renderMentionChips(state);
  }
  refreshContextNotice();
  const goalInput = document.getElementById('ai-task-goal');
  if (goalInput) goalInput.value = trimmed;
  switchAITab('task');
  startAITask();
}

// --- 任务历史（条目 22）-----------------------------------------------------------------
// 历史是全局的：不随文档切换重建，只在面板打开、任务终态、收到 ai:task:changed 时刷新。

let aiTaskHistory = [];
let aiTaskHistoryBusy = false;
// 刷新期间来的 changed 不能丢：任务终态与用户操作可能挨得很近。
let aiTaskHistoryDirty = false;
// 删除确认的计时器按任务 id 存：重绘会把按钮换成新节点，挂在 dataset 上的 id 就管不到旧计时器了。
const taskDeleteTimers = new Map();

const TASK_STATUS_LABELS = { done: '已完成', cancelled: '已中断', error: '失败', running: '进行中' };

function taskHistoryAvailable() { return typeof window.desktop?.ai?.taskList === 'function'; }

async function refreshTaskHistory() {
  if (!taskHistoryAvailable()) return;
  if (aiTaskHistoryBusy) { aiTaskHistoryDirty = true; return; }
  aiTaskHistoryBusy = true;
  try {
    const result = await window.desktop.ai.taskList();
    if (result?.ok && Array.isArray(result.tasks)) {
      aiTaskHistory = result.tasks;
      renderTaskHistory();
      renderConsole();
    }
  } catch { /* 历史读不到不影响任务本身 */ }
  finally {
    aiTaskHistoryBusy = false;
    if (aiTaskHistoryDirty) { aiTaskHistoryDirty = false; refreshTaskHistory(); }
  }
}

function formatTaskTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 属性值要转引号：escapeHtml 走 textContent，不转 "。
function escapeAttr(text) { return escapeHtml(String(text ?? '')).replace(/"/g, '&quot;'); }

// 步骤行只有这一处口径：面板里的任务历史与控制台详情共用，避免两处各写一份、日后漂移。
// running 标记只来自控制台的实时轨迹（事件还没到 step-end），落盘的步骤不会有这个字段。
function taskStepItems(steps) {
  return steps.map((step) => {
    if (step.running) return `<li class="ai-trace-step ai-trace-step-running">第 ${step.stepIndex + 1} 步 · 进行中…</li>`;
    const outcome = step.outcome === 'ok' ? '' : ` · ${step.outcome === 'rejected' ? '被拒绝' : '失败'}`;
    const count = Number.isInteger(step.resultCount) ? ` · ${step.resultCount} 条` : '';
    const duration = Number.isFinite(step.durationMs) ? ` · ${formatDuration(step.durationMs)}` : '';
    return `<li>第 ${step.stepIndex + 1} 步 · ${escapeHtml(step.label || step.toolName)}${step.target ? ` · ${escapeHtml(step.target)}` : ''}${duration}${count}${outcome}</li>`;
  }).join('');
}

function taskHistoryItem(task) {
  const steps = Array.isArray(task.steps) ? task.steps : [];
  // 归属优先显示文件夹名：同一文件夹里可能有多个同名文档，路径全量放 title。
  const place = pathBaseName(task.folderPath) || pathBaseName(task.documentPath);
  const meta = [
    TASK_STATUS_LABELS[task.status] || task.status,
    formatTaskTime(task.createdAt),
    steps.length ? `${steps.length} 步` : '',
    task.proposalCount ? `${task.proposalCount} 条建议` : '',
    place,
  ].filter(Boolean).map(escapeHtml).join(' · ');
  const stepItems = taskStepItems(steps);
  // 进行中的任务不给重命名 / 删除：删掉记录不会中断运行，用户会误以为任务已停。
  const toggleBtn = `<button type="button" class="ai-history-action" data-task-action="toggle" data-icon="chevron-down" data-tip="详情" aria-label="详情" aria-expanded="false">${iconSvg('chevron-down')}</button>`;
  const actions = task.status === 'running'
    ? toggleBtn
    : `${toggleBtn}
      <button type="button" class="ai-history-action" data-task-action="rename" data-icon="pencil" data-tip="重命名" aria-label="重命名">${iconSvg('pencil')}</button>
      <button type="button" class="ai-history-action is-danger" data-task-action="delete">删除</button>`;
  return `<li class="ai-task-history-item" data-task-id="${escapeAttr(task.id)}" data-status="${escapeAttr(task.status)}">
    <div class="ai-task-history-row">
      <span class="ai-task-history-title" data-tip="${escapeAttr(task.documentPath ? `${task.goal}\n${task.documentPath}` : task.goal)}">${escapeHtml(task.title)}</span>
      <span class="ai-task-history-meta">${meta}</span>
    </div>
    <div class="ai-task-history-actions">${actions}</div>
    <div class="ai-task-history-detail" hidden>
      <p class="ai-task-history-goal">${escapeHtml(task.goal)}</p>
      ${stepItems ? `<ol class="ai-trace-list">${stepItems}</ol>` : '<p class="ai-task-history-nosteps">没有记录的步骤</p>'}
      ${task.summary ? `<p class="ai-task-history-summary">${escapeHtml(task.summary)}</p>` : ''}
    </div>
  </li>`;
}

function syncHistoryBadge() {
  const count = aiTaskHistory.length;
  const badge = document.getElementById('ai-history-count');
  if (badge) {
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
  }
  const drawerCount = document.getElementById('ai-history-drawer-count');
  if (drawerCount) drawerCount.textContent = count ? `共 ${count} 条` : '';
}

function renderTaskHistory() {
  const wrap = document.getElementById('ai-task-history-wrap');
  const list = document.getElementById('ai-task-history');
  if (!wrap || !list) return;
  // 重绘后「确认删除」的视觉状态无法延续，对应计时器也一并作废。
  for (const timer of taskDeleteTimers.values()) clearTimeout(timer);
  taskDeleteTimers.clear();
  syncHistoryBadge();
  if (!aiTaskHistory.length) {
    list.innerHTML = '<li class="ai-task-history-empty">还没有历史任务</li>';
    return;
  }
  const keyword = (document.getElementById('ai-task-search')?.value || '').trim().toLowerCase();
  const tasks = keyword ? aiTaskHistory.filter((task) => {
    const haystack = [task.title, task.goal, task.summary, ...(task.steps || []).flatMap((step) => [step.label, step.target])];
    return haystack.filter(Boolean).join('\n').toLowerCase().includes(keyword);
  }) : aiTaskHistory;
  list.innerHTML = tasks.length ? tasks.map(taskHistoryItem).join('') : '<li class="ai-task-history-empty">没有匹配的历史任务</li>';
}

function onTaskHistoryClick(event) {
  const button = event.target.closest('button[data-task-action]');
  if (!button) return;
  const li = button.closest('[data-task-id]');
  const task = aiTaskHistory.find((item) => item.id === li?.dataset.taskId);
  if (!task) return;
  if (button.dataset.taskAction === 'toggle') {
    const detail = li.querySelector('.ai-task-history-detail');
    if (!detail) return;
    detail.hidden = !detail.hidden;
    const expanded = !detail.hidden;
    const icon = expanded ? 'chevron-up' : 'chevron-down';
    const tip = expanded ? '收起' : '详情';
    button.innerHTML = iconSvg(icon);
    button.dataset.icon = icon;
    button.dataset.tip = tip;
    button.setAttribute('aria-label', tip);
    button.setAttribute('aria-expanded', String(expanded));
    button.removeAttribute('title');
  } else if (button.dataset.taskAction === 'rename') {
    beginTaskRename(li, task);
  } else if (button.dataset.taskAction === 'delete') {
    requestTaskDelete(li, task, button);
  }
}

// 行内重命名：Enter 提交、Esc 取消、失焦提交。settled 防止 Esc 之后的 blur 再提交一次。
function beginTaskRename(li, task) {
  const title = li.querySelector('.ai-task-history-title');
  if (!title || li.querySelector('.ai-task-rename')) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'ai-task-rename';
  input.value = task.title;
  input.maxLength = 80;
  input.setAttribute('aria-label', '任务标题');
  title.replaceWith(input);
  input.focus();
  input.select();
  let settled = false;
  const finish = async (commit) => {
    if (settled) return;
    settled = true;
    const value = input.value.trim();
    if (!commit || !value || value === task.title) { renderTaskHistory(); return; }
    try {
      const result = await window.desktop.ai.taskRename(task.id, value);
      if (result?.ok && Array.isArray(result.tasks)) aiTaskHistory = result.tasks;
      else toast(result?.message || '重命名失败');
    } catch (error) { toast(friendlyError(error, '重命名失败')); }
    renderTaskHistory();
  };
  input.addEventListener('keydown', (event) => {
    // 输入法组合态的回车是「上屏」，不是提交；此时 input.value 还可能是拼音串。
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

// 删除不弹 confirm()：第一次点变成「确认删除」，4 秒内不再点就复原。
function requestTaskDelete(li, task, button) {
  if (button.dataset.confirm !== '1') {
    const previous = taskDeleteTimers.get(task.id);
    if (previous) clearTimeout(previous);
    button.dataset.confirm = '1';
    button.textContent = '确认删除';
    button.classList.add('is-confirm');
    taskDeleteTimers.set(task.id, setTimeout(() => {
      taskDeleteTimers.delete(task.id);
      button.dataset.confirm = '';
      button.textContent = '删除';
      button.classList.remove('is-confirm');
    }, 4000));
    return;
  }
  const timer = taskDeleteTimers.get(task.id);
  if (timer) { clearTimeout(timer); taskDeleteTimers.delete(task.id); }
  (async () => {
    try {
      const result = await window.desktop.ai.taskDelete(task.id);
      if (result?.ok && Array.isArray(result.tasks)) aiTaskHistory = result.tasks;
      else toast(result?.message || '删除失败');
    } catch (error) { toast(friendlyError(error, '删除失败')); }
    renderTaskHistory();
  })();
}

function pathBaseName(value) { return String(value || '').split(/[\\/]/).filter(Boolean).pop() || ''; }

// ── 任务控制台（双形态阶段 1 切片 1）────────────────────────────────────────
// 只读视图：任务列表 + 任务详情。发起 / 中断任务仍在 IDE 形态的 AI 面板，这里不接 taskStart——
// scope 与当前文档的耦合留到后续切片，先验证「以任务为主界面」到底有没有人用。

let consoleTaskId = null;
let consoleNewSession = false;
// WP5.4：左栏当前选中的文件夹作用域（folderPath；null = 未归档/未选，右栏列全部已导入文件夹）。
// consoleScopeTaskId 记录最近一次跟随任务同步作用域的 taskId，避免用户点文件夹后又被历史刷新改回。
let consoleFolderScope = null;
let consoleScopeTaskId = null;
// 运行中任务的实时轨迹：只在控制台正在看这个任务时累积。事件仍按 taskId + 文档版本双重校验，
// 与面板里的 handleAITaskEvent 同一口径，避免串台。
let consoleLive = null; // { taskId, version, steps: [] }

function consoleAvailable() { return document.body.dataset.mode === 'console'; }

// AI 面板宽度（WP4.1）：拖拽 gutter 改 --agent-w，夹在 [280, min(560, 0.45×视口)]；
// 松手写 localStorage（界面偏好，不是持久化 schema），启动恢复并 clamp；双击 gutter 复位 340。
// 只读取既有停靠判定，不改 DOCK_BREAKPOINTS / DOCK_MIN_MAIN 常量；drawer 档仍全宽、不显示 gutter。
const AGENT_WIDTH_KEY = 'inkstone.agentPanelWidth';
const AGENT_WIDTH_DEFAULT = 340;
const AGENT_WIDTH_MIN = 280;
const AGENT_WIDTH_MAX = 560;
const AGENT_WIDTH_STEP = 20;

function agentWidthRange() {
  const vw = window.innerWidth || 0;
  const max = Math.max(AGENT_WIDTH_MIN, Math.min(AGENT_WIDTH_MAX, Math.round(vw * 0.45)));
  return { min: AGENT_WIDTH_MIN, max };
}

function clampAgentWidth(value) {
  const { min, max } = agentWidthRange();
  const numeric = Number.isFinite(Number(value)) ? Number(value) : AGENT_WIDTH_DEFAULT;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}

function readAgentPanelWidth() {
  try {
    const raw = localStorage.getItem(AGENT_WIDTH_KEY);
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
}

function persistAgentPanelWidth(value) {
  try { localStorage.setItem(AGENT_WIDTH_KEY, String(Math.round(value))); } catch { /* 隐私模式不记忆 */ }
}

let preferredAgentWidth = typeof window !== 'undefined' ? (readAgentPanelWidth() ?? AGENT_WIDTH_DEFAULT) : AGENT_WIDTH_DEFAULT;
// 最近一次由本模块写入的宽度：resize 时只重算自己维护的宽度，不覆盖外部显式改的 --agent-w。
let appliedAgentWidth = null;

function syncAgentWidthUI(width) {
  const gutter = document.getElementById('ai-panel-gutter');
  if (!gutter) return;
  const { min, max } = agentWidthRange();
  const current = Number.isFinite(Number(width))
    ? Number(width)
    : (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--agent-w')) || AGENT_WIDTH_DEFAULT);
  gutter.setAttribute('aria-valuemin', String(min));
  gutter.setAttribute('aria-valuemax', String(max));
  gutter.setAttribute('aria-valuenow', String(Math.round(current)));
}

function applyAgentWidth(value) {
  const clamped = clampAgentWidth(value);
  appliedAgentWidth = clamped;
  document.documentElement.style.setProperty('--agent-w', `${clamped}px`);
  syncAgentWidthUI(clamped);
  return clamped;
}

function restoreAgentPanelWidth() {
  const stored = readAgentPanelWidth();
  preferredAgentWidth = stored ?? AGENT_WIDTH_DEFAULT;
  applyAgentWidth(preferredAgentWidth);
}

function bindAgentGutter(panel) {
  const gutter = panel?.querySelector('.ai-panel-gutter');
  if (!gutter || gutter.dataset.bound === '1') return;
  gutter.dataset.bound = '1';
  const canResize = () => getAgentPanel() !== 'hidden'
    && document.body.dataset.dock !== 'drawer'
    && !document.body.classList.contains('agent-collapsed');
  const currentWidth = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--agent-w'))
    || preferredAgentWidth || AGENT_WIDTH_DEFAULT;
  let drag = null;
  gutter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !canResize()) return;
    event.preventDefault();
    drag = { startX: event.clientX, startWidth: currentWidth(), left: getAgentPanel() === 'left' };
    document.body.classList.add('agent-panel-resizing');
    try { gutter.setPointerCapture(event.pointerId); } catch { /* 老浏览器无捕获也能拖 */ }
  });
  gutter.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const delta = event.clientX - drag.startX;
    const next = drag.left ? drag.startWidth + delta : drag.startWidth - delta;
    applyAgentWidth(next);
    syncAgentDock();
  });
  const finish = (event) => {
    if (!drag) return;
    const { startX, startWidth, left } = drag;
    drag = null;
    document.body.classList.remove('agent-panel-resizing');
    try { gutter.releasePointerCapture?.(event.pointerId); } catch { /* 指针已释放 */ }
    const delta = (Number.isFinite(event.clientX) ? event.clientX : startX) - startX;
    const next = left ? startWidth + delta : startWidth - delta;
    preferredAgentWidth = applyAgentWidth(next);
    persistAgentPanelWidth(preferredAgentWidth);
    syncAgentDock();
  };
  gutter.addEventListener('pointerup', finish);
  gutter.addEventListener('pointercancel', finish);
  gutter.addEventListener('dblclick', () => {
    if (!canResize()) return;
    preferredAgentWidth = AGENT_WIDTH_DEFAULT;
    applyAgentWidth(preferredAgentWidth);
    persistAgentPanelWidth(preferredAgentWidth);
    syncAgentDock();
  });
  gutter.addEventListener('keydown', (event) => {
    if (!canResize()) return;
    const left = getAgentPanel() === 'left';
    const base = currentWidth();
    let next = null;
    if (event.key === 'ArrowLeft') next = base + (left ? -AGENT_WIDTH_STEP : AGENT_WIDTH_STEP);
    else if (event.key === 'ArrowRight') next = base + (left ? AGENT_WIDTH_STEP : -AGENT_WIDTH_STEP);
    else if (event.key === 'Home') next = AGENT_WIDTH_DEFAULT;
    if (next === null) return;
    event.preventDefault();
    preferredAgentWidth = applyAgentWidth(next);
    persistAgentPanelWidth(preferredAgentWidth);
    syncAgentDock();
  });
  window.addEventListener('resize', () => {
    const shown = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--agent-w'));
    if (!Number.isFinite(shown) || appliedAgentWidth === null || Math.abs(shown - appliedAgentWidth) <= 0.5) {
      applyAgentWidth(preferredAgentWidth);
    }
    syncAgentDock();
  });
}

// 文档侧页（阶段 1 切片 3，设计稿 6.2）。宽度范围取两种表达的**交集**：
// 「240–560px」与「视口 28%–55%」都是「不要太窄 / 不要太宽」，取并集等于放弃其中一条约束。
// 窄视口下 max < min 时退回 min——宁可略超 55%，也不能给一个不存在的区间。
const DOC_DRAWER_KEY = 'inkstone.docDrawer';
const DOC_DRAWER_MIN = 240;
const DOC_DRAWER_MAX = 560;
const DOC_DRAWER_MIN_RATIO = 0.28;
const DOC_DRAWER_MAX_RATIO = 0.55;
const DOC_DRAWER_DEFAULT = 320;
// gutter 键盘微调步长：侧页在右，左箭头变宽。
const DOC_DRAWER_STEP = 24;

// 收起态只记「收起」，宽度一并留着——这就是「宽度与收起态分别记忆」的可实现形式：
// 收起再展开必须回到用户拖出来的宽度，否则每次收起都在丢信息。
let docDrawer = readDocDrawer();

// WP5.4：控制台右栏（文件列表 + 文档）是独立于 IDE 文档侧页的工作区，宽度、收起、文件列表收起
// 都记在 localStorage 的独立键里；IDE 侧页仍用上面的 sessionStorage inkstone.docDrawer（默认 320）。
const CONSOLE_WORKSPACE_KEY = 'inkstone.consoleWorkspace';
const CONSOLE_WORKSPACE_MIN = 360;
const CONSOLE_WORKSPACE_MAX = 760;
const CONSOLE_WORKSPACE_MIN_MAIN = 280;
const CONSOLE_WORKSPACE_RATIO = 0.38;
const CONSOLE_WORKSPACE_DEFAULT_MIN = 440;
// 宽屏控制台留给左栏与中栏对话的最小宽度；窄于此上限时宁可让右栏收窄，也不把中栏挤没。
const CONSOLE_WORKSPACE_RESERVE_RAIL = 280;

function consoleWorkspaceRange() {
  const vw = window.innerWidth || 0;
  const max = Math.max(CONSOLE_WORKSPACE_MIN, Math.min(CONSOLE_WORKSPACE_MAX, Math.round(vw - CONSOLE_WORKSPACE_RESERVE_RAIL - CONSOLE_WORKSPACE_MIN_MAIN)));
  return { min: CONSOLE_WORKSPACE_MIN, max };
}

function consoleWorkspaceDefaultWidth() {
  const vw = window.innerWidth || 0;
  const { min, max } = consoleWorkspaceRange();
  const raw = Math.min(CONSOLE_WORKSPACE_MAX, Math.max(CONSOLE_WORKSPACE_DEFAULT_MIN, Math.round(vw * CONSOLE_WORKSPACE_RATIO)));
  return Math.min(max, Math.max(min, raw));
}

function clampConsoleWorkspaceWidth(value) {
  if (!Number.isFinite(value)) return null;
  const { min, max } = consoleWorkspaceRange();
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readConsoleWorkspace() {
  try {
    const raw = localStorage.getItem(CONSOLE_WORKSPACE_KEY);
    const data = raw ? JSON.parse(raw) : null;
    if (!data || typeof data !== 'object') return { width: null, collapsed: false, filesCollapsed: null };
    return {
      width: Number.isFinite(data.width) && data.width > 0 ? data.width : null,
      collapsed: data.collapsed === true,
      filesCollapsed: typeof data.filesCollapsed === 'boolean' ? data.filesCollapsed : null,
    };
  } catch { return { width: null, collapsed: false, filesCollapsed: null }; }
}

let consoleWorkspace = readConsoleWorkspace();

function persistConsoleWorkspace() {
  try {
    localStorage.setItem(CONSOLE_WORKSPACE_KEY, JSON.stringify({
      width: consoleWorkspace.width,
      collapsed: consoleWorkspace.collapsed,
      filesCollapsed: consoleWorkspace.filesCollapsed,
    }));
  } catch { /* 隐私模式不记忆 */ }
}

function consoleWorkspaceWidth() {
  if (consoleWorkspace.width !== null) {
    const clamped = clampConsoleWorkspaceWidth(consoleWorkspace.width);
    if (clamped !== null) return clamped;
  }
  return consoleWorkspaceDefaultWidth();
}

// 中间宽度（900–1199）未显式选择时默认收起文件列表，把空间留给文档预览；宽屏默认展开。
// 窄于 900 走既有 drawer 档 28px 窄条（CSS 强制收起并保留用户记忆）。
function consoleFilesAutoCollapsed() {
  const vw = window.innerWidth || 0;
  return vw >= 900 && vw < 1200;
}

function consoleFilesCollapsed() {
  if (typeof consoleWorkspace.filesCollapsed === 'boolean') return consoleWorkspace.filesCollapsed;
  return consoleFilesAutoCollapsed();
}

function docDrawerRange() {
  const vw = window.innerWidth || 0;
  const min = Math.max(DOC_DRAWER_MIN, Math.round(vw * DOC_DRAWER_MIN_RATIO));
  const max = Math.min(DOC_DRAWER_MAX, Math.round(vw * DOC_DRAWER_MAX_RATIO));
  return max >= min ? { min, max } : { min, max: min };
}

function clampDocDrawerWidth(value) {
  if (!Number.isFinite(value)) return null;
  const { min, max } = docDrawerRange();
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readDocDrawer() {
  try {
    const raw = readSession(DOC_DRAWER_KEY);
    const data = raw ? JSON.parse(raw) : null;
    if (!data || typeof data !== 'object') return { width: null, collapsed: false };
    return {
      width: Number.isFinite(data.width) ? clampDocDrawerWidth(data.width) : null,
      collapsed: data.collapsed === true,
    };
  } catch { return { width: null, collapsed: false }; }
}

function docDrawerWidth() {
  if (docDrawer.width !== null) return docDrawer.width;
  const { min, max } = docDrawerRange();
  return Math.min(max, Math.max(min, DOC_DRAWER_DEFAULT));
}

function syncDocDrawerTitle() {
  const title = document.getElementById('doc-drawer-title');
  const name = document.getElementById('filename');
  if (!title || !name) return;
  title.textContent = name.textContent.trim() || '当前文档';
}

function applyDocDrawer() {
  const box = document.getElementById('doc-drawer');
  if (!box) return;
  const consoleMode = consoleAvailable();
  // IDE 侧页宽度始终由 docDrawer 独立计算，控制台不改写它（反之亦然）。
  box.style.setProperty('--doc-drawer-w', `${docDrawerWidth()}px`);
  if (consoleMode) {
    box.style.setProperty('--console-workspace-w', `${consoleWorkspaceWidth()}px`);
    if (consoleWorkspace.collapsed) box.dataset.collapsed = '';
    else delete box.dataset.collapsed;
    if (consoleFilesCollapsed()) box.dataset.filesCollapsed = '';
    else delete box.dataset.filesCollapsed;
  } else {
    box.style.removeProperty('--console-workspace-w');
    if (docDrawer.collapsed) box.dataset.collapsed = '';
    else delete box.dataset.collapsed;
    delete box.dataset.filesCollapsed;
  }
  const collapsed = consoleMode ? consoleWorkspace.collapsed : docDrawer.collapsed;
  const button = document.getElementById('doc-drawer-collapse');
  if (button) {
    const label = collapsed ? '展开文档侧页' : '收起文档侧页';
    const icon = collapsed ? 'chevron-left' : 'chevron-right';
    // D7：图标按钮 + 统一浮层提示（data-tip 与 aria-label 同源），不写原生 title，也不再塞文字箭头。
    button.innerHTML = iconSvg(icon);
    button.dataset.icon = icon;
    button.dataset.tip = label;
    button.setAttribute('aria-label', label);
    button.removeAttribute('title');
    button.setAttribute('aria-expanded', String(!collapsed));
  }
  const filesButton = document.getElementById('console-files-toggle');
  if (filesButton) {
    const filesCollapsed = consoleMode && consoleFilesCollapsed();
    const label = filesCollapsed ? '展开文件列表' : '收起文件列表';
    filesButton.innerHTML = iconSvg('panel-left');
    filesButton.dataset.icon = 'panel-left';
    filesButton.dataset.tip = label;
    filesButton.setAttribute('aria-label', label);
    filesButton.removeAttribute('title');
    filesButton.setAttribute('aria-expanded', String(!filesCollapsed));
  }
  syncDocDrawerTitle();
}

function toggleDocDrawerCollapsed(force) {
  if (consoleAvailable()) {
    consoleWorkspace.collapsed = typeof force === 'boolean' ? force : !consoleWorkspace.collapsed;
    applyDocDrawer();
    persistConsoleWorkspace();
    return;
  }
  docDrawer.collapsed = typeof force === 'boolean' ? force : !docDrawer.collapsed;
  applyDocDrawer();
  writeSession(DOC_DRAWER_KEY, JSON.stringify({ width: docDrawer.width, collapsed: docDrawer.collapsed }));
}

function toggleConsoleFilesCollapsed() {
  consoleWorkspace.filesCollapsed = !consoleFilesCollapsed();
  applyDocDrawer();
  persistConsoleWorkspace();
}

// 侧页能不能看见正文：形态 + 用户收起态 + 抽屉态三者都满足才算。
// 抽屉态由 CSS 强制收起，但记忆里可能仍是展开——所以这里必须按 dock 判断，不能只看 collapsed。
function docDrawerVisible() {
  if (!consoleAvailable()) return false;
  if (consoleWorkspace.collapsed) return false;
  if (document.body.dataset.dock === 'drawer') return false;
  const paper = document.getElementById('paper-scroll');
  return Boolean(paper && paper.getBoundingClientRect().width > 0);
}

let drawerDrag = null;

function onDrawerPointerDown(event) {
  if (event.button !== 0) return;
  // 抽屉态没有并排空间，CSS 已隐藏 gutter；这里再判一次是因为焦点/合成事件仍可能送到它。
  if (document.body.dataset.dock === 'drawer') return;
  // 用户手动收起的 28px 窄条：gutter 命中区压在折叠钮左上角上，收起态再启动拖拽会抢走
  // 折叠钮的命中（pointer capture 先把拐角按压当成拖拽开始）。收起态 gutter 不参与拖拽。
  if (consoleWorkspace.collapsed) return;
  const paper = document.getElementById('paper-scroll');
  if (!paper) return;
  event.preventDefault();
  drawerDrag = {
    startX: event.clientX,
    startWidth: consoleAvailable() ? consoleWorkspaceWidth() : docDrawerWidth(),
    pointerId: event.pointerId,
  };
  event.currentTarget.setPointerCapture?.(event.pointerId);
  document.body.classList.add('doc-drawer-resizing');
}

function onDrawerPointerMove(event) {
  if (!drawerDrag || event.pointerId !== drawerDrag.pointerId) return;
  // 侧页在右：指针左移变宽，所以减号是「指针位移」而不是「宽度增量」。
  const raw = drawerDrag.startWidth - (event.clientX - drawerDrag.startX);
  if (consoleAvailable()) {
    const next = clampConsoleWorkspaceWidth(raw);
    if (next === null || next === consoleWorkspace.width) return;
    consoleWorkspace.width = next;
  } else {
    const next = clampDocDrawerWidth(raw);
    if (next === null || next === docDrawer.width) return;
    docDrawer.width = next;
  }
  applyDocDrawer();
}

function onDrawerPointerUp(event) {
  if (!drawerDrag || event.pointerId !== drawerDrag.pointerId) return;
  drawerDrag = null;
  document.body.classList.remove('doc-drawer-resizing');
  if (consoleAvailable()) persistConsoleWorkspace();
  else writeSession(DOC_DRAWER_KEY, JSON.stringify({ width: docDrawer.width, collapsed: docDrawer.collapsed }));
  // 拖拽中 app.js 跳过了提案标记重算（每帧 getBoundingClientRect 会强制同步布局），收手后补一次。
  document.dispatchEvent(new CustomEvent('inkleaf:doc-drawer-resized'));
}

function nudgeDocDrawer(delta) {
  if (consoleAvailable()) {
    const next = clampConsoleWorkspaceWidth(consoleWorkspaceWidth() + delta);
    if (next === null || next === consoleWorkspace.width) return;
    consoleWorkspace.width = next;
    applyDocDrawer();
    persistConsoleWorkspace();
    return;
  }
  const next = clampDocDrawerWidth(docDrawerWidth() + delta);
  if (next === null || next === docDrawer.width) return;
  docDrawer.width = next;
  applyDocDrawer();
  writeSession(DOC_DRAWER_KEY, JSON.stringify({ width: docDrawer.width, collapsed: docDrawer.collapsed }));
}

function resetConsoleWorkspaceWidth() {
  consoleWorkspace.width = null;
  applyDocDrawer();
  persistConsoleWorkspace();
}

{
  const gutter = document.getElementById('doc-drawer-gutter');
  if (gutter) {
    gutter.addEventListener('pointerdown', onDrawerPointerDown);
    gutter.addEventListener('pointermove', onDrawerPointerMove);
    gutter.addEventListener('pointerup', onDrawerPointerUp);
    gutter.addEventListener('pointercancel', onDrawerPointerUp);
    gutter.addEventListener('dblclick', () => {
      // 控制台：双击复位默认宽度；IDE 侧页维持既有「双击收起」语义。
      if (consoleAvailable()) resetConsoleWorkspaceWidth();
      else toggleDocDrawerCollapsed(true);
    });
    gutter.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') { event.preventDefault(); nudgeDocDrawer(DOC_DRAWER_STEP); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); nudgeDocDrawer(-DOC_DRAWER_STEP); }
      else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleDocDrawerCollapsed(); }
      else if (event.key === 'Home' && consoleAvailable()) { event.preventDefault(); resetConsoleWorkspaceWidth(); }
    });
  }
  document.getElementById('doc-drawer-collapse')?.addEventListener('click', () => toggleDocDrawerCollapsed());
  document.getElementById('console-files-toggle')?.addEventListener('click', () => {
    if (consoleAvailable()) toggleConsoleFilesCollapsed();
  });
  // 文件名会随切文档、重命名变化，侧页标题跟着走；直接观察那个节点，不新增第二个写入点。
  const filename = document.getElementById('filename');
  if (filename && typeof MutationObserver === 'function') {
    new MutationObserver(syncDocDrawerTitle).observe(filename, { childList: true, characterData: true, subtree: true });
  }
  // 视口变窄会把记忆宽度挤出范围：只在真的越界时写，避免每次 resize 都动 DOM。
  window.addEventListener('resize', () => {
    if (docDrawer.width === null) { applyDocDrawer(); } else {
      const next = clampDocDrawerWidth(docDrawer.width);
      if (next !== docDrawer.width) docDrawer.width = next;
      applyDocDrawer();
    }
    if (consoleWorkspace.width !== null) {
      const nextConsole = clampConsoleWorkspaceWidth(consoleWorkspace.width);
      if (nextConsole !== null) consoleWorkspace.width = nextConsole;
    }
    applyDocDrawer();
  });
  applyDocDrawer();
}

function currentDocumentPath() { return window.inkstone?.getPath?.() || ''; }

// 成果只有「当前文档桶里还活着的 task 提案」谈得上定位：提案按 docKey 分桶且不持久化，
// 切文档即整桶清空（proposals.js）。所以这里必须分三种情况如实呈现，不能假装可定位。
function consoleTaskProposals() { return getProposals(aiDocKey).filter((proposal) => proposal.source === 'task'); }

function consoleStepsFor(task) {
  if (task.status === 'running' && consoleLive && consoleLive.taskId === task.id) return consoleLive.steps.filter(Boolean);
  return Array.isArray(task.steps) ? task.steps : [];
}

// 运行中任务在详情页要有实时轨迹，否则控制台对正在跑的任务毫无价值。
// 版本变了（切文档）就重建：旧任务的增量不能算到新文档头上。
function ensureConsoleLive(task) {
  if (task.status !== 'running') { consoleLive = null; return; }
  if (!consoleLive || consoleLive.taskId !== task.id || consoleLive.version !== aiContextVersion) {
    consoleLive = { taskId: task.id, version: aiContextVersion, steps: [] };
  }
}

function consoleRailItem(task) {
  const steps = Array.isArray(task.steps) ? task.steps : [];
  // 组头已经写明归属文件夹，组内再用文件夹名只是重复；无归属的任务才回落文档名。
  const place = task.folderPath ? '' : pathBaseName(task.documentPath);
  const meta = [
    TASK_STATUS_LABELS[task.status] || task.status,
    steps.length ? `${steps.length} 步` : '',
    task.proposalCount ? `${task.proposalCount} 条建议` : '',
    place,
    formatTaskTime(task.createdAt),
  ].filter(Boolean).map(escapeHtml).join(' · ');
  const selected = task.id === consoleTaskId;
  return `<li class="console-task${selected ? ' is-selected' : ''}" data-console-task="${escapeAttr(task.id)}" data-status="${escapeAttr(task.status)}">
    <button type="button" class="console-task-button" aria-current="${selected ? 'true' : 'false'}">
      <span class="console-task-title">${escapeHtml(task.title)}</span>
      <span class="console-task-meta">${meta}</span>
    </button>
  </li>`;
}

// 组折叠状态：存组键（folderPath，未归档是空串）的数组。
// 只记折叠的组，不记展开的——新导入的文件夹默认展开，不会因为「从没点过」而藏起来。
const CONSOLE_COLLAPSE_KEY = 'inkstone.consoleCollapsedGroups';
const CONSOLE_COLLAPSE_MAX = 200;

function consoleCollapsedGroups() {
  try {
    const raw = readSession(CONSOLE_COLLAPSE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((key) => typeof key === 'string') : []);
  } catch { return new Set(); }
}

function setConsoleGroupCollapsed(key, collapsed) {
  const set = consoleCollapsedGroups();
  if (collapsed) set.add(key); else set.delete(key);
  writeSession(CONSOLE_COLLAPSE_KEY, JSON.stringify([...set].slice(0, CONSOLE_COLLAPSE_MAX)));
}

// 已导入文件夹（保留导入顺序）：既用于左栏顶层「项目/文件夹」，也用于右栏范围。
function consoleImportedFolders() {
  const api = window.inkstoneConsoleFolders;
  if (!api || typeof api.list !== 'function') return consoleDocs.folders.slice();
  try {
    const info = api.list();
    const folders = Array.isArray(info?.folders) ? info.folders.filter((item) => typeof item === 'string' && item) : [];
    return folders.length ? folders : consoleDocs.folders.slice();
  } catch { return consoleDocs.folders.slice(); }
}

// 分组键就是 folderPath（tasks.json 已有，不需要 schema 迁移）；为空归「未归档」。
// WP5.4：分组集合 = 已导入文件夹 ∪ 任务历史里的 folderPath —— 没跑过任务的已导入文件夹也要在左栏出现。
function consoleGroups(tasks, importedFolders = consoleImportedFolders()) {
  const map = new Map();
  const order = new Map();
  for (const folder of importedFolders) {
    if (typeof folder !== 'string' || !folder || map.has(folder)) continue;
    order.set(folder, order.size);
    map.set(folder, []);
  }
  for (const task of tasks) {
    const key = typeof task.folderPath === 'string' ? task.folderPath : '';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(task);
  }
  const groups = [...map.entries()].map(([key, items]) => ({
    key,
    name: pathBaseName(key) || '未归档',
    imported: key ? order.has(key) : false,
    order: order.has(key) ? order.get(key) : Number.MAX_SAFE_INTEGER,
    items,
    latest: items.reduce((max, task) => Math.max(max, Date.parse(task.createdAt) || 0), 0),
    running: items.some((task) => task.status === 'running'),
  }));
  // 组顺序：运行中置顶；有会话的组按最近活动倒序；无会话的已导入文件夹排在有会话的后面，
  // 按导入顺序/名称稳定排序；「未归档」固定最后。
  groups.sort((a, b) => {
    if (a.key === '' && b.key !== '') return 1;
    if (b.key === '' && a.key !== '') return -1;
    if (a.running !== b.running) return a.running ? -1 : 1;
    const aHas = a.items.length > 0;
    const bHas = b.items.length > 0;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && bHas && b.latest !== a.latest) return b.latest - a.latest;
    if (!aHas && !bHas) {
      if (a.order !== b.order) return a.order - b.order;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    }
    if (a.order !== b.order) return a.order - b.order;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
  for (const group of groups) {
    group.items.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  }
  return groups;
}

function consoleGroupCurrent(group) {
  if (group.key === '') {
    if (consoleNewSession || !consoleTaskId) return false;
    const selected = aiTaskHistory.find((task) => task.id === consoleTaskId);
    return consoleFolderScope === null && !!selected && !selected.folderPath;
  }
  return consoleFolderScope === group.key;
}

function consoleGroupHead(group, collapsed) {
  const running = group.items.filter((task) => task.status === 'running').length;
  const count = [group.items.length, running ? `运行中 ${running}` : ''].filter(Boolean).join(' · ');
  const current = consoleGroupCurrent(group);
  const label = `折叠或展开 ${group.name} 会话`;
  return `<div class="console-group-head">
    <button type="button" class="console-group-toggle" data-console-group-toggle="${escapeAttr(group.key)}" aria-expanded="${collapsed ? 'false' : 'true'}" data-tip="${collapsed ? '展开' : '折叠'} ${escapeAttr(group.name)} 会话" aria-label="${escapeAttr(label)}"><span class="console-group-caret" aria-hidden="true">${collapsed ? '›' : '⌄'}</span></button>
    <button type="button" class="console-group-select" data-console-group="${escapeAttr(group.key)}" aria-current="${current ? 'true' : 'false'}" data-tip="${group.key ? '查看该文件夹的会话与文档' : '查看未归档会话'}">
      <b class="console-group-name">${escapeHtml(group.name)}</b>
      <span class="console-group-count">${count}</span>
    </button>
  </div>`;
}

function consoleRailActions(groupCount) {
  return `<div class="console-rail-head"><span class="console-rail-title">项目</span><span class="console-rail-count">${groupCount}</span></div>
    <div class="console-rail-actions">
      <button type="button" class="console-new-task" data-icon="plus" data-console-new-task data-tip="新建会话" aria-label="新建会话">${iconSvg('plus')}<span class="btn-label">新建会话</span></button>
      <button type="button" class="console-import-folder" data-icon="folder" data-console-import-folder data-tip="导入本地文件夹到工作区" aria-label="导入文件夹">${iconSvg('folder')}<span class="btn-label">导入文件夹</span></button>
    </div>`;
}

function renderConsoleRail() {
  const rail = document.getElementById('console-rail');
  if (!rail) return;
  if (!taskHistoryAvailable()) {
    rail.innerHTML = '<p class="console-empty">会话控制台仅在桌面版可用。桌面版可在中栏新建会话，或在 AI 面板选择「任务」快捷动作发起任务。</p>';
    return;
  }
  // 控制台发起、历史尚未刷新回来的任务：不能让列表回落选中别的会话。
  const hasLiveConsoleTask = !!(consoleLive && aiTask && aiTask.id === consoleLive.taskId && aiTask.origin === 'console');
  const imported = consoleImportedFolders();
  const groups = consoleGroups(aiTaskHistory, imported);
  if (!aiTaskHistory.length && !imported.length) {
    rail.innerHTML = `${consoleRailActions(0)}<p class="console-empty">还没有会话，也还没有导入文件夹。点「新建会话」直接描述目标，或点「导入文件夹」把本地项目加入工作区。</p>`;
    return;
  }
  // 选中的任务可能已被删除：回落到第一个有会话的组（组顺序已排好）。
  if (!consoleNewSession && !hasLiveConsoleTask && !aiTaskHistory.some((task) => task.id === consoleTaskId)) {
    const firstWithTask = groups.find((group) => group.items.length);
    const fallback = firstWithTask?.items[0] ?? null;
    consoleTaskId = fallback?.id ?? null;
    if (fallback) consoleFolderScope = fallback.folderPath || null;
  }
  // 选中某个会话时作用域跟随该会话的 folderPath（未归档 → null）。
  const selectedTask = aiTaskHistory.find((task) => task.id === consoleTaskId);
  if (selectedTask && selectedTask.id !== consoleScopeTaskId) {
    consoleScopeTaskId = selectedTask.id;
    consoleFolderScope = selectedTask.folderPath || null;
  } else if (!selectedTask && !consoleNewSession && !hasLiveConsoleTask) {
    consoleScopeTaskId = null;
  }
  const collapsed = consoleCollapsedGroups();
  const body = groups.map((group) => {
    const folded = collapsed.has(group.key);
    let content = '';
    if (!folded) {
      content = group.items.length
        ? `<ul class="console-task-list">${group.items.map(consoleRailItem).join('')}</ul>`
        : '<p class="console-group-empty">暂无会话</p>';
    }
    return `<section class="console-group" data-group-key="${escapeAttr(group.key)}">${consoleGroupHead(group, folded)}${content}</section>`;
  }).join('');
  rail.innerHTML = `${consoleRailActions(groups.length)}${body}`;
}

function consoleOpenDocumentButton(task) {
  // 只在有 folderPath 时提供：folderOpen 在主进程侧强制「文件必须位于已导入文件夹内」，
  // 只有 documentPath 的任务不给一键打开，避免渲染层把任意路径交给主进程。
  if (!task.folderPath || !task.documentPath) return '';
  return `<button type="button" class="console-open-doc" data-console-open="${escapeAttr(task.id)}">打开文档</button>`;
}

function consoleOutcomes(task) {
  if (task.status === 'running') return '<p class="console-outcome-note">任务运行中，完成后这里列出成果与变更集。</p>';
  const proposals = consoleTaskProposals();
  if (proposals.length) {
    const items = proposals.map((proposal) => `<div class="console-outcome">
      <span class="console-outcome-tag">${escapeHtml(proposal.label || '任务建议')}</span>
      <div class="console-outcome-row"><s>${escapeHtml(proposal.original.text)}</s></div>
      <div class="console-outcome-row"><ins>${escapeHtml(proposal.suggested)}</ins></div>
      <button type="button" data-console-locate="${escapeAttr(proposal.id)}">在文档中查看</button>
    </div>`).join('');
    return `<div class="console-outcomes">${items}</div>`;
  }
  if (task.proposalCount > 0) {
    const sameDoc = !task.documentPath || task.documentPath === currentDocumentPath();
    if (!sameDoc) {
      return `<p class="console-outcome-note">成果在 ${escapeHtml(pathBaseName(task.documentPath))}，打开该文档后可逐条查看。</p>${consoleOpenDocumentButton(task)}`;
    }
    // 提案不持久化：任务记录只有计数。宁可说清「已清除」，也不能给一个点了没反应的定位按钮。
    return `<p class="console-outcome-note">${task.proposalCount} 条建议已随文档关闭清除，重新运行任务可再生成。</p>`;
  }
  return '<p class="console-outcome-note">这个任务没有提出可定位到文档的修改建议。</p>';
}

function consoleDetailMarkup(task) {
  const steps = consoleStepsFor(task);
  const stepItems = taskStepItems(steps);
  const chips = [
    task.scope?.document ? '当前文档' : '',
    task.scope?.folders ? '已导入文件夹' : '',
    '单任务',
  ].filter(Boolean).map((chip) => `<span class="console-chip">${chip}</span>`).join('');
  const cancelButton = task.status === 'running'
    ? '<button type="button" class="console-cancel" data-console-cancel="' + escapeAttr(task.id) + '">中断任务</button>'
    : '';
  // 终态会话只读（R8）：展示目标、轨迹、结论与成果；追问不向已终态任务追加轮次，点「新建会话」发起新任务。
  const readonlyBadge = task.status === 'running' ? '' : '<span class="console-readonly">历史会话 · 只读</span>';
  return `<div class="console-detail-head">
      <h2 class="console-detail-title">${escapeHtml(task.title)}</h2>
      <span class="console-status" data-status="${escapeAttr(task.status)}">${escapeHtml(TASK_STATUS_LABELS[task.status] || task.status)}</span>
      ${readonlyBadge}
      ${cancelButton}
    </div>
    <div class="console-chips">${chips}</div>
    <p class="console-goal">${escapeHtml(task.goal)}</p>
    <div class="console-section-label">步骤轨迹</div>
    ${stepItems ? `<ol class="ai-trace-list">${stepItems}</ol>` : '<p class="console-empty">没有记录的步骤</p>'}
    <div class="console-section-label">结论</div>
    <p class="console-summary">${task.summary ? escapeHtml(task.summary) : '这个任务没有留下结论'}</p>
    <div class="console-section-label">成果</div>
    ${consoleOutcomes(task)}
    <div class="ai-changesets console-changesets" id="console-changesets" aria-label="当前文档的 AI 变更集"></div>`;
}

function renderConsoleDetail() {
  const detail = document.getElementById('console-detail');
  if (!detail) return;
  if (!taskHistoryAvailable()) { detail.innerHTML = ''; return; }
  const task = aiTaskHistory.find((item) => item.id === consoleTaskId);
  if (!task && consoleLive && aiTask && aiTask.id === consoleLive.taskId && aiTask.origin === 'console') {
    // 控制台刚发起的任务：历史记录尚未刷新回来时先用内存实时态渲染，避免中栏闪回空态。
    const pseudo = {
      id: aiTask.id,
      title: String(consoleLive.goal || '').split('\n')[0].trim().slice(0, 60) || '新会话',
      goal: consoleLive.goal || '',
      status: 'running',
      steps: consoleLive.steps.filter(Boolean),
      scope: { document: true, folders: false },
      summary: '',
      proposalCount: 0,
      createdAt: '',
    };
    detail.dataset.taskId = pseudo.id;
    detail.innerHTML = consoleDetailMarkup(pseudo);
    detail.querySelector('.console-goal')?.classList.add('console-goal-pending');
    renderChangesetsInto(document.getElementById('console-changesets'));
    return;
  }
  if (consoleNewSession || !task) {
    detail.dataset.taskId = '';
    let emptyText = '在下方输入要让 Agent 做的事并发送。默认只读当前文档，修改按当前权限模式写入并记入「AI 变更集」；同一时间只运行一个任务。';
    if (consoleFolderScope) {
      const folderName = pathBaseName(consoleFolderScope) || consoleFolderScope;
      const folderTasks = aiTaskHistory.filter((item) => item.folderPath === consoleFolderScope);
      emptyText = folderTasks.length
        ? `在 ${folderName} 中新建会话：在下方输入目标并发送。默认只读当前文档，修改按当前权限模式写入并记入「AI 变更集」。`
        : `${folderName} 还没有会话，在下方输入开始新会话。`;
    }
    detail.innerHTML = `<div class="console-detail-head"><h2 class="console-detail-title">新建会话</h2></div>
      <p class="console-empty">${escapeHtml(emptyText)}</p>`;
    return;
  }
  ensureConsoleLive(task);
  detail.dataset.taskId = task.id;
  detail.innerHTML = consoleDetailMarkup(task);
  // D2 变更集卡片（当前文档）：来源/时间/指令/条目数/状态 + diff + 回退，中栏「成果」直接可审阅可回退。
  renderChangesetsInto(document.getElementById('console-changesets'));
}

export function renderConsole() {
  if (!consoleAvailable()) return;
  renderConsoleRail();
  renderConsoleDetail();
  renderConsoleDocs();
  syncConsoleComposer();
}

// ── D3 中栏 composer（WP5.3）────────────────────────────────────────────────
// 沿用 WP4.1 极简口径：意图固定「任务」胶囊 + 输入框（@ 引用）+ 发送/中断；
// 默认只读当前文档时零常驻文字，仅未配置 / 长文档 / 引用了文件夹时显示一行 11px 提示。
// 发送走既有 ai:task:start（runTaskCore），不新增通道；单任务串行由 aiTask 闸门保证。
function consoleNoticeText() {
  const roots = mentionedFolderRoots('console-task-goal');
  const length = getText().length;
  const limit = aiContextLimits.document;
  const long = length > limit;
  const direct = applyMode !== 'confirmed';
  if (roots.length) {
    return long
      ? `将只读检索当前文档（较长，仅前 ${limit} 字）与已引用的 ${roots.length} 个文件夹`
      : `将只读检索当前文档与已引用的 ${roots.length} 个文件夹`;
  }
  if (long) {
    return direct
      ? `当前文档较长（${length} 字），任务只读前 ${limit} 字；直改模式下修改直接写入并记入变更集`
      : `当前文档较长（${length} 字），任务只读前 ${limit} 字`;
  }
  return '';
}

function consoleReadOnlyTask() {
  if (consoleNewSession) return null;
  const task = aiTaskHistory.find((item) => item.id === consoleTaskId);
  return task && task.status !== 'running' ? task : null;
}

function refreshConsoleNotice() {
  const notice = document.getElementById('console-notice');
  if (!notice) return;
  const readonly = !aiTask && !!consoleReadOnlyTask();
  let text = '';
  let warning = false;
  if (readonly) {
    text = '历史会话只读：这里展示目标、轨迹与结论；点「新建会话」发起新任务';
  } else if (!aiProviderConfigured) {
    text = '⚠ 尚未配置 AI 服务，请先在「AI → AI 服务设置」中配置。';
    warning = true;
  } else {
    text = consoleNoticeText();
  }
  notice.classList.toggle('ai-notice-warning', warning);
  notice.classList.toggle('is-readonly', readonly);
  notice.textContent = text;
  notice.hidden = !text;
  if (text) {
    notice.dataset.tip = text;
    notice.setAttribute('aria-label', text);
  } else {
    delete notice.dataset.tip;
    notice.removeAttribute('aria-label');
  }
}

function syncConsoleComposer() {
  const input = document.getElementById('console-task-goal');
  const button = document.getElementById('console-task-send');
  if (!input || !button) return;
  if (aiTask) {
    input.disabled = true;
    button.disabled = false;
    button.dataset.running = 'true';
    button.dataset.icon = 'stop';
    button.dataset.tip = '中断任务';
    button.setAttribute('aria-label', '中断任务');
    button.removeAttribute('title');
    button.innerHTML = `${iconSvg('stop')}<span class="btn-label">中断</span>`;
  } else {
    const readonly = !!consoleReadOnlyTask();
    input.disabled = readonly;
    button.disabled = readonly;
    button.dataset.running = 'false';
    button.dataset.icon = 'send';
    button.dataset.tip = '开始任务';
    button.setAttribute('aria-label', '开始任务');
    button.removeAttribute('title');
    button.innerHTML = `${iconSvg('send')}<span class="btn-label">发送</span>`;
  }
  refreshConsoleNotice();
}

function onConsoleSendClick() {
  if (aiTask) { consoleCancelTask(aiTask.id); return; }
  startConsoleTask();
}

function setupConsoleComposer() {
  const input = document.getElementById('console-task-goal');
  const button = document.getElementById('console-task-send');
  if (!input || !button) return;
  attachMentionPicker(input);
  button.addEventListener('click', onConsoleSendClick);
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    if (mentionPickers.get('console-task-goal')?.open) return;
    event.preventDefault();
    onConsoleSendClick();
  });
  syncConsoleComposer();
  // 启动时已经处于控制台形态（restoreViewMode 早于 initAI）：补一次渲染与只读扫描。
  if (consoleAvailable()) {
    applyDocDrawer();
    renderConsole();
    refreshConsoleWorkspace(false);
  }
}

async function startConsoleTask() {
  const input = document.getElementById('console-task-goal');
  const raw = input?.value.trim() || '';
  const suffix = mentionSuffixFor(input);
  const goal = [raw, suffix].filter(Boolean).join(' ');
  if (!raw || aiTask || aiBusy) return;
  if (!aiProviderConfigured) {
    toast('请先配置 AI 服务');
    return;
  }
  const scope = taskScopeFromComposer('console-task-goal');
  const doc = scope.document ? { text: getText(), filename: getFilename() } : null;
  // WP5.5：左栏文件夹作用域强制归属任务记录——选中已导入文件夹传其路径，未归档/无作用域传 null。
  const started = await runTaskCore(goal, scope, doc, consoleFolderScope || null);
  if (started.stale) return;
  if (!started.ok) {
    toast(started.message || '任务启动失败');
    return;
  }
  input.value = '';
  clearMentionsFor(input);
  consoleNewSession = false;
  consoleTaskId = started.taskId;
  consoleLive = { taskId: started.taskId, version: aiContextVersion, steps: [], goal };
  const startedAt = Date.now();
  aiTask = {
    id: started.taskId,
    goal,
    origin: 'console',
    version: aiContextVersion,
    run: null,
    startedAt,
    waiting: true,
    steps: 0,
    stepEls: new Map(),
    timer: null,
  };
  setRailStatus('running');
  setTaskRunning(true);
  renderConsole();
  // 主进程在 ai:task:start 内已落 running 记录；刷新后左栏出现本次会话并保持选中。
  refreshTaskHistory();
}

// ── D3 右栏工作区文档树（WP5.3）─────────────────────────────────────────────
// 数据只来自既有 folderScan（只读扫描）与已导入文件夹白名单；打开走 folderOpen，
// 由主进程 resolveSafeInFolder 复核路径仍在已导入文件夹内，渲染层不构造绝对路径、不新增写盘通道。
// WP5.4：文件树折叠状态持久化。默认只展开文件夹根，子目录默认折叠；与 WP3 的
// inkstone.folderCollapsed（只记折叠、默认展开）语义相反，不能同源，改用带上限的新键。
// 结构：{ expanded: { [folder]: [已展开的相对目录路径...] }, collapsedRoots: [已折叠的文件夹根...] }
const CONSOLE_FOLD_KEY = 'inkstone.consoleDocsFold';
const CONSOLE_FOLD_MAX_FOLDERS = 100;
const CONSOLE_FOLD_MAX_DIRS = 500;

function readConsoleFold() {
  const empty = { expanded: {}, collapsedRoots: [] };
  try {
    const raw = localStorage.getItem(CONSOLE_FOLD_KEY);
    const data = raw ? JSON.parse(raw) : null;
    if (!data || typeof data !== 'object') return empty;
    const expanded = {};
    if (data.expanded && typeof data.expanded === 'object') {
      let total = 0;
      for (const [folder, list] of Object.entries(data.expanded)) {
        if (typeof folder !== 'string' || !folder || !Array.isArray(list)) continue;
        if (Object.keys(expanded).length >= CONSOLE_FOLD_MAX_FOLDERS) break;
        const dirs = [];
        for (const dir of list) {
          if (typeof dir !== 'string' || !dir || dirs.includes(dir)) continue;
          if (total >= CONSOLE_FOLD_MAX_DIRS) break;
          dirs.push(dir);
          total += 1;
        }
        expanded[folder] = dirs;
      }
    }
    const collapsedRoots = Array.isArray(data.collapsedRoots)
      ? [...new Set(data.collapsedRoots.filter((item) => typeof item === 'string' && item))].slice(0, CONSOLE_FOLD_MAX_FOLDERS)
      : [];
    return { expanded, collapsedRoots };
  } catch { return empty; }
}

let consoleFold = readConsoleFold();

function persistConsoleFold() {
  try { localStorage.setItem(CONSOLE_FOLD_KEY, JSON.stringify(consoleFold)); } catch { /* 隐私模式不记忆 */ }
}

function isConsoleRootCollapsed(folder) {
  return consoleFold.collapsedRoots.includes(folder);
}

function setConsoleRootCollapsed(folder, collapsed) {
  const next = new Set(consoleFold.collapsedRoots);
  if (collapsed) next.add(folder); else next.delete(folder);
  consoleFold.collapsedRoots = [...next].slice(0, CONSOLE_FOLD_MAX_FOLDERS);
  persistConsoleFold();
}

function isConsoleDirCollapsed(folder, dirPath) {
  const list = consoleFold.expanded[folder];
  return !(Array.isArray(list) && list.includes(dirPath));
}

function setConsoleDirCollapsed(folder, dirPath, collapsed) {
  const current = Array.isArray(consoleFold.expanded[folder]) ? consoleFold.expanded[folder] : [];
  const next = new Set(collapsed ? current.filter((item) => item !== dirPath) : [...current, dirPath]);
  const folders = Object.keys(consoleFold.expanded);
  if (!folders.includes(folder) && folders.length >= CONSOLE_FOLD_MAX_FOLDERS) return;
  consoleFold.expanded[folder] = [...next].slice(0, CONSOLE_FOLD_MAX_DIRS);
  persistConsoleFold();
}

const consoleDocs = {
  initialized: false,
  loading: false,
  token: 0,
  folders: [],
  scans: new Map(),
};

function consoleSamePath(a, b) {
  const norm = (value) => String(value || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '').toLowerCase();
  return !!norm(a) && norm(a) === norm(b);
}

function consoleDocFullPath(folder, relPath) {
  return `${String(folder || '').replace(/[\\/]+$/, '')}/${String(relPath || '').replace(/^[\\/]+/, '')}`;
}

function consoleTreeMarkup(node, folder, depth) {
  if (!node) return '';
  const docs = Array.isArray(node.docs) ? node.docs : [];
  const dirs = Array.isArray(node.dirs) ? node.dirs : [];
  let html = '';
  for (const dir of dirs) {
    if (!dir || typeof dir.path !== 'string') continue;
    const collapsed = isConsoleDirCollapsed(folder, dir.path);
    html += `<div class="console-doc-dir" style="padding-left:${depth * 10}px">
      <button type="button" class="console-doc-dir-btn" data-console-doc-dir data-folder="${escapeAttr(folder)}" data-dir-path="${escapeAttr(dir.path)}" aria-expanded="${collapsed ? 'false' : 'true'}" data-tip="${collapsed ? '展开' : '折叠'}目录 ${escapeAttr(dir.name || dir.path)}"><span aria-hidden="true">${collapsed ? '›' : '⌄'}</span>${escapeHtml(dir.name || dir.path)}</button>
      ${collapsed ? '' : consoleTreeMarkup(dir, folder, depth + 1)}
    </div>`;
  }
  for (const doc of docs) {
    if (!doc || typeof doc.path !== 'string') continue;
    const full = consoleDocFullPath(folder, doc.path);
    const active = consoleSamePath(currentDocumentPath(), full);
    html += `<button type="button" class="console-doc-item${active ? ' is-active' : ''}" data-console-doc-open data-folder="${escapeAttr(folder)}" data-doc-path="${escapeAttr(doc.path)}" aria-current="${active ? 'true' : 'false'}" data-tip="打开 ${escapeAttr(doc.name || doc.path)}" aria-label="打开 ${escapeAttr(doc.name || doc.path)}" style="padding-left:${depth * 10 + 4}px">${escapeHtml(doc.name || doc.path)}</button>`;
  }
  return html;
}

function consoleScopedFolders() {
  const folders = consoleDocs.folders;
  if (!consoleFolderScope) return folders;
  return folders.includes(consoleFolderScope) ? [consoleFolderScope] : [];
}

function renderConsoleDocs() {
  const host = document.getElementById('console-docs');
  if (!host) return;
  if (!isAIAvailable() || !consoleAvailable()) { host.innerHTML = ''; return; }
  // 文件列表头部只留一个头（「文件」+ 刷新）；导入入口只在左栏，文档标题与折叠钮在右侧文档头。
  const head = `<div class="console-docs-head">
    <span class="console-docs-title">文件</span>
    <button type="button" class="console-docs-icon" data-console-docs-refresh data-icon="refresh" data-tip="刷新文件列表" aria-label="刷新文件列表">${iconSvg('refresh')}</button>
  </div>`;
  if (!consoleDocs.folders.length) {
    host.innerHTML = `${head}<p class="console-empty">还没有导入文件夹。点左栏「导入文件夹」把本地项目加入工作区，这里只读列出其中的文档。</p>`;
    return;
  }
  const scoped = consoleScopedFolders();
  if (!scoped.length) {
    const name = pathBaseName(consoleFolderScope) || consoleFolderScope;
    host.innerHTML = `${head}<p class="console-docs-note">${escapeHtml(name)} 不在当前已导入文件夹中，无法列出文档。</p>`;
    return;
  }
  const body = scoped.map((folder) => {
    const name = pathBaseName(folder) || folder;
    const scan = consoleDocs.scans.get(folder);
    const collapsed = isConsoleRootCollapsed(folder);
    const headBtn = `<button type="button" class="console-docs-folder" data-console-doc-folder data-folder="${escapeAttr(folder)}" aria-expanded="${collapsed ? 'false' : 'true'}" data-tip="${collapsed ? '展开' : '折叠'}文件夹 ${escapeAttr(name)}"><span aria-hidden="true">${collapsed ? '›' : '⌄'}</span><b>${escapeHtml(name)}</b><span class="console-docs-count">${scan && !scan.error ? `${Number.isInteger(scan.entryCount) ? scan.entryCount : ''}` : ''}</span></button>`;
    let inner = '';
    if (!collapsed) {
      if (!scan) inner = '<p class="console-docs-note">正在读取工作区文档…</p>';
      else if (scan.error) inner = `<p class="console-docs-note">扫描失败：${escapeHtml(scan.error)}</p>`;
      else {
        const tree = scan.tree ? consoleTreeMarkup(scan.tree, folder, 0) : '';
        inner = tree || '<p class="console-docs-note">这个文件夹里还没有 Markdown 文档</p>';
        if (scan.truncated) inner += '<p class="console-docs-note">扫描结果已截断，仅显示前面部分文档。</p>';
        if (Array.isArray(scan.excluded) && scan.excluded.length) inner += `<p class="console-docs-note">另有 ${scan.excluded.length} 项未纳入（仅显示 .md / .markdown / .txt）。</p>`;
      }
    }
    return `<section class="console-docs-folder-group">${headBtn}${inner}</section>`;
  }).join('');
  host.innerHTML = `${head}${body}`;
}

async function refreshConsoleWorkspace(force = false) {
  if (!isAIAvailable() || !consoleAvailable()) return;
  const api = window.inkstoneConsoleFolders;
  if (!api || typeof api.list !== 'function' || typeof api.scan !== 'function') {
    consoleDocs.initialized = true;
    consoleDocs.folders = [];
    renderConsoleRail();
    renderConsoleDocs();
    return;
  }
  const info = api.list();
  const folders = Array.isArray(info?.folders) ? info.folders.filter((item) => typeof item === 'string' && item) : [];
  const prev = new Set(consoleDocs.folders);
  if (force) consoleDocs.scans.clear();
  // 已移除的文件夹不再保留陈旧扫描；新增文件夹会第一次扫描。
  for (const key of [...consoleDocs.scans.keys()]) {
    if (!folders.includes(key)) consoleDocs.scans.delete(key);
  }
  consoleDocs.folders = folders;
  consoleDocs.initialized = true;
  if (!folders.length) { renderConsoleRail(); renderConsoleDocs(); return; }
  const pending = folders.filter((folder) => !consoleDocs.scans.has(folder));
  if (!pending.length && prev.size === folders.length) { renderConsoleRail(); renderConsoleDocs(); return; }
  const token = ++consoleDocs.token;
  consoleDocs.loading = true;
  renderConsoleRail();
  renderConsoleDocs();
  for (const folder of pending) {
    try {
      const result = await api.scan(folder);
      if (token !== consoleDocs.token) return;
      if (result && result.tree) consoleDocs.scans.set(folder, result);
      else consoleDocs.scans.set(folder, { error: '未返回文档树' });
    } catch (error) {
      if (token !== consoleDocs.token) return;
      consoleDocs.scans.set(folder, { error: friendlyError(error, '扫描失败') });
    }
  }
  consoleDocs.loading = false;
  if (token === consoleDocs.token) { renderConsoleRail(); renderConsoleDocs(); }
}

async function importConsoleFolder() {
  const api = window.inkstoneConsoleFolders;
  if (!api || typeof api.add !== 'function') { toast('当前环境无法导入文件夹'); return; }
  try {
    const result = await api.add();
    if (result && result.canceled) return;
    await refreshConsoleWorkspace(true);
    renderConsole();
  } catch (error) {
    toast(friendlyError(error, '导入文件夹失败'));
  }
}

async function openConsoleWorkspaceDoc(folder, relPath) {
  const api = window.inkstoneConsoleFolders;
  if (!api || typeof api.open !== 'function') { toast('当前环境无法打开文档'); return; }
  try {
    await api.open(folder, relPath);
    renderConsoleDocs();
    syncConsoleComposer();
  } catch (error) {
    toast(friendlyError(error, '打开文档失败'));
  }
}

// 点成果：侧页能看到正文时就地定位（滚动到提案所在块 + 短暂高亮），
// 侧页收起或抽屉态才切回 IDE —— 后者打开的是面板里的提案卡，正文得先有显示空间。
function locateConsoleProposal(id) {
  if (docDrawerVisible()) {
    const marker = document.querySelector(`#proposal-layer .proposal-marker[data-id="${CSS.escape(id)}"]`);
    // 标记不存在（提案已被清除 / 切了文档）时不做无声的假动作，据实提示。
    if (!marker) { toast('这条建议已不在当前文档里'); return; }
    marker.scrollIntoView({ block: 'center', behavior: 'smooth' });
    marker.classList.remove('proposal-hit');
    // 强制重排后再加类，否则连续点同一条不会重放动画。
    void marker.offsetWidth;
    marker.classList.add('proposal-hit');
    return;
  }
  setViewMode('ide');
  focusProposal(id);
}

async function openConsoleTaskDocument(taskId) {
  const task = aiTaskHistory.find((item) => item.id === taskId);
  if (!task || !task.folderPath || !task.documentPath) return;
  if (typeof window.inkstoneRunDesktop !== 'function') { toast('当前环境无法打开文档'); return; }
  // D3：右栏就是工作区文档预览/编辑，打开任务成果文档留在控制台，不跳回 IDE；
  // 路径来自主进程任务记录，folderOpen 侧仍由 resolveSafeInFolder 复核已在导入文件夹内。
  try {
    await window.inkstoneRunDesktop('folderOpen', { folder: task.folderPath, path: task.documentPath });
    renderConsoleDocs();
  } catch (error) {
    toast(friendlyError(error, '打开文档失败'));
  }
}

// 控制台中断任务：与面板「中断」同一条既有 taskCancel 通道。
// 正在内存里跑的任务先走 cancelAITask（带 UI 复位）；历史里残留的 running 记录直接通知主进程取消。
function consoleCancelTask(taskId) {
  if (aiTask?.id === taskId) { cancelAITask(); return; }
  try { window.desktop?.ai?.taskCancel?.(taskId); } catch { /* 主进程侧已结束：空操作 */ }
  refreshTaskHistory();
}

// 控制台新建会话（D3）：不再跳回 IDE，直接在中栏进入输入态；中栏 composer 已有输入框，
// 按钮只负责切到「新会话」状态并把焦点交给输入框。
function newTaskFromConsole() {
  consoleNewSession = true;
  consoleTaskId = null;
  consoleScopeTaskId = null;
  renderConsole();
  const input = document.getElementById('console-task-goal');
  input?.focus();
}

function onConsoleClick(event) {
  // 中栏成果里的 D2 变更集卡片与面板共用一套点击代理（查看 diff / 展开 / 回退 / 批量回退）。
  if (event.target.closest('.console-changesets')) { onChangesetClick(event); return; }
  const importBtn = event.target.closest('[data-console-import-folder]');
  if (importBtn) { importConsoleFolder(); return; }
  const refreshDocs = event.target.closest('[data-console-docs-refresh]');
  if (refreshDocs) { refreshConsoleWorkspace(true); return; }
  const groupToggle = event.target.closest('[data-console-group-toggle]');
  if (groupToggle) {
    // 只折叠/展开，不改变当前文件夹作用域；键盘可达（原生 button + aria-expanded）。
    const key = groupToggle.dataset.consoleGroupToggle || '';
    setConsoleGroupCollapsed(key, groupToggle.getAttribute('aria-expanded') === 'true');
    renderConsoleRail();
    return;
  }
  const folderToggle = event.target.closest('[data-console-doc-folder]');
  if (folderToggle) {
    const folder = folderToggle.dataset.folder;
    setConsoleRootCollapsed(folder, !isConsoleRootCollapsed(folder));
    renderConsoleDocs();
    return;
  }
  const docDir = event.target.closest('[data-console-doc-dir]');
  if (docDir) {
    const folder = docDir.dataset.folder;
    const dirPath = docDir.dataset.dirPath;
    setConsoleDirCollapsed(folder, dirPath, !isConsoleDirCollapsed(folder, dirPath));
    renderConsoleDocs();
    return;
  }
  const docOpen = event.target.closest('[data-console-doc-open]');
  if (docOpen) { openConsoleWorkspaceDoc(docOpen.dataset.folder, docOpen.dataset.docPath); return; }
  const locate = event.target.closest('[data-console-locate]');
  if (locate) { locateConsoleProposal(locate.dataset.consoleLocate); return; }
  const open = event.target.closest('[data-console-open]');
  if (open) { openConsoleTaskDocument(open.dataset.consoleOpen); return; }
  const cancel = event.target.closest('[data-console-cancel]');
  if (cancel) { consoleCancelTask(cancel.dataset.consoleCancel); return; }
  const newTask = event.target.closest('[data-console-new-task]');
  if (newTask) { newTaskFromConsole(); return; }
  // 文件夹组头（选择按钮）的 key 可能是空串（未归档），所以按属性存在判断，不能按真值判断。
  const head = event.target.closest('[data-console-group]');
  if (head) {
    const key = head.dataset.consoleGroup || '';
    consoleFolderScope = key || null;
    const group = consoleGroups(aiTaskHistory).find((item) => item.key === key);
    const first = group?.items?.[0] ?? null;
    if (first) {
      consoleTaskId = first.id;
      consoleNewSession = false;
      consoleScopeTaskId = first.id;
    } else {
      consoleTaskId = null;
      consoleNewSession = true;
      consoleScopeTaskId = null;
    }
    renderConsole();
    return;
  }
  const item = event.target.closest('[data-console-task]');
  if (!item) return;
  consoleTaskId = item.dataset.consoleTask;
  consoleNewSession = false;
  consoleScopeTaskId = consoleTaskId;
  const selected = aiTaskHistory.find((task) => task.id === consoleTaskId);
  consoleFolderScope = selected?.folderPath || null;
  renderConsole();
}

// 与面板共用同一个事件源，但只跟踪控制台正在看的运行中任务。
function handleConsoleTaskEvent(event) {
  if (!event || typeof event !== 'object' || !consoleLive) return;
  if (event.taskId !== consoleLive.taskId || consoleLive.version !== aiContextVersion) return;
  if (event.type === 'step-start') {
    consoleLive.steps[event.stepIndex] = { stepIndex: event.stepIndex, running: true };
  } else if (event.type === 'step-end') {
    consoleLive.steps[event.stepIndex] = {
      stepIndex: event.stepIndex,
      toolName: event.toolName,
      label: event.label,
      target: event.target,
      outcome: TASK_STEP_OUTCOMES.has(event.outcome) ? event.outcome : 'ok',
      durationMs: event.durationMs,
      resultCount: event.resultCount,
    };
  } else {
    // 终态以落盘的 steps 为准：清掉实时增量，等 ai:task:changed 把记录刷新进来再重绘。
    // 这里不能立刻重绘——历史还没刷新时任务仍是 running，ensureConsoleLive 会把轨迹重建为空，
    // 用户看到的是「跑完了但轨迹消失」。
    consoleLive = null;
    return;
  }
  if (consoleAvailable()) renderConsoleDetail();
}

document.addEventListener('click', onConsoleClick);
// 形态切换要重刷侧页：标题取自当前文档，收起态与宽度按记忆重算（抽屉态由 CSS 覆盖，不写记忆）。
// 切入控制台时按已导入文件夹只读扫描右栏文档树（folderScan），不新增通道。
document.addEventListener('inkleaf:view-mode', () => {
  applyDocDrawer();
  renderConsole();
  if (consoleAvailable()) refreshConsoleWorkspace(false);
});
// 切换 / 打开文档后：高亮右栏当前文档，并刷新中栏 composer 的只读态与范围提示。
document.addEventListener('inkleaf:document-changed', () => {
  if (!consoleAvailable()) return;
  renderConsoleDocs();
  syncConsoleComposer();
});
document.addEventListener('inkleaf:folders-changed', () => {
  if (consoleAvailable()) refreshConsoleWorkspace(true);
});

function handleAITaskEvent(event) {
  // 桥接层已过滤非对象；这里兜底是为了 fake / 未来桥接变化不让一条坏载荷变成未捕获 pageerror。
  if (!event || typeof event !== 'object') return;
  const task = aiTask;
  if (!task || event.taskId !== task.id || task.version !== aiContextVersion) return;
  if (task.waiting) {
    task.waiting = false;
    const statusEl = task.run?.querySelector('#ai-task-status');
    if (statusEl) statusEl.textContent = '进行中';
  }
  const traceEl = task.run?.querySelector('#ai-task-trace');
  switch (event.type) {
    case 'step-start': {
      task.steps = event.stepIndex + 1;
      if (task.run) {
        const stepsEl = task.run.querySelector('#ai-task-steps');
        if (stepsEl) stepsEl.textContent = `第 ${task.steps} 步`;
        const li = document.createElement('li');
        li.className = 'ai-trace-step ai-trace-step-running';
        li.textContent = '…';
        traceEl.appendChild(li);
        task.stepEls.set(event.stepIndex, li);
      }
      break;
    }
    case 'step-end': {
      // 面板里的轨迹不等结束：每步完成就填上动作 / 目标 / 单步耗时 / 结果条数 / 结果。
      // 控制台发起的任务没有面板 run（run 为 null），轨迹只由中栏的 consoleLive 呈现。
      if (!task.run) break;
      let li = task.stepEls.get(event.stepIndex);
      if (!li) {
        li = document.createElement('li');
        traceEl.appendChild(li);
        task.stepEls.set(event.stepIndex, li);
      }
      // 桥接层已枚举校验；这里再白名单一次，避免脏值变成一串无效 class。
      const outcome = TASK_STEP_OUTCOMES.has(event.outcome) ? event.outcome : 'ok';
      li.className = `ai-trace-step ai-trace-step-${outcome}`;
      const label = TRACE_TOOL_LABELS[event.toolName] || event.label || `未知操作（${event.toolName || '无名称'}）`;
      const meta = [formatDuration(event.durationMs), Number.isInteger(event.resultCount) ? `${event.resultCount} 条结果` : ''].filter(Boolean).join(' · ');
      li.innerHTML = `<code>${escapeHtml(label)}${event.target ? `（${escapeHtml(event.target)}）` : ''}</code>`
        + `<span class="ai-trace-meta">${escapeHtml(meta)}</span>`
        + (event.reason ? `<span class="ai-trace-reason">${escapeHtml(event.reason)}</span>` : '');
      break;
    }
    case 'done': {
      aiTask = null;
      setRailStatus('done');
      const steps = event.trace?.length || task.steps;
      const seconds = Math.max(0, Math.round((Date.now() - task.startedAt) / 1000));
      let summary = `完成 · ${steps} 步 · 用时 ${seconds} 秒${event.truncated ? '（已达步数上限，可能未做完）' : ''}`;
      let text = event.notice || '';
      if (Array.isArray(event.items)) {
        const goalText = typeof task.goal === 'string' ? task.goal : '';
        const { added, skipped, ids } = addProposalsFromItems(event.items, { source: 'task', labelPrefix: '任务建议', onlyInDocument: true, taskId: task.id, instruction: goalText });
        // 直改（默认）下任务建议立即经编辑器流水线写入并落变更集；「先确认再应用」下留在待审阅区。
        const autoApplied = autoApplyReviewProposals(ids, { source: 'task', instruction: goalText, taskId: task.id });
        const lead = autoApplied
          ? `已直接将 ${autoApplied} 条任务修改写入文档，可在「AI 变更集」查看 diff 或回退`
          : added ? `已加入 ${added} 条修改建议，请在「待审阅修改」区勾选后点「应用所选」` : '';
        text += (text ? '\n' : '') + (added
          ? `${lead}${skipped ? `；另有 ${skipped} 条无法在当前文档中定位或没有给出建议，已忽略` : ''}`
          : '任务没有提出可定位到当前文档的修改建议');
      } else if (event.text) {
        // 没有结构化条目：按回答展示；要保留为文档由用户自己另存为，Agent 不替他写盘。
        addAIMessage(task.run?.closest('.ai-messages'), 'assistant', event.text);
        text += (text ? '\n' : '') + '未返回结构化修改建议；如需保留这段内容为文档，请复制后「另存为」';
      } else {
        text += (text ? '\n' : '') + '任务已结束，没有产出';
      }
      finishAITaskUI(task, 'done', summary, text.trim());
      break;
    }
    case 'cancelled': {
      aiTask = null;
      setRailStatus('none');
      finishAITaskUI(task, 'cancelled', `已中断 · 保留 ${event.steps} 步`, event.text || '没有已生成的内容');
      break;
    }
    case 'error': {
      aiTask = null;
      setRailStatus('error');
      finishAITaskUI(task, 'error', '失败', event.message);
      break;
    }
    default:
      break;
  }
  scrollAIToBottom();
}

// 结构化条目 → 提案仓库。onlyInDocument：原文在当前文档里找不到的条目不进仓库——
// 任务成果常见「模型没读到文档就编」，编出来的原文定位不到，进仓库只会变成应用不了的卡。
function addProposalsFromItems(items, { source, actionKey, labelPrefix, onlyInDocument = false, taskId = null, instruction = '' } = {}) {
  let added = 0;
  let skipped = 0;
  const ids = [];
  const text = onlyInDocument ? getText() : '';
  for (const item of items) {
    // 只有原文 + 理由的「评论」条目没有可应用的建议，不进仓库（与审阅 tab 把它当只读卡的口径一致）。
    if (!item.original || !item.suggested || (onlyInDocument && !text.includes(item.original))) {
      skipped += 1;
      continue;
    }
    added += 1;
    reviewProposalSeq += 1;
    const id = `p_${source}_${Date.now().toString(36)}_${reviewProposalSeq}`;
    try {
      addProposal(aiDocKey, {
        id,
        source,
        actionKey,
        label: `${labelPrefix} ${added}`,
        original: { text: item.original, start: -1, end: -1 },
        suggested: item.suggested,
        reason: item.reason,
        position: item.position || '',
        createdAt: Date.now() + reviewProposalSeq,
      });
      ids.push(id);
      if (instruction) aiProposalInstructions.set(id, instruction);
      if (taskId) aiProposalTaskIds.set(id, taskId);
    } catch (error) {
      toast(friendlyError(error, `添加${labelPrefix}失败`));
    }
  }
  return { added, skipped, ids };
}

// 结构化审阅：每条建议单独展示，用户能看清「改哪、怎么改、为什么」。
// 注意：这里只展示，**不写入文档**——是否采纳仍由用户决定（AGENTS.md 最高原则 3）。
function renderReviewItems(container, items, options = {}) {
  if (!container) return;
  const source = options.source === 'review' || options.source === 'task' ? options.source : 'review';
  const labelPrefix = typeof options.labelPrefix === 'string' && options.labelPrefix ? options.labelPrefix : '审阅建议';
  const taskId = typeof options.taskId === 'string' && options.taskId ? options.taskId : null;
  const instruction = typeof options.instruction === 'string' ? options.instruction : '';
  const rest = [];
  const editable = [];
  for (const item of items) {
    // 带原文与建议的条目是修改方案：进提案仓库，由 renderProposalCards 渲染成可勾选的变更块。
    // 批量一次入库，labelPrefix 的序号才按 1..N 递增。
    if (item.original && item.suggested) editable.push(item);
    else rest.push(item);
  }
  const ids = editable.length
    ? addProposalsFromItems(editable, { source, actionKey: 'review', labelPrefix, taskId, instruction }).ids
    : [];
  // 直改（默认）下提案生成即经同一流水线写入并记录变更集；「先确认再应用」下只入库，等逐条确认。
  autoApplyReviewProposals(ids, { source, instruction, taskId });
  if (!rest.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'ai-review-items';
  rest.forEach((item, index) => {
    const card = document.createElement('div');
    card.className = 'ai-review-item';
    const parts = [`<div class="ai-review-index">建议 ${index + 1}</div>`];
    if (item.position) parts.push(`<div class="ai-review-position">${escapeHtml(item.position)}</div>`);
    if (item.original) parts.push(`<div class="ai-review-before"><span class="ai-review-tag">原文</span>${escapeHtml(item.original)}</div>`);
    if (item.suggested) parts.push(`<div class="ai-review-after"><span class="ai-review-tag">建议</span>${escapeHtml(item.suggested)}</div>`);
    if (item.reason) parts.push(`<div class="ai-review-reason">${escapeHtml(item.reason)}</div>`);
    card.innerHTML = parts.join('');
    wrap.appendChild(card);
  });
  container.appendChild(wrap);
  scrollAIToBottom();
}

// 用最近一次读到的配置回填表单；API Key 不回填，留空即视为不修改。
function fillProviderForm() {
  const nameInput = document.getElementById('ai-provider-name');
  if (!nameInput) return;
  const status = aiProviderStatus || {};
  nameInput.value = status.name || '';
  document.getElementById('ai-provider-url').value = status.baseUrl || '';
  document.getElementById('ai-provider-model').value = status.model || '';
  const keyInput = document.getElementById('ai-provider-key');
  keyInput.value = '';
  keyInput.placeholder = status.configured ? '已配置，留空则不修改' : 'sk-...';
  const statusEl = document.getElementById('ai-provider-status');
  if (statusEl) {
    statusEl.textContent = status.configured
      ? `当前服务：${status.name || '自定义'} · ${status.model || '默认模型'}`
      : '尚未配置 AI 服务';
  }
}

async function saveAIProvider() {
  const config = {};
  const name = document.getElementById('ai-provider-name')?.value.trim() || '';
  const baseUrl = document.getElementById('ai-provider-url')?.value.trim() || '';
  const model = document.getElementById('ai-provider-model')?.value.trim() || '';
  const apiKey = document.getElementById('ai-provider-key')?.value.trim() || '';
  // 留空的字段不提交：空字符串表示"未修改"，避免只改模型时把已保存的 Key 清掉。
  if (name) config.name = name;
  if (baseUrl) config.baseUrl = baseUrl;
  if (model) config.model = model;
  if (apiKey) config.apiKey = apiKey;
  try {
    const result = await window.desktop.ai.saveProvider(config);
    if (result.ok) {
      aiProviderStatus = { ...aiProviderStatus, ...result.status };
      aiProviderConfigured = !!result.status.configured;
      fillProviderForm();
      document.getElementById('ai-provider-status').textContent = result.status.configured ? '✓ 配置已保存' : '配置已保存，但缺少 API Key';
      updateAIUI();
      toast('AI 服务配置已保存');
    } else {
      throw new Error(result.message || '保存失败');
    }
  } catch (error) {
    toast(friendlyError(error, '保存失败'));
  }
}

async function clearAIProvider() {
  try {
    const result = await window.desktop.ai.clearProvider();
    if (result.ok) {
      aiProviderConfigured = false;
      aiProviderStatus = { name: '', baseUrl: '', model: '', configured: false };
      fillProviderForm();
      document.getElementById('ai-provider-status').textContent = '配置已清除';
      updateAIUI();
      toast('AI 服务配置已清除');
    }
  } catch (error) {
    toast(friendlyError(error, '清除失败'));
  }
}

export function openAISettings() {
  const dialog = document.getElementById('ai-settings-dialog');
  if (!dialog) return;
  if (dialog.open) dialog.close();
  else {
    fillProviderForm();
    dialog.showModal();
  }
}

export function handleAICommand(action) {
  if (action === 'aiPanel') return toggleAIPanel();
  if (action === 'aiSettings') return openAISettings();
  const actionMap = { aiRewrite: 'rewrite', aiCondense: 'condense', aiExpand: 'expand', aiExplain: 'explain', aiLogic: 'logic' };
  const key = actionMap[action];
  if (key) {
    const selection = getSelectionText();
    if (!selection) { toast('请先选中一段文字'); return; }
    runAISelection(key, selection);
  }
}

// --- Selection toolbar events ---
export function setupSelectionToolbar() {
  document.addEventListener('selectionchange', () => {
    if (!isAIAvailable()) return;
    // 用户正在浮条输入框/按钮里操作：点进输入框会让选区塌缩，这时不能把刚弹出的输入框收走。
    if (document.activeElement && aiSelectionToolbar?.contains(document.activeElement)) return;
    if (selectionToolbarPinned && aiSelectionToolbar && !aiSelectionToolbar.hidden) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) { hideSelectionToolbar(); return; }
    const text = selection.toString().trim();
    if (!text) { hideSelectionToolbar(); return; }
    const range = selection.getRangeAt(0);
    // 选区落在浮条输入框内部时不重建浮条（否则输入到一半就被替换掉）。
    if (aiSelectionToolbar && range.commonAncestorContainer && aiSelectionToolbar.contains(range.commonAncestorContainer)) return;
    // 用户重新选了别的文字：旧候选不再对应当前选区，留着只会挡住新的浮条。
    // 只比文本、不比偏移——点卡片按钮会让选区塌缩（text 为空，上面已经 return），不会被误判。
    const current = inlineState?.items?.[inlineState.index];
    if (current && text !== current.original) dismissInline();
    const rect = range.getBoundingClientRect();
    // 记下选区矩形：行内建议卡按它定位，而点浮条按钮之后 selection 已经没了。
    lastSelectionRect = { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
    selectionToolbarPinned = false;
    showSelectionToolbar(rect.left + rect.width / 2, rect.bottom);
  });
  document.addEventListener('scroll', hideSelectionToolbar);
  document.addEventListener('mousedown', (e) => {
    if (e.target.closest('#ai-selection-toolbar')) {
      // 在浮条里按下：先把浮条钉住，等 click/输入走完；外面的点击才收起。
      selectionToolbarPinned = true;
      return;
    }
    hideSelectionToolbar();
  });
}

// --- Helpers ---
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// These are provided by app.js via global scope.
function getText() { return window.inkstoneGetText?.() || ''; }
function getFilename() { return window.inkstoneGetFilename?.() || '未命名.md'; }
function toast(message) { window.inkstoneToast?.(message); }
function friendlyError(error, fallback) {
  const message = String(error?.message || error || '');
  return message.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/i, '').replace(/^Error:\s*/i, '') || fallback;
}

// 任务侧入口挂到命名空间：供 AI 闭环代理（选区 / 行内候选升级为任务）与契约测试调用。
// 只暴露任务侧函数，不经过桥接、不写盘；真正发起仍走既有 taskStart 通道。
if (typeof window !== 'undefined') {
  if (typeof window.inkstoneAI !== 'object' || !window.inkstoneAI) window.inkstoneAI = {};
  window.inkstoneAI.escalateToTask = escalateToTask;
  window.inkstoneAI.refreshScope = loadChatScopeOptions;
  restoreAgentPanelWidth();
}
