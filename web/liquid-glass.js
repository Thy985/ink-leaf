// 桌面端液态玻璃皮肤：只在 Electron 桌面里启用，Web 与 Android 不加载效果。
// 折射来自 SVG feDisplacementMap：Chromium 允许 backdrop-filter 引用 SVG 滤镜，
// 位移图按元素尺寸/圆角现场生成——边缘是向内弯折的透镜带，中间保持平直，再加一层很轻的流动。
// 只负责“造玻璃”：属性挂在 <html data-skin="liquid-glass"> 上，具体配色与表面在 skins.css 里。

const NS = 'http://www.w3.org/2000/svg';
const SKIN = 'liquid-glass';
const MAP_MAX_SIDE = 640;
const MAP_DEBOUNCE = 120;

// 玻璃表面的选择器清单，和 styles.css 的液态玻璃段落一一对应。
// 大块布局面（顶栏/工具栏/侧栏/面板）与浮层（菜单/对话框/提示）都走同一张位移图机制。
export const GLASS_SELECTOR = [
  '.topbar', '.toolbar', '.sidebar', '.ai-panel', '.console-rail', '.console-composer', 'footer',
  '.find-window', '.help-window', 'dialog', '.toolbar-menu', '.ai-menu', '.ai-history-drawer',
  '.extras-switch-panel', '.ai-selection-toolbar', '.inline-suggestion', '#toast',
].join(',');

// 圆角矩形内点到边界的距离（内部为正）。用标准圆角盒 SDF 取反，
// 这样四条直边与四个圆角共用同一套梯度，位移方向不会在拐角处跳变。
export function roundedRectInnerDistance(x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius || 0, w / 2, h / 2));
  const qx = Math.abs(x - w / 2) - (w / 2 - r);
  const qy = Math.abs(y - h / 2) - (h / 2 - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return r - (Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0));
}

// 尺寸 → 透镜参数：bezel 是边缘弯折带宽度（CSS px），strength 是 feDisplacementMap 的 scale。
// 位移量取 scale/2（位移图把方向编码在 0.5 两侧），约等于 bezel 的 0.66 倍：
// 太浅看不出折射，太深会把顶栏/菜单的文字底衬撕开。按最短边缩放并设上下限，
// 细长的顶栏和很宽的面板都不会失控。
export function glassParams(width, height) {
  const min = Math.max(0, Math.min(width, height));
  const bezel = Math.max(9, Math.min(40, min * 0.42));
  const strength = Math.round(Math.max(12, Math.min(52, bezel * 1.32)));
  return { bezel, strength };
}

// 生成位移图字段（RGBA，R=横向位移，G=纵向位移，128 表示不动，B/A 占位）。
// 放在独立纯函数里：不碰 DOM，单测在 Node 里直接验方向与中心中性。
export function buildGlassField(width, height, radius) {
  const w = Math.max(6, Math.round(width));
  const h = Math.max(6, Math.round(height));
  const scale = Math.max(0.25, Math.min(0.5, MAP_MAX_SIDE / Math.max(w, h)));
  const cw = Math.max(8, Math.round(w * scale));
  const ch = Math.max(8, Math.round(h * scale));
  const data = new Uint8ClampedArray(cw * ch * 4);
  const { bezel } = glassParams(w, h);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const px = (x + 0.5) / scale;
      const py = (y + 0.5) / scale;
      let dx = 0;
      let dy = 0;
      const d = roundedRectInnerDistance(px, py, w, h, radius);
      if (d < bezel) {
        // 进入边缘带：梯度指向内部；越靠外沿越强，向内用 2.2 次方收成一条柔和透镜带。
        const t = Math.max(0, d) / bezel;
        const fall = Math.pow(1 - t, 2.2);
        const e = 1;
        let gx = roundedRectInnerDistance(px + e, py, w, h, radius)
          - roundedRectInnerDistance(px - e, py, w, h, radius);
        let gy = roundedRectInnerDistance(px, py + e, w, h, radius)
          - roundedRectInnerDistance(px, py - e, w, h, radius);
        const len = Math.hypot(gx, gy);
        if (len > 1e-6) {
          gx /= len;
          gy /= len;
          dx = gx * fall;
          dy = gy * fall;
        }
      }
      // 很轻的整体流动：幅度约 0.8px，避免中间像一块死板玻璃；不让它随时间动，省掉每帧重算。
      dx += 0.022 * Math.sin(py * 0.035 + px * 0.012);
      dy += 0.022 * Math.cos(px * 0.03 - py * 0.011);
      const i = (y * cw + x) * 4;
      data[i] = 128 + dx * 127;
      data[i + 1] = 128 + dy * 127;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { width: cw, height: ch, data };
}

// 是否具备液态玻璃的运行环境：只认 Electron 桌面壳。网页端在测试里会伪造 window.desktop
// （inktest.install_fake_ai），所以再用 UA 判一次；Android 带桥接对象，同样排除。
export function liquidGlassAvailable() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (!window.desktop) return false;
  if (!/Electron/i.test(navigator.userAgent || '')) return false;
  if (window.InkLeafAndroid && typeof window.InkLeafAndroid.postMessage === 'function') return false;
  return document.body !== null;
}

let teardown = null;

// 开关：启用时挂上皮肤（写 data-skin、铺环境光、建滤镜），关闭时完整拆掉还原——
// 包括运行时创建的浮层；再次开启会重新挂载。非桌面环境永远返回 false，不留任何副作用。
export function setLiquidGlass(enabled) {
  if (!liquidGlassAvailable()) return false;
  if (!enabled) {
    if (teardown) {
      teardown();
      teardown = null;
    }
    return false;
  }
  if (!teardown) teardown = mount();
  return true;
}

