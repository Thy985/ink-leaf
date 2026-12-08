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