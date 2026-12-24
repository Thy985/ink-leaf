"""移动 Web 回归测试；使用合成输入事件，不声称覆盖真实设备输入法。"""
from pathlib import Path
import json
import os
import subprocess
import time

from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError
from inktest import app_ready, load, markdown_settled, markdown_contains

URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
ROOT = Path(__file__).resolve().parents[2] / "test-results" / "web"
ROOT.mkdir(parents=True, exist_ok=True)


def wait_server():
    try:
        import urllib.request
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        # The repository's web directory is already the built app root.
        return subprocess.Popen(
            ["python3", "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", "web"],
            cwd=Path(__file__).resolve().parents[2],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


def boot(page, width=393, height=844):
    page.set_viewport_size({"width": width, "height": height})
    page.goto(URL)
    app_ready(page)
    page.evaluate("() => localStorage.clear()")
    page.reload()
    app_ready(page)


def markdown(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def source_set(page, value):
    if not page.locator("#source").is_visible():
        page.locator("#source-toggle").click()
    page.locator("#source").fill(value)
    markdown_settled(page, value)


def wait_native_request(page, count=1):
    import time as _time
    deadline = _time.monotonic() + 30
    while True:
        length = page.evaluate("() => (window.__nativeRequests || []).length")
        if length >= count:
            break
        if _time.monotonic() > deadline:
            raise TimeoutError(f"__nativeRequests did not reach {count} within 30s")
        _time.sleep(0.05)
    return page.evaluate("() => window.__nativeRequests[window.__nativeRequests.length - 1]")


def native_result(page, detail):
    page.evaluate("""(detail) => window.dispatchEvent(new CustomEvent(
        'inkleaf-native-result', { detail }))""", detail)


def assert_no_horizontal_overflow(page, width, height):
    page.set_viewport_size({"width": width, "height": height})
    settle_layout(page)
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), (width, page.evaluate("() => document.documentElement.scrollWidth"))


def settle_layout(page):
    # The mobile adapter batches viewport/ResizeObserver work through rAF;
    # settle with a short Python-side sleep instead of a string-eval'd rAF wait.
    import time as _time
    _time.sleep(0.050)


def wait_format_toolbar_settled(page, width, expected_buttons, timeout=10.0):
    """Wait until fitToolbar() has applied the width tier for ``width``.

    fitToolbar() runs from a ResizeObserver -> requestAnimationFrame pass (web/app.js),
    so settle_layout()'s fixed sleep is not a synchronization point: on a loaded runner
    the rAF pass can land after it, leaving .format-tools in the previous tier (320px
    viewport with a 528px row). Poll the app's own layout decision instead of the sleep,
    and report the last observed state if the tier never lands.
    """
    deadline = time.monotonic() + timeout
    state = {}
    while time.monotonic() < deadline:
        state = page.evaluate("""() => {
            const tools = document.querySelector('.format-tools');
            return {
                inner: innerWidth,
                scrollWidth: tools.scrollWidth,
                clientWidth: tools.clientWidth,
                buttons: document.querySelectorAll(
                    '.format-tools > .toolbar-group:not([hidden]) > button').length,
            };
        }""")
        if state["inner"] == width and state["buttons"] == expected_buttons:
            return state
        time.sleep(0.02)
    raise AssertionError(
        f"format-tools 未在 {timeout}s 内按 {width}px 完成分档（期望 {expected_buttons} 个按钮）: {state}"
    )


def assert_no_body_overflow(page):
    dimensions = page.evaluate("""() => ({
        bodyWidth: document.body.scrollWidth,
        bodyHeight: document.body.scrollHeight,
        htmlWidth: document.documentElement.scrollWidth,
        htmlHeight: document.documentElement.scrollHeight,
        width: innerWidth,
        height: innerHeight,
    })""")
    assert dimensions["bodyWidth"] <= dimensions["width"]
    assert dimensions["htmlWidth"] <= dimensions["width"]
    assert dimensions["bodyHeight"] <= dimensions["height"], dimensions
    assert dimensions["htmlHeight"] <= dimensions["height"], dimensions


def run():
    server = wait_server()
    cases = []
    errors = []

    def passed(name):
        cases.append(name)
        print("PASS", name, flush=True)

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--no-sandbox"],
        )

        # Ordinary mobile Web: file input and Blob download are browser paths.
        context = browser.new_context(accept_downloads=True)
        page = context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("dialog", lambda d: d.accept())
        boot(page)

        for width in (320, 360, 393, 412):
            assert_no_horizontal_overflow(page, width, 844)
        # Also exercise the narrow landscape/tablet-like viewport.
        assert_no_horizontal_overflow(page, 844, 412)
        passed("320/360/393/412 与横屏视口无 document 水平溢出")

        page.set_viewport_size({"width": 393, "height": 844})
        for selector in ("#open", "#save"):
            box = page.locator(selector).bounding_box()
            assert box and box["height"] >= 44, (selector, box)
        for selector in (".toolbar button", "#outline button"):
            if page.locator(selector).count():
                for i in range(page.locator(selector).count()):
                    box = page.locator(selector).nth(i).bounding_box()
                    if box is not None:
                        assert box["height"] >= 44, (selector, i, box)
        passed("主要文件/格式/大纲触控目标至少 44px")

        # Mobile toolbar keeps two rows (format row + action row), but since roadmap
        # item 19 the format row no longer scrolls sideways: the container-width tier
        # parks low-frequency actions in 「格式 ⋯」, so every control is on screen at once.
        # Wait for the adapter's rAF/ResizeObserver pass before measuring after every
        # viewport change.
        for width, height in ((320, 844), (360, 844), (393, 844), (412, 844), (393, 520), (844, 412)):
            page.set_viewport_size({"width": width, "height": height})
            settle_layout(page)
            toolbar = page.locator(".toolbar").bounding_box()
            assert toolbar and toolbar["y"] + toolbar["height"] <= 190, (width, height, toolbar)
            assert not page.locator(".paper-label").is_visible(), (width, height)
            editor_box = page.locator("#editor").bounding_box()
            assert editor_box and editor_box["y"] <= 190, (width, height, editor_box)
            assert_no_body_overflow(page)
        page.set_viewport_size({"width": 320, "height": 844})
        wait_format_toolbar_settled(page, 320, 2)
        format_tools = page.locator(".format-tools")
        scroll_metrics = format_tools.evaluate("""el => {
            const before = {scrollWidth: el.scrollWidth, clientWidth: el.clientWidth};
            el.scrollLeft = el.scrollWidth;
            return {before, scrollLeft: el.scrollLeft};
        }""")
        assert scroll_metrics["before"]["scrollWidth"] <= scroll_metrics["before"]["clientWidth"] + 1, scroll_metrics
        assert scroll_metrics["scrollLeft"] == 0, scroll_metrics
        bar_buttons = page.locator(".format-tools > .toolbar-group:not([hidden]) > button")
        for i in range(bar_buttons.count()):
            box = bar_buttons.nth(i).bounding_box()
            assert box is None or (box["height"] >= 44 and box["width"] >= 44), (i, box)
        # At 320 the row is down to undo/redo; everything else is one tap away.
        # Hidden contextual groups (e.g. #table-tools) keep their DOM nodes but are not part of the row.
        assert bar_buttons.count() == 2
        toggle = page.locator("#format-toggle")
        assert toggle.is_visible()
        toggle.click()
        settle_layout(page)
        menu_box = page.locator("#format-menu").bounding_box()
        assert menu_box and menu_box["x"] >= 0 and menu_box["x"] + menu_box["width"] <= 321, menu_box
        assert page.locator("#format-menu [data-command]").count() == 17
        page.keyboard.press("Escape")
        settle_layout(page)
        assert page.locator("#format-menu").is_hidden()
        toolbar_end = page.locator(".toolbar-end").bounding_box()
        assert toolbar_end and toolbar_end["y"] >= 0 and toolbar_end["y"] + toolbar_end["height"] <= 844
        page.set_viewport_size({"width": 393, "height": 844})
        settle_layout(page)
        assert_no_body_overflow(page)
        passed("移动工具栏双行布局、格式行动作全程可见（不再横向拖动）、触控目标 ≥44px、窄屏/键盘/横屏无 body 溢出")

        # 沉浸写作（2026-12-19 D5）：focusMode 与严格沉浸合并为单一模式——进入后保留工具栏，
        # 「隐藏工具栏」后只剩正文与「展开」；Esc / 返回键逐级：隐藏 → 展开 → 退出沉浸。
        # 文档逐字节不变，所有退出路径可用。
        source_set(page, "# 原文\n\n正文 unchanged")
        original = markdown(page)
        assert page.locator("#focus-toggle").inner_text() == "沉浸写作"
        assert page.locator("#focus-toggle").get_attribute("aria-label") == "沉浸写作"
        page.locator("#focus-toggle").click()
        settle_layout(page)
        assert page.locator("body").evaluate("e => e.classList.contains('focus-mode') && !e.classList.contains('toolbar-hidden')")
        assert page.locator("#focus-toggle").get_attribute("aria-pressed") == "true"
        assert markdown(page) == original
        assert page.locator(".toolbar").is_visible()
        for selector in (".topbar", ".sidebar", "footer"):
            if page.locator(selector).count():
                assert not page.locator(selector).is_visible(), selector
        assert page.locator("#hide-toolbar").is_visible()
        hide_box = page.locator("#hide-toolbar").bounding_box()
        assert hide_box and hide_box["width"] >= 44 and hide_box["height"] >= 44, hide_box
        assert not page.locator("#exit-focus").is_visible()
        page.locator("#hide-toolbar").click()
        settle_layout(page)
        assert page.locator("body").evaluate("e => e.classList.contains('toolbar-hidden')")
        assert not page.locator(".toolbar").is_visible()
        assert page.locator("#exit-focus").is_visible()
        assert page.locator("#exit-focus").inner_text() == "展开"
        assert page.locator("#exit-focus").get_attribute("aria-label") == "展开工具栏"
        exit_box = page.locator("#exit-focus").bounding_box()
        assert exit_box and exit_box["width"] >= 44 and exit_box["height"] >= 44, exit_box
        assert 0 <= exit_box["x"] <= 393 - exit_box["width"]
        assert 0 <= exit_box["y"] <= 844 - exit_box["height"]
        page.locator("#exit-focus").click()
        settle_layout(page)
        assert page.locator("body").evaluate("e => e.classList.contains('focus-mode') && !e.classList.contains('toolbar-hidden')")
        assert page.locator(".toolbar").is_visible()
        assert not page.locator("#exit-focus").is_visible()
        # Esc 逐级：隐藏态 → 展开工具栏（仍是沉浸写作）→ 再按 Esc 退出。
        page.locator("#hide-toolbar").click()
        page.keyboard.press("Escape")
        assert page.locator("body").evaluate("e => e.classList.contains('focus-mode') && !e.classList.contains('toolbar-hidden')")
        page.keyboard.press("Escape")
        assert not page.locator("body").evaluate("e => e.classList.contains('focus-mode')")
        # 退出按钮路径。
        page.locator("#focus-toggle").click()
        page.locator("#focus-toggle").click()
        assert not page.locator("body").evaluate("e => e.classList.contains('focus-mode')")
        # Android 返回键路径；隐藏态先展开工具栏，第二次才退出沉浸写作（与 Esc 同序）。
        page.locator("#focus-toggle").click()
        page.evaluate("() => window.dispatchEvent(new Event('inkleaf-back'))")
        assert not page.locator("body").evaluate("e => e.classList.contains('focus-mode')")
        page.locator("#focus-toggle").click()
        page.locator("#hide-toolbar").click()
        page.evaluate("() => window.dispatchEvent(new Event('inkleaf-back'))")
        assert page.locator("body").evaluate("e => e.classList.contains('focus-mode') && !e.classList.contains('toolbar-hidden')")
        page.evaluate("() => window.dispatchEvent(new Event('inkleaf-back'))")
        assert not page.locator("body").evaluate("e => e.classList.contains('focus-mode')")
        assert markdown(page) == original
        passed("沉浸写作单一模式（保留工具栏/隐藏/展开）、Esc 与返回键逐级退出且原文不变")

        source_set(page, "# 第一章\n\n## 第二章\n\n正文")
        page.locator("#sidebar-toggle").click()
        assert page.locator("body").evaluate("e => e.classList.contains('mobile-outline')")
        assert page.locator("#outline-scrim").is_visible()
        for i in range(page.locator("#outline button").count()):
            box = page.locator("#outline button").nth(i).bounding_box()
            assert box and box["height"] >= 44, ("#outline button", i, box)
        page.locator("#outline button").first.click()
        assert not page.locator("body").evaluate("e => e.classList.contains('mobile-outline')")
        page.locator("#sidebar-toggle").click()
        page.locator("#outline-scrim").click(position={"x": 380, "y": 400})
        assert not page.locator("body").evaluate("e => e.classList.contains('mobile-outline')")
        passed("大纲打开、选项关闭与遮罩关闭")

        # Web file input normalizes UTF-8 BOM and CRLF and replaces the draft only on success.
        source_set(page, "原草稿")
        page.locator("#file-input").set_input_files({
            "name": "导入.md", "mimeType": "text/markdown",
            "buffer": b"\xef\xbb\xbf" + "# 标题\r\n\r\n正文\r\n".encode("utf-8"),
        })
        markdown_settled(page, "# 标题\n\n正文\n")
        assert page.locator("#filename").inner_text() == "导入.md"
        passed("移动 Web file input 导入 UTF-8 BOM 与 CRLF")

        source_set(page, "导出内容\n")
        # The test context is desktop Chromium in a narrow viewport, so the save path uses the
        # File System Access API; stub a writable handle since headless pickers always abort.
        page.evaluate("""() => {
          window.__savedFile = null;
          window.showSaveFilePicker = async (opts) => {
            const name = opts.suggestedName;
            return {
              kind: 'file', name,
              createWritable: async () => ({
                parts: [],
                async write(part) { this.parts.push(await part.text()); },
                async close() { window.__savedFile = { name, text: this.parts.join('') }; },
              }),
              getFile: async () => ({ name, size: 0 }),
              queryPermission: async () => 'granted',
              requestPermission: async () => 'granted',
            };
          };
        }""")
        page.locator("#save").click()
        for _ in range(50):
            if page.evaluate("() => Boolean(window.__savedFile)"):
                break
            page.wait_for_timeout(100)
        saved = page.evaluate("() => window.__savedFile")
        assert saved and saved["text"] == "导出内容\n", saved
        assert page.locator("#dirty").inner_text() == ""
        passed("移动 Web 文件保存内容与 dirty 状态")

        # Synthetic composition checks: these are event-contract tests, not a real IME test.
        source_set(page, "源码")
        page.evaluate("""() => {
          window.__sourceInputs = 0;
          source.addEventListener('input', () => window.__sourceInputs++);
        }""")
        during = page.evaluate("""() => {
          const s = document.getElementById('source');
          s.focus(); s.setSelectionRange(s.value.length, s.value.length);
          s.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true, data: ''}));
          s.value = '源码中';
          s.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertCompositionText', data: '中', isComposing: true}));
          return {model: window.inkstone.getMarkdown(), composing: window.inkstone.isComposing};
        }""")
        assert during == {"model": "源码", "composing": True}, during
        page.locator("#focus-toggle").click()
        assert page.locator("#source").evaluate("el => el === document.activeElement")
        assert markdown(page) == "源码" and page.evaluate("() => window.inkstone.isComposing")
        page.set_viewport_size({"width": 393, "height": 360})
        settle_layout(page)
        assert_no_body_overflow(page)
        # D5：沉浸写作保留工具栏——隐藏后只剩「展开」，点「展开」回到工具栏且焦点仍在源码区。
        assert page.locator(".toolbar").is_visible()
        page.locator("#hide-toolbar").click()
        settle_layout(page)
        assert page.locator("#exit-focus").is_visible()
        page.locator("#exit-focus").click()
        assert page.locator("#source").evaluate("el => el === document.activeElement")
        assert page.locator("#source").input_value() == "源码中"
        page.locator("#focus-toggle").click()
        assert not page.locator("body").evaluate("e => e.classList.contains('focus-mode')")
        page.set_viewport_size({"width": 393, "height": 844})
        page.evaluate("""() => {
          const s = document.getElementById('source');
          s.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true, data: '中'}));
          s.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: '中', isComposing: false}));
        }""")
        page.wait_for_timeout(30)
        assert markdown(page) == "源码中"
        assert page.evaluate("() => window.__sourceInputs") in (2, 3)  # native final input plus optional app fallback; model must commit once
        passed("源码模式组合输入切换沉浸保留焦点与未提交 DOM，缩小视口无溢出，最终 input 不重复")

        source_set(page, "富文本")
        page.locator("#source-toggle").click()
        page.evaluate("""() => {
          const e = document.getElementById('editor');
          window.__richInputs = 0;
          e.addEventListener('input', () => window.__richInputs++);
          e.focus();
          // Issue #52: block markers live in a non-editable decoration, so the editable run is
          // `.block-content`; fall back to the block itself for blocks without one.
          const block = e.firstElementChild;
          const n = (block.querySelector('.block-content') || block).firstChild || block;
          const end = n.textContent.length;
          getSelection().setBaseAndExtent(n, end, n, end);
          e.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true, data: ''}));
          n.textContent += '中';
          e.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertCompositionText', data: '中', isComposing: true}));
          e.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true, data: '中'}));
          e.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: '中', isComposing: false}));
        }""")
        page.wait_for_timeout(30)
        assert markdown(page) == "富文本中"
        assert page.evaluate("() => window.__richInputs") == 2
        passed("富文本 composition 与最终 input 同样只产生一次模型提交")

        page.locator("#editor").focus()
        page.keyboard.press("Control+End")
        selection_before = page.evaluate("() => getSelection().anchorOffset")
        page.locator("#focus-toggle").click()
        assert page.locator("#editor").evaluate("el => el === document.activeElement")
        assert page.evaluate("() => getSelection().anchorOffset") == selection_before
        # The existing editor coalesces typing within 750ms, including IME input.
        # Start a distinct typing transaction, rather than changing that contract.
        page.wait_for_timeout(800)
        page.keyboard.insert_text("，沉浸续写")
        assert markdown(page) == "富文本中，沉浸续写"
        # D5：沉浸写作期间工具栏常驻，退出用工具栏的「沉浸写作」开关（或 Esc）；焦点回到编辑区。
        assert page.locator("#exit-focus").is_hidden()
        page.locator("#focus-toggle").click()
        assert not page.locator("body").evaluate("e => e.classList.contains('focus-mode')")
        assert page.locator("#editor").evaluate("el => el === document.activeElement")
        page.keyboard.press("Control+z")
        assert markdown(page) == "富文本中", repr(markdown(page))
        page.keyboard.press("Control+Shift+z")
        assert markdown(page) == "富文本中，沉浸续写"
        passed("富文本沉浸切换保留焦点与光标，可续写且退出后撤销不丢失")

        # Flush both lifecycle paths synchronously, including the composition DOM path.
        source_set(page, "立即落盘")
        page.evaluate("""() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
          window.dispatchEvent(new Event('pagehide'));
        }""")
        # Item 21 moved drafts to per-document keys; the lifecycle flush must land
        # in the keyed draft that boot restores (via the lastDoc pointer), not in
        # the legacy single key it used to write (review F1 of PR #61).
        stored = page.evaluate("""() => {
          const pointer = localStorage.getItem('inkstone.draft.v03.lastDoc');
          return JSON.parse(localStorage.getItem('inkstone.draft.v03.' + pointer));
        }""")
        assert stored["text"] == "立即落盘"
        passed("visibilitychange/pagehide 立即 flush 本地草稿")
        context.close()

        # Android bridge simulation is installed before app.js through add_init_script.
        android = browser.new_context()
        android.add_init_script("""(() => {
          window.__nativeRequests = [];
          window.InkLeafAndroid = { postMessage(message) {
            window.__nativeRequests.push(JSON.parse(message));
          }};
        })()""")
        native = android.new_page()
        native.on("pageerror", lambda e: errors.append(str(e)))
        native.on("dialog", lambda d: d.accept())
        boot(native)
        assert native.locator("#save").inner_text() == "导出 .md"
        source_set(native, "原始草稿")

        native.locator("#open").click()
        request = wait_native_request(native)
        assert set(request) == {"id", "action", "filename", "text"}
        assert request["action"] == "open" and request["text"] == "原始草稿"
        native_result(native, {"id": request["id"], "canceled": True})
        native.wait_for_timeout(20)
        assert markdown(native) == "原始草稿" and native.locator("#dirty").inner_text() == "•"

        native.locator("#open").click()
        request = wait_native_request(native, 2)
        native_result(native, {"id": request["id"], "error": "读取失败"})
        native.wait_for_timeout(20)
        assert markdown(native) == "原始草稿" and native.locator("#dirty").inner_text() == "•"
        passed("Android 导入取消/失败不替换 dirty 草稿")

        # Export sends a snapshot; edits made while the native picker is open survive its success.
        native.locator("#save").click()
        request = wait_native_request(native, 3)
        assert request["action"] == "export" and request["filename"].endswith(".md") and request["text"] == "原始草稿"
        source_set(native, "请求后新编辑")
        native_result(native, {"id": request["id"], "filename": "导出.md"})
        native.wait_for_timeout(20)
        assert markdown(native) == "请求后新编辑"
        assert native.locator("#dirty").inner_text() == "•"

        native.locator("#save").click()
        request = wait_native_request(native, 4)
        native_result(native, {"id": request["id"], "canceled": True})
        native.wait_for_timeout(20)
        assert native.locator("#dirty").inner_text() == "•"
        native.locator("#save").click()
        request = wait_native_request(native, 5)
        native_result(native, {"id": request["id"], "error": "写入失败"})
        native.wait_for_timeout(20)
        assert native.locator("#dirty").inner_text() == "•"
        assert {entry["action"] for entry in native.evaluate("() => window.__nativeRequests")} <= {"open", "export"}
        passed("Android export 取消/失败不清 dirty，成功按 snapshot 保存且保留请求后编辑")

        assert not errors, errors
        android.close()
        browser.close()

    if server:
        server.terminate()
        server.wait(timeout=5)
    result = {"passed": len(cases), "cases": cases, "pageErrors": errors, "note": "组合输入为合成事件；未声称真实设备/真实输入法覆盖。"}
    (ROOT / "mobile-results.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"ALL PASS: {len(cases)} cases", flush=True)


if __name__ == "__main__":
    run()
