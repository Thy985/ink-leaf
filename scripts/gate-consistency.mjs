// 0.17 地基 · 三端块结构一致性门禁入口。
// 一条命令跑完 Web / Electron / Android 真机三端探针并逐 id 比对 digest / blocks / types。
// 用法：
//   node scripts/gate-consistency.mjs [--corpus <corpus.json>] [--out <dir>]
//        [--skip-android] [--skip-web] [--skip-electron] [--device <serial>]
//        [--skip-sync] [--port <n>] [--android-timeout <sec>]
// 语料快照契约见 tests/corpus/README.md；探针与装置不进 web/，见设计 4.1。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  ROOT, GATE_DIR, ANDROID_DIR, DEBUG_GATE_ASSETS, DEFAULT_CORPUS, DEFAULT_OUT,
  ADB, DEFAULT_DEVICE, JDK_HOME, ANDROID_SDK,
  serveGate, loadCorpus, readResultJson, compare, runProcess,
} from '../tests/gate/consistency/lib.mjs';

// 必须以仓库内的文件路径为基准：createRequire(目录) 会从该目录的**父级**开始找 node_modules，
// 在干净检出（CI）里会解析不到 playwright / electron——本地因为上层目录恰好有 node_modules 才没暴露。
const require = createRequire(path.join(ROOT, 'package.json'));

