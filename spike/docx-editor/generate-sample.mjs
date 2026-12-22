import { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, AlignmentType } from 'docx';
import { writeFileSync } from 'node:fs';

const doc = new Document({
  creator: 'ink-leaf spike',
  title: '墨页 DOCX 编辑验证样本',
  sections: [{
    children: [
      new Paragraph({ text: '墨页 DOCX 编辑验证样本', heading: HeadingLevel.HEADING_1 }),
      new Paragraph({
        children: [
          new TextRun({ text: '这是第一段中文正文，', font: 'Microsoft YaHei', size: 24 }),
          new TextRun({ text: '包含加粗文字', bold: true, font: 'Microsoft YaHei', size: 24 }),
          new TextRun({ text: '，用于验证中文断行、字体加载和原地编辑。', font: 'Microsoft YaHei', size: 24 }),
        ],
        alignment: AlignmentType.LEFT,
      }),
      new Paragraph({ text: '第一章 项目背景', heading: HeadingLevel.HEADING_2 }),
      new Paragraph('墨页是一个本地优先的 Markdown 编辑器。本段用于验证普通段落与撤销重做。'),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({ children: [
            new TableCell({ children: [new Paragraph('能力')] }),
            new TableCell({ children: [new Paragraph('验证结果')] }),
          ] }),
          new TableRow({ children: [
            new TableCell({ children: [new Paragraph('离线打开与编辑')] }),
            new TableCell({ children: [new Paragraph('待运行')] }),
          ] }),
        ],
      }),
      new Paragraph('页脚字段与修订批注不在本次核心验证范围内。'),
    ],
  }],
});

const buf = await Packer.toBuffer(doc);
writeFileSync(new URL('./public/sample.docx', import.meta.url), buf);
console.log('sample.docx bytes:', buf.length);
