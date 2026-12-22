"""Toolbar 「⋯」 overflow menu (review 2026-12-03).

Pins the rule the toolbar now follows: it only carries actions that change the
text; actions that change the view or the environment live in one menu. The five
there are Agent panel, export HTML, syntax cheatsheet, theme and help
(2026-12-19 D5: strict immersion merged into 「沉浸写作」, its toggle sits in the row).

Also pins the reason the change was made: with those six out of the row, the
toolbar stays one line down to a 818px content width (it needed 1198px before),
and the menu itself never gets clipped by the toolbar's own overflow.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "toolbar-menu-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

MENU_ITEMS = ["AI 面板", "导出 HTML", "语法速查", "切换主题", "样式：默认", "使用说明"]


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
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
    page.reload()
    app_ready(page)


def geometry(page):
    return page.evaluate(
        """() => {
          const toolbar = document.querySelector('.toolbar');
          const rows = new Set([...toolbar.querySelectorAll('button')]
            .filter((b) => b.offsetParent && b.getBoundingClientRect().width > 0)
            .map((b) => Math.round(b.getBoundingClientRect().top)));
          return { height: Math.round(toolbar.getBoundingClientRect().height), rows: rows.size };
        }"""
    )


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    boot(page)
    try:
        # T1 — the six controls left the row; the three that change text stayed.
        ids = page.evaluate(
            """() => [...document.querySelectorAll('.toolbar-end > button, .toolbar-end > .toolbar-menu-wrap > button')]
              .map((b) => b.id)"""
        )
        assert ids == ["focus-toggle", "find-toggle", "source-toggle", "more-toggle", "hide-toolbar"], ids
        assert page.locator('.toolbar .agent-switch').count() == 0
        cases.append("T1 工具栏只剩沉浸写作/查找/源文/⋯/隐藏工具栏（仅沉浸态显示），不再挂三态控件")

        # T2 — one line down to 818px content width (it was 1198px before this change).
        # Below that the toolbar no longer wraps: roadmap item 19 makes it compact and
        # parks the low-frequency actions in 「格式 ⋯」 (see compact_toolbar_test.py).
        heights = {}
        for width in (1440, 1200, 1024):
            page.set_viewport_size({"width": width, "height": 900})
            page.wait_for_timeout(150)
            g = geometry(page)
            heights[width] = g
            assert g["rows"] == 1 and g["height"] == 68, (width, g)
        page.set_viewport_size({"width": 900, "height": 900})
        page.wait_for_timeout(150)
        narrow = geometry(page)
        assert narrow["rows"] == 1 and narrow["height"] == 68, narrow
        assert page.locator("#format-toggle").is_visible()
        cases.append(f"T2 1440/1200/1024 工具栏单行 68px，900 不折行而是转入紧凑态 {heights}")

        # T3 — the menu lists the six, in the documented order.
        page.set_viewport_size({"width": 1440, "height": 900})
        page.wait_for_timeout(150)
        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        assert page.locator("#more-menu").is_visible()
        assert page.locator("#more-toggle").get_attribute("aria-expanded") == "true"
        items = page.evaluate(
            # 网页端没有「液态玻璃」（仅桌面端显示），隐藏项不计入菜单清单。
            "() => [...document.querySelectorAll('#more-menu [role=menuitem]:not([hidden])')].map((b) => b.textContent.trim())"
        )
        assert items == MENU_ITEMS, items
        # Focus lands on the first item so the menu is usable from the keyboard.
        assert page.evaluate("() => document.activeElement?.id") == "ai-panel-toggle"
        cases.append("T3 「⋯」菜单六项齐全、打开后焦点落在首项")

        # T4 — the menu is drawn outside the toolbar's clip box (fixed positioning):
        # all seven rows and the last one's bottom edge are inside the viewport.
        box = page.evaluate(
            """() => {
              const menu = document.getElementById('more-menu').getBoundingClientRect();
              const last = document.getElementById('help-toggle').getBoundingClientRect();
              return { top: menu.top, bottom: menu.bottom, right: menu.right, lastBottom: last.bottom,
                       vw: innerWidth, vh: innerHeight, scrollY };
            }"""
        )
        assert box["lastBottom"] <= box["bottom"] + 1, box
        assert box["bottom"] <= box["vh"] and box["right"] <= box["vw"], box
        cases.append("T4 菜单不被工具栏 overflow 裁切，七行都在视口内")

        # T5 — Esc closes and returns focus to the trigger.
        page.keyboard.press("Escape")
        page.wait_for_timeout(120)
        assert page.locator("#more-menu").is_hidden()
        assert page.evaluate("() => document.activeElement?.id") == "more-toggle"
        cases.append("T5 Esc 收起菜单并把焦点还给「⋯」")

        # T6 — picking an item runs it and closes the menu in one step.
        page.locator("#more-toggle").click()
        page.locator("#theme-toggle").click()
        page.wait_for_timeout(200)
        assert page.locator("#more-menu").is_hidden()
        assert page.locator("html").get_attribute("data-theme") == "dark"
        page.locator("#more-toggle").click()
        page.locator("#theme-toggle").click()
        page.wait_for_timeout(200)
        assert page.locator("html").get_attribute("data-theme") == "light"
        cases.append("T6 选中即执行并收起（主题切换往返）")

        # T6b — 点完菜单项焦点回到「⋯」：否则焦点落在被隐藏的按钮上、实际掉到 body，
        # 键盘用户再按 Tab 会从文档头重走（复审 minor）。
        assert page.evaluate("() => document.activeElement?.id") == "more-toggle"
        cases.append("T6b 选中菜单项后焦点回到「⋯」")

        # T6d — 「样式」二级单选：展开、选择即生效并收起，选择记到本地；切回默认摘掉皮肤。
        # 网页端没有「液态玻璃」（仅桌面端），可见选项里不应出现它。
        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        page.locator("#style-toggle").click()
        page.wait_for_timeout(120)
        assert page.locator("#style-list").is_visible()
        style_options = page.evaluate(
            "() => [...document.querySelectorAll('#style-list [role=menuitemradio]')].filter((b) => b.getClientRects().length).map((b) => b.dataset.style)"
        )
        assert style_options == ["default", "frost", "xuan", "dusk", "forest", "mono"], style_options
        page.locator('#style-list [data-style="xuan"]').click()
        page.wait_for_timeout(150)
        assert page.locator("#more-menu").is_hidden()
        assert page.locator("html").get_attribute("data-skin") == "xuan"
        assert page.evaluate("() => localStorage.getItem('inkstone.style')") == "xuan"
        assert page.evaluate("() => document.activeElement?.id") == "more-toggle"
        assert page.evaluate("() => document.getElementById('style-toggle').textContent") == "样式：宣纸"
        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        page.locator("#style-toggle").click()
        page.wait_for_timeout(120)
        page.locator('#style-list [data-style="default"]').click()
        page.wait_for_timeout(150)
        assert page.locator("html").get_attribute("data-skin") is None
        assert page.evaluate("() => localStorage.getItem('inkstone.style')") == "default"
        cases.append("T6d 样式二级列表单选：宣纸生效并记住，切回默认摘掉皮肤")

        # T6c — 方向键在菜单内循环移动，Home / End 到首尾。
        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        assert page.evaluate("() => document.activeElement?.id") == "ai-panel-toggle"
        page.keyboard.press("ArrowDown")
        assert page.evaluate("() => document.activeElement?.id") == "export-html"
        page.keyboard.press("ArrowDown")
        assert page.evaluate("() => document.activeElement?.id") == "syntax-toggle"
        page.keyboard.press("End")
        assert page.evaluate("() => document.activeElement?.id") == "help-toggle"
        page.keyboard.press("ArrowDown")
        assert page.evaluate("() => document.activeElement?.id") == "ai-panel-toggle"
        page.keyboard.press("Home")
        assert page.evaluate("() => document.activeElement?.id") == "ai-panel-toggle"
        page.keyboard.press("Escape")
        page.wait_for_timeout(120)
        cases.append("T6c 方向键/Home/End 在菜单内移动焦点")

        # T6e — 「样式」二级列表的键盘路径：ArrowRight 展开并落到当前项，方向键移动、
        # Enter 选择；ArrowLeft 与 Esc 都只收子层、菜单保留，再按 Esc 才关整个菜单。
        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        for _ in range(4):
            page.keyboard.press("ArrowDown")
        assert page.evaluate("() => document.activeElement?.id") == "style-toggle"
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(80)
        assert page.locator("#style-list").is_visible()
        assert page.locator("#style-toggle").get_attribute("aria-expanded") == "true"
        assert page.evaluate("() => document.activeElement?.dataset.style") == "default"
        page.keyboard.press("ArrowDown")
        assert page.evaluate("() => document.activeElement?.dataset.style") == "frost"
        page.keyboard.press("ArrowDown")
        assert page.evaluate("() => document.activeElement?.dataset.style") == "xuan"
        page.keyboard.press("Enter")
        page.wait_for_timeout(150)
        assert page.locator("#more-menu").is_hidden()
        assert page.locator("html").get_attribute("data-skin") == "xuan"
        assert page.evaluate("() => localStorage.getItem('inkstone.style')") == "xuan"
        assert page.evaluate("() => document.activeElement?.id") == "more-toggle"
        assert page.evaluate("() => document.getElementById('style-toggle').textContent") == "样式：宣纸"
        # 再次展开：Esc 在子层先收起子层（菜单保留、焦点回「样式」项）。
        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        for _ in range(4):
            page.keyboard.press("ArrowDown")
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(80)
        assert page.evaluate("() => document.activeElement?.dataset.style") == "xuan"
        page.keyboard.press("Escape")
        page.wait_for_timeout(80)
        assert page.locator("#style-list").is_hidden()
        assert page.locator("#more-menu").is_visible()
        assert page.locator("#style-toggle").get_attribute("aria-expanded") == "false"
        assert page.evaluate("() => document.activeElement?.id") == "style-toggle"
        # ArrowLeft 同样只收子层；再按 Esc 才关整个菜单并把焦点还给「⋯」。
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(80)
        assert page.locator("#style-list").is_visible()
        page.keyboard.press("ArrowLeft")
        page.wait_for_timeout(80)
        assert page.locator("#style-list").is_hidden()
        assert page.locator("#more-menu").is_visible()
        assert page.evaluate("() => document.activeElement?.id") == "style-toggle"
        page.keyboard.press("Escape")
        page.wait_for_timeout(80)
        assert page.locator("#more-menu").is_hidden()
        assert page.evaluate("() => document.activeElement?.id") == "more-toggle"
        # 恢复默认样式，避免影响后续用例。
        page.locator("#more-toggle").click()
        page.wait_for_timeout(100)
        page.locator("#style-toggle").click()
        page.wait_for_timeout(80)
        page.locator('#style-list [data-style="default"]').click()
        page.wait_for_timeout(120)
        cases.append("T6e 样式二级列表键盘路径：ArrowRight 展开、方向键+Enter 选择、Esc/ArrowLeft 先收子层")

        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        page.locator("#editor").click(position={"x": 12, "y": 12})
        page.wait_for_timeout(150)
        assert page.locator("#more-menu").is_hidden()
        cases.append("T7 点击外部收起菜单")

        # T8 — mobile width: the menu still fits on screen.
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(200)
        page.locator("#more-toggle").click()
        page.wait_for_timeout(150)
        mobile = page.evaluate(
            """() => {
              const r = document.getElementById('more-menu').getBoundingClientRect();
              return { left: r.left, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
            }"""
        )
        assert mobile["left"] >= 0 and mobile["right"] <= mobile["vw"] and mobile["bottom"] <= mobile["vh"], mobile
        assert page.locator("#help-toggle").is_visible()
        cases.append("T8 390 宽下菜单完整落在视口内")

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
