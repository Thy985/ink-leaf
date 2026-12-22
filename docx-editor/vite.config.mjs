import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(root, '../desktop/docx-editor-assets');

// 桌面 Word 编辑器独立构建：不进 web/（避免站点与 Android 同步被 33 MB 字体/引擎拖累），
// 产物由主进程用 inkstone-docx:// 自定义协议离线提供。
export default defineConfig({
  root,
  base: './',
  plugins: [vue()],
  build: {
    outDir,
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: false,
    chunkSizeWarningLimit: 20000,
  },
});
