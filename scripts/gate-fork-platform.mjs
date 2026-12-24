// 分叉预警②（告警，1.0 规范 11.2 第②条）：
// web/ 运行期源码里的平台条件分支一个 minor 内净增超过阈值即告警。
// 阈值与基线计数留档在 scripts/fork-baseline.json；默认仅告警（退出码 0），--strict 时升级为阻断。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root, PLATFORM_MARKERS, listWebRuntimeFiles, readText } from './gate-fork-common.mjs';

const strict = process.argv.includes('--strict');
const baselinePath = path.join(root, 'scripts', 'fork-baseline.json');

let baseline = null;
try {
  baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
} catch {
  console.warn('提示：缺少 scripts/fork-baseline.json，本次只输出现状计数，不做净增比较。');
}

const byFile = {};
const byMarker = Object.fromEntries(PLATFORM_MARKERS.map((m) => [m.id, 0]));
let total = 0;

for (const rel of await listWebRuntimeFiles()) {
  const text = await readText(rel);
  let fileCount = 0;
  for (const marker of PLATFORM_MARKERS) {
    marker.regex.lastIndex = 0;
    const matched = text.match(marker.regex);
    if (matched) {
      byMarker[marker.id] += matched.length;
      fileCount += matched.length;
    }
  }
  if (fileCount) {
    byFile[rel] = fileCount;
    total += fileCount;
  }
}

const threshold = baseline?.threshold?.platformNetIncrease ?? 5;
const baselineTotal = baseline?.platform?.total ?? null;
const netIncrease = baselineTotal === null ? null : total - baselineTotal;
const over = netIncrease !== null && netIncrease > threshold;

console.log(`平台条件分支现状：total=${total}${baselineTotal === null ? '' : ` baseline=${baselineTotal} 净增=${netIncrease}`} 阈值=${threshold}`);
console.log(`按标记：${PLATFORM_MARKERS.map((m) => `${m.id}=${byMarker[m.id]}`).join(' ')}`);
for (const [rel, count] of Object.entries(byFile).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${rel}: ${count}`);
}

if (over) {
  const message = `分叉预警② 告警：平台条件分支较基线净增 ${netIncrease} 处，超过阈值 ${threshold}。`;
  if (strict) {
    console.error(message);
    process.exit(1);
  }
  console.warn(message);
} else if (netIncrease !== null) {
  console.log('分叉预警② 通过：平台条件分支净增未超阈值。');
}
