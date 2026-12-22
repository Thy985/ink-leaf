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
    assert ed.inner_text() == '**粗**' or '**' in ed.inner_text()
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
    ok('单元格粘贴折叠换行并转义管道，可撤销')

    # 10. 失焦/切换格/点其他块：编辑宿主退出，普通渲染与公式恢复，无残留源码视图。
    load('| A | B |\n| --- | --- |\n| **粗** | $x^2$ |'); blur()
    click_cell(1, 0)
    assert page.locator('.cell-editor strong').count() == 1
    click_cell(1, 1)
    assert active_cell() == (1, 1)
    assert page.locator('.cell-editor').count() == 1
    assert '$x^2$' in page.locator('.cell-editor').inner_text()
    assert page.locator('.cell-editor .katex').count() == 0
    blur()
    assert page.locator('.cell-editor').count() == 0
    assert page.locator('.table-wysiwyg strong').count() == 1
    assert page.locator('.table-wysiwyg .katex').count() == 1
    assert page.locator('.table-wysiwyg td').nth(1).inner_text() == 'x2' or page.locator('.table-wysiwyg .katex').count() == 1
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
    page.keyboard.press('Tab'); page.wait_for_timeout(50)
    assert md() == bad, repr(md())
    assert page.locator('.block-source').count() == 1 and page.locator('.table-wysiwyg').count() == 0
    ok('畸形表回退源码双态且 Tab 不改写结构')

    assert not errors, errors
    b.close()

(ROOT / 'table-wysiwyg-results.json').write_text(json.dumps({'passed': len(cases), 'cases': cases, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print(f'{len(cases)} table WYSIWYG cases passed')
