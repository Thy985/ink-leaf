"""文档内图片编辑（Web 路径）：替换 / 删除 / 动作入口 / 只读查看器边界。

桌面版另存为与本地选图由 tests/image-viewer-bridge.test.cjs 与桌面 e2e 覆盖；
这里锁共享渲染层：图片卡片动作按钮、源码区间替换与删除、一步撤销、导出不受入口影响。
"""
import base64
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
import zlib
from pathlib import Path

from playwright.sync_api import sync_playwright
from inktest import app_ready, load as ink_load

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "image-edit-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)


def png(width, height, rgb):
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


def markdown(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def blur(page):
    page.locator("#status").click()
    page.wait_for_timeout(60)


cases = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM_PATH"),
        args=["--no-sandbox"],
    )
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(URL)
        app_ready(page)
        page.evaluate("() => localStorage.clear()")
        page.reload()
        app_ready(page)

        first = data_url(120, 80, (110, 140, 120))
        second = data_url(90, 120, (140, 110, 100))
        raw = f"# 图片编辑\n\n![旧图]({first})\n\n正文 ![行内图]({second}) 后文\n"
        ink_load(page, raw, name="图片编辑.md")
        blur(page)
        page.wait_for_selector("#editor .ink-image-ready img")
        assert page.locator("#editor .ink-image-actions").count() == 2, "两张就绪图片各有一组动作按钮"
        assert page.locator("#editor .ink-image-replace").count() == 2
        assert page.locator("#editor .ink-image-remove").count() == 2
        assert page.locator("#editor .ink-image-zoom").count() == 2, "既有放大入口保留"
        cases.append("每张就绪图片都有放大查看 / 替换 / 删除入口")

        # --- 删除独占一行的图片：整块移除，支持一步撤销 ---
        page.locator("#editor .ink-image-remove").first.click()
        page.wait_for_timeout(120)
        after_delete = markdown(page)
        assert "![旧图]" not in after_delete and first not in after_delete, "删除后引用被移除"
        assert f"![行内图]({second})" in after_delete, "其他图片不受影响"
        assert "# 图片编辑\n\n正文" in after_delete, "独占块删除后不留下多余空段"
        page.keyboard.press("Control+z")
        page.wait_for_timeout(120)
        assert markdown(page) == raw, "撤销恢复被删除的图片"
        blur(page)
        page.wait_for_selector("#editor .ink-image-ready img")
        cases.append("删除图片引用并支持一步撤销")

        # --- 删除行内图片：保留前后文字 ---
        page.locator("#editor .ink-image-remove").nth(1).click()
        page.wait_for_timeout(120)
        inline_deleted = markdown(page)
        assert "正文  后文" in inline_deleted or "正文 后文" in inline_deleted
        assert f"![行内图]({second})" not in inline_deleted
        page.keyboard.press("Control+z")
        page.wait_for_timeout(120)
        assert markdown(page) == raw
        blur(page)
        page.wait_for_selector("#editor .ink-image-ready img")
        cases.append("删除行内图片保留前后文字")

        # --- Web 路径替换：文件选择器读入新图片为 data URL，保留 alt ---
        replacement_png = png(70, 70, (90, 90, 170))
        replacement_path = Path(tempfile.gettempdir()) / "inkstone-replacement.png"
        replacement_path.write_bytes(replacement_png)
        try:
            with page.expect_file_chooser() as chooser_info:
                page.locator("#editor .ink-image-replace").first.click()
            chooser_info.value.set_files(str(replacement_path))
            page.wait_for_timeout(250)
            replaced = markdown(page)
            expected_data = "data:image/png;base64," + base64.b64encode(replacement_png).decode()
            assert f"![旧图]({expected_data})" in replaced, "替换保留 alt 并写入新图片"
            assert first not in replaced, "旧图引用被替换"
            assert f"![行内图]({second})" in replaced, "其他图片保持不变"
            page.keyboard.press("Control+z")
            page.wait_for_timeout(120)
            assert markdown(page) == raw, "替换可一步撤销"
            blur(page)
            page.wait_for_selector("#editor .ink-image-ready img")
        finally:
            replacement_path.unlink(missing_ok=True)
        cases.append("替换图片保留 alt 且可一步撤销")

        # --- 灯箱：网页端没有桌面桥，不出现「另存为…」宿主动作 ---
        page.locator("#editor .ink-image-zoom").first.click()
        page.wait_for_selector(".ink-image-viewer")
        page.wait_for_timeout(120)
        assert page.locator(".ink-image-viewer .iv-host-action").count() == 0, "Web 端灯箱不显示桌面另存按钮"
        page.keyboard.press("Escape")
        page.wait_for_timeout(80)
        cases.append("Web 端灯箱不出现桌面另存动作")

        # --- 导出 HTML 不带动作按钮 ---
        with page.expect_download() as info:
            page.locator("#more-toggle").click()
            page.locator("#export-html").click()
        exported = ROOT / "test-results" / "web" / "image-edit-export.html"
        info.value.save_as(exported)
        html = exported.read_text(encoding="utf-8")
        assert "ink-image-remove" not in html and "ink-image-replace" not in html
        assert html.count("<img") == 2
        cases.append("导出 HTML 不含图片编辑入口，图片照常内嵌")
    finally:
        server and server.terminate()
        browser.close()

assert not errors, errors
RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors}, ensure_ascii=False, indent=2) + "\n")
print(f"ALL PASS: {len(cases)} cases", flush=True)