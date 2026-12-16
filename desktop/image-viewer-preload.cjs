'use strict';
// 图片查看器窗口的桥：只暴露「列表 / 当前图片 / 按序号换一张」三个方法。
// 预览页给不出路径，也拿不到别的目录；没有任何写盘、导出或联网通道。
const { contextBridge, ipcRenderer } = require('electron');

// 与 desktop/image-preview.cjs 的 validIndex 同一口径的逐字副本（沙箱里 require 不到本地模块）；
// 越界由主进程按当前列表长度复核，两处结论由 tests/image-viewer-bridge.test.cjs 锁住。
const MAX_SIBLINGS = 500;
function validIndex(value) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_SIBLINGS) throw new Error('无效的图片序号');
  return value;
}

contextBridge.exposeInMainWorld('imageViewer', Object.freeze({
  list() { return ipcRenderer.invoke('desktop:imageList'); },
  document() { return ipcRenderer.invoke('desktop:imageDocument'); },
  open(index) { return ipcRenderer.invoke('desktop:imageOpen', validIndex(index)); },
}));
