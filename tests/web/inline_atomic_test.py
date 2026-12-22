"""M4 inline atoms in ordinary editable blocks.

Runs against a local static server:
    python3 -m http.server 4173 --bind 127.0.0.1 --directory web
    CHROMIUM_PATH=/usr/local/bin/chromium python3 tests/web/inline_atomic_test.py
"""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from inktest import app_ready, load

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / 'test-results' / 'web'
RESULTS.mkdir(parents=True, exist_ok=True)
cases = []
def ok(name):
    cases.append(name)
    print('PASS', name, flush=True)

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1440, 'height': 1040})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('dialog', lambda d: d.accept())
    page.goto(os.environ.get('INKSTONE_WEB_URL', 'http://127.0.0.1:4173/'))
    app_ready(page)

    def md():
        return page.evaluate('() => window.inkstone.getMarkdown()')

    def blur():
        page.locator('#status').click()
        page.wait_for_timeout(40)

    def atom_marks():
        return page.evaluate("() => [...document.querySelectorAll('#editor .inline-atom')].map(a => a.dataset.mark)")

    # 1. 行内公式：普通段落/标题/列表不再退化为整块源码，公式渲染为可跳过的原子。
    raw = r'Inline $\frac{1}{2}$ and \(x^2\) and **bold** 尾'
    load(page, raw)
    assert page.locator('#editor .rich-block').count() == 0
    assert page.locator('#editor .block-source').count() == 0
    assert page.locator('#editor .block-content .katex').count() == 2
    assert atom_marks() == ['math', 'math'], atom_marks()
    assert page.locator('#editor .block-content strong').inner_text() == 'bold'
    assert md() == raw
    page.locator('#editor .block-content').click()
    page.keyboard.press('End')
    page.keyboard.type('!')
    page.wait_for_timeout(80)
    assert md() == raw + '!', repr(md())
    ok('普通块内的两套行内公式渲染为原子并保持可编辑')

    # 2. 行尾退格整颗删除公式，不留下 `$` / `\(` 残片；撤销恢复源文。
    raw = r'前 $\frac{1}{2}$'
    load(page, raw); blur()
    page.locator('#editor .block-content').click()
    page.keyboard.press('End')
    page.keyboard.press('Backspace')
    page.wait_for_timeout(80)
    assert md() == '前 ', repr(md())
    assert page.locator('#editor .inline-atom').count() == 0
    page.keyboard.press('Control+z')
    page.wait_for_timeout(80)
    assert md() == raw, repr(md())
    assert page.locator('#editor .inline-atom .katex').count() == 1
    ok('行内公式原子可整颗退格删除并撤销恢复')

    # 3. 图片/行内 HTML/实体/转义都是独立原子；普通文本仍可编辑且 raw 逐字保持。
    raw = '前 ![图](a.png "标题") 中 <mark>高亮</mark> &copy; \\*x\\* 后'
    load(page, raw); blur()
    assert page.locator('#editor .rich-block').count() == 0
    marks = atom_marks()
    assert marks == ['image', 'html', 'entity', 'escape', 'escape'], marks
    assert page.locator('#editor .block-content .ink-image').count() == 1
    assert page.locator('#editor .block-content mark').inner_text() == '高亮'
    text = page.locator('#editor .block-content').inner_text()
    assert '©' in text and '*x*' in text and '\\' not in text, repr(text)
    assert md() == raw, repr(md())
    page.locator('#editor .block-content').click()
    page.keyboard.press('End')
    page.keyboard.type('!')
    page.wait_for_timeout(80)
    assert md() == raw + '!', repr(md())
    ok('行内图片、HTML、实体与转义原子保持显示与源文一致')

    # 4. 行内 HTML 仍走同一份白名单：事件/脚本/危险嵌入不会落进可编辑块。
    raw = '<img src="https://bad.invalid/a" onerror="window.BAD=1"> 与 <a href="javascript:alert(1)">bad</a>'
    load(page, '前 ' + raw); blur()
    assert not page.evaluate('() => Boolean(window.BAD)')
    assert page.locator('#editor .block-content img, #editor .block-content [onerror]').count() == 0
    anchor = page.locator('#editor .block-content a')
    assert anchor.count() == 1 and anchor.get_attribute('href') is None
    assert md() == '前 ' + raw, repr(md())
    ok('行内 HTML 原子过滤脚本、事件与危险 URL')

    # 5. 列表/任务里的公式原子与复选框、装饰壳共存。
    raw = '- [ ] compute $x^2$ **now**'
    load(page, raw); blur()
    assert page.locator('#editor .list .rich-block').count() == 0
    assert page.locator('#editor .list .katex').count() == 1
    page.locator('.task-box').click()
    page.wait_for_timeout(80)
    assert md() == '- [x] compute $x^2$ **now**', repr(md())
    ok('任务项中的公式原子与复选框共存')

    # 6. 表格单元格内公式仍为行内原子；格尾退格整颗删除不破坏表格管线。
    raw = '| A |\n| --- |\n| $x^2$ |'
    load(page, raw); blur()
    page.locator('.table-wysiwyg td').click()
    page.wait_for_timeout(60)
    assert page.locator('.cell-editor .inline-atom[data-mark="math"] .katex').count() == 1
    page.keyboard.press('End')
    page.keyboard.type('!')
    page.wait_for_timeout(60)
    assert md() == '| A |\n| --- |\n| $x^2$! |', repr(md())
    page.keyboard.press('Backspace')
    page.keyboard.press('Backspace')
    page.wait_for_timeout(80)
    assert md() == '| A |\n| --- |\n|  |', repr(md())
    page.keyboard.press('Control+z')
    page.wait_for_timeout(80)
    assert md() == raw, repr(md())
    ok('表格单元格内行内公式可编辑、整颗删除并撤销')

    # 7. 行首 Delete 删除公式原子（与格内 Backspace 对称）。
    raw = r'$\alpha$尾'
    load(page, raw); blur()
    page.locator('#editor .block-content').click()
    page.keyboard.press('Home')
    page.keyboard.press('Delete')
    page.wait_for_timeout(80)
    assert md() == '尾', repr(md())
    page.keyboard.press('Control+z')
    page.wait_for_timeout(80)
    assert md() == raw, repr(md())
    ok('公式前 Delete 整颗删除原子并撤销恢复')

    # 8. 选中公式原子后直接替换，选区终点不能把原子当成半截闭标记钳回起点（P1）。
    raw = '前 $a$ 后 $b$ 尾'
    load(page, raw); blur()
    page.evaluate(
        """() => {
          const atom = document.querySelectorAll('#editor .inline-atom[data-mark="math"]')[1];
          const r = document.createRange();
          r.selectNode(atom);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        }"""
    )
    page.wait_for_timeout(80)
    page.keyboard.type('X')
    page.wait_for_timeout(100)
    assert md() == '前 $a$ 后 X 尾', repr(md())
    ok('选区覆盖公式原子时替换整颗原子')

    raw = 'a **b** $x$ z'
    load(page, raw); blur()
    page.evaluate(
        """() => {
          const content = document.querySelector('#editor .block-content');
          const atom = content.querySelector('.inline-atom');
          const prev = atom.previousSibling;
          const r = document.createRange();
          r.setStart(prev, prev.data.length - 1);
          r.setEndAfter(atom);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        }"""
    )
    page.wait_for_timeout(80)
    page.keyboard.type('X')
    page.wait_for_timeout(100)
    assert md() == 'a **b**X z', repr(md())
    ok('从粗体后空格选到公式末尾时整段被替换')

    # 9. 脚注定义正文里的行内原子点击/退格映射（P2）。
    raw = '正文[^r]\n\n[^r]: 参考 $\\frac{1}{2}$ 尾'
    load(page, raw); blur()
    atom = page.locator('#editor .footnote-def .inline-atom').first
    atom.wait_for(state='visible')
    box = atom.bounding_box()
    assert box
    page.mouse.click(box['x'] + box['width'] * 0.85, box['y'] + box['height'] / 2)
    page.wait_for_timeout(80)
    page.keyboard.type('X')
    page.wait_for_timeout(100)
    assert md() == '正文[^r]\n\n[^r]: 参考 $\\frac{1}{2}$X 尾', repr(md())

    raw = '正文[^r]\n\n[^r]: 参考 &amp; 尾'
    load(page, raw); blur()
    atom = page.locator('#editor .footnote-def .inline-atom').first
    atom.wait_for(state='visible')
    box = atom.bounding_box()
    assert box
    page.mouse.click(box['x'] + box['width'] * 0.85, box['y'] + box['height'] / 2)
    page.wait_for_timeout(80)
    page.keyboard.type('X')
    page.wait_for_timeout(100)
    assert md() == '正文[^r]\n\n[^r]: 参考 &amp;X 尾', repr(md())

    raw = '正文[^r]\n\n[^r]: 参考 $\\frac{1}{2}$'
    load(page, raw); blur()
    atom = page.locator('#editor .footnote-def .inline-atom').first
    atom.wait_for(state='visible')
    box = atom.bounding_box()
    assert box
    page.mouse.click(box['x'] + box['width'] * 0.15, box['y'] + box['height'] / 2)
    page.wait_for_timeout(80)
    page.keyboard.press('End')
    page.wait_for_timeout(80)
    page.keyboard.press('Backspace')
    page.wait_for_timeout(100)
    assert md() == '正文[^r]\n\n[^r]: 参考 ', repr(md())
    ok('脚注定义内原子点击定位与行尾退格整颗删除')

    # 10. 普通块中的 HTML 注释不再变成可见正文（P2）。
    raw = 'A <!-- [^gone] --> B <b>[^live]</b> C'
    load(page, raw); blur()
    assert page.locator('#editor .syntax-mark[data-mark="html-comment"]').count() == 1
    assert page.locator('#editor .syntax-mark[data-mark="html-comment"]').is_hidden()
    assert '<!--' not in page.locator('#editor .block-content').inner_text()
    assert 'gone' not in page.locator('#editor .block-content').inner_text()
    assert page.locator('#editor .paragraph .inline-atom[data-mark="html"]').count() == 1
    assert md() == raw, repr(md())
    ok('普通块中的 HTML 注释隐藏且源文保持')

    # 11. 转义美元符号保持字面量，不再误开行内公式（P3）。
    raw = '价格 \\$x$ 尾'
    load(page, raw); blur()
    assert page.locator('#editor .katex').count() == 0
    assert page.locator('#editor .inline-atom[data-mark="escape"]').count() == 1
    assert page.locator('#editor .block-content').inner_text() == '价格 $x$ 尾'
    assert md() == raw, repr(md())
    ok('转义美元符号不触发行内公式')

    # 12. CommonMark 尖括号自动链接保持链接与无尖括号显示（P3）。
    raw = '见 <https://example.com> 与 <user@example.com> 尾'
    load(page, raw); blur()
    assert page.locator('#editor .block-content a[href="https://example.com"]').inner_text() == 'https://example.com'
    assert page.locator('#editor .block-content a[href="mailto:user@example.com"]').inner_text() == 'user@example.com'
    text = page.locator('#editor .block-content').inner_text()
    assert '<' not in text and '>' not in text, repr(text)
    assert md() == raw, repr(md())
    page.locator('#editor .block-content').click()
    page.keyboard.press('End')
    page.keyboard.type('!')
    page.wait_for_timeout(100)
    assert md() == raw + '!', repr(md())
    ok('尖括号 URL / 邮箱自动链接正常渲染且不破坏偏移')

    assert not errors, errors
    print(len(cases), 'inline atomic cases passed')
    b.close()