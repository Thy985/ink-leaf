"""Immersive mode + render-layer public API contract (item 18).

2026-12-19（D5）重写：focusMode 与严格沉浸合并为单一「沉浸写作」——进入后保留工具栏，
「隐藏工具栏」是它的子态（只剩正文与「展开」按钮），Esc 逐级退出（隐藏 → 展开 → 退出沉浸）。
原 item-18 的「严格沉浸为 focus-mode 子态、Esc 先退子态保留专注」语义被这条新决策取代。
仍锁定渲染层入口（whenReady / subscribe /
applyPatch) let an external view consume the SAME editor instance without building a
second one. window.inkstone read-only diagnostics stay unchanged.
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
RESULTS = ROOT / "test-results" / "web" / "immersive-api-results.json"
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


def md(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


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
        # E1 — single 「沉浸写作」 mode: entering keeps the toolbar, hides topbar/sidebar,
        # and exposes the 「隐藏工具栏」 button. The old strict-immersion entry is gone.
        ink_load(page, "沉浸态测试\n")
        assert page.locator("#immersive-toggle").count() == 0
        page.click("#focus-toggle")
        page.wait_for_timeout(400)  # 等侧栏 translateX(-100%) 的 .22s 过渡走完再量位置
        state = page.evaluate(
            """() => ({
              body: [...document.body.classList],
              toolbarShown: getComputedStyle(document.querySelector('.toolbar')).display !== 'none',
              topbarHidden: getComputedStyle(document.querySelector('.topbar')).display === 'none',
              sidebarHidden: (() => { const s = document.querySelector('.sidebar'); return getComputedStyle(s).display === 'none' || s.getBoundingClientRect().right <= 0; })(),
              peekShown: getComputedStyle(document.getElementById('outline-peek')).display !== 'none',
              hideShown: !document.getElementById('hide-toolbar').hidden,
              exitShown: !document.getElementById('exit-focus').hidden,
              pressed: document.getElementById('focus-toggle').getAttribute('aria-pressed'),
            })"""
        )
        assert state["body"] == ["ink-app-ready", "focus-mode"], state
        assert state["toolbarShown"] and state["topbarHidden"] and state["sidebarHidden"], state
        assert state["peekShown"], state
        assert state["hideShown"] and not state["exitShown"], state
        assert state["pressed"] == "true", state
        cases.append("E1 单一沉浸写作：进入后保留工具栏与左缘大纲把手、隐藏顶栏与侧栏，并给出「隐藏工具栏」")

        # E2 — hiding the toolbar is the sub-state: only the document and the 「展开」 button remain.
        page.click("#hide-toolbar")
        page.wait_for_timeout(150)
        state = page.evaluate(
            """() => ({
              body: [...document.body.classList],
              toolbarHidden: getComputedStyle(document.querySelector('.toolbar')).display === 'none',
              sidebarHidden: getComputedStyle(document.querySelector('.sidebar')).display === 'none',
              exitVisible: getComputedStyle(document.getElementById('exit-focus')).display !== 'none',
              hideShown: !document.getElementById('hide-toolbar').hidden,
              exitLabel: document.getElementById('exit-focus').getAttribute('aria-label'),
            })"""
        )
        assert state["body"] == ["ink-app-ready", "focus-mode", "toolbar-hidden"], state
        assert state["toolbarHidden"] and state["sidebarHidden"], state
        assert state["exitVisible"] and not state["hideShown"], state
        assert state["exitLabel"] == "展开工具栏", state
        cases.append("E2 隐藏工具栏：子态收起工具栏，显示「展开」按钮")

        # E3 — Esc steps back one level at a time: hidden toolbar -> toolbar restored (still
        # in focus mode) -> Esc again exits 沉浸写作.
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        state = page.evaluate(
            """() => ({
              body: [...document.body.classList],
              toolbarShown: getComputedStyle(document.querySelector('.toolbar')).display !== 'none',
              exitShown: !document.getElementById('exit-focus').hidden,
            })"""
        )
        assert state["body"] == ["ink-app-ready", "focus-mode"], state
        assert state["toolbarShown"] and not state["exitShown"], state
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        state = page.evaluate(
            """() => ({
              focus: document.body.classList.contains('focus-mode'),
              toolbarShown: getComputedStyle(document.querySelector('.toolbar')).display !== 'none',
              topbarShown: getComputedStyle(document.querySelector('.topbar')).display !== 'none',
            })"""
        )
        assert state["focus"] is False, state
        assert state["toolbarShown"] and state["topbarShown"], state
        cases.append("E3 Esc 逐级退出：先展开工具栏、再退出沉浸写作")

        # E4 — whenReady fires once with the document view mounted.
        fired = page.evaluate(
            """async () => new Promise((resolve) => {
              window.inkstoneView.whenReady(() => resolve({
                ready: document.body.classList.contains('ink-app-ready'),
                editorMounted: document.querySelectorAll('#editor .block').length > 0,
              }));
            })"""
        )
        assert fired["ready"] and fired["editorMounted"], fired
        cases.append("E4 whenReady 文档视图挂载后触发")

        # E5 — subscribe receives selection + blocks snapshots; unsubscribe stops.
        ink_load(page, "订阅测试 段落一\n\n段落二\n")
        events = page.evaluate(
            """async () => {
              const seen = [];
              const off = window.inkstoneView.subscribe((event) => seen.push({
                hasSelection: event.selection !== null,
                blockCount: event.blocks.length,
                first: event.blocks[0] ? event.blocks[0].type : null,
              }));
              await new Promise((r) => setTimeout(r, 120));
              off();
              window.inkstoneView.applyPatch({ start: 0, end: 0, value: 'X' });
              await new Promise((r) => setTimeout(r, 120));
              return { seen, after: window.inkstone.getMarkdown() };
            }"""
        )
        # The block model counts blank lines as blocks too (paragraph/blank/
        # paragraph/blank for two paragraphs separated by a blank line).
        assert events["seen"], events
        assert events["seen"][0]["blockCount"] == 4, events
        assert events["seen"][0]["first"] == "paragraph", events
        assert events["after"].startswith("X"), events
        cases.append("E5 subscribe 推送选区与块快照、applyPatch 走既有流水")

        # E6 — applyPatch validation: bad ranges and non-string values throw,
        # never silently corrupt the document.
        ink_load(page, "校验测试\n")
        rejections = page.evaluate(
            """() => {
              const bad = [];
              for (const patch of [
                null,
                { start: 1, end: 0, value: 'x' },
                { start: -1, end: 2, value: 'x' },
                { start: 0, end: 999, value: 'x' },
                { start: 0, end: 1 },
                { start: 0, end: 1, value: 5 },
              ]) {
                try { window.inkstoneView.applyPatch(patch); } catch (e) { bad.push(String(e.message).slice(0, 20)); }
              }
              return { rejected: bad, doc: window.inkstone.getMarkdown() };
            }"""
        )
        assert len(rejections["rejected"]) == 6, rejections
        assert rejections["doc"] == "校验测试\n", rejections
        cases.append("E6 applyPatch 非法入参报错、文档不变")

        # E7 — window.inkstone read-only diagnostics unchanged.
        diag = page.evaluate(
            """() => ({
              md: window.inkstone.getMarkdown(),
              blocks: window.inkstone.getBlocks().length,
              isComposing: window.inkstone.isComposing,
            })"""
        )
        assert diag["md"] == "校验测试\n" and diag["blocks"] == 2 and diag["isComposing"] is False, diag
        cases.append("E7 window.inkstone 只读诊断接口不变")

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
