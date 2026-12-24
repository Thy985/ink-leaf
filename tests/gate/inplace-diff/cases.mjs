// WP-C 就地编辑 diff 断言用例集（M1–M5 已落地的就地编辑面）。
//
// 每个用例：
//   before        喂入真实页面的原始 Markdown；
//   expectedAfter 用例显式给出的预期源码（逐字节比对）；
//   editedMatch   预期被编辑的块谓词（其余块摘要必须不变）；
//   edit          在真实编辑器上执行的就地编辑动作（经 Playwright 驱动真实页面）。
//
// 断言三件事由 harness.analyzeInplaceEdit 统一执行：变更行 ∈ 预期集合；集合外逐字节未变；
// 未编辑块 digest 不变。发现幽灵重排时不得放宽本文件的预期去迁就。

import {
  clickCell,
  caretAtCellEnd,
  tableCommand,
  focusBlockEnd,
  selectHtmlEditorText,
} from './harness.mjs';

const T = (rows) => rows.join('\n');

// ---------------------------------------------------------------------------
// 表格（M1 表格纯模型 / M2 WYSIWYG 切片 / M3 结构命令与活动态装饰）
// ---------------------------------------------------------------------------

const tableWrapper = (tableLines) => T([
  '# 文档标题',
  '',
  '前置段落，用来核对未编辑块的摘要不变。',
  '',
  ...tableLines,
  '',
  '后置段落。',
]);

