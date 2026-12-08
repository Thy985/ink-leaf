// AI 交互层：选区工具栏、AI 面板、Provider 设置
// 渲染层组件，通过 desktop.ai 调用主进程 AI 能力层。

import { getAgentPanel, setAgentPanel, toggleAgentPanel, rememberedAgentPanel, setViewMode, readSession, writeSession, setAgentCollapsed } from './agent-panel-state.js';
import { addProposal, setProposalStatus, getProposals, clearProposals, moveProposals, subscribe, planEdits, blockRanges, blocksIn, isValidApplyMode, DEFAULT_APPLY_MODE } from './proposals.js';
import { createInlineSuggestion, INLINE_MAX_CANDIDATES, INLINE_BATCH_SIZE } from './inline-suggestion.js';
import { folderOptions, describeScope, parseMentions } from './ai-scope.js';
import { createDraft } from './drafts.js';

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

// 权限模式（17A：成果形态是权限模式而非禁令）。manual 是默认；auto 默认关闭，只能由用户在
// 面板里显式开启。持久化走 localStorage——不写 session.json、不新增桥接通道。
// auto 只是把「确认触发者」从点击换成事件，写入仍走 planEdits → inkstoneReplaceRanges，
// 多条合成一次替换、一个撤销项，因此天然可撤销；写盘仍只经保存入口。
const APPLY_MODE_KEY = 'inkstone.applyMode';
function readApplyMode() {
  try { return localStorage.getItem(APPLY_MODE_KEY) === 'auto' ? 'auto' : DEFAULT_APPLY_MODE; }
  catch { return DEFAULT_APPLY_MODE; }
}
let applyMode = readApplyMode();
function persistApplyMode(mode) {
  try {
    if (mode === 'auto') localStorage.setItem(APPLY_MODE_KEY, 'auto');
    else localStorage.removeItem(APPLY_MODE_KEY);
  } catch { /* 隐私模式禁用存储：回落 manual，不记忆 */ }
}
function setApplyMode(mode) {
  if (!isValidApplyMode(mode)) throw new Error(`未知权限模式：${mode}`);
  applyMode = mode;
  persistApplyMode(mode);
  renderApplyModeControl();
}

// 行内建议（阶段 L2）。候选只在内存里：spec 要求「候选数组不落库，只有采纳的那一条成为提案」。
// 代价是 L2 期间正文没有 data-proposal 标记（那是仓库快照画的）——这是有意的，
// 为了高亮先把候选塞进仓库，那条约束第一步就破了。
let inlineState = null; // { actionKey, label, offsets, readonly, items: [{original, suggested}], index, anchor }
let inlineCard = null;
// 选区矩形必须在发起时记下：点浮条按钮会移动焦点，事后再取 window.getSelection() 已经是空的。
let lastSelectionRect = null;

const AI_ACTION_LABELS = {
  rewrite: '改写',
  condense: '精简',
  expand: '扩写',
  explain: '解释',
  logic: '检查逻辑',
};

