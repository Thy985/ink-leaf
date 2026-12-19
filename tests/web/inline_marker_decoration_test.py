"""Inline marker decoration contract (stage 2): markers are atomic decorations.

Pins the stage-2 contract in
``docs/superpowers/specs/2026-11-29-inline-marker-kernel-contract.md``: ``renderInline``
emits ``contenteditable=false`` ``.syntax-mark`` shells whose text is source, not
flow. The caret can never enter one, a selection treats them as atomic, and a
replacement that touches half of a pair rewrites the whole pair (I5).

Copy keeps the app's established contract: the clipboard carries the Markdown
source slice (markers included), because pasting ``粗体`` without ``**`` would
lose the formatting — the stage-1 review recorded this as by design.

Every case drives the app through a real click, a real drag or a real key —
never ``setBaseAndExtent`` onto a synthetic model offset.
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
RESULTS = ROOT / "test-results" / "web" / "inline-marker-decoration-results.json"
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
    ink_load(page, raw, name="inline-decoration.md")


def md(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def click_char(page, needle, at="start"):
    """Click the first real on-screen occurrence of ``needle``."""
    box = page.evaluate(
        """({ needle, at }) => {
          const editor = document.getElementById('editor');
          const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
          let node, found = null;
          while ((node = walker.nextNode())) {
            const i = node.data.indexOf(needle);
            if (i !== -1) { found = [node, i]; break; }
          }
          if (!found) return null;
          const [target, i] = found;
          const r = document.createRange();
          const start = at === 'start' ? i : i + needle.length - 1;
          r.setStart(target, start);
          r.setEnd(target, start + 1);
          const rect = r.getBoundingClientRect();
          return { x: at === 'start' ? rect.left + 1 : rect.right - 1, y: rect.top + rect.height / 2 };
        }""",
        {"needle": needle, "at": at},
    )
    if not box:
        return False
    page.mouse.click(box["x"], box["y"])
    page.wait_for_timeout(120)
    return True


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    context = browser.new_context(
        viewport={"width": 1440, "height": 1040},
        permissions=["clipboard-read"],
    )
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    boot(page)
    try:
        # D1 — markers are atomic decorations: contenteditable=false, aria-hidden,
        # carrying their source interval. The DOM structure is the contract.
        load(page, "前 **粗体** 后\n")
        info = page.evaluate(
            """() => {
              const marks = [...document.querySelectorAll('#editor .syntax-mark')];
              return marks.map((m) => ({
                mark: m.dataset.mark,
                at: m.dataset.at,
                end: m.dataset.end,
                editable: m.contentEditable,
                hidden: m.getAttribute('aria-hidden'),
              }));
            }"""
        )
        assert info == [
            {"mark": "strong", "at": "2", "end": "4", "editable": "false", "hidden": "true"},
            {"mark": "strong", "at": "6", "end": "8", "editable": "false", "hidden": "true"},
        ], info
        cases.append("D1 标记是带源区间的原子装饰壳")

        # D2 — 2026-12-19 D1 之后标记恒隐，屏幕上没有可点的标记壳：点正文左缘（标记原先渲染的
        # 位置）后输入，字符必须落在可见文本里，标记对保持完整。
        load(page, "**粗体**\n")
        assert click_char(page, "粗体")
        page.wait_for_timeout(100)
        page.keyboard.press("Home")
        page.wait_for_timeout(80)
        page.keyboard.type("甲")
        page.wait_for_timeout(150)
        after = md(page)
        assert after.count("**") == 2 and "甲" in after, after
        cases.append("D2 标记恒隐后点击正文边缘输入落在可见文本、标记对完整")

        # D3 — typing at the visible end inserts before the closing decoration.
        load(page, "**粗体**\n")
        assert click_char(page, "体", "end")
        page.keyboard.type("甲")
        page.wait_for_timeout(150)
        assert md(page) == "**粗体甲**\n", repr(md(page))
        cases.append("D3 可见末尾输入插到闭合标记之前")

        # D4 — Backspace with the caret after the closing decoration deletes the
        # previous visible character, never the atomic marker itself.
        load(page, "**粗体**\n")
        assert click_char(page, "体", "end")
        page.keyboard.press("End")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        assert md(page) == "**粗**\n", repr(md(page))
        cases.append("D4 行尾退格删可见字符、标记完整")

        # D5 — a drag that touches half of a pair rewrites the whole pair (I5):
        # start before the opening mark, end inside the content.
        load(page, "前 **粗体** 后\n")
        box = page.locator("#editor .paragraph .block-content").first.bounding_box()
        page.mouse.move(box["x"] + 2, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, steps=12)
        page.mouse.up()
        page.wait_for_timeout(200)
        page.keyboard.type("甲")
        page.wait_for_timeout(150)
        assert md(page) == "甲 后\n", repr(md(page))
        cases.append("D5 拖选碰到标记一半时整对一起变化")

        # D6 — a replacement fully inside the content keeps the pair: markup
        # survives a mid-run replacement (the pair is only rewritten when a
        # mark is touched). Clicking the end of 粗 and Shift+ArrowLeft selects
        # 粗 itself; replacing it keeps the pair around the new text.
        load(page, "前 **粗体** 后\n")
        assert click_char(page, "粗", "end")
        page.keyboard.press("Shift+ArrowLeft")
        page.wait_for_timeout(80)
        page.keyboard.type("甲")
        page.wait_for_timeout(150)
        assert md(page) == "前 **甲体** 后\n", repr(md(page))
        cases.append("D6 内容内替换保留标记对")

        # D7 — copy keeps the Markdown source contract: the clipboard carries the
        # source slice with markers (pasting it elsewhere must keep the formatting),
        # and the DOM selection never splits a decoration.
        load(page, "正文 **粗体** 完\n")
        box = page.locator("#editor .paragraph .block-content").first.bounding_box()
        page.mouse.move(box["x"] + 2, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.mouse.move(box["x"] + box["width"] - 2, box["y"] + box["height"] / 2, steps=12)
        page.mouse.up()
        page.wait_for_timeout(120)
        page.keyboard.press("Control+c")
        page.wait_for_timeout(150)
        clipboard = page.evaluate("() => navigator.clipboard.readText()")
        # The drag covers the visible line; the model slice ends at the visible end
        # (the trailing newline is not part of the DOM selection).
        assert clipboard == "正文 **粗体** 完", repr(clipboard)
        assert md(page) == "正文 **粗体** 完\n", repr(md(page))
        cases.append("D7 复制输出 Markdown 源文本且不改文档")

        # D8 — nested markers survive edits inside the label of a link.
        load(page, "[**粗**](https://x.com) 尾\n")
        # 标记恒隐后，「行首」与「标签起点」在屏幕上重合：打开文档时光标已经在行首，
        # 点击同一个视觉位置 Chromium 不会移动光标。先失焦，保证这次点击真的落到标签里。
        page.mouse.click(20, 20)
        page.wait_for_timeout(120)
        assert click_char(page, "粗")
        page.keyboard.type("甲")
        page.wait_for_timeout(150)
        after = md(page)
        assert after.count("**") == 2 and "https://x.com" in after, after
        assert click_char(page, "甲", "end")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        after = md(page)
        assert after.count("**") == 2 and "https://x.com" in after, after
        cases.append("D8 嵌套标记处输入与退格不损坏结构")

        # D9 — Backspace right after the opening mark unwraps that layer (I5):
        # both marks disappear, the content survives, undoable in one step.
        load(page, "**粗体**\n")
        assert click_char(page, "粗", "start")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        assert md(page) == "粗体\n", repr(md(page))
        cases.append("D9 开标记后 Backspace 解包该层")

        # D10 — link references: the close mark's source interval sits after the
        # label, so replacing the label never eats `][repo]` (review blocker).
        load(page, "Read [the repo][repo] now\n\n[repo]: https://example.com\n")
        assert click_char(page, "the", "end")
        for _ in range(3):
            page.keyboard.press("Shift+ArrowRight")
        page.wait_for_timeout(80)
        page.keyboard.type("X")
        page.wait_for_timeout(150)
        after = md(page)
        assert after.startswith("Read [theXpo]"), after
        assert "[repo]" in after and "https://example.com" in after, after
        cases.append("D10 引用链接替换不吞闭合标记")

        # D11 — dragging into the opening shell then typing must not be a silent
        # no-op: the caret snaps out of the shell and the character lands.
        load(page, "*斜体* and some more text here\n")
        box = page.locator("#editor .paragraph .block-content").first.bounding_box()
        page.mouse.move(box["x"] + 2, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.mouse.move(box["x"] + 30, box["y"] + box["height"] / 2, steps=8)
        page.mouse.up()
        page.wait_for_timeout(150)
        page.keyboard.type("X")
        page.wait_for_timeout(150)
        after = md(page)
        assert after != "*斜体* and some more text here\n", after
        assert "X" in after, after
        cases.append("D11 拖进开壳后输入不静默失效")

        # D12 — mixed marker pairs: Backspace after the second opening mark
        # unwraps that pair, the earlier pair stays balanced.
        load(page, "**a** **b**\n")
        assert click_char(page, "b", "start")
        page.keyboard.press("Home")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        after = md(page)
        assert after.count("*") % 2 == 0, after
        assert "a" in after and "b" in after, after
        cases.append("D12 混合标记行解包不破坏配对")

        # D13 — Backspace with the caret right AFTER the opening mark (open shell's
        # end) must unwrap THAT pair only, never pair the open shell with the next
        # pair's open and swallow the text between them (review C1).
        # `**a** and **b**` → `a and **b**` (one layer per press).
        for marker, text in (("**", "**a** and **b**\n"), ("*", "*a* and *b*\n"),
                             ("~~", "~~a~~ and ~~b~~\n"), ("`", "`a` and `b`\n")):
            load(page, text)
            assert click_char(page, "a", "start"), text
            page.keyboard.press("Backspace")
            page.wait_for_timeout(150)
            after = md(page)
            # 一次退包只解本对：开标记消失、正文保留、中间文本与后续对不受影响。
            assert after == text.replace(f"{marker}a{marker}", "a"), after
            assert after.count(marker) == 2, after
        cases.append("D13 开标记后 Backspace 只解本对、不跨对吞正文")

        # D16 — Backspace with the caret right after the content (before the close
        # shell, offset 3 in `**a** and **b**`) must delete one visible character
        # (`a`), never pair the close shell with the next pair's open and swallow
        # the middle text (review C1's original reproduction gave `**a and b**`).
        load(page, "**a** and **b**\n")
        assert click_char(page, "a", "end")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        after = md(page)
        assert after == "**** and **b**\n", repr(after)
        cases.append("D16 闭壳前退包删一个可见字符、不跨对吞正文")

        # D14 — dragging into a NON-first block and typing must not rewrite the
        # selection start into the previous block (review C2: block-internal
        # marker ranges were compared against full-text selection coordinates).
        load(page, "para one\n\nxx **bold** yy\n")
        box = page.locator("#editor .paragraph").nth(1).bounding_box()
        target = page.evaluate(
            """() => {
              const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
              let node;
              while ((node = walker.nextNode())) {
                const i = node.data.indexOf('bold');
                if (i !== -1) {
                  const r = document.createRange();
                  r.setStart(node, i); r.setEnd(node, i + 4);
                  const rect = r.getBoundingClientRect();
                  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                }
              }
              return null;
            }"""
        )
        page.mouse.move(box["x"] + 2, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.mouse.move(target["x"], target["y"], steps=12)
        page.mouse.up()
        page.wait_for_timeout(200)
        page.keyboard.type("Q")
        page.wait_for_timeout(150)
        after = md(page)
        assert after == "para one\n\nQ yy\n", repr(after)
        cases.append("D14 非首块拖选后替换不销毁前块文本")

        # D14b — D14 again, with the syntax shells widened to the width CI's font gives them.
        # While a pointer drag is in progress the app must not flip the active block: showing
        # the hidden `**` shells shifts the text under a stationary pointer, and the selection
        # stops before them (CI: typing Q gave `Q**bold** yy`). Pixel-luck decides whether a
        # plain D14 catches it, so widen the shells instead of hoping.
        page.evaluate(
            """() => {
              const style = document.createElement('style');
              style.id = 'test-wide-markers';
              style.textContent = '.syntax-mark{letter-spacing:7px}';
              document.head.append(style);
            }"""
        )
        try:
            load(page, "para one\n\nxx **bold** yy\n")
            page.evaluate(
                """() => {
                  const first = document.querySelector('#editor .block');
                  const r = document.createRange(); r.selectNodeContents(first); r.collapse(true);
                  const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
                  document.getElementById('editor').focus();
                }"""
            )
            page.wait_for_timeout(150)
            wide_box = page.evaluate(
                """() => {
                  const block = [...document.querySelectorAll('#editor .block')]
                    .find((b) => b.textContent.includes('bold'));
                  const box = block.getBoundingClientRect();
                  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
                  let node;
                  while ((node = walker.nextNode())) {
                    const i = node.data.indexOf('bold');
                    if (i !== -1) {
                      const r = document.createRange();
                      r.setStart(node, i); r.setEnd(node, i + 4);
                      const rect = r.getBoundingClientRect();
                      return { startX: box.x + 2, startY: box.y + box.height / 2,
                               x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                    }
                  }
                  return null;
                }"""
            )
            page.mouse.move(wide_box["startX"], wide_box["startY"])
            page.mouse.down()
            page.mouse.move(wide_box["x"], wide_box["y"], steps=12)
            page.mouse.up()
            page.wait_for_timeout(200)
            page.keyboard.type("Q")
            page.wait_for_timeout(150)
            wide_after = md(page)
            assert wide_after == "para one\n\nQ yy\n", repr(wide_after)
        finally:
            page.evaluate("() => document.getElementById('test-wide-markers')?.remove()")
        cases.append("D14b 加宽语法壳的拖选仍以「指针下的词」为锚，不被壳宽推移")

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
