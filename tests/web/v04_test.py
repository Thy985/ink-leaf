from pathlib import Path
import json
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright
from inktest import app_ready, load as ink_load, markdown_settled, markdown_contains

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "v04-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)


def wait_server():
    try:
        import urllib.request
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        return subprocess.Popen(
            [sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", "web"],
            cwd=ROOT,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


def boot(page):
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => localStorage.clear()")
    page.reload()
    app_ready(page)


def load(page, raw):
    ink_load(page, raw, name="v04.md")


def markdown(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def blur(page):
    page.locator("#status").click()
    page.wait_for_timeout(60)


def caret(page, index=0, offset=None):
    page.evaluate(
        """({ index, offset }) => {
          const editor = document.getElementById('editor');
          const el = editor.children[index];
          editor.focus();
          el.classList.add('active');
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const nodes = [];
          let node;
          while ((node = walker.nextNode())) nodes.push(node);
          let left = offset === null ? el.textContent.length : offset;
          let target = el;
          let off = 0;
          for (const candidate of nodes) {
            if (left <= candidate.length) { target = candidate; off = left; break; }
            left -= candidate.length;
          }
          const selection = getSelection();
          selection.setBaseAndExtent(target, off, target, off);
        }""",
        {"index": index, "offset": offset},
    )
    page.wait_for_timeout(30)


def select_text(page, index, start, end):
    page.evaluate(
        """({ index, start, end }) => {
          const el = document.getElementById('editor').children[index];
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const nodes = [];
          let node;
          while ((node = walker.nextNode())) nodes.push(node);
          let left = start, a = null, ao = 0, b = null, bo = 0;
          for (const candidate of nodes) {
            if (a === null && left <= candidate.length) { a = candidate; ao = left; }
            if (b === null && end <= candidate.length) { b = candidate; bo = end; break; }
            left = Math.max(0, left - candidate.length);
            end = Math.max(0, end - candidate.length);
          }
          const selection = getSelection();
          selection.setBaseAndExtent(a, ao, b, bo);
        }""",
        {"index": index, "start": start, "end": end},
    )
    page.wait_for_timeout(30)


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    page = browser.new_page(viewport={"width": 1440, "height": 1040})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    boot(page)
    try:
        raw = "```js\nconst answer = 42;\n```\n"
        load(page, raw)
        blur(page)
        code = page.locator("#editor .code")
        assert code.count() == 1
        assert code.locator(".block-preview pre code .hljs-keyword").count() >= 1
        assert code.locator(".block-preview pre code .hljs-number").count() >= 1
        assert code.locator(".block-source").is_hidden()
        assert markdown(page) == raw
        cases.append("围栏代码非激活态高亮")
        print("PASS", cases[-1], flush=True)

        # M5：点击代码正文直接进入高亮编辑宿主；围栏仍在模型里，不露出原文态。
        code.locator(".code-editor").click()
        assert code.locator(".block-source").is_hidden()
        assert code.locator(".code-editor").is_visible()
        page.keyboard.press("End")
        page.keyboard.press("Enter")
        page.keyboard.insert_text("let extra = 7;")
        assert code.locator(".code-preview .hljs-keyword").count() >= 1
        blur(page)
        assert code.locator(".code-preview .hljs-keyword").count() >= 1
        assert markdown(page).startswith("```js\nconst answer = 42;\nlet extra = 7;")
        cases.append("点击代码正文就地编辑；围栏与高亮保持")
        print("PASS", cases[-1], flush=True)

        raw = "```unknown\nplain <tag>\n```\n"
        load(page, raw)
        blur(page)
        assert page.locator("#editor .code .hljs-keyword").count() == 0
        assert "plain <tag>" in page.locator("#editor .code .block-preview").inner_text()
        assert markdown(page) == raw
        cases.append("未知语言回退纯文本")
        print("PASS", cases[-1], flush=True)

        raw = "```js\n" + "const x = 1;\n" * 9000 + "```\n"
        load(page, raw)
        blur(page)
        preview = page.locator("#editor .code .block-preview")
        assert preview.locator(".hljs-keyword").count() == 0
        assert preview.locator("pre span").count() == 0
        assert markdown(page) == raw
        cases.append("超长代码回退纯文本")
        print("PASS", cases[-1], flush=True)

        raw = '```html\n</code><img src=x onerror="window.BAD=1"><script>window.BAD=2</script>\n```\n'
        load(page, raw)
        blur(page)
        assert not page.evaluate("() => Boolean(window.BAD)")
        assert page.locator("#editor .block-preview img, #editor .block-preview script").count() == 0
        assert markdown(page) == raw
        cases.append("代码内容 XSS 防护")
        print("PASS", cases[-1], flush=True)

        # The class filter must only touch span tags: `<` is escaped in text nodes,
        # so code text containing class="..." must survive untouched.
        raw = '```js\nconst s = \'class="foo"\';\nconst answer = 42;\n```\n'
        load(page, raw)
        blur(page)
        preview = page.locator("#editor .code .block-preview pre code")
        assert 'class="foo"' in preview.text_content(), repr(preview.text_content())
        assert preview.locator(".hljs-keyword").count() >= 1
        assert markdown(page) == raw
        cases.append("高亮预览保留代码文本中的 class 字面量")
        print("PASS", cases[-1], flush=True)

        # --- setext headings ---
        raw = "标题\n====\n\n二级\n---\n"
        load(page, raw)
        blur(page)
        assert page.locator("#editor .heading").count() == 2
        # issue #52: the underline is a non-editable decoration, never part of the heading text.
        assert page.locator("#editor .heading .block-content").nth(0).inner_text() == "标题"
        assert page.locator("#outline button").nth(0).inner_text() == "标题"
        assert page.locator("#editor .heading .setext-underline").nth(0).is_hidden()
        assert markdown(page) == raw
        page.locator("#editor .heading").nth(0).click()
        # 2026-12-19 D1：块级源码符号同样恒隐——活动态不再让 setext 下划线显形。
        page.wait_for_timeout(80)
        assert page.locator("#editor .heading .setext-underline").nth(0).is_hidden()
        cases.append("Setext 标题显示、大纲与下划线恒隐")
        print("PASS", cases[-1], flush=True)

        load(page, "段落\n---\n\n---\n")
        blur(page)
        blocks = page.evaluate("() => window.inkstone.getBlocks()")
        types = [block["type"] for block in blocks]
        assert blocks[0]["type"] == "heading" and blocks[0]["level"] == 2
        assert "hr" in types
        assert markdown(page) == "段落\n---\n\n---\n"
        cases.append("Setext 与分割线优先级")
        print("PASS", cases[-1], flush=True)

        load(page, "Title\n===")
        caret(page, 0, 0)
        page.locator('[data-command="h2"]').click()
        assert markdown(page) == "Title\n---"
        page.locator('[data-command="h1"]').click()
        assert markdown(page) == "Title\n==="
        caret(page, 0, len("Title"))
        page.keyboard.press("Enter")
        page.keyboard.insert_text("next")
        assert markdown(page) == "Title\n===\n\nnext"
        cases.append("Setext H1/H2 替换与末尾 Enter")
        print("PASS", cases[-1], flush=True)

        # Formatting keeps the caret in the content so typing cannot strand the underline.
        load(page, "Title\n===")
        caret(page, 0, len("Title"))
        page.locator('[data-command="h2"]').click()
        assert markdown(page) == "Title\n---"
        page.keyboard.insert_text("x")
        assert markdown(page) == "Titlex\n---", repr(markdown(page))
        blocks = page.evaluate("() => window.inkstone.getBlocks()")
        assert blocks[0]["type"] == "heading" and blocks[0]["style"] == "setext"
        assert blocks[0]["level"] == 2
        cases.append("Setext 标题格式化后继续输入仍保持 Setext")
        print("PASS", cases[-1], flush=True)

        # A selection inside a Setext heading replaces only the underline.
        load(page, "Title\n---")
        select_text(page, 0, 0, len("Title"))
        page.locator('[data-command="h1"]').click()
        assert markdown(page) == "Title\n===", repr(markdown(page))
        blocks = page.evaluate("() => window.inkstone.getBlocks()")
        assert blocks[0]["type"] == "heading" and blocks[0]["style"] == "setext"
        assert blocks[0]["level"] == 1
        cases.append("Setext 标题内选中文本切换 H1/H2")
        print("PASS", cases[-1], flush=True)

        # The hr command uses *** so it is never read back as a Setext underline.
        load(page, "para\nnext")
        caret(page, 0, len("para\n"))
        page.locator('[data-command="hr"]').click()
        blocks = page.evaluate("() => window.inkstone.getBlocks()")
        assert any(block["type"] == "hr" for block in blocks), blocks
        assert markdown(page) == "para\n***\n\nnext", repr(markdown(page))
        cases.append("分割线命令插入 *** 而不是 Setext 下划线")
        print("PASS", cases[-1], flush=True)

        load(page, "## 标题 ##")
        blur(page)
        # issue #52: both the opening and closing `##` are decorations, so heading text is 标题.
        assert page.locator("#editor .heading .block-content").inner_text() == "标题"
        assert page.locator("#outline button").inner_text() == "标题"
        assert markdown(page) == "## 标题 ##"
        cases.append("ATX 闭合井号显示与大纲")
        print("PASS", cases[-1], flush=True)

        load(page, "AT&amp;T\n===")
        blur(page)
        assert "AT&T" in page.locator("#editor .heading .block-content").inner_text()
        assert page.locator("#editor .block-preview hr").count() == 0
        assert markdown(page) == "AT&amp;T\n==="
        cases.append("含实体的 Setext 标题保持可编辑并渲染实体原子")
        print("PASS", cases[-1], flush=True)

        # --- indented code ---
        raw = "    const x = 1;\n    const y = 2;\n"
        load(page, raw)
        blur(page)
        assert page.locator("#editor .code .block-preview pre").inner_text().strip().startswith("const x = 1;")
        # 缩进代码同样就地编辑；没有围栏时 raw 的每行缩进必须保留。
        page.locator("#editor .code .code-editor").click()
        assert page.locator("#editor .code .block-source").is_hidden()
        page.evaluate(
            """() => {
              const host = document.querySelector('#editor .code .code-editor');
              const range = document.createRange();
              range.selectNodeContents(host); range.collapse(false);
              const s = getSelection(); s.removeAllRanges(); s.addRange(range);
            }"""
        )
        page.wait_for_timeout(60)
        page.keyboard.insert_text("!")
        assert markdown(page) == raw.rstrip("\n") + "!\n"
        cases.append("缩进代码块预览、就地编辑与缩进 round-trip")
        print("PASS", cases[-1], flush=True)

        # --- bare URLs ---
        raw = "see https://example.com/a."
        load(page, raw)
        blur(page)
        assert page.locator("#editor a[href='https://example.com/a']").count() == 1
        assert markdown(page) == raw
        cases.append("普通段落裸 URL 链接化")
        print("PASS", cases[-1], flush=True)

        raw = "| name | url |\n| --- | --- |\n| link | https://example.com |"
        load(page, raw)
        blur(page)
        assert page.locator(".block-preview table a[href='https://example.com']").count() == 1
        assert markdown(page) == raw
        cases.append("富块裸 URL 链接化")
        print("PASS", cases[-1], flush=True)

        raw = (
            "| name | url |\n"
            "| --- | --- |\n"
            "| ftp | ftp://example.com/x |\n"
            "| protocol | //example.com/x |\n"
            "| fuzzy | www.example.com |\n"
            "| email | team@example.com |\n"
        )
        load(page, raw)
        blur(page)
        assert page.locator(".block-preview table a").count() == 0
        assert markdown(page) == raw
        cases.append("富块仅链接化 http/https/mailto")
        print("PASS", cases[-1], flush=True)

        raw = "（https://example.com）后文"
        load(page, raw)
        blur(page)
        assert page.locator("#editor a").count() == 1
        assert page.locator("#editor a[href='https://example.com']").count() == 1
        assert markdown(page) == raw
        cases.append("全角括号不并入裸 URL")
        print("PASS", cases[-1], flush=True)

        page.set_viewport_size({"width": 393, "height": 844})
        assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
        # 主题按钮在「⋯」菜单里：这里只验开关语义，菜单可达性见 toolbar_menu_test.py。
        page.evaluate("() => document.getElementById('theme-toggle').click()")
        assert page.locator("html").get_attribute("data-theme") == "dark"
        cases.append("移动端无横向溢出与深色主题")
        print("PASS", cases[-1], flush=True)

        assert not errors, errors
    finally:
        RESULTS.write_text(
            json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        browser.close()
        if server:
            server.terminate()
            server.wait(timeout=5)

print("ALL PASS", len(cases), flush=True)
