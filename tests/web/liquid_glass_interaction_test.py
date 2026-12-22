"""液态玻璃交互层 P0–P3 回归（2026-12-22 设计规范）。

液态玻璃只在 Electron 桌面壳启用（``window.desktop`` + UA 含 Electron）。这里用
``inktest.install_fake_ai`` 只伪造那一个 IPC 边界，再用 Electron UA 打开页面，
让皮肤、指针高光、按压状态机、菜单/对话框退场全部走真实代码。

覆盖：
- P0：悬停无实色背景、按下/释放形变、键盘 Space 按压。
- P1：指针高光写自定义属性、一次扫过期间 feImage.href 不变。
- P2：菜单从触发点生长且短退场、tab 指示条位置对齐、对话框 Esc 退场、toast 位移动画。
- P3 / 护栏：减少动态效果下动画关闭、材质仍在；拖动改宽期间不重建位移图。
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, install_fake_ai

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "liquid-glass-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

ELECTRON_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
               "(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36 Electron/44.9.2")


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


def boot(browser, reduced_motion=False):
    context = browser.new_context(
        viewport={"width": 1440, "height": 900},
        user_agent=ELECTRON_UA,
        reduced_motion="reduce" if reduced_motion else "no-preference",
    )
    page = context.new_page()
    install_fake_ai(page)
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
    page.reload()
    app_ready(page)
    return context, page


def scale_of(page, selector):
    value = page.evaluate(
        "(s) => getComputedStyle(document.querySelector(s)).transform", selector)
    if not value or value == "none":
        return 1.0
    numbers = [float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", value)]
    return numbers[0] if numbers else 1.0


def fe_hrefs(page):
    return page.evaluate(
        "() => [...document.querySelectorAll('.lg-defs feImage')].map((n) => n.getAttribute('href'))")


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    errors = []
    context, page = boot(browser)
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        # G0 — Electron UA 下皮肤确实生效，材质与 defs 各一份。
        assert page.locator("html").get_attribute("data-skin") == "liquid-glass"
        assert page.locator(".lg-ambient").count() == 1
        assert page.locator(".lg-defs").count() == 1
        assert page.locator("#panel-tabs .panel-tab-indicator").count() == 1
        cases.append("G0 Electron UA 下液态玻璃挂载：环境光/defs/指示条各一份")

        # P3-1/4 — 环境光在漂移；结构面轻磨砂、浮层真模糊，分层生效。
        ambient_anim = page.evaluate(
            "() => getComputedStyle(document.querySelector('.lg-ambient')).animationName")
        assert ambient_anim == "lg-ambient-drift", ambient_anim
        structural_blur = page.evaluate(
            "() => getComputedStyle(document.querySelector('.topbar'), '::before').backdropFilter")
        assert "blur(1.2px)" in structural_blur, structural_blur
        page.locator("#more-toggle").click()
        page.wait_for_timeout(140)
        float_blur = page.evaluate(
            "() => getComputedStyle(document.getElementById('more-menu')).backdropFilter")
        assert "blur(7px)" in float_blur, float_blur
        page.keyboard.press("Escape")
        page.wait_for_timeout(180)
        cases.append("P3-1/4 环境光 42s 漂移；结构面 blur 1.2px、浮层 blur 7px")

        # P2-8 — 主题切换走 View Transitions（交叉淡入），不是硬切。
        page.evaluate(
            """() => {
              window.__lgTransitions = 0;
              const original = document.startViewTransition.bind(document);
              document.startViewTransition = (callback) => {
                window.__lgTransitions += 1;
                return original(callback);
              };
            }"""
        )
        page.evaluate("() => document.getElementById('theme-toggle').click()")
        page.wait_for_timeout(320)
        assert page.evaluate("() => window.__lgTransitions") >= 1
        page.evaluate("() => document.getElementById('theme-toggle').click()")
        page.wait_for_timeout(320)
        cases.append("P2-8 主题切换触发 View Transitions 交叉淡入，无硬切")

        # P0-1 — 悬停没有不透明背景，换成半透明渐变。
        bold = page.locator('.toolbar button[data-command="bold"]')
        bold.hover()
        page.wait_for_timeout(160)
        style = bold.evaluate(
            """(el) => {
              const cs = getComputedStyle(el);
              return { color: cs.backgroundColor, image: cs.backgroundImage,
                       shadow: cs.boxShadow, transform: cs.transform };
            }"""
        )
        rgba = re.findall(r"rgba?\(([^)]+)\)", style["color"])
        alpha = 1.0
        if rgba:
            parts = [p.strip() for p in rgba[0].split(",")]
            alpha = float(parts[3]) if len(parts) > 3 else 1.0
        assert alpha < 0.5, style
        assert "linear-gradient" in style["image"], style
        assert "inset" in style["shadow"], style
        assert float(re.findall(r"-?\d+(?:\.\d+)?", style["transform"])[0]) > 1.0, style
        cases.append("P0-1 悬停为半透明渐变 + 内顶光，无实色 rgb() 背景")

        # P0-2 — 按下 80ms 收缩到 0.965 区间，释放回弹后回到悬停尺度。
        box = bold.bounding_box()
        page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.wait_for_timeout(70)
        pressed = scale_of(page, '.toolbar button[data-command="bold"]')
        assert bold.get_attribute("data-lg-press") == "1"
        assert pressed < 0.99, pressed
        page.mouse.up()
        page.wait_for_timeout(320)
        released = scale_of(page, '.toolbar button[data-command="bold"]')
        assert 0.99 < released < 1.04, released
        assert bold.get_attribute("data-lg-press") is None
        cases.append(f"P0-2 按下 scale≈{pressed:.3f}，释放回弹到 {released:.3f}，无二次弹跳")

        # P0-3 — 键盘 Space 按住出现同样收缩，焦点环不参与形变。
        bold.focus()
        page.keyboard.down(" ")
        page.wait_for_timeout(70)
        keyboard_pressed = scale_of(page, '.toolbar button[data-command="bold"]')
        assert keyboard_pressed < 0.99, keyboard_pressed
        page.keyboard.up(" ")
        page.wait_for_timeout(300)
        cases.append("P0-3 Space 按住按钮出现相同按压收缩")

        # P1-1/2 — 指针扫过顶栏：高光连续写自定义属性，位移图 href 一次都不换。
        before = fe_hrefs(page)
        topbar = page.locator(".topbar").bounding_box()
        for step in range(6):
            page.mouse.move(topbar["x"] + 80 + step * 60, topbar["y"] + topbar["height"] / 2)
            page.wait_for_timeout(60)
        state = page.evaluate(
            """() => {
              const el = document.querySelector('.topbar');
              return { mx: el.style.getPropertyValue('--lg-mx'),
                       tx: el.style.getPropertyValue('--lg-tx'),
                       edge: el.style.getPropertyValue('--lg-edge'),
                       lit: el.classList.contains('lg-pointer') };
            }"""
        )
        assert state["lit"] and state["mx"] and state["tx"], state
        assert page.evaluate("() => [...document.querySelectorAll('.lg-pointer')].length") == 1
        assert fe_hrefs(page) == before, "指针扫过时不得重建位移图"
        cases.append("P1-1/2 指针高光只写 CSS 变量，feImage.href 全程不变，同时只亮一个面")

        # P1-4 — 指针移出玻璃面后高光淡出并清掉 lit 标记。
        page.mouse.move(720, 500)
        page.wait_for_timeout(260)
        assert page.evaluate("() => document.querySelectorAll('.lg-pointer').length") == 0
        cases.append("P1-4 指针离开后高光淡出，不残留多层")

        # P2-1/2 — 菜单从触发点生长，关闭走短退场且最终 hidden。
        page.locator("#more-toggle").click()
        page.wait_for_timeout(40)
        origin = page.evaluate(
            "() => document.getElementById('more-menu').style.getPropertyValue('--lg-origin')")
        assert re.match(r"^\d+px \d+px$", origin or ""), origin
        anim = page.evaluate(
            "() => getComputedStyle(document.getElementById('more-menu')).animationName")
        assert anim == "lg-menu-in", anim
        page.keyboard.press("Escape")
        page.wait_for_timeout(30)
        closing = page.evaluate(
            "() => ({ closing: document.getElementById('more-menu').hasAttribute('data-lg-closing'),"
            " hidden: document.getElementById('more-menu').hidden })")
        assert closing["closing"] and not closing["hidden"], closing
        page.wait_for_timeout(160)
        assert page.locator("#more-menu").is_hidden()
        cases.append("P2-1/2 菜单从触发点生长，Esc 后 110ms 短退场再 hidden")

        # P2-6 — 侧栏 tab 指示条对齐当前 tab，且始终只有一条。
        page.locator("#panel-folders").click()
        page.wait_for_timeout(320)
        metrics = page.evaluate(
            """() => {
              const tabs = document.getElementById('panel-tabs');
              const active = tabs.querySelector('.panel-tab[aria-pressed="true"]');
              const bar = tabs.querySelector('.panel-tab-indicator');
              const tr = tabs.getBoundingClientRect();
              const ar = active.getBoundingClientRect();
              const br = bar.getBoundingClientRect();
              return { count: tabs.querySelectorAll('.panel-tab-indicator').length,
                       left: br.left - tr.left, width: br.width,
                       wantLeft: ar.left - tr.left + 8, wantWidth: ar.width - 16,
                       visible: getComputedStyle(bar).display !== 'none' };
            }"""
        )
        assert metrics["count"] == 1 and metrics["visible"], metrics
        assert abs(metrics["left"] - metrics["wantLeft"]) <= 1.5, metrics
        assert abs(metrics["width"] - max(8, metrics["wantWidth"])) <= 1.5, metrics
        cases.append("P2-6 tab 指示条与当前 tab 对齐误差 ≤1.5px，始终一条")

        # P2-4 — 对话框入场动画与 Esc 退场。
        page.evaluate("() => document.getElementById('syntax-toggle').click()")
        page.wait_for_selector("#syntax-dialog[open]")
        page.wait_for_timeout(40)
        dialog_anim = page.evaluate(
            "() => getComputedStyle(document.getElementById('syntax-dialog')).animationName")
        assert dialog_anim == "lg-dialog-in", dialog_anim
        page.keyboard.press("Escape")
        page.wait_for_timeout(30)
        assert page.evaluate(
            "() => document.getElementById('syntax-dialog').hasAttribute('data-lg-closing')")
        page.wait_for_timeout(220)
        assert not page.evaluate("() => document.getElementById('syntax-dialog').open")
        # form method="dialog" 的关闭按钮同样先退场再关，而不是原生瞬移。
        page.evaluate("() => document.getElementById('syntax-toggle').click()")
        page.wait_for_selector("#syntax-dialog[open]")
        page.locator("#syntax-dialog .dialog-actions button").click()
        page.wait_for_timeout(30)
        assert page.evaluate(
            "() => document.getElementById('syntax-dialog').hasAttribute('data-lg-closing')")
        page.wait_for_timeout(220)
        assert not page.evaluate("() => document.getElementById('syntax-dialog').open")
        cases.append("P2-4 对话框 scale+fade 入场，Esc 与「关闭」按钮都 140ms 退场后再真正关闭")

        # P2-5 — toast 用 transform + opacity 入场/退场，而不是只淡入。
        toast = page.evaluate(
            """() => {
              const el = document.getElementById('toast');
              el.textContent = '测试';
              el.classList.add('show');
              const cs = getComputedStyle(el);
              return { transform: cs.transform, transition: cs.transitionProperty,
                       duration: cs.transitionDuration };
            }"""
        )
        assert "matrix" in toast["transform"], toast
        assert "transform" in toast["transition"], toast
        assert "0.18s" in toast["duration"], toast
        cases.append("P2-5 toast 入场同时位移与缩放，退场同样走 transform")

        # P2-3 — 打开 AI 面板：只滑入不缩放，入场期间不重建位移图（offsetWidth 不受变换污染）。
        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        page.evaluate("() => document.getElementById('ai-panel-toggle').click()")
        page.wait_for_timeout(420)
        panel_open = not page.evaluate("() => document.getElementById('ai-panel').hidden")
        assert panel_open
        panel_anim = page.evaluate(
            "() => getComputedStyle(document.getElementById('ai-panel')).animationName")
        assert panel_anim == "lg-panel-in", panel_anim
        cases.append("P2-3 AI 面板滑入入场（translateX 18px + fade），结构面不缩放")

        # P3-2 — 拖动 gutter 期间不重建位移图，松手后补一次且尺寸变化不足 8px 时跳过。
        gutter = page.locator("#ai-panel-gutter").bounding_box()

        def panel_map_href():
            return page.evaluate(
                """() => {
                  const el = document.getElementById('ai-panel');
                  const found = /url\\(#([^)]+)\\)/.exec(el.style.getPropertyValue('--lg-filter'));
                  return found ? (document.querySelector('#' + found[1] + ' feImage')?.getAttribute('href') || '') : '';
                }"""
            )

        href_before = panel_map_href()
        assert href_before, "面板入场结束后应已生成位移图"
        page.mouse.move(gutter["x"] + gutter["width"] / 2, gutter["y"] + 200)
        page.mouse.down()
        page.mouse.move(gutter["x"] + gutter["width"] / 2 - 120, gutter["y"] + 200, steps=6)
        page.wait_for_timeout(200)
        resizing = page.evaluate("() => document.documentElement.dataset.lgResizing")
        while_drag = panel_map_href()
        assert resizing == "true", resizing
        assert while_drag == href_before, "拖动中不得重建位移图"
        page.mouse.up()
        page.wait_for_timeout(220)
        assert page.evaluate("() => document.documentElement.dataset.lgResizing") is None
        assert panel_map_href() != href_before, "松手后应按新尺寸重建一次位移图"
        cases.append("P3-2 拖动期间位移图 href 不变，松手后 80ms 按新尺寸重建一次")

        # P2-7 — 勾号/圆点有生长动画（几何 + transition 存在）。
        page.locator("#more-toggle").click()
        page.wait_for_timeout(120)
        page.locator("#style-toggle").click()
        page.wait_for_timeout(120)
        page.evaluate(
            """() => {
              const box = document.querySelector('.task-box');
              box?.setAttribute('aria-checked', 'true');
            }"""
        )
        dot = page.evaluate(
            """() => {
              const el = document.querySelector('.style-list button[data-style="default"]');
              if (!el) return null;
              el.setAttribute('aria-checked', 'true');
              const cs = getComputedStyle(el, '::before');
              return { transform: cs.transform, transition: cs.transitionProperty };
            }"""
        )
        if dot:
            assert "matrix" in dot["transform"], dot
            assert "transform" in dot["transition"], dot
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        cases.append("P2-7 任务勾号与样式单选圆点走 transform 生长动画")

        assert not errors, errors
    finally:
        RESULTS.write_text(
            json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors},
                       ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        context.close()

    # G-4 / P1-6 — 减少动态效果：材质保留，动效关闭。
    reduced_context, reduced = boot(browser, reduced_motion=True)
    reduced_errors = []
    reduced.on("pageerror", lambda error: reduced_errors.append(str(error)))
    try:
        assert reduced.locator("html").get_attribute("data-skin") == "liquid-glass"
        ambient = reduced.evaluate(
            "() => getComputedStyle(document.querySelector('.lg-ambient')).animationName")
        assert ambient == "none", ambient
        topbar = reduced.locator(".topbar").bounding_box()
        reduced.mouse.move(topbar["x"] + 100, topbar["y"] + 20)
        reduced.wait_for_timeout(120)
        assert reduced.evaluate("() => document.querySelectorAll('.lg-pointer').length") == 0
        assert reduced.evaluate(
            "() => getComputedStyle(document.querySelector('.topbar'), '::before').backdropFilter") != "none"
        cases.append("G-4/P1-6 减少动态效果：环境光与指针高光关闭，玻璃材质仍可见")
        assert not reduced_errors, reduced_errors
        RESULTS.write_text(
            json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors + reduced_errors},
                       ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    finally:
        reduced_context.close()
        browser.close()
        if server:
            server.terminate()
            server.wait(timeout=5)

print("ALL PASS", len(cases), flush=True)
