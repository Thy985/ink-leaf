// 分叉预警共用口径（0.17 地基 WP-D，1.0 规范 11.2）。
// 三条判据（① 转换器越界、② 平台条件分支、④ schema 转换器字段）的文件面与标记定义都在这里，
// 各脚本只负责取现状、与基线比较、按级别退出。

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ① 转换器外围文件清单（设计 4.5 第①条）：单向外围，内部不得出现第二套 Markdown 解析或块结构判定。
export const CONVERTER_FILES = [
  'desktop/docx-export.cjs',
  'desktop/docx-import.cjs',
  'desktop/docx-formula-raster.cjs',
  'desktop/docx-editor.cjs',
  'desktop/docx-editor-preload.cjs',
  'desktop/pdf-export.cjs',
  'desktop/pdf-outline.cjs',
  'desktop/pdf-preview.cjs',
  'desktop/pdf-viewer-preload.cjs',
  'desktop/image-preview.cjs',
  'desktop/image-viewer-preload.cjs',
  'web/pdf-viewer.js',
  'web/image-viewer.js',
  'web/image-viewer-page.js',
];

// ① 命中即越界的标记：解析器导入 / 块结构判定函数调用。
export const CONVERTER_MARKERS = ['markdown-it', 'parseBlocks(', 'classify(', 'parseTable('];

// ② web/ 运行期源码（测试源码不计入平台分支统计）。
export const PLATFORM_WEB_DIR = 'web';
export const PLATFORM_EXCLUDE_SUFFIX = '.test.js';

// ② 平台条件分支标记：桌面壳 / Android 桥 / 触屏指针判定。
// 派生布尔（如 app.js 里 `const desktop = window.desktop`）不重复计数，只统计原始判定表达式。
export const PLATFORM_MARKERS = [
  { id: 'window.desktop', regex: /\bwindow\.desktop\b/g },
  { id: 'isAndroid', regex: /\bisAndroid\b/g },
  { id: 'isMobile', regex: /\bisMobile\b/g },
  { id: 'navigator.userAgent', regex: /navigator\.userAgent/g },
  { id: 'navigator.platform', regex: /navigator\.platform/g },
  { id: 'window.InkLeafAndroid', regex: /window\.InkLeafAndroid/g },
  { id: 'pointer: coarse', regex: /matchMedia\([^)]*pointer:\s*coarse/g },
];

// ④ schema 目标：AI 结构化定义与清洗模块、session.json 字段段、渲染层持久化键。
export const SCHEMA_MODULE_FILES = [
  'desktop/ai/schema.mjs',
  'desktop/ai/task-store.cjs',
  'desktop/ai/changeset-store.cjs',
];

// ④ 转换器词：字段名 / 持久化键 / 注释里出现即命中。
// `word` 用语义边界匹配，避免 password / words 这类普通英文词误报。
export const SCHEMA_WORDS = [
  { id: 'docx', regex: /(?<![a-z])docx(?![a-z])/gi },
  { id: 'pdf', regex: /(?<![a-z])pdf(?![a-z])/gi },
  { id: 'word', regex: /(?<![a-z])word(?![a-z])/gi },
  { id: 'image', regex: /(?<![a-z])image(?![a-z])/gi },
  { id: 'converter', regex: /(?<![a-z])converter(?![a-z])/gi },
];

export async function readText(rel) {
  return readFile(path.join(root, rel), 'utf8');
}

export async function listWebRuntimeFiles() {
  const entries = await readdir(path.join(root, PLATFORM_WEB_DIR), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js') && !entry.name.endsWith(PLATFORM_EXCLUDE_SUFFIX))
    .map((entry) => `${PLATFORM_WEB_DIR}/${entry.name}`)
    .sort();
}
