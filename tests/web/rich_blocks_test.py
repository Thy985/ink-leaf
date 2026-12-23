"""M5：代码 / 公式 / HTML 块就地编辑与原子水平线回归。

覆盖迁移计划 M5 的行为契约：
- 代码块点击正文进入高亮编辑宿主，围栏/语言串不进入可编辑文本；Enter 换行、Tab 两空格、
  撤销/重做、边界退格/删除不吞围栏；空围栏首次输入自动补回闭合行换行；缩进代码由 v04 覆盖。
- 公式块点击预览进入 TeX 编辑宿主，实时更新 KaTeX；保留 $$ / \\[\\] 定界符；非法公式显示
  可读错误并在修正后恢复；失焦恢复纯渲染。
- HTML 块非编辑态不出现源码；details/summary 可交互；显式「编辑 HTML 源码」打开源码子模式
  并实时预览，Esc/点块外退出；危险内容继续被 DOMPurify 过滤且 raw 原样保存。
- 水平线保持原子渲染块，没有块内源码入口，点击/按键不改写相邻内容。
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
        page.wait_for_timeout(70)

    def selection():
        return page.evaluate('() => window.inkstoneGetSelection()')

    # 1. 代码块点击正文直接编辑；围栏与语言串不进入宿主；高亮随输入更新。
    raw = '```js\nconst x = 1;\n```\n'
    load(raw)
    blur()
    code = page.locator('.block.code')
    assert code.locator('.block-source').is_hidden()
    assert code.locator('.block-edit-source').count() == 0
    assert code.locator('.code-preview .hljs-keyword').count() >= 1
    host = code.locator('.code-editor')
    assert host.get_attribute('contenteditable') == 'true'
    assert host.text_content() == 'const x = 1;', repr(host.text_content())
    host.click()
    page.wait_for_timeout(100)
    sel = selection()
    assert sel and 6 <= sel['f'] <= 18, sel
    page.keyboard.press('End')
    page.keyboard.type(' // ok')
    page.wait_for_timeout(120)
    assert md() == '```js\nconst x = 1; // ok\n```\n', repr(md())
    assert code.locator('.block-source').is_hidden()
    assert code.locator('.code-preview .hljs-comment').count() >= 1
    assert code.locator('.code-preview .hljs-keyword').count() >= 1
    ok('代码块点击正文就地编辑，围栏隐藏且高亮同步')

    # 2. 代码块 Enter 换行、Tab 两空格、撤销/重做。
    raw = '```js\nconst x = 1;\n```\n'
    load(raw)
    page.locator('.code-editor').click()
    page.wait_for_timeout(80)
    page.keyboard.press('End')
    page.keyboard.press('Enter')
    page.keyboard.press('Tab')
    page.keyboard.type('const y = 2;', delay=10)
    page.wait_for_timeout(120)
    assert md() == '```js\nconst x = 1;\n  const y = 2;\n```\n', repr(md())
    page.keyboard.press('End')
    page.keyboard.type('X')
    page.wait_for_timeout(120)
    assert md() == '```js\nconst x = 1;\n  const y = 2;X\n```\n', repr(md())
    page.keyboard.press('Control+z')
    page.wait_for_timeout(120)
    assert 'X\n```' not in md(), repr(md())
    page.keyboard.press('Control+y')
    page.wait_for_timeout(120)
    assert md() == '```js\nconst x = 1;\n  const y = 2;X\n```\n', repr(md())
    ok('代码块 Enter 换行、Tab 两空格与撤销重做')

    # 3. 空围栏与边界删除：首次输入仍是合法围栏；首/尾退格和删除不吞围栏。
    load('```js\n```\n')
    blur()
    assert page.locator('.code-editor').text_content() == ''
    page.locator('.code-editor').click()
    page.wait_for_timeout(80)
    assert selection() == {'a': 6, 'f': 6}, selection()
    page.keyboard.type('abc')
    page.wait_for_timeout(140)
    assert md() == '```js\nabc\n```\n', repr(md())
    assert page.locator('.block.code').count() == 1

    raw = '```js\nconst x = 1;\n```\n'
    load(raw)
    page.locator('.code-editor').click()
    page.wait_for_timeout(80)
    page.evaluate(
        """() => {
          const host = document.querySelector('.code-editor');
          const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
          let first = null, node;
          while ((node = walker.nextNode())) { if (!first) first = node; }
          const r = document.createRange();
          r.setStart(first, 0); r.collapse(true);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        }"""
    )
    page.wait_for_timeout(70)
    page.keyboard.press('Backspace')
    page.wait_for_timeout(100)
    assert md() == raw, repr(md())
    page.evaluate(
        """() => {
          const host = document.querySelector('.code-editor');
          const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
          let last = null, node;
          while ((node = walker.nextNode())) last = node;
          const r = document.createRange();
          r.setStart(last, last.data.length); r.collapse(true);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        }"""
    )
    page.wait_for_timeout(70)
    page.keyboard.press('Delete')
    page.wait_for_timeout(100)
    assert md() == raw, repr(md())
    ok('空围栏首次输入保持合法；代码正文边界退格/删除不吞围栏')

    # 4. 公式块点击编辑、KaTeX 实时更新、撤销重做、失焦恢复纯渲染。
    raw = '$$\nx^2\n$$\n'
    load(raw)
    blur()
    assert page.locator('.math-editor').is_hidden()
    assert page.locator('.math-preview .katex').count() == 1
    preview_html = page.locator('.math-preview .katex').inner_html()
    page.locator('.math-preview').click()
    page.wait_for_timeout(120)
    assert page.locator('.math-editor').is_visible()
    assert page.locator('.block.math').evaluate("el => el.classList.contains('active')")
    assert selection() == {'a': 6, 'f': 6}, selection()
    page.keyboard.type('+1')
    page.wait_for_timeout(180)
    assert md() == '$$\nx^2+1\n$$\n', repr(md())
    assert page.locator('.math-preview .katex').count() == 1
    assert page.locator('.math-preview .katex').inner_html() != preview_html
    page.keyboard.press('Control+z')
    page.wait_for_timeout(150)
    assert md() == raw, repr(md())
    page.keyboard.press('Control+y')
    page.wait_for_timeout(150)
    assert md() == '$$\nx^2+1\n$$\n', repr(md())
    blur()
    assert page.locator('.math-editor').is_hidden()
    assert page.locator('.math-preview .katex').count() == 1
    ok('公式块点击进入 TeX 编辑宿主，实时预览、撤销重做与失焦恢复')

    # 5. \\[\\] 定界符保留；非法公式显示错误并在修正后恢复，不产生页面异常。
    raw = '\\[\na+b\n\\]\n'
    load(raw)
    blur()
    page.locator('.math-preview').click()
    page.wait_for_timeout(100)
    page.keyboard.type('+c')
    page.wait_for_timeout(150)
    assert md() == '\\[\na+b+c\n\\]\n', repr(md())
    assert page.locator('.math-preview .katex').count() == 1
    blur()

    raw = '$$\na\\frac{\n$$\n'
    load(raw)
    blur()
    assert page.locator('.math-preview .math-error').count() == 1
    assert page.locator('.math-preview .katex').count() == 0
    page.locator('.math-preview').click()
    page.wait_for_timeout(100)
    page.keyboard.type('}{2}')
    page.wait_for_timeout(180)
    assert md() == '$$\na\\frac{}{2}\n$$\n', repr(md())
    assert page.locator('.math-preview .katex').count() == 1
    assert page.locator('.math-preview .math-error').count() == 0
    assert not errors, errors
    ok('公式定界符保持，非法 TeX 可读回退并在补全后恢复')

    # 6. HTML 非编辑态不出现源码；details 可点击；显式源模式实时预览并支持 Esc 退出。
    raw = '<details>\n<summary>展开</summary>\n<p>正文 <mark>旧</mark></p>\n</details>\n'
    load(raw)
    blur()
    html = page.locator('.block.html')
    assert html.locator('.html-editor').count() == 0
    assert html.locator('.block-source').is_hidden()
    assert html.locator('.html-preview details').get_attribute('open') is None
    html.locator('.html-preview summary').click()
    page.wait_for_timeout(100)
    assert html.locator('.html-preview details').get_attribute('open') is not None
    assert html.locator('.html-editor').count() == 0
    html.locator('.html-preview p').click()
    page.wait_for_timeout(80)
    assert html.locator('.html-editor').count() == 0
    assert html.locator('.block-source').is_hidden()
    html.locator('.block-edit-source').click()
    page.wait_for_timeout(120)
    assert html.locator('.html-editor').is_visible()
    assert html.locator('.html-preview').is_visible()
    assert html.locator('.block-source').is_hidden()
    page.evaluate(
        """() => {
          const host = document.querySelector('.html-editor');
          const tn = [...host.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
          const i = tn.data.indexOf('旧');
          const r = document.createRange();
          r.setStart(tn, i); r.setEnd(tn, i + 1);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        }"""
    )
    page.wait_for_timeout(80)
    page.keyboard.type('新')
    page.wait_for_timeout(150)
    expected = '<details>\n<summary>展开</summary>\n<p>正文 <mark>新</mark></p>\n</details>\n'
    assert md() == expected, repr(md())
    assert html.locator('.html-editor').is_visible()
    assert '新' in html.locator('.html-preview').text_content()
    page.keyboard.press('Control+z')
    page.wait_for_timeout(150)
    assert md() == raw, repr(md())
    assert html.locator('.html-editor').is_visible()
    assert '旧' in html.locator('.html-preview').text_content()
    page.keyboard.press('Control+y')
    page.wait_for_timeout(150)
    assert md() == expected, repr(md())
    page.keyboard.press('Escape')
    page.wait_for_timeout(120)
    assert html.locator('.html-editor').count() == 0
    assert html.locator('.html-preview').is_visible()
    assert '新' in html.locator('.html-preview').text_content()
    assert html.locator('.block-source').is_hidden()
    html.locator('.block-edit-source').click()
    page.wait_for_timeout(120)
    assert html.locator('.html-editor').is_visible()
    blur()
    assert html.locator('.html-editor').count() == 0
    ok('HTML 显式源码子模式实时预览、撤销重做与 Esc/失焦退出')

    # 6b. 离开 HTML 块（键盘下移 / 失焦）必须退出源码子模式，不能在别的块里残留源码编辑器。
    load('<div>hello</div>\n\nafter')
    blur()
    html = page.locator('.block.html')
    html.locator('.block-edit-source').click()
    page.wait_for_timeout(120)
    assert html.locator('.html-editor').is_visible()
    page.keyboard.press('ArrowDown')
    page.wait_for_timeout(120)
    assert page.locator('#editor .block.blank.active').count() == 1
    assert page.locator('.html-editor').count() == 0
    assert html.locator('.html-preview').is_visible()
    page.keyboard.type('Z')
    page.wait_for_timeout(100)
    assert md() == '<div>hello</div>\nZ\nafter', repr(md())

    load('<div>hello</div>\n\nafter')
    blur()
    html = page.locator('.block.html')
    html.locator('.block-edit-source').click()
    page.wait_for_timeout(100)
    assert html.locator('.html-editor').count() == 1
    page.evaluate("() => { const el = document.querySelector('#status'); el.tabIndex = 0; el.focus(); }")
    page.wait_for_timeout(120)
    assert page.locator('.html-editor').count() == 0
    assert html.locator('.html-preview').is_visible()
    assert md() == '<div>hello</div>\n\nafter', repr(md())
    ok('离开 HTML 块或失焦后源码子编辑自动退出且不串块')

    # 7. HTML 源码子模式下危险内容仍被过滤，raw 原样可编辑保存。
    raw = '<div onclick="window.BAD=1"><script>window.BAD=1</script><img src="https://bad.invalid/a" onerror="window.BAD=2"><iframe src="https://bad.invalid"></iframe><a href="javascript:alert(1)">bad</a><p>safe</p></div>\n'
    load(raw)
    blur()
    html = page.locator('.block.html')
    assert html.locator('.html-editor').count() == 0
    assert not page.evaluate('() => Boolean(window.BAD)')
    assert html.locator('.html-preview script, .html-preview img, .html-preview iframe').count() == 0
    html.locator('.block-edit-source').click()
    page.wait_for_timeout(120)
    assert html.locator('.html-editor').text_content() == raw.rstrip('\n')
    page.evaluate(
        """() => {
          const host = document.querySelector('.html-editor');
          const tn = [...host.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
          const i = tn.data.indexOf('safe');
          const r = document.createRange();
          r.setStart(tn, i); r.setEnd(tn, i + 4);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        }"""
    )
    page.wait_for_timeout(80)
    page.keyboard.type('still safe')
    page.wait_for_timeout(160)
    assert 'still safe' in md(), repr(md())
    assert '<script>window.BAD=1</script>' in md(), repr(md())
    assert not page.evaluate('() => Boolean(window.BAD)')
    assert html.locator('.html-preview script, .html-preview img, .html-preview iframe').count() == 0
    assert 'still safe' in html.locator('.html-preview').text_content()
    page.keyboard.press('Escape')
    page.wait_for_timeout(100)
    assert html.locator('.html-editor').count() == 0
    assert html.locator('.html-preview script, .html-preview img, .html-preview iframe').count() == 0
    ok('HTML 源码子编辑保留危险 raw 但预览持续过滤')

    # 8. 水平线是原子渲染块：没有块内源码入口，点击/按键不改写文档。
    raw = '上\n\n---\n\n下\n'
    load(raw)
    blur()
    hr = page.locator('.block.hr')
    assert hr.locator('.block-source').count() == 0
    assert hr.locator('.block-edit-source').count() == 0
    assert hr.locator('.block-preview hr').count() == 1
    box = hr.bounding_box()
    assert box
    page.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    page.wait_for_timeout(120)
    assert hr.evaluate("el => el.classList.contains('active')")
    assert page.locator('#editor .source-editing').count() == 0
    page.keyboard.press('Backspace')
    page.wait_for_timeout(100)
    page.keyboard.press('Delete')
    page.wait_for_timeout(100)
    assert md() == raw, repr(md())
    ok('水平线保持原子渲染块，无块内源码入口且按键不改写相邻内容')

    # 9. 公式块带首尾空白/缩进时，定界符留在装饰层，编辑只改正文且 KaTeX 不退化。
    math_variants = [
        ('$$x^2$$  ', 'x^2', '$$x^2+a$$  '),
        ('  $$x^2$$', 'x^2', '  $$x^2+a$$'),
        ('$$\nx\n$$  ', 'x', '$$\nx+a\n$$  '),
        ('  $$\nx\n$$', 'x', '  $$\nx+a\n$$'),
        ('\\[\nx+1\n\\]  ', 'x+1', '\\[\nx+1+a\n\\]  '),
        ('  \\[\nx+1\n\\]', 'x+1', '  \\[\nx+1+a\n\\]'),
        ('$$\n$$', '', '$$\n+a\n$$'),
        ('$$\n  $$', '', '$$\n+a\n  $$'),
    ]
    for raw, body, expected in math_variants:
        load(raw)
        blur()
        assert page.locator('.block.math .math-preview .katex').count() == 1, repr(raw)
        page.locator('.block.math .math-preview').click()
        page.wait_for_timeout(100)
        assert page.locator('.math-editor').is_visible()
        assert page.locator('.math-editor').text_content() == body, (raw, page.locator('.math-editor').text_content())
        page.keyboard.type('+a')
        page.wait_for_timeout(160)
        assert md() == expected, repr(md())
        assert page.locator('.block.math .math-preview .katex').count() == 1, repr(raw)
        assert page.locator('.block.math .math-preview .math-error').count() == 0, repr(raw)
    ok('公式块首尾空白与缩进不进入 TeX 正文，编辑后定界符保持')

    # 10. 文档末尾代码块/公式块在正文末尾按 ArrowDown 可离开并新建段落输入。
    load('```js\nconst x = 1;\n```')
    blur()
    page.locator('.code-editor').click()
    page.wait_for_timeout(90)
    page.keyboard.press('End')
    page.wait_for_timeout(50)
    page.keyboard.press('ArrowDown')
    page.wait_for_timeout(100)
    page.keyboard.type('Z')
    page.wait_for_timeout(120)
    assert md() == '```js\nconst x = 1;\n```\n\nZ', repr(md())
    assert page.locator('.code-editor').text_content() == 'const x = 1;', page.locator('.code-editor').text_content()

    load('$$\nx+1\n$$')
    blur()
    page.locator('.block.math .math-preview').click()
    page.wait_for_timeout(100)
    page.keyboard.press('ArrowDown')
    page.wait_for_timeout(100)
    page.keyboard.type('Z')
    page.wait_for_timeout(120)
    assert md() == '$$\nx+1\n$$\n\nZ', repr(md())
    assert page.locator('.math-editor').text_content() == 'x+1', page.locator('.math-editor').text_content()
    ok('末块代码/公式按 ArrowDown 离开并新建段落')

    assert not errors, errors
    b.close()

(ROOT / 'rich-blocks-results.json').write_text(json.dumps({'passed': len(cases), 'cases': cases, 'pageErrors': errors}, ensure_ascii=False, indent=2) + '\n')
print(f'{len(cases)} rich-block editing cases passed')