"""文档内图片查看器（灯箱）与独立查看器页面的契约。

灯箱只复用编辑器里已经就绪的 <img>：不新增桥接调用、不写盘、不联网。
重点锁三件事：入口不破坏「点击图片进入编辑」的输入模型；查看器打开期间是模态的；
关闭后焦点回到入口。独立查看器页面在没有桌面桥的网页环境里必须如实提示，不假装能看图。
"""
import base64
import json
import os
import struct
import subprocess
import sys
import time
import zlib
from pathlib import Path

from playwright.sync_api import sync_playwright
from inktest import app_ready, load as ink_load, markdown_settled

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "image-viewer-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)


def png(width, height, rgb=(120, 150, 120)):
    """最小合法 PNG：IHDR + 单色 IDAT + IEND。"""
    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


def data_url(width, height, rgb):
    return "data:image/png;base64," + base64.b64encode(png(width, height, rgb)).decode()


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


def viewer_state(page):
    return page.evaluate("() => window.inkstone.getImageViewer()")


def markdown(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def blur(page):
    page.locator("#status").click()
    page.wait_for_timeout(60)

def click_action(page, selector, index=0):
    button = page.locator(selector).nth(index)
    button.locator('xpath=ancestor::*[contains(@class,"ink-image-ready")]').hover()
    button.click()


def wait_for_state(page, predicate, what, timeout=10):
    deadline = time.monotonic() + timeout
    state = None
    while time.monotonic() < deadline:
        state = viewer_state(page)
        if state and predicate(state):
            return state
        page.wait_for_timeout(50)
    raise TimeoutError(f"{what} 未达成：{state}")


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    page = browser.new_page(viewport={"width": 1280, "height": 900}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    try:
        page.goto(URL)
        app_ready(page)
        page.evaluate("() => localStorage.clear()")
        page.reload()
        app_ready(page)

        wide = data_url(640, 320, (120, 150, 120))
        tall = data_url(200, 500, (150, 120, 120))
        raw = f"# 图片查看器\n\n![横幅]({wide})\n\n![竖图]({tall})\n"
        ink_load(page, raw, name="图片查看器.md")
        blur(page)
        page.wait_for_selector("#editor .ink-image-ready img")
        assert page.locator("#editor .ink-image-zoom").count() == 2, "每张就绪图片都应有放大入口"
        cases.append("图片就绪后出现放大查看入口")

        # --- M4 契约：点击图片本体不打开查看器，而是把光标落到行内原子边界继续编辑 ---
        page.locator("#editor .ink-image-ready img").first.click()
        assert page.locator(".ink-image-viewer").count() == 0, "点击图片本体不得弹出查看器"
        assert page.evaluate("() => document.activeElement?.id") == "editor", "点击图片本体应聚焦编辑器"
        assert page.locator("#editor .rich-block").count() == 0, "图片是普通段落内的行内原子，不再退回整块源码"
        page.keyboard.type("!")
        page.wait_for_timeout(80)
        assert markdown(page).startswith("# 图片查看器\n\n![横幅](") and "!\n\n![竖图]" in markdown(page), "光标应落在图片原子边界可直接输入"
        page.keyboard.press("Control+z")
        page.wait_for_timeout(80)
        assert markdown(page) == raw, "撤销后恢复原文档"
        assert viewer_state(page) is None, "未打开时没有查看器状态"
        blur(page)
        page.wait_for_selector("#editor .ink-image-ready img")
        cases.append("点击图片本体进入行内编辑而不打开查看器，查看器不抢入口")

        # --- 打开：集合、序号、原始尺寸、适应窗口 ---
        click_action(page, "#editor .ink-image-zoom", 0)
        page.wait_for_selector(".ink-image-viewer:not([hidden])")
        state = wait_for_state(page, lambda s: not s["loading"] and s["naturalWidth"] > 0, "首图加载")
        assert state["open"] is True
        assert state["count"] == 2 and state["index"] == 0
        assert (state["naturalWidth"], state["naturalHeight"]) == (640, 320)
        assert state["mode"] == "fit" and 0 < state["scale"] <= 1, state
        fit_scale = state["scale"]
        assert page.locator(".ink-image-viewer .iv-counter").inner_text() == "1 / 2"
        assert page.locator(".ink-image-viewer .iv-name").inner_text() == "横幅"
        cases.append("打开后按适应窗口显示，计数与名称正确")

        # --- 缩放：按钮、滚轮、1:1、适应窗口、双击 ---
        page.locator('.ink-image-viewer [data-action="zoom-in"]').click()
        assert viewer_state(page)["scale"] > fit_scale
        assert viewer_state(page)["mode"] == "free"
        page.locator('.ink-image-viewer [data-action="actual"]').click()
        assert viewer_state(page)["scale"] == 1
        stage = page.locator(".ink-image-viewer .iv-stage").bounding_box()
        page.mouse.move(stage["x"] + stage["width"] / 2, stage["y"] + stage["height"] / 2)
        page.mouse.wheel(0, -120)
        assert viewer_state(page)["scale"] > 1, "滚轮向上应放大"
        page.locator('.ink-image-viewer [data-action="fit"]').click()
        assert abs(viewer_state(page)["scale"] - fit_scale) < 1e-6
        page.locator(".ink-image-viewer .iv-stage").dblclick()
        assert viewer_state(page)["scale"] == 1, "双击从适应窗口切到实际大小"
        page.locator(".ink-image-viewer .iv-stage").dblclick()
        assert abs(viewer_state(page)["scale"] - fit_scale) < 1e-6, "再双击切回适应窗口"
        cases.append("缩放：按钮、滚轮、1:1、适应窗口与双击切换")

        # --- 旋转与翻转 ---
        page.locator('.ink-image-viewer [data-action="rotate-right"]').click()
        assert viewer_state(page)["rotation"] == 90
        page.locator('.ink-image-viewer [data-action="rotate-left"]').click()
        assert viewer_state(page)["rotation"] == 0
        page.locator('.ink-image-viewer [data-action="flip-h"]').click()
        assert viewer_state(page)["flipX"] is True
        page.locator('.ink-image-viewer [data-action="flip-v"]').click()
        assert viewer_state(page)["flipY"] is True
        assert "rotate(0deg)" in page.locator(".ink-image-viewer .iv-stage img").get_attribute("style")
        cases.append("旋转与翻转可切换，变换写进图片的 transform")

        # --- 上下张：换图重置变换，边界禁用 ---
        assert page.locator('.ink-image-viewer [data-action="prev"]').is_disabled()
        page.locator('.ink-image-viewer [data-action="next"]').click()
        state = wait_for_state(page, lambda s: s["index"] == 1 and not s["loading"] and s["naturalWidth"] > 0, "换到第二张")
        assert (state["naturalWidth"], state["naturalHeight"]) == (200, 500)
        assert state["rotation"] == 0 and state["flipX"] is False and state["flipY"] is False, "换图后变换重置"
        assert state["mode"] == "fit"
        assert page.locator(".ink-image-viewer .iv-name").inner_text() == "竖图"
        assert page.locator('.ink-image-viewer [data-action="next"]').is_disabled()
        page.keyboard.press("ArrowLeft")
        state = wait_for_state(page, lambda s: s["index"] == 0 and not s["loading"], "方向键回到第一张")
        assert page.locator('.ink-image-viewer [data-action="prev"]').is_disabled()
        cases.append("上一张 / 下一张与方向键可用，换图重置变换，边界禁用")

        # --- 模态：打开期间全局快捷键与文档都不受影响 ---
        # 只看「文档没变」不够：焦点在查看器里时按键本来就到不了编辑器。真正要锁的是全局快捷键——
        # Ctrl + F 会打开查找条，它挂在 document 上，不拦截就会在查看器背后生效。
        before = markdown(page)
        page.keyboard.press("Control+f")
        page.wait_for_timeout(150)
        assert page.locator("#find-panel").is_hidden(), "查看器打开期间全局快捷键不得生效"
        page.keyboard.type("abc")
        page.keyboard.press("Backspace")
        page.keyboard.press("Control+s")
        page.wait_for_timeout(80)
        assert markdown(page) == before, "查看器打开期间不得改动文档"
        cases.append("查看器打开期间全局快捷键与文档都不受影响")

        # --- 关闭：Esc 关闭、焦点回到入口、状态清空 ---
        page.keyboard.press("Escape")
        assert page.locator(".ink-image-viewer").is_hidden()
        assert viewer_state(page)["open"] is False
        assert page.evaluate("() => document.activeElement.classList.contains('ink-image-zoom')"), "关闭后焦点回到放大入口"
        cases.append("Esc 关闭并把焦点还给入口")

        # --- 再次打开：重新取快照，按钮入口仍可用 ---
        click_action(page, "#editor .ink-image-zoom", 1)
        state = wait_for_state(page, lambda s: s["open"] and not s["loading"] and s["naturalWidth"] > 0, "从第二张重新打开")
        assert state["index"] == 1, "从哪张入口打开就从哪张开始"
        page.locator('.ink-image-viewer [data-action="close"]').click()
        assert page.locator(".ink-image-viewer").is_hidden()
        cases.append("从任意入口重新打开都取最新快照")

        # --- 导出不受查看器入口影响 ---
        with page.expect_download() as info:
            page.locator("#more-toggle").click()
            page.locator("#export-html").click()
        exported = ROOT / "test-results" / "web" / "image-viewer-export.html"
        info.value.save_as(exported)
        html = exported.read_text(encoding="utf-8")
        assert "ink-image-zoom" not in html, "查看器入口不得进入导出产物"
        assert html.count("<img") == 2, "两张 data URL 图片照常内嵌"
        cases.append("导出 HTML 不含查看器入口，图片照常内嵌")

        # --- 独立查看器页面：网页环境没有桌面桥，如实提示 ---
        standalone = browser.new_page(viewport={"width": 1020, "height": 820})
        standalone.on("pageerror", lambda error: errors.append(str(error)))
        standalone.goto(URL + "image-viewer.html")
        standalone.wait_for_selector(".iv-page-error")
        assert "桌面版" in standalone.locator(".iv-page-error").inner_text()
        assert standalone.locator(".ink-image-viewer").count() == 0, "没有桥就不该出现查看器"
        standalone.close()
        cases.append("独立查看器页面在无桥环境如实提示，不假装能看图")
    finally:
        server and server.terminate()
        browser.close()

assert not errors, errors
RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors}, ensure_ascii=False, indent=2) + "\n")
print(f"ALL PASS: {len(cases)} cases", flush=True)
