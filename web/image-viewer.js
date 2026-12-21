// 共享图片查看器内核：文档内灯箱与桌面独立查看器窗口共用这一份实现（单一事实来源）。
// 只负责呈现与交互——缩放、平移、旋转、翻转、上一张 / 下一张、关闭与焦点收束；
// 图片从哪里来由宿主通过 source 注入，内核不碰桥接、不写盘、不联网。

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.2;
const WHEEL_STEP = 1.1;
const FIT_PADDING = 24;

// 工具栏顺序即阅读顺序：翻页 → 缩放 → 旋转翻转 → 关闭。
const TOOLBAR = [
  { action: 'prev', label: '‹', title: '上一张（←）', aria: '上一张' },
  { action: 'next', label: '›', title: '下一张（→）', aria: '下一张' },
  { action: 'zoom-out', label: '−', title: '缩小（-）', aria: '缩小' },
  { action: 'zoom-in', label: '+', title: '放大（+）', aria: '放大' },
  { action: 'fit', label: '适应窗口', title: '适应窗口（F）', aria: '适应窗口' },
  { action: 'actual', label: '1:1', title: '实际大小（0）', aria: '实际大小' },
  { action: 'rotate-left', label: '↺', title: '向左旋转（Shift + R）', aria: '向左旋转' },
  { action: 'rotate-right', label: '↻', title: '向右旋转（R）', aria: '向右旋转' },
  { action: 'flip-h', label: '⇋', title: '水平翻转（H）', aria: '水平翻转' },
  { action: 'flip-v', label: '⇵', title: '垂直翻转（V）', aria: '垂直翻转' },
];

const clamp = (value) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));

