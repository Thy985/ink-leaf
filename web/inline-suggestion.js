// 行内建议卡（双形态 spec 阶段 L2）：选区改写与只读回答的原地预览层。
//
// 只管视图：DOM、定位、键盘、关闭。动作全部由 ai.js 注入回调——
// 定位算法要能被单独走查（三种落位、夹取、缩放重算），掺进 ai.js 就只能靠整体点一遍。
//
// 不改变 data-mode / data-agent / data-dock：L2 是瞬时浮层，不是第三种布局状态。
import { iconSvg } from './icons.js';

// 候选上限：最多留三条可回看（含一次批量生成的候选与之后「换一版」追加的历史）。
export const INLINE_MAX_CANDIDATES = 3;
// 一次生成动作并发请求的候选数。N 次请求就是 N 次远程调用：发起前必须把发送范围与
// 请求次数如实写进卡片告知用户（红线：本地优先 + 发送前告知范围）。只读动作不批量。
export const INLINE_BATCH_SIZE = 3;

const CARD_WIDTH = 300;
const GAP = 10; // 卡片与锚点之间
const EDGE = 12; // 卡片与容器边缘之间
const NARROW = 640; // 与 styles.css 的移动端断点一致

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

export function createInlineSuggestion({ scroller, onPrev, onNext, onAccept, onIgnore, onRegenerate, onOpenPanel, onEscalate }) {
  let el = null;
  let anchorRect = null;
  let rendered = null; // 最近一次渲染的 view，用于滚动/resize 时只挪位置不重绘
  let frame = 0;
  let listening = false;

  const isOpen = () => Boolean(el && el.isConnected && !el.hidden);

  function build() {
    const node = document.createElement('div');
    node.className = 'inline-suggestion';
    node.setAttribute('role', 'group');
    node.setAttribute('aria-live', 'polite');
    node.setAttribute('aria-label', 'AI 建议');
    // 不抢焦点：卡片出现时用户可能还在打字，抢焦点会打断输入法。
    node.addEventListener('keydown', (event) => {
      if (event.key === 'Tab') return;
      event.stopPropagation();
    });
    node.addEventListener('pointerdown', (event) => event.stopPropagation());
    document.body.appendChild(node);
    return node;
  }

  function render(view) {
    const readonly = Boolean(view.readonly);
    const total = view.total || 1;
    // D7：切换与关闭用统一图标 + data-tip / aria-label 同源提示（不写原生 title）；
    // 操作按钮是表单/破坏性动作（采纳 / 忽略 / 关闭），保留文字。
    const switcher = !readonly && total > 1
      ? `<span class="is-switch">
          <button type="button" class="is-prev" data-icon="chevron-left" data-inline="prev" aria-label="上一版" data-tip="上一版"${view.index <= 1 ? ' disabled' : ''}>${iconSvg('chevron-left')}</button>
          <span class="is-count" aria-label="第 ${view.index} 条，共 ${total} 条">${view.index}/${total}</span>
          <button type="button" class="is-next" data-icon="chevron-right" data-inline="next" aria-label="下一版" data-tip="下一版"${view.index >= total ? ' disabled' : ''}>${iconSvg('chevron-right')}</button>
        </span>`
      : '';
    const body = readonly
      ? `<div class="is-suggested">${escapeHtml(view.suggested)}</div>`
      : `<div class="is-original">${escapeHtml(view.original)}</div>
         <div class="is-suggested">${escapeHtml(view.suggested)}</div>`;
    const actions = readonly
      ? `<button type="button" data-inline="regenerate">重新生成</button>
         <button type="button" data-inline="ignore">关闭</button>`
      : `<button type="button" class="is-accept" data-inline="accept">采纳</button>
         <button type="button" data-inline="ignore">忽略</button>
         <button type="button" data-inline="regenerate">换一版</button>`;
    const notice = view.notice ? `<div class="is-notice">${escapeHtml(view.notice)}</div>` : '';
    el.className = `inline-suggestion${readonly ? ' is-readonly' : ''}`;
    el.innerHTML = `
      <div class="is-head">
        <span class="is-action">${escapeHtml(view.actionLabel || '建议')}</span>
        ${switcher}
        <button type="button" class="is-close" data-icon="close" data-inline="dismiss" aria-label="关闭建议" data-tip="关闭建议">${iconSvg('close')}</button>
      </div>
      ${notice}
      ${body}
      <div class="is-actions">
        ${actions}
        <button type="button" class="is-escalate" data-inline="escalate">交给 Agent</button>
        <button type="button" class="is-panel" data-inline="panel">在面板中查看</button>
      </div>`;
    el.querySelectorAll('[data-inline]').forEach((button) => {
      button.onclick = (event) => {
        event.preventDefault();
        const action = button.dataset.inline;
        if (action === 'prev') onPrev?.();
        else if (action === 'next') onNext?.();
        else if (action === 'accept') onAccept?.();
        else if (action === 'ignore' || action === 'dismiss') onIgnore?.();
        else if (action === 'regenerate') onRegenerate?.();
        else if (action === 'panel') onOpenPanel?.();
        else if (action === 'escalate') onEscalate?.();
      };
    });
  }

  // 三种落位，优先级即写在 spec 里的顺序：右侧页边距 → 选区下方 → 选区上方。
  // 不做「正上方」首选：那是 Grammarly 被投诉最多的位置，遮住的正是刚写完的那一行。
  function place() {
    if (!el || !anchorRect) return;
    const box = scroller?.getBoundingClientRect?.() || { top: 0, right: innerWidth, bottom: innerHeight, left: 0 };
    const width = el.offsetWidth || CARD_WIDTH;
    const height = el.offsetHeight || 120;
    const minLeft = Math.max(EDGE, box.left + EDGE);
    const maxLeft = Math.max(minLeft, box.right - width - EDGE);
    const minTop = Math.max(EDGE, box.top + EDGE);
    const maxTop = Math.max(minTop, box.bottom - height - EDGE);

    if (innerWidth <= NARROW) {
      // 窄屏没有侧边空间：落为选区下方通栏，宽度交给 CSS。
      el.dataset.place = 'below';
      el.style.left = `${EDGE}px`;
      el.style.width = `${Math.max(200, innerWidth - EDGE * 2)}px`;
      el.style.top = `${clamp(anchorRect.bottom + GAP, minTop, maxTop)}px`;
      return;
    }
    el.style.width = '';
    const rightSide = anchorRect.right + GAP;
    if (rightSide + width <= box.right - EDGE) {
      el.dataset.place = 'right';
      el.style.left = `${rightSide}px`;
      el.style.top = `${clamp(anchorRect.top, minTop, maxTop)}px`;
      return;
    }
    const below = anchorRect.bottom + GAP;
    if (below + height <= box.bottom - EDGE) {
      el.dataset.place = 'below';
      el.style.left = `${clamp(anchorRect.left, minLeft, maxLeft)}px`;
      el.style.top = `${below}px`;
      return;
    }
    el.dataset.place = 'above';
    el.style.left = `${clamp(anchorRect.left, minLeft, maxLeft)}px`;
    el.style.top = `${Math.max(minTop, anchorRect.top - height - GAP)}px`;
  }

  function schedulePlace() {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; place(); });
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape' || !isOpen()) return;
    // capture 阶段抢在 app.js 的 document keydown 之前：Esc 只关卡片，
    // 不再顺带关面板或退沉浸态（spec：Esc 依次关闭 L2 → 面板 → 沉浸态）。
    event.stopPropagation();
    event.preventDefault();
    hide();
  }

  function onPointerDown(event) {
    if (!isOpen() || el.contains(event.target)) return;
    hide();
  }

  function listen(on) {
    if (on === listening) return;
    listening = on;
    // capture：外部点击要在正文接管选区之前判断，否则选区一变卡片就没了参照。
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', schedulePlace);
    scroller?.addEventListener('scroll', schedulePlace, { passive: true });
  }

  function show(anchor, view) {
    if (!el) el = build();
    anchorRect = anchor;
    rendered = view;
    el.hidden = false;
    render(view);
    place();
    listen(true);
  }

  function update(view) {
    if (!isOpen()) return;
    rendered = view;
    render(view);
    place();
  }

  function hide() {
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    if (el) { el.hidden = true; el.innerHTML = ''; }
    anchorRect = null;
    rendered = null;
    listen(false);
  }

  return {
    show,
    update,
    hide,
    isOpen,
    reposition: schedulePlace,
    get view() { return rendered; },
  };
}
