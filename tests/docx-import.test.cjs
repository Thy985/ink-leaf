'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  Table,
  TableRow,
  TableCell,
  ExternalHyperlink,
  ImageRun,
  LevelFormat,
  AlignmentType,
} = require('docx');

const {
  DOCX_MAX_BYTES,
  DOCX_MAX_UNCOMPRESSED_BYTES,
  DOCX_MAX_ENTRIES,
  inspectDocxBuffer,
  docxBufferToMarkdown,
} = require('../desktop/docx-import.cjs');

// 1×1 透明 PNG，仅用于夹具中嵌入一张图片，验证图片占位与计数。
const PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

// 手工拼装最小 ZIP：只构造本地文件头、中央目录记录与 EOCD，便于制造
// 「声明解压大小超限」与「条目数超限」两类 zip bomb 夹具，不实际解压。
function buildZip(entries) {
  const localRecords = [];
  let offset = 0;
  entries.forEach((entry, index) => {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(2, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // 存储，不压缩
    local.writeUInt32LE(0, 14); // crc32
    local.writeUInt32LE(entry.compressedSize, 18);
    local.writeUInt32LE(entry.uncompressedSize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    localRecords.push({ buf: local, offset, nameLen: nameBuf.length });
    offset += local.length;
  });

  const centralOffset = offset;
  const centralChunks = [];
  entries.forEach((entry, index) => {
    const record = localRecords[index];
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(2, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(entry.compressedSize, 20);
    central.writeUInt32LE(entry.uncompressedSize, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(record.offset, 42);
    nameBuf.copy(central, 46);
    centralChunks.push(central);
  });

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);

  return Buffer.concat([...localRecords.map((r) => r.buf), ...centralChunks, eocd]);
}

function makeFixtureDocx() {
  const doc = new Document({
    styles: {
      paragraphStyles: [
        { id: 'Code', name: 'Code', run: { font: 'Consolas' } },
        { id: 'MysteryStyle', name: 'Mystery Style', run: { font: 'Consolas' } },
      ],
    },
    numbering: {
      config: [
        {
          reference: 'order-list',
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: '%1.',
              alignment: AlignmentType.START,
              style: { paragraph: {} },
            },
          ],
        },
      ],
    },
    sections: [
      {
        children: [
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [new TextRun('墨页示例标题')],
          }),
          new Paragraph({
            children: [
              new TextRun('普通段落，'),
              new TextRun({ text: '加粗', bold: true }),
              new TextRun({ text: '与斜体', italics: true }),
            ],
          }),
          new Paragraph({
            bullet: { level: 0 },
            children: [new TextRun('无序列表第一项')],
          }),
          new Paragraph({
            bullet: { level: 1 },
            children: [new TextRun('嵌套子项')],
          }),
          new Paragraph({
            bullet: { level: 0 },
            children: [new TextRun('无序列表第二项')],
          }),
          new Paragraph({
            numbering: { reference: 'order-list', level: 0 },
            children: [new TextRun('有序列表第一项')],
          }),
          new Paragraph({
            numbering: { reference: 'order-list', level: 0 },
            children: [new TextRun('有序列表第二项')],
          }),
          new Table({
            rows: [
              new TableRow({
                children: [
                  new TableCell({ children: [new Paragraph('产品')] }),
                  new TableCell({ children: [new Paragraph('价格')] }),
                ],
              }),
              new TableRow({
                children: [
                  new TableCell({ children: [new Paragraph('墨页')] }),
                  new TableCell({ children: [new Paragraph('免费')] }),
                ],
              }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: '旧方案', strike: true }),
              new TextRun(' 已废弃'),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun('水'),
              new TextRun({ text: '2', superScript: true }),
              new TextRun(' 与下标'),
              new TextRun({ text: '2', subScript: true }),
            ],
          }),
          new Paragraph({
            style: 'Code',
            children: [new TextRun('npm test')],
          }),
          // 未被导入样式表映射的段落样式，用于触发 mammoth 原始消息。
          new Paragraph({
            style: 'MysteryStyle',
            children: [new TextRun('未识别样式段落')],
          }),
          new Paragraph({
            children: [
              new ExternalHyperlink({
                link: 'https://example.com',
                children: [new TextRun('墨页官网')],
              }),
            ],
          }),
          new Paragraph({
            children: [
              new ExternalHyperlink({
                link: 'javascript:alert(1)',
                children: [new TextRun('恶意脚本链接')],
              }),
            ],
          }),
          new Paragraph({
            children: [
              new ImageRun({
                type: 'png',
                data: PNG_BUFFER,
                transformation: { width: 16, height: 16 },
              }),
            ],
          }),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}

test('拒绝非 Buffer 输入，错误为中文', async () => {
  await assert.rejects(docxBufferToMarkdown('not a buffer'), /Buffer/);
  await assert.rejects(docxBufferToMarkdown(undefined), /Buffer/);
});

test('拒绝空 buffer', async () => {
  await assert.rejects(docxBufferToMarkdown(Buffer.alloc(0)), /文件内容为空/);
});

test('拒绝非 ZIP 字节', async () => {
  await assert.rejects(docxBufferToMarkdown(Buffer.from('plain text, not a docx')), /ZIP/);
});

test('拒绝中央目录损坏的 ZIP', async () => {
  const zip = buildZip([{ name: 'a.txt', compressedSize: 0, uncompressedSize: 1 }]);
  // 把中央目录记录签名改坏，模拟损坏包。
  zip.writeUInt32LE(0x00000000, 30 + 'a.txt'.length);
  await assert.rejects(docxBufferToMarkdown(zip), /中央目录损坏/);
});

test('拒绝超过 10 MB 的文件', async () => {
  await assert.rejects(docxBufferToMarkdown(Buffer.alloc(DOCX_MAX_BYTES + 1)), /10 MB/);
});

test('拒绝声明解压大小超限的 zip bomb', async () => {
  const zip = buildZip([
    { name: 'a.txt', compressedSize: 1, uncompressedSize: DOCX_MAX_UNCOMPRESSED_BYTES + 1 },
  ]);
  const inspected = inspectDocxBuffer(zip);
  assert.equal(inspected.entries, 1);
  assert.ok(inspected.uncompressedBytes > DOCX_MAX_UNCOMPRESSED_BYTES);
  await assert.rejects(docxBufferToMarkdown(zip), /解压后体积过大/);
});

test('拒绝条目数超限的压缩包', async () => {
  const entries = Array.from({ length: DOCX_MAX_ENTRIES + 1 }, (_, i) => ({
    name: `f${i}.txt`,
    compressedSize: 0,
    uncompressedSize: 0,
  }));
  const zip = buildZip(entries);
  const inspected = inspectDocxBuffer(zip);
  assert.ok(inspected.entries > DOCX_MAX_ENTRIES);
  await assert.rejects(docxBufferToMarkdown(zip), /条目过多/);
});

test('真实 docx 转换为 Markdown：标题、段落、列表、表格、删除线、代码块、链接、图片', async () => {
  const buffer = await makeFixtureDocx();
  const inspected = inspectDocxBuffer(buffer);
  assert.ok(inspected.entries > 0);

  const result = await docxBufferToMarkdown(buffer);
  const markdown = result.markdown;

  // 标题与段落
  assert.match(markdown, /# 墨页示例标题/);
  assert.match(markdown, /普通段落，/);
  assert.match(markdown, /\*\*加粗\*\*/);

  // 嵌套/无序与有序列表
  assert.match(markdown, /- +无序列表第一项/);
  assert.match(markdown, /- +无序列表第二项/);
  assert.match(markdown, /1\. +有序列表第一项/);
  assert.match(markdown, /2\. +有序列表第二项/);
  // 嵌套子项缩进在父级列表之下
  assert.match(markdown, /\n\s+- +嵌套子项/);

  // 上下标降级为纯文本保留内容，并提示一次（不静默丢失语义）
  assert.match(markdown, /水2/);
  assert.match(markdown, /下标2/);
  assert.ok(result.warnings.some((w) => w.includes('上标 / 下标')), `应有上下标降级提示：${result.warnings.join(' | ')}`);

  // GFM 表格
  assert.match(markdown, /\| 产品 \| 价格 \|/);
  assert.match(markdown, /\| --- \| --- \|/);
  assert.match(markdown, /\| 墨页 \| 免费 \|/);

  // 删除线
  assert.match(markdown, /~~旧方案~~/);

  // 围栏代码块
  assert.match(markdown, /```\s*npm test\s*```/);

  // 白名单链接保留
  assert.match(markdown, /\[墨页官网\]\(https:\/\/example\.com\)/);

  // 非白名单协议降级为纯文本，不留 javascript: 地址
  assert.ok(!markdown.includes('javascript:'));
  assert.match(markdown, /恶意脚本链接/);

  // 图片占位与计数：不产生 base64、不写文件
  assert.match(markdown, /> \[Word 图片 1 未导入\]/);
  assert.equal(result.images, 1);
  assert.ok(!markdown.includes('base64'));

  // CRLF 归一为 LF，无 HTML 标签残留
  assert.ok(!markdown.includes('\r'));
  assert.doesNotMatch(markdown, /<\/?[a-zA-Z][^>]*>/);

  // 警告为中文，且记录了协议降级与图片跳过
  assert.ok(result.warnings.length > 0);
  for (const warning of result.warnings) {
    assert.match(warning, /[一-鿿]/);
  }
  assert.ok(result.warnings.some((w) => w.includes('协议不受支持')));
  assert.ok(result.warnings.some((w) => /跳过 1 张/.test(w)));

  // mammoth 原始消息必须带中文来源前缀，不得裸出内部文案
  const mammothWarnings = result.warnings.filter((w) =>
    w.startsWith('Word 解析提示：') || w.startsWith('Word 解析错误提示：')
  );
  assert.ok(mammothWarnings.length > 0, '应触发至少一条 mammoth 原始消息');
  for (const w of mammothWarnings) {
    assert.match(w, /^Word 解析(错误)?提示：/);
  }
});

test('inspectDocxBuffer 对非 Buffer 与空 buffer 抛中文错误', () => {
  assert.throws(() => inspectDocxBuffer('x'), /Buffer/);
  assert.throws(() => inspectDocxBuffer(Buffer.alloc(0)), /文件内容为空/);
  assert.throws(() => inspectDocxBuffer(Buffer.from('hello')), /ZIP/);
});
