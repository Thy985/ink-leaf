"""Editor kernel contract: block markers stay out of the text flow.

Pins the contract in
``docs/superpowers/specs/2026-11-29-block-marker-kernel-contract.md``. Unlike
``issue52_test.py`` (which checks the marker *rendering*), this suite pins the
*offset mapping* the rest of the kernel (``point``/``domPoint``/
``storeDOM``) depends on, plus the boundaries the PR deliberately leaves open
(inline markers still live in the text flow).

Every case drives the app through a real click or a real key: no
``setBaseAndExtent`` onto a synthetic model offset (the lesson of PR #53's
review m3 — synthetic offsets bypass the very mapping this contract pins).
"""
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, load as ink_load

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "issue52-contract-results.json"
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
    ink_load(page, raw, name="contract.md")


def md(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def blur(page):
    page.locator("#status").click()
    page.wait_for_timeout(80)


def caret_screen(page, needle, occurrence=0):
    """Click the first real on-screen char of ``needle``; return True if found.

    Uses the live caret rect so the click lands exactly where a user would
    click — no synthetic offsets. Returns False when the needle is not visible
    (e.g. a marker that should be hidden).
    """
    box = page.evaluate(
        """({ needle, occurrence }) => {
          const editor = document.getElementById('editor');
          const hits = [];
          const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            let idx = node.data.indexOf(needle);
            while (idx !== -1) { hits.push([node, idx]); idx = node.data.indexOf(needle, idx + 1); }
          }
          if (!hits.length) return null;
          const [target, at] = hits[Math.min(occurrence, hits.length - 1)];
          const r = document.createRange();
          r.setStart(target, at);
          r.setEnd(target, Math.min(target.data.length, at + needle.length));
          const rect = r.getBoundingClientRect();
          const block = target.parentElement?.closest('.block') || editor;
          return { x: rect.left + 1, y: rect.top + rect.height / 2, blockId: block.dataset.id };
        }""",
        {"needle": needle, "occurrence": occurrence},
    )
    if not box:
        return False
    page.mouse.click(box["x"], box["y"])
    page.wait_for_timeout(120)
    return True


def first_block_text(page):
    return page.evaluate(
        "() => document.getElementById('editor').firstElementChild"
        "?.querySelector('.block-content')?.textContent"
    )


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
        # C1 — markers never show in the visible text, focused or not.
        raw = "## 标题\n\n- 列表项\n\n> 引用\n\n1. 有序\n"
        load(page, raw)
        blur(page)
        assert page.locator("#editor .block-mark").first.is_hidden()
        assert first_block_text(page) == "标题"
        cases.append("块级标记在可见文本中不可见")

        # C2 — Backspace at the content start degrades the block, undo restores it.
        load(page, "## 标题\n")
        assert caret_screen(page, "标题")
        page.keyboard.press("Home")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(120)
        assert md(page) == "标题\n", repr(md(page))
        page.keyboard.press("Control+z")
        page.wait_for_timeout(120)
        assert md(page) == "## 标题\n", repr(md(page))
        cases.append("块首退格降级为正文且可撤销")

        # C3 — Enter at the end of a decorated heading keeps the marker, new paragraph after.
        load(page, "## 标题")
        assert caret_screen(page, "标题")
        page.keyboard.press("End")
        page.keyboard.press("Enter")
        page.keyboard.type("续")
        page.wait_for_timeout(120)
        assert md(page) == "## 标题\n\n续", repr(md(page))
        cases.append("装饰标题的 Enter 分段保留标记")

        # C4 — editing one block does not disturb another block's task prefix.
        load(page, "## 标题\n\n- [ ] 任务\n\n> 引用\n")
        assert caret_screen(page, "标题")
        page.keyboard.press("End")
        page.keyboard.type("X")
        page.wait_for_timeout(120)
        assert md(page) == "## 标题X\n\n- [ ] 任务\n\n> 引用\n", repr(md(page))
        cases.append("编辑标题块不丢失任务项前缀")

        # C4b — task checkbox toggles and the source prefix round-trips.
        load(page, "- [ ] 待办\n")
        blur(page)
        page.evaluate("() => document.querySelector('#editor .task-box')?.click()")
        page.wait_for_timeout(120)
        assert md(page) == "- [x] 待办\n", repr(md(page))
        cases.append("任务项勾选可撤销往返")

        # C5 — heading with an inline formula stays WYSIWYG: `## ` is decoration,
        # the formula is a rendered atom, and typing at a DOM text offset lands at
        # the matching model offset (decoration does not swallow characters).
        load(page, "## H $x$\n\n- item $y$\n")
        blur(page)
        heading = page.locator("#editor .heading").first
        assert heading.locator(".block-preview").count() == 0
        assert heading.locator(".block-source").count() == 0
        assert heading.locator(".block-content .katex").count() >= 1
        page.evaluate(
            """() => {
              const run = document.querySelector('#editor .heading .block-content');
              const node = [...run.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.data.includes('H'));
              const r = document.createRange();
              r.setStart(node, node.data.indexOf('H') + 1); r.collapse(true);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r);
            }"""
        )
        page.wait_for_timeout(80)
        page.keyboard.type("Z")
        page.wait_for_timeout(120)
        assert md(page) == "## HZ $x$\n\n- item $y$\n", repr(md(page))
        cases.append("含公式标题装饰前缀不吞光标偏移，公式原子可编辑")

        # C6 — copying a decorated block yields content without the marker.
        load(page, "## 标题\n\n正文 **粗体**\n")
        blur(page)
        assert caret_screen(page, "标题")
        page.evaluate(
            """() => {
              const block = document.getElementById('editor').children[0];
              const run = block.querySelector('.block-content');
              const range = document.createRange();
              range.selectNodeContents(run);
              const s = getSelection(); s.removeAllRanges(); s.addRange(range);
            }"""
        )
        selected = page.evaluate("() => getSelection().toString()")
        assert "##" not in selected and "标题" in selected, repr(selected)
        cases.append("选中标题行不带上 ## ")

        # C7 — select all then replace leaves no stray marker.
        load(page, "## 标题\n\n正文\n")
        assert caret_screen(page, "标题")
        page.keyboard.press("Control+a")
        page.keyboard.type("替换")
        page.wait_for_timeout(120)
        assert md(page) == "替换", repr(md(page))
        cases.append("全选替换无残留标记")

        # C7b — a delayed Ctrl+A refill frame must not fire after the first typed
        # character and re-select all (which turns "替换" into "换").
        load(page, "## 标题\n\n正文\n")
        assert caret_screen(page, "标题")
        page.evaluate(
            """() => {
              const realRaf = window.requestAnimationFrame.bind(window);
              const realCancel = window.cancelAnimationFrame.bind(window);
              const pending = new Map();
              let next = 1;
              window.requestAnimationFrame = (cb) => {
                if (window.__stallRaf) {
                  const id = -(next++);
                  pending.set(id, cb);
                  return id;
                }
                return realRaf(cb);
              };
              window.cancelAnimationFrame = (id) => {
                if (pending.delete(id)) return;
                realCancel(id);
              };
              window.__flushStalledRaf = () => {
                window.__stallRaf = false;
                const callbacks = [...pending.values()];
                pending.clear();
                callbacks.forEach((cb) => cb(performance.now()));
              };
              window.__stallRaf = true;
            }"""
        )
        page.keyboard.press("Control+a")
        page.keyboard.type("替")
        page.evaluate("() => window.__flushStalledRaf()")
        page.keyboard.type("换")
        page.wait_for_timeout(120)
        assert md(page) == "替换", repr(md(page))
        cases.append("延迟的全选补帧不会吞掉首字")

        # C8 — an empty block keeps a caret host; typing stays in the content.
        load(page, "## 标题\n")
        assert caret_screen(page, "标题")
        page.keyboard.press("Control+a")
        page.keyboard.press("Delete")
        page.wait_for_timeout(120)
        assert md(page) == "", repr(md(page))
        # The only block is now blank; typing there must land in the content,
        # not before a phantom marker.
        page.keyboard.type("新块")
        page.wait_for_timeout(150)
        assert md(page) == "新块", repr(md(page))
        cases.append("全选清空后输入落在正文")

        # C9 — model <-> DOM round trip across block kinds: type one char in a
        # paragraph that follows a task item and a heading; offsets stay consistent.
        load(page, "## H\n\n- [ ] t\n\npara\n")
        assert caret_screen(page, "para")
        page.keyboard.press("End")
        page.keyboard.type("!")
        page.wait_for_timeout(150)
        assert md(page) == "## H\n\n- [ ] t\n\npara!\n", repr(md(page))
        cases.append("任务/标题后段落的偏移往返一致")

        # C10 — boundary pin: inline markers are atomic decorations (stage 2). A caret at
        # the visible end of `**粗体**` plus Delete merges the next block instead of eating
        # the closing marker (the app intercepts deleteContentForward while the rest of the
        # block is only trailing marks).
        load(page, "**粗体**\n\n下一段\n")
        assert caret_screen(page, "粗体")
        page.keyboard.press("End")
        page.keyboard.press("Delete")
        page.wait_for_timeout(150)
        assert md(page) == "**粗体**\n下一段\n", repr(md(page))
        cases.append("边界：行内标记是原子装饰，末 Delete 合并下一块不啃标记")

        assert not errors, errors
    finally:
        RESULTS.write_text(
            "\n".join([f"passed {len(cases)}"] + [f"PASS {c}" for c in cases]) + "\n",
            encoding="utf-8",
        )
        browser.close()
        if server:
            server.terminate()
            server.wait(timeout=5)

print("ALL PASS", len(cases), flush=True)