const AI_HISTORY_LIMIT = 20;
const AI_BUSY_BUTTONS = ['ai-send', 'ai-review-send', 'ai-analyze-btn', 'ai-summarize-btn', 'ai-gen-send', 'ai-org-send'];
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
  container.scrollTop = container.scrollHeight;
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
    createSelectionToolbar();
    createProviderSettingsDialog();
    updateAIUI();
    if (typeof window.desktop?.ai?.workspace === 'function') loadChatScopeOptions();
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
  panel.innerHTML = `
    <div class="ai-panel-header">
      <span class="ai-panel-title">AI 助手</span>
      <button type="button" class="agent-return-doc" hidden>返回文档</button>
      <button type="button" class="agent-collapse" aria-label="收起面板为窄条" title="收起为窄条">›</button>
      <button type="button" class="agent-expand" hidden aria-label="展开面板" title="展开面板">‹</button>
      <span class="agent-status-dot" data-state="none" role="status" aria-label="当前无任务"></span>
      <button type="button" class="ai-panel-close" aria-label="关闭 AI 面板">×</button>
    </div>
    <div class="ai-panel-tabs">
      <button type="button" class="ai-tab active" data-tab="chat">问答</button>
      <button type="button" class="ai-tab" data-tab="generate">生成</button>
      <button type="button" class="ai-tab" data-tab="organize">整理</button>
      <button type="button" class="ai-tab" data-tab="review">修改审阅</button>
      <button type="button" class="ai-tab" data-tab="task">任务</button>
      <button type="button" class="ai-tab" data-tab="analysis">分析</button>
    </div>
    <div class="ai-apply-mode" role="group" aria-label="AI 修改权限模式">
      <span class="ai-apply-mode-label" id="ai-apply-mode-label"></span>
      <button type="button" id="ai-apply-mode-toggle" aria-pressed="false"></button>
    </div>
    <div class="ai-panel-body">
      <div class="ai-tab-page active" data-page="chat">
        <div class="ai-messages" id="ai-messages"></div>
        <div class="ai-input-row ai-mention-host">
          <div class="ai-mention-wrap">
            <div class="ai-mention-chips" aria-label="已引用条目"></div>
            <input type="text" id="ai-question" placeholder="就当前文档提问…（键入 @ 引用已导入文档或文件夹）" aria-label="AI 问题" aria-expanded="false">
          </div>
          <button type="button" id="ai-send" aria-label="发送问题">发送</button>
        </div>
        <div class="ai-context-notice" id="ai-context-notice">上下文：当前文档</div>
        <div class="ai-chat-scope" id="ai-chat-scope" role="group" aria-label="问答范围"></div>
      </div>
      <div class="ai-tab-page" data-page="generate">
        <div class="ai-messages" id="ai-gen-messages"></div>
        <div class="ai-input-row">
          <input type="text" id="ai-gen-prompt" placeholder="想写什么？如「基于这些笔记整理一份读书笔记」…" aria-label="生成要求">
          <button type="button" id="ai-gen-send" aria-label="生成草稿">生成</button>
        </div>
        <div class="ai-context-notice" id="ai-gen-notice"></div>
        <div class="ai-chat-scope" id="ai-gen-scope" role="group" aria-label="生成范围"></div>
        <div class="ai-draft" id="ai-gen-draft" hidden></div>
      </div>
      <div class="ai-tab-page" data-page="organize">
        <div class="ai-messages" id="ai-org-messages"></div>
        <div class="ai-task-scope" role="group" aria-label="整理方式">
          <label><input type="radio" name="ai-org-mode" value="structure" checked> 结构化整理</label>
          <label><input type="radio" name="ai-org-mode" value="card"> 知识卡片</label>
          <label><input type="radio" name="ai-org-mode" value="outline"> 章节补全（修改提案）</label>
        </div>
        <div class="ai-input-row">
          <button type="button" id="ai-org-send" aria-label="开始整理">整理</button>
        </div>
        <div class="ai-context-notice" id="ai-org-notice"></div>
        <div class="ai-chat-scope" id="ai-org-scope" role="group" aria-label="整理范围"></div>
        <div class="ai-draft" id="ai-org-draft" hidden></div>
      </div>
      <div class="ai-tab-page" data-page="review">
        <div class="ai-messages" id="ai-review-messages"></div>
        <div class="ai-input-row ai-mention-host">
          <div class="ai-mention-wrap">
            <div class="ai-mention-chips" aria-label="已引用条目"></div>
            <input type="text" id="ai-instruction" placeholder="描述你希望如何修改文档…（键入 @ 引用已导入文档或文件夹）" aria-label="修改要求" aria-expanded="false">
          </div>
          <button type="button" id="ai-review-send" aria-label="发送修改要求">审阅</button>
        </div>
        <div class="ai-context-notice" id="ai-review-notice">AI 将提出修改建议，不会直接修改文档</div>
      </div>
      <div class="ai-tab-page" data-page="task">
        <div class="ai-messages" id="ai-task-messages"></div>
        <div class="ai-input-row">
          <input type="text" id="ai-task-goal" placeholder="描述要让 Agent 做的事，如「找出文档里的逻辑漏洞并给出修改建议」…" aria-label="任务目标">
          <button type="button" id="ai-task-start" aria-label="开始任务">开始</button>
        </div>
        <div class="ai-task-scope" role="group" aria-label="任务范围">
          <label><input type="checkbox" id="ai-task-scope-doc" checked> 当前文档</label>
          <label><input type="checkbox" id="ai-task-scope-folders"> 已导入文件夹</label>
        </div>
        <div class="ai-context-notice">Agent 只读取所选范围、只提出修改建议，不会直接改文档；进行中可随时中断。勾选「当前文档」时，文档正文（超长只发送开头）与文件名会发送到已配置的 AI 服务；勾选「已导入文件夹」时按需检索文件夹里的 Markdown 片段</div>
        <div class="ai-task-history" id="ai-task-history-wrap" hidden>
          <div class="ai-task-history-head">
            <span class="ai-task-history-label">历史任务</span>
            <input type="search" id="ai-task-search" placeholder="搜索历史…" aria-label="搜索任务历史">
          </div>
          <ul class="ai-task-history-list" id="ai-task-history"></ul>
        </div>
      </div>
      <div class="ai-tab-page" data-page="analysis">
        <div class="ai-analysis-stale" id="ai-analysis-stale" hidden>
          <span>文档已修改，以下结果可能已过期</span>
          <button type="button" id="ai-analysis-refresh">重新分析</button>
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
    <div class="ai-confirm-bar" id="ai-confirm-bar" hidden>
      <span id="ai-confirm-count" aria-live="polite">已选 0/0</span>
      <button type="button" id="ai-apply-selected" disabled>应用所选</button>
    </div>`;
  // 卡片、确认条与正文标记都由仓库快照渲染；面板建好后订阅一次即可。
  document.body.appendChild(panel);
  mountAgentSwitch(panel.querySelector('.ai-panel-header'));
  panel.querySelector('#ai-apply-selected').onclick = () => applySelectedProposals();
  subscribe(() => { renderProposalCards(); updateConfirmBar(); });

  panel.querySelector('.ai-panel-close').onclick = () => toggleAIPanel(false);
  // 抽屉态下全屏覆盖：显式「返回文档」入口，与 × 同一个关闭路径，不新增开关通道。
  panel.querySelector('.agent-return-doc').onclick = () => { setAgentPanel('hidden'); syncPanelVisibility(true); };
  // 方案 ③：悬浮态收成窄条 / 从窄条展开；折叠状态只在渲染层（agent-panel-state.js）。
  panel.querySelector('.agent-collapse').onclick = () => setAgentCollapsed(true);
  panel.querySelector('.agent-expand').onclick = () => setAgentCollapsed(false);
  panel.querySelector('[data-tab="chat"]').onclick = () => switchAITab('chat');
  panel.querySelector('[data-tab="generate"]').onclick = () => switchAITab('generate');
  panel.querySelector('[data-tab="organize"]').onclick = () => switchAITab('organize');
  panel.querySelector('[data-tab="review"]').onclick = () => switchAITab('review');
  panel.querySelector('[data-tab="task"]').onclick = () => switchAITab('task');
  panel.querySelector('#ai-task-start').onclick = () => (aiTask ? cancelAITask() : startAITask());
  panel.querySelector('#ai-task-goal').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !aiTask) startAITask(); });
  // 事件流只在桌面端存在；Web/Android 的面板是空态壳，不订阅。
  // 订阅在应用生命周期内只做一次、面板不重建，所以不留存取消订阅函数；若将来面板可销毁，这里要补。
  if (typeof window.desktop?.ai?.onTaskEvent === 'function') {
    // 面板与控制台共用一个事件源、各自渲染：同一事件不新增监听，也不各写一份校验。
    window.desktop.ai.onTaskEvent((event) => { handleAITaskEvent(event); handleConsoleTaskEvent(event); });
  }
  // 任务历史（条目 22）：只在桌面端存在；Web / Android 的面板是空态壳，没有 taskList。
  if (typeof window.desktop?.ai?.taskList === 'function') {
    panel.querySelector('#ai-task-search')?.addEventListener('input', () => renderTaskHistory());
    panel.querySelector('#ai-task-history')?.addEventListener('click', onTaskHistoryClick);
    if (typeof window.desktop.ai.onTaskChanged === 'function') window.desktop.ai.onTaskChanged(() => refreshTaskHistory());
    refreshTaskHistory();
  }
  panel.querySelector('[data-tab="analysis"]').onclick = () => switchAITab('analysis');
  // picker 监听先挂载：浮层打开时 Enter/Tab 由它消费并 stopImmediatePropagation，
  // 不会再落到下面的发送监听上把刚落的 chip 清掉。
  attachMentionPicker(panel.querySelector('#ai-question'));
  attachMentionPicker(panel.querySelector('#ai-instruction'));
  panel.querySelector('#ai-send').onclick = () => sendAIQuestion();
  panel.querySelector('#ai-question').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendAIQuestion(); });
  panel.querySelector('#ai-review-send').onclick = () => sendAIReview();
  panel.querySelector('#ai-instruction').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendAIReview(); });
  // 窄条开合时把圆点状态重绘一次：状态本身只跟任务事件流，这里只对齐可见性。
  document.addEventListener('inkleaf:agent-collapsed', () => syncRailDot());
  panel.querySelector('#ai-analyze-btn').onclick = () => analyzeDocument();
  panel.querySelector('#ai-summarize-btn').onclick = () => summarizeDocument();
  panel.querySelector('#ai-gen-send').onclick = () => sendAIGenerate();
  panel.querySelector('#ai-gen-prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendAIGenerate(); });
  panel.querySelector('#ai-org-send').onclick = () => sendAIOrganize();
  panel.querySelector('#ai-apply-mode-toggle').onclick = () => {
    setApplyMode(applyMode === 'auto' ? 'manual' : 'auto');
  };
  renderApplyModeControl();
  panel.querySelector('#ai-analysis-refresh').onclick = () => {
    if (aiAnalysisMode === 'summary') summarizeDocument();
    else analyzeDocument();
  };
  // 启动时 restoreAgentPanel 已先于面板建好，这里对齐一次可见性；不抢编辑器焦点。
  syncPanelVisibility();
}