// source 契约：
//   count(): number                                   当前集合里的图片数
//   describe(index): { label, alt }                    展示名与替代文本
//   url(index): string | Promise<string>               该序号图片的可用 URL（data / blob / https）
//   release?(url): void                                宿主回收自己造出来的 URL（blob）
//   note?(): string                                   加载成功后常驻显示的提示（如列表被截断）
//   actions?: [{ id, label, title?, aria?, needsTransform? }]  宿主追加的只读内核之外的动作按钮
//   onAction?(id, state): void                        宿主动作回调（如桌面灯箱「另存为…」）；内核不碰桥接、不写盘
//   onIndex?(index): void                              换图后通知宿主（窗口标题等）
//   onClose?(): void                                   关闭后通知宿主
export function createImageViewer(host, source) {
  const overlay = document.createElement('div');
  overlay.className = 'ink-image-viewer';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '图片查看器');

  const bar = document.createElement('div');
  bar.className = 'iv-bar';
  const group = (actions) => {
    const node = document.createElement('span');
    node.className = 'iv-group';
    node.setAttribute('role', 'group');
    for (const spec of TOOLBAR.filter((item) => actions.includes(item.action))) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'iv-btn';
      button.dataset.action = spec.action;
      button.textContent = spec.label;
      button.title = spec.title;
      button.setAttribute('aria-label', spec.aria);
      button.addEventListener('click', () => run(spec.action));
      node.append(button);
    }
    return node;
  };
  const paging = group(['prev', 'next']);
  const zoom = group(['zoom-out', 'zoom-in', 'fit', 'actual']);
  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'iv-zoom-label';
  zoomLabel.textContent = '100%';
  zoom.insertBefore(zoomLabel, zoom.querySelector('[data-action="zoom-in"]'));
  const transform = group(['rotate-left', 'rotate-right', 'flip-h', 'flip-v']);

  // 宿主动作组（可选）：内核只建按钮、按旋转 / 翻转状态启用或禁用并回调，不解释动作语义。
  const hostActions = (Array.isArray(source.actions) ? source.actions : [])
    .filter((spec) => spec && typeof spec.id === 'string' && typeof spec.label === 'string' && spec.label);
  const hostGroup = hostActions.length ? document.createElement('span') : null;
  const hostButtons = new Map();
  if (hostGroup) {
    hostGroup.className = 'iv-group iv-host-actions';
    hostGroup.setAttribute('role', 'group');
    for (const spec of hostActions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'iv-btn iv-host-action';
      button.dataset.action = spec.id;
      button.textContent = spec.label;
      if (spec.title) button.title = spec.title;
      button.setAttribute('aria-label', spec.aria || spec.label);
      button.addEventListener('click', () => runHostAction(spec.id));
      hostGroup.append(button);
      hostButtons.set(spec.id, button);
    }
  }

  const info = document.createElement('span');
  info.className = 'iv-info';
  const name = document.createElement('span');
  name.className = 'iv-name';
  const counter = document.createElement('span');
  counter.className = 'iv-counter';
  const status = document.createElement('span');
  status.className = 'iv-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  info.append(name, counter, status);

  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'iv-btn iv-close';
  closeButton.dataset.action = 'close';
  closeButton.textContent = '×';
  closeButton.title = '关闭（Esc）';
  closeButton.setAttribute('aria-label', '关闭');
  closeButton.addEventListener('click', () => close());

  bar.append(paging, zoom, transform, ...(hostGroup ? [hostGroup] : []), info, closeButton);

  const stage = document.createElement('div');
  stage.className = 'iv-stage';
  const img = document.createElement('img');
  img.alt = '';
  img.draggable = false;
  stage.append(img);
  overlay.append(bar, stage);
  host.append(overlay);

  const state = {
    open: false, index: 0, count: 0, loading: false, error: '', label: '',
    scale: 1, rotation: 0, flipX: false, flipY: false, tx: 0, ty: 0,
    natural: { w: 0, h: 0 }, mode: 'fit', currentUrl: null, token: 0,
  };
  let previousFocus = null;
  let drag = null;

  const button = (action) => overlay.querySelector(`[data-action="${action}"]`);

  function apply() {
    const { w, h } = state.natural;
    if (!w || !h) return;
    // 尺寸走布局（width / height），变换只管平移、旋转与翻转：缩放后图片仍由舞台居中，
    // 锚点缩放的数学才成立（中心点不随缩放漂移）。
    img.style.width = `${Math.max(1, Math.round(w * state.scale))}px`;
    img.style.height = `${Math.max(1, Math.round(h * state.scale))}px`;
    img.style.transform = `translate(${state.tx}px, ${state.ty}px) rotate(${state.rotation}deg) scale(${state.flipX ? -1 : 1}, ${state.flipY ? -1 : 1})`;
    zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;
  }

  function fit() {
    const { w, h } = state.natural;
    if (!w || !h) return;
    const rotated = state.rotation % 180 !== 0;
    const boxW = rotated ? h : w;
    const boxH = rotated ? w : h;
    const availableW = Math.max(1, stage.clientWidth - FIT_PADDING * 2);
    const availableH = Math.max(1, stage.clientHeight - FIT_PADDING * 2);
    // 不放大到超过原始像素：超过 100% 只是把位图拉糊，「实际大小」另有按钮。
    state.scale = clamp(Math.min(availableW / boxW, availableH / boxH, 1));
    state.tx = 0;
    state.ty = 0;
    state.mode = 'fit';
    apply();
  }

  function actual() {
    state.scale = 1;
    state.tx = 0;
    state.ty = 0;
    state.mode = 'free';
    apply();
  }

  // 以锚点（相对舞台中心，默认即中心）为不动点缩放：T' = P − k·(P − T)，k = 新旧比例。
  // 这个写法与旋转角无关，旋转后的图也能保持指针下的像素不动。
  function setScale(next, anchor) {
    const target = clamp(next);
    if (target === state.scale) return;
    const ratio = target / state.scale;
    const px = anchor ? anchor.x : 0;
    const py = anchor ? anchor.y : 0;
    state.tx = px - ratio * (px - state.tx);
    state.ty = py - ratio * (py - state.ty);
    state.scale = target;
    state.mode = 'free';
    apply();
  }

  function clampPan() {
    const { w, h } = state.natural;
    if (!w || !h) return;
    const rotated = state.rotation % 180 !== 0;
    const limitX = Math.max(((rotated ? h : w) * state.scale) / 2, stage.clientWidth / 2);
    const limitY = Math.max(((rotated ? w : h) * state.scale) / 2, stage.clientHeight / 2);
    state.tx = Math.min(limitX, Math.max(-limitX, state.tx));
    state.ty = Math.min(limitY, Math.max(-limitY, state.ty));
  }

  function rotate(degrees) {
    state.rotation = (((state.rotation + degrees) % 360) + 360) % 360;
    if (state.mode === 'fit') fit(); else { clampPan(); apply(); }
    updateButtons();
  }

  function flip(horizontal) {
    if (horizontal) state.flipX = !state.flipX; else state.flipY = !state.flipY;
    apply();
    updateButtons();
  }

  function updateButtons() {
    const single = state.count <= 1;
    button('prev').disabled = single || state.index <= 0;
    button('next').disabled = single || state.index >= state.count - 1;
    for (const spec of hostActions) {
      const node = hostButtons.get(spec.id);
      if (!node) continue;
      const transformed = state.rotation !== 0 || state.flipX || state.flipY;
      node.disabled = state.loading || !state.natural.w || (Boolean(spec.needsTransform) && !transformed);
    }
  }

  function snapshot() {
    return {
      open: state.open, index: state.index, count: state.count, loading: state.loading,
      error: state.error, label: state.label, scale: state.scale, rotation: state.rotation,
      flipX: state.flipX, flipY: state.flipY, tx: state.tx, ty: state.ty, mode: state.mode,
      naturalWidth: state.natural.w, naturalHeight: state.natural.h,
    };
  }

  function runHostAction(id) {
    if (state.loading || state.error || !state.natural.w) return;
    try { source.onAction?.(id, snapshot()); } catch { /* 宿主动作异常不影响查看 */ }
  }

  function releaseCurrent() {
    if (!state.currentUrl) return;
    const url = state.currentUrl;
    state.currentUrl = null;
    try { source.release?.(url); } catch { /* 宿主回收失败不影响查看 */ }
  }

  // 宿主可选的常驻提示（如「目录内图片较多，仅列出前 N 张」）：加载成功后显示在状态位。
  function note() {
    try { return source.note?.() || ''; } catch { return ''; }
  }

  async function show(index) {
    const count = Math.max(0, Number(source.count?.() || 0));
    state.count = count;
    if (!count) {
      state.index = 0;
      state.error = '没有可查看的图片';
      state.loading = false;
      name.textContent = '';
      counter.textContent = '';
      status.textContent = state.error;
      img.removeAttribute('src');
      updateButtons();
      return;
    }
    const target = Math.min(Math.max(0, Math.trunc(index) || 0), count - 1);
    // 换图一律回到适应窗口：上一张的缩放与旋转不该带到下一张。
    const token = ++state.token;
    state.index = target;
    state.loading = true;
    state.error = '';
    state.rotation = 0;
    state.flipX = false;
    state.flipY = false;
    state.natural = { w: 0, h: 0 };
    const described = source.describe?.(target) || {};
    state.label = described.label || '';
    img.alt = described.alt || state.label || '';
    name.textContent = state.label;
    counter.textContent = `${target + 1} / ${count}`;
    status.textContent = '加载中…';
    updateButtons();
    try { source.onIndex?.(target); } catch { /* 宿主的通知失败不影响查看 */ }

    let url = null;
    try {
      url = await source.url(target);
    } catch (error) {
      if (token !== state.token) return;
      state.loading = false;
      state.error = error?.message || '图片读取失败';
      status.textContent = state.error;
      img.removeAttribute('src');
      return;
    }
    if (token !== state.token) {
      // 期间又换了图：这张迟到的 URL 没人用，交给宿主回收。
      try { source.release?.(url); } catch { /* 同上 */ }
      return;
    }
    if (typeof url !== 'string' || !url) {
      state.loading = false;
      state.error = '图片读取失败';
      status.textContent = state.error;
      return;
    }
    const previous = state.currentUrl;
    state.currentUrl = url;
    img.onload = () => {
      if (token !== state.token) return;
      state.loading = false;
      state.error = '';
      state.natural = { w: img.naturalWidth, h: img.naturalHeight };
      status.textContent = note();
      fit();
      updateButtons();
      if (previous && previous !== url) {
        try { source.release?.(previous); } catch { /* 同上 */ }
      }
    };
    img.onerror = () => {
      if (token !== state.token) return;
      state.loading = false;
      state.error = '图片无法显示';
      status.textContent = state.error;
    };
    img.src = url;
  }

  function step(delta) {
    if (state.loading) return;
    const next = state.index + delta;
    if (next < 0 || next >= state.count) return;
    show(next);
  }

  function run(action) {
    switch (action) {
      case 'prev': step(-1); break;
      case 'next': step(1); break;
      case 'zoom-in': setScale(state.scale * ZOOM_STEP); break;
      case 'zoom-out': setScale(state.scale / ZOOM_STEP); break;
      case 'fit': fit(); break;
      case 'actual': actual(); break;
      case 'rotate-left': rotate(-90); break;
      case 'rotate-right': rotate(90); break;
      case 'flip-h': flip(true); break;
      case 'flip-v': flip(false); break;
      default: break;
    }
  }

  // options.returnFocus：关闭时焦点还给谁。宿主的入口按钮在 mousedown 里被 preventDefault
  // （编辑器不让点击进入编辑），鼠标点它时并不会拿到焦点，所以由宿主显式指定。
  function open(index = 0, options = {}) {
    if (state.open) { show(index); return; }
    state.open = true;
    previousFocus = options.returnFocus || document.activeElement;
    overlay.hidden = false;
    show(index);
    closeButton.focus({ preventScroll: true });
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    state.token += 1; // 取消在途加载：迟到的回调不得再改状态
    overlay.hidden = true;
    img.removeAttribute('src');
    releaseCurrent();
    state.loading = false;
    state.error = '';
    status.textContent = '';
    const target = previousFocus;
    previousFocus = null;
    try { target?.focus?.({ preventScroll: true }); } catch { /* 原焦点已不可用 */ }
    try { source.onClose?.(); } catch { /* 宿主通知失败不影响关闭 */ }
  }

  function trapFocus(event) {
    const focusable = [...overlay.querySelectorAll('button:not([disabled])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !overlay.contains(active))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (active === last || !overlay.contains(active))) { event.preventDefault(); first.focus(); }
  }

  // 查看器是模态的：打开期间在捕获阶段吃掉按键，编辑器与宿主页面的快捷键不得在它后面继续生效；
  // 只对真正处理的键 preventDefault，浏览器与系统快捷键照常工作，聚焦按钮的 Enter / Space 仍走原生激活。
  function onKeydown(event) {
    if (!state.open) return;
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === 'Tab') { trapFocus(event); return; }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case 'Escape': event.preventDefault(); close(); break;
      case 'ArrowLeft': event.preventDefault(); step(-1); break;
      case 'ArrowRight': event.preventDefault(); step(1); break;
      case '+': case '=': event.preventDefault(); run('zoom-in'); break;
      case '-': case '_': event.preventDefault(); run('zoom-out'); break;
      case '0': event.preventDefault(); run('actual'); break;
      case 'f': case 'F': event.preventDefault(); run('fit'); break;
      case 'r': event.preventDefault(); run('rotate-right'); break;
      case 'R': event.preventDefault(); run('rotate-left'); break;
      case 'h': case 'H': event.preventDefault(); run('flip-h'); break;
      case 'v': case 'V': event.preventDefault(); run('flip-v'); break;
      default: break;
    }
  }

  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || state.loading) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, tx: state.tx, ty: state.ty };
    try { stage.setPointerCapture(event.pointerId); } catch { /* 合成事件没有可捕获的指针 */ }
    stage.classList.add('dragging');
    event.preventDefault();
  });
  stage.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    state.tx = drag.tx + (event.clientX - drag.x);
    state.ty = drag.ty + (event.clientY - drag.y);
    state.mode = 'free';
    clampPan();
    apply();
  });
  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    stage.classList.remove('dragging');
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('wheel', (event) => {
    event.preventDefault();
    if (!state.open || state.loading || !state.natural.w) return;
    const rect = stage.getBoundingClientRect();
    const anchor = { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
    setScale(state.scale * (event.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP), anchor);
  }, { passive: false });
  stage.addEventListener('dblclick', (event) => {
    event.preventDefault();
    if (!state.open || state.loading || !state.natural.w) return;
    if (state.mode === 'fit') actual(); else fit();
  });
  const onResize = () => { if (state.open && state.mode === 'fit' && !state.loading) fit(); };
  window.addEventListener('resize', onResize);
  document.addEventListener('keydown', onKeydown, true);

  return {
    open,
    close,
    isOpen: () => state.open,
    // 只读诊断：供回归测试读取状态，不含图片内容。
    state: snapshot,
    destroy() {
      close();
      document.removeEventListener('keydown', onKeydown, true);
      window.removeEventListener('resize', onResize);
      overlay.remove();
    },
  };
}
