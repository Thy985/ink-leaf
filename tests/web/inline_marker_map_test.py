"""Kernel mapping contract for inline markers (stage 3, 2026-12-03).

The maintainer picked "markers visible only in the block that holds the caret".
That flip is only safe if offset mapping stops depending on the marker shells
occupying space in the DOM. These cases pin the source text a set of real
click/type/delete operations must produce, first with every marker hidden
(harshest state, injected CSS) and then with the shipped rule (only the active
block shows them).

Every expectation is spelled out as Markdown source — not "looks right" — so a
regression shows up as a diff in the document, which is what actually matters.

I1  caret round-trip across a marker boundary
I3  source offset inside a marker snaps outside it
I4  typing a marker character by character
I5  Backspace / Delete next to a marker
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, load as ink_load

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "inline-marker-map-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

HIDE_ALL = ".syntax-mark{display:none!important}"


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


def md(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def clear(page):
    """Empty the document through a real selection + Backspace (never innerHTML)."""
    page.evaluate(
        """() => {
          const editor = document.getElementById('editor');
          editor.focus();
          const range = document.createRange();
          range.selectNodeContents(editor);
          const sel = getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }"""
    )
    page.keyboard.press("Backspace")
    page.wait_for_timeout(120)


def caret(page, index=0, offset=None):
    """Put the caret at a *visible* text offset inside block ``index``."""
    page.evaluate(
        """({ index, offset }) => {
          const editor = document.getElementById('editor');
          const el = editor.children[index];
          editor.focus();
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const nodes = [];
          let node;
          while ((node = walker.nextNode())) {
            if (!node.parentElement?.closest('.syntax-mark')) nodes.push(node);
          }
          let left = offset === null ? nodes.reduce((n, x) => n + x.length, 0) : offset;
          let target = el;
          let off = 0;
          for (const candidate of nodes) {
            if (left <= candidate.length) { target = candidate; off = left; break; }
            left -= candidate.length;
          }
          if (target === el) {
            const content = el.querySelector('.block-content') || el.querySelector('.task-body') || el;
            off = [...el.children].indexOf(content) + 1;
          }
          const sel = getSelection();
          sel.setBaseAndExtent(target, off, target, off);
        }""",
        {"index": index, "offset": offset},
    )
    page.wait_for_timeout(40)


def click_text(page, text, index=0):
    """Click the first on-screen occurrence of ``text`` inside block ``index``."""
    box = page.evaluate(
        """({ text, index }) => {
          const el = document.getElementById('editor').children[index];
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            if (node.parentElement?.closest('.syntax-mark')) continue;
            const at = node.data.indexOf(text);
            if (at < 0) continue;
            const r = document.createRange();
            r.setStart(node, at + text.length);
            r.setEnd(node, at + text.length);
            const rect = r.getBoundingClientRect();
            return { x: rect.left + 1, y: rect.top + rect.height / 2 };
          }
          return null;
        }""",
        {"text": text, "index": index},
    )
    assert box, f"没有找到可点击的文本 {text!r}"
    page.mouse.click(box["x"], box["y"])
    page.wait_for_timeout(60)


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    boot(page)
    # 最严苛的状态：所有行内标记都不可见。映射必须与恒显态给出同一份源文。
    page.add_style_tag(content=HIDE_ALL)
    try:
        # I4 — 逐字符手打，标记一直不可见
        clear(page)
        page.keyboard.type("前**粗**后", delay=90)
        page.wait_for_timeout(300)
        assert md(page) == "前**粗**后", f"逐字符输入被标记隐藏打乱：{md(page)!r}"
        assert page.locator("#editor strong").inner_text() == "粗"
        cases.append("I4 隐藏态逐字符输入 `前**粗**后` 源文逐字一致")

        clear(page)
        page.keyboard.type("见[文](https://a.b)尾", delay=70)
        page.wait_for_timeout(300)
        assert md(page) == "见[文](https://a.b)尾", f"链接标记隐藏后输入错位：{md(page)!r}"
        cases.append("I4 隐藏态逐字符输入链接源文一致")

        # I1 — 光标贴着标记边界输入，字符落在正文侧
        ink_load(page, "前**粗**后\n", name="map1.md")
        click_text(page, "前")
        page.keyboard.type("X")
        page.wait_for_timeout(250)
        assert md(page) == "前X**粗**后\n", f"开标记前输入错位：{md(page)!r}"
        ink_load(page, "前**粗**后\n", name="map2.md")
        click_text(page, "粗")
        page.keyboard.type("Y")
        page.wait_for_timeout(250)
        assert md(page) == "前**粗Y**后\n", f"闭标记前输入错位：{md(page)!r}"
        cases.append("I1 隐藏态下标记两侧输入都落在正文侧")

        # I3 — 光标落在标记源区间内时吸附到可见边界，输入不写进标记
        ink_load(page, "前**粗**后\n", name="map3.md")
        page.evaluate(
            """() => {
              // 合成一个落在开标记内部的源偏移（domPoint 的输入侧）
              const block = document.getElementById('editor').children[0];
              const shell = block.querySelector('.syntax-mark');
              const tn = shell.firstChild;
              const sel = getSelection();
              sel.setBaseAndExtent(tn, 1, tn, 1);
            }"""
        )
        page.keyboard.type("Z")
        page.wait_for_timeout(250)
        got = md(page)
        # 合成端点落在开标记字符「*」与「*」之间，source 偏移吸附到标记外侧；逐字相等才抓得住
        # 「字符被写进标记里」这个内核唯一要防的失败（`前**Z粗**` 曾能通过旧断言）。
        assert got == "前Z**粗**后\n", f"标记内输入未被吸附：{got!r}"
        cases.append("I3 隐藏态标记内合成光标被吸附，字符不写进标记")

        # I5 — 隐藏态退格/删除只动正文
        ink_load(page, "**粗体**\n", name="map4.md")
        click_text(page, "粗体")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(250)
        assert md(page) == "**粗**\n", f"行尾退格吞了标记：{md(page)!r}"
        ink_load(page, "前**粗**\n", name="map5.md")
        click_text(page, "粗")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(250)
        assert md(page) == "前****\n", f"闭标记前退格结果异常：{md(page)!r}"
        cases.append("I5 隐藏态退格只删正文，标记原样")

        # 多块 + 块级前缀：标题里的标记隐藏后仍要能定位
        ink_load(page, "## **粗**\n\n第二段\n", name="map6.md")
        click_text(page, "粗", index=0)
        page.keyboard.type("Q")
        page.wait_for_timeout(250)
        assert md(page) == "## **粗Q**\n\n第二段\n", f"带前缀块内输入错位：{md(page)!r}"
        cases.append("I6 隐藏态带块级前缀（标题）内输入位置正确")

        # 任务项前缀（`- [ ] ` 不渲染成文本）
        ink_load(page, "- [ ] **粗**\n", name="map7.md")
        click_text(page, "粗", index=0)
        page.keyboard.type("R")
        page.wait_for_timeout(250)
        assert md(page) == "- [ ] **粗R**\n", f"任务项内输入错位：{md(page)!r}"
        cases.append("I6 隐藏态任务项内输入位置正确")

        # 产品实际规则（2026-12-19 D1，条目 27）：行内标记**恒隐**——活动块与非活动块都是
        # display:none，结构性前缀（脚注 / 链接定义）除外。换一个没被注入 CSS 的页面，
        # 锁的是 `styles.css` 里那行选择器本身。
        page2 = context.new_page()
        page2_errors = []
        page2.on("pageerror", lambda error: page2_errors.append(str(error)))
        # 第二个页面会从 session 恢复上一轮留下的脏文档，打开新文件前会弹「放弃未保存」确认。
        page2.on("dialog", lambda dialog: dialog.accept())
        boot(page2)
        display = (
            "() => [...document.querySelectorAll('#editor .block')].map((b) => "
            "[b.classList.contains('active'), "
            "[...b.querySelectorAll('.syntax-mark')].map((m) => getComputedStyle(m).display)])"
        )
        ink_load(page2, "第一段 **粗** 结束\n\n第二段 **粗** 结束\n", name="rule1.md")
        click_text(page2, "结束", index=0)
        rows = page2.evaluate(display)
        assert rows[0][0], f"点击后第一段应当是活动块：{rows!r}"
        assert rows[0][1] == ["none", "none"], f"活动块标记仍在显示：{rows!r}"
        idle = [row for row in rows[1:] if row[1]]
        assert idle and all(set(row[1]) == {"none"} for row in idle), f"非活动块标记仍在显示：{rows!r}"
        cases.append("CSS 契约：活动块与非活动块的行内标记都 display:none（恒隐）")

        # 脚注 / 链接定义的前缀是有意义的结构，失焦后也必须可见（v05 契约）。
        ink_load(page2, "正文[^n]\n\n[^n]: 注释\n", name="rule2.md")
        click_text(page2, "正文")
        defs = page2.evaluate(
            "() => [...document.querySelectorAll('#editor .syntax-mark[data-mark=\"fn-def\"]')]"
            ".map((m) => getComputedStyle(m).display)"
        )
        assert defs and set(defs) == {"inline"}, f"脚注定义前缀被误隐藏：{defs!r}"
        cases.append("CSS 契约：非活动块的脚注/链接定义前缀仍可见")

        # I7 — 标记恒隐后，行尾 End + Shift+← 只能选到**可见正文**（选区里没有标记壳）。
        # 输入替换的是可见正文，标记对必须保持完整、不能被吞掉或拆散。
        page2_md = lambda: page2.evaluate("() => window.inkstone.getMarkdown()")
        ink_load(page2, "**粗**\n", name="rule3.md")
        click_text(page2, "粗")
        page2.keyboard.press("End")
        page2.wait_for_timeout(80)
        page2.keyboard.press("Shift+ArrowLeft")
        page2.wait_for_timeout(80)
        assert page2.evaluate("() => getSelection().toString()") == "粗", "隐藏态下行尾选区应当只覆盖可见正文"
        page2.keyboard.type("替")
        page2.wait_for_timeout(250)
        assert page2_md() == "**替**\n", f"行尾选区输入吞了标记：{page2_md()!r}"
        # 对称：行首 Home + Shift+→ 同样只选到可见正文，输入后标记对仍然完整
        ink_load(page2, "**粗**\n", name="rule4.md")
        click_text(page2, "粗")
        page2.keyboard.press("Home")
        page2.wait_for_timeout(80)
        page2.keyboard.press("Shift+ArrowRight")
        page2.wait_for_timeout(80)
        assert page2.evaluate("() => getSelection().toString()") == "粗", "隐藏态下行首选区应当只覆盖可见正文"
        page2.keyboard.type("替")
        page2.wait_for_timeout(250)
        assert page2_md() == "**替**\n", f"行首选区输入吃掉了标记：{page2_md()!r}"
        cases.append("I7 隐藏态 Shift+←/→ 只选可见正文，输入后标记对完整（行尾/行首对称）")

        # I8 — 跨块选区（粗体里到下一段）删除：不吞没被选中的正文，也不留孤立标记。
        ink_load(page2, "**粗**\n\n第二段\n", name="rule5.md")
        page2.evaluate(
            """() => {
              const editor = document.getElementById('editor');
              const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
              const nodes = [];
              let node;
              while ((node = walker.nextNode())) {
                if (!node.parentElement?.closest('.syntax-mark')) nodes.push(node);
              }
              const first = nodes[0];                                  // 粗
              const second = nodes.find((n) => n.data.includes('第二段'));
              const sel = getSelection();
              sel.setBaseAndExtent(first, first.data.length, second, 2);
            }"""
        )
        page2.wait_for_timeout(80)
        page2.keyboard.press("Backspace")
        page2.wait_for_timeout(250)
        assert page2_md() == "**粗**段\n", f"跨块删除吞正文或留孤立标记：{page2_md()!r}"
        cases.append("I8 跨块删除保留未选中正文、标记保持成对")
        assert not page2_errors, page2_errors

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