// 三态控件只在这里定义一次，挂在面板头部（工具栏那份已随「⋯」收口移除；面板关着时
// 用「⋯ → AI 面板」重新打开）。
// 文案以实际形态为准：抽屉态下右 / 左都是全屏抽屉，按钮文字由 app.js 的 dock 同步改成「抽屉」，
// 不再挂着「并排」；left 位按设计稿（two-modes spec §10.6）标「靠左」，不写有误导的「仅 Agent」。
const AGENT_SWITCH_HTML = `<div class="agent-switch" role="group" aria-label="Agent 面板位置">
  <button type="button" data-agent-value="hidden" title="仅显示文档，收起 Agent 面板" aria-pressed="true">仅文档</button>
  <button type="button" data-agent-value="right" title="Agent 面板在右侧与文档并排；窗口较窄时自动退为浮层或抽屉" aria-pressed="false">并排</button>
  <button type="button" data-agent-value="left" title="Agent 面板在左侧，文档在右" aria-pressed="false">靠左</button>
</div>`;
export function mountAgentSwitch(container) {
  container.insertAdjacentHTML('afterbegin', AGENT_SWITCH_HTML);
  // 面板可能晚于 restoreAgentPanel 建好，挂载时就按当前位置对齐，不等下一次切换。
  for (const button of container.querySelectorAll('.agent-switch [data-agent-value]')) {
    button.setAttribute('aria-pressed', String(button.dataset.agentValue === getAgentPanel()));
  }
}

