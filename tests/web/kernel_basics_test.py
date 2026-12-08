"""基础功能（k2）网页契约：代码块复制 / 设置面板 / 阅读模式 / 拼写检查 / Ctrl+P 快速切换。

照抄 dual_view_test.py 的形态：CHROMIUM_PATH / INKSTONE_WEB_URL 环境变量，结果只写
test-results/。每条断言对应设计文档 docs/superpowers/specs/2026-12-08-kernel-basics-design.md。
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

from inktest import app_ready, load as ink_load, install_fake_ai

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "kernel-basics-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)

CODE_DOC = "正文段落\n\n```js\nconst answer = 42;\n```\n"
PLAIN_DOC = "阅读模式原文\n\n第二段正文。\n"


def wait_server():
    try:
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        port = URL.rstrip(" /").rsplit(":", 1)[-1]
        return subprocess.Popen(
            [sys.executable, "-m", "http.server", port, "--bind", "127.0.0.1", "--directory", "web"],
            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )


def boot(page, clear_storage=True):
    page.goto(URL)
    app_ready(page)
    if clear_storage:
        page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
        page.reload()
        app_ready(page)


def md(page):
    return page.evaluate("() => window.inkstone.getMarkdown()")


def state(page):
    return page.evaluate(
        """() => ({
          body: [...document.body.classList],
          editable: document.getElementById('editor').contentEditable,
          sourceReadOnly: document.getElementById('source').readOnly,
          formatToolsHidden: getComputedStyle(document.querySelector('.format-tools')).display === 'none',
          exitVisible: !document.getElementById('extras-read-exit').hidden,
        })"""
    )


cases = []
errors = []
server = wait_server()
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True, executable_path=os.environ.get("CHROMIUM_PATH"), args=["--no-sandbox"],
    )

    # --- Web 上下文（无 window.desktop） -------------------------------------
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    boot(page)
    try:
        # K1 — 代码块复制按钮：挂在 .block-preview 内（readBlock 跳过该子树），
        # 复制的是源码正文，不含围栏与语言标记；点击不污染 Markdown。
        ink_load(page, CODE_DOC, "代码演示.md")
        btn = page.locator(".block.code .ink-copy-btn")
        assert btn.count() == 1, "围栏代码块渲染后应挂一个复制按钮"
        in_preview = btn.evaluate("(el) => Boolean(el.closest('.block-preview'))")
        assert not in_preview, "按钮不得进预览子树，避免污染 `.block-preview` 的 inner_text"
        in_code = btn.evaluate("(el) => el.parentElement && el.parentElement.classList.contains('code')")
        assert in_code, "按钮挂在代码块节点上、作为预览的兄弟空节点"
        page.evaluate(
            """() => {
              window.__copied = null;
              try {
                Object.defineProperty(navigator, 'clipboard', { configurable: true, writable: true,
                  value: { writeText: async (t) => { window.__copied = t; } } });
              } catch (e) { window.__stubError = String(e); }
            }"""
        )
        btn.first.click()
        copied = page.evaluate("() => window.__copied")
        assert copied == "const answer = 42;", copied
        after = md(page)
        assert after == CODE_DOC, after
        assert "复制" not in after, "按钮文案不得进入 Markdown 源码"
        cases.append("K1 代码块复制按钮为块级兄弟空节点、复制源码正文、文档不被污染")

        # K2 — 设置面板：默认观感不变；字体 / 字号落 CSS 变量并持久化；刷新后恢复。
        boot(page)
        stored = page.evaluate("() => Object.keys(localStorage).filter((k) => k.startsWith('inkstone.pref.'))")
        assert stored == [], stored
        default_font = page.evaluate("() => getComputedStyle(document.getElementById('editor')).fontFamily")
        assert "Georgia" in default_font, default_font

        page.click("#extras-settings-btn")
        page.wait_for_selector("#extras-settings-dialog[open]")
        page.select_option("#extras-font", "mono")
        page.select_option("#extras-font-size", "large")
        pref = page.evaluate(
            """() => ({
              font: localStorage.getItem('inkstone.pref.font'),
              size: localStorage.getItem('inkstone.pref.fontSize'),
              family: getComputedStyle(document.getElementById('editor')).fontFamily,
              sizePx: getComputedStyle(document.getElementById('editor')).fontSize,
            })"""
        )
        assert pref["font"] == "mono" and pref["size"] == "large", pref
        assert "Consolas" in pref["family"] or "SFMono" in pref["family"], pref
        assert pref["sizePx"] == "18px", pref

        page.reload()
        app_ready(page)
        pref2 = page.evaluate(
            """() => ({
              font: localStorage.getItem('inkstone.pref.font'),
              family: getComputedStyle(document.getElementById('editor')).fontFamily,
            })"""
        )
        assert pref2["font"] == "mono" and ("Consolas" in pref2["family"] or "SFMono" in pref2["family"]), pref2

        # 主题复用既有 #theme-toggle 通道：面板只在不一致时点一次既有开关。
        page.click("#extras-settings-btn")
        page.wait_for_selector("#extras-settings-dialog[open]")
        page.select_option("#extras-theme", "dark")
        theme = page.evaluate("() => document.documentElement.dataset.theme")
        assert theme == "dark", theme
        cases.append("K2 设置面板默认观感不变、字体/字号持久化并刷新恢复、主题走既有开关")

        # K3 — 阅读模式：同一编辑器实例只读；格式工具隐藏；进出不丢 Markdown；
        # 按钮与 Esc 两条退出路径；退出后可编辑状态还原。
        boot(page)
        ink_load(page, PLAIN_DOC, "阅读.md")
        before = md(page)
        page.click("#extras-read-btn")
        s = state(page)
        assert "reading-mode" in s["body"], s
        assert s["editable"] == "false" and s["sourceReadOnly"] is True, s
        assert s["formatToolsHidden"] and s["exitVisible"], s
        assert md(page) == before, "进入阅读模式不得改写文档"
        page.keyboard.type("不该进入文档的字")
        assert md(page) == before, "只读态键入不得写入文档"

        page.click("#extras-read-exit")
        s = state(page)
        assert "reading-mode" not in s["body"] and s["editable"] == "true", s
        assert md(page) == before

        page.click("#extras-read-btn")
        assert "reading-mode" in state(page)["body"]
        page.keyboard.press("Escape")
        s = state(page)
        assert "reading-mode" not in s["body"] and s["editable"] == "true", s
        assert md(page) == before
        cases.append("K3 阅读模式同一实例只读、格式工具隐藏、按钮/Esc 退出且文档与可编辑状态还原")

        # K4 — 拼写检查：默认关闭；开关翻转编辑器 spellcheck 并持久化；刷新保持。
        boot(page)
        assert page.evaluate("() => document.getElementById('editor').spellcheck") is False
        page.click("#extras-settings-btn")
        page.wait_for_selector("#extras-settings-dialog[open]")
        page.check("#extras-spellcheck")
        sp = page.evaluate(
            """() => ({
              on: document.getElementById('editor').spellcheck,
              stored: localStorage.getItem('inkstone.pref.spellcheck'),
            })"""
        )
        assert sp["on"] is True and sp["stored"] == "on", sp
        page.reload()
        app_ready(page)
        assert page.evaluate("() => document.getElementById('editor').spellcheck") is True
        page.click("#extras-settings-btn")
        page.wait_for_selector("#extras-settings-dialog[open]")
        page.uncheck("#extras-spellcheck")
        assert page.evaluate("() => localStorage.getItem('inkstone.pref.spellcheck')") == "off"
        cases.append("K4 拼写检查默认关闭、开关持久化并刷新保持")

        # K5a — Ctrl+P 快速切换（Web 退化）：只列当前草稿；过滤与 Esc 关闭可用。
        boot(page)
        filename = page.evaluate("() => window.inkstoneGetFilename()")
        page.keyboard.press("Control+p")
        page.wait_for_selector("#extras-switch-panel:not([hidden])")
        items = page.locator(".extras-switch-item").all_inner_texts()
        assert any(filename in text for text in items), items
        page.fill("#extras-switch-input", "没有这个文档名-zzz")
        assert page.locator(".extras-switch-empty").count() == 1
        page.fill("#extras-switch-input", "")
        page.keyboard.press("Escape")
        assert page.locator("#extras-switch-panel").evaluate("(el) => el.hidden")
        cases.append("K5a Web 端 Ctrl+P 退化为当前草稿列表，过滤与 Esc 关闭可用")
    finally:
        context.close()

    # --- Fake desktop 上下文：最近文档经既有 session.recentDocs 通道进入，
    # 打开走既有 runDesktop('open'|'folderOpen')，渲染层不构造路径。 ----------
    dctx = browser.new_context(viewport={"width": 1440, "height": 900})
    dpage = dctx.new_page()
    dpage.on("pageerror", lambda e: errors.append(str(e)))
    dpage.on("dialog", lambda d: d.accept())
    install_fake_ai(dpage)
    dpage.goto(URL)
    app_ready(dpage)
    try:
        # 截留既有 perform 结果里的 session.recentDocs（经包装后的 install 入口）。
        dpage.evaluate(
            """() => {
              window.inkstoneInstallNativeDocument(
                { session: { recentDocs: [{ path: '/docs/甲.md' }, { path: '/docs/乙.md' }] } }, 'open');
              window.__calls = [];
              const orig = window.inkstoneRunDesktop;
              window.inkstoneRunDesktop = (action, params) => {
                window.__calls.push({ action, params });
                return orig ? orig(action, params) : undefined;
              };
            }"""
        )
        dpage.keyboard.press("Control+p")
        dpage.wait_for_selector("#extras-switch-panel:not([hidden])")
        items = dpage.locator(".extras-switch-item").all_inner_texts()
        assert any("甲.md" in t for t in items), items
        assert any("乙.md" in t for t in items), items
        dpage.fill("#extras-switch-input", "甲")
        visible = dpage.locator(".extras-switch-item").all_inner_texts()
        assert len(visible) == 1 and "甲.md" in visible[0], visible
        dpage.locator(".extras-switch-item").first.click()
        calls = dpage.evaluate("() => window.__calls")
        assert calls and calls[0]["action"] == "open" and calls[0]["params"]["path"] == "/docs/甲.md", calls
        cases.append("K5b 最近文档来自 session.recentDocs，打开经既有 open 动作、路径由主进程返回")
    finally:
        dctx.close()

    RESULTS.write_text(
        json.dumps({"passed": len(cases), "cases": cases, "pageErrors": errors}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    browser.close()
    if server:
        server.terminate()
        server.wait(timeout=5)

assert not errors, errors
print("ALL PASS", len(cases), flush=True)
