/**
 * 版本号一致性：web/version.js 是 package.json `version` 在浏览器端的镜像。
 * 发布时只改 package.json，忘了同步这里会在 npm test 里直接红——避免界面再次出现
 * 四个互相矛盾的版本号（评审 2026-12-03）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('web/version.js 与 package.json 的 version 一致', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const { APP_VERSION } = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'version.js')).href);
  assert.equal(APP_VERSION, pkg.version, `web/version.js 是 ${APP_VERSION}，package.json 是 ${pkg.version}`);
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/, '版本号必须是 x.y.z');
});