export const cases = [
  {
    name: '表格-数据格改字',
    surface: 'table-cell',
    before: tableWrapper([
      '| A | B | C |',
      '| :--- | :---: | ---: |',
      '| 一 | 二 | 三 |',
    ]),
    expectedAfter: tableWrapper([
      '| A | B | C |',
      '| :--- | :---: | ---: |',
      '| 一 | 二X | 三 |',
    ]),
    editedMatch: (b) => b.type === 'table',
    edit: async (ctx) => {
      await clickCell(ctx.page, 1, 1);
      await caretAtCellEnd(ctx.page);
      await ctx.page.keyboard.insertText('X');
      await ctx.page.waitForTimeout(60);
    },
  },

  {
    name: '表格-表头格改字',
    surface: 'table-cell-header',
    before: tableWrapper([
      '| A | B | C |',
      '| --- | --- | --- |',
      '| 1 | 2 | 3 |',
    ]),
    expectedAfter: tableWrapper([
      '| A头 | B | C |',
      '| --- | --- | --- |',
      '| 1 | 2 | 3 |',
    ]),
    editedMatch: (b) => b.type === 'table',
    edit: async (ctx) => {
      await clickCell(ctx.page, 0, 0);
      await caretAtCellEnd(ctx.page);
      await ctx.page.keyboard.insertText('头');
      await ctx.page.waitForTimeout(60);
    },
  },

  {
    name: '表格-下方插行',
    surface: 'table-row-insert',
    before: tableWrapper([
      '| A | B | C |',
      '| :--- | :---: | ---: |',
      '| 一 | 二 | 三 |',
    ]),
    expectedAfter: tableWrapper([
      '| A | B | C |',
      '| :--- | :---: | ---: |',
      '| 一 | 二 | 三 |',
      '|  |  |  |',
    ]),
    editedMatch: (b) => b.type === 'table',
    edit: async (ctx) => {
      await clickCell(ctx.page, 1, 1);
      await tableCommand(ctx.page, 'row-below');
    },
  },

  {
    name: '表格-删除行',
    surface: 'table-row-delete',
    before: tableWrapper([
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '| 3 | 4 |',
    ]),
    expectedAfter: tableWrapper([
      '| A | B |',
      '| --- | --- |',
      '| 3 | 4 |',
    ]),
    editedMatch: (b) => b.type === 'table',
    edit: async (ctx) => {
      await clickCell(ctx.page, 1, 0);
      await tableCommand(ctx.page, 'row-delete');
    },
  },

  {
    name: '表格-右侧插列',
    surface: 'table-col-insert',
    before: tableWrapper([
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
    ]),
    expectedAfter: tableWrapper([
      '| A |  | B |',
      '| --- | --- | --- |',
      '| 1 |  | 2 |',
    ]),
    editedMatch: (b) => b.type === 'table',
    edit: async (ctx) => {
      await clickCell(ctx.page, 1, 0);
      await tableCommand(ctx.page, 'col-right');
    },
  },

  {
    name: '表格-删除列',
    surface: 'table-col-delete',
    before: tableWrapper([
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
    ]),
    expectedAfter: tableWrapper([
      '| A |',
      '| --- |',
      '| 1 |',
    ]),
    editedMatch: (b) => b.type === 'table',
    edit: async (ctx) => {
      await clickCell(ctx.page, 1, 1);
      await tableCommand(ctx.page, 'col-delete');
    },
  },

  {
    name: '表格-列对齐切换',
    surface: 'table-align-cycle',
    before: tableWrapper([
      '| A | B | C |',
      '| --- | --- | --- |',
      '| 1 | 2 | 3 |',
    ]),
    expectedAfter: tableWrapper([
      '| A | B | C |',
      '| --- | :--- | --- |',
      '| 1 | 2 | 3 |',
    ]),
    editedMatch: (b) => b.type === 'table',
    edit: async (ctx) => {
      await clickCell(ctx.page, 1, 1);
      await tableCommand(ctx.page, 'align-cycle');
    },
  },

  {
    name: '表格-末行 Enter 补空行',
    surface: 'table-enter-row',
    before: tableWrapper([
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
    ]),
    expectedAfter: tableWrapper([
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '|  |  |',
    ]),
    editedMatch: (b) => b.type === 'table',
    edit: async (ctx) => {
      await clickCell(ctx.page, 1, 0);
      await ctx.page.keyboard.press('Enter');
      await ctx.page.waitForTimeout(60);
    },
  },

  // -------------------------------------------------------------------------
  // 代码块（M5 代码/公式/HTML 块就地编辑）
  // -------------------------------------------------------------------------

  {
    name: '代码块-正文改字',
    surface: 'code-block',
    before: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '```js',
      'const x = 1;',
      '```',
      '',
      '后置段落。',
    ]),
    expectedAfter: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '```js',
      'const x = 1; // ok',
      '```',
      '',
      '后置段落。',
    ]),
    editedMatch: (b) => b.type === 'code',
    edit: async (ctx) => {
      await ctx.page.locator('.block.code .code-editor').click();
      await ctx.page.waitForTimeout(100);
      await ctx.page.keyboard.press('End');
      await ctx.page.keyboard.type(' // ok');
      await ctx.page.waitForTimeout(120);
    },
  },

  {
    name: '代码块-换行缩进新增一行',
    surface: 'code-block-new-line',
    before: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '```js',
      'const x = 1;',
      '```',
      '',
      '后置段落。',
    ]),
    expectedAfter: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '```js',
      'const x = 1;',
      '  const y = 2;',
      '```',
      '',
      '后置段落。',
    ]),
    editedMatch: (b) => b.type === 'code',
    edit: async (ctx) => {
      await ctx.page.locator('.block.code .code-editor').click();
      await ctx.page.waitForTimeout(80);
      await ctx.page.keyboard.press('End');
      await ctx.page.keyboard.press('Enter');
      await ctx.page.keyboard.press('Tab');
      await ctx.page.keyboard.type('const y = 2;');
      await ctx.page.waitForTimeout(120);
    },
  },

  // -------------------------------------------------------------------------
  // 公式块（M5）
  // -------------------------------------------------------------------------

  {
    name: '公式块-正文改字（$$）',
    surface: 'math-block',
    before: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '$$',
      'x^2',
      '$$',
      '',
      '后置段落。',
    ]),
    expectedAfter: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '$$',
      'x^2+1',
      '$$',
      '',
      '后置段落。',
    ]),
    editedMatch: (b) => b.type === 'math',
    edit: async (ctx) => {
      await ctx.page.locator('.block.math .math-preview').click();
      await ctx.page.waitForTimeout(120);
      await ctx.page.keyboard.type('+1');
      await ctx.page.waitForTimeout(160);
    },
  },

  {
    name: '公式块-定界符保留（\\[\\]）',
    surface: 'math-block-bracket',
    before: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '\\[',
      'a+b',
      '\\]',
      '',
      '后置段落。',
    ]),
    expectedAfter: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '\\[',
      'a+b+c',
      '\\]',
      '',
      '后置段落。',
    ]),
    editedMatch: (b) => b.type === 'math',
    edit: async (ctx) => {
      await ctx.page.locator('.block.math .math-preview').click();
      await ctx.page.waitForTimeout(100);
      await ctx.page.keyboard.type('+c');
      await ctx.page.waitForTimeout(150);
    },
  },

  // -------------------------------------------------------------------------
  // HTML 块（M5，含显式源码子模式）
  // -------------------------------------------------------------------------

  {
    name: 'HTML 块-源码子模式替换文本',
    surface: 'html-block-source',
    before: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '<details>',
      '<summary>展开</summary>',
      '<p>正文 <mark>旧</mark></p>',
      '</details>',
      '',
      '后置段落。',
    ]),
    expectedAfter: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '<details>',
      '<summary>展开</summary>',
      '<p>正文 <mark>新</mark></p>',
      '</details>',
      '',
      '后置段落。',
    ]),
    editedMatch: (b) => b.type === 'html',
    edit: async (ctx) => {
      await ctx.page.locator('.block.html .block-edit-source').click();
      await ctx.page.waitForTimeout(120);
      await selectHtmlEditorText(ctx.page, '旧');
      await ctx.page.keyboard.type('新');
      await ctx.page.waitForTimeout(150);
    },
  },

  // -------------------------------------------------------------------------
  // 行内原子 / 普通段落 / 标题（M4 行内原子化 + M5 普通块就地编辑）
  // -------------------------------------------------------------------------

  {
    name: '段落-强调/行内代码/链接同行行尾输入',
    surface: 'inline-atoms-paragraph',
    before: T([
      '# 标题一',
      '',
      '段落 **粗** 与 `code` 与 [链接](https://example.com) 尾。',
      '',
      '## 标题二',
      '',
      '另一段未动。',
    ]),
    expectedAfter: T([
      '# 标题一',
      '',
      '段落 **粗** 与 `code` 与 [链接](https://example.com) 尾。！',
      '',
      '## 标题二',
      '',
      '另一段未动。',
    ]),
    editedMatch: (b) => b.type === 'paragraph' && b.raw.includes('链接'),
    edit: async (ctx) => {
      await focusBlockEnd(ctx.page, '#editor .block.paragraph .block-content');
      await ctx.page.keyboard.type('！');
      await ctx.page.waitForTimeout(100);
    },
  },

  {
    name: '强调原子-粗体内键入',
    surface: 'inline-emphasis-inside',
    before: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '**粗体** 尾字。',
      '',
      '后置段落。',
    ]),
    expectedAfter: T([
      '# 标题',
      '',
      '前置段落。',
      '',
      '**粗体内** 尾字。',
      '',
      '后置段落。',
    ]),
    editedMatch: (b) => b.type === 'paragraph' && b.raw.includes('粗体'),
    edit: async (ctx) => {
      await ctx.page.locator('#editor .block.paragraph .block-content strong').first().click();
      await ctx.page.waitForTimeout(40);
      await ctx.page.evaluate(() => {
        const strong = document.querySelector('#editor .block.paragraph strong');
        const node = strong.firstChild;
        const r = document.createRange();
        r.setStart(node, node.length);
        r.collapse(true);
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(r);
      });
      await ctx.page.waitForTimeout(40);
      await ctx.page.keyboard.insertText('内');
      await ctx.page.waitForTimeout(100);
    },
  },

  {
    name: '标题-改字',
    surface: 'heading-edit',
    before: T([
      '# 标题一',
      '',
      '未动的段落。',
    ]),
    expectedAfter: T([
      '# 标题一！',
      '',
      '未动的段落。',
    ]),
    editedMatch: (b) => b.type === 'heading',
    edit: async (ctx) => {
      await focusBlockEnd(ctx.page, '#editor .block.heading .block-content');
      await ctx.page.keyboard.type('！');
      await ctx.page.waitForTimeout(100);
    },
  },

  // -------------------------------------------------------------------------
  // 零编辑用例：进入就地编辑再退出，源码必须零 diff。
  // -------------------------------------------------------------------------

  {
    name: '零编辑-段落进入再退出',
    surface: 'zero-edit-paragraph',
    before: T([
      '# 标题',
      '',
      '段落内容，进入编辑后不输入任何字符。',
      '',
      '后置段落。',
    ]),
    expectedAfter: null,
    editedMatch: () => false,
    edit: async (ctx) => {
      await focusBlockEnd(ctx.page, '#editor .block.paragraph .block-content');
      await ctx.helpers.blur(ctx.page);
    },
  },

  {
    name: '零编辑-表格点格再失焦',
    surface: 'zero-edit-table',
    before: T([
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
    ]),
    expectedAfter: null,
    editedMatch: () => false,
    edit: async (ctx) => {
      await clickCell(ctx.page, 1, 0);
      await ctx.helpers.blur(ctx.page);
    },
  },

  {
    name: '零编辑-HTML 打开源码子模式再 Esc',
    surface: 'zero-edit-html',
    before: T([
      '<div>hello</div>',
      '',
      'after',
    ]),
    expectedAfter: null,
    editedMatch: () => false,
    edit: async (ctx) => {
      await ctx.page.locator('.block.html .block-edit-source').click();
      await ctx.page.waitForTimeout(120);
      await ctx.page.keyboard.press('Escape');
      await ctx.page.waitForTimeout(120);
    },
  },

  {
    name: '零编辑-代码块点击进入再失焦',
    surface: 'zero-edit-code',
    before: T([
      '```js',
      'const x = 1;',
      '```',
    ]),
    expectedAfter: null,
    editedMatch: () => false,
    edit: async (ctx) => {
      await ctx.page.locator('.block.code .code-editor').click();
      await ctx.page.waitForTimeout(80);
      await ctx.helpers.blur(ctx.page);
    },
  },
];
