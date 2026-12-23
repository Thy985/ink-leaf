"""M2：表格所见即所得——单元格就地编辑、结构键（Enter/Tab）与失焦渲染。

覆盖设计文档 docs/superpowers/specs/2026-12-22-wysiwyg-kernel-migration-design.md 的
表格契约 T1–T4：合法表渲染为 .table-wysiwyg 网格且点击格进入 .cell-editor；输入/粘贴走
模型并保持列数；Enter/Tab 只在栅格内移动或补合法行；边界删除不吞管道/分隔行；失焦恢复
普通 markdown-it 渲染；畸形表回退 .block-source 双态且不被结构键改写。
"""
from pathlib import Path
import json
import os
from playwright.sync_api import sync_playwright
from inktest import app_ready, load as ink_load

ROOT = Path(__file__).resolve().parents[2] / 'test-results' / 'web'
ROOT.mkdir(parents=True, exist_ok=True)
cases = []


def ok(name):
    cases.append(name)
    print('PASS', name, flush=True)


with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1440, 'height': 1040}, accept_downloads=True)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('dialog', lambda d: d.accept())
    page.goto(os.environ.get('INKSTONE_WEB_URL', 'http://127.0.0.1:4173/'))
    app_ready(page)

    def md():
        return page.evaluate('() => window.inkstone.getMarkdown()')

    def load(raw):
        ink_load(page, raw)

    def blur():
        page.locator('#status').click()
        page.wait_for_timeout(60)

    def cell(row, col):
        # render tr 顺序：thead 行 = 0，数据行 = 1..；分隔行不在 DOM 中。
        return page.locator('.table-wysiwyg tr').nth(row).locator('th,td').nth(col)

    def click_cell(row, col):
        cell(row, col).click()
        page.wait_for_timeout(60)
        assert page.locator('.cell-editor').count() == 1, '点击单元格后应恰有一个可编辑宿主'
        return page.locator('.cell-editor')

    def active_cell():
        ed = page.locator('.cell-editor')
        assert ed.count() == 1
        return (int(ed.get_attribute('data-row')), int(ed.get_attribute('data-col')))

    def caret_cell_end():
        page.evaluate('''() => {
          const el = document.querySelector('.cell-editor');
          el.focus();
          const r = document.createRange();
          r.selectNodeContents(el);
          r.collapse(false);
          const s = getSelection();
          s.removeAllRanges();
          s.addRange(r);
        }''')
        page.wait_for_timeout(40)

    def caret_cell_start():
        page.evaluate('''() => {
          const el = document.querySelector('.cell-editor');
          el.focus();
          const r = document.createRange();
          r.selectNodeContents(el);
          r.collapse(true);
          const s = getSelection();
          s.removeAllRanges();
          s.addRange(r);
        }''')
        page.wait_for_timeout(40)

    table = '| Left | Center | Right |\n| :--- | :---: | ---: |\n| **bold** | a\\|b | $x^2$ |'

    # 1. 只读渲染：保留 GFM 表格、对齐、行内格式、转义管道与公式，raw 不被改动。
    load(table); blur()
    assert page.locator('.table-wysiwyg').count() == 1
    assert page.locator('.table-preview .block-source').count() == 0
    assert page.locator('.table-wysiwyg th').nth(1).get_attribute('align') == 'center'
    assert page.locator('.table-wysiwyg th').nth(2).get_attribute('align') == 'right'
    assert page.locator('.table-wysiwyg td').nth(1).inner_text() == 'a|b'
    assert page.locator('.table-wysiwyg strong').inner_text() == 'bold'
    assert page.locator('.table-wysiwyg .katex').count() == 1
    assert md() == table
    ok('合法表只读渲染为单一表格网格且 raw 无损')

    # 2. 点格就地编辑：.cell-editor 落在被点的 td 内，输入写模型且不改列数/表头结构。
    click_cell(1, 1)
    assert active_cell() == (1, 1)
    assert page.locator('.table-wysiwyg td').nth(1).locator('.cell-editor').count() == 1
    caret_cell_end()
    page.keyboard.insert_text('X'); page.wait_for_timeout(50)
    assert md() == '| Left | Center | Right |\n| :--- | :---: | ---: |\n| **bold** | a\\|bX | $x^2$ |', repr(md())
    assert page.locator('.table-wysiwyg').count() == 1
    assert page.locator('.table-wysiwyg th').count() == 3
    assert page.locator('.table-wysiwyg td').count() == 3
    # 非编辑格里行内渲染继续存在（bold 和公式没有被整表退化成源码）。
    assert page.locator('.table-wysiwyg strong').count() == 1
    assert page.locator('.table-wysiwyg .katex').count() == 1
    ok('点击数据格进入 .cell-editor，输入只改该格且列数不变')

    # 3. 表头也可就地编辑；表头按 Enter 进入下一行同列，绝不把表头拆成两段。
    load('| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |'); blur()
    click_cell(0, 1); caret_cell_end()
    page.keyboard.insert_text('H'); page.wait_for_timeout(50)
    assert md() == '| A | BH | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |', repr(md())
    page.keyboard.press('Enter'); page.wait_for_timeout(60)
    assert active_cell() == (1, 1), active_cell()
    assert md() == '| A | BH | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |', repr(md())
    page.keyboard.insert_text('N'); page.wait_for_timeout(50)
    assert md() == '| A | BH | C |\n| --- | --- | --- |\n| 1 | 2N | 3 |', repr(md())
    ok('表头就地编辑与 Enter 下行同列，不拆表头')

    # 4. Enter 在数据行下移同列、末行补一个规范等列空行，撤销恢复原文。
    load('| A | B |\n| --- | --- |\n| 1 | 2 |'); blur()
    click_cell(1, 0); caret_cell_end()
    page.keyboard.press('Enter'); page.wait_for_timeout(60)
    assert md() == '| A | B |\n| --- | --- |\n| 1 | 2 |\n|  |  |', repr(md())
    assert active_cell() == (2, 0)
    page.keyboard.press('Control+z'); page.wait_for_timeout(60)
    assert md() == '| A | B |\n| --- | --- |\n| 1 | 2 |', repr(md())
    assert active_cell() == (1, 0), active_cell()
    # 末行末列 Enter → 补行后落在新行末列，输入直接填进该格。
    click_cell(1, 1); caret_cell_end()
    page.keyboard.press('Enter'); page.wait_for_timeout(60)
    assert active_cell() == (2, 1)
    page.keyboard.insert_text('Q'); page.wait_for_timeout(50)
    assert md() == '| A | B |\n| --- | --- |\n| 1 | 2 |\n|  | Q |', repr(md())
    ok('Enter 下移同列与末行补规范行，撤销恢复')

    # 5. 只有表头 + 分隔行时 Enter 补第一条数据行。
    load('| A | B |\n| --- | --- |'); blur()
    click_cell(0, 0)
    page.keyboard.press('Enter'); page.wait_for_timeout(60)
    assert md() == '| A | B |\n| --- | --- |\n|  |  |', repr(md())
    assert active_cell() == (1, 0)
    ok('表头后无非空数据行时 Enter 补出合法数据行')

    # 6. Tab / Shift+Tab 按栅格遍历：跳过分隔行，末格 Tab 补行，首格 Shift+Tab 不动。
    raw = '| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |'
    load(raw); blur()
    click_cell(0, 0)
    order = []
    for _ in range(5):
        page.keyboard.press('Tab'); page.wait_for_timeout(50)
        order.append(active_cell())
    assert order == [(0, 1), (0, 2), (1, 0), (1, 1), (1, 2)], order
    page.keyboard.press('Tab'); page.wait_for_timeout(60)
    assert active_cell() == (2, 0)
    assert md() == raw + '\n|  |  |  |', repr(md())
    page.keyboard.press('Control+z'); page.wait_for_timeout(60)
    assert md() == raw, repr(md())
    click_cell(0, 0)
    page.keyboard.press('Shift+Tab'); page.wait_for_timeout(50)
    assert active_cell() == (0, 0) and md() == raw
    click_cell(1, 0)
    page.keyboard.press('Shift+Tab'); page.wait_for_timeout(50)
    assert active_cell() == (0, 2), active_cell()
    ok('Tab/Shift+Tab 栅格遍历跳过分隔行，末格补行，首格不越界')

    # 7. 行内标记：活动格保留 ** 装饰；可见字符处输入仍留在粗体内；成对解包不留残星。
    strong_raw = '| A | B |\n| --- | --- |\n| **粗** | x |'
    load(strong_raw); blur()
    ed = click_cell(1, 0)
    assert ed.locator('strong').inner_text() == '粗'
    assert ed.locator('.syntax-mark').count() == 2
    assert ed.inner_text().replace(' ', '') == '**粗**', repr(ed.inner_text())
    # 光标放在粗体可见文字内部（strong 文本节点末尾）输入仍写进 ** 之间。
    page.evaluate('''() => {
      const el = document.querySelector('.cell-editor');
      const node = el.querySelector('strong').firstChild;
      const r = document.createRange();
      r.setStart(node, node.length); r.collapse(true);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }''')
    page.wait_for_timeout(40)
    page.keyboard.insert_text('体'); page.wait_for_timeout(50)
    assert md() == '| A | B |\n| --- | --- |\n| **粗体** | x |', repr(md())
    # 光标停在闭标记前 Delete：整对解包成纯文本（与段落行内标记同一语义），不留残星。
    page.keyboard.press('Delete'); page.wait_for_timeout(50)
    assert md() == '| A | B |\n| --- | --- |\n| 粗体 | x |', repr(md())
    ok('活动格保留行内标记装饰，粗体内输入与 Delete 解包不残留 **')

    # 8. 单元格边界 Backspace/Delete 无动作，不删管道/分隔行、不合并块。
    load(raw); blur()
    click_cell(0, 0); caret_cell_start()
    page.keyboard.press('Backspace'); page.wait_for_timeout(50)
    assert md() == raw, repr(md())
    click_cell(1, 2); caret_cell_end()
    page.keyboard.press('Delete'); page.wait_for_timeout(50)
    assert md() == raw, repr(md())
    assert page.locator('.table-wysiwyg').count() == 1
    ok('格首 Backspace / 格尾 Delete 不破坏表头与列管线')

    # 9. 粘贴：多行折叠为空格、未转义管道转义，仍是同一张表且可撤销。
    load('| A | B |\n| --- | --- |\n| x | y |'); blur()
    click_cell(1, 0); caret_cell_end()
    page.evaluate('''() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', '1|2\\n3');
      document.querySelector('#editor').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }''')
    page.wait_for_timeout(60)
    assert md() == '| A | B |\n| --- | --- |\n| x1\\|2 3 | y |', repr(md())
    page.keyboard.press('Control+z'); page.wait_for_timeout(60)
    assert md() == '| A | B |\n| --- | --- |\n| x | y |', repr(md())
    assert active_cell() == (1, 0), active_cell()
    ok('单元格粘贴折叠换行并转义管道，可撤销')

    # 10. 失焦/切换格/点其他块：编辑宿主退出，普通渲染与公式恢复，无残留源码视图。
    load('| A | B |\n| --- | --- |\n| **粗** | $x^2$ |'); blur()
    click_cell(1, 0)
    assert page.locator('.cell-editor strong').count() == 1
    click_cell(1, 1)
    assert active_cell() == (1, 1)
    assert page.locator('.cell-editor').count() == 1
    assert page.locator('.cell-editor .katex').count() == 1
    assert page.locator('.table-wysiwyg .katex').count() == 1
    blur()
    assert page.locator('.cell-editor').count() == 0
    assert page.locator('.table-wysiwyg strong').count() == 1
    assert page.locator('.table-wysiwyg .katex').count() == 1
    assert page.locator('.table-wysiwyg td').nth(1).locator('.katex').count() == 1
    # 编辑表后再点其他段落块：退出单元格编辑，表格继续渲染为网格。
    load('| A | B |\n| --- | --- |\n| x | y |\n\nhello'); blur()
    click_cell(1, 0); caret_cell_end()
    page.keyboard.insert_text('Q'); page.wait_for_timeout(50)
    page.locator('#editor .block').nth(1).click(); page.wait_for_timeout(60)
    assert page.locator('.cell-editor').count() == 0
    assert page.locator('.table-wysiwyg').count() == 1
    assert md() == '| A | B |\n| --- | --- |\n| xQ | y |\n\nhello', repr(md())
    ok('切换格不丢编辑宿主，失焦与点其他块恢复渲染')

    # 11. 手打三段表格：输入过程中保持源码流继续打，失焦后才渲染为 WYSIWYG 网格。
    load('')
    page.locator('#editor').click(); page.wait_for_timeout(30)
    page.keyboard.type('| 语法 | 行为 |', delay=30)
    page.keyboard.press('Enter')
    page.keyboard.type('| --- | --- |', delay=30); page.wait_for_timeout(80)
    page.keyboard.press('Enter'); page.wait_for_timeout(60)
    page.keyboard.type('| 表格 | 手打 |', delay=30); page.wait_for_timeout(80)
    typed = '| 语法 | 行为 |\n| --- | --- |\n| 表格 | 手打 |'
    assert md() == typed, repr(md())
    assert page.locator('.block-source').count() == 1, '手打过程中应保持源码双态而不是把管道吸进格内容'
    blur()
    assert md() == typed
    assert page.locator('.table-wysiwyg').count() == 1
    assert page.locator('.table-wysiwyg tr').count() == 2
    assert page.locator('.block-source').count() == 0
    ok('手打三段表格持续输入源码流，失焦渲染为 WYSIWYG 网格')

    # 12. 只读网格上全选退格：跨 contenteditable=false 表格也能清空整篇，不被静默吞掉。
    load('| A | B |\n| --- | --- |\n| x | y |'); blur()
    click_cell(1, 0)
    page.keyboard.press('Control+a'); page.wait_for_timeout(60)
    page.keyboard.press('Backspace'); page.wait_for_timeout(80)
    assert md() == '', repr(md())
    assert page.locator('.table-wysiwyg').count() == 0
    ok('跨只读表格网格全选退格可清空文档')

    # 13. 畸形表回退：markdown-it 不渲染的表继续 .block-source 双态，Tab 不乱跳，Enter 不改结构。
    bad = '| a | b |\n| --- | --- | --- |\n| 1 | 2 |'
    load(bad); blur()
    assert page.locator('.block-source').count() == 1
    assert page.locator('.table-wysiwyg').count() == 0
    # 回退双态里 .block-source 平时隐藏；按富块显式原文态约定，双击块体进入源码层。
    page.locator('.block-preview').dblclick(); page.wait_for_timeout(60)
    assert page.locator('.block-source').is_visible()
    # 畸形表内普通 Enter 不插入换行（双击块体默认落点与块尾都保持原文）。
    page.keyboard.press('Enter'); page.wait_for_timeout(50)
    assert md() == bad, repr(md())
    page.evaluate('''() => {
      const el = document.querySelector('.block-source');
      el.focus();
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }''')
    page.wait_for_timeout(40)
    page.keyboard.press('Enter'); page.wait_for_timeout(50)
    assert md() == bad, repr(md())
    page.keyboard.press('Tab'); page.wait_for_timeout(50)
    assert md() == bad, repr(md())
    assert page.locator('.block-source').count() == 1 and page.locator('.table-wysiwyg').count() == 0
    ok('畸形表回退源码双态且 Enter/Tab 不改写结构')

    # 14. 查找跳转命中表格格：自动进格，合法表不退回源码双态。
    load('| A | B |\n| --- | --- |\n| 苹果 | 香蕉 |\n\n正文'); blur()
    page.locator('#find-toggle').click()
    page.locator('#find-input').fill('苹果'); page.wait_for_timeout(80)
    page.locator('#find-next').click(); page.wait_for_timeout(100)
    assert active_cell() == (1, 0), active_cell()
    assert page.locator('.table-wysiwyg').count() == 1 and page.locator('.block-source').count() == 0
    page.locator('#find-input').fill('香蕉'); page.wait_for_timeout(80)
    page.locator('#find-next').click(); page.wait_for_timeout(100)
    assert active_cell() == (1, 1), active_cell()
    page.locator('#find-close').click(); page.wait_for_timeout(40)
    ok('查找跳转命中表格格自动进入编辑格')

    # 15. 源码视图往返（表格为首块、光标在偏移 0）：返回编辑后仍是 WYSIWYG 网格并进格。
    raw_src = '| A | B |\n| --- | --- |\n| x | y |'
    load(raw_src)
    page.locator('#source-toggle').click(); page.wait_for_timeout(80)
    page.locator('#source-toggle').click(); page.wait_for_timeout(120)
    assert page.locator('.table-wysiwyg').count() == 1
    assert page.locator('.block-source').count() == 0
    assert active_cell() == (0, 0), active_cell()
    assert md() == raw_src, repr(md())
    ok('源码视图往返后合法表保持 WYSIWYG 网格并自动进格')

    # 16. IME：组合中不写模型，提交后单次写格；组合中失焦收掉编辑格且后续输入可用。
    load('| A | B |\n| --- | --- |\n| | y |'); blur()
    click_cell(1, 0)  # 空格的真实落点在 filler BR 之前，不额外用 Range 挪到 BR 之后
    cdp = page.context.new_cdp_session(page)
    cdp.send('Input.imeSetComposition', {'text': 'pin', 'selectionStart': 3, 'selectionEnd': 3})
    page.wait_for_timeout(80)
    assert md() == '| A | B |\n| --- | --- |\n| | y |', repr(md())
    cdp.send('Input.insertText', {'text': '拼'}); page.wait_for_timeout(120)
    assert md() == '| A | B |\n| --- | --- |\n| 拼 | y |', repr(md())
    assert active_cell() == (1, 0), active_cell()
    cdp.send('Input.imeSetComposition', {'text': 'hao', 'selectionStart': 3, 'selectionEnd': 3})
    page.wait_for_timeout(80)
    blur()
    assert page.locator('.cell-editor').count() == 0
    assert page.locator('.table-wysiwyg').count() == 1
    assert md() == '| A | B |\n| --- | --- |\n| 拼 | y |', repr(md())
    click_cell(1, 1); caret_cell_end()
    page.keyboard.insert_text('Z'); page.wait_for_timeout(80)
    assert md() == '| A | B |\n| --- | --- |\n| 拼 | yZ |', repr(md())
    cdp.detach()
    ok('表格单元格 IME 提交写格，组合中失焦清理编辑格')

    # 17. 转义管道格不被当列分隔：Tab/Shift+Tab 正常遍历，raw 不变。
    esc_raw = '| A | B |\n| --- | --- |\n| a\\|b | c |'
    load(esc_raw); blur()
    click_cell(1, 0)
    assert page.locator('.table-wysiwyg th').count() == 2
    assert page.locator('.table-wysiwyg td').count() == 2
    page.keyboard.press('Tab'); page.wait_for_timeout(60)
    assert active_cell() == (1, 1), active_cell()
    assert md() == esc_raw, repr(md())
    page.keyboard.press('Shift+Tab'); page.wait_for_timeout(60)
    assert active_cell() == (1, 0), active_cell()
    assert md() == esc_raw, repr(md())
    ok('转义管道格 Tab 遍历保持列数与原表')

    # 18. 工具栏缩进按钮委托为栅格导航；合法表双击不进入整块源码态。
    bar_raw = '| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |'
    load(bar_raw); blur()
    click_cell(0, 0)
    page.evaluate("() => document.querySelector('[data-command=indent]').click()")
    page.wait_for_timeout(80)
    assert active_cell() == (0, 1), active_cell()
    assert md() == bar_raw, repr(md())
    page.evaluate("() => document.querySelector('[data-command=outdent]').click()")
    page.wait_for_timeout(80)
    assert active_cell() == (0, 0), active_cell()
    assert md() == bar_raw, repr(md())
    blur()
    page.locator('.table-wysiwyg td').nth(0).dblclick(); page.wait_for_timeout(100)
    assert page.locator('.block-source').count() == 0
    assert page.locator('.table-wysiwyg').count() == 1 and page.locator('.cell-editor').count() == 1
    assert md() == bar_raw, repr(md())
    ok('工具栏缩进按钮栅格导航，合法表双击不进源码态')

    # 19. 单元格内一次粘贴多张图片：引用间用空格而非 \n\n，表格行不被撑断。
    load('| A | B |\n| --- | --- |\n| x | y |'); blur()
    click_cell(1, 0); caret_cell_end()
    page.evaluate('''() => {
      const dt = new DataTransfer();
      const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      dt.items.add(new File([bytes], 'a.png', { type: 'image/png' }));
      dt.items.add(new File([bytes], 'b.png', { type: 'image/png' }));
      document.querySelector('#editor').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }''')
    for _ in range(40):
        if md().count('![粘贴图片](data:image/png;base64,') == 2: break
        page.wait_for_timeout(50)
    pasted = md()
    assert pasted.count('![粘贴图片](data:image/png;base64,') == 2, pasted[:160]
    assert len(pasted.split('\n')) == 3, repr(pasted[:200])
    assert pasted.split('\n')[2].endswith('| y |'), repr(pasted[-40:])
    assert page.locator('.table-wysiwyg').count() == 1
    assert page.locator('.table-wysiwyg tr').count() == 2
    assert page.locator('.table-wysiwyg td').count() == 2
    blur()
    assert page.locator('.table-wysiwyg tr').count() == 2
    assert page.locator('.table-wysiwyg img').count() == 2
    ok('单元格一次粘贴多图以空格相连不撑断表格行')

    # 20. M3 表格上下文工具栏：行列插入/删除、对齐循环、表头/单列边界与撤销。
    t3 = '| A | B | C |\n| --- | :---: | ---: |\n| 1 | 2 | 3 |'
    load(t3); blur()
    assert page.locator('#table-tools').is_hidden()
    click_cell(1, 1)
    assert page.locator('#table-tools').is_visible()
    align_btn = page.locator('[data-table-command="align-cycle"]')
    assert align_btn.inner_text() == '对齐：居中', align_btn.inner_text()
    assert not page.locator('[data-table-command="row-delete"]').is_disabled()
    page.locator('[data-table-command="row-above"]').click(); page.wait_for_timeout(80)
    assert active_cell() == (1, 1), active_cell()
    assert md() == '| A | B | C |\n| --- | :---: | ---: |\n|  |  |  |\n| 1 | 2 | 3 |', repr(md())
    page.keyboard.press('Control+z'); page.wait_for_timeout(80)
    assert md() == t3, repr(md())
    assert active_cell() == (1, 1), active_cell()
    click_cell(1, 1)
    page.locator('[data-table-command="row-below"]').click(); page.wait_for_timeout(80)
    assert md() == '| A | B | C |\n| --- | :---: | ---: |\n| 1 | 2 | 3 |\n|  |  |  |', repr(md())
    assert active_cell() == (2, 1), active_cell()
    page.locator('[data-table-command="col-left"]').click(); page.wait_for_timeout(80)
    assert md() == '| A |  | B | C |\n| --- | --- | :---: | ---: |\n| 1 |  | 2 | 3 |\n|  |  |  |  |', repr(md())
    assert active_cell() == (2, 1), active_cell()
    page.locator('[data-table-command="col-right"]').click(); page.wait_for_timeout(80)
    assert md().split('\n')[0] == '| A |  |  | B | C |', repr(md())
    assert active_cell() == (2, 2), active_cell()
    page.locator('[data-table-command="col-delete"]').click(); page.wait_for_timeout(80)
    assert md().split('\n')[0] == '| A |  | B | C |', repr(md())
    assert active_cell() == (2, 2), active_cell()
    page.locator('[data-table-command="row-delete"]').click(); page.wait_for_timeout(80)
    assert md() == '| A |  | B | C |\n| --- | --- | :---: | ---: |\n| 1 |  | 2 | 3 |', repr(md())
    assert active_cell() == (1, 2), active_cell()
    align_btn.click(); page.wait_for_timeout(60)
    assert md().split('\n')[1] == '| --- | --- | ---: | ---: |', repr(md())
    assert align_btn.inner_text() == '对齐：右对齐'
    align_btn.click(); page.wait_for_timeout(60)
    assert md().split('\n')[1] == '| --- | --- | --- | ---: |', repr(md())
    align_btn.click(); page.wait_for_timeout(60)
    assert md().split('\n')[1] == '| --- | --- | :--- | ---: |', repr(md())
    assert align_btn.inner_text() == '对齐：左对齐'
    align_btn.click(); page.wait_for_timeout(60)
    assert md().split('\n')[1] == '| --- | --- | :---: | ---: |', repr(md())
    assert align_btn.inner_text() == '对齐：居中'
    click_cell(0, 0)
    assert page.locator('[data-table-command="row-above"]').is_disabled()
    assert page.locator('[data-table-command="row-delete"]').is_disabled()
    blur()
    assert page.locator('#table-tools').is_hidden()
    ok('表格上下文工具栏插入/删除行列、循环对齐并支持撤销')

    # 21. 单列表不能删列；表头下方插行生成第一条合法数据行；结构命令撤销不破坏原表。
    single = '| A |\n| --- |\n| 1 |'
    load(single); blur(); click_cell(0, 0)
    assert page.locator('[data-table-command="col-delete"]').is_disabled()
    page.locator('[data-table-command="row-below"]').click(); page.wait_for_timeout(80)
    assert md() == '| A |\n| --- |\n|  |\n| 1 |', repr(md())
    assert active_cell() == (1, 0), active_cell()
    page.keyboard.press('Control+z'); page.wait_for_timeout(80)
    assert md() == single, repr(md())
    assert page.locator('.table-wysiwyg').count() == 1
    ok('单列表禁止删列，表头下方插行与撤销保持合法结构')

    # 22. M3 活动态装饰：列表圆点、任务复选框、引用竖线在 active 时仍可见。
    load('- item\n\n- [ ] task\n\n> quote'); blur()
    page.locator('.block.list').first.locator('.block-content').click(); page.wait_for_timeout(60)
    list_style = page.evaluate('''() => {
      const el = document.querySelector('.block.list.active');
      const s = getComputedStyle(el, '::before');
      return { display: s.display, content: s.content, width: s.width, visibility: s.visibility };
    }''')
    assert list_style['display'] != 'none' and list_style['content'] not in ('none', 'normal', '""'), list_style
    task = page.locator('.block.task').first
    task.locator('.task-body').click(); page.wait_for_timeout(60)
    assert task.evaluate("el => el.classList.contains('active')")
    box = task.locator('.task-box')
    assert box.is_visible()
    bb = box.bounding_box()
    assert bb and bb['width'] >= 10 and bb['height'] >= 10, bb
    quote = page.locator('.block.quote').first
    quote.locator('.block-content').click(); page.wait_for_timeout(60)
    border = quote.evaluate("el => { const s = getComputedStyle(el); return { width: parseFloat(s.borderLeftWidth), style: s.borderLeftStyle }; }")
    assert border['style'] != 'none' and border['width'] > 0, border
    ok('列表/任务/引用活动态保留可见块标记')

    # 23. IME 提交后紧接可打印键/Backspace/Delete/方向键不再把表格管线写坏。
    canonical = '| A | B |\n| --- | --- |\n| c | d |'
    cdp = page.context.new_cdp_session(page)

    def ime_commit(text='pin', out='拼'):
        cdp.send('Input.imeSetComposition', {'text': text, 'selectionStart': len(text), 'selectionEnd': len(text)})
        page.wait_for_timeout(70)
        cdp.send('Input.insertText', {'text': out})
        page.wait_for_timeout(160)

    load(canonical); blur(); click_cell(1, 0)
    ime_commit()
    assert md() == '| A | B |\n| --- | --- |\n| c拼 | d |', repr(md())
    page.keyboard.type('X'); page.wait_for_timeout(80)
    assert md() == '| A | B |\n| --- | --- |\n| c拼X | d |', repr(md())
    assert active_cell() == (1, 0)

    load(canonical); blur(); click_cell(1, 0); ime_commit()
    page.keyboard.press('Backspace'); page.wait_for_timeout(80)
    assert md() == '| A | B |\n| --- | --- |\n| c | d |', repr(md())

    load(canonical); blur(); click_cell(1, 0); ime_commit()
    page.keyboard.press('Delete'); page.wait_for_timeout(80)
    assert md() == '| A | B |\n| --- | --- |\n| c拼 | d |', repr(md())

    load(canonical); blur(); click_cell(1, 0); ime_commit()
    page.keyboard.press('ArrowLeft'); page.wait_for_timeout(50)
    page.keyboard.type('X'); page.wait_for_timeout(80)
    assert md() == '| A | B |\n| --- | --- |\n| cX拼 | d |', repr(md())

    load('| A | B |\n| --- | --- |\n| c | d |'); blur(); click_cell(0, 1)
    ime_commit(out='你')
    assert md() == '| A | B你 |\n| --- | --- |\n| c | d |', repr(md())
    page.keyboard.type('Q'); page.wait_for_timeout(80)
    assert md() == '| A | B你Q |\n| --- | --- |\n| c | d |', repr(md())
    cdp.detach()
    ok('表格单元格 IME 提交后下一次输入/删除/方向键不破坏表格')

    # 24. 非规范表 IME 提交后选区按新 raw 重映射，光标留在原格而不是跳到表头。
    load('|a|b|\n|-|-|\n|c|d|'); blur(); click_cell(1, 0)
    cdp = page.context.new_cdp_session(page)
    cdp.send('Input.imeSetComposition', {'text': 'pin', 'selectionStart': 3, 'selectionEnd': 3}); page.wait_for_timeout(70)
    cdp.send('Input.insertText', {'text': '拼'}); page.wait_for_timeout(180)
    assert md() == '| a | b |\n| --- | --- |\n| c拼 | d |', repr(md())
    assert active_cell() == (1, 0), active_cell()
    page.keyboard.type('X'); page.wait_for_timeout(80)
    assert md() == '| a | b |\n| --- | --- |\n| c拼X | d |', repr(md())
    cdp.detach()
    ok('非规范表 IME 规范化后光标仍留在原单元格')

    # 25. 非规范表存在编辑格时，表后段落的非塌陷选区偏移必须按模型 raw.length 计算。
    for raw_table in [
        '|a|b|\n|---|---|\n|c|d|',
        'a | b\n--- | ---\nc | d',
        '| a | b |\n|:--|--:|\n| c | d |  ',
        '  | a | b |\n  | --- | --- |\n  | c | d |',
    ]:
        load(raw_table + '\n\nhello world'); blur()
        click_cell(1, 0)
        page.evaluate('''() => {
          const p = document.querySelector('#editor .paragraph .block-content');
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          let tn = null;
          while ((tn = walker.nextNode())) { if (tn.data.includes('world')) break; }
          const at = tn.data.indexOf('world');
          const r = document.createRange();
          r.setStart(tn, at); r.setEnd(tn, at + 5);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        }''')
        page.wait_for_timeout(80)
        page.keyboard.type('X'); page.wait_for_timeout(100)
        assert md() == raw_table + '\n\nhello X', repr(md())
        assert page.locator('.table-wysiwyg').count() == 1
    ok('非规范表的编辑格不污染后续块的选区偏移')

    # 26. 短行缺多个格时，点击靠后的补格进入对应列，首次输入补出合法管道槽位。
    short = '| A | B | C |\n| --- | --- | --- |\n| a |'
    load(short); blur()
    click_cell(1, 2)
    assert active_cell() == (1, 2), active_cell()
    page.keyboard.type('X'); page.wait_for_timeout(100)
    assert md() == '| A | B | C |\n| --- | --- | --- |\n| a |  | X |', repr(md())
    assert active_cell() == (1, 2), active_cell()
    assert [page.locator('.table-wysiwyg td').nth(i).inner_text() for i in range(3)] == ['a', '', 'X']
    page.keyboard.type('Y'); page.wait_for_timeout(80)
    assert md() == '| A | B | C |\n| --- | --- | --- |\n| a |  | XY |', repr(md())

    load(short); blur(); click_cell(1, 1)
    page.keyboard.type('X'); page.wait_for_timeout(100)
    assert md() == '| A | B | C |\n| --- | --- | --- |\n| a | X |  |', repr(md())
    assert active_cell() == (1, 1), active_cell()
    ok('短行缺多格时点击补格落在对应列并补全管道')

    # 27. 活动单元格内点击行内原子左右半区分别落在原子前/后，不再一律吸回原子前。
    atom_raw = '| A | B |\n| --- | --- |\n| 前 $x^2$ 后 | y |'
    load(atom_raw); blur(); click_cell(1, 0)
    atom = page.locator('.cell-editor .inline-atom[data-mark="math"]')
    box = atom.bounding_box()
    page.mouse.click(box['x'] + box['width'] * 0.85, box['y'] + box['height'] / 2); page.wait_for_timeout(80)
    page.keyboard.type('Z'); page.wait_for_timeout(100)
    assert md() == '| A | B |\n| --- | --- |\n| 前 $x^2$Z 后 | y |', repr(md())
    atom = page.locator('.cell-editor .inline-atom[data-mark="math"]')
    box = atom.bounding_box()
    page.mouse.click(box['x'] + box['width'] * 0.15, box['y'] + box['height'] / 2); page.wait_for_timeout(80)
    page.keyboard.type('Y'); page.wait_for_timeout(100)
    assert md() == '| A | B |\n| --- | --- |\n| 前 Y$x^2$Z 后 | y |', repr(md())
    ok('活动单元格内行内原子按左右半区落点输入')

    assert not errors, errors
    b.close()

(ROOT / 'table-wysiwyg-results.json').write_text(json.dumps({'passed': len(cases), 'cases': cases, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print(f'{len(cases)} table WYSIWYG cases passed')
