// 分叉预警①（阻断，1.0 规范 11.2 第①条 / 2.1）：
// 转换器外围文件里出现 Markdown 解析器导入或块结构判定调用，即视为越界分叉。
// 外围转换器只允许消费编辑核心产出的块模型，不得自带第二套解析 / 结构判定。

import { CONVERTER_FILES, CONVERTER_MARKERS, readText } from './gate-fork-common.mjs';

const hits = [];
const missing = [];

for (const rel of CONVERTER_FILES) {
  let text;
  try {
    text = await readText(rel);
  } catch {
    missing.push(rel);
    continue;
  }
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    for (const marker of CONVERTER_MARKERS) {
      if (line.includes(marker)) {
        hits.push({ file: rel, line: index + 1, marker, snippet: line.trim() });
      }
    }
  });
}

if (missing.length) {
  console.warn(`提示：清单内以下文件当前不存在（清单与代码同步时再调整）：${missing.join(', ')}`);
}

if (hits.length) {
  console.error(`分叉预警① 阻断：转换器外围文件出现 Markdown 解析 / 块结构判定（${hits.length} 处）：`);
  for (const hit of hits) {
    console.error(`  ${hit.file}:${hit.line} [${hit.marker}] ${hit.snippet}`);
  }
  process.exit(1);
}

console.log('分叉预警① 通过：转换器外围文件未发现解析器导入或块结构判定调用。');
