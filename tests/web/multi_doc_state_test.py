"""Multi-document state isolation contract (item 21).

Pins the item-21 contract: switching documents must not lose the undo stack,
caret, selection or scroll position; each document keeps its own history and
AI context. Drafts are keyed per document (Web: `${STORAGE}.web:<name>`),
the legacy single-key draft still reads once as a migration fallback.

Saved state carries an identity (the text it was saved with): it is restored only
when the key is reloaded with text this document instance actually had. The same
key with different content is another document (M9), not a switch-back.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, load as ink_load, markdown_settled

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "multi-doc-state-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

DOC_A = "多文档甲.md"
DOC_B = "多文档乙.md"
DOC_SAME = "同名.md"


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


def type_text(page, text):
    # Click at the end of the LAST text node so the typed char appends to the
    # document (block-center clicks land mid-text or before the first char).
    box = page.evaluate(
        """() => {
          const editor = document.getElementById('editor');
          const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
          let node, last = null;
          while ((node = walker.nextNode())) last = node;
          if (!last) return null;
          const r = document.createRange();
          r.setStart(last, last.data.length); r.setEnd(last, last.data.length);
          const rect = r.getBoundingClientRect();
          return { x: rect.left + 1, y: rect.top + rect.height / 2 };
        }"""
    )
    page.mouse.click(box["x"], box["y"])
    page.keyboard.type(text)
    page.wait_for_timeout(150)


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    context = browser.new_context(viewport={"width": 1440, "height": 1040})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    boot(page)
    try:
        # M1 — open A, edit it (undo entry lands in A's stack; position is
        # irrelevant — the edit must be undoable, not where it landed).
        ink_load(page, "文档甲第一段\n\n文档甲第二段\n", name=DOC_A)
        type_text(page, "X")
        page.wait_for_timeout(150)
        assert "X" in md(page) and md(page).startswith("文档甲第一段"), md(page)
        aEdited = md(page)
        cases.append("M1 文档甲编辑入栈")
        # persist 有 250ms 防抖：等它落盘再切文档，否则打开 B 的 persist 会取消
        # 甲的挂起计时器，甲的分键草稿永远写不出去。
        page.wait_for_timeout(400)

        # M2 — open B; A's draft must be saved under A's key (not overwritten).
        ink_load(page, "文档乙第一段\n\n文档乙第二段\n", name=DOC_B)
        assert md(page) == "文档乙第一段\n\n文档乙第二段\n", md(page)
        # persist has a 250ms debounce; wait for it to flush before reading keys.
        page.wait_for_timeout(400)
        keys = page.evaluate(
            """() => Object.keys(localStorage)
              .filter((k) => k.startsWith('inkstone.draft.v03'))"""
        )
        assert any(DOC_A in k for k in keys), keys
        assert any(DOC_B in k for k in keys), keys
        cases.append("M2 草稿按文档分键、两文档并存")

        # M3 — A's keyed draft still holds A's edit after B was opened (opening B
        # must not overwrite A's key), and a reload restores the LAST doc (B)
        # while A's keyed draft keeps the edit.
        aDraft = page.evaluate(
            """() => {
              const raw = localStorage.getItem('inkstone.draft.v03.web:""" + DOC_A + """');
              return raw ? JSON.parse(raw).text : null;
            }"""
        )
        assert aDraft == aEdited, aDraft
        page.wait_for_timeout(400)
        page.reload()
        app_ready(page)
        page.wait_for_timeout(200)
        assert md(page) == "文档乙第一段\n\n文档乙第二段\n", md(page)
        aDraftAfter = page.evaluate(
            """() => {
              const raw = localStorage.getItem('inkstone.draft.v03.web:""" + DOC_A + """');
              return raw ? JSON.parse(raw).text : null;
            }"""
        )
        assert aDraftAfter == aEdited, aDraftAfter
        cases.append("M3 甲的分键草稿跨重启保留、乙为当前文档")

        # M4 — B's edits never enter A's keyed draft: after opening B and editing
        # it, A's keyed draft (written when A was edited) must still hold only
        # A's own edit — no Y, no B content.
        ink_load(page, "文档乙第一段\n\n文档乙第二段\n", name=DOC_B)
        type_text(page, "Y")
        page.wait_for_timeout(400)
        bDraft = page.evaluate(
            """() => {
              const raw = localStorage.getItem('inkstone.draft.v03.web:""" + DOC_B + """');
              return raw ? JSON.parse(raw).text : null;
            }"""
        )
        assert "Y" in bDraft, bDraft
        aDraftAfter = page.evaluate(
            """() => {
              const raw = localStorage.getItem('inkstone.draft.v03.web:""" + DOC_A + """');
              return raw ? JSON.parse(raw).text : null;
            }"""
        )
        assert aDraftAfter == aEdited, aDraftAfter
        assert "Y" not in aDraftAfter, aDraftAfter
        cases.append("M4 乙的编辑不进入甲的分键草稿")

        # M5 — scroll position is restored on switch back, exactly and at once.
        # .paper-scroll is scroll-behavior:smooth on desktop: a plain assignment
        # animates (0 → 4 → 182 → 265 → 300 over ~250 ms locally, still 163 at
        # 500 ms on the slower CI runner). The setup must set the offset without
        # animating AND remove its inline override afterwards, otherwise the test
        # itself disables smooth scrolling and the restore looks instant regardless
        # of the product code. The assertion reads the offset as soon as the
        # document has settled (two frames): an animated restore is still near
        # its start there, an instant one is already at the saved position.
        long_a = "文档甲第一段\n\n" + "行\n" * 60 + "\n文档甲尾段\n"
        ink_load(page, long_a, name=DOC_A)
        page.wait_for_timeout(300)
        page.evaluate(
            """() => { const el = document.getElementById('paper-scroll');
                      el.style.scrollBehavior = 'auto'; el.scrollTop = 300; el.style.scrollBehavior = ''; }"""
        )
        assert page.evaluate("() => document.getElementById('paper-scroll').scrollTop") == 300
        ink_load(page, "文档乙第一段\n\n文档乙第二段\n", name=DOC_B)
        page.wait_for_timeout(300)
        ink_load(page, long_a, name=DOC_A)
        settled = page.evaluate(
            """() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(
                 () => resolve(document.getElementById('paper-scroll').scrollTop))))"""
        )
        assert settled == 300, settled
        cases.append("M5 切回甲恢复滚动位置")

        # M6 — AI context binds per document: switching documents resets the
        # AI panel (resetAIContext clears the chat DOM) — no cross-doc bleed.
        # That DOM only exists with desktop.ai. On the Web the panel is the
        # unavailable shell (item 17A), so this case can pin only that the panel
        # survives a document switch. The chat-clearing half has no automated
        # coverage yet (desktop e2e runs without a provider) — stated, not faked.
        # Before 17A this block passed vacuously: no panel existed, so
        # `!undefined?.hidden` was always true.
        if page.evaluate("() => !!window.desktop?.ai"):
            page.keyboard.press("Control+Space")
        else:
            # 三态控件只在面板头，工具栏只留「⋯ → AI 面板」这个开关。
            page.locator("#more-toggle").click()
            page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(200)
        openA = page.evaluate(
            """() => ({
              visible: !document.getElementById('ai-panel')?.hidden,
            })"""
        )
        assert openA["visible"], openA
        page.evaluate(
            """() => {
              const chat = document.getElementById('ai-messages');
              if (chat) chat.innerHTML = '<div class="ai-message">旧文档的问答残迹</div>';
            }"""
        )
        ink_load(page, "文档乙第一段\n\n文档乙第二段\n", name=DOC_B)
        page.wait_for_timeout(250)
        switched = page.evaluate(
            """() => ({
              visible: !document.getElementById('ai-panel')?.hidden,
              chat: document.getElementById('ai-messages')?.innerHTML || '',
              md: window.inkstone.getMarkdown(),
            })"""
        )
        assert switched["md"] == "文档乙第一段\n\n文档乙第二段\n", switched
        assert switched["visible"], switched
        assert "旧文档的问答残迹" not in switched["chat"], switched
        cases.append("M6 AI 面板随文档切换保持打开、不串台（Web 端为空态壳；问答清空无自动化覆盖）")

        # M7 — switch-back undo reverts THIS document's edit, never injects the
        # other document's text (MEDIUM-2: undo-to-bottom must land on the doc's
        # open-time baseline, not empty/other-doc text).
        ink_load(page, "文档甲第一段\n\n文档甲第二段\n", name=DOC_A)
        type_text(page, "X")
        page.wait_for_timeout(400)
        ink_load(page, "文档乙第一段\n\n文档乙第二段\n", name=DOC_B)
        type_text(page, "Y")
        page.wait_for_timeout(400)
        ink_load(page, "文档甲第一段\n\n文档甲第二段\n", name=DOC_A)
        page.wait_for_timeout(300)
        page.keyboard.press("Control+z")
        page.wait_for_timeout(200)
        afterUndo = md(page)
        assert "X" not in afterUndo, afterUndo
        assert "Y" not in afterUndo, afterUndo
        assert afterUndo == "文档甲第一段\n\n文档甲第二段\n", afterUndo
        page.keyboard.press("Control+z")
        page.wait_for_timeout(200)
        # Undo to the baseline: the document's open-time text, never empty or
        # the other document's text.
        assert md(page) == "文档甲第一段\n\n文档甲第二段\n", md(page)
        cases.append("M7 切回甲撤销只退本档编辑、撤到底回基线")

        # M8 — caret restores to A's saved position after switching back (the
        # selection saved in saveDocState round-trips through restoreDocState).
        ink_load(page, "文档甲第一段\n\n文档甲第二段\n", name=DOC_A)
        type_text(page, "Z")
        page.wait_for_timeout(400)
        caretBefore = page.evaluate(
            """() => {
              const s = window.inkstoneGetSelection();
              return s ? { a: s.a, f: s.f } : null;
            }"""
        )
        ink_load(page, "文档乙第一段\n\n文档乙第二段\n", name=DOC_B)
        page.wait_for_timeout(300)
        ink_load(page, "文档甲第一段\n\n文档甲第二段\n", name=DOC_A)
        page.wait_for_timeout(300)
        caretAfter = page.evaluate(
            """() => {
              const s = window.inkstoneGetSelection();
              return s ? { a: s.a, f: s.f } : null;
            }"""
        )
        assert caretAfter and caretAfter["a"] == caretBefore["a"], (caretBefore, caretAfter)
        cases.append("M8 切回甲恢复光标位置")

        # M9 — reopening a DIFFERENT document under the same key (Web keys drafts
        # by file name, so two README.md collide) is a fresh document: it inherits
        # no undo stack, caret or active block from the previous one. Before the
        # fix the saved caret landed on whatever the new content had at that
        # offset (inside a formula → source-editing state) and Ctrl+Z resurrected
        # the other document's text.
        ink_load(page, "同名开头\n\n第一份正文\n", name=DOC_SAME)
        type_text(page, "Q")
        page.wait_for_timeout(400)
        assert "Q" in md(page), md(page)
        ink_load(page, "另一篇\n\n正文 $a^2$。\n", name=DOC_SAME)
        page.wait_for_timeout(300)
        fresh = page.evaluate(
            """() => ({
              // The formula paragraph must not be active: an active rich block is
              // the source-editing state the stale caret used to trigger on open.
              richActive: document.querySelectorAll('#editor > .rich-block.active').length,
              activeText: [...document.querySelectorAll('#editor > .active')].map((e) => e.textContent),
              sel: window.inkstoneGetSelection(),
            })"""
        )
        assert fresh["richActive"] == 0, fresh
        assert not any("第一份正文" in t or "$a^2$" in t for t in fresh["activeText"]), fresh
        assert fresh["sel"] and fresh["sel"]["a"] == 0 and fresh["sel"]["f"] == 0, fresh
        assert md(page) == "另一篇\n\n正文 $a^2$。\n", md(page)
        # type_text clicks the last text node, which inside this document is the
        # formula's rendered output; move the caret to the end of the doc instead.
        page.keyboard.press("Control+End")
        page.keyboard.type("R")
        page.wait_for_timeout(400)
        assert "R" in md(page) and md(page).startswith("另一篇"), md(page)
        for _ in range(4):
            page.keyboard.press("Control+z")
            page.wait_for_timeout(200)
            after = md(page)
            assert "第一份正文" not in after and "Q" not in after, after
            assert after.startswith("另一篇"), after
        assert md(page) == "另一篇\n\n正文 $a^2$。\n", md(page)
        cases.append("M9 同名不同内容再打开视为新文档，不继承撤销栈/光标/激活块")

        # M10 — the undo stack really survives a switch. The state must be saved
        # BEFORE the load path resets it; an empty saved stack still passed M7
        # (undo was a no-op that left the open-time text in place), so this case
        # comes back to the EDITED text and requires undo to revert the edit.
        ink_load(page, "文档甲第一段\n\n文档甲第二段\n", name=DOC_A)
        page.keyboard.press("Control+End")
        page.keyboard.type("W")
        page.wait_for_timeout(400)
        aEditedW = md(page)
        assert "W" in aEditedW, aEditedW
        ink_load(page, "文档乙第一段\n\n文档乙第二段\n", name=DOC_B)
        ink_load(page, aEditedW, name=DOC_A)
        page.wait_for_timeout(300)
        assert md(page) == aEditedW, md(page)
        page.keyboard.press("Control+z")
        page.wait_for_timeout(200)
        assert md(page) == "文档甲第一段\n\n文档甲第二段\n", md(page)
        page.keyboard.press("Control+y")
        page.wait_for_timeout(200)
        assert md(page) == aEditedW, md(page)
        cases.append("M10 切回后撤销真的撤掉本档编辑、重做恢复（撤销栈非空）")

        # M11 — every draft writer uses the per-document key (review F1 of PR
        # #61). The debounced persist moved to keyed drafts, but the lifecycle
        # flush (backgrounded / pagehide) and beforeunload still wrote the legacy
        # single key, which boot ignores once a keyed draft exists: an edit made
        # inside the 250 ms window was lost on restart. Assert on localStorage
        # right after the synthetic dispatch — the reload below fires the real
        # pagehide/beforeunload and would otherwise mask a non-firing listener.
        def draft_text(page, key):
            raw = page.evaluate("(k) => localStorage.getItem(k)", key)
            return json.loads(raw)["text"] if raw else None

        def edit_within_debounce(page, ch):
            # After a reload the editor has no caret: without focusing it first,
            # Ctrl+End and the typed text go nowhere.
            page.locator("#editor").click()
            page.keyboard.press("Control+End")
            page.keyboard.type(ch)
            page.wait_for_timeout(60)  # < 250 ms: the debounced write has not run
            edited = md(page)
            assert ch in edited, edited
            return edited

        legacy = draft_text(page, "inkstone.draft.v03")
        for label, dispatch in (
            ("pagehide", "() => window.dispatchEvent(new PageTransitionEvent('pagehide'))"),
            (
                "hidden",
                """() => {
                  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
                  document.dispatchEvent(new Event('visibilitychange'));
                }""",
            ),
            (
                "beforeunload",
                # BeforeUnloadEvent cannot be constructed from script; the listener
                # only needs a cancelable event to call preventDefault() on.
                "() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))",
            ),
        ):
            edited = edit_within_debounce(page, label)
            page.evaluate(dispatch)
            keyed = draft_text(page, "inkstone.draft.v03.web:" + DOC_A)
            assert keyed == edited, (label, keyed, edited)
            page.wait_for_timeout(400)
            page.reload()
            app_ready(page)
            page.wait_for_timeout(200)
            assert md(page) == edited, (label, md(page), edited)
        # The lifecycle paths must not resurrect the legacy single key either.
        assert draft_text(page, "inkstone.draft.v03") == legacy
        cases.append("M11 后台/关闭/卸载时的草稿写入与防抖同键，防抖窗口内的编辑重启不丢")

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
