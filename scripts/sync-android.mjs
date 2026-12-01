import { cp, mkdir, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const destination = path.join(root, 'android/app/src/main/assets/www');
// 运行时模块从磁盘扫描而不是手写清单：app.js 静态 import 的每个 ./x.js 都必须在包里，
// 手写清单曾漏掉 link-activation / folder-panel-state / ai / search 四个模块，Android 包在 import 处直接挂掉。
// 只排除两类：单测（model.test.js）与打包前的渲染源码（app.js 引用的是 vendor/renderer.js 产物）。
const SKIP = new Set(['model.test.js', 'renderer.js']);
const entries = await readdir(path.join(root, 'web'));
const files = entries.filter((name) => name === 'index.html' || name.endsWith('.css') || (name.endsWith('.js') && !SKIP.has(name)) || name === 'vendor');
await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
for (const file of files) {
  await cp(path.join(root, 'web', file), path.join(destination, file), { recursive: true });
}
console.log(`Android assets synced from the shared editor (${files.length} entries, no test or desktop files).`);
