'use strict';

// .docx → Markdown 导入模块。
// 安全边界：输入一律按不可信文件处理——不联网、不执行宏、不加载远程资源、
// 不写任何文件到磁盘、不产生 base64 图片；体积 / 膨胀率 / 条目数超限一律拒绝。
// 本模块不 require electron，可在 Node 单测中独立运行。

const mammoth = require('mammoth');
const TurndownService = require('turndown');

// 压缩后文件大小上限（与 files.MAX_BYTES 同口径：10 MB）
const DOCX_MAX_BYTES = 10 * 1024 * 1024;
// 中央目录声明的解压总大小上限（zip bomb 防护）
const DOCX_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
// ZIP 条目数上限
const DOCX_MAX_ENTRIES = 2000;

const ZIP_LOCAL_HEADER_SIG = 0x04034b50; // PK\x03\x04
const ZIP_CENTRAL_HEADER_SIG = 0x02014b50; // PK\x01\x02
const ZIP_EOCD_SIG = 0x06054b50; // PK\x05\x06
const ZIP64_EXTRA_TAG = 0x0001;
const ZIP64_PLACEHOLDER = 0xffffffff;

// 允许保留为 Markdown 链接的协议；其余协议（javascript:、data:、file:、ftp: 等）
// 一律降级为纯文本，避免把不可信链接带进文档。
function isAllowedHref(href) {
  if (typeof href !== 'string' || !href) return false;
  if (href.startsWith('#')) return true;
  return /^(https?:|mailto:)/i.test(href);
}

function escapeHref(href) {
  return href.replace(/([()<>\\\s])/g, (ch) => (ch === ' ' ? '%20' : `\\${ch}`));
}

// 单元格纯文本：折叠空白、转义竖线，避免破坏 GFM 表格结构。
function cellText(raw) {
  return String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|');
}

// 从 ZIP64 扩展字段（0x0001）读取中央目录里被占位符掩盖的解压大小。
// 顺序约定：中央目录解压大小为 0xFFFFFFFF 时，解压大小是 ZIP64 扩展的第一个 8 字节字段。
function readZip64Uncompressed(buffer, dirOffset, nameLen, extraLen) {
  let p = dirOffset + 46 + nameLen;
  const extraEnd = p + extraLen;
  while (p + 4 <= extraEnd) {
    const tag = buffer.readUInt16LE(p);
    const size = buffer.readUInt16LE(p + 2);
    if (tag === ZIP64_EXTRA_TAG && size >= 8) {
      return Number(buffer.readBigUInt64LE(p + 4));
    }
    p += 4 + size;
  }
  // 无法判定时按最危险的方向处理：视为超限，交由调用方拒绝。
  return Number.MAX_SAFE_INTEGER;
}

// 纯函数：只解析 ZIP 中央目录，不实际解压任何条目。
// 返回中央目录「声明」的条目数与解压总大小；真正的上限判断由调用方完成。
function inspectDocxBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new Error('输入不是有效的文件字节（Buffer）');
  if (buffer.length === 0) throw new Error('文件内容为空，无法导入');
  if (buffer.length < 22) throw new Error('文件不是有效的 .docx（ZIP）压缩包');

  // 本地文件头魔数：合法 .docx 以 PK\x03\x04 开头。
  if (buffer.readUInt32LE(0) !== ZIP_LOCAL_HEADER_SIG) {
    throw new Error('文件不是有效的 .docx（ZIP）压缩包');
  }

  // 扫描尾部寻找 EOCD（End of Central Directory）记录，注释最长 65535 字节。
  const commentMax = 65535;
  const scanStart = Math.max(0, buffer.length - 22 - commentMax);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= scanStart; i--) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('文件不是有效的 .docx（ZIP）压缩包');

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralDirOffset = buffer.readUInt32LE(eocd + 16);

  if (centralDirOffset + 46 > buffer.length) {
    throw new Error('ZIP 中央目录损坏，无法读取 .docx');
  }

  let offset = centralDirOffset;
  let entries = 0;
  let uncompressedBytes = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buffer.length) throw new Error('ZIP 中央目录损坏，无法读取 .docx');
    if (buffer.readUInt32LE(offset) !== ZIP_CENTRAL_HEADER_SIG) {
      throw new Error('ZIP 中央目录损坏，无法读取 .docx');
    }
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const recordEnd = offset + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > buffer.length) throw new Error('ZIP 中央目录损坏，无法读取 .docx');

    let uncompressed = buffer.readUInt32LE(offset + 24);
    if (uncompressed === ZIP64_PLACEHOLDER) {
      uncompressed = readZip64Uncompressed(buffer, offset, nameLen, extraLen);
    }
    uncompressedBytes += uncompressed;
    entries += 1;
    offset = recordEnd;
  }

  return { entries, uncompressedBytes };
}

