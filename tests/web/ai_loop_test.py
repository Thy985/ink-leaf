"""AI 编辑闭环契约（v0.15 工作包）。

只伪造 ``window.desktop.ai`` 这一个 IPC 边界（``inktest.install_fake_ai``）；选区批量候选、
权限模式、分析 tab 诚实性、问答引用跳转与多轮、审阅条目四要素全部走 ``web/`` 真实路径。

L3-1 一次多候选：并发取回 N 个候选，切换器在 N 个之间切换；发送前卡片告知范围与次数
L3-2 部分失败如实：失败请求不补位，只展示收到的候选，卡片说明失败条数
L3-3 只读动作仍单次请求，无候选切换
L3-4 权限模式默认 manual；auto 只能在面板显式开启，持久化走 localStorage
L3-5 auto 模式审阅提案生成即经同一流水线写入；一次撤销整体回退
L3-6 关闭 auto 回到逐条确认：提案只入库不写文档
L3-7 分析 tab 诚实性：空态、内容切换保留、改动标过期、重新分析清除
L3-8 问答：引用可点击跳回原文；第二轮携带历史；上下文 = 当前文档
L3-9 审阅条目四要素：位置 / 原文 / 建议 / 理由同卡可见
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
RESULTS = ROOT / "test-results" / "web" / "ai-loop-results.json"
RESULTS.parent.mkdir(parents=True, exist_ok=True)
WIDE = {"width": 1440, "height": 900}

DOC = "# AI 闭环\n\n实验数据表明效果很好。\n\n因此可以谨慎推广。\n\n第三段保持不动。\n"
SEL_OLD = "实验数据表明效果很好。"
SEL_NEW = "三次重复实验中，处理组均值提升 12%。"


def state(page):
    return page.evaluate("""() => {
      const panel = document.getElementById('ai-panel');
      const card = document.querySelector('.inline-suggestion');
      const bar = document.getElementById('ai-confirm-bar');
      const cards = Array.from(panel.querySelectorAll('.ai-proposal-card[data-proposal]'));
      const stale = document.getElementById('ai-analysis-stale');
      const activeTab = panel.querySelector('.ai-tab.active')?.dataset.tab || '';
      return {
        panelOpen: !panel.hidden,
        agent: document.body.dataset.agent || '',
        modeLabel: document.getElementById('ai-apply-mode-short')?.textContent || '',
        modeToggle: document.getElementById('ai-apply-mode-btn')?.dataset.tip || '',
        modeDirect: document.querySelector('#ai-apply-mode-menu [data-apply-mode="direct"]')?.getAttribute('aria-checked') || '',
        modeConfirmed: document.querySelector('#ai-apply-mode-menu [data-apply-mode="confirmed"]')?.getAttribute('aria-checked') || '',
        legacyModes: Array.from(document.querySelectorAll('#ai-apply-mode-menu [data-apply-mode]')).map((i) => [i.dataset.applyMode, i.dataset.applyLegacy || '']),
        cards: cards.map((c) => ({
          id: c.dataset.id,
          position: c.querySelector('.ai-review-position')?.textContent || '',
          original: c.querySelector('.ai-proposal-original')?.textContent || '',
          suggested: c.querySelector('.ai-proposal-suggested')?.textContent || '',
          reason: c.querySelector('.ai-review-reason')?.textContent || '',
        })),
        barHidden: bar.hidden,
        bar: document.getElementById('ai-confirm-count').textContent,
        md: window.inkstone.getMarkdown(),
        cardShown: !!card && !card.hidden,
        cardCount: card?.querySelector('.is-count')?.textContent || '',
        cardHasSwitch: !!card?.querySelector('.is-switch'),
        cardNotice: card?.querySelector('.is-notice')?.textContent || '',
        cardSuggested: card?.querySelector('.is-suggested')?.textContent || '',
        chatNotice: document.getElementById('ai-context-notice')?.textContent || '',
        reviewNotice: document.getElementById('ai-context-notice')?.textContent || '',
        noticeHidden: !!document.getElementById('ai-context-notice')?.hidden,
        activeTab,
        analysisActive: !document.getElementById('ai-analysis-view')?.hidden,
        placeholderVisible: !!document.querySelector('#ai-analysis-content .ai-analysis-placeholder'),
        staleHidden: stale.hidden,
        staleBadge: !!panel.querySelector('.ai-tab[data-tab="analysis"].is-stale'),
        citations: Array.from(document.querySelectorAll('.ai-cite')).map((b) => b.dataset.quote),
        toast: document.getElementById('toast').classList.contains('show') ? document.getElementById('toast').textContent : null,
        calls: window.__fakeAI.calls,
      };
    }""")


def select_text(page, needle):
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


def calls_of(s, kind):
    return [c for c in s["calls"] if c["kind"] == kind]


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


cases = []
server = wait_server()
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        try:
            context = browser.new_context(viewport=WIDE)
            page = context.new_page()
            install_fake_ai(page)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(URL)
            app_ready(page)
            page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
            page.reload()
            app_ready(page)
            ink_load(page, DOC, name="AI 闭环.md")
            page.wait_for_timeout(300)

            # L3-1 一次多候选：3 次既有 ai:selection 请求聚合为 3 个候选；切换器可用；
            # 卡片在发送前告知所选文字范围与请求次数；候选阶段不开面板、不进仓库。
            page.evaluate("""() => {
              window.__fakeAI.selection = (action, sel) => ({ ok: true, proposal: {
                id: 'p_b' + window.__fakeAI.calls.filter(c => c.kind === 'selection').length,
                action: '改写', actionKey: action, originalText: sel,
                suggestedText: '候选' + window.__fakeAI.calls.filter(c => c.kind === 'selection').length + '：改过的句子。',
                createdAt: Date.now() } });
            }""")
            select_text(page, SEL_OLD)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(400)
            s = state(page)
            assert len(calls_of(s, "selection")) == 3, s
            assert s["cardShown"] and s["cardHasSwitch"] and s["cardCount"] == "3/3", s
            assert "所选文字" in s["cardNotice"] and "3 次请求" in s["cardNotice"], s["cardNotice"]
            assert s["agent"] in ("", "hidden"), s
            assert len(s["cards"]) == 0, "候选阶段不进仓库"
            page.locator('.inline-suggestion .is-prev').click()
            page.wait_for_timeout(150)
            s = state(page)
            assert s["cardCount"] == "2/3" and "候选2" in s["cardSuggested"], s
            page.locator('.inline-suggestion .is-prev').click()
            page.wait_for_timeout(150)
            s = state(page)
            assert s["cardCount"] == "1/3" and "候选1" in s["cardSuggested"], s
            cases.append("L3-1 批量候选：3 次请求聚合 3 条、‹ n/3 › 切换、发送前告知范围与次数、不开面板")

            # L3-2 部分失败如实：第 2 次请求抛错，只展示 1 条成功候选，不补位、不假装有 3 条。
            page.evaluate("""() => {
              let k = 0;
              window.__fakeAI.selection = (action, sel) => {
                k += 1;
                if (k >= 2) throw new Error('network down');
                return { ok: true, proposal: { id: 'p_f' + k, action: '改写', actionKey: action,
                  originalText: sel, suggestedText: '成功候选 ' + k, createdAt: Date.now() } };
              };
            }""")
            select_text(page, SEL_OLD)
            page.locator('#ai-selection-toolbar [data-action="rewrite"]').click()
            page.wait_for_timeout(400)
            s = state(page)
            assert len(calls_of(s, "selection")) == 6, s
            assert s["cardShown"] and s["cardCount"] == "" and not s["cardHasSwitch"], s
            assert "2/3" in s["cardNotice"] and "未返回有效建议" in s["cardNotice"], s["cardNotice"]
            cases.append("L3-2 部分失败如实：3 次请求中 1 次成功即展示 1 条，通知写明失败条数，不补位")

            # L3-3 只读动作单次请求、无切换器。
            page.evaluate("""() => {
              window.__fakeAI.selection = (action, sel) => ({ ok: true, proposal: {
                id: 'p_r', action: '解释', actionKey: action, originalText: sel,
                suggestedText: '这句话在说结论的适用范围有限。', createdAt: Date.now() } });
            }""")
            select_text(page, "因此可以谨慎推广")
            page.locator('#ai-selection-toolbar [data-action="explain"]').click()
            page.wait_for_timeout(350)
            s = state(page)
            assert len(calls_of(s, "selection")) == 7, s
            assert s["cardShown"] and not s["cardHasSwitch"], s
            cases.append("L3-3 只读动作：单次请求、就地气泡、无候选切换")
            page.locator('.inline-suggestion [data-inline="ignore"]').click()
            page.wait_for_timeout(200)

            # L3-4（WP5.2 / D2 拍板）：权限模式默认 direct（直改）；面板明示模式；localStorage 不记偏好（默认不落键）。
            page.locator("#more-toggle").click()
            page.locator("#ai-panel-toggle").click()
            page.wait_for_timeout(200)
            page.locator("#editor").click()
            s = state(page)
            assert s["modeLabel"] == "直改" and s["modeToggle"] == "修改权限：直改", s
            assert s["modeDirect"] == "true" and s["modeConfirmed"] == "false", s
            assert s["legacyModes"] == [["direct", "auto"], ["confirmed", "manual"]], s["legacyModes"]
            assert page.evaluate("() => localStorage.getItem('inkstone.applyMode')") is None
            cases.append("L3-4 权限模式默认直改（direct）：面板明示直改，兼容钩子保留，localStorage 不记默认")

            # L3-5 默认直改：审阅提案生成即经同一流水线写入；一次撤销整体回退。
            s = state(page)
            assert s["modeLabel"] == "直改", s
            page.evaluate("""(selNew) => { window.__fakeAI.review = () => ({ ok: true, review: { items: [
              { position: '第一段', original: '实验数据表明效果很好。', suggested: selNew, reason: '用数据支撑结论' },
              { position: '第二段', original: '因此可以谨慎推广。', suggested: '在样本范围内可以谨慎推广。', reason: '收敛表述' } ] } }); }""", SEL_NEW)
            set_ai_mode(page, "review", wait=100)
            page.locator("#ai-task-goal").fill("精简两段")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(400)
            s = state(page)
            expected = DOC.replace("实验数据表明效果很好。", SEL_NEW).replace("因此可以谨慎推广。", "在样本范围内可以谨慎推广。")
            assert s["md"] == expected, (s["md"], s["toast"])
            assert s["cards"] == [] and s["barHidden"], s
            assert s["toast"] == "已应用 2 条 AI 修改", s
            assert "当前文档" in s["reviewNotice"], s["reviewNotice"]
            # 一次撤销整体回退：两条合并为一个撤销项
            page.locator("#editor").click(position={"x": 5, "y": 5})
            page.keyboard.press("Control+z")
            markdown_settled(page, DOC)
            assert state(page)["md"] == DOC
            cases.append("L3-5 直改：审阅提案生成即写入文档（同一流水线、两条一个撤销项），Ctrl+Z 整体回退")

            # L3-6 切到「先确认再应用」：提案只入库、不写正文；切回直改后 localStorage 不残留。
            page.locator("#ai-apply-mode-btn").click()
            page.locator('#ai-apply-mode-menu [data-apply-mode="confirmed"]').click()
            page.wait_for_timeout(150)
            s = state(page)
            assert s["modeLabel"] == "先确认" and s["modeToggle"] == "修改权限：先确认", s
            assert s["modeConfirmed"] == "true" and s["modeDirect"] == "false", s
            assert page.evaluate("() => localStorage.getItem('inkstone.applyMode')") == "confirmed"
            page.locator("#ai-task-goal").fill("再改一段")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(400)
            s = state(page)
            assert s["md"] == DOC, s["md"]
            assert len(s["cards"]) == 2 and s["bar"] == "已选 0/2", s
            page.locator("#ai-apply-mode-btn").click()
            page.locator('#ai-apply-mode-menu [data-apply-mode="direct"]').click()
            page.wait_for_timeout(120)
            s = state(page)
            assert s["modeLabel"] == "直改" and s["modeDirect"] == "true", s
            assert page.evaluate("() => localStorage.getItem('inkstone.applyMode')") is None
            cases.append("L3-6 先确认再应用：提案只进仓库不写正文；切回直改后偏好键清除")

            # L3-7 分析 tab 诚实性：空态可见；分析后切走再切回内容保留；改动标过期；重新分析清除。
            set_ai_mode(page, "analysis", wait=150)
            s = state(page)
            assert s["analysisActive"] and s["placeholderVisible"] and s["staleHidden"], s
            page.evaluate("""() => { window.__fakeAI.analyze = () => ({ ok: true, analysis: {
              outline: [{ level: 1, title: 'AI 闭环' }],
              stats: { wordCount: 42, charCount: 60, paragraphCount: 3, codeBlockCount: 0, lineCount: 5, headingCount: 1 } } }); }""")
            page.locator("#ai-analyze-btn").click()
            page.wait_for_timeout(300)
            set_ai_mode(page, "chat", wait=100)
            set_ai_mode(page, "analysis", wait=100)
            s = state(page)
            assert "文档大纲" in page.locator("#ai-analysis-content").inner_text(), s
            # 文档改动 → 过期标记如实出现（横幅 + 页签角标）
            page.locator("#editor").click()
            page.keyboard.type("x")
            page.wait_for_timeout(300)
            s = state(page)
            assert not s["staleHidden"] and s["staleBadge"], s
            page.locator("#ai-analysis-refresh").click()
            page.wait_for_timeout(300)
            s = state(page)
            assert s["staleHidden"] and not s["staleBadge"], s
            cases.append("L3-7 分析 tab：空态明确、切走切回内容保留、改动标过期、重新分析清除标记")

            # L3-8 问答：引用可点击；第二轮携带历史；上下文 = 当前文档。
            set_ai_mode(page, "chat", wait=100)
            page.evaluate("""() => {
              let turn = 0;
              window.__fakeAI.document = (question, doc, history) => {
                turn += 1;
                return { ok: true, answer: turn === 1 ? `结论如下。\\n引用：${'实验数据表明效果很好。'}` : '补充回答。', trace: [], history: history || [] };
              };
            }""")
            page.locator("#ai-task-goal").fill("第一段说了什么？")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(300)
            s = state(page)
            doc_calls = calls_of(s, "document")
            assert len(doc_calls) == 1, s
            assert doc_calls[0]["args"][1]["text"] == s["md"], "上下文必须是当前文档正文"
            assert s["citations"] == ["实验数据表明效果很好。"], s["citations"]
            assert s["chatNotice"] == "" and s["noticeHidden"], (s["chatNotice"], s["noticeHidden"])
            page.locator(".ai-cite").click()
            page.wait_for_timeout(150)
            s = state(page)
            assert s["toast"] != "未在当前文档中找到该引用", s
            # 第二轮：历史里带上一轮的问答
            page.locator("#ai-task-goal").fill("那第二段呢？")
            page.locator("#ai-task-start").click()
            page.wait_for_timeout(300)
            s = state(page)
            doc_calls = calls_of(s, "document")
            assert len(doc_calls) == 2, s
            history = doc_calls[1]["args"][2]
            assert isinstance(history, list) and len(history) >= 1, history
            assert any("实验数据" in json.dumps(h, ensure_ascii=False) for h in history), history
            cases.append("L3-8 问答：引用可点击跳回原文、第二轮携带历史、上下文范围为当前文档")

            # L3-9 审阅条目四要素：位置 / 原文 / 建议 / 理由同卡可见。
            set_ai_mode(page, "review", wait=150)
            s = state(page)
            card = s["cards"][0]
            assert card["position"] == "第一段", card
            assert card["original"] and card["suggested"] and card["reason"], card
            cases.append("L3-9 审阅四要素：位置 / 原文 / 建议 / 理由同卡齐备")

            assert not errors, errors
            cases.append("无 pageerror")
            context.close()
        finally:
            browser.close()
finally:
    if server:
        server.terminate()
        server.wait(timeout=5)

RESULTS.write_text(json.dumps({"passed": len(cases), "cases": cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ALL PASS", len(cases), flush=True)
