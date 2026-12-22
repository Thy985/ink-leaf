'use strict';

// 桌面端液态玻璃（带折射）的纯几何、位移图契约与平台判定。
// 不启动 Electron：只验 buildGlassField 的边缘方向、中心中性、尺寸上限与参数上下限，
// 以及 liquidGlassAvailable 排除网页/安卓、非桌面环境下 setLiquidGlass 不产生任何副作用。

const test = require('node:test');
const assert = require('node:assert');

const load = () => import('../web/liquid-glass.js');

function pixel(field, cssX, cssY, cssW, cssH) {
  const sx = field.width / cssW;
  const sy = field.height / cssH;
  const x = Math.max(0, Math.min(field.width - 1, Math.floor(cssX * sx)));
  const y = Math.max(0, Math.min(field.height - 1, Math.floor(cssY * sy)));
  const i = (y * field.width + x) * 4;
  return { r: field.data[i], g: field.data[i + 1], b: field.data[i + 2], a: field.data[i + 3] };
}

test('圆角矩形内距离：中心最大、边界为零、盒外为负', async () => {
  const { roundedRectInnerDistance } = await load();
  const w = 200;
  const h = 100;
  assert.equal(roundedRectInnerDistance(w / 2, h / 2, w, h, 12), 50);
  assert.ok(Math.abs(roundedRectInnerDistance(0, h / 2, w, h, 12)) < 1e-6);
  assert.ok(Math.abs(roundedRectInnerDistance(w, h / 2, w, h, 12)) < 1e-6);
  assert.ok(roundedRectInnerDistance(-5, h / 2, w, h, 12) < 0);
  // 圆角半径被夹到最短边的一半，不产生负距离失真
  assert.ok(Number.isFinite(roundedRectInnerDistance(10, 10, w, h, 999)));
});

test('透镜参数按最短边缩放并设上下限', async () => {
  const { glassParams } = await load();
  const tiny = glassParams(24, 24);
  assert.ok(tiny.bezel >= 9 && tiny.bezel <= 11, `tiny bezel=${tiny.bezel}`);
  assert.ok(tiny.strength >= 12);
  const topbar = glassParams(1360, 74);
  assert.ok(topbar.bezel > 20 && topbar.bezel < 40);
  assert.ok(topbar.strength > 20 && topbar.strength <= 52);
  const huge = glassParams(3000, 1200);
  assert.equal(huge.bezel, 40);
  assert.equal(huge.strength, 52);
});

test('位移图：中心中性，四边向内弯折，角落也是向内', async () => {
  const { buildGlassField } = await load();
  const w = 400;
  const h = 200;
  const field = buildGlassField(w, h, 16);
  assert.equal(field.data.length, field.width * field.height * 4);

  // 中心：128 为不动；只允许很轻的流动波纹（±3 级）。
  const center = pixel(field, w / 2, h / 2, w, h);
  assert.ok(Math.abs(center.r - 128) <= 4, `center r=${center.r}`);
  assert.ok(Math.abs(center.g - 128) <= 4, `center g=${center.g}`);
  assert.equal(center.a, 255);

  // 左边缘：向内 = +x → R 明显 > 128；右边缘反过来。
  const left = pixel(field, 1, h / 2, w, h);
  const right = pixel(field, w - 1, h / 2, w, h);
  assert.ok(left.r > 180, `left r=${left.r}`);
  assert.ok(right.r < 76, `right r=${right.r}`);

  // 上边缘：向内 = +y → G 明显 > 128；下边缘反过来。
  const top = pixel(field, w / 2, 1, w, h);
  const bottom = pixel(field, w / 2, h - 1, w, h);
  assert.ok(top.g > 180, `top g=${top.g}`);
  assert.ok(bottom.g < 76, `bottom g=${bottom.g}`);

  // 左上圆角处应为斜向内的位移（+x 且 +y）。
  const corner = pixel(field, 2, 2, w, h);
  assert.ok(corner.r > 128, `corner r=${corner.r}`);
  assert.ok(corner.g > 128, `corner g=${corner.g}`);

  // 位移图中段（超过弯折带）回到中性附近：玻璃中央不该像水波一样扭曲文字底衬。
  const mid = pixel(field, w / 2, 50, w, h);
  assert.ok(Math.abs(mid.r - 128) <= 6 && Math.abs(mid.g - 128) <= 6);
});

test('位移图分辨率有上限，且对同一尺寸稳定可复现', async () => {
  const { buildGlassField } = await load();
  const wide = buildGlassField(1600, 80, 0);
  assert.ok(Math.max(wide.width, wide.height) <= 640);
  assert.equal(wide.width, 640);
  const a = buildGlassField(300, 200, 12);
  const b = buildGlassField(300, 200, 12);
  assert.deepEqual(Array.from(a.data.slice(0, 400)), Array.from(b.data.slice(0, 400)));
});

test('非桌面环境不启用皮肤，开关调用也不留副作用', async () => {
  const { liquidGlassAvailable, setLiquidGlass } = await load();
  assert.equal(liquidGlassAvailable(), false);
  assert.equal(setLiquidGlass(true), false);
  assert.equal(setLiquidGlass(false), false);
});

test('平台判定只认 Electron 桌面壳，网页伪造桥接与安卓桥接都排除', async () => {
  const { liquidGlassAvailable } = await load();
  const keys = ['window', 'navigator', 'document'];
  const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const set = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    set('window', {});
    assert.equal(liquidGlassAvailable(), false, '没有 window.desktop');
    set('window', { desktop: {} });
    set('navigator', { userAgent: 'Mozilla/5.0 Chrome/130' });
    set('document', { body: {} });
    assert.equal(liquidGlassAvailable(), false, '网页误装 window.desktop 但 UA 不是 Electron');
    set('navigator', { userAgent: 'Mozilla/5.0 Electron/44.0.0 Chrome/130' });
    assert.equal(liquidGlassAvailable(), true, 'Electron 桌面壳');
    set('document', { body: null });
    assert.equal(liquidGlassAvailable(), false, 'body 尚未就绪');
    set('document', { body: {} });
    set('window', { desktop: {}, InkLeafAndroid: { postMessage() {} } });
    assert.equal(liquidGlassAvailable(), false, '安卓 WebView 带桥接');
  } finally {
    for (const key of keys) {
      if (saved[key]) Object.defineProperty(globalThis, key, saved[key]);
      else delete globalThis[key];
    }
  }
});