// 面板可见性只在这里与 body[data-agent] 对齐；其他地方不再直接写 panel.hidden。
export function syncPanelVisibility(focusInput = false) {
  const panel = document.getElementById('ai-panel');
  if (!panel) return;
  const hidden = getAgentPanel() === 'hidden';
  panel.hidden = hidden;
  const input = panel.querySelector('#ai-question');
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
      <button type="button" class="ai-panel-close" aria-label="关闭 AI 面板">×</button>
    </div>
    <p class="ai-unavailable-text">AI 助手仅在 Windows 桌面版可用。当前为网页预览，不提供问答与修改建议；打开桌面版后可就当前文档问答、逐条审阅修改建议。文档内容只在发送时经你配置的服务处理。</p>`;
  panel.querySelector('.ai-panel-close').onclick = () => toggleAIPanel(false);
  panel.querySelector('.agent-return-doc').onclick = () => { setAgentPanel('hidden'); syncPanelVisibility(true); };
  mountAgentSwitch(panel.querySelector('.ai-panel-header'));
  document.body.appendChild(panel);
  syncPanelVisibility();
}

function createSelectionToolbar() {
  const toolbar = document.createElement('div');
  toolbar.id = 'ai-selection-toolbar';
  toolbar.className = 'ai-selection-toolbar';
  toolbar.hidden = true;
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'AI 选区操作');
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

// 只刷新上下文提示文字，不碰其他 UI。
// 单独拆出来是因为文档内容变化时需要实时更新（见 markAIDocumentChanged）。
function documentScopeText(kind) {
  const length = getText().length;
  if (length <= aiContextLimits.document) return `当前文档（整篇发送，${length} 字）`;
  // 问答长文档走工具按需检索；审阅 / 摘要长文档是截断开头发送——两条路径措辞必须各自如实。
  return kind === 'review'
    ? `当前文档较长（${length} 字），仅发送开头 ${aiContextLimits.document} 字`
    : `当前文档较长（${length} 字），将按需检索相关段落再发送`;
}

function refreshContextNotice() {
  const notice = document.querySelector('#ai-context-notice');
  if (notice && aiProviderConfigured) {
    notice.textContent = `上下文：${documentScopeText('chat')}`;
    notice.classList.remove('ai-notice-warning');
  }
  // 审阅路径同样要在发送前如实告知范围：不能只在问答页留一行静态说明。
  const reviewNotice = document.getElementById('ai-review-notice');
  if (reviewNotice) {
    reviewNotice.textContent = aiProviderConfigured
      ? `上下文：${documentScopeText('review')}；AI 只提出修改建议，不会直接修改文档`
      : 'AI 将提出修改建议，不会直接修改文档';
  }
}

function renderApplyModeControl() {
  const label = document.getElementById('ai-apply-mode-label');
  const toggle = document.getElementById('ai-apply-mode-toggle');
  if (!label || !toggle) return;
  if (applyMode === 'auto') {
    label.textContent = '权限模式：自动应用（提案生成后即写入文档，仍可一次撤销回退）';
    toggle.textContent = '关闭自动应用，回到逐条确认';
    toggle.setAttribute('aria-pressed', 'true');
  } else {
    label.textContent = '权限模式：逐条确认（提案需你逐条采纳后才进入文档）';
    toggle.textContent = '开启自动应用';
    toggle.setAttribute('aria-pressed', 'false');
  }
}

// 功能 7 / 阶段 0：问答范围选择。选项只来自已导入文件夹白名单（ai.workspace()），
// 渲染层不发任意路径；实际读哪些文档、读多少字由主进程复核与截断。
let aiWorkspace = null;

function selectedChatScope() {
  return selectedScope('ai-chat-scope-doc', 'ai-chat-scope-folder');
}

// 通用范围读取：当前文档开关 + 勾选的已导入文件夹标识。三个页面（问答 / 生成 / 整理）
// 共用同一形状，选项只来自 aiWorkspace 白名单，渲染层不发任意路径。
function selectedScope(docId, folderClass) {
  const current = document.getElementById(docId)?.checked !== false;
  const folders = Array.from(document.querySelectorAll(`.${folderClass}:checked`)).map((el) => el.value);
  return { document: current, folders };
}

function refreshChatScopeNotice() {
  const notice = document.getElementById('ai-context-notice');
  if (!notice) return;
  notice.textContent = describeScope(selectedChatScope(), aiWorkspace, aiContextLimits);
}

// 把已导入文件夹选项渲染进指定范围组；notice 文案随勾选实时刷新。
function renderScopeOptions(wrap, { docId, folderClass, noticeId, getScope }) {
  wrap.replaceChildren();
  const docLabel = document.createElement('label');
  docLabel.innerHTML = `<input type="checkbox" id="${docId}" checked> 当前文档`;
  wrap.append(docLabel);
  for (const option of folderOptions(aiWorkspace)) {
    const label = document.createElement('label');
    label.innerHTML = `<input type="checkbox" class="${folderClass}" value="${escapeAttr(option.root)}"> ${escapeHtml(option.name)}`;
    wrap.append(label);
  }
  const refresh = () => {
    const notice = document.getElementById(noticeId);
    if (notice) notice.textContent = describeScope(getScope(), aiWorkspace, aiContextLimits);
  };
  wrap.addEventListener('change', refresh);
  refresh();
}

async function loadChatScopeOptions() {
  const wrap = document.getElementById('ai-chat-scope');
  if (!wrap) return;
  try {
    const result = await window.desktop?.ai?.workspace?.();
    aiWorkspace = result?.workspace || null;
  } catch { aiWorkspace = null; }
  renderScopeOptions(wrap, { docId: 'ai-chat-scope-doc', folderClass: 'ai-chat-scope-folder', noticeId: 'ai-context-notice', getScope: selectedChatScope });
  // 生成 / 整理页共用同一份白名单选项，不必再请求一次工作区索引。
  const genWrap = document.getElementById('ai-gen-scope');
  if (genWrap) renderScopeOptions(genWrap, { docId: 'ai-gen-scope-doc', folderClass: 'ai-gen-scope-folder', noticeId: 'ai-gen-notice', getScope: () => selectedScope('ai-gen-scope-doc', 'ai-gen-scope-folder') });
  const orgWrap = document.getElementById('ai-org-scope');
  if (orgWrap) renderScopeOptions(orgWrap, { docId: 'ai-org-scope-doc', folderClass: 'ai-org-scope-folder', noticeId: 'ai-org-notice', getScope: () => selectedScope('ai-org-scope-doc', 'ai-org-scope-folder') });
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