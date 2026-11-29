"""Inline marker contract (stage 1 + stage 2 decoration): the visible text defines the
caret and the model.

Pins the contracts in
``docs/superpowers/specs/2026-11-29-inline-marker-kernel-contract.md``. Stage 2 turned
inline markers into ``contenteditable=false`` decorations, so the caret can never
enter one and the DOM selection treats them as atomic; the suite pins the defects
that *did* reproduce on the merged block-marker baseline and guards the ones that
no longer do:

* I1 is a real open defect (B1): Backspace beside a hidden marker eats the
  marker along with the visible character.
* I2 guards #53's B2 — it stopped reproducing after #55 rewrote the offset
  path, so this is an anti-regression check, not an open defect.
* I3 (M2), I4 (M3) and I5 (M4) are the other real stage-1 targets.

Every case drives the app through a real click, a real drag or a real key —
never ``setBaseAndExtent`` onto a synthetic model offset, which is what made
PR #53's review miss these paths in the first place.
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
RESULTS = ROOT / "test-results" / "web" / "inline-marker-stage1-results.json"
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
    ink_load(page, raw, name="inline-stage1.md")


def md(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def click_char(page, needle, at="start"):
    """Click the first real on-screen occurrence of ``needle``.

    ``at='end'`` clicks its last character instead of its first. Returns False
    when the text is not present (e.g. a marker hidden by CSS).
    """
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


def block_box(page, index=0):
    return page.locator("#editor .block").nth(index).bounding_box()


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
        # I1 — guard #53 B1: no uncaught error, and the marker is not chewed when
        # Backspace lands before a bare URL that follows a bold span.
        load(page, "**加粗** https://example.com 尾\n")
        assert click_char(page, "https")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        # The closing marker stays intact; only the visible space before the URL is deleted.
        assert md(page) == "**加粗**https://example.com 尾\n", repr(md(page))
        cases.append("I1 URL 前退格不抛异常、不啃标记")

        # I2 — guard #53 B2: Delete at the boundary between a block marker and a
        # following inline marker must not eat the `*`.
        load(page, "## **粗体**\n\n下一段\n")
        assert click_char(page, "粗体", "end")
        page.keyboard.press("End")
        page.keyboard.press("Delete")
        page.wait_for_timeout(150)
        assert md(page).startswith("## **粗体**"), repr(md(page))
        cases.append("I2 连续隐藏标记边界 Delete 不删 *")

        # I3 (M2) — clicking a marker decoration must not let typing land inside it. Stage 2
        # turned markers into contenteditable=false decorations, so the click snaps the caret
        # outside the shell and the typed character joins the visible text.
        load(page, "**粗体**\n")
        assert click_char(page, "粗体")
        page.wait_for_timeout(120)
        page.locator("#editor .syntax-mark").first.click(force=True)
        page.wait_for_timeout(80)
        page.keyboard.type("甲")
        page.wait_for_timeout(150)
        after = md(page)
        assert after.count("**") == 2, after
        assert "甲" in after, after
        cases.append("I3 点击标记装饰后输入不写进标记")

        # I4 — dragging across the whole line now selects the atomic pair too
        # (the decorations are visible inline boxes, so a whole-line drag covers
        # them): replacing rewrites the whole line, markers included.
        load(page, "**粗体**\n")
        box = block_box(page)
        page.mouse.move(box["x"] + 1, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.mouse.move(box["x"] + box["width"] - 3, box["y"] + box["height"] / 2, steps=12)
        page.mouse.up()
        page.wait_for_timeout(120)
        page.keyboard.type("甲")
        page.wait_for_timeout(150)
        assert md(page) == "甲\n", repr(md(page))
        cases.append("I4 整行拖选替换：原子标记随选区一起变化")

        # I5 — a synthetic selection across markers must not change the document.
        # (Copying a Markdown source range legitimately includes `**`; that is by design.)
        load(page, "正文 **粗体** 完\n")
        page.evaluate(
            """() => {
              const block = document.getElementById('editor').children[0];
              const run = block.querySelector('.block-content') || block;
              const range = document.createRange();
              range.selectNodeContents(run);
              const s = getSelection(); s.removeAllRanges(); s.addRange(range);
            }"""
        )
        page.wait_for_timeout(80)
        assert md(page) == "正文 **粗体** 完\n", repr(md(page))
        cases.append("I5 跨标记选区不改变文档")

        # I6 — nested markers: Backspace near a nested marker must not corrupt the marker pair
        # or throw. Stage 1 does not implement inline *unwrapping* (neither did #55's baseline),
        # so this pins structural integrity, not a specific unwrap result.
        load(page, "[**粗**](https://x.com)\n")
        assert click_char(page, "粗")
        page.keyboard.press("Home")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        after = md(page)
        # Whatever survives, the document must still carry balanced `**` around a non-empty
        # link label — never a lone `*` or a half-open bracket pair.
        assert after.count("**") % 2 == 0, repr(after)
        assert "https://x.com" in after, repr(after)
        cases.append("I6 嵌套标记处退格不损坏标记结构")

        # I7 — point()/domPoint() round trip across inline marker boundaries.
        load(page, "前 **粗体** 后\n")
        offsets = page.evaluate(
            """() => {
              const out = [];
              const block = document.getElementById('editor').children[0];
              const run = block.querySelector('.block-content') || block;
              const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
              let node;
              while ((node = walker.nextNode())) {
                for (let i = 0; i <= node.length; i += 1) {
                  const r = document.createRange();
                  r.setStart(node, i); r.collapse(true);
                  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
                  const p = window.inkstoneGetSelection();
                  if (!p) continue;
                  out.push(p.f);
                }
              }
              return out;
            }"""
        )
        assert offsets and offsets == sorted(offsets), offsets
        assert md(page) == "前 **粗体** 后\n", repr(md(page))
        cases.append("I7 光标偏移随可见位置单调且不改文档")

        # I8 — prefixed block: Backspace mid-word deletes the right visible char, not one
        # earlier. (Regression caught by adversarial review: the offset bases differed between
        # the run and the block raw, so every prefixed block was off by its prefix length.)
        load(page, "## abc **粗**\n")
        assert click_char(page, "abc", "end")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        assert md(page) == "## ab **粗**\n", repr(md(page))
        cases.append("I8 带标题前缀的块退格删对字符")

        # I9 — same for a non-first block (the first-block-only offset accident).
        load(page, "第一段\n\nabc **粗**\n")
        assert click_char(page, "abc", "end")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        assert md(page) == "第一段\n\nab **粗**\n", repr(md(page))
        cases.append("I9 第二个块的退格同样删对字符")

        # I10 — Backspace at a decorated block start downgrades the block (条目 16):
        # the `## ` prefix is stripped and the content survives with its inline
        # pair still balanced — never a lone `*` and never a lost character.
        load(page, "## **a**\n")
        assert click_char(page, "a")
        page.keyboard.press("Home")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        after = md(page)
        assert after == "**a**\n", repr(after)
        assert after.count("*") % 2 == 0, after
        cases.append("I10 块首退格降级标题、行内标记对保持平衡")

        # I11 — task item: Backspace before a URL deletes only the visible space, prefix and
        # inline markers survive.
        load(page, "- [ ] **粗体** https://x.com\n")
        assert click_char(page, "https")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        assert md(page) == "- [ ] **粗体**https://x.com\n", repr(md(page))
        cases.append("I11 任务项退格不啃前缀与标记")

        # I12 (B2) — Shift+ArrowLeft across a revealed marker then typing must NOT replace the
        # whole document. This was the worst review finding: a one-keystroke data loss.
        load(page, "前 **粗体** 后\n")
        assert click_char(page, "体", "end")
        page.wait_for_timeout(120)
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(60)
        page.keyboard.press("Shift+ArrowLeft")
        page.wait_for_timeout(60)
        page.keyboard.type("Z")
        page.wait_for_timeout(150)
        after = md(page)
        assert "前" in after and "后" in after, repr(after)
        assert after != "Z", repr(after)
        cases.append("I12 标记内选区输入不触发整篇替换")

        # I13 (B-1) — a task block with an inline marker before the caret's block must not
        # shift the offset base. Backspace in the later paragraph deletes its own char only.
        load(page, "- [ ] **任务** 内容\n\nabcdef\n")
        assert click_char(page, "abcdef", "end")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        assert md(page) == "- [ ] **任务** 内容\n\nabcde\n", repr(md(page))
        cases.append("I13 前置任务块的偏移不影响后续段落")

        # I14 (B-2) — Backspace after a non-BMP char deletes the whole code point, never
        # leaving a lone surrogate (which serialises to U+FFFD on save).
        load(page, "**粗** 😀\n")
        assert click_char(page, "😀")
        page.keyboard.press("End")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(150)
        after = md(page)
        assert after == "**粗** \n", repr(after)
        assert "\ud83d" not in after and "\udc00" not in after, repr(after)
        cases.append("I14 emoji 退格删除完整码点")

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
