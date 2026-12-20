"""Dual-view panel model contract (item 17A).

Pins the item-17A contract: the Agent panel is placed by ``body[data-agent]``
(hidden / right / left) and docked by ``body[data-dock]`` (docked / floating /
drawer, derived from the viewport width). The user's choice is remembered per
session; strict immersion hides the panel without changing the placement;
switching documents never changes it. On the Web (no ``desktop.ai``) the panel
is an empty-state shell, so the three-state entry behaves the same everywhere.

Geometric assertions (bounding boxes, computed padding) back every state: PR #61
showed that reading a class name alone lets a broken layout pass.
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
RESULTS = ROOT / "test-results" / "web" / "dual-view-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

DOC_A = "双视图甲.md"
DOC_B = "双视图乙.md"
WIDE = {"width": 1440, "height": 900}

STATE = """() => {
  const body = document.body;
  const panel = document.getElementById('ai-panel');
  const main = document.querySelector('.main');
  const style = getComputedStyle(body);
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  return {
    agent: body.dataset.agent, dock: body.dataset.dock,
    padRight: style.paddingRight, padLeft: style.paddingLeft,
    panelHidden: panel ? panel.hidden : null,
    panelVisible: panel ? !panel.hidden && getComputedStyle(panel).display !== 'none' : false,
    panel: panel ? rect(panel) : null, main: rect(main),
    viewport: window.innerWidth,
    pressed: Array.from(document.querySelectorAll('#ai-panel .agent-switch [data-agent-value]'))
      .map((b) => [b.dataset.agentValue, b.getAttribute('aria-pressed')]),
    toast: document.getElementById('toast').classList.contains('show') ? document.getElementById('toast').textContent : null,
  };
}"""

# 条目 25：悬浮态面板不得盖住工具栏 / 查找条 / 帮助条。命中测试用 elementFromPoint——
# 读 class 名或矩形相交都可能骗过断言，只有「这一点上真正能点到谁」不会。
GEOMETRY = """() => {
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
  const hit = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return at === el || el.contains(at); };
  const q = (sel) => document.querySelector(sel);
  return {
    paper: rect(q('.paper-scroll')), toolbar: rect(q('.toolbar')),
    find: rect(q('#find-panel')), help: rect(q('#help')),
    findPosition: getComputedStyle(q('#find-panel')).position,
    helpPosition: getComputedStyle(q('#help')).position,
    moreToggleHit: hit(document.getElementById('more-toggle')),
    findCloseHit: hit(document.getElementById('find-close')),
    helpCloseHit: hit(document.getElementById('help-close')),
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


def state(page):
    return page.evaluate(STATE)


def boot(page, clear=True):
    page.goto(URL)
    app_ready(page)
    if clear:
        # Drafts live in localStorage, the panel placement in sessionStorage:
        # a fresh context must not inherit either.
        page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
        page.reload()
        app_ready(page)


def click_switch(page, value, where=None):
    """Set the three-state control.

    Since 2026-12-03 the toolbar keeps one entry only — 「⋯ → AI 面板」 — and the
    three states live in the panel header, so open the panel first when it is shut.
    `where` is kept for call-site compatibility and no longer changes the target.
    """
    if not page.locator('#ai-layout-btn').is_visible():
        page.locator("#more-toggle").click()
        page.locator("#ai-panel-toggle").click()
        page.wait_for_timeout(150)
    if not page.locator('#ai-layout-menu').is_visible():
        page.locator('#ai-layout-btn').click()
        page.wait_for_timeout(60)
    page.locator(f'#ai-layout-menu [data-agent-value="{value}"]').click()
    page.wait_for_timeout(120)


def resize(page, width, dock):
    """Resize and wait until the dock attribute catches up (the resize listener is async)."""
    page.set_viewport_size({"width": width, "height": 900})
    for _ in range(100):
        if page.evaluate("() => document.body.dataset.dock") == dock:
            return
        page.wait_for_timeout(50)
    raise AssertionError(f"width {width}: dock is {page.evaluate('() => document.body.dataset.dock')}, expected {dock}")


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    context = browser.new_context(viewport=WIDE)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    boot(page)
    try:
        # V1 — explicit three-state switching, entry reachable, aria-pressed in sync.
        # Since 2026-12-03 the control exists once (panel header); the toolbar only
        # carries the open/close entry 「⋯ → AI 面板」.
        s = state(page)
        assert s["agent"] == "hidden" and s["dock"] == "docked", s
        assert s["panelHidden"] is True and s["padRight"] == "0px", s
        assert s["pressed"] == [["hidden", "true"], ["right", "false"], ["left", "false"]], s
        click_switch(page, "right")
        s = state(page)
        assert s["agent"] == "right" and s["panelVisible"], s
        assert s["pressed"] == [["hidden", "false"], ["right", "true"], ["left", "false"]], s
        assert s["padRight"] == "340px" and s["padLeft"] == "0px", s
        # Geometry: docked right means the editor yields, the panel never covers it.
        assert s["main"]["right"] <= s["panel"]["left"] + 1, s
        assert abs(s["panel"]["right"] - s["viewport"]) <= 1, s
        # The panel carries the only copy of the control now, so it stays reachable
        # whenever the panel is open, whatever the dock form.
        assert page.locator('#ai-layout-btn').is_visible()
        click_switch(page, "left", where="header")
        s = state(page)
        assert s["agent"] == "left" and s["panelVisible"], s
        assert s["padLeft"] == "340px" and s["padRight"] == "0px", s
        assert s["main"]["left"] >= s["panel"]["right"] - 1, s
        assert abs(s["panel"]["left"]) <= 1, s
        click_switch(page, "hidden", where="header")
        s = state(page)
        assert s["agent"] == "hidden" and s["panelHidden"] and s["padRight"] == "0px" and s["padLeft"] == "0px", s
        cases.append("V1 三态显式切换、入口常驻、aria-pressed 同步、docked 两侧均让位")

        # V2a — dock follows the viewport width; breakpoints live in one place.
        click_switch(page, "right")
        resize(page, 1180, "docked")
        s = state(page)
        assert s["padRight"] == "340px" and s["main"]["right"] <= s["panel"]["left"] + 1, s
        resize(page, 1100, "floating")
        s = state(page)
        assert s["padRight"] == "0px" and s["panelVisible"] and abs(s["panel"]["width"] - 340) <= 1, s
        resize(page, 900, "floating")
        assert state(page)["dock"] == "floating" and state(page)["padRight"] == "0px"
        resize(page, 899, "drawer")
        s = state(page)
        assert s["panelVisible"] and abs(s["panel"]["width"] - 899) <= 1, s
        cases.append("V2a 1440/1180 docked 让位，1100/900 floating 不让位，899 drawer 全宽")

        # V2b — the drawer hint fires once per session, only while the panel is visible.
        assert s["toast"] == "窗口较窄，Agent 已切换为抽屉", s
        page.wait_for_timeout(2800)
        assert state(page)["toast"] is None
        # Hidden panel in a drawer viewport: no hint (nothing changed for the user).
        page.evaluate("() => sessionStorage.removeItem('inkstone.drawerHint')")
        # Drawer covers the toolbar: closing must work from the panel header.
        click_switch(page, "hidden", where="header")
        resize(page, 1200, "docked")
        resize(page, 899, "drawer")
        page.wait_for_timeout(300)
        assert state(page)["toast"] is None, state(page)
        # Opening the panel while already in a drawer: the hint fires now.
        click_switch(page, "right")
        page.wait_for_timeout(100)
        assert state(page)["toast"] == "窗口较窄，Agent 已切换为抽屉", state(page)
        page.wait_for_timeout(2800)
        # Same session (sessionStorage survives reload): no second hint even though
        # the restored placement is visible in a drawer viewport.
        page.reload()
        app_ready(page)
        assert state(page)["agent"] == "right" and state(page)["dock"] == "drawer", state(page)
        assert state(page)["toast"] is None, state(page)
        cases.append("V2b 抽屉提示每会话一次，仅在面板可见时出，刷新后不重复")

        # V2c — 条目 20：停靠按文档栏可用宽度判定（视口 − 面板宽 − 侧栏宽 ≥ 598），不再只看视口宽度。
        # 侧栏展开（默认 242px）时阈值恰为 1180，与 17A 初值一致——V2a 的断言因此全部仍成立。
        resize(page, 1180, "docked")
        resize(page, 1179, "floating")
        # 侧栏开合本身要重新判定：不改视口，收起侧栏即从 floating 变 docked。
        page.locator("#sidebar-toggle").click()
        for _ in range(100):
            if page.evaluate("() => document.body.dataset.dock") == "docked":
                break
            page.wait_for_timeout(50)
        else:
            raise AssertionError("侧栏收起后未重新判定为 docked")
        # 侧栏收起时阈值降到 938：1024 停靠后文档栏 624px（实测每行 37.4 个中文字）。
        resize(page, 1024, "docked")
        s = state(page)
        assert s["padRight"] == "340px" and s["main"]["right"] <= s["panel"]["left"] + 1, s
        editor_width = page.evaluate("() => Math.round(document.getElementById('editor').getBoundingClientRect().width)")
        assert editor_width >= 600, editor_width
        resize(page, 938, "docked")
        resize(page, 937, "floating")
        resize(page, 1024, "docked")
        # 反向：同一个视口宽度下重新展开侧栏，回到 floating。
        page.locator("#sidebar-toggle").click()
        for _ in range(100):
            if page.evaluate("() => document.body.dataset.dock") == "floating":
                break
            page.wait_for_timeout(50)
        else:
            raise AssertionError("侧栏展开后未重新判定为 floating")
        resize(page, 1440, "docked")
        cases.append("V2c 条目 20：停靠按文档栏可用宽度判定，侧栏收起 938 起停靠、开合即时重判")

        # V2d — 复审 N3：面板宽必须读自 CSS --agent-w，JS 里不能再存一份；读不到可解析值时回落 340。
        # 覆盖变量后判定要跟着变（1180 侧栏展开：1180 − 500 − 242 < 598 → floating）。
        resize(page, 1180, "docked")
        try:
            page.evaluate("() => document.documentElement.style.setProperty('--agent-w', '500px')")
            page.evaluate("() => window.dispatchEvent(new Event('resize'))")
            for _ in range(100):
                if page.evaluate("() => document.body.dataset.dock") == "floating":
                    break
                page.wait_for_timeout(50)
            else:
                raise AssertionError("面板宽改为 500px 后未重新判定为 floating")
            # 不可解析的值：回落 340，判定回到 docked（1180 − 340 − 242 = 598）。
            page.evaluate("() => document.documentElement.style.setProperty('--agent-w', 'abc')")
            page.evaluate("() => window.dispatchEvent(new Event('resize'))")
            for _ in range(100):
                if page.evaluate("() => document.body.dataset.dock") == "docked":
                    break
                page.wait_for_timeout(50)
            else:
                raise AssertionError("--agent-w 不可解析时应回落 340 并保持 docked")
        finally:
            page.evaluate("() => document.documentElement.style.removeProperty('--agent-w')")
            page.evaluate("() => window.dispatchEvent(new Event('resize'))")
        for _ in range(100):
            if page.evaluate("() => document.body.dataset.dock") == "docked":
                break
            page.wait_for_timeout(50)
        else:
            raise AssertionError("恢复 --agent-w 后未回到 docked")
        var = page.evaluate("() => getComputedStyle(document.documentElement).getPropertyValue('--agent-w').trim()")
        assert state(page)["padRight"] == var, (state(page)["padRight"], var)
        cases.append("V2d 复审 N3：面板宽读自 --agent-w（改 500px → floating），不可解析时回落 340")

        # V2e — 复审 N4：判定必须用实测侧栏宽，206px 档（阈值 1144）也要有锁。
        # 1150 侧栏 242 → 568 < 598 → floating；把侧栏改成 206 → 604 ≥ 598 → docked。
        resize(page, 1150, "floating")
        try:
            page.evaluate("() => { document.querySelector('.sidebar').style.width = '206px'; }")
            page.evaluate("() => window.dispatchEvent(new Event('resize'))")
            for _ in range(100):
                if page.evaluate("() => document.body.dataset.dock") == "docked":
                    break
                page.wait_for_timeout(50)
            else:
                raise AssertionError("侧栏改为 206px 后未重新判定为 docked")
            # 206 档的边界：1143 → 597（floating），1144 → 598（docked）。
            resize(page, 1143, "floating")
            resize(page, 1144, "docked")
        finally:
            page.evaluate("() => { document.querySelector('.sidebar').style.width = ''; }")
            page.evaluate("() => window.dispatchEvent(new Event('resize'))")
        resize(page, 1440, "docked")
        cases.append("V2e 复审 N4：判定用实测侧栏宽，206px 档边界 1143 floating / 1144 docked")

        # V3a — 2026-12-19（D5）：单一「沉浸写作」进入时保留面板；「隐藏工具栏」子态隐藏面板、
        # 不留空条；Esc 逐级：先展开工具栏（面板按原位置恢复、仍在沉浸写作），再按 Esc 退出沉浸写作。
        resize(page, 1440, "docked")
        page.locator("#focus-toggle").click()
        page.wait_for_timeout(120)
        assert state(page)["panelVisible"], "沉浸写作进入时面板保留"
        page.locator("#hide-toolbar").click()
        page.wait_for_timeout(120)
        s = state(page)
        assert s["agent"] == "right" and not s["panelVisible"], s
        assert s["padRight"] == "0px" and abs(s["main"]["right"] - s["viewport"]) <= 1, s
        page.locator("#editor").click(position={"x": 5, "y": 5})
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        s = state(page)
        assert s["panelVisible"] and s["padRight"] == "340px" and s["main"]["right"] <= s["panel"]["left"] + 1, s
        assert page.evaluate("() => document.body.classList.contains('focus-mode') && !document.body.classList.contains('toolbar-hidden')")
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        assert not page.evaluate("() => document.body.classList.contains('focus-mode')")
        cases.append("V3a 隐藏工具栏时面板隐藏且不留空条，Esc 逐级展开并退出，面板按原位置恢复")

        # V3b — switching documents never touches the placement.
        ink_load(page, "文档甲第一段\n\n文档甲第二段\n", name=DOC_A)
        ink_load(page, "文档乙第一段\n", name=DOC_B)
        s = state(page)
        assert s["agent"] == "right" and s["panelVisible"] and s["padRight"] == "340px", s
        cases.append("V3b 切换文档不改变面板位置")

        # V3c — the placement is restored on startup (session scope).
        click_switch(page, "left")
        page.reload()
        app_ready(page)
        s = state(page)
        assert s["agent"] == "left" and s["panelVisible"] and s["padLeft"] == "340px", s
        assert s["pressed"] == [["hidden", "false"], ["right", "false"], ["left", "true"]], s
        cases.append("V3c 面板位置按会话恢复")

        # V4 — Web (no desktop.ai): the panel is an empty-state shell.
        assert page.evaluate("() => typeof window.desktop?.ai === 'object'") is False
        page.locator("#ai-panel .ai-panel-close").click()
        assert state(page)["panelHidden"] is True
        click_switch(page, "right")
        s = state(page)
        assert s["panelVisible"], s
        assert page.locator("#ai-panel.ai-unavailable").count() == 1
        assert page.locator("#ai-panel .ai-unavailable-text").is_visible()
        assert page.locator("#ai-question").count() == 0 and page.locator("#ai-panel .ai-tab").count() == 0
        cases.append("V4 Web 端面板为「仅桌面版可用」空态，关闭与重开可用")

        # V5 — the Android back key closes the drawer first. The toolbar no longer
        # carries a copy of the control at all (it lives in the panel header, and
        # the toolbar only has 「⋯ → AI 面板」): the panel is always the unavailable
        # shell on Web and must not cost the action row 132px.
        resize(page, 600, "drawer")
        assert page.locator('.toolbar .agent-switch').count() == 0
        assert page.locator('#more-toggle').is_visible()
        assert page.locator('#ai-layout-btn').is_visible()
        handled = page.evaluate("() => { const e = new Event('inkleaf-back', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }")
        assert handled is True and state(page)["panelHidden"] is True, state(page)
        # With the panel closed the same key is not consumed by the panel path.
        handled = page.evaluate("() => { const e = new Event('inkleaf-back', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }")
        assert handled is False
        cases.append("V5 返回键先关抽屉态面板；工具栏不再挂三态控件副本")

        # V5b — 隐藏工具栏子态用 CSS 隐藏抽屉面板（状态位不变）。返回键在沉浸写作里走 #exit-focus：
        # 第一次按先展开工具栏（面板随之可见），不被不可见的面板截走；再退出沉浸由同一入口完成。
        # At a non-compact drawer width there is a visible entry again (「⋯ → AI 面板」).
        resize(page, 800, "drawer")
        click_switch(page, "right")
        page.evaluate("() => document.getElementById('focus-toggle').click()")
        assert state(page)["panelVisible"] is True, "沉浸写作进入时保留抽屉面板"
        page.evaluate("() => document.getElementById('hide-toolbar').click()")
        assert state(page)["panelVisible"] is False and not state(page)["panelHidden"]
        handled = page.evaluate("() => { const e = new Event('inkleaf-back', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }")
        after = page.evaluate("() => ({ focus: document.body.classList.contains('focus-mode'), hiddenToolbar: document.body.classList.contains('toolbar-hidden'), panelHidden: document.getElementById('ai-panel').hidden })")
        assert handled is True and after == {"focus": True, "hiddenToolbar": False, "panelHidden": False}, (handled, after)
        page.evaluate("() => document.getElementById('focus-toggle').click()")
        after = page.evaluate("() => ({ focus: document.body.classList.contains('focus-mode'), panelHidden: document.getElementById('ai-panel').hidden })")
        assert after == {"focus": False, "panelHidden": False}, after
        cases.append("V5b 隐藏工具栏下返回键先展开工具栏（面板隐藏不截走返回键），再退出沉浸写作")

        # V6 — 条目 25 + D5：悬浮态面板从正文滚动区顶边开始，工具栏不被盖；
        # 查找与使用说明改为独立浮窗（position:fixed）叠在面板之上，不再把正文下推，关闭按钮命中可达。
        resize(page, 1100, "floating")
        click_switch(page, "right")
        page.wait_for_timeout(150)
        s = state(page)
        assert s["dock"] == "floating" and s["panelVisible"] and s["padRight"] == "0px", s
        g = page.evaluate(GEOMETRY)
        assert abs(s["panel"]["top"] - g["paper"]["top"]) <= 1, (s["panel"], g["paper"])
        assert s["panel"]["top"] >= g["toolbar"]["bottom"] - 1, (s["panel"], g["toolbar"])
        assert g["moreToggleHit"] is True, g
        paper_before = g["paper"]
        # 面板变矮后，入口控件仍要在可视区内（否则「关掉面板」这条路就断了）。
        assert page.locator('#ai-layout-btn').is_visible()
        # 查找浮窗打开：正文顶边不动（不再内嵌下推），面板 top 仍贴正文顶边，关闭按钮可命中。
        page.evaluate("() => document.getElementById('find-toggle').click()")
        page.wait_for_timeout(250)
        g = page.evaluate(GEOMETRY)
        assert g["find"]["height"] > 0 and g["find"]["width"] > 0, g
        assert g["findPosition"] == "fixed", g
        assert g["paper"] == paper_before, (paper_before, g["paper"])
        s = state(page)
        assert abs(s["panel"]["top"] - g["paper"]["top"]) <= 1, (s["panel"], g["paper"])
        assert g["findCloseHit"] is True, g
        page.evaluate("() => document.getElementById('find-close').click()")
        page.wait_for_timeout(200)
        # 帮助浮窗打开：同理，固定叠放不下推正文，关闭按钮可达。
        page.evaluate("() => { document.getElementById('more-toggle').click(); document.getElementById('help-toggle').click(); }")
        page.wait_for_timeout(250)
        g = page.evaluate(GEOMETRY)
        assert g["help"]["height"] > 0 and g["help"]["width"] > 0, g
        assert g["helpPosition"] == "fixed", g
        assert g["paper"] == paper_before, (paper_before, g["paper"])
        s = state(page)
        assert abs(s["panel"]["top"] - g["paper"]["top"]) <= 1, (s["panel"], g["paper"])
        assert g["helpCloseHit"] is True, g
        page.evaluate("() => document.getElementById('help-close').click()")
        page.wait_for_timeout(200)
        # docked 不受影响：面板仍从顶栏顶端开始、占满整高。
        resize(page, 1440, "docked")
        s = state(page)
        assert s["panel"]["top"] <= 1 and abs(s["panel"]["bottom"] - 900) <= 1, s
        cases.append("V6 条目 25 + D5：悬浮态面板从正文滚动区顶边开始；查找/说明为固定浮窗不下推正文且关闭可达")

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
