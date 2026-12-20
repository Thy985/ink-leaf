import json
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright
from inktest import app_ready

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "v09-results.json"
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


def sidebar_transform(page):
    return page.evaluate("() => getComputedStyle(document.querySelector('.sidebar')).transform")


def click_menu_item(page, item_id):
    """帮助 / 语法 / 主题自 2026-12-03 起收在工具栏「⋯」菜单里（工具栏只放改文字的动作）。"""
    page.locator("#more-toggle").click()
    page.locator(f"#{item_id}").click()


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    errors = []
    try:
        page = browser.new_page(viewport={"width": 1440, "height": 1040})
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("dialog", lambda dialog: dialog.accept())
        boot(page)

        # --- the syntax cheatsheet dialog opens and Esc closes only the dialog ---
        page.locator("#more-toggle").click()
        page.locator("#syntax-toggle").click()
        assert page.locator("#syntax-dialog").evaluate("d => d.open")
        assert "Markdown 语法速查" in page.locator("#syntax-dialog h2").inner_text()
        assert page.locator("#syntax-dialog .syntax-grid code").count() >= 15
        page.keyboard.press("Escape")
        assert not page.locator("#syntax-dialog").evaluate("d => d.open")
        cases.append("「⋯」→「语法速查」打开速查面板，Esc 关闭且不影响其他状态")
        print("PASS", cases[-1], flush=True)

        # --- format button tooltips carry the syntax they insert (D7: data-tip, no native title) ---
        assert "**文字**" in page.locator("button[data-command=bold]").get_attribute("data-tip")
        assert "- [ ]" in page.locator("button[data-command=task]").get_attribute("data-tip")
        assert "| 左 | 右 |" in page.locator("button[data-command=table]").get_attribute("data-tip")
        assert "[文字](https://…)" in page.locator("button[data-command=link]").get_attribute("data-tip")
        assert page.locator("button[data-command=bold]").get_attribute("title") is None
        cases.append("格式按钮悬停提示（data-tip）包含对应 Markdown 语法，不依赖原生 title")
        print("PASS", cases[-1], flush=True)

        # --- focus mode keeps the toolbar and its quick actions usable ---
        page.locator("#focus-toggle").click()
        assert page.evaluate("() => document.body.classList.contains('focus-mode')")
        assert page.locator(".toolbar").is_visible(), "toolbar must stay visible in focus mode"
        page.locator("#find-toggle").click()
        assert page.locator("#find-panel").is_visible()
        page.locator("#find-close").click()
        click_menu_item(page, "help-toggle")
        assert page.locator(".help").is_visible()
        click_menu_item(page, "help-toggle")
        # the syntax dialog must not let Esc leak into exiting focus mode
        click_menu_item(page, "syntax-toggle")
        page.keyboard.press("Escape")
        assert not page.locator("#syntax-dialog").evaluate("d => d.open")
        assert page.evaluate("() => document.body.classList.contains('focus-mode')"), "dialog Esc must not exit focus mode"
        page.keyboard.press("Escape")
        assert not page.evaluate("() => document.body.classList.contains('focus-mode')")
        cases.append("沉浸模式工具栏常驻，「⋯」里的查找/帮助/语法可用且 Esc 语义正确")
        print("PASS", cases[-1], flush=True)

        # --- the outline handle reveals the outline; click pins it open ---
        page.locator("#focus-toggle").click()
        page.wait_for_timeout(80)
        assert sidebar_transform(page) != "none", "outline starts hidden in focus mode"
        assert page.locator("#outline-peek").is_visible(), "handle must be visible in focus mode"
        handle_box = page.locator("#outline-peek").bounding_box()
        assert handle_box["x"] == 0, handle_box
        page.locator("#outline-peek").hover()
        page.wait_for_timeout(350)
        assert sidebar_transform(page) == "none", "hovering the handle must reveal the outline"
        assert page.locator(".sidebar").bounding_box()["x"] == 0
        page.mouse.move(720, 400)
        page.wait_for_timeout(350)
        assert sidebar_transform(page) != "none", "leaving the outline hides it again"
        page.locator("#outline-peek").hover()
        page.wait_for_timeout(350)
        page.locator("#outline-peek").click()
        assert page.locator("#outline-peek").get_attribute("aria-pressed") == "true"
        page.mouse.move(720, 400)
        page.wait_for_timeout(350)
        assert sidebar_transform(page) == "none", "a pinned outline stays open"
        page.locator("#outline-peek").click()
        assert page.locator("#outline-peek").get_attribute("aria-pressed") == "false"
        page.mouse.move(720, 400)
        page.wait_for_timeout(350)
        assert sidebar_transform(page) != "none", "unpinning lets the outline hide again"
        page.locator("#focus-toggle").click()
        assert not page.evaluate("() => document.body.classList.contains('focus-mode')")
        cases.append("沉浸模式大纲把手：悬停呼出、移开收起、点击固定与解除")
        print("PASS", cases[-1], flush=True)
        page.close()

        # --- touch devices: D5 单一沉浸写作，工具栏保留，隐藏后只剩「展开」 ---
        context = browser.new_context(viewport={"width": 393, "height": 852}, is_mobile=True, has_touch=True)
        mobile = context.new_page()
        mobile.on("pageerror", lambda error: errors.append(str(error)))
        boot(mobile)
        mobile.locator("#focus-toggle").click()
        assert mobile.evaluate("() => document.body.classList.contains('focus-mode')")
        assert mobile.locator(".toolbar").is_visible(), "touch 沉浸写作同样保留工具栏"
        assert not mobile.locator(".topbar").is_visible()
        assert not mobile.locator(".sidebar").is_visible()
        assert not mobile.locator("#outline-peek").is_visible(), "touch mode has no outline handle"
        assert mobile.locator("#hide-toolbar").is_visible()
        mobile.locator("#hide-toolbar").click()
        assert mobile.evaluate("() => document.body.classList.contains('toolbar-hidden')")
        assert not mobile.locator(".toolbar").is_visible()
        assert mobile.locator("#exit-focus").is_visible()
        mobile.locator("#exit-focus").click()
        assert mobile.evaluate("() => document.body.classList.contains('focus-mode') && !document.body.classList.contains('toolbar-hidden')")
        assert mobile.locator(".toolbar").is_visible()
        mobile.locator("#focus-toggle").click()
        assert not mobile.evaluate("() => document.body.classList.contains('focus-mode')")
        context.close()
        cases.append("触屏端沉浸写作：工具栏保留，可隐藏再展开，退出走同一入口")
        print("PASS", cases[-1], flush=True)
    finally:
        server and server.terminate()
        browser.close()

assert not errors, errors
RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors}, ensure_ascii=False, indent=2) + "\n")
print(f"ALL PASS: {len(cases)} cases", flush=True)
