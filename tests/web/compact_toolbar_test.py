"""Compact toolbar driven by container width (roadmap item 19, plan 2026-12-03).

Pins the rule: the toolbar is sized by the *container*, not the viewport, because
the AI panel can leave a 618px column inside a 1200px window while every media
query still matches the desktop branch.  When the row no longer fits, the
low-frequency format actions move into 「格式 ⋯」 — same DOM nodes (the click
handlers are bound per element at boot), so nothing is duplicated and nothing
stops working after moving back.

Also pins the mobile repair: ≤640px used to give a 894px format row that only
revealed its right half by horizontal dragging; now the row fits and the rest
lives in the same menu, with 44px touch targets untouched.
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, markdown_contains, markdown_settled, load

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "compact-toolbar-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

ALL_COMMANDS = [
    "h1", "h2", "bold", "italic", "strike", "list", "ordered", "task",
    "quote", "code", "link", "table", "hr", "math", "html",
]
# 1 档留在栏内的动作（撤销 / 重做没有 data-command，另有 id）。
BAR_TIER1 = ["undo", "redo", "bold", "italic", "list", "task"]
MENU_TIER1 = ["h1", "h2", "strike", "ordered", "quote", "code", "link", "table", "hr", "math", "html"]

STATE = """() => {
  const toolbar = document.querySelector('.toolbar');
  const tools = document.querySelector('.format-tools');
  const barButtons = [...tools.querySelectorAll(':scope > .toolbar-group > button')]
    .filter((b) => b.getClientRects().length);
  const clipped = barButtons.filter((b) => {
    const r = b.getBoundingClientRect();
    return r.right > innerWidth + 1 || r.left < -1;
  }).map((b) => b.dataset.command || b.id);
  const rows = new Set(barButtons.map((b) => Math.round(b.getBoundingClientRect().top)));
  return {
    compact: toolbar.classList.contains('toolbar-compact'),
    toggleShown: !document.getElementById('format-toggle').hidden,
    height: Math.round(toolbar.getBoundingClientRect().height),
    rows: rows.size,
    bar: barButtons.map((b) => b.dataset.command || b.id),
    menu: [...document.querySelectorAll('#format-menu [data-command]')].map((b) => b.dataset.command),
    clipped,
    formatScroll: [tools.scrollWidth, tools.clientWidth],
    bodyOverflow: document.documentElement.scrollWidth > innerWidth,
  };
}"""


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


def settle(page, width):
    page.set_viewport_size({"width": width, "height": 900})
    page.wait_for_timeout(200)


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
        # C1 — wide container: untouched toolbar, no toggle, one row.
        wide = page.evaluate(STATE)
        assert not wide["compact"] and not wide["toggleShown"], wide
        assert wide["bar"] == ["undo", "redo"] + ALL_COMMANDS, wide["bar"]
        assert wide["rows"] == 1 and wide["height"] == 68, wide
        cases.append("C1 1440 宽容器：17 个格式动作全在栏内、无「格式」按钮、单行 68px")

        # C2 — 1024 is still a comfortable container (818px content fits).
        settle(page, 1024)
        mid = page.evaluate(STATE)
        assert not mid["compact"] and not mid["toggleShown"], mid
        assert mid["bar"] == ["undo", "redo"] + ALL_COMMANDS, mid["bar"]
        cases.append("C2 1024 容器仍不收缩（818px 内容刚好装下）")

        # C3 — the case media queries cannot see: a 1200px window with the AI panel
        # open leaves a 618px column.  Tier 1 keeps the高频 actions, parks the rest.
        settle(page, 1200)
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(400)
        narrow = page.evaluate(STATE)
        column = page.evaluate("() => Math.round(document.querySelector('.toolbar').clientWidth)")
        assert column < 700, column
        assert narrow["compact"] and narrow["toggleShown"], narrow
        assert narrow["bar"] == BAR_TIER1, narrow["bar"]
        assert narrow["menu"] == MENU_TIER1, narrow["menu"]
        assert narrow["rows"] == 1 and narrow["height"] == 68, narrow
        assert not narrow["clipped"], narrow["clipped"]
        cases.append(f"C3 并排（{column}px 栏）收进 1 档：栏内 6 个、菜单 11 个、单行不裁切")

        # C4 — nothing is lost in the move: 栏内 + 菜单 = 全部动作，且没有按钮落在视口外。
        reachable = narrow["bar"] + narrow["menu"]
        assert sorted(c for c in reachable if c not in ("undo", "redo")) == sorted(ALL_COMMANDS), reachable
        assert not narrow["clipped"], narrow["clipped"]
        cases.append("C4 栏内∪菜单覆盖全部 15 个格式动作，无按钮被裁到视口外")

        # C5 — keyboard: open falls on the first item, arrows move, Esc returns focus.
        page.locator("#format-toggle").click()
        page.wait_for_timeout(150)
        assert page.locator("#format-toggle").get_attribute("aria-expanded") == "true"
        assert page.evaluate("() => document.activeElement?.dataset.command") == "h1"
        page.keyboard.press("ArrowDown")
        assert page.evaluate("() => document.activeElement?.dataset.command") == "h2"
        page.keyboard.press("End")
        assert page.evaluate("() => document.activeElement?.dataset.command") == "html"
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        assert page.locator("#format-menu").is_hidden()
        assert page.evaluate("() => document.activeElement?.id") == "format-toggle"
        cases.append("C5 菜单键盘可用：打开落首项、方向键/End 移动、Esc 收起并还焦点")

        # C6 — picking a menu item really runs the command (same node, same handler).
        load(page, "原文")
        page.locator("#editor").click()
        page.wait_for_timeout(150)
        page.locator("#format-toggle").click()
        page.wait_for_timeout(150)
        page.locator('#format-menu [data-command="table"]').click()
        markdown_contains(page, "| 列一 |")
        assert page.locator("#format-menu").is_hidden()
        cases.append("C6 菜单项执行真实命令（插入表格），选完收起")

        # C7 — back to a wide container: buttons return in their original order and
        # still work; the toggle disappears.
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(400)
        restored = page.evaluate(STATE)
        assert not restored["compact"] and not restored["toggleShown"], restored
        assert restored["bar"] == ["undo", "redo"] + ALL_COMMANDS, restored["bar"]
        load(page, "原文")
        page.locator("#editor").click()
        page.wait_for_timeout(150)
        page.locator('[data-command="h1"]').click()
        markdown_settled(page, "# 原文")
        cases.append("C7 回宽后按钮按原顺序归位，「H₁」仍生效（移动节点没丢处理器）")

        # C8 — 320px: tier 2 keeps only undo/redo, everything else in the menu.
        # 触屏上 ⇤/⇥ 本来就在栏里（.touch-indent），于是菜单是 15 个动作 + 2 个缩进。
        settle(page, 320)
        tiny = page.evaluate(STATE)
        assert tiny["compact"] and tiny["toggleShown"], tiny
        assert tiny["bar"] == ["undo", "redo"], tiny["bar"]
        assert sorted(tiny["menu"]) == sorted(ALL_COMMANDS + ["outdent", "indent"]), tiny["menu"]
        page.locator("#format-toggle").click()
        page.wait_for_timeout(150)
        box = page.evaluate(
            """() => {
              const r = document.getElementById('format-menu').getBoundingClientRect();
              return { left: r.left, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
            }"""
        )
        assert box["left"] >= 0 and box["right"] <= box["vw"] and box["bottom"] <= box["vh"], box
        page.keyboard.press("Escape")
        cases.append("C8 320 宽收进 2 档：栏内只剩撤销/重做，菜单 15 项完整落在视口内")

        # C9 — phone repair: the format row no longer needs horizontal dragging and
        # every touch target stays ≥44px.
        for width in (393, 360):
            settle(page, width)
            phone = page.evaluate(STATE)
            assert phone["formatScroll"][0] <= phone["formatScroll"][1] + 1, (width, phone["formatScroll"])
            assert not phone["bodyOverflow"], width
            boxes = page.evaluate(
                """() => [...document.querySelectorAll('.format-tools > .toolbar-group > button')]
                  .filter((b) => b.getClientRects().length)
                  .map((b) => ({ id: b.dataset.command || b.id, w: b.getBoundingClientRect().width,
                                 h: b.getBoundingClientRect().height }))"""
            )
            small = [b for b in boxes if b["h"] < 44 or b["w"] < 44]
            assert not small, (width, small)
        cases.append("C9 393/360：格式行不再横向溢出，栏内触控目标仍 ≥44px")

        # C10 — keyboard focus follows the button that gets parked. Focusing H₁ at a wide
        # width and then narrowing must leave focus on 「格式 ⋯」, not on <body>.
        settle(page, 1440)
        page.locator('[data-command="h1"]').focus()
        page.set_viewport_size({"width": 618, "height": 900})
        page.wait_for_timeout(300)
        assert page.evaluate("() => document.activeElement?.id") == "format-toggle"
        # C11 — back to wide: no role/label leftovers in the now-empty menu.
        settle(page, 1440)
        leftovers = page.evaluate(
            """() => ({
              roles: document.querySelectorAll('.format-tools [role="menuitem"]').length,
              labels: document.querySelectorAll('.format-menu-label').length,
              children: document.getElementById('format-menu').children.length,
            })"""
        )
        assert leftovers == {"roles": 0, "labels": 0, "children": 0}, leftovers
        cases.append("C10/C11 焦点随被收走的按钮落到「格式 ⋯」，回宽后菜单与角色无残留")

        # C12 — touch laptops match `(pointer:coarse)`, whose media rule lifts the single
        # row to 104px. A height-based "did it wrap" test made every such device stay
        # compact at full width (adversarial review 2026-12-03, blocker).
        touch = browser.new_context(viewport={"width": 1440, "height": 900}, has_touch=True)
        touch_page = touch.new_page()
        touch_page.on("pageerror", lambda error: errors.append(str(error)))
        boot(touch_page)
        touch_page.wait_for_timeout(300)
        wide_touch = touch_page.evaluate(STATE)
        assert not wide_touch["compact"] and not wide_touch["toggleShown"], wide_touch
        assert sorted(wide_touch["bar"]) == sorted(["undo", "redo"] + ALL_COMMANDS + ["outdent", "indent"]), wide_touch["bar"]
        assert wide_touch["rows"] == 1, wide_touch
        touch.close()
        cases.append("C12 触屏笔电（pointer:coarse）1440 宽仍保持完整工具栏，不被误判成折行")

        # C13 — the other regime media queries can see: `max-width:961px` + `max-height:480px`
        # also switches to the two-row mobile layout. The compact class must not force its
        # 68px single-row height there, or the action row gets pushed over the editor.
        landscape = browser.new_context(viewport={"width": 844, "height": 412}, has_touch=True, is_mobile=True)
        land_page = landscape.new_page()
        land_page.on("pageerror", lambda error: errors.append(str(error)))
        boot(land_page)
        land_page.wait_for_timeout(400)
        geometry = land_page.evaluate(
            """() => {
              const toolbar = document.querySelector('.toolbar').getBoundingClientRect();
              const end = document.querySelector('.toolbar-end').getBoundingClientRect();
              const editor = document.querySelector('#editor').getBoundingClientRect();
              const tools = document.querySelector('.format-tools');
              return {
                toolbarBottom: Math.round(toolbar.bottom), toolbarHeight: Math.round(toolbar.height),
                endBottom: Math.round(end.bottom), editorTop: Math.round(editor.top),
                formatOverflow: tools.scrollWidth > tools.clientWidth + 1,
                menu: document.querySelectorAll('#format-menu [data-command]').length,
              };
            }"""
        )
        assert geometry["endBottom"] <= geometry["toolbarBottom"] + 1, geometry
        assert geometry["toolbarBottom"] <= geometry["editorTop"] + 1, geometry
        assert not geometry["formatOverflow"], geometry
        assert geometry["menu"] >= 13, geometry
        landscape.close()
        cases.append("C13 844×412 横屏：紧凑态不与移动端两行布局打架，动作行不压正文")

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
