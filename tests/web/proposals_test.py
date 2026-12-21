"""条目 17B 提案同源契约（设计稿 V5–V7）。

AI 只在桌面端，但提案仓库、面板卡、正文标记、批量应用全是共享的渲染层代码。
这里只伪造 ``window.desktop.ai`` 这一个 IPC 边界（见 ``inktest.install_fake_ai``），
从 ``ai.js`` 的 ``runAISelection`` / ``sendAIReview`` 到 ``proposals.js`` 仓库再到正文
``data-proposal`` 装饰与 ``inkstoneReplaceRanges`` 全部走真实路径。

V5  提案在面板与正文两处出现；勾选一处另一处同步；``已选 n/m`` 正确
V6  应用所选：多条一次应用、偏移不漂移、一次撤销整体回退
V7  无「全部采纳」；拒绝后两处同时消失
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright  # noqa: E402
from inktest import app_ready, load as ink_load, markdown_settled, install_fake_ai, set_ai_mode  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
URL = os.environ.get("INKSTONE_WEB_URL", "http://127.0.0.1:4173/")
RESULTS = ROOT / "test-results" / "web" / "proposals-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# 提案同源\n\n第一段旧文本在这里。\n\n第二段旧文本在这里。\n\n第三段保持不动。\n"
A_OLD, A_NEW = "第一段旧文本在这里。", "第一段新文本在这里。"
B_OLD, B_NEW = "第二段旧文本在这里。", "第二段新文本。"

STATE = """() => {
  const panel = document.getElementById('ai-panel');
  const bar = document.getElementById('ai-confirm-bar');
  const cards = Array.from(panel.querySelectorAll('.ai-proposal-card[data-proposal]'));
  return {
    agent: document.body.dataset.agent,
    cards: cards.map((c) => ({ id: c.dataset.id, status: c.dataset.status, checked: c.querySelector('.ai-select').checked })),
    markers: Array.from(document.querySelectorAll('#proposal-layer .proposal-marker')).map((m) => ({ id: m.dataset.id, status: m.dataset.status, checked: m.querySelector('input').checked })),
    layerHidden: document.getElementById('proposal-layer').hidden,
    blocks: Array.from(document.querySelectorAll('#editor .block[data-proposal]')).map((b) => [b.dataset.proposal, b.textContent.slice(0, 10)]),
    barHidden: bar.hidden, bar: document.getElementById('ai-confirm-count').textContent,
    applyDisabled: document.getElementById('ai-apply-selected').disabled,
    md: window.inkstone.getMarkdown(),
    panelText: panel.innerText,
    toast: document.getElementById('toast').classList.contains('show') ? document.getElementById('toast').textContent : null,
  };
}"""


def state(page):
    return page.evaluate(STATE)


def wait_cards(page, n):
    for _ in range(100):
        if len(state(page)["cards"]) >= n:
            return
        page.wait_for_timeout(50)
    raise AssertionError(f"expected ≥{n} proposal cards, got {state(page)['cards']}")


def select_text(page, needle):
    """Select ``needle`` inside the editor through a real DOM range so the AI selection
    toolbar appears the way it does for a user."""
    found = page.evaluate(
        """(needle) => {
          const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            const at = node.data.indexOf(needle);
            if (at >= 0) {
              const range = document.createRange();
              range.setStart(node, at); range.setEnd(node, at + needle.length);
              const s = window.getSelection(); s.removeAllRanges(); s.addRange(range);
              return true;
            }
          }
          return false;
        }""",
        needle,
    )
    assert found, needle
    page.wait_for_timeout(200)


def wait_server():
    try:
        import urllib.request
        urllib.request.urlopen(URL, timeout=1).read(32)
        return None
    except Exception:
        pass
    return subprocess.Popen(
        [sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", "web"],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def boot(browser):
    """The fake bridge must exist before app.js evaluates, so every case boots a fresh page."""
    context = browser.new_context(viewport=WIDE)
    page = context.new_page()
    install_fake_ai(page)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    app_ready(page)
    # WP5.2（D2 拍板）：默认权限已改为 direct（直改）；本套用例专验提案仓库契约（V5–V8），
    # 在启动前把偏好设为 confirmed（「先确认再应用」），提案才会留在仓库等待勾选。
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('inkstone.applyMode', 'confirmed'); }")
    page.reload()
    app_ready(page)
    ink_load(page, DOC, name="提案同源.md")
    page.wait_for_timeout(300)
    return context, page, errors


cases = []
server = wait_server()
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        try:
            context, page, errors = boot(browser)
            assert page.evaluate("() => typeof window.desktop?.ai === 'object'") is True
            page.evaluate(
                """() => { window.__fakeAI.selection = (action, sel) => ({ ok: true, proposal: {
                  id: 'p_sel_1', action: '改写', actionKey: action, originalText: sel, suggestedText: '第一段新文本在这里。', createdAt: 1700000000000 } }); }"""
            )

            # V5 — one selection proposal shows up in both places; checking either copy
            # updates the other and the counter.
            select_text(page, A_OLD)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            # L2 起选区改写先落行内卡、采纳/查看才入库；本用例验的是提案仓库的双视图同步，走「在面板中查看」入库。
            page.locator('.inline-suggestion [data-inline="panel"]').click()
            wait_cards(page, 1)
            s = state(page)
            assert s["cards"] == [{"id": "p_sel_1", "status": "pending", "checked": False}], s
            assert s["agent"] == "right" and s["blocks"] == [["pending", A_OLD]], s
            assert s["markers"] == [{"id": "p_sel_1", "status": "pending", "checked": False}] and not s["layerHidden"], s
            assert s["bar"] == "已选 0/1" and not s["barHidden"] and s["applyDisabled"], s
            page.locator('#proposal-layer .proposal-marker input').click()
            s = state(page)
            assert s["cards"][0]["checked"] and s["cards"][0]["status"] == "selected", s
            assert s["markers"][0]["checked"] and s["blocks"] == [["selected", A_OLD]], s
            assert s["bar"] == "已选 1/1" and not s["applyDisabled"], s
            page.locator('#ai-panel .ai-proposal-card .ai-select').click()
            s = state(page)
            assert not s["cards"][0]["checked"] and not s["markers"][0]["checked"] and s["bar"] == "已选 0/1", s
            # 正文侧正文不变：提案不写文档
            assert s["md"] == DOC, s
            cases.append("V5 提案两处出现、勾选同源、已选 n/m 正确、正文不被写")

            # V7 — no "accept all"; reject removes both copies at once.
            assert "全部采纳" not in s["panelText"] and "全部接受" not in s["panelText"], s["panelText"]
            page.locator('#ai-panel .ai-proposal-card .ai-reject').click()
            s = state(page)
            assert s["cards"] == [] and s["markers"] == [] and s["blocks"] == [], s
            assert s["barHidden"] and s["layerHidden"] and s["toast"] == "已拒绝 AI 修改", s
            cases.append("V7 无全部采纳；拒绝后面板卡与正文标记同时消失")

            # V6 — two review proposals; apply both at once, offsets do not drift, one undo.
            page.evaluate(
                """() => { window.__fakeAI.review = (instruction, doc) => ({ ok: true, review: { items: [
                  { original: '第一段旧文本在这里。', suggested: '第一段新文本在这里。', reason: '更简洁' },
                  { position: '第二段', reason: '只有评论的条目不进仓库' },
                  { original: '第二段旧文本在这里。', suggested: '第二段新文本。' } ] } }); }"""
            )
            set_ai_mode(page, "review")
            page.wait_for_timeout(100)
            page.locator("#ai-task-goal").fill("精简两段")
            page.locator("#ai-task-start").click()
            wait_cards(page, 2)
            page.wait_for_timeout(200)
            s = state(page)
            assert [c["id"] for c in s["cards"]] and all(c["id"].startswith("p_review_") for c in s["cards"]), s
            assert s["bar"] == "已选 0/2" and len(s["markers"]) == 2, s
            assert s["blocks"] == [["pending", A_OLD], ["pending", B_OLD]], s
            assert "建议 1" in s["panelText"], "纯评论条目仍按旧方式展示"
            page.locator("#ai-panel .ai-proposal-card[data-id] .ai-select").nth(0).click()
            page.locator("#ai-panel .ai-proposal-card[data-id] .ai-select").nth(1).click()
            assert state(page)["bar"] == "已选 2/2"
            page.locator("#ai-apply-selected").click()
            page.wait_for_timeout(300)
            s = state(page)
            expected = DOC.replace(A_OLD, A_NEW).replace(B_OLD, B_NEW)
            assert s["md"] == expected, (s["md"], s["toast"], s["cards"], s["bar"])
            assert s["cards"] == [] and s["markers"] == [] and s["blocks"] == [] and s["barHidden"], s
            assert s["toast"] == "已应用 2 条 AI 修改", s
            # 撤销一次整体回退：多条合并为一个撤销项
            page.locator("#editor").click(position={"x": 5, "y": 5})
            page.keyboard.press("Control+z")
            markdown_settled(page, DOC)
            assert state(page)["md"] == DOC
            cases.append("V6 应用所选：多条一次应用、偏移不漂移、一次撤销整体回退；纯评论条目不入库")

            # V8 — 改键不换文档（Web 重命名）时提案桶跟着键搬：面板卡与正文标记都还在，
            # 新提案写进同一个新桶，而不是留在旧键下。（p_sel_1 在 V7 已是终态且仍留在桶里，所以用新 id。）
            page.evaluate(
                """() => { window.__fakeAI.selection = (action, sel) => ({ ok: true, proposal: {
                  id: 'p_sel_8', action: '改写', actionKey: action, originalText: sel, suggestedText: '第一段新文本在这里。', createdAt: 1700000002000 } }); }"""
            )
            select_text(page, A_OLD)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.locator('.inline-suggestion [data-inline="panel"]').click()
            wait_cards(page, 1)
            page.evaluate(
                """() => { const d = document.getElementById('name-dialog'); document.getElementById('name-input').value = '改名后.md';
                  d.returnValue = 'confirm'; d.dispatchEvent(new Event('close')); }"""
            )
            page.wait_for_timeout(200)
            s = state(page)
            assert s["cards"] == [{"id": "p_sel_8", "status": "pending", "checked": False}], s
            assert s["markers"] and s["markers"][0]["id"] == "p_sel_8" and s["blocks"] == [["pending", A_OLD]], s
            page.evaluate(
                """() => { window.__fakeAI.selection = (action, sel) => ({ ok: true, proposal: {
                  id: 'p_sel_9', action: '改写', actionKey: action, originalText: sel, suggestedText: '第二段新文本。', createdAt: 1700000003000 } }); }"""
            )
            select_text(page, B_OLD)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.locator('.inline-suggestion [data-inline="panel"]').click()
            wait_cards(page, 2)
            s = state(page)
            assert [c["id"] for c in s["cards"]] == ["p_sel_8", "p_sel_9"] and s["bar"] == "已选 0/2", s
            assert len(s["markers"]) == 2 and s["md"] == DOC, s
            cases.append("V8 改键不换文档：提案桶随键搬迁，面板卡/正文标记保留，新提案同桶")

            assert not errors, errors
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)