function parseArgs(argv) {
  const opts = {
    corpus: DEFAULT_CORPUS,
    out: DEFAULT_OUT,
    device: DEFAULT_DEVICE,
    port: 0,
    skipAndroid: false,
    skipWeb: false,
    skipElectron: false,
    skipSync: false,
    androidTimeout: 90,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    switch (a) {
      case '--corpus': opts.corpus = path.resolve(argv[++i]); break;
      case '--out': opts.out = path.resolve(argv[++i]); break;
      case '--device': opts.device = argv[++i]; break;
      case '--port': opts.port = Number(argv[++i]); break;
      case '--android-timeout': opts.androidTimeout = Number(argv[++i]); break;
      case '--skip-android': opts.skipAndroid = true; break;
      case '--skip-web': opts.skipWeb = true; break;
      case '--skip-electron': opts.skipElectron = true; break;
      case '--skip-sync': opts.skipSync = true; break;
      default: throw new Error(`未知参数：${a}`);
    }
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runWeb(server, entries, outFile) {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${server.url}/gate/probe.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PROBE_DONE__ === true, { timeout: 30000 });
  const results = await page.evaluate(() => window.__PROBE_RESULTS__);
  await browser.close();
  if (errors.length) throw new Error(`Web 探针页面报错：${errors.join('; ')}`);
  if (!Array.isArray(results) || results.length !== entries.length) {
    throw new Error(`Web 端结果数 ${results?.length ?? 0} 与语料 ${entries.length} 不一致`);
  }
  fs.writeFileSync(outFile, JSON.stringify({ version: 1, host: 'web', results }, null, 2), 'utf8');
  return results;
}

async function runElectron(server, entries, outFile) {
  const electronPath = require('electron');
  const main = path.join(GATE_DIR, 'electron-main.cjs');
  // URL/产物路径走环境变量：Electron 会把 http:// 形态的 argv 当成待打开链接。
  await runProcess(electronPath, [main], {
    cwd: ROOT,
    env: {
      ...process.env,
      INKLEAF_PROBE_URL: `${server.url}/gate/probe.html`,
      INKLEAF_PROBE_OUT: outFile,
    },
  });
  const results = readResultJson(outFile);
  if (results.length !== entries.length) {
    throw new Error(`Electron 端结果数 ${results.length} 与语料 ${entries.length} 不一致`);
  }
  return results;
}

function adb(args, device) {
  return execFileSync(ADB, ['-s', device, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

async function ensureWebAssets(opts) {
  const wwwModel = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'www', 'model.js');
  if (fs.existsSync(wwwModel)) return;
  if (opts.skipSync) throw new Error('缺少 android/app/src/main/assets/www/model.js，请先 npm run sync:android（或去掉 --skip-sync）');
  // 探针只导入 www/model.js，这里跑 sync-android 的拷贝步骤即可；完整 web 产物（含 vendor）
  // 由 npm run sync:android 另行生成，本门禁不依赖桌面端 docx-editor 打包。
  await runProcess(process.execPath, [path.join(ROOT, 'scripts', 'sync-android.mjs')], { cwd: ROOT });
}

async function runAndroid(entries, opts, outFile, logFile) {
  await ensureWebAssets(opts);

  // 探针与语料快照拷进 debug source set（生成物，已 gitignore：android/app/src/debug/assets/gate/）。
  fs.mkdirSync(DEBUG_GATE_ASSETS, { recursive: true });
  fs.copyFileSync(path.join(GATE_DIR, 'probe.html'), path.join(DEBUG_GATE_ASSETS, 'probe.html'));
  fs.copyFileSync(path.join(GATE_DIR, 'probe.js'), path.join(DEBUG_GATE_ASSETS, 'probe.js'));
  fs.copyFileSync(opts.corpus, path.join(DEBUG_GATE_ASSETS, 'corpus.json'));

  // 真机与工具链核对。
  const javaExe = path.join(JDK_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (!fs.existsSync(javaExe)) throw new Error(`JDK 未找到：${javaExe}（可用 JAVA_HOME 覆盖）`);
  let state;
  try { state = adb(['get-state'], opts.device).trim(); }
  catch (e) { throw new Error(`adb 设备 ${opts.device} 不可用：${e.message}`); }
  if (state !== 'device') throw new Error(`adb 设备 ${opts.device} 状态为 ${state}，不是 device`);

  // 构建调试包。
  const env = {
    ...process.env,
    JAVA_HOME: JDK_HOME,
    ANDROID_HOME: ANDROID_SDK,
    ANDROID_SDK_ROOT: ANDROID_SDK,
  };
  // Windows 上 Node 不能直接 spawn .bat，需经 cmd /c 调 gradlew.bat。
  const gradleCmd = process.platform === 'win32' ? 'cmd.exe' : './gradlew';
  const gradleArgs = process.platform === 'win32'
    ? ['/c', 'gradlew.bat', ':app:assembleDebug']
    : [':app:assembleDebug'];
  await runProcess(gradleCmd, gradleArgs, { cwd: ANDROID_DIR, env });

  const apk = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  if (!fs.existsSync(apk)) throw new Error(`APK 未产出：${apk}`);
  adb(['install', '-r', apk], opts.device);

  // 强制停止后带 extra 冷启动；探针只在「调试构建 + intent extra」双条件下进入。
  adb(['shell', 'am', 'force-stop', 'com.inkleaf.android'], opts.device);
  adb(['logcat', '-c'], opts.device);
  adb(['shell', 'am', 'start', '-n', 'com.inkleaf.android/.MainActivity',
    '--ez', 'inkleaf_probe', 'true'], opts.device);

  const rows = [];
  let doneCount = null;
  const matchedLines = [];
  const deadline = Date.now() + opts.androidTimeout * 1000;
  while (Date.now() < deadline) {
    await sleep(800);
    let out = '';
    try { out = adb(['logcat', '-d'], opts.device); } catch { continue; }
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes('INKLEAF-PROBE')) continue;
      if (line.includes('CONSOLE(')) continue; // chromium 重复转发行，避免与自研 tag 行重复计数
      matchedLines.push(line);
      // 消息体形如 `INKLEAF-PROBE {...} | line 42 | <url>`；JSON 取首个 { 到末个 }。
      const start = line.indexOf('{');
      if (start >= 0) {
        const end = line.lastIndexOf('}');
        if (end > start) {
          try {
            const row = JSON.parse(line.slice(start, end + 1));
            if (!rows.some((r) => r.id === row.id)) rows.push(row);
          } catch { /* 半行日志忽略，下一轮重采 */ }
        }
      } else if (line.includes('DONE ')) {
        const m = /DONE\s+(\d+)/.exec(line);
        if (m) doneCount = Number(m[1]);
      }
    }
    if (doneCount !== null && rows.length >= entries.length) break;
  }

  fs.writeFileSync(logFile, matchedLines.join('\n') + '\n', 'utf8');
  if (doneCount === null) throw new Error(`Android 探针未在 ${opts.androidTimeout}s 内输出 DONE（采集到 ${rows.length} 行）`);
  if (rows.length !== entries.length) {
    throw new Error(`Android 端结果数 ${rows.length} 与语料 ${entries.length} 不一致（logcat DONE=${doneCount}）`);
  }
  fs.writeFileSync(outFile, JSON.stringify({ version: 1, host: 'android', device: opts.device, results: rows }, null, 2), 'utf8');
  return rows;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const entries = loadCorpus(opts.corpus);
  fs.mkdirSync(opts.out, { recursive: true });

  const server = await serveGate({ corpusPath: opts.corpus, port: opts.port });
  const hostResults = {};
  const artifacts = {};
  try {
    if (!opts.skipWeb) {
      const outFile = path.join(opts.out, 'web.json');
      hostResults.web = await runWeb(server, entries, outFile);
      artifacts.web = outFile;
    }
    if (!opts.skipElectron) {
      const outFile = path.join(opts.out, 'electron.json');
      hostResults.electron = await runElectron(server, entries, outFile);
      artifacts.electron = outFile;
    }
    if (!opts.skipAndroid) {
      const outFile = path.join(opts.out, 'android.json');
      const logFile = path.join(opts.out, 'android.log.txt');
      hostResults.android = await runAndroid(entries, opts, outFile, logFile);
      artifacts.android = outFile;
      artifacts.androidLog = logFile;
    }
  } finally {
    await server.close();
  }

  const report = compare(hostResults, entries);
  report.artifacts = artifacts;
  report.corpus = opts.corpus;
  fs.writeFileSync(path.join(opts.out, 'report.json'), JSON.stringify(report, null, 2), 'utf8');

  console.log(`[consistency] 语料 ${report.total} 份；各端条数：${JSON.stringify(report.counts)}`);
  if (report.nodeMismatches.length) {
    console.error(`[consistency] Node 侧复算不一致 ${report.nodeMismatches.length} 条：`);
    for (const m of report.nodeMismatches.slice(0, 50)) console.error('  ', JSON.stringify(m));
  }
  if (report.mismatches.length) {
    console.error(`[consistency] 跨端不一致 ${report.mismatches.length} 条：`);
    for (const m of report.mismatches.slice(0, 50)) console.error('  ', JSON.stringify(m));
  } else {
    console.log('[consistency] 跨端一致：digest / blocks / types 全部相同。');
  }

  const failed = report.mismatches.length > 0 || report.nodeMismatches.length > 0
    || Object.values(report.counts).some((n) => n !== report.total);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('[consistency] 失败：', err.message);
  process.exit(1);
});
