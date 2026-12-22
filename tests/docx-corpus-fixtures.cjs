'use strict';

// Word 编辑器真实语料夹具：用 docx 库生成中文公文、简历、合同、复杂表格、图文混排、
// 公式、页眉页脚目录与修订批注样本；供无界面往返测试与桌面 e2e 共用。
// 每个夹具返回 { name, build: async () => Uint8Array, expect: {...} }。

const {
  AlignmentType, BorderStyle, CommentRangeEnd, CommentRangeStart, CommentReference,
  DeletedTextRun, Document, ExternalHyperlink, Footer, Header, HeadingLevel, ImageRun,
  InsertedTextRun, Math, MathRun, PageNumber, Packer, Paragraph, ShadingType, Table, TableCell,
  TableOfContents, TableRow, TextRun, WidthType,
} = require('docx');

// 1×1 透明 PNG，用于验证图片部件在编辑保存前后不丢失。
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const border = { style: BorderStyle.SINGLE, size: 4, color: '999999' };
const cellBorders = { top: border, bottom: border, left: border, right: border };

function statusBar(text, author, date, revisionId) {
  return new InsertedTextRun({ id: revisionId, author, date, text });
}

const FIXTURES = [
  {
    name: '中文公文-通知',
    build: () => new Document({
      creator: 'ink-leaf corpus',
      title: '关于开展年度档案整理工作的通知',
      sections: [{
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, alignment: AlignmentType.CENTER, children: [new TextRun({ text: '关于开展年度档案整理工作的通知', font: '方正小标宋简体', size: 36 })] }),
          new Paragraph({ alignment: AlignmentType.LEFT, children: [new TextRun({ text: '各科室、各直属单位：', font: '仿宋', size: 28 })] }),
          new Paragraph({ firstLine: 480, children: [new TextRun({ text: '为进一步规范年度档案管理，提升档案利用效率，经研究决定开展年度档案整理工作。现将有关事项通知如下。', font: '仿宋', size: 28 })] }),
          new Paragraph({ firstLine: 480, children: [new TextRun({ text: '一、整理范围', font: '黑体', size: 28 })] }),
          new Paragraph({ firstLine: 480, children: [new TextRun({ text: '本单位本年度形成的文书、会计、照片及电子档案，均纳入本次整理范围。', font: '仿宋', size: 28 })] }),
          new Paragraph({ firstLine: 480, children: [new TextRun({ text: '二、时间安排', font: '黑体', size: 28 })] }),
          new Paragraph({ firstLine: 480, children: [new TextRun({ text: '自即日起至十二月底，分动员部署、自查整理、检查验收三个阶段推进。', font: '仿宋', size: 28 })] }),
          new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: '综合办公室', font: '仿宋', size: 28 })] }),
          new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: '2026年12月22日', font: '仿宋', size: 28 })] }),
        ],
      }],
    }),
    expect: {
      textIncludes: ['各科室、各直属单位', '为进一步规范年度档案管理', '综合办公室', '2026年12月22日'],
      parts: ['word/document.xml', 'word/styles.xml'],
      xml: [],
    },
  },
  {
    name: '个人简历',
    build: () => new Document({
      creator: 'ink-leaf corpus',
      title: '个人简历',
      sections: [{
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: '张明 · 前端开发工程师', font: 'Microsoft YaHei', size: 32 })] }),
          new Paragraph({ children: [new TextRun({ text: '电话：138-0000-0000　邮箱：', font: 'Microsoft YaHei' }), new ExternalHyperlink({ link: 'mailto:zhangming@example.com', children: [new TextRun({ text: 'zhangming@example.com', style: 'Hyperlink' })] })] }),
          new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('教育经历')] }),
          new Paragraph({ bullet: { level: 0 }, children: [new TextRun('聊城大学 · 计算机科学与技术 · 本科 · 2022-2026')] }),
          new Paragraph({ bullet: { level: 0 }, children: [new TextRun('主修课程：数据结构、计算机网络、操作系统、数据库原理')] }),
          new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('项目经历')] }),
          new Paragraph({ bullet: { level: 0 }, children: [new TextRun('墨页：本地优先 Markdown 编辑器，负责编辑器内核与导出管线')] }),
          new Paragraph({ bullet: { level: 0 }, children: [new TextRun('成绩管理平台：基于 Vue 与 Spring Boot 的校内教务系统')] }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({ children: [new TableCell({ children: [new Paragraph('技能')] }), new TableCell({ children: [new Paragraph('熟练度')] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph('JavaScript / TypeScript')] }), new TableCell({ children: [new Paragraph('熟练')] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph('Vue / Node.js')] }), new TableCell({ children: [new Paragraph('熟练')] })] }),
            ],
          }),
        ],
      }],
    }),
    expect: {
      textIncludes: ['张明 · 前端开发工程师', '聊城大学', '墨页：本地优先 Markdown 编辑器', 'JavaScript / TypeScript', '熟练'],
      parts: ['word/document.xml'],
      xml: [{ part: 'word/document.xml', needle: 'w:hyperlink' }, { part: 'word/_rels/document.xml.rels', needle: 'mailto:zhangming@example.com' }],
    },
  },
  {
    name: '技术服务合同',
    build: () => new Document({
      creator: 'ink-leaf corpus',
      title: '技术服务合同',
      sections: [{
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, alignment: AlignmentType.CENTER, children: [new TextRun({ text: '技术服务合同', bold: true, size: 36 })] }),
          new Paragraph({ children: [new TextRun({ text: '甲方（委托方）：', bold: true }), new TextRun('星河科技有限公司')] }),
          new Paragraph({ children: [new TextRun({ text: '乙方（受托方）：', bold: true }), new TextRun('墨页软件工作室')] }),
          new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: '第一条 服务内容', bold: true })] }),
          new Paragraph({ indent: { firstLine: 480 }, children: [new TextRun('乙方为甲方提供文档编辑器的定制开发、部署上线与一年期技术支持服务。')] }),
          new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: '第二条 服务费用', bold: true })] }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({ children: [new TableCell({ borders: cellBorders, children: [new Paragraph('阶段')] }), new TableCell({ borders: cellBorders, children: [new Paragraph('金额（元）')] }), new TableCell({ borders: cellBorders, children: [new Paragraph('说明')] })] }),
              new TableRow({ children: [new TableCell({ borders: cellBorders, children: [new Paragraph('首付款')] }), new TableCell({ borders: cellBorders, children: [new Paragraph('30,000')] }), new TableCell({ borders: cellBorders, children: [new Paragraph('合同签订后 5 个工作日内')] })] }),
              new TableRow({ children: [new TableCell({ borders: cellBorders, children: [new Paragraph('尾款')] }), new TableCell({ borders: cellBorders, children: [new Paragraph('20,000')] }), new TableCell({ borders: cellBorders, children: [new Paragraph('验收合格后 10 个工作日内')] })] }),
            ],
          }),
          new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: '第三条 违约责任', bold: true })] }),
          new Paragraph({ indent: { firstLine: 480 }, children: [new TextRun('任何一方未按约定履行义务的，应赔偿由此给对方造成的直接经济损失。')] }),
          new Paragraph({ spacing: { before: 400 }, children: [new TextRun('甲方盖章：＿＿＿＿＿＿　　乙方盖章：＿＿＿＿＿＿')] }),
          new Paragraph({ children: [new TextRun('签订日期：2026 年 12 月 22 日')] }),
        ],
      }],
    }),
    expect: {
      textIncludes: ['技术服务合同', '星河科技有限公司', '墨页软件工作室', '30,000', '第三条 违约责任'],
      parts: ['word/document.xml'],
      xml: [{ part: 'word/document.xml', needle: '首付款' }],
    },
  },
  {
    name: '复杂表格',
    build: () => new Document({
      creator: 'ink-leaf corpus',
      title: '季度销售汇总',
      sections: [{
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('季度销售汇总')] }),
          new Paragraph('下表包含合并表头、纵向合并与单元格底纹。'),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                tableHeader: true,
                children: [
                  new TableCell({ borders: cellBorders, columnSpan: 2, shading: { type: ShadingType.CLEAR, fill: 'D9E2F3' }, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '区域与负责人', bold: true })] })] }),
                  new TableCell({ borders: cellBorders, rowSpan: 2, shading: { type: ShadingType.CLEAR, fill: 'D9E2F3' }, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '季度合计', bold: true })] })] }),
                ],
              }),
              new TableRow({
                children: [
                  new TableCell({ borders: cellBorders, children: [new Paragraph('区域')] }),
                  new TableCell({ borders: cellBorders, children: [new Paragraph('负责人')] }),
                ],
              }),
              new TableRow({
                children: [
                  new TableCell({ borders: cellBorders, children: [new Paragraph('华东')] }),
                  new TableCell({ borders: cellBorders, children: [new Paragraph('李华')] }),
                  new TableCell({ borders: cellBorders, children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun('1,280,000')] })] }),
                ],
              }),
              new TableRow({
                children: [
                  new TableCell({ borders: cellBorders, children: [new Paragraph('华北')] }),
                  new TableCell({ borders: cellBorders, children: [new Paragraph('王芳')] }),
                  new TableCell({ borders: cellBorders, children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun('980,500')] })] }),
                ],
              }),
            ],
          }),
        ],
      }],
    }),
    expect: {
      textIncludes: ['季度销售汇总', '区域与负责人', '华东', '李华', '1,280,000', '华北'],
      parts: ['word/document.xml'],
      xml: [{ part: 'word/document.xml', needle: 'gridSpan' }, { part: 'word/document.xml', needle: 'vMerge' }],
    },
  },
  {
    name: '图文混排',
    build: () => new Document({
      creator: 'ink-leaf corpus',
      title: '图文混排样例',
      sections: [{
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('图文混排样例')] }),
          new Paragraph('这段正文包含加粗、斜体与下划线：'),
          new Paragraph({ children: [new TextRun({ text: '加粗文字', bold: true }), new TextRun('，'), new TextRun({ text: '斜体文字', italics: true }), new TextRun('，'), new TextRun({ text: '下划线文字', underline: {} })] }),
          new Paragraph({ children: [new ImageRun({ data: TINY_PNG, transformation: { width: 32, height: 32 } }), new TextRun('  图 1：示例图片')] }),
          new Paragraph({ children: [new TextRun('参考链接：'), new ExternalHyperlink({ link: 'https://example.com/docs', children: [new TextRun({ text: '示例文档', style: 'Hyperlink' })] })] }),
          new Paragraph('结尾段落用于确认编辑后的内容与图片、链接一并保留。'),
        ],
      }],
    }),
    expect: {
      textIncludes: ['图文混排样例', '加粗文字', '斜体文字', '图 1：示例图片', '示例文档', '结尾段落'],
      parts: ['word/document.xml', 'word/media/image1.png'],
      xml: [{ part: 'word/document.xml', needle: 'w:drawing' }, { part: 'word/document.xml', needle: 'r:embed' }],
    },
  },
  {
    name: '数学公式',
    build: () => new Document({
      creator: 'ink-leaf corpus',
      title: '勾股定理说明',
      sections: [{
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('勾股定理说明')] }),
          new Paragraph('直角三角形两直角边的平方和等于斜边的平方：'),
          new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'a² + b² = c²', font: 'Cambria Math', size: 28 })] }),
          new Paragraph({ alignment: AlignmentType.CENTER, children: [new Math({ children: [new MathRun('E = mc^2')] })] }),
          new Paragraph('公式下方继续保留中文正文，用于确认公式对象在编辑保存后仍存在。'),
        ],
      }],
    }),
    expect: {
      textIncludes: ['勾股定理说明', '直角三角形两直角边', '公式下方继续保留中文正文'],
      parts: ['word/document.xml'],
      xml: [{ part: 'word/document.xml', needle: 'm:oMath' }],
    },
  },
  {
    name: '页眉页脚目录',
    build: () => new Document({
      creator: 'ink-leaf corpus',
      title: '年度工作报告',
      sections: [{
        headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun('墨页年度工作报告 · 内部资料')] })] }) },
        footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ['第 ', PageNumber.CURRENT, ' 页'] })] })] }) },
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, alignment: AlignmentType.CENTER, children: [new TextRun('年度工作报告')] }),
          new TableOfContents('目录', { hyperlink: true, headingStyleRange: '1-2' }),
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('一、工作回顾')] }),
          new Paragraph('本年度完成编辑器内核重构、导出管线统一与桌面端安全加固。'),
          new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('（一）产品进展')] }),
          new Paragraph('桌面端新增 Word 文档基础编辑窗口，支持离线打开与保存。'),
          new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('（二）质量建设')] }),
          new Paragraph('自动化测试覆盖核心流程，并补充真实文档语料回归。'),
        ],
      }],
    }),
    expect: {
      textIncludes: ['年度工作报告', '一、工作回顾', '（一）产品进展', '自动化测试覆盖核心流程'],
      parts: ['word/document.xml', 'word/header1.xml', 'word/footer1.xml'],
      xml: [
        { part: 'word/header1.xml', needle: '墨页年度工作报告 · 内部资料' },
        { part: 'word/footer1.xml', needle: 'PAGE' },
        { part: 'word/document.xml', needle: 'TOC' },
      ],
    },
  },
  {
    name: '修订与批注',
    build: () => new Document({
      creator: 'ink-leaf corpus',
      title: '修订与批注样例',
      comments: {
        children: [
          { id: 0, initials: '审', author: '审阅人', date: new Date('2026-12-22T09:00:00Z'), children: [new Paragraph('请核对付款节点与金额。')] },
        ],
      },
      sections: [{
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('修订与批注样例')] }),
          new Paragraph({ children: [
            new TextRun('原句：合同总价为'),
            new DeletedTextRun({ id: 101, author: '审阅人', date: new Date('2026-12-22T09:00:00Z'), text: '人民币拾万元' }),
            statusBar('人民币壹拾贰万元整', '审阅人', new Date('2026-12-22T09:00:00Z'), 102),
            new TextRun('。'),
          ] }),
          new Paragraph({ children: [
            new CommentRangeStart(0),
            new TextRun('付款节点为验收合格后十个工作日内。'),
            new CommentRangeEnd(0),
            new CommentReference(0),
          ] }),
          new Paragraph('批注与修订内容之外的正文应保持不变。'),
        ],
      }],
    }),
    expect: {
      textIncludes: ['修订与批注样例', '付款节点为验收合格后十个工作日内', '批注与修订内容之外的正文应保持不变'],
      parts: ['word/document.xml', 'word/comments.xml'],
      xml: [
        { part: 'word/document.xml', needle: '<w:ins ' },
        { part: 'word/document.xml', needle: '<w:del ' },
        { part: 'word/comments.xml', needle: '请核对付款节点与金额' },
      ],
    },
  },
];

async function buildFixture(fixture) {
  const doc = fixture.build();
  return new Uint8Array(await Packer.toBuffer(doc));
}

module.exports = { FIXTURES, buildFixture, TINY_PNG };