function mount() {
  const root = document.documentElement;
  root.dataset.skin = SKIN;

  // 环境光底层：玻璃要透出、要弯折的东西。铺在 root 背景之上、所有内容之下（z-index:-1），
  // 因此 body 与各容器背景都要让位（见 skins.css 液态玻璃段落）。
  const ambient = document.createElement('div');
  ambient.className = 'lg-ambient';
  ambient.setAttribute('aria-hidden', 'true');
  document.body.prepend(ambient);

  // 所有滤镜共用的 SVG defs 容器（宽高 0，不参与布局）。
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'lg-defs');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const defs = document.createElementNS(NS, 'defs');
  svg.append(defs);
  document.body.append(svg);

  const states = new Map();
  const mapCache = new Map();
  let seq = 0;

  function mapUrlFor(w, h, radius) {
    const key = w + 'x' + h + 'r' + Math.round(radius);
    let url = mapCache.get(key);
    if (url) return url;
    const field = buildGlassField(w, h, radius);
    const canvas = document.createElement('canvas');
    canvas.width = field.width;
    canvas.height = field.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.putImageData(new ImageData(field.data, field.width, field.height), 0, 0);
    url = canvas.toDataURL('image/png');
    if (mapCache.size >= 40) mapCache.delete(mapCache.keys().next().value);
    mapCache.set(key, url);
    return url;
  }

  function refresh(state) {
    state.timer = 0;
    const el = state.el;
    if (!el.isConnected) return;
    const rect = el.getBoundingClientRect();
    // 尺寸取偶数：拖动面板改宽时缓存不会按像素爆炸，位移图被拉伸 ≤1px，肉眼无差。
    const w = Math.round(rect.width / 2) * 2;
    const h = Math.round(rect.height / 2) * 2;
    if (w < 6 || h < 6) return; // [hidden] / display:none：等 ResizeObserver 在显示时再补
    const cs = getComputedStyle(el);
    const radius = Math.max(0, Math.min(parseFloat(cs.borderTopLeftRadius) || 0, Math.min(w, h) / 2));
    const key = w + 'x' + h + 'r' + Math.round(radius);
    if (key === state.lastKey) return;
    const url = mapUrlFor(w, h, radius);
    if (!url) return;
    state.lastKey = key;
    state.feImage.setAttribute('href', url);
    state.feMap.setAttribute('scale', String(glassParams(w, h).strength));
    el.style.setProperty('--lg-filter', `url(#${state.id})`);
  }

  function schedule(state) {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => refresh(state), MAP_DEBOUNCE);
  }

  function attach(el) {
    if (states.has(el)) return;
    const id = 'lg-refract-' + (++seq);
    const filter = document.createElementNS(NS, 'filter');
    filter.setAttribute('id', id);
    filter.setAttribute('x', '0%');
    filter.setAttribute('y', '0%');
    filter.setAttribute('width', '100%');
    filter.setAttribute('height', '100%');
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    const feImage = document.createElementNS(NS, 'feImage');
    feImage.setAttribute('x', '0');
    feImage.setAttribute('y', '0');
    feImage.setAttribute('width', '100%');
    feImage.setAttribute('height', '100%');
    feImage.setAttribute('preserveAspectRatio', 'none');
    feImage.setAttribute('result', 'map');
    // 插入文档前先给合法占位地址：feImage 缺 href 会记一条空 URL 的资源计时，
    // Electron 启动自检里的 new URL(entry.name) 会因此抛错；refresh 会立刻覆盖成位移图。
    feImage.setAttribute('href', 'data:,');
    const feMap = document.createElementNS(NS, 'feDisplacementMap');
    feMap.setAttribute('in', 'SourceGraphic');
    feMap.setAttribute('in2', 'map');
    feMap.setAttribute('xChannelSelector', 'R');
    feMap.setAttribute('yChannelSelector', 'G');
    filter.append(feImage, feMap);
    defs.append(filter);
    const state = { el, id, filter, feImage, feMap, lastKey: '', timer: 0, ro: null };
    state.ro = new ResizeObserver(() => schedule(state));
    state.ro.observe(el);
    states.set(el, state);
    refresh(state);
  }

  function detach(el) {
    const state = states.get(el);
    if (!state) return;
    if (state.timer) clearTimeout(state.timer);
    state.ro.disconnect();
    state.filter.remove();
    el.style.removeProperty('--lg-filter');
    states.delete(el);
  }

  document.querySelectorAll(GLASS_SELECTOR).forEach(attach);
  // 菜单、选区浮条、AI 面板壳等是运行时创建的：监听新增/移除，加入即挂玻璃，移走即清滤镜。
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(GLASS_SELECTOR)) attach(node);
        node.querySelectorAll(GLASS_SELECTOR).forEach(attach);
      }
      for (const node of record.removedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(GLASS_SELECTOR)) detach(node);
        node.querySelectorAll(GLASS_SELECTOR).forEach(detach);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // 关闭时拆干净：断开监听、拆掉所有滤镜与 --lg-filter、移走环境光和 defs、摘掉 data-skin。
  // CSS 规则全部挂在 html[data-skin="liquid-glass"] 下，属性一摘就回到原样式，无需逐条还原背景。
  return () => {
    observer.disconnect();
    for (const el of [...states.keys()]) detach(el);
    svg.remove();
    ambient.remove();
    root.removeAttribute('data-skin');
  };
}
