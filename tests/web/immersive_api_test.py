"""Immersive mode + render-layer public API contract (item 18).

Pins the item-18 contract: strict immersion is a sub-state of focus-mode (merged
into one mode, not a second one); the render-layer entries (whenReady / subscribe /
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
        # E1 — strict immersion hides toolbar AND sidebar on desktop (the
        # prototype shell previously needed !important overrides to get this).
        ink_load(page, "沉浸态测试\n")
        # 严格沉浸自 2026-12-03 起在「⋯」菜单里；菜单开合本身由 toolbar_menu_test.py 覆盖。
        page.evaluate("() => document.getElementById('immersive-toggle').click()")
        page.wait_for_timeout(150)
        state = page.evaluate(
            """() => ({
              body: [...document.body.classList],
              toolbarHidden: getComputedStyle(document.querySelector('.toolbar')).display === 'none',
              sidebarHidden: getComputedStyle(document.querySelector('.sidebar')).display === 'none',
              exitVisible: getComputedStyle(document.getElementById('exit-focus')).display !== 'none',
            })"""
        )
        assert state["body"] == ["ink-app-ready", "focus-mode", "immersive"], state
        assert state["toolbarHidden"] and state["sidebarHidden"], state
        assert state["exitVisible"], state
        cases.append("E1 严格沉浸收起桌面工具栏与侧栏")

        # E2 — Esc exits the strict sub-state and returns to the base focus-mode
        # (sub-state semantics: one press drops immersion, focus stays).
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        state = page.evaluate(
            """() => ({
              immersive: document.body.classList.contains('immersive'),
              focus: document.body.classList.contains('focus-mode'),
            })"""
        )
        assert state["immersive"] is False and state["focus"] is True, state
        cases.append("E2 Esc 退子态、保留基础专注态")

        # E3 — plain focus-mode (desktop) still keeps the toolbar: merging the
        # modes must not regress the existing focus-mode behavior. E2 left
        # focus-mode on, so exit it first, then enter a clean focus session.
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        page.click("#focus-toggle")
        page.wait_for_timeout(150)
        state = page.evaluate(
            """() => ({
              immersive: document.body.classList.contains('immersive'),
              focus: document.body.classList.contains('focus-mode'),
              toolbarShown: getComputedStyle(document.querySelector('.toolbar')).display !== 'none',
            })"""
        )
        assert state["focus"] is True and state["immersive"] is False, state
        assert state["toolbarShown"], state
        cases.append("E3 基础专注态桌面工具栏保留不回退")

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