function buildTurndown(warnings) {
  // 未被显式规则覆盖的标签：按纯文本降级，并记录出现过的标签名，供汇总为警告。
  const unknownTags = new Set();
  // 已被内置规则或本模块规则消费的标签（含表格、代码块内部标签），不算未知结构。
  const KNOWN_TAGS = new Set([
    'p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'blockquote', 'ul', 'ol', 'li', 'pre', 'code',
    'em', 'i', 'strong', 'b', 'img', 'a', 'table',
    'thead', 'tbody', 'tr', 'th', 'td', 'sup', 'sub',
    'del', 's', 'strike', 'hr',
  ]);

  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    preformattedCode: true,
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
    br: '  ',
    defaultReplacement: (content, node) => {
      const tag = node.nodeName.toLowerCase();
      if (!KNOWN_TAGS.has(tag)) unknownTags.add(tag);
      return node.isBlock ? '\n\n' + content + '\n\n' : content;
    },
  });

  // 白名单链接：不在白名单内的 href 降级为纯文本，并记录中文警告。
  turndown.addRule('inkSafeLink', {
    filter: (node) => node.nodeName === 'A' && node.getAttribute('href'),
    replacement: (content, node) => {
      const href = node.getAttribute('href');
      if (isAllowedHref(href)) {
        return `[${content}](${escapeHref(href)})`;
      }
      warnings.push(`链接地址协议不受支持，已降级为纯文本：${href}`);
      return content;
    },
  });

  // 图片占位：mammoth 侧只计数、不读取字节；这里把 alt 中的占位说明写成可见文字。
  turndown.addRule('inkImage', {
    filter: 'img',
    replacement: (content, node) => {
      const alt = node.getAttribute('alt') || 'Word 图片';
      return `\n\n> [${alt}]\n\n`;
    },
  });

  // 删除线：del / s / strike → ~~文字~~
  turndown.addRule('inkStrikethrough', {
    filter: ['del', 's', 'strike'],
    replacement: (content) => (content.trim() ? `~~${content}~~` : ''),
  });

  // 上下标：Markdown 无原生语法，降级为纯文本保留内容，并提示一次以免静默丢失语义。
  let warnedScript = false;
  const warnScript = () => {
    if (warnedScript) return;
    warnedScript = true;
    warnings.push('上标 / 下标在 Markdown 中无原生语法，已降级为纯文本');
  };
  turndown.addRule('inkSuperscript', { filter: 'sup', replacement: (content) => { warnScript(); return content; } });
  turndown.addRule('inkSubscript', { filter: 'sub', replacement: (content) => { warnScript(); return content; } });

  // GFM 表格：首行作为表头，其余作为表体。
  turndown.addRule('inkTable', {
    filter: 'table',
    replacement: (content, node) => {
      const rows = Array.from(node.querySelectorAll('tr'));
      if (!rows.length) return content;
      const matrix = rows.map((tr) =>
        Array.from(tr.querySelectorAll('th, td')).map((cell) => cellText(cell.textContent))
      );
      const colCount = Math.max(0, ...matrix.map((row) => row.length));
      const pad = (row) => Array.from({ length: colCount }, (_, i) => row[i] || '');
      const renderRow = (row) => `| ${pad(row).join(' | ')} |`;
      const separator = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      const header = matrix[0];
      const body = matrix.slice(1);
      return `\n\n${renderRow(header)}\n${separator}\n${body.map(renderRow).join('\n')}\n\n`;
    },
  });

  // 明确剥离与正文无关、且不应出现在 Markdown 里的标签；未知元素默认降级为纯文本。
  turndown.remove(['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'form', 'button']);

  turndown._unknownTags = unknownTags;
  return turndown;
}

// 把 .docx 字节转换为纯文本 Markdown。
// 返回 { markdown, warnings, images }；失败抛中文 Error，不假称成功。
async function docxBufferToMarkdown(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer)) throw new Error('输入不是有效的文件字节（Buffer）');
  if (buffer.length === 0) throw new Error('文件内容为空，无法导入');
  if (buffer.length > DOCX_MAX_BYTES) throw new Error('文件超过 10 MB 限制');

  // 先做 ZIP 结构与膨胀检查，避免恶意压缩包在解析阶段落地解压。
  const inspected = inspectDocxBuffer(buffer);
  if (inspected.entries > DOCX_MAX_ENTRIES) {
    throw new Error(`压缩包内文件条目过多（上限 ${DOCX_MAX_ENTRIES}），已拒绝导入`);
  }
  if (inspected.uncompressedBytes > DOCX_MAX_UNCOMPRESSED_BYTES) {
    throw new Error('压缩包解压后体积过大（上限 64 MB），已拒绝导入');
  }

  const warnings = [];
  let imageCount = 0;

  // 自定义图片转换器：只计数、产出占位属性，绝不读取字节、不生成 base64、不写文件。
  const convertImage = mammoth.images.imgElement(() => {
    imageCount += 1;
    return { alt: `Word 图片 ${imageCount} 未导入` };
  });

  const mammothOptions = {
    convertImage,
    // 把按「代码」样式排版的段落映射为 pre > code，交给 turndown 生成围栏代码块。
    styleMap: [
      "p[style-name='Code'] => pre > code",
      "r[style-name='Code'] => code",
    ],
  };

  let result;
  try {
    result = await mammoth.convertToHtml({ buffer }, mammothOptions);
  } catch (error) {
    throw new Error(`无法解析 .docx 内容：${error.message}`);
  }

  // mammoth 原始消息语言不保证中文，统一加中文来源前缀，不把内部文案裸直出给用户；
  // 原文保留在包装内仅供排查，模块自产的提示仍使用既有中文文案。
  for (const message of result.messages || []) {
    const raw = message.message || '未提供详情';
    const label = message.type === 'error' ? 'Word 解析错误提示' : 'Word 解析提示';
    warnings.push(`${label}：${raw}`);
  }

  const turndown = buildTurndown(warnings);
  let markdown = turndown.turndown(result.value || '');
  for (const tag of turndown._unknownTags) {
    warnings.push(`文档包含不支持的结构 <${tag}>，已按纯文本处理`);
  }

  // CRLF 归一为 LF，去掉行尾空白，压缩多余空行。
  markdown = markdown
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (imageCount > 0) {
    warnings.push(`已跳过 ${imageCount} 张 Word 图片，未导入到 Markdown`);
  }

  return { markdown, warnings, images: imageCount };
}

module.exports = {
  DOCX_MAX_BYTES,
  DOCX_MAX_UNCOMPRESSED_BYTES,
  DOCX_MAX_ENTRIES,
  inspectDocxBuffer,
  docxBufferToMarkdown,
};